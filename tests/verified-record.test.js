import { describe, expect, it } from 'vitest';

import { buildInvoice } from '../lib/data/billing.js';
import { SAMPLE_STAMP, VERIFIED_RECORD_VERSION, accruedByMonth, toCsv, toText, verifiedRecord } from '../lib/data/verified-record.js';

const w = (o = {}) => ({ id: 'w1', title: 'Overtime: kitchen', roomId: 'a', lever: 'labor', status: 'verified', method: 'diff_in_diff', bookedCents: 700, closedAt: '2026-09-10T12:00:00Z', reversedAt: null, ...o });
const group = { name: 'Rosewood' };
const rooms = [{ id: 'a', name: 'Oakland' }, { id: 'b', name: 'Berkeley' }];
const reversed = w({ id: 'w3', title: 'Prep: sauces', roomId: 'b', lever: 'waste', status: 'reversed', bookedCents: 0, bookedCentsBeforeReversal: 1050, closedAt: '2026-09-20T00:00:00Z', reversedAt: '2026-10-21T08:00:00Z' });
const windows = [
  w(),
  w({ id: 'w2', title: 'Close: Tuesdays', roomId: 'b', bookedCents: 1333, closedAt: '2026-10-15T00:00:00Z' }),
  reversed,
  w({ id: 'w4', title: 'Still running', status: 'running', bookedCents: 9900, closedAt: null }),
  w({ id: 'w5', title: 'Did not hold', status: 'rejected', bookedCents: 0, closedAt: '2026-09-12T00:00:00Z' }),
  w({ id: 'w6', title: 'Stopped early', status: 'stopped', bookedCents: 5000, closedAt: '2026-09-12T00:00:00Z' }),
];
const reconciled = (period, ws = windows) => buildInvoice({ period, rooms: 2, windows: ws.filter((x) => x.status === 'verified' || x.status === 'reversed') }).reconciledCents;

describe('the verified record', () => {
  it('adds up to the invoices for the same windows, to the cent', () => {
    const rec = verifiedRecord({ group, rooms, windows, asOf: '2026-11-30' });
    const bills = ['2026-09', '2026-10', '2026-11'].map((p) => reconciled(p));
    expect(rec.totals.toDateCents).toBe(bills.reduce((s, c) => s + c, 0));
    expect(rec.totals.months.map((m) => m.cents)).toEqual(bills);
    expect(rec.totals.toDateCents).toBe(rec.rows.reduce((s, r) => s + r.toDateCents, 0));
    expect(rec).toMatchObject({ version: VERIFIED_RECORD_VERSION, asOf: '2026-11-30', group: { name: 'Rosewood' }, claim: 'book', claimLabel: 'Bookable', sample: false, stamp: null });
    expect(rec.statement).toContain("Measured results verified by Coversight's tests. Not audited financial statements. Not a forecast.");
  });

  it('cuts the month in progress at the as-of day and never counts a day after it', () => {
    const rec = verifiedRecord({ group, rooms, windows: [w()], asOf: '2026-10-10' });
    expect(rec.totals.toDateCents).toBe(2000 + 1000); // Sep 11 to 30, then Oct 1 to 10, at $1 a day
    expect(rec.totals.months).toEqual([{ period: '2026-09', cents: 2000, complete: true }, { period: '2026-10', cents: 1000, complete: false }]);
    expect(verifiedRecord({ group, rooms, windows: [w()], asOf: '2026-09-09' }).rows).toEqual([]);
    expect(accruedByMonth(w(), '2026-09-10')).toEqual([]);
  });

  it('lists a reversed result as reversed and stops counting it', () => {
    const rec = verifiedRecord({ group, rooms, windows, asOf: '2026-11-30' });
    const r = rec.rows.find((x) => x.id === 'w3');
    expect(r).toMatchObject({ status: 'reversed', room: 'Berkeley', weeklyCents: 1050, verifiedOn: '2026-09-20', reversedOn: '2026-10-21', weeksHeld: 4 });
    expect(r.toDateCents).toBe(Math.round(150 * 10) + Math.round(150 * 20)); // Sep 21 to 30, Oct 1 to 20
    expect(r.months.some((m) => m.period === '2026-11')).toBe(false);
    expect(rec.totals.reversedCount).toBe(1);
    expect(rec.totals.weeklyCents).toBe(700 + 1333);
    expect(toText(rec)).toContain('Reversed 2026-10-21');
    expect(toCsv(rec)).toContain('Reversed');
    // Before the reversal date it was still holding, at the figure it was booked at.
    const before = verifiedRecord({ group, rooms, windows, asOf: '2026-10-18' });
    expect(before.rows.find((x) => x.id === 'w3')).toMatchObject({ status: 'holding', weeklyCents: 1050, reversedOn: null });
    expect(before.totals.reversedCount).toBe(0);
  });

  it('never shows anything that did not verify', () => {
    const rec = verifiedRecord({ group, rooms, windows, asOf: '2026-11-30' });
    expect(rec.rows.map((r) => r.id)).toEqual(['w1', 'w3', 'w2']);
    const text = toText(rec) + toCsv(rec);
    for (const title of ['Still running', 'Did not hold', 'Stopped early']) expect(text).not.toContain(title);
    expect(verifiedRecord({ group, rooms, windows: windows.slice(3), asOf: '2026-11-30' })).toMatchObject({ rows: [], totals: { weeklyCents: 0, toDateCents: 0, reversedCount: 0 } });
  });

  it('lists a before/after result and leaves it out of the totals, as the invoice does', () => {
    const ws = [w(), w({ id: 'w7', title: 'Portions: fries', method: 'before_after', bookedCents: 2100 })];
    const rec = verifiedRecord({ group, rooms, windows: ws, asOf: '2026-10-31' });
    expect(rec.rows.find((r) => r.id === 'w7')).toMatchObject({ counted: false, status: 'holding', method: 'Before/after against the frozen baseline' });
    expect(rec.totals).toMatchObject({ weeklyCents: 700, notCountedCount: 1 });
    expect(rec.totals.toDateCents).toBe(reconciled('2026-09', ws) + reconciled('2026-10', ws));
  });

  it('counts whole weeks held and names the room', () => {
    const rec = verifiedRecord({ group, rooms, windows: [w()], asOf: '2026-10-08' });
    expect(rec.rows[0]).toMatchObject({ room: 'Oakland', lever: 'labor', weeksHeld: 4, verifiedOn: '2026-09-10', method: 'Difference-in-differences against matched controls' });
    expect(verifiedRecord({ group, rooms: [], windows: [w()], asOf: '2026-10-07' }).rows[0]).toMatchObject({ room: 'a', weeksHeld: 3 });
  });

  it('stamps a sample group on every line', () => {
    const rec = verifiedRecord({ group, rooms, windows, asOf: '2026-11-30', sample: true });
    expect(rec).toMatchObject({ sample: true, stamp: SAMPLE_STAMP });
    expect(rec.rows.every((r) => r.stamp === SAMPLE_STAMP)).toBe(true);
    const csv = toCsv(rec).trim().split('\r\n');
    expect(csv.slice(1).every((l) => l.startsWith(`${SAMPLE_STAMP},`))).toBe(true);
    const text = toText(rec);
    expect(text.startsWith(`[${SAMPLE_STAMP}]`)).toBe(true);
    expect(text.trim().endsWith(`[${SAMPLE_STAMP}]`)).toBe(true);
    expect(text.split(`[${SAMPLE_STAMP}]`).length - 1).toBe(rec.rows.length + 2);
    const real = verifiedRecord({ group, rooms, windows, asOf: '2026-11-30' });
    expect(toText(real) + toCsv(real)).not.toContain(SAMPLE_STAMP);
  });

  it('renders the same dollars in both downloads, in plain words', () => {
    const rec = verifiedRecord({ group: { name: 'Rose, "Wood"' }, rooms, windows: [w({ title: '=SUM(A1)' })], asOf: '2026-10-31' });
    const csv = toCsv(rec);
    expect(csv).toContain('"Rose, ""Wood"""');
    expect(csv).toContain("'=SUM(A1)");
    expect(csv).toContain('7.00,51.00');
    const text = toText(rec);
    expect(text).toContain('Still saving you: $7.00 a week (Bookable)');
    expect(text).toContain('Verified savings to date: $51.00 (Bookable)');
    expect(text + csv).not.toMatch(/—/);
    expect(toText(verifiedRecord({ group, rooms, windows: [], asOf: '2026-10-31' }))).toContain('No verified results yet.');
  });

  it('refuses a date it cannot read', () => {
    expect(() => verifiedRecord({ group, rooms, windows, asOf: 'yesterday' })).toThrow();
  });
});

// Ramidu, 2026-12-19: a saving counts as new for one P&L year, then it is kept, never new again.
describe('one P&L year of credit', () => {
  // $1 a day, verified 2025-09-10: new from 2025-09-11 to 2026-09-10, kept from 2026-09-11.
  const old = w({ id: 'old', closedAt: '2025-09-10T12:00:00Z' });
  it('the ledger, the bill and the record stop counting a saving as new after 365 days', async () => {
    const { CREDIT_DAYS, bookedBetween, creditEndDay, keptBetween, utcDay } = await import('../lib/data/billing.js');
    expect(CREDIT_DAYS).toBe(365);
    expect(creditEndDay(old)).toBe(utcDay('2026-09-11T00:00:00Z'));
    expect(bookedBetween(old, 0, utcDay('2027-01-01T00:00:00Z'))).toEqual({ days: 365, cents: 36500 });
    // The month it crosses bills only its last new days; the month after bills nothing.
    expect(reconciled('2026-09', [old])).toBe(1000); // Sep 1 to 10
    expect(reconciled('2026-10', [old])).toBe(0);
    // What it keeps saving after its year is shown apart, at the same weekly rate, while it holds.
    expect(keptBetween(old, 0, utcDay('2026-10-01T00:00:00Z'))).toEqual({ days: 20, cents: 2000 });
    expect(keptBetween({ ...old, status: 'reversed' }, 0, utcDay('2026-10-01T00:00:00Z')).cents).toBe(0);
    expect(keptBetween({ ...old, accrualPauses: [{ from: utcDay('2026-09-21T00:00:00Z'), to: null }] }, 0, utcDay('2026-10-01T00:00:00Z')).days).toBe(10);
  });
  it('the record lists it as kept, with its own figures, never in the new totals', () => {
    const rec = verifiedRecord({ group, rooms, windows: [old, w()], asOf: '2026-09-30' });
    const kept = rec.rows.find((r) => r.id === 'old');
    expect(kept).toMatchObject({ status: 'holding', year: 'kept', newUntil: '2026-09-10', toDateCents: 36500, keptToDateCents: 2000 });
    expect(rec.rows.find((r) => r.id === 'w1')).toMatchObject({ year: 'new', keptToDateCents: 0 });
    expect(rec.totals).toMatchObject({ weeklyCents: 700, keptWeeklyCents: 700, keptToDateCents: 2000, keptCount: 1, stillSavingWeeklyCents: 1400 });
    expect(toText(rec)).toContain('Still saving you: $14.00 a week (Bookable)');
    expect(toCsv(rec)).toContain('Still saving you (new this year plus kept)');
    expect(rec.totals.toDateCents).toBe(36500 + 2000);
    expect(toText(rec)).toContain('Kept from earlier years: $7.00 a week still holding, $20.00 since their year ended. Not new, and not in the new savings to date.');
    expect(toCsv(rec)).toContain('Kept from earlier years (not new, not in the new total above)');
    expect(rec.statement).toContain('Each result counts as new savings for one year after it verified.');
  });
});
