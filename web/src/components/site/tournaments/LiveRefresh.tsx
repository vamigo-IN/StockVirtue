'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/**
 * Keeps a live tournament's standings moving: asks for the page again every
 * minute while the tab is in front. The server answers from its own copy,
 * redrawn at most once a minute, however many people watch.
 */
export function LiveRefresh() {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') router.refresh();
    }, 60_000);
    return () => clearInterval(id);
  }, [router]);
  return null;
}
