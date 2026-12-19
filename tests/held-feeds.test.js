// A written finding is held while the feed it rests on is not current
// (release record B4.3b3 point 5): delivery prices on delivery statements,
// void and comp rules on the register's exceptions, vendor calls on invoices.
// The server's approval check reads the same `blocked` (refuseFinding in
// server/tasks.ts), so a held finding can never become a task either.
import { describe, expect, it } from 'vitest';

import { applyInputs } from '../lib/data/apply.js';
import { KIND_NEEDS, deriveRoom } from '../lib/data/model.js';
import { buildSeed } from '../lib/data/seed.js';
import { CHANNELS, entry, toastSummary } from './helpers/own-rooms.js';

const find = (d, kind) => d.candidates.find((c) => c.kind === kind);

describe('written findings carry the feed they rest on', () => {
  it('every markup, void, comp and vendor finding names its input; nothing in the sample is held by it', () => {
    const ds = buildSeed();
    for (const id of Object.keys(ds.rooms)) {
      const d = deriveRoom(ds, id);
      for (const c of d.candidates.filter((x) => KIND_NEEDS[x.kind])) {
        expect(c.needs, `${id}/${c.id}`).toBeTruthy();
        // the sample's delivery statements, register and invoices are all current
        if (c.needs === KIND_NEEDS[c.kind]) expect(c.blocked ?? null, `${id}/${c.id}`).toBeNull();
      }
    }
  });

  it('delivery prices are held when the statements go stale, and leave the plan', () => {
    const ds = buildSeed();
    ds.rooms.oakland = { ...ds.rooms.oakland, feeds: { ...ds.rooms.oakland.feeds, 'Delivery statements': ['stale', '5 weeks ago', 0, 'No payout since September.'] } };
    const d = deriveRoom(ds, 'oakland');
    const c = find(d, 'markup');
    expect(c.blocked).toMatch(/Needs current delivery statements \(last 5 weeks ago\)/);
    expect(d.plan.chosen.has(c.id)).toBe(false);
  });

  it('a void rule is held while the register feed is stale', () => {
    const ds = buildSeed();
    ds.rooms.oakland = { ...ds.rooms.oakland, feeds: { ...ds.rooms.oakland.feeds, Toast: ['stale', '3 days ago', 0, 'The sync stopped.'] } };
    expect(find(deriveRoom(ds, 'oakland'), 'voids').blocked).toMatch(/Needs current toast/);
  });

  it('a Toast room holds delivery prices until its statements are entered', () => {
    const toastRoom = (more = {}) => deriveRoom(applyInputs(buildSeed(), { oakland: { toast: entry([toastSummary()]), ...more } }), 'oakland');
    expect(find(toastRoom(), 'markup').blocked).toMatch(/delivery statements/);
    expect(find(toastRoom({ channels: entry(CHANNELS) }), 'markup')?.blocked ?? null).toBeNull();
  });
});
