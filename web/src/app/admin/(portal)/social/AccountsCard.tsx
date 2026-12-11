'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  Ellipsis,
  Loader2,
  RefreshCw,
  Settings2,
  Share2,
  ShieldCheck,
  Unplug,
} from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog, EmptyState } from '@/components/portal/common';
import {
  AccountStatusBadge,
  accountHandle,
  CONNECT_SLUG,
  NetworkMark,
  startConnect,
} from '@/components/portal/social';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { api, errorMessage } from '@/portal/api';
import { formatDate, formatDateTime, timeAgo } from '@/portal/format';
import { invalidateSocial } from '@/portal/queries';
import type {
  SocialAccount,
  SocialAccountSettings,
  SocialStoryChoice,
} from '@/portal/types';

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

/** "Facebook Page", "LinkedIn company page", "Telegram channel"… */
function kindLabel(a: SocialAccount): string {
  switch (a.network) {
    case 'FACEBOOK':
      return 'Facebook Page';
    case 'LINKEDIN':
      return a.externalId.startsWith('urn:li:organization:')
        ? 'LinkedIn company page'
        : 'LinkedIn profile';
    case 'TELEGRAM':
      return 'Telegram channel';
    default:
      return a.networkLabel;
  }
}

function signInLine(a: SocialAccount): string {
  const connected = `Connected ${formatDate(a.connectedAt)}${a.connectedBy ? ` by ${a.connectedBy}` : ''}`;
  if (!a.tokenExpiresAt) return `${connected}. Its sign-in doesn’t run out.`;
  if (new Date(a.tokenExpiresAt).getTime() <= Date.now()) {
    return `${connected}. Its sign-in ran out ${formatDate(a.tokenExpiresAt)}.`;
  }
  if (a.renews) return `${connected}. Its sign-in renews itself.`;
  return `${connected}. ${kindLabel(a)} sign-ins last 60 days: connect it again before ${formatDate(a.tokenExpiresAt)}.`;
}

function postingLine(a: SocialAccount): string {
  const s = a.settings;
  const parts = [
    s.stories === 'ALL' ? 'Every new story' : 'Newsroom stories only',
    s.hashtags === 0 ? 'no hashtags' : plural(s.hashtags, 'hashtag'),
    `up to ${s.dailyLimit} a day (${a.postedToday} today)`,
  ];
  return `${parts.join(' · ')}.`;
}

export function AccountsCard({
  accounts,
  manage,
  onTelegram,
}: {
  accounts: SocialAccount[];
  manage: boolean;
  /** Opens the Telegram dialog for this channel. */
  onTelegram: (channel: string) => void;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<SocialAccount | null>(null);
  const [removing, setRemoving] = useState<SocialAccount | null>(null);

  async function setAutoPost(a: SocialAccount, on: boolean) {
    setBusy(a.id);
    try {
      await api<SocialAccount>(`staff/social/accounts/${a.id}`, {
        method: 'PATCH',
        body: { autoPost: on },
      });
      invalidateSocial(qc);
      toast.success(
        on
          ? `${a.name} posts stories published from now on.`
          : `${a.name} won’t post new stories by itself.`,
      );
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function check(a: SocialAccount) {
    setBusy(a.id);
    try {
      const res = await api<{ ok: boolean; message: string }>(
        `staff/social/accounts/${a.id}/check`,
        { method: 'POST' },
      );
      if (res.ok) toast.success(res.message);
      else toast.error(res.message);
      invalidateSocial(qc);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function reconnect(a: SocialAccount) {
    const slug = CONNECT_SLUG[a.network];
    if (!slug) {
      onTelegram(a.username ? `@${a.username}` : a.externalId);
      return;
    }
    setBusy(a.id);
    try {
      await startConnect(slug);
    } catch (err) {
      toast.error(errorMessage(err));
      setBusy(null);
    }
  }

  async function disconnect(a: SocialAccount) {
    await api(`staff/social/accounts/${a.id}`, { method: 'DELETE' });
    invalidateSocial(qc);
    toast.success(`${a.name} was disconnected.`);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Accounts</CardTitle>
        <CardDescription>
          {manage
            ? 'Where new stories are posted. Switch an account off to stop its automatic posts; “Share now” in a story still reaches it.'
            : 'Where new stories are posted. A Super Admin connects and sets them up.'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {accounts.length === 0 ? (
          <EmptyState icon={Share2} title="No accounts connected yet">
            {manage
              ? 'Connect one below. Each network’s developer app goes in first, under Developer apps.'
              : 'Nothing is posted until a Super Admin connects one.'}
          </EmptyState>
        ) : (
          <ul className="divide-y rounded-lg border">
            {accounts.map((a) => {
              const handle = accountHandle(a);
              const working = busy === a.id;
              return (
                <li
                  key={a.id}
                  className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start"
                  data-account-status={a.status}
                >
                  <NetworkMark network={a.network} />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      {a.profileUrl ? (
                        <a
                          href={a.profileUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-medium hover:underline"
                        >
                          {a.name}
                        </a>
                      ) : (
                        <span className="font-medium">{a.name}</span>
                      )}
                      {handle && handle !== a.name && (
                        <span className="text-sm text-muted-foreground">
                          {handle}
                        </span>
                      )}
                      <span className="text-xs text-muted-foreground">
                        {kindLabel(a)}
                      </span>
                      <AccountStatusBadge status={a.status} />
                    </div>
                    {a.problem && (
                      <p className="text-xs break-words text-destructive">
                        {a.problem}
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground">
                      {a.autoPost
                        ? postingLine(a)
                        : 'Doesn’t post new stories by itself.'}
                      {a.limits.needsPicture &&
                        ' Stories without a picture are skipped.'}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {a.lastPostedAt ? (
                        <span title={formatDateTime(a.lastPostedAt)}>
                          Last post {timeAgo(a.lastPostedAt)}.{' '}
                        </span>
                      ) : (
                        'Nothing posted yet. '
                      )}
                      {signInLine(a)}
                    </p>
                  </div>
                  {manage && (
                    <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
                      {a.status === 'NEEDS_RECONNECT' ? (
                        <Button
                          size="sm"
                          onClick={() => void reconnect(a)}
                          disabled={working}
                        >
                          {working ? (
                            <Loader2 className="animate-spin" />
                          ) : (
                            <RefreshCw />
                          )}
                          Connect again
                        </Button>
                      ) : (
                        <div className="flex items-center gap-2">
                          <Switch
                            id={`auto-${a.id}`}
                            checked={a.autoPost}
                            disabled={working}
                            onCheckedChange={(v) => void setAutoPost(a, v)}
                          />
                          <Label
                            htmlFor={`auto-${a.id}`}
                            className="text-sm font-normal"
                          >
                            Posts new stories
                          </Label>
                        </div>
                      )}
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="size-8"
                            aria-label={`More for ${a.name}`}
                            disabled={working}
                          >
                            <Ellipsis />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-52">
                          <DropdownMenuItem onSelect={() => setEditing(a)}>
                            <Settings2 /> What it posts
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => void check(a)}>
                            <ShieldCheck /> Check the sign-in
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() => void reconnect(a)}
                          >
                            <RefreshCw /> Connect again
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            variant="destructive"
                            onSelect={() => setRemoving(a)}
                          >
                            <Unplug /> Disconnect
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>

      {editing && (
        <SettingsDialog account={editing} onClose={() => setEditing(null)} />
      )}

      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Disconnect ${removing?.name ?? 'this account'}?`}
        description={
          <>
            <p>
              Its sign-in is deleted here and nothing more is posted to it.
              Posts waiting to go out are dropped. What was already posted
              stays on {removing?.networkLabel ?? 'the network'}, and in the
              post log.
            </p>
            <p>
              To remove the app’s access completely, also remove it in the
              account’s own settings on {removing?.networkLabel ?? 'the network'}.
            </p>
          </>
        }
        confirmLabel="Disconnect"
        destructive
        onConfirm={() => (removing ? disconnect(removing) : Promise.resolve())}
      />
    </Card>
  );
}

/** Hashtag notes per network (backend social-config.ts NETWORK_RULES). */
const HASHTAG_NOTES: Partial<Record<SocialAccount['network'], string>> = {
  X: 'Each one takes room from the 280 characters; they’re left out before the description gets too short.',
  INSTAGRAM: 'Instagram allows up to 5.',
  THREADS: 'Threads takes one topic tag.',
};

function SettingsDialog({
  account,
  onClose,
}: {
  account: SocialAccount;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [stories, setStories] = useState<SocialStoryChoice>(
    account.settings.stories,
  );
  const [hashtags, setHashtags] = useState(String(account.settings.hashtags));
  const [limit, setLimit] = useState(String(account.settings.dailyLimit));
  const [busy, setBusy] = useState(false);
  const max = account.limits.maxDailyLimit;
  const limitValue = Number(limit);
  const limitOk =
    Number.isInteger(limitValue) && limitValue >= 1 && limitValue <= max;

  async function save() {
    if (!limitOk) return;
    setBusy(true);
    try {
      const settings: SocialAccountSettings = {
        stories,
        hashtags: Number(hashtags),
        dailyLimit: limitValue,
      };
      await api<SocialAccount>(`staff/social/accounts/${account.id}`, {
        method: 'PATCH',
        body: { settings },
      });
      invalidateSocial(qc);
      toast.success('Saved.');
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>What {account.name} posts</DialogTitle>
          <DialogDescription>
            For the stories it posts by itself. “Share now” in a story picks
            accounts by hand and has no daily limit.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-5">
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">Stories</legend>
            <RadioGroup
              value={stories}
              onValueChange={(v) => setStories(v as SocialStoryChoice)}
            >
              <div className="flex items-start gap-2">
                <RadioGroupItem value="ALL" id="stories-all" />
                <Label
                  htmlFor="stories-all"
                  className="flex-col items-start gap-0.5 font-normal"
                >
                  Every new story
                  <span className="text-xs text-muted-foreground">
                    Including the News Desk’s automatic stories.
                  </span>
                </Label>
              </div>
              <div className="flex items-start gap-2">
                <RadioGroupItem value="NEWSROOM" id="stories-newsroom" />
                <Label
                  htmlFor="stories-newsroom"
                  className="flex-col items-start gap-0.5 font-normal"
                >
                  Newsroom stories only
                  <span className="text-xs text-muted-foreground">
                    Stories written in the portal, not the News Desk’s
                    automatic ones.
                  </span>
                </Label>
              </div>
            </RadioGroup>
          </fieldset>
          <div className="space-y-1.5">
            <Label htmlFor="hashtags">Hashtags</Label>
            <Select value={hashtags} onValueChange={setHashtags}>
              <SelectTrigger id="hashtags" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Array.from(
                  { length: account.limits.maxHashtags + 1 },
                  (_, n) => (
                    <SelectItem key={n} value={String(n)}>
                      {n === 0 ? 'None' : `Up to ${n}`}
                    </SelectItem>
                  ),
                )}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Made from the story’s tags, in order.{' '}
              {HASHTAG_NOTES[account.network] ?? ''}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="daily-limit">Automatic posts a day</Label>
            <Input
              id="daily-limit"
              type="number"
              inputMode="numeric"
              min={1}
              max={max}
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
              aria-invalid={!limitOk}
            />
            <p className="text-xs text-muted-foreground">
              1 to {max}, counted per day in India time. Stories past the
              limit aren’t posted.
              {account.network === 'X' &&
                ' Each X post with a link uses about $0.20 of API credit.'}
            </p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={busy || !limitOk}>
            {busy && <Loader2 className="animate-spin" />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
