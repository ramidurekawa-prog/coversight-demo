// 7shifts: who's scheduled tonight, so Today can say whether staffing fits the
// covers. Read-only. The owner pastes a 7shifts access token into the Connect
// page; it's checked against 7shifts, sealed with CREDENTIALS_KEY like Toast's
// secret, and never returned, logged or exported. Each 7shifts location maps
// to one room. Until a token is stored nothing here calls 7shifts, and the
// floor enters "servers on" by hand on Today instead.
//
// Built against 7shifts' public API v2 (whoami, company locations, roles,
// shifts). Not yet run against a live 7shifts account: the first real
// connection should be watched (see the PR's uncertainties).
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { LIVE } from '../lib/data/live.js';
import type { Db } from './db/client';
import { auditLog, rooms, serviceLive, staffConnections } from './db/schema';
import { InputError } from './org';
import { AuthError, can, type Viewer } from './session';
import { checkSchedule, isScheduleProvider, SCHEDULE_PROVIDERS, ScheduleError, shiftsFrom, type ScheduleProvider } from './schedule-feeds';
import { seal, unseal } from './toast-conn';

type Fetch = typeof fetch;
export const SEVEN = { base: 'https://api.7shifts.com/v2', refreshMs: 15 * 60_000 } as const;
export const SEVEN_MSG = {
  token: '7shifts didn’t accept that access token. Create a new one in 7shifts (Settings → Developer tools → Access tokens) and paste it again.',
  host: 'Couldn’t reach 7shifts. Try again in a minute.',
  company: 'That token can’t see a 7shifts company. Check it was made by a company admin.',
};

class SevenError extends Error {
  override name = 'SevenError';
}

/** One 7shifts call. Never puts the token in an error. */
async function get(token: string, path: string, fetchImpl: Fetch) {
  let res: Response;
  try {
    res = await fetchImpl(`${SEVEN.base}${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
  } catch {
    throw new SevenError(SEVEN_MSG.host);
  }
  if (res.status === 401 || res.status === 403) throw new SevenError(SEVEN_MSG.token);
  if (!res.ok) throw new SevenError(`7shifts answered ${res.status} for ${path.split('?')[0]}.`);
  return (await res.json().catch(() => null)) as { data?: unknown } | null;
}

const arr = (b: { data?: unknown } | null) => (Array.isArray(b?.data) ? (b!.data as Record<string, unknown>[]) : []);

const checkBody = z.object({ token: z.string().trim().min(10).max(2000), companyId: z.string().trim().regex(/^\d{1,20}$/).optional() });

/** Ask 7shifts: does this token work, which company, which locations and roles can it see? */
export async function checkSevenShifts(raw: unknown, fetchImpl: Fetch = fetch) {
  const p = checkBody.safeParse(raw);
  if (!p.success) return { ok: false as const, error: 'Paste the access token from 7shifts.' };
  try {
    let companyId = p.data.companyId;
    if (!companyId) {
      const who = (await get(p.data.token, '/whoami', fetchImpl))?.data as { company_id?: number; companies?: { id?: number }[] } | undefined;
      const id = who?.company_id ?? who?.companies?.[0]?.id;
      if (!id) return { ok: false as const, error: SEVEN_MSG.company };
      companyId = String(id);
    }
    const [locs, roles] = await Promise.all([get(p.data.token, `/company/${companyId}/locations`, fetchImpl), get(p.data.token, `/company/${companyId}/roles`, fetchImpl)]);
    return {
      ok: true as const,
      companyId,
      locations: arr(locs).map((l) => ({ id: String(l.id), name: String(l.name ?? l.id) })),
      roles: arr(roles).map((r) => ({ id: String(r.id), name: String(r.name ?? r.id) })),
    };
  } catch (e) {
    return { ok: false as const, error: e instanceof SevenError ? e.message : SEVEN_MSG.host };
  }
}

const connectBody = checkBody.extend({
  locations: z.array(z.object({ locationId: z.string().regex(/^\d{1,20}$/), roomId: z.string().min(1).max(60) })).min(1).max(20),
  serverRoles: z.array(z.string().regex(/^\d{1,20}$/)).max(50).optional(),
});

/** Owner only: check, then store the token sealed with its location → room map. */
export async function connectSevenShifts(db: Db, v: Pick<Viewer, 'orgId' | 'userId' | 'role'>, raw: unknown, fetchImpl: Fetch = fetch) {
  if (!can(v.role, 'group.own')) throw new AuthError(403, 'Only an owner can connect 7shifts.');
  const p = connectBody.safeParse(raw);
  if (!p.success) throw new InputError(`invalid 7shifts setup: ${p.error.issues[0]?.path.join('.')} ${p.error.issues[0]?.message}`);
  const check = await checkSevenShifts(p.data, fetchImpl);
  if (!check.ok) return { connected: false as const, check };
  const ours = new Set((await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, v.orgId))).map((r) => r.id));
  for (const l of p.data.locations) {
    if (!ours.has(l.roomId)) throw new InputError(`no room '${l.roomId}' in this group`);
    if (!check.locations.some((x) => x.id === l.locationId)) throw new InputError('That 7shifts location isn’t visible to this token.');
  }
  const row = {
    orgId: v.orgId, provider: '7shifts', companyId: check.companyId, tokenSealed: seal(p.data.token),
    locations: p.data.locations.map((l) => ({ ...l, name: check.locations.find((x) => x.id === l.locationId)!.name })),
    serverRoles: p.data.serverRoles ?? [], status: 'connected', lastError: null, checkedAt: new Date(), createdBy: v.userId,
  };
  await db.insert(staffConnections).values(row).onConflictDoUpdate({ target: staffConnections.orgId, set: row });
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'staff.connected', detail: { provider: '7shifts', locations: row.locations.length } });
  return { connected: true as const, status: await staffStatus(db, v.orgId) };
}

/* ── the other scheduling tools (server/schedule-feeds.ts): same table, same readers ── */
type Other = Exclude<ScheduleProvider, '7shifts'>;
const otherBody = z.object({
  provider: z.enum(['homebase', 'sling', 'fourth', 'square']),
  creds: z.record(z.string().max(40), z.string().max(2000)).default({}),
  locations: z.array(z.object({ locationId: z.string().min(1).max(200), roomId: z.string().min(1).max(60) })).max(20).optional(),
  serverRoles: z.array(z.string().min(1).max(200)).max(50).optional(),
});
const labelOf = (provider: string) => (isScheduleProvider(provider) ? SCHEDULE_PROVIDERS[provider].short : provider);

/** Ask the tool: do these details work, and which locations and roles can they see? Never returns what was typed. */
export async function checkScheduleTool(db: Db, v: Pick<Viewer, 'orgId'>, raw: unknown, fetchImpl: Fetch = fetch) {
  const p = otherBody.safeParse(raw);
  if (!p.success) return { ok: false as const, error: 'Fill in the details for this scheduling tool.' };
  const c = await checkSchedule(db, v.orgId, p.data.provider, p.data.creds, fetchImpl);
  return c.ok ? { ok: true as const, companyId: c.account, locations: c.locations, roles: c.roles } : c;
}

/** Owner only: check, then store what the tool needs sealed, with its location → room map. */
export async function connectScheduleTool(db: Db, v: Pick<Viewer, 'orgId' | 'userId' | 'role'>, raw: unknown, fetchImpl: Fetch = fetch) {
  const p = otherBody.safeParse(raw);
  if (!p.success || !p.data.locations?.length) throw new InputError('Match at least one location to a restaurant.');
  const name = SCHEDULE_PROVIDERS[p.data.provider].short;
  if (!can(v.role, 'group.own')) throw new AuthError(403, `Only an owner can connect ${name}.`);
  const check = await checkSchedule(db, v.orgId, p.data.provider, p.data.creds, fetchImpl);
  if (!check.ok) return { connected: false as const, check };
  const ours = new Set((await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, v.orgId))).map((r) => r.id));
  for (const l of p.data.locations) {
    if (!ours.has(l.roomId)) throw new InputError(`no room '${l.roomId}' in this group`);
    if (!check.locations.some((x) => x.id === l.locationId)) throw new InputError(`That ${name} location isn’t visible with these details.`);
  }
  const row = {
    orgId: v.orgId, provider: p.data.provider, companyId: check.account, tokenSealed: seal(JSON.stringify(check.keep)),
    locations: p.data.locations.map((l) => ({ ...l, name: check.locations.find((x) => x.id === l.locationId)!.name })),
    serverRoles: p.data.serverRoles ?? [], status: 'connected', lastError: null, checkedAt: new Date(), createdBy: v.userId,
  };
  await db.insert(staffConnections).values(row).onConflictDoUpdate({ target: staffConnections.orgId, set: row });
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'staff.connected', detail: { provider: p.data.provider, locations: row.locations.length } });
  return { connected: true as const, status: await staffStatus(db, v.orgId) };
}

/** Published shifts at one location that overlap [from, to), in 7shifts' shape, whichever tool the group uses. */
async function shiftsOf(db: Db, c: typeof staffConnections.$inferSelect, locationId: string, from: string, to: string, fetchImpl: Fetch, lt = false) {
  if (c.provider === '7shifts') {
    const q = `location_id=${locationId}&start[gte]=${encodeURIComponent(from)}&start[${lt ? 'lt' : 'lte'}]=${encodeURIComponent(to)}&deleted=false&draft=false&limit=500`;
    const body = await get(unseal(c.tokenSealed), `/company/${c.companyId}/shifts?${q}`, fetchImpl);
    return { body: body as unknown, shifts: arr(body) };
  }
  if (!isScheduleProvider(c.provider)) throw new SevenError(`This group’s scheduling tool (${c.provider}) isn’t one Coversight reads.`);
  try {
    const shifts = await shiftsFrom(db, c.orgId, c.provider as Other, JSON.parse(unseal(c.tokenSealed)) as Record<string, string>, c.companyId, locationId, from, to, fetchImpl);
    return { body: shifts as unknown, shifts: shifts as unknown as Record<string, unknown>[] };
  } catch (e) {
    if (e instanceof ScheduleError) throw new SevenError(e.message);
    throw e;
  }
}

/** What anyone in the group may see: never the token. */
export async function staffStatus(db: Db, orgId: string) {
  const [c] = await db.select().from(staffConnections).where(eq(staffConnections.orgId, orgId));
  if (!c) return null;
  return { provider: c.provider, companyId: c.companyId, locations: c.locations, serverRoles: c.serverRoles, status: c.status, lastError: c.lastError, checkedAt: c.checkedAt };
}

export async function disconnectSevenShifts(db: Db, v: Pick<Viewer, 'orgId' | 'userId' | 'role'>) {
  if (!can(v.role, 'group.own')) throw new AuthError(403, 'Only an owner can disconnect 7shifts.');
  const [had] = await db.select({ provider: staffConnections.provider }).from(staffConnections).where(eq(staffConnections.orgId, v.orgId));
  await db.delete(staffConnections).where(eq(staffConnections.orgId, v.orgId));
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'staff.disconnected', detail: { provider: had?.provider ?? '7shifts' } });
}

/** Local wall-clock "YYYY-MM-DD HH:MM" in a zone → the UTC instant. */
function zonedToUtc(day: string, min: number, tz: string) {
  const guess = Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10), Math.floor(min / 60), min % 60);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
  const asLocal = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!);
  return new Date(guess - (asLocal - guess));
}

/**
 * Servers on the floor per dinner slot from tonight's published shifts:
 * a shift counts in a slot when it covers the slot's start. Open (unassigned)
 * and deleted shifts don't count; with server roles chosen, only those roles.
 */
export function serversBySlot(shifts: Record<string, unknown>[], day: string, tz: string, serverRoles: string[]) {
  const starts = Array.from({ length: LIVE.slots }, (_, i) => zonedToUtc(day, LIVE.startMin + i * LIVE.slotMin, tz).getTime());
  const out = Array(LIVE.slots).fill(0);
  for (const s of shifts) {
    if (s.deleted || s.open || s.draft) continue;
    if (serverRoles.length && !serverRoles.includes(String(s.role_id))) continue;
    const a = Date.parse(String(s.start)), b = Date.parse(String(s.end));
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    starts.forEach((t, i) => { if (a <= t && t < b) out[i]++; });
  }
  return out;
}

/** Pull tonight's shifts for one room into service_live.staff. Errors are stored, never thrown. */
export async function pullStaff(db: Db, orgId: string, roomId: string, day: string, tz: string, { fetchImpl = fetch, now = new Date() }: { fetchImpl?: Fetch; now?: Date } = {}) {
  const [c] = await db.select().from(staffConnections).where(eq(staffConnections.orgId, orgId));
  const loc = c?.locations.find((l) => l.roomId === roomId);
  if (!c || !loc) return { skipped: true as const };
  try {
    const from = zonedToUtc(day, LIVE.startMin - 6 * 60, tz).toISOString();
    const to = zonedToUtc(day, LIVE.startMin + LIVE.slots * LIVE.slotMin, tz).toISOString();
    const { shifts } = await shiftsOf(db, c, loc.locationId, from, to, fetchImpl);
    const staff = serversBySlot(shifts, day, tz, c.serverRoles);
    await db.insert(serviceLive).values({ orgId, roomId, day, staff, staffAt: now, staffError: null })
      .onConflictDoUpdate({ target: [serviceLive.orgId, serviceLive.roomId, serviceLive.day], set: { staff, staffAt: now, staffError: null } });
    if (c.status !== 'connected') await db.update(staffConnections).set({ status: 'connected', lastError: null, checkedAt: now }).where(eq(staffConnections.orgId, orgId));
    return { ok: true as const, staff };
  } catch (e) {
    const msg = e instanceof SevenError ? e.message : `The stored ${labelOf(c.provider)} details can’t be read. Connect ${labelOf(c.provider)} again.`;
    await db.insert(serviceLive).values({ orgId, roomId, day, staffAt: now, staffError: msg })
      .onConflictDoUpdate({ target: [serviceLive.orgId, serviceLive.roomId, serviceLive.day], set: { staffAt: now, staffError: msg } });
    await db.update(staffConnections).set({ status: 'failing', lastError: msg, checkedAt: now }).where(and(eq(staffConnections.orgId, orgId)));
    return { ok: false as const, error: msg };
  }
}

/** Days of schedule kept each night: yesterday (as it ended up) and the week ahead (as published now). */
export const SCHEDULE_DAYS = { back: 1, ahead: 6 } as const;

const addDay = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/**
 * The schedule history (docs/STORAGE.md): every night, each mapped location's
 * published shifts for yesterday and the week ahead, kept as sent and as
 * scheduled-shift rows by revision, so scheduled-against-worked can be read
 * over weeks. A change to a published shift is a new revision; nothing is
 * overwritten. With no 7shifts, the schedule typed on the Data page is the path.
 */
export async function pullSchedules(db: Db, orgId: string, { fetchImpl = fetch, now = new Date() }: { fetchImpl?: Fetch; now?: Date } = {}) {
  const [c] = await db.select().from(staffConnections).where(eq(staffConnections.orgId, orgId));
  if (!c) return { skipped: '7shifts isn’t connected.' };
  const tool = labelOf(c.provider);
  const { finishRun, keepRaw, startRun, storeSchedule } = await import('./storage');
  const { scheduledShifts } = await import('../lib/data/standard.js');
  const roomRows = await db.select({ id: rooms.id, loc: rooms.loc }).from(rooms).where(eq(rooms.orgId, orgId));
  const out: Record<string, { days: number; revised: number; shifts: number }> = {};
  // The owner hears that the schedule stopped coming in, once a day, with the way to keep going by hand (like Toast's sync).
  const stopped = async (error: string) => {
    const { notify } = await import('./notify');
    await notify(db, { orgId, kind: '7shifts.pull', severity: 'warn', title: `${tool} schedules stopped coming in`, body: `${error} Until it’s fixed, type tonight’s schedule on the Data page, or enter servers on by hand on Today.`, link: '/connect', dedupe: `7shifts-failing:${now.toISOString().slice(0, 10)}` }).catch(() => null);
    return { ok: false as const, error, rooms: out };
  };
  try {
    unseal(c.tokenSealed);
  } catch {
    return stopped(`The stored ${tool} details can’t be read. Connect ${tool} again.`);
  }
  const source = c.provider === '7shifts' ? '7shifts' : `schedule-${c.provider}`;
  for (const loc of c.locations) {
    const tz = String((roomRows.find((r) => r.id === loc.roomId)?.loc as { tz?: unknown } | undefined)?.tz || 'America/Los_Angeles');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
    const runId = await startRun(db, { orgId, roomId: loc.roomId, lane: c.provider === '7shifts' ? '7shifts' : 'schedule' });
    const days: string[] = [];
    let revised = 0, shifts = 0;
    try {
      for (let i = -SCHEDULE_DAYS.back; i <= SCHEDULE_DAYS.ahead; i++) {
        const day = addDay(today, i);
        const from = zonedToUtc(day, 0, tz).toISOString();
        const to = zonedToUtc(day, 24 * 60, tz).toISOString();
        const got = await shiftsOf(db, c, loc.locationId, from, to, fetchImpl, true);
        // A tool that answers by overlap can send last night's late shift again: a shift is kept on the day it starts.
        const mine = c.provider === '7shifts' ? got.shifts : got.shifts.filter((x) => String(x.start) >= from && String(x.start) < to);
        const raw = await keepRaw(db, { orgId, roomId: loc.roomId, source, kind: 'shifts', day, body: got.body, runId });
        const rows = scheduledShifts(mine, c.provider === '7shifts' ? {} : { prefix: c.provider });
        const r = await storeSchedule(db, { orgId, roomId: loc.roomId, source, day, shifts: rows, rawIds: [raw.id], runId });
        days.push(day);
        shifts += rows.length;
        if (r.changed && r.revision > 1) revised++;
      }
      await finishRun(db, runId, { ok: true, days, counts: { shifts, daysRevised: revised } });
    } catch (e) {
      const msg = e instanceof SevenError ? e.message : 'The schedule pull hit an unexpected error. The next run will try again.';
      await finishRun(db, runId, { ok: false, days, rejected: [{ reason: msg }] });
      return stopped(msg);
    }
    out[loc.roomId] = { days: days.length, revised, shifts };
  }
  return { ok: true as const, rooms: out };
}
