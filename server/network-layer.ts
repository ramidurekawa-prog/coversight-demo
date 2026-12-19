// The network layer's store (docs/NETWORK_LAYER.md section 7.1): everything
// that pools, trains or reads restaurants like yours goes through
// `NetworkStore`, so real tables can replace the snapshot kinds later
// (section 9) and only `snapshotStore` changes.
//
// Rules held here, in one place:
//  - `pooling(orgId)` is the only consent check: a real (not sample) group
//    whose owner's latest `network.share` says yes (server/network.ts sharing()) and that counts (counts(): a pilot or paying account with a live POS feed); see pools().
//  - Nothing is pooled unless its validator passes (shareablePattern() for
//    patterns, trainer.shareable() for model params); validators reject, never trim.
//  - Reads drop the viewer's own group before anything is built for it.
//  - A model is used only when the registry promoted one, and for a viewer it is
//    refitted on other groups only, so the viewer's own group never counts toward
//    what it is shown. The refit is the promoted trainer's own fit (the procedure
//    that was scored on restaurants it never saw), never a different one, and it
//    is kept a minute per group so a forecast does not refit each time.
//    Because what is served is that refit (not the stored params), a rollback
//    turns it off until a later night promotes again (`servable()`).
//  - Anything built from a Simulated row says so; a route that gets one refuses it.
import { createHash } from 'node:crypto';

import { NETWORK } from '../lib/ai/casebook.js';
import { benchmark, heldMembers, memberKey, membersOf, shownCount } from '../lib/ai/benchmarks.js';
import { NET_MIN, RANKER_TRAINER, rankerTrainer } from '../lib/ai/network-ranker.js';
import { networkPick } from '../lib/ai/room-moves.js';
import { K_ANON, buildPattern, cohortOf, regionOf, shareablePattern } from '../lib/ai/patterns.js';
import { trainStep } from '../lib/ai/train/promote.js';
import { promotable } from '../lib/ai/train/honesty.js';
import { currentModel, registrySummary } from '../lib/ai/train/registry.js';
import { PRIOR_TRAINER, priorStatus } from '../lib/data/forecast/network-prior.js';
import { FOOD_CATEGORIES, SERIES, entriesToPoints, eventSeriesFor, industryNeeds, keepLastFeed, mergePoints, wageSeriesFor } from '../lib/data/industry/index.js';
import { and, desc, eq } from 'drizzle-orm';
import { loadDataset } from './dataset';
import { localDay } from '../lib/data/page/today.js';
import type { Db } from './db/client';
import { actions, snapshots } from './db/schema';
import { industryFeeds, type IndustryFeedStatus, type IndustryPoint } from './industry-feeds';
import {
  INDUSTRY_KIND, MODELS_KIND, PATTERNS_KIND, POOLED_KINDS, forgetPool, loadModelCopy, loadPatternPool, loadPool, pools, removeRoomRows, sharePattern, withdraw, writeModelCopy,
} from './network';

export { INDUSTRY_KIND, MODELS_KIND, PATTERNS_KIND, POOLED_KINDS };

/* eslint-disable @typescript-eslint/no-explicit-any */
export type PatternRecord = Record<string, any>;
export type PoolPattern = { group: string; location: string; pattern: PatternRecord; simulated?: true };
export type PoolRecords = { group: string; location: string; situation: unknown; records: unknown[]; simulated?: true };
export type Registry = NonNullable<Parameters<typeof registrySummary>[0]>;
export type ModelName = 'prior' | 'ranker';
export type IndustryCopy = { points: IndustryPoint[]; statuses: IndustryFeedStatus[]; at: string };

export interface NetworkStore {
  pooling(orgId: string): Promise<boolean>;
  putPattern(orgId: string, roomId: string, p: PatternRecord): Promise<void>;
  removeRoom(orgId: string, roomId: string): Promise<void>;
  removeGroup(orgId: string): Promise<void>;
  loadPatterns(): Promise<PoolPattern[]>;
  loadRecords(): Promise<PoolRecords[]>;
  getRegistry(model: ModelName): Promise<Registry | null>;
  putRegistry(model: ModelName, reg: Registry): Promise<void>;
  getIndustry(orgId: string): Promise<IndustryCopy | null>;
  putIndustry(orgId: string, v: IndustryCopy): Promise<void>;
  /** Who a room's benchmark was last drawn from, as hashed member keys (heldMembers in lib/ai/benchmarks.js). */
  getHeld?(orgId: string, roomId: string): Promise<string[] | null>;
  putHeld?(orgId: string, roomId: string, keys: string[]): Promise<void>;
}

/** A room's benchmark members, hashed: kept per room, never in the group's export (server/team.ts). */
export const HELD_KIND = 'network.held';
/** A member key as it is kept: a hash, so the stored list names no group or room. */
export const heldKey = (r: { group: string; location: string }) => createHash('sha256').update(memberKey(r)).digest('hex').slice(0, 20);

/** Kinds that leave the group (removed on a no; skipped by the job status, the agents store and the group export where it says so). */
export const isPooledKind = (kind: string) => (POOLED_KINDS as readonly string[]).includes(kind);

/** Time the nightly `train` step may take inside Mise's slot (the route allows 300 s). */
export const TRAIN_BUDGET_MS = 60_000;

/** The trainers in production. The ranker labels each unit's cohort with the real region (it does not use it). */
export const TRAINERS = { prior: PRIOR_TRAINER, ranker: rankerTrainer({ kAnon: K_ANON, regionOf }) } as const;

/** Only params a trainer calls shareable leave the trainer; anything else is dropped before it is stored. */
function cleanRegistry(model: ModelName, reg: Registry): Registry | null {
  if (!reg || typeof reg !== 'object' || reg.model !== model || !Array.isArray(reg.history)) return null;
  const trainer = TRAINERS[model];
  const params: Record<string, any> = {};
  for (const [k, m] of Object.entries(reg.params ?? {})) {
    let ok = false;
    try { ok = trainer.shareable(m) === true; } catch { ok = false; }
    if (ok) params[k] = m;
  }
  const current = reg.current != null && params[String(reg.current)] !== undefined ? reg.current : null;
  return JSON.parse(JSON.stringify({ ...reg, current, params }));
}

/* ------------------------------------------------------------------ snapshots (today) */

/** The store over `snapshots` kinds (no migration). */
export function snapshotStore(db: Db): NetworkStore {
  return {
    pooling: (orgId) => pools(db, orgId),
    async putPattern(orgId, roomId, p) {
      // The one consent check (with who counts, server/network.ts counts()), then the allow-list; either failing takes the room's pattern out.
      const on = await pools(db, orgId);
      if (!on || !shareablePattern(p).ok) throw new Error(on ? 'Pattern refused: it did not pass the allow-list.' : 'Pattern refused: this group does not share or does not count yet.');
      await sharePattern(db, orgId, roomId, p, { on: true });
      forgetPool();
    },
    async removeRoom(orgId, roomId) { await removeRoomRows(db, orgId, roomId); forgetPool(); },
    async removeGroup(orgId) { await withdraw(db, orgId); },
    loadPatterns: () => loadPatternPool(db) as Promise<PoolPattern[]>,
    loadRecords: () => loadPool(db) as Promise<PoolRecords[]>,
    async getRegistry(model) {
      const copy = await loadModelCopy(db);
      const reg = copy?.[model] as Registry | undefined;
      return reg ? cleanRegistry(model, reg) : null;
    },
    async putRegistry(model, reg) {
      const clean = cleanRegistry(model, reg);
      if (!clean) return;
      const copy = (await loadModelCopy(db)) ?? {};
      await writeModelCopy(db, { v: 'models-1', prior: copy.prior ?? null, ranker: copy.ranker ?? null, [model]: clean });
    },
    async getIndustry(orgId) {
      const [row] = await db.select({ data: snapshots.data }).from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, ''), eq(snapshots.kind, INDUSTRY_KIND)));
      return (row?.data as IndustryCopy | undefined) ?? null;
    },
    async getHeld(orgId, roomId) {
      const [row] = await db.select({ data: snapshots.data }).from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, roomId), eq(snapshots.kind, HELD_KIND)));
      const keys = (row?.data as { keys?: unknown } | undefined)?.keys;
      return Array.isArray(keys) ? keys.map(String) : null;
    },
    async putHeld(orgId, roomId, keys) {
      const data = { keys: [...keys].sort() };
      await db.insert(snapshots).values({ orgId, roomId, kind: HELD_KIND, data })
        .onConflictDoUpdate({ target: [snapshots.orgId, snapshots.roomId, snapshots.kind], set: { data, at: new Date() } });
    },
    async putIndustry(orgId, v) {
      const data = JSON.parse(JSON.stringify({ points: v.points ?? [], statuses: v.statuses ?? [], at: v.at }));
      await db.insert(snapshots).values({ orgId, roomId: '', kind: INDUSTRY_KIND, data })
        .onConflictDoUpdate({ target: [snapshots.orgId, snapshots.roomId, snapshots.kind], set: { data, at: new Date() } });
    },
  };
}

/* ------------------------------------------------------------------ in memory (tests, the browser preview) */

export type MemoryStore = NetworkStore & {
  /** The group's choice and whether it is a sample copy (the snapshot store reads both from the database). */
  setGroup(orgId: string, g: { on: boolean; sample?: boolean }): void;
  /** A room's shared records, as server/network.ts shareRoom keeps them. */
  putRecords(orgId: string, roomId: string, v: { situation: unknown; records: unknown[] }): void;
};

/**
 * The same interface in memory. `simulated` rows (the Simulated test network)
 * may be seeded: each must carry `simulated: true` or it is dropped, and they count
 * only while their group pools, like any other row.
 */
export function memoryStore({ simulated }: { simulated?: { patterns?: PoolPattern[]; records?: PoolRecords[] } } = {}): MemoryStore {
  const groups = new Map<string, { on: boolean; sample: boolean }>();
  const patterns = new Map<string, PoolPattern>();
  const records = new Map<string, PoolRecords>();
  const registries = new Map<string, Map<ModelName, Registry>>();
  const industry = new Map<string, IndustryCopy>();
  const held = new Map<string, string[]>();
  const pools = (orgId: string) => { const g = groups.get(orgId); return !!g && g.on && !g.sample; };
  for (const p of simulated?.patterns ?? []) if (p?.simulated === true) { patterns.set(p.location, p); if (!groups.has(p.group)) groups.set(p.group, { on: true, sample: false }); }
  for (const r of simulated?.records ?? []) if (r?.simulated === true) { records.set(r.location, r); if (!groups.has(r.group)) groups.set(r.group, { on: true, sample: false }); }
  const drop = (orgId: string, roomId?: string) => {
    for (const m of [patterns, records]) for (const k of [...m.keys()]) if (roomId == null ? k.startsWith(`${orgId}:`) : k === `${orgId}:${roomId}`) m.delete(k);
  };
  return {
    setGroup(orgId, g) {
      const was = pools(orgId);
      groups.set(orgId, { on: !!g.on, sample: !!g.sample });
      // Like withdraw(): a group that stops pooling takes its rows out, and every model that may have learned from it.
      if (!pools(orgId)) { drop(orgId); if (was) registries.clear(); else registries.delete(orgId); }
    },
    putRecords(orgId, roomId, v) {
      if (!pools(orgId)) { drop(orgId, roomId); return; }
      records.set(`${orgId}:${roomId}`, { group: orgId, location: `${orgId}:${roomId}`, situation: v.situation ?? null, records: Array.isArray(v.records) ? v.records : [] });
    },
    async pooling(orgId) { return pools(orgId); },
    async putPattern(orgId, roomId, p) {
      const ok = shareablePattern(p);
      if (!pools(orgId) || !ok.ok) throw new Error(pools(orgId) ? 'Pattern refused: it did not pass the allow-list.' : 'Pattern refused: this group does not share.');
      patterns.set(`${orgId}:${roomId}`, { group: orgId, location: `${orgId}:${roomId}`, pattern: ok.pattern });
    },
    async removeRoom(orgId, roomId) { drop(orgId, roomId); },
    async removeGroup(orgId) { drop(orgId); registries.clear(); },
    async loadPatterns() { return [...patterns.values()].filter((p) => pools(p.group) && shareablePattern(p.pattern).ok).map((p) => JSON.parse(JSON.stringify(p))); },
    async loadRecords() { return [...records.values()].filter((r) => pools(r.group)).map((r) => JSON.parse(JSON.stringify(r))); },
    async getRegistry(model) {
      for (const [orgId, regs] of registries) if (pools(orgId) && regs.get(model)) return JSON.parse(JSON.stringify(regs.get(model)));
      return null;
    },
    async putRegistry(model, reg) {
      const clean = cleanRegistry(model, reg);
      if (!clean) return;
      for (const [orgId] of groups) {
        if (!pools(orgId)) continue;
        if (!registries.has(orgId)) registries.set(orgId, new Map());
        registries.get(orgId)!.set(model, clean);
      }
    },
    async getIndustry(orgId) { return industry.has(orgId) ? JSON.parse(JSON.stringify(industry.get(orgId))) : null; },
    async putIndustry(orgId, v) { industry.set(orgId, JSON.parse(JSON.stringify(v))); },
    async getHeld(orgId, roomId) { return held.has(`${orgId}:${roomId}`) ? [...held.get(`${orgId}:${roomId}`)!] : null; },
    async putHeld(orgId, roomId, keys) { held.set(`${orgId}:${roomId}`, [...keys].sort()); },
  };
}

/* ------------------------------------------------------------------ training (the `train` job) */

/**
 * One training pass over the pool, for each model, inside the time budget.
 * Records the decision in each model's registry. The detail holds counts and
 * reasons only (registrySummary), never params, ids or rows.
 */
export async function runTraining(store: NetworkStore, { now = new Date(), budgetMs = TRAIN_BUDGET_MS, clock = Date.now }: { now?: Date; budgetMs?: number; clock?: () => number } = {}) {
  const start = clock();
  const [patterns, records] = await Promise.all([store.loadPatterns(), store.loadRecords()]);
  const out: Record<string, unknown> = {};
  for (const id of ['prior', 'ranker'] as const) {
    if (clock() - start > budgetMs) { out[id] = { skipped: 'time' }; continue; }
    const reg = await store.getRegistry(id);
    // A real pool only (docs/NETWORK_LAYER.md 6.5): a candidate first runs quietly beside the model in use (shadow) and is
    // re-scored on a fixed set of held-out restaurants (golden) before it can replace it. trainStep is pure, so the plain
    // step is worked out first and the gated one only when its evidence is real; a Simulated pool keeps today's decisions.
    const plain = trainStep(TRAINERS[id], { patterns, records }, reg, { now, validate: shareablePattern });
    const { registry, record } = (plain.record as { evidence?: string }).evidence === 'real'
      ? trainStep(TRAINERS[id], { patterns, records }, reg, { now, validate: shareablePattern, shadow: true, golden: true })
      : plain;
    await store.putRegistry(id, registry as Registry);
    out[id] = { decision: record.decision, reason: record.reason, trainedOn: record.trainedOn, heldOut: record.heldOut, simulated: record.simulated, evidence: (record as { evidence?: string }).evidence ?? null, summary: registrySummary(registry) };
  }
  return out;
}

/* ------------------------------------------------------------------ what one room may see */

const counts = (rows: { group: string; location: string }[]) => ({ restaurants: new Set(rows.map((r) => r.location)).size, groups: new Set(rows.map((r) => r.group)).size });
const NEED = { restaurants: NETWORK.locations, groups: NETWORK.groups };

/**
 * A pool count as it may be shown: coarse (steps of 5) and 0 below K_ANON, so
 * that comparing two readings never shows one group joining or leaving.
 */
export const shownPool = (c: { restaurants: number; groups: number }) => {
  const restaurants = shownCount(c.restaurants, K_ANON.restaurants), groups = shownCount(c.groups, K_ANON.groups);
  // Below either floor both read 0: a group count beside "fewer than 5 restaurants" would narrow it down.
  return restaurants && groups ? { restaurants, groups } : { restaurants: 0, groups: 0 };
};

/** The plain sentence for a pool below the floor, from the coarse count only. */
export function poolOffSay(c: { restaurants: number; groups: number }) {
  const shown = shownPool(c).restaurants;
  return shown ? `Off: at least ${shown} of ${NEED.restaurants} restaurants like yours so far.` : `Off: fewer than ${K_ANON.restaurants} of ${NEED.restaurants} restaurants like yours so far.`;
}

/**
 * Whether a registry's model may be served. A viewer gets a refit of the
 * promoted trainer on other groups (never the stored params, which may hold
 * the viewer's own group), so every promoted version serves the same thing.
 * A rollback says the procedure no longer beat the plain rule, so it turns the
 * refit off until a later promote: the newest promote or rollback in the
 * history must be the promote of the version in use. With neither still in the
 * history (it keeps the newest REGISTRY_MAX records), the version in use stands.
 */
export function servable(reg: Registry | null, trainer: { id: string; version: string }): boolean {
  if (!currentModel(reg, trainer)) return false;
  const history = (reg as { history?: { decision?: string; version?: number; simulated?: boolean }[] }).history ?? [];
  const last = [...history].reverse().find((h) => h?.decision === 'promote' || h?.decision === 'rollback');
  if (!last) return true;
  // The honesty gate (lib/ai/train/honesty.js): never on Simulated or mixed evidence, and a shadow promote only after real runs.
  return last.decision === 'promote' && last.version === (reg as { current?: number | null }).current && last.simulated !== true && promotable(reg, trainer);
}

/** Refits kept a minute per (model, group), keyed by the pool read they came from. */
const REFIT_MS = 60_000;
const refits = new Map<string, { at: number; key: string; model: any }>();
async function refit(model: ModelName, orgId: string, pool: { location: string }[], fit: () => any, now = Date.now()) {
  const k = `${model}:${orgId}`;
  // The same rooms in the pool (a cached read, or the same rows re-read) give the same refit.
  const key = pool.map((r) => r.location).join('|');
  const hit = refits.get(k);
  if (hit && hit.key === key && now - hit.at < REFIT_MS) return hit.model;
  const m = fit();
  refits.set(k, { at: now, key, model: m });
  if (refits.size > 500) refits.delete(refits.keys().next().value!);
  return m;
}
/** Forget the kept refits (tests). */
export const forgetRefits = () => refits.clear();

/** The pool's size, other groups only, against the network floor. */
export async function poolSize(store: NetworkStore, orgId: string) {
  const [patterns, records] = await Promise.all([store.loadPatterns(), store.loadRecords()]);
  const others = (rows: { group: string; location: string }[]) => rows.filter((r) => r.group !== orgId);
  const p = counts(others(patterns)), r = counts(others(records));
  return { patterns: p, records: r, need: { ...NEED } };
}

/**
 * The forecast prior for one room's cohort: only while a prior has been promoted,
 * refitted with the promoted trainer's own fit on other groups' patterns, so the
 * viewer's own group never counts and the procedure is the one that was scored.
 * `d` may be a function, called only when a prior is in play (a forecast then
 * derives the room only when it is needed). `status` is the plain sentence Sous
 * and Covercast say, from coarse counts only. Sample groups get none.
 */
export async function priorFor(store: NetworkStore, orgId: string, d: unknown, { sample = false }: { sample?: boolean } = {}) {
  if (sample) return { prior: null, status: { on: false, say: 'Off: sample data never joins restaurants like yours.' } };
  const pool = await store.loadPatterns();
  const patterns = pool.filter((p) => p.group !== orgId);
  const have = counts(patterns);
  if (have.restaurants < NEED.restaurants || have.groups < NEED.groups) return { prior: null, status: { on: false, say: poolOffSay(have) } };
  let prior: any = null;
  if (servable(await store.getRegistry('prior'), PRIOR_TRAINER)) {
    const room = typeof d === 'function' ? (d as () => unknown)() : d;
    const model = await refit('prior', orgId, pool, () => TRAINERS.prior.fit(TRAINERS.prior.toUnits({ patterns })));
    prior = model?.priors?.[cohortOf(room).key] ?? null;
  }
  // A Simulated prior is never used.
  if (prior?.simulated) prior = null;
  return { prior, status: priorStatus({ prior, have, need: NEED }) };
}

/**
 * The network ranking for one group: only while a ranker has been promoted,
 * refitted with the promoted trainer's own fit on other groups' records (the
 * viewer's group is never in it). Null below NET_MIN. The per-room gate
 * (pickNetworkRanker in brainRank) still decides use.
 */
export async function rankerFor(store: NetworkStore, orgId: string, { sample = false }: { sample?: boolean } = {}) {
  if (sample) return null;
  if (!servable(await store.getRegistry('ranker'), RANKER_TRAINER)) return null;
  const pool = await store.loadRecords();
  const units = TRAINERS.ranker.toUnits({ records: pool.filter((p) => p.group !== orgId && !p.simulated) });
  const rows = units.reduce((n: number, u: any) => n + u.rows.length, 0);
  const groups = new Set(units.map((u: any) => u.group)).size;
  if (units.length < NET_MIN.restaurants || groups < NET_MIN.groups || rows < NET_MIN.rows) return null;
  return refit('ranker', orgId, pool, () => TRAINERS.ranker.fit(units));
}

/**
 * Other groups' shared decision records, for learning how big each kind of change has been (lib/ai/effects.js):
 * already-shared records only (no new pooled kind, nothing new goes through pooling()), never a Simulated row, never
 * the viewer's own group, and nothing below the pool-wide NETWORK floor. effectSizes() applies K_ANON per cell and
 * never turns a pooled share into this room's dollars. Empty for a sample group.
 */
export async function effectPool(store: NetworkStore, orgId: string, { sample = false }: { sample?: boolean } = {}): Promise<PoolRecords[]> {
  if (sample) return [];
  const pool = (await store.loadRecords()).filter((p) => p.group !== orgId && !p.simulated);
  const have = counts(pool);
  return have.restaurants < NEED.restaurants || have.groups < NEED.groups ? [] : pool;
}

/** The empty, off benchmark a sample group or a missing pattern gets. */
export function offBenchmark(why: string) {
  return { on: false, need: { pool: { ...NETWORK }, cell: { restaurants: 10, groups: 3 } }, have: { restaurants: 0, groups: 0 }, level: null, simulated: false, rows: [], why };
}

/**
 * One room's benchmarks against restaurants like it in other groups. Off for a
 * sample group, below the floors, and whenever anything Simulated is in it.
 */
export async function benchmarksFor(store: NetworkStore, orgId: string, own: PatternRecord | null, { sample = false, roomId }: { sample?: boolean; roomId?: string } = {}) {
  if (sample) return offBenchmark('Sample data never joins restaurants like yours.');
  if (!own) return offBenchmark('Your restaurant needs a few weeks of history before it can be compared.');
  const pool = await store.loadPatterns();
  // The cohort moves in steps of REFRESH_MIN newcomers, per room (heldMembers): a band never moves for one restaurant joining.
  let members: string[] | null = null;
  if (roomId && store.getHeld && store.putHeld) {
    const step = heldMembers(membersOf(pool, own, { group: orgId, key: heldKey }), await store.getHeld(orgId, roomId));
    members = step.use;
    if (step.refreshed) await store.putHeld(orgId, roomId, step.use);
  }
  const b = benchmark(pool, own, { group: orgId, members, key: heldKey });
  // A route or screen never shows a Simulated result as real: refuse it.
  if (b.simulated) return offBenchmark('Only Simulated data so far, so nothing is shown.');
  return b;
}

/**
 * The network layer's parts for one real group's room, as Sous reads them
 * (lib/ai/sous.js networkFacts): `sharing` (the group's choice), `pattern`
 * (the room's own pattern, only while the group shares), `prior` (the forecast
 * prior's state, a plain sentence from coarse counts), `benchmarks` (bands
 * only, off below the floors) and `industry` (fed or entered points, what is
 * missing, and each supplier category's rise from the room's own invoices).
 * Never params or another group's value. A room still holding the sample's
 * days (made from the template) gets no benchmark or pattern. Each part is
 * left out on error.
 */
export async function layerFor(db: Db, orgId: string, d: unknown, { now = new Date(), store = snapshotStore(db) }: { now?: Date; store?: NetworkStore } = {}) {
  const dd = (d ?? {}) as { id?: string; room?: { tz?: string; fromToast?: unknown; ownBase?: unknown; profile?: { state?: string; city?: string } } };
  const room = dd.room ?? null;
  const out: Record<string, unknown> = {};
  const on = await store.pooling(orgId).catch(() => undefined);
  if (typeof on === 'boolean') out.sharing = on;
  const p = await priorFor(store, orgId, d).catch(() => null);
  if (p) out.prior = p.status;
  if (dd.id && room) {
    const today = localDay(now, room.tz || 'America/Los_Angeles');
    // server/forecast.ts reads this file for the prior, so it is loaded when needed (no import cycle).
    const { loadSeries } = await import('./forecast');
    const series = await loadSeries(db, orgId, dd.id, room, now).catch(() => null);
    const own = series && (series as { source?: string }).source !== 'sample' ? ownPattern(d, series, today).pattern : null;
    // The room's own pattern, said only while the group shares (it is what pools, behind the owner's yes).
    if (on === true && own) out.pattern = { pattern: own };
    out.benchmarks = await benchmarksFor(store, orgId, own, { roomId: dd.id }).catch(() => undefined);
    const supplier = supplierRises(d, today);
    const ind = await industryFor(db, orgId, room, { today, store, categories: invoiceCategories(d) }).catch(() => undefined);
    out.industry = ind ? { ...ind, supplier } : undefined;
  }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}

/**
 * Everything the network gives one room's Sous and moves on the server: the
 * promoted network ranking for brainRank() / roomMoves() (`ranker`, null
 * unless a ranking is promoted and servable, refitted on other groups only)
 * and the parts networkFacts() reads (`network`: layerFor() plus the ranking
 * gate's report for this room). A sample group gets neither, so its facts and
 * order are exactly what they were. The browser preview never calls this.
 */
export async function networkContext(db: Db, orgId: string, d: unknown, saved: Record<string, unknown> = {}, { sample = false, now = new Date(), store = snapshotStore(db) }: { sample?: boolean; now?: Date; store?: NetworkStore } = {}) {
  if (sample) return { ranker: null, network: null };
  const [ranker, layer] = await Promise.all([
    rankerFor(store, orgId).catch(() => null),
    layerFor(db, orgId, d, { now, store }).catch(() => ({})),
  ]);
  const report = ranker ? networkPick(d, saved, ranker) : null;
  return { ranker: ranker ?? null, network: { ...layer, ...(report ? { ranker: report } : {}) } as Record<string, unknown> };
}

/* ------------------------------------------------------------------ a room's invoices against the food indexes */

/* Invoice item words to the industry food categories: lib/data/industry/categories.js, shared with the
   supplier findings (lib/data/findings-own.js) so the server and browser read an item the same way. */
export { invoiceCategory } from '../lib/data/industry/categories.js';
import { invoiceCategory } from '../lib/data/industry/categories.js';

type InvRow = { item?: string; added?: boolean; lines?: number; p0?: number; p1?: number; q1?: number; priceLeg?: number };
/**
 * The room's own invoice rows that show a price move: both prices entered by
 * the room. lib/data/apply.js applyInvoices keeps a sample row's typed `p0`
 * when a hand-entered line matches it (only `p1` moves), so a sample row is
 * never a comparison of the room's own prices, however many lines it has. An
 * item the room entered first (`added`) keeps its first price as `p0` and
 * gets `lines` > 1 from the second line on: that is the room's own move.
 */
function ownInvoiceRows(d: unknown): InvRow[] {
  const dd = (d ?? {}) as { inputs?: { invoices?: unknown }; inv?: { invoices?: InvRow[] } };
  if (!dd.inputs?.invoices) return [];
  return (dd.inv?.invoices ?? []).filter((r) => r.added === true && (r.lines ?? 1) > 1 && Number(r.p0) > 0 && Number(r.q1) > 0 && Number.isFinite(r.priceLeg));
}

/** The food categories the room buys, from its own invoices only (a room on the sample's invoices buys nothing of its own yet). */
export function invoiceCategories(d: unknown): string[] {
  const seen = new Set<string>();
  const dd = (d ?? {}) as { inputs?: { invoices?: unknown }; inv?: { invoices?: InvRow[] } };
  if (!dd.inputs?.invoices) return [];
  // Only lines the room entered: a new item (`added`) or one whose price it entered again (`lines` > 1), never a sample row.
  for (const r of dd.inv?.invoices ?? []) { if (!r.added && !((r.lines ?? 1) > 1)) continue; const c = invoiceCategory(r.item); if (c) seen.add(c); }
  return FOOD_CATEGORIES.filter((c: string) => seen.has(c));
}

const monthOf = (iso: string, days: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + days * 864e5).toISOString().slice(0, 7);

/**
 * The months an index is read over for the two invoice periods (the 28 days
 * before and the last 28 days, lib/data/purchasing-scan.js PERIOD): the month
 * holding the middle of each. Null when both middles fall in one month (no
 * change over the same months can be read then) or `today` is not a day.
 */
export function invoiceMonths(today: unknown): { from: string; to: string } | null {
  if (typeof today !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(today) || !Number.isFinite(Date.parse(`${today}T12:00:00Z`))) return null;
  const from = monthOf(today, -42), to = monthOf(today, -14);
  return from === to ? null : { from, to };
}

/**
 * Each category's supplier price change between the two invoice periods,
 * from the model's own invoice figures: the category's price leg (lib/data/
 * model.js invoiceStats, (p1 - p0) x q1 per line, summed) over what the same
 * quantities cost at the earlier price (p0 x q1). For one line this is exactly
 * the line's own `pct`. supplierRiseFact() then says it only next to a fresh
 * index point for the same months. Empty for a room with no invoices of its own.
 */
export function supplierRises(d: unknown, today: unknown): { category: string; supplierPct: number; from: string; to: string }[] {
  const months = invoiceMonths(today);
  if (!months) return [];
  const by = new Map<string, { leg: number; base: number }>();
  for (const r of ownInvoiceRows(d)) {
    const c = invoiceCategory(r.item);
    if (!c) continue;
    const t = by.get(c) ?? { leg: 0, base: 0 };
    t.leg += Number(r.priceLeg);
    t.base += Number(r.p0) * Number(r.q1);
    by.set(c, t);
  }
  return FOOD_CATEGORIES.filter((c: string) => (by.get(c)?.base ?? 0) > 0)
    .map((c: string) => ({ category: c, supplierPct: (by.get(c)!.leg / by.get(c)!.base) * 100, ...months }));
}

/** This room's own pattern (never pooled here: Mise's pass does that, behind consent). */
export function ownPattern(d: unknown, series: unknown, today: string) {
  try { return buildPattern({ d, series: series as any, today }); } catch { return { pattern: null, why: 'The pattern could not be built.' }; }
}

/** The registries as a route may show them: summaries only, never params, ids or rows. */
export async function modelSummaries(store: NetworkStore) {
  const [prior, ranker] = await Promise.all([store.getRegistry('prior'), store.getRegistry('ranker')]);
  // `inUse` is what is actually served (servable()), not just a version on file: after a rollback it is false.
  return { prior: { ...registrySummary(prior), inUse: servable(prior, PRIOR_TRAINER) }, ranker: { ...registrySummary(ranker), inUse: servable(ranker, RANKER_TRAINER) } };
}

type Summary = ReturnType<typeof registrySummary> & { inUse?: boolean };
/**
 * One model's state for an owner, in plain words: never the trainer's own
 * reason (it names internal baselines) and never an exact pool count. The
 * network ranking, once served, orders a room's moves only while its gate
 * passes there, so it is said as ready, never as in use everywhere.
 */
export function modelSay(model: ModelName, m: Summary | null) {
  if (!m) return 'Not trained yet.';
  if (m.simulated) return 'Simulated only, so not used.';
  if (!m.lastDecision) return 'Not trained yet.';
  const inUse = m.inUse ?? m.current != null;
  if (model === 'ranker') return inUse ? 'Ready. It orders a restaurant’s suggestions only while it beats that restaurant’s own ranking.' : 'Not used yet. It has to beat the plain rule on restaurants it never saw.';
  if (inUse) return 'Ready. A young restaurant uses it only when it beats that restaurant’s own forecast.';
  // Stopped by a rollback and not promoted since (the version on file is no longer served).
  return m.lastDecision === 'rollback' || m.current != null ? 'Stopped. It no longer beat the plain rule.' : 'Not used yet. It has to beat the plain rule on restaurants it never saw.';
}

/** A summary as a route shows it: the decision and a plain sentence, counts coarse. */
export function shownSummary(model: ModelName, m: Summary | null) {
  const coarse = (c: { restaurants?: number; groups?: number } | null | undefined) => (c && typeof c === 'object' ? shownPool({ restaurants: Number(c.restaurants) || 0, groups: Number(c.groups) || 0 }) : null);
  if (m?.simulated) return { model, current: null, lastDecision: null, say: modelSay(model, m), trainedOn: null, heldOut: null, simulated: true };
  return { model, current: m && (m.inUse ?? m.current != null) ? m.current ?? null : null, lastDecision: m?.lastDecision ?? null, say: modelSay(model, m), trainedOn: coarse(m?.trainedOn), heldOut: coarse(m?.heldOut), simulated: false };
}

/* ------------------------------------------------------------------ industry data (the `industry` job and route) */

/** The places a group's rooms are in (state and city from each room's profile), once each. */
function placesOf(rooms: Record<string, { profile?: { state?: string; city?: string } }>) {
  const seen = new Map<string, { state: string; city: string | null }>();
  for (const r of Object.values(rooms ?? {})) {
    const state = typeof r?.profile?.state === 'string' ? r.profile.state : '';
    if (!state) continue;
    const city = typeof r.profile?.city === 'string' && r.profile.city ? r.profile.city : null;
    seen.set(`${state}|${city ?? ''}`, { state, city });
  }
  return [...seen.values()];
}

/** The group's manual industry entries (the `industry.entries` action key), newest save. */
async function manualEntries(db: Db, orgId: string): Promise<unknown[]> {
  const [row] = await db.select({ value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, orgId), eq(actions.roomId, ''), eq(actions.key, 'industry.entries'))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
  return Array.isArray(row?.value) ? (row!.value as unknown[]) : [];
}

/**
 * The nightly industry pass for one group: every feed that has a key (off
 * otherwise, with the manual path named), merged under the group's own
 * entries (an entry wins for the same month). Never for a sample group.
 */
export async function runIndustry(db: Db, orgId: string, { now = new Date(), fetchImpl, store = snapshotStore(db) }: { now?: Date; fetchImpl?: typeof fetch; store?: NetworkStore } = {}) {
  const loaded = await loadDataset(db, orgId, null);
  if (!loaded) return { skipped: 'no group' };
  if ((loaded.org as { sample?: boolean }).sample) return { skipped: 'sample' };
  const defs = new Map<string, any>();
  for (const d of SERIES) defs.set(d.id, d);
  for (const p of placesOf(loaded.ds.rooms)) for (const d of [wageSeriesFor(p.state, p.city ?? undefined), eventSeriesFor(p.state)]) if (d) defs.set(d.id, d);
  const feed = await industryFeeds([...defs.values()], { now, ...(fetchImpl ? { fetchImpl } : {}) });
  // A feed that did not answer this run keeps the points it gave before (one failed fetch never wipes good data).
  const kept = await store.getIndustry(orgId);
  const points = mergePoints(keepLastFeed(kept?.points ?? [], feed.statuses, feed.points), entriesToPoints(await manualEntries(db, orgId)));
  await store.putIndustry(orgId, { points, statuses: feed.statuses, at: now.toISOString() });
  const by: Record<string, number> = {};
  for (const s of feed.statuses) by[s.state] = (by[s.state] ?? 0) + 1;
  return { series: defs.size, points: points.length, feeds: by };
}

/**
 * What one room's industry data says: the points on file (fed and entered),
 * each feed's state, and what is missing. Manual entries saved since the last
 * nightly pass are merged in here too. A sample group gets the empty form.
 */
export async function industryFor(db: Db, orgId: string, room: { profile?: { state?: string; city?: string } } | null, { sample = false, today, store = snapshotStore(db), categories = [] }: { sample?: boolean; today: string; store?: NetworkStore; categories?: string[] }) {
  const state = typeof room?.profile?.state === 'string' ? room.profile.state : null;
  const city = typeof room?.profile?.city === 'string' && room.profile.city ? room.profile.city : null;
  if (sample) return { sample: true, state, city, today, points: [] as IndustryPoint[], statuses: [] as IndustryFeedStatus[], needs: [] as unknown[], at: null, why: 'Sample data has no outside data.' };
  const kept = await store.getIndustry(orgId);
  const points = mergePoints((kept?.points ?? []).filter((p) => p.from === 'feed'), entriesToPoints(await manualEntries(db, orgId))) as IndustryPoint[];
  // The food indexes are asked for only for categories the caller mapped from the room's own invoices (invoiceCategories()).
  const needs = (industryNeeds as (...a: any[]) => unknown[])(points, { state, city, categories, today });
  return { sample: false, state, city, today, points, statuses: kept?.statuses ?? [], needs, at: kept?.at ?? null };
}
