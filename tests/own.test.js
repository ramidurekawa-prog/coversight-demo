// A number that is not the restaurant's own is never shown as if it were:
// the top bar's tag comes from provenance(), and a real room keeps the tag
// until none of it stands on sample structure.
import { describe, expect, it } from 'vitest';

import { applyInputs } from '../lib/data/apply.js';
import { deriveRoom } from '../lib/data/model.js';
import { provenance } from '../lib/data/own.js';
import { buildSeed } from '../lib/data/seed.js';

describe('whose numbers are on screen', () => {
  it('the sample group says sample', () => {
    expect(provenance(deriveRoom(buildSeed(), 'oakland'), { sample: true })).toMatchObject({ state: 'sample', label: 'Sample data' });
  });

  it('a real room with no data of its own says every number is from the sample', () => {
    const p = provenance(deriveRoom(buildSeed(), 'oakland'), { sample: false });
    expect(p).toMatchObject({ state: 'none', label: 'Sample numbers', kinds: [] });
    expect(p.why).toMatch(/no data of its own/);
  });

  it('a real room with some of its own data still says the rest is sample, and names what is theirs', () => {
    const ds = applyInputs(buildSeed(), { oakland: { waste: { rows: [{ item: 'Salmon fillet', qty: 2, reason: 'trim', date: '2026-10-20' }] } } });
    const p = provenance(deriveRoom(ds, 'oakland'), { sample: false });
    expect(p).toMatchObject({ state: 'part', label: 'Partly sample numbers', kinds: ['waste'] });
    expect(p.why).toMatch(/Everything else on this room is still from the sample/);
    // Another room of the same group, untouched, is still all sample.
    expect(provenance(deriveRoom(ds, 'berkeley'), { sample: false }).state).toBe('none');
  });

  it('never claims a real room is all its own (that needs B3.1)', () => {
    const every = Object.fromEntries(['profile', 'recipes', 'invoices', 'counts', 'waste', 'channels', 'exceptions'].map((k) => [k, { rows: [] }]));
    const d = { inputs: every };
    expect(['none', 'part']).toContain(provenance(d, { sample: false }).state);
  });
});
