import { eq } from 'drizzle-orm';

import { parseCSV } from '../../lib/data/ingest.js';
import { detectToastFile } from '../../lib/data/toast.js';
import { exportDays } from '../../lib/data/upload-days.js';
import type { Db } from '../../server/db/client';
import { rooms, users } from '../../server/db/schema';
import { createOwnOrg } from '../../server/team';
import { keepExportDays } from '../../server/uploads';
import { toastFixture } from './toast-fixture.js';

/** A real group (invented) with an owner, one location and, unless told not to, a week of Toast export days kept in every layer. */
export async function realGroup(db: Db, userId: string, name: string, { days = true }: { days?: boolean } = {}) {
  await db.insert(users).values({ id: userId, name: `Owner ${userId}`, email: `${userId}@example.com` });
  const orgId = (await createOwnOrg(db, userId, { name, rooms: [{ name: `${name} Grill`, seats: 80 }] }, { blank: true })).id;
  const roomId = (await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, orgId))).find((r) => r.id !== 'all')!.id;
  if (days) {
    const files = Object.entries(toastFixture({ weeks: 1 }))
      .map(([n, csv]) => { const t = parseCSV(csv); return { kind: detectToastFile(t.headers), name: n, rows: t.rows }; })
      .filter((x) => x.kind !== 'kitchen') as { kind: string; name: string; rows: Record<string, string>[] }[];
    await keepExportDays(db, { orgId, userId, role: 'owner', rooms: null } as never, { roomId, days: exportDays(files).slice(-7), final: true, attempt: `${userId}-attempt` });
  }
  return { orgId, roomId, userId };
}
