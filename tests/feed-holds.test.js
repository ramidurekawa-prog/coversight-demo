import { readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

/* Sources says, for each stale feed, which decisions wait on it (HOLDS in sources.jsx). That list is written by
   hand, so this keeps it honest: every feed a page holds a decision on must be named there. */
const dir = 'components/screens/pages';
const src = (f) => readFileSync(`${dir}/${f}`, 'utf8');
const holds = (() => {
  const s = src('sources.jsx');
  const body = s.slice(s.indexOf('const HOLDS = {'), s.indexOf('};', s.indexOf('const HOLDS = {')));
  return new Set([...body.matchAll(/^\s*(?:'([^']+)'|(\w[\w ]*)):/gm)].map((m) => m[1] || m[2]));
})();

describe('every feed a page holds on is named on Sources', () => {
  it('feedHold([...]) and <Call feeds={[...]}> names', () => {
    const used = new Map();
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.jsx'))) {
      for (const m of src(f).matchAll(/(?:feedHold\(|feeds=\{)\[([^\]]+)\]/g)) {
        for (const n of m[1].matchAll(/'([^']+)'/g)) used.set(n[1], f);
      }
    }
    // Kitchen holds its trial on its own feed record (kitchen.jsx p.feed, the 'Kitchen display' feed).
    if (src('kitchen.jsx').includes("'Kitchen display'")) used.set('Kitchen display', 'kitchen.jsx');
    expect(used.size).toBeGreaterThan(3);
    for (const [name, file] of used) expect(holds.has(name), `${name} (held in ${file}) is missing from HOLDS in sources.jsx`).toBe(true);
  });
});
