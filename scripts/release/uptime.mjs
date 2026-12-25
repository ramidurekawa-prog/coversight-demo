#!/usr/bin/env node
// One uptime probe of the live site, for .github/workflows/uptime.yml (and by hand: node scripts/release/uptime.mjs https://...).
// Prints `status=up|down` and `why=...` lines (GitHub step outputs). Exit code is 0 either way: the workflow decides.
// Up means: /api/health answers 200 with ok, database ok and schema current, and /login loads, each within 15 s.
// Each check gets three tries, 20 s apart, so one cold start is not an outage.

export async function probe(site, { http = fetch, tries = 3, gapMs = 20_000, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const base = site.replace(/\/+$/, '');
  const checks = [
    async () => {
      const res = await http(`${base}/api/health`, { signal: AbortSignal.timeout(15_000), headers: { 'cache-control': 'no-cache' } });
      const body = await res.json().catch(() => null);
      if (res.status !== 200 || !body?.ok) return `health answered ${res.status}${body?.database ? ` (database ${body.database}${body.schema ? `, schema ${body.schema}` : ''})` : ''}`;
      if (body.database !== 'ok') return `database ${body.database}`;
      if (body.schema && body.schema !== 'current') return `schema ${body.schema}`;
      return null;
    },
    async () => {
      const res = await http(`${base}/login`, { signal: AbortSignal.timeout(15_000), redirect: 'follow' });
      return res.status === 200 ? null : `sign-in page answered ${res.status}`;
    },
  ];
  for (const check of checks) {
    let why = null;
    for (let i = 0; i < tries; i++) {
      why = await check().catch((e) => (e?.name === 'TimeoutError' ? 'no answer within 15 seconds' : `could not connect (${e?.cause?.code ?? e?.message ?? 'error'})`));
      if (!why) break;
      if (i < tries - 1) await wait(gapMs);
    }
    if (why) return { status: 'down', why };
  }
  return { status: 'up', why: 'all checks passed' };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const site = process.argv[2] || 'https://coversight-demo.vercel.app';
  const r = await probe(site);
  console.log(`status=${r.status}`);
  console.log(`why=${r.why.replace(/[\r\n']/g, ' ')}`);
}
