// Every CSV the accountant and billing pages hand out opens a typed formula as text, never runs it.
import { describe, expect, it } from 'vitest';

import { invoiceCsv, packageCsv } from '../lib/data/billing.js';
import { safeCell } from '../lib/data/csv.js';

const BAD = ['=HYPERLINK("http://x","y")', '+SUM(1)', '-2+3', '@cmd', '\tTAB', '\rCR'];
// A data cell of a CSV line: first split on commas outside quotes.
const cells = (line) => line.match(/("([^"]|"")*"|[^,]*)(,|$)/g).filter((c) => c !== '').map((c) => c.replace(/,$/, ''));
const runs = (c) => /^"?[=+\-@\t\r]/.test(c) && !/^-?\d+(\.\d+)?$/.test(c);

describe('CSV exports never hand a spreadsheet a formula', () => {
  it('safeCell keeps numbers, quotes commas and puts an apostrophe before a formula', () => {
    expect(safeCell(-12.5)).toBe('-12.5');
    expect(safeCell('-12.50')).toBe('-12.50');
    for (const b of BAD) expect(safeCell(b).replace(/^"/, '')).toMatch(/^'/);
  });

  it('the invoice CSV', () => {
    const inv = { period: '2026-11', status: 'final', totalCents: 1000, lines: BAD.map((label) => ({ label, cents: 100 })) };
    const text = invoiceCsv(inv, { group: '=evil', number: '@n' });
    for (const line of text.split('\n')) for (const c of cells(line)) expect(runs(c), c).toBe(false);
  });

  it('the month’s package CSV, including the approver’s name', () => {
    const accruals = BAD.map((title, i) => ({ title, roomId: '+room', days: 3, cents: 1000 + i, opCents: 1200, booksCents: null }));
    const text = packageCsv({ period: '2026-11', accruals, lines: [{ label: '-fee', cents: 500 }], approvedBy: '=Approved by Pat', accountOf: () => '@6100' });
    // One row per saving, the totals row (awaiting books, reconciled, not supported), the lines, who approved it.
    expect(text.split('\n')).toHaveLength(BAD.length + 4);
    for (const line of text.split('\n')) for (const c of cells(line)) expect(runs(c), c).toBe(false);
    expect(text).toMatch(/'=Approved by Pat/);
  });
});
