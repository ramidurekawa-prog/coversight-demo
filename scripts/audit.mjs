/**
 * The free Profitability Audit, from a folder of Toast data exports.
 *
 *   node scripts/audit.mjs <folder> [--name "Harbor Grill"] [--seats 90]
 *        [--short-hour 40 --idle-hour 22] [--out report.md]
 *
 * Reads the same Toast export files the Data page takes (ItemSelectionDetails,
 * OrderDetails, TimeEntries, PaymentDetails, KitchenTimings; any subset),
 * runs them through the same reader, room model and findings engine as a
 * signed-in restaurant (lib/data/toast.js, apply.js, model.js,
 * findings-own.js) and writes one Markdown report for the owner.
 *
 * Nothing new is computed here, so the report can never disagree with the app:
 *  - every dollar keeps its claim (Estimated, Modeled, Simulated) and nothing
 *    is called saved;
 *  - the staffing figure is the shadow month (lib/data/shadow.js) and shows
 *    only when the owner gives what an hour short of a server and an idle
 *    server-hour cost them (--short-hour, --idle-hour); with no costs it
 *    says so instead of guessing;
 *  - the week to check against Toast is the one Getting started asks the
 *    owner to tie out (lib/data/tieout.js).
 *
 * No file is uploaded anywhere: it runs on the machine that has the files.
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildSeed } from '../lib/data/seed.js';
import { emptyRoom } from '../lib/data/empty.js';
import { applyInputs } from '../lib/data/apply.js';
import { deriveRoom, money } from '../lib/data/model.js';
import { BUSINESS_DAY_HOURS, detectToastFile, latestRows, parseToastDate, readToastExports } from '../lib/data/toast.js';
import { parseCSV } from '../lib/data/ingest.js';
import { OWN_FINDING_IDS } from '../lib/data/findings-own.js';
import { tieoutWeek } from '../lib/data/tieout.js';
import { shadowReport } from '../lib/data/shadow.js';
import { covercastRoom, seriesFromOrders } from '../lib/data/forecast/index.js';

const CLAIM = { est: 'Estimated', mod: 'Modeled', obs: 'Observed', calc: 'Calculated' };

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) out[a.slice(2)] = argv[++i];
    else out._.push(a);
  }
  return out;
}

/** Every .csv under the folder (one level of sub-folders, as Toast's export zip unpacks). */
function csvFiles(dir) {
  const found = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) for (const f of fs.readdirSync(p)) { if (/\.csv$/i.test(f)) found.push(path.join(p, f)); }
    else if (/\.csv$/i.test(e.name)) found.push(p);
  }
  return found;
}

/** Same steps as a signed-in restaurant that dropped these files on the Data page. */
export function auditRoom(texts, { name = 'Your restaurant', seats } = {}) {
  const summary = readToastExports(texts);
  if (!summary.ok) return { ok: false, error: summary.error, unknown: summary.unknown || [] };
  const ds = buildSeed();
  const id = Object.keys(ds.rooms)[0];
  ds.rooms = { [id]: emptyRoom({ id, name, short: name, ...(seats ? { seats: Number(seats) } : {}) }) };
  ds.proof = [];
  const out = applyInputs(ds, { [id]: { toast: { rows: [summary], n: 1, date: summary.end, label: 'Toast export' } } });
  const d = deriveRoom(out, id);
  return { ok: true, summary, d, id, ds: out, series: exportSeries(texts) };
}

const $ = (n) => money(Math.round(n));
const pad = (n) => String(n).padStart(2, '0');
const stamp = (ms) => { const t = new Date(ms); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`; };

/**
 * Covercast's days and hours from the export's own orders, grouped by Toast's
 * business day (4 am cutoff) and shaped like the POS lane's stored days, so
 * the same seriesFromOrders() reads them. (In the app an export-only room has
 * no series yet: only the POS lane stores orders by day.)
 */
export function exportSeries(texts) {
  const files = [];
  for (const { name, text } of texts) {
    const parsed = parseCSV(text);
    const kind = detectToastFile(parsed.headers);
    if (kind) files.push({ kind, name, rows: parsed.rows });
  }
  const byDay = new Map();
  for (const o of latestRows(files, 'orders')) {
    const ms = parseToastDate(o.Opened);
    if (ms == null) continue;
    const day = stamp(ms - BUSINESS_DAY_HOURS * 36e5).slice(0, 10);
    const list = byDay.get(day) ?? [];
    list.push({ ...o, Opened: stamp(ms) });
    byDay.set(day, list);
  }
  if (!byDay.size) return null;
  const s = seriesFromOrders([...byDay].map(([day, orders]) => ({ day, orders })));
  return s?.days?.length ? s : null;
}

/** The owner's report, in plain words. */
export function auditReport({ summary, d, series = null }, { name = 'Your restaurant', costs = null } = {}) {
  const L = [];
  const found = d.candidates.filter((c) => OWN_FINDING_IDS.includes(c.id) || String(c.id).startsWith('own-'));
  const priced = found.filter((c) => c.value > 0.5).sort((a, b) => b.value - a.value);
  const unpriced = found.filter((c) => !(c.value > 0.5));
  L.push(`# Profitability Audit: ${name}`, '');
  L.push(`From your Toast export: ${summary.weeksCovered} week${summary.weeksCovered === 1 ? '' : 's'} of data, ending ${summary.end}. Files read: ${summary.files.join(', ')}.`, '');
  L.push('Every dollar below is a potential, not a saving. It carries how sure we are: **Estimated** (from your own numbers, before any test), **Modeled** (a model on your numbers), **Simulated** (replayed on your past days). Nothing is counted as saved until a test on your own days proves it.', '');

  const week = tieoutWeek(d.room);
  L.push('## 1. Check our numbers against Toast', '');
  if (week) {
    L.push(`Open Toast's Sales Summary for **${week.label}** and compare:`, '');
    L.push('| | Coversight read |', '|---|---|');
    L.push(`| Net sales | ${money(week.ours.net, { cents: true })} |`);
    L.push(`| Guests | ${week.ours.covers ?? 'not in this export'} |`);
    L.push(`| Hourly labor | ${week.ours.labour == null ? 'not in this export (needs TimeEntries.csv)' : money(week.ours.labour, { cents: true })} |`, '');
    L.push('If net sales match to the dollar, everything below is built on the same numbers Toast shows you.', '');
  } else L.push('No complete week to check yet.', '');

  L.push('## 2. Where money is leaking', '');
  if (!priced.length) L.push('Nothing in these files is big enough to put a dollar on yet. See section 4 for what would let us look further.', '');
  else {
    const total = priced.reduce((s, c) => s + c.value, 0);
    L.push('| What we found | Per week | How sure |', '|---|---|---|');
    for (const c of priced) L.push(`| ${c.title} | ${$(c.value)}${c.lo != null && c.hi != null && c.hi > c.lo ? ` (${$(c.lo)} to ${$(c.hi)})` : ''} | ${CLAIM[c.claim] || c.claim} |`);
    L.push('', `Together about **${$(total)} a week** of potential (${CLAIM[priced[0].claim] || 'Estimated'}), if the findings don't overlap. Coversight checks overlaps before it plans them.`, '');
    for (const c of priced) if (c.why) L.push(`- **${c.title}.** ${String(c.why).replace(/\{[^}]+\}/g, 'this')}`);
    L.push('');
  }
  if (unpriced.length) {
    L.push('Also worth a look (no dollar figure yet):', '');
    for (const c of unpriced) L.push(`- ${c.title}`);
    L.push('');
  }

  L.push('## 3. Staffing: what the last weeks would have cost with Covercast', '');
  let cc = null;
  try { const f = series ? covercastRoom(d.room, { series, days: 14, decisions: costs ? { costs } : null }) : null; cc = f?.ready ? f : null; } catch { cc = null; }
  const sh = cc ? shadowReport(d, { forecast: cc, costs }) : null;
  if (!sh) L.push('Not enough covers by hour in these files to replay past shifts.', '');
  else if (sh.need) L.push(sh.need, '');
  else if (sh.total == null) {
    const why = sh.cannotSay.find((x) => x.lever === 'Labour');
    L.push(why ? why.needs : 'No staffing saving to show on these days.', '');
  } else {
    const l = sh.lines[0];
    L.push(`Sizing servers from Covercast's forecast instead of your usual rule would have cost about **${$(sh.month.point)} less over a month** (${$(sh.month.low)} to ${$(sh.month.high)}, ${l.claim || 'Simulated'}).`, '');
    L.push(l.basis, '');
    for (const c of sh.caveats || []) L.push(`- ${c}`);
    L.push('');
  }

  L.push('## 4. What would let us find more', '');
  const needs = [...new Set((sh?.cannotSay || []).map((x) => `${x.title}: ${x.needs}`))];
  if (!summary.files.includes('time')) needs.unshift('Labor: TimeEntries.csv from the same Toast export (hours and wages by shift).');
  if (!summary.files.includes('kitchen')) needs.push('Kitchen speed: KitchenTimings.csv from the same Toast export.');
  for (const n of needs.slice(0, 8)) L.push(`- ${n}`);
  L.push('');

  L.push('## 5. How Coversight would prove it', '');
  L.push('Your first 30 days are a free shadow month: Coversight reads your data and makes its calls, you change nothing, and nothing is billed. After that, each change you approve is measured on your own days against a fair comparison. Only results that hold up count, and the fee is tied to them.', '');
  L.push('---', 'Made by Coversight from your own Toast export. No data left the machine this report was made on.');
  return L.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = args(process.argv.slice(2));
  const dir = a._[0];
  if (!dir || !fs.existsSync(dir)) {
    console.error('Usage: node scripts/audit.mjs <folder of Toast export CSVs> [--name "Name"] [--seats 90] [--short-hour 40 --idle-hour 22] [--out report.md]');
    process.exit(1);
  }
  const texts = csvFiles(dir).map((p) => ({ name: path.basename(p), text: fs.readFileSync(p, 'utf8') }));
  const name = a.name || 'Your restaurant';
  const run = auditRoom(texts, { name, seats: a.seats });
  if (!run.ok) { console.error(run.error); process.exit(1); }
  const costs = Number(a['short-hour']) > 0 && Number(a['idle-hour']) > 0 ? { shortHour: Number(a['short-hour']), idleHour: Number(a['idle-hour']) } : null;
  const md = auditReport(run, { name, costs });
  if (a.out) { fs.writeFileSync(a.out, md); console.log(`Wrote ${a.out}`); } else console.log(md);
}
