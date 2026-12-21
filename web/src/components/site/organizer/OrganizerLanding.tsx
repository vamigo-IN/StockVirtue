import { ButtonLink } from '@/components/public/Button';
import { BandHead } from '@/components/site/BandHead';
import s from '@/components/site/site.module.css';
import { SITE } from '@/lib/site';
import { cn } from '@/lib/utils';
import o from './organizer.module.css';

const STEPS = [
  {
    title: 'Apply',
    body: 'Tell us about your organization and what you plan to host. We confirm your email with a code.',
  },
  {
    title: 'We review it',
    body: 'Our team reviews applications within a few working days and emails you the decision.',
  },
  {
    title: 'Choose your password',
    body: 'Once you’re approved, we email you a link to choose a password. Each sign-in asks for it and for a code sent to your email.',
  },
  {
    title: 'Create tournaments',
    body: 'Set the dates, the virtual capital and your rules in the organizer portal, then share the joining code.',
  },
];

const FEATURES = [
  {
    title: 'Public or private',
    body: 'Public tournaments are listed in the app for everyone. Private ones are joined with a code you share, like a private room.',
  },
  {
    title: 'Virtual capital',
    body: 'Choose what every participant starts with, from ₹10,000 to ₹10 crore. Everyone starts level.',
  },
  {
    title: 'Dates and markets',
    body: 'Pick when it starts and ends, from an hour to a year, and which markets count: stocks, F&O, commodities and currency.',
  },
  {
    title: 'Your rules',
    body: 'Write the rules participants accept before joining, ask a question such as their roll number, and set a minimum number of trades to qualify.',
  },
  {
    title: 'A separate account',
    body: 'Each participant trades your tournament from its own account, so their everyday StockVirtue portfolio isn’t touched.',
  },
  {
    title: 'Ranked by return',
    body: 'A live leaderboard ranks everyone by return %. At the end the standings are frozen, and you can download them as a spreadsheet.',
  },
  {
    title: 'Certificates for everyone',
    body: 'When it ends, everyone in it gets a certificate in the app with your logo beside ours. Each has a code and a QR code, so anyone can check that it’s real.',
  },
  {
    title: 'Your own page',
    body: 'Your page on our website lists your tournaments. You choose for each one whether it also shows the live standings, by first name and initial.',
  },
];

const FACTS = [
  {
    q: 'Is any real money involved?',
    a: 'No. StockVirtue is a paper-trading app: every order uses virtual money. Nobody deposits, trades or wins real money on StockVirtue.',
  },
  {
    q: 'Who gives the prizes?',
    a: 'You do. Prizes and announcements are yours to arrange. StockVirtue runs the trading and the rankings, and issues the certificates.',
  },
  {
    q: 'What do participants need?',
    a: 'The StockVirtue app for Android and a StockVirtue account. They join from Rooms, then Tournaments, in the app.',
  },
  {
    q: 'What do you see about participants?',
    a: 'Their name, their answer to your question, their trades and their return. Not their email address or phone number.',
  },
];

/**
 * stockvirtue.com/organizer: what hosting a tournament is, how to apply and
 * where organizers sign in. Server component, no client JS.
 */
export function OrganizerLanding() {
  return (
    <>
      <BandHead
        title="Host a trading competition"
        lead="Run a stock-market league for your college, club or company. Participants trade in the StockVirtue app with virtual money at live market prices, and the leaderboard ranks them by return."
      >
        <div className={o.ctaRow}>
          <ButtonLink variant="primary" href="/organizer/apply">
            Apply to host
          </ButtonLink>
          <ButtonLink variant="secondary" href="/organizer/login">
            Organizer sign-in
          </ButtonLink>
        </div>
      </BandHead>
      <div className={s.section}>
        <div className="sv-container">
          <section aria-labelledby="org-how" className={o.block}>
            <h2 id="org-how" className={s.h2Fixed}>
              How it works
            </h2>
            <ol className={o.grid}>
              {STEPS.map((step, i) => (
                <li key={step.title} className={o.card}>
                  <span className={cn('t-mono-label', o.num)}>
                    {String(i + 1).padStart(2, '0')}
                  </span>
                  <h3 className={s.h3}>{step.title}</h3>
                  <p className="t-body text-fg-2">{step.body}</p>
                </li>
              ))}
            </ol>
          </section>
          <section aria-labelledby="org-set" className={o.block}>
            <h2 id="org-set" className={s.h2Fixed}>
              What you decide
            </h2>
            <ul className={o.grid}>
              {FEATURES.map((f) => (
                <li key={f.title} className={o.card}>
                  <h3 className={s.h3}>{f.title}</h3>
                  <p className="t-body text-fg-2">{f.body}</p>
                </li>
              ))}
            </ul>
          </section>
          <section aria-labelledby="org-know" className={o.block}>
            <h2 id="org-know" className={s.h2Fixed}>
              Good to know
            </h2>
            <div className={cn(s.principles, s.measure)}>
              {FACTS.map((f) => (
                <div key={f.q} className={s.principle}>
                  <h3 className={s.h3}>{f.q}</h3>
                  <p className="t-body text-fg-2">{f.a}</p>
                </div>
              ))}
            </div>
            <p className={cn('t-body text-fg-2', s.note)}>
              Read the{' '}
              <a href="/organizer/terms" className={s.link}>
                organizer terms
              </a>{' '}
              before you apply. Planning something larger, or a partnership?
              Write to{' '}
              <a href={`mailto:${SITE.email}`} className={s.link}>
                {SITE.email}
              </a>
              .
            </p>
            <div className={o.ctaRow}>
              <ButtonLink variant="primary" href="/organizer/apply">
                Apply to host
              </ButtonLink>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
