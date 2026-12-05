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
