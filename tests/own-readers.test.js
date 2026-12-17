// Everything that reads a derived room outside the pages (Sous, the playbook,
// Mise, the casebook, the page models, the levers, the queue) on a room on
// its own data at every stage of being filled in. None may crash, produce a
// NaN, or put a broken figure in front of a person; and none may state
// something the room's own rows do not support.
import { describe, expect, it } from 'vitest';

import { casebook } from '../lib/ai/casebook.js';
import { sousLearned } from '../lib/ai/learn.js';
import { dataChecks, dayLoop, openingChecks, serviceChecks } from '../lib/ai/loop.js';
import { mise } from '../lib/ai/mise.js';
import { agentRecord, sousBoard, sousMoves } from '../lib/ai/moves.js';
import { lineCheckFacts } from '../lib/ai/playbook.js';
import { roomMoves } from '../lib/ai/room-moves.js';
import { sousBrief, sousFacts, sousLinks, sousNoticed, sousToday } from '../lib/ai/sous.js';
import { understand } from '../lib/ai/understanding.js';
import { coverageOf } from '../lib/data/coverage.js';
import { leverReport } from '../lib/data/levers.js';
import { attention, stakes } from '../lib/data/page/inputs.js';
import { kitchenPage } from '../lib/data/page/kitchen.js';
import { buildAgenda } from '../lib/data/page/meeting.js';
import { balance, learn, trackRecord } from '../lib/data/page/menu-lab.js';
import { menuChanges, menuView } from '../lib/data/page/menu.js';
import { locationReport } from '../lib/data/page/scoreboard.js';
import { servicePlan } from '../lib/data/page/service.js';
import { staffPage } from '../lib/data/page/staff.js';
import { staffingCards } from '../lib/data/page/staffing.js';
import { bankedByLever, leverSummary, outcomeOf, vitalsOf } from '../lib/data/page/summary.js';
import { todayCards } from '../lib/data/page/today.js';
import { awaitingData, weekView } from '../lib/data/page/week.js';
import { buildOwnQueue } from '../lib/data/queue.js';
import { dataEnd, weeklySeries } from '../lib/data/readers.js';
import { roomReason } from '../lib/data/touches.js';
import { weekBrief } from '../lib/data/weekbrief.js';
import { brokenText, DAYS, INVOICES, MENU, notFinite, OWN_SETS, ownDataset, ownRoom, toastSummary } from './helpers/own-rooms.js';

const today = '2026-11-30';
const SETS = { ...OWN_SETS, 'Toast exports': { toast: [toastSummary()] } };

/** Every reader, called the way a real group's server calls it (its own test windows: none yet). */
const readers = (ds, d) => {
  const room = d.room;
  const book = () => casebook(d, { windows: [] });
  return {
    sousFacts: () => sousFacts(d), sousNoticed: () => sousNoticed(d), sousToday: () => sousToday(d), sousLinks: () => sousLinks(d), sousBrief: () => sousBrief(d),
    sousMoves: () => sousMoves(d), agentRecord: () => agentRecord(d), sousBoard: () => sousBoard(d, { moves: sousMoves(d) }),
    dayLoop: () => dayLoop(d), openingChecks: () => openingChecks(d), serviceChecks: () => serviceChecks(d), dataChecks: () => dataChecks(d),
    lineCheckFacts: () => lineCheckFacts(d), understand: () => understand(d), casebook: book,
    mise: () => mise(d, { book: book(), moves: roomMoves(d) }), sousLearned: () => sousLearned(d), roomMoves: () => roomMoves(d),
    leverSummary: () => leverSummary(d, { windows: [] }), vitalsOf: () => vitalsOf(d, { real: true }), outcomeOf: () => outcomeOf(d, { windows: [] }), bankedByLever: () => bankedByLever(d, []),
    weekView: () => weekView(d, { hours: 2, windows: [] }), todayCards: () => todayCards(d, { today }),
    menuView: () => menuView(d), menuChanges: () => menuChanges(d), menuLearn: () => learn(d), trackRecord: () => trackRecord(d), balance: () => balance(d),
    buildAgenda: () => buildAgenda(d), attention: () => attention(d, room), stakes: () => stakes(d, room),
    kitchenPage: () => kitchenPage(room), staffPage: () => staffPage(ds, 'oakland'), locationReport: () => locationReport(room),
    servicePlan: () => servicePlan(room, 'Fri'), staffingCards: () => staffingCards(room, { today, nowMin: 600 }),
    coverageOf: () => coverageOf(d), leverReport: () => leverReport(room, d), buildOwnQueue: () => buildOwnQueue(d, { today, dataEnd: today }),
    dataEnd: () => dataEnd(room), weeklySeries: () => weeklySeries(room, 'net'), roomReason: () => roomReason(d),
  };
};

describe('every reader of a room on its own data', () => {
  for (const [name, kinds] of Object.entries(SETS)) {
    it(`${name}: nothing crashes, nothing is NaN, no broken figure reaches a person`, () => {
      const ds = ownDataset(kinds);
      const d = ownRoom(kinds);
      const problems = [];
      for (const [fn, run] of Object.entries(readers(ds, d))) {
        let out;
        try { out = run(); } catch (e) { problems.push(`${fn}: threw ${e.message}`); continue; }
        for (const p of notFinite(out)) problems.push(`${fn}: not a number at ${p}`);
        for (const t of brokenText(out)) problems.push(`${fn}: ${t}`);
      }
      expect(problems).toEqual([]);
    });
  }
});

const facts = (kinds) => sousFacts(ownRoom(kinds));
const text = (kinds) => facts(kinds).map((f) => f.text).join('\n');

describe('what Sous says about a room on its own data', () => {
  it('with nothing entered: no week, no "normal range", no "up to date", and every check needs data', () => {
    const t = text({});
    expect(t).not.toMatch(/net sales|inside their normal range|up to date|Nobody|Everything counted|kept \$|held up|verified across/);
    expect(t).toMatch(/not connected yet/);
    const checks = lineCheckFacts(ownRoom({}));
    expect(checks.filter((c) => /over-use|patterns/.test(c.id)).every((c) => /Not checked yet/.test(c.text))).toBe(true);
    expect(sousMoves(ownRoom({}))).toEqual([]);
  });

  it('with days only: sales and guests, and it says what is missing instead of what was kept', () => {
    const t = text({ days: DAYS });
    expect(t).toMatch(/took \$8,400 in net sales last week from 350 covers/);
    expect(t).toMatch(/not known yet: it needs recipe costs/);
    expect(t).not.toMatch(/kept \$/);
    expect(t).not.toMatch(/inside their normal range/);
  });

  it('two weeks on file: compares with the week before, never with "the four weeks before"', () => {
    const t = text({ days: DAYS, recipes: MENU });
    expect(t).toMatch(/more kept than the week before\./);
    expect(t).not.toMatch(/four weeks before|weeks before/);
  });

  it('a missing week: the comparison names the week it used', () => {
    const d = ownRoom(OWN_SETS['three weeks with one missing, and menu']);
    const wb = weekBrief(d.hist.rows);
    expect(wb.prev).toEqual({ label: 'Nov 2', adjacent: false });
    expect(sousFacts(d).map((f) => f.text).join('\n')).toMatch(/than the week of Nov 2\b/);
  });

  it('channels with no costs entered: sales and share, and no "leaves about $0"', () => {
    const t = text(OWN_SETS.everything);
    expect(t).toMatch(/Delivery was \$1,400 last week, 16\.7% of sales/);
    expect(t).toMatch(/not known yet: it needs each channel/);
    expect(t).not.toMatch(/leaves about/);
  });

  it('one invoice is a price, not a change: no "no supplier raised a price" until an item is invoiced twice', () => {
    expect(text({ invoices: INVOICES })).not.toMatch(/No supplier raised/);
    const twice = [...INVOICES, { ...INVOICES[0], unit_price: 6.6 }];
    const d = ownRoom({ invoices: twice });
    expect(d.room.invoices[0]).toMatchObject({ p0: 5.5, p1: 6.6, lines: 2 });
    expect(sousFacts(d).map((f) => f.text).join('\n')).toMatch(/went up 10% or more: ground beef/);
  });

  it('a price idea on a dish with no price history says so', () => {
    const t = text(OWN_SETS.everything);
    expect(t).toMatch(/no price history here yet/);
    expect(t).not.toMatch(/demand has barely moved/);
  });
});

describe('levers on a room on its own data', () => {
  const by = (kinds) => Object.fromEntries(leverSummary(ownRoom(kinds), { windows: [] }).levers.map((l) => [l.id, l]));

  it('waits only while the room is empty', () => {
    expect(awaitingData(ownRoom({}).room)).toBe(true);
    expect(awaitingData(ownRoom({ days: DAYS }).room)).toBe(false);
    expect(leverSummary(ownRoom({}), { windows: [] })).toMatchObject({ waiting: true, top: null });
  });

  it('a lever shows a figure only from the rows entered for it; the rest say what to add', () => {
    const l = by({ days: DAYS });
    expect(l.sales).toMatchObject({ status: 'good', missing: [] });
    expect(l.sales.big.value).toBe('$8,400');
    for (const id of ['menu', 'purchasing', 'inventory', 'bar', 'kitchen', 'throughput', 'controls', 'channels']) {
      expect(l[id], id).toMatchObject({ status: 'nodata', big: null, fix: null });
      expect(l[id].missing.length, id).toBe(1);
      expect(l[id].next.label, id).toMatch(/^Add /);
    }
    expect(by({ invoices: INVOICES }).purchasing.missing).toEqual(['a later invoice for the same items']);
    /* Sales channels names each step still open (channelsNeeds): the fee rates that were not entered, then packaging. */
    expect(by(OWN_SETS.everything).channels.missing).toEqual(['the fee rate for Dine-in and DoorDash', 'one packaging price or packing spec']);
  });

  it('the test levers leave out any lever the room has no data for: nothing is graded from nothing', () => {
    expect(leverReport(ownRoom({}).room)).toEqual([]);
    expect(leverReport(ownRoom(OWN_SETS.everything).room)).toEqual([]);
    const toast = leverReport(ownRoom({ toast: [toastSummary()] }).room).map((l) => l.key);
    // Toast gives hours, overtime and voids; plate costs are not entered, so nothing that needs a margin is read.
    expect(toast).not.toContain('menu_margin');
    expect(toast).not.toContain('mix');
    expect(toast).not.toContain('turns');
  });
});
