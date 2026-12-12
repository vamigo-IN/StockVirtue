'use client';

import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Copy, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { QueryError, RowsSkeleton } from '@/components/portal/common';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { api, errorMessage } from '@/portal/api';
import { formatDateTime, timeAgo } from '@/portal/format';
import { qk, useSearchConsole } from '@/portal/queries';
import type { SearchConsoleView } from '@/portal/types';
import { SwitchRow } from './config-form';

/**
 * Google Search Console: a service account key that can read the property,
 * so the worker can ask Google whether each published story is indexed
 * (the "On Google" badges on Articles and the Google card on a story).
 */
export function SearchConsoleTab({ canEdit }: { canEdit: boolean }) {
  const query = useSearchConsole();
  if (query.error) {
    return (
      <QueryError error={query.error} onRetry={() => void query.refetch()} />
    );
  }
  if (!query.data) return <RowsSkeleton rows={6} />;
  // A new version (after a save) starts the form again from what was saved.
  return (
    <SearchConsoleForm
      key={query.data.version}
      view={query.data}
      canEdit={canEdit}
    />
  );
}

interface TestResult {
  url: string;
  indexed: boolean;
  coverageState: string | null;
  link: string | null;
}

function SearchConsoleForm({
  view,
  canEdit,
}: {
  view: SearchConsoleView;
  canEdit: boolean;
}) {
  const qc = useQueryClient();
  const [property, setProperty] = useState(view.property);
  const [keyText, setKeyText] = useState('');
  const [replacing, setReplacing] = useState(!view.hasKey);
  const [enabled, setEnabled] = useState(view.enabled);
  const [dailyLimit, setDailyLimit] = useState(view.dailyLimit);
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [tested, setTested] = useState<TestResult | null>(null);
  const off = !canEdit || busy !== null;
  const dirty =
    property !== view.property ||
    !!keyText.trim() ||
    enabled !== view.enabled ||
    dailyLimit !== view.dailyLimit;
  const host = new URL(view.siteUrl).hostname.replace(/^www\./, '');
  const s = view.status;
  const paused =
    s.pausedUntil && new Date(s.pausedUntil).getTime() > Date.now()
      ? s.pausedUntil
      : null;

  async function save(removeKey = false) {
    setBusy('save');
    try {
      const next = await api<SearchConsoleView>('staff/search-console', {
        method: 'PUT',
        body: {
          version: view.version,
          property,
          ...(keyText.trim() ? { key: keyText } : {}),
          ...(removeKey ? { removeKey: true, enabled: false } : { enabled }),
          dailyLimit,
        },
      });
      qc.setQueryData(qk.searchConsole, next);
      toast.success(
        removeKey
          ? 'Key removed. Stories are no longer checked.'
          : 'Saved. Test the connection to make sure Google answers.',
      );
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function test() {
    setBusy('test');
    setTested(null);
    try {
      const r = await api<TestResult>('staff/search-console/test', {
        method: 'POST',
      });
      setTested(r);
      toast.success('Google answered: the connection works.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
      void qc.invalidateQueries({ queryKey: qk.searchConsole });
    }
  }

  async function readFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 10_000) {
      toast.error('That file is too big to be a service account key.');
      return;
    }
    setKeyText(await file.text());
  }

  function copyEmail() {
    void navigator.clipboard.writeText(view.clientEmail).then(
      () => toast.success('Copied.'),
      () => toast.error('Couldn’t copy: select the address and copy it.'),
    );
  }

  return (
    <div className="space-y-6">
      {view.keyProblem && (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertDescription>{view.keyProblem}</AlertDescription>
        </Alert>
      )}
      {s.problem && (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertDescription>
            <span>
              Checks are paused{s.problemAt ? ` (${timeAgo(s.problemAt)})` : ''}
              : {s.problem} They try again by themselves every 6 hours, or test
              the connection after fixing it.
            </span>
          </AlertDescription>
        </Alert>
      )}
      {paused && !s.problem && (
        <Alert>
          <AlertTriangle />
          <AlertDescription>
            Google&apos;s limit was reached. Checks resume at{' '}
            {formatDateTime(paused)}.
          </AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Stories on Google</CardTitle>
          <CardDescription>
            Published stories long enough to index ({'≥'}300 words), by what
            Google last said.
            {s.lastOkAt && <> Google last answered {timeAgo(s.lastOkAt)}.</>}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat label="On Google" value={view.stories.indexed} />
          <Stat label="Not on Google" value={view.stories.notIndexed} />
          <Stat label="Not checked yet" value={view.stories.unchecked} />
          <Stat
            label="Checks today"
            value={view.usedToday}
            note={`of ${view.dailyLimit.toLocaleString('en-IN')}`}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Connection</CardTitle>
          <CardDescription>
            A Google Cloud service account reads Search Console for the site.
            Its key can only read: it can&apos;t change anything in Search
            Console.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
            <li>
              In{' '}
              <a
                href="https://console.cloud.google.com/apis/library/searchconsole.googleapis.com"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary underline-offset-4 hover:underline"
              >
                Google Cloud
              </a>
              , pick or create a project and enable the{' '}
              <b>Google Search Console API</b>.
            </li>
            <li>
              Under IAM &amp; Admin › Service accounts, create a service account
              (it needs no roles). Open it, then Keys › Add key › Create new key
              › JSON. A .json file downloads.
            </li>
            <li>Paste that file below (or choose it), and save.</li>
            <li>
              In{' '}
              <a
                href="https://search.google.com/search-console/users"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary underline-offset-4 hover:underline"
              >
                Search Console › Settings › Users and permissions
              </a>
              , add the service account&apos;s address as a user with{' '}
              <b>Full</b> permission.
            </li>
            <li>Test the connection, then switch on the checks.</li>
          </ol>

          <div className="space-y-2">
            <Label htmlFor="sc-property">Property</Label>
            <Input
              id="sc-property"
              value={property}
              onChange={(e) => setProperty(e.target.value)}
              placeholder={`sc-domain:${host}`}
              maxLength={300}
              spellCheck={false}
              disabled={off}
              className="max-w-md font-mono text-xs"
            />
            <p className="text-xs text-muted-foreground">
              Exactly as Search Console lists it:{' '}
              <code className="font-mono">sc-domain:{host}</code> for a Domain
              property, or <code className="font-mono">{view.siteUrl}/</code>{' '}
              for a URL prefix.
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="sc-key">Service account key</Label>
            {view.hasKey && !replacing ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <CheckCircle2 className="size-4 text-success" />
                  <span>Key saved for</span>
                  <code className="break-all font-mono text-xs">
                    {view.clientEmail}
                  </code>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-7"
                    onClick={copyEmail}
                    aria-label="Copy the service account's address"
                  >
                    <Copy />
                  </Button>
                </div>
                {canEdit && (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setReplacing(true)}
                      disabled={off}
                    >
                      Replace key
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => void save(true)}
                      disabled={off}
                    >
                      Remove key
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <Textarea
                  id="sc-key"
                  value={keyText}
                  onChange={(e) => setKeyText(e.target.value)}
                  rows={6}
                  maxLength={10_000}
                  spellCheck={false}
                  autoComplete="off"
                  disabled={off}
                  placeholder={'{\n  "type": "service_account",\n  …\n}'}
                  className="font-mono text-xs"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    type="file"
                    accept="application/json,.json"
                    onChange={(e) => void readFile(e.target.files?.[0])}
                    disabled={off}
                    className="max-w-xs text-xs"
                    aria-label="Choose the key file"
                  />
                  {view.hasKey && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setReplacing(false);
                        setKeyText('');
                      }}
                      disabled={off}
                    >
                      Keep the saved key
                    </Button>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  The whole JSON file. It&apos;s stored encrypted and never
                  shown again.
                </p>
              </div>
            )}
          </div>

          <SwitchRow
            id="sc-enabled"
            label="Check stories automatically"
            hint="About an hour after a story goes live, then again: every few hours while it's new, less often later, and monthly once it's on Google."
            checked={enabled}
            onChange={setEnabled}
            disabled={off}
          />

          <div className="w-56 space-y-2">
            <Label htmlFor="sc-limit">Most checks a day</Label>
            <Input
              id="sc-limit"
              type="number"
              min={1}
              max={view.googleQuota}
              value={dailyLimit}
              onChange={(e) =>
                setDailyLimit(
                  Math.min(
                    view.googleQuota,
                    Math.max(1, Math.round(Number(e.target.value)) || 1),
                  ),
                )
              }
              disabled={off}
            />
            <p className="text-xs text-muted-foreground">
              Spread over the day. Google allows{' '}
              {view.googleQuota.toLocaleString('en-IN')} a day; &ldquo;Check
              now&rdquo; on a story can use the rest.
            </p>
          </div>

          {tested && (
            <Alert>
              <CheckCircle2 />
              <AlertDescription>
                <span>
                  Google answered for {tested.url}:{' '}
                  {tested.indexed ? 'on Google' : 'not on Google'}
                  {tested.coverageState ? ` (${tested.coverageState})` : ''}.
                  {tested.link && (
                    <>
                      {' '}
                      <a
                        href={tested.link}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary underline-offset-4 hover:underline"
                      >
                        Open in Search Console
                      </a>
                    </>
                  )}
                </span>
              </AlertDescription>
            </Alert>
          )}

          {canEdit ? (
            <div className="flex flex-wrap items-center justify-end gap-2">
              {dirty && (
                <span className="mr-auto text-sm text-muted-foreground">
                  Unsaved changes
                </span>
              )}
              <Button
                variant="outline"
                onClick={() => void test()}
                disabled={busy !== null || dirty || !view.ready}
                title={
                  dirty
                    ? 'Save first'
                    : !view.ready
                      ? 'Enter the property and the key first'
                      : undefined
                }
              >
                {busy === 'test' && <Loader2 className="animate-spin" />}
                {busy === 'test' ? 'Asking Google…' : 'Test connection'}
              </Button>
              <Button
                onClick={() => void save()}
                disabled={busy !== null || !dirty}
              >
                {busy === 'save' && <Loader2 className="animate-spin" />}
                {busy === 'save' ? 'Saving…' : 'Save'}
              </Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              You can view this setup. Changing it needs the{' '}
              <code className="font-mono text-xs">seo.update</code> permission.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Stat({
  label,
  value,
  note,
}: {
  label: string;
  value: number;
  note?: string;
}) {
  return (
    <div className="rounded-lg border p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">
        {value.toLocaleString('en-IN')}
        {note && (
          <span className="ml-1 text-xs font-normal text-muted-foreground">
            {note}
          </span>
        )}
      </p>
    </div>
  );
}
