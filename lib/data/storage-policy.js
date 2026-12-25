/**
 * What Coversight keeps for a group, for how long, and what the owner's
 * export carries (docs/STORAGE.md). One entry per table that holds a group's
 * rows; tests/storage-policy.test.js fails when a table is added to
 * server/db/schema.ts without one, or when the numbers here drift from the
 * code that enforces them.
 *
 *   keep    days a row is kept, or null for as long as the group exists.
 *           Deleting the group removes every row (orgs cascade).
 *   by      where that limit is enforced (null when nothing is pruned).
 *   export  'all' | 'some' (named columns left out, see why) | 'no'.
 *   why     one plain line: what the table is, and any column or table
 *           the export leaves out and the reason.
 *
 * Pure: no imports, no server code.
 */

/** Days kept for the tables that are pruned. Each matches the constant that enforces it. */
export const KEEP = {
  /**
   * A restaurant's original data (what a POS, 7shifts or an upload sent, and the standard rows read from it):
   * 7 years, so a billed result can be rebuilt for an audit. Decided by Ramidu, 2026-12-04. Applies to the
   * raw and standard tables once they exist (docs/STORAGE.md, step 2); pos_days keeps its own year until then.
   */
  originalYears: 7,
  /** Toast business days as pulled (server/pos-sync.ts SYNC.keepDays): a year plus a week, for year-on-year. */
  posDays: 371,
  /** Daily summaries (lib/data/page/daily.js KEEP_DAYS): two years, so every day has a year-before. */
  dailyDays: 731,
  /** A save's request key, replayable for 30 days (server/jobs.ts runCleanup). */
  inputRequests: 30,
  /** Outbox events once done (server/jobs.ts runCleanup). Dead ones stay until a person has looked. */
  eventsDone: 30,
  /** "Try the sample" guests and their private sample copies (server/jobs.ts runCleanup). */
  sampleGuests: 30,
  /** The record of what was sent to outside services (server/egress.ts, pruned by runCleanup): two years. */
  egress: 731,
  /** Staff names on stored days: after three years a stand-in takes the name's place (server/forget-person.ts ageNames). */
  staffNames: 3 * 365,
  /** Encrypted backups outside the database (server/backup.ts): 35 days, so a deleted group is gone from them by then. */
  backups: 35,
};

export const STORAGE = {
  rooms: { keep: null, by: null, export: 'all', why: 'The group’s locations.' },
  memberships: { keep: null, by: null, export: 'some', why: 'Who is in the group, exported as members (name, email, role, rooms); sign-in records stay out.' },
  room_data: { keep: null, by: null, export: 'all', why: 'Each room’s base data by kind, in the shape the model reads.' },
  inputs: { keep: null, by: null, export: 'some', why: 'Every hand-entered or imported entry, undone ones included; who saved it stays out.' },
  input_heads: { keep: null, by: null, export: 'no', why: 'A pointer to the current entry per kind; rebuilt from inputs.' },
  input_requests: { keep: KEEP.inputRequests, by: 'cleanup job', export: 'no', why: 'Save-attempt keys that stop a double save; short-lived machinery.' },
  events: { keep: KEEP.eventsDone, by: 'cleanup job (done ones)', export: 'no', why: 'The outbox of follow-up work after a save; machinery.' },
  actions: { keep: null, by: null, export: 'some', why: 'Operator decisions, every value kept; other people’s personal rows stay out.' },
  audit_log: { keep: null, by: null, export: 'some', why: 'Who changed what; the person’s id stays out.' },
  test_windows: { keep: null, by: null, export: 'all', why: 'Every test, its result and what was booked.' },
  ledger_entries: { keep: null, by: null, export: 'all', why: 'Every line of every final invoice, locked: what was billed and every credit, applied once.' },
  test_results: { keep: null, by: null, export: 'all', why: 'Every version a test result reached, locked: what was booked, reversed or paused, and the evidence it was read from.' },
  job_runs: { keep: null, by: null, export: 'no', why: 'When each nightly job ran and what it found; machinery, shown on System.' },
  snapshots: { keep: null, by: null, export: 'some', why: 'The nightly detection’s latest output per room; the network model copy stays out (not the group’s data).' },
  tasks: { keep: null, by: null, export: 'all', why: 'Approved changes and whether the data confirmed them.' },
  notifications: { keep: null, by: null, export: 'all', why: 'What the group was told.' },
  outbox: { keep: null, by: null, export: 'some', why: 'Emails sent, without their bodies (reset links and codes stay out).' },
  invites: { keep: null, by: null, export: 'no', why: 'Pending invites; stored hashed tokens are never exported.' },
  invoices: { keep: null, by: null, export: 'all', why: 'Coversight’s invoices to the group, with lines and accruals.' },
  toast_connections: { keep: null, by: null, export: 'some', why: 'The Toast link: restaurants and sync state; the client id and sealed secret stay out.' },
  pos_days: { keep: KEEP.posDays, by: 'Toast sync', export: 'all', why: 'Each business day pulled from Toast, as mapped rows.' },
  linked_sources: { keep: null, by: null, export: 'some', why: 'Linked Google Sheets and Dropbox files and what each pull found; who linked it stays out.' },
  agent_cycles: { keep: null, by: null, export: 'no', why: 'Runs of the agent crew; machinery, its proposals are exported.' },
  agent_events: { keep: null, by: null, export: 'no', why: 'Messages between agents inside a run; machinery.' },
  agent_runs: { keep: null, by: null, export: 'no', why: 'Each agent’s run log; machinery.' },
  agent_proposals: { keep: null, by: null, export: 'all', why: 'What the agents proposed and what a person decided.' },
  meeting_sessions: { keep: null, by: null, export: 'all', why: 'Weekly meetings: agenda, notes and record.' },
  meeting_actions: { keep: null, by: null, export: 'all', why: 'Actions agreed in meetings and their history.' },
  task_events: { keep: null, by: null, export: 'some', why: 'Who changed a task or a meeting action, when, from what to what; kept with the task. Exported without the person’s id (a person or the system).' },
  forecast_issues: { keep: null, by: null, export: 'all', why: 'What Covercast forecast for a day, as issued, and how the day turned out; the live accuracy record is read from it, so it is kept with the group.' },
  job_queue: { keep: KEEP.eventsDone, by: 'cleanup job (ended ones)', export: 'no', why: 'The queue the scheduled jobs run from; machinery.' },
  daily_days: { keep: KEEP.dailyDays, by: 'Daily page rebuild', export: 'all', why: 'One summary per business day.' },
  daily_notes: { keep: null, by: null, export: 'some', why: 'What happened on a day, in a manager’s words; the person’s id stays out (their name is kept).' },
  service_live: { keep: null, by: null, export: 'all', why: 'Covers by 15 minutes during service, and hand entries.' },
  staff_connections: { keep: null, by: null, export: 'some', why: 'The 7shifts link: locations and roles; the company id and sealed token stay out.' },
  org_security: { keep: null, by: null, export: 'all', why: 'The group’s sign-in rules.' },
  security_events: { keep: null, by: null, export: 'some', why: 'The group’s security log; IP addresses stay out.' },
  // The storage layer for real restaurants (docs/STORAGE.md). Kept 7 years (KEEP.originalYears), enforced by the
  // cleanup job. Not in the one-file export: a year of one location is close to a million rows, too big for one
  // download; a per-table download is the next step (docs/STORAGE.md, "Still to do").
  ingest_runs: { keep: KEEP.originalYears * 365, by: 'cleanup job', export: 'no', why: 'Every pull, upload and recompute: what came in and what was refused.' },
  raw_payloads: { keep: KEEP.originalYears * 365, by: 'cleanup job', export: 'no', why: 'Exactly what each source sent, compressed; the record every standard row is rebuilt from.' },
  std_days: { keep: KEEP.originalYears * 365, by: 'cleanup job', export: 'no', why: 'Each stored business day by revision, with its totals in cents. Not in the one-file export (too many rows): the owner downloads it as CSV from /api/storage/download.' },
  std_checks: { keep: KEEP.originalYears * 365, by: 'cleanup job', export: 'no', why: 'Checks in whole cents, people as references only. Not in the one-file export (too many rows): the owner downloads it as CSV from /api/storage/download.' },
  std_lines: { keep: KEEP.originalYears * 365, by: 'cleanup job', export: 'no', why: 'Lines on each check. Not in the one-file export (too many rows): the owner downloads it as CSV from /api/storage/download.' },
  std_payments: { keep: KEEP.originalYears * 365, by: 'cleanup job', export: 'no', why: 'Payments and refunds on each check. Not in the one-file export (too many rows): the owner downloads it as CSV from /api/storage/download.' },
  std_shifts: { keep: KEEP.originalYears * 365, by: 'cleanup job', export: 'no', why: 'Worked and scheduled shifts. Not in the one-file export (too many rows): the owner downloads it as CSV from /api/storage/download.' },
  std_invoice_lines: { keep: KEEP.originalYears * 365, by: 'cleanup job', export: 'no', why: 'Supplier invoice and delivery lines per entry (the entries themselves are exported as inputs). Not in the one-file export (too many rows): the owner downloads it as CSV from /api/storage/download.' },
  std_count_lines: { keep: KEEP.originalYears * 365, by: 'cleanup job', export: 'no', why: 'Inventory count lines per entry (the entries themselves are exported as inputs). Not in the one-file export (too many rows): the owner downloads it as CSV from /api/storage/download.' },
  data_egress: { keep: KEEP.egress, by: 'cleanup job', export: 'all', why: 'Every time the group’s data went to an outside service: which one, what for, how big, and a fingerprint of what was sent. Never the content.' },
  audit_seals: { keep: null, by: null, export: 'all', why: 'The nightly seals over the group’s history. Keep an export and you can prove later that nothing in the history was changed.' },
  sso_providers: { keep: null, by: null, export: 'no', why: 'Company sign-in set-up; holds sealed secrets, set up again on a new system.' },
};

/** Tables keyed by a test window rather than a group; they follow their window. */
export const CHILD_TABLES = { checkpoints: 'test_windows' };
