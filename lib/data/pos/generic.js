/**
 * Any POS export → the canonical POS day, by reading the column headers.
 *
 * For a point of sale with no adapter of its own: the owner exports orders
 * (and, if they have them, item lines and clock-ins) as CSV, and this module
 * works out which column is which from the header text. It never guesses a
 * column it is not sure of: a header matches a field only when its
 * lower-cased, de-punctuated text is one of that field's listed synonyms
 * (GENERIC_FIELDS). Anything it could not place comes back in `unmapped`, and
 * anything it could not read comes back in plain words in `report.cannot`.
 *
 * Two kinds of file:
 *   order-level  orders (one row per check), optional items (one row per
 *                line) and optional shifts (one row per clock-in). These
 *                become canonical days, one per business date, source
 *                'generic', and then go through toExportRows() and
 *                summarizeToast() like every other lane.
 *   day-level    one row per date (covers, net sales, labor hours, labor
 *                cost). These are NOT turned into made-up orders: they come
 *                back as `manualDays` for the existing manual-days path
 *                (`withManualDays()` in ../forecast/series.js).
 *
 * Values:
 *   money   "$1,234.50", "1234.5", "(12.00)" (negative), "-12" and blank
 *           (unknown: null, with a gap). Parsed once per cell into whole
 *           cents; sums are done in cents and divided once.
 *   times   ISO with an offset is an instant. A wall-clock time with no
 *           offset ("2026-10-24 17:10", "10/24/2026 5:10 PM") is read in the
 *           restaurant's time zone `tz`. A time with no date ("5:10 PM")
 *           takes the row's business date; one before BUSINESS_DAY_STARTS
 *           ("12:30 AM") is the morning after it, and a clock-out that would
 *           still come before its clock-in is the next day.
 *   dates   A row's business date is its business-date column when there is
 *           one, else the business date of its own dated open time (a time
 *           before BUSINESS_DAY_STARTS, 4 am, belongs to the day before),
 *           else `opts.date`. So `opts.date` only places rows that carry no
 *           date of their own; it never moves a dated row to another day.
 *           The 4 am cutoff is a reading convention, not an industry figure.
 *   ids     Check and ticket numbers start over each day on most POS, so an
 *           order is keyed by (business date, id). Item lines join on the
 *           order id and, when the items table has a date column, its date;
 *           an id that is on more than one day with no date to tell them
 *           apart is left out and said.
 *   totals  With no net column, net is the total less tax and, for a total
 *           that holds the tip ('total', 'grand total', 'check total',
 *           'total amount'), less tips when a tip column is there.
 *   people  A server or employee column holds names. Orders and clock-ins get
 *           an opaque reference (personRef: 'p-' + a hash of the name); the
 *           name lives only in `day.people`, which withoutPeople() drops.
 *
 * Unknown is null, never 0. A column that is not there becomes a gap on every
 * day: 'guests', 'overtime', 'comps', 'tables', 'voids', and the generic-only
 * 'tax', 'tips', 'wages' (no pay column and no rate, so labor cost reads 0
 * and must not be used; see figuresAllowed() and adaptDay() in ./index.js).
 *
 * The small value readers here (parseMoney, wallClock, personRef) are also
 * used by the vendor adapters in this folder.
 *
 * Pure JS: no network, no server imports, no clock, no randomness.
 */

import { localStamp } from '../toast-api.js';
import { DAY_STARTS_AT } from '../business-day.js';
import { DEFAULT_TZ, POS_VERSION, CHANNEL_LABEL, channelFromLabel, instant } from './canonical.js';

/* ================================================================ readers */

/** Hour of the morning a business day starts; earlier stamps belong to the day before. A reading convention. */
export const BUSINESS_DAY_STARTS = DAY_STARTS_AT;

const list = (x) => (Array.isArray(x) ? x : []);

/**
 * A money cell → a number of dollars, null when blank, NaN when unreadable.
 * "$1,234.50" → 1234.5; "(12.00)" → -12; "" → null; "abc" → NaN.
 */
export function parseMoney(v) {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  let s = String(v).trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1).trim(); }
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1).trim(); }
  s = s.replace(/^(usd|us\$|\$)\s*/i, '').replace(/\s*(usd)$/i, '').replace(/,/g, '').replace(/^\$/, '');
  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(s)) return NaN;
  const n = Number(s);
  return neg ? -n : n;
}

/** A money value to whole cents, once. */
export const toCents = (dollars) => Math.round(dollars * 100);

/**
 * A decimal amount a vendor API sends (number or string) → whole cents.
 * Blank is null. Anything unreadable throws, naming where it was.
 */
export function centsOf(v, at) {
  const n = parseMoney(v);
  if (n == null) return null;
  if (!Number.isFinite(n)) throw new Error(`${at}: '${String(v).slice(0, 20)}' is not an amount`);
  return toCents(n);
}

/** Minutes the zone is ahead of UTC at an instant. */
function offsetAt(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

const MONTH_FIRST = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A date cell → 'YYYY-MM-DD', or null. Accepts 2026-10-24, 10/24/2026, 10/24/26 and 20261024. */
export function parseDate(v) {
  const s = String(v ?? '').trim().slice(0, 10).trim();
  let y, m, d;
  let x = s.match(ISO_DATE);
  if (x) [, y, m, d] = x.map(Number);
  else if ((x = String(v ?? '').trim().split(/[ T]/)[0].match(MONTH_FIRST))) { m = +x[1]; d = +x[2]; y = x[3].length === 2 ? 2000 + +x[3] : +x[3]; }
  else if ((x = s.match(/^(\d{4})(\d{2})(\d{2})$/))) [, y, m, d] = x.map(Number);
  else return null;
  const t = Date.UTC(y, m - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** "5:10 PM", "17:10", "17:10:30" → [h, m, s], or null. */
function parseClock(s) {
  const x = String(s ?? '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*([ap]\.?m\.?)?$/i);
  if (!x) return null;
  let h = +x[1];
  const mi = +x[2], se = +(x[3] || 0);
  if (x[4]) {
    if (h < 1 || h > 12) return null;
    const pm = /^p/i.test(x[4]);
    h = (h % 12) + (pm ? 12 : 0);
  }
  if (h > 23 || mi > 59 || se > 59) return null;
  return [h, mi, se];
}

/**
 * Any time a POS or a CSV gives → a UTC ISO instant, or null.
 *  - a number is epoch milliseconds (Clover)
 *  - a string with Z or an offset is an instant
 *  - a wall-clock string with no offset is read in `tz`
 *  - a bare clock time ("5:10 PM") needs `day` ('YYYY-MM-DD')
 */
export function wallClock(v, tz = DEFAULT_TZ, day = null) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? new Date(v).toISOString() : null;
  const s = String(v).trim();
  if (!s) return null;
  if (/(z|[+-]\d{2}:?\d{2})$/i.test(s) && /\d{4}-\d{2}-\d{2}/.test(s)) return instant(s);
  let date = null, clock = null;
  const iso = s.match(/^(\d{4}-\d{2}-\d{2})(?:[ T](.+))?$/);
  if (iso) { date = parseDate(iso[1]); clock = iso[2] ?? '00:00'; }
  else {
    const us = s.match(/^(\d{1,2}\/\d{1,2}\/(?:\d{2}|\d{4}))(?:[ ,T]+(.+))?$/);
    if (us) { date = parseDate(us[1]); clock = us[2] ?? '00:00'; }
    else if (day && parseClock(s)) {
      date = parseDate(day); clock = s;
      // A bare clock time before the business day starts is the morning after.
      const pc = parseClock(s);
      if (date && pc && pc[0] < BUSINESS_DAY_STARTS) date = nextDate(date);
    }
  }
  const c = parseClock(clock);
  if (!date || !c) return null;
  const [y, mo, d] = date.split('-').map(Number);
  const guess = Date.UTC(y, mo - 1, d, c[0], c[1], c[2]);
  let t = guess - offsetAt(guess, tz) * 60000;
  t = guess - offsetAt(t, tz) * 60000; // settle across a daylight-saving change
  return new Date(t).toISOString();
}

/** 'YYYY-MM-DD' → the day after. */
function nextDate(d) {
  return new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) + 86400000).toISOString().slice(0, 10);
}

/** The business date of an instant in `tz`: a stamp before BUSINESS_DAY_STARTS belongs to the day before. */
export function businessDateOf(iso, tz = DEFAULT_TZ) {
  if (!iso) return null;
  const local = localStamp(iso, tz);
  if (!local) return null;
  const hour = +local.slice(11, 13);
  const date = local.slice(0, 10);
  if (hour >= BUSINESS_DAY_STARTS) return date;
  const t = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) - 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

/** FNV-1a, 32 bits, as hex. */
function fnv(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
/** A person's name → an opaque reference (no whitespace, no '@'), the same for the same name. '' for blank. */
export function personRef(name) {
  const n = String(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  return n ? `p-${fnv(n)}` : '';
}
/** A vendor's own id → an opaque reference: whitespace and '@' are replaced so it can never read as a name or an email. */
export function opaqueRef(prefix, id) {
  const s = String(id ?? '').trim();
  if (!s) return '';
  return /[\s@]/.test(s) ? `${prefix}-${fnv(s)}` : s;
}

/** Total headers that usually hold the tip (normalized). */
const TIP_TOTALS = ['total', 'grand total', 'check total', 'total amount'];

const YES = /^(y|yes|true|1|x|void|voided|canceled|cancelled)$/i;

/* ================================================================ columns */

/**
 * Canonical field → the header texts that mean it (lower case, punctuation
 * as spaces). A header maps to a field only on an exact match with one of
 * these. Earlier synonyms win when two headers both match one field.
 */
export const GENERIC_FIELDS = {
  orders: {
    id: ['order id', 'order #', 'order number', 'order no', 'check id', 'check #', 'check number', 'check no', 'ticket id', 'ticket #', 'ticket number', 'receipt id', 'receipt #', 'receipt number', 'transaction id'],
    opened: ['opened', 'opened at', 'open time', 'time opened', 'order time', 'created', 'created at', 'order opened', 'start time', 'order date time', 'datetime', 'date time', 'timestamp'],
    time: ['time'],
    businessDate: ['business date', 'date', 'order date', 'sales date'],
    closed: ['closed', 'closed at', 'close time', 'time closed', 'paid', 'paid at', 'paid date'],
    net: ['net sales', 'net', 'net amount', 'net total', 'subtotal', 'sub total', 'amount'],
    total: ['total', 'grand total', 'total amount', 'check total', 'total sales', 'gross total'],
    tax: ['tax', 'taxes', 'tax amount', 'sales tax', 'total tax'],
    tips: ['tip', 'tips', 'tip amount', 'gratuity', 'tips amount'],
    discounts: ['discount', 'discounts', 'discount amount', 'total discounts'],
    comps: ['comp', 'comps', 'comp amount', 'comped'],
    refund: ['refund', 'refunds', 'refund amount', 'refunded'],
    guests: ['# of guests', 'guests', 'guest count', 'covers', 'cover count', 'party size', 'pax', 'number of guests', 'num guests'],
    channel: ['dining options', 'dining option', 'order type', 'channel', 'service type', 'revenue center', 'source'],
    server: ['server', 'server name', 'employee', 'employee name', 'staff', 'staff name', 'cashier'],
    table: ['table', 'table name', 'table number', 'table #'],
    voided: ['voided', 'void', 'void?', 'is void', 'canceled', 'cancelled'],
  },
  items: {
    businessDate: ['business date', 'date', 'order date', 'sales date'],
    orderId: ['order id', 'order #', 'order number', 'check id', 'check #', 'check number', 'ticket id', 'ticket #', 'receipt id', 'transaction id'],
    name: ['menu item', 'item', 'item name', 'product', 'product name', 'dish', 'menu item name'],
    category: ['sales category', 'category', 'menu group', 'item category', 'group', 'menu category'],
    qty: ['qty', 'quantity', 'count', 'units'],
    net: ['net price', 'net sales', 'net amount', 'net', 'amount', 'line total', 'price'],
    gross: ['gross price', 'gross sales', 'gross amount', 'gross'],
    voided: ['void?', 'voided', 'void', 'is void'],
  },
  shifts: {
    person: ['employee', 'employee name', 'staff', 'staff name', 'team member', 'name', 'person', 'worker'],
    role: ['job title', 'job', 'role', 'position', 'job name'],
    in: ['in date', 'clock in', 'clocked in', 'in time', 'time in', 'in', 'start', 'start time', 'shift start'],
    out: ['out date', 'clock out', 'clocked out', 'out time', 'time out', 'out', 'end', 'end time', 'shift end'],
    hours: ['payable hours', 'total hours', 'hours', 'hours worked', 'worked hours'],
    regular: ['regular hours', 'reg hours'],
    overtime: ['overtime hours', 'ot hours', 'overtime'],
    wages: ['total pay', 'pay', 'wages', 'gross pay', 'labor cost', 'labour cost', 'pay amount'],
    rate: ['wage', 'rate', 'hourly rate', 'pay rate', 'hourly wage'],
  },
  days: {
    date: ['date', 'business date', 'day', 'sales date'],
    covers: ['covers', 'guests', 'guest count', '# of guests', 'cover count'],
    net: ['net sales', 'net', 'sales', 'net amount'],
    laborHours: ['labor hours', 'labour hours', 'hours', 'total hours'],
    laborCost: ['labor cost', 'labour cost', 'labor', 'wages', 'total pay'],
  },
};

/** What each kind needs before it is read at all. A nested list is "one of". */
const REQUIRED = {
  orders: ['id', ['opened', 'time'], ['net', 'total']],
  items: ['orderId', 'name', ['net', 'gross']],
  shifts: ['person', ['in', 'hours']],
  days: ['date', ['covers', 'net', 'laborHours', 'laborCost']],
};
/** Tried in this order: the first kind whose required fields all map wins. */
const KIND_ORDER = ['items', 'orders', 'shifts', 'days'];

const normHeader = (h) => String(h ?? '').trim().toLowerCase().replace(/[^a-z0-9#?]+/g, ' ').trim();

function mapFor(kind, headers) {
  const fields = GENERIC_FIELDS[kind];
  const norm = headers.map(normHeader);
  const used = new Map(); // header index → field
  const map = {};
  for (const [field, syns] of Object.entries(fields)) {
    let best = -1, rank = Infinity;
    norm.forEach((h, i) => {
      if (used.has(i)) return;
      const r = syns.indexOf(h);
      if (r >= 0 && r < rank) { best = i; rank = r; }
    });
    if (best >= 0) { used.set(best, field); map[field] = headers[best]; }
  }
  const missing = [];
  for (const need of REQUIRED[kind]) {
    if (Array.isArray(need)) { if (!need.some((f) => map[f])) missing.push(need.join(' or ')); }
    else if (!map[need]) missing.push(need);
  }
  // A shift with a clock-in but no clock-out and no hours cannot be read.
  if (kind === 'shifts' && map.in && !map.out && !map.hours) missing.push('out or hours');
  // A bare time column with no date column cannot place an order in a day.
  if (kind === 'orders' && !map.opened && map.time && !map.businessDate) missing.push('date');
  const unmapped = headers.filter((_, i) => !used.has(i));
  const twice = new Set(Object.values(map)).size !== Object.values(map).length;
  return { kind, map, unmapped, missing, sure: missing.length === 0 && !twice };
}

/**
 * Which kind of table these headers are, and which header is which field.
 * Only fields it is sure of are mapped; a table it cannot place is kind null.
 * @param {string[]} headers
 * @returns {{ kind: 'orders'|'items'|'shifts'|'days'|null, map: Record<string,string>, unmapped: string[], missing: string[], sure: boolean }}
 */
export function sniffColumns(headers) {
  const hs = list(headers).map((h) => String(h ?? ''));
  if (!hs.length) return { kind: null, map: {}, unmapped: [], missing: [], sure: false };
  const tries = KIND_ORDER.map((k) => mapFor(k, hs));
  const sure = tries.find((t) => t.sure);
  if (sure) return sure;
  // Not sure of any kind: report the closest one's missing fields, but claim no kind.
  const best = tries.reduce((a, b) => (Object.keys(b.map).length > Object.keys(a.map).length ? b : a));
  return { kind: null, map: best.map, unmapped: best.unmapped, missing: best.missing, sure: false };
}

/* =============================================================== tables */

const FIELD_WORDS = {
  guests: 'No guest count column, so covers cannot be read.',
  tax: 'No tax column, so tax cannot be read.',
  tips: 'No tip column, so tips cannot be read.',
  table: 'No table column, so table turns cannot be read.',
  voided: 'No void column, so voided orders cannot be told apart.',
  overtime: 'No regular and overtime hours columns, so overtime cannot be read.',
  wages: 'No pay or wage column, so labor cost cannot be read.',
  comps: 'No comp column, so comps cannot be told apart from discounts.',
};

/**
 * Tables of any POS export → canonical days and manual days.
 * @param {{ name: string, headers: string[], rows: string[][] }[]} tables
 * @param {{ date?: string, tz?: string, maps?: Record<string, { kind: string, map: Record<string,string> }> }} [opts]
 *   `maps` lets the review panel set a table's mapping by hand (by table name).
 */
export function fromGeneric(tables, { date, tz = DEFAULT_TZ, maps = {} } = {}) {
  const report = { tables: [], gaps: [], cannot: [] };
  const cannot = new Set();
  const say = (s) => cannot.add(s);
  const fixedDate = date ? parseDate(date) : null;
  if (date && !fixedDate) say(`The date ${String(date).slice(0, 20)} could not be read, so it was not used.`);

  const read = { orders: [], items: [], shifts: [], days: [] };
  for (const t of list(tables)) {
    if (!t || typeof t !== 'object') continue;
    const name = String(t.name ?? 'table');
    const headers = list(t.headers).map((h) => String(h ?? ''));
    const given = maps?.[name];
    let s;
    if (given && GENERIC_FIELDS[given.kind] && given.map && typeof given.map === 'object') {
      const map = Object.fromEntries(Object.entries(given.map).filter(([f, h]) => f in GENERIC_FIELDS[given.kind] && headers.includes(h)));
      const usedH = new Set(Object.values(map));
      const missing = REQUIRED[given.kind].filter((n) => (Array.isArray(n) ? !n.some((f) => map[f]) : !map[n])).map((n) => (Array.isArray(n) ? n.join(' or ') : n));
      s = { kind: missing.length ? null : given.kind, map, unmapped: headers.filter((h) => !usedH.has(h)), missing, sure: !missing.length };
    } else s = sniffColumns(headers);
    report.tables.push({ name, kind: s.kind, map: s.map, unmapped: s.unmapped, missing: s.missing });
    if (!s.kind) {
      say(`${name}: could not tell what this table holds${s.missing.length ? ` (no ${s.missing.join(', no ')} column)` : ''}, so it was not read.`);
      continue;
    }
    if (s.unmapped.length) say(`${name}: these columns were not used: ${s.unmapped.join(', ')}.`);
    const idx = Object.fromEntries(Object.entries(s.map).map(([f, h]) => [f, headers.indexOf(h)]));
    const rows = list(t.rows).filter((r) => Array.isArray(r));
    read[s.kind].push({ name, idx, rows, map: s.map });
  }

  /* ---------------------------------------------------------- day-level */
  const manualDays = [];
  for (const t of read.days) {
    const cell = (r, f) => (t.idx[f] != null && t.idx[f] >= 0 ? r[t.idx[f]] : undefined);
    t.rows.forEach((r, i) => {
      const d = parseDate(cell(r, 'date'));
      if (!d) { if (r.some((c) => String(c ?? '').trim())) say(`${t.name}, row ${i + 1}: the date could not be read, so the row was left out.`); return; }
      const num = (f, int) => {
        const v = cell(r, f);
        if (v === undefined) return null;
        const n = parseMoney(v);
        if (n == null) return null;
        if (!Number.isFinite(n) || n < 0) { say(`${t.name}, row ${i + 1}: ${f} '${String(v).slice(0, 20)}' is not a number, so it was left empty.`); return null; }
        return int ? Math.round(n) : Math.round(n * 100) / 100;
      };
      manualDays.push({ date: d, covers: num('covers', true), net: num('net'), laborHours: num('laborHours'), laborCost: num('laborCost') });
    });
    for (const f of ['covers', 'net', 'laborHours', 'laborCost']) if (!t.map[f]) say(`${t.name}: no ${({ covers: 'covers', net: 'net sales', laborHours: 'labor hours', laborCost: 'labor cost' })[f]} column, so that stays empty.`);
  }

  /* -------------------------------------------------------- order-level */
  const gaps = new Set();
  const people = {};
  const refOf = (name) => { const r = personRef(name); if (r) people[r] = String(name).trim().replace(/\s+/g, ' '); return r; };
  const orders = new Map(); // business date + id → draft
  const idDates = new Map(); // id → set of business dates it is on
  const orderCols = new Set();
  let totalHasTip = false;
  for (const t of read.orders) {
    Object.keys(t.map).forEach((f) => orderCols.add(f));
    // These totals hold the tip on most POS; 'total sales' and 'gross total' are sales figures.
    const tipTotal = !!t.map.total && TIP_TOTALS.includes(normHeader(t.map.total)) && !!t.map.tips;
    if (tipTotal && !t.map.net) totalHasTip = true;
    const cell = (r, f) => (t.idx[f] != null && t.idx[f] >= 0 ? r[t.idx[f]] : undefined);
    t.rows.forEach((r, i) => {
      const at = `${t.name}, row ${i + 1}`;
      if (!r.some((c) => String(c ?? '').trim())) return;
      const id = String(cell(r, 'id') ?? '').trim();
      if (!id) { say(`${at}: no order id, so the row was left out.`); return; }
      const rowDate = parseDate(cell(r, 'businessDate'));
      const openCell = cell(r, 'opened') ?? cell(r, 'time');
      const ownStamp = wallClock(openCell, tz); // only a stamp that carries its own date
      const bd = rowDate || (ownStamp ? businessDateOf(ownStamp, tz) : fixedDate);
      const openedAt = ownStamp || wallClock(openCell, tz, bd);
      let closedAt = wallClock(cell(r, 'closed'), tz, bd);
      if (closedAt && openedAt && Date.parse(closedAt) < Date.parse(openedAt) && !wallClock(cell(r, 'closed'), tz)) closedAt = wallClock(cell(r, 'closed'), tz, nextDate(bd));
      if (!openedAt && !bd) { say(`${at}: the time could not be read, so the row was left out.`); return; }
      const key = `${bd || ''}|${id}`;
      if (orders.has(key)) { say(`${at}: order ${id.slice(0, 30)} appears twice${bd ? ` on ${bd}` : ''}; the second row was left out.`); return; }
      const m = {};
      for (const f of ['net', 'total', 'tax', 'tips', 'discounts', 'comps', 'refund']) {
        const v = cell(r, f);
        const n = v === undefined ? null : parseMoney(v);
        if (n != null && !Number.isFinite(n)) { say(`${at}: ${f} '${String(v).slice(0, 20)}' is not an amount, so the row was left out.`); return; }
        m[f] = n == null ? null : toCents(n);
      }
      const voided = YES.test(String(cell(r, 'voided') ?? '').trim());
      let net = m.net;
      if (net == null && m.total != null) net = m.total - (m.tax ?? 0) - (tipTotal ? (m.tips ?? 0) : 0);
      if (net == null && !voided) { say(`${at}: no sales amount, so the row was left out.`); return; }
      for (const f of ['tax', 'tips', 'discounts']) if (m[f] == null) gaps.add(f === 'discounts' ? 'discounts' : f);
      const g = cell(r, 'guests');
      const gn = g === undefined ? null : parseMoney(g);
      const guests = gn != null && Number.isFinite(gn) && gn >= 0 ? Math.round(gn) : null;
      if (guests == null && !voided) gaps.add('guests');
      const label = String(cell(r, 'channel') ?? '').trim();
      const channel = channelFromLabel(label);
      const named = /door\s*dash|uber|grubhub|postmates|caviar/i.test(label);
      if (!idDates.has(id)) idDates.set(id, new Set());
      idDates.get(id).add(bd || '');
      orders.set(key, {
        id, date: bd || businessDateOf(openedAt, tz), openedAt, closedAt, paidAt: closedAt,
        channel, diningOption: named ? label : CHANNEL_LABEL[channel],
        guests, serverRef: refOf(cell(r, 'server')), table: String(cell(r, 'table') ?? '').trim(),
        net: net ?? 0, tax: m.tax ?? 0, tips: m.tips ?? 0, discounts: m.discounts ?? 0, comps: m.comps ?? 0, voids: 0,
        voided, items: [],
        payments: m.refund ? [{ id: `${id}-refund`, paidAt: closedAt, refund: Math.abs(m.refund), refundedAt: null }] : [],
        _gross: (net ?? 0) + (m.discounts ?? 0),
      });
    });
  }
  if (read.orders.length) {
    if (!orderCols.has('net') && orderCols.has('total')) {
      const less = [orderCols.has('tax') && 'tax', totalHasTip && 'tips'].filter(Boolean);
      say(less.length ? `No net sales column, so net sales were read as the total less ${less.join(' and ')}.` : 'No net sales column, so net sales were read from the total.');
      if (!orderCols.has('tax')) say('No tax column, so net sales may include tax.');
      if (!totalHasTip) say(orderCols.has('tips') ? 'If the total column includes tips, net sales include them too. Map a net sales column to be sure.' : 'No tip column, so net sales may include tips.');
    }
    if (!orderCols.has('guests')) { gaps.add('guests'); say(FIELD_WORDS.guests); }
    if (!orderCols.has('tax')) { gaps.add('tax'); say(FIELD_WORDS.tax); }
    if (!orderCols.has('tips')) { gaps.add('tips'); say(FIELD_WORDS.tips); }
    if (!orderCols.has('table')) { gaps.add('tables'); say(FIELD_WORDS.table); }
    if (!orderCols.has('voided')) { gaps.add('voids'); say(FIELD_WORDS.voided); }
    if (!orderCols.has('comps')) gaps.add('comps');
    if (!orderCols.has('refund')) say('No refund column, so refunds cannot be read.');
  }

  // Item lines, joined to their order by id.
  let orphans = 0, unclear = 0, itemVoids = false;
  for (const t of read.items) {
    if (t.map.voided) itemVoids = true;
    const cell = (r, f) => (t.idx[f] != null && t.idx[f] >= 0 ? r[t.idx[f]] : undefined);
    t.rows.forEach((r, i) => {
      const at = `${t.name}, row ${i + 1}`;
      if (!r.some((c) => String(c ?? '').trim())) return;
      const oid = String(cell(r, 'orderId') ?? '').trim();
      const idate = parseDate(cell(r, 'businessDate'));
      const on = idDates.get(oid);
      let o = null;
      if (idate) o = orders.get(`${idate}|${oid}`) || null;
      else if (on && on.size === 1) o = orders.get(`${[...on][0]}|${oid}`) || null;
      else if (on && on.size > 1) { unclear++; return; }
      if (!o) { orphans++; return; }
      const qn = cell(r, 'qty') === undefined ? 1 : parseMoney(cell(r, 'qty'));
      const qty = qn != null && Number.isFinite(qn) && qn > 0 ? qn : 1;
      const net = parseMoney(cell(r, 'net'));
      const gross = parseMoney(cell(r, 'gross'));
      if ((net != null && !Number.isFinite(net)) || (gross != null && !Number.isFinite(gross))) { say(`${at}: the amount is not a number, so the line was left out.`); return; }
      if (net == null && gross == null) { say(`${at}: no amount, so the line was left out.`); return; }
      const voided = o.voided || YES.test(String(cell(r, 'voided') ?? '').trim());
      const nc = toCents(net ?? gross), gc = toCents(gross ?? net);
      if (voided && !o.voided) o.voids += Math.abs(gc); // a line voided on a live check
      o.items.push({
        name: String(cell(r, 'name') ?? '').trim(), category: String(cell(r, 'category') ?? '').trim(), group: '',
        qty, net: nc, gross: gc, voided, orderedAt: o.openedAt, sentAt: voided ? null : o.openedAt,
      });
    });
  }
  if (unclear) say(`${unclear} item line${unclear === 1 ? '' : 's'} named an order number used on more than one day, with no date to tell which, so ${unclear === 1 ? 'it was' : 'they were'} left out. Add a date column to the items table.`);
  if (orphans) say(`${orphans} item line${orphans === 1 ? '' : 's'} named an order that is not in the orders table, so ${orphans === 1 ? 'it was' : 'they were'} left out.`);
  if (read.items.length && !read.orders.length) say('Item lines came without an orders table, so no orders could be built from them.');
  if (itemVoids) gaps.delete('voids'); else if (read.orders.length) gaps.add('voids');

  // Clock-ins.
  const shifts = [];
  let shiftCols = null;
  for (const t of read.shifts) {
    shiftCols = { ...(shiftCols || {}), ...t.map };
    const cell = (r, f) => (t.idx[f] != null && t.idx[f] >= 0 ? r[t.idx[f]] : undefined);
    t.rows.forEach((r, i) => {
      const at = `${t.name}, row ${i + 1}`;
      if (!r.some((c) => String(c ?? '').trim())) return;
      const name = String(cell(r, 'person') ?? '').trim();
      if (!name) { say(`${at}: no person, so the clock-in was left out.`); return; }
      const ownIn = wallClock(cell(r, 'in'), tz); // a clock-in that carries its own date
      const inAt = ownIn || wallClock(cell(r, 'in'), tz, fixedDate);
      const inDay = ownIn ? businessDateOf(ownIn, tz) : fixedDate;
      let outAt = wallClock(cell(r, 'out'), tz) || wallClock(cell(r, 'out'), tz, inDay);
      // A bare clock-out that still comes before the clock-in ran past midnight.
      if (inAt && outAt && Date.parse(outAt) < Date.parse(inAt) && !wallClock(cell(r, 'out'), tz) && inDay) {
        const next = wallClock(cell(r, 'out'), tz, nextDate(inDay));
        outAt = next && Date.parse(next) >= Date.parse(inAt) ? next : new Date(Date.parse(outAt) + 86400000).toISOString();
      }
      if (inAt && outAt && Date.parse(outAt) < Date.parse(inAt)) { say(`${at}: the clock-out comes before the clock-in, so the clock-in was left out.`); return; }
      const hn = cell(r, 'hours') === undefined ? null : parseMoney(cell(r, 'hours'));
      let hours = hn != null && Number.isFinite(hn) && hn >= 0 ? hn : null;
      if (hours == null && inAt && outAt) hours = Math.round((Date.parse(outAt) - Date.parse(inAt)) / 36e3) / 100;
      if (hours == null) { say(`${at}: no hours and no clock-in and clock-out, so the clock-in was left out.`); return; }
      const d = inDay || businessDateOf(inAt, tz);
      if (!d) { say(`${at}: no date, so the clock-in was left out.`); return; }
      const wv = parseMoney(cell(r, 'wages')), rv = parseMoney(cell(r, 'rate'));
      const rate = rv != null && Number.isFinite(rv) && rv >= 0 ? toCents(rv) : null;
      let wages = wv != null && Number.isFinite(wv) && wv >= 0 ? toCents(wv) : null;
      if (wages == null && rate != null) wages = Math.round(rate * hours);
      const rg = parseMoney(cell(r, 'regular')), ot = parseMoney(cell(r, 'overtime'));
      const split = t.map.regular && t.map.overtime && Number.isFinite(rg) && rg != null && Number.isFinite(ot) && ot != null;
      shifts.push({
        date: d, employeeRef: refOf(name), role: String(cell(r, 'role') ?? '').trim(), inAt, outAt, hours,
        wages, rate, regularHours: split ? rg : null, overtimeHours: split ? ot : null,
      });
    });
  }
  if (read.shifts.length) {
    if (!shifts.every((s) => s.overtimeHours != null)) { gaps.add('overtime'); say(FIELD_WORDS.overtime); }
    if (shifts.some((s) => s.wages == null)) { gaps.add('wages'); say(FIELD_WORDS.wages); }
  } else if (read.orders.length) gaps.add('overtime');

  /* ------------------------------------------------------ build the days */
  const byDate = new Map();
  const dayOf = (d) => {
    if (!byDate.has(d)) byDate.set(d, { version: POS_VERSION, date: d, source: 'generic', tz, orders: [], labor: [], people: {}, gaps: [] });
    return byDate.get(d);
  };
  const $ = (c) => c / 100;
  for (const o of orders.values()) {
    if (!o.date) continue;
    const gross = o.items.length ? o.items.reduce((s, it) => s + it.gross, 0) : o._gross;
    const day = dayOf(o.date);
    const { _gross, date: _d, ...rest } = o;
    const v = o.voided;
    day.orders.push({
      ...rest,
      net: v ? 0 : $(o.net), tax: v ? 0 : $(o.tax), tips: v ? 0 : $(o.tips), discounts: v ? 0 : $(o.discounts), comps: v ? 0 : $(o.comps),
      voids: $(v ? Math.abs(gross) : o.voids),
      items: o.items.map((it) => ({ ...it, net: $(it.net), gross: $(it.gross) })),
      payments: o.payments.map((p) => ({ ...p, refund: $(p.refund) })),
    });
    if (o.serverRef) day.people[o.serverRef] = people[o.serverRef];
  }
  for (const s of shifts) {
    const day = dayOf(s.date);
    day.labor.push({
      employeeRef: s.employeeRef, role: s.role, inAt: s.inAt, outAt: s.outAt, hours: s.hours,
      wages: s.wages == null ? 0 : $(s.wages), regularHours: s.regularHours, overtimeHours: s.overtimeHours,
      ...(s.rate != null ? { rate: $(s.rate) } : {}),
    });
    day.people[s.employeeRef] = people[s.employeeRef];
  }
  const days = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  const gapList = [...gaps].sort();
  for (const d of days) d.gaps = gapList;
  report.gaps = gapList;
  report.cannot = [...cannot];
  return { days, manualDays: manualDays.sort((a, b) => a.date.localeCompare(b.date)), report };
}

/**
 * Split CSV text into a table: headers and rows. Quotes and doubled quotes
 * are honored; blank lines are skipped. A convenience for tests and callers
 * that hold raw text (the app's own reader is ../sniff.js).
 */
export function csvTable(name, text) {
  const rows = [];
  let row = [], cell = '', q = false;
  const s = String(text ?? '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  const [headers = [], ...body] = rows;
  return { name, headers: headers.map((h) => h.trim()), rows: body };
}
