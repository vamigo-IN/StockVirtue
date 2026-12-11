'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Loader2, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { NetworkMark, startConnect } from '@/components/portal/social';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, errorMessage } from '@/portal/api';
import { invalidateSocial } from '@/portal/queries';
import type {
  SocialAccount,
  SocialAccountsView,
  SocialConnectSlug,
  SocialNetwork,
} from '@/portal/types';

interface Option {
  key: SocialConnectSlug | 'telegram';
  network: SocialNetwork;
  label: string;
  /** The developer app it signs in through (Developer apps below). */
  app?: string;
}

const OPTIONS: Option[] = [
  { key: 'facebook', network: 'FACEBOOK', label: 'Facebook Page', app: 'Meta' },
  { key: 'x', network: 'X', label: 'X', app: 'X' },
  { key: 'linkedin', network: 'LINKEDIN', label: 'LinkedIn', app: 'LinkedIn' },
  { key: 'threads', network: 'THREADS', label: 'Threads', app: 'Threads' },
  { key: 'telegram', network: 'TELEGRAM', label: 'Telegram channel' },
];

function hint(o: Option, ready: SocialAccountsView['ready']): string {
  switch (o.key) {
    case 'facebook':
      return ready.instagram
        ? 'Your Pages, and the Instagram professional accounts linked to them.'
        : 'Your Pages. (Instagram is switched off under Developer apps.)';
    case 'x':
      return 'Each post with a link uses about $0.20 of X API credit.';
    case 'linkedin':
      return 'Your profile, and company pages you administer if the app is approved for them.';
    case 'threads':
      return 'A Threads profile.';
    case 'telegram':
      return 'Through a bot you make an administrator of the channel.';
  }
}

/** Connecting accounts (social.manage). */
export function ConnectCard({
  ready,
  onTelegram,
}: {
  ready: SocialAccountsView['ready'];
  onTelegram: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);

  async function connect(o: Option) {
    if (o.key === 'telegram') {
      onTelegram();
      return;
    }
    setBusy(o.key);
    try {
      // The browser leaves for the network's sign-in and comes back to
      // /admin/connect/<network>.
      await startConnect(o.key);
    } catch (err) {
      toast.error(errorMessage(err));
      setBusy(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Connect an account</CardTitle>
        <CardDescription>
          You sign in on the network and choose what to connect. The newsroom
          keeps only the sign-in, never your password. Signing in to an
          account that’s already connected renews it.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {OPTIONS.map((o) => {
            const canConnect = o.key === 'telegram' || ready[o.key];
            return (
              <li
                key={o.key}
                className="flex items-start gap-3 rounded-lg border p-3"
              >
                <NetworkMark network={o.network} />
                <div className="min-w-0 flex-1 space-y-2">
                  <div>
                    <p className="text-sm font-medium">{o.label}</p>
                    <p className="text-xs text-muted-foreground">
                      {canConnect
                        ? hint(o, ready)
                        : `Add the ${o.app} developer app below first.`}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void connect(o)}
                    disabled={!canConnect || busy !== null}
                  >
                    {busy === o.key ? (
                      <Loader2 className="animate-spin" />
                    ) : (
                      <Plus />
                    )}
                    Connect
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

/**
 * A Telegram channel: a bot token from @BotFather and the channel. Open
 * while `channel` isn't null (prefilled when reconnecting one).
 */
export function TelegramDialog({
  channel,
  onClose,
}: {
  channel: string | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const open = channel !== null;
  const [token, setToken] = useState('');
  const [chat, setChat] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setToken('');
      setChat(channel ?? '');
    }
  }, [open, channel]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const a = await api<SocialAccount>('staff/social/telegram', {
        method: 'POST',
        body: { botToken: token.trim(), channel: chat.trim() },
      });
      invalidateSocial(qc);
      toast.success(`Connected ${a.name}. New stories are posted there.`);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={(e) => void submit(e)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Connect a Telegram channel</DialogTitle>
            <DialogDescription asChild>
              <ol className="list-decimal space-y-1 pl-4">
                <li>
                  In Telegram, open @BotFather, send /newbot and follow the
                  steps. It gives you the bot’s token.
                </li>
                <li>
                  In the channel’s settings, add the bot as an administrator
                  that can post messages.
                </li>
                <li>Enter the token and the channel here.</li>
              </ol>
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="tg-token">Bot token</Label>
            <Input
              id="tg-token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="123456789:AA…"
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="tg-channel">Channel</Label>
            <Input
              id="tg-channel"
              spellCheck={false}
              value={chat}
              onChange={(e) => setChat(e.target.value)}
              placeholder="@yourchannel or https://t.me/yourchannel"
              required
            />
            <p className="text-xs text-muted-foreground">
              A private channel: its numeric id, such as -1001234567890.
            </p>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !token || !chat}>
              {busy && <Loader2 className="animate-spin" />}
              Connect
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
