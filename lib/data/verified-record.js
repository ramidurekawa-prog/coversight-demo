import { safeCell } from './csv.js';
/**
 * The verified record: one statement an owner can hand to a lender, a
 * landlord or a buyer. It is built only from test windows that verified
 * (and the ones that were later reversed, which are listed, never hidden).
 * Nothing estimated, modeled, simulated or still running appears on it.
 *
 * The dollars are the invoices' dollars: each result's booked figure (the
 * cautious low end of what the test measured), accrued per day while it
 * stayed verified, month by month, with lib/data/billing.js's own accrual.
 * So "to date" here is the sum of the months' reconciled savings on the
 * bills, to the cent. A result measured before/after only (no comparison) is
 * listed and left out of the totals, the same way it is left off the bill.
 *
 * Pure JS, in whole cents. `asOf` is a date the caller passes: the record
 * says what was true at the end of that day, and nothing after it.
 */
import { CREDIT_DAYS, accrual, billable, bookedBetween, creditEndDay, keptBetween, periodOf, utcDay } from './billing.js';
import { METHOD_LABEL } from './pilot.js';

export const VERIFIED_RECORD_VERSION = 'verified-1';

/** What the record is and is not. Printed on every rendering. */
export const VERIFIED_STATEMENT =
  "Measured results verified by Coversight's tests. Not audited financial statements. Not a forecast. "
  + 'Each weekly figure is the cautious low end of what a test measured in that room, counted from the day after it verified. '
  + 'A result that was later reversed is listed and stops counting from its reversal date. '
  + 'A result measured before and after only, with no comparison, is listed and left out of the totals. '
  + `Each result counts as new savings for ${CREDIT_DAYS / 365 === 1 ? 'one year' : `${CREDIT_DAYS} days`} after it verified. After that it is listed as kept: still re-checked every week, shown apart, and never counted as new again.`;

export const SAMPLE_STAMP = 'Sample data';

const DAY = 864e5;
const iso = (day) => new Date(day * DAY).toISOString().slice(0, 10);
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(`${s}T00:00:00Z`));
const nextPeriod = (p) => { const [y, m] = p.split('-').map(Number); return periodOf(Date.UTC(y, m, 1)); };
const monthStart = (p) => { const [y, m] = p.split('-').map(Number); return Date.UTC(y, m - 1, 1) / DAY; };

/** A window as it stood at the end of `asOf`: null when it had not verified by then. */
function standing(w, asOfDay) {
  if (!w || !w.closedAt || (w.status !== 'verified' && w.status !== 'reversed')) return null;
  if (utcDay(w.closedAt) > asOfDay) return null;
  const reversed = w.status === 'reversed' && w.reversedAt != null && utcDay(w.reversedAt) <= asOfDay;
  // A window marked reversed with no date cannot be placed in time: listed as reversed, accrues nothing.
  const undated = w.status === 'reversed' && w.reversedAt == null;
  const weekly = w.status === 'reversed' ? (w.bookedCentsBeforeReversal ?? 0) : (w.bookedCents ?? 0);
  return { reversed: reversed || undated, undated, weekly: Math.max(0, Math.round(weekly)) };
}

/**
 * One result's verified savings by month up to the end of `asOf`, in the
 * invoices' own cents: a whole month is `accrual()`, the month `asOf` falls
 * in is the same sum cut at that day.
 * @returns {{ period: string, days: number, cents: number }[]}
 */
export function accruedByMonth(w, asOf) {
  if (!isDate(asOf) || !w?.closedAt) return [];
  const asOfDay = utcDay(`${asOf}T00:00:00Z`);
  const s = standing(w, asOfDay);
  if (!s || s.undated) return [];
  const last = asOf.slice(0, 7);
  const out = [];
  for (let p = periodOf(w.closedAt); p <= last; p = nextPeriod(p)) {
    const a = p === last ? bookedBetween(w, monthStart(p), asOfDay + 1) : accrual(w, p);
    if (a.days > 0) out.push({ period: p, days: a.days, cents: a.cents });
  }
  return out;
}

/**
 * @param {{ group?: { name?: string }, rooms?: { id: string, name: string }[],
 *   windows?: { id: string, title: string, roomId: string, lever?: string, status: string, method?: string|null, bookedCents?: number|null, bookedCentsBeforeReversal?: number, closedAt?: string|Date|null, reversedAt?: string|Date|null }[],
 *   asOf: string, sample?: boolean }} input
 *   windows: test windows as buildInvoice reads them (plus `lever`). Any status may be passed; only verified and reversed ones are read.
 */
export function verifiedRecord({ group, rooms = [], windows = [], asOf, sample = false } = {}) {
  if (!isDate(asOf)) throw new Error(`bad asOf ${asOf}`);
  const asOfDay = utcDay(`${asOf}T00:00:00Z`);
  const roomName = new Map(rooms.map((r) => [r.id, r.name]));
  const stamp = sample ? SAMPLE_STAMP : null;
  const rows = [];
  for (const w0 of windows) {
    // A paused result (a guardrail crossed; accrual stops until it is back inside) counts to date up to its pause
    // and is not "holding": accrued like a reversal from that day, listed as paused.
    const paused = w0?.status === 'verified' && w0.pausedAt != null && utcDay(w0.pausedAt) <= asOfDay;
    const w = paused ? { ...w0, status: 'reversed', reversedAt: w0.pausedAt, bookedCentsBeforeReversal: w0.bookedCents } : w0;
    const s = standing(w, asOfDay);
    if (!s) continue;
    const counted = billable(w);
    const months = accruedByMonth(w, asOf);
    const endDay = s.reversed ? (s.undated ? utcDay(w.closedAt) : utcDay(w.reversedAt)) : asOfDay;
    const creditEnd = creditEndDay(w);
    // Past its credit year and still holding: kept, the restaurant's new normal, never new value again.
    const kept = !s.reversed && asOfDay >= creditEnd;
    rows.push({
      id: String(w.id), roomId: w.roomId, room: roomName.get(w.roomId) ?? w.roomId, lever: w.lever ?? null, title: w.title,
      verifiedOn: iso(utcDay(w.closedAt)),
      reversedOn: s.reversed && !s.undated && !paused ? iso(utcDay(w.reversedAt)) : null,
      pausedOn: paused ? iso(utcDay(w0.pausedAt)) : null,
      weeksHeld: Math.max(0, Math.floor((endDay - utcDay(w.closedAt)) / 7)),
      weeklyCents: s.weekly,
      toDateCents: months.reduce((t, m) => t + m.cents, 0),
      status: paused ? 'paused' : s.reversed ? 'reversed' : 'holding',
      year: kept ? 'kept' : 'new',
      newUntil: iso(creditEnd - 1),
      keptToDateCents: kept ? keptBetween(w, 0, asOfDay + 1).cents : 0,
      method: METHOD_LABEL[w.method] ?? METHOD_LABEL.unmeasured,
      methodKey: w.method ?? null,
      counted,
      months,
      stamp,
    });
  }
  rows.sort((a, b) => (a.verifiedOn < b.verifiedOn ? -1 : a.verifiedOn > b.verifiedOn ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const inTotals = rows.filter((r) => r.counted);
  const byMonth = new Map();
  for (const r of inTotals) for (const m of r.months) byMonth.set(m.period, (byMonth.get(m.period) ?? 0) + m.cents);
  const months = [...byMonth].sort(([a], [b]) => (a < b ? -1 : 1)).map(([period, cents]) => ({ period, cents, complete: period < asOf.slice(0, 7) }));
  return {
    version: VERIFIED_RECORD_VERSION,
    asOf,
    group: { name: group?.name ?? '' },
    sample: !!sample,
    stamp,
    rows,
    totals: {
      // New this P&L year: holding results still inside their credit year. Kept: holding results past it.
      // The two never share a result, so their sum (stillSavingWeeklyCents) counts each holding result once.
      weeklyCents: inTotals.filter((r) => r.status === 'holding' && r.year === 'new').reduce((t, r) => t + r.weeklyCents, 0),
      keptWeeklyCents: inTotals.filter((r) => r.status === 'holding' && r.year === 'kept').reduce((t, r) => t + r.weeklyCents, 0),
      keptToDateCents: inTotals.reduce((t, r) => t + r.keptToDateCents, 0),
      keptCount: rows.filter((r) => r.status === 'holding' && r.year === 'kept').length,
      stillSavingWeeklyCents: inTotals.filter((r) => r.status === 'holding').reduce((t, r) => t + r.weeklyCents, 0),
      toDateCents: inTotals.reduce((t, r) => t + r.toDateCents, 0),
      holdingCount: rows.filter((r) => r.status === 'holding').length,
      reversedCount: rows.filter((r) => r.status === 'reversed').length,
      notCountedCount: rows.length - inTotals.length,
      months,
    },
    statement: VERIFIED_STATEMENT,
    claim: 'book',
    claimLabel: 'Bookable',
  };
}

const usd = (cents) => `${cents < 0 ? '-' : ''}$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plain = (cents) => (cents / 100).toFixed(2);
/** One CSV cell: quoted when it needs it, and never left to open as a spreadsheet formula. */
const cell = safeCell; // the one CSV cell rule (lib/data/csv.js)
const statusWord = (r) => (r.status === 'paused' ? `Paused ${r.pausedOn}` : r.status === 'reversed' ? (r.reversedOn ? `Reversed ${r.reversedOn}` : 'Reversed') : r.year === 'kept' ? 'Kept (past its year as new savings)' : 'Holding');

/** The record as a CSV file: one line per result, then the totals and what the record is. Every line says whose data it is. */
export function toCsv(record) {
  const data = record.sample ? SAMPLE_STAMP : 'Your data';
  const head = ['Data', 'Group', 'As of', 'Room', 'Area', 'Result', 'Verified on', 'Status', 'Reversed on', 'Weeks held', 'Weekly (USD)', 'To date (USD)', 'In totals', 'Claim', 'How it was measured'];
  const lines = [head];
  for (const r of record.rows) {
    lines.push([data, record.group.name, record.asOf, r.room, r.lever ?? '', r.title, r.verifiedOn, r.status === 'reversed' ? 'Reversed' : r.status === 'paused' ? 'Paused' : r.year === 'kept' ? 'Kept' : 'Holding', r.reversedOn ?? r.pausedOn ?? '', r.weeksHeld, plain(r.weeklyCents), plain(r.toDateCents), r.counted ? 'Yes' : 'No', record.claimLabel, r.method]);
  }
  lines.push([data, record.group.name, record.asOf, 'All rooms', '', 'Still saving you (new this year plus kept)', '', '', '', '', plain(record.totals.stillSavingWeeklyCents), '', '', record.claimLabel, `${record.totals.holdingCount} holding`]);
  lines.push([data, record.group.name, record.asOf, 'All rooms', '', 'Total, new savings still holding', '', '', '', '', plain(record.totals.weeklyCents), plain(record.totals.toDateCents), '', record.claimLabel, `${record.totals.reversedCount} reversed`]);
  if (record.totals.keptCount) lines.push([data, record.group.name, record.asOf, 'All rooms', '', 'Kept from earlier years (not new, not in the new total above)', '', '', '', '', plain(record.totals.keptWeeklyCents), plain(record.totals.keptToDateCents), 'No', record.claimLabel, `${record.totals.keptCount} kept`]);
  lines.push([data, record.group.name, record.asOf, '', '', record.statement, '', '', '', '', '', '', '', '', '']);
  return `${lines.map((l) => l.map(cell).join(',')).join('\r\n')}\r\n`;
}

/** The record as plain text, for a download or the body of a letter. */
export function toText(record) {
  const t = record.totals;
  const out = [];
  if (record.stamp) out.push(`[${record.stamp}]`, '');
  out.push(`Verified record${record.group.name ? `: ${record.group.name}` : ''}`, `As of ${record.asOf}`, '', record.statement, '');
  out.push(`Still saving you: ${usd(t.stillSavingWeeklyCents)} a week (${record.claimLabel})`);
  out.push(`  New this year: ${usd(t.weeklyCents)} a week. Kept from earlier years: ${usd(t.keptWeeklyCents)} a week.`);
  out.push(`Verified savings to date: ${usd(t.toDateCents)} (${record.claimLabel})`);
  if (t.keptCount) out.push(`Kept from earlier years: ${usd(t.keptWeeklyCents)} a week still holding, ${usd(t.keptToDateCents)} since their year ended. Not new, and not in the new savings to date.`);
  out.push(`Results holding: ${t.holdingCount}. Results reversed: ${t.reversedCount}.${t.notCountedCount ? ` Listed and left out of the totals: ${t.notCountedCount}.` : ''}`, '');
  if (!record.rows.length) out.push('No verified results yet.');
  record.rows.forEach((r, i) => {
    out.push(`${i + 1}. ${r.title}`);
    out.push(`   Room: ${r.room}${r.lever ? `. Area: ${r.lever}` : ''}`);
    out.push(`   Verified ${r.verifiedOn}. ${statusWord(r)}. Held ${r.weeksHeld} week${r.weeksHeld === 1 ? '' : 's'}.`);
    out.push(`   ${usd(r.weeklyCents)} a week${r.status === 'reversed' ? ' before it was reversed' : ''}, ${usd(r.toDateCents)} to date (${record.claimLabel})${r.counted ? '' : '. Not in the totals'}`);
    out.push(`   Measured by: ${r.method}`);
    if (record.stamp) out.push(`   [${record.stamp}]`);
    out.push('');
  });
  if (record.rows.length === 0) out.push('');
  out.push(`Record format ${record.version}.`);
  if (record.stamp) out.push('', `[${record.stamp}]`);
  return `${out.join('\n')}\n`;
}
