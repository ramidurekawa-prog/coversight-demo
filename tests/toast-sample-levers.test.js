// F54: a room on Toast that began as a copy of the sample (not ownBase) still holds the sample's invoices and
// counts. Supplier prices and Food & drink used wait for its own, on the same rule Lever Check uses, instead of
// showing the sample's lines with a warning.
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));

import { applyInputs } from '../lib/data/apply.js';
import { deriveRoom } from '../lib/data/model.js';
import { buildSeed } from '../lib/data/seed.js';
import { leverNeeds } from '../lib/data/page/summary.js';
import { leverGate } from '../components/screens/lever-empty.jsx';
import { entry, INVOICES, COUNTS, toastSummary } from './helpers/own-rooms.js';

const onToast = (more = {}) => {
  const ds = applyInputs(buildSeed(), { oakland: { toast: entry([toastSummary()]), ...Object.fromEntries(Object.entries(more).map(([k, v]) => [k, entry(v)])) } });
  return deriveRoom(ds, 'oakland');
};

describe('a Toast room begun from the sample', () => {
  it('is on Toast and not on its own base', () => {
    const d = onToast();
    expect(d.room.fromToast).toBeTruthy();
    expect(d.room.ownBase).toBeFalsy();
  });
  it('Supplier prices and Food & drink used wait for its own invoices and counts', () => {
    const d = onToast();
    expect(leverNeeds('purchasing', d)).toEqual(['invoice lines']);
    expect(leverNeeds('inventory', d)).toEqual(['an inventory count']);
    expect(leverGate('purchasing', d)?.kind).toBe('invoices');
    expect(leverGate('inventory', d)?.kind).toBe('counts');
  });
  it('its other lever pages are not gated by this rule', () => {
    const d = onToast();
    for (const p of ['menu', 'controls', 'channels']) expect(leverGate(p, d)).toBeNull();
  });
  it('once its own invoices and counts are in, the pages open', () => {
    const d = onToast({ invoices: INVOICES, counts: COUNTS });
    expect(leverGate('inventory', d)).toBeNull();
    expect(leverNeeds('purchasing', d)).not.toEqual(['invoice lines']);
  });
  it('the sample itself is unchanged', () => {
    const d = deriveRoom(buildSeed(), 'oakland');
    expect(leverNeeds('purchasing', d)).not.toEqual(['invoice lines']);
    expect(leverNeeds('inventory', d)).toEqual([]);
    expect(leverGate('purchasing', d)).toBeNull();
    expect(leverGate('inventory', d)).toBeNull();
  });
});
