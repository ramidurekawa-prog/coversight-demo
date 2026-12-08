// Today on a real restaurant's own data, at every stage of being filled in:
// its cards come from the room's own findings (lib/data/findings-own.js via
// buildOwnQueue), never from the sample's written queue, and its headline is
// honest about what it can and can't say yet.
import { describe, expect, test } from 'vitest';
import { applyOp, queueSummary, queueView, todayCards } from '../lib/data/page/today.js';
import { briefing } from '../lib/data/page/today-brief.js';
import { buildSeed } from '../lib/data/seed.js';
import { OWN_SETS, brokenText, ownRoom, toastSummary } from './helpers/own-rooms.js';

const SETS = { ...OWN_SETS, 'Toast export files': { toast: [toastSummary()] } };
const today = '2026-12-01';
const now = { label: 'Tuesday, December 1', time: '9:00 am', iso: '2026-12-01T17:00:00Z' };
const SAMPLE_IDS = new Set(Object.values(buildSeed().rooms).flatMap((r) => [...(r.queue || []).map((q) => q.id), ...(r.candidates || []).map((c) => `find:${c.id}`)]));

describe('Today on a real room’s own data', () => {
  for (const [name, kinds] of Object.entries(SETS)) {
    test(name, () => {
      const d = ownRoom(kinds);
      const cards = todayCards(d, { today });
      const view = queueView(null, { today, own: true, cards });
      const b = briefing(d, { cards, view, now });
      // Never the sample's cards, and every finding card is one of this room's own findings.
      for (const c of cards) {
        expect(SAMPLE_IDS.has(c.id), c.id).toBe(false);
        if (c.id.startsWith('find:')) {
          const f = d.candidates.find((x) => x.id === c.id.slice(5));
          expect(f, c.id).toBeTruthy();
          expect(c.worth).toBe(Math.round(f.value));
          expect(['est', 'mod', 'obs']).toContain(c.claim);
        }
      }
      expect(brokenText({ b, cards: cards.map(({ title, body, value, means }) => ({ title, body, value, means })) })).toEqual([]);
      // No live pace without a live feed: a real room's headline never talks about tonight's dinner.
      expect(b.headline).not.toMatch(/dinner/i);
      if (!cards.some((c) => !c.blocked)) expect(b.headline).not.toMatch(/need a decision|needs a decision/);
      expect(queueSummary(cards, view).ready).toBe(cards.filter((c) => !c.blocked).length);
    });
  }

  test('with nothing in, it says so; with sales and recipe costs in, it finds the dish price moves', () => {
    expect(todayCards(ownRoom({}), { today })).toEqual([]);
    expect(briefing(ownRoom({}), { cards: [], view: queueView(null, { today, own: true, cards: [] }), now })).toMatchObject({ nodata: true, headline: 'No data yet.' });
    const cards = todayCards(ownRoom(OWN_SETS.everything), { today });
    expect(cards.filter((c) => c.id.startsWith('find:')).length).toBeGreaterThan(0);
  });

  test('a room that types its days in is never told about Toast', () => {
    const d = ownRoom(OWN_SETS.everything);
    for (const c of todayCards(d, { today })) expect(c.source.kind).toBe('hand');
    // Weeks later with no new days: the card asks for the days, not a Toast export, and holds the findings.
    const late = todayCards(d, { today: '2026-12-30' });
    const stale = late.find((c) => c.id.startsWith('stale:'));
    expect(stale).toMatchObject({ title: 'Add the days since your last entry', primary: 'Add the days', input: 'days' });
    expect(JSON.stringify(late)).not.toMatch(/Toast/);
    expect(late.filter((c) => c.id.startsWith('find:')).every((c) => c.blocked)).toBe(true);
  });

  test('a Toast export room gets its own findings, held behind the stale-data card until a new week arrives', () => {
    const cards = todayCards(ownRoom({ toast: [toastSummary()] }), { today });
    const stale = cards.find((c) => c.id.startsWith('stale:'));
    expect(stale).toBeTruthy();
    const found = cards.filter((c) => c.id.startsWith('find:own-'));
    expect(found.length).toBeGreaterThan(0);
    for (const c of found) {
      expect(c.blocked).toBeTruthy();
      expect(c.blockedBy).toBe(stale.id);
      expect(() => applyOp(null, { op: 'done', cardId: c.id }, { cards, today, own: true })).toThrow();
    }
    expect(cards[0].id).toBe(stale.id);
  });
});
