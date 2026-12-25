// Search finds a page by what it is about, not only by its name: "saved" leads
// to Proof (simulated user test #51, 2026-12-08). Nothing new is searched: only
// the lines each page's agent strip already shows (its job and its questions).
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));

import { contentEntries, entries, searchEntries } from '../components/command.jsx';

const ids = (q) => searchEntries(entries(), q.toLowerCase().split(/\s+/)).map((e) => e.id);

describe('search or jump to', () => {
  it('"saved" and "proof" lead to Proof', () => {
    expect(ids('saved')[0]).toBe('proof');
    expect(ids('saved')).toContain('accountant');
    expect(ids('proof')[0]).toBe('proof');
  });
  it('a page found by its name still comes before one found by what it says', () => {
    expect(ids('labor')[0]).toBe('labour');
  });
  it('a page found by what it is about shows that line, not its menu group', () => {
    const hit = searchEntries(entries(), ['saved']).find((e) => e.id === 'proof');
    expect(hit.found).toBe(true);
    expect(hit.hint).toMatch(/savings/);
  });
  it('a page\'s own search words count as its name (Giveaways by "comps")', () => {
    expect(ids('comps')[0]).toBe('controls');
  });
  it('nonsense finds nothing', () => {
    expect(ids('zzqx')).toEqual([]);
  });
});

describe('search finds what is in the room, not only page names', async () => {
  const { buildSeed } = await import('../lib/data/seed.js');
  const { deriveRoom } = await import('../lib/data/model.js');
  const d = deriveRoom(buildSeed(), 'oakland');
  const find = (q, role = 'owner') => searchEntries(entries(), q.toLowerCase().split(/\s+/), contentEntries(d, role));

  it('a dish opens Menu prices', () => {
    const hit = find('salmon').find((e) => e.kind === 'content' && e.label === 'Grilled Salmon');
    expect(hit).toMatchObject({ id: 'menu', hint: 'Dish · Menu prices' });
  });
  it('a supplier and what it sells open Supplier prices', () => {
    expect(find('bay fish').some((e) => e.label === 'Bay Fish Co.' && e.id === 'purchasing')).toBe(true);
    expect(find('salmon fillet').some((e) => e.label === 'Salmon fillet' && e.id === 'purchasing')).toBe(true);
  });
  it('a finding opens its own page by id', () => {
    const hit = find('ribeye').find((e) => e.id === 'finding');
    expect(hit?.params).toEqual({ id: 'ribeye' });
  });
  it('people are found only by a role that may see names', () => {
    const name = d.staff.people[0].name;
    expect(find(name.split(' ')[0]).some((e) => e.id === 'staff' && e.label === name)).toBe(true);
    expect(find(name.split(' ')[0], 'accountant').some((e) => e.id === 'staff' && e.kind === 'content')).toBe(false);
    expect(find(name.split(' ')[0], 'floor').some((e) => e.id === 'staff' && e.kind === 'content')).toBe(false);
  });
  it('pages still come first, and one letter searches no content', () => {
    expect(find('labor')[0].id).toBe('labour');
    expect(find('s').some((e) => e.kind === 'content')).toBe(false);
  });
  it('adds no figure of its own: a finding reads its own title, the rest carry none', () => {
    for (const e of contentEntries(d, 'owner')) {
      if (e.id === 'finding') expect(e.label).toBe(d.candidates.find((c) => c.id === e.params.id).title);
      else expect(`${e.label} ${e.hint}`).not.toMatch(/\$\d/);
    }
  });
});
