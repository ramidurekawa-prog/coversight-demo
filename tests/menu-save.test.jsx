// Menu's own save (a plate cost typed on the page) goes in the way the Data editor's does (B3.3e, F31): it carries the
// version of the list on screen and a key for this one save. A colleague's newer list is never written over and never
// merged: the page says so beside the field (SaveState), shows their rows, and keeps what the person typed to redo.
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadApp, reply, stateFor, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

// A real Response: the group check reads a 409's body before the caller does (lib/client/backend.js).
const refusal = (body) => new Response(JSON.stringify(body), { status: 409, headers: { 'content-type': 'application/json' } });
const SAID = 'Someone else saved this list since you opened it. Check their change, then save yours again.';
const entry = (rows, version) => ({ rows, version, date: '2026-12-05', at: '2026-12-05T10:00:00Z', label: 'Recipes', n: rows.length });

/** A group whose Oakland recipes list is stored at `version`; /api/state answers whatever `held.now` is. */
async function menuApp(routes = {}) {
  const held = { now: entry([{ dish: 'House Burger', price: 18, cost: 6.1 }], 3) };
  const app = await loadApp({ role: 'owner', routes: { '/api/state': () => reply({ ...stateFor('owner'), inputs: { oakland: { recipes: held.now } } }), ...routes } });
  const { saveList } = await import('../components/screens/pages/inputs-data.js');
  const { fixSlot, plateDraft } = await import('../lib/data/page/menu.js');
  const { SaveState } = await import('../components/screens/states.jsx');
  return { app, held, saveList, fixSlot, plateDraft, SaveState };
}
const posts = (app) => app.calls.filter((c) => c.path === '/api/inputs' && c.method === 'POST');
const mine = [{ dish: 'House Burger', price: 18, cost: 6.1 }, { dish: 'Fries', price: 7, cost: 2.4 }];

describe('Menu’s plate cost save', () => {
  it('sends the version of the list on screen and a key for this one save', async () => {
    const { app, saveList } = await menuApp({ '/api/inputs': () => reply({ id: 'e2', version: 4 }) });
    const r = await saveList({ roomId: 'oakland', kind: 'recipes', rows: mine, summary: 'Fries plate cost', slot: 'input:recipes:fries' });
    expect(r.ok).toBe(true);
    const [p] = posts(app);
    expect(p.body.expectedVersion).toBe(3);
    expect(p.body.expectedEmpty).toBeUndefined();
    expect(p.body.attempt).toMatch(/^[\w-]{8,64}$/);
    expect(p.body.rows).toEqual(mine);
  });

  it('a save whose answer was lost goes again under the same key; a new save gets a new one', async () => {
    let lost = true;
    const { app, saveList } = await menuApp({ '/api/inputs': () => (lost ? reply({ error: 'The server had a problem.' }, 500) : reply({ id: 'e2', version: 4 })) });
    const send = () => saveList({ roomId: 'oakland', kind: 'recipes', rows: mine, summary: 'Fries plate cost', slot: 'input:recipes:fries' });
    await expect(send()).rejects.toThrow(/problem/);
    lost = false;
    await send();
    await send();
    const keys = posts(app).map((p) => p.body.attempt);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('a colleague saved first: nothing is merged, their rows show, and the page says so beside the field', async () => {
    const { app, held, saveList, fixSlot, plateDraft, SaveState } = await menuApp({ '/api/inputs': () => refusal({ error: SAID, code: 'conflict', reason: 'stale_version', currentVersion: 4, expectedVersion: 3 }) });
    const theirs = [{ dish: 'House Burger', price: 18, cost: 7.25 }];
    held.now = entry(theirs, 4);
    const dish = { key: 'fries', name: 'Fries', cost: 2.1 };
    const slot = fixSlot(dish);
    plateDraft.keep('oakland', dish, '2.40');
    const r = await saveList({ roomId: 'oakland', kind: 'recipes', rows: mine, summary: 'Fries plate cost', slot });
    expect(r).toMatchObject({ ok: false, conflict: true });
    // Sent once, and never again over theirs.
    expect(posts(app)).toHaveLength(1);
    // Their list is the one the room holds now, whole: no row of the refused save is in it.
    expect(app.engine.get().inputs.oakland.recipes.rows).toEqual(theirs);
    expect(app.engine.get().inputs.oakland.recipes.version).toBe(4);
    const w = words(app.renderEl(<SaveState k={slot} room="oakland" what="the plate cost" />));
    expect(w).toMatch(/Couldn’t save the plate cost/);
    expect(w).toMatch(/Someone else saved this list since you opened it/);
    expect(w).toMatch(/Their version is showing now/);
    expect(w).not.toMatch(/Try again/);
    // What the person typed is still theirs to send again, while the page still says it was refused.
    expect(plateDraft.read('oakland', dish, app.engine.get())).toBe('2.40');
    app.engine.dropSave(`oakland/${slot}`);
    expect(plateDraft.read('oakland', dish, app.engine.get())).toBe(null);
  });

  it('the next save after a refusal is made against their version, and clears the notice', async () => {
    let first = true;
    const { app, held, saveList, SaveState } = await menuApp({ '/api/inputs': () => { if (first) { first = false; return refusal({ error: SAID, code: 'conflict', reason: 'stale_version', currentVersion: 4 }); } return reply({ id: 'e3', version: 5 }); } });
    held.now = entry([{ dish: 'House Burger', price: 18, cost: 7.25 }], 4);
    const send = () => saveList({ roomId: 'oakland', kind: 'recipes', rows: mine, summary: 'Fries plate cost', slot: 'input:recipes:fries' });
    await send();
    await send();
    const sent = posts(app);
    expect(sent[1].body.expectedVersion).toBe(4);
    expect(sent[1].body.attempt).not.toBe(sent[0].body.attempt);
    expect(words(app.renderEl(<SaveState k="input:recipes:fries" room="oakland" what="the plate cost" />))).toBe('');
  });
});

describe('a list nobody has saved yet (the usual case: the fix is offered while the room has no recipe costs of its own)', () => {
  it('has no version to send, so the save says the screen saw it empty', async () => {
    const app = await loadApp({ role: 'owner', routes: { '/api/inputs': () => reply({ id: 'e1', version: 1 }) } });
    const { saveList } = await import('../components/screens/pages/inputs-data.js');
    await saveList({ roomId: 'oakland', kind: 'recipes', rows: mine, summary: 'Fries plate cost', slot: 'input:recipes:fries' });
    const [p] = posts(app);
    expect(p.body.expectedVersion).toBeUndefined();
    expect(p.body.expectedEmpty).toBe(true);
    expect(p.body.attempt).toMatch(/^[\w-]{8,64}$/);
  });
});

describe('the page', () => {
  it('a dish their rows no longer ask about keeps its field on the page, with what is saved now and what was typed', async () => {
    const { app, plateDraft, fixSlot } = await menuApp();
    const { CV_MENU } = await import('../components/screens/core.jsx');
    const { cvMoney } = await import('../components/screens/core.jsx');
    const dish = CV_MENU.find((d) => !d.costEstimated && !d.balancing);
    expect(words(app.render('menu'))).not.toMatch(/Couldn’t save the plate cost/);
    plateDraft.keep('oakland', dish, '3.33');
    app.engine.refuse(fixSlot(dish), 'oakland', Object.assign(new Error(SAID), { status: 409 }), true);
    const html = app.render('menu');
    const w = words(html);
    expect(w).toMatch(/Couldn’t save the plate cost\. Someone else saved this list since you opened it/);
    expect(w).toMatch(/Their version is showing now/);
    expect(w).toContain(`Saved now: ${cvMoney(dish.cost, { cents: true })}`);
    expect(html).toMatch(/value="3\.33"/);
    expect(html).toMatch(/aria-label="Plate cost not saved"/);
    app.engine.dropSave(`oakland/${fixSlot(dish)}`);
    expect(app.render('menu')).not.toMatch(/Plate cost not saved/);
  });


  it('Menu’s save is the shared one: no call to POST /api/inputs of its own', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../components/screens/pages/menu.jsx', import.meta.url), 'utf8');
    expect(src).not.toMatch(/jfetch\('\/api\/inputs'/);
    expect(src).toMatch(/saveList\(/);
    expect(src).toMatch(/<SaveState k=\{fixSlot\(dish\)\}/);
  });

  it('a refused plate cost is said once, beside the field: the page raises no toast on a conflict (review of B3.3e)', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../components/screens/pages/menu.jsx', import.meta.url), 'utf8');
    expect(src).toContain('if (!r.conflict) cv.toast(`Not saved: ${r.error}`)');
    expect(src.match(/cv\.toast\(`Not saved/g)).toHaveLength(1);
  });
});
