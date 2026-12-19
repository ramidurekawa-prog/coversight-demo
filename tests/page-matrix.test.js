import { existsSync, readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';

import { doorFor } from '../lib/auth/gate.js';
import { PERMISSIONS } from '../lib/auth/roles.js';
import { CV_FOLDED, CV_NAV, CV_PAGES, CV_SETTINGS, CV_TABS, SCREEN_PAGES, pageAccess } from '../lib/pages.js';
import { MATRIX_PATH, matrixProblems, reach, readAndBuild, VERSION } from '../scripts/page-matrix.mjs';

/* The page acceptance matrix (release record B7.1). docs/release/pages.json holds one record per page; this file
 * fails when a page in lib/pages.js or a page route under app/ has no record, when a record names a page, route,
 * permission, file or test that does not exist, and when the file no longer says what the code says. */

let matrix;
let fresh;
beforeAll(async () => {
  expect(existsSync(MATRIX_PATH), `${MATRIX_PATH} is missing: run node scripts/page-matrix.mjs`).toBe(true);
  matrix = JSON.parse(readFileSync(MATRIX_PATH, 'utf8'));
  fresh = await readAndBuild();
}, 120_000);

const copy = (m) => JSON.parse(JSON.stringify(m));

describe('page acceptance matrix', () => {
  test('every page in lib/pages.js and every page route under app/ has a record, and every record names things that exist', async () => {
    expect(matrix.version).toBe(VERSION);
    expect(await matrixProblems(matrix)).toEqual([]);
    expect(matrix.pages.map((p) => p.id).sort()).toEqual(Object.keys(CV_PAGES).sort());
  });

  test('the check fails for each reason it exists', async () => {
    const broken = async (change) => { const m = copy(matrix); change(m); return matrixProblems(m); };
    expect(await broken((m) => { m.pages = m.pages.filter((p) => p.id !== 'today'); })).toContain('page today (lib/pages.js) has no record');
    expect(await broken((m) => { m.app = m.app.filter((p) => p.id !== 'login'); })).toContain('page route app/login/page.tsx has no record');
    expect(await broken((m) => { m.pages.push({ ...m.pages[0], id: 'nope' }); })).toContain('record nope names a page that is not in lib/pages.js');
    expect(await broken((m) => { m.pages[0].reads.push({ route: '/api/nope', method: 'GET', via: [] }); })).toContain(`${matrix.pages[0].id}: route /api/nope is not in docs/release/routes.json`);
    expect(await broken((m) => { m.pages[0].writes.push({ route: '/api/state', method: 'DELETE', via: [] }); })).toContain(`${matrix.pages[0].id}: DELETE /api/state is not in docs/release/routes.json`);
    expect(await broken((m) => { m.pages[0].tests.push('tests/nope.test.js'); })).toContain(`${matrix.pages[0].id}: test file tests/nope.test.js does not exist`);
    expect(await broken((m) => { m.pages[0].permissions.checks.push({ permission: 'nope.do', file: m.pages[0].file }); })).toContain(`${matrix.pages[0].id}: permission nope.do is not in lib/auth/roles.js`);
    expect(await broken((m) => { m.pages[0].source = { room: [], client: ['lib/nope.js'], server: [] }; })).toContain(`${matrix.pages[0].id}: source module lib/nope.js does not exist`);
    const withState = matrix.pages.find((p) => p.states.error);
    expect(await broken((m) => { m.pages.find((p) => p.id === withState.id).states.error.mark = 'not in the file at all'; })).toContain(`${withState.id}: error state: "not in the file at all" is not in ${withState.states.error.file}`);
  });

  test('the file says what the code says (after a change, run node scripts/page-matrix.mjs and read the diff)', () => {
    expect(fresh.onFile === fresh.text, `${MATRIX_PATH} differs from the code: run node scripts/page-matrix.mjs`).toBe(true);
  });

  test('a page that imports one name from a helper is given that name’s calls, not the whole helper’s (export { a, b } lists)', () => {
    // components/screens/live.jsx ends in `export { …, JobsPanel, … }`. Only System draws JobsPanel, so only System
    // calls the jobs, outbox, health and notification routes; Levers imports other names from the same file.
    // Paths are put together here so this file is not read as a test of those pages (the matrix lists tests by the files they name).
    const page = (id) => `components/screens/pages/${id}.jsx`;
    const names = (root) => reach(root).filter((r) => r.file === 'components/screens/live.jsx').flatMap((r) => r.decl.names);
    expect(names(page('system'))).toContain('JobsPanel');
    expect(names(page('levers')).length).toBeGreaterThan(0);
    expect(names(page('levers'))).not.toContain('JobsPanel');
    // an export under another name (`export { plural, s as leverStyles }`, where `s` is an imported stylesheet) is
    // followed to what it stands for: Labor imports only leverStyles, so it reaches nothing that file declares by name
    const labour = readFileSync(page('labour'), 'utf8');
    expect(labour).toMatch(/import \{ leverStyles as \w+ \} from '\.\.\/lever'/);
    expect(labour).not.toMatch(/\bplural\b/);
    expect(reach(page('labour')).filter((r) => r.file === 'components/screens/lever.jsx').flatMap((r) => r.decl.names)).toEqual([]);
    for (const m of [matrix, fresh.built]) {
      const calls = (id) => { const r = id === 'shared.shell' ? m.shared.shell : m.pages.find((p) => p.id === id); return [...r.reads, ...r.writes].map((c) => `${c.method} ${c.route}`); };
      expect(calls('system')).toEqual(expect.arrayContaining(['GET /api/jobs', 'POST /api/jobs', 'GET /api/outbox', 'GET /api/health']));
      const panel = ['GET /api/jobs', 'POST /api/jobs', 'GET /api/outbox', 'GET /api/health'];
      for (const id of ['levers', 'windows', 'sources', 'data', 'accountant', 'shared.shell']) expect(calls(id).filter((c) => panel.includes(c)), id).toEqual([]);
      // Connect starts a sync itself (its own POST /api/jobs) and reads none of the three
      expect(calls('connect').filter((c) => panel.includes(c))).toEqual(['POST /api/jobs']);
      // and nothing but System is given a call written in the helper
      const viaHelper = [...m.pages, { id: 'shared.shell', ...m.shared.shell }].filter((r) => [...r.reads, ...r.writes].some((c) => c.via.includes('components/screens/live.jsx'))).map((r) => r.id);
      expect(viaHelper).toEqual(['system']);
    }
  });

  test('each page’s place is the one lib/pages.js gives it', () => {
    const inNav = (id) => CV_NAV.find((g) => g.items.includes(id))?.label ?? null;
    const tabParent = (id) => Object.entries(CV_TABS).find(([, tabs]) => tabs.some(([t]) => t === id))?.[0] ?? null;
    for (const p of matrix.pages) {
      const folded = CV_FOLDED[p.id] ?? null;
      const shown = folded || p.id;
      const parent = tabParent(shown) || shown;
      const place = folded ? 'folded' : parent === CV_SETTINGS ? 'settings' : inNav(p.id) ? 'group' : tabParent(p.id) ? 'tab' : null;
      expect(p.nav.place, p.id).toBe(place);
      expect(p.nav.place, `${p.id} has a place`).not.toBeNull();
      expect(p.nav.foldedInto, p.id).toBe(folded);
      expect(p.nav.parent, p.id).toBe(parent);
      expect(p.nav.group, p.id).toBe(inNav(parent));
      expect(p.nav.tab, p.id).toBe(tabParent(shown) ? shown : null);
      expect(p.nav.hidden, p.id).toBe(!!CV_PAGES[p.id].hidden);
    }
  });

  test('page routes: one record each, and only the sign-in pages, the outside accountant’s link and the public scorecard are open without a session', () => {
    for (const id of SCREEN_PAGES) expect(matrix.pages.find((p) => p.id === id).appRoute, id).toBe('app/[screen]/page.tsx');
    expect(matrix.pages.find((p) => p.id === 'week').appRoute).toBe('app/page.tsx');
    for (const r of [...matrix.pages, ...matrix.app]) {
      const open = doorFor({ pathname: r.path.replace(/\[[^\]]+\]/g, 'x'), signedIn: false, hasDatabase: true }) === null;
      expect(r.door, r.path).toBe(open ? 'open' : 'session');
    }
    expect(matrix.pages.filter((p) => p.door === 'open')).toEqual([]);
    expect(matrix.app.filter((p) => p.door === 'open').map((p) => p.path).sort()).toEqual(['/attest/[token]', '/join/[token]', '/login', '/reset-password', '/scorecard']);
  });

  test('what could not be read from code is null and listed as a gap, never left out', () => {
    const gap = (page, field) => matrix.gaps.some((g) => g.page === page && g.field === field);
    for (const r of [...matrix.pages, ...matrix.app]) {
      for (const [k, s] of Object.entries(r.states)) expect(!!s || gap(r.id, `states.${k}`), `${r.id} ${k}`).toBe(true);
      expect(r.tests.length > 0 || gap(r.id, 'tests'), `${r.id} tests`).toBe(true);
      expect(!!r.source || gap(r.id, 'source'), `${r.id} source`).toBe(true);
      // Changed on purpose (2026-12-19): pages are refused by role at the door, so a null is "every member may open it" (lib/pages.js PAGE_ACCESS), not a gap.
      expect(r.permissions.page === null || Object.hasOwn(PERMISSIONS, r.permissions.page), `${r.id} permission`).toBe(true);
      expect(r.permissions.page ?? null, `${r.id} permission`).toBe(pageAccess(r.id));
    }
    // a call whose route or method could not be read is a gap by name, so it cannot hide
    expect(matrix.gaps.filter((g) => g.field === 'routes').map((g) => g.why)).toEqual([]);
  });
});
