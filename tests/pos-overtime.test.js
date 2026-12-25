// Overtime worked out for a POS that sends no split (lib/data/pos/overtime.js): plain arithmetic, never a guess.
import { describe, expect, it } from 'vitest';
import { fillOvertime } from '../lib/data/pos/overtime.js';
import { rulesFor } from '../lib/data/pay-rules.js';

const row = (who, date, hours, ot = '') => ({ Employee: who, 'In Date': `${date} 10:00:00`, 'Payable Hours': String(hours), 'Total Hours': String(hours), 'Regular Hours': ot === '' ? '' : String(hours - ot), 'Overtime Hours': ot === '' ? '' : String(ot) });
const split = (r) => [Number(r['Regular Hours']), Number(r['Overtime Hours'])];

describe('overtime from clock hours', () => {
  it('counts hours past the weekly line, Monday to Sunday, person by person', () => {
    // Mon Oct 19 to Sat Oct 24 2026: six 8-hour days = 48 hours, 8 over 40. Sunday Oct 25 ends the week.
    const days = ['2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-24'];
    const rows = [...days.map((d) => row('Ana', d, 8)), row('Ana', '2026-10-26', 8), row('Ben', '2026-10-24', 8)];
    const r = fillOvertime(rows, { weekly: 40, daily: null });
    expect(r.filled).toBe(8);
    expect(r.rows.slice(0, 6).map(split)).toEqual([[8, 0], [8, 0], [8, 0], [8, 0], [8, 0], [0, 8]]);
    expect(split(r.rows[6])).toEqual([8, 0]); // a new week starts on Monday
    expect(split(r.rows[7])).toEqual([8, 0]); // someone else's hours never count toward Ana's
    expect(rows[5]['Overtime Hours']).toBe(''); // the rows handed in are not changed
  });

  it('where the state has a daily line, hours past it are overtime and are not counted twice', () => {
    const law = rulesFor({ state: 'CA' });
    expect(law.daily).toBe(8);
    const r = fillOvertime([row('Ana', '2026-10-19', 10), row('Ana', '2026-10-20', 10), row('Ana', '2026-10-21', 10), row('Ana', '2026-10-22', 10), row('Ana', '2026-10-23', 10)], law);
    // 2 hours a day past 8; regular time is 40, exactly the weekly line, so nothing more.
    expect(r.rows.map(split)).toEqual([[8, 2], [8, 2], [8, 2], [8, 2], [8, 2]]);
  });

  it('never touches a row the POS split itself, and does nothing when no split is missing', () => {
    const given = [row('Ana', '2026-10-19', 9, 1), row('Ana', '2026-10-20', 8, 0)];
    const same = fillOvertime(given, { weekly: 40 });
    expect(same.filled).toBe(0);
    expect(same.rows).toBe(given);
    const mixed = fillOvertime([row('Ana', '2026-10-19', 9, 3), row('Ana', '2026-10-20', 36)], { weekly: 40 });
    expect(split(mixed.rows[0])).toEqual([6, 3]);
    expect(split(mixed.rows[1])).toEqual([34, 2]); // 6 regular already in the week
  });

  it('with no weekly line, nothing is worked out', () => {
    const rows = [row('Ana', '2026-10-19', 60)];
    expect(fillOvertime(rows, {}).filled).toBe(0);
  });
});
