// One browser, two groups: nothing a group left in browser storage may be
// shown to the next person or the next group (B1.8b).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { OWNER_KEY, TENANT_KEYS, TENANT_PREFIXES, claimStorage, clearTenantStorage, ownerOf } from '../lib/client/tenant-storage.js';

function fakeStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    keys: () => [...m.keys()],
  };
}

const LEFT = {
  'coversight-demo:v2': '{"room":"oakland"}',
  'cv-input-attempts': '{"oakland":{"days":{}}}',
  'cv-input-draft:oakland:days': '[{"date":"2026-11-30","sales":4100}]',
  'cv-input-draft:oakland:recipes': '[]',
  'coversight-demo:meeting:v2:oakland': '{"notes":"private"}',
  'coversight-daily:v1': '{"oakland":{}}',
  'cv-theme': 'dark',
  'cv-nav-open': '{"Levers":true}',
};

describe('browser storage belongs to one person in one group', () => {
  it('the same person in the same group keeps their unsaved work', () => {
    const st = fakeStorage({ ...LEFT, [OWNER_KEY]: 'u1:g1' });
    expect(claimStorage(st, ownerOf({ userId: 'u1' }, { id: 'g1' }))).toBe(false);
    expect(st.getItem('cv-input-draft:oakland:days')).toMatch(/4100/);
  });

  it('another group, another person, or an unstamped browser starts clean; preferences stay', () => {
    for (const [stamp, viewer, org] of [['u1:g1', { userId: 'u1' }, { id: 'g2' }], ['u1:g1', { userId: 'u2' }, { id: 'g1' }], [null, { userId: 'u1' }, { id: 'g1' }], ['u1:g1', null, null]]) {
      const st = fakeStorage(stamp ? { ...LEFT, [OWNER_KEY]: stamp } : { ...LEFT });
      expect(claimStorage(st, ownerOf(viewer, org))).toBe(true);
      expect(st.keys().sort()).toEqual([OWNER_KEY, 'cv-nav-open', 'cv-theme'].sort());
      expect(st.getItem(OWNER_KEY)).toBe(ownerOf(viewer, org));
    }
  });

  it('the browser-only demo that was never stamped keeps its work; nothing is read before the owner is known', () => {
    const st = fakeStorage({ ...LEFT });
    expect(claimStorage(st, ownerOf(null, null))).toBe(false);
    expect(st.getItem('cv-input-draft:oakland:days')).toMatch(/4100/);
    expect(st.getItem(OWNER_KEY)).toBe('local');
    const attempts = readFileSync(new URL('../components/screens/attempts.js', import.meta.url), 'utf8');
    expect(attempts.match(/if \(!storageClaimed\(\)\) return/g)).toHaveLength(2);
  });

  it('signing out leaves nothing of the group behind', () => {
    const st = fakeStorage({ ...LEFT, [OWNER_KEY]: 'u1:g1' });
    expect(clearTenantStorage(st)).toBe(6);
    expect(st.keys().some((k) => /oakland|coversight/.test(k))).toBe(false);
  });

  it('the engine claims storage before it reads it, in both modes, and clears on sign-out', () => {
    const src = readFileSync(new URL('../components/engine.js', import.meta.url), 'utf8');
    const hydrate = src.slice(src.indexOf('async hydrate()'), src.indexOf('dismissNotice()'));
    expect(hydrate.indexOf('claimStorage(window.localStorage, ownerOf(body.viewer, body.org))')).toBeGreaterThan(-1);
    expect(hydrate.indexOf('savedRoom()')).toBeGreaterThan(hydrate.indexOf('claimStorage('));
    const local = src.slice(src.indexOf('function hydrateLocal()'), src.indexOf('export const engine'));
    expect(local.indexOf('savedRoom()')).toBeGreaterThan(local.indexOf('claimStorage('));
    const out = src.slice(src.indexOf('async signOut('));
    expect(out).toMatch(/clearTenantStorage\(window\.localStorage\)/);
  });

  it('every browser store keyed by a room is on the list', () => {
    // Any localStorage key built in components/ or lib/ must be a known tenant key or a known preference.
    // cv-sous-talk (PR 168): whether this device says Sous's answers out loud, a device preference like cv-theme, no group's data.
    const PREFS = ['cv-tools', 'cv-nav-open', 'cv-theme', 'cv.service.view', 'cv.menu.dishView', 'cv-today-layout-v4:', 'cv-portfolio-view', 'cv-today-theme', 'cv-today-font', 'cv-sous-talk', OWNER_KEY];
    const known = [...TENANT_KEYS, ...TENANT_PREFIXES, ...PREFS];
    const files = [];
    const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(js|jsx)$/.test(f)) files.push(p); } };
    walk(new URL('../components', import.meta.url).pathname); walk(new URL('../lib', import.meta.url).pathname);
    const unknown = [];
    let scanned = 0;
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      if (!/localStorage|sessionStorage/.test(src) || f.endsWith('tenant-storage.js')) continue;
      scanned += 1;
      // Lines that name a storage key: a *KEY / DRAFT / PREFS constant, or a literal passed straight to storage.
      for (const line of src.split('\n')) {
        if (!/const \w*(KEY|DRAFT|PREFS)\w* = |Storage\.(get|set|remove)Item\(['`]/.test(line)) continue;
        for (const m of line.matchAll(/['`]((?:cv[-.]|coversight-)[A-Za-z0-9:._-]*)/g)) {
          const k = m[1];
          if (!known.some((x) => k === x || k.startsWith(x) || x.startsWith(k))) unknown.push(`${f.split('/').slice(-2).join('/')}: ${k}`);
        }
      }
    }
    expect(scanned).toBeGreaterThan(8);
    expect(unknown).toEqual([]);
  });
});
