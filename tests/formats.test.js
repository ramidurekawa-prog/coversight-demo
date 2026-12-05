// What kind of place are you (lib/ai/formats.js): which levers, pages and
// calls apply per format. Full service keeps everything, so the sample rooms
// do not change; a call is only ready when the room really has the data.
import { describe, expect, it } from 'vitest';

import { CONSULTANTS } from '../lib/ai/casebook.js';
import { CALL_KINDS, FORMAT_NOUN, FORMAT_PROFILES, GRAINS, formatCalls, formatFact, formatProfile, hiddenPagesFor, leversFor, pagesFor, rankByFormat } from '../lib/ai/formats.js';
import { FORMATS } from '../lib/ai/record.js';
import { emptyRoom } from '../lib/data/empty.js';
import { KINDS } from '../lib/data/ingest.js';
import { deriveRoom } from '../lib/data/model.js';
import { reducePeople } from '../lib/data/people.js';
import { SEED, buildSeed } from '../lib/data/seed.js';
import { CV_PAGES } from '../lib/pages.js';

const LEVERS = CONSULTANTS.map((c) => c.lever);
const d = deriveRoom(SEED, 'oakland');
const as = (format) => ({ ...d, profile: { ...d.profile, format } });
const blank = () => {
  const ds = buildSeed();
  ds.rooms.oakland = emptyRoom({ id: 'oakland', name: 'Harbor Grill', short: 'Harbor', seats: 90 });
  ds.proof = ds.proof.filter((p) => p.loc !== 'oakland');
  return deriveRoom(ds, 'oakland');
};

describe('format profiles', () => {
  it('has one for every kind of place, and no others', () => {
    expect(Object.keys(FORMAT_PROFILES).sort()).toEqual(Object.keys(FORMATS).sort());
  });

  it('is well formed: real levers, real input kinds, a known grain, plain titles', () => {
    for (const [id, f] of Object.entries(FORMAT_PROFILES)) {
      expect(f.label).toBe(FORMATS[id]);
      expect(f.blurb).toMatch(/^[A-Z].*\.$/);
      expect(GRAINS[f.grain]).toBeTruthy();
      expect(new Set(f.levers).size).toBe(f.levers.length);
      for (const l of [...f.levers, ...f.lead]) expect(LEVERS).toContain(l);
      for (const l of f.lead) expect(f.levers).toContain(l);
      expect(f.calls.length).toBeGreaterThan(0);
      expect(new Set(f.calls.map((c) => c.id)).size).toBe(f.calls.length);
      for (const c of f.calls) {
        expect(f.levers).toContain(c.lever);
        for (const k of c.needs) { expect(KINDS).toContain(k); expect(CALL_KINDS).toContain(k); }
        expect(c.needs.length + (c.missing ? 1 : 0)).toBeGreaterThan(0);
        for (const s of [c.title, c.missing || '', f.blurb]) { expect(s.replace('15 minutes', '')).not.toMatch(/\d|—|\$/); expect(s).not.toMatch(/[Ll]abour|[Mm]odelled/); }
      }
    }
  });

  it('uses the staffing grain each kind of place works to', () => {
    expect(Object.fromEntries(Object.entries(FORMAT_PROFILES).map(([k, f]) => [k, f.grain]))).toEqual({ full_service: 'service', bar: 'service', quick_service: 'hour', pizza: 'hour', cafe: '15min' });
  });
});

describe('levers and pages', () => {
  it('full service keeps every lever in the usual order, so the sample rooms do not change', () => {
    expect(leversFor(d.profile)).toEqual(LEVERS);
    expect(pagesFor(d.profile)).toEqual(CONSULTANTS.map((c) => c.page));
    expect(hiddenPagesFor(d.profile)).toEqual([]);
    for (const id of ['oakland', 'berkeley', 'walnut']) expect(leversFor(SEED.rooms[id].profile)).toEqual(LEVERS);
  });

  it('a coffee shop has no tables page', () => {
    expect(leversFor({ format: 'cafe' })).not.toContain('Throughput');
    expect(pagesFor({ format: 'cafe' })).not.toContain('throughput');
    expect(hiddenPagesFor({ format: 'cafe' })).toEqual(['throughput']);
  });

  it('a bar leads with the pour and the comps; pizza and counter service with kitchen and labor', () => {
    expect(leversFor({ format: 'bar' }).slice(0, 2)).toEqual(['Inventory', 'Controls']);
    expect(leversFor({ format: 'pizza' }).slice(0, 2)).toEqual(['Kitchen', 'Labour']);
    expect(leversFor({ format: 'quick_service' }).slice(0, 2)).toEqual(['Kitchen', 'Labour']);
  });

  it('only ever names real pages, each lever once', () => {
    for (const id of Object.keys(FORMATS)) {
      const pages = pagesFor({ format: id });
      expect(new Set(pages).size).toBe(pages.length);
      for (const p of [...pages, ...hiddenPagesFor({ format: id })]) expect(CV_PAGES[p]).toBeTruthy();
      expect([...pages, ...hiddenPagesFor({ format: id })].sort()).toEqual(CONSULTANTS.map((c) => c.page).sort());
    }
  });

  it('falls back to full service for an unknown or missing format', () => {
    for (const p of [{ format: 'food_truck' }, {}, null, undefined, 'nonsense']) {
      expect(formatProfile(p).id).toBe('full_service');
      expect(leversFor(p)).toEqual(LEVERS);
    }
    expect(formatProfile('cafe').id).toBe('cafe');
    expect(formatCalls({ ...d, profile: { ...d.profile, format: 'food_truck' } })).toEqual(formatCalls(d));
  });
});

describe('formatCalls', () => {
  it('on the sample Oakland room: ready or needs, never a figure', () => {
    const calls = formatCalls(d);
    expect(calls.map((c) => c.id)).toEqual(FORMAT_PROFILES.full_service.calls.map((c) => `full_service:${c.id}`));
    for (const c of calls) {
      expect(['ready', 'needs']).toContain(c.status);
      expect(Object.keys(c).sort()).toEqual(c.status === 'needs' ? ['id', 'lever', 'needs', 'page', 'status', 'title'] : ['id', 'lever', 'page', 'status', 'title']);
      expect(Object.values(c).every((v) => typeof v === 'string')).toBe(true);
      expect(`${c.title} ${c.needs || ''}`).not.toMatch(/\d|\$|%/);
    }
    // Oakland has sales, guests by hour, recipes, register rows and ticket times on file.
    expect(calls.every((c) => c.status === 'ready')).toBe(true);
  });

  it('says what is missing instead of guessing: Oakland has no waste log', () => {
    expect(d.room.waste).toHaveLength(0);
    const waste = formatCalls(as('cafe')).find((c) => c.id === 'cafe:pastry-waste');
    expect(waste).toMatchObject({ status: 'needs', lever: 'Inventory', page: 'inventory', needs: 'To make this call I need a waste log.' });
    expect(formatCalls(as('cafe')).find((c) => c.id === 'cafe:drink-cost').status).toBe('ready');
  });

  it('a call on data nothing carries yet stays waiting', () => {
    expect(formatCalls(as('pizza')).find((c) => c.id === 'pizza:bake-plan')).toMatchObject({ status: 'needs', needs: expect.stringContaining('pies and slices sold by hour') });
    expect(formatCalls(as('cafe')).find((c) => c.id === 'cafe:peak-coverage').status).toBe('needs');
  });

  it('nothing is ready on a room with no data, in any format', () => {
    const b = blank();
    for (const id of Object.keys(FORMATS)) {
      const calls = formatCalls({ ...b, profile: { ...b.profile, format: id } });
      expect(calls.length).toBe(FORMAT_PROFILES[id].calls.length);
      for (const c of calls) { expect(c.status).toBe('needs'); expect(c.needs).toMatch(/^To make this call I need .+\.$/); }
    }
  });

  it('does not count the sample’s stock as yours once the room is your own', () => {
    const mine = { ...as('bar'), ownData: true, inputs: {} };
    expect(formatCalls(as('bar')).find((c) => c.id === 'bar:pour-cost').status).toBe('ready');
    expect(formatCalls(mine).find((c) => c.id === 'bar:pour-cost')).toMatchObject({ status: 'needs', needs: 'To make this call I need an inventory count and invoice lines.' });
  });
});

describe('formatCalls on a room given without its people (lib/data/people.js)', () => {
  const seen = (role) => reducePeople(SEED, {}, { schedule: role === 'floor' }).base;
  const as = (ds, format) => deriveRoom({ ...ds, rooms: { ...ds.rooms, oakland: { ...ds.rooms.oakland, profile: { ...ds.rooms.oakland.profile, format } } } }, 'oakland');

  it('is not asked for a schedule the stored room has, and is not offered the by-person call', () => {
    for (const role of ['floor', 'accountant']) {
      const ds = seen(role);
      expect(ds.rooms.oakland.peopleHidden, role).toBe(true);
      expect(ds.rooms.oakland.staffShifts, role).toBeUndefined();
      // Counter service has "Crew by hour", made from guests by hour and the schedule: the same answer as the owner gets.
      const full = formatCalls(as(SEED, 'quick_service')), mine = formatCalls(as(ds, 'quick_service'));
      expect(full.find((c) => c.id === 'quick_service:crew-by-hour').status).toBe('ready');
      expect(mine, role).toEqual(full);
      // Full service and a bar have a call made from each person's comps and voids: every other call, unchanged.
      for (const format of ['full_service', 'bar']) {
        const all = formatCalls(as(SEED, format));
        expect(all.some((c) => /:comps-by-/.test(c.id)), format).toBe(true);
        expect(formatCalls(as(ds, format)), `${role} ${format}`).toEqual(all.filter((c) => !/:comps-by-/.test(c.id)));
      }
    }
    // A room whose stored schedule is empty is still asked for one, reduced or not.
    const bare = { ...SEED, rooms: { ...SEED.rooms, oakland: { ...SEED.rooms.oakland, staffShifts: { ...SEED.rooms.oakland.staffShifts, rows: [] } } } };
    const need = (ds) => formatCalls(as(ds, 'quick_service')).find((c) => c.id === 'quick_service:crew-by-hour');
    expect(need(bare)).toMatchObject({ status: 'needs', needs: 'To make this call I need the staff schedule.' });
    expect(need(reducePeople(bare, {}, {}).base)).toEqual(need(bare));
  });
});

describe('formatFact', () => {
  it('is a Sous fact with something to say and something to do, and no figure of its own', () => {
    for (const id of Object.keys(FORMATS)) {
      const f = formatFact(as(id));
      expect(f).toMatchObject({ id: 'know:format', topic: 'know', label: 'Kind of place' });
      for (const k of ['text', 'say', 'todo']) { expect(f[k].length).toBeGreaterThan(10); expect(f[k]).not.toMatch(/—|\$|%|undefined|[Ll]abour/); }
      // The kind of place reads as a noun in the sentence, never the heading dropped in after an article.
      expect(f.text).toContain(`is treated as ${FORMAT_NOUN[id]}`);
      expect(f.say).toContain(`as ${FORMAT_NOUN[id]}.`);
      expect(f.say).not.toMatch(/as an? (counter service|pizza and slices)\b/);
      // The only number a format ever states is its staffing grain.
      expect((`${f.text} ${f.say} ${f.todo}`.match(/\d+/g) || []).every((n) => n === '15')).toBe(true);
    }
  });

  it('says full service changes nothing, and what a coffee shop changes', () => {
    const fs = formatFact(d);
    expect(fs.text).toContain('Oakland is treated as a full-service restaurant, because no other kind of place has been chosen.');
    expect(fs.text).toContain('Every area applies');
    expect(fs.text).toContain('by service');
    const cafe = formatFact(as('cafe'));
    expect(cafe.text).toContain('by 15 minutes');
    expect(cafe.text).toContain('I leave out tables');
    expect(cafe.say).toBe('I treat Oakland as a coffee shop. That puts labor and food and drink used first.');
    expect(formatFact(as('pizza')).say).toMatch(/^I treat Oakland as a pizza shop\. /);
    expect(formatFact(as('quick_service')).say).toMatch(/^I treat Oakland as a counter-service place\. /);
    expect(Object.keys(FORMAT_NOUN).sort()).toEqual(Object.keys(FORMATS).sort());
    expect(cafe.todo).toMatch(/^To make this call I need /);
  });
});

describe('rankByFormat', () => {
  const moves = [
    { id: 'a', topic: 'menu' },
    { id: 'b', topic: 'labor', loop: true },
    { id: 'c', topic: 'seats', source: 'noticed' },
    { id: 'd', topic: 'comps' },
    { id: 'e', topic: 'stock' },
    { id: 'f', topic: 'purchasing', source: 'today' },
    { id: 'g', topic: 'stock' },
    { id: 'h', topic: 'kitchen', learned: { kind: 'worked' } },
    { id: 'i', topic: 'labor' },
  ];
  const ids = (xs) => xs.map((m) => m.id).join('');

  it('changes nothing for full service or an unknown format', () => {
    expect(rankByFormat(moves, {})).toEqual(moves);
    expect(rankByFormat(moves, { format: 'nope' })).toEqual(moves);
    expect(rankByFormat(moves, d.profile)).not.toBe(moves);
  });

  it('puts the lead levers first among suggestions, stably, and never moves anything urgent', () => {
    // bar leads Inventory (stock) then Controls (comps): free slots a,d,e,g,i become e,g,d,a,i.
    expect(ids(rankByFormat(moves, { format: 'bar' }))).toBe('ebcgdfahi');
    const out = rankByFormat(moves, { format: 'bar' });
    for (const i of [1, 2, 5, 7]) expect(out[i]).toBe(moves[i]);
    // cafe leads Labour then Inventory.
    expect(ids(rankByFormat(moves, { format: 'cafe' }))).toBe('ibcegfahd');
  });

  it('keeps every move, once, and copes with nothing', () => {
    for (const id of Object.keys(FORMATS)) expect(ids(rankByFormat(moves, { format: id })).split('').sort().join('')).toBe('abcdefghi');
    expect(rankByFormat(null, { format: 'bar' })).toEqual([]);
    expect(rankByFormat(undefined, {})).toEqual([]);
  });
});
