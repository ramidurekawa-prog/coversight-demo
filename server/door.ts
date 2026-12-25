// The role at the front door (proxy.ts). A page that needs a permission
// (lib/pages.js PAGE_ACCESS) is refused before it is served to a signed-in
// person whose role in the group in view does not hold it, so the door no
// longer asks only "is there a session". Read only: no group is made here
// (a first visit with no group is let through, and its first request makes
// the person the owner of their own sample copy). Every API route still
// checks for itself (server/session.ts viewerFor); this is the door.
import { asc, eq } from 'drizzle-orm';

import { getAuth } from './auth';
import { getDb, type Db } from './db/client';
import { memberships } from './db/schema';
import { orgCookie } from './session';

/** The signed-in person's role in the group the browser shows, or null when there is no session or no group yet. */
export async function roleAtDoor(headers: Headers, db: Db = getDb()): Promise<string | null> {
  try {
    const session = await getAuth().api.getSession({ headers });
    if (!session) return null;
    const all = await db.select({ orgId: memberships.orgId, role: memberships.role }).from(memberships).where(eq(memberships.userId, session.user.id)).orderBy(asc(memberships.createdAt));
    const want = orgCookie(headers);
    return (all.find((m) => m.orgId === want) ?? all[0])?.role ?? null;
  } catch {
    // The door never fails a page on its own: the shell and every route still check.
    return null;
  }
}
