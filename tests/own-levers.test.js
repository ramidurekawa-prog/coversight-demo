// A restaurant on its own data opens a lever page before it has entered that
// lever's data. Found in a browser walk (release record F51, F52): three of
// the pages threw, and Giveaways told a real group the sample's Walnut Creek
// story. These fail if the gate is removed, stops agreeing with Lever Check,
// or ever covers the sample.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

import { LEVER_GATES, leverGate } from '../components/screens/lever-empty.jsx';
import { leverSummary } from '../lib/data/page/summary.js';
import { deriveRoom } from '../lib/data/model.js';
import { buildSeed } from '../lib/data/seed.js';
import { applyInputs } from '../lib/data/apply.js';
import { CHANNELS, COUNTS, DAYS, MENU, entry, ownRoom, toastSummary } from './helpers/own-rooms.js';

const src = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const pages = Object.keys(LEVER_GATES);

describe('lever pages on a room with only sales and labor', () => {
  const d = ownRoom({ days: DAYS });

  it('every gated page says what to add, and nothing else is gated', () => {
    for (const page of pages) {
      const g = leverGate(page, d);
      expect(g, page).toBeTruthy();
      expect(g.needs.length, page).toBeGreaterThan(0);
      expect(g.kind, page).toBeTruthy();
    }
    expect(leverGate('labour', d)).toBeNull();
    expect(leverGate('today', d)).toBeNull();
  });

  it('agrees with Lever Check: a gated page is a lever with no data there', () => {
    const levers = leverSummary(d).levers;
    for (const page of pages) {
      for (const id of LEVER_GATES[page].levers) {
        expect(levers.find((l) => l.id === id)?.status, `${page}/${id}`).toBe('nodata');
      }
    }
  });

  it('the page opens once its data is in', () => {
    expect(leverGate('menu', ownRoom({ days: DAYS, recipes: MENU }))).toBeNull();
    expect(leverGate('inventory', ownRoom({ days: DAYS, recipes: MENU, counts: COUNTS }))).toBeNull();
    // one lever's data does not open another lever's page
    expect(leverGate('controls', ownRoom({ days: DAYS, recipes: MENU }))).toBeTruthy();
    // with more entered, the gate still follows Lever Check lever by lever
    const full = ownRoom({ days: DAYS, recipes: MENU, counts: COUNTS, channels: CHANNELS });
    const status = (id) => leverSummary(full).levers.find((l) => l.id === id)?.status;
    for (const page of pages) {
      const allMissing = LEVER_GATES[page].levers.every((id) => status(id) === 'nodata');
      // A page with its own list of what is left (Sales channels, once any sales by channel are in) draws it itself.
      expect(!!leverGate(page, full), page).toBe(allMissing && !LEVER_GATES[page].ownSetup?.(full));
    }
    expect(leverGate('channels', full)).toBeNull();
    expect(leverGate('channels', ownRoom({ days: DAYS }))).toBeTruthy();
  });
});

describe('the sample is never gated', () => {
  it('every sample room shows every lever page', () => {
    const ds = buildSeed();
    for (const room of Object.values(ds.rooms)) {
      const d = deriveRoom(ds, room.id);
      for (const page of pages) expect(leverGate(page, d), `${room.id}/${page}`).toBeNull();
    }
  });
});

// Release record F54: a Toast export laid over the sample kept the sample's invoices and counts on two pages.
describe('a Toast export laid over the sample', () => {
  const toastRoom = (more = {}) => deriveRoom(applyInputs(buildSeed(), { oakland: { toast: entry([toastSummary()]), ...more } }), 'oakland');

  it('Supplier prices and Food used are gated until the room adds its own', () => {
    const d = toastRoom();
    expect(d.room.fromToast).toBeTruthy();
    expect(d.room.ownBase).toBeFalsy();
    expect(leverGate('purchasing', d)?.needs).toEqual(['invoice lines']);
    expect(leverGate('inventory', d)?.needs).toEqual(['an inventory count']);
    // never a sample vendor or count finding on this room either (the model's own rule)
    expect(d.candidates.filter((c) => c.kind === 'vendor' || c.kind === 'usage').every((c) => c.own)).toBe(true);
  });

  it('opens each page once that data is in, and gates nothing else', () => {
    const lines = [{ item: 'Ribeye', vendor: 'Bay Meats', unit: 'lb', price: 14.5, qty: 40 }];
    expect(leverGate('purchasing', toastRoom({ invoices: entry(lines) }))).toBeNull();
    expect(leverGate('inventory', toastRoom({ counts: entry(COUNTS) }))).toBeNull();
    const d = toastRoom();
    for (const page of ['menu', 'controls', 'channels', 'labour', 'today']) expect(leverGate(page, d), page).toBeNull();
  });
});

describe('wiring', () => {
  it('the shell wraps every page in the gate', () => {
    expect(src('components/screen.jsx')).toMatch(/<LeverGate page=\{page\}>/);
  });

  it("Giveaways shows the sample's comp story only where that test exists", () => {
    const s = src('components/screens/pages/controls.jsx');
    expect(s).toMatch(/\{wcComps && <section/);
    // no unguarded read of the sample test anywhere in the file
    expect(s.replace(/\{wcComps && <section[\s\S]*?<\/section>\}/, '')).not.toMatch(/wcComps\.(?!\?)/);
  });

  it('the "page didn\'t load" screen never offers a signed-in group the sample back', () => {
    const s = src('app/error.tsx');
    expect(s).toMatch(/mode === 'server'/);
    expect(s).toMatch(/account \? 'Reload from my account' : 'Reset the demo'/);
    expect(s.split("account\n            ? '")[1].split("'")[0]).not.toMatch(/sample|demo/i);
  });
});

// Release record F50: with two weeks on file the comparison is last week, and
// Lever Check called that one week "a normal week".
describe('Lever Check names the week it compared with', () => {
  const text = (d) => JSON.stringify(leverSummary(d).levers.map((l) => [l.delta, l.good, l.bad, l.facts]));

  it('two weeks on file: says last week, never a normal week', () => {
    const d = ownRoom({ days: DAYS });
    expect(leverSummary(d).levers.find((l) => l.id === 'sales').delta.text).toMatch(/vs last week$/);
    expect(text(d)).not.toMatch(/normal week/);
  });

  it('the page header reads the same comparison, never a typed phrase', () => {
    expect(src('components/screens/pages/summary.jsx')).toMatch(/compared with \{v\.normal\}/);
    expect(src('components/screens/pages/summary.jsx')).not.toMatch(/normal week/);
  });

  it('the sample, with matched weeks, still compares with a normal week', () => {
    const ds = buildSeed();
    const d = deriveRoom(ds, 'oakland');
    expect(ds.matchedWeeks.length).toBeGreaterThan(0);
    expect(leverSummary(d, { matchedWeeks: ds.matchedWeeks }).levers.find((l) => l.id === 'sales').delta.text).toMatch(/vs a normal week$/);
  });
});
