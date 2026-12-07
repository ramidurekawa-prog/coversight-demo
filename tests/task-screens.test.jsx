// B4.1b to B4.1e, the screen part: a task and a meeting action show their owner and date from the typed fields, their
// history opens behind one tap in plain words, every change from a screen carries the version it was read at, and a
// refused change is said through SaveState in the server's own words with their version showing and nothing merged.
// Pages are rendered the way the shell renders them, against a stubbed server (tests/helpers/page-render.jsx).
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { historyWords, ownerDueWords, whenWords } from '../lib/data/page/task-history.js';
import { loadApp, reply, settle, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

const ID = (n) => `00000000-0000-4000-8000-00000000000${n}`;
/** The server's sentence for a change made on an older version (server/task-events.ts STALE_TASK_SAYS). */
const STALE = 'Someone else changed this since you opened it, so your change was not saved. Reload to see their change, then make yours again.';
const task = (extra = {}) => ({ id: ID(1), roomId: 'oakland', approvalId: 'agent:vendor', title: 'Ask the vendor for last month’s price', system: 'Supplier', steps: ['Call the rep'], expect: null, status: 'open', version: 3, owner: 'Gina', due: '2026-11-13', createdAt: '2026-11-10T17:00:00Z', ...extra });
const line = (event, from, to, extra = {}) => ({ at: '2026-11-10T17:10:00Z', event, from, to, version: 1, by: 'Maria', ...extra });

describe('a history line is said in plain words', () => {
  it('says who did what, for a task and for a meeting action', () => {
    expect(historyWords(line('created', null, { status: 'open' }))).toBe('Maria added it');
    expect(historyWords(line('owner', { owner: null }, { owner: 'Gina' }))).toBe('Maria gave it to Gina');
    expect(historyWords(line('owner', { owner: 'Gina' }, { owner: 'Devon' }))).toBe('Maria moved it from Gina to Devon');
    expect(historyWords(line('owner', { owner: 'Gina' }, { owner: null }))).toBe('Maria took Gina off it. No owner now');
    expect(historyWords(line('due', null, '2026-11-13'))).toBe('Maria set the date: Fri, Nov 13');
    expect(historyWords(line('due', '2026-11-13', '2026-11-20'))).toBe('Maria moved the date from Fri, Nov 13 to Fri, Nov 20');
    expect(historyWords(line('status', 'open', 'done'))).toBe('Maria marked it done');
    expect(historyWords(line('status', 'done', 'open'))).toBe('Maria reopened it');
    expect(historyWords(line('status', 'open', 'cancelled'))).toBe('Maria cancelled it');
    expect(historyWords(line('status', 'open', 'deferred'))).toBe('Maria put it off');
    expect(historyWords(line('status', 'done', 'verified', { by: 'Coversight' }))).toBe('The data confirmed it');
    expect(historyWords(line('status', 'done', 'mismatch', { by: 'Coversight' }))).toBe('The data does not show it yet');
    expect(historyWords(line('steps', null, null))).toBe('Maria changed what is to be done');
    expect(historyWords(line('evidence', null, null, { by: 'Coversight' }))).toBe('Coversight checked the data again');
  });

  it('never prints a word it was not given: an event it does not know is said as a change, with who made it', () => {
    expect(historyWords(line('renamed', 'a', 'b'))).toBe('Maria changed it');
    expect(historyWords(line('due', null, 'next week'))).toBe('Maria set the date: next week');
  });

  it('says the owner and the date as they are typed, and nothing when there is none', () => {
    expect(ownerDueWords({ owner: 'Gina', due: '2026-11-13' })).toEqual(['Gina', 'Due Fri, Nov 13']);
    expect(ownerDueWords({ owner: null, due: '2026-11-13' })).toEqual(['Due Fri, Nov 13']);
    expect(ownerDueWords({ owner: '', due: null })).toEqual([]);
    expect(whenWords('2026-11-10T17:10:00Z', 'UTC')).toBe('Nov 10, 5:10 pm');
  });
});

describe('a task on Today', () => {
  it('shows its owner and its date from the typed fields, and offers its history', async () => {
    const app = await loadApp({ role: 'owner', routes: { '/api/tasks': () => reply({ tasks: [task(), task({ id: ID(2), approvalId: 'void-rule', title: 'Require a reason code', owner: null, due: null })] }) } });
    const { TasksPanel } = await import('../components/screens/tasks.jsx');
    const w = words(app.renderEl(<TasksPanel />));
    expect(w).toMatch(/Ask the vendor for last month’s price Supplier · To do · Gina · Due Fri, Nov 13/);
    // No owner and no date typed: none is drawn, and none is made up.
    expect(w).toMatch(/Require a reason code Supplier · To do \d/);
    expect(w).toMatch(/History/);
  });

  it('sends the version it was read at with every change', async () => {
    const app = await loadApp({ role: 'owner', routes: { '/api/tasks': () => reply({ tasks: [task()] }), [`/api/tasks/${ID(1)}`]: () => reply({ task: task({ status: 'done', version: 4 }), tasks: [task({ status: 'done', version: 4 })] }) } });
    await app.engine.taskAction(ID(1), 'done');
    expect(app.calls.find((c) => c.path === `/api/tasks/${ID(1)}`).body).toEqual({ action: 'done', was: 'open', version: 3 });
    // The next change carries the version the reply named.
    await app.engine.taskAction(ID(1), 'reopen');
    expect(app.calls.filter((c) => c.path === `/api/tasks/${ID(1)}`)[1].body).toEqual({ action: 'reopen', was: 'done', version: 4 });
  });

  it('a change refused as stale is said beside the task in the server’s own words, with their version showing and nothing merged', async () => {
    let list = [task()];
    const theirs = task({ status: 'cancelled', version: 4 });
    const app = await loadApp({ role: 'owner', routes: {
      '/api/tasks': () => reply({ tasks: list }),
      [`/api/tasks/${ID(1)}`]: () => { list = [theirs]; return reply({ error: STALE, code: 'conflict', reason: 'stale_version', key: `task:${ID(1)}`, currentVersion: 4, expectedVersion: 3, current: { id: '4', value: theirs } }, 409); },
    } });
    const { TasksPanel, TaskRow } = await import('../components/screens/tasks.jsx');
    expect(await app.engine.taskAction(ID(1), 'done')).toBe(null);
    await settle();
    // Said once, beside the row: a stale change raises no toast as well (review of B4.1f).
    expect(app.engine.get().notice).toBeFalsy();
    // Their version is the one in the list: cancelled at version 4, not this tab's Done.
    expect(app.engine.get().tasks).toEqual([theirs]);
    const w = words(app.renderEl(<TaskRow t={app.engine.get().tasks[0]} />));
    expect(w).toMatch(/Couldn’t save this task\. Someone else changed this since you opened it, so your change was not saved\. Reload to see their change, then make yours again\. Their version is showing now\./);
    expect(w).toMatch(/Cancelled/);
    expect(w).toMatch(/OK/);
    expect(w).not.toMatch(/Try again/);
    // The refusal is never sent again over theirs.
    expect(app.engine.retrySave(`oakland/task:${ID(1)}`)).toBe(false);
    // A cancelled task leaves Today's list, but not before its refusal is read: it stays until OK.
    expect(words(app.renderEl(<TasksPanel />))).toMatch(/Couldn’t save this task/);
    app.engine.dropSave(`oakland/task:${ID(1)}`);
    expect(app.renderEl(<TasksPanel />)).toBe('');
    expect(app.calls.filter((c) => c.path === `/api/tasks/${ID(1)}`)).toHaveLength(1);
  });

  it('when their version could not be read, the refusal still shows and offers Reload', async () => {
    let fail = false;
    const app = await loadApp({ role: 'owner', routes: {
      '/api/tasks': () => (fail ? reply({ error: 'The server had a problem.' }, 500) : reply({ tasks: [task()] })),
      [`/api/tasks/${ID(1)}`]: () => { fail = true; return reply({ error: STALE, code: 'conflict', reason: 'stale_version' }, 409); },
    } });
    const { TaskRow } = await import('../components/screens/tasks.jsx');
    await app.engine.taskAction(ID(1), 'done');
    await settle();
    const w = words(app.renderEl(<TaskRow t={app.engine.get().tasks[0]} />));
    expect(w).toMatch(/Couldn’t save this task\. Someone else changed this since you opened it/);
    expect(w).not.toMatch(/Their version is showing now/);
    expect(w).toMatch(/Reload/);
  });
});

/* ------------------------------------------------------------------ the weekly meeting */
const AID = ID(7);
const action = (extra = {}) => ({ id: AID, roomId: 'oakland', meetingId: ID(8), sourceKey: 'finding:vendor', findingId: 'vendor', title: 'Ask the vendor for last month’s price', owner: 'Gina', due: '2026-11-13', priority: 'normal', doneWhen: 'Confirmed in writing', approval: 'None', status: 'open', reason: null, closedAt: null, updatedAt: '2026-11-10T17:10:00Z', version: 1, ...extra });
/** The agenda item a meeting froze for that action when it started (lib/data/page/meeting.js buildAgenda, section C). */
const followItem = { id: `follow:${AID}`, seg: 'C', icon: 'ListChecks', title: 'Ask the vendor for last month’s price', follow: AID, mins: 2, body: 'Gina · due 2026-11-13. Done when: Confirmed in writing.', figures: [], risks: [], recommend: 'kept', options: ['done', 'kept', 'reassigned', 'cancelled'] };
const endItem = { id: 'end', seg: 'E', icon: 'CircleCheck', title: 'Confirm the plan', mins: 2, figures: [], risks: [], options: [] };
const IN_MEETING = '“Ask the vendor for last month’s price” was changed by someone else while this meeting was open, so the meeting was not finished and nothing was saved over their change. Reload to see it, decide that item again, then finish.';
const session = (state = {}) => ({ id: ID(9), roomId: 'oakland', week: '2026-11-16', status: 'live', version: 4, startedAt: '2026-11-17T17:00:00Z', canEdit: true, editorIsMe: true,
  agenda: { version: '1', roomId: 'oakland', week: '2026-11-16', dataThrough: null, sample: true, items: [followItem, endItem] },
  state: { i: 0, itemAt: '2026-11-17T17:00:00Z', outcomes: {}, notes: {}, attendees: ['Maria'], events: [], ...state } });

describe('a meeting action', () => {
  it('a change from the list sends the version the action was read at, and its history is read from the meeting route', async () => {
    const app = await loadApp({ role: 'owner', routes: { '/api/page/meeting': (init) => (init.method === 'POST' ? reply({ actions: [action({ owner: 'Devon', version: 2 })] }) : reply({ history: { id: AID, history: [] } })) } });
    const { serverApi } = await import('../components/screens/pages/meeting.api.js');
    await serverApi.action(AID, { owner: 'Devon' }, 1);
    expect(app.calls.at(-1).body).toEqual({ op: 'action', id: AID, patch: { owner: 'Devon' }, version: 1 });
    await serverApi.history(AID);
    expect([app.calls.at(-1).method, app.calls.at(-1).path]).toEqual(['GET', `/api/page/meeting?history=${AID}`]);
  });

  it('a refusal names the action someone else changed and hands their version, which takes its place in the list: nothing is merged', async () => {
    const theirs = action({ owner: 'Devon', due: '2026-11-25', version: 2 });
    // groupFetch reads a refusal twice (once for a group switch), so this reply can be cloned.
    const refusal = () => { const r = reply({ error: STALE, code: 'conflict', reason: 'stale_version', key: `meeting-action:${AID}`, currentVersion: 2, expectedVersion: 1, current: { id: '2', value: theirs } }, 409); return { ...r, clone: () => r }; };
    await loadApp({ role: 'owner', routes: { '/api/page/meeting': refusal } });
    const { serverApi, staleAction, withTheirs } = await import('../components/screens/pages/meeting.api.js');
    const err = await serverApi.action(AID, { status: 'done' }, 1).catch((e) => e);
    expect(err.message).toBe(STALE);
    expect(staleAction(err)).toEqual({ key: `meeting-action:${AID}`, id: AID, theirs });
    const other = action({ id: ID(6), title: 'Another' });
    expect(withTheirs([other, action()], theirs)).toEqual([other, theirs]);
    // The meeting's own conflict (someone took it over) is not a changed action.
    expect(staleAction(Object.assign(new Error('This meeting changed somewhere else. Reload to see the latest.'), { status: 409 }))).toBe(null);
  });

  it('on the list it shows its owner and date, its history link, and a refusal in the server’s own words', async () => {
    const app = await loadApp({ role: 'owner' });
    const { ActionRow } = await import('../components/screens/pages/meeting.jsx');
    const row = (a) => words(app.renderEl(<ul><ActionRow a={a} onPatch={() => {}} busy={false} onReload={() => {}} history={async () => ({})} /></ul>));
    expect(row(action())).toMatch(/Gina Overdue · Fri, Nov 13|Gina Due Fri, Nov 13/);
    expect(row(action())).toMatch(/History/);
    app.engine.refuse(`meeting-action:${AID}`, 'oakland', Object.assign(new Error(STALE), { status: 409 }), true);
    expect(row(action({ owner: 'Devon', version: 2 }))).toMatch(/Devon .*Couldn’t save this action\. Someone else changed this since you opened it, so your change was not saved\. Reload to see their change, then make yours again\. Their version is showing now\./);
  });
});

describe('a meeting in progress', () => {
  it('the frozen agenda says a follow-up’s owner and date as they are now, not as they were at the start', async () => {
    const { followNow } = await import('../lib/data/page/meeting.js');
    const now = new Date('2026-11-12T12:00:00Z');
    // Unchanged: the item as frozen.
    expect(followNow(followItem, [action()], now)).toMatchObject({ owner: 'Gina', due: '2026-11-13', changed: false, body: followItem.body });
    // Changed from the list since: the owner and date of now, in the chips and in the item's own words.
    expect(followNow(followItem, [action({ owner: 'Devon', due: '2026-11-25', version: 2 })], now)).toEqual({ owner: 'Devon', due: '2026-11-25', changed: true, body: 'Devon · due 2026-11-25. Done when: Confirmed in writing.' });
    expect(followNow(followItem, [action({ owner: '', due: '2026-11-10', version: 2 })], now)).toMatchObject({ owner: '', body: 'No owner · due 2026-11-10, overdue. Done when: Confirmed in writing.' });
    // Not a follow-up, or the action is not in the list in hand: nothing is said that was not read.
    expect(followNow(endItem, [action()], now)).toBe(null);
    expect(followNow(followItem, [], now)).toBe(null);

    const app = await loadApp({ role: 'owner' });
    const { Runner } = await import('../components/screens/pages/meeting.jsx');
    const w = words(app.renderEl(<Runner session={session()} api={{}} owners={['Maria']} actions={[action({ owner: 'Devon', due: '2026-11-25', version: 2 })]} onFinalized={() => {}} onDiscarded={() => {}} onTheirs={() => {}} />));
    expect(w).toMatch(/Devon Due Wed, Nov 25/);
    expect(w).not.toMatch(/Gina/);
  });

  it('a finish refused over a changed action says the server’s sentence naming it, at that item, instead of the general reload line', async () => {
    const { finishRefusal } = await import('../components/screens/pages/meeting.api.js');
    const theirs = action({ owner: 'Devon', due: '2026-11-25', version: 2 });
    const err = Object.assign(new Error(IN_MEETING), { status: 409, reason: 'stale_version', key: `meeting-action:${AID}`, current: { id: '2', value: theirs } });
    expect(finishRefusal(err, [followItem, endItem], [action()])).toEqual({ stale: true, key: `meeting-action:${AID}`, item: 0, theirs });
    // A decision that would update a finding's live action is found by the action's own source.
    const dec = { id: 'dec:vendor', seg: 'B', title: 'Vendor price', findingId: 'vendor', action: { sourceKey: 'finding:vendor', title: 'Ask' }, options: [] };
    expect(finishRefusal(err, [dec, endItem], [action()])).toMatchObject({ stale: true, item: 0 });
    // The meeting itself was taken over or changed: the general line, as before.
    expect(finishRefusal(Object.assign(new Error('This meeting changed somewhere else. Reload to see the latest.'), { status: 409 }), [followItem, endItem], [action()])).toEqual({ stale: false, conflict: true });
    expect(finishRefusal(Object.assign(new Error('The server had a problem.'), { status: 500 }), [followItem, endItem], [action()])).toEqual({ stale: false, conflict: false });

    const app = await loadApp({ role: 'owner' });
    const { Runner } = await import('../components/screens/pages/meeting.jsx');
    app.engine.refuse(`meeting-action:${AID}`, 'oakland', err, true);
    const w = words(app.renderEl(<Runner session={session()} api={{}} owners={['Maria']} actions={[theirs]} onFinalized={() => {}} onDiscarded={() => {}} onTheirs={() => {}} />));
    expect(w).toMatch(/Couldn’t save the meeting\. “Ask the vendor for last month’s price” was changed by someone else while this meeting was open, so the meeting was not finished and nothing was saved over their change\. Reload to see it, decide that item again, then finish\. Their version is showing now\./);
    expect(w).toMatch(/Devon Due Wed, Nov 25/);
    expect(w).not.toMatch(/Someone else changed or took over this meeting/);
    // Above the choices, so a phone shows it first (seen in the browser at 390 wide: it sat below the fold under them).
    expect(w).toMatch(/Couldn’t save the meeting\..*What to do/);
  });
});

/* ------------------------------------------------------------------ This Week */
describe('a plan item on This Week', () => {
  it('says its task’s owner and date from the typed fields where they are not the plan’s own, and offers the task’s history', async () => {
    // The plan's own owner and date are drawn beside it already: only what differs is added, so nothing is said twice.
    expect(ownerDueWords({ owner: 'Gina', due: '2026-11-13' }, { owner: 'Gina', due: '2026-11-13' })).toEqual([]);
    expect(ownerDueWords({ owner: 'Devon', due: '2026-11-13' }, { owner: 'Gina', due: '2026-11-13' })).toEqual(['Devon']);
    expect(ownerDueWords({ owner: 'Gina', due: '2026-11-20' }, { owner: 'Gina', due: '2026-11-13' })).toEqual(['Due Fri, Nov 20']);

    const app = await loadApp({ role: 'owner', routes: { '/api/tasks': () => reply({ tasks: [task({ owner: 'Devon', due: '2026-11-20' })] }) } });
    const { PlanTask } = await import('../components/screens/pages/week.jsx');
    const item = { id: 'vendor', title: 'Vendor price', owner: 'Gina', due: '2026-11-13', progress: 'In Today’s tasks', task: { id: ID(1), status: 'open' } };
    const w = words(app.renderEl(<PlanTask item={item} />));
    expect(w).toMatch(/In Today’s tasks · Devon · Due Fri, Nov 20/);
    expect(w).toMatch(/History/);
    // No task: the line as it was, and no history to offer.
    expect(words(app.renderEl(<PlanTask item={{ ...item, task: null, progress: null }} />))).toBe('');
  });
});
