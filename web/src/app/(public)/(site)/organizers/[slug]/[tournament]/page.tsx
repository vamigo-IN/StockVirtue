import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Breadcrumbs } from '@/components/news/blocks';
import { PlayBadge } from '@/components/public/PlayBadge';
import { BandHead } from '@/components/site/BandHead';
import s from '@/components/site/site.module.css';
import { LiveRefresh } from '@/components/site/tournaments/LiveRefresh';
import { OrganizerLogo } from '@/components/site/tournaments/OrganizerLogo';
import t from '@/components/site/tournaments/tournaments.module.css';
import { pageMetadata, playStoreUrl } from '@/lib/metadata';
import { getSettings } from '@/lib/settings';
import { cn } from '@/lib/utils';
import { clockTime, fullTime } from '@/news/format';
import { getTournament } from '@/tournaments/api';
import { dayRange, people, PHASE_LABEL, rupees, signedPct } from '@/tournaments/format';
import type { TournamentPageData } from '@/tournaments/types';

export const revalidate = 60;

/** Rendered on first visit, then kept and redrawn every minute (ISR). */
export function generateStaticParams() {
  return [];
}

type Props = { params: Promise<{ slug: string; tournament: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug, tournament } = await params;
  const page = await getTournament(slug, tournament);
  // null, as on the general 404 page: Next adds its own noindex to it.
  if (!page) return { title: 'Tournament not found', robots: null };
  const { organizer: o, tournament: x } = page;
  return pageMetadata({
    title: `${x.name} by ${o.name}`,
    description: `A trading tournament on StockVirtue by ${o.name}: ${dayRange(x.startsAt, x.endsAt)}, with virtual money.`,
    path: `/organizers/${slug}/${x.key}`,
    noindex: true,
  });
}

/**
 * One hosted tournament (owner, 18 Dec 2026): when it runs, and its
 * standings while the organizer shows them, by first name and initial. A
 * private tournament's description and prizes stay in the app.
 */
export default async function TournamentPublicPage({ params }: Props) {
  const { slug, tournament: key } = await params;
  const [page, settings] = await Promise.all([getTournament(slug, key), getSettings()]);
  if (!page) notFound();
  const { organizer: o, tournament: x, standings } = page;
  const open = x.joinOpen && x.phase !== 'ended';
  return (
    <>
      {x.phase === 'live' && standings ? <LiveRefresh /> : null}
      <BandHead
        crumbs={
          <Breadcrumbs
            items={[{ name: o.name, href: `/organizers/${o.slug}` }, { name: x.name }]}
          />
        }
        title={x.name}
        meta={`${PHASE_LABEL[x.phase]} · ${x.isPublic ? 'Public' : 'Private'} · ${dayRange(x.startsAt, x.endsAt)}`}
        lead={`Hosted by ${o.name}. Everyone starts with ${rupees(x.capital)} of virtual money and is ranked by return.`}
        aside={o.logo ? <OrganizerLogo logo={o.logo} name={o.name} /> : undefined}
        asideFrom="md"
      />
      <div className={s.section}>
        <div className={cn('sv-container', t.columns)}>
          <div className={t.stack}>
            <Standings page={page} />
            {x.description ? (
              <section aria-labelledby="t-about" className={s.card}>
                <h2 id="t-about" className={s.h3}>
                  About it
                </h2>
                <p className={cn('t-body text-fg-2', t.words)}>{x.description}</p>
              </section>
            ) : null}
            {x.prizes ? (
              <section aria-labelledby="t-prizes" className={s.card}>
                <h2 id="t-prizes" className={s.h3}>
                  Prizes
                </h2>
                <p className={cn('t-body text-fg-2', t.words)}>{x.prizes}</p>
                <p className={cn('t-meta text-fg-2', t.note)}>
                  Offered and given by {o.name}, not by StockVirtue.
                </p>
              </section>
            ) : null}
          </div>
          <div className={t.stack}>
            <section aria-labelledby="t-facts" className={s.card}>
              <h2 id="t-facts" className={s.h3}>
                The facts
              </h2>
              <dl className={t.facts}>
                <Fact name="Starts" value={fullTime(x.startsAt)} />
                <Fact name="Ends" value={fullTime(x.endsAt)} />
                <Fact name="In it" value={people(x.participants)} />
                <Fact name="Starting money" value={`${rupees(x.capital)} (virtual)`} />
                <Fact name="Can trade" value={x.segments.join(', ')} />
                {x.minTrades > 0 ? (
                  <Fact name="Trades to be ranked" value={String(x.minTrades)} />
                ) : null}
                {open ? <Fact name="Joining closes" value={fullTime(x.joinUntil)} /> : null}
              </dl>
            </section>
            {open ? (
              <section aria-labelledby="t-join" className={s.card}>
                <h2 id="t-join" className={s.h3}>
                  Take part
                </h2>
                <p className={cn('t-body text-fg-2', t.words)}>
                  {x.isPublic
                    ? 'Open Rooms, then Tournaments in the StockVirtue app and find it in the list.'
                    : `It’s private: ask ${o.name} for the code. Then open Rooms, Tournaments and Join with code in the StockVirtue app.`}
                </p>
                <div className={t.bandLinks}>
                  <PlayBadge href={playStoreUrl(settings)} />
                </div>
              </section>
            ) : null}
          </div>
        </div>
      </div>
    </>
  );
}

function Fact({ name, value }: { name: string; value: string }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function Standings({ page }: { page: TournamentPageData }) {
  const { tournament: x, standings, organizer: o } = page;
  if (!standings) {
    return (
      <section aria-labelledby="t-standings" className={s.card}>
        <h2 id="t-standings" className={s.h3}>
          Standings
        </h2>
        <p className={cn('t-body text-fg-2', t.words)}>
          {x.phase === 'upcoming'
            ? x.showStandings
              ? 'They show here once it starts.'
              : 'It hasn’t started yet.'
            : `${o.name} keeps the standings in the app, where everyone in it sees them.`}
        </p>
      </section>
    );
  }
  const { rows, ranked, final, valuedAt } = standings;
  return (
    <section aria-labelledby="t-standings" className={t.tableCard}>
      <div className={t.tableHead}>
        <h2 id="t-standings" className={s.h3}>
          {final ? 'Final standings' : 'Live standings'}
        </h2>
        <p className="t-meta text-fg-2">
          {final || !valuedAt
            ? `${ranked.toLocaleString('en-IN')} ranked`
            : `At ${clockTime(valuedAt)} IST`}
        </p>
      </div>
      {rows.length === 0 ? (
        <p className={cn('t-body text-fg-2', t.tableEmpty)}>Nobody is in it yet.</p>
      ) : (
        <>
          <div className="sv-table-scroll">
            <table className="sv-table">
              <thead>
                <tr>
                  <th scope="col" className={t.rank}>
                    Rank
                  </th>
                  <th scope="col">Trader</th>
                  <th scope="col" data-num="">
                    Return
                  </th>
                  <th scope="col" data-num="">
                    Trades
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td className={t.rank}>{r.rank ?? '–'}</td>
                    <td className={t.trader}>{r.name}</td>
                    <td
                      data-num=""
                      className={r.returnPct > 0 ? t.up : r.returnPct < 0 ? t.down : undefined}
                    >
                      {signedPct(r.returnPct)}
                    </td>
                    <td data-num="">{r.trades}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className={t.tableNote}>
            Ranked by return on {rupees(x.capital)} of virtual money
            {x.minTrades > 0 ? `, after at least ${x.minTrades} trades` : ''}.
            {x.participants > rows.length
              ? ` The first ${rows.length} of ${x.participants.toLocaleString('en-IN')} are shown.`
              : ''}{' '}
            People appear by first name and initial.
          </p>
        </>
      )}
    </section>
  );
}
