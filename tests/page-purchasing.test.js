// Supplier prices (components/screens/pages/purchasing.jsx), read by lib/data/page/purchasing.js:
// on the sample, and on a room on its own data at each stage of entering invoices.
import { describe, expect, it } from 'vitest';

import { leverGate } from '../components/screens/lever-empty.jsx';
import { validate } from '../lib/data/ingest.js';
import { deriveRoom, invoiceStats } from '../lib/data/model.js';
import { BARS_SHOWN, CALLS_MAX, purchasingPage, vendorEmail } from '../lib/data/page/purchasing.js';
import { leverSummary } from '../lib/data/page/summary.js';
import { SEED } from '../lib/data/seed.js';
import { INVOICES, ownRoom } from './helpers/own-rooms.js';

const ROOMS = Object.keys(SEED.rooms);

describe('Supplier prices on the sample', () => {
  it('the two parts add up to the total, in every room', () => {
    for (const id of ROOMS) {
      const p = purchasingPage(deriveRoom(SEED, id));
      expect(p.before + p.priceLeg + p.mixLeg, id).toBeCloseTo(p.after, 6);
      expect(p.rows.length, id).toBe(SEED.rooms[id].invoices.length);
      expect(p.onFile, id).toBe(0);
    }
  });

  it('leads with what Lever Check says: the same extra paid and the same supplier count', () => {
    for (const id of ROOMS) {
      const d = deriveRoom(SEED, id);
      const p = purchasingPage(d);
      const card = leverSummary(d).levers.find((l) => l.id === 'purchasing');
      expect(p.priceLeg, id).toBe(d.inv.priceLeg);
      expect(card.big.value.replace(/[$,]/g, ''), id).toBe(String(Math.round(Math.max(0, p.priceLeg))));
      const raised = d.inv.byVendor.filter((v) => v.leg > 0.5).length;
      expect(p.title, id).toBe(raised === 0 ? 'Supplier prices held steady these 4 weeks' : raised === 1 ? `${d.inv.byVendor[0].vendor} raised their prices` : `${raised} suppliers raised their prices`);
    }
  });

  it('one number per bar, the biggest few only; at most two emails, each with the invoice prices', () => {
    const d = deriveRoom(SEED, 'oakland');
    const p = purchasingPage(d);
    expect(p.bars.length).toBeLessThanOrEqual(BARS_SHOWN);
    expect(p.bars.map((b) => b.value)).toEqual(p.risers.slice(0, BARS_SHOWN).map((r) => r.priceLeg));
    expect(p.calls.length).toBeLessThanOrEqual(CALLS_MAX);
    for (const [i, m] of p.drafts.entries()) {
      const r = p.calls[i];
      expect(m.vendor).toBe(r.vendor);
      expect(m.body).toContain(`$${r.p0.toFixed(2)} to $${r.p1.toFixed(2)}`);
      expect(m.body).toContain(d.profile.name);
    }
  });

  it('what asking for the old price back could add is Estimated, never Observed: it assumes a share comes back', () => {
    for (const id of ROOMS) {
      const vendor = deriveRoom(SEED, id).candidates.filter((c) => c.kind === 'vendor');
      expect(vendor.length, id).toBeGreaterThan(0);
      for (const c of vendor) expect(c.claim, `${id} ${c.id}`).toBe('est');
    }
  });

  it('an email with no room name or manager still reads', () => {
    const r = { vendor: 'Metro', item: 'Beef', unit: 'lb', p0: 5, p1: 6, pct: 20, q1: 40 };
    expect(vendorEmail(r, {}).body).toMatch(/Thanks,\nPurchasing, our restaurant$/);
  });
});

describe('Supplier prices on a room on its own data', () => {
  it('nothing entered: the page is held behind its empty state, never the sample’s lines', () => {
    const d = ownRoom({});
    expect(d.inv.invoices).toEqual([]);
    expect(leverGate('purchasing', d)).toMatchObject({ kind: 'invoices', needs: ['invoice lines'] });
  });

  it('one price per item: a price on file, not a change, so nothing is counted and the page asks for a later invoice', () => {
    const d = ownRoom({ invoices: INVOICES });
    const p = purchasingPage(d);
    expect(p.rows).toEqual([]);
    expect(p.onFile).toBe(1);
    expect([p.priceLeg, p.mixLeg, p.before, p.after]).toEqual([0, 0, 0, 0]);
    expect(leverGate('purchasing', d)?.needs).toEqual(['a later invoice for the same items']);
  });

  it('two invoices for an item: the first becomes the 28 days before, so both parts are real', () => {
    const later = { ...INVOICES[0], unit_price: 6.6, qty: 44 };
    const d = ownRoom({ invoices: [INVOICES[0], later, { item: 'Butter', unit: 'lb', vendor: 'Dairy Co', unit_price: 4, qty: 10 }] });
    expect(leverGate('purchasing', d)).toBeNull();
    const p = purchasingPage(d);
    expect(p.rows.map((r) => r.item)).toEqual(['Ground beef']);
    expect(p.onFile).toBe(1);
    const [beef] = p.rows;
    expect([beef.p0, beef.q0, beef.p1, beef.q1]).toEqual([5.5, 40, 6.6, 44]);
    expect(p.priceLeg).toBeCloseTo(1.1 * 44, 6);
    expect(p.mixLeg).toBeCloseTo(4 * 5.5, 6);
    expect(p.before + p.priceLeg + p.mixLeg).toBeCloseTo(p.after, 6);
    expect(p.title).toBe('Metro Meats raised their prices');
    expect(p.sampleLines).toBe(false);
    expect(JSON.stringify(p)).not.toMatch(/Bay Fish|Valley Greens|salmon|romaine/i);
  });

  it('a 20% rise on its own invoices is the room’s own finding, Estimated', () => {
    const later = { ...INVOICES[0], unit_price: 6.6, qty: 44 };
    const d = ownRoom({ invoices: [INVOICES[0], later] });
    const own = d.candidates.find((c) => c.id === 'own-vendor');
    expect(own).toMatchObject({ kind: 'vendor', claim: 'est' });
    expect(purchasingPage(d).calls.map((r) => r.item)).toEqual(['Ground beef']);
  });

  it('a single-price line never shows up as money: invoiceStats leaves it out of every sum', () => {
    const s = invoiceStats([{ item: 'A', vendor: 'V', unit: 'lb', p0: 3, p1: 3, q0: 0, q1: 10, added: true }]);
    expect(s.invoices[0]).toMatchObject({ compared: false, priceLeg: 0, mixLeg: 0, total: 0 });
    expect(s.byVendor).toEqual([]);
  });

  it('typed or uploaded in one list: the same item on two dates is a price move, read in date order', () => {
    const empty = ownRoom({}).room;
    const now = new Date('2026-12-01T12:00:00Z');
    const raw = [
      { item: 'Ground beef', vendor: 'Metro Meats', unit: 'lb', unit_price: '6.60', qty: '44', date: '11/28' },
      { item: 'Ground beef', vendor: 'Metro Meats', unit: 'lb', unit_price: '5.50', qty: '40', date: '2026-10-31' },
    ];
    const res = validate('invoices', raw, empty, null, { now });
    expect(res.errors).toBe(0);
    expect(res.rows.map((r) => r.date)).toEqual(['2026-11-28', '2026-10-31']);
    const d = ownRoom({ invoices: res.rows });
    const [beef] = purchasingPage(d).rows;
    expect([beef.p0, beef.q0, beef.p1, beef.q1, beef.lines]).toEqual([5.5, 40, 6.6, 44, 2]);
    expect(leverGate('purchasing', d)).toBeNull();
  });

  it('the same item twice with no date, or on the same date, is still refused, and says how to fix it', () => {
    const empty = ownRoom({}).room;
    const line = { item: 'Butter', unit_price: '4', qty: '10' };
    const undated = validate('invoices', [line, { ...line, unit_price: '4.4' }], empty, null);
    expect(undated.errors).toBe(1);
    expect(undated.issues.find((x) => x.level === 'error').msg).toMatch(/give each line its date/);
    const same = validate('invoices', [{ ...line, date: '2026-11-01' }, { ...line, date: 'Nov 1' }], empty, null, { now: new Date('2026-12-01T12:00:00Z') });
    expect(same.errors).toBe(1);
    expect(validate('invoices', [{ ...line, date: 'someday' }], empty, null).errors).toBe(1);
  });
});
