import type { Metadata } from 'next';
import { BandHead } from '@/components/site/BandHead';
import s from '@/components/site/site.module.css';
import { CheckForm } from '@/components/site/tournaments/CheckForm';
import t from '@/components/site/tournaments/tournaments.module.css';
import { cn } from '@/lib/utils';

// robots: null, as on the general 404 page: Next adds its own noindex.
export const metadata: Metadata = { title: 'No certificate has this code', robots: null };

/** A code no certificate has: most likely mistyped, so it can be typed again. */
export default function CertificateNotFound() {
  return (
    <>
      <BandHead
        title="No certificate has this code"
        lead="Check each letter and number against the certificate and try again. Codes never use 0, 1, I, L or O."
      />
      <div className={s.section}>
        <div className="sv-container">
          <CheckForm />
          <p className={cn('t-body text-fg-2', s.measure, t.more)}>
            If the code is right, StockVirtue didn’t issue the certificate, or its holder has
            closed their account, which removes it.
          </p>
        </div>
      </div>
    </>
  );
}
