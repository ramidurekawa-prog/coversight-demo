// Scheduling tools besides 7shifts: Homebase, Toast Scheduling (Sling), HotSchedules (Fourth) and Square Shifts.
// Each one answers the same two questions 7shifts does (server/sevenshifts.ts): "do these details work, and which
// locations and roles can they see?" and "who is scheduled at this location between these two times?". The shifts
// come back in one shape (the one 7shifts sends: id, user_id, role_id, start, end, open, draft, deleted), so the
// floor count on Today, the schedule history and scheduled-against-worked read every tool the same way.
//
//   Homebase         an API key the owner makes in Homebase (Settings > API). Public API, Bearer key.
//   Toast Scheduling Sling's API. The owner signs in to Sling here once; only the session token Sling returns is
//   (Sling)          kept (sealed), never the password. When Sling ends the session the card says to sign in again.
//   HotSchedules     Fourth's Schedules API: a root URL, username and password Fourth issues when the restaurant
//                    asks for "Schedules API" access. Basic auth; one call, GET <root>/shifts.
//   Square Shifts    rides the Square connection (server/pos-feeds.ts): no extra sign-in.
//
// Field names are from each tool's reference pages and none has been run against a live account: watch the first
// real connection. Nothing here writes to any of them.
import type { Db } from './db/client';
import { squareScheduled } from './pos-feeds';

type Fetch = typeof fetch;
export type ScheduleProvider = '7shifts' | 'homebase' | 'sling' | 'fourth' | 'square';
export const SCHEDULE_PROVIDERS: Record<ScheduleProvider, { name: string; short: string }> = {
  '7shifts': { name: '7shifts', short: '7shifts' },
  homebase: { name: 'Homebase', short: 'Homebase' },
  sling: { name: 'Toast Scheduling (Sling)', short: 'Sling' },
  fourth: { name: 'HotSchedules (Fourth)', short: 'HotSchedules' },
  square: { name: 'Square Shifts', short: 'Square' },
};
export const isScheduleProvider = (p: unknown): p is ScheduleProvider => typeof p === 'string' && Object.prototype.hasOwnProperty.call(SCHEDULE_PROVIDERS, p);

export class ScheduleError extends Error {
  override name = 'ScheduleError';
}

/** A shift as 7shifts sends it; every tool is mapped to this. */
export type Shift = { id: string; user_id: string | null; role_id: string | null; start: string; end: string; open: boolean; draft: boolean; deleted: boolean };
export type Checked = { ok: true; account: string; locations: { id: string; name: string }[]; roles: { id: string; name: string }[]; keep: Record<string, string> } | { ok: false; error: string };

const arr = (x: unknown) => (Array.isArray(x) ? (x as Record<string, unknown>[]) : []);
const str = (x: unknown) => (x == null ? '' : String(x));
const iso = (x: unknown) => { const t = Date.parse(str(x)); return Number.isFinite(t) ? new Date(t).toISOString() : ''; };
const uniq = (xs: { id: string; name: string }[]) => [...new Map(xs.filter((x) => x.id).map((x) => [x.id, x])).values()];

async function call(fetchImpl: Fetch, who: string, url: string, init: RequestInit, refused: string) {
  let res: Response;
  try {
    res = await fetchImpl(url, init);
  } catch {
    throw new ScheduleError(`Couldn’t reach ${who}. Try again in a minute.`);
  }
  if (res.status === 401 || res.status === 403) throw new ScheduleError(refused);
  if (!res.ok) throw new ScheduleError(`${who} answered ${res.status} for ${new URL(url).pathname}.`);
  return { res, body: (await res.json().catch(() => null)) as unknown };
}

/* ------------------------------------------------------------------ Homebase */
const HOMEBASE = 'https://app.joinhomebase.com/api/public';
const hbHeaders = (key: string) => ({ authorization: `Bearer ${key}`, accept: 'application/vnd.homebase-v1+json' });
const HB_REFUSED = 'Homebase didn’t accept that API key. Make a new one in Homebase (Settings, then API) and paste it again.';

async function homebaseCheck(creds: Record<string, string>, fetchImpl: Fetch): Promise<Checked> {
  const key = str(creds.apiKey).trim();
  if (key.length < 10) return { ok: false, error: 'Paste the API key from Homebase.' };
  const { body } = await call(fetchImpl, 'Homebase', `${HOMEBASE}/locations`, { headers: hbHeaders(key) }, HB_REFUSED);
  const locations = arr(body).map((l) => ({ id: str(l.uuid ?? l.id), name: str(l.name ?? l.uuid ?? l.id) }));
  if (!locations.length) return { ok: false, error: 'That key can’t see a Homebase location.' };
  // Homebase keeps the role on each shift as words; the roles offered are the ones on the next week's shifts.
  const from = new Date().toISOString().slice(0, 10), to = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  const roles: { id: string; name: string }[] = [];
  for (const l of locations.slice(0, 5)) {
    const r = await call(fetchImpl, 'Homebase', `${HOMEBASE}/locations/${encodeURIComponent(l.id)}/shifts?start_date=${from}&end_date=${to}&per_page=100`, { headers: hbHeaders(key) }, HB_REFUSED).catch(() => null);
    for (const s of arr(r?.body)) if (s.role) roles.push({ id: str(s.role), name: str(s.role) });
  }
  return { ok: true, account: 'homebase', locations, roles: uniq(roles), keep: { apiKey: key } };
}
async function homebaseShifts(creds: Record<string, string>, locationId: string, from: string, to: string, fetchImpl: Fetch): Promise<Shift[]> {
  const out: Shift[] = [];
  // Homebase asks for dates; the day before `from` is asked too so a shift that starts late the night before is seen.
  const q = `start_date=${from.slice(0, 10)}&end_date=${to.slice(0, 10)}&per_page=100`;
  for (let page = 1; page <= 20; page++) {
    const { body } = await call(fetchImpl, 'Homebase', `${HOMEBASE}/locations/${encodeURIComponent(locationId)}/shifts?${q}&page=${page}`, { headers: hbHeaders(str(creds.apiKey)) }, HB_REFUSED);
    const rows = arr(body);
    for (const s of rows) {
      const start = iso(s.start_at), end = iso(s.end_at);
      if (!start || !end || start >= to || end <= from) continue;
      out.push({ id: str(s.id), user_id: s.user_id == null ? null : str(s.user_id), role_id: s.role ? str(s.role) : null, start, end, open: s.open === true || s.user_id == null, draft: s.published === false, deleted: false });
    }
    if (rows.length < 100) break;
  }
  return out;
}

/* ------------------------------------------------------------------ Sling (Toast Scheduling) */
const SLING = 'https://api.getsling.com/v1';
const SLING_REFUSED = 'Sling ended this sign-in. Sign in to Sling here again.';

async function slingCheck(creds: Record<string, string>, fetchImpl: Fetch): Promise<Checked> {
  let token = str(creds.token).trim();
  if (!token) {
    const email = str(creds.email).trim(), password = str(creds.password);
    if (!/^\S+@\S+\.\S+$/.test(email) || password.length < 4) return { ok: false, error: 'Type the email and password of a Sling admin.' };
    const { res, body } = await call(fetchImpl, 'Sling', `${SLING}/account/login`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ email, password }) }, 'Sling didn’t accept that email and password.');
    token = str(res.headers.get('authorization') ?? (body as { token?: string } | null)?.token).trim();
    if (!token) return { ok: false, error: 'Sling signed in but gave no session. Try again.' };
  }
  const h = { authorization: token, accept: 'application/json' };
  const session = (await call(fetchImpl, 'Sling', `${SLING}/account/session`, { headers: h }, SLING_REFUSED)).body as { org?: { id?: number | string }; user?: { id?: number | string } } | null;
  const org = str(session?.org?.id);
  if (!org) return { ok: false, error: 'That Sling sign-in can’t see a company. Use an admin’s sign-in.' };
  const groups = arr((await call(fetchImpl, 'Sling', `${SLING}/groups`, { headers: h }, SLING_REFUSED)).body);
  const of = (type: string) => groups.filter((g) => g.type === type).map((g) => ({ id: str(g.id), name: str(g.name ?? g.id) }));
  // The password is used for this one call and dropped: only Sling's session token is kept.
  return { ok: true, account: org, locations: of('location'), roles: of('position'), keep: { token, userId: str(session?.user?.id) } };
}
async function slingShifts(creds: Record<string, string>, account: string, locationId: string, from: string, to: string, fetchImpl: Fetch): Promise<Shift[]> {
  const dates = encodeURIComponent(`${from}/${to}`);
  const url = `${SLING}/calendar/${encodeURIComponent(account)}/users/${encodeURIComponent(str(creds.userId))}?dates=${dates}`;
  const { body } = await call(fetchImpl, 'Sling', url, { headers: { authorization: str(creds.token), accept: 'application/json' } }, SLING_REFUSED);
  const out: Shift[] = [];
  for (const s of arr(body)) {
    if (s.type && s.type !== 'shift') continue; // time off and events share the calendar
    if (str((s.location as { id?: unknown } | undefined)?.id) !== locationId) continue;
    const start = iso(s.dtstart), end = iso(s.dtend);
    if (!start || !end) continue;
    const user = (s.user as { id?: unknown } | undefined)?.id;
    out.push({ id: str(s.id), user_id: user == null ? null : str(user), role_id: (s.position as { id?: unknown } | undefined)?.id == null ? null : str((s.position as { id?: unknown }).id), start, end, open: user == null, draft: str(s.status) !== 'published', deleted: false });
  }
  return out;
}

/* ------------------------------------------------------------------ HotSchedules (Fourth Schedules API) */
const FOURTH_HOST = /(^|\.)(fourth\.com|hotschedules\.com|fourthhospitality\.com)$/i;
const FOURTH_REFUSED = 'Fourth didn’t accept that username and password. Check the Schedules API details Fourth sent.';
const ymd = (isoDay: string) => isoDay.slice(0, 10).replace(/-/g, '');

function fourthRoot(raw: string) {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new ScheduleError('Paste the root URL Fourth gave you (it starts with https://).'); }
  // Only Fourth's own hosts: this server never calls an address someone typed that isn't theirs.
  if (u.protocol !== 'https:' || !FOURTH_HOST.test(u.hostname) || u.username || u.password) throw new ScheduleError('That isn’t a Fourth or HotSchedules address. Paste the root URL from Fourth.');
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}
const basic = (c: Record<string, string>) => ({ authorization: `Basic ${Buffer.from(`${c.username}:${c.password}`).toString('base64')}`, accept: 'application/json' });

async function fourthAll(creds: Record<string, string>, from: string, to: string, fetchImpl: Fetch) {
  const root = fourthRoot(str(creds.rootUrl));
  // A shift belongs to the day it ends (Fourth's guide), so one more day is asked for.
  const { body } = await call(fetchImpl, 'Fourth', `${root}/shifts?fromDate=${ymd(from)}&toDate=${ymd(new Date(Date.parse(to) + 864e5).toISOString())}`, { headers: basic(creds) }, FOURTH_REFUSED);
  return arr(Array.isArray(body) ? body : (body as { shifts?: unknown } | null)?.shifts);
}
async function fourthCheck(creds: Record<string, string>, fetchImpl: Fetch): Promise<Checked> {
  const username = str(creds.username).trim(), password = str(creds.password);
  if (!username || !password) return { ok: false, error: 'Type the Schedules API username and password from Fourth.' };
  const c = { rootUrl: fourthRoot(str(creds.rootUrl)), username, password };
  const now = new Date();
  const rows = await fourthAll(c, new Date(now.getTime() - 864e5).toISOString(), new Date(now.getTime() + 7 * 864e5).toISOString(), fetchImpl);
  const locations = uniq(rows.map((s) => ({ id: str(s.locationTnAId), name: str(s.locationName ?? s.locationTnAId) })));
  if (!locations.length) return { ok: false, error: 'Fourth accepted the details, but no published shifts were found for this week, so there is no location to match yet. Publish a schedule and check again.' };
  return { ok: true, account: 'fourth', locations, roles: uniq(rows.map((s) => ({ id: str(s.roleName), name: str(s.roleName) }))), keep: c };
}
async function fourthShifts(creds: Record<string, string>, locationId: string, from: string, to: string, fetchImpl: Fetch): Promise<Shift[]> {
  const out: Shift[] = [];
  for (const [i, s] of (await fourthAll(creds, from, to, fetchImpl)).entries()) {
    if (str(s.locationTnAId) !== locationId) continue;
    // Fourth's times are UTC with no zone written.
    const z = (v: unknown) => iso(/[zZ]|[+-]\d{2}:?\d{2}$/.test(str(v)) ? v : `${str(v)}Z`);
    const start = z(s.startDateTime), end = z(s.endDateTime);
    if (!start || !end || start >= to || end <= from) continue;
    // Only assigned, published shifts are sent (Fourth's guide), so none is open or a draft.
    out.push({ id: `${str(s.fourthAccountId)}:${start}:${i}`, user_id: s.fourthAccountId == null ? null : str(s.fourthAccountId), role_id: s.roleName ? str(s.roleName) : null, start, end, open: false, draft: false, deleted: false });
  }
  return out;
}

/* ------------------------------------------------------------------ one door */
/** Check a tool's details. `keep` is what gets sealed; a password typed for Sling is never in it. */
export async function checkSchedule(db: Db, orgId: string, provider: Exclude<ScheduleProvider, '7shifts'>, creds: Record<string, string>, fetchImpl: Fetch = fetch): Promise<Checked> {
  try {
    if (provider === 'homebase') return await homebaseCheck(creds, fetchImpl);
    if (provider === 'sling') return await slingCheck(creds, fetchImpl);
    if (provider === 'fourth') return await fourthCheck(creds, fetchImpl);
    const sq = await squareScheduled(db, orgId, fetchImpl);
    if (!sq) return { ok: false, error: 'Connect Square first (above). Square Shifts comes in through the same sign-in.' };
    return { ok: true, account: sq.merchant, locations: sq.locations, roles: await sq.roles().catch(() => []), keep: {} };
  } catch (e) {
    return { ok: false, error: e instanceof ScheduleError ? e.message : `Couldn’t reach ${SCHEDULE_PROVIDERS[provider].short}. Try again in a minute.` };
  }
}

/** Shifts at one location that overlap [from, to). Throws ScheduleError with words for the card. */
export async function shiftsFrom(db: Db, orgId: string, provider: Exclude<ScheduleProvider, '7shifts'>, creds: Record<string, string>, account: string, locationId: string, from: string, to: string, fetchImpl: Fetch = fetch): Promise<Shift[]> {
  if (provider === 'homebase') return homebaseShifts(creds, locationId, from, to, fetchImpl);
  if (provider === 'sling') return slingShifts(creds, account, locationId, from, to, fetchImpl);
  if (provider === 'fourth') return fourthShifts(creds, locationId, from, to, fetchImpl);
  const sq = await squareScheduled(db, orgId, fetchImpl);
  if (!sq) throw new ScheduleError('Square isn’t connected any more. Connect Square again.');
  try {
    return await sq.shifts(locationId, from, to);
  } catch (e) {
    throw new ScheduleError(e instanceof Error && e.name === 'FeedError' ? e.message : 'Couldn’t reach Square. Try again in a minute.');
  }
}
