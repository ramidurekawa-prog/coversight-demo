// Sous and Mise quote only the numbers the pages show, and say they don't
// know when the data is missing. Run on the sample rooms and on a restaurant
// fed messy real-shaped exports (tests/helpers/messy-exports.js), with and
// without clock-ins, and on a brand-new room with nothing in it.
import { describe, expect, it } from 'vitest';

import { applyInputs } from '../lib/data/apply.js';
import { emptyRoom } from '../lib/data/empty.js';
import { deriveRoom, money } from '../lib/data/model.js';
import { weekView } from '../lib/data/page/week.js';
import { buildSeed, SEED } from '../lib/data/seed.js';
import { readToastExports } from '../lib/data/toast.js';
import { numbersOk, sousAnswer, sousFacts, sousSheet } from '../lib/ai/sous.js';
import { understand, understandingFacts } from '../lib/ai/understanding.js';
import { messyRestaurant } from './helpers/messy-exports.js';

const M = messyRestaurant();
const withTime = readToastExports(M.uploads);
const noTime = readToastExports(M.uploads.filter((f) => !f.name.endsWith('TimeEntries.csv')));
const own = (summary) => {
  const ds = buildSeed();
  ds.rooms.oakland = emptyRoom({ id: 'oakland', name: 'Messy Kitchen', short: 'Messy', seats: 60 });
  ds.proof = [];
  return summary ? applyInputs(ds, { oakland: { toast: { rows: [summary] } } }) : applyInputs(ds, {});
};
const ROOMS = {
  ...Object.fromEntries(Object.keys(SEED.rooms).map((id) => [`sample ${id}`, () => deriveRoom(SEED, id)])),
  'own room, Toast with clock-ins': () => deriveRoom(own(withTime), 'oakland'),
  'own room, Toast without clock-ins': () => deriveRoom(own(noTime), 'oakland'),
  'sample room, Toast without clock-ins': () => deriveRoom(applyInputs(SEED, { oakland: { toast: { rows: [noTime] } } }), 'oakland'),
  'new room, nothing in it': () => deriveRoom(own(null), 'oakland'),
};
const $ = (n) => money(Math.round(n));
const DOLLAR = /\$\d/;
const DONT_KNOW = /don.t have|not known|won.t guess|no .* on file|needs?\b/i;

describe('Sous quotes the page’s own figures', () => {
  for (const [name, make] of Object.entries(ROOMS)) {
    it(`${name}: last week’s sales and what was kept are This week’s figures`, () => {
      const d = make();
      const facts = sousFacts(d);
      const week = facts.find((f) => f.id === 'week');
      if (!week) {
        expect(d.week?.netKnown === false || !d.hist?.rows?.length, 'a week with sales gets a week fact').toBe(true);
        return;
      }
      const latest = d.hist.rows.filter((r) => Number.isFinite(r.net)).at(-1);
      expect(week.text).toContain($(latest?.net ?? d.week.net));
      const contribution = weekView(d).contribution?.value ?? d.week.earned;
      if (Number.isFinite(d.week.earned) && Number.isFinite(latest?.earned)) {
        expect(week.text).toContain($(latest.earned));
        if (contribution != null) expect(Math.round(contribution)).toBe(latest.earned);
      } else {
        expect(week.text, 'kept is not known').not.toMatch(/kept \$/);
        expect(week.text).toMatch(/not known yet/);
      }
    });

    it(`${name}: labor is quoted only from the latest week’s own labor`, () => {
      const d = make();
      const facts = sousFacts(d);
      const latest = d.hist?.rows?.filter((r) => Number.isFinite(r.net)).at(-1);
      const lab = facts.find((f) => f.id === 'labor-cost');
      if (latest?.labour > 0) {
        if (lab) expect(lab.text).toContain($(latest.labour));
      } else {
        // No labor on file for the latest week: no fact puts a dollar or a share on labor.
        expect(lab).toBeUndefined();
        expect(facts.find((f) => f.id === 'rates')).toBeUndefined();
        for (const f of facts.filter((x) => ['week', 'kept', 'check:labour:rate'].includes(x.id))) expect(`${f.text} ${f.say ?? ''}`, f.id).not.toMatch(/labor (was|took) \d|labor (was|took) \$/i);
      }
    });

    it(`${name}: every figure Sous says is in its records`, () => {
      const d = make();
      const facts = sousFacts(d);
      const sheet = sousSheet(facts);
      for (const f of facts) {
        expect(`${f.text} ${f.say ?? ''} ${f.todo ?? ''}`, f.id).not.toMatch(/undefined|NaN|\{[a-zA-Z]+\}/);
        if (f.say) expect(numbersOk(`${f.say} ${f.todo || ''}`, sheet), `${f.id}: ${f.say}`).toBe(true);
        // Stricter: what Sous says aloud is in that same record, so "Show me why" always shows the figure it just said.
        if (f.say) expect(numbersOk(`${f.say} ${f.todo || ''}`, `${f.label ?? ''} ${f.text}`), `${f.id} says a figure its own record lacks: ${f.say}`).toBe(true);
      }
    });
  }
});

describe('Sous says it doesn’t know', () => {
  it('asked about labor with no clock-ins, it names no figure', () => {
    for (const make of [ROOMS['own room, Toast without clock-ins'], ROOMS['sample room, Toast without clock-ins']]) {
      const facts = sousFacts(make());
      for (const q of ['What was labor last week?', 'How much did we keep last week?', 'What was our labor cost?']) {
        const a = sousAnswer(q, facts);
        expect(`${a.text} ${a.short ?? ''}`, q).not.toMatch(/(labor|kept)[^.]*\$\d/i);
        expect(`${a.text} ${a.short ?? ''}`, q).toMatch(DONT_KNOW);
      }
    }
  });

  it('a room with nothing in it names no sales, guests or costs', () => {
    const facts = sousFacts(ROOMS['new room, nothing in it']());
    for (const q of ['How were sales last week?', 'How much did we keep last week?', 'What was labor last week?', 'What is our food cost?']) {
      const a = sousAnswer(q, facts);
      expect(`${a.text} ${a.short ?? ''}`, q).not.toMatch(DOLLAR);
    }
  });

  it('an invented figure never passes the check', () => {
    const facts = sousFacts(ROOMS['own room, Toast with clock-ins']());
    const sheet = sousSheet(facts);
    const latest = ROOMS['own room, Toast with clock-ins']().hist.rows.at(-1);
    expect(numbersOk(`You took ${$(latest.net)} last week.`, sheet)).toBe(true);
    expect(numbersOk(`You took ${$(latest.net + 1)} last week.`, sheet)).toBe(false);
    expect(numbersOk(`Labor was ${$(latest.labour + 100)} last week.`, sheet)).toBe(false);
    expect(numbersOk('You could save $4,000 a month.', sheet)).toBe(false);
  });
});

describe('Mise knows what it doesn’t know', () => {
  for (const name of ['own room, Toast without clock-ins', 'new room, nothing in it']) {
    it(`${name}: no labor figure, and every figure in its read is in the records`, () => {
      const d = ROOMS[name]();
      const facts = sousFacts(d);
      const sheet = sousSheet(facts);
      const mine = understandingFacts(understand(d));
      for (const f of mine) {
        expect(f.text, f.id).not.toMatch(/undefined|NaN/);
        expect(f.text, f.id).not.toMatch(/labor (was|took|cost) \$\d/i);
        expect(numbersOk(`${f.say ?? ''} ${f.todo ?? ''}`, sheet), `${f.id}: ${f.say}`).toBe(true);
      }
    });
  }
});
