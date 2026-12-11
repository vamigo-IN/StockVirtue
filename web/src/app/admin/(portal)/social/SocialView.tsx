'use client';

import { useState } from 'react';
import {
  PageHeader,
  QueryError,
  RowsSkeleton,
} from '@/components/portal/common';
import { usePortalMe } from '@/components/portal/PortalShell';
import { can } from '@/portal/access';
import { useSocialAccounts } from '@/portal/queries';
import { AccountsCard } from './AccountsCard';
import { ConnectCard, TelegramDialog } from './ConnectCard';
import { DeveloperApps } from './DeveloperApps';
import { PostLog } from './PostLog';

/**
 * Website › Social media: the connected accounts, connecting more, the
 * developer apps they sign in through (Super Admins) and what was posted.
 * Stories go out by themselves (backend/src/social, the worker's sweep).
 */
export function SocialView() {
  const me = usePortalMe();
  const manage = can(me, 'social.manage');
  const accounts = useSocialAccounts();
  // The Telegram dialog, with the channel to fill in (reconnecting one).
  const [telegram, setTelegram] = useState<string | null>(null);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Social media"
        description="New stories go out to these accounts by themselves, a minute after they’re published: the story’s meta description as the text, its tags as hashtags, and its link, which shows the story’s picture and headline. A story’s editor can switch this off for it, or share it again."
      />

      {accounts.error ? (
        <QueryError
          error={accounts.error}
          onRetry={() => void accounts.refetch()}
        />
      ) : !accounts.data ? (
        <RowsSkeleton rows={3} />
      ) : (
        <>
          <AccountsCard
            accounts={accounts.data.accounts}
            manage={manage}
            onTelegram={setTelegram}
          />
          {manage && (
            <ConnectCard
              ready={accounts.data.ready}
              onTelegram={() => setTelegram('')}
            />
          )}
        </>
      )}

      <PostLog />

      {manage && <DeveloperApps />}

      <TelegramDialog
        channel={telegram}
        onClose={() => setTelegram(null)}
      />
    </div>
  );
}
