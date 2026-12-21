import type { Metadata } from 'next';
import { LegalShell } from '@/components/public/legal/LegalShell';
import { pageMetadata } from '@/lib/metadata';
import { SITE } from '@/lib/site';

export async function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    title: 'Organizer terms',
    description:
      'The terms for organizations that host trading tournaments on StockVirtue.',
    path: '/organizer/terms',
  });
}

/**
 * stockvirtue.com/organizer/terms: what organizers accept when they apply
 * (the application's checkbox links here). Code, not CMS content, until the
 * owner has it reviewed.
 */
export default function OrganizerTermsPage() {
  return (
    <LegalShell
      title="Organizer terms"
      updated="18 December 2026"
      summary="The rules for organizations that host trading tournaments on StockVirtue, on top of our Terms & Conditions."
      breadcrumbs={[
        { name: 'Host a competition', href: '/organizer' },
        { name: 'Organizer terms' },
      ]}
    >
      <h2>Who these terms are for</h2>
      <p>
        These terms apply to every organization we approve to host tournaments
        on StockVirtue (an “organizer”) and to the people who use the organizer
        portal for it. They add to our{' '}
        <a href="/terms" className="inline-link">
          Terms &amp; Conditions
        </a>
        , which still apply. {SITE.company} runs StockVirtue.
      </p>

      <h2>Virtual money only</h2>
      <ul>
        <li>
          StockVirtue is a paper-trading app. Every order in a tournament uses
          virtual money. Nobody deposits, trades or wins real money on
          StockVirtue.
        </li>
        <li>
          Don’t describe a tournament as real-money trading, as investment
          advice, or as a way to earn money.
        </li>
      </ul>

      <h2>Prizes and fees</h2>
      <ul>
        <li>
          Any prizes or rewards are offered and delivered by you, not by
          StockVirtue. We don’t hold or pay out prizes.
        </li>
        <li>
          If you offer prizes or charge anyone to take part, you are
          responsible for making sure that is lawful where you and your
          participants are, and for any taxes on it.
        </li>
      </ul>

      <h2>Your organizer account</h2>
      <ul>
        <li>
          The details in your application must be true, and the person who
          applies must be allowed to act for the organization.
        </li>
        <li>
          Keep your password to yourself. Each sign-in also asks for a code we
          email you. Tell us at once if you think someone else has used your
          account.
        </li>
        <li>
          We may ask you to confirm details about your organization before or
          after we approve it.
        </li>
      </ul>

      <h2>Your tournaments</h2>
      <ul>
        <li>
          You write each tournament’s name, description, rules and joining
          question. They must be accurate, lawful and respectful, and must not
          ask participants for passwords, payment details or sensitive personal
          information.
        </li>
        <li>
          Public tournaments are listed in the StockVirtue app for everyone.
          Private ones are shown in the app to anyone who has the joining code.
        </li>
        <li>
          Apply the rules you publish fairly. You can remove a participant who
          breaks them, and you must give the reason.
        </li>
      </ul>

      <h2>Your page on our website</h2>
      <ul>
        <li>
          Each approved organizer has a public page. It shows your
          organization’s name, type, city, website, logo and the words you
          write about yourself, and it lists all your tournaments, public and
          private, with their dates, capital and number of participants. It
          never shows a joining code.
        </li>
        <li>
          For each tournament you choose whether the website shows the
          standings. If you turn this on, participants appear by first name
          and initial, with their rank, return and number of trades, and the
          app tells them. Leave it off if your participants wouldn’t want
          that.
        </li>
        <li>
          Upload only a logo your organization owns or may use. You allow us to
          show it on your page, in the app and on certificates. We may remove a
          logo or text that breaks these terms, and we’ll tell you why.
        </li>
      </ul>

      <h2>Certificates</h2>
      <ul>
        <li>
          When a tournament ends, StockVirtue gives everyone who is still in it
          a certificate with your name or logo beside ours. The first three get
          a certificate of achievement, and everyone else a certificate of
          participation.
        </li>
        <li>
          Anyone who has a certificate’s code can check it on our website. They
          see the name on it, the result, the tournament and your
          organization’s name. A certificate stops being valid if you remove
          its holder from the tournament.
        </li>
        <li>
          A certificate records a result in a game played with virtual money.
          Don’t present it as a qualification, or as proof of real trading or
          returns.
        </li>
      </ul>

      <h2>Participants’ information</h2>
      <ul>
        <li>
          For each participant you see their name, their answer to your
          joining question, their status, their trades, their account value
          and their return. You don’t see their email address or phone number.
        </li>
        <li>
          Use this only to run the tournament: to check who may take part, to
          announce results and to give out prizes. Don’t sell it, share it
          with anyone else, or use it for marketing.
        </li>
        <li>
          Delete the copies you download once you no longer need them for the
          tournament.
        </li>
      </ul>

      <h2>Results</h2>
      <ul>
        <li>
          StockVirtue ranks participants by their return when the tournament
          ends, using our market prices, and freezes the final standings.
        </li>
        <li>
          If a price feed or system fault affects a tournament, we may correct
          the results or cancel the tournament.
        </li>
      </ul>

      <h2>Suspension and cancellation</h2>
      <p>
        We may decline an application, suspend an organizer account or cancel
        a tournament, for example if these terms are broken or to protect
        participants. We’ll tell you by email and give the reason.
      </p>

      <h2>Changes to these terms</h2>
      <p>
        We may update these terms. The date at the top shows the latest
        version, and we’ll email organizers about important changes.
      </p>

      <h2>Contact</h2>
      <p>
        Questions about these terms or about hosting? Write to{' '}
        <a href={`mailto:${SITE.email}`} className="inline-link">
          {SITE.email}
        </a>
        .
      </p>
    </LegalShell>
  );
}
