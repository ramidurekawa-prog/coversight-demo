// Mise, the restaurant's brain, on the server. lib/ai/mise.js computes what
// Mise knows, has learned and is deciding, the same in the browser and here.
// This adds Mise's own read: the brain model (BRAIN_MODEL) reads every record
// and says, per level, what it means for the restaurant and, per consultant,
// what it has learned and will do differently. Every figure it writes must be
// in a record the line cited (numbersOk, then sourcedOk) or that line is dropped and the built-in words
// stay. With no key, or the provider down, the built-in words are the read.
import { and, eq } from 'drizzle-orm';

import { rankerExamples } from '../../lib/ai/brain.js';
import { casebook, casebookFacts, endingOf } from '../../lib/ai/casebook.js';
import { evidenceFact, evidenceFor } from '../../lib/ai/evidence.js';
import { evaluateRanker, rankerFact } from '../../lib/ai/ranker.js';
import { signalFact, signalStats } from '../../lib/ai/signals.js';
import { mise } from '../../lib/ai/mise.js';
import { networkPick, roomMoves } from '../../lib/ai/room-moves.js';
import { forecastFacts, networkFacts, numbersOk, ownMoneyOk, pairsOk, roomNames, sourcedOk, sousHash, sousSheet } from '../../lib/ai/sous.js';
import { editStats } from '../../lib/ai/edits.js';
import { effectsFor, learningFacts, realCases } from '../../lib/ai/learning.js';
import { ledgerVerdict, shadowLedger } from '../../lib/ai/train/shadow.js';
import { understandingFacts } from '../../lib/ai/understanding.js';
import { deriveGroup, deriveRoom, money } from '../../lib/data/model.js';
import { loadActions } from '../actions';
import { loadDataset } from '../dataset';
import type { Db } from '../db/client';
import { keepSwitchback } from '../brain';
import { auditLog, snapshots, testWindows } from '../db/schema';
import { InputError } from '../org';
import type { Viewer } from '../session';
import { networkFor, ownsData, sharePattern, shareRoom, sharing } from '../network';
import { effectPool, ownPattern, rankerFor, snapshotStore } from '../network-layer';
import { loadForecast, loadSeries } from '../forecast';
import { covercastFor } from '../page/service';
import { localDay } from '../../lib/data/page/today.js';
import { notify } from '../notify';
import { listTasks } from '../tasks';
import { detailFacts, keptScore } from '../brain-detail';
import { aiAllowance, aiConfigured, askClaude } from './claude';
import { modelFor } from './models';

type Fact = { id: string; topic: string; label: string; text: string; claim?: string };
type V = Pick<Viewer, 'orgId' | 'role' | 'rooms'> & { userId: string | null };

const WHO = `You are Mise, the brain of a restaurant inside Coversight. Mise en place is how a kitchen gets everything in its place before service; you do that for the whole business. You have read every record about this restaurant: what is known about the industry rules it works under, its group, this location, its managers and its team, and the casebook of every change its consultants suggested and how each one turned out.

Your job here is to say what it all means, the way the best consultant the owner ever hired would say it across the pass: plain words a twelve-year-old knows, sentences under fifteen words, "you" and "your", no jargon, no lists, no markdown, US spelling.

Work only from the records. Each line is one record with its id in square brackets. Every figure you write is checked against the records you say you used, and your line is thrown away if one is not there: a figure that is not in a record you list counts as made up, even if it is somewhere else in the records. A dollar figure must come from the record of the level or consultant you are writing about, never from another one's. So copy figures exactly, list the id of the record each one comes from, and never add, round or annualize them. Keep the word that says how sure a figure is: an estimate is never money saved. Never say a consultant beats a person or plain rules; the records do not show that yet. If the records do not say something, do not guess.`;

/** The ids a read stands on: its figures are checked against these records only (sourcedOk in lib/ai/sous.js). */
const USED = { type: 'array', items: { type: 'string' }, description: 'The ids of the records the read draws on, exactly as written in the square brackets. Every figure in the read must be in one of these records. Empty when the read holds no figure.' };

const READ_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['levels', 'consultants'],
  properties: {
    levels: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'read', 'used'], properties: { id: { type: 'string', description: 'The level id: industry, group, location, management or team.' }, read: { type: 'string', description: 'At most two sentences, 30 words: what this level means for the restaurant right now, and the one thing that would teach you more about it.' }, used: USED } } },
    consultants: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['page', 'read', 'used'], properties: { page: { type: 'string', description: 'The consultant’s page id from its record id (track:<page>).' }, read: { type: 'string', description: 'At most two sentences, 30 words, in the consultant’s own voice: what its results taught it and what it now does differently.' }, used: USED } } },
  },
};

/** The records Mise reads: its understanding, the casebook and every case, one line each. */
function records(m: ReturnType<typeof mise>, book: ReturnType<typeof casebook>, room: string): Fact[] {
  const cases = book.cases.map((c: { id: string; title: string; roomName: string; outcome: string; est: number | null; point: number | null; lesson: string }) => ({
    id: `case:${c.id}`, topic: 'track', label: 'Case',
    text: `${c.title} at ${c.roomName}: ${endingOf(c.outcome).label.toLowerCase()}.${c.est ? ` Estimated ${money(c.est)} a week (estimated).` : ''}${c.point != null && endingOf(c.outcome).result ? ` Measured ${money(c.point)} a week.` : ''} ${c.lesson}`,
  }));
  return [...(understandingFacts(m.understanding) as Fact[]), ...(casebookFacts(book, room) as Fact[]), ...cases];
}

/**
 * Mise for one room: the engine, the model and Mise's read per level and per
 * consultant. Kept per room until the records change, so opening Mise
 * doesn't spend a call each time.
 */
type Loaded = NonNullable<Awaited<ReturnType<typeof loadDataset>>>;

/** A room's Covercast for Mise: an own room's (its Toast days), the same cached one Sous and Service read. Null otherwise. */
async function castFor(db: Db, v: V, roomId: string, loaded: Loaded, now: Date) {
  const raw = loaded.ds.rooms[roomId] as { fromToast?: unknown; tz?: string } | undefined;
  if (!raw?.fromToast) return null;
  return covercastFor(db, { ...v, userId: v.userId ?? '' }, roomId, localDay(now, raw.tz || 'America/Los_Angeles'), now, fetch).catch(() => null);
}

/** Everything Mise holds for one room, from the stored data and the room's saved decisions. */
async function build(db: Db, v: V, roomId: string, loaded: Loaded, now: Date, { cast, score = false }: { cast?: any; score?: boolean } = {}) {
  const d = deriveRoom(loaded.ds, roomId);
  const group = deriveGroup(loaded.ds);
  const sample = !!(loaded.org as { sample?: boolean } | undefined)?.sample;
  const [acts, wins, tasks] = await Promise.all([
    // Saved decisions as this viewer's role reads them (no one-person calls, no people notes, no books); the nightly pass reads as the owner, so it reads them all.
    loadActions(db, v.orgId, v.rooms, v.userId, v.role),
    sample ? Promise.resolve([]) : db.select().from(testWindows).where(eq(testWindows.orgId, v.orgId)),
    listTasks(db, v.orgId, v.rooms, v.role),
  ]);
  const saved = (acts[roomId] ?? {}) as Record<string, unknown>;
  const rooms = Object.fromEntries(group.rows.map((r: { id: string; name: string }) => [r.id, r.name]));
  // What restaurants like this one in other groups learned (the shared playbook; empty for a sample group).
  const net = await networkFor(db, v.orgId, d, { sample, now });
  const book = casebook(d, { ...(sample ? { today: loaded.ds.now?.iso } : { windows: wins }), rooms, levels: saved.autonomy as Record<string, number> | undefined, playbook: net.playbook });
  const mine = tasks.filter((t) => t.roomId === roomId);
  // The promoted network ranking, the same one Sous passes (real groups only, refitted on other groups; brainRank's gate decides).
  const ranker = sample ? null : await rankerFor(snapshotStore(db), v.orgId).catch(() => null);
  const moves = roomMoves(d, saved, { windows: wins, tasks: mine, now: now.getTime(), network: ranker ? { ranker } : null, learn: sample ? null : wins });
  // What the brain learned (lib/ai/learning.js), for each brief and as facts: a real group's measured results, the room's
  // own edits, effect sizes (other groups' already-shared records only, never Simulated, never this group, K_ANON per cell)
  // and the test each move would get. A sample group reads none of it but the tests a move would get.
  const tz = (loaded.ds.rooms[roomId] as { tz?: string } | undefined)?.tz || 'America/Los_Angeles';
  const seedNow = (loaded.ds as { now?: { iso?: string } }).now?.iso;
  const asOf = sample ? seedNow ?? localDay(now, tz) : localDay(now, tz);
  const cases = realCases(d, wins, { rooms, asOf });
  const pool = sample ? [] : await effectPool(snapshotStore(db), v.orgId).catch(() => []);
  const sizes = cases.length || pool.length ? effectsFor(d, { cases, asOf, tasks: mine, pool, viewerGroup: v.orgId }) : null;
  const learn = { edits: editStats(saved['brain.edits'] as unknown[]), sizes, today: asOf, seedNow, own: !sample, running: (saved['brain.switchback'] ?? []) as unknown[] };
  const m = mise(d, { book, group, tasks: mine, notes: saved['sous.notes'] as unknown[], mem: saved.sous as Record<string, unknown>, moves, learn });
  // What the room's taps taught it, whether approved changes show in the data, and which ranking is in use
  // (docs/BRAIN.md). Counts from the saved logs only; the tap log itself never leaves the room.
  const signals = (Array.isArray(saved['brain.signals']) ? saved['brain.signals'] : []) as unknown[];
  const name = d.profile?.short ?? roomId;
  const brain = [
    signalFact(signalStats(signals)),
    evidenceFact(evidenceFor(mine, roomId, { room: d.room }), name),
    signals.length ? rankerFact(evaluateRanker(rankerExamples(d, { signals, calls: saved['sous.calls'] as unknown[] }))) : null,
    ...learningFacts(d, saved, { windows: wins, asOf, rooms, tasks: mine, moves, seedNow, own: !sample, pool, viewerGroup: v.orgId }),
  ].filter(Boolean) as Fact[];
  // Covercast's self-check and the days it left out (an own room only; the sample's forecast adds nothing).
  const cc = cast === undefined ? await castFor(db, v, roomId, loaded, now) : cast;
  const forecast = forecastFacts(cc, name) as Fact[];
  // What the network says about this room (benchmarks, the forecast head start, the ranking's gate, industry data), each
  // silent below its floor, so a sample group or an empty network reads, and hashes, exactly as before.
  const report = ranker ? networkPick(d, saved, ranker) : null;
  const layer = sample ? [] : networkFacts({ ...net, ...(report ? { ranker: report } : {}) }) as Fact[];
  // The detailed rows (server/brain-detail.ts): service-level detail on file, Covercast scored by lunch and dinner with
  // staffing priced hour by hour, approved staffing changes read against the clock-ins, and the days the stored rows
  // question. Evidence and checks only; never a sample group, and nothing at all for a room with no stored rows.
  const room = loaded.ds.rooms[roomId] as { tz?: string; fromToast?: unknown; ownBase?: unknown } | undefined;
  // `score`: only the nightly pass re-runs Covercast's day-before calls by service; a page open (loadMise) reads the
  // score that pass kept (mise.state.detail), so opening Consultants never re-runs the backtest.
  const detail = await detailFacts(db, {
    orgId: v.orgId, roomId, sample, room, now, name, tasks: mine, cc, signals: saved['forecast.signals'], score,
    series: () => (room && ownsData(room) ? loadSeries(db, v.orgId, roomId, room, now) : Promise.resolve(null)),
  }).then(async (r) => {
    if (score || !r.detail) return r;
    const kept = await keptScore(db, v.orgId, roomId);
    return kept ? { ...r, facts: [...r.facts, kept], score: kept } : r;
  }).catch(() => ({ detail: null, facts: [], score: null }));
  return { d, m, book, sample, net, tasks: mine, cc, detail, facts: [...records(m, book, name), ...brain, ...forecast, ...layer, ...(detail.facts as Fact[])] };
}

type Built = Awaited<ReturnType<typeof build>>;

async function load(db: Db, v: V) {
  const loaded = await loadDataset(db, v.orgId, v.rooms, v.role);
  if (!loaded) throw new InputError('Organization not found.');
  return loaded;
}

export async function loadMise(db: Db, v: V, roomRaw: unknown, { fetchImpl, now = new Date(), loaded: pre, built }: { fetchImpl?: typeof fetch; now?: Date; loaded?: Loaded; /** The nightly pass's own build of this room, so it is not built (and its rows read) twice. */ built?: Built } = {}) {
  const loaded = pre ?? await load(db, v);
  const ids = Object.keys(loaded.ds.rooms);
  const roomId = typeof roomRaw === 'string' && roomRaw ? roomRaw : ids[0];
  if (!roomId || !ids.includes(roomId)) throw new InputError('That room is not one of yours.');
  const { d, m, book, facts } = built ?? await build(db, v, roomId, loaded, now);
  const [st] = await db.select().from(snapshots).where(and(eq(snapshots.orgId, v.orgId), eq(snapshots.roomId, roomId), eq(snapshots.kind, 'mise.state')));
  const thought = (st?.data as { at?: string } | undefined)?.at ?? null;
  const base = { roomId, thought, model: modelFor('mise.read'), ai: aiConfigured('mise.read'), engine: 'builtin' as 'ai' | 'builtin', reads: { levels: {} as Record<string, string>, consultants: {} as Record<string, string> } };
  if (!aiConfigured('mise.read')) return base;

  // 'sourced, own money, however written or spelled out': a read kept from before the source-linked check, before a read's dollars had
  // to be its own record's, or before money written without a dollar sign or spelled out in words was held to that too, is not reused.
  const hash = sousHash([...facts, { id: 'read', topic: '', label: '', text: 'sourced, own money, however written or spelled out' }]);
  const [snap] = await db.select().from(snapshots).where(and(eq(snapshots.orgId, v.orgId), eq(snapshots.roomId, roomId), eq(snapshots.kind, 'mise')));
  const kept = snap?.data as { hash: string; reads: typeof base.reads } | undefined;
  if (kept?.hash === hash) {
    const n = Object.keys(kept.reads?.levels ?? {}).length + Object.keys(kept.reads?.consultants ?? {}).length;
    return { ...base, engine: n ? 'ai' as const : 'builtin' as const, reads: kept.reads };
  }
  const hold = await aiAllowance(db, v.orgId, 'mise');
  if (!hold) return base;

  const sheet = sousSheet(facts);
  const r = await askClaude<{ levels: { id: string; read: string; used?: string[] }[]; consultants: { page: string; read: string; used?: string[] }[] }>({
    job: 'mise.read', system: WHO, schema: READ_SCHEMA, maxTokens: 3000,
    messages: [{ role: 'user', content: [
      { type: 'text', text: `Records for ${d.profile?.name ?? roomId}:\n${sheet}`, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: `Write your read for each level that has a record (${m.understanding.levels.filter((l: { known: unknown[] }) => l.known.length).map((l: { id: string }) => l.id).join(', ')}) and for each consultant that has a track record (${m.learning.map((k: { page: string }) => k.page).join(', ')}).` },
    ] }],
  }, fetchImpl);
  const reads = { levels: {} as Record<string, string>, consultants: {} as Record<string, string> };
  if (r.ok) {
    // Two checks, both needed. The floor: no figure the records don't hold at all. Then the source: each figure is in a record this read cited.
    // And whose money it is: a read is about one level or one consultant, so each dollar figure is in that one's own record (ownMoneyOk).
    // And names: a figure said of a dish, an item, a supplier or a person is in a cited record about that same one (pairsOk).
    const names = roomNames(d) as string[];
    const ok = (t: unknown, cited: unknown, own: string) => { const s = String(t ?? '').trim(); return s && s.length <= 400 && numbersOk(s, sheet) && sourcedOk(s, cited, facts).ok && ownMoneyOk(s, cited, facts, own).ok && pairsOk(s, cited, facts, names).ok ? s : null; };
    for (const l of r.data.levels ?? []) { const s = ok(l.read, l.used, `know:${l.id}`); if (s && m.understanding.levels.some((x: { id: string }) => x.id === l.id)) reads.levels[l.id] = s; }
    for (const c of r.data.consultants ?? []) { const s = ok(c.read, c.used, `track:${c.page}`); if (s && m.learning.some((x: { page: string }) => x.page === c.page)) reads.consultants[c.page] = s; }
  }
  const engine = Object.keys(reads.levels).length + Object.keys(reads.consultants).length > 0 ? 'ai' as const : 'builtin' as const;
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'mise.read', detail: { roomId, engine, model: r.ok ? r.model : base.model, kept: Object.keys(reads.levels).length + Object.keys(reads.consultants).length } });
  await hold.done();
  // A read the model wrote but none of which passed the checks is kept too (empty), so opening the page again does not spend
  // another call on the same records; it is asked again once the records change. A failed call (off, busy, down) is not kept.
  if (engine === 'ai' || r.ok) {
    const data = { hash, reads };
    await db.insert(snapshots).values({ orgId: v.orgId, roomId, kind: 'mise', data }).onConflictDoUpdate({ target: [snapshots.orgId, snapshots.roomId, snapshots.kind], set: { data, at: now } });
  }
  return { ...base, engine, reads };
}

/**
 * Pool the room's pattern (lib/ai/patterns.js) or take it out. Built from the
 * derived room and the room's own Covercast series, as of the room's local day.
 * The store refuses anything that fails the allow-list or a group that does not share.
 */
async function keepPattern(db: Db, orgId: string, roomId: string, d: unknown, loaded: Loaded, { on, now }: { on: boolean; now: Date }) {
  const store = snapshotStore(db);
  if (!on) { await store.removeRoom(orgId, roomId); return; }
  const room = loaded.ds.rooms[roomId] as { tz?: string; fromToast?: unknown; ownBase?: unknown };
  const series = await loadSeries(db, orgId, roomId, room, now);
  // The sample's days never stand in for a restaurant's own (a room made from the template before its data lands).
  const built = series && series.source !== 'sample' ? ownPattern(d, series, localDay(now, room.tz || 'America/Los_Angeles')) : { pattern: null };
  // Refused or not ready: an old pattern never stays behind.
  const put = built.pattern ? await store.putPattern(orgId, roomId, built.pattern).then(() => true, () => false) : false;
  if (!put) await sharePattern(db, orgId, roomId, null, { on: false });
}

/**
 * What Mise keeps of Covercast's self-check for an own room (docs/MISE.md): the last night scored, the kinds of night
 * it corrects (drift), how far the range is widened, a change of level, how many days were left out, the shadow ledger
 * (the call in use beside the plain one, real nights only) and the fixed past nights every change is re-scored on.
 */
type CastState = {
  through: string | null; nights: number; drift: string[]; widen: number; range: string | null;
  regime: { shifted: boolean; since: string | null; size: number | null; relearning: boolean };
  blocked: number; ledger: unknown[]; verdict: ReturnType<typeof ledgerVerdict>; golden: { ids: string[]; at: string; live?: unknown; candidate?: unknown } | null; version: string | null;
  /** A new day model on trial (lib/data/forecast/index.js `trial`): its call beside V1's each real night; it runs once `verdict.ready`. */
  trial?: { model: string; ledger: unknown[]; verdict: ReturnType<typeof ledgerVerdict> } | null;
};
/** What Mise keeps between passes for a room: enough to tell what changed. */
type State = { hash: string; at: string; known: number; gaps: number; smarter: string[]; closed: string[]; before: number; during: number; covercast?: CastState; detail?: DetailState };
/** What Mise keeps of the detailed rows: how many days it read, and the by-service score (Sous reads it from here). */
type DetailState = { through: string; days: number; scheduleDays: number; score: Fact | null };

/** The fixed past nights stay until fewer than this many of them are still scored; then a new set is picked. */
const GOLDEN_KEEP = 20;

/**
 * Covercast's self-check as Mise keeps it, from the room's forecast and the state before. Pure apart from the inputs.
 * The ledger appends last night's call in use beside the plain call (lib/ai/train/shadow.js shadowLedger); it is
 * reported, never used to change the forecast.
 */
function castState(cc: any, prev: CastState | undefined, now: Date): CastState | null {
  const t = cc?.ready ? cc.tune : null;
  if (!t) return null;
  const night = t.night as { iso: string; live: number; candidate: number; actual: number; model: string } | null;
  // In use: the tuned call; beside it: the plain one, so the ledger shows whether the correction earns its place.
  const ledger = night ? shadowLedger(prev?.ledger ?? [], { iso: night.iso, live: night.candidate, candidate: night.live, actual: night.actual, model: night.model }) : (prev?.ledger ?? []);
  const scored = t.golden?.scored as { live?: { n: number }; candidate?: { n: number } } | null;
  const keep = prev?.golden?.ids?.length && (!scored || (scored.live?.n ?? 0) >= GOLDEN_KEEP);
  const golden = keep ? { ...prev!.golden!, ...(scored ? { live: scored.live, candidate: scored.candidate } : {}) } : (t.golden?.pick?.length ? { ids: t.golden.pick as string[], at: now.toISOString() } : null);
  return {
    through: t.card?.through ?? null, nights: t.card?.n ?? 0, drift: Object.keys(t.drift ?? {}).sort(), widen: t.widen ?? 1, range: t.range?.state ?? null,
    regime: { shifted: !!t.regime?.shifted, since: t.regime?.since ?? null, size: t.regime?.size ?? null, relearning: !!t.relearning },
    blocked: Array.isArray(cc.quality?.blocked) ? cc.quality.blocked.length : 0,
    ledger, verdict: ledgerVerdict(ledger), golden, version: cc.version ?? null,
    trial: trialState(cc.trial, prev?.trial ?? null),
  };
}

/**
 * The day pick's shadow trial as Mise keeps it: last night's call by the model on trial beside V1's, real nights only,
 * the ledger starting again when the pick changes (shadowLedger keeps one model's rows). Once its verdict is ready the
 * forecast runs it (server/forecast.ts passes the verdict back); a trial that ended (V1 picked again) is dropped.
 */
export function trialState(t: { model?: string; night?: { iso: string; live: number; candidate: number; actual: number; model: string } | null } | undefined, prev: CastState['trial']): CastState['trial'] {
  if (!t?.model) return null;
  const before = prev?.model === t.model ? prev.ledger : [];
  const ledger = t.night ? shadowLedger(before, { ...t.night, model: t.model }) : shadowLedger(before, { model: t.model } as Parameters<typeof shadowLedger>[1]);
  return { model: t.model, ledger, verdict: ledgerVerdict(ledger) };
}

/**
 * Mise, always on. Re-reads every room of a group whenever data arrives (a
 * Toast sync, a linked sheet, an entry or import, a test checkpoint) and
 * nightly, without anyone opening a page. When the records changed it keeps
 * the new state, tells the room's people what it learned from any test that
 * closed since its last pass (once per test), and, with the AI engine on,
 * re-writes its read. The first pass for a room only takes stock.
 */
export async function thinkMise(db: Db, orgId: string, { now = new Date(), fetchImpl }: { now?: Date; fetchImpl?: typeof fetch } = {}) {
  const v: V = { orgId, userId: null, role: 'owner', rooms: null };
  const loaded = await loadDataset(db, orgId, null);
  if (!loaded) return { rooms: 0, changed: 0, learned: 0 };
  let changed = 0;
  let learned = 0;
  const ids = Object.keys(loaded.ds.rooms);
  // Shared only while the owner's latest choice is yes, and never for a sample group.
  const share = await sharing(db, orgId);
  // Alternating-day tests: keep each planned day's reading while the data still holds it.
  await keepSwitchback(db, orgId, loaded, now).catch(() => null);
  for (const roomId of ids) {
    const [snap0] = await db.select().from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, roomId), eq(snapshots.kind, 'mise.state')));
    const prev0 = snap0?.data as State | undefined;
    // An own room's forecast, re-scoring the fixed past nights Mise keeps for it (the same cached one otherwise).
    const raw = loaded.ds.rooms[roomId] as { fromToast?: unknown } | undefined;
    const golden = prev0?.covercast?.golden?.ids ?? null;
    const cast = raw?.fromToast
      ? (golden?.length ? await loadForecast(db, { ...v, userId: v.userId ?? '' }, roomId, { now, days: 2, golden }).then((r) => (r.forecast?.ready ? r.forecast : null), () => null) : await castFor(db, v, roomId, loaded, now))
      : null;
    const built = await build(db, v, roomId, loaded, now, { cast, score: true });
    const { d, m, book, sample, facts, tasks, cc, detail } = built;
    // Pooled only from a room's own data: never a sample group, and never a room made from the
    // template that still holds the sample's figures (ownsData), whatever the owner chose.
    const pools = share && !sample && ownsData(loaded.ds.rooms[roomId]);
    // Each shared record says whether its change was made (`exec`), read from the room's tasks; still shareable() only.
    await shareRoom(db, orgId, roomId, d, book, { on: pools, now, tasks });
    // The room's weekly rhythm (docs/NETWORK_LAYER.md): pooled under the same yes, never for a sample group.
    await keepPattern(db, orgId, roomId, d, loaded, { on: pools, now }).catch(() => null);
    const hash = sousHash(facts);
    const prev = prev0;
    // Covercast's self-check, kept every pass a new night was scored (even when the facts did not change), and said once:
    // a changed restaurant it is relearning from, and a kind of night it has started to correct.
    const covercast = sample ? null : castState(cc, prev?.covercast, now);
    const castMoved = !!covercast && (covercast.through !== (prev?.covercast?.through ?? null) || JSON.stringify(covercast.golden) !== JSON.stringify(prev?.covercast?.golden ?? null) || JSON.stringify(covercast.trial ?? null) !== JSON.stringify(prev?.covercast?.trial ?? null));
    if (covercast && prev) {
      if (covercast.regime.shifted && covercast.regime.since && !(prev.covercast?.regime?.shifted && prev.covercast.regime.since === covercast.regime.since)) {
        await notify(db, { orgId, roomId, kind: 'mise.relearning', title: 'Covercast noticed your restaurant changed', body: covercast.regime.relearning ? 'Your covers moved to a new level and stayed there. Covercast now learns more from the weeks since.' : 'Your covers moved to a new level. Covercast checked and still learns from all your history, because that forecast better.', link: '/trends', dedupe: `regime:${roomId}:${covercast.regime.since}` });
      }
      const had = new Set(prev.covercast?.drift ?? []);
      for (const seg of covercast.drift.filter((x) => !had.has(x))) {
        await notify(db, { orgId, roomId, kind: 'mise.drift', title: 'Covercast corrected a kind of night', body: 'Its day-before calls for one kind of night kept missing the same way, so it now adjusts them. It checks the correction on later nights.', link: '/service', dedupe: `drift:${roomId}:${seg}:${localDay(now, 'UTC').slice(0, 7)}` });
      }
    }
    if (prev?.hash === hash) {
      if (castMoved) await db.update(snapshots).set({ data: { ...prev, covercast }, at: now }).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, roomId), eq(snapshots.kind, 'mise.state')));
      continue;
    }
    changed++;
    const closed = book.cases.filter((c: { room: string; outcome: string }) => c.room === roomId && endingOf(c.outcome).result) as { id: string; title: string; lesson: string }[];
    if (prev && !sample) {
      const had = new Set(prev.closed);
      for (const c of closed.filter((x) => !had.has(x.id))) {
        const told = await notify(db, { orgId, roomId, kind: 'mise.learned', title: `Mise learned from “${c.title}”`, body: c.lesson, link: '/consultants', dedupe: `mise:${roomId}:${c.id}` });
        if (told) learned++;
      }
    }
    const u = m.understanding;
    const kept: DetailState | null = detail.detail ? { through: detail.detail.to, days: detail.detail.days, scheduleDays: detail.detail.scheduleDays, score: detail.score } : null;
    const data: State = { hash, at: now.toISOString(), known: u.known, gaps: u.gaps, smarter: u.smarter.slice(0, 3).map((g: { need: string }) => g.need), closed: closed.map((c) => c.id), before: m.loop.before.length, during: m.loop.during.length, ...(covercast ? { covercast } : prev?.covercast ? { covercast: prev.covercast } : {}), ...(kept ? { detail: kept } : {}) };
    await db.insert(snapshots).values({ orgId, roomId, kind: 'mise.state', data }).onConflictDoUpdate({ target: [snapshots.orgId, snapshots.roomId, snapshots.kind], set: { data, at: now } });
    if (aiConfigured('mise.read')) await loadMise(db, v, roomId, { loaded, now, built, ...(fetchImpl ? { fetchImpl } : {}) }).catch(() => null);
  }
  return { rooms: ids.length, changed, learned };
}
