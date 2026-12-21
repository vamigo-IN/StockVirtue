import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { BandHead } from '@/components/site/BandHead';
import s from '@/components/site/site.module.css';
import { CheckForm } from '@/components/site/tournaments/CheckForm';
import t from '@/components/site/tournaments/tournaments.module.css';
import { pageMetadata } from '@/lib/metadata';
import { cn } from '@/lib/utils';
import { tidyCode } from '@/tournaments/api';

type Props = { searchParams: Promise<{ code?: string | string[] }> };

export async function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    title: 'Check a certificate',
    description:
      'Check that a StockVirtue tournament certificate is real: type its code, or scan the QR code on it.',
    path: '/certificate',
    noindex: true,
  });
}

/**
 * stockvirtue.com/certificate: type a tournament certificate's code. A code
 * that could be one goes on to its own page (/certificate/<code>), which
 * the QR code on every certificate opens directly.
 */
export default async function CertificateCheckPage({ searchParams }: Props) {
  const { code } = await searchParams;
  const typed = (Array.isArray(code) ? code[0] : code)?.trim().slice(0, 60) ?? '';
  const tidy = typed ? tidyCode(typed) : null;
  if (tidy) redirect(`/certificate/${tidy}`);
  return (
    <>
      <BandHead
        title="Check a certificate"
        lead="Everyone in a tournament hosted on StockVirtue gets a certificate. Here you can check that one is real, and whose it is."
      />
      <div className={s.section}>
        <div className="sv-container">
          <CheckForm
            value={typed}
            problem={
              typed ? 'A code has 12 letters and numbers, like 7K2M-9QXR-4TWA.' : undefined
            }
          />
          <p className={cn('t-body text-fg-2', s.measure, t.more)}>
            Or scan the QR code on the certificate with a phone’s camera. It opens the same
            answer. Make sure the page is on stockvirtue.com.
          </p>
        </div>
      </div>
    </>
  );
}
