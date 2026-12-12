import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { timeAgo } from '@/portal/format';
import type { ArticleGoogleBadge } from '@/portal/types';

/**
 * "On Google" or "Not on Google": what Search Console said about a
 * published story. Nothing until Google has answered.
 */
export function GoogleIndexBadge({
  google,
  className,
}: {
  google: ArticleGoogleBadge | null | undefined;
  className?: string;
}) {
  if (!google || google.indexed === null) return null;
  const on = google.indexed;
  const title = [
    google.coverageState,
    google.checkedAt ? `checked ${timeAgo(google.checkedAt)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Badge
      variant="outline"
      title={title || undefined}
      className={cn(
        'font-medium',
        on
          ? 'border-success/30 bg-success/10 text-success'
          : 'border-warning/30 bg-warning/10 text-warning',
        className,
      )}
    >
      {on ? 'On Google' : 'Not on Google'}
    </Badge>
  );
}
