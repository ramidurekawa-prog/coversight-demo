// The words System says about the health summary (GET /api/system/health, server/ops-health.ts). Pure: it turns
// the route's counts, ages and job names into one status line, the alerts that are on with the one thing to do
// (docs/release/RUNBOOK.md, each alert's "Safe" paragraph in one line), and the job queue by plain name.
// Every number shown is one the route returned; nothing here is typed. A job or alert is never said by its id.
// tests/system-health.test.jsx keeps the names and words level with server/jobs.ts, ALERTS and the runbook.

/** Each job's plain name: what a person would call it, never its id. */
export const JOB_NAMES = {
  sync: 'Toast sync',
  links: 'Linked sheets',
  agents: 'The crew’s nightly check',
  detection: 'Nightly findings check',
  proof: 'Test checkpoints',
  reverify: 'Re-check of verified tests',
  billing: 'Invoice draft',
  cleanup: 'Clean-up',
  live: 'Tonight’s live pull',
  meeting: 'Meeting reminders',
  trends: 'Trends check',
  week: 'Week in review',
  portfolio: 'All rooms ranking',
  mise: 'Mise’s nightly read',
  sous: 'Sous’s nightly read',
  industry: 'Industry data',
  schedules: '7shifts schedules',
  recompute: 'Stored days check',
  train: 'Model training',
  seal: 'History seal',
  backup: 'Nightly copy',
};
const nameOf = (job) => JOB_NAMES[job] || 'A scheduled job';

/** Jobs with no Run now here: the route refuses two, and the runbook keeps the invoice draft for a go-ahead (money). */
export const NOT_FROM_HERE = {
  billing: 'It drafts invoices, so it isn’t run from here.',
  cleanup: 'It runs again on its own tonight.',
  train: 'It runs again on its own tonight.',
};

/** An age in a few plain words. */
export function agoWords(ms) {
  const m = Math.round((ms || 0) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60 && Math.round(m / 60) < 24) return `${Math.round(m / 60)} h ago`;
  const d = Math.max(1, Math.round(m / 1440));
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

const n = (count, one, many) => `${count} ${count === 1 ? one : many}`;
const jobsOf = (list, verb) => (list || []).map((j) => ({ job: j.job, when: `${verb} ${agoWords(j.ageMs)}` }));

/**
 * What each alert says, the one thing to do, and which jobs it names. `runs`: the runbook gives Run now as the
 * safe action for it, so its jobs get the button.
 */
export const ALERT_WORDS = {
  'events.dead': {
    runs: true,
    say: () => 'Some follow-up work after a save stopped.',
    todo: 'Your saved data is safe. Run Mise’s nightly read now and it catches up.',
    acts: (h) => [{ job: 'mise', when: `stopped ${agoWords(h.events?.oldestDeadAgeMs)}` }],
  },
  'events.waiting': {
    runs: true,
    say: () => 'Follow-up work after a save has waited too long.',
    todo: 'Run a job now and the waiting work is done with it.',
    acts: (h) => [{ job: 'detection', when: `waiting since ${agoWords(h.events?.oldestWaitingAgeMs)}` }],
  },
  'jobs.failed': {
    runs: true,
    say: (h) => `${n(h.jobs?.failed?.length ?? 0, 'job', 'jobs')} failed last time.`,
    todo: 'Run it again once the cause is fixed.',
    acts: (h) => jobsOf(h.jobs?.failed, 'failed'),
  },
  'jobs.unfinished': {
    runs: true,
    say: (h) => `${n(h.jobs?.unfinished?.length ?? 0, 'job', 'jobs')} started and never finished.`,
    todo: 'Run it again. What it had already done is kept.',
    acts: (h) => jobsOf(h.jobs?.unfinished, 'started'),
  },
  'jobs.overdue': {
    runs: true,
    say: (h) => `${n(h.jobs?.overdue?.length ?? 0, 'job', 'jobs')} didn’t run on time.`,
    todo: 'Run it now.',
    acts: (h) => jobsOf(h.jobs?.overdue, 'due'),
  },
  'jobs.dead': {
    runs: true,
    say: (h) => `${n(h.queue?.deadJobs?.length ?? 0, 'job', 'jobs')} gave up after the last try.`,
    todo: 'It is tried again at its next time. Run it now to do the work sooner.',
    acts: (h) => jobsOf(h.queue?.deadJobs, 'gave up'),
  },
  'mail.skipped': {
    say: (h) => `${n(h.mail?.skipped?.count ?? 0, 'email was', 'emails were')} kept, not sent: no email provider is set.`,
    todo: 'Nothing to do. The same notes are in each person’s bell.',
  },
  'mail.failed': {
    say: (h) => `${n(h.mail?.failed?.count ?? 0, 'email was', 'emails were')} refused by the mail provider.`,
    todo: 'Write it again, to a corrected address if that was the cause. The note is still in the person’s bell.',
  },
  'invoices.stopped': {
    say: (h) => `${n(h.invoices?.stopped?.count ?? 0, 'invoice', 'invoices')} stopped on the way to Stripe.`,
    todo: 'Read the reason on Billing and fix what it names.',
  },
  'invoices.retrying': {
    say: (h) => `${n(h.invoices?.retrying ?? 0, 'invoice is', 'invoices are')} being sent to Stripe again.`,
    todo: 'Nothing to do. It tries again by itself.',
  },
  'history.changed': {
    say: () => 'Part of your past record no longer matches its seal.',
    todo: 'Download your data now and keep it. Coversight is looking into it.',
  },
  'backup.off': {
    say: () => 'The nightly copy outside our main database isn’t on yet.',
    todo: 'Nothing for you to do. Coversight switches it on.',
  },
  'feeds.stale': {
    say: (h) => `${n(h.feeds?.stale ?? 0, 'data feed needs', 'data feeds need')} updating.`,
    todo: 'Bring it up to date the way Sources says.',
  },
};

const QUEUE_WORDS = {
  running: { word: 'Running', mark: 'ok', when: (ms) => `started ${agoWords(ms)}` },
  retrying: { word: 'Trying again', mark: 'warn', when: (ms) => `since ${agoWords(ms)}` },
  waiting: { word: 'Waiting', mark: 'warn', when: (ms) => `since ${agoWords(ms)}` },
  dead: { word: 'Gave up', mark: 'no', when: (ms) => agoWords(ms) },
};

/**
 * The summary as System draws it.
 *   calm    no alert is on
 *   line    the one status line
 *   sends   invoices a Run now would also send to Stripe (the runbook: a money step, so every Run now is held)
 *   alerts  [{ id, say, todo, acts: [{ job, name, when, run, why }] }]
 *   queue   [{ job, name, state, word, mark, when, count }] running, trying again, waiting, then gave up
 * @param {any} h what GET /api/system/health returned
 */
export function healthView(h) {
  const on = Array.isArray(h?.alerts) ? h.alerts : [];
  const sends = h?.invoices?.provider ? h.invoices.pending?.count ?? 0 : 0;
  const alerts = on.map((id) => {
    const w = ALERT_WORDS[id];
    if (!w) return { id, say: 'Something needs a look.', todo: 'Ask Coversight what it is.', acts: [] };
    const acts = (w.acts ? w.acts(h) : []).map((a) => {
      const why = NOT_FROM_HERE[a.job] || null;
      return { job: a.job, name: nameOf(a.job), when: a.when, run: !!w.runs && !why && !sends && a.job in JOB_NAMES, why };
    });
    return { id, say: w.say(h), todo: w.todo, acts };
  });
  const row = (job, state, count, ageMs) => ({ job, name: nameOf(job), state, word: QUEUE_WORDS[state].word, mark: QUEUE_WORDS[state].mark, when: QUEUE_WORDS[state].when(ageMs), count });
  const queue = [
    ...(h?.queue?.open || []).filter((r) => QUEUE_WORDS[r.state]).map((r) => row(r.job, r.state, r.count, r.ageMs)),
    ...(h?.queue?.deadJobs || []).map((r) => row(r.job, 'dead', r.count, r.ageMs)),
  ];
  const calm = alerts.length === 0;
  return { calm, line: calm ? 'Everything is running.' : `${n(alerts.length, 'thing needs', 'things need')} a look.`, sends, alerts, queue };
}
