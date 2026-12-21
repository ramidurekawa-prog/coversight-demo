/**
 * What Coversight holds for a group, who may see it, and every place it can go (docs/GOVERNANCE.md).
 * The storage rules (how long, what the export carries) are lib/data/storage-policy.js; this adds what kind of
 * data each table holds and the register of outside services. tests/governance.test.ts fails when a table has no
 * class, when server code calls a host that is not in PROVIDERS, or when an AI call skips the owner's choice.
 *
 * Pure: no server code.
 */
import { CHILD_TABLES, STORAGE } from './storage-policy.js';

/** The kinds of data held, in the words the owner reads. `who`: who may see it (lib/auth/roles.js enforces it). */
export const CLASSES = {
  sales: { label: 'Sales, menu and costs', who: 'Your team, each person by role and location', people: false },
  staff: { label: 'Staff shifts and pay', who: 'Owners, admins and managers. Floor managers see schedule names only', people: true },
  decisions: { label: 'Decisions, tasks and meetings', who: 'Your team, each person by role and location', people: true },
  proof: { label: 'Tests, savings and invoices', who: 'Owners, admins and your accountant', people: false },
  access: { label: 'Who has access and what changed', who: 'Owners and admins', people: true },
  keys: { label: 'Keys to your other systems', who: 'Nobody. They are sealed and never shown', people: false },
  machinery: { label: 'Coversight’s own running notes', who: 'Coversight only', people: false },
};

/** Every table that holds a group's rows, by the most sensitive kind of data in it. */
export const TABLE_CLASS = {
  rooms: 'sales', room_data: 'staff', inputs: 'staff', pos_days: 'staff', daily_days: 'sales', daily_notes: 'decisions', service_live: 'sales',
  raw_payloads: 'staff', std_days: 'staff', std_checks: 'sales', std_lines: 'sales', std_payments: 'sales', std_shifts: 'staff', std_invoice_lines: 'sales', std_count_lines: 'sales',
  forecast_issues: 'sales', linked_sources: 'sales',
  actions: 'decisions', tasks: 'decisions', task_events: 'decisions', meeting_sessions: 'decisions', meeting_actions: 'decisions', agent_proposals: 'decisions', notifications: 'decisions', outbox: 'decisions',
  test_windows: 'proof', test_results: 'proof', checkpoints: 'proof', invoices: 'proof', ledger_entries: 'proof',
  memberships: 'access', invites: 'access', audit_log: 'access', security_events: 'access', org_security: 'access', data_egress: 'access', audit_seals: 'access',
  toast_connections: 'keys', staff_connections: 'keys', sso_providers: 'keys',
  input_heads: 'machinery', input_requests: 'machinery', events: 'machinery', job_runs: 'machinery', job_queue: 'machinery', snapshots: 'machinery', ingest_runs: 'machinery', agent_cycles: 'machinery', agent_events: 'machinery', agent_runs: 'machinery',
};

/**
 * Every outside service the server can call. `gets`: what of a group's is sent, in plain words (null: nothing of a
 * group's). `on`: the setting that switches it on. `choice`: the owner's own switch, when there is one.
 * `hosts` are matched on the end of the name, so one entry covers a vendor's regions.
 */
export const PROVIDERS = {
  neon: { label: 'Neon', role: 'The database', hosts: [], gets: 'Everything Coversight keeps, encrypted by the host', on: 'DATABASE_URL', ai: false },
  vercel: { label: 'Vercel', role: 'Runs the site', hosts: [], gets: 'Every page and save passes through it', on: null, ai: false },
  backup: { label: 'Backup storage', role: 'The nightly copy', hosts: [], gets: 'A full copy, locked before it leaves with a key only Coversight holds', on: 'BACKUP_S3_BUCKET', ai: false },
  anthropic: { label: 'Anthropic (Claude)', role: 'Sous, briefs, reading photos', hosts: ['api.anthropic.com'], gets: 'The facts a question needs, what was typed, and any photo you ask it to read. May include staff first names', on: 'ANTHROPIC_API_KEY', choice: 'data.ai', ai: true },
  openai: { label: 'OpenAI', role: 'A stand-in for some AI jobs', hosts: ['api.openai.com'], gets: 'The same as Claude, only for a job pointed at it', on: 'OPENAI_API_KEY', choice: 'data.ai', ai: true },
  google: { label: 'Google (Gemini)', role: 'A stand-in for some AI jobs', hosts: ['generativelanguage.googleapis.com'], gets: 'The same as Claude, only for a job pointed at it', on: 'GEMINI_API_KEY', choice: 'data.ai', ai: true },
  elevenlabs: { label: 'ElevenLabs', role: 'Turns speech into words', hosts: ['api.elevenlabs.io'], gets: 'The recording of what you said, and dish names to listen for', on: 'ELEVENLABS_API_KEY', choice: 'data.ai', ai: true },
  deepgram: { label: 'Deepgram', role: 'Turns speech into words', hosts: ['api.deepgram.com'], gets: 'The recording of what you said, and dish names to listen for', on: 'DEEPGRAM_API_KEY', choice: 'data.ai', ai: true },
  resend: { label: 'Resend', role: 'Sends email', hosts: ['api.resend.com'], gets: 'The email and who it goes to', on: 'RESEND_API_KEY', ai: false },
  stripe: { label: 'Stripe', role: 'Collects your invoice', hosts: ['api.stripe.com'], gets: 'Your group’s name, billing email and invoice lines', on: 'STRIPE_SECRET_KEY', ai: false },
  pos: { label: 'Your POS and schedule', role: 'Where your data comes from', hosts: ['toasttab.com', 'squareup.com', 'squareupsandbox.com', 'clover.com', 'oracleindustry.com', 'oraclecloud.com', '7shifts.com', 'getsling.com', 'joinhomebase.com', 'fourth.com', 'hotschedules.com', 'fourthhospitality.com', 's-9b0f88558b264dfda.server.transfer.us-east-1.amazonaws.com'], gets: 'Only the sign-in you gave us, to read your own data', on: null, ai: false },
  sheets: { label: 'Google Sheets and Dropbox', role: 'Files you link', hosts: ['docs.google.com', 'googleusercontent.com', 'dropbox.com', 'dropboxusercontent.com'], gets: 'Only the link you pasted', on: null, ai: false },
  weather: { label: 'OpenWeather', role: 'Weather for the forecast', hosts: ['api.openweathermap.org'], gets: 'Your location’s place on the map', on: 'OPENWEATHER_API_KEY', ai: false },
  events: { label: 'Ticketmaster', role: 'Events near you', hosts: ['app.ticketmaster.com'], gets: 'Your location’s place on the map', on: 'TICKETMASTER_API_KEY', ai: false },
  public: { label: 'US government data', role: 'Food prices and wages', hosts: ['bls.gov', 'stlouisfed.org', 'census.gov'], gets: null, on: null, ai: false },
};

/** What learns from a group's data, what it reads and how to switch it off. Every one but the network stays inside the group. */
export const LEARNERS = [
  { id: 'covercast', label: 'Covercast', reads: 'Your covers and sales by day and hour', stays: true, off: null },
  { id: 'consultants', label: 'Mise and the consultants', reads: 'Your decisions, tests and results', stays: true, off: null },
  { id: 'network', label: 'Restaurants like yours', reads: 'Results as shares of sales. Never a name, dish, price or dollar', stays: false, off: 'network.share' },
];

export const providerForHost = (host) => Object.keys(PROVIDERS).find((k) => PROVIDERS[k].hosts.some((h) => host === h || host.endsWith(`.${h}`))) ?? null;

/** The owner's yes or no to AI reading this group's data (action key `data.ai`). On until an owner says no. */
export const aiAllowedBy = (value) => !(value && typeof value === 'object' && value.on === false);

const KEEP_WORDS = (days) => (days == null ? 'As long as you’re with us' : days >= 730 ? `${Math.round(days / 365)} years` : days >= 365 ? 'About a year' : `${days} days`);

/**
 * What is held, one row per kind of data: how many rows, how long, who sees it.
 * @param {Record<string, number>} counts rows by table
 */
export function inventory(counts) {
  return Object.entries(CLASSES).map(([id, c]) => {
    const tables = Object.keys(TABLE_CLASS).filter((t) => TABLE_CLASS[t] === id);
    const limits = [...new Set(tables.map((t) => KEEP_WORDS(STORAGE[t]?.keep ?? null)))];
    // The longest wins: a kind is held for as long as any of it is.
    const longest = limits.includes(KEEP_WORDS(null)) ? KEEP_WORDS(null) : limits.sort((a, b) => parseInt(b, 10) - parseInt(a, 10))[0];
    return { id, label: c.label, who: c.who, people: c.people, rows: tables.reduce((n, t) => n + (counts[t] ?? 0), 0), keep: longest };
  });
}

/** A check is stale once this many days pass without it: a guard nobody has looked at is not up. */
const FRESH = { seal: 3, rebuilt: 14, copy: 3, practice: 14 };
const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * The guards, each in one plain line from what was last measured. `state`: 'ok', 'no' (something is wrong or missing)
 * or 'wait' (it has not had a first run, or there is nothing to check yet). A guard is never 'ok' on an old reading.
 */
export function guardChecks({ sample, wall, seals, rebuilt, replays, copy }, now = new Date()) {
  const days = (at) => (at ? (now.getTime() - Date.parse(at)) / 864e5 : Infinity);
  const out = [{ id: 'wall', label: 'Walled off from other restaurants', state: wall ? 'ok' : 'no', say: wall ? 'The database itself hides every other group from yours' : 'The database wall is not in place yet' }];
  if (sample) return out;
  out.push(seals.broken ? { id: 'history', label: 'History is locked', state: 'no', say: `${plural(seals.broken, 'night', 'nights')} of history no longer match their seal` }
    : !seals.count ? { id: 'history', label: 'History is locked', state: 'wait', say: 'Edits are refused now. The first nightly seal comes tonight' }
      : { id: 'history', label: 'History is locked', state: days(seals.lastAt) <= FRESH.seal ? 'ok' : 'no', say: `${plural(seals.count, 'nightly seal', 'nightly seals')}, none broken` });
  out.push(!rebuilt || !rebuilt.checked ? { id: 'originals', label: 'Days rebuild from what your POS sent', state: 'wait', say: 'Checked every Sunday, once your POS has sent days' }
    : { id: 'originals', label: 'Days rebuild from what your POS sent', state: rebuilt.same === rebuilt.checked && days(rebuilt.at) <= FRESH.rebuilt ? 'ok' : 'no', say: `${rebuilt.same.toLocaleString('en-US')} of ${plural(rebuilt.checked, 'day', 'days')} came out the same` });
  const n = replays.matches + replays.differs;
  out.push(!n ? { id: 'results', label: 'Proven savings add up again', state: 'wait', say: 'Nothing proven yet to work out again' }
    : { id: 'results', label: 'Proven savings add up again', state: replays.differs ? 'no' : 'ok', say: `${replays.matches} of ${plural(n, 'result', 'results')} gave the same cents` });
  out.push(!copy.on ? { id: 'copy', label: 'A second copy, somewhere else', state: 'no', say: 'Not switched on yet. Coversight does this, not you' }
    : !copy.lastAt ? { id: 'copy', label: 'A second copy, somewhere else', state: 'wait', say: 'The first copy is made tonight' }
      : { id: 'copy', label: 'A second copy, somewhere else', state: days(copy.lastAt) <= FRESH.copy ? 'ok' : 'no', say: 'Copied every night, locked with our own key' });
  if (copy.on && copy.lastAt) {
    const p = copy.practice;
    out.push(!p ? { id: 'practice', label: 'The copy has been put back', state: 'wait', say: 'Practiced every Sunday' }
      : { id: 'practice', label: 'The copy has been put back', state: p.ok && days(p.at) <= FRESH.practice ? 'ok' : 'no', say: p.ok ? `${plural(p.rows, 'row', 'rows')} went back and matched` : 'The last practice did not match' });
  }
  return out;
}

export const governedTables = () => [...Object.keys(STORAGE), ...Object.keys(CHILD_TABLES)];
