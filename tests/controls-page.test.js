// Giveaways (page id `controls`): its reader (lib/data/page/controls.js) on the sample, on a room's typed-in team,
// on its Toast export files and on a room with nothing yet. The page drawn in each state is in
// tests/controls-render.test.jsx.
import { describe, expect, it } from 'vitest';

import { applyInputs } from '../lib/data/apply.js';
import { deriveRoom } from '../lib/data/model.js';
import { controlsView, roomWeeks, talkingPoints, timesOver, toastWeeks } from '../lib/data/page/controls.js';
import { leverSummary } from '../lib/data/page/summary.js';
import { weeklySeries } from '../lib/data/readers.js';
import { buildSeed } from '../lib/data/seed.js';
import { DAYS, TEAM, ownRoom, toastSummary } from './helpers/own-rooms.js';

const sample = (id = 'oakland') => deriveRoom(applyInputs(buildSeed(), {}), id);
const POS_WORDS = /\bvoids?\b|\bcomps?\b|exceptions?\b|post-send/i;

describe('the reader', () => {
  it('on the sample: the call follows the first kind with someone over their limit, with their own figures', () => {
    const d = sample();
    const v = controlsView(d);
    expect(v.lead).toBe('postVoid');
    expect(v.call).toBe('rule');
    const T = d.staff.types.postVoid;
    expect(v.who).toBe(T.signals[0]);
    expect(v.times).toBe(Math.round(v.who.postVoidRate / T.base));
    expect(v.people).toHaveLength(d.staff.people.length);
    expect(v.top.length).toBeLessThanOrEqual(5);
    /* Sorted by how far each person is against their own limit, so the person over it comes first. */
    expect(v.top[0].name).toBe(v.who.name);
    expect(v.weeks.charted).toBe(true);
    expect(v.weeks.series).toEqual(d.hist.rows.slice(-13).map((r) => r.excPct));
  });

  it('the picture can show another kind while the call stays on the one that needs it', () => {
    const v = controlsView(sample(), 'disc');
    expect(v.kind).toBe('disc');
    expect(v.lead).toBe('postVoid');
    expect(v.call).toBe('rule');
  });

  it('what a reason rule could bring back is Estimated, a range, on this page and on Lever Check alike', () => {
    const d = sample();
    const c = d.candidates.find((x) => x.kind === 'voids');
    expect(c.claim).toBe('est');
    expect(c.lo).toBeLessThan(c.hi);
    const card = leverSummary(d).levers?.find?.((l) => l.id === 'controls') ?? null;
    if (card?.fix) expect(card.fix.claim).toBe('est');
  });

  it('on a room’s typed-in team: only those people, no sample name, no chart until two weeks hold both figures', () => {
    const d = ownRoom({ exceptions: TEAM, days: DAYS });
    const v = controlsView(d);
    expect(v.people.map((p) => p.name).sort()).toEqual(['Ana', 'Ben']);
    expect(v.counted).toBe(true);
    expect(v.weeks.typed).toBe(true);
    expect(v.weeks.charted).toBe(false);
    expect(v.weeks.lim.ucl).toBeNull();
    const names = new Set(sample().staff.people.map((p) => p.name));
    expect(v.people.some((p) => names.has(p.name))).toBe(false);
  });

  it('on Toast export files: the people and the weeks come from the files, each week dated like every other reader', () => {
    const d = ownRoom({ toast: [toastSummary()] });
    const v = controlsView(d);
    expect(v.people.length).toBeGreaterThan(0);
    const names = new Set(sample().staff.people.map((p) => p.name));
    expect(v.people.some((p) => names.has(p.name))).toBe(false);
    expect(v.weeks.fromToast).toBe(true);
    expect(v.weeks.charted).toBe(true);
    /* Each week's share is its own giveaways over its own sales. */
    const vw = d.room.levers.voidWeeks;
    const wk = Math.max(...vw.map((r) => r.week));
    const last = vw.filter((r) => r.week === wk);
    expect(v.weeks.last).toBeCloseTo((last.reduce((t, r) => t + r.exceptions, 0) / last.reduce((t, r) => t + r.sales, 0)) * 100, 9);
    /* The dates match the weekly series the tests read (readers.js), week for week. */
    const fmt = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    expect(v.weeks.labels).toEqual(weeklySeries(d.room, 'exceptionDollars').map((p) => fmt(p.weekEnd)));
  });

  it('a week missing in the middle keeps the other weeks’ dates', () => {
    const d = ownRoom({ toast: [toastSummary()] });
    const room = { ...d.room, levers: { ...d.room.levers, voidWeeks: d.room.levers.voidWeeks.filter((r) => r.week !== 5) } };
    const all = toastWeeks(d.room);
    const gap = toastWeeks(room);
    expect(gap.labels).toHaveLength(all.labels.length - 1);
    expect(gap.labels).toEqual(all.labels.filter((_, i) => i !== all.labels.length - 1 - (11 - 5)));
  });

  it('on a small team, one person far out is past their limit: their own figures never widen it', () => {
    /* Five people; Priya cancels cooked orders at about 10 times everyone else's rate. Held against a rate that
       included her own, her limit came out at 2.6% and she read as inside it. */
    const team = [
      { employee: 'Lena', role: 'Server', sales: 14200, post_send_voids: 40, comps: 120, discounts: 90, hours: 32, rate: 18 },
      { employee: 'Marco', role: 'Server', sales: 12800, post_send_voids: 35, comps: 110, discounts: 80, hours: 30, rate: 18 },
      { employee: 'Priya', role: 'Server', sales: 11900, post_send_voids: 310, comps: 95, discounts: 70, hours: 28, rate: 18 },
      { employee: 'Dev', role: 'Bartender', sales: 9800, post_send_voids: 20, comps: 140, discounts: 60, hours: 26, rate: 19 },
      { employee: 'Rosa', role: 'Server', sales: 8700, post_send_voids: 25, comps: 70, discounts: 55, hours: 24, rate: 18 },
    ];
    const d = ownRoom({ exceptions: team });
    const v = controlsView(d);
    expect(v.call).toBe('rule');
    expect(v.who.name).toBe('Priya');
    expect(d.staff.types.postVoid.signals.map((p) => p.name)).toEqual(['Priya']);
    const others = team.filter((p) => p.employee !== 'Priya');
    const q = others.reduce((t, p) => t + p.post_send_voids, 0) / others.reduce((t, p) => t + p.sales, 0);
    expect(v.who.postVoidUcl).toBeCloseTo(q + 3 * Math.sqrt((q * (1 - q)) / Math.round(11900 / 64)), 12);
    /* Nobody else is flagged on anything. */
    expect(d.staff.signalCount).toBe(1);
  });

  it('on a room with nothing yet: nobody, nothing counted, no chart', () => {
    const v = controlsView(ownRoom({}));
    expect(v.people).toEqual([]);
    expect(v.counted).toBe(false);
    expect(v.call).toBe('clear');
    expect(v.weeks.charted).toBe(false);
  });

  it('never says "Infinity times": no base, no multiple', () => {
    expect(timesOver(0.02, 0)).toBeNull();
    expect(timesOver(NaN, 0.01)).toBeNull();
    expect(timesOver(0.011, 0.01)).toBe(1);
    expect(timesOver(0.06, 0.01)).toBe(6);
  });

  it('talking points use the person’s own figures and the plain words', () => {
    const d = sample();
    const T = d.staff.types.comps;
    const who = d.staff.people[0];
    const tp = talkingPoints(d.room, who, 'comps', T);
    expect(tp.subject).toContain(who.name);
    expect(tp.body).toContain('free food');
    expect(tp.body).toContain(`${(T.base * 100).toFixed(2)}%`);
    expect(tp.body).not.toMatch(POS_WORDS);
  });

  it('roomWeeks: one week is not a chart', () => {
    const d = sample();
    const w = roomWeeks({ ...d, room: { ...d.room, ownBase: true }, hist: { rows: [{ excPct: 3, label: 'a' }] } });
    expect(w.charted).toBe(false);
  });
});
