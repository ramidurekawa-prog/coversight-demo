// The health summary on System (B9.7, B9.2's screen part): one plain status line first, then the alerts that are on
// with the runbook's one-line "what to do", then the job queue by plain name. A group with nothing wrong reads one
// calm line, never a table of zeros; no raw job id, error text or key is drawn; Run now only where the runbook
// offers it. The words are worked out in lib/ops/health.js from what GET /api/system/health returns.
import { readFileSync } from 'node:fs';

import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { can, ROLES } from '../lib/auth/roles.js';
import { agoWords, ALERT_WORDS, healthView, JOB_NAMES, NOT_FROM_HERE } from '../lib/ops/health.js';
import { hang, loadApp, reply, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const span = (count = 0, oldestAgeMs = 0) => ({ count, oldestAgeMs, newestAgeMs: oldestAgeMs });
/** A summary with nothing wrong, as the route answers for a real group. */
const quiet = (over = {}) => ({
  at: '2026-12-05T18:00:00.000Z', sample: false, alerts: [],
  events: { waiting: 0, oldestWaitingAgeMs: 0, dead: 0, oldestDeadAgeMs: 0 },
  jobs: { scheduler: true, failed: [], unfinished: [], overdue: [] },
  queue: { queued: 0, retrying: 0, running: 0, oldestQueuedAgeMs: 0, dead: 0, oldestDeadAgeMs: 0, deadJobs: [], open: [] },
  mail: { provider: true, skipped: span(), failed: span(), waiting: span() },
  invoices: { provider: false, pending: { count: 0, oldestAgeMs: 0 }, retrying: 0, stopped: { count: 0, oldestAgeMs: 0 }, partWay: 0, unsure: 0 },
  feeds: { stale: 0, rooms: [] }, held: {}, ...over,
});
/** A summary with something of every kind. */
const busy = () => quiet({
  alerts: ['events.dead', 'jobs.failed', 'jobs.overdue', 'jobs.dead', 'mail.failed', 'invoices.retrying', 'feeds.stale'],
  events: { waiting: 0, oldestWaitingAgeMs: 0, dead: 2, oldestDeadAgeMs: 3 * HOUR },
  jobs: { scheduler: true, failed: [{ job: 'proof', ageMs: 5 * HOUR }, { job: 'billing', ageMs: 2 * DAY }], unfinished: [], overdue: [{ job: 'mise', ageMs: 3 * HOUR, lastRunAgeMs: null }] },
  queue: {
    queued: 1, retrying: 1, running: 1, oldestQueuedAgeMs: 2 * HOUR, dead: 1, oldestDeadAgeMs: 8 * HOUR, deadJobs: [{ job: 'trends', count: 1, ageMs: 8 * HOUR }],
    open: [{ job: 'cleanup', state: 'running', count: 1, ageMs: MIN }, { job: 'sous', state: 'retrying', count: 1, ageMs: 30 * MIN }, { job: 'detection', state: 'waiting', count: 1, ageMs: 2 * HOUR }],
  },
  mail: { provider: true, skipped: span(), failed: span(3, DAY), waiting: span() },
  invoices: { provider: true, pending: { count: 0, oldestAgeMs: 0 }, retrying: 0, stopped: { count: 0, oldestAgeMs: 0 }, partWay: 0, unsure: 0 },
  feeds: { stale: 2, rooms: [{ roomId: 'oakland', total: 6, healthy: 4, stale: 2, partial: 0, off: 0 }] },
});

describe('the words behind the health summary (lib/ops/health.js)', () => {
  it('nothing wrong is one calm line: no alerts, no queue rows, no zeros', () => {
    const v = healthView(quiet());
    expect(v).toMatchObject({ calm: true, line: 'Everything is running.', alerts: [], queue: [], sends: 0 });
    // A sample group (feeds and invoices are not reported) and a database with no queue table read the same.
    expect(healthView(quiet({ sample: true, invoices: null, feeds: null, queue: null, held: { queue: 'x', feeds: 'y', invoices: 'z' } }))).toMatchObject({ calm: true, alerts: [], queue: [] });
  });

  it('says how many things need a look, each with what it is and the one thing to do', () => {
    const v = healthView(busy());
    expect(v.calm).toBe(false);
    expect(v.line).toBe('7 things need a look.');
    expect(healthView(quiet({ alerts: ['mail.failed'], mail: { provider: true, skipped: span(), failed: span(1, HOUR), waiting: span() } })).line).toBe('1 thing needs a look.');
    for (const a of v.alerts) {
      expect(a.say, a.id).toMatch(/\.$/);
      expect(a.todo, a.id).toMatch(/\.$/);
    }
    const by = Object.fromEntries(v.alerts.map((a) => [a.id, a]));
    expect(by['mail.failed'].say).toBe('3 emails were refused by the mail provider.');
    expect(by['feeds.stale'].say).toBe('2 data feeds need updating.');
    expect(by['jobs.failed'].acts).toEqual([
      { job: 'proof', name: 'Test checkpoints', when: 'failed 5 h ago', run: true, why: null },
      { job: 'billing', name: 'Invoice draft', when: 'failed 2 days ago', run: false, why: NOT_FROM_HERE.billing },
    ]);
    expect(by['jobs.overdue'].acts).toEqual([{ job: 'mise', name: 'Mise’s nightly read', when: 'due 3 h ago', run: true, why: null }]);
    expect(by['jobs.dead'].acts).toEqual([{ job: 'trends', name: 'Trends check', when: 'gave up 8 h ago', run: true, why: null }]);
    // Dead follow-up work: the runbook's safe action is a Run now of Mise.
    expect(by['events.dead'].acts).toEqual([{ job: 'mise', name: 'Mise’s nightly read', when: 'stopped 3 h ago', run: true, why: null }]);
  });

  it('lists the queue by plain name: running, trying again, waiting, gave up, and since when', () => {
    expect(healthView(busy()).queue).toEqual([
      { job: 'cleanup', name: 'Clean-up', state: 'running', word: 'Running', mark: 'ok', when: 'started 1 min ago', count: 1 },
      { job: 'sous', name: 'Sous’s nightly read', state: 'retrying', word: 'Trying again', mark: 'warn', when: 'since 30 min ago', count: 1 },
      { job: 'detection', name: 'Nightly findings check', state: 'waiting', word: 'Waiting', mark: 'warn', when: 'since 2 h ago', count: 1 },
      { job: 'trends', name: 'Trends check', state: 'dead', word: 'Gave up', mark: 'no', when: '8 h ago', count: 1 },
    ]);
    // Something waiting with no alert on is still nothing wrong: the calm line, with the queue under it.
    const v = healthView(quiet({ queue: { ...quiet().queue, queued: 1, open: [{ job: 'proof', state: 'waiting', count: 1, ageMs: 5 * MIN }] } }));
    expect(v.calm).toBe(true);
    expect(v.queue).toHaveLength(1);
  });

  it('holds every Run now while one would also send an invoice to Stripe (the runbook: a money step)', () => {
    const h = busy();
    h.invoices = { ...h.invoices, provider: true, pending: { count: 2, oldestAgeMs: HOUR } };
    const v = healthView(h);
    expect(v.sends).toBe(2);
    expect(v.alerts.flatMap((a) => a.acts).some((x) => x.run)).toBe(false);
    // Stripe not connected: nothing would be sent, so the buttons stay.
    h.invoices = { ...h.invoices, provider: false };
    expect(healthView(h).sends).toBe(0);
    expect(healthView(h).alerts.flatMap((a) => a.acts).some((x) => x.run)).toBe(true);
  });

  it('never offers a job the route refuses or the runbook keeps for a go-ahead', () => {
    const h = quiet({ alerts: ['jobs.failed'], jobs: { scheduler: true, failed: ['cleanup', 'train', 'billing'].map((job) => ({ job, ageMs: HOUR })), unfinished: [], overdue: [] } });
    for (const a of healthView(h).alerts[0].acts) {
      expect(a.run, a.job).toBe(false);
      expect(a.why, a.job).toBeTruthy();
    }
  });

  it('a job or alert it has no words for is said plainly, never by its id', () => {
    const h = quiet({ alerts: ['jobs.failed', 'new.alert'], jobs: { scheduler: true, failed: [{ job: 'brand_new', ageMs: HOUR }], unfinished: [], overdue: [] } });
    const v = healthView(h);
    expect(v.alerts.map((a) => a.id)).toEqual(['jobs.failed', 'new.alert']);
    expect(JSON.stringify(v.alerts.map(({ id, acts, ...said }) => [said, acts.map(({ job, ...x }) => x)]))).not.toMatch(/brand_new|new\.alert/);
  });

  it('says an age in a few plain words', () => {
    expect([20_000, 12 * MIN, 5 * HOUR, 30 * HOUR, 9 * DAY].map(agoWords)).toEqual(['just now', '12 min ago', '5 h ago', '1 day ago', '9 days ago']);
  });
});

describe('the words keep up with the server and the runbook', () => {
  it('has a plain name for every job and words for every alert', async () => {
    const { JOBS } = await import('../server/jobs');
    const { ALERTS } = await import('../server/ops-health');
    expect(Object.keys(JOB_NAMES).sort()).toEqual(Object.keys(JOBS).sort());
    expect(Object.keys(ALERT_WORDS).sort()).toEqual(Object.keys(ALERTS).sort());
    // A plain name is words, never the job's id.
    for (const [job, name] of Object.entries(JOB_NAMES)) expect(name, job).toMatch(/^[A-Z7].*[a-z]/);
  });

  it('offers Run now only under an alert whose runbook section gives Run now as the safe action', () => {
    const text = readFileSync('docs/release/RUNBOOK.md', 'utf8');
    const sections = [...text.matchAll(/^### `([a-z.]+)`\n([\s\S]*?)(?=^##+ |(?![\s\S]))/gm)].map((m) => ({ id: m[1], body: m[2] }));
    const offering = sections.filter((s) => s.body.slice(s.body.indexOf('**Safe.**'), s.body.indexOf('**Needs Ramidu’s go-ahead.**')).includes('Run now')).map((s) => s.id);
    const mine = Object.entries(ALERT_WORDS).filter(([, w]) => w.runs).map(([id]) => id);
    for (const id of mine) expect(offering, id).toContain(id);
    // The runbook's feeds.stale offers a Run now of `links` or `sync`; the summary does not say which feed, so the screen names Sources instead.
    expect(offering.filter((id) => !mine.includes(id))).toEqual(['feeds.stale']);
    // The jobs the runbook keeps for Ramidu's go-ahead, or the route refuses.
    expect(Object.keys(NOT_FROM_HERE).sort()).toEqual(['billing', 'cleanup', 'train']);
    expect(text).toMatch(/A failed `billing` run \(it drafts invoices: money\),\s+a failed `cleanup` or `train`/);
  });
});

describe('System shows the health summary to the roles that may read it', () => {
  const healthRoute = (body) => ({ '/api/system/health': () => reply(body) });

  it('an owner and an admin see it arriving; a GM, who may open System but not read the summary, sees nothing of it', async () => {
    for (const role of ROLES) {
      if (!can(role, 'policy.write')) continue; // may not open System at all
      const app = await loadApp({ role, routes: { '/api/system/health': hang } });
      const w = words(app.render('system'));
      if (can(role, 'group.manage')) expect(w, role).toMatch(/Loading the system’s status/);
      else expect(w, role).not.toMatch(/system’s status/);
    }
    // The browser-only demo has no server to ask.
    const demo = await loadApp({ role: null });
    expect(words(demo.render('system'))).not.toMatch(/system’s status/);
  });

  it('nothing wrong draws one calm line and no table', async () => {
    const app = await loadApp({ role: 'owner', routes: healthRoute(quiet()) });
    const { HealthView } = await import('../components/screens/live.jsx');
    const html = app.renderEl(<HealthView view={healthView(quiet())} at={Date.UTC(2026, 11, 5, 18)} />);
    expect(words(html)).toMatch(/^Everything is running\. Checked /);
    expect(html).not.toMatch(/<table|<li|Run now/);
    expect(words(html)).not.toMatch(/\b0\b/);
  });

  it('with alerts on: the status line first, each alert’s one thing to do, the queue by plain name, Run now where offered', async () => {
    const app = await loadApp({ role: 'owner', routes: healthRoute(busy()) });
    const { HealthView } = await import('../components/screens/live.jsx');
    const html = app.renderEl(<HealthView view={healthView(busy())} at={Date.UTC(2026, 11, 5, 18)} onRun={() => {}} />);
    const w = words(html);
    expect(w).toMatch(/^7 things need a look\./);
    expect(w).toMatch(/Test checkpoints failed 5 h ago Run now/);
    expect(w).toMatch(/Invoice draft failed 2 days ago It drafts invoices/);
    expect(w).toMatch(/Trying again/);
    expect(w).toMatch(/Gave up/);
    // Plain names only: no job id, no field name, nothing a person would have to decode.
    expect(w).not.toMatch(/\b(proof|detection|reverify|mise\b(?!’)|sous\b(?!’)|cleanup|deadJobs|ageMs|jobs\.|events\.|mail\.|invoices\.|feeds\.)/);
    expect((html.match(/Run now/g) || []).length).toBe(4); // checkpoints, the two Mise rows, trends
  });

  it('a Run now that would send an invoice is on hold, with the reason, and no button is drawn', async () => {
    const h = busy();
    h.invoices = { ...h.invoices, provider: true, pending: { count: 1, oldestAgeMs: HOUR } };
    const app = await loadApp({ role: 'owner', routes: healthRoute(h) });
    const { HealthView } = await import('../components/screens/live.jsx');
    const html = app.renderEl(<HealthView view={healthView(h)} at={Date.now()} onRun={() => {}} />);
    expect(words(html)).toMatch(/On hold\. Running a job now would also send 1 invoice that is waiting to go to Stripe/);
    expect(html).not.toMatch(/Run now<\/button>/);
  });

  it('Run now posts the job and answers in plain words, never the run’s own error text', async () => {
    const SECRET = 'ECONNREFUSED sk_live_abc at pg://db';
    const app = await loadApp({ role: 'owner', routes: { '/api/jobs': (init) => reply({ result: { ok: JSON.parse(init.body).job !== 'proof', detail: { error: SECRET } }, status: { jobs: [] } }) } });
    const { runJobNow } = await import('../components/screens/live.jsx');
    expect(await runJobNow('trends')).toEqual({ ok: true, say: 'Trends check ran.' });
    const bad = await runJobNow('proof');
    expect(bad.ok).toBe(false);
    expect(bad.error).toBe('Test checkpoints ran and failed again. Nothing else was changed.');
    expect(JSON.stringify(bad)).not.toContain('ECONNREFUSED');
    expect(app.calls.filter((c) => c.path.startsWith('/api/jobs')).map((c) => [c.method, c.body])).toEqual([['POST', { job: 'trends' }], ['POST', { job: 'proof' }]]);
  });
});
