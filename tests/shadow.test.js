// The shadow month (lib/data/shadow.js): "what we would have saved" on a
// room's own past days. One source: its staffing figure is the existing
// backtest's (staffingCost on backtestShiftPulse), never a second computation.
import { describe, expect, it } from 'vitest';

import { CONSULTANTS, NETWORK, casebook } from '../lib/ai/casebook.js';
import { playbook, playbookSay } from '../lib/ai/network.js';
import { PRIVATE_LEVERS, decisionRecords, shareable, situationOf } from '../lib/ai/record.js';
import { addDays, daysBetween } from '../lib/data/forecast/calendar.js';
import { covercastRoom, seriesFromSample, staffingCost } from '../lib/data/forecast/index.js';
import { deriveRoom } from '../lib/data/model.js';
import { SEED } from '../lib/data/seed.js';
import { SHADOW_CLAIM, SHADOW_MIN_DAYS, SHADOW_VERSION, SHADOW_WEEKS, shadowCompare, shadowFact, shadowReport, shadowSay, shadowWhyNot } from '../lib/data/shadow.js';

const d = deriveRoom(SEED, 'oakland');
const COSTS = { shortHour: 60 };
const cc = covercastRoom(d.room, { accuracy: false, decisions: { costs: COSTS } });
const report = shadowReport(d, { forecast: cc });
/** Oakland with only its last `n` days of covers by hour. */
const shortHistory = (n) => {
  const s = seriesFromSample(d.room);
  const from = addDays(s.days.at(-1).iso, -(n - 1));
  return covercastRoom(d.room, { accuracy: false, decisions: { costs: COSTS }, series: { ...s, hours: s.hours.filter((h) => h.iso >= from), quarters: [] } });
};

describe('the shadow report on the sample Oakland room', () => {
  it('has the shape the screens and Sous read', () => {
    expect(report).toMatchObject({ version: SHADOW_VERSION, weeks: SHADOW_WEEKS, claim: 'Simulated', enough: true, need: null });
    expect(SHADOW_VERSION).toBe('shadow-1');
    expect(SHADOW_WEEKS).toBe(4);
    expect(report.lines.length).toBe(1);
    expect(report.caveats[0]).toBe('This is a simulation on your past days. Nothing here is saved or billed until a test proves it.');
  });

  it('takes its staffing figure from the existing backtest: the same number', () => {
    const lunch = staffingCost(cc.shiftPulse.staffing.lunch, cc.costs);
    const dinner = staffingCost(cc.shiftPulse.staffing.dinner, cc.costs);
    const line = report.lines.find((l) => l.lever === 'Labour');
    expect(line.saved).toBe(lunch.saved + dinner.saved);
    expect(line.saved).toBe(cc.decisions.staffing.lunch.saved + cc.decisions.staffing.dinner.saved);
    expect(line.services.map((p) => p.saved)).toEqual([lunch.saved, dinner.saved]);
    expect(line.services.map((p) => p.covercast)).toEqual([lunch.covercast, dinner.covercast]);
    // A week is the window's total over the calendar weeks it covers.
    const weeks = (daysBetween(cc.shiftPulse.scoredFrom, cc.covers.through) + 1) / 7;
    expect(report.window.weeks).toBeCloseTo(weeks, 6);
    expect(weeks).toBeGreaterThanOrEqual(SHADOW_WEEKS);
    expect(line.weekly).toBe(Math.round(line.saved / weeks));
    expect(line.weeklyLow).toBeLessThanOrEqual(line.weekly);
    expect(line.weeklyHigh).toBeGreaterThanOrEqual(line.weekly);
  });

  it('the low and high ends are the same function one sizing step either side', () => {
    const line = report.lines[0];
    for (const p of line.services) {
      const st = cc.shiftPulse.staffing[p.service];
      const i = st.curve.findIndex((c) => c.p === p.point);
      const beside = [st.curve[i - 1], st.curve[i + 1]].filter(Boolean).map((c) => staffingCost({ curve: [c], old: st.old }, cc.costs).saved);
      expect(p.savedLow).toBe(Math.min(p.saved, ...beside));
      expect(p.savedHigh).toBe(Math.max(p.saved, ...beside));
    }
  });

  it('every line is Simulated and says how it was worked out', () => {
    expect(SHADOW_CLAIM).toBe(staffingCost(cc.shiftPulse.staffing.dinner, cc.costs).claim);
    for (const l of report.lines) {
      expect(l.claim).toBe('Simulated');
      expect(l.basis.length).toBeGreaterThan(40);
      for (const p of l.services) expect(p.claim).toBe('Simulated');
    }
  });

  it('totals are the sum of the lines, and the month is the week times four', () => {
    const sum = (k) => report.lines.reduce((t, l) => t + l[k], 0);
    expect(report.total).toEqual({ weekly: sum('weekly'), weeklyLow: sum('weeklyLow'), weeklyHigh: sum('weeklyHigh') });
    expect(report.month).toEqual({ point: report.total.weekly * 4, low: report.total.weeklyLow * 4, high: report.total.weeklyHigh * 4 });
  });

  it('fabricates nothing for levers without a simulation: they are listed with what they need', () => {
    const others = CONSULTANTS.map((c) => c.lever).filter((l) => l !== 'Labour');
    expect(report.lines.map((l) => l.lever)).toEqual(['Labour']);
    expect(report.cannotSay.map((c) => c.lever).sort()).toEqual([...others].sort());
    for (const c of report.cannotSay) {
      expect(c.needs.length).toBeGreaterThan(20);
      expect(JSON.stringify(c)).not.toMatch(/\$\d/);
      expect(Object.keys(c).sort()).toEqual(['lever', 'needs', 'title']);
    }
  });

  it('with no cost for a short hour entered, labor is "cannot say yet", not a guess', () => {
    const bare = covercastRoom(d.room, { accuracy: false });
    const r = shadowReport(d, { forecast: bare });
    expect(r.enough).toBe(true);
    expect(r.lines).toEqual([]);
    expect(r.total).toBeNull();
    expect(r.month).toBeNull();
    expect(r.cannotSay[0]).toMatchObject({ lever: 'Labour' });
    expect(shadowFact(r).claim).toBeUndefined();
    expect(JSON.stringify(shadowFact(r))).not.toMatch(/\$\d/);
    // Costs handed in are used the same way as the room's own.
    expect(shadowReport(d, { forecast: bare, costs: cc.costs }).lines).toEqual(report.lines);
  });

  it('when the forecast sizing did not cost less, it says so and shows no saving', () => {
    const r = shadowReport(d, { forecast: cc, costs: { shortHour: 5000, idleHour: 0.01 } });
    const line = r.lines[0];
    if (line) expect(line.saved).toBeGreaterThan(0);
    else expect(r.cannotSay[0].needs).toMatch(/did not cost less/);
  });

  it('says why there is no figure, and asks for the cost only when the cost is what is missing', () => {
    const bare = covercastRoom(d.room, { accuracy: false });
    // No cost entered: that is the thing to ask for.
    const noCost = shadowReport(d, { forecast: bare });
    expect(shadowWhyNot(noCost)).toBe('no_costs');
    expect(shadowSay(noCost)).toMatch(/I need what an hour short of a server costs you/);
    expect(shadowFact(noCost).todo).toBe('Enter what an hour short of a server costs you.');
    // Both costs entered and the past days show no saving: never ask for the cost again.
    const sp = cc.shiftPulse;
    const lose = { ...cc, shiftPulse: { ...sp, staffing: Object.fromEntries(Object.entries(sp.staffing).map(([k, v]) => [k, { ...v, old: { ...v.old, shortHours: 0, spareServerHours: 0 } }])) } };
    const noSaving = shadowReport(d, { forecast: lose, costs: { shortHour: 40, idleHour: 18 } });
    expect(noSaving.total).toBeNull();
    expect(noSaving.cannotSay[0]).toMatchObject({ lever: 'Labour', why: 'no_saving' });
    expect(shadowWhyNot(noSaving)).toBe('no_saving');
    expect(shadowSay(noSaving)).toMatch(/did not cost less than your usual rule/);
    expect(`${shadowSay(noSaving)} ${shadowFact(noSaving).todo}`).not.toMatch(/I need|Enter what/);
    // No record of servers by hour at all: ask for that, not for a cost.
    const noStaff = shadowReport(d, { forecast: { ...cc, shiftPulse: { ...sp, staffing: {} } }, costs: { shortHour: 40, idleHour: 18 } });
    expect(shadowWhyNot(noStaff)).toBe('no_staffing');
    expect(shadowSay(noStaff)).toMatch(/covers and servers by hour/);
    expect(shadowFact(noStaff).todo).toBe('Add covers and servers by hour on Data.');
    for (const r of [noCost, noSaving, noStaff]) expect(JSON.stringify(shadowFact(r))).not.toMatch(/\$\d|—/);
    // With a figure, or with too little history, there is no "why not".
    expect(shadowWhyNot(report)).toBeNull();
    expect(shadowWhyNot(shadowReport(d, {}))).toBeNull();
  });
});

describe('too little history', () => {
  it('no hourly record at all: enough is false and there are no figures', () => {
    const r = shadowReport(d, { forecast: shortHistory(30) });
    expect(r).toMatchObject({ enough: false, lines: [], total: null, month: null, cannotSay: [], claim: 'Simulated' });
    expect(r.need).toMatch(new RegExp(`about ${SHADOW_MIN_DAYS / 7} weeks`));
    expect(JSON.stringify(r)).not.toMatch(/\$\d/);
    expect(shadowSay(r)).toBe(r.need);
    expect(shadowFact(r).claim).toBeUndefined();
  });

  it('a backtest that covers less than the shadow month is not shown as a month', () => {
    const f = shortHistory(56);
    expect(f.shiftPulse).not.toBeNull();
    const r = shadowReport(d, { forecast: f });
    expect(r.enough).toBe(false);
    expect(r.lines).toEqual([]);
    expect(r.need).toMatch(/weeks can be scored so far/);
    // The stated minimum is what the backtest really needs for a month.
    expect(shadowReport(d, { forecast: shortHistory(SHADOW_MIN_DAYS) }).enough).toBe(true);
    expect(shadowReport(d, { forecast: shortHistory(SHADOW_MIN_DAYS - 7) }).enough).toBe(false);
  });

  it('no forecast at all', () => {
    expect(shadowReport(d, {})).toMatchObject({ enough: false, total: null });
    expect(shadowReport(d)).toMatchObject({ enough: false, total: null });
  });
});

describe('Sous', () => {
  it('the fact has a short say and a todo, and only figures the report holds', () => {
    const f = shadowFact(report);
    expect(f).toMatchObject({ id: 'shadow', topic: 'tests', label: 'What we would have saved', go: 'proof', claim: 'Simulated' });
    expect(f.say).toBe(shadowSay(report));
    expect(f.say.split('. ').length).toBeLessThanOrEqual(2);
    expect(f.todo.length).toBeGreaterThan(10);
    expect(f.text).toMatch(/simulated/i);
    expect(f.text).toMatch(/Nothing here is saved or billed until a test proves it\./);
    const t = report.total;
    for (const n of [t.weeklyLow, t.weeklyHigh].filter((x) => x > 0)) expect(f.say).toContain(`$${n.toLocaleString('en-US')}`);
    expect(`${f.text}${f.say}${f.todo}`).not.toMatch(/—|labour|modelled/i);
  });
});

describe('restaurants like yours', () => {
  const shared = shareable(decisionRecords(d, casebook(d, {})));
  const pool = (groups, per) => Array.from({ length: groups }, (_, g) => Array.from({ length: per }, (_, l) => ({ group: `g${g}`, location: `g${g}:${l}`, situation: situationOf(d), records: shared }))).flat();

  it('says nothing while the network is off', () => {
    const off = playbook(pool(2, 2), situationOf(d), { group: 'me' });
    expect(off.on).toBe(false);
    expect(shadowCompare(report, off)).toBeNull();
    expect(shadowCompare(report, null)).toBeNull();
  });

  it('when on, adds the playbook line per lever, never a price lever, never into the totals', () => {
    const book = playbook(pool(NETWORK.groups, Math.ceil(NETWORK.locations / NETWORK.groups)), situationOf(d), { group: 'me' });
    expect(book.on).toBe(true);
    const before = JSON.stringify(report);
    const cmp = shadowCompare(report, book);
    expect(JSON.stringify(report)).toBe(before);
    const expected = Object.keys(book.levers).filter((l) => !PRIVATE_LEVERS.includes(l));
    expect(expected.length).toBeGreaterThan(0);
    expect(cmp.lines.map((l) => l.lever).sort()).toEqual(expected.sort());
    for (const l of cmp.lines) {
      expect(l.text).toBe(playbookSay(book.levers[l.lever]));
      expect(PRIVATE_LEVERS).not.toContain(l.lever);
      expect(Object.keys(l).sort()).toEqual(['lever', 'text']);
    }
    expect(cmp.note).toMatch(/not your dollars/);
    expect(JSON.stringify(cmp)).not.toMatch(/\$\d/);
  });
});
