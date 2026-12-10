// The findings engine on a real restaurant's own data (lib/data/findings-own.js):
// which findings each stage of a real room produces, lever by lever, and that
// the sample's written findings are untouched.
import { describe, expect, test } from 'vitest';
import { buildSeed } from '../lib/data/seed.js';
import { allFindingIds, choosePlan, deriveRoom } from '../lib/data/model.js';
import { findingTest } from '../lib/data/findings.js';
import { OWN_FINDING_IDS, ownFindingSpecs } from '../lib/data/findings-own.js';
import { lineCheck } from '../lib/ai/playbook.js';
import { OWN_SETS, ownDataset, ownRoom, toastSummary, INVOICES, TEAM, CHANNELS, brokenText, notFinite } from './helpers/own-rooms.js';

/* Stages beyond OWN_SETS that each make one detector fire. */
const INVOICES_TWICE = [...INVOICES, { item: 'Ground beef', unit: 'lb', vendor: 'Metro Meats', unit_price: 6.6, qty: 40 }];
const TEAM_OUTLIER = [
  ...TEAM,
  ...['Cam', 'Dee', 'Eli', 'Fay'].map((n) => ({ employee: n, role: 'Server', sales: 5000, post_send_voids: 25, comps: 25, discounts: 25, hours: 30, rate: 18 })),
  { employee: 'Gus', role: 'Server', sales: 5000, post_send_voids: 400, comps: 400, discounts: 25, hours: 30, rate: 18 },
];
const CHANNELS_COSTED = CHANNELS.map((c) => (c.channel === 'DoorDash' ? { ...c, fee_pct: 25, per_order_fee: 0 } : { ...c, fee_pct: 3 }));
const SETS = {
  ...OWN_SETS,
  'invoices twice': { invoices: INVOICES_TWICE },
  'team with one outlier': { exceptions: TEAM_OUTLIER },
  'channels with fees, and menu': { channels: CHANNELS_COSTED, recipes: OWN_SETS.everything.recipes, packaging: [{ for: 'Every delivery order', supply: 'Large to-go box', qty: 1 }] },
  'Toast export files': { toast: [toastSummary()] },
  'Toast export files, Saturday rush drifting': { toast: [slowSaturday()] },
};

/** The fixture's kitchen is on time (Saturday's worst hour 13.6 against 14). Here Saturday at 8 pm runs 19.2 minutes. */
function slowSaturday() {
  const s = toastSummary();
  const t = s.toast.tickets;
  return { ...s, toast: { ...s.toast, tickets: { ...t, sat: t.sat.map((v, i) => (i === 3 ? 19.2 : v)) } } };
}

/* Which own-data findings appear at each stage (own-price-* are the older dish price moves). */
const EXPECT = {
  'nothing yet': [],
  'days only': [],
  'menu only': ['own-workhorse'],
  'team only': [],
  'invoices only': [],
  'counts only': ['own-usage'],
  'channels only': [],
  'profile only': [],
  'days and menu': ['own-workhorse'],
  'days with no guest counts, and menu': ['own-workhorse'],
  'three weeks with one missing, and menu': ['own-workhorse'],
  everything: ['own-usage', 'own-workhorse'],
  'invoices twice': ['own-vendor'],
  'team with one outlier': ['own-voids', 'own-comps'],
  'channels with fees, and menu': ['own-delivery', 'own-workhorse'],
  // An on-time kitchen gets no kitchen finding (the Kitchen speed page's own rule: kitchenStatus).
  'Toast export files': ['own-trim', 'own-ot-worked', 'own-fill', 'own-shift'],
  'Toast export files, Saturday rush drifting': ['own-trim', 'own-ot-worked', 'own-kitchen', 'own-fill', 'own-shift'],
};

const own = (d) => d.candidates.filter((c) => OWN_FINDING_IDS.includes(c.id));

describe('findings from a room’s own data', () => {
  test.each(Object.keys(EXPECT))('%s', (name) => {
    const d = ownRoom(SETS[name]);
    expect(own(d).map((c) => c.id).sort()).toEqual([...EXPECT[name]].sort());
    for (const c of own(d)) {
      expect(c.own).toBe(true);
      expect(['est', 'mod']).toContain(c.claim); // never Bookable or Observed
      expect(c.value).toBeGreaterThanOrEqual(0);
      expect(c.lo).toBeLessThanOrEqual(c.value);
      expect(c.hi).toBeGreaterThanOrEqual(c.value);
      expect(c.title).toBeTruthy();
      expect(c.why).not.toMatch(/\{[\w-]+\}/); // every token filled
      expect(c.needs).toBeTruthy();
    }
    expect(notFinite(own(d))).toEqual([]);
    expect(brokenText(own(d).map(({ title, why }) => ({ title, why })))).toEqual([]);
  });

  test('a Toast export room goes from no findings to a plan', () => {
    const d = ownRoom(SETS['Toast export files']);
    // A new room has no manager-hours set yet (empty.js), so the plan is picked at the hours a person sets on This week.
    const plan = choosePlan(d.candidates, 2);
    expect(plan.chosen.size).toBeGreaterThan(0);
    expect([...plan.chosen].every((id) => OWN_FINDING_IDS.includes(id) || id.startsWith('own-price'))).toBe(true);
    // Worth nothing yet is shown, never chosen.
    for (const c of own(d).filter((x) => x.value === 0)) expect(plan.chosen.has(c.id)).toBe(false);
  });

  test('each finding with a Proof test names it', () => {
    const d = ownRoom(SETS['Toast export files']);
    const by = Object.fromEntries(d.candidates.map((c) => [c.id, c]));
    expect(findingTest(by['own-trim'])).toEqual({ lever: 'labour' });
    expect(findingTest(by['own-ot-worked'])).toEqual({ lever: 'overtime' });
    expect(findingTest(by['own-fill'])).toEqual({ lever: 'turns' });
    expect(by['own-kitchen']).toBeUndefined();
    const slow = ownRoom(SETS['Toast export files, Saturday rush drifting']);
    expect(findingTest(slow.candidates.find((c) => c.id === 'own-kitchen'))).toBeNull();
    const t = ownRoom(SETS['team with one outlier']);
    expect(findingTest(t.candidates.find((c) => c.id === 'own-voids'))).toEqual({ lever: 'void_comp' });
  });

  test('the plan and the line check say the same number', () => {
    const d = ownRoom(SETS['Toast export files']);
    const money = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
    const labor = lineCheck('labour', d).checks.find((c) => c.id === 'labour:ot-worked');
    expect(labor.value).toBe(money(d.candidates.find((c) => c.id === 'own-ot-worked').value));
    const fill = lineCheck('throughput', d).checks.find((c) => c.id === 'throughput:demand:fill');
    expect(fill.value).toBe(money(d.candidates.find((c) => c.id === 'own-fill').value));
  });

  test('no person is named in a finding', () => {
    for (const name of ['team with one outlier', 'Toast export files']) {
      const d = ownRoom(SETS[name]);
      const people = d.room.staff.map((s) => s.name).filter(Boolean);
      expect(people.length).toBeGreaterThan(0);
      for (const c of own(d)) for (const p of people) {
        expect(c.title).not.toContain(p);
        expect(c.why).not.toContain(p);
        expect(c.why).not.toContain(p.split(' ')[0]);
      }
    }
  });

  test('a pattern by weekday needs three earlier nights of that weekday', () => {
    const s = toastSummary();
    const d = ownRoom({ toast: [s] });
    const short = {
      ...d.room,
      levers: { ...d.room.levers, serviceHours: d.room.levers.serviceHours.filter((h) => h.week < 2) },
      tickets: { ...d.room.tickets, nights: (d.room.tickets.nights || []).slice(0, 2) },
    };
    const ids = ownFindingSpecs(short, { menuS: d.menu, invS: d.inv, staffS: d.staff, usageS: d.usage, chanS: d.chan, week: d.week, hist: d.hist, tables: { ...d.tables, days: 14 } }).map((x) => x.id);
    expect(ids).not.toContain('own-trim');
    expect(ids).not.toContain('own-kitchen');
    expect(ids).not.toContain('own-fill');
    expect(ids).not.toContain('own-shift');
  });

  test('a finding on a feed that is not current is held, never planned', () => {
    const d = ownRoom(SETS['Toast export files']);
    const room = { ...d.room, menu: d.room.menu };
    const stale = d.feeds.map((f) => (f.name === '7shifts' ? { ...f, state: 'stale', last: '9 days ago' } : f));
    const trim = d.candidates.find((c) => c.id === 'own-trim');
    return import('../lib/data/findings.js').then(({ heldReason }) => {
      expect(heldReason(trim, room, stale)).toMatch(/7shifts/);
    });
  });
});

describe('the sample keeps its written findings', () => {
  test('no own-data finding on a sample room', () => {
    const ds = buildSeed();
    for (const id of Object.keys(ds.rooms)) {
      const d = deriveRoom(ds, id);
      expect(d.candidates.filter((c) => OWN_FINDING_IDS.includes(c.id))).toEqual([]);
      expect(ownFindingSpecs(ds.rooms[id], { menuS: d.menu, invS: d.inv, staffS: d.staff, usageS: d.usage, chanS: d.chan, week: d.week, hist: d.hist, tables: d.tables })).toEqual([]);
      expect(d.candidates.map((c) => c.id)).toEqual([...ds.rooms[id].candidates.map((c) => c.id).filter((x) => d.candidates.some((c) => c.id === x))]);
    }
  });

  test('every own-data finding has a page', () => {
    expect(allFindingIds(buildSeed())).toEqual(expect.arrayContaining(OWN_FINDING_IDS));
  });
});

describe('a dish price move on a room’s own data', () => {
  test('stays inside the default price fence, and says no jargon', async () => {
    const { ownPriceStep, OWN_PRICE_FENCE } = await import('../lib/data/model.js');
    for (const p of [5, 9.5, 12, 14, 18, 22.5, 31, 48]) {
      const to = ownPriceStep(p);
      expect(to).toBeGreaterThan(p);
      expect(((to - p) / p) * 100).toBeLessThanOrEqual(OWN_PRICE_FENCE + 1e-9);
    }
    expect(ownPriceStep(12)).toBe(12.75); // $13 would be 8.3%, past the 8% fence
    expect(ownPriceStep(20)).toBe(21);
    const d = ownRoom(OWN_SETS['menu only']);
    for (const c of d.candidates.filter((x) => x.kind === 'price')) {
      const dish = d.menu.menu.find((m) => m.key === c.item);
      expect(((c.to - dish.price) / dish.price) * 100).toBeLessThanOrEqual(OWN_PRICE_FENCE + 1e-9);
      expect(c.why).not.toMatch(/elasticity/i);
    }
  });
});

/* Supplier prices against the market (real-data pass, 2026-12-10): a rise the whole market made is not a credit
   ask, and a market fall the supplier kept is. Index points here are entered by hand, as an owner would. */
describe('supplier prices read against the market', () => {
  const dated = (p0, p1) => [
    { item: 'Eggs', unit: 'case', vendor: 'Valley Farms', unit_price: p0, qty: 10, date: '2026-08-31' },
    { item: 'Eggs', unit: 'case', vendor: 'Valley Farms', unit_price: p1, qty: 10, date: '2026-10-31' },
  ];
  const withMarket = (rows, from, to) => {
    const ds = ownDataset({ invoices: rows });
    ds.rooms.oakland = { ...ds.rooms.oakland, market: [
      { series: 'food.index.eggs', period: '2026-08', value: from, asOf: '2026-11-15', from: 'manual' },
      { series: 'food.index.eggs', period: '2026-10', value: to, asOf: '2026-11-15', from: 'manual' },
    ] };
    return deriveRoom(ds, 'oakland');
  };
  const ids = (d) => own(d).map((c) => c.id);

  test('a rise with no market on file still asks, says it can’t see the market, and carries lower odds', () => {
    const c = own(ownRoom({ invoices: dated(40, 48) })).find((x) => x.id === 'own-vendor');
    expect(c).toBeTruthy();
    expect(c.why).toMatch(/can't see the market/);
    expect(c.p).toBe(0.5);
  });

  test('a rise the market made too is not a credit ask', () => {
    expect(ids(withMarket(dated(40, 48), 100, 118))).not.toContain('own-vendor');
  });

  test('a rise above the market asks only for the part above it', () => {
    const none = own(ownRoom({ invoices: dated(40, 48) })).find((x) => x.id === 'own-vendor');
    const c = own(withMarket(dated(40, 48), 100, 105)).find((x) => x.id === 'own-vendor');
    expect(c.p).toBe(0.7);
    expect(c.why).toMatch(/\+5%/);
    expect(c.value).toBeLessThan(none.value);
    expect(c.value).toBeGreaterThan(0);
  });

  test('a market fall the supplier kept is found, priced on the gap', () => {
    const d = withMarket(dated(40, 40), 100, 80);
    const c = own(d).find((x) => x.id === 'own-market-drop');
    expect(c).toBeTruthy();
    expect(c.title).toMatch(/pass on the market drop on eggs/);
    expect(c.draft.to).toBe('Valley Farms');
    // (40 − 40 × 0.8) × 10 a period, a quarter a week, VENDOR_WIN_BACK of it.
    expect(c.value).toBeCloseTo((80 / 4) * 0.6, 6);
  });

  test('a supplier that followed the market down is left alone', () => {
    expect(ids(withMarket(dated(40, 33), 100, 80))).not.toContain('own-market-drop');
  });
});

/* A distributor's invoice history (real US Foods lines, 2026-12-10 check): the export's own headers map, a price move
   is the latest two prices, a case is never compared with a pound, and a rise spread over months is not a credit ask. */
describe('a real invoice history', () => {
  const line = (date, item, unit, price, qty = 1) => ({ date, item, unit, vendor: 'US Foods', unit_price: price, qty });
  test('a distributor export’s headers map with no help', async () => {
    const { mapColumns } = await import('../lib/data/ingest.js');
    const m = mapColumns(['invoice_date', 'invoice_reference', 'vendor', 'vendor_sku', 'item_name', 'pricing_unit', 'billed_quantity', 'unit_price_usd', 'extended_price_usd'], 'invoices');
    expect(m.missing).toEqual([]);
    expect(m.map).toMatchObject({ item_name: 'item', pricing_unit: 'unit', billed_quantity: 'qty', unit_price_usd: 'unit_price', invoice_date: 'date' });
  });
  test('the price move is the latest two prices, not the first ever', () => {
    const d = ownDataset({ invoices: [line('2024-04-19', 'Salmon portions', 'CS', 100.89), line('2024-09-27', 'Salmon portions', 'CS', 100.19), line('2024-12-27', 'Salmon portions', 'CS', 100.17)] });
    const r = d.rooms.oakland.invoices.find((i) => i.item === 'Salmon portions');
    expect([r.p0, r.p1, r.d0, r.d1]).toEqual([100.19, 100.17, '2024-09-27', '2024-12-27']);
  });
  test('a case price is never compared with a pound price', () => {
    const d = ownDataset({ invoices: [line('2024-04-19', 'Pot roast', 'CS', 80), line('2024-05-19', 'Pot roast', 'LB', 7.36, 6)] });
    const rows = d.rooms.oakland.invoices.filter((i) => /Pot roast/.test(i.item));
    expect(rows.map((i) => i.item)).toEqual(['Pot roast', 'Pot roast (LB)']);
    expect(rows.every((i) => !(i.lines > 1))).toBe(true);
  });
  test('a 10% rise inside 3 months is a credit ask; the same rise over 30 months is a second quote', () => {
    const fast = ownRoom({ invoices: [line('2026-08-01', 'Hot dogs', 'CS', 31.69, 4), line('2026-10-06', 'Hot dogs', 'CS', 40.16, 4)] });
    expect(own(fast).map((c) => c.id)).toContain('own-vendor');
    const slow = ownRoom({ invoices: [line('2024-04-19', 'Hot dogs', 'CS', 31.69, 4), line('2026-10-06', 'Hot dogs', 'CS', 40.16, 4)] });
    expect(own(slow).map((c) => c.id)).not.toContain('own-vendor');
    const checks = lineCheck('purchasing', slow).checks;
    expect(checks.find((c) => c.id === 'purchasing:jumps').status).toBe('clear');
    expect(checks.find((c) => c.id === 'purchasing:climb').text).toMatch(/hot dogs from US Foods went up 27% over 30 months/);
  });
});
