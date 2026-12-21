import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Breadcrumbs } from '@/components/news/blocks';
import { PlayBadge } from '@/components/public/PlayBadge';
import { BandHead } from '@/components/site/BandHead';
import s from '@/components/site/site.module.css';
import { OrganizerLogo } from '@/components/site/tournaments/OrganizerLogo';
import t from '@/components/site/tournaments/tournaments.module.css';
import { pageMetadata, playStoreUrl } from '@/lib/metadata';
import { getSettings } from '@/lib/settings';
import { cn } from '@/lib/utils';
import { getOrganizer } from '@/tournaments/api';
import { dayRange, people, PHASE_LABEL, rupees } from '@/tournaments/format';
import type { OrganizerTournament, Phase } from '@/tournaments/types';

export const revalidate = 60;

/** Rendered on first visit, then kept and redrawn (ISR). */
export function generateStaticParams() {
  return [];
}

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const page = await getOrganizer(slug);
  // null, as on the general 404 page: Next adds its own noindex to it.
  if (!page) return { title: 'Organizer not found', robots: null };
  return pageMetadata({
    title: `${page.organizer.name}: trading tournaments`,
    description: `Trading tournaments hosted by ${page.organizer.name} on StockVirtue, with virtual money.`,
    path: `/organizers/${slug}`,
    // Organizers write these; they're for the people given the link.
    noindex: true,
  });
}

const GROUPS: { phase: Phase; title: string }[] = [
  { phase: 'live', title: 'Live now' },
  { phase: 'upcoming', title: 'Coming up' },
  { phase: 'ended', title: 'Ended' },
];

const TONE: Partial<Record<Phase, string>> = { live: 'live', upcoming: 'soon' };

/**
 * An organizer's page (owner, 18 Dec 2026): who they are, and every
 * tournament they host here, public and private. Never a join code: private
 * ones are joined with the code the organizer gives out.
 */
export default async function OrganizerPublicPage({ params }: Props) {
  const { slug } = await params;
  const [page, settings] = await Promise.all([getOrganizer(slug), getSettings()]);
  if (!page) notFound();
  const { organizer: o, tournaments } = page;
  const website = o.website && /^https?:\/\//i.test(o.website) ? o.website : null;
  return (
    <>
      <BandHead
        crumbs={
          <Breadcrumbs
            items={[{ name: 'Host a competition', href: '/organizer' }, { name: o.name }]}
          />
        }
        title={o.name}
        meta={[o.type, o.city].filter(Boolean).join(' · ') || undefined}
        lead={
          o.about ??
          'Hosts trading tournaments on StockVirtue: real market prices, virtual money.'
        }
        aside={o.logo ? <OrganizerLogo logo={o.logo} name={o.name} /> : undefined}
        asideFrom="md"
      >
        {website ? (
          <p className={t.bandLinks}>
            <a href={website} className="inline-link" target="_blank" rel="noopener nofollow ugc">
              {website.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')}
            </a>
          </p>
        ) : null}
      </BandHead>
      <div className={s.section}>
        <div className="sv-container">
          {tournaments.length === 0 ? (
            <p className="t-body text-fg-2">No tournaments yet. Come back soon.</p>
          ) : null}
          {GROUPS.map((g) => {
            const list = tournaments.filter((x) => x.phase === g.phase);
            return list.length ? (
              <section key={g.phase} aria-labelledby={`org-${g.phase}`} className={t.group}>
                <h2 id={`org-${g.phase}`} className={s.h2Fixed}>
                  {g.title}
                </h2>
                <ul className={t.list}>
                  {list.map((x) => (
                    <TournamentCard key={x.key} slug={slug} t={x} />
                  ))}
                </ul>
              </section>
            ) : null;
          })}
          <section aria-labelledby="org-join" className={t.after}>
            <h2 id="org-join" className={s.h2Fixed}>
              Take part
            </h2>
            <p className={cn('t-body text-fg-2', s.measure, t.words)}>
              Tournaments are traded in the StockVirtue app. Open Rooms, then Tournaments. Public
              ones are in the list, and private ones open with the code {o.name} gives you.
              Everything is virtual money.
            </p>
            <div className={t.bandLinks}>
              <PlayBadge href={playStoreUrl(settings)} />
            </div>
          </section>
        </div>
      </div>
    </>
  );
}

function TournamentCard({ slug, t: x }: { slug: string; t: OrganizerTournament }) {
  return (
    <li className={t.item}>
      <ul className={t.tags}>
        <li className={t.tag} data-tone={TONE[x.phase]}>
          {PHASE_LABEL[x.phase]}
        </li>
        <li className={t.tag}>{x.isPublic ? 'Public' : 'Private'}</li>
      </ul>
      <h3 className={t.itemName}>
        <Link href={`/organizers/${slug}/${x.key}`} prefetch={false}>
          {x.name}
        </Link>
      </h3>
      <p className={t.itemFacts}>
        {dayRange(x.startsAt, x.endsAt)}
        <br />
        {people(x.participants)} · {rupees(x.capital)} each
      </p>
      {x.showStandings && x.phase !== 'upcoming' ? (
        <p className={t.itemMore}>
          {x.phase === 'live' ? 'See the live standings' : 'See the results'}
        </p>
      ) : null}
    </li>
  );
}
