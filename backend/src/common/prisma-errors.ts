import { Prisma } from '@prisma/client';

/**
 * What a unique-constraint violation (P2002) names: field names and/or the
 * index name. Prisma 6's engine put them in `meta.target`; Prisma 7's pg
 * driver adapter reports the index instead, as
 * `meta.driverAdapterError.cause.constraint.index` (e.g. "users_phone_key").
 * Empty for any other error.
 */
export function uniqueViolationTargets(err: unknown): string[] {
  if (
    !(err instanceof Prisma.PrismaClientKnownRequestError) ||
    err.code !== 'P2002'
  ) {
    return [];
  }
  const meta = err.meta as
    | {
        target?: unknown;
        driverAdapterError?: {
          cause?: { constraint?: { fields?: unknown; index?: unknown } };
        };
      }
    | undefined;
  const constraint = meta?.driverAdapterError?.cause?.constraint;
  return [meta?.target, constraint?.fields, constraint?.index].flatMap(
    (v): string[] =>
      typeof v === 'string'
        ? [v]
        : Array.isArray(v)
          ? v.filter((x): x is string => typeof x === 'string')
          : [],
  );
}
