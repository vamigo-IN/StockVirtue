import 'server-only';
import { modulePath } from '@/components/public/QrCode';
import { SITE } from '@/lib/site';
import { dateOnly } from '@/news/format';
import { achievement, dayRange, ordinal, signedPct } from '@/tournaments/format';
import type { ValidCertificate } from '@/tournaments/types';
import s from './certificate.module.css';

const TITLE = {
  first: 'Certificate of Achievement',
  second: 'Certificate of Achievement',
  third: 'Certificate of Achievement',
  participant: 'Certificate of Participation',
} as const;

/**
 * A tournament certificate as the app prints it (the app's drawing:
 * mobile/lib/features/tournaments/widgets/certificate_paper.dart; keep the
 * two alike, so people can compare what they were shown with this page).
 * The organizer's logo, or name, beside StockVirtue's; gold for the first
 * three, green for everyone else. One picture to a screen reader: the page
 * says the same in words under it. Sizes are parts of the sheet's width, so
 * it looks the same at any size.
 */
export function Certificate({
  certificate: c,
  logo,
}: {
  certificate: ValidCertificate;
  /** StockVirtue's own logo. */
  logo: { url: string; width: number; height: number };
}) {
  const url = `${SITE.url}/certificate/${c.code}`;
  const qr = modulePath(url);
  const winner = c.award !== 'participant' && c.rank !== null;
  const org = c.organizer;
  return (
    <div className={s.frame}>
      <div
        className={s.sheet}
        data-award={c.award}
        role="img"
        aria-label={`${TITLE[c.award]}: ${c.name ?? 'StockVirtue trader'}, for ${achievement(c)} in ${c.tournament.name}, hosted by ${org.name}`}
      >
        <div className={s.brands}>
          <div className={s.brand}>
            {org.logo ? (
              // eslint-disable-next-line @next/next/no-img-element -- the organizer's own small WebP
              <img src={org.logo.url} width={org.logo.width} height={org.logo.height} alt="" />
            ) : (
              <span className={s.orgName} data-long={org.name.length > 34 ? '' : undefined}>
                {org.name}
              </span>
            )}
          </div>
          <span className={s.times}>×</span>
          <div className={s.brand}>
            {/* eslint-disable-next-line @next/next/no-img-element -- the site's logo, as in the header */}
            <img src={logo.url} width={logo.width} height={logo.height} alt="" />
          </div>
        </div>

        <div className={s.middle}>
          <p className={s.title}>{TITLE[c.award]}</p>
          <p className={s.small}>This certifies that</p>
          <p
            className={s.name}
            data-long={(c.name ?? '').length > 26 ? '' : undefined}
          >
            {c.name ?? 'StockVirtue trader'}
          </p>
          <p className={s.small}>
            {winner ? (
              <>
                finished <b>{ordinal(c.rank!)}</b> of {c.ranked.toLocaleString('en-IN')} in
              </>
            ) : (
              'took part in'
            )}
          </p>
          <p className={s.event} data-long={c.tournament.name.length > 40 ? '' : undefined}>
            {c.tournament.name}
          </p>
          <p className={s.small}>
            {winner && c.returnPct !== null && c.returnPct > 0 ? (
              <>
                with a return of <b>{signedPct(c.returnPct)}</b>,{' '}
              </>
            ) : null}
            {dayRange(c.tournament.startsAt, c.tournament.endsAt)}
          </p>
          {!winner && c.rank ? (
            <p className={s.placed}>
              Finished {ordinal(c.rank)} of {c.ranked.toLocaleString('en-IN')}
            </p>
          ) : null}
        </div>

        <div className={s.foot}>
          <div className={s.footText}>
            <p>
              Hosted by <b>{org.name}</b> on StockVirtue
            </p>
            <p>Issued {dateOnly(c.issuedAt)}. All trading used virtual money.</p>
          </div>
          <div className={s.check}>
            <div>
              <p>Check it at {SITE.url.replace(/^https?:\/\//, '')}/certificate</p>
              <p className={s.code}>{c.code}</p>
            </div>
            <svg
              className={s.qr}
              viewBox={`0 0 ${qr.size} ${qr.size}`}
              shapeRendering="crispEdges"
              aria-hidden="true"
              focusable="false"
            >
              <path d={qr.d} fill="#111714" />
            </svg>
          </div>
        </div>
      </div>
    </div>
  );
}
