import { describe, expect, test } from 'vitest';

import * as C from '../components/screens/core.jsx';

/* Oakland's headline numbers at the sample's VOLUME (3× the base room), read through the screens' own module. These
 * are the figures a VC has already seen; a data edit that moves one fails
 * here first. */
describe('Oakland headline figures', () => {
  test('banked: $312 this week, $5,661 to date, 2.4× September (subscription plus the 15% fee)', () => {
    expect(C.CV_D.banked.week).toBe(312);
    expect(Math.round(C.CV_D.banked.toDate)).toBe(5661);
    expect(Math.round(C.CV_D.banked.sept)).toBe(1337);
    expect(C.CV_D.banked.coverage.toFixed(1)).toBe('2.4');
  });

  test('earned is net − food − labour, all sums of rows: $56,820', () => {
    const w = C.CV_D.week;
    expect(Math.round(w.net)).toBe(124860);
    expect(Math.round(w.food)).toBe(36390);
    expect(Math.round(w.labour)).toBe(31650);
    expect(Math.round(w.earned)).toBe(56820);
  });

  test('margin vs matched weeks: +$1,230, $312 of it claimed', () => {
    expect(Math.round(C.CV_D.hist.marginMove)).toBe(1230);
    expect(C.CV_D.claimable).toBe(312);
  });

  test('salmon $28 → $30 is about +$500/wk for about 19 fewer plates (Price Lab, the one engine every page reads)', () => {
    expect(C.CV_SALMON_WK).toBe(500);
    expect(C.CV_SALMON_LOST).toBe(19);
  });

  test('a 2-hour plan picks ribeye, vendor and delivery; the held salmon move is never chosen', () => {
    const { chosen, used } = C.cvChoosePlan(C.cvPlanCandidates(), 2);
    expect([...chosen].sort()).toEqual(['delivery', 'ribeye', 'vendor']);
    expect(used).toBeLessThanOrEqual(2);
  });

  // $2,446 (the sample at VOLUME 3; $924 at the base volume): the sample's past weeks read from the schedule Labor shows (the Wednesday trim on its spare 4–6 pm, $29), and packaging costed supply by supply (Sales channels: the delivery markup's midpoint moved $2).
  test('exposure sums non-prevented candidates (12 candidates, $2,446/wk)', () => {
    expect(C.cvPlanCandidates()).toHaveLength(12);
    expect(Math.round(C.CV_EXPOSURE)).toBe(2446);
    const prevented = C.cvPlanCandidates().filter((c) => c.prevent);
    const all = C.cvPlanCandidates().reduce((s, c) => s + c.value, 0);
    expect(all - C.CV_EXPOSURE).toBeCloseTo(prevented.reduce((s, c) => s + c.value, 0));
  });

  test('vendor price leg over 28 invoice lines is $5,117', () => {
    expect(C.CV_INVOICES).toHaveLength(28);
    expect(Math.round(C.CV_PRICE_LEG)).toBe(5117);
  });

  test('money formatting', () => {
    expect(C.cvMoney(1760)).toBe('$1,760');
    expect(C.cvMoney(-7)).toBe('−$7');
  });
});
