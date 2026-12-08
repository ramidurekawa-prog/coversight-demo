// Search finds a page by what it is about, not only by its name: "saved" leads
// to Proof (simulated user test #51, 2026-12-08). Nothing new is searched: only
// the lines each page's agent strip already shows (its job and its questions).
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));

import { entries, searchEntries } from '../components/command.jsx';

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
