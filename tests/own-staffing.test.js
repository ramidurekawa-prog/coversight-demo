// A restaurant on its own data types its schedule and its past services by
// hour. Found in a browser walk (release record F55 to F58):
//  - a cook in at 3 pm for dinner made Today ask a dinner-only restaurant for
//    "past lunchs by hour", while the Data page asked for dinners;
//  - Service said "No dinner history yet" with four Tuesday dinners typed in;
//  - Today showed the Covers tile twice.
// These fail if any of that comes back.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { tileData } from '../components/screens/pages/today.parts.jsx';
import { tonightPlan } from '../components/screens/week.jsx';
import { deriveRoom } from '../lib/data/model.js';
import { buildSeed } from '../lib/data/seed.js';
import { SCHEMAS, replaceCopy } from '../lib/data/ingest.js';
import { extraChecks, kindStatus, sourceOf } from '../lib/data/page/inputs.js';
import { servicePlan, typedServiceDays } from '../lib/data/page/service.js';
import { staffingCards, staffingDecision, staffingReadiness } from '../lib/data/page/staffing.js';
import { DAYS, ownRoom } from './helpers/own-rooms.js';

const TODAY = '2026-12-01'; // a Tuesday
const DINNER = [['17:00', 22, 2], ['18:00', 48, 3], ['19:00', 61, 3], ['20:00', 44, 3], ['21:00', 18, 2]];
const tuesdays = (n) => Array.from({ length: n }, (_, i) => new Date(Date.parse(`${TODAY}T12:00:00Z`) - (i + 1) * 7 * 864e5).toISOString().slice(0, 10));
const services = (n) => tuesdays(n).flatMap((date) => DINNER.map(([hour, covers, servers]) => ({ date, hour, covers, servers })));
const shifts = (date) => [['Ana', 'Server', '16:30', '22:00'], ['Ben', 'Server', '17:00', '22:00'], ['Cy', 'Cook', '15:00', '22:00']].map(([name, role, start, end]) => ({ date, role, start, end, name }));
const room = (kinds) => ownRoom({ days: DAYS, ...kinds }).room;

describe('a dinner-only schedule', () => {
  const r = room({ shifts: [...shifts(TODAY), ...shifts('2026-12-02')] });

  it('lunch is closed: a cook in early for dinner is not a lunch service', () => {
    const lunch = staffingDecision(r, { date: TODAY, meal: 'lunch', today: TODAY, nowMin: 9 * 60 });
    expect(lunch.state).toBe('closed');
    expect(staffingDecision(r, { date: TODAY, meal: 'dinner', today: TODAY, nowMin: 9 * 60 }).state).toBe('blocked');
  });

  it('Today asks for the same service the Data page does: dinner, never lunch', () => {
    for (const nowMin of [9 * 60, 16 * 60 + 40]) {
      const cards = staffingCards(r, { today: TODAY, nowMin });
      expect(cards.length, String(nowMin)).toBeGreaterThan(0);
      for (const c of cards) expect(c.staffing.meal, String(nowMin)).toBe('dinner');
    }
  });

  it('a lunch with servers scheduled is still asked about', () => {
    const open = room({ shifts: [{ date: TODAY, role: 'Server', start: '11:00', end: '15:00', name: 'Ana' }] });
    expect(staffingDecision(open, { date: TODAY, meal: 'lunch', today: TODAY, nowMin: 8 * 60 }).state).toBe('blocked');
  });

  it('says "lunches", never "lunchs"', () => {
    const open = room({ shifts: [{ date: TODAY, role: 'Server', start: '11:00', end: '15:00', name: 'Ana' }] });
    const text = JSON.stringify([staffingReadiness(open, { date: TODAY, meal: 'lunch' }), staffingDecision(room({}), { date: TODAY, meal: 'lunch', today: TODAY, nowMin: 0 })]);
    expect(text).toMatch(/lunches/);
    expect(text).not.toMatch(/lunchs/);
  });
});

describe('past services typed by hour', () => {
  it('four Tuesdays are counted as saved even though they are too few to plan from', () => {
    const r = room({ services: services(4) });
    expect(servicePlan(r, 'Tue', null, 'dinner')).toBeNull();
    expect(typedServiceDays(r, 'Tue', 'dinner')).toBe(4);
    expect(typedServiceDays(r, 'Wed', 'dinner')).toBe(0);
    expect(typedServiceDays(r, 'Tue', 'lunch')).toBe(0);
    const history = staffingReadiness(r, { date: TODAY, meal: 'dinner' }).items.find((i) => i.key === 'history');
    expect(history).toMatchObject({ state: 'limited' });
    expect(history.detail).toMatch(/4 past Tuesday dinners entered/);
  });

  it('ten Tuesdays give a plan from the restaurant’s own hours', () => {
    const plan = servicePlan(room({ services: services(10) }), 'Tue', null, 'dinner');
    expect(plan).toBeTruthy();
    expect(plan.hours.map((h) => h.hour)).toEqual([17, 18, 19, 20, 21]);
  });

  it('Service says typed services are saved, and the Data page does not promise a check from three days', () => {
    const s = readFileSync(new URL('../components/screens/pages/service.jsx', import.meta.url), 'utf8');
    expect(s).toMatch(/typedServiceDays\(CV_D\.room, day, meal\)/);
    expect(s).toMatch(/if \(!plan && !L && !manual && typed\)/);
    expect(SCHEMAS.services.blurb).toMatch(/about 40 hours with guests/);
  });
});

describe('Today on a room with no count tonight', () => {
  it('never shows the same tile twice', () => {
    const t = tileData({ d: ownRoom({ days: DAYS }), dense: null, sv: null, flags: {}, now: new Date('2026-11-30T19:15:00-08:00') });
    const labels = Object.values(t).filter(Boolean).map((x) => x.label);
    expect(new Set(labels).size).toBe(labels.length);
    expect(t.tonight).toMatchObject({ label: 'Dinner pace', fig: null });
    expect(t.covers.fig).toBe('350'); // 50 guests a day
  });
});

// Release record F49: a blank restaurant's Data page listed "Daily sales and
// labor: Starter data, Ready" with nothing entered.
describe('Data page rows on a room on its own data', () => {
  const row = (kind, entry = null) => ({ kind, entry, src: sourceOf({ entry, feed: null, linked: false, own: true, kind }) });

  it('a kind with nothing entered is not started, never sample or ready', () => {
    for (const kind of ['days', 'shifts', 'services']) {
      expect(row(kind).src).toMatchObject({ key: 'none', label: 'Nothing yet' });
      expect(kindStatus(row(kind), undefined)).toBe('none');
    }
    expect(row('profile').src.key).toBe('setup');
    expect(kindStatus(row('profile'), undefined)).toBe('ready');
  });

  it('is ready once the restaurant has entered it', () => {
    const r = row('days', { rows: [{}], date: 'Dec 1' });
    expect(r.src.key).toBe('hand');
    expect(kindStatus(r, undefined)).toBe('ready');
  });

  it('the sample is still labelled as sample', () => {
    expect(sourceOf({ entry: null, feed: null, linked: false }).key).toBe('sample');
    expect(kindStatus({ feed: { state: 'healthy' } }, undefined)).toBe('ready');
  });

  it('the replace switch never says "sample" to a real group', () => {
    for (const kind of Object.keys(SCHEMAS)) {
      const c = replaceCopy(kind, { ownBase: true });
      if (c) expect(`${c.label} ${c.note}`, kind).not.toMatch(/sample/i);
    }
    expect(replaceCopy('recipes', {}).label).toBe(SCHEMAS.recipes.replace.label);
    expect(readFileSync(new URL('../components/screens/pages/inputs-editor.jsx', import.meta.url), 'utf8')).not.toMatch(/schema\.replace\.(label|note)/);
  });

  it('the save review does not talk about sample rows to a real group', () => {
    expect(readFileSync(new URL('../components/screens/pages/inputs-editor.jsx', import.meta.url), 'utf8')).toMatch(/CV_D\.room\.ownBase \? 'Off: these rows are added/);
  });
});

// Release record F58: Labor showed "No hourly data" for every day, and
// "Sample restaurant group", after a restaurant typed its schedule and its
// guests by hour.
describe('Labor on a room with typed guests by hour', () => {
  it('plans a weekday from the typed hours, the same hours Service reads', () => {
    const r = room({ services: services(10) });
    const plan = tonightPlan(r, 'Tue');
    expect(plan.hours.map((h) => h.hour)).toEqual(servicePlan(r, 'Tue', null, 'dinner').hours.map((h) => h.hour));
    expect(plan.hours.every((h) => h.weeks === 10)).toBe(true);
    expect(tonightPlan(r, 'Wed')).toBeNull();
    expect(tonightPlan(room({}), 'Tue')).toBeNull();
  });

  // Release record F60: Labor sized servers to a typical week and Service to the busiest one,
  // so one Tuesday could read "Matches demand" on Labor and "Add 1 server" on Service.
  it('needs the same servers each hour as Service does, on typed hours and on Toast hours', () => {
    const busy = services(10).map((h, i) => (i < DINNER.length ? { ...h, covers: h.covers * 2 } : h));
    const toast = deriveRoom(buildSeed(), 'oakland').room;
    for (const [r, days] of [[room({ services: busy }), ['Tue']], [toast, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']]]) {
      for (const day of days) {
        const plan = tonightPlan(r, day);
        if (!plan) continue;
        const svc = { lunch: servicePlan(r, day, null, 'lunch'), dinner: servicePlan(r, day, null, 'dinner') };
        let seen = 0;
        for (const h of plan.hours) {
          const s = svc[h.hour >= 16 ? 'dinner' : 'lunch']?.hours.find((x) => x.hour === h.hour);
          if (!s) continue;
          seen++;
          expect([day, h.hour, h.need]).toEqual([day, h.hour, s.need]);
        }
        expect(seen).toBeGreaterThan(0);
      }
    }
    // One doubled week must raise what Labor needs (the busiest week, not the average).
    const flat = tonightPlan(room({ services: services(10) }), 'Tue'), peak = tonightPlan(room({ services: busy }), 'Tue');
    expect(Math.max(...peak.hours.map((h) => h.need))).toBeGreaterThan(Math.max(...flat.hours.map((h) => h.need)));
  });

  it('never invents a pay rate: unknown without rates, the schedule’s own server rates with them', () => {
    expect(tonightPlan(room({ services: services(10) }), 'Tue').wage).toBeNull();
    const paid = room({ services: services(10), shifts: [{ date: TODAY, role: 'Server', start: '17:00', end: '22:00', name: 'Ana', rate: 18 }, { date: TODAY, role: 'Server', start: '17:00', end: '22:00', name: 'Ben', rate: 20 }, { date: TODAY, role: 'Cook', start: '15:00', end: '22:00', name: 'Cy', rate: 30 }] });
    expect(tonightPlan(paid, 'Tue').wage).toBe(19);
  });

  it('the sample still reads its own hours', () => {
    const sample = deriveRoom(buildSeed(), 'oakland').room;
    expect(sample.serviceOwn).toBeUndefined();
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((x) => tonightPlan(sample, x)).filter(Boolean);
    for (const p of days) expect(p.wage).toBe(sample.levers?.serverWage ?? null);
  });

  it('the page treats a room on its own data as its own, and never as the sample or as Toast', () => {
    const s = readFileSync(new URL('../components/screens/pages/labour.jsx', import.meta.url), 'utf8');
    expect(s).toMatch(/const onOwn = \(room\) => !!\(room\.fromToast \|\| room\.ownBase\)/);
    expect(s).toMatch(/own = onOwn\(room\)/);
    expect(s).toMatch(/byHand \? 'From the guests by hour and schedule you entered on the Data page\.'/);
  });
});

// Release record F44: the save review named a week by a raw date
// ("the week of 2026-11-25").
describe('the save review for a few typed days', () => {
  it('names the week in plain words', () => {
    const rows = ['24', '25', '26'].map((d) => ({ date: `2026-11-${d}`, sales: 5000 }));
    const notes = extraChecks('days', rows, ownRoom({}).room).map((n) => n.msg).join(' ');
    expect(notes).toMatch(/3 of 7 days are in for the week starting Nov 20\./);
    expect(notes).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});

describe('a change held by one of its own checks', () => {
  // Found on the finish-service walk (2026-12-08): servers scheduled to 10:30 pm on a dinner typed to 11 pm broke the
  // room's minimum late, so the add was held, and the call read "No change needed" over "Add 1 server".
  it('says which check holds it, never “no change needed”', () => {
    const late = [['17:00', 40, 5], ['18:00', 80, 5], ['19:00', 95, 5], ['20:00', 50, 5], ['21:00', 15, 5], ['22:00', 8, 5]];
    const svc = tuesdays(8).flatMap((date) => late.map(([hour, covers, servers]) => ({ date, hour, covers, servers })));
    const sh = ['Ana', 'Ben', 'Cara', 'Dev', 'Eli'].map((name) => ({ date: TODAY, role: 'Server', start: '16:30', end: '22:30', name }));
    const d = staffingDecision(room({ services: svc, shifts: sh }), { date: TODAY, meal: 'dinner', today: TODAY, nowMin: 9 * 60 });
    expect(d).toMatchObject({ state: 'hold', kind: 'add' });
    expect(d.heldBy?.key).toBeTruthy();
    expect(d.why).toMatch(/^Held until this holds: /);
  });
});
