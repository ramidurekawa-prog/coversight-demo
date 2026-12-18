import { describe, expect, it } from 'vitest';

import { AS_OF, SOURCES } from '../lib/data/labor-law/sources.js';
import { FEDERAL, STATES } from '../lib/data/labor-law/states.js';
import { FAIR_WORKWEEK, LOCAL, REGIONS } from '../lib/data/labor-law/local.js';
import { isTrusted, rulesFor, wageAt } from '../lib/data/pay-rules.js';
import { minWageChecks, payRuleCheck } from '../lib/ai/playbook.js';
import { payCheck } from '../lib/data/page/service.js';
import { clopens } from '../lib/data/page/staffing.js';
import { holidaysOfYear } from '../lib/data/forecast/calendar.js';

const ALL = ['AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY'];
const CHECKS = new Set(['official', 'two-sources', 'one-source', 'summary', 'calculated']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Every wage step in the tables, with where it is. */
function* steps() {
  for (const [st, s] of Object.entries(STATES)) {
    for (const x of s.wage) yield [`${st}`, x, s.wage];
    for (const [id, r] of Object.entries(s.regions || {})) for (const x of r.wage) yield [`${st} ${id}`, x, r.wage];
  }
  for (const [st, places] of Object.entries(LOCAL)) for (const p of places) for (const x of p.wage || []) yield [`${st} ${p.name}`, x, p.wage];
}

describe('the dated rules tables', () => {
  it('cover all 50 states and DC, each with its minimum wage', () => {
    expect(Object.keys(STATES).sort()).toEqual([...ALL].sort());
    for (const st of ALL) expect(STATES[st].wage.length, st).toBeGreaterThan(0);
  });

  it('give every figure a date, a source that exists and a level of certainty', () => {
    expect(AS_OF).toBe('2026-12-10');
    for (const s of Object.values(SOURCES)) {
      expect(s.url).toMatch(/^https:\/\//);
      expect(s.read).toBe(AS_OF);
      expect(['official', 'law-firm', 'research']).toContain(s.kind);
    }
    for (const [where, x, list] of steps()) {
      expect(x.from, where).toMatch(DATE);
      expect(x.rate, where).toBeGreaterThan(0);
      expect(x.cash, where).toBeLessThanOrEqual(x.rate);
      expect(CHECKS.has(x.check), where).toBe(true);
      expect(x.src.length, where).toBeGreaterThan(0);
      for (const id of x.src) expect(SOURCES[id], `${where} ${id}`).toBeTruthy();
      // Oldest first, so a dated step switches on by itself.
      const i = list.indexOf(x);
      if (i > 0) expect(list[i - 1].from < x.from, where).toBe(true);
    }
    for (const s of Object.values(STATES)) {
      for (const r of [s.breaks, s.reporting, s.split, s.exempt].filter(Boolean)) {
        expect(CHECKS.has(r.check)).toBe(true);
        for (const id of r.src) expect(SOURCES[id]).toBeTruthy();
      }
    }
    for (const f of Object.values(FAIR_WORKWEEK)) for (const id of f.src) expect(SOURCES[id]).toBeTruthy();
  });

  it('hold no figure dated after the day they were brought up to, except announced future steps', () => {
    // Every future step is one a source named as announced (January 1 or July 1, 2027).
    for (const [where, x] of steps()) if (x.from > AS_OF) expect(['2027-01-01', '2027-07-01'], where).toContain(x.from);
  });

  it('every place named in a region or fair workweek law exists', () => {
    for (const [st, rs] of Object.entries(REGIONS)) for (const r of rs) expect(STATES[st].regions[r.id], `${st} ${r.id}`).toBeTruthy();
    for (const places of Object.values(LOCAL)) for (const p of places) if (p.fairWorkweek) expect(FAIR_WORKWEEK[p.fairWorkweek], p.name).toBeTruthy();
    expect(FAIR_WORKWEEK[STATES.OR.fairWorkweek]).toBeTruthy();
  });
});

describe('the minimum wage where a room is, on a date', () => {
  it('reads the city over the state, and switches to the January 1, 2027 step by itself', () => {
    expect(wageAt({ state: 'CA', city: 'Walnut Creek' }, '2026-12-10').current).toMatchObject({ where: 'California', rate: 16.9, trusted: true, tipCredit: false });
    expect(wageAt({ state: 'CA', city: 'Walnut Creek' }, '2027-01-01').current.rate).toBe(17.4);
    expect(wageAt({ state: 'CA', city: 'Berkeley' }, '2026-12-10').current).toMatchObject({ where: 'Berkeley', rate: 19.61 });
    expect(wageAt({ state: 'WA', city: 'Seattle' }, '2026-12-31').current.rate).toBe(21.3);
    expect(wageAt({ state: 'WA', city: 'Seattle' }, '2027-01-01').current.rate).toBe(22.14);
  });

  it('never relies on a rate only one source gives: the confirmed one under it is what is checked', () => {
    const oak = wageAt({ state: 'CA', city: 'Oakland' }, '2027-01-02');
    expect(oak.current).toMatchObject({ where: 'Oakland', rate: 17.85, trusted: false });
    expect(oak.sure).toMatchObject({ where: 'California', rate: 17.4, trusted: true });
    const now = wageAt({ state: 'CA', city: 'Oakland' }, '2026-12-10');
    expect(now.current).toMatchObject({ rate: 17.34, trusted: true });
    expect(now.next).toMatchObject({ rate: 17.85, trusted: false });
    expect(now.next.sure.rate).toBe(17.4);
    expect(rulesFor({ state: 'CA', city: 'Oakland' }, '2026-12-10').minWage).toMatch(/at least \$17\.40 \(California\); Oakland’s own new rate is reported as \$17\.85 but not yet confirmed/);
  });

  it('uses a state region by city or county, and a whole-county ordinance by its towns', () => {
    expect(wageAt({ state: 'NY', city: 'Brooklyn' }, '2026-12-10').current).toMatchObject({ rate: 17, cash: 11.35 });
    expect(wageAt({ state: 'NY', city: 'Buffalo' }, '2026-12-10').current).toMatchObject({ rate: 16, cash: null, tipCredit: null });
    expect(wageAt({ state: 'NY', city: 'Somewhere', county: 'Nassau County' }, '2026-12-10').current.rate).toBe(17);
    expect(wageAt({ state: 'OR', city: 'Portland' }, '2026-12-10').current.rate).toBe(16.8);
    expect(wageAt({ state: 'OR', city: 'Pendleton' }, '2026-12-10').current.rate).toBe(14.55);
    expect(wageAt({ state: 'OR', city: 'Eugene' }, '2026-12-10').current.rate).toBe(15.55);
    expect(wageAt({ state: 'MD', city: 'Bethesda' }, '2026-12-10').current).toMatchObject({ where: 'Montgomery County', rate: 18, floor: 15.95, cash: 4 });
    // An unincorporated-only county ordinance never reaches a city inside the county.
    expect(wageAt({ state: 'CA', city: 'Pasadena' }, '2026-12-10').current.where).toBe('Pasadena');
    expect(wageAt({ state: 'CA', city: 'Long Beach' }, '2026-12-10').current.where).toBe('California');
  });

  it('a state step that overtakes a city at the old state rate wins', () => {
    expect(wageAt({ state: 'NE', city: 'Lincoln' }, '2026-12-10').current.rate).toBe(15);
    expect(wageAt({ state: 'NE', city: 'Lincoln' }, '2027-01-05').current).toMatchObject({ where: 'Nebraska', rate: 15.26 });
  });

  it('federal-rate states say so, and a place outside the tables gets nothing', () => {
    expect(wageAt({ state: 'TX' }, '2026-12-10').current).toMatchObject({ rate: 7.25, cash: 2.13, tipCredit: true });
    expect(STATES.GA.wage[0].note).toMatch(/federal/);
    expect(wageAt({ state: 'PR' }, '2026-12-10')).toBeNull();
    expect(rulesFor({ state: 'PR' }).known).toBe(false);
    expect(rulesFor({}).where).toBe(FEDERAL.name);
  });

  it('only official, two-source and calculated figures are trusted', () => {
    expect(['official', 'two-sources', 'calculated'].every(isTrusted)).toBe(true);
    expect(isTrusted('one-source')).toBe(false);
    expect(isTrusted('summary')).toBe(false);
  });
});

describe('the wage check', () => {
  const law = (p, on = '2026-12-10') => rulesFor(p, on);
  const staff = (...xs) => xs.map(([name, role, rate]) => ({ name, role, rate, hours: 30 }));

  it('flags pay under a confirmed minimum, and says the next step', () => {
    const [c] = minWageChecks(law({ state: 'CA', city: 'Walnut Creek' }), staff(['Ana B.', 'Server', 16.5], ['Luis R.', 'Line cook', 22]), 'Walnut Creek');
    expect(c).toMatchObject({ id: 'min-wage', status: 'found' });
    expect(c.say).toBe('1 person at Walnut Creek is paid under California’s minimum wage of $16.90.');
    expect(c.text).toMatch(/From January 1, 2027 the minimum here goes to \$17\.40/);
    expect(c.rule).toMatch(/confirm with your payroll provider/);
  });

  it('warns before January 1 about someone legal today but under the new rate', () => {
    const [c] = minWageChecks(law({ state: 'CA', city: 'Walnut Creek' }), staff(['Ana B.', 'Server', 17.0]), 'Walnut Creek');
    expect(c.status).toBe('found');
    expect(c.say).toBe('California’s minimum goes to $17.40 on January 1, 2027. 1 person at Walnut Creek is paid under that.');
    const [after] = minWageChecks(law({ state: 'CA', city: 'Walnut Creek' }, '2027-01-02'), staff(['Ana B.', 'Server', 17.5]), 'Walnut Creek');
    expect(after.status).toBe('clear');
  });

  it('holds tipped staff to the tipped cash wage where a tip credit is allowed, and never assumes a size tier', () => {
    const tx = minWageChecks(law({ state: 'TX', city: 'Austin' }), staff(['Ana B.', 'Server', 2.13], ['Luis R.', 'Line cook', 7.25]), 'Austin');
    expect(tx[0].status).toBe('clear');
    const md = minWageChecks(law({ state: 'MD', city: 'Bethesda' }), staff(['Luis R.', 'Line cook', 16.0]), 'Bethesda');
    expect(md[0]).toMatchObject({ status: 'needs', needs: 'How many people the group employs' });
  });

  it('says a reported-only rate is reported, and leaves out tipped staff when the cash wage is not confirmed', () => {
    const ny = minWageChecks(law({ state: 'NY', city: 'Buffalo' }), staff(['Ana B.', 'Server', 5], ['Luis R.', 'Line cook', 16]), 'Buffalo');
    expect(ny[0].status).toBe('clear');
    expect(ny[0].text).toMatch(/1 tipped person is not checked/);
    const edge = minWageChecks(law({ state: 'CO', city: 'Edgewater' }, '2027-01-05'), staff(['Luis R.', 'Line cook', 15]), 'Edgewater');
    // Edgewater's 2027 rate is disputed: the confirmed Colorado rate under it is what is checked.
    expect(edge[0]).toMatchObject({ status: 'found' });
    expect(edge[0].say).toMatch(/\$15\.71/);
  });
});

describe('rules that follow the place', () => {
  it('sending someone home clears at each state’s own length of shift', () => {
    const ny = rulesFor({ state: 'NY', city: 'Brooklyn' });
    expect(payCheck(ny, [0], 180).ok).toBe(true);
    expect(payCheck(ny, [0], 170).ok).toBeNull();
    expect(payCheck(ny, [0], 170).note).toMatch(/at least 3 hours/);
    expect(payCheck(rulesFor({ state: 'CA' }), [0], 180).ok).toBeNull();
    expect(payCheck(rulesFor({ state: 'CA' }), [0], 240).ok).toBe(true);
    expect(payCheck(rulesFor({ state: 'TX' }), [0], 60)).toBeNull();
  });

  it('a local rest rule longer than the usual check is the one a clopen is measured against', () => {
    const room = { shifts: [
      { name: 'Ana B.', role: 'Server', date: '2026-12-01', start: '17:00', end: '23:00' },
      { name: 'Ana B.', role: 'Server', date: '2026-12-02', start: '09:30', end: '15:00' },
    ] };
    expect(clopens(room)).toEqual([]);
    expect(clopens(room, { restHours: rulesFor({ state: 'CA', city: 'Berkeley' }).restHours })).toHaveLength(1);
    expect(rulesFor({ state: 'CA', city: 'Berkeley' }).restHours).toBe(11);
    expect(rulesFor({ state: 'CA', city: 'Oakland' }).restHours).toBeNull();
  });

  it('daily overtime, breaks and reporting pay appear only where the state has them', () => {
    expect(rulesFor({ state: 'NV' })).toMatchObject({ daily: 8, doubleAfter: null });
    expect(rulesFor({ state: 'NV' }).dailyNote).toMatch(/one and a half times/);
    expect(rulesFor({ state: 'CO' }).daily).toBe(12);
    expect(rulesFor({ state: 'AK' }).daily).toBe(8);
    expect(rulesFor({ state: 'TX' })).toMatchObject({ daily: null, breaks: undefined, reporting: undefined });
    expect(rulesFor({ state: 'MN' }).breaks).toMatch(/15 minutes/);
    expect(payRuleCheck({ state: 'WA', city: 'Seattle' }, { sameDay: true }).rules.map((r) => r.id)).toEqual(['fair-workweek', 'breaks', 'overtime']);
  });
});

describe('the holiday calendar', () => {
  it('has all eleven federal holidays', () => {
    const y = Object.fromEntries(holidaysOfYear(2026).map((h) => [h.key, h.iso]));
    expect(y).toMatchObject({
      'new-year': '2026-01-01', mlk: '2026-01-19', presidents: '2026-02-16', memorial: '2026-05-25', juneteenth: '2026-06-19',
      'july-4': '2026-07-04', labor: '2026-09-07', columbus: '2026-10-12', veterans: '2026-11-11', thanksgiving: '2026-11-26', christmas: '2026-12-25',
    });
    expect(holidaysOfYear(2027).find((h) => h.key === 'columbus').iso).toBe('2027-10-11');
  });
});

describe('rules that have not been checked in a while say so', () => {
  it('quiet for 45 days after the check, then every wage sentence and wage check asks to confirm', () => {
    const fresh = rulesFor({ state: 'CA', city: 'Oakland' }, '2027-01-20');
    expect(fresh.stale).toBe(false);
    expect(fresh.minWage).not.toMatch(/last checked/);
    const old = rulesFor({ state: 'CA', city: 'Oakland' }, '2027-02-15');
    expect(old.stale).toBe(true);
    expect(old.minWage).toMatch(/last checked on December 10, 2026, so a newer change may be missing; confirm with payroll\.$/);
    const checks = minWageChecks(old, [{ name: 'A', role: 'Dishwasher', rate: 15 }], 'Oakland');
    expect(checks.every((c) => /last checked/.test(c.rule))).toBe(true);
    expect(AS_OF).toBe('2026-12-10');
  });
});
