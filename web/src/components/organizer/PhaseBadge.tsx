import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { PHASE_LABELS } from '@/organizer/format';
import type { Phase } from '@/organizer/types';

const TONE: Record<Phase, string> = {
  upcoming: 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300',
  live: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  ended: 'border-border bg-muted text-muted-foreground',
  cancelled: 'border-destructive/30 bg-destructive/10 text-destructive',
};

export function PhaseBadge({ phase }: { phase: Phase }) {
  return (
    <Badge variant="outline" className={cn('font-semibold', TONE[phase])}>
      {phase === 'live' && (
        <span
          aria-hidden
          className="size-1.5 animate-pulse rounded-full bg-emerald-500"
        />
      )}
      {PHASE_LABELS[phase]}
    </Badge>
  );
}
