'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Clock,
  MailCheck,
  MailX,
  RotateCw,
  TimerOff,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  EmptyState,
  PageHeader,
  QueryError,
  RowsSkeleton,
  StatCard,
} from '@/components/portal/common';
import { usePortalMe } from '@/components/portal/PortalShell';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { can } from '@/portal/access';
import { api, errorMessage } from '@/portal/api';
import { formatCount, formatDateTime, timeAgo } from '@/portal/format';
import {
  type EmailLogFilters,
  useEmailLog,
  useEmailSummary,
} from '@/portal/queries';
import type { EmailLogRow, EmailLogStatus } from '@/portal/types';

const STATUSES: Record<EmailLogStatus, { label: string; style: string }> = {
  QUEUED: { label: 'Queued', style: 'border-warning/40 text-warning' },
  SENT: {
    label: 'Delivered',
    style: 'border-success/30 bg-success/10 text-success',
  },
  DIRECT_SENT: {
    label: 'Delivered (direct)',
    style: 'border-success/30 bg-success/10 text-success',
  },
  FAILED: {
    label: 'Failed',
    style: 'border-destructive/40 bg-destructive/10 text-destructive',
  },
  DROPPED: { label: 'Dropped (expired)', style: 'text-muted-foreground' },
};

const REQUESTED_BY: Record<EmailLogRow['requestedBy']['type'], string> = {
  staff: 'Staff',
  user: 'App user',
  console: 'Admin console',
  system: 'System',
};

const ALL = 'all';
const YMD = /^\d{4}-\d{2}-\d{2}$/;

function readFilters(params: URLSearchParams) {
  const day = (k: string) => {
    const v = params.get(k) ?? '';
    return YMD.test(v) ? v : '';
  };
  return {
    status: params.get('status') ?? ALL,
    kind: params.get('kind') ?? ALL,
    lane: params.get('lane') ?? ALL,
    from: day('from'),
    to: day('to'),
    q: params.get('q') ?? '',
  };
}

/**
 * Every email the API sends, from the moment it is asked for: queued,
 * delivered, failed after its retries, or (codes) dropped because it
 * expired while waiting. Failed bulk email can be retried here; code
 * emails and invitations lost their content when they failed and go again
 * from where they started.
 */
export function EmailDeliveryView() {
  const me = usePortalMe();
  const qc = useQueryClient();
  const router = useRouter();
  const params = useSearchParams();
  const [filters, setFilters] = useState(() => readFilters(params));
  const [text, setText] = useState(filters.q);
  const [page, setPage] = useState(1);
  const [retrying, setRetrying] = useState<string | null>(null);
  const canRetry = can(me, 'mail.manage');

  useEffect(() => {
    const t = setTimeout(
      () => setFilters((f) => ({ ...f, q: text.trim().toLowerCase() })),
      300,
    );
    return () => clearTimeout(t);
  }, [text]);
  useEffect(() => setPage(1), [filters]);
  // Keep the address in step, so a filtered view can be linked to.
  useEffect(() => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) {
      if (v && v !== ALL) sp.set(k, v);
    }
    router.replace(`/admin/email${sp.size ? `?${sp.toString()}` : ''}`, {
      scroll: false,
    });
  }, [filters, router]);

  const query: EmailLogFilters = {
    ...(filters.status !== ALL ? { status: filters.status } : {}),
    ...(filters.kind !== ALL ? { kind: filters.kind } : {}),
    ...(filters.lane !== ALL ? { lane: filters.lane } : {}),
    ...(filters.from ? { from: filters.from } : {}),
    ...(filters.to ? { to: filters.to } : {}),
    ...(filters.q ? { q: filters.q } : {}),
    page,
  };
  const summary = useEmailSummary();
  const log = useEmailLog(query);
  const set = (k: keyof typeof filters) => (v: string) =>
    setFilters((f) => ({ ...f, [k]: v }));

  async function retry(row: EmailLogRow) {
    setRetrying(row.id);
    try {
      await api(`staff/mail/deliveries/${row.id}/retry`, { method: 'POST' });
      toast.success(
        `Queued again: ${row.label.toLowerCase()} to ${row.recipient}.`,
      );
      void qc.invalidateQueries({ queryKey: ['mail'] });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setRetrying(null);
    }
  }

  const s = summary.data;
  const week = (n: number | undefined) =>
    n === undefined ? undefined : `${formatCount(n)} in 7 days`;

  return (
    <>
      <PageHeader
        title="Email delivery"
        description="Every email we send, from the moment it’s asked for: queued, delivered, or failed after its automatic retries. Failed emails can be retried here unless they held a one-time code or an invitation link; those are sent again from where they started, with a fresh code or link."
      />

      {summary.error ? (
        <QueryError
          error={summary.error}
          onRetry={() => void summary.refetch()}
        />
      ) : (
        <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard
            label="Delivered, 24 h"
            value={s ? formatCount(s.last24h.sent) : '—'}
            hint={week(s?.last7d.sent)}
            icon={CheckCircle2}
          />
          <StatCard
            label="Waiting or retrying"
            value={s ? formatCount(s.last24h.queued) : '—'}
            hint={week(s?.last7d.queued)}
            icon={Clock}
            tone={s && s.last24h.queued > 0 ? 'warning' : 'default'}
          />
          <button
            type="button"
            className="rounded-xl text-left focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
            onClick={() => set('status')('FAILED')}
            aria-label="Show failed emails"
          >
            <StatCard
              label="Failed, 24 h"
              value={s ? formatCount(s.last24h.failed) : '—'}
              hint={week(s?.last7d.failed)}
              icon={MailX}
              tone={s && s.last24h.failed > 0 ? 'danger' : 'default'}
            />
          </button>
          <StatCard
            label="Codes dropped, 24 h"
            value={s ? formatCount(s.last24h.dropped) : '—'}
            hint={
              s
                ? `${formatCount(s.last7d.dropped)} in 7 days · expired while waiting`
                : undefined
            }
            icon={TimerOff}
          />
        </div>
      )}

      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <div className="space-y-1.5 lg:col-span-2">
          <Label htmlFor="email-q">Recipient</Label>
          <Input
            id="email-q"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Search by address"
            autoComplete="off"
          />
        </div>
        <div className="space-y-1.5">
          <Label>Status</Label>
          <Select value={filters.status} onValueChange={set('status')}>
            <SelectTrigger aria-label="Filter by status" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Any status</SelectItem>
              {(Object.keys(STATUSES) as EmailLogStatus[]).map((k) => (
                <SelectItem key={k} value={k}>
                  {STATUSES[k].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label>Kind</Label>
          <Select value={filters.kind} onValueChange={set('kind')}>
            <SelectTrigger aria-label="Filter by kind" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Every kind</SelectItem>
              {(s?.kinds ?? []).map((k) => (
                <SelectItem key={k.key} value={k.key}>
                  {k.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label>Lane</Label>
          <Select value={filters.lane} onValueChange={set('lane')}>
            <SelectTrigger aria-label="Filter by lane" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Both lanes</SelectItem>
              <SelectItem value="priority">One-time codes</SelectItem>
              <SelectItem value="bulk">Everything else</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1.5">
            <Label htmlFor="email-from">From</Label>
            <Input
              id="email-from"
              type="date"
              value={filters.from}
              max={filters.to || undefined}
              onChange={(e) => set('from')(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="email-to">To</Label>
            <Input
              id="email-to"
              type="date"
              value={filters.to}
              min={filters.from || undefined}
              onChange={(e) => set('to')(e.target.value)}
            />
          </div>
        </div>
      </div>

      {log.error ? (
        <QueryError error={log.error} onRetry={() => void log.refetch()} />
      ) : !log.data ? (
        <RowsSkeleton />
      ) : log.data.items.length === 0 ? (
        <EmptyState icon={MailCheck} title="No emails match">
          Emails are kept here 30 days once delivered, 90 when they failed.
        </EmptyState>
      ) : (
        <>
          <Card className="overflow-hidden py-0">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <TableHead className="pl-4">Email</TableHead>
                  <TableHead>To</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden lg:table-cell">
                    Last error
                  </TableHead>
                  <TableHead className="hidden md:table-cell">
                    Asked by
                  </TableHead>
                  <TableHead className="pr-4 text-right">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {log.data.items.map((row) => (
                  <DeliveryRow
                    key={row.id}
                    row={row}
                    canRetry={canRetry}
                    retrying={retrying === row.id}
                    onRetry={() => void retry(row)}
                  />
                ))}
              </TableBody>
            </Table>
          </Card>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 text-sm">
            <span className="text-muted-foreground tabular-nums">
              {formatCount(log.data.total)} email
              {log.data.total === 1 ? '' : 's'}
            </span>
            {log.data.totalPages > 1 && (
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => setPage(page - 1)}
                >
                  Newer
                </Button>
                <span className="text-muted-foreground tabular-nums">
                  Page {page} of {log.data.totalPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page >= log.data.totalPages}
                  onClick={() => setPage(page + 1)}
                >
                  Older
                </Button>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}

function DeliveryRow({
  row,
  canRetry,
  retrying,
  onRetry,
}: {
  row: EmailLogRow;
  canRetry: boolean;
  retrying: boolean;
  onRetry: () => void;
}) {
  const status = STATUSES[row.status];
  const failed = row.status === 'FAILED' || row.status === 'DROPPED';
  return (
    <TableRow className="align-top">
      <TableCell className="pl-4">
        <p className="font-medium">{row.label}</p>
        {row.subject && (
          <p className="max-w-xs truncate text-xs text-muted-foreground">
            {row.subject}
          </p>
        )}
        <p
          className="text-xs text-muted-foreground"
          title={formatDateTime(row.createdAt)}
        >
          {timeAgo(row.createdAt)} ·{' '}
          {row.lane === 'priority' ? 'code lane' : 'bulk lane'}
        </p>
      </TableCell>
      <TableCell className="max-w-48 text-sm break-all">
        {row.recipient}
      </TableCell>
      <TableCell>
        <Badge variant="outline" className={cn('font-medium', status.style)}>
          {status.label}
        </Badge>
        <p className="mt-1 text-xs text-muted-foreground tabular-nums">
          {row.attempts === 0
            ? 'Not tried yet'
            : `Try ${row.attempts} of ${row.maxAttempts}`}
        </p>
      </TableCell>
      <TableCell className="hidden max-w-xs lg:table-cell">
        {row.lastError ? (
          <p
            className={cn(
              'line-clamp-3 text-xs',
              failed ? 'text-destructive' : 'text-muted-foreground',
            )}
            title={row.lastError}
          >
            {row.lastError}
          </p>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        )}
      </TableCell>
      <TableCell className="hidden text-sm md:table-cell">
        {row.requestedBy.name ?? REQUESTED_BY[row.requestedBy.type]}
      </TableCell>
      <TableCell className="pr-4 text-right">
        {row.status === 'FAILED' && row.retryable && canRetry ? (
          <Button
            variant="outline"
            size="sm"
            disabled={retrying}
            onClick={onRetry}
          >
            <RotateCw /> {retrying ? 'Queuing…' : 'Retry'}
          </Button>
        ) : failed && row.source ? (
          row.source.href ? (
            <Link
              href={row.source.href}
              className="text-xs font-medium text-primary hover:underline"
              title={row.retryBlockedReason ?? undefined}
            >
              {row.source.label}
            </Link>
          ) : (
            <span
              className="text-xs text-muted-foreground"
              title={row.retryBlockedReason ?? undefined}
            >
              {row.source.label}
            </span>
          )
        ) : row.status === 'FAILED' && row.retryBlockedReason ? (
          <span className="text-xs text-muted-foreground">
            {row.retryBlockedReason}
          </span>
        ) : null}
      </TableCell>
    </TableRow>
  );
}
