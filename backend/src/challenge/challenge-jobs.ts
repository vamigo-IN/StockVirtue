/** The daily challenge's jobs in the worker (challenge.processor.ts). */

/** 8:45 IST on trading days: "answer before the market opens". */
export const CHALLENGE_REMINDER_JOB = 'challenge-reminder';
/** Queued by the API once a day is settled: { day: "2026-12-21" }. */
export const CHALLENGE_RESULTS_JOB = 'challenge-results';

/** The reminder's scheduler in Redis. */
export const CHALLENGE_SCHEDULER = 'challenge-0845-ist';

/** The push data's kind: the app opens the challenge from it. */
export const CHALLENGE_KIND = 'challenge';
/** The app's Android notification channel for it. */
export const CHALLENGE_CHANNEL_ID = 'stockvirtue_challenge';
