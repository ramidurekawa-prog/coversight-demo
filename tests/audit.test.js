// The free Profitability Audit (scripts/audit.mjs): one report from a folder of
// Toast exports, read by the same reader, model and findings as the app.
import { describe, expect, test } from 'vitest';
import { auditReport, auditRoom } from '../scripts/audit.mjs';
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
    const md = auditReport(run, { name: 'Harbor Grill' });
    const w = tieoutWeek(run.d.room);
    expect(md).toContain(w.label);
    expect(md).toMatch(/Net sales \| \$[\d,]+\.\d\d/);
  });

  test('every dollar keeps its claim and nothing is called saved', () => {
    const md = auditReport(run, { name: 'Harbor Grill', costs: { shortHour: 40, idleHour: 16.5 } });
    expect(md).toMatch(/\| Estimated \|/);
    expect(md).toContain('Simulated');
    expect(md).not.toMatch(/you saved|savings of|guaranteed/i);
    expect(md).not.toMatch(/\{[a-z-]+\}/);
  });

  test('with no costs the staffing replay asks for them instead of guessing', () => {
    const md = auditReport(run, { name: 'Harbor Grill' });
    expect(md).toContain('Enter both and this fills in');
  });

  test('files that are not Toast exports are refused', () => {
    expect(auditRoom([{ name: 'x.csv', text: 'a,b\n1,2' }]).ok).toBe(false);
  });
});
