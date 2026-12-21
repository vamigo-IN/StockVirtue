import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cache, type ReactNode } from 'react';
import { Breadcrumbs } from '@/components/news/blocks';
import { BandHead } from '@/components/site/BandHead';
import s from '@/components/site/site.module.css';
import { Certificate } from '@/components/site/tournaments/Certificate';
import { CheckForm } from '@/components/site/tournaments/CheckForm';
import t from '@/components/site/tournaments/tournaments.module.css';
import { logoSize, pageMetadata } from '@/lib/metadata';
import { getSettings, logoUrl } from '@/lib/settings';
import { cn } from '@/lib/utils';
import { dateOnly } from '@/news/format';
import { checkCertificate, tidyCode } from '@/tournaments/api';
import { achievement, dayRange, ordinal, signedPct } from '@/tournaments/format';
import type { ValidCertificate } from '@/tournaments/types';

type Props = { params: Promise<{ code: string }> };

/** Asked once per visit, for the page and its title together. */
const check = cache(checkCertificate);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { code } = await params;
  const answer = await check(code);
  // null, as on the general 404 page: Next adds its own noindex to it.
  if (answer.state === 'missing') return { title: 'No certificate has this code', robots: null };
  const c = answer.state === 'found' && answer.certificate.valid ? answer.certificate : null;
  const tidy = tidyCode(code);
  return pageMetadata({
    title: c
      ? `${c.name ?? 'A StockVirtue trader'}, ${c.tournament.name}: certificate`
      : 'Check a certificate',
    description: c
      ? `A StockVirtue certificate for ${achievement(c)} in ${c.tournament.name}, hosted by ${c.organizer.name}.`
      : 'Check that a StockVirtue tournament certificate is real.',
    path: tidy ? `/certificate/${tidy}` : '/certificate',
    noindex: true,
  });
}

const CHECK_PAGE = { name: 'Check a certificate', href: '/certificate' };

/**
 * A certificate's own page, where its QR code leads (owner, 18 Dec 2026). It
 * says whether the certificate is genuine, and shows it, so a changed or
 * copied one stands out. Asked of the API on every visit, because one can be
 * withdrawn.
 */
export default async function CertificatePage({ params }: Props) {
  const { code } = await params;
  const [answer, settings] = await Promise.all([check(code), getSettings()]);
  if (answer.state === 'missing') notFound();
  if (answer.state === 'unavailable') {
    return (
      <Message
        title="We can’t check it right now"
        lead="This says nothing about the certificate. Please try again in a few minutes."
        code={tidyCode(code) ?? ''}
      />
    );
  }
  const c = answer.certificate;
  if (!c.valid) {
    return (
      <Message
        title="This certificate is no longer valid"
        lead={`StockVirtue issued it on ${dateOnly(c.issuedAt)}, but the organizer has since taken its holder out of the tournament.`}
        code={c.code}
      />
    );
  }
  const size = logoSize(settings) ?? { width: 567, height: 144 };
  return (
    <>
      <BandHead
        crumbs={<Breadcrumbs items={[CHECK_PAGE, { name: c.code }]} />}
        title="This certificate is genuine"
        lead={`StockVirtue issued it to ${c.name ?? 'a participant'} for ${achievement(c)} in ${c.tournament.name}, hosted by ${c.organizer.name}.`}
      />
      <div className={s.section}>
        <div className={cn('sv-container', t.checkGrid)}>
          <Certificate certificate={c} logo={{ url: logoUrl(settings), ...size }} />
          <section aria-labelledby="cert-says" className={s.card}>
            <h2 id="cert-says" className={s.h3}>
              What it says
            </h2>
            <Facts c={c} />
            <p className={cn('t-body text-fg-2', t.bandLinks)}>
              Compare it with the one you were given: the name and the result must match. It marks
              a result in a game played with virtual money. It isn’t a qualification, or proof of
              real trading or returns.
            </p>
          </section>
        </div>
      </div>
    </>
  );
}

function Facts({ c }: { c: ValidCertificate }) {
  const { tournament, organizer } = c;
  const page = organizer.slug ? `/organizers/${organizer.slug}` : null;
  const link = (href: string | null, text: string): ReactNode =>
    href ? (
      <Link href={href} className={s.link} prefetch={false}>
        {text}
      </Link>
    ) : (
      text
    );
  const rows: [string, ReactNode][] = [
    ['Name', c.name ?? 'Its holder hasn’t added a name'],
    [
      'Result',
      c.rank
        ? `${ordinal(c.rank)} of ${c.ranked.toLocaleString('en-IN')}`
        : 'Took part, without a rank',
    ],
  ];
  if (c.returnPct !== null) rows.push(['Return', signedPct(c.returnPct)]);
  rows.push(
    [
      'Tournament',
      link(page && tournament.key ? `${page}/${tournament.key}` : null, tournament.name),
    ],
    ['Dates', dayRange(tournament.startsAt, tournament.endsAt)],
    ['Hosted by', link(page, organizer.name)],
    ['Issued', dateOnly(c.issuedAt)],
    ['Code', c.code],
  );
  return (
    <dl className={t.facts}>
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Message({ title, lead, code }: { title: string; lead: string; code: string }) {
  return (
    <>
      <BandHead
        crumbs={<Breadcrumbs items={[CHECK_PAGE, { name: code || 'Certificate' }]} />}
        title={title}
        lead={lead}
      />
      <div className={s.section}>
        <div className="sv-container">
          <CheckForm value={code} />
        </div>
      </div>
    </>
  );
}
