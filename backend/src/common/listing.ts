/// Trading rooms and hosted tournaments have the same two switches: the
/// host's own choice (`isPublic`) and an admin's "unpublish" in the admin
/// console (`unpublishedAt`). Only one that is public and not unpublished is
/// in the app's public list, to look at and join without its code. To the
/// app, an unpublished one is simply a private one.

export interface Listing {
  isPublic: boolean;
  unpublishedAt: Date | null;
}

/** Whether it's in the app's public list. */
export function isListed(x: Listing): boolean {
  return x.isPublic && x.unpublishedAt === null;
}

/** The same rule as a database filter. */
export const LISTED = { isPublic: true, unpublishedAt: null } as const;
