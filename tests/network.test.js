import { describe, expect, it } from 'vitest';

import { casebook, NETWORK } from '../lib/ai/casebook.js';
import { callBrief } from '../lib/ai/mise.js';
import { MIN_LOCATIONS, likeness, playbook, playbookFacts, playbookSay } from '../lib/ai/network.js';
import { PRIVATE_LEVERS, decisionRecords, moveKind, shareable, situationOf } from '../lib/ai/record.js';
import { deriveRoom } from '../lib/data/model.js';
import { SEED } from '../lib/data/seed.js';

const d = deriveRoom(SEED, 'oakland');
const book = casebook(d, {});
const records = decisionRecords(d, book);
const shared = shareable(records);
/** A pool of `groups` groups with `per` rooms each, all like Oakland, all sharing Oakland's records. */
const poolOf = (groups, per, situation = situationOf(d)) => Array.from({ length: groups }, (_, g) => Array.from({ length: per }, (_, l) => ({ group: `g${g}`, location: `g${g}:${l}`, situation, records: shared }))).flat();

describe('the decision record', () => {
  it('is one shape for every lever, built from the room’s own casebook', () => {
    expect(records.length).toBeGreaterThan(0);
    for (const r of records) {
      expect(r).toMatchObject({ v: 'record-1', situation: { industry: 'restaurant', format: 'full_service', size: expect.any(String), state: 'CA' } });
      expect(['tested', 'set_aside']).toContain(r.done);
    }
    expect(records.every((r) => book.cases.some((c) => c.title === r.title) || r.done === 'set_aside')).toBe(true);
  });

  it('keeps money as a share of weekly sales, never dollars', () => {
    const r = records.find((x) => x.title === 'Pull Thursday prep start back to 8:00');
    expect(r.est).toBeCloseTo(130 / d.week.net, 4);
    expect(r.measured.point).toBeCloseTo(112 / d.week.net, 4);
  });

  it('leaves the group with nothing that names the restaurant, its people, dishes or dollars', () => {
    const text = JSON.stringify(shared);
    for (const word of ['Oakland', 'Rosewood', 'Telegraph', 'Marcus', 'Maria', 'Thursday prep', 'oakland']) expect(text).not.toContain(word);
    for (const r of shared) expect(Object.keys(r).sort()).toEqual(expect.arrayContaining(['lever', 'situation', 'done']));
    expect(shared.every((r) => !('title' in r))).toBe(true);
  });

  it('never shares a price-setting lever (antitrust)', () => {
    expect(records.some((r) => PRIVATE_LEVERS.includes(r.lever))).toBe(true);
    expect(shared.some((r) => PRIVATE_LEVERS.includes(r.lever))).toBe(false);
  });

  it('names the kind of move in standard words', () => {
    expect(moveKind('Trim Tuesday close, back of house, by 6 hours')).toBe('cut');
    expect(moveKind('Pull Thursday prep start back to 8:00')).toBe('move');
    expect(moveKind('Something new')).toBe('other');
  });
});

describe('restaurants like yours', () => {
  it('compares only the same kind of place within one size band', () => {
    const a = situationOf(d);
    expect(likeness(a, a)).toBe(3);
    expect(likeness(a, { ...a, format: 'cafe' })).toBeNull();
    expect(likeness(a, { ...a, size: 's1' })).toBeNull();
    expect(likeness(a, { ...a, state: 'NY' })).toBe(2);
  });

  it('says not yet below the network floor, and shows no entry', () => {
    const p = playbook(poolOf(NETWORK.groups - 1, 10), situationOf(d));
    expect(p.on).toBe(false);
    expect(p.levers).toEqual({});
  });

  it('once the floor is met, gives counts per lever from other groups only', () => {
    const pool = poolOf(NETWORK.groups + 1, 4);
    const p = playbook(pool, situationOf(d), { group: 'g0' });
    expect(p.on).toBe(true);
    expect(p.similar.groups).toBe(NETWORK.groups);
    expect(p.levers.Labour.locations).toBe(NETWORK.groups * 4);
    expect(p.levers.Menu).toBeUndefined();
    expect(playbookSay(p.levers.Labour)).toMatch(/restaurants like yours/);
  });

  it('hides a lever until enough similar restaurants tested it', () => {
    const big = poolOf(NETWORK.groups, 4, { ...situationOf(d), format: 'bar' });
    const few = poolOf(1, MIN_LOCATIONS - 1).map((p) => ({ ...p, group: 'x' }));
    const p = playbook([...big, ...few], situationOf(d));
    expect(p.on).toBe(true);
    expect(p.levers).toEqual({});
  });

  it('reaches the move’s brief and Sous, without becoming this room’s estimate', () => {
    const p = playbook(poolOf(NETWORK.groups + 1, 4), situationOf(d), { group: 'g0' });
    const b2 = casebook(d, { playbook: p });
    const k = b2.consultants.find((x) => x.lever === 'Labour');
    expect(k.network).toBe(p.levers.Labour);
    const brief = callBrief({ id: 'm', topic: 'labor', title: 'Cut a server', value: '$200' }, d, k);
    expect(brief.elsewhere.text).toBe(playbookSay(p.levers.Labour));
    expect(brief.worth.value).toBe('$200');
    expect(playbookFacts(p).map((f) => f.id)).toContain('network:labour');
    expect(b2.network.on).toBe(true);
  });
});
