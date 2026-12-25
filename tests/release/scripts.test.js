// The release scripts' own logic, with no network and no database: what counts as a pass for the load test,
// the restore rehearsal, the uptime probe and the release gates (scripts/release/).
import { describe, expect, it } from 'vitest';

import { judge as judgeLoad, LIMITS, percentile, pick } from '../../scripts/release/load-plan.mjs';
import { judge as judgeRestore, neon, parseArgs as restoreArgs, restorePoint, settle } from '../../scripts/release/restore-rehearsal.mjs';
import { probe } from '../../scripts/release/uptime.mjs';
import { backlogState, evidenceFor, judgeGates } from '../../scripts/release/gates.mjs';
import { parseArgs as loadArgs } from '../../scripts/release/load-test.mjs';

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

describe('load test limits', () => {
  it('percentiles are taken from the sorted times', () => {
    const s = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(s, 50)).toBe(50);
    expect(percentile(s, 95)).toBe(95);
    expect(percentile(s, 99)).toBe(99);
    expect(percentile([], 95)).toBeNull();
  });
  it('a slow p95 fails, errors over 1% fail, and an operation that never ran fails', () => {
    const fast = { ms: Array(100).fill(100), errors: 0 };
    expect(judgeLoad({ state: fast, save: fast }).ok).toBe(true);
    expect(judgeLoad({ state: { ms: Array(100).fill(LIMITS.state.p95 + 1), errors: 0 } }).ok).toBe(false);
    expect(judgeLoad({ state: { ms: Array(98).fill(10), errors: 2 } }).ok).toBe(false);
    expect(judgeLoad({ state: fast, save: { ms: [], errors: 0 } }).ok).toBe(false);
  });
  it('the mix follows its weights', () => {
    const n = { state: 0, forecast: 0, save: 0 };
    for (let i = 0; i < 1000; i++) n[pick(() => i / 1000)]++;
    expect(n).toEqual({ state: 600, forecast: 250, save: 150 });
  });
  it('the HTTP load test refuses production and preview links', () => {
    expect(() => loadArgs(['--url', 'https://coversight-demo.vercel.app', '--cookies', 'c.txt'])).toThrow(/production or a preview/);
    expect(() => loadArgs(['--url', 'https://coversight-demo-git-x-ramidu.vercel.app', '--cookies', 'c.txt'])).toThrow(/production or a preview/);
    expect(loadArgs(['--url', 'https://staging.example.com/', '--cookies', 'c.txt']).url).toBe('https://staging.example.com');
  });
});

describe('restore rehearsal', () => {
  const now = new Date('2026-12-19T20:00:00Z');
  it('restores to a moment in the past only', () => {
    expect(restorePoint(restoreArgs([]), now)).toBe('2026-12-19T19:00:00.000Z');
    expect(restorePoint(restoreArgs(['--ago', '30']), now)).toBe('2026-12-19T19:30:00.000Z');
    expect(() => restorePoint(restoreArgs(['--at', '2027-01-01T00:00:00Z']), now)).toThrow(/past/);
    expect(() => restoreArgs(['--ago', '0'])).toThrow();
  });
  it('asks Neon for a read-only branch at that moment, with the key in the header', async () => {
    const calls = [];
    const http = async (u, init) => { calls.push({ u, init }); return json(201, { branch: { id: 'br-1' }, operations: [] }); };
    await neon({ key: 'k', project: 'p', http }).create({ branch: { name: 'r', parent_id: 'br-main', parent_timestamp: '2026-12-19T19:00:00.000Z' }, endpoints: [{ type: 'read_only' }] });
    expect(calls[0].u).toBe('https://console.neon.tech/api/v2/projects/p/branches');
    expect(calls[0].init.headers.authorization).toBe('Bearer k');
    expect(JSON.parse(calls[0].init.body)).toEqual({ branch: { name: 'r', parent_id: 'br-main', parent_timestamp: '2026-12-19T19:00:00.000Z' }, endpoints: [{ type: 'read_only' }] });
  });
  it('waits for Neon to finish, and stops on a failed operation', async () => {
    let n = 0;
    const api = { operation: async () => ({ id: 'o', action: 'create_branch', status: ++n < 3 ? 'running' : 'finished' }) };
    await settle(api, [{ id: 'o', action: 'create_branch', status: 'running' }], { wait: async () => {} });
    expect(n).toBe(3);
    await expect(settle({ operation: async () => ({ status: 'failed', action: 'x' }) }, [{ id: 'o', action: 'x', status: 'running' }], { wait: async () => {} })).rejects.toThrow(/failed/);
  });
  it('passes a whole copy from before the moment, and fails a copy missing a table or holding later rows', () => {
    const live = { migrations: 26, rows: { orgs: 3, inputs: 40, tasks: 9 } };
    const good = { migrations: 26, rows: { orgs: 3, inputs: 38, tasks: 9 }, newest: { inputs: '2026-12-19T18:59:00.000Z' } };
    expect(judgeRestore(good, live, '2026-12-19T19:00:00.000Z').every((c) => c.ok)).toBe(true);
    expect(judgeRestore({ ...good, rows: { orgs: 3, inputs: 38 } }, live, '2026-12-19T19:00:00.000Z').find((c) => c.name === 'Every table is there').ok).toBe(false);
    expect(judgeRestore({ ...good, newest: { inputs: '2026-12-19T19:30:00.000Z' } }, live, '2026-12-19T19:00:00.000Z').find((c) => c.name.startsWith('Nothing newer')).ok).toBe(false);
    expect(judgeRestore({ ...good, migrations: 25 }, live, '2026-12-19T19:00:00.000Z')[0].ok).toBe(false);
  });
});

describe('uptime probe', () => {
  const site = (health, login = 200) => async (u) => (u.endsWith('/api/health') ? (typeof health === 'function' ? health() : json(health.status ?? 200, health.body)) : new Response('<html>', { status: login }));
  const fast = { wait: async () => {} };
  it('up when health is ok with its schema current and sign-in loads', async () => {
    expect(await probe('https://x', { http: site({ body: { ok: true, database: 'ok', schema: 'current' } }), ...fast })).toEqual({ status: 'up', why: 'all checks passed' });
  });
  it('down when the schema is behind, the database is unreachable or sign-in fails', async () => {
    expect((await probe('https://x', { http: site({ status: 503, body: { ok: false, database: 'ok', schema: 'behind' } }), ...fast })).why).toMatch(/schema behind/);
    expect((await probe('https://x', { http: site({ status: 503, body: { ok: false, database: 'unreachable' } }), ...fast })).why).toMatch(/database unreachable/);
    expect((await probe('https://x', { http: site({ body: { ok: true, database: 'ok', schema: 'current' } }, 500), ...fast })).why).toMatch(/sign-in page answered 500/);
  });
  it('one slow cold start is not an outage: three tries before it counts', async () => {
    let n = 0;
    const flaky = () => (++n < 3 ? json(503, { ok: false, database: 'unreachable' }) : json(200, { ok: true, database: 'ok', schema: 'current' }));
    expect((await probe('https://x', { http: site(flaky), ...fast })).status).toBe('up');
    expect(n).toBe(3);
  });
});

describe('release gates', () => {
  const record = '- [x] B9.3 done\n- [ ] B9.5 open\n  - [x] B9.5a part\n- [x] **B7.2** done';
  it('reads which backlog items are ticked', () => {
    expect(backlogState(record)).toEqual({ 'B9.3': true, 'B9.5': false, 'B9.5a': true, 'B7.2': true });
  });
  it('a gate passes only when every check passes for that commit and environment', async () => {
    const defs = { gates: [
      { id: 'a', name: 'A', ci: ['check'], backlog: ['B9.3'], live: ['login-loads'] },
      { id: 'b', name: 'B', backlog: ['B9.5'] },
      { id: 'c', name: 'C', backlog: ['B7.2'], signoff: ['Lawyer read it'] },
    ] };
    const http = async () => new Response('', { status: 200 });
    const base = { defs, record, http, evidenceDir: '/nonexistent', pages: [], commit: 'abc1234def' };
    const ok = await judgeGates({ ...base, checks: [{ name: 'check', conclusion: 'success' }], url: 'https://s', signoffs: [{ gate: 'c', what: 'Lawyer read it', by: 'Ramidu', date: '2026-12-19', commit: 'abc1234' }] });
    expect(ok.map((g) => g.pass)).toEqual([true, false, true]);
    // No environment named: the live check did not run, so the gate does not pass.
    expect((await judgeGates({ ...base, checks: [{ name: 'check', conclusion: 'success' }], url: null, signoffs: [] }))[0].pass).toBe(false);
    // A red check, or a sign-off for another commit, fails.
    expect((await judgeGates({ ...base, checks: [{ name: 'check', conclusion: 'failure' }], url: 'https://s', signoffs: [] }))[0].pass).toBe(false);
    expect((await judgeGates({ ...base, checks: [], url: 'https://s', signoffs: [{ gate: 'c', what: 'Lawyer read it', by: 'R', date: 'd', commit: 'fff0000' }] }))[2].pass).toBe(false);
  });
  it('evidence counts only when it passed and is recent', () => {
    expect(evidenceFor('/nonexistent', 'load-http', 30).ok).toBe(false);
  });
});
