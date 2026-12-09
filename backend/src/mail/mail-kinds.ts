/**
 * The kinds of email we send, as the Email delivery page and the failure
 * alerts name them. A kind not listed here shows as itself.
 */
export const MAIL_KIND_LABELS: Record<string, string> = {
  // One-time codes (priority lane): the person asks for a new one.
  'verify-code': 'Sign-up or sign-in code',
  'reset-code': 'Password reset code',
  'privacy-code': 'Privacy request code',
  'staff-login-code': 'Newsroom sign-in code',
  'staff-reset-code': 'Newsroom password reset code',
  'admin-login-code': 'Admin console sign-in code',
  'organizer-apply-code': 'Organizer application code',
  'organizer-login-code': 'Organizer sign-in code',
  // Private links (bulk lane, body removed when it fails).
  'staff-invite': 'Newsroom invitation',
  'organizer-access': 'Organizer password link',
  // Hosted tournaments (bulk lane).
  'organizer-application': 'Organizer application update',
  'organizer-alert': 'New organizer application (to the team)',
  'tournament-results': 'Tournament results (to its organizer)',
  // Everything else (bulk lane).
  'privacy-received': 'Privacy request received',
  'privacy-answer': 'Privacy request answer',
  'privacy-officer': 'New privacy request (grievance officer)',
  'account-deleted': 'Account deleted',
  'inactivity-notice': 'Inactive account notice',
  'privacy-notice-update': 'Privacy notice update',
  'trade-summary': 'Daily trade summary',
  'signup-reminder': 'Finish signing up reminder',
  referral: 'Referral bonus',
  achievement: 'Achievement unlocked',
  'editor-alert': 'New items alert (editors)',
  'contact-message': 'Website message (to the team)',
  'contact-ack': 'Website message received',
  'contact-reply': 'Reply to a website message',
  'admin-alert': 'Admin console security alert',
  notice: 'Notification',
};

export function mailKindLabel(kind: string): string {
  return MAIL_KIND_LABELS[kind] ?? kind;
}

/** Kinds that carry a one-time code: never retried, the person asks again. */
export function isCodeKind(lane: string): boolean {
  return lane === 'priority';
}
