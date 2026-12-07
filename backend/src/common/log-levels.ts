import { LogLevel } from '@nestjs/common';

/** Nest's levels, most severe first: a level prints along with those above it. */
const LEVELS: LogLevel[] = [
  'fatal',
  'error',
  'warn',
  'log',
  'debug',
  'verbose',
];

/**
 * The log levels a process prints: LOG_LEVEL and every level above it.
 * Without LOG_LEVEL, production prints down to "log" and leaves out the
 * per-request and per-connection debug lines; other environments print down
 * to "debug". An unknown value counts as unset.
 */
export function logLevels(
  raw = process.env.LOG_LEVEL,
  nodeEnv = process.env.NODE_ENV,
): LogLevel[] {
  const asked = LEVELS.indexOf((raw ?? '').trim().toLowerCase() as LogLevel);
  const fallback = LEVELS.indexOf(nodeEnv === 'production' ? 'log' : 'debug');
  return LEVELS.slice(0, (asked === -1 ? fallback : asked) + 1);
}
