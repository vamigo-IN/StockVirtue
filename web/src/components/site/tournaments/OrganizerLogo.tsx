import type { Logo } from '@/tournaments/types';
import s from './tournaments.module.css';

/** An organizer's logo on a white card (logos are drawn for paper). */
export function OrganizerLogo({ logo, name }: { logo: Logo; name: string }) {
  return (
    <div className={s.logoCard}>
      {/* eslint-disable-next-line @next/next/no-img-element -- one small WebP from our own media host */}
      <img src={logo.url} width={logo.width} height={logo.height} alt={`${name} logo`} />
    </div>
  );
}
