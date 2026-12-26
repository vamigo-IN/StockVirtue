import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { LIVE_STATUS_LABEL, type LiveStatus } from '@/portal/live';

const STYLES: Record<LiveStatus, string> = {
  DRAFT: 'border-border bg-muted text-muted-foreground',
  SCHEDULED:
    'border-indigo-500/30 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300',
  LIVE: 'border-destructive/30 bg-destructive/10 text-destructive',
  ENDED: 'border-border bg-muted text-muted-foreground',
};

/**
 * A live blog's status. LIVE carries a pulsing dot while it runs; a live
 * blog past its end time (the scheduler ends it within a minute) reads
 * "Ending".
 */
export function LiveStatusBadge({
  status,
  isRunning,
  className,
}: {
  status: LiveStatus;
  isRunning?: boolean;
  className?: string;
}) {
  const ending = status === 'LIVE' && isRunning === false;
  return (
    <Badge
      variant="outline"
      className={cn('gap-1.5 font-medium', STYLES[status], className)}
    >
      {status === 'LIVE' && !ending ? (
        <span className="relative flex size-2" aria-hidden>
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-destructive opacity-60 motion-reduce:animate-none" />
          <span className="relative inline-flex size-2 rounded-full bg-destructive" />
        </span>
      ) : null}
      {ending ? 'Ending' : LIVE_STATUS_LABEL[status]}
    </Badge>
  );
}
