// The free Profitability Audit (lib/data/audit.js, the public /report page and
// scripts/audit.mjs): one report from Toast exports, read by the same reader,
// model and findings as the app.
import { describe, expect, test } from 'vitest';
import { auditFacts, auditMarkdown, auditRoom } from '../lib/data/audit.js';
import { toastFixture } from './helpers/toast-fixture.js';
import { tieoutWeek } from '../lib/data/tieout.js';

const texts = () => Object.entries(toastFixture()).map(([name, text]) => ({ name, text }));

describe('profitability audit from a Toast export', () => {
  const run = auditRoom(texts(), { name: 'Harbor Grill', seats: 90 });

  test('reads the export through the app’s own path', () => {
    expect(run.ok).toBe(true);
    expect(run.summary.weeksCovered).toBeGreaterThan(4);
    expect(run.series?.days.length).toBeGreaterThan(60);
  });

  test('the week to check is the one Getting started asks for, to the cent', () => {
    const f = auditFacts(run, { name: 'Harbor Grill' });
    const w = tieoutWeek(run.d.room);
    expect(f.check.label).toBe(w.label);
    expect(f.check.net).toBe(w.ours.net);
    expect(auditMarkdown(f)).toMatch(/Net sales \| \$[\d,]+\.\d\d/);
  });

  test('findings are the app’s own, largest first, and the total adds them up', () => {
    const f = auditFacts(run, { name: 'Harbor Grill' });
    expect(f.findings.length).toBeGreaterThan(0);
    for (let i = 1; i < f.findings.length; i++) expect(f.findings[i - 1].weekly).toBeGreaterThanOrEqual(f.findings[i].weekly);
    expect(f.total).toBe(f.findings.reduce((t, c) => t + c.weekly, 0));
    const own = run.d.candidates.map((c) => c.id);
    for (const c of f.findings) expect(own).toContain(c.id);
  });

  test('every dollar keeps its claim and nothing is called saved', () => {
    const md = auditMarkdown(auditFacts(run, { name: 'Harbor Grill', costs: { shortHour: 40, idleHour: 16.5 } }));
    expect(md).toMatch(/\| (Estimated|Modeled) \|/);
    expect(md).toContain('Simulated');
    expect(md).not.toMatch(/you saved|savings of|guaranteed/i);
    expect(md).not.toMatch(/\{[a-z-]+\}/);
  });

  test('with no costs the staffing replay asks for them instead of guessing', () => {
    const f = auditFacts(run, { name: 'Harbor Grill' });
    expect(f.staffing.state).toBe('costs');
    expect(f.staffing.point).toBeUndefined();
  });

  test('with costs the replay is a Simulated monthly range', () => {
    const f = auditFacts(run, { name: 'Harbor Grill', costs: { shortHour: 40, idleHour: 16.5 } });
    if (f.staffing.state === 'shown') {
      expect(f.staffing.claim).toBe('Simulated');
      expect(f.staffing.low).toBeLessThanOrEqual(f.staffing.point);
      expect(f.staffing.high).toBeGreaterThanOrEqual(f.staffing.point);
    } else expect(f.staffing.state).toBe('none');
  });

  test('files that are not Toast exports are refused', () => {
    expect(auditRoom([{ name: 'x.csv', text: 'a,b\n1,2' }]).ok).toBe(false);
    expect(auditFacts({ ok: false })).toBeNull();
  });
});
