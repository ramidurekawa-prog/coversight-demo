import { describe, expect, it } from 'vitest';

import { buildInvoice } from '../lib/data/billing.js';
import { GM_BONUS, GM_BONUS_BASIS, accrualsSoFar, gmBonus, validBonus } from '../lib/data/gm-bonus.js';
import { verifiedRecord } from '../lib/data/verified-record.js';

const w = (o = {}) => ({ id: 'w1', title: 'Overtime: kitchen', roomId: 'a', status: 'verified', method: 'diff_in_diff', bookedCents: 700, closedAt: '2026-09-10T12:00:00Z', reversedAt: null, ...o });
const pricing = { perRoomMonthlyCents: 34900, feePct: 15 };
const windows = [w(), w({ id: 'w2', roomId: 'b', bookedCents: 1400, closedAt: '2026-10-15T00:00:00Z' })];

describe('the GM bonus', () => {
  it('is a share of that room’s verified savings on the month’s invoice', () => {
    const invoice = buildInvoice({ period: '2026-10', rooms: 2, pricing, windows });
    const a = gmBonus({ invoice, pct: 10, roomId: 'a' });
    expect(a).toMatchObject({ roomId: 'a', period: '2026-10', pct: 10, monthCents: 3100, bonusCents: 310, claim: 'book', claimLabel: 'Bookable' });
    expect(a.basis.startsWith(GM_BONUS_BASIS)).toBe(true);
    expect(a.basis).toContain('10% of $31.00');
    const b = gmBonus({ accruals: invoice.accruals, lines: invoice.lines, pct: 10, roomId: 'b' });
    expect(b).toMatchObject({ monthCents: 3200, bonusCents: 320 });
    expect(a.monthCents + b.monthCents).toBe(invoice.reconciledCents);
  });

  it('is zero with nothing verified, with no share set, and for a result the invoice does not bill', () => {
    const empty = buildInvoice({ period: '2026-10', rooms: 2, pricing, windows: [] });
    expect(gmBonus({ invoice: empty, pct: 10, roomId: 'a' })).toMatchObject({ monthCents: 0, bonusCents: 0 });
    const invoice = buildInvoice({ period: '2026-10', rooms: 2, pricing, windows });
    for (const pct of [0, undefined, null, Number.NaN, -5]) expect(gmBonus({ invoice, pct, roomId: 'a' })).toMatchObject({ pct: 0, bonusCents: 0, monthCents: 3100 });
    expect(gmBonus({ invoice, pct: 0, roomId: 'a' }).basis).toBe(`${GM_BONUS_BASIS} No bonus share is set.`);
    expect(gmBonus({ invoice, pct: 10, roomId: 'nowhere' })).toMatchObject({ monthCents: 0, bonusCents: 0 });
    const shown = buildInvoice({ period: '2026-10', rooms: 2, pricing, windows: [w({ method: 'before_after' })] });
    expect(gmBonus({ invoice: shown, pct: 10, roomId: 'a' }).bonusCents).toBe(0);
    expect(gmBonus({ pct: 10, roomId: 'a' })).toMatchObject({ monthCents: 0, bonusCents: 0, period: null });
  });

  it('never goes above the cap', () => {
    const invoice = buildInvoice({ period: '2026-10', rooms: 2, pricing, windows });
    expect(gmBonus({ invoice, pct: 80, roomId: 'a' })).toMatchObject({ pct: GM_BONUS.maxPct, bonusCents: 775 });
  });

  it('follows a credit: a reversal takes the same days back out of the bonus as out of the bill', () => {
    const sep = buildInvoice({ period: '2026-09', rooms: 2, pricing, windows });
    expect(gmBonus({ invoice: sep, pct: 10, roomId: 'a' })).toMatchObject({ monthCents: 2000, bonusCents: 200 });
    // Later found reversed as of Sep 21: ten September days (21 to 30) were billed after it.
    const after = [w({ status: 'reversed', bookedCents: 0, bookedCentsBeforeReversal: 700, reversedAt: '2026-09-21T08:00:00Z' }), windows[1]];
    const oct = buildInvoice({ period: '2026-10', rooms: 2, pricing, windows: after, billed: sep.accruals });
    const credit = oct.lines.find((l) => l.kind === 'credit');
    expect(credit.cents).toBe(-150); // 15% of $10.00
    const a = gmBonus({ invoice: oct, windows: after, pct: 10, roomId: 'a' });
    expect(a).toMatchObject({ accruedCents: 0, creditCents: 1000, monthCents: -1000, bonusCents: 0, unplacedCredits: 0 });
    expect(a.basis).toContain('nothing to share');
    // The other room is untouched by it.
    expect(gmBonus({ invoice: oct, windows: after, pct: 10, roomId: 'b' })).toMatchObject({ creditCents: 0, monthCents: 3200, bonusCents: 320 });
    // The room is also found from the earlier month's accruals, with no window list.
    expect(gmBonus({ invoice: oct, billed: sep.accruals, pct: 10, roomId: 'a' }).creditCents).toBe(1000);
    // With no way to tell whose credit it is, it is reported, never guessed.
    expect(gmBonus({ invoice: oct, pct: 10, roomId: 'a' })).toMatchObject({ creditCents: 0, unplacedCredits: 1 });
  });

  it('nets a credit against the same room’s other verified savings', () => {
    const ws = [w(), w({ id: 'w9', bookedCents: 2100, closedAt: '2026-09-30T00:00:00Z' })];
    const sep = buildInvoice({ period: '2026-09', rooms: 1, pricing, windows: ws });
    const after = [w({ status: 'reversed', bookedCents: 0, bookedCentsBeforeReversal: 700, reversedAt: '2026-09-21T08:00:00Z' }), ws[1]];
    const oct = buildInvoice({ period: '2026-10', rooms: 1, pricing, windows: after, billed: sep.accruals });
    const a = gmBonus({ invoice: oct, windows: after, pct: 20, roomId: 'a' });
    expect(a).toMatchObject({ accruedCents: 9300, creditCents: 1000, monthCents: 8300, bonusCents: 1660 });
    expect(a.basis).toContain('20% of $83.00');
  });

  it('checks the owner’s saved setting', () => {
    expect(validBonus({ pct: 0, at: '2026-12-02T00:00:00Z' })).toBe(true);
    expect(validBonus({ pct: 25, at: 1796000000000 })).toBe(true);
    expect(validBonus({ pct: 12.5, at: '2026-12-02' })).toBe(true);
    for (const bad of [null, [], 'x', {}, { pct: 26, at: '2026-12-02' }, { pct: -1, at: '2026-12-02' }, { pct: '10', at: '2026-12-02' }, { pct: Number.NaN, at: '2026-12-02' }, { pct: 10 }, { pct: 10, at: 'soon' }, { pct: 10, at: '2026-12-02', paid: true }]) expect(validBonus(bad)).toBe(false);
  });
});

describe('the GM bonus in a month that is not over', () => {
  // One result verified Nov 10 at $700 a week; today is Dec 3.
  const ws = [w({ bookedCents: 70000, closedAt: '2026-11-10T12:00:00Z' })];
  const dec = buildInvoice({ period: '2026-12', rooms: 1, pricing, windows: ws });
  const asOf = '2026-12-03';

  it('counts only the days that have happened, the same cents as the verified record', () => {
    // The invoice preview accrues to the end of the month: 31 days.
    expect(dec.accruals[0]).toMatchObject({ days: 31, cents: 310000 });
    const b = gmBonus({ invoice: dec, windows: ws, pct: 10, roomId: 'a', asOf });
    expect(b).toMatchObject({ accruedCents: 30000, monthCents: 30000, bonusCents: 3000, soFar: true, claim: 'book' });
    expect(b.basis).toContain('10% of $300.00 in verified savings this month so far');
    const record = verifiedRecord({ rooms: [{ id: 'a', name: 'A' }], windows: ws, asOf });
    expect(record.totals.months.find((m) => m.period === '2026-12').cents).toBe(b.monthCents);
    // Day by day through the month it never runs ahead of the record, and meets the invoice on the last day.
    for (const day of ['2026-12-01', '2026-12-15', '2026-12-31']) {
      const rec = verifiedRecord({ rooms: [{ id: 'a', name: 'A' }], windows: ws, asOf: day });
      expect(gmBonus({ invoice: dec, windows: ws, pct: 10, roomId: 'a', asOf: day }).monthCents).toBe(rec.totals.months.find((m) => m.period === '2026-12').cents);
    }
    expect(gmBonus({ invoice: dec, windows: ws, pct: 10, roomId: 'a', asOf: '2026-12-31' }).monthCents).toBe(dec.reconciledCents);
  });

  it('leaves a closed month whole, and counts nothing for a month that has not begun', () => {
    const nov = buildInvoice({ period: '2026-11', rooms: 1, pricing, windows: ws });
    expect(gmBonus({ invoice: nov, windows: ws, pct: 10, roomId: 'a', asOf })).toMatchObject({ monthCents: nov.reconciledCents, soFar: false });
    expect(gmBonus({ invoice: dec, windows: ws, pct: 10, roomId: 'a', asOf: '2026-11-20' })).toMatchObject({ monthCents: 0, bonusCents: 0 });
    // With no clock passed it is the invoice's own month, as before.
    expect(gmBonus({ invoice: dec, windows: ws, pct: 10, roomId: 'a' })).toMatchObject({ monthCents: 310000, soFar: false });
  });

  it('never guesses: an accrual whose test window is not known cannot be cut, so it is left out', () => {
    expect(accrualsSoFar(dec.accruals, [], asOf)).toEqual([]);
    expect(accrualsSoFar(dec.accruals, ws, 'today')).toBe(dec.accruals);
    // A result reversed on Dec 2 stops there, not at Dec 3.
    const rev = [w({ status: 'reversed', bookedCents: 0, bookedCentsBeforeReversal: 70000, closedAt: '2026-11-10T12:00:00Z', reversedAt: '2026-12-02T09:00:00Z' })];
    const inv = buildInvoice({ period: '2026-12', rooms: 1, pricing, windows: rev });
    expect(gmBonus({ invoice: inv, windows: rev, pct: 10, roomId: 'a', asOf }).accruedCents).toBe(10000);
  });
});
