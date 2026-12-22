/* Running the day: what is on the shelf now, the prep list, next week's built
 * schedule and the P&L so far (Ramidu, 2026-12-18). Each reader is pure, so
 * the sample is checked end to end here and the pages only draw them. */
import { describe, expect, it } from 'vitest';

import { SEED } from '../lib/data/seed.js';
import { deriveRoom } from '../lib/data/model.js';
import { covercastRoom } from '../lib/data/forecast/index.js';
import { shiftPulseDay } from '../lib/data/forecast/shift-pulse.js';
import { addsToStock, COUNT_DAYS, REORDER_DAYS, STALE_DAYS, cycleOf, lastWeekEnd, orderDraft, stockNow } from '../lib/data/stock-now.js';
import { prepCsv, prepList } from '../lib/data/page/prep.js';
import { MAX_SHIFT, MIN_SHIFT, buildRoster, rosterCsv, stackShifts } from '../lib/data/page/roster.js';
import { elapsedOf, pnlNow, weekStart } from '../lib/data/pnl-now.js';

const d = deriveRoom(SEED, 'oakland');
const cc = covercastRoom(d.room, { accuracy: false });
const TODAY = SEED.now.iso;

describe('what is on the shelf now', () => {
  it('works the last count forward: counted, plus what arrived since, less the use since, never below zero', () => {
    const st = d.stock;
    expect(st.ready).toBe(true);
    expect(st.countDate).toBe(lastWeekEnd(TODAY));
    for (const r of st.rows) {
      const u = d.usage.rows.find((x) => x.item === r.item);
      const daily = u.actual / COUNT_DAYS;
      expect(r.onHand).toBeGreaterThanOrEqual(0);
      expect(r.onHand).toBeCloseTo(Math.max(0, u.close - daily * st.since), 0);
      if (r.state === 'low' || r.state === 'out') expect(r.daysLeft).toBeLessThan(REORDER_DAYS);
      if (r.state === 'ok') expect(r.order).toBeNull();
    }
    // The low ones come first.
    const firstOk = st.rows.findIndex((r) => r.state === 'ok');
    expect(st.rows.slice(0, firstOk).every((r) => r.state !== 'ok')).toBe(true);
  });

  it('measures the gap between deliveries from the room’s own deliveries, and says when it assumed a week', () => {
    expect(cycleOf(d.room.deliveries, 'Heavy cream')).toBe(7);
    expect(cycleOf(d.room.deliveries, 'Salmon fillet')).toBeNull();
    expect(d.stock.rows.find((r) => r.item === 'Salmon fillet').cycleFrom).toBe('assumed');
  });

  it('orders a bar item counted in ounces by the case it is bought in', () => {
    const red = d.stock.rows.find((r) => r.label === 'House red');
    if (red.order) expect(red.order.unit).toBe('case');
  });

  it('stops at a count too old to work forward from, and asks for a new one', () => {
    const later = stockNow({ ...d, inputs: { ...d.inputs, counts: { date: '2026-10-01', n: 3 } } }, { today: TODAY });
    expect(later.ready).toBe(false);
    expect(later.needs).toMatch(/count/i);
    expect(later.rows.every((r) => r.onHand == null)).toBe(true);
    expect(STALE_DAYS).toBe(14);
  });

  it('drafts one order per supplier, and leaves out what a person marked ordered', () => {
    const drafts = orderDraft(d.stock, { room: 'Oakland' });
    expect(drafts.length).toBeGreaterThan(0);
    expect(new Set(drafts.map((x) => x.vendor)).size).toBe(drafts.length);
    const first = drafts[0].items[0].item;
    const after = orderDraft(d.stock, { room: 'Oakland', marked: { [first]: { state: 'ordered' } } });
    expect(after.flatMap((x) => x.items).some((x) => x.item === first)).toBe(false);
  });

  it('a saved invoice puts what it bought on the shelf, once, and only in the unit the count uses', () => {
    const fish = d.stock.rows.find((r) => r.item === 'Salmon fillet');
    const bill = (x) => ({ item: fish.item, vendor: 'Test Fish', invoice: 'T-1', unit: fish.unit, unit_price: 10, qty: 5, date: TODAY, ...x });
    const shelf = (bills, deliveries = d.room.deliveries) => stockNow({ ...d, room: { ...d.room, bills, deliveries } }, { today: TODAY }).rows.find((r) => r.item === fish.item);
    const arrived = shelf([]).arrived;
    expect(shelf([bill()]).arrived).toBeCloseTo(arrived + 5, 5);
    // Before the count: already in it. After today: not here yet.
    expect(shelf([bill({ date: d.stock.countDate })]).arrived).toBe(arrived);
    // Bought by the case, counted by the pound: said, never guessed.
    const odd = shelf([bill({ unit: 'case' })]);
    expect([odd.arrived, odd.otherUnit]).toEqual([arrived, 'case']);
    // Checked at the door as well: one delivery, at the amount that was checked.
    const door = { item: fish.item, vendor: 'Test Fish', invoice: 'T-1', unit: fish.unit, date: TODAY, billed: 5, received: 4, price: 10 };
    expect(shelf([bill()], [...d.room.deliveries, door]).arrived).toBeCloseTo(arrived + 4, 5);
    expect(shelf([bill()], [...d.room.deliveries, { ...door, invoice: '' }]).arrived).toBeCloseTo(arrived + 4, 5);
    const draft = (date, unit = fish.unit) => ({ date, lines: [{ item: fish.item, unit }, { item: 'Paper towels', unit: 'case' }] });
    expect([addsToStock(d.stock, draft(TODAY)), addsToStock(d.stock, draft(TODAY, 'case')), addsToStock(d.stock, draft(d.stock.countDate))]).toEqual([1, 0, 0]);
  });

  it('a room with no counts needs one', () => {
    const blank = stockNow({ ...d, usage: { rows: [] }, room: { ...d.room, counts: [] } }, { today: TODAY });
    expect(blank.ready).toBe(false);
    expect(blank.needs).toBe('An inventory count');
  });
});

describe('the prep list', () => {
  it('shapes Covercast’s sized prep for the day asked, never re-forecasting', () => {
    const list = prepList(d, { cc, iso: TODAY });
    const day = cc.prepDays.find((x) => x.iso === TODAY);
    expect(list.ready).toBe(true);
    expect(list.iso).toBe(TODAY);
    expect(list.rows.map((r) => [r.item, r.prep])).toEqual(day.rows.map((r) => [r.item, r.prep]));
    expect(list.rows.every((r) => r.prep >= r.forecast)).toBe(true);
    // The first forecast day is the same prep Covercast always had.
    expect(cc.prepDays[0].rows).toEqual(cc.prep);
  });

  it('holds each dish’s ingredients against what is on the shelf, and ticks dishes off', () => {
    const list = prepList(d, { cc, iso: TODAY, done: { 'Grilled Salmon': { at: 'x' } } });
    for (const p of list.short) expect(p.need).toBeGreaterThan(p.onHand);
    for (const r of list.rows) if (r.short.length) expect(r.short.every((x) => list.short.some((p) => p.sku === x))).toBe(true);
    expect(list.rows.find((r) => r.item === 'Grilled Salmon').done).toBeTruthy();
    expect(list.left).toBe(list.rows.length - 1);
  });

  it('says what it needs when there is no forecast or no dish sales', () => {
    expect(prepList(d, { cc: null }).needs).toBe('A guest forecast');
    expect(prepList(d, { cc: { prepDays: [], prep: [] } }).ready).toBe(false);
  });

  it('a printed sheet escapes a cell that starts like a formula', () => {
    const csv = prepCsv({ iso: TODAY, rows: [{ item: '=HYPERLINK("x")', prep: 3, forecast: 2, pulls: [], done: null }] });
    expect(csv).not.toMatch(/\n[^\n]*,=HYPERLINK/);
  });
});

describe('next week’s schedule', () => {
  const nextMon = '2026-11-02';
  const days = cc.covers.days.filter((x) => x.iso >= nextMon).slice(0, 7).map((x) => {
    const sp = shiftPulseDay(cc, x.iso);
    return { iso: x.iso, weekday: x.weekday, hours: [...(sp?.lunch?.hours || []), ...(sp?.dinner?.hours || [])].map((h) => ({ hour: h.hour, need: h.serversPlan })) };
  });

  it('stacks the need into shifts no shorter than the minimum and no longer than the maximum', () => {
    const sh = stackShifts([{ hour: 17, need: 1 }, { hour: 18, need: 3 }, { hour: 19, need: 3 }, { hour: 20, need: 1 }, { hour: 21, need: 1 }]);
    expect(sh.every((x) => x.end - x.start >= MIN_SHIFT || x.end === 22)).toBe(true);
    expect(sh.every((x) => x.end - x.start <= MAX_SHIFT)).toBe(true);
    // Every hour has at least as many shifts on as it needs.
    for (const h of [17, 18, 19, 20, 21]) expect(sh.filter((x) => x.start <= h && x.end > h).length).toBeGreaterThanOrEqual(h === 18 || h === 19 ? 3 : 1);
  });

  it('fills every hour it can from the team, never two shifts at once, and says what it couldn’t fill', () => {
    const r = buildRoster({ days, room: d.room });
    expect(r.ready).toBe(true);
    expect(r.days).toHaveLength(7);
    expect(r.warnings.some((w) => w.kind === 'double')).toBe(false);
    const open = r.shifts.filter((s) => !s.name).length;
    expect(r.unfilled).toBe(open);
    // Short hours only where a shift was left open.
    for (const day of r.days) if (day.short) expect(r.shifts.some((s) => s.date === day.iso && !s.name)).toBe(true);
    // Deterministic: the same inputs give the same schedule.
    expect(buildRoster({ days, room: d.room }).shifts).toEqual(r.shifts);
    // Nobody is put past the weekly overtime line by the builder itself.
    expect(r.warnings.filter((w) => w.kind === 'overtime' && !w.date)).toHaveLength(0);
  });

  it('a person’s change wins, and its warnings are worked out after it', () => {
    const r = buildRoster({ days, room: d.room });
    const a = r.shifts.find((s) => s.name && s.date === nextMon);
    const b = r.shifts.find((s) => s.name && s.name !== a.name && s.date === nextMon && s.start < a.end && a.start < s.end);
    const edited = buildRoster({ days, room: d.room, edits: { [b.id]: { name: a.name } } });
    expect(edited.shifts.find((s) => s.id === b.id).name).toBe(a.name);
    expect(edited.warnings.some((w) => w.kind === 'double' && w.name === a.name)).toBe(true);
    const cleared = buildRoster({ days, room: d.room, edits: { [a.id]: { name: null } } });
    expect(cleared.shifts.find((s) => s.id === a.id).name).toBeNull();
    // A name that isn't on the team is ignored.
    expect(buildRoster({ days, room: d.room, edits: { [a.id]: { name: 'Nobody Here' } } }).shifts.find((s) => s.id === a.id).name).toBe(a.name);
  });

  it('takes other hours, a note, a removed shift and a shift added by hand, and refuses hours that make no sense', () => {
    const r = buildRoster({ days, room: d.room });
    const a = r.shifts.find((s) => s.name && s.date === nextMon);
    const name = a.name;
    const edits = {
      [a.id]: { start: 16 * 60, end: 22 * 60 + 30, note: 'Patio section' },
      [`${nextMon}:added:1`]: { start: 11 * 60, end: 15 * 60, role: 'Server', name },
    };
    const e = buildRoster({ days, room: d.room, edits });
    const moved = e.shifts.find((s) => s.id === a.id);
    expect([moved.start, moved.end, moved.hours, moved.note]).toEqual([960, 1350, 6.5, 'Patio section']);
    const added = e.shifts.find((s) => s.id === `${nextMon}:added:1`);
    expect(added).toMatchObject({ date: nextMon, role: 'Server', name, hours: 4, src: 'added' });
    expect(e.people.find((p) => p.name === name).planned).toBeGreaterThan(r.people.find((p) => p.name === name).planned);
    expect(rosterCsv(e)).toMatch(/Patio section/);
    // Removed is gone; its hours leave the total.
    const gone = buildRoster({ days, room: d.room, edits: { [a.id]: { removed: true } } });
    expect(gone.shifts.some((s) => s.id === a.id)).toBe(false);
    expect(gone.hours).toBeCloseTo(r.hours - a.hours, 5);
    // Hours that end before they start, off the quarter hour, or an added shift on a day outside the week are ignored.
    const bad = buildRoster({ days, room: d.room, edits: { [a.id]: { start: 20 * 60, end: 19 * 60 }, [`2030-01-01:added:1`]: { start: 600, end: 900 } } });
    expect(bad.shifts.find((s) => s.id === a.id).start).toBe(a.start);
    expect(bad.shifts.some((s) => s.date === '2030-01-01')).toBe(false);
    expect(buildRoster({ days, room: d.room, edits: { [a.id]: { start: 17 * 60 + 7, end: 22 * 60 } } }).shifts.find((s) => s.id === a.id).start).toBe(a.start);
  });

  it('prices the change against the schedule the room runs now as an estimate, and states its pay rules', () => {
    const r = buildRoster({ days, room: d.room });
    expect(r.change.claim).toBe('est');
    expect(r.law.where).toBe('California');
    expect(rosterCsv(r).split('\n')[0]).toBe('Location,Date,Start,End,Role,Employee,Hours,Notes');
  });

  it('needs a forecast and a team with pay rates', () => {
    expect(buildRoster({ days: [], room: d.room }).needs).toMatch(/forecast/i);
    expect(buildRoster({ days, room: { ...d.room, staff: [] } }).needs).toMatch(/team/i);
  });
});

describe('the P&L so far', () => {
  const nowMin = 19 * 60 + 15;
  const p = pnlNow(d, { today: TODAY, nowMin, cc, pace: null });

  it('adds up: kept is sales less food less labor, so far and for the whole day', () => {
    expect(p.ready).toBe(true);
    for (const x of [p.now, p.call, p.week]) expect(Math.abs(x.net - x.food - x.labour - x.kept)).toBeLessThanOrEqual(2);
    expect(p.now.net).toBeLessThan(p.call.net);
    expect(p.now.food / p.now.net).toBeCloseTo(d.week.foodRate, 2);
  });

  it('sales so far follow Covercast’s hours up to now, and tonight’s pace moves only the evening', () => {
    const call = cc.sales.days.find((x) => x.iso === TODAY);
    expect(elapsedOf(call.hours, 0).sales).toBe(0);
    expect(elapsedOf(call.hours, 24 * 60).sales).toBe(1);
    const slow = pnlNow(d, { today: TODAY, nowMin, cc, pace: -10 });
    expect(slow.now.net).toBeLessThan(p.now.net);
    const morning = pnlNow(d, { today: TODAY, nowMin: 13 * 60, cc, pace: -10 });
    expect(morning.now.net).toBe(pnlNow(d, { today: TODAY, nowMin: 13 * 60, cc, pace: null }).now.net);
  });

  it('the target is what the room kept over its last four weeks', () => {
    const rows = d.hist.rows.slice(-4);
    expect(p.target.keptShare).toBeCloseTo(rows.reduce((t, r) => t + r.earned / r.net, 0) / 4, 6);
  });

  it('the week so far starts on Monday, and a day not yet in the data is Coversight’s call', () => {
    expect(p.week.start).toBe(weekStart(TODAY));
    expect(p.week.days.every((x) => x.from === 'call')).toBe(true);
  });

  it('a missing leg is never a zero: food cost unknown leaves kept unknown', () => {
    const noFood = pnlNow({ ...d, week: { ...d.week, foodRate: null } }, { today: TODAY, nowMin, cc });
    expect(noFood.ready).toBe(false);
    expect(noFood.now.kept).toBeNull();
    expect(noFood.needs).toContain('Recipe costs');
    expect(pnlNow(d, { today: TODAY, nowMin, cc: null }).needs).toContain('A sales forecast for today');
  });
});
