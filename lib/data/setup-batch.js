/**
 * Load everything at once. Everything a restaurant drops in one go (lib/data/sniff.js route()) becomes one plan:
 * which files can be saved with a single tap, in which order, and which need a person to look first, with the
 * one reason why. Nothing here saves; the screen saves each ready item through the same route and checks as the
 * review panel (POST /api/inputs, server/page/inputs.ts), and the server checks every row again.
 *
 * What makes a file ready: its kind is clear, every required column is matched by its name or a known alias
 * (never by a guess from the header's words), and every row passes the review panel's own checks
 * (lib/data/page/inputs.js checkRows) against the room as it will be once the items before it are in. A column
 * matched by an alias that can swap a money or unit meaning is still ready, and is named on the plan so it is
 * seen before the one tap. Anything else (a guess, a missing column, a row error, a look-alike name that needs
 * a yes) goes to "needs a look" and opens in the review panel.
 *
 * Files are also joined where one fills the other's gap, each join said on the plan:
 *   - a Toast Web report of labor by day joins the sales by day (or the days already entered) on the date;
 *   - a product mix report gives each dish its price (net sales / quantity) and plates a week, and fills plates
 *     a week on a plate-cost sheet dropped with it;
 *   - repeat invoice lines for the same item and date are added up (quantity summed, price weighted);
 *   - a count sheet's "received" is filled from the invoices dropped with it (same item, 28 days to the latest
 *     invoice), when the sheet leaves it blank.
 * And rows that are a report's own total ("Total", "Grand total") are left out, never read as a day or a dish.
 *
 * Pure JS, browser and server.
 */
import { applyInputs } from './apply.js';
import { SCHEMAS, gridToTable, mapColumns, parseCSV, parseDay } from './ingest.js';
import { checkRows, mappingReview, mergeRows, priorFor } from './page/inputs.js';
import { hinted } from './sniff.js';

/** The order items are saved in: what later checks read comes first (Toast's menu before plate costs, invoices before counts). */
export const LOAD_ORDER = ['toast', 'profile', 'recipes', 'days', 'shifts', 'services', 'invoices', 'deliveries', 'counts', 'waste', 'channels', 'packaging', 'exceptions'];

const key = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const num = (v) => { const n = Number(String(v ?? '').replace(/[$,\s]/g, '').replace(/^\((.*)\)$/, '-$1')); return Number.isFinite(n) ? n : null; };
const r2 = (n) => Math.round(n * 100) / 100;
const TOTAL = /^(grand\s+)?(sub)?totals?:?$/i;
const findHeader = (headers, names) => headers.find((h) => names.includes(key(h))) ?? null;

/** A report's own total line: its first filled cell says Total. */
export function isTotalRow(record) {
  const first = Object.values(record).find((v) => String(v ?? '').trim() !== '');
  return first != null && TOTAL.test(String(first).trim());
}

/* Toast Web report headers (support.toasttab.com: Product Mix, Sales Summary, Labor Summary). Read by meaning,
   with Toast's own spellings first; confirm them on the first real export. */
const PMIX = {
  item: ['menuitem', 'item', 'itemname', 'menuitemname'],
  qty: ['qtysold', 'itemqty', 'quantitysold', 'qty', 'quantity', 'itemssold', 'unitssold'],
  net: ['netitemamt', 'netamount', 'netsales', 'netitemsales', 'netamt'],
  group: ['menugroup', 'salescategory', 'category', 'group'],
  cogs: ['cogs', 'itemcost', 'totalcost', 'costofgoodssold'],
  price: ['price', 'menuprice', 'itemprice', 'avgprice', 'averageprice'],
};
const LABOR = {
  date: ['date', 'businessdate', 'businessday', 'day'],
  pay: ['totalpay', 'laborcost', 'totallaborcost', 'totalwages', 'wages', 'payroll', 'labor', 'labour', 'laborcostusd'],
  regPay: ['regularpay'], otPay: ['overtimepay'],
  hours: ['totalhours', 'laborhours', 'hoursworked', 'payablehours', 'hours'],
  regHours: ['regularhours'], otHours: ['overtimehours'],
  sales: ['netsales', 'net', 'salestotal', 'revenue', 'sales'],
};

/** Weeks a report covers, from two dates in its file name ("Product mix 2026-09-14 to 2026-12-13.csv"), or null. */
export function weeksFromName(name) {
  const iso = [...String(name).matchAll(/(\d{4})[-_.]?(\d{2})[-_.]?(\d{2})/g)].map((m) => Date.UTC(+m[1], +m[2] - 1, +m[3]));
  const us = [...String(name).matchAll(/(\d{1,2})[-_.](\d{1,2})[-_.](\d{4})/g)].map((m) => Date.UTC(+m[3], +m[1] - 1, +m[2]));
  const d = (iso.length >= 2 ? iso : us).filter(Number.isFinite);
  if (d.length < 2) return null;
  const days = Math.round((Math.max(...d) - Math.min(...d)) / 864e5) + 1;
  return days >= 1 && days <= 400 ? days / 7 : null;
}

/** A product mix report → recipe rows (price from what guests paid; plates a week when the period is known). */
export function fromProductMix(headers, records, name) {
  const h = Object.fromEntries(Object.entries(PMIX).map(([k, names]) => [k, findHeader(headers, names)]));
  if (!h.item || !h.qty || !h.net || h.price) return null;
  const weeks = weeksFromName(name);
  const out = [];
  for (const r of records) {
    const dish = String(r[h.item] ?? '').trim();
    const qty = num(r[h.qty]), net = num(r[h.net]);
    if (!dish || !(qty > 0) || net == null) continue;
    const cogs = h.cogs ? num(r[h.cogs]) : null;
    out.push({ dish, price: r2(net / qty), ...(cogs > 0 ? { cost: r2(cogs / qty) } : {}), ...(weeks ? { units: Math.round(qty / weeks) } : {}), ...(h.group && r[h.group] ? { category: String(r[h.group]).trim().slice(0, 30) } : {}) });
  }
  return { rows: out, weeks, note: weeks ? `Read as a product mix over ${+weeks.toFixed(1)} weeks: price is what guests paid on average, plates are per week.` : 'Read as a product mix. The file name doesn’t say how many weeks it covers, so plates a week are left for you.' };
}

/** A table of labor by day with no sales on it → { date, labor_cost?, labor_hours? } rows, or null. */
export function laborByDay(headers, records) {
  const h = Object.fromEntries(Object.entries(LABOR).map(([k, names]) => [k, findHeader(headers, names)]));
  if (!h.date || h.sales || !(h.pay || h.regPay || h.hours || h.regHours)) return null;
  const out = [];
  for (const r of records) {
    const day = parseDay(r[h.date]);
    if (!day) continue;
    const pay = h.pay ? num(r[h.pay]) : h.regPay ? (num(r[h.regPay]) ?? 0) + (h.otPay ? num(r[h.otPay]) ?? 0 : 0) : null;
    const hours = h.hours ? num(r[h.hours]) : h.regHours ? (num(r[h.regHours]) ?? 0) + (h.otHours ? num(r[h.otHours]) ?? 0 : 0) : null;
    out.push({ date: day.toISOString().slice(0, 10), ...(pay != null ? { labor_cost: r2(pay) } : {}), ...(hours != null ? { labor_hours: r2(hours) } : {}) });
  }
  return out.length ? out : null;
}

/** Repeat lines for the same item and date, added up: quantity summed, unit price weighted by quantity. */
export function rollUpInvoices(rows) {
  const by = new Map();
  let merged = 0;
  for (const r of rows) {
    const k = `${key(r.item)}|${r.date ?? ''}${r.invoice ? `|${key(r.vendor)}|${key(r.invoice)}|${key(r.unit)}` : ''}`;
    const x = by.get(k);
    if (!x) { by.set(k, { ...r, _spend: (r.qty ?? 0) * (r.unit_price ?? 0) }); continue; }
    merged++;
    x.qty = (x.qty ?? 0) + (r.qty ?? 0);
    x._spend += (r.qty ?? 0) * (r.unit_price ?? 0);
    x.unit_price = x.qty > 0 ? r2(x._spend / x.qty) : x.unit_price;
  }
  return { rows: [...by.values()].map(({ _spend, ...r }) => r), merged };
}

/** What came in over the 28 days to the latest invoice, per item, from invoice rows (schema keys). */
export function receivedFromInvoices(invoiceRows) {
  const dated = invoiceRows.filter((r) => r.date);
  const last = dated.reduce((m, r) => (r.date > m ? r.date : m), '');
  const from = last ? new Date(Date.parse(`${last}T12:00:00Z`) - 27 * 864e5).toISOString().slice(0, 10) : '';
  const out = new Map();
  for (const r of invoiceRows) {
    if (r.date && r.date < from) continue;
    out.set(key(r.item), (out.get(key(r.item)) ?? 0) + (r.qty ?? 0));
  }
  return out;
}

/** A table as header-keyed records, with any total line left out. */
function recordsOf(t) {
  const table = t.grid ? gridToTable(t.grid, t.headerRow ?? 0) : parseCSV(t.csv ?? '');
  const totals = table.rows.filter(isTotalRow).length;
  return { headers: table.headers, records: table.rows.filter((r) => !isTotalRow(r)), totals };
}

/** Rows in schema keys → header-keyed records with the column labels, for the review panel. */
const toLabels = (kind, rows) => rows.map((r) => Object.fromEntries(SCHEMAS[kind].columns.filter((c) => r[c.k] != null && r[c.k] !== '').map((c) => [c.label, r[c.k]])));

/**
 * @param {{
 *   found: { toast?: any[], toastSummary?: any, manual?: any[], unknown?: any[], media?: any[], errors?: any[] },
 *   base: any, inputs: any, roomId: string, now?: Date, picks?: Record<string, string>,
 * }} a `picks`: a kind the person chose for a table (by its source)
 * @returns {{ items: any[], ready: any[], look: any[], skipped: any[] }}
 */
export function planBatch({ found, base, inputs, roomId, now = new Date(), picks = {}, keepsDays = false }) {
  const tables = [];
  const notes = new Map();
  const note = (src, s) => notes.set(src, [...(notes.get(src) || []), s]);

  for (const t of [...(found.manual || []), ...(found.unknown || [])]) {
    const { headers, records, totals } = recordsOf(t);
    if (totals) note(t.source, `Left out the report’s total line${totals === 1 ? '' : 's'}.`);
    const pmix = fromProductMix(headers, records, t.source);
    if (pmix && !picks[t.source]) { tables.push({ source: t.source, kind: 'recipes', form: 'pmix', rows: pmix.rows, weeks: pmix.weeks }); note(t.source, pmix.note); continue; }
    const labor = !picks[t.source] && (t.kind === 'days' || !t.kind) ? laborByDay(headers, records) : null;
    if (labor) { tables.push({ source: t.source, kind: 'days', form: 'labor', rows: labor }); continue; }
    const kind = picks[t.source] || t.kind || null;
    tables.push({ source: t.source, kind, form: 'table', headers, records, also: t.also || [], guess: t.guess ?? null });
  }

  /* ---- joins */
  const laborT = tables.filter((t) => t.form === 'labor');
  const daysT = tables.filter((t) => t.kind === 'days' && t.form === 'table');
  for (const lt of laborT) {
    const byDate = new Map(lt.rows.map((r) => [r.date, r]));
    let joined = 0;
    for (const dt of daysT) {
      const map = mapColumns(dt.headers, 'days').map;
      const dateH = Object.keys(map).find((h) => map[h] === 'date');
      dt.extra = dt.extra || new Map();
      for (const rec of dt.records) {
        const d = parseDay(rec[dateH]);
        const l = d && byDate.get(d.toISOString().slice(0, 10));
        if (l) { dt.extra.set(rec, l); byDate.delete(l.date); joined++; }
      }
      if (joined) note(dt.source, `Labor from ${lt.source} added on the same dates.`);
    }
    // Labor for days already entered: joined onto those days.
    const prior = inputs?.[roomId]?.days?.rows || [];
    const onPrior = prior.filter((r) => byDate.has(r.date)).map((r) => ({ ...r, ...byDate.get(r.date) }));
    for (const r of onPrior) byDate.delete(r.date);
    lt.rows = onPrior;
    lt.skippedDates = byDate.size;
    if (onPrior.length) note(lt.source, `Labor added to ${onPrior.length} day${onPrior.length === 1 ? '' : 's'} already entered.`);
    if (byDate.size && !joined && !onPrior.length) lt.why = 'Labor needs the sales for the same days. Drop the sales by day report with it.';
    else if (byDate.size) note(lt.source, `${byDate.size} day${byDate.size === 1 ? '' : 's'} of labor had no sales for the same day, so they were left out.`);
    lt.done = !!joined && !onPrior.length;
  }
  const pmixT = tables.filter((t) => t.form === 'pmix');
  const costT = tables.filter((t) => t.kind === 'recipes' && t.form === 'table');
  for (const pt of pmixT) {
    for (const ct of costT) {
      const map = mapColumns(ct.headers, 'recipes').map;
      const dishH = Object.keys(map).find((h) => map[h] === 'dish');
      const unitsH = Object.keys(map).find((h) => map[h] === 'units');
      const byDish = new Map(pt.rows.map((r) => [key(r.dish), r]));
      let filled = 0;
      ct.extra = ct.extra || new Map();
      for (const rec of ct.records) {
        const m = byDish.get(key(rec[dishH]));
        if (m?.units != null && (!unitsH || String(rec[unitsH] ?? '').trim() === '')) { ct.extra.set(rec, { units: m.units }); filled++; }
      }
      if (filled) { note(ct.source, `Plates a week for ${filled} dish${filled === 1 ? '' : 'es'} from ${pt.source}.`); pt.used = true; }
    }
  }

  /* ---- each table → a plan item, checked in load order against the room as it will be */
  let live = { ...(inputs || {}), [roomId]: { ...(inputs?.[roomId] || {}) } };
  const items = [];
  if (found.toastSummary?.ok) {
    const s = found.toastSummary;
    // A repeat upload on the server: the days already kept stay, so this only adds the new ones. Notes about how few
    // weeks these files cover are about this upload alone, so they're left off.
    const prior = keepsDays ? inputs?.[roomId]?.toast?.rows?.[0] : null;
    const adds = prior?.ok && prior.end && (prior.end < s.end || prior.weeksCovered > s.weeksCovered);
    items.push({ id: 'toast', kind: 'toast', source: (found.toast || []).map((x) => x.source).join(', ') || 'Toast export', title: 'Toast sales, guests, labor and menu', n: s.weeksCovered, unit: s.weeksCovered === 1 ? 'week' : 'weeks', state: 'ready', checks: [],
      detail: adds ? `Up to ${s.end}. The ${prior.weeksCovered} week${prior.weeksCovered === 1 ? '' : 's'} to ${prior.end} already here are kept.` : `${s.weeksCovered} week${s.weeksCovered === 1 ? '' : 's'} to ${s.end} · ${s.counted?.recipes ?? 0} dishes · ${s.counted?.employees ?? 0} people`,
      notes: adds ? [] : s.notes || [] });
    live[roomId] = { ...live[roomId], toast: { rows: [s] } };
  } else if (found.toastSummary && !found.toastSummary.ok) {
    items.push({ id: 'toast', kind: 'toast', source: (found.toast || []).map((x) => x.source).join(', '), title: 'Toast export', state: 'skip', why: found.toastSummary.error, checks: [], notes: [] });
  }
  const order = (t) => { const i = LOAD_ORDER.indexOf(t.kind); return i < 0 ? 99 : i; };
  const invoiceRows = [];
  for (const t of [...tables].sort((a, b) => order(a) - order(b))) {
    if (t.form === 'pmix' && t.used) { items.push({ id: t.source, kind: 'recipes', source: t.source, title: 'Product mix', state: 'joined', why: 'Used for plates a week on your plate costs.', checks: [], notes: notes.get(t.source) || [] }); continue; }
    if (t.form === 'labor' && t.done) { items.push({ id: t.source, kind: 'days', source: t.source, title: 'Labor by day', state: 'joined', why: 'Added to the sales by day on the same dates.', checks: [], notes: notes.get(t.source) || [] }); continue; }
    const base0 = { id: t.source, source: t.source, kind: t.kind, title: t.kind ? SCHEMAS[t.kind].title : 'Not recognized', checks: [], notes: notes.get(t.source) || [] };
    if (!t.kind) { items.push({ ...base0, state: 'look', why: t.guess ? `Not sure what this is: it looks like ${SCHEMAS[t.guess].title.toLowerCase()}, but some columns are missing.` : 'Not sure what this is. Pick what it is.', guess: t.guess, seed: seedOf(t) }); continue; }
    if (t.form === 'labor' && t.why) { items.push({ ...base0, title: 'Labor by day', state: 'look', why: t.why, seed: seedOf(t) }); continue; }
    if (t.also?.length && !picks[t.source] && !hinted(t.kind, t.source)) { items.push({ ...base0, state: 'look', why: `This could be ${[t.kind, ...t.also].map((k) => SCHEMAS[k].title.toLowerCase()).join(' or ')}. Pick which.`, seed: seedOf(t) }); continue; }

    // Rows in schema keys: a structured form is already there; a table is mapped by its headers (names and aliases only).
    let raw, mapping = null, checks = [];
    if (t.form === 'table') {
      const m = mapColumns(t.headers, t.kind);
      if (m.missing.length) { items.push({ ...base0, state: 'look', why: `Missing ${m.missing.join(', ').toLowerCase()}.`, seed: seedOf(t) }); continue; }
      mapping = { ...m.map };
      const rev = mappingReview(t.headers, t.kind, m.map);
      checks = rev.rows.filter((r) => r.risk).map((r) => `${r.header} read as ${SCHEMAS[t.kind].columns.find((c) => c.k === r.col).label.toLowerCase()}`);
      raw = t.records.map((rec) => {
        const extra = t.extra?.get(rec);
        if (!extra) return rec;
        const out = { ...rec };
        // A join only fills a blank: a figure the table already has is never written over.
        for (const [k, v] of Object.entries(extra)) {
          if (k === 'date') continue;
          const h = Object.keys(mapping).find((x) => mapping[x] === k) || `\u0000${k}`;
          if (String(out[h] ?? '').trim() !== '') continue;
          mapping[h] = k; out[h] = v;
        }
        return out;
      });
    } else raw = t.rows;

    let rows = raw;
    let mapFor = t.form === 'table' ? mapping : null;
    const room = applyInputs(base, live).rooms[roomId];
    let res = checkRows(t.kind, rows, room, null, { mapping: mapFor, now });
    // Invoices: repeat lines for the same item and date are added up, then checked again.
    if (t.kind === 'invoices' && !res.ok && res.issues.some((x) => /Duplicate row/.test(x.msg))) {
      const parsed = [];
      for (const r of rows) {
        const one = checkRows('invoices', [r], room, null, { mapping: mapFor, now });
        if (!one.rows[0]) { parsed.length = 0; break; }
        parsed.push(one.rows[0]);
      }
      if (parsed.length === rows.length) {
        const up = rollUpInvoices(parsed);
        rows = up.rows; mapFor = null;
        res = checkRows('invoices', rows, room, null, { now });
        if (up.merged) base0.notes = [...base0.notes, `Added up ${up.merged} repeat line${up.merged === 1 ? '' : 's'} for the same item and date.`];
      }
    }
    // A count sheet with no "received": filled from the invoices dropped with it.
    if (t.kind === 'counts' && invoiceRows.length) {
      const got = receivedFromInvoices(invoiceRows);
      const recH = mapFor ? Object.keys(mapFor).find((h) => mapFor[h] === 'received') : 'received';
      const itemH = mapFor ? Object.keys(mapFor).find((h) => mapFor[h] === 'item') : 'item';
      let filled = 0;
      const withRec = rows.map((r) => {
        if (recH && String(r[recH] ?? '').trim() !== '') return r;
        const q = got.get(key(r[itemH]));
        if (q == null) return r;
        filled++;
        return { ...r, [recH || '\u0000received']: q };
      });
      if (filled) {
        if (!recH) mapFor = { ...mapFor, '\u0000received': 'received' };
        rows = withRec;
        res = checkRows('counts', rows, room, null, { mapping: mapFor, now });
        base0.notes = [...base0.notes, `Received over 28 days filled for ${filled} item${filled === 1 ? '' : 's'} from the invoices you dropped.`];
      }
    }
    const confirmIssue = res.issues.find((x) => x.confirm);
    if (!res.ok || confirmIssue) {
      const first = res.issues.find((x) => x.level === 'error') || confirmIssue;
      const errs = res.issues.filter((x) => x.level === 'error').length;
      items.push({ ...base0, state: 'look', why: first ? `${errs > 1 ? `${errs} rows need a fix. First: ` : ''}${first.row ? `row ${first.row}: ` : ''}${first.msg}.`.replace(/\.\.$/, '.') : res.error, seed: { kind: t.kind, csv: csvOf(t, rows, mapFor), source: t.source } });
      continue;
    }
    const prior = live[roomId]?.[t.kind]?.rows || [];
    const merged = mergeRows(t.kind, priorFor(t.kind, null, prior), res.rows);
    live = { ...live, [roomId]: { ...live[roomId], [t.kind]: { rows: merged.rows } } };
    if (t.kind === 'invoices') invoiceRows.push(...res.rows);
    items.push({ ...base0, state: 'ready', rows: res.rows, n: res.rows.length, unit: 'rows', checks, mapping: mapFor, warnings: res.warnings });
  }
  for (const m of found.media || []) items.push({ id: m.name, kind: null, source: m.name, title: m.type === 'application/pdf' ? 'PDF' : 'Photo', state: 'look', why: 'A photo or PDF is read into rows first, then checked by you.', media: m, checks: [], notes: [] });
  for (const e of found.errors || []) items.push({ id: `err:${e.name}`, kind: null, source: e.name, title: 'Couldn’t read', state: 'skip', why: e.msg, checks: [], notes: [] });
  return { items, ready: items.filter((i) => i.state === 'ready'), look: items.filter((i) => i.state === 'look'), skipped: items.filter((i) => i.state === 'skip'), joined: items.filter((i) => i.state === 'joined') };
}

/** What the review panel opens with for an item that needs a look. */
function seedOf(t) {
  if (t.form === 'table') return { kind: t.kind || t.guess || null, csv: toCSVrecords(t.headers, t.records), source: t.source };
  return { kind: t.kind, csv: csvOf(t, t.rows, null), source: t.source };
}
function csvOf(t, rows, mapping) {
  if (mapping) {
    // Header-keyed rows: their own headers, and any column a join added under its label.
    const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    return toCSVrecords(headers, rows, (h) => (h.startsWith('\u0000') ? SCHEMAS[t.kind].columns.find((c) => c.k === mapping[h])?.label ?? h.slice(1) : h));
  }
  const labelled = toLabels(t.kind, rows);
  const headers = SCHEMAS[t.kind].columns.map((c) => c.label).filter((l) => labelled.some((r) => r[l] != null));
  return toCSVrecords(headers, labelled);
}
function toCSVrecords(headers, rows, name = (h) => h) {
  const esc = (v) => { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s) && !/^-\d+(\.\d+)?$/.test(s)) s = `'${s}`; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [headers.map((h) => esc(name(h))).join(','), ...rows.map((r) => headers.map((h) => esc(r[h])).join(','))].join('\n') + '\n';
}
