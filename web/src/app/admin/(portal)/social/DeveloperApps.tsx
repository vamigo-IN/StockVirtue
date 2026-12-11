'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Loader2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { QueryError, RowsSkeleton } from '@/components/portal/common';
import { NetworkMark } from '@/components/portal/social';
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
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { api, errorMessage } from '@/portal/api';
import { formatDateTime } from '@/portal/format';
import { invalidateSocial, qk, useSocialSetup } from '@/portal/queries';
import type {
  SocialAppView,
  SocialNetwork,
  SocialSetupView,
} from '@/portal/types';

interface AppForm {
  id: string;
  /** Write-only: blank keeps the saved one. */
  secret: string;
}

interface Form {
  utm: boolean;
  x: AppForm;
  meta: AppForm & { configId: string; instagram: boolean };
  threads: AppForm;
  linkedin: AppForm & { organizations: boolean };
}

const fromView = (v: SocialSetupView): Form => ({
  utm: v.utm,
  x: { id: v.apps.x.id, secret: '' },
  meta: {
    id: v.apps.meta.id,
    secret: '',
    configId: v.apps.meta.configId,
    instagram: v.apps.meta.instagram,
  },
  threads: { id: v.apps.threads.id, secret: '' },
  linkedin: {
    id: v.apps.linkedin.id,
    secret: '',
    organizations: v.apps.linkedin.organizations,
  },
});

/** An app as sent: its id and switches as typed, a secret only when typed. */
function appBody(f: Form, key: 'x' | 'meta' | 'threads' | 'linkedin') {
  const a = f[key];
  const base = {
    id: a.id.trim(),
    ...(a.secret.trim() ? { secret: a.secret.trim() } : {}),
  };
  if (key === 'meta') {
    return {
      ...base,
      configId: f.meta.configId.trim(),
      instagram: f.meta.instagram,
    };
  }
  if (key === 'linkedin') {
    return { ...base, organizations: f.linkedin.organizations };
  }
  return base;
}

/** The save body: only what changed from the saved setup (`saved`). */
function changes(f: Form, saved: Form): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (f.utm !== saved.utm) out.utm = f.utm;
  for (const key of ['x', 'meta', 'threads', 'linkedin'] as const) {
    const typed = appBody(f, key);
    if (JSON.stringify(typed) !== JSON.stringify(appBody(saved, key))) {
      out[key] = typed;
    }
  }
  return out;
}

/** The developer apps accounts sign in through (Super Admins). */
export function DeveloperApps() {
  const qc = useQueryClient();
  const query = useSocialSetup(true);
  const view = query.data;
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (view && !form) setForm(fromView(view));
  }, [view, form]);

  const dirty = useMemo(
    () =>
      !!form && !!view && Object.keys(changes(form, fromView(view))).length > 0,
    [form, view],
  );

  if (query.error) {
    return (
      <QueryError error={query.error} onRetry={() => void query.refetch()} />
    );
  }
  if (!view || !form) return <RowsSkeleton rows={4} />;

  const set = (next: Partial<Form>) =>
    setForm((f) => (f ? { ...f, ...next } : f));

  async function save() {
    if (!form || !view) return;
    setBusy(true);
    try {
      const next = await api<SocialSetupView>('staff/social/setup', {
        method: 'PUT',
        body: { version: view.version, ...changes(form, fromView(view)) },
      });
      qc.setQueryData(qk.socialSetup, next);
      setForm(fromView(next));
      invalidateSocial(qc);
      toast.success('Saved.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Developer apps</CardTitle>
        <CardDescription>
          Each network signs the newsroom in through an app you create on its
          developer site. Register the callback address shown for it exactly,
          then enter the app’s id and secret here. Secrets are stored
          encrypted and never shown again.
          {view.updatedAt && ` Last changed ${formatDateTime(view.updatedAt)}.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <AppSection
          network="FACEBOOK"
          title="Meta: Facebook and Instagram"
          app={view.apps.meta}
          idLabel="App ID"
          secretLabel="App secret"
          value={form.meta}
          onChange={(v) => set({ meta: { ...form.meta, ...v } })}
          help={
            <>
              In Meta for Developers, create a Business app with Facebook
              Login for Business. Add the callback address under Valid OAuth
              Redirect URIs, and request <Code>pages_show_list</Code>,{' '}
              <Code>pages_read_engagement</Code>,{' '}
              <Code>pages_manage_posts</Code> and{' '}
              <Code>business_management</Code>, plus{' '}
              <Code>instagram_basic</Code> and{' '}
              <Code>instagram_content_publish</Code> for Instagram. The id and
              secret are under App settings › Basic. Until Meta approves the
              app in App Review, only people with a role on the app can
              connect.
            </>
          }
        >
          <div className="space-y-1.5">
            <Label htmlFor="meta-config">
              Login configuration ID{' '}
              <span className="font-normal text-muted-foreground">
                (optional)
              </span>
            </Label>
            <Input
              id="meta-config"
              value={form.meta.configId}
              onChange={(e) =>
                set({ meta: { ...form.meta, configId: e.target.value } })
              }
              spellCheck={false}
              autoComplete="off"
            />
            <p className="text-xs text-muted-foreground">
              A Facebook Login for Business configuration, used instead of the
              permission list.
            </p>
          </div>
          <SwitchRow
            id="meta-instagram"
            checked={form.meta.instagram}
            onChange={(v) => set({ meta: { ...form.meta, instagram: v } })}
            label="Instagram accounts"
            hint="Offer the Instagram professional accounts linked to the Pages when connecting."
          />
        </AppSection>

        <AppSection
          network="X"
          title="X"
          app={view.apps.x}
          idLabel="OAuth 2.0 Client ID"
          secretLabel="OAuth 2.0 Client secret"
          value={form.x}
          onChange={(v) => set({ x: { ...form.x, ...v } })}
          help={
            <>
              In the X developer console, create an app and set up user
              authentication: OAuth 2.0, type Web App, permissions Read and
              write. Add the callback address and copy the OAuth 2.0 Client ID
              and secret. Posting uses pay-per-use API credits, about $0.20
              for each post with a link, so keep the account’s daily limit in
              mind.
            </>
          }
        />

        <AppSection
          network="LINKEDIN"
          title="LinkedIn"
          app={view.apps.linkedin}
          idLabel="Client ID"
          secretLabel="Client secret"
          value={form.linkedin}
          onChange={(v) => set({ linkedin: { ...form.linkedin, ...v } })}
          help={
            <>
              In the LinkedIn Developer Portal, create an app linked to your
              company page, add the products Sign In with LinkedIn using
              OpenID Connect and Share on LinkedIn, and add the callback
              address under Authorized redirect URLs. That posts as your own
              profile. Company pages need a second app with only the
              Community Management API, which LinkedIn reviews; once it’s
              approved, enter that app here instead and switch Company pages
              on. LinkedIn sign-ins last 60 days unless LinkedIn gives the app
              refresh tokens; the account then shows when to connect it
              again.
            </>
          }
        >
          <SwitchRow
            id="li-orgs"
            checked={form.linkedin.organizations}
            onChange={(v) =>
              set({ linkedin: { ...form.linkedin, organizations: v } })
            }
            label="Company pages"
            hint="On: the app above must be one LinkedIn approved for its Community Management API (an app with no other products); it posts to your company pages and your own profile. Off: your own profile only."
          />
        </AppSection>

        <AppSection
          network="THREADS"
          title="Threads"
          app={view.apps.threads}
          idLabel="Threads app ID"
          secretLabel="Threads app secret"
          value={form.threads}
          onChange={(v) => set({ threads: { ...form.threads, ...v } })}
          help={
            <>
              In Meta for Developers, create an app with the Access the
              Threads API use case, with <Code>threads_basic</Code> and{' '}
              <Code>threads_content_publish</Code>. Add the callback address
              as a redirect callback URL, and copy the Threads app ID and
              secret (not the Facebook ones).
            </>
          }
        />

        <SwitchRow
          id="utm"
          checked={form.utm}
          onChange={(v) => set({ utm: v })}
          label="Tag story links for analytics"
          hint="Adds utm_source (the network) and utm_medium=social, so website analytics show where readers came from."
        />

        <div className="flex items-center justify-end gap-2">
          {dirty && (
            <Button
              variant="outline"
              onClick={() => setForm(fromView(view))}
              disabled={busy}
            >
              Discard changes
            </Button>
          )}
          <Button onClick={() => void save()} disabled={busy || !dirty}>
            {busy && <Loader2 className="animate-spin" />}
            Save developer apps
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function Code({ children }: { children: React.ReactNode }) {
  return <code className="font-mono text-[0.8em]">{children}</code>;
}

function SwitchRow({
  id,
  checked,
  onChange,
  label,
  hint,
}: {
  id: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <Label htmlFor={id} className="flex-col items-start gap-0.5 font-normal">
        {label}
        <span className="text-xs text-muted-foreground">{hint}</span>
      </Label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

function appState(app: SocialAppView): { label: string; className: string } {
  if (app.secretProblem) {
    return { label: 'Enter the secret again', className: 'text-destructive' };
  }
  if (app.ready) return { label: 'Ready', className: 'text-success' };
  if (app.id && !app.hasSecret) {
    return { label: 'Secret missing', className: 'text-warning' };
  }
  return { label: 'Not set up', className: 'text-muted-foreground' };
}

function AppSection({
  network,
  title,
  app,
  idLabel,
  secretLabel,
  value,
  onChange,
  help,
  children,
}: {
  network: SocialNetwork;
  title: string;
  app: SocialAppView;
  idLabel: string;
  secretLabel: string;
  value: AppForm;
  onChange: (v: Partial<AppForm>) => void;
  help: React.ReactNode;
  children?: React.ReactNode;
}) {
  const state = appState(app);
  const key = network.toLowerCase();
  return (
    <section
      className="space-y-3 rounded-lg border p-4"
      aria-labelledby={`app-${key}`}
    >
      <div className="flex items-center gap-3">
        <NetworkMark network={network} />
        <div className="min-w-0">
          <h3 id={`app-${key}`} className="text-sm font-medium">
            {title}
          </h3>
          <p className={cn('text-xs font-medium', state.className)}>
            {state.label}
          </p>
        </div>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">{help}</p>
      {app.redirectUris.map((uri) => (
        <CopyLine key={uri} label="Callback address" value={uri} />
      ))}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`${key}-id`}>{idLabel}</Label>
          <Input
            id={`${key}-id`}
            value={value.id}
            onChange={(e) => onChange({ id: e.target.value })}
            spellCheck={false}
            autoComplete="off"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${key}-secret`}>{secretLabel}</Label>
          <Input
            id={`${key}-secret`}
            type="password"
            value={value.secret}
            onChange={(e) => onChange({ secret: e.target.value })}
            placeholder={
              app.hasSecret && !app.secretProblem
                ? 'Saved. Leave blank to keep it.'
                : ''
            }
            spellCheck={false}
            autoComplete="new-password"
          />
        </div>
      </div>
      {app.secretProblem && (
        <p className="text-xs text-destructive">{app.secretProblem}</p>
      )}
      {app.id && !value.id.trim() && (
        <p className="text-xs text-warning">
          Saving with no id removes this app. Its connected accounts keep
          posting until their sign-ins need renewing.
        </p>
      )}
      {children}
    </section>
  );
}

function CopyLine({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('Couldn’t copy. Select the address and copy it by hand.');
    }
  }
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium">{label}</p>
      <div className="flex items-center gap-2 rounded-md border bg-muted/40 py-1 pr-1 pl-3">
        <span className="min-w-0 flex-1 font-mono text-xs break-all select-all">
          {value}
        </span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => void copy()}
          aria-label={`Copy ${label.toLowerCase()}`}
        >
          {copied ? <Check /> : <Copy />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </div>
  );
}
