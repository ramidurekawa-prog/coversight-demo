// The engine and a stale save (founder, 2026-12-04: when two people save the same saved list at once, the later
// save is refused and the person reloads; never merged, never last save wins). engine.act / useSaved is the one
// path a screen saves a decision by:
//   - every save carries the version its value was read at (from /api/state, then from each save's own reply);
//   - a 409 puts the stored value on screen with its version and tells the person; nothing of theirs is merged in;
//   - one request per room and key at a time, so a tab is never refused by its own save;
//   - a reload while a change is waiting never hands that change a version the person did not see;
//   - a key this tab's own request wrote on the server (a conversation, a finalized meeting) comes back in that
//     request's reply and is put in place, so the person's next save of it is stored and nothing is said.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SEED } from '../lib/data/seed.js';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));

const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const SAYS = 'Someone else changed this since you opened it, so your change was not saved. Reload to see their change, then make yours again.';
/** A reply that hands back the saved keys its request wrote (server/actions.ts handing): the body's `handed` and the header that says so. */
const handing = (body) => { const r = { ok: true, status: 200, headers: { get: (h) => (h === 'x-cv-handed' ? '1' : null) }, json: async () => body, clone: () => r }; return r; };
const stale = (key, id, value) => reply({ error: SAYS, code: 'conflict', reason: 'stale_version', key, current: { id, value } }, 409);

let engine, STALE_NOTICE, routes, sent, stateBody;
beforeEach(async () => {
  vi.resetModules();
  const store = new Map();
  const localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
  vi.stubGlobal('window', { localStorage, location: { pathname: '/today/', search: '', assign: () => {} }, addEventListener: () => {} });
  vi.stubGlobal('document', { visibilityState: 'hidden' });
  vi.stubGlobal('setInterval', () => 1);
  sent = [];
  stateBody = { org: { id: 'g', name: 'G', sample: true }, viewer: { userId: 'u1', role: 'owner' }, base: SEED, inputs: {}, log: [], actions: { oakland: { plan: { hours: 1 } } }, versions: { oakland: { plan: 'v1' } } };
  routes = { '/api/state': () => reply(stateBody) };
  vi.stubGlobal('fetch', async (path, init) => {
    if (path === '/api/actions') sent.push(JSON.parse(init.body));
    return (routes[path] ?? (() => reply({ tasks: [], windows: [], items: [], unread: 0 })))(init);
  });
  ({ engine, STALE_NOTICE } = await import('../components/engine.js'));
  await engine.hydrate();
});
afterEach(() => vi.unstubAllGlobals());

describe('a decision saved from the screen', () => {
  it('carries the version it was read at, then the one its own save was given; null when nothing was stored', async () => {
    routes['/api/actions'] = () => reply({ id: 'v2', at: 'x', value: { hours: 2 } });
    engine.act('plan', { hours: 2 }, { room: 'oakland' });
    await wait(450);
    expect(sent[0]).toMatchObject({ roomId: 'oakland', key: 'plan', value: { hours: 2 }, expected: 'v1' });
    routes['/api/actions'] = () => reply({ id: 'v3', at: 'x', value: { hours: 3 } });
    engine.act('plan', { hours: 3 }, { room: 'oakland' });
    await wait(450);
    expect(sent[1].expected).toBe('v2');
    expect(engine.get().versions.oakland.plan).toBe('v3');
    // A key this tab read nothing for says so, and is not sent as "no version".
    routes['/api/actions'] = () => reply({ id: 'w1', at: 'x', value: 'yes' });
    engine.act('service', 'yes', { room: 'oakland' });
    await wait(450);
    expect(sent[2]).toMatchObject({ key: 'service', expected: null });
    expect('expected' in sent[2]).toBe(true);
    expect(engine.get().notice).toBe(null);
  });

  it('refused because someone else saved first: their value is shown with its version, the person is told, and the next save goes from there', async () => {
    routes['/api/actions'] = () => stale('plan', 'v9', { hours: 4 });
    engine.act('plan', { hours: 2 }, { room: 'oakland' });
    expect(engine.saved('plan', 'oakland')).toEqual({ hours: 2 });
    await wait(450);
    // Not the value that was sent, and not a mix of the two: what is stored.
    expect(engine.saved('plan', 'oakland')).toEqual({ hours: 4 });
    expect(engine.get().versions.oakland.plan).toBe('v9');
    expect(engine.get().notice).toBe(STALE_NOTICE);
    expect(STALE_NOTICE).toMatch(/Someone else changed this/);
    expect(STALE_NOTICE).toMatch(/not saved/);
    expect(engine.get().saving).toBe(false);
    engine.dismissNotice();
    routes['/api/actions'] = () => reply({ id: 'v10', at: 'x', value: { hours: 5 } });
    engine.act('plan', { hours: 5 }, { room: 'oakland' });
    await wait(450);
    expect(sent[1]).toMatchObject({ value: { hours: 5 }, expected: 'v9' });
    expect(engine.saved('plan', 'oakland')).toEqual({ hours: 5 });
    expect(engine.get().notice).toBe(null);
  });

  // B9.3j: main's SaveState (components/screens/states.jsx, useSaveState) is the one way a page says a save was refused.
  it('a refused save is kept for the page to say (saveErrors, 409, their value showing) and is never sent again over theirs', async () => {
    routes['/api/actions'] = () => stale('plan', 'v9', { hours: 4 });
    engine.act('plan', { hours: 2 }, { room: 'oakland', summary: 'Plan hours' });
    expect(engine.get().inflight['oakland/plan']).toBe(true);
    await wait(450);
    expect(engine.get().inflight['oakland/plan']).toBeUndefined();
    expect(engine.get().saveErrors['oakland/plan']).toMatchObject({ key: 'plan', room: 'oakland', status: 409, theirs: true, value: { hours: 2 } });
    // Try again is not on offer for it, and a caller that asks anyway sends nothing: their value stands.
    expect(engine.retrySave('oakland/plan')).toBe(false);
    await wait(450);
    expect(sent).toHaveLength(1);
    expect(engine.saved('plan', 'oakland')).toEqual({ hours: 4 });
    // The person's next change, made on their value, is stored and the page stops saying it.
    routes['/api/actions'] = () => reply({ id: 'v10', at: 'x', value: { hours: 5 } });
    engine.act('plan', { hours: 5 }, { room: 'oakland' });
    await wait(450);
    expect(sent[1]).toMatchObject({ value: { hours: 5 }, expected: 'v9' });
    expect(engine.get().saveErrors['oakland/plan']).toBeUndefined();
    // A save the screen made by itself, refused: nothing for a page to say either.
    routes['/api/actions'] = () => stale('staffing.seen', 's2', {});
    engine.act('staffing.seen', { a: 1 }, { room: 'oakland', quiet: true });
    await wait(450);
    expect(engine.get().saveErrors['oakland/staffing.seen']).toBeUndefined();
    // Any other failure keeps the change for Try again, as before, and it goes with the version now held.
    routes['/api/actions'] = () => reply({ error: 'No connection.' }, 503);
    engine.act('plan', { hours: 6 }, { room: 'oakland', summary: 'Plan hours' });
    await wait(450);
    expect(engine.get().saveErrors['oakland/plan']).toMatchObject({ status: 503, theirs: false });
    expect(engine.saved('plan', 'oakland')).toEqual({ hours: 5 });
    routes['/api/actions'] = () => reply({ id: 'v11', at: 'x', value: { hours: 6 } });
    expect(engine.retrySave('oakland/plan')).not.toBe(false);
    await wait(450);
    expect(sent.at(-1)).toMatchObject({ value: { hours: 6 }, expected: 'v10' });
    expect(engine.get().saveErrors['oakland/plan']).toBeUndefined();
  });

  it('a save the screen made by itself (quiet) takes the stored value without a message', async () => {
    routes['/api/actions'] = () => stale('staffing.seen', 's2', { 'staff:2026-12-05:dinner': { title: 'Add a server', version: '1', at: '2026-12-05T10:00:00.000Z' } });
    engine.act('staffing.seen', {}, { room: 'oakland', quiet: true });
    await wait(450);
    expect(Object.keys(engine.saved('staffing.seen', 'oakland'))).toEqual(['staff:2026-12-05:dinner']);
    expect(engine.get().versions.oakland['staffing.seen']).toBe('s2');
    expect(engine.get().notice).toBe(null);
  });

  it('a change the person made, waiting behind a save the screen made by itself, is not dropped without a word', async () => {
    let release;
    routes['/api/actions'] = () => new Promise((r) => { release = () => r(stale('staffing.seen', 's2', { theirs: { title: 'Add a server', version: '1', at: '2026-12-05T10:00:00.000Z' } })); });
    engine.act('staffing.seen', {}, { room: 'oakland', quiet: true });
    await wait(400);
    // The person's own change, made while the quiet save is out: it waits for that save's reply.
    engine.act('staffing.seen', { mine: { title: 'Cut a busser', version: '1', at: '2026-12-05T10:01:00.000Z' } }, { room: 'oakland', summary: 'Seen: cut a busser' });
    release();
    await wait(450);
    // The quiet save was refused and the person's change went with it: they are told.
    expect(sent).toHaveLength(1);
    expect(Object.keys(engine.saved('staffing.seen', 'oakland'))).toEqual(['theirs']);
    expect(engine.get().notice).toBe(STALE_NOTICE);
  });

  it('a person’s change with a quiet save folded on top of it before it is sent is still theirs: refused, they are told', async () => {
    routes['/api/actions'] = () => stale('staffing.seen', 's2', { theirs: { title: 'Add a server', version: '1', at: '2026-12-05T10:00:00.000Z' } });
    const mine = { title: 'Cut a busser', version: '1', at: '2026-12-05T10:01:00.000Z' };
    engine.act('staffing.seen', { mine }, { room: 'oakland', summary: 'Seen: cut a busser' });
    engine.act('staffing.seen', { mine, auto: mine }, { room: 'oakland', quiet: true });
    await wait(450);
    expect(sent).toHaveLength(1);
    expect(sent[0].summary).toBe('Seen: cut a busser');
    expect(engine.get().notice).toBe(STALE_NOTICE);
  });

  it('one request at a time per key: a change made while a save is on its way waits, and goes from that save’s version', async () => {
    let release;
    routes['/api/actions'] = () => new Promise((r) => { release = () => r(reply({ id: 'v2', at: 'x', value: { hours: 2 } })); });
    engine.act('plan', { hours: 2 }, { room: 'oakland' });
    await wait(400);
    expect(sent).toHaveLength(1);
    engine.act('plan', { hours: 3 }, { room: 'oakland' });
    await wait(450);
    // The debounce has run out and the first save has not answered: nothing more is sent yet.
    expect(sent).toHaveLength(1);
    routes['/api/actions'] = () => reply({ id: 'v3', at: 'x', value: { hours: 3 } });
    release();
    await wait(30);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ value: { hours: 3 }, expected: 'v2' });
    expect(engine.saved('plan', 'oakland')).toEqual({ hours: 3 });
    expect(engine.get().versions.oakland.plan).toBe('v3');
    expect(engine.get().notice).toBe(null);
  });

  it('a reload while a change is waiting keeps the change on screen with the version it was made from, so a colleague’s save in between is not written over', async () => {
    engine.act('plan', { hours: 2 }, { room: 'oakland' });
    // The page reloads its data before the change is sent; a colleague saved in between.
    stateBody = { ...stateBody, actions: { oakland: { plan: { hours: 7 } } }, versions: { oakland: { plan: 'v5' } } };
    await engine.hydrate();
    expect(engine.saved('plan', 'oakland')).toEqual({ hours: 2 });
    routes['/api/actions'] = () => stale('plan', 'v5', { hours: 7 });
    await wait(450);
    expect(sent[0]).toMatchObject({ value: { hours: 2 }, expected: 'v1' });
    expect(engine.saved('plan', 'oakland')).toEqual({ hours: 7 });
    expect(engine.get().notice).toBe(STALE_NOTICE);
  });

  it('a reload read before this tab’s save was stored, answering after the save’s reply, does not put the old version and value back', async () => {
    // The reload's read of /api/state happens now (the old value and version), and its answer is held up.
    let land;
    routes['/api/state'] = () => new Promise((r) => { land = () => r(reply(stateBody)); });
    const loading = engine.hydrate();
    await wait(10);
    routes['/api/actions'] = () => reply({ id: 'v2', at: '2026-12-05T10:00:00.000Z', value: { hours: 2 } });
    engine.act('plan', { hours: 2 }, { room: 'oakland' });
    await wait(450);
    expect(engine.get().versions.oakland.plan).toBe('v2');
    // The held-up answer arrives: it says v1 and one hour, read before the save.
    land();
    await loading;
    expect(engine.saved('plan', 'oakland')).toEqual({ hours: 2 });
    expect(engine.get().versions.oakland.plan).toBe('v2');
    // The next change goes from the save's own version and is not refused by it.
    routes['/api/actions'] = (init) => (JSON.parse(init.body).expected === 'v2' ? reply({ id: 'v3', at: '2026-12-05T10:00:01.000Z', value: { hours: 3 } }) : stale('plan', 'v2', { hours: 2 }));
    engine.act('plan', { hours: 3 }, { room: 'oakland' });
    await wait(450);
    expect(sent[1]).toMatchObject({ expected: 'v2' });
    expect(engine.get().notice).toBe(null);
    // A reload begun after the save's reply is believed as before.
    stateBody = { ...stateBody, actions: { oakland: { plan: { hours: 9 } } }, versions: { oakland: { plan: 'v9' } } };
    routes['/api/state'] = () => reply(stateBody);
    await engine.hydrate();
    expect(engine.saved('plan', 'oakland')).toEqual({ hours: 9 });
    expect(engine.get().versions.oakland.plan).toBe('v9');
  });

  it('any other refusal rolls back to the last saved value and says why, as before', async () => {
    routes['/api/actions'] = () => reply({ error: 'That room is not one of yours.' }, 403);
    engine.act('plan', { hours: 2 }, { room: 'oakland' });
    await wait(450);
    expect(engine.saved('plan', 'oakland')).toEqual({ hours: 1 });
    expect(engine.get().versions.oakland.plan).toBe('v1');
    expect(engine.get().notice).toBe('Not saved: That room is not one of yours.');
  });

  it('a server that hands out no versions is sent none', async () => {
    const { versions: _none, ...old } = stateBody;
    stateBody = old;
    await engine.hydrate();
    routes['/api/actions'] = () => reply({ id: 'v2', at: 'x', value: { hours: 2 } });
    engine.act('plan', { hours: 2 }, { room: 'oakland' });
    await wait(450);
    expect('expected' in sent[0]).toBe(false);
  });
});

// Review of B9.3g: the same person, one tab. Their own request wrote the key on the server; their next save of it
// was sent from the version before, refused as "someone else changed this" and dropped.
describe('a key this tab’s own request wrote on the server', () => {
  const T1 = '2026-12-05T10:00:00.000Z';
  const T2 = '2026-12-05T10:00:05.000Z';
  const T3 = '2026-12-05T10:00:09.000Z';
  let groupFetch;
  beforeEach(async () => {
    ({ groupFetch } = await import('../lib/client/backend.js'));
    stateBody = { ...stateBody, actions: { oakland: { plan: { hours: 1 }, 'sous.learn': [{ topic: 'labour', id: 'a', at: T1 }], findings: { old: T1 } } }, versions: { oakland: { plan: 'v1', 'sous.learn': 'l1', findings: 'f1' } } };
    await engine.hydrate();
  });

  it('talk to Sous, then tap on the Pass: the tap goes from the version the conversation left, is stored, and nothing is said', async () => {
    const line = { topic: 'purchasing', id: 'talk:purchasing:ask-back', at: T2 };
    routes['/api/sous/converse'] = () => handing({ turn: { stage: 'plan' }, handed: { actions: { oakland: { 'sous.learn': [line, { topic: 'labour', id: 'a', at: T1 }] } }, versions: { oakland: { 'sous.learn': 'l2', 'sous.calls': 'c1' } }, at: { oakland: { 'sous.learn': T2, 'sous.calls': T2 } } } });
    // The conversation is a page's own request (components/talk.jsx), not the engine's.
    const res = await groupFetch('/api/sous/converse', { method: 'POST', body: '{}' });
    expect((await res.json()).turn.stage).toBe('plan');
    // The line the server wrote is on screen with its version; a key with no value in the reply gets its version only.
    expect(engine.saved('sous.learn', 'oakland')).toHaveLength(2);
    expect(engine.get().versions.oakland).toMatchObject({ 'sous.learn': 'l2', 'sous.calls': 'c1', plan: 'v1' });
    // "Acted on" from the Pass: a whole save of the list, built on what the conversation left.
    routes['/api/actions'] = (init) => (JSON.parse(init.body).expected === 'l2' ? reply({ id: 'l3', at: T3, value: JSON.parse(init.body).value }) : stale('sous.learn', 'l2', []));
    engine.act('sous.learn', [{ topic: 'purchasing', id: 'm1', at: T3 }, ...engine.saved('sous.learn', 'oakland')], { room: 'oakland', summary: 'Sous: acted on: Ask Bay Fish Co.' });
    await wait(450);
    expect(sent[0]).toMatchObject({ key: 'sous.learn', expected: 'l2' });
    expect(engine.saved('sous.learn', 'oakland').map((x) => x.id)).toEqual(['m1', 'talk:purchasing:ask-back', 'a']);
    expect(engine.get().versions.oakland['sous.learn']).toBe('l3');
    expect(engine.get().notice).toBe(null);
  });

  it('finalize a meeting, then decline on Today: the findings are saved from the version the meeting left', async () => {
    routes['/api/page/meeting'] = () => handing({ record: {}, handed: { actions: { oakland: { findings: { old: T1, ribeye: T2 } } }, versions: { oakland: { findings: 'f2' } }, at: { oakland: { findings: T2 } } } });
    await groupFetch('/api/page/meeting', { method: 'POST', body: '{}' });
    routes['/api/actions'] = (init) => (JSON.parse(init.body).expected === 'f2' ? reply({ id: 'f3', at: T3, value: JSON.parse(init.body).value }) : stale('findings', 'f2', { old: T1, ribeye: T2 }));
    engine.act('findings', { ...engine.saved('findings', 'oakland'), vendor: T3 }, { room: 'oakland', summary: 'Vendor: not for us' });
    await wait(450);
    expect(sent[0]).toMatchObject({ key: 'findings', value: { old: T1, ribeye: T2, vendor: T3 }, expected: 'f2' });
    expect(Object.keys(engine.saved('findings', 'oakland'))).toEqual(['old', 'ribeye', 'vendor']);
    expect(engine.get().notice).toBe(null);
  });

  it('the engine’s own requests take it the same way, and a version older than the one held is dropped', async () => {
    routes['/api/windows'] = () => reply({ windows: [], handed: { actions: { oakland: { findings: { old: T1, x: T2 } } }, versions: { oakland: { findings: 'f5' } }, at: { oakland: { findings: T2 } } } });
    await engine.refreshWindows();
    expect(engine.get().versions.oakland.findings).toBe('f5');
    // A reply that left the server earlier and arrives later does not put the older version back.
    engine.take({ actions: { oakland: { findings: { old: T1 } } }, versions: { oakland: { findings: 'f4' } }, at: { oakland: { findings: T1 } } });
    expect(engine.get().versions.oakland.findings).toBe('f5');
    expect(Object.keys(engine.saved('findings', 'oakland'))).toEqual(['old', 'x']);
    // Nothing a reply says is trusted further than a version for a key: a broken one changes nothing.
    engine.take({ versions: { oakland: { findings: 7 } } });
    engine.take(null);
    expect(engine.get().versions.oakland.findings).toBe('f5');
  });

  it('a save on its way when the reply arrives: once it is stored, the server’s later write stands with its version', async () => {
    let release;
    routes['/api/actions'] = () => new Promise((r) => { release = () => r(reply({ id: 'l2', at: T2, value: [] })); });
    const mine = [{ topic: 'labour', id: 'b', at: T2 }, { topic: 'labour', id: 'a', at: T1 }];
    engine.act('sous.learn', mine, { room: 'oakland' });
    await wait(400);
    expect(sent[0].expected).toBe('l1');
    // The conversation's line was added on the server after this save was stored (it is in the list, and its row is later).
    const after = [{ topic: 'purchasing', id: 'c', at: T3 }, ...mine];
    engine.take({ actions: { oakland: { 'sous.learn': after } }, versions: { oakland: { 'sous.learn': 'l3' } }, at: { oakland: { 'sous.learn': T3 } } });
    // Not touched while the save is out: the screen keeps what the person did.
    expect(engine.get().versions.oakland['sous.learn']).toBe('l1');
    expect(engine.saved('sous.learn', 'oakland')).toEqual(mine);
    release();
    await wait(30);
    expect(engine.get().versions.oakland['sous.learn']).toBe('l3');
    expect(engine.saved('sous.learn', 'oakland')).toEqual(after);
    routes['/api/actions'] = () => reply({ id: 'l4', at: T3, value: [] });
    engine.act('sous.learn', [{ topic: 'labour', id: 'd', at: T3 }, ...after], { room: 'oakland' });
    await wait(450);
    expect(sent[1].expected).toBe('l3');
    expect(engine.get().notice).toBe(null);
  });

  // A tap, a "what works here" line and a note only add a line (lib/ai/lines.js): the line is sent, not the list.
  it('a line added from the Pass is sent as a line with no version, cannot be refused as stale, and the stored list is shown', async () => {
    const mine = { topic: 'purchasing', id: 'm1', at: T2 };
    const theirs = { topic: 'menu', id: 'colleague', at: T2 };
    // A colleague's line landed since this tab read the list: the reply is the list as stored, with both.
    routes['/api/actions'] = () => reply({ id: 'l9', at: T3, value: [mine, theirs, { topic: 'labour', id: 'a', at: T1 }] });
    engine.act('sous.learn', [mine, ...engine.saved('sous.learn', 'oakland')], { room: 'oakland', summary: 'Sous: acted on: Ask Bay Fish Co.', add: [mine] });
    // On screen at once, as any decision is.
    expect(engine.saved('sous.learn', 'oakland')[0]).toEqual(mine);
    await wait(450);
    expect(sent[0]).toEqual({ roomId: 'oakland', key: 'sous.learn', add: [mine], summary: 'Sous: acted on: Ask Bay Fish Co.' });
    expect(engine.saved('sous.learn', 'oakland').map((x) => x.id)).toEqual(['m1', 'colleague', 'a']);
    expect(engine.get().versions.oakland['sous.learn']).toBe('l9');
    expect(engine.get().notice).toBe(null);
  });

  it('a whole change made while a line is on its way is not sent from the line’s version: the stored list is shown and the person is told', async () => {
    const mine = { topic: 'purchasing', id: 'm1', at: T2 };
    const theirs = { topic: 'menu', id: 'colleague', at: T2 };
    const old = { topic: 'labour', id: 'a', at: T1 };
    let release;
    routes['/api/actions'] = () => new Promise((r) => { release = () => r(reply({ id: 'l9', at: T3, value: [mine, theirs, old] })); });
    engine.act('sous.learn', [mine, old], { room: 'oakland', add: [mine] });
    await wait(400);
    // Forget the old line while the added one is out: made on a list that never showed the colleague's line.
    engine.act('sous.learn', [mine], { room: 'oakland', summary: 'Forgot a line' });
    release();
    await wait(450);
    // The whole change is not sent (it would delete the colleague's line with no refusal); nothing is merged.
    expect(sent).toHaveLength(1);
    expect(engine.saved('sous.learn', 'oakland').map((x) => x.id)).toEqual(['m1', 'colleague', 'a']);
    expect(engine.get().versions.oakland['sous.learn']).toBe('l9');
    expect(engine.get().notice).toBe(STALE_NOTICE);
    // More lines behind a line are still lines: nothing is dropped and nothing is said.
    routes['/api/actions'] = () => reply({ id: 'l10', at: T3, value: [{ ...mine, id: 'm2' }, mine, theirs, old] });
    engine.act('sous.learn', [{ ...mine, id: 'm2' }, mine, theirs, old], { room: 'oakland', add: [{ ...mine, id: 'm2' }] });
    await wait(450);
    expect(sent[1].add.map((l) => l.id)).toEqual(['m2']);
  });

  it('lines added close together go in one request, in order; a whole change among them is sent whole, from the version the lines left', async () => {
    const tap = (id) => ({ tap: { id, topic: 'labour', title: 'Trim Tuesday', act: 'aside', day: '2026-12-05' }, now: Date.parse(T2) });
    const row = (id) => ({ id, topic: 'labour', kind: 'other', act: 'aside', at: T2, day: '2026-12-05' });
    routes['/api/actions'] = (init) => reply({ id: 's1', at: T3, value: JSON.parse(init.body).add.map((l) => row(l.tap.id)).reverse() });
    engine.act('brain.signals', [row('t1')], { room: 'oakland', add: [tap('t1')] });
    engine.act('brain.signals', [row('t2'), row('t1')], { room: 'oakland', add: [tap('t2')] });
    await wait(450);
    expect(sent).toHaveLength(1);
    expect(sent[0].add.map((l) => l.tap.id)).toEqual(['t1', 't2']);
    expect('expected' in sent[0] || 'value' in sent[0]).toBe(false);
    // Forgetting something is not a line: the whole list goes, with the version the lines' reply gave.
    routes['/api/actions'] = () => reply({ id: 's2', at: T3, value: [row('t2')] });
    engine.act('brain.signals', [row('t3'), row('t2')], { room: 'oakland', add: [tap('t3')] });
    engine.act('brain.signals', [row('t2')], { room: 'oakland' });
    await wait(450);
    expect(sent[1]).toMatchObject({ key: 'brain.signals', value: [row('t2')], expected: 's1' });
    expect('add' in sent[1]).toBe(false);
    // A key that is not a line list is never sent as lines, whatever a caller passes.
    routes['/api/actions'] = () => reply({ id: 'v2', at: T3, value: { hours: 2 } });
    engine.act('plan', { hours: 2 }, { room: 'oakland', add: [{ x: 1 }] });
    await wait(450);
    expect(sent[2]).toMatchObject({ key: 'plan', value: { hours: 2 }, expected: 'v1' });
  });
});

describe('a tap from any screen', () => {
  it('is never built with addSignal in a screen file: screens send taps as lines (review of the merge with PR 130)', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const walk = (dir) => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : /\.jsx?$/.test(f) ? [p] : []; });
    const whole = walk(join(process.cwd(), 'components')).filter((p) => /\baddSignal\(/.test(readFileSync(p, 'utf8')));
    expect(whole).toEqual([]);
  });
});
