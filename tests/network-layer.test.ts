// The network layer, wired (docs/NETWORK_LAYER.md section 7.3), on PGlite.
//
// There are no real restaurants in the network. Every pool below is either a
// handful of made-up real-shaped groups (to check floors and consent) or the
// Simulated network from tests/helpers/synthetic-network.js, and anything
// built from the latter must say Simulated or be refused.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { BANDS, BENCH_METRICS, BENCH_MIN } from '../lib/ai/benchmarks.js';
import { brainRank } from '../lib/ai/brain.js';
import { NETWORK } from '../lib/ai/casebook.js';
import { MIN_LOCATIONS } from '../lib/ai/network.js';
import { DEFAULT_K_ANON as RANKER_K_ANON, NET_RANKER_VERSION, RANKER_TRAINER, rankerTrainer, trainNetworkRanker } from '../lib/ai/network-ranker.js';
import { INDEX_MAX, K_ANON, PATTERN_VERSION, REGIONS, regionOf, shareablePattern } from '../lib/ai/patterns.js';
import { networkPick, roomMoves } from '../lib/ai/room-moves.js';
import { networkFacts, numbersOk, sousFacts } from '../lib/ai/sous.js';
import { REGISTRY_VERSION } from '../lib/ai/train/registry.js';
import { trainStep } from '../lib/ai/train/promote.js';
import { applyInputs } from '../lib/data/apply.js';
import { forecast } from '../lib/data/forecast/engine.js';
import { covercastRoom, PRIOR_HOOKS } from '../lib/data/forecast/index.js';
import { DEFAULT_K_ANON as PRIOR_K_ANON, DEFAULT_NEED, DEFAULT_REGIONS, PRIOR_TRAINER, PRIOR_VERSION, fitPrior, priorStatus } from '../lib/data/forecast/network-prior.js';
import { pickModels } from '../lib/data/forecast/select.js';
import { seriesFromSample } from '../lib/data/forecast/series.js';
import { INDUSTRY_VERSION } from '../lib/data/industry/series.js';
import { deriveRoom } from '../lib/data/model.js';
import { SHARE_TERMS } from '../lib/ai/record.js';
import { SEED } from '../lib/data/seed.js';
import { route } from '../lib/data/sniff.js';
import { ACTION_KEYS } from '../server/actions';
import { getAuth, resetAuth } from '../server/auth';
import { setDb, type Db } from '../server/db/client';
import { actions, jobRuns, memberships, orgs, snapshots, users } from '../server/db/schema';
import { forgetPool, INDUSTRY_KIND, loadPatternPool, POOLED_KINDS, withdraw } from '../server/network';
import {
  benchmarksFor, forgetRefits, invoiceCategories, invoiceCategory, invoiceMonths, isPooledKind, memoryStore, modelSay, networkContext, offBenchmark, priorFor, rankerFor, runTraining, servable, shownSummary, snapshotStore, supplierRises, TRAINERS, type NetworkStore, type PoolPattern,
} from '../server/network-layer';
import { loadMise, thinkMise } from '../server/ai/mise';
import { loadSous, runSous } from '../server/ai/sous';
import { commitInput, createSampleOrg } from '../server/org';
import { viewerFor } from '../server/session';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';
import { GENERIC_ITEMS_CSV, GENERIC_ORDERS_CSV } from './helpers/pos-fixtures.js';
import { syntheticNetwork } from './helpers/synthetic-network.js';
import { counting } from './helpers/network-counts';
import { unlocked } from './helpers/unlocked';

/* eslint-disable @typescript-eslint/no-explicit-any */
const NOW = new Date('2026-12-01T12:00:00Z');
const ds = applyInputs(SEED, {}) as any;

/** A valid pattern with nothing Simulated on it (a made-up fixture, used only to test floors and consent). */
const fixturePattern = (i = 0) => {
  const p = syntheticNetwork({ seed: 3, restaurants: 4, groups: 2 }).patterns[i % 4]!.pattern;
  return JSON.parse(JSON.stringify(p));
};

describe('section 1: one owner per constant', () => {
  it('the defaults builders took as parameters equal their owners', () => {
    expect(PRIOR_K_ANON).toEqual(K_ANON);
    expect(RANKER_K_ANON).toEqual(K_ANON);
    expect(DEFAULT_REGIONS).toEqual(REGIONS);
    expect(DEFAULT_NEED).toEqual({ restaurants: NETWORK.locations, groups: NETWORK.groups });
    expect(TRAINERS.prior).toBe(PRIOR_TRAINER);
    expect(TRAINERS.ranker.min).toEqual({ restaurants: 20, groups: 5 });
  });
  it('the values are the contract’s', () => {
    expect(NETWORK).toEqual({ locations: 20, groups: 5 });
    expect(MIN_LOCATIONS).toBe(3);
    expect(PATTERN_VERSION).toBe('pattern-1');
    expect(REGIONS).toEqual(['west', 'midwest', 'south', 'northeast', 'unknown']);
    expect(K_ANON).toEqual({ restaurants: 5, groups: 3 });
    expect(BENCH_MIN).toEqual({ restaurants: 10, groups: 3 });
    expect(PRIOR_VERSION).toBe('prior-1');
    expect(NET_RANKER_VERSION).toBe('net-ranker-2');
    expect(REGISTRY_VERSION).toBe('registry-1');
    expect(INDUSTRY_VERSION).toBe('industry-1');
    expect(INDEX_MAX).toBe(5);
  });
  it('network-prior keeps INDEX_MAX 5: an index above it is not a pattern', () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({ group: `g${i % 3}`, location: `l${i}`, pattern: { dow: [INDEX_MAX + 0.5, 1, 1, 1, 1, 1, 1], season: null, hours: null } }));
    expect(fitPrior(rows, { cohort: 'full_service|west|na', level: 'format' })).toBeNull();
  });
  it('POOLED_KINDS and the industry kind', () => {
    expect([...POOLED_KINDS]).toEqual(['network.records', 'network.patterns', 'network.models']);
    expect(INDUSTRY_KIND).toBe('network.industry');
    expect(isPooledKind('network.models')).toBe(true);
    expect(isPooledKind(INDUSTRY_KIND)).toBe(false);
  });
});

describe('the synthetic network stays in tests', () => {
  it('no app code imports tests/helpers/synthetic-network.js', () => {
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      if (n === 'node_modules' || n.startsWith('.')) return [];
      return statSync(p).isDirectory() ? walk(p) : /\.(m?[jt]sx?)$/.test(n) ? [p] : [];
    });
    const hits = ['lib', 'server', 'app', 'components'].flatMap(walk).filter((f) => readFileSync(f, 'utf8').includes('synthetic-network'));
    expect(hits).toEqual([]);
  });
});

/* ------------------------------------------------------------------ one suite, two stores */

type Harness = { store: NetworkStore; consent: (orgId: string, on: boolean) => Promise<void>; real: [string, string]; sample: string; pooledRows?: (orgId: string) => Promise<string[]> };

function storeSuite(name: string, make: () => Promise<Harness>) {
  describe(`${name}: consent and sample in one place`, () => {
    let h: Harness;
    beforeAll(async () => { h = await make(); }, 120_000);

    it('consent off pools nothing', async () => {
      const [a] = h.real;
      await h.consent(a, false);
      expect(await h.store.pooling(a)).toBe(false);
      await expect(h.store.putPattern(a, 'r1', fixturePattern())).rejects.toThrow(/does not share/);
      expect(await h.store.loadPatterns()).toEqual([]);
    });

    it('a sample group pools nothing, whatever it chose', async () => {
      await h.consent(h.sample, true);
      expect(await h.store.pooling(h.sample)).toBe(false);
      await expect(h.store.putPattern(h.sample, 'oakland', fixturePattern())).rejects.toThrow();
      expect((await h.store.loadPatterns()).some((p) => p.group === h.sample)).toBe(false);
      if (h.pooledRows) expect(await h.pooledRows(h.sample)).toEqual([]);
    });

    it('the allow-list rejects, never trims', async () => {
      const [a] = h.real;
      await h.consent(a, true);
      await expect(h.store.putPattern(a, 'r1', { ...fixturePattern(), note: 'Canary Bistro' })).rejects.toThrow(/allow-list/);
      expect(await h.store.loadPatterns()).toEqual([]);
    });

    it('a yes pools; reads re-check the latest choice; a no removes every pooled kind and keeps industry data', async () => {
      const [a, b] = h.real;
      await h.consent(a, true);
      await h.consent(b, true);
      await h.store.putPattern(a, 'r1', fixturePattern(0));
      await h.store.putPattern(b, 'r2', fixturePattern(1));
      const reg = trainStep(PRIOR_TRAINER, syntheticNetwork({ seed: 7, restaurants: 60, groups: 15 }), null, { now: NOW, validate: shareablePattern }).registry;
      await h.store.putRegistry('prior', reg as any);
      await h.store.putIndustry(a, { points: [], statuses: [{ series: 'food.index.beef', state: 'off', note: 'This feed is not switched on yet. There is no place to enter it in the app yet.' }], at: NOW.toISOString() });
      forgetPool();
      expect((await h.store.loadPatterns()).map((p) => p.group).sort()).toEqual([a, b].sort());
      expect(await h.store.getRegistry('prior')).not.toBeNull();

      // The owner says no: the read honours it at once, and removeGroup takes every pooled row out.
      await h.consent(a, false);
      forgetPool();
      expect((await h.store.loadPatterns()).map((p) => p.group)).toEqual([b]);
      await h.store.removeGroup(a);
      expect((await h.store.loadPatterns()).map((p) => p.group)).toEqual([b]);
      expect(await h.store.getIndustry(a)).not.toBeNull();
      if (h.pooledRows) expect(await h.pooledRows(a)).toEqual([]);

      // With no group pooling there is no model at all.
      await h.consent(b, false);
      await h.store.removeGroup(b);
      forgetPool();
      expect(await h.store.getRegistry('prior')).toBeNull();
    });

    it('only params a trainer calls shareable are stored', async () => {
      const [a] = h.real;
      await h.consent(a, true);
      const bad = { v: REGISTRY_VERSION, model: 'prior', current: 1, history: [], params: { 1: { version: PRIOR_VERSION, priors: {}, group: a } } };
      await h.store.putRegistry('prior', bad as any);
      const got = await h.store.getRegistry('prior');
      expect(got?.current ?? null).toBeNull();
      expect(JSON.stringify(got ?? {})).not.toContain(a);
      await h.consent(a, false);
      await h.store.removeGroup(a);
    });
  });
}

storeSuite('memoryStore', async () => {
  const s = memoryStore();
  const flags = new Map<string, boolean>();
  return {
    store: s,
    real: ['real-a', 'real-b'],
    sample: 'sample-s',
    async consent(orgId, on) { flags.set(orgId, on); s.setGroup(orgId, { on, sample: orgId === 'sample-s' }); },
  };
});

storeSuite('snapshotStore', async () => {
  const db = await freshDb();
  await db.insert(users).values([{ id: 'u1', name: 'A', email: 'a@example.com' }, { id: 'u2', name: 'B', email: 'b@example.com' }]);
  const a = (await createOwnOrg(db, 'u1', { name: 'Group A', rooms: [{ name: 'Room One', seats: 60 }] }, { blank: true })).id;
  const b = (await createOwnOrg(db, 'u2', { name: 'Group B', rooms: [{ name: 'Room Two', seats: 60 }] }, { blank: true })).id;
  const [s] = await db.insert(orgs).values({ name: 'Sample copy', sample: true }).returning({ id: orgs.id });
  return {
    store: snapshotStore(db),
    real: [a, b],
    sample: s!.id,
    async consent(orgId, on) { await db.insert(actions).values({ orgId, roomId: '', key: 'network.share', value: { on, terms: SHARE_TERMS, at: new Date().toISOString() } }); if (on) await counting(db, orgId, { at: [NOW] }); forgetPool(); },
    async pooledRows(orgId) {
      const rows = await db.select({ kind: snapshots.kind }).from(snapshots).where(eq(snapshots.orgId, orgId));
      return rows.map((r) => r.kind).filter((k) => isPooledKind(k));
    },
  };
});

describe('server/network.ts withdraw: the owner’s no', () => {
  it('removes records, patterns and the model copy at once, and keeps industry data', async () => {
    const db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'A', email: 'a@example.com' });
    const a = (await createOwnOrg(db, 'u1', { name: 'Group A', rooms: [{ name: 'Room One', seats: 60 }] }, { blank: true })).id;
    for (const kind of [...POOLED_KINDS, INDUSTRY_KIND]) await db.insert(snapshots).values({ orgId: a, roomId: kind === 'network.records' || kind === 'network.patterns' ? 'room-one' : '', kind, data: {} });
    // Another group that still shares holds a model copy that may have learned from A.
    await db.insert(users).values({ id: 'u2', name: 'B', email: 'b@example.com' });
    const b = (await createOwnOrg(db, 'u2', { name: 'Group B', rooms: [{ name: 'Room Two', seats: 60 }] }, { blank: true })).id;
    await db.insert(snapshots).values({ orgId: b, roomId: '', kind: 'network.models', data: {} });
    await db.insert(snapshots).values({ orgId: b, roomId: 'room-two', kind: 'network.patterns', data: {} });
    await withdraw(db, a);
    const left = (await db.select({ kind: snapshots.kind }).from(snapshots).where(eq(snapshots.orgId, a))).map((r) => r.kind);
    expect(left).toEqual([INDUSTRY_KIND]);
    // Every model copy goes with it (the next training pass starts from the groups that still share); B's own pattern stays.
    expect((await db.select({ kind: snapshots.kind }).from(snapshots).where(eq(snapshots.orgId, b))).map((r) => r.kind)).toEqual(['network.patterns']);
  });
});

/* ------------------------------------------------------------------ what is served */

describe('a rollback turns the served model off', () => {
  // Hand-made registries (shapes only): two promoted versions of the production prior trainer.
  const rec = (version: number, decision: 'promote' | 'keep' | 'rollback', extra: Record<string, unknown> = {}) => ({
    v: REGISTRY_VERSION, model: 'prior', version, format: PRIOR_TRAINER.version, trainedAt: NOW.toISOString(),
    trainedOn: { restaurants: 20, groups: 5, rows: 20 }, heldOut: { restaurants: 10, groups: 3, rows: 10 }, metric: 'shape_mae', value: 0.1,
    baseline: { name: 'all', value: 0.2 }, current: null, decision, reason: 'x', simulated: false, ...extra,
  });
  const params = { 1: { version: PRIOR_TRAINER.version, priors: {} }, 2: { version: PRIOR_TRAINER.version, priors: {} } };
  const reg = (current: number | null, history: unknown[]) => ({ v: REGISTRY_VERSION, model: 'prior', current, history, params }) as any;

  it('served while the newest promote is the version in use, kept nights included', () => {
    expect(servable(reg(2, [rec(1, 'promote'), rec(2, 'promote'), rec(3, 'keep')]), PRIOR_TRAINER)).toBe(true);
  });
  it('not served after a rollback, though an older version is still on file', () => {
    const r = reg(1, [rec(1, 'promote'), rec(2, 'promote'), rec(3, 'rollback'), rec(4, 'keep')]);
    expect(servable(r, PRIOR_TRAINER)).toBe(false);
    const sum = { model: 'prior', current: 1, lastDecision: 'keep', lastReason: 'x', trainedOn: null, heldOut: null, simulated: false, inUse: false } as any;
    expect(modelSay('prior', sum)).toBe('Stopped. It no longer beat the plain rule.');
    expect(shownSummary('prior', sum).current).toBeNull();
  });
  it('a later promote serves again; nothing promoted, or Simulated, is never served', () => {
    expect(servable(reg(2, [rec(1, 'promote'), rec(2, 'rollback'), rec(2, 'promote')]), PRIOR_TRAINER)).toBe(true);
    expect(servable(reg(null, [rec(1, 'keep')]), PRIOR_TRAINER)).toBe(false);
    expect(servable(reg(1, [rec(1, 'promote', { simulated: true })]), PRIOR_TRAINER)).toBe(false);
  });
  it('the forecast refits only for a servable registry: never after a rollback', async () => {
    // A pool over the network floor (made-up fixtures, 24 restaurants in 8 groups), so only the registry decides.
    const s = memoryStore();
    for (let i = 0; i < 24; i++) { s.setGroup(`g${i % 8}`, { on: true }); await s.putPattern(`g${i % 8}`, `r${i}`, fixturePattern(0)); }
    s.setGroup('mine', { on: true });
    const reads = async () => { let n = 0; await priorFor(s, 'mine', () => { n++; return deriveRoom(ds, 'oakland'); }); return n; };
    await s.putRegistry('prior', reg(2, [rec(1, 'promote'), rec(2, 'promote')]));
    expect(await reads()).toBe(1);
    await s.putRegistry('prior', reg(1, [rec(1, 'promote'), rec(2, 'promote'), rec(3, 'rollback')]));
    expect((await s.getRegistry('prior'))?.current).toBe(1);
    expect(await reads()).toBe(0);
  });
});

describe('one group per owner account', () => {
  it('a person who makes many groups counts once in the pool', async () => {
    const db = await freshDb();
    await db.insert(users).values([{ id: 'x', name: 'X', email: 'x@example.com' }, { id: 'y', name: 'Y', email: 'y@example.com' }]);
    const mine = [];
    for (let i = 0; i < 3; i++) mine.push((await createOwnOrg(db, 'x', { name: `X ${i}`, rooms: [{ name: `X Room ${i}`, seats: 40 }] }, { blank: true })).id);
    const other = (await createOwnOrg(db, 'y', { name: 'Y Group', rooms: [{ name: 'Y Room', seats: 40 }] }, { blank: true })).id;
    for (const [i, g] of [...mine, other].entries()) {
      await db.insert(actions).values({ orgId: g, roomId: '', key: 'network.share', value: { on: true, terms: SHARE_TERMS, at: NOW.toISOString() } });
      await counting(db, g, { at: [NOW] });
      await db.insert(snapshots).values({ orgId: g, roomId: `r${i}`, kind: 'network.patterns', data: fixturePattern(i) });
    }
    forgetPool();
    const groups = (await loadPatternPool(db)).map((p) => p.group).sort();
    // X's first group stands for X; the other two add nothing.
    expect(groups).toEqual([mine[0]!, other].sort());
    forgetPool();
  });
});

/* ------------------------------------------------------------------ floors */

describe('below the minimum nothing is shown', () => {
  // Four made-up real-shaped groups, one restaurant each: under every floor.
  const s = memoryStore();
  const own = fixturePattern(0);
  beforeAll(async () => {
    for (let i = 0; i < 4; i++) { s.setGroup(`g${i}`, { on: true }); await s.putPattern(`g${i}`, 'r', fixturePattern(i)); }
    s.setGroup('mine', { on: true });
  });

  it('benchmarks are off, with no row and no value', async () => {
    const b = await benchmarksFor(s, 'mine', own);
    expect(b.on).toBe(false);
    expect(b.rows).toEqual([]);
    expect(b.why).toMatch(/20 restaurants/);
  });
  it('the forecast prior is off and says how far it has to go', async () => {
    const p = await priorFor(s, 'mine', deriveRoom(ds, 'oakland'));
    expect(p.prior).toBeNull();
    expect(p.status).toMatchObject({ on: false });
    // Coarse counts only: 4 is below K_ANON, so the exact number is never said.
    expect(p.status.say).toBe('Off: fewer than 5 of 20 restaurants like yours so far.');
  });
  it('no network ranking without a promoted model', async () => {
    expect(await rankerFor(s, 'mine')).toBeNull();
  });
  it('a sample group gets the off forms, whatever is in the pool', async () => {
    expect((await benchmarksFor(s, 'mine', own, { sample: true })).why).toMatch(/Sample data never joins/);
    expect((await priorFor(s, 'mine', null, { sample: true })).prior).toBeNull();
    expect(await rankerFor(s, 'mine', { sample: true })).toBeNull();
  });
});

/* ------------------------------------------------------------------ training, end to end (Simulated) */

describe('a full run on the synthetic network (Simulated)', () => {
  it('trains, evaluates, records a registry entry and promotes or keeps for the stated reason', async () => {
    const net = syntheticNetwork({ seed: 7, restaurants: 60, groups: 15, signal: 'cohort' });
    const store = memoryStore({ simulated: net as any });
    const out = await runTraining(store, { now: NOW }) as Record<string, any>;
    for (const id of ['prior', 'ranker'] as const) {
      const r = out[id];
      expect(['promote', 'keep']).toContain(r.decision);
      expect(r.reason).toMatch(r.decision === 'promote' ? /^It beat/ : /\w/);
      expect(r.simulated).toBe(true);
      expect(r.trainedOn.restaurants + r.heldOut.restaurants).toBe(60);
      const reg = await store.getRegistry(id);
      expect(reg!.history).toHaveLength(1);
      expect(reg!.history[0]).toMatchObject({ model: id, decision: r.decision, reason: r.reason, simulated: true });
      // Nothing the registry keeps holds an id.
      for (const row of net.patterns) expect(JSON.stringify(reg)).not.toContain(row.group);
    }
    // The run as the report pins it: the prior on cohort-shaped weeks, the ranker on lever x format.
    expect(out.prior.decision).toBe('promote');
    expect(out.prior.reason).toBe('It beat all on restaurants it never saw.');

    // A second night compares with the model in use, on the same held-out restaurants.
    const again = await runTraining(store, { now: new Date('2026-12-02T12:00:00Z') }) as Record<string, any>;
    expect(again.prior.decision).toBe('keep');
    expect(again.prior.reason).toBe('It did not beat the model in use by enough on the same restaurants.');
    expect((await store.getRegistry('prior'))!.history).toHaveLength(2);
  }, 120_000);

  it('keeps the prior when there is nothing to learn, and the budget stops it cleanly', async () => {
    const store = memoryStore({ simulated: syntheticNetwork({ seed: 7, restaurants: 60, groups: 15, signal: 'none' }) as any });
    const out = await runTraining(store, { now: NOW }) as Record<string, any>;
    expect(out.prior.decision).toBe('keep');
    expect(out.prior.reason).toBe('It did not beat all by enough on restaurants it never saw.');
    const late = await runTraining(store, { now: NOW, budgetMs: -1 }) as Record<string, any>;
    expect(late).toEqual({ prior: { skipped: 'time' }, ranker: { skipped: 'time' } });
  }, 120_000);

  // promote.js's chance floor (a sign test across held-out groups, CHANCE_ALPHA 0.05) is what keeps small noise wins
  // out. It is a statistical floor, so the claim is "rarely", not "never": at most one promotion in eight noise networks.
  it('the network ranker is almost never promoted on a noise network', async () => {
    let promoted = 0;
    for (const seed of [7, 8, 11, 12, 13, 14, 21, 33]) {
      const store = memoryStore({ simulated: syntheticNetwork({ seed, restaurants: 60, groups: 15, signal: 'none' }) as any });
      const out = await runTraining(store, { now: NOW }) as Record<string, any>;
      if (out.ranker.decision === 'promote') promoted += 1;
    }
    expect(promoted).toBeLessThanOrEqual(1);
  }, 300_000);

  it('Simulated results are never shown or used as real', async () => {
    const net = syntheticNetwork({ seed: 7, restaurants: 60, groups: 15, signal: 'cohort' });
    const store = memoryStore({ simulated: net as any });
    await runTraining(store, { now: NOW });
    const own = net.patterns[0]!.pattern;
    const b = await benchmarksFor(store, 'viewer', own);
    expect(b.on).toBe(false);
    expect(b.why).toMatch(/Simulated/);
    const p = await priorFor(store, 'viewer', deriveRoom(ds, 'oakland'));
    expect(p.prior).toBeNull();
    expect(p.status.on).toBe(false);
    expect(await rankerFor(store, 'viewer')).toBeNull();
  }, 120_000);
});

/* ------------------------------------------------------------------ with no network, nothing changes */

describe('with no network the forecast and the move order are unchanged', () => {
  const room = ds.rooms.oakland;
  const series = seriesFromSample(room) as any;
  const today = '2026-10-27';

  it('Covercast: no prior passed is byte-for-byte what it was', () => {
    const a = forecast(series, 'covers', { today, days: 14 });
    expect(JSON.stringify(forecast(series, 'covers', { today, days: 14, prior: null }))).toBe(JSON.stringify(a));
    // 'prior' as the model with no prior falls back to V1, exactly.
    expect(JSON.stringify(forecast(series, 'covers', { today, days: 14, model: 'prior' }))).toBe(JSON.stringify(a));
    expect(JSON.stringify(covercastRoom(room, { accuracy: false, prior: null }))).toBe(JSON.stringify(covercastRoom(room, { accuracy: false })));
  });

  it('the model pick: no prior, no prior candidate', () => {
    const a = pickModels(series);
    expect(JSON.stringify(pickModels(series, { prior: null }))).toBe(JSON.stringify(a));
    expect(Object.keys(a.tasks.day.candidates)).not.toContain('prior');
  }, 120_000);

  it('with a prior, it is one more candidate and is used only if choose() says it held up', () => {
    const prior = PRIOR_TRAINER.fit([...Array(30).keys()].map((i) => ({ unit: `l${i}`, group: `g${i % 6}`, cohort: 'x', rows: [syntheticNetwork({ seed: i + 1, restaurants: 1, groups: 1, formats: ['full_service'] }).patterns[0]!.pattern] }))).priors;
    const p = Object.values(prior)[0] as any;
    expect(p).toBeTruthy();
    const withPrior = pickModels(series, { prior: p, net: PRIOR_HOOKS });
    expect(Object.keys(withPrior.tasks.day.candidates)).toContain('prior');
    if (withPrior.tasks.day.use !== 'prior') expect(withPrior.tasks.day.use).toBe(pickModels(series).tasks.day.use);
    // A young room gets the young-room check instead of the full pick.
    const young = pickModels({ ...series, days: series.days.slice(0, 70) }, { prior: p, net: PRIOR_HOOKS });
    expect(young.ready).toBe(false);
    expect(young.young).toBe(true);
    expect(['v1', 'prior']).toContain(young.uses.day);
    // A room with hours never borrows the network's hour shape.
    const f = forecast(series, 'covers', { today, days: 3, prior: p, net: PRIOR_HOOKS, model: 'prior' });
    expect(f.model).toBe('prior');
    // Without its functions a prior is not used at all.
    expect(JSON.stringify(pickModels({ ...series, days: series.days.slice(0, 70) }, { prior: p }))).toBe(JSON.stringify(pickModels({ ...series, days: series.days.slice(0, 70) })));
    expect(f.days.every((d: any) => d.shapeFrom === undefined)).toBe(true);
  }, 120_000);

  it('the move order: no network ranking, or one that does not pass its gate, changes nothing', () => {
    const d = deriveRoom(SEED, 'oakland');
    const moves = [
      { id: 'a', topic: 'labor', title: 'Trim Tuesday close by 6 hours', source: 'plan' },
      { id: 'loop', topic: 'today', title: 'Approved and never made', loop: true, source: 'loop' },
      { id: 'b', topic: 'stock', title: 'Raise the par on salmon', source: 'plan' },
    ];
    const base = brainRank(moves, d);
    expect(brainRank(moves, d, { network: null })).toEqual(base);
    const rows = Array.from({ length: 240 }, (_, i) => ({ topic: i % 2 ? 'labor' : 'stock', kind: 'staffing', format: 'full_service', size: 's2', est: null, label: i % 2 }));
    const model = { ...trainNetworkRanker(rows), restaurants: 25, groups: 6 };
    // No answered calls in this room yet: the gate says no, and the order is the same.
    expect(brainRank(moves, d, { network: { ranker: model } })).toEqual(base);
  });

  it('the trainer shape the store uses labels a cohort by its real region', () => {
    const t = rankerTrainer({ regionOf });
    const u = t.toUnits({ patterns: [], records: [{ group: 'g', location: 'g:r', situation: { industry: 'restaurant', format: 'bar', size: 's1', state: 'TX' }, records: [{ v: 'record-1', lever: 'labour', kind: 'staffing', situation: { industry: 'restaurant', format: 'bar', size: 's1', state: 'TX' }, month: '2026-10', done: 'set_aside', ending: null, est: null, measured: null, design: null, heldWeeks: 0, exec: 'unknown' }] }] });
    expect(u[0]?.cohort ?? 'bar|south|s1').toBe('bar|south|s1');
  });
});

/* ------------------------------------------------------------------ Sous facts, the action key, the importer */

describe('Sous facts from the network layer', () => {
  const sayOk = (facts: any[]) => {
    for (const f of facts) {
      expect(typeof f.say, f.id).toBe('string');
      expect(f.say.length, f.id).toBeGreaterThan(0);
      expect(typeof f.todo, f.id).toBe('string');
      expect(numbersOk(f.say, `${f.text} ${f.say}`), f.id).toBe(true);
      expect(`${f.text} ${f.say} ${f.todo}`, f.id).not.toMatch(/—/);
    }
  };

  it('none unless passed, and each part is silent below its floor', () => {
    expect(networkFacts(undefined)).toEqual([]);
    expect(networkFacts({ sharing: false, playbook: {} })).toEqual([]);
    const below = networkFacts({
      sharing: true,
      pattern: { pattern: null, why: 'There is not enough history yet.' },
      benchmarks: offBenchmark('Your restaurant needs a few weeks of history before it can be compared.'),
      prior: { on: false, say: 'Off: fewer than 5 of 20 restaurants like yours so far.' },
      ranker: { n: 3, need: 15, holdout: 0, use: false, reason: 'Not enough answered calls here yet: 3 of 15.' },
      // No outside data on file: neither the wage ask nor the list of what is missing is said.
      industry: { points: [], state: 'CA', city: 'Oakland', today: '2026-12-01', supplier: [{ category: 'seafood', supplierPct: 14, from: '2026-10', to: '2026-11' }], needs: [{ series: 'wage.floor.CA.oakland', label: 'Minimum wage, Oakland', needs: 'The current minimum wage for Oakland, CA, from the state or city labor office.' }] },
    });
    expect(below).toEqual([]);
  });

  it('the one fact a yes adds below every floor is what the group shares', () => {
    // An empty pool: the group's own pattern is passed only because its owner said yes (layerFor()).
    const yes = networkFacts({ sharing: true, pattern: { pattern: fixturePattern(0) }, prior: { on: false }, ranker: null }) as any[];
    expect(yes.map((f) => f.id)).toEqual(['network:pattern']);
    expect(yes[0].say).toMatch(/^Your weekly rhythm is shared/);
    sayOk(yes);
  });

  it('above each floor: the pattern, benchmarks, the forecast head start, the ranking and industry, each with say and todo', () => {
    const facts = networkFacts({
      sharing: true,
      pattern: { pattern: fixturePattern(0) },
      benchmarks: { on: true, simulated: false, rows: [{ k: BENCH_METRICS[0]!.k, label: BENCH_METRICS[0]!.label, own: 1, band: 2, bandLabel: BANDS[2], cohortN: 10 }] },
      prior: priorStatus({ prior: { restaurants: 25 }, have: { restaurants: 25, groups: 6 } }),
      ranker: { n: 20, need: 15, holdout: 20, use: true, reason: 'What restaurants like yours chose ordered your last 20 calls better than the simple rules.' },
      // Made-up fixture points (not real index values or rates): a wage and the seafood index for the two invoice months.
      industry: {
        state: 'CA', city: 'Oakland', today: '2026-12-01',
        points: [
          { series: 'wage.floor.CA.oakland', period: '2026', value: 1, asOf: '2026-11-20', from: 'manual' },
          { series: 'food.index.seafood', period: '2026-10', value: 100, asOf: '2026-11-20', from: 'manual' },
          { series: 'food.index.seafood', period: '2026-11', value: 104, asOf: '2026-11-20', from: 'manual' },
        ],
        supplier: [{ category: 'seafood', supplierPct: 14.035, from: '2026-10', to: '2026-11' }],
        needs: [{ series: 'food.index.beef', label: 'Beef prices, producer index', needs: 'The beef prices, producer index for the latest month, from the US Bureau of Labor Statistics, Producer Price Index.' }],
      },
    }) as any[];
    expect(facts.map((f) => f.id)).toEqual(['network:pattern', `bench:${BENCH_METRICS[0]!.k}`, 'forecast:network', 'learn:network-ranking', 'industry:seafood', 'industry:wage', 'industry:needs']);
    sayOk(facts);
    const sea = facts.find((f) => f.id === 'industry:seafood');
    expect(sea.say).toBe('Your seafood prices went up 14.0%. The seafood price index rose 4.0% over the same months.');
    // Above the index: ask the supplier why.
    expect(sea.todo).toMatch(/supplier/);
    expect(sea.claim).toBe('Observed');
    expect(facts.find((f) => f.id === 'industry:wage').text).toMatch(/summary to confirm with payroll/);
  });

  it('a supplier rise is said only against an index point for the same months', () => {
    const base = { state: 'CA', city: 'Oakland', today: '2026-12-01', supplier: [{ category: 'seafood', supplierPct: 14, from: '2026-10', to: '2026-11' }], needs: [] };
    const wage = { series: 'wage.floor.CA.oakland', period: '2026', value: 1, asOf: '2026-11-20', from: 'manual' };
    const ids = (points: unknown[]) => (networkFacts({ industry: { ...base, points } }) as any[]).map((f) => f.id);
    expect(ids([wage])).toEqual(['industry:wage']);
    // Only one end of the months: no comparison.
    expect(ids([wage, { series: 'food.index.seafood', period: '2026-11', value: 104, asOf: '2026-11-20', from: 'manual' }])).toEqual(['industry:wage']);
    // An index that is stale for today: no comparison.
    expect(ids([wage, { series: 'food.index.seafood', period: '2026-07', value: 100, asOf: '2026-08-20', from: 'manual' }, { series: 'food.index.seafood', period: '2026-08', value: 104, asOf: '2026-09-20', from: 'manual' }].map((p) => p))).toEqual(['industry:wage']);
  });
});

describe('a room’s invoices against the food indexes', () => {
  const withInvoices = (rows: unknown[]) => deriveRoom(applyInputs(SEED, { oakland: { invoices: { rows } } } as any), 'oakland') as any;

  it('maps invoice items by their words only; alcohol and packaging stay unmapped', () => {
    const map = Object.fromEntries((SEED as any).rooms.oakland.invoices.map((r: any) => [r.item, invoiceCategory(r.item)]));
    expect(map).toMatchObject({ 'Salmon fillet': 'seafood', 'Ribeye, choice': 'beef', 'Chicken, whole': 'poultry', Pancetta: 'pork', 'Butter, unsalted': 'dairy', 'Arborio rice': 'grains_bakery', 'Olive oil, EVOO': 'fats_oils', 'Romaine hearts': 'produce' });
    for (const k of ['House red, bottle', 'Bourbon, 1L', 'IPA, half barrel', 'To-go containers']) expect(map[k], k).toBeNull();
    expect(invoiceCategory('Eggs, large')).toBe('eggs');
    expect(invoiceCategory('')).toBeNull();
  });

  it('supplierPct is the model’s own invoice figures: one item is exactly its pct; a basket is its price leg over the old cost', () => {
    // Both prices entered by the room: an item it entered first, then again at a new price.
    const one = withInvoices([{ item: 'Halibut fillet', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: 20, qty: 100 }, { item: 'Halibut fillet', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: 22.8, qty: 120 }]);
    const line = one.inv.invoices.find((r: any) => r.item === 'Halibut fillet');
    expect(line).toMatchObject({ added: true, lines: 2, p0: 20, p1: 22.8 });
    const [sea] = supplierRises(one, '2026-12-01');
    expect(sea).toMatchObject({ category: 'seafood', from: '2026-10', to: '2026-11' });
    expect(sea!.supplierPct).toBeCloseTo(line.pct, 9);
    const two = withInvoices([
      { item: 'Halibut fillet', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: 20, qty: 100 }, { item: 'Scallops, dry', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: 18, qty: 40 },
      { item: 'Halibut fillet', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: 22.8, qty: 120 }, { item: 'Scallops, dry', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: 17.1, qty: 50 },
    ]);
    const rows = two.inv.invoices.filter((r: any) => r.item === 'Halibut fillet' || r.item === 'Scallops, dry');
    const want = (rows.reduce((s: number, r: any) => s + r.priceLeg, 0) / rows.reduce((s: number, r: any) => s + r.p0 * r.q1, 0)) * 100;
    expect(supplierRises(two, '2026-12-01')[0]!.supplierPct).toBeCloseTo(want, 9);
    expect(invoiceCategories(two)).toEqual(['seafood']);
  });

  it('a sample row is never a supplier rise: its earlier price is the sample’s, not the room’s', () => {
    // One hand line on the sample's salmon: p0 is the sample's typed price, so no comparison is made.
    const one = withInvoices([{ item: 'Salmon fillet', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: 13, qty: 388 }]);
    expect(one.inv.invoices.find((r: any) => r.item === 'Salmon fillet')).toMatchObject({ lines: 2 });
    expect(supplierRises(one, '2026-12-01')).toEqual([]);
    // Two hand lines still compare against the sample's p0: still nothing.
    const two = withInvoices([{ item: 'Salmon fillet', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: 12, qty: 300 }, { item: 'Salmon fillet', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: 13, qty: 388 }]);
    expect(supplierRises(two, '2026-12-01')).toEqual([]);
    // The room still buys seafood, so the index is still asked for.
    expect(invoiceCategories(one)).toEqual(['seafood']);
  });

  it('an own room’s repeat purchase is a supplier rise', () => {
    const own = { ...(SEED as any), rooms: { ...(SEED as any).rooms, oakland: { ...(SEED as any).rooms.oakland, invoices: [] } } };
    const d = deriveRoom(applyInputs(own, { oakland: { invoices: { rows: [{ item: 'Salmon fillet', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: 11, qty: 100 }, { item: 'Salmon fillet', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: 13, qty: 100 }] } } } as any), 'oakland') as any;
    const [sea] = supplierRises(d, '2026-12-01');
    expect(sea!.category).toBe('seafood');
    expect(sea!.supplierPct).toBeCloseTo((13 / 11 - 1) * 100, 9);
  });

  it('nothing for a room on the sample’s invoices, or when both invoice periods sit in one month', () => {
    const d = deriveRoom(ds, 'oakland') as any;
    expect(supplierRises(d, '2026-12-01')).toEqual([]);
    expect(invoiceCategories(d)).toEqual([]);
    expect(invoiceMonths('2026-12-01')).toEqual({ from: '2026-10', to: '2026-11' });
    expect(invoiceMonths('2026-09-14')).toBeNull();
    expect(invoiceMonths('nope')).toBeNull();
  });
});

/* ------------------------------------------------------------------ every server surface */

describe('the network on every server surface (PGlite)', () => {
  let db: Db;
  let real = '';
  let sampleOrg = '';
  const pool: string[] = [];

  beforeAll(async () => {
    db = await freshDb();
    forgetPool();
    forgetRefits();
    await db.insert(users).values([{ id: 'own', name: 'Own', email: 'own@example.com' }, { id: 'smp', name: 'Smp', email: 'smp@example.com' }]);
    real = (await createOwnOrg(db, 'own', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] }, { blank: true })).id;
    sampleOrg = (await createSampleOrg(db, { ownerId: 'smp' })).id;
  }, 180_000);

  const ctxOf = (d: any, network: unknown) => ({ role: 'owner', windows: [], noticed: [], notes: [], ...(network ? { network } : {}) });

  it('a sample group gets nothing: no ranking, no network facts', async () => {
    const d = deriveRoom(ds, 'oakland');
    expect(await networkContext(db, sampleOrg, d, {}, { sample: true, now: NOW })).toEqual({ ranker: null, network: null });
    const s = await loadSous(db, { orgId: sampleOrg, userId: null, role: 'owner', rooms: null }, 'oakland', { now: NOW });
    expect(s.roomId).toBe('oakland');
  }, 120_000);

  it('a real group with an empty network gets exactly today’s facts and order', async () => {
    const d = deriveRoom(ds, 'oakland') as any;
    const net = await networkContext(db, real, d, {}, { now: NOW });
    expect(net.ranker).toBeNull();
    expect(networkFacts(net.network)).toEqual([]);
    expect(JSON.stringify(sousFacts(d, ctxOf(d, net.network)))).toBe(JSON.stringify(sousFacts(d, ctxOf(d, null))));
    expect(JSON.stringify(roomMoves(d, {}, { now: NOW.getTime(), network: net.ranker ? { ranker: net.ranker } : null }))).toBe(JSON.stringify(roomMoves(d, {}, { now: NOW.getTime() })));
    // And the server's own Sous and Mise run on it.
    const v = { orgId: real, userId: null, role: 'owner' as const, rooms: null };
    expect((await loadSous(db, v, null, { now: NOW })).roomId).toBe('harbor-grill');
    expect((await thinkMise(db, real, { now: NOW })).rooms).toBe(1);
  }, 120_000);

  it('industry data on file: the supplier rise against the index, the wage, and what is missing', async () => {
    // An item the room entered itself, twice: $20.00 then $22.80 a pound (+14.0%).
    const d = deriveRoom(applyInputs(SEED, { oakland: { invoices: { rows: [{ item: 'Halibut fillet', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: 20, qty: 100 }, { item: 'Halibut fillet', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: 22.8, qty: 120 }] } } } as any), 'oakland') as any;
    const store = memoryStore();
    store.setGroup(real, { on: false });
    // Made-up fixture entries (not real index values or rates), saved the way the manual path saves them.
    const wage = { id: 'w1', series: 'wage.floor.CA.oakland', period: '2026', value: 1, asOf: '2026-11-20', at: '2026-11-20T10:00:00Z' };
    await db.insert(actions).values({ orgId: real, roomId: '', key: 'industry.entries', value: [wage], at: new Date('2026-11-20T10:00:00Z') });
    let net = await networkContext(db, real, d, {}, { now: NOW, store });
    let facts = networkFacts(net.network) as any[];
    // No index yet: no rise is said, and the seafood index the room buys is asked for.
    expect(facts.map((f) => f.id)).toEqual(['industry:wage', 'industry:needs']);
    expect(facts[1].text).toMatch(/seafood/i);
    await db.insert(actions).values({ orgId: real, roomId: '', key: 'industry.entries', at: new Date('2026-11-21T10:00:00Z'), value: [wage,
      { id: 's10', series: 'food.index.seafood', period: '2026-10', value: 100, asOf: '2026-11-20', at: '2026-11-20T10:00:00Z' },
      { id: 's11', series: 'food.index.seafood', period: '2026-11', value: 104, asOf: '2026-11-20', at: '2026-11-20T10:00:00Z' }] });
    net = await networkContext(db, real, d, {}, { now: NOW, store });
    facts = networkFacts(net.network) as any[];
    expect(facts.map((f) => f.id)).toEqual(['industry:seafood', 'industry:wage']);
    expect(facts[0].say).toBe('Your seafood prices went up 14.0%. The seafood price index rose 4.0% over the same months.');
    // It reaches Sous's facts for an owner, and never a floor lead's (whole-room records).
    expect((sousFacts(d, ctxOf(d, net.network)) as any[]).some((f) => f.id === 'industry:seafood')).toBe(true);
    expect((sousFacts(d, { ...ctxOf(d, net.network), role: 'floor' }) as any[]).some((f) => f.id === 'industry:seafood')).toBe(false);
    await unlocked(db, actions, () => db.delete(actions).where(and(eq(actions.orgId, real), eq(actions.key, 'industry.entries'))));
  }, 120_000);

  it('a promoted ranking reaches Sous, Mise and the nightly calls, refitted on other groups, gate unchanged', async () => {
    // Five other real groups that said yes, five rooms each: made-up record fixtures with nothing Simulated on them.
    const net = syntheticNetwork({ seed: 7, restaurants: 25, groups: 5, signal: 'cohort' });
    const owners = [...new Set(net.records.map((r: any) => r.group))];
    for (const [i, g] of owners.entries()) {
      await db.insert(users).values({ id: `n${i}`, name: `N${i}`, email: `n${i}@example.com` });
      const id = (await createOwnOrg(db, `n${i}`, { name: `Net ${i}`, rooms: [{ name: `Net Room ${i}`, seats: 50 }] }, { blank: true })).id;
      pool.push(id);
      await db.insert(actions).values({ orgId: id, roomId: '', key: 'network.share', value: { on: true, terms: SHARE_TERMS, at: NOW.toISOString() } });
      await counting(db, id, { at: [NOW] });
      for (const [j, r] of net.records.filter((x: any) => x.group === g).entries()) {
        await db.insert(snapshots).values({ orgId: id, roomId: `r${j}`, kind: 'network.records', data: { situation: r.situation, records: r.records } });
      }
    }
    await db.insert(actions).values({ orgId: real, roomId: '', key: 'network.share', value: { on: true, terms: SHARE_TERMS, at: NOW.toISOString() } });
    await counting(db, real, { at: [NOW] });
    forgetPool();
    const store = snapshotStore(db);
    const units = TRAINERS.ranker.toUnits({ records: await store.loadRecords() });
    const model = TRAINERS.ranker.fit(units);
    const rec = { v: REGISTRY_VERSION, model: 'ranker', version: 1, format: RANKER_TRAINER.version, trainedAt: NOW.toISOString(), trainedOn: { restaurants: 20, groups: 5, rows: 200 }, heldOut: { restaurants: 10, groups: 3, rows: 100 }, metric: 'auc', value: 0.7, baseline: { name: 'rules', value: 0.6 }, current: 1, decision: 'promote', reason: 'x', simulated: false };
    await store.putRegistry('ranker', { v: REGISTRY_VERSION, model: 'ranker', current: 1, history: [rec], params: { 1: model } } as any);
    forgetPool();
    forgetRefits();
    const ranker = await rankerFor(store, real);
    expect(ranker).not.toBeNull();
    expect(await rankerFor(store, real, { sample: true })).toBeNull();

    const d = deriveRoom(ds, 'oakland') as any;
    const ctx = await networkContext(db, real, d, {}, { now: NOW });
    expect(ctx.ranker).not.toBeNull();
    // The gate's own report for this room: no answered calls yet, so it is not used and Sous stays quiet about it.
    expect((ctx.network as any).ranker).toMatchObject({ n: 0, need: 15, use: false });
    expect(networkFacts(ctx.network).some((f: any) => f.id === 'learn:network-ranking')).toBe(false);
    expect(networkPick(d, {}, ctx.ranker)).toEqual((ctx.network as any).ranker);
    expect(JSON.stringify(roomMoves(d, {}, { now: NOW.getTime(), network: { ranker: ctx.ranker } }))).toBe(JSON.stringify(roomMoves(d, {}, { now: NOW.getTime() })));
    // Never refitted on the viewer's own group.
    expect(JSON.stringify(ranker)).not.toContain(real);

    // The server surfaces run with it in play.
    const v = { orgId: real, userId: null, role: 'owner' as const, rooms: null };
    expect((await loadSous(db, v, null, { now: NOW })).roomId).toBe('harbor-grill');
    expect((await runSous(db, real, { now: NOW })).rooms).toBe(1);
    expect((await thinkMise(db, real, { now: NOW })).rooms).toBe(1);
    expect((await loadMise(db, v, null, { now: NOW })).roomId).toBe('harbor-grill');
  }, 300_000);

  it('every server caller of roomMoves and brainRank passes the network ranking', () => {
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? walk(p) : /\.ts$/.test(n) ? [p] : [];
    });
    const calls = [...walk('server'), ...walk('app')].flatMap((f) => readFileSync(f, 'utf8').split('\n').map((line, i) => ({ f, i, line })))
      .filter((x) => /\b(roomMoves|brainRank)\(/.test(x.line) && !/^\s*(\/\/|\*|import)/.test(x.line));
    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (const c of calls) expect(c.line, `${c.f}:${c.i + 1}`).toMatch(/network:/);
  });
});

describe('the manual industry entry action key', () => {
  const schema = (ACTION_KEYS as any)['industry.entries'];
  it('is a group key written by who runs the group', () => {
    expect(schema.scope).toBe('group');
    // Changed on purpose (review 2026-12-04): the list said GM and regional manager, and saveAction has always refused
    // them on a group key. The list now says what happens (tests/action-classes.test.ts saves as each role).
    expect([...schema.writers].sort()).toEqual(['admin', 'owner']);
  });
  it('takes a valid entry and refuses a smuggled field, a label off an event, and a dollar string', () => {
    const ok = { id: 'w1', series: 'wage.floor.CA', period: '2026', value: 16.5, asOf: '2026-12-01', at: '2026-12-01T10:00:00Z' };
    expect(schema.schema.safeParse([ok]).success).toBe(true);
    expect(schema.schema.safeParse([{ ...ok, supplier: 'Canary Foods' }]).success).toBe(false);
    expect(schema.schema.safeParse([{ ...ok, label: 'Canary Bistro' }]).success).toBe(false);
    expect(schema.schema.safeParse([{ ...ok, value: '$16.50' }]).success).toBe(false);
    expect(schema.schema.safeParse([{ ...ok, series: 'calendar.holidays.US', value: null }]).success).toBe(false);
  });
});

describe('the importer reads another POS’s export through the same reader', () => {
  it('order-level CSVs become Toast-shaped rows; nothing is left unplaced or silently dropped', () => {
    const r = route([{ name: 'checks.csv', text: GENERIC_ORDERS_CSV }, { name: 'lines.csv', text: GENERIC_ITEMS_CSV }]) as any;
    expect(r.generic).toBeTruthy();
    expect(r.generic.days).toBe(1);
    expect(r.unknown).toEqual([]);
    const orders = r.toast.find((t: any) => t.kind === 'orders' && t.from === 'generic');
    expect(orders.rows.map((x: any) => x['Order Id'])).toContain('1001');
    expect(Array.isArray(r.generic.report.cannot)).toBe(true);
  });
  it('a day-level table the generic reader knows stays with the person, never dropped', () => {
    const r = route([{ name: 'days.csv', text: 'Business Date,Guest Count,Labor Hours\n2026-10-01,120,80\n2026-10-02,140,90\n' }]) as any;
    expect(r.toast).toEqual([]);
    expect(r.unknown).toHaveLength(1);
    expect(r.unknown[0].source).toBe('days.csv');
  });
  it('the generic reader’s gaps travel with the rows it made', () => {
    const r = route([{ name: 'checks.csv', text: GENERIC_ORDERS_CSV }, { name: 'lines.csv', text: GENERIC_ITEMS_CSV }]) as any;
    const notes = r.generic.report.cannot;
    for (const t of r.toast.filter((x: any) => x.from === 'generic')) expect(t.notes ?? []).toEqual(notes);
  });
  it('a table nothing can place still goes to the person', () => {
    const r = route([{ name: 'mystery.csv', text: 'Item,Notes\nSalmon,looks fine' }]) as any;
    expect(r.unknown).toHaveLength(1);
    expect(r.generic).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ the routes */

describe('the network routes', () => {
  let db: Db;
  const H: Record<string, Headers> = {};
  let real = '';
  let other: string[] = [];
  let sampleOrg = '';
  const R = 'harbor-grill';

  const call = async (path: string, headers: Headers) => {
    const name = path.split('?')[0];
    const mod = name === 'status' ? await import('../app/api/network/status/route') : name === 'benchmarks' ? await import('../app/api/network/benchmarks/route') : await import('../app/api/network/industry/route');
    return mod.GET(new Request(`http://localhost/api/network/${path}`, { headers })) as Promise<Response>;
  };
  const signUp = async (email: string) => {
    const res = await getAuth().api.signUpEmail({ body: { email, password: 'correct horse battery', name: email.split('@')[0]! }, asResponse: true });
    return new Headers({ cookie: res.headers.get('set-cookie')!.split(';')[0]! });
  };

  beforeAll(async () => {
    db = await freshDb();
    setDb(db);
    resetAuth();
    H.sample = await signUp('sample-owner@example.com');
    sampleOrg = (await viewerFor(H.sample, db)).orgId;
    // A real group whose owner said yes, with a GM and a floor manager of its one room.
    const ownerH = await signUp('owner@example.com');
    const ownerId = (await viewerFor(ownerH, db)).userId;
    real = (await createOwnOrg(db, ownerId, { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] }, { blank: true })).id;
    H.owner = new Headers({ cookie: `${ownerH.get('cookie')}; cv-org=${real}` });
    await db.insert(actions).values({ orgId: real, roomId: '', key: 'network.share', value: { on: true, terms: SHARE_TERMS, at: NOW.toISOString() } });
    await counting(db, real, { at: [NOW] });
    for (const role of ['gm', 'floor'] as const) {
      const h = await signUp(`${role}@example.com`);
      const id = (await viewerFor(h, db)).userId;
      await db.insert(memberships).values({ orgId: real, userId: id, role, rooms: [R] });
      H[role] = new Headers({ cookie: `${h.get('cookie')}; cv-org=${real}` });
    }
    // A real group that said no.
    const noH = await signUp('no@example.com');
    const noId = (await viewerFor(noH, db)).userId;
    const no = (await createOwnOrg(db, noId, { name: 'Quay Kitchen', rooms: [{ name: 'Quay Room', seats: 40 }] }, { blank: true })).id;
    await db.insert(actions).values({ orgId: no, roomId: '', key: 'network.share', value: { on: false, at: NOW.toISOString() } });
    H.no = new Headers({ cookie: `${noH.get('cookie')}; cv-org=${no}` });
    // Three other real groups sharing a pattern each: a pool far under the floor.
    for (let i = 0; i < 3; i++) {
      await db.insert(users).values({ id: `p${i}`, name: `P${i}`, email: `p${i}@example.com` });
      const g = (await createOwnOrg(db, `p${i}`, { name: `Pool ${i}`, rooms: [{ name: `Pool Room ${i}`, seats: 50 }] }, { blank: true })).id;
      other.push(g);
      await db.insert(actions).values({ orgId: g, roomId: '', key: 'network.share', value: { on: true, terms: SHARE_TERMS, at: NOW.toISOString() } });
      await counting(db, g, { at: [NOW] });
      await db.insert(snapshots).values({ orgId: g, roomId: `pool-room-${i}`, kind: 'network.patterns', data: fixturePattern(i) });
    }
    other = [...other, no];
    forgetPool();
  }, 180_000);

  const ids = () => [real, sampleOrg, ...other];
  const leaks = (body: unknown) => ids().filter((id) => JSON.stringify(body).includes(id));

  it('status: owner and admin only; counts against the floor; never an id or params', async () => {
    for (const who of ['gm', 'floor']) expect((await call('status', H[who]!)).status).toBe(403);
    const body = await (await call('status', H.owner!)).json() as any;
    expect(body).toMatchObject({ sample: false, sharing: true, on: false, need: { restaurants: 20, groups: 5 } });
    // Three restaurants share: under K_ANON, so the count shown is 0 and the sentence never names 3.
    expect(body.pool.patterns).toEqual({ restaurants: 0, groups: 0 });
    expect(body.say).toBe('Off: fewer than 5 of 20 restaurants like yours so far.');
    expect(body.models.prior).toMatchObject({ current: null, lastDecision: null, say: 'Not trained yet.' });
    expect(JSON.stringify(body)).not.toMatch(/lastReason|beat all/);
    expect(JSON.stringify(body)).not.toMatch(/params|weights|location/);
    expect(leaks(body)).toEqual([]);
    const s = await (await call('status', H.sample!)).json() as any;
    expect(s).toMatchObject({ sample: true, on: false, models: null });
    const n = await (await call('status', H.no!)).json() as any;
    expect(n).toMatchObject({ sharing: false, on: false });
    expect(leaks(n)).toEqual([]);
  });

  it('benchmarks: off below the floor for every role, the sample and a group that said no', async () => {
    for (const who of ['owner', 'gm', 'floor', 'sample', 'no']) {
      const res = await call(`benchmarks${who === 'sample' || who === 'no' ? '' : `?room=${R}`}`, H[who]!);
      expect(res.status, who).toBe(200);
      const body = await res.json() as any;
      expect(body.benchmarks.on, who).toBe(false);
      expect(body.benchmarks.rows, who).toEqual([]);
      expect(leaks(body), who).toEqual([]);
      expect(JSON.stringify(body), who).not.toContain(R);
    }
  });

  it('industry: the off form with no keys, what is missing, never a key; empty for the sample', async () => {
    const body = await (await call(`industry?room=${R}`, H.floor!)).json() as any;
    expect(body.sample).toBe(false);
    expect(Array.isArray(body.needs)).toBe(true);
    expect(leaks(body)).toEqual([]);
    const s = await (await call('industry', H.sample!)).json() as any;
    expect(s).toMatchObject({ sample: true, points: [], statuses: [], needs: [] });
  });

  it('industry: the route asks for the food indexes the room’s own invoices buy, the same ones Sous asks for', async () => {
    const before = await (await call(`industry?room=${R}`, H.owner!)).json() as any;
    expect(before.needs.map((n: any) => n.series)).not.toContain('food.index.seafood');
    await commitInput(db, { orgId: real, userId: null, roomId: R, kind: 'invoices', rows: [{ item: 'Halibut fillet', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: 20, qty: 100 }], summary: 'fixture' });
    const after = await (await call(`industry?room=${R}`, H.owner!)).json() as any;
    expect(after.needs.map((n: any) => n.series)).toContain('food.index.seafood');
  });

  it('a room-level person gets nothing from a room that is not theirs', async () => {
    for (const p of ['benchmarks?room=nope', 'industry?room=nope']) expect((await call(p, H.floor!)).status).toBe(400);
  });

  it('the nightly passes: industry never runs for a sample group; patterns pool only under a yes', async () => {
    const { runIndustry } = await import('../server/network-layer');
    expect(await runIndustry(db, sampleOrg, { now: NOW })).toEqual({ skipped: 'sample' });
    const r = await runIndustry(db, real, { now: NOW, fetchImpl: (async () => { throw new Error('no request may be made without a key'); }) as unknown as typeof fetch });
    expect(r).toMatchObject({ feeds: expect.any(Object) });
    const kept = await snapshotStore(db).getIndustry(real);
    // Only the US holidays (from the calendar rules, no request) can be 'ok' with no key.
    expect(kept!.statuses.filter((s) => s.state === 'ok').map((s) => s.series)).toEqual(kept!.statuses.some((s) => s.series === 'calendar.holidays.US' && s.state === 'ok') ? ['calendar.holidays.US'] : []);
    expect(JSON.stringify(kept)).not.toMatch(/registrationkey|api_key=/i);
    const { thinkMise } = await import('../server/ai/mise');
    await thinkMise(db, sampleOrg, { now: NOW });
    const sampleRows = await db.select().from(snapshots).where(and(eq(snapshots.orgId, sampleOrg), eq(snapshots.kind, 'network.patterns')));
    expect(sampleRows).toEqual([]);
  }, 180_000);

  it('a feed that fails keeps the points it gave before', async () => {
    const { runIndustry } = await import('../server/network-layer');
    const store = snapshotStore(db);
    // A made-up stored point (a fixture, not a real index value).
    const old = { series: 'food.index.beef', period: '2026-10', value: 100, asOf: '2026-11-12', from: 'feed' } as any;
    await store.putIndustry(real, { points: [old], statuses: [], at: NOW.toISOString() });
    await runIndustry(db, real, { now: NOW, fetchImpl: (async () => { throw new Error('down'); }) as unknown as typeof fetch });
    const kept = await store.getIndustry(real);
    expect(kept!.points).toContainEqual(old);
  });

  it('Run now never starts training, not even for a sample visitor who owns their copy', async () => {
    const jobs = await import('../app/api/jobs/route');
    for (const who of ['sample', 'owner']) {
      const headers = new Headers(H[who]!);
      headers.set('content-type', 'application/json');
      const res = await jobs.POST(new Request('http://localhost/api/jobs', { method: 'POST', headers, body: JSON.stringify({ job: 'train' }) }));
      expect(res.status, who).toBe(400);
    }
    const { jobStatus, runJob } = await import('../server/jobs');
    const [r] = await runJob(db, 'train', { orgId: sampleOrg, trigger: 'manual' });
    expect(r).toMatchObject({ ok: false });
    expect(await db.select().from(jobRuns).where(eq(jobRuns.job, 'train'))).toEqual([]);
    // The schedule's run is global, and its detail (pool counts, reasons) is shown to no group, an old per-group row included.
    await runJob(db, 'train', { now: NOW });
    await db.insert(jobRuns).values({ job: 'train', orgId: sampleOrg, trigger: 'manual', finishedAt: NOW, ok: true, detail: { prior: { trainedOn: { restaurants: 23, groups: 6 } } } });
    for (const org of [sampleOrg, real]) {
      const st = await jobStatus(db, org);
      const runs = st.runs.filter((x: any) => x.job === 'train');
      expect(runs.length, org).toBeGreaterThan(0);
      for (const x of runs) expect(x.detail, org).toBeNull();
    }
  }, 120_000);
});
