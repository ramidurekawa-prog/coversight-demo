// What the load test does and what it must stay under (release record B9.4). Shared by the in-process run on
// real PostgreSQL (tests/release/load.test.ts) and the run against staging over HTTP (scripts/release/load-test.mjs),
// so both are judged the same way.
//
// The limits are a first engineering setting (2026-12-19), not a promise to a customer: a page's data in under
// 2 seconds for 95 in 100 requests at 100 locations, a save in under 1 second, no request lost. Ramidu may tighten them.

/** One person's mix of requests, as weights. Reads dominate: people open pages far more often than they save. */
export const MIX = [
  { op: 'state', weight: 60, what: 'open any page (GET /api/state: the group, its inputs and decisions)' },
  { op: 'forecast', weight: 25, what: 'Covercast for one location (GET /api/forecast?room=…&days=14), 4 in 5 times the person\'s own location' },
  { op: 'save', weight: 15, what: 'save a decision (POST /api/actions)' },
];

/** Milliseconds, per operation, at the 95th and 99th percentile. */
export const LIMITS = {
  state: { p95: 2000, p99: 4000 },
  // Covercast keeps a location's forecast in the server's memory once worked out; the first one on a server
  // instance (or after the location's data changes) is worked out in full and is judged on its own, looser limit.
  forecast: { p95: 2500, p99: 5000 },
  'forecast-first': { p95: 6000, p99: 10000 },
  save: { p95: 1000, p99: 2000 },
  errorRate: 0.01,
};

export const SIZES = [10, 50, 100];
export const USERS = 50;
/** Average pause between one person's requests, in ms (0 to 2x at random): people read a page before the next tap. */
export const THINK_MS = 3000;

export function pick(rand = Math.random) {
  const total = MIX.reduce((s, m) => s + m.weight, 0);
  let r = rand() * total;
  for (const m of MIX) { if ((r -= m.weight) < 0) return m.op; }
  return MIX[MIX.length - 1].op;
}

export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

/**
 * @param {Record<string, { ms: number[], errors: number }>} byOp
 * @returns {{ rows: { op: string, n: number, errors: number, p50: number|null, p95: number|null, p99: number|null, ok: boolean, why: string[] }[], ok: boolean, errorRate: number }}
 */
export function judge(byOp) {
  const rows = [];
  let total = 0;
  let errors = 0;
  for (const [op, { ms, errors: e }] of Object.entries(byOp)) {
    const s = [...ms].sort((a, b) => a - b);
    const p50 = percentile(s, 50);
    const p95 = percentile(s, 95);
    const p99 = percentile(s, 99);
    const lim = LIMITS[op];
    const why = [];
    if (lim && p95 != null && p95 > lim.p95) why.push(`p95 ${Math.round(p95)} ms over ${lim.p95}`);
    if (lim && p99 != null && p99 > lim.p99) why.push(`p99 ${Math.round(p99)} ms over ${lim.p99}`);
    if (!s.length && !e) why.push('no requests ran');
    rows.push({ op, n: s.length + e, errors: e, p50, p95, p99, ok: !why.length, why });
    total += s.length + e;
    errors += e;
  }
  const errorRate = total ? errors / total : 1;
  return { rows, ok: rows.every((r) => r.ok) && errorRate <= LIMITS.errorRate, errorRate };
}

export function table(label, result) {
  const f = (v) => (v == null ? '-' : `${Math.round(v)}`);
  const lines = [`${label}: ${result.ok ? 'PASS' : 'FAIL'} (errors ${(result.errorRate * 100).toFixed(2)}%)`, '| request | count | errors | p50 ms | p95 ms | p99 ms | result |', '|---|---|---|---|---|---|---|'];
  for (const r of result.rows) lines.push(`| ${r.op} | ${r.n} | ${r.errors} | ${f(r.p50)} | ${f(r.p95)} | ${f(r.p99)} | ${r.ok ? 'pass' : r.why.join('; ')} |`);
  return lines.join('\n');
}
