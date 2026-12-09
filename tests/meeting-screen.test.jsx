// The weekly meeting's screen in its states (finish-meeting, 2026-12-08): loading never reads as an empty meeting;
// a real restaurant with no plan hours still gets its findings to decide, and is told why; email that is off is
// said plainly; the accountant reads the meeting but is given nothing to run or change.
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildAgenda, DEFAULT_SCHEDULE } from '../lib/data/page/meeting.js';
import { hang, loadApp, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

async function ready(props = {}, { role = 'owner', demoRole } = {}) {
  const app = await loadApp({ role, sample: false, routes: { '/api/page/meeting': hang } });
  const { Ready } = await import('../components/screens/pages/meeting.jsx');
  const { CV_D } = await import('../components/screens/core.jsx');
  const agenda = props.agenda || buildAgenda(CV_D, { sample: false, now: new Date('2026-11-10T17:00:00Z') });
  const html = app.renderEl(<Ready agenda={agenda} actions={[]} history={[]} schedule={DEFAULT_SCHEDULE} setSchedule={() => {}} attendees={[]} owners={['Owner']}
    onStart={() => {}} starting={false} finished={null} onCloseFinished={() => {}} onPatch={async () => {}} busy={false} sample={false} onResetSample={null}
    actionHistory={null} onReload={() => {}} {...props} agenda={agenda} />, { demoRole });
  return { html, w: words(html), agenda };
}

describe('the weekly meeting screen', { timeout: 60_000 }, () => {
  it('says it is loading the meeting, never an empty agenda, until the server answers', async () => {
    const app = await loadApp({ role: 'owner', sample: false, routes: { '/api/page/meeting': hang } });
    const w = words(app.render('meeting'));
    expect(w).toMatch(/Loading/i);
    expect(w).not.toMatch(/Start meeting/);
  });

  it('a manager gets the start button; the accountant gets none, nor any control that changes an action', async () => {
    const own = await ready({ canAct: true });
    expect(own.w).toMatch(/Start meeting/);
    expect(own.w).toMatch(/Reschedule/);
    const acct = await ready({ canAct: false }, { role: 'accountant' });
    expect(acct.w).toMatch(/Ready for this week’s meeting/);
    expect(acct.w).not.toMatch(/Start meeting/);
    expect(acct.w).not.toMatch(/Reschedule|Attendees/);
    const act = { id: 'a1', roomId: 'oakland', sourceKey: 'manual:x', title: 'Call the linen supplier', owner: 'GM', due: '2026-11-20', status: 'open', priority: 'normal', doneWhen: '', approval: 'None', version: 1 };
    const listed = await ready({ canAct: false, actions: [act] }, { role: 'accountant' });
    expect(listed.w).toMatch(/Call the linen supplier/);
    expect(listed.html).not.toMatch(/Mark done: Call the linen supplier/);
    const managed = await ready({ canAct: true, actions: [act] });
    expect(managed.html).toMatch(/Mark done: Call the linen supplier/);
  });

  it('says plainly when email is off, and nothing when it is on or unknown', async () => {
    expect((await ready({ mail: false })).w).toMatch(/Email isn’t switched on for Coversight yet, so reminders about this meeting and its actions show in the bell only/);
    expect((await ready({ mail: true })).html).not.toMatch(/data-mail=/);
    expect((await ready({ mail: null })).html).not.toMatch(/data-mail=/);
  });

  it('decisions picked without plan hours say why they are the top findings', async () => {
    const { CV_D } = await import('../components/screens/core.jsx');
    const base = buildAgenda(CV_D, { sample: true, now: new Date('2026-11-10T17:00:00Z') });
    expect(base.items.some((x) => x.seg === 'D')).toBe(true);
    const r = await ready({ agenda: { ...base, noHours: true } });
    expect(r.w).toMatch(/No manager hours are set for this week’s plan yet/);
    expect((await ready({ agenda: base })).html).not.toMatch(/data-nohours/);
  });

  it('a real restaurant whose newest data is weeks old is not told it is last week', async () => {
    const { CV_D } = await import('../components/screens/core.jsx');
    const base = buildAgenda(CV_D, { sample: true, now: new Date('2026-11-10T17:00:00Z') });
    const old = await ready({ sample: false, agenda: { ...base, dataThrough: '2026-01-04' } });
    expect(old.w).toMatch(/Latest week on file/);
    expect(old.w).toMatch(/Your data runs to/);
    const sampleRoom = await ready({ sample: true, agenda: { ...base, dataThrough: '2026-01-04' } });
    expect(sampleRoom.w).not.toMatch(/Latest week on file/);
  });
});
