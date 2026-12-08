import {
  NewsStatus,
  NotificationCampaignKind,
  NotificationCampaignStatus,
} from '@prisma/client';
import {
  breakingNotifies,
  EDITORS_PICK_TITLE,
  EDITORS_PICK_WINDOW_MS,
  editorsPickCampaign,
  GRACE_MS,
  isLive,
  notificationView,
} from './push-rules';

// J1 (6 Nov 2026): "Send a notification when published" for stories that
// aren't breaking news. The Placement card's states, and the campaign row.
const NOW = new Date('2026-11-06T10:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const H = 3600_000;

type Story = Parameters<typeof notificationView>[0];
const story = (over: Partial<Story> = {}): Story => ({
  status: NewsStatus.DRAFT,
  isBreaking: false,
  notifyOnPublish: false,
  publishedAt: null,
  firstPublishedAt: null,
  retractedAt: null,
  ...over,
});
const live = (over: Partial<Story> = {}) =>
  story({
    status: NewsStatus.PUBLISHED,
    publishedAt: ago(H),
    firstPublishedAt: ago(H),
    ...over,
  });
const state = (s: Story) => notificationView(s, null, NOW).state;

describe('editors’ notifications: when a story may notify readers', () => {
  it('shows the switch until the story goes live, and keeps the choice through scheduling', () => {
    expect(notificationView(story(), null, NOW)).toEqual({
      state: 'switch',
      notifyOnPublish: false,
      sendUntil: null,
      campaign: null,
    });
    const scheduled = story({
      status: NewsStatus.SCHEDULED,
      notifyOnPublish: true,
    });
    expect(notificationView(scheduled, null, NOW)).toMatchObject({
      state: 'switch',
      notifyOnPublish: true,
    });
  });

  it('leaves breaking stories to the breaking alert while it is still due', () => {
    expect(state(story({ isBreaking: true, notifyOnPublish: true }))).toBe(
      'breaking',
    );
    expect(state(live({ isBreaking: true }))).toBe('breaking');
    // Marked breaking more than 3 hours after it first went out: breaking
    // news won't notify it any more, so the editor still can.
    expect(
      state(live({ isBreaking: true, firstPublishedAt: ago(4 * H) })),
    ).toBe('available');
    expect(breakingNotifies({ isBreaking: true, firstPublishedAt: null }, NOW))
      .toBe(true);
    expect(breakingNotifies({ isBreaking: false, firstPublishedAt: null }, NOW))
      .toBe(false);
  });

  it('offers Send notification now for a live story, until 24 hours after it first went out', () => {
    const v = notificationView(live(), null, NOW);
    expect(v.state).toBe('available');
    expect(v.sendUntil).toBe(
      new Date(ago(H).getTime() + EDITORS_PICK_WINDOW_MS).toISOString(),
    );
    expect(state(live({ notifyOnPublish: true }))).toBe('pending');
    expect(
      state(live({ firstPublishedAt: ago(25 * H), publishedAt: ago(H) })),
    ).toBe('closed');
    // Taken down and republished later: still counted from the first time.
    expect(state(story({ firstPublishedAt: ago(25 * H) }))).toBe('closed');
    expect(state(live({ retractedAt: ago(1000) }))).toBe('closed');
  });

  it('shows the story’s one notification once there is one', () => {
    const row = (status: NotificationCampaignStatus) => ({
      id: 'c1',
      kind: NotificationCampaignKind.EDITORS_PICK,
      status,
      scheduledAt: ago(60_000),
      sentAt: status === NotificationCampaignStatus.SENT ? ago(30_000) : null,
      recipients: 1234,
      note: null,
    });
    expect(
      notificationView(live(), row(NotificationCampaignStatus.QUEUED), NOW)
        .state,
    ).toBe('queued');
    expect(
      notificationView(live(), row(NotificationCampaignStatus.SENDING), NOW)
        .state,
    ).toBe('queued');
    expect(
      notificationView(live(), row(NotificationCampaignStatus.SKIPPED), NOW)
        .state,
    ).toBe('not_sent');
    expect(
      notificationView(live(), row(NotificationCampaignStatus.FAILED), NOW)
        .state,
    ).toBe('not_sent');
    const sent = notificationView(
      live({ isBreaking: true }),
      row(NotificationCampaignStatus.SENT),
      NOW,
    );
    expect(sent).toMatchObject({
      state: 'sent',
      campaign: {
        id: 'c1',
        kind: 'EDITORS_PICK',
        status: 'SENT',
        sentAt: ago(30_000).toISOString(),
        recipients: 1234,
      },
    });
  });

  it('builds one editor’s campaign per story, never inside the grace period', () => {
    const s = { id: 'a1', title: 'Sensex ends higher', publishedAt: ago(5_000) };
    const c = editorsPickCampaign(s, NOW);
    expect(c).toEqual({
      kind: NotificationCampaignKind.EDITORS_PICK,
      dedupeKey: 'article:a1:editors-pick',
      articleId: 'a1',
      scheduledAt: new Date(ago(5_000).getTime() + GRACE_MS),
      title: EDITORS_PICK_TITLE,
      body: 'Sensex ends higher',
      audience: { alerts: 'breaking' },
    });
    expect(
      editorsPickCampaign({ ...s, publishedAt: ago(H) }, NOW).scheduledAt,
    ).toEqual(NOW);
  });

  it('treats only published, out and unretracted stories as live', () => {
    expect(isLive(live(), NOW)).toBe(true);
    expect(isLive(live({ retractedAt: ago(1) }), NOW)).toBe(false);
    expect(isLive(story({ status: NewsStatus.SCHEDULED }), NOW)).toBe(false);
    expect(isLive(live({ publishedAt: new Date(NOW.getTime() + 1) }), NOW)).toBe(
      false,
    );
  });
});
