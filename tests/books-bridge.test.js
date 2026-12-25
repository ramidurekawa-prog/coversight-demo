// The verified savings beside the books, month by month (SKC spec, P&L bridge).
import { describe, expect, it } from 'vitest';

import { booksBridge, LEVER_LINE } from '../lib/data/books-bridge.js';
import { periodPnl, pnlCsv } from '../lib/data/periods.js';
import { LEVER_METRIC } from '../lib/data/readers.js';
import { verifiedRecord } from '../lib/data/verified-record.js';

// Four weeks ending in November 2026 and one in December, $10,000 sales, $3,000 food, $3,000 labor a week.
const weeks = ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30'].map((iso) => ({ iso, label: iso, net: 10000, food: 3000, labour: 3000, earned: 4000, covers: 500 }));
const win = (over) => ({ id: over.id, title: over.id, roomId: 'oak', lever: 'labour', status: 'verified', method: 'diff_in_diff', bookedCents: 70000, closedAt: '2026-11-01T12:00:00Z', ...over });

describe('booksBridge', () => {
  const record = verifiedRecord({
    rooms: [{ id: 'oak', name: 'Oakland' }], asOf: '2026-12-06',
    windows: [
      win({ id: 'lab' }),                                            // $700 a week on labor
      win({ id: 'price', lever: 'menu_margin', bookedCents: 14000 }), // $140 a week on margin
      win({ id: 'ba', lever: 'overtime', method: 'before_after' }),   // shown only: never in the bridge
      win({ id: 'other', roomId: 'brk' }),                           // another room
    ],
  });
  const periods = periodPnl(weeks, 'month');
  const bridge = booksBridge(record, periods, { roomId: 'oak' });

  it('every tested lever has a P&L line', () => {
    for (const lever of Object.keys(LEVER_METRIC)) expect(LEVER_LINE[lever], lever).toBeTruthy();
  });

  it('puts each counted saving on its line, in the month it accrued, for this room only', () => {
    const nov = record.rows.filter((r) => r.counted && r.roomId === 'oak').flatMap((r) => r.months.filter((m) => m.period === '2026-11').map((m) => ({ lever: r.lever, cents: m.cents })));
    const labour = nov.filter((m) => m.lever === 'labour').reduce((s, m) => s + m.cents, 0);
    const margin = nov.filter((m) => m.lever !== 'labour').reduce((s, m) => s + m.cents, 0);
    expect(labour).toBeGreaterThan(0);
    expect(bridge['2026-11']).toMatchObject({ labourCents: labour, marginCents: margin, totalCents: labour + margin });
    const p = periods.find((x) => x.id === '2026-11');
    expect(bridge['2026-11'].labourWithout).toBeCloseTo(p.labour + labour / 100, 6);
    expect(bridge['2026-11'].earnedWithout).toBeCloseTo(p.earned - (labour + margin) / 100, 6);
  });

  it('draws nothing on a calendar that is not months, and nothing with no record', () => {
    expect(booksBridge(record, periodPnl(weeks, '445'), { roomId: 'oak', calendar: '445' })).toBeNull();
    expect(booksBridge(null, periods, { roomId: 'oak' })).toBeNull();
    expect(booksBridge({ rows: [] }, periods, { roomId: 'oak' })).toEqual({});
  });

  it('the CSV carries the bridge on period lines only, and is unchanged without it', () => {
    const plain = pnlCsv(periods, { room: 'Oakland' });
    expect(plain.split('\n')[0]).not.toMatch(/Verified/);
    const csv = pnlCsv(periods, { room: 'Oakland', bridge }).split('\n');
    expect(csv[0]).toMatch(/Verified savings \(calendar month\),Of which labor,Kept without the verified changes$/);
    const total = csv.find((l) => l.includes('November 2026 total'));
    expect(total.endsWith(`${(bridge['2026-11'].totalCents / 100).toFixed(2)},${(bridge['2026-11'].labourCents / 100).toFixed(2)},${Math.round(bridge['2026-11'].earnedWithout)}`)).toBe(true);
    expect(csv.filter((l) => l.includes('2026-11-02'))[0].endsWith(',,,')).toBe(true);
  });
});
