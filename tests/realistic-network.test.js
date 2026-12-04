// The realistic Simulated network (tests/helpers/realistic-network.js) that
// scripts/network-benchmark.mjs scores the network models on. Every number
// here is made up; none is a real result.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { realisticNetwork } from './helpers/realistic-network.js';
import { shareablePattern } from '../lib/ai/patterns.js';
import { shareable } from '../lib/ai/record.js';
import { recordExample } from '../lib/ai/network-ranker.js';
import { auc } from '../lib/ai/ranker.js';
import { heldOutGroup, recordOk } from '../lib/ai/train/dataset.js';

const SMALL = { restaurants: 40, groups: 12 };
const net = realisticNetwork({ seed: 3, ...SMALL });
const noise = realisticNetwork({ seed: 3, ...SMALL, signal: 'none' });
const mean = (xs) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null);

describe('realistic network: determinism', () => {
  test('the same seed gives the same network, byte for byte', () => {
    const again = realisticNetwork({ seed: 3, ...SMALL });
    expect(JSON.stringify(again)).toBe(JSON.stringify(net));
  });
  test('another seed gives another network', () => {
    const other = realisticNetwork({ seed: 4, ...SMALL });
    expect(JSON.stringify(other.patterns)).not.toBe(JSON.stringify(net.patterns));
    expect(JSON.stringify(other.records)).not.toBe(JSON.stringify(net.records));
  });
  test('records do not depend on whether the series are emitted', () => {
    const recOnly = realisticNetwork({ seed: 3, ...SMALL, parts: { series: false } });
    expect(recOnly.patterns).toEqual([]);
    expect(JSON.stringify(recOnly.records)).toBe(JSON.stringify(net.records));
  });
  test('no Math.random and no clock in the generator', () => {
    const src = readFileSync(new URL('./helpers/realistic-network.js', import.meta.url), 'utf8');
    expect(src).not.toMatch(/Math\.random\(|Date\.now\(|new Date\(/);
  });
});

describe('realistic network: every row passes the app\'s own validators', () => {
  for (const [name, n] of [['realistic', net], ['noise', noise]]) {
    test(`${name}: patterns pass shareablePattern() unchanged`, () => {
      expect(n.patterns.length).toBeGreaterThan(SMALL.restaurants * 0.7);
      for (const row of n.patterns) {
        const ok = shareablePattern(row.pattern);
        expect(ok.ok).toBe(true);
        expect(ok.ok && ok.pattern).toEqual(row.pattern);
        expect(row.simulated).toBe(true);
        expect(Object.keys(row).sort()).toEqual(['group', 'location', 'pattern', 'simulated']);
      }
    });
    test(`${name}: records are exactly shareable() records and pass the training loop's check`, () => {
      const all = n.records.flatMap((p) => p.records);
      expect(all.length).toBeGreaterThan(200);
      for (const p of n.records) {
        expect(p.simulated).toBe(true);
        expect(Object.keys(p).sort()).toEqual(['group', 'location', 'records', 'simulated', 'situation']);
        for (const r of p.records) {
          expect(recordOk(r)).toBe(true);
          expect(JSON.stringify(shareable([r])[0])).toBe(JSON.stringify(r));
          expect(['Menu', 'Channels']).not.toContain(r.lever);
          expect(recordExample(r)).not.toBeNull();
        }
      }
      expect(all.some((r) => r.done === 'tested') && all.some((r) => r.done === 'set_aside')).toBe(true);
    });
  }
  test('series are in the Covercast shape', () => {
    for (const r of net.restaurants) {
      expect(r.simulated).toBe(true);
      const isos = r.series.days.map((d) => d.iso);
      expect([...isos].sort()).toEqual(isos);
      expect(new Set(isos).size).toBe(isos.length);
      for (const d of r.series.days) {
        expect(Number.isInteger(d.covers) && d.covers > 0).toBe(true);
        expect(d.net > 0).toBe(true);
      }
      if (r.hasHours) {
        const byDay = new Map();
        for (const h of r.series.hours) byDay.set(h.iso, (byDay.get(h.iso) || 0) + h.covers);
        for (const d of r.series.days) expect(byDay.get(d.iso)).toBe(d.covers);
      } else expect(r.series.hours).toEqual([]);
      expect(isos[isos.length - 1] > r.asOf).toBe(true);
    }
  });
});

describe('realistic network: nothing but opaque sim- ids', () => {
  test('ids are opaque and never inside a pooled pattern or record', () => {
    for (const p of [...net.patterns, ...net.records]) {
      expect(p.group).toMatch(/^sim-g\d+-[0-9a-f]{16}$/);
      expect(p.location).toMatch(/^sim-g\d+-[0-9a-f]{16}:sim-r\d+-[0-9a-f]{8}$/);
      expect(p.location.startsWith(`${p.group}:`)).toBe(true);
    }
    const inner = JSON.stringify([...net.patterns.map((p) => p.pattern), ...net.records.map((p) => [p.situation, p.records])]);
    expect(inner).not.toMatch(/sim-|[0-9a-f]{8}/);
    expect(inner).not.toMatch(/"(name|title|id|roomId|orgId|location|group|city|address|price)"/);
  });
  test('never imported by app code', () => {
    const walk = (dir) => readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? walk(p) : /\.(js|jsx|ts|tsx|mjs)$/.test(n) ? [p] : [];
    });
    const root = new URL('..', import.meta.url).pathname;
    for (const dir of ['lib', 'server', 'app', 'components']) {
      for (const f of walk(join(root, dir))) expect(readFileSync(f, 'utf8')).not.toMatch(/realistic-network/);
    }
  });
});

describe('realistic network: the noise control has no learnable signal', () => {
  /** A simple learner: the tested rate per lever, kind, format and size on the training groups, scored on held-out groups. */
  const heldOutAuc = (n) => {
    const rows = n.records.flatMap((p) => p.records.map((r) => ({ ex: recordExample(r), held: heldOutGroup(p.group) })));
    const by = new Map();
    const key = (e) => `${e.topic}|${e.kind}|${e.format}|${e.size}`;
    for (const { ex, held } of rows) {
      if (held) continue;
      const c = by.get(key(ex)) ?? { t: 0, n: 0 };
      c.t += ex.label; c.n += 1; by.set(key(ex), c);
    }
    const test = rows.filter((r) => r.held).map((r) => r.ex);
    return auc(test.map((e) => { const c = by.get(key(e)) ?? { t: 0, n: 0 }; return (c.t + 1) / (c.n + 2); }), test.map((e) => e.label));
  };
  test('decision records: held-out AUC stays near a coin on noise, above it on the realistic network', () => {
    const seeds = [1, 2, 3, 4, 5, 6];
    const noiseAuc = mean(seeds.map((s) => heldOutAuc(realisticNetwork({ seed: s, signal: 'none', parts: { series: false } }))));
    const realAuc = mean(seeds.map((s) => heldOutAuc(realisticNetwork({ seed: s, parts: { series: false } }))));
    expect(Math.abs(noiseAuc - 0.5)).toBeLessThan(0.04);
    expect(realAuc).toBeGreaterThan(0.54);
  });
  test('patterns: the format\'s weekday shape from training groups does not beat one shape for all on held-out groups', () => {
    const gain = (n) => {
      const norm = (a) => { const m = mean(a); return a.map((x) => x / m); };
      const train = n.patterns.filter((p) => !heldOutGroup(p.group)), test = n.patterns.filter((p) => heldOutGroup(p.group));
      const avg = (rows) => [0, 1, 2, 3, 4, 5, 6].map((i) => mean(rows.map((p) => norm(p.pattern.dow)[i])));
      const all = avg(train);
      const err = (shape, p) => mean(norm(p.pattern.dow).map((x, i) => Math.abs(x - shape[i])));
      const fmt = (p) => train.filter((q) => q.pattern.cohort.format === p.pattern.cohort.format);
      const scored = test.filter((p) => fmt(p).length >= 3);
      return mean(scored.map((p) => err(avg(fmt(p)), p))) / mean(scored.map((p) => err(all, p)));
    };
    const ratios = [1, 2, 3].map((s) => gain(realisticNetwork({ seed: s, signal: 'none' })));
    expect(mean(ratios)).toBeGreaterThan(0.95);
  });
});

describe('realistic network: young rooms', () => {
  test('some restaurants opened 6 to 12 weeks before the as-of date', () => {
    const young = net.restaurants.filter((r) => r.young);
    expect(young.length).toBeGreaterThanOrEqual(5);
    for (const r of young) {
      expect(r.series.days[0].iso >= r.opened).toBe(true);
      expect(r.days).toBeGreaterThanOrEqual(30);
      expect(r.days).toBeLessThanOrEqual(84);
    }
    expect(net.restaurants.filter((r) => !r.young).every((r) => r.days > 52 * 7 * 0.9)).toBe(true);
  });
});
