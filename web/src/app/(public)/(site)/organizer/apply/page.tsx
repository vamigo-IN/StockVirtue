import type { Metadata } from 'next';
import { Breadcrumbs } from '@/components/news/blocks';
import { BandHead } from '@/components/site/BandHead';
import { ApplyForm } from '@/components/site/organizer/ApplyForm';
import o from '@/components/site/organizer/organizer.module.css';
import s from '@/components/site/site.module.css';
import { pageMetadata } from '@/lib/metadata';
import { cn } from '@/lib/utils';

export async function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    title: 'Apply to host tournaments',
    description:
      'Apply for an organizer account to host stock-market trading competitions for your college, club or company on StockVirtue.',
    path: '/organizer/apply',
  });
}

/** stockvirtue.com/organizer/apply: the organizer application. */
export default function OrganizerApplyPage() {
  return (
    <>
      <BandHead
        crumbs={
          <Breadcrumbs
            items={[
              { name: 'Host a competition', href: '/organizer' },
              { name: 'Apply' },
            ]}
          />
        }
        title="Apply to host tournaments"
        lead="Tell us about your organization and what you plan to host. We review every application and email you the decision."
      />
      <div className={s.section}>
        <div className="sv-container">
          <div className={s.contactGrid}>
            <div className={s.contactForm}>
              <div className={cn(s.card, s.formCard)}>
                <ApplyForm />
                <p className={cn('t-small text-fg-2', s.notice)}>
                  We use these details to review your application and to
                  contact you about it. See our{' '}
                  <a href="/privacy" className={s.link}>
                    privacy notice
                  </a>
                  .
                </p>
              </div>
            </div>
            <div className={s.contactAside}>
              <div className={s.card}>
                <h2 className={s.h3}>What happens next</h2>
                <ol className={cn('t-body text-fg-2', o.next)}>
                  <li>We confirm your email with a 6-digit code.</li>
                  <li>
                    Our team reviews your application within a few working
                    days.
                  </li>
                  <li>
                    Once you’re approved, we email you a link to choose your
                    password.
                  </li>
                  <li>
                    You sign in with your password and a code sent to your
                    email, and create your first tournament.
                  </li>
                </ol>
                <p className={cn('t-small text-fg-2', s.notice)}>
                  Already approved?{' '}
                  <a href="/organizer/login" className={s.link}>
                    Sign in
                  </a>
                  .
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
