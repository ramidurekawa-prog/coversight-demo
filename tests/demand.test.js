import { describe, expect, it } from 'vitest';
import { SEED } from '../lib/data/seed.js';
import { deriveRoom } from '../lib/data/model.js';
import { demandChecks, demandMap, fillMove, FILL_SHARE, shiftMove } from '../lib/data/demand.js';
import { dealPicks } from '../lib/data/page/menu-deals.js';
import { learn } from '../lib/data/page/menu-lab.js';
import { lineCheck } from '../lib/ai/playbook.js';
import { testDesignFor } from '../lib/ai/test-plan.js';

const ROOMS = Object.keys(SEED.rooms);
const D = Object.fromEntries(ROOMS.map((id) => [id, deriveRoom(SEED, id)]));

describe('the demand layer', () => {
  it('marks every open service hour rush, steady or lull from the room’s own seatings', () => {
    for (const id of ROOMS) {
      const m = demandMap(D[id]);
      expect(m.ready).toBe(true);
      expect(m.rush + m.steady + m.lull).toBe(m.cells.length);
      for (const c of m.cells) expect(['rush', 'steady', 'lull']).toContain(c.state);
    }
  });

  it('pins the sample’s moves', () => {
    const oak = fillMove(demandMap(D.oakland), D.oakland);
    // Moved deliberately (2026-12-10): a lull must now show on every week of the window (LULL_EVERY_WEEK).
    expect(oak.title).toBe('Fill Monday 11 am to 3 pm with about 27 more guests');
    expect(oak.value).toBe('$330'); // Moved deliberately (teardown P2-14): $473 before the offer’s free plates, $330 after, the model Deals uses.
    expect(Math.round(oak.gross - oak.cost)).toBe(Math.round(oak.worth));
    expect(shiftMove(demandMap(D.oakland), D.oakland).title).toBe('Move about 24 guests from Friday 7 to 8 pm to 5 to 6 pm');
    const brk = shiftMove(demandMap(D.berkeley), D.berkeley);
    expect(brk.title).toBe('Move about 57 guests from Friday 7 to 9 pm to 9 to 10 pm');
  });

  it('calls a lull only where every week of the window was low, not just the average', () => {
    for (const id of ROOMS) {
      const m = demandMap(D[id]);
      for (const c of m.cells.filter((x) => x.state === 'lull')) {
        const h = D[id].tables.usual[c.dow].find((x) => x.hour === c.hour);
        expect(h.weekly.length).toBeGreaterThanOrEqual(3);
        expect(h.weekly.every((x) => x < 0.8 * c.usual)).toBe(true);
      }
    }
  });

  it('never aims an offer at a rush hour, and never past the room’s usual', () => {
    for (const id of ROOMS) {
      const m = demandMap(D[id]);
      const f = fillMove(m, D[id]);
      if (!f) continue;
      const hours = m.cells.filter((c) => c.dow === f.dow && c.hour >= f.from && c.hour <= f.to);
      expect(hours.every((c) => c.state === 'lull')).toBe(true);
      for (const r of f.rows.filter((x) => x.call != null)) expect(r.call).toBeLessThanOrEqual(r.target);
      expect(f.guests).toBeLessThanOrEqual(Math.ceil((f.usual - f.now) * FILL_SHARE));
    }
  });

  it('never makes a dish whose supplier price is rising the offer or the perk', () => {
    for (const id of ROOMS) {
      const avoid = new Set(dealPicks(D[id], learn(D[id])).avoid.map((a) => a.key));
      const m = demandMap(D[id]);
      const f = fillMove(m, D[id]);
      const s = shiftMove(m, D[id]);
      if (f?.offer) expect(avoid.has(f.offer.dish)).toBe(false);
      if (s?.perk) expect(avoid.has(s.perk.key)).toBe(false);
    }
  });

  it('a shift moves guests, never adds them: the call sums to the same guests', () => {
    const s = shiftMove(demandMap(D.berkeley), D.berkeley);
    const before = s.rows.reduce((a, r) => a + r.now, 0);
    const after = s.rows.reduce((a, r) => a + (r.call ?? r.now), 0);
    expect(Math.abs(after - before)).toBeLessThan(1e-6);
    // Nothing moved into an hour pushes it past the room's best flowing pace.
    for (const r of s.rows.filter((x) => x.call != null && x.call > x.now)) expect(r.call).toBeLessThanOrEqual(r.target + 1e-9);
  });

  it('reaches the Tables specialist, with a say and a to-do, and its test compares matched weeks', () => {
    const book = lineCheck('throughput', D.oakland);
    const fill = book.checks.find((c) => c.id === 'throughput:demand:fill');
    expect(fill.status).toBe('found');
    expect(fill.say).toMatch(/Monday 11 am to 3 pm/);
    expect(fill.claim).toBe('est');
    const design = testDesignFor({ id: `do:check:${fill.id}`, checkId: fill.id, topic: 'seats', title: fill.do }, D.oakland, { today: '2026-12-07' });
    expect(design.design).toBe('matched');
  });

  it('says what it needs when a room has no seatings', () => {
    const c = demandChecks({ tables: { ready: false } });
    expect(c[0].status).toBe('needs');
  });
});
