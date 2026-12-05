import { describe, expect, it } from 'vitest';

import { BREACH_DAYS } from '../lib/ai/casebook.js';
import { EXPLORE_MAX, EXPLORE_MIN_ANSWERED, EXPLORE_RATE, EXPLORE_SAY, EXPLORE_VERSION, addExplore, exploreDay, exploreFact, exploreOffer, exploreStats, insideFences, offerShown } from '../lib/ai/explore.js';
import { ROOM_MIN } from '../lib/ai/network-ranker.js';
import { roomMoves } from '../lib/ai/room-moves.js';
import { numbersOk } from '../lib/ai/sous.js';
import { deriveRoom } from '../lib/data/model.js';
import { SEED } from '../lib/data/seed.js';

/* Try the second-best carefully (item 10): on a few days, next to the lead,
 * Sous offers a close, safe alternative. It never reorders, never acts, never
 * touches anything urgent or a price. */
const NOW = Date.parse('2026-10-28T03:00:00Z');
const dayN = (i, from = '2026-01-01') => new Date(Date.parse(`${from}T12:00:00Z`) + i * 864e5).toISOString().slice(0, 10);
const ROOM = 'room-x';
const days = (room, n = 400) => Array.from({ length: n }, (_, i) => dayN(i)).filter((d) => exploreDay(room, d));
const ON = days(ROOM)[3];
const OFF = Array.from({ length: 40 }, (_, i) => dayN(i)).find((d) => !exploreDay(ROOM, d));

const lead = { id: 'do:check:labour:trim', topic: 'labor', title: 'Trim Tuesday lunch by one server', source: 'check', act: { kind: 'check', page: 'labour', id: 'labour:trim' } };
const alt = { id: 'do:plan:close', topic: 'labor', title: 'Move the Wednesday close back an hour', source: 'plan', act: { kind: 'go', page: 'finding' } };
const other = { id: 'do:check:kitchen:grill', topic: 'kitchen', title: 'Take load off grill at the peak', source: 'check', act: { kind: 'check', page: 'kitchen' } };
const ctx = { roomId: ROOM, day: ON, answered: 20 };
const ids = (ms) => JSON.stringify(ms.map((m) => m.id));

describe('which days', () => {
  it('is deterministic for the same room and day', () => {
    expect(exploreDay(ROOM, ON)).toBe(true);
    expect(exploreDay(ROOM, OFF)).toBe(false);
    const ms = [lead, alt, other];
    expect(exploreOffer(ms, ctx)).toEqual(exploreOffer(ms, ctx));
    expect(EXPLORE_VERSION).toBe('explore-1');
  });

  it('offers on about EXPLORE_RATE of days, in every room (measured over 1,000 days)', () => {
    const rooms = ['oakland', 'berkeley', 'walnut', 'room-a', 'room-b', 'room-c'];
    let total = 0;
    for (const r of rooms) {
      const n = days(r, 1000).length;
      total += n;
      expect(n / 1000, r).toBeGreaterThan(EXPLORE_RATE * 0.7);
      expect(n / 1000, r).toBeLessThan(EXPLORE_RATE * 1.3);
    }
    expect(Math.abs(total / 6000 - EXPLORE_RATE)).toBeLessThan(0.015);
  });
});

describe('exploreOffer', () => {
  it('offers a close alternative on the lead, keeping the order exactly', () => {
    const ms = [lead, other, alt];
    const out = exploreOffer(ms, ctx);
    expect(out).not.toBe(ms);
    expect(ids(out)).toBe(ids(ms));
    expect(out[0].explore).toEqual({ alt: alt.id, rate: EXPLORE_RATE, day: ON, say: EXPLORE_SAY });
    expect(out[2].exploreOf).toBe(lead.id);
    // Nothing else changed, and the input was not touched.
    expect(out[1]).toBe(other);
    expect(JSON.stringify({ ...out[0], explore: undefined })).toBe(JSON.stringify(lead));
    expect(ms[0].explore).toBeUndefined();
    expect(EXPLORE_SAY).not.toMatch(/—/);
  });

  it('a move of the same kind in another area counts as close', () => {
    const ms = [lead, { ...other, id: 'do:x', title: 'Trim the grill prep list by one batch' }];
    expect(exploreOffer(ms, ctx)[0].explore?.alt).toBe('do:x');
  });

  it('returns the same array on a day that is not an exploration day', () => {
    const ms = [lead, alt];
    expect(exploreOffer(ms, { ...ctx, day: OFF })).toBe(ms);
  });

  it('never below the answered floor', () => {
    expect(EXPLORE_MIN_ANSWERED).toBe(ROOM_MIN);
    expect(EXPLORE_MIN_ANSWERED).toBe(15);
    const ms = [lead, alt];
    expect(exploreOffer(ms, { ...ctx, answered: 14 })).toBe(ms);
    expect(exploreOffer(ms, { ...ctx, answered: undefined })).toBe(ms);
    expect(exploreOffer(ms, { ...ctx, answered: 15 })).not.toBe(ms);
  });

  it('never when the lead is urgent, and never offers an urgent move', () => {
    for (const u of [{ source: 'noticed' }, { source: 'today' }, { source: 'loop' }, { loop: true }, { urgent: true }]) {
      const a = [{ ...lead, ...u }, alt];
      expect(exploreOffer(a, ctx), JSON.stringify(u)).toBe(a);
      const b = [lead, { ...alt, ...u }];
      expect(exploreOffer(b, ctx), JSON.stringify(u)).toBe(b);
    }
  });

  it('never on a price or a price-setting lever', () => {
    const price = [
      { ...alt, id: 'p1', title: 'Raise the ribeye steak from $42 to $45' },
      { ...alt, id: 'p2', title: 'Move one price where demand barely moves' },
      { ...alt, id: 'p3', act: { kind: 'approve', id: 'price:ribeye:45' } },
      { ...alt, id: 'p4', topic: 'menu', title: 'Move the burger up the menu' },
      { ...alt, id: 'p5', topic: 'delivery', title: 'Move delivery hours later' },
      { ...alt, id: 'p6', moveKind: 'price' },
    ];
    for (const p of price) {
      const ms = [lead, p];
      expect(exploreOffer(ms, ctx), p.id).toBe(ms);
    }
    const leadPrice = [{ ...lead, title: 'Raise the house wine price' }, alt];
    expect(exploreOffer(leadPrice, ctx)).toBe(leadPrice);
  });

  it('never on a lever whose consultant broke a guardrail within BREACH_DAYS', () => {
    const ms = [lead, alt];
    const recent = { cases: [{ lever: 'Labour', outcome: 'reversed', ended: '2026-02-01' }] };
    expect(exploreOffer(ms, { ...ctx, book: recent, today: '2026-03-01' })).toBe(ms);
    const after = dayN(BREACH_DAYS, '2026-02-01');
    expect(exploreOffer(ms, { ...ctx, book: recent, today: after })).not.toBe(ms);
    // A break on another lever does not stop it.
    expect(exploreOffer(ms, { ...ctx, book: { cases: [{ lever: 'Kitchen', outcome: 'reversed', ended: '2026-02-01' }] }, today: '2026-03-01' })).not.toBe(ms);
  });

  it('only looks in the top 4', () => {
    const fillers = [1, 2, 3].map((i) => ({ ...other, id: `f${i}`, topic: 'purchasing', title: `Renegotiate line ${i}` }));
    const ms = [lead, ...fillers, alt];
    expect(exploreOffer(ms, ctx)).toBe(ms);
  });

  it('stays inside the fences, and skips when unsure', () => {
    const servers = { ...alt, act: { kind: 'draft', servers: 4, service: 'dinner' } };
    const ms = [lead, servers];
    expect(exploreOffer(ms, ctx)).toBe(ms);
    expect(exploreOffer(ms, { ...ctx, fences: { f: { minAny: 2, minDinner: 5 } } })).toBe(ms);
    expect(exploreOffer(ms, { ...ctx, fences: { f: { minAny: 2, minDinner: 3 } } })[0].explore?.alt).toBe(alt.id);
    const odd = [lead, { ...alt, act: { kind: 'draft', hours: 3 } }];
    expect(exploreOffer(odd, { ...ctx, fences: { f: { minAny: 2, minDinner: 3, maxPar: 10 } } })).toBe(odd);
    expect(insideFences({ act: { par: 12 } }, { f: { maxPar: 10 } })).toBe(false);
    expect(insideFences({ act: { par: 8 } }, { f: { maxPar: 10 } })).toBe(true);
    expect(insideFences({ act: { kind: 'go' } }, null)).toBe(true);
  });

  it('not the same pair again within a week, but the same day keeps showing', () => {
    const ms = [lead, alt];
    const prev = days(ROOM).find((d) => d < ON && Date.parse(ON) - Date.parse(d) < 7 * 864e5)
      ?? dayN(-3, ON);
    const log = [{ id: lead.id, alt: alt.id, day: prev, act: 'offered', at: `${prev}T18:00:00.000Z` }];
    expect(exploreOffer(ms, { ...ctx, log })).toBe(ms);
    const sameDay = [{ id: lead.id, alt: alt.id, day: ON, act: 'offered', at: `${ON}T18:00:00.000Z` }];
    expect(exploreOffer(ms, { ...ctx, log: sameDay })[0].explore?.alt).toBe(alt.id);
    const old = [{ id: lead.id, alt: alt.id, day: dayN(-8, ON), act: 'offered', at: 'x' }];
    expect(exploreOffer(ms, { ...ctx, log: old })[0].explore?.alt).toBe(alt.id);
  });

  it('an offer shown and never answered is logged once, and holds the pair back for the gap', () => {
    const shown = exploreOffer([lead, alt], ctx);
    expect(shown[0].explore?.alt).toBe(alt.id);
    const log = offerShown([], shown[0], NOW);
    expect(log).toEqual([{ id: lead.id, alt: alt.id, day: ON, act: 'offered', at: new Date(NOW).toISOString() }]);
    // Shown again the same day: the same log back (nothing to save).
    expect(offerShown(log, shown[0], NOW + 1000)).toBe(log);
    // Only the lead logs; a move with no offer logs nothing.
    expect(offerShown(log, shown[1], NOW)).toBe(log);
    expect(offerShown(log, other, NOW)).toBe(log);
    expect(exploreStats(log).offered).toBe(1);
    // The next exploration day inside the gap does not offer the same pair again.
    const next = days(ROOM).find((d) => d > ON && Date.parse(d) - Date.parse(ON) < 7 * 864e5);
    if (next) expect(exploreOffer([lead, alt], { ...ctx, day: next, log })).toEqual([lead, alt]);
    const later = dayN(2, ON);
    expect(exploreOffer([lead, alt], { ...ctx, day: later, log })).toEqual([lead, alt]);
  });

  it('is a no-op on every sample room: nothing answered there, so the same array comes back', () => {
    for (const id of Object.keys(SEED.rooms)) {
      const d = deriveRoom(SEED, id);
      const moves = roomMoves(d, {}, { now: NOW });
      const before = JSON.stringify(moves);
      for (const day of days(id, 200)) expect(exploreOffer(moves, { roomId: id, day, answered: 0 })).toBe(moves);
      expect(JSON.stringify(moves)).toBe(before);
    }
  });

  it('on the sample with enough answers, it still never reorders or touches an urgent move', () => {
    for (const id of Object.keys(SEED.rooms)) {
      const d = deriveRoom(SEED, id);
      const moves = roomMoves(d, {}, { now: NOW });
      for (const day of days(id, 400)) {
        const out = exploreOffer(moves, { roomId: id, day, answered: 50, fences: null });
        expect(ids(out)).toBe(ids(moves));
        for (const m of out) if (m.source === 'noticed' || m.source === 'today' || m.loop) expect(m.explore ?? m.exploreOf).toBeUndefined();
      }
    }
  });
});

describe('the log', () => {
  it('keeps newest first, one entry per id, alternative, day and act, at most EXPLORE_MAX', () => {
    let log = [];
    log = addExplore(log, { id: 'a', alt: 'b', day: '2026-12-01', act: 'offered' }, Date.parse('2026-12-01T10:00:00Z'));
    const same = addExplore(log, { id: 'a', alt: 'b', day: '2026-12-01', act: 'offered' }, Date.parse('2026-12-01T11:00:00Z'));
    expect(same).toBe(log);
    log = addExplore(log, { id: 'a', alt: 'b', day: '2026-12-01', act: 'taken' }, Date.parse('2026-12-01T12:00:00Z'));
    expect(log.map((e) => e.act)).toEqual(['taken', 'offered']);
    expect(log[0]).toEqual({ id: 'a', alt: 'b', day: '2026-12-01', act: 'taken', at: '2026-12-01T12:00:00.000Z' });
    for (let i = 0; i < 300; i++) log = addExplore(log, { id: 'a', alt: 'b', day: dayN(i), act: 'offered' }, Date.parse('2026-12-02T00:00:00Z') + i);
    expect(log).toHaveLength(EXPLORE_MAX);
    expect(log[0].day).toBe(dayN(299));
  });

  it('refuses what the saved shape would refuse', () => {
    const log = [];
    const t = Date.parse('2026-12-01T00:00:00Z');
    expect(addExplore(log, { id: '', alt: 'b', day: '2026-12-01', act: 'offered' }, t)).toBe(log);
    expect(addExplore(log, { id: 'x'.repeat(121), alt: 'b', day: '2026-12-01', act: 'offered' }, t)).toBe(log);
    expect(addExplore(log, { id: 'a', alt: 'b', day: '2026-13-01', act: 'offered' }, t)).toBe(log);
    expect(addExplore(log, { id: 'a', alt: 'b', day: '2026-12-01', act: 'approved' }, t)).toBe(log);
    expect(addExplore(log, { id: 'a', alt: 'b', day: '2026-12-01', act: 'offered' })).toBe(log);
  });

  it('counts offers and answers with the rate kept as the propensity', () => {
    const t = Date.parse('2026-12-01T00:00:00Z');
    let log = [];
    for (let i = 0; i < 6; i++) log = addExplore(log, { id: 'a', alt: i < 4 ? 'b' : 'c', day: dayN(i * 8), act: 'offered' }, t + i);
    log = addExplore(log, { id: 'a', alt: 'b', day: dayN(0), act: 'taken' }, t + 10);
    log = addExplore(log, { id: 'a', alt: 'c', day: dayN(32), act: 'passed' }, t + 11);
    const s = exploreStats(log);
    expect(s).toMatchObject({ offered: 6, taken: 1, passed: 1, propensity: EXPLORE_RATE, weight: 10 });
    expect(s.byKind).toEqual({ b: { offered: 4, taken: 1, passed: 0 }, c: { offered: 2, taken: 0, passed: 1 } });
    expect(exploreStats(null)).toMatchObject({ offered: 0, taken: 0, passed: 0 });
  });

  it('says nothing below 5 offers; then a plain fact whose figures all come from its record', () => {
    expect(exploreFact(exploreStats([]))).toBeNull();
    expect(exploreFact({ offered: 4, taken: 2, passed: 1 })).toBeNull();
    const f = exploreFact({ offered: 6, taken: 2, passed: 3 });
    expect(f).toMatchObject({ id: 'learn:explore', topic: 'track' });
    expect(f.say && f.todo).toBeTruthy();
    expect(numbersOk(f.say, f.text)).toBe(true);
    expect(numbersOk(f.todo, f.text)).toBe(true);
    expect(f.text).not.toMatch(/—|\$/);
  });
});
