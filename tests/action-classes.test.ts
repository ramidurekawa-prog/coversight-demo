// Every saved decision has a class, and the class names the permission a role
// needs to write it (release record B1.6). A key added without a class fails
// here, and so does a role that writes a class it does not hold.
import { beforeEach, describe, expect, it } from 'vitest';

import { ACTION_CLASSES, ACTION_KEYS, CLASS_RULES, HELD_KEY_NAMES, KEY_PEOPLE, permissionFor, saveAction } from '../server/actions';
import type { Db } from '../server/db/client';
import { users } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { can, PERMISSIONS, ROLES } from '../lib/auth/roles.js';
import { freshDb } from './helpers/db';

type Spec = { scope: string; class?: string; anyMember?: boolean; writers?: readonly string[] };
const specs = Object.entries(ACTION_KEYS) as [string, Spec][];
const ofClass = (c: string) => specs.filter(([, s]) => s.class === c).map(([k]) => k).sort();

describe('every action key is classified', () => {
  it('has one of the known classes', () => {
    for (const [key, spec] of specs) expect(ACTION_CLASSES as readonly string[], key).toContain(spec.class);
  });

  it('every class has a rule, and every rule names a permission the one list knows', () => {
    expect(Object.keys(CLASS_RULES).sort()).toEqual([...ACTION_CLASSES].sort());
    for (const [c, rule] of Object.entries(CLASS_RULES)) {
      if (rule.permission === null) expect(c).toBe('preference');
      else { expect(Object.keys(PERMISSIONS), c).toContain(rule.permission); expect(rule.says.length, c).toBeGreaterThan(10); }
    }
  });

  it('a person key is a preference and a preference is a person key; the books are group keys', () => {
    for (const [key, spec] of specs) expect(spec.class === 'preference', key).toBe(spec.scope === 'person');
    for (const key of ofClass('finance')) expect((ACTION_KEYS as Record<string, Spec>)[key]!.scope, key).toBe('group');
  });

  it('the classes hold the keys we expect', () => {
    // PR 121's keys, classified when main was merged in: what kind of place, a planned test, industry figures and the owner's yes to sharing are policy.
    // 'data.ai' (2026-12-21): the owner's yes or no to AI reading the group's data; owners only.
    expect(ofClass('policy')).toEqual(['autonomy', 'brain.format', 'brain.switchback', 'data.ai', 'fences', 'industry.entries', 'network.share']);
    expect(ofClass('staffing-approval')).toEqual(['approvals', 'labour.roster', 'service.night']);
    expect(ofClass('finance')).toEqual(['accountant.calendar', 'billing', 'billing.books', 'billing.paid', 'glmap']);
    expect(ofClass('pricing')).toEqual(['brain.bonus', 'menu.deals', 'menu.lab', 'pricing']);
    expect(ofClass('proof')).toEqual(['forecast.decisions', 'kitchen.trials', 'sous.calls']);
  });

  it('only what a person tells Sous skips the class rule', () => {
    // Changed on purpose (review 2026-12-04): 'brain.signals' is no longer here. The tap log orders the room's moves for
    // everyone and is saved as a whole list, so an accountant could replace it; it now needs 'room.write' like other work.
    expect(specs.filter(([, s]) => s.anyMember).map(([k]) => k).sort()).toEqual(['sous', 'sous.learn', 'sous.notes']);
    for (const [key, spec] of specs) expect(permissionFor(key), key).toBe(spec.anyMember ? null : CLASS_RULES[spec.class as keyof typeof CLASS_RULES].permission);
  });

  it('every key says how a role that is not given people reads it: held back, by its own rule, or as stored with why', () => {
    // A key added to ACTION_KEYS without a line here fails (and so does a line for a key that is gone).
    expect(Object.keys(KEY_PEOPLE).sort()).toEqual(Object.keys(ACTION_KEYS).sort());
    for (const [key, [how, why]] of Object.entries(KEY_PEOPLE)) {
      expect(['held', 'own', 'open'], key).toContain(how);
      expect(why.length, key).toBeGreaterThan(20);
      // 'held' means the one table: a key cannot say it is held without a rule there, or have a rule and say otherwise.
      expect(how === 'held', key).toBe(HELD_KEY_NAMES.includes(key));
    }
    // The keys with a rule of their own, so one cannot be moved to 'open' without this failing.
    expect(Object.entries(KEY_PEOPLE).filter(([, [how]]) => how === 'own').map(([k]) => k).sort()).toEqual(['brain.bonus', 'labour.roster', 'sous.calls', 'sous.notes', 'sous.thread', 'staff.notes']);
    // A person or group key is never in the table: it shapes room keys only.
    for (const key of HELD_KEY_NAMES) expect((ACTION_KEYS as Record<string, Spec>)[key]!.scope, key).toBe('room');
  });

  it('no key keeps a hand-written list of roles: pricing reads the owner permission', () => {
    expect((ACTION_KEYS as Record<string, Spec>).pricing!.writers).toEqual(PERMISSIONS['group.own']);
  });
});

describe('who may write each class', () => {
  let db: Db;
  let orgId: string;
  const as = (role: string, rooms: string[] | null = null) => ({ orgId, userId: 'u1', role: role as never, rooms });
  const save = (role: string, key: string, value: unknown, rooms: string[] | null = null) =>
    saveAction(db, as(role, rooms), { roomId: 'oakland', key, value });
  const at = '2026-12-03T10:00:00.000Z';
  /** One valid value per class, for a key with no rule of its own. */
  const sample: Record<string, [string, unknown]> = {
    'room-data': ['ideas', [{ id: 'i1', title: 'Try a shorter lunch menu', at }]],
    work: ['findings', { f1: at }],
    'staffing-approval': ['approvals', { a1: { at } }],
    proof: ['forecast.decisions', { costs: { shortHour: 40, idleHour: 20 } }],
    pricing: ['menu.lab', { keepOrders: 0.9 }],
    finance: ['accountant.calendar', { calendar: '445' }],
    preference: ['labour.view', 'gm'],
  };

  beforeEach(async () => {
    db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'U', email: 'u@x.co' });
    orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  });

  it('the samples cover every class but policy, which tests/policy-roles.test.ts covers', () => {
    expect([...Object.keys(sample), 'policy'].sort()).toEqual([...ACTION_CLASSES].sort());
    for (const [c, [key]] of Object.entries(sample)) expect((ACTION_KEYS as Record<string, Spec>)[key]!.class, key).toBe(c);
  });

  it('an accountant keeps the books and writes nothing else in a room', async () => {
    for (const c of ['room-data', 'work', 'staffing-approval', 'proof', 'pricing']) {
      const [key, value] = sample[c]!;
      await expect(save('accountant', key, value), key).rejects.toMatchObject({ status: 403 });
    }
    await expect(save('accountant', 'queue', { done: {}, refused: {} })).rejects.toMatchObject({ status: 403 });
    await expect(save('accountant', 'service.night', { date: '2026-12-03', answer: 'yes', at: '17:00' })).rejects.toMatchObject({ status: 403 });
    await save('accountant', ...sample.finance!);
    await save('accountant', ...sample.preference!);
  });

  it('the tap log is the room’s work: an accountant cannot replace it, a floor manager still taps (review 2026-12-04)', async () => {
    const forged = Array.from({ length: 30 }, (_, i) => ({ id: `do:plan:forged-${i}`, topic: 'labor', kind: 'other', act: 'aside', at: new Date(Date.parse(at) + i * 6e4).toISOString() }));
    const real = [{ id: 'do:plan:ot', topic: 'labor', kind: 'other', act: 'approved', at }];
    await save('floor', 'brain.signals', real, ['oakland']);
    await expect(save('accountant', 'brain.signals', forged)).rejects.toMatchObject({ status: 403, message: CLASS_RULES.work.says });
    expect(permissionFor('brain.signals')).toBe('room.write');
    for (const role of ROLES) {
      const rooms = can(role, 'rooms.all') ? null : ['oakland'];
      if (can(role, 'room.write')) await expect(save(role, 'brain.signals', real, rooms), role).resolves.toMatchObject({ value: real });
      else await expect(save(role, 'brain.signals', real, rooms), role).rejects.toMatchObject({ status: 403 });
    }
  });

  it('an accountant can still tell Sous something and set a ticket aside', async () => {
    await save('accountant', 'sous.notes', [{ id: 'n1', text: 'Close the books on the 5th', at, by: 'U' }]);
    await save('accountant', 'sous.learn', [{ topic: 'books', id: 'm1', at }]);
    await save('accountant', 'sous', { 'books:1': { at, how: 'dismissed', sig: 's', title: 'A ticket' } });
  });

  it('every role that works in a room writes its records, work, approvals and trials as before', async () => {
    for (const role of ROLES.filter((r) => can(r, 'room.write'))) {
      for (const c of ['room-data', 'work', 'staffing-approval', 'proof']) {
        const [key, value] = sample[c]!;
        await expect(save(role, key, value, can(role, 'rooms.all') ? null : ['oakland']), `${role} ${key}`).resolves.toMatchObject({ value });
      }
    }
  });

  /* Changed on purpose (founder decision, 2026-12-08): the Menu's pricing settings and deals set what guests pay, so
     like a room's price limit only its policy writers save them. A floor manager used to; now refused. */
  it('menu settings and deals are saved by the policy writers only', async () => {
    for (const role of ROLES.filter((r) => can(r, 'room.write'))) {
      for (const [key, value] of [sample.pricing!, ['menu.deals', []] as const]) {
        const rooms = can(role, 'rooms.all') ? null : ['oakland'];
        if (can(role, 'policy.write')) await expect(save(role, key, value, rooms), `${role} ${key}`).resolves.toMatchObject({ value });
        else await expect(save(role, key, value, rooms), `${role} ${key}`).rejects.toMatchObject({ status: 403 });
      }
    }
  });

  it('a room role cannot write the books, and stays inside its own rooms', async () => {
    for (const role of ['regional', 'gm', 'floor']) {
      await expect(save(role, ...sample.finance!, ['oakland']), role).rejects.toMatchObject({ status: 403 });
      await expect(save(role, ...sample.work!, ['berkeley']), role).rejects.toMatchObject({ status: 403 });
    }
  });

  it('industry figures are a group key: who the list says may write it is who can, and the refusal says so (review 2026-12-04)', async () => {
    const entry = [{ id: 'w1', series: 'wage.floor.CA', period: '2026', value: 16.5, asOf: '2026-12-01', at }];
    const writers = (ACTION_KEYS as Record<string, Spec>)['industry.entries']!.writers!;
    for (const role of ROLES) {
      const rooms = can(role, 'rooms.all') ? null : ['oakland'];
      if (writers.includes(role)) await expect(save(role, 'industry.entries', entry, rooms), role).resolves.toMatchObject({ value: entry });
      // One refusal for everyone else, and it names the roles that can: never "a GM can" said to a GM.
      else await expect(save(role, 'industry.entries', entry, rooms), role).rejects.toMatchObject({ status: 403, message: 'Only an owner or admin can enter industry figures.' });
    }
    expect([...writers].sort()).toEqual([...PERMISSIONS['group.manage']].sort());
  });

  it('every role saves its own preference, and a role the list does not know saves nothing else', async () => {
    for (const role of ROLES) await save(role, ...sample.preference!, can(role, 'rooms.all') ? null : ['oakland']);
    await expect(save('viewer', ...sample.work!, ['oakland'])).rejects.toMatchObject({ status: 403 });
    await expect(save('viewer', ...sample['room-data']!, ['oakland'])).rejects.toMatchObject({ status: 403 });
  });
});
