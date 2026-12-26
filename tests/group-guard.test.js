// The engine against a stubbed server: which requests name the group a tab is
// showing, and what happens to a reply once the browser is in another group
// (release item B1.8b). The server half is in tests/team.test.ts.
import { readdirSync, readFileSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GROUP_HEADER } from '../lib/client/backend.js';
import { OWNER_KEY } from '../lib/client/tenant-storage.js';
import { SEED } from '../lib/data/seed.js';

// The engine imports the sign-in client only for signOut(); it needs a browser URL to load, and no test here signs out.
vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));

const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const stateOf = (orgId) => ({ org: { id: orgId, name: 'G', sample: true }, viewer: { userId: 'u1', role: 'owner' }, base: SEED, inputs: {}, log: [], actions: {} });
const settled = async (p) => Promise.race([p.then(() => 'resolved', () => 'rejected'), new Promise((r) => setTimeout(() => r('pending'), 30))]);

let engine, calls, routes, assigned, listeners;
beforeEach(async () => {
  vi.resetModules();
  calls = []; assigned = []; listeners = {};
  const store = new Map();
  const localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
  vi.stubGlobal('window', { localStorage, location: { pathname: '/today/', search: '', assign: (to) => assigned.push(to) }, addEventListener: (name, f) => { listeners[name] = f; } });
  vi.stubGlobal('document', { visibilityState: 'hidden' });
  vi.stubGlobal('setInterval', () => 1);
  routes = { '/api/state': () => reply(stateOf('group-a')) };
  vi.stubGlobal('fetch', async (path, init) => {
    calls.push({ path, group: init.headers[GROUP_HEADER] ?? null });
    return (routes[path] ?? (() => reply({ tasks: [], windows: [], items: [], unread: 0 })))(init);
  });
  ({ engine } = await import('../components/engine.js'));
});
afterEach(() => vi.unstubAllGlobals());

describe('the group a tab says it is showing', () => {
  it('is not sent on the first load, then sent on everything after; a refresh never sends it', async () => {
    await engine.hydrate();
    expect(calls[0]).toEqual({ path: '/api/state', group: null });
    expect(engine.get().mode).toBe('server');
    const after = calls.slice(1);
    expect(after.length).toBeGreaterThan(0);
    for (const c of after) expect(c, c.path).toMatchObject({ group: 'group-a' });
    expect(assigned).toEqual([]);
    calls.length = 0;
    await engine.hydrate();
    expect(calls[0]).toEqual({ path: '/api/state', group: null });
    expect(assigned).toEqual([]);
  });

  it('is never sent by the browser-only demo', async () => {
    routes['/api/state'] = () => reply({}, 404);
    await engine.hydrate();
    expect(engine.get().mode).toBe('local');
    expect(calls.every((c) => c.group === null)).toBe(true);
    expect(assigned).toEqual([]);
  });

  it('a save refused because the browser moved group reloads, and neither saves nor rolls back on screen', async () => {
    await engine.hydrate();
    routes['/api/actions'] = () => reply({ error: 'This tab was showing another group. Nothing was saved. Reloading now.', code: 'conflict', reason: 'group_switched' }, 409);
    engine.act('fences', { x: 1 });
    await new Promise((r) => setTimeout(r, 450)); // the write is debounced
    expect(assigned).toEqual(['/']);
    // No "Not saved" roll-back and no "saved": the tab is on its way to a reload.
    expect(engine.get().notice).toBeNull();
    expect(engine.get().saving).toBe(true);
    expect(calls.find((c) => c.path === '/api/actions')).toMatchObject({ group: 'group-a' });
  });

  it('a refresh that comes back as another group reloads and keeps the old group off the new stamp', async () => {
    await engine.hydrate();
    const stamp = window.localStorage.getItem(OWNER_KEY);
    routes['/api/state'] = () => reply(stateOf('group-b'));
    await engine.hydrate();
    expect(assigned).toEqual(['/']);
    expect(engine.get().org.id).toBe('group-a');
    expect(window.localStorage.getItem(OWNER_KEY)).toBe(stamp);
  });

  it('a reply to a request sent for the old group never settles once the tab shows another', async () => {
    await engine.hydrate();
    let release;
    routes['/api/windows'] = () => new Promise((r) => { release = () => r(reply({ windows: [{ id: 'old-group-window' }] })); });
    const p = engine.refreshWindows();
    await new Promise((r) => setTimeout(r, 0));
    // The error screen's reset takes the tab back to "no group yet", and the next load lands in another group.
    routes['/api/state'] = () => reply(stateOf('group-b'));
    const before = routes['/api/windows'];
    engine.hardReset();
    routes['/api/windows'] = () => reply({ windows: [] });
    await new Promise((r) => setTimeout(r, 20));
    expect(engine.get().org.id).toBe('group-b');
    routes['/api/windows'] = before;
    release();
    expect(await settled(p)).toBe('pending');
    expect(engine.get().windows).toEqual([]);
  });

  it('another tab moving the browser to another group or person reloads this one; the same owner does not', async () => {
    await engine.hydrate();
    const mine = window.localStorage.getItem(OWNER_KEY);
    expect(mine).toBe('u1:group-a');
    listeners.storage({ key: OWNER_KEY, newValue: mine });
    listeners.storage({ key: 'theme', newValue: 'dark' });
    listeners.storage({ key: OWNER_KEY, newValue: null });
    expect(assigned).toEqual([]);
    listeners.storage({ key: OWNER_KEY, newValue: 'u1:group-b' });
    expect(assigned).toEqual(['/']);
  });
});

describe('a saved decision says whether it was recorded (review finding F)', () => {
  /* The setter a screen gets from useSaved, taken from one render. */
  async function setterFor(key, initial, opts) {
    const React = await import('react');
    const { renderToString } = await import('react-dom/server');
    const { useSaved } = await import('../components/engine.js');
    let set;
    renderToString(React.createElement(function Probe() { [, set] = useSaved(key, initial, opts); return null; }));
    return set;
  }

  it('answers true when it was shown and queued, and false when it was held on an old screen', async () => {
    await engine.hydrate();
    const setPkg = await setterFor('billing', { status: 'open' }, { group: true });
    const setNote = await setterFor('today.layout', null, { person: true });
    expect(setPkg({ status: 'approved' }, 'October approved')).toBe(true);
    expect(engine.saved('billing', '')).toEqual({ status: 'approved' });
    // The next refresh fails: an approval from this screen is not recorded, and the setter says so.
    routes['/api/state'] = () => reply({ error: 'down' }, 500);
    await engine.hydrate();
    expect(setPkg({ status: 'finalized' }, 'x')).toBe(false);
    expect(engine.saved('billing', '')).toEqual({ status: 'approved' });
    expect(engine.get().notice).toMatch(/Nothing was approved/);
    // An updater is held the same way, and a key that is not held (a layout) is still recorded.
    expect(setPkg((cur) => ({ ...cur, status: 'finalized' }))).toBe(false);
    expect(setNote({ order: ['a'] })).toBe(true);
    expect(engine.saved('today.layout', '@me')).toEqual({ order: ['a'] });
  });

  it('answers true in the browser-only demo, where nothing is held', async () => {
    routes['/api/state'] = () => reply({}, 404);
    await engine.hydrate();
    const set = await setterFor('fences', null);
    expect(set({ f: { maxPrice: 6 } })).toBe(true);
    expect(engine.saved('fences')).toEqual({ f: { maxPrice: 6 } });
  });

  it('the period package and Billing read the answer before they say it worked (the two pages B3.5c2 left)', () => {
    const src = (p) => readFileSync(`components/screens/pages/${p}.jsx`, 'utf8');
    /** Every place a setter's call is followed by a success toast: the toast must come after a `=== false) return`. */
    const unread = (text, setter) => text.split('\n').filter((line) => new RegExp(`\\b${setter}\\(`).test(line) && /cv\.toast\(/.test(line))
      .flatMap((line) => [...line.matchAll(/onClick=\{\(\) => \{(.*?)\}\}>/g)].map((m) => m[1]))
      .filter((body) => new RegExp(`\\b${setter}\\(`).test(body) && /cv\.toast\(/.test(body) && !new RegExp(`if \\(${setter}\\(.*\\) === false\\) return;.*cv\\.toast\\(`).test(body));
    const accountant = src('accountant');
    expect(unread(accountant, 'setPkg')).toEqual([]);
    expect(unread(accountant, 'setGl')).toEqual([]);
    expect(unread(src('billing'), 'savePricing')).toEqual([]);
    // It finds what it is for: approve and dispute on the real and the sample package, the GL mapping, the pricing.
    expect(accountant.match(/if \(setPkg\([^\n]*?\) === false\) return;/g)?.length).toBeGreaterThanOrEqual(4);
    expect(unread("<Button onClick={() => { setPkg({ status: 'approved' }, 'x'); cv.toast('Approved.'); }}>Approve</Button>", 'setPkg')).toHaveLength(1);
    // A held dispute keeps the form open with what was typed: the form is closed only after the answer.
    for (const m of accountant.matchAll(/if \(setPkg\(\{ status: ["']disputed["'][^\n]*?=== false\) return; (\w+)\(false\);/g)) expect(m[1]).toBe('setDisputing');
    expect([...accountant.matchAll(/if \(setPkg\(\{ status: ["']disputed["'][^\n]*?=== false\) return; setDisputing\(false\);/g)]).toHaveLength(2);
  });
});

describe('a page that sends its own request (review finding G)', () => {
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const SWITCHED = { error: 'This tab was showing another group. Nothing was saved. Reloading now.', code: 'conflict', reason: 'group_switched' };
  /* The same module instance the engine registered itself with. */
  const backend = () => import('../lib/client/backend.js');

  it('names the group the tab is showing, keeps the caller’s headers, and is plain fetch before a load and in the browser-only demo', async () => {
    const { groupFetch } = await backend();
    routes['/api/page/x'] = () => json({ ok: true });
    expect((await groupFetch('/api/page/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(200);
    expect(calls.at(-1)).toEqual({ path: '/api/page/x', group: null });
    await engine.hydrate();
    let sent;
    routes['/api/page/x'] = (init) => { sent = init; return json({ ok: true }); };
    const res = await groupFetch('/api/page/x', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{"a":1}' });
    expect(await res.json()).toEqual({ ok: true });
    expect(sent).toMatchObject({ method: 'POST', credentials: 'same-origin', body: '{"a":1}', headers: { 'content-type': 'application/json', 'x-cv-group': 'group-a' } });
    expect(assigned).toEqual([]);
  });

  it('a refusal for another reason comes back to the caller untouched', async () => {
    const { groupFetch } = await backend();
    await engine.hydrate();
    routes['/api/page/x'] = () => json({ error: 'This meeting changed somewhere else.', code: 'conflict' }, 409);
    const res = await groupFetch('/api/page/x', { method: 'POST' });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'This meeting changed somewhere else.' });
    expect(assigned).toEqual([]);
  });

  it('"you are in another group" reloads once and the caller hears nothing: no saved, no roll-back', async () => {
    const { groupFetch } = await backend();
    await engine.hydrate();
    routes['/api/page/x'] = () => json(SWITCHED, 409);
    expect(await settled(groupFetch('/api/page/x', { method: 'POST' }))).toBe('pending');
    expect(await settled(groupFetch('/api/page/x', { method: 'POST' }))).toBe('pending');
    expect(assigned).toEqual(['/']);
  });

  it('a reply that arrives after the tab moved to another group never settles', async () => {
    const { groupFetch } = await backend();
    await engine.hydrate();
    let release;
    routes['/api/page/x'] = () => new Promise((r) => { release = () => r(json({ rows: ['old group'] })); });
    const p = groupFetch('/api/page/x');
    await new Promise((r) => setTimeout(r, 0));
    routes['/api/state'] = () => reply(stateOf('group-b'));
    engine.hardReset();
    await new Promise((r) => setTimeout(r, 10));
    expect(engine.get().org.id).toBe('group-b');
    release();
    expect(await settled(p)).toBe('pending');
  });

  it('does not replace a navigation already under way: after making or deleting a group the tab goes where that sent it', async () => {
    const { changingGroup, groupFetch, groupSwitched, leaveFor } = await backend();
    await engine.hydrate();
    routes['/api/page/x'] = () => json(SWITCHED, 409);
    routes['/api/actions'] = () => reply(SWITCHED, 409);
    // The request that makes the group is on its way: the browser is already in the new group for every other request.
    const failed = changingGroup();
    expect(await settled(groupFetch('/api/page/x', { method: 'POST' }))).toBe('pending');
    engine.act('fences', { x: 1 });
    await new Promise((r) => setTimeout(r, 450));
    expect(assigned).toEqual([]);
    // It answers, and the page goes to the Data page. Nothing after that sends the tab anywhere else.
    leaveFor('/inputs/');
    expect(await settled(groupFetch('/api/page/x', { method: 'POST' }))).toBe('pending');
    routes['/api/state'] = () => reply(stateOf('group-b'));
    await engine.hydrate();
    expect(groupSwitched()).toBe(false);
    expect(assigned).toEqual(['/inputs/']);
    expect(engine.get().org.id).toBe('group-a');
    void failed;
  });

  it('a request to change group that failed gives the reload back', async () => {
    const { changingGroup, groupFetch } = await backend();
    await engine.hydrate();
    routes['/api/page/x'] = () => json(SWITCHED, 409);
    const failed = changingGroup();
    expect(await settled(groupFetch('/api/page/x', { method: 'POST' }))).toBe('pending');
    expect(assigned).toEqual([]);
    failed(); failed();
    expect(await settled(groupFetch('/api/page/x', { method: 'POST' }))).toBe('pending');
    expect(assigned).toEqual(['/']);
  });

  it('a request to change group that is itself refused as "another group" lets go and reloads; nothing waits on it after (review finding 4)', async () => {
    const { changingGroup, groupFetch } = await backend();
    await engine.hydrate();
    // This tab is stale: the browser moved to another group before it asked to make or delete one.
    routes['/api/orgs'] = () => json(SWITCHED, 409);
    const failed = changingGroup();
    expect(await settled(groupFetch('/api/orgs', { method: 'POST' }, failed))).toBe('pending');
    expect(assigned).toEqual(['/']);
    // The hold is gone: a second change from this page is not stacked on a first that never ends.
    const again = changingGroup();
    routes['/api/page/x'] = () => json({ ok: true });
    expect((await groupFetch('/api/page/x')).status).toBe(200);
    again();
    expect(assigned).toEqual(['/']);
  });

  it('after a change of group that failed for another reason, later requests settle and "another group" reloads again', async () => {
    const { changingGroup, groupFetch } = await backend();
    await engine.hydrate();
    routes['/api/org/delete'] = () => json({ error: 'Type the group’s name to delete it.', code: 'invalid' }, 400);
    const failed = changingGroup();
    const res = await groupFetch('/api/org/delete', { method: 'POST' }, failed);
    // An ordinary refusal comes back to the caller, which lets go itself (data.jsx del, team.jsx create).
    expect(res.status).toBe(400);
    failed();
    routes['/api/page/x'] = () => json({ ok: true });
    expect(await (await groupFetch('/api/page/x', { method: 'POST' })).json()).toEqual({ ok: true });
    expect(assigned).toEqual([]);
    routes['/api/page/x'] = () => json(SWITCHED, 409);
    expect(await settled(groupFetch('/api/page/x', { method: 'POST' }))).toBe('pending');
    expect(assigned).toEqual(['/']);
  });

  /* Held by another open PR: not edited here, and not scanned until it is free (release record B1.8b3). The six
     other pages held until main's PR 121 was merged in (accountant, billing, consultants, how, proof, start) are scanned now. */
  const HELD = ['menu.jsx'];
  /* Files outside the pages folder that send to /api themselves: Sous and its conversations, Mise, and the brain's screens (PR 121). */
  const SHARED = ['components/sous.jsx', 'components/talk.jsx', 'components/mise.jsx', 'components/screens/brain-ui.jsx'];
  const DIR = 'components/screens/pages';
  const args = (src, from) => { let depth = 0; for (let i = from; i < src.length; i++) { if (src[i] === '(') depth++; else if (src[i] === ')' && --depth === 0) return src.slice(from, i + 1); } return src.slice(from); };
  /** Calls to bare fetch that can send a write: a method, a body, or an init handed in by a caller. A plain read (a URL and credentials) is not one. */
  function bareWrites(src) {
    const out = [];
    for (const m of src.matchAll(/(?<![\w.$])fetch\(/g)) {
      const call = args(src, m.index + 'fetch'.length);
      // The one route that is sent without the tab's group is the one whose job is to change it, named in the call itself.
      if (/^\(\s*'\/api\/orgs\/switch'/.test(call)) continue;
      if (/\bmethod\b|\bbody\b|\.\.\.\s*\(?\s*\w*init\b/i.test(call)) out.push(call.slice(0, 80));
    }
    // fetch handed on under another name is a way round the scan: allowed only where the line is about the switch route.
    for (const line of src.split('\n')) if (/(?<![\w.$'"`/])fetch\b(?!\s*\()/.test(line.replace(/\/\/.*$|\/\*.*?\*\//g, '')) && !line.includes("'/api/orgs/switch'")) out.push(line.trim().slice(0, 80));
    return out;
  }

  it('no page file sends a write to /api with bare fetch', () => {
    const files = readdirSync(DIR).filter((f) => /\.jsx?$/.test(f) && !HELD.includes(f));
    expect(files.length).toBeGreaterThan(30);
    const found = Object.fromEntries(files.map((f) => [f, bareWrites(readFileSync(`${DIR}/${f}`, 'utf8'))]).filter(([, hits]) => hits.length));
    expect(found).toEqual({});
    // The pages freed by the merge of PR 121 are among them, and so are the shared files that send for themselves.
    for (const f of ['accountant.jsx', 'billing.jsx', 'consultants.jsx', 'how.jsx', 'proof.jsx', 'start.jsx']) expect(files, f).toContain(f);
    expect(Object.fromEntries(SHARED.map((f) => [f, bareWrites(readFileSync(f, 'utf8'))]).filter(([, hits]) => hits.length))).toEqual({});
    // Billing's finalize, retry and recalculate, a question to Sous and each turn of a conversation name the tab's group.
    expect(readFileSync(`${DIR}/billing.jsx`, 'utf8')).toMatch(/const r = await groupFetch\(path, \{ method: 'POST'/);
    expect(readFileSync('components/sous.jsx', 'utf8')).toMatch(/await groupFetch\('\/api\/sous', \{ method: 'POST'/);
    expect(readFileSync('components/talk.jsx', 'utf8').match(/await groupFetch\('\/api\/sous\/converse', \{ method: 'POST'/g)).toHaveLength(2);
    // An accountant opening another client changes group: sent bare, held while it is out, and it leaves on purpose.
    expect(readFileSync('components/screens/brain-ui.jsx', 'utf8')).toMatch(/const failed = changingGroup\(\);\n    const r = await fetch\('\/api\/orgs\/switch'[^\n]+\n    if \(r\?\.ok\) leaveFor\('\/accountant\/'\);\n    else \{ failed\(\);/);
    // The scan sees what it is for.
    expect(bareWrites("await fetch('/api/x', { method: 'POST', body: '{}' });")).toHaveLength(1);
    expect(bareWrites('const res = await fetch(path, { credentials: \'same-origin\', ...init });')).toHaveLength(1);
    expect(bareWrites('const send = ok ? fetch : groupFetch;')).toHaveLength(1);
    expect(bareWrites("fetch('/api/toast', { credentials: 'same-origin' }).then((r) => r.json())")).toEqual([]);
    expect(bareWrites("await groupFetch('/api/x', { method: 'POST' }); // not fetch")).toEqual([]);
    expect(bareWrites("await fetch('/api/orgs/switch', { method: 'POST', body: '{}' })")).toEqual([]);
    expect(bareWrites("await fetch('/api/orgs', { method: 'POST', body: JSON.stringify({ to: '/api/orgs/switch' }) })")).toHaveLength(1);
  });

  it('the page helpers named in the review send through it; only the switch route is sent without', () => {
    const through = ['pages/daily-store.js', 'pages/meeting.api.js', 'pages/inputs-data.js', 'pages/staff.jsx', 'pages/team.jsx', 'pages/security.jsx', 'pages/data.jsx', 'pages/connect.jsx', 'tonight-live.js', 'pages/service.jsx', 'pages/week.jsx', 'crew.jsx', 'staffing.jsx', 'live.jsx'];
    for (const f of through) expect(readFileSync(`components/screens/${f}`, 'utf8'), f).toMatch(/await groupFetch\(|= await send\(|=> groupFetch\(/);
    // Today sends through tonight-live.js call(), which Home's live read shares.
    expect(readFileSync('components/screens/pages/today.jsx', 'utf8')).toMatch(/import \{ call, useLive \} from '\.\.\/tonight-live';/);
    expect(readFileSync('components/screens/pages/today.jsx', 'utf8')).not.toMatch(/\bfetch\(/);
    // bring-in.jsx and the Data inputs pages send through inputs-data.js jfetch.
    expect(readFileSync('components/screens/bring-in.jsx', 'utf8')).toMatch(/import \{ jfetch \} from '\.\/pages\/inputs-data';/);
    const team = readFileSync(`${DIR}/team.jsx`, 'utf8');
    expect(team).toMatch(/const send = path === '\/api\/orgs\/switch' \? fetch : groupFetch;/);
    // Making, deleting and leaving a group say so before they navigate.
    expect(team).toMatch(/const failed = changingGroup\(\);\n    try \{\n      await call\('\/api\/orgs', [^\n]+\n      leaveFor\('\/inputs\/'\);/);
    expect(readFileSync(`${DIR}/data.jsx`, 'utf8')).toMatch(/const failed = changingGroup\(\);\n    const r = await groupFetch\('\/api\/org\/delete'/);
    // And each hands its hold to the request that makes the change, so a refusal of that request itself gives the reload back.
    expect(team).toMatch(/await call\('\/api\/orgs', [^\n]+, failed\);/);
    expect(team).toMatch(/await send\(path, \{[^\n]+\}, changing\);/);
    expect(readFileSync(`${DIR}/data.jsx`, 'utf8')).toMatch(/await groupFetch\('\/api\/org\/delete', \{[^\n]+\}, failed\)/);
  });
});
