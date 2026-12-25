// The rules on what is held, where it goes and what learns (lib/data/governance.js, docs/GOVERNANCE.md), kept true by
// reading the code: every table has a class, every host the server calls is in the register, every AI call asks first.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { CLASSES, governedTables, guardChecks, inventory, PROVIDERS, providerForHost, TABLE_CLASS } from '../lib/data/governance.js';
import { STORAGE } from '../lib/data/storage-policy.js';
import { askClaude } from '../server/ai/claude';
import { saveAction } from '../server/actions';
import type { Db } from '../server/db/client';
import { dataEgress, inputs, orgs, rawPayloads, stdDays, testResults, testWindows } from '../server/db/schema';
import { ageNames, standIn } from '../server/forget-person';
import { governance } from '../server/governance';
import { hearAudio } from '../server/hear';
import { runCleanup } from '../server/jobs';
import { runRecompute } from '../server/recompute';
import { dataRevisions } from '../server/storage';
import { traceWindow } from '../server/trace';
import { fakeClaude } from './helpers/fake-claude';
import { freshDb } from './helpers/db';
import { realGroup } from './helpers/real-group';

const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.(ts|js)$/.test(p) ? [p] : []; });
const SERVER = [...walk('server').filter((f) => !f.includes('migrations')), ...walk('app/api'), ...walk('lib')].map((f) => ({ f: f.replace(/\\/g, '/'), s: readFileSync(f, 'utf8') }));

describe('what is held', () => {
  it('has a class for every table, and no class for a table that is gone', () => {
    expect(Object.keys(TABLE_CLASS).sort()).toEqual(governedTables().sort());
    for (const [t, c] of Object.entries(TABLE_CLASS)) expect(CLASSES, t).toHaveProperty(c);
  });
  it('adds up to every row, kind by kind', () => {
    const counts = Object.fromEntries(Object.keys(STORAGE).map((t, i) => [t, i + 1]));
    const all = inventory(counts);
    expect(all.reduce((n, k) => n + k.rows, 0)).toBe(Object.values(counts).reduce((a, b) => a + b, 0));
    for (const k of all) expect(k.keep).toBeTruthy();
  });
});

describe('where it can go', () => {
  // Addresses that are printed, linked or matched, and never called by the server.
  const NOT_CALLED = new Set(['localhost', 'coversight-demo.vercel.app', 'www.w3.org', 'example.com']);
  it('every outside host the server names is in the register', () => {
    const missing: string[] = [];
    for (const { f, s } of SERVER) {
      if (f === 'lib/data/governance.js') continue;
      const code = s.replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');
      for (const m of code.matchAll(/(?:fetch\w*|call|url|URL|base|host|endpoint|BASE|API)\w*[^\n]{0,60}https:\/\/([a-z0-9.-]+\.[a-z]{2,})/g)) {
        const host = m[1]!;
        if (!NOT_CALLED.has(host) && !providerForHost(host)) missing.push(`${f}: ${host}`);
      }
    }
    expect(missing).toEqual([]);
  });
  it('knows a vendor’s hosts and not a look-alike', () => {
    expect(providerForHost('ws-api.toasttab.com')).toBe('pos');
    expect(providerForHost('api.anthropic.com')).toBe('anthropic');
    expect(providerForHost('eviltoasttab.com')).toBeNull();
    expect(providerForHost('toasttab.com.evil.net')).toBeNull();
  });
  it('only the AI engine and the hearing service call an AI company, and both ask first', () => {
    const ai = Object.values(PROVIDERS).filter((p) => p.ai).flatMap((p) => p.hosts);
    const callers = SERVER.filter(({ f, s }) => f !== 'lib/data/governance.js' && (ai.some((h) => s.includes(h)) || /new Anthropic\(/.test(s))).map((x) => x.f).sort();
    expect(callers).toEqual(['server/ai/claude.ts', 'server/ai/providers.ts', 'server/hear.ts']);
    for (const f of ['server/ai/claude.ts', 'server/hear.ts']) { const s = readFileSync(f, 'utf8'); expect(s, f).toMatch(/aiAllowed\(/); expect(s, f).toMatch(/noteEgress\(/); }
    // The other models are reached through askClaude only.
    expect(SERVER.filter(({ s }) => /from '\.\.?\/(ai\/)?providers'/.test(s)).map((x) => x.f)).toEqual(['server/ai/claude.ts']);
  });
});

describe('on a real group', () => {
  let db: Db;
  let g: Awaited<ReturnType<typeof realGroup>>;
  const owner = () => ({ orgId: g.orgId, userId: g.userId, role: 'owner', rooms: null, anonymous: false }) as never;
  beforeAll(async () => { db = await freshDb(); g = await realGroup(db, 'ua', 'Harbor'); }, 120_000);

  it('the owner’s no stops every AI call and every recording, and a yes logs each send without its words', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test'; process.env.DEEPGRAM_API_KEY = 'dg-test';
    try {
      const ask = (f: typeof fetch) => askClaude({ job: 'sous.ask', group: { db, orgId: g.orgId }, system: 's', schema: { type: 'object' }, messages: [{ role: 'user', content: 'How did Ben K. do?' }] }, f);
      const c = fakeClaude(() => ({ answer: 'fine' }));
      expect(await ask(c.f)).toMatchObject({ ok: true });
      const [line] = await db.select().from(dataEgress).where(eq(dataEgress.orgId, g.orgId));
      expect(line).toMatchObject({ provider: 'anthropic', purpose: 'sous.ask', ok: true });
      expect(line!.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(line)).not.toContain('Ben');

      await expect(saveAction(db, { ...(owner() as object), role: 'gm' } as never, { key: 'data.ai', roomId: '', value: { on: false, at: '2026-12-21T10:00:00.000Z' } })).rejects.toThrow(/Only an owner/);
      await saveAction(db, owner(), { key: 'data.ai', roomId: '', value: { on: false, at: '2026-12-21T10:00:00.000Z' } });
      const never = (async () => { throw new Error('sent anyway'); }) as unknown as typeof fetch;
      expect(await ask(never)).toEqual({ ok: false, reason: 'off' });
      await expect(hearAudio(db, owner(), { audio: 'A'.repeat(400), mime: 'audio/webm', terms: [] }, never)).rejects.toThrow(/turned AI off/);
      expect(await db.select().from(dataEgress).where(eq(dataEgress.orgId, g.orgId))).toHaveLength(1);
      const view = await governance(db, g.orgId);
      expect(view.ai.on).toBe(false);
      expect(view.goes.find((x) => x.id === 'anthropic')).toMatchObject({ allowed: false, sent30: 1 });
    } finally { delete process.env.ANTHROPIC_API_KEY; delete process.env.DEEPGRAM_API_KEY; }
  });

  it('the page counts what is held, says each guard as last measured, and holds no content or key', async () => {
    await runRecompute(db, g.orgId);
    const view = await governance(db, g.orgId);
    const state = Object.fromEntries(view.checks.map((c: { id: string; state: string }) => [c.id, c.state]));
    expect(state).toEqual({ wall: 'ok', history: 'wait', originals: 'ok', results: 'wait', copy: 'no' });
    expect(view.holds.find((h) => h.id === 'sales')!.rows).toBeGreaterThan(300);
    expect(JSON.stringify(view)).not.toMatch(/Ben K\.|example\.com|sk-|secret/i);
    // An old reading is never a pass.
    const old = guardChecks({ sample: false, wall: true, seals: { count: 9, lastAt: '2026-12-01T00:00:00Z', broken: 0 }, rebuilt: { checked: 7, same: 7, at: '2026-11-01T00:00:00Z' }, replays: { matches: 1, differs: 0 }, copy: { on: true, lastAt: '2026-12-01T00:00:00Z', practice: { at: '2026-11-01T00:00:00Z', ok: true, rows: 9 } } }, new Date('2026-12-21T00:00:00Z'));
    expect(old.filter((c) => c.state !== 'ok').map((c) => c.id)).toEqual(['history', 'originals', 'copy', 'practice']);
  });

  it('a result is followed back to the days, the originals and the upload it came from, and a changed original shows', async () => {
    const days = (await db.select({ day: stdDays.day }).from(stdDays).where(eq(stdDays.orgId, g.orgId))).map((d) => d.day).sort();
    const rev = await dataRevisions(db, g.orgId, g.roomId, days[0]!, days.at(-1)!);
    const [w] = await db.insert(testWindows).values({ orgId: g.orgId, roomId: g.roomId, lever: 'menu', metric: 'net', title: 'A test', direction: 'up', baseline: 1, centsPerUnitWeek: 1, startedAt: days[0]!, guard: {} }).returning();
    await db.insert(testResults).values({ orgId: g.orgId, windowId: w!.id, version: 1, cause: 'closed', status: 'verified', dataRevisions: rev, evidence: { checkpoints: [] } });
    const t = (await traceWindow(db, g.orgId, w!.id))!;
    expect(t.totals).toMatchObject({ days: 7, daysKept: 7, changed: 0 });
    expect(t.totals.opened).toBe(t.totals.originals);
    expect(t.days[0]!.originals[0]).toMatchObject({ lane: 'toast-export', intact: true });
    expect(JSON.stringify(t)).not.toContain('Ben K.');
    const id = t.days[0]!.originals[0]!.id;
    const [kept] = await db.select().from(rawPayloads).where(eq(rawPayloads.id, id));
    await db.update(rawPayloads).set({ sha256: '0'.repeat(64) }).where(eq(rawPayloads.id, id));
    expect((await traceWindow(db, g.orgId, w!.id))!.totals.changed).toBe(1);
    await db.update(rawPayloads).set({ sha256: kept!.sha256 }).where(eq(rawPayloads.id, id));
    // Another group's test, or a room the person is not given, is not there.
    const [other] = await db.insert(orgs).values({ name: 'Other' }).returning();
    expect(await traceWindow(db, other!.id, w!.id)).toBeNull();
    expect(await traceWindow(db, g.orgId, w!.id, ['elsewhere'])).toBeNull();
  });

  it('after three years a stand-in takes every staff name on a stored day, and the day still rebuilds the same', async () => {
    expect(await ageNames(db)).toEqual({ days: 0 }); // nothing here is that old
    const then = new Date(Date.now() + 3.2 * 365 * 864e5);
    await db.insert(inputs).values({ orgId: g.orgId, roomId: g.roomId, kind: 'exceptions', rows: [{ employee: 'Ben K.', comps: 4 }] });
    expect(await ageNames(db, then)).toEqual({ days: 7 });
    const people = (await db.select({ p: stdDays.people }).from(stdDays).where(eq(stdDays.orgId, g.orgId))).flatMap((d) => Object.values(d.p ?? {}));
    expect(people.length).toBeGreaterThan(5);
    expect(people.every((n) => /^Former staff [0-9a-f]{4}$/.test(n))).toBe(true);
    const [i] = await db.select({ rows: inputs.rows }).from(inputs).where(and(eq(inputs.orgId, g.orgId), eq(inputs.kind, 'exceptions')));
    expect(i!.rows).toEqual([{ employee: standIn(g.orgId, 'Ben K.'), comps: 4 }]);
    expect(await runRecompute(db, g.orgId)).toMatchObject({ checked: 7, same: 7 });
    expect(await ageNames(db, then)).toEqual({ days: 0 });
    // The nightly clean-up runs it, and drops the send log after two years.
    const swept = await runCleanup(db, then);
    expect(swept).toMatchObject({ names: { days: 0 }, sentLog: 1 });
  });
});
