/**
 * The free Profitability Audit: one report from a restaurant's Toast data
 * exports. Pure, so it runs in the visitor's browser on the public /report page
 * (nothing is uploaded) and in `scripts/audit.mjs` on a founder's laptop.
 *
 * Nothing new is computed here, so the report can never disagree with the app:
 * the files go through the same reader, room model and findings engine as a
 * signed-in restaurant that dropped them on the Data page (lib/data/toast.js,
 * apply.js, model.js, findings-own.js).
 *  - every dollar keeps its claim (Estimated, Modeled, Simulated) and nothing
 *    is called saved;
 *  - the staffing figure is the shadow month (lib/data/shadow.js) and shows
 *    only when the owner gives what an hour short of a server and an idle
 *    server-hour cost them; with no costs it says so instead of guessing;
 *  - the week to check against Toast is the one Getting started asks the owner
 *    to tie out (lib/data/tieout.js).
 */
import { buildSeed } from './seed.js';
import { emptyRoom } from './empty.js';
import { applyInputs } from './apply.js';
import { deriveRoom, money } from './model.js';
import { BUSINESS_DAY_HOURS, detectToastFile, latestRows, parseToastDate, readToastExports } from './toast.js';
import { parseCSV } from './ingest.js';
import { OWN_FINDING_IDS } from './findings-own.js';
import { tieoutWeek } from './tieout.js';
import { shadowReport } from './shadow.js';
import { covercastRoom, seriesFromOrders } from './forecast/index.js';

/** Claim names as the report says them (CV_CLAIM's words). */
export const AUDIT_CLAIM = { est: 'Estimated', mod: 'Modeled', obs: 'Observed', calc: 'Calculated', sim: 'Simulated' };
/** Claim keys as the app's Claim chip takes them. */
const CLAIM_KEY = { Estimated: 'est', Modeled: 'mod', Modelled: 'mod', Simulated: 'sim', Observed: 'obs', Calculated: 'calc' };

const pad = (n) => String(n).padStart(2, '0');
const stamp = (ms) => { const t = new Date(ms); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`; };

/**
 * Covercast's days and hours from the export's own orders, grouped by Toast's
 * business day (4 am cutoff) and shaped like the POS lane's stored days, so the
 * same seriesFromOrders() reads them.
 * @param {{ name: string, text: string }[]} texts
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

/**
 * Same steps as a signed-in restaurant that dropped these files on the Data page.
 * @param {{ name: string, text: string }[]} texts  the CSV files, as text
 * @param {{ name?: string, seats?: number }} [opt]
 */
export function auditRoom(texts, { name = 'Your restaurant', seats } = {}) {
  const summary = readToastExports(texts);
  if (!summary.ok) return { ok: false, error: summary.error, unknown: summary.unknown || [] };
  const ds = buildSeed();
  const id = Object.keys(ds.rooms)[0];
  ds.rooms = { [id]: emptyRoom({ id, name, short: name, ...(seats ? { seats: Number(seats) } : {}) }) };
  ds.proof = [];
  const out = applyInputs(ds, { [id]: { toast: { rows: [summary], n: 1, date: summary.end, label: 'Toast export' } } });
  const d = deriveRoom(out, id);
  let series = null;
  try { series = exportSeries(texts); } catch { series = null; }
  return { ok: true, summary, d, id, series };
}

/** Fill any {token} a finding's sentence still carries with a plain word, so no brace reaches an owner. */
const plain = (s) => String(s || '').replace(/\{[^}]+\}/g, 'this').trim();

/**
 * The report as data: what the page draws and the Markdown is written from.
 * @param {ReturnType<typeof auditRoom>} run
 * @param {{ name?: string, costs?: { shortHour: number, idleHour: number } | null }} [opt]
 */
export function auditFacts(run, { name = 'Your restaurant', costs = null } = {}) {
  if (!run?.ok) return null;
  const { summary, d, series } = run;
  const found = d.candidates.filter((c) => OWN_FINDING_IDS.includes(c.id) || String(c.id).startsWith('own-'));
  const priced = found.filter((c) => c.value > 0.5).sort((a, b) => b.value - a.value)
    .map((c) => ({
      id: c.id, title: plain(c.title), weekly: Math.round(c.value),
      low: c.lo != null && c.hi != null && c.hi > c.lo ? Math.round(c.lo) : null,
      high: c.lo != null && c.hi != null && c.hi > c.lo ? Math.round(c.hi) : null,
      claim: AUDIT_CLAIM[c.claim] || 'Estimated', claimKey: c.claim in AUDIT_CLAIM ? c.claim : 'est', why: plain(c.why),
    }));
  const unpriced = found.filter((c) => !(c.value > 0.5)).map((c) => plain(c.title));

  const week = tieoutWeek(d.room);
  const check = week ? { label: week.label, net: week.ours.net, covers: week.ours.covers ?? null, labour: week.ours.labour ?? null } : null;

  let cc = null;
  try { const f = series ? covercastRoom(d.room, { series, days: 14, decisions: costs ? { costs } : null }) : null; cc = f?.ready ? f : null; } catch { cc = null; }
  const sh = cc ? shadowReport(d, { forecast: cc, costs }) : null;
  /** @type {{ state: 'short' | 'costs' | 'none' | 'shown', text: string, point?: number, low?: number, high?: number, claim?: string, claimKey?: string, basis?: string, caveats?: string[] }} */
  let staffing;
  if (!sh) staffing = { state: 'short', text: 'Not enough guests by hour in these files to replay past shifts. About 10 weeks of order details lets us do it.' };
  else if (sh.need) staffing = { state: 'short', text: sh.need };
  else if (sh.total == null) {
    const why = sh.cannotSay.find((x) => x.lever === 'Labour');
    staffing = { state: why?.why === 'no_costs' ? 'costs' : 'none', text: why ? why.needs : 'No staffing saving to show on these days.' };
  } else {
    const l = sh.lines[0];
    const claim = l.claim || 'Simulated';
    staffing = { state: 'shown', text: '', point: sh.month.point, low: sh.month.low, high: sh.month.high, claim, claimKey: CLAIM_KEY[claim] || 'sim', basis: l.basis, caveats: sh.caveats || [] };
  }

  const needs = [...new Set((sh?.cannotSay || []).filter((x) => x.lever !== 'Labour').map((x) => `${x.title}: ${x.needs}`))];
  if (!summary.files.includes('time')) needs.unshift('Labor: TimeEntries.csv from the same Toast export (hours and wages by shift).');
  if (!summary.files.includes('kitchen')) needs.push('Kitchen speed: KitchenTimings.csv from the same Toast export.');

  return {
    name, weeks: summary.weeksCovered, end: summary.end, files: summary.files,
    check, findings: priced, total: priced.reduce((t, c) => t + c.weekly, 0), others: unpriced,
    staffing, needs: needs.slice(0, 8),
  };
}

const $ = (n) => money(Math.round(n));

/** The owner's report as Markdown (the founder-run version, from scripts/audit.mjs). */
export function auditMarkdown(f) {
  const L = [];
  L.push(`# Profitability Audit: ${f.name}`, '');
  L.push(`From your Toast export: ${f.weeks} week${f.weeks === 1 ? '' : 's'} of data, ending ${f.end}. Files read: ${f.files.join(', ')}.`, '');
  L.push('Every dollar below is a potential, not a saving. It carries how sure we are: **Estimated** (from your own numbers, before any test), **Modeled** (a model on your numbers), **Simulated** (replayed on your past days). Nothing is counted as saved until a test on your own days proves it.', '');

  L.push('## 1. Check our numbers against Toast', '');
  if (f.check) {
    L.push(`Open Toast's Sales Summary for **${f.check.label}** and compare:`, '');
    L.push('| | Coversight read |', '|---|---|');
    L.push(`| Net sales | ${money(f.check.net, { cents: true })} |`);
    L.push(`| Guests | ${f.check.covers ?? 'not in this export'} |`);
    L.push(`| Hourly labor | ${f.check.labour == null ? 'not in this export (needs TimeEntries.csv)' : money(f.check.labour, { cents: true })} |`, '');
    L.push('If net sales match to the dollar, everything below is built on the same numbers Toast shows you.', '');
  } else L.push('No complete week to check yet.', '');

  L.push('## 2. Where money is leaking', '');
  if (!f.findings.length) L.push('Nothing in these files is big enough to put a dollar on yet. See section 4 for what would let us look further.', '');
  else {
    L.push('| What we found | Per week | How sure |', '|---|---|---|');
    for (const c of f.findings) L.push(`| ${c.title} | ${$(c.weekly)}${c.low != null ? ` (${$(c.low)} to ${$(c.high)})` : ''} | ${c.claim} |`);
    L.push('', `Together about **${$(f.total)} a week** of potential (${f.findings[0].claim}), if the findings don't overlap. Coversight checks overlaps before it plans them.`, '');
    for (const c of f.findings) if (c.why) L.push(`- **${c.title}.** ${c.why}`);
    L.push('');
  }
  if (f.others.length) {
    L.push('Also worth a look (no dollar figure yet):', '');
    for (const t of f.others) L.push(`- ${t}`);
    L.push('');
  }

  L.push('## 3. Staffing: what the last weeks would have cost with Covercast', '');
  if (f.staffing.state !== 'shown') L.push(f.staffing.text, '');
  else {
    L.push(`Sizing servers from Covercast's forecast instead of your usual rule would have cost about **${$(f.staffing.point)} less over a month** (${$(f.staffing.low)} to ${$(f.staffing.high)}, ${f.staffing.claim}).`, '');
    L.push(f.staffing.basis, '');
    for (const c of f.staffing.caveats) L.push(`- ${c}`);
    L.push('');
  }

  L.push('## 4. What would let us find more', '');
  for (const n of f.needs) L.push(`- ${n}`);
  L.push('');

  L.push('## 5. How Coversight would prove it', '');
  L.push('Your first 30 days are a free shadow month: Coversight reads your data and makes its calls, you change nothing, and nothing is billed. After that, each change you approve is measured on your own days against a fair comparison. Only results that hold up count.', '');
  L.push('---', 'Made by Coversight from your own Toast export. No data left the machine this report was made on.');
  return L.join('\n');
}
