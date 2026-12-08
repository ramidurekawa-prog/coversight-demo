import { describe, expect, it } from 'vitest';

import { casebook, NETWORK } from '../lib/ai/casebook.js';
import { callBrief } from '../lib/ai/mise.js';
import { MIN_LOCATIONS, likeness, playbook, playbookFacts, playbookSay } from '../lib/ai/network.js';
import { EXEC_STATES, PRIVATE_LEVERS, RECORD_VERSION, SHARED_FIELDS, decisionRecords, execState, moveKind, notMade, shareable, situationOf } from '../lib/ai/record.js';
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
    expect(r.est).toBeCloseTo(390 / d.week.net, 4); // the packet's $390 estimate and $336 measured, at the sample's volume
    expect(r.measured.point).toBeCloseTo(336 / d.week.net, 4);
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

describe('done or not, on the record', () => {
  it('says whether each change was made, as one standard word', () => {
    for (const r of records) expect(EXEC_STATES).toContain(r.exec);
    for (const r of shared) expect(EXEC_STATES).toContain(r.exec);
    expect(SHARED_FIELDS).toContain('exec');
    // Nothing ties the sample's cases to a task, so none claims to be confirmed.
    expect(records.every((r) => r.exec === 'unknown')).toBe(true);
  });

  it('reads it from the task an approval left behind, joined on the repriced dish', () => {
    const wins = [{ id: 'w1', roomId: 'oakland', lever: 'menu_margin', dish: 'salmon', title: 'Raise salmon $2', status: 'verified', method: 'diff_in_diff', estCents: 9000, pointCents: 8000, lowCents: 6000, bookedCents: 6000, startedAt: '2026-08-01', closedAt: '2026-09-01' }];
    const b = casebook(d, { windows: wins, today: '2026-10-27' });
    const task = (status) => [{ id: 't1', roomId: 'oakland', approvalId: 'price:salmon:31', title: 'Raise salmon', status, expect: { type: 'price' }, createdAt: '2026-07-30T00:00:00Z' }];
    const exec = (tasks) => decisionRecords(d, b, { tasks }).find((r) => r.title === 'Raise salmon $2').exec;
    expect(exec([])).toBe('unknown');
    expect(exec(task('open'))).toBe('waiting');
    expect(exec(task('verified'))).toBe('confirmed');
    expect(exec(task('mismatch'))).toBe('contradicted');
    // Another room's task never answers for this one.
    expect(exec(task('verified').map((t) => ({ ...t, roomId: 'berkeley' })))).toBe('unknown');
  });

  it('lets only a standard word leave the group, and reads an older record as unknown', () => {
    const odd = shareable([{ ...records.find((r) => !PRIVATE_LEVERS.includes(r.lever)), exec: 'Marcus did it on Tuesday' }])[0];
    expect(odd.exec).toBe('unknown');
    const old = { v: RECORD_VERSION, lever: 'Labour', done: 'tested', ending: 'verified' };
    expect(execState(old)).toBe('unknown');
    expect(notMade(old)).toBe(false);
    expect(notMade({ ...old, exec: 'not_seen' })).toBe(true);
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

  it('counts a result as held only when nothing says the change was not made', () => {
    const base = playbook(poolOf(NETWORK.groups + 1, 4), situationOf(d), { group: 'g0' }).levers.Labour;
    expect(base.held).toBeGreaterThan(0);
    expect(base.unconfirmed).toBe(0);
    const withExec = (exec) => poolOf(NETWORK.groups + 1, 4).map((p) => ({ ...p, records: p.records.map((r) => ({ ...r, exec })) }));
    for (const exec of ['not_seen', 'contradicted', 'waiting']) {
      const e = playbook(withExec(exec), situationOf(d), { group: 'g0' }).levers.Labour;
      // Tested, not confirmed: still counted as tested, but neither a result that held nor one that did not.
      expect(e.tested).toBe(base.tested);
      expect(e.reads).toBe(base.reads - base.held);
      expect(e.held).toBe(0);
      expect(e.unconfirmed).toBe(base.held);
      expect(e.typical).toBeNull();
      expect(playbookSay(e)).toMatch(/never confirmed/);
    }
    // The sentence never counts an unconfirmed result in the total it then says it left out.
    const e = { lever: 'Labour', area: 'labor', locations: 3, tested: 3, reads: 2, held: 2, unconfirmed: 1, reversed: 0, typical: null };
    expect(playbookSay(e)).toBe('At 3 restaurants like yours, 2 of 2 clear results in labor held up. 1 more was tested but the change was never confirmed, so it is not counted.');
    expect(playbookSay({ ...e, reads: 0, held: 0, unconfirmed: 3 })).toBe('3 changes in labor at 3 restaurants like yours. None has a clear result yet. 3 were tested but the change was never confirmed, so they are not counted.');
    // One of three held results unconfirmed: two of two held, not two of three.
    const mixed = poolOf(NETWORK.groups + 1, 4).map((p, i) => ({ ...p, records: p.records.map((r) => ({ ...r, exec: i % 2 ? 'not_seen' : 'confirmed' })) }));
    const m = playbook(mixed, situationOf(d), { group: 'g0' }).levers.Labour;
    expect(m.unconfirmed).toBeGreaterThan(0);
    expect(m.reads + m.unconfirmed).toBe(base.reads);
    expect(m.held + m.unconfirmed).toBe(base.held);
    const sure = playbook(withExec('confirmed'), situationOf(d), { group: 'g0' }).levers.Labour;
    expect(sure.held).toBe(base.held);
    expect(sure.confirmed).toBe(base.held);
    // Records shared before the field existed carry no `exec` and count as they did.
    const older = poolOf(NETWORK.groups + 1, 4).map((p) => ({ ...p, records: p.records.map(({ exec, ...r }) => r) }));
    expect(playbook(older, situationOf(d), { group: 'g0' }).levers.Labour.held).toBe(base.held);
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
