/**
 * The standard layer (docs/STORAGE.md): a canonical POS day (./pos/canonical.js)
 * as typed rows in whole cents, and back again.
 *
 *   toStandard(day)          canonical day → { checks, lines, payments, shifts, totals, gaps, people }
 *   fromStandard(rows, meta) the same rows → the canonical day they came from
 *   invoiceLines(kind, rows) Data-page deliveries or invoice rows → invoice lines
 *   countLines(rows)         Data-page count rows → count lines
 *   scheduledShifts(...)     7shifts shifts (or the schedule typed in) → scheduled shift rows
 *   stableJson(x)            one spelling of a value, for fingerprints
 *
 * The round trip is exact for everything the export rows carry:
 *   toExportRows(fromStandard(toStandard(day)))  deep-equals  toExportRows(day)
 * so a day rebuilt from storage gives every figure it gave when it was pulled
 * (tests/standard.test.js). People stay references here; names never enter
 * these rows (`people` is handed back apart, for the room's own directory).
 *
 * Pure JS: no network, no server imports.
 */

import { POS_VERSION } from './pos/canonical.js';

export const STD_VERSION = 'std-1';

const list = (x) => (Array.isArray(x) ? x : []);
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
/** Dollars → whole cents. */
export const toCents = (n) => (Number.isFinite(+n) ? Math.round(+n * 100) : 0);
const dollars = (c) => (c == null ? null : c / 100);
const str = (x) => (x == null ? null : String(x));
const num = (x) => (x == null || x === '' || !Number.isFinite(+x) ? null : +x);

/** One spelling of any JSON value: keys sorted, so the same content always fingerprints the same. */
export function stableJson(x) {
  if (Array.isArray(x)) return `[${x.map(stableJson).join(',')}]`;
  if (isObj(x)) return `{${Object.keys(x).sort().filter((k) => x[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableJson(x[k])}`).join(',')}}`;
  return JSON.stringify(x ?? null);
}

/**
 * A canonical day → standard rows. Fields the export rows can carry are kept;
 * an absent optional field stays absent (null), never 0.
 */
export function toStandard(day) {
  const checks = [], lines = [], payments = [], shifts = [];
  list(day?.orders).forEach((o, i) => {
    if (!isObj(o)) return;
    const checkId = String(o.id ?? `order-${i + 1}`);
    checks.push({
      checkId,
      openedAt: o.openedAt ?? null, closedAt: o.closedAt ?? null, paidAt: o.paidAt ?? null,
      channel: String(o.channel || 'dine_in'), diningOption: str(o.diningOption),
      guests: o.guests == null ? null : Math.round(+o.guests || 0),
      netCents: toCents(o.net), taxCents: toCents(o.tax), tipsCents: toCents(o.tips),
      discountCents: toCents(o.discounts), voidCents: toCents(o.voids), compCents: toCents(o.comps),
      voided: !!o.voided, serverRef: str(o.serverRef), tableRef: str(o.table),
    });
    list(o.items).forEach((it, n) => {
      if (!isObj(it)) return;
      lines.push({
        checkId, lineNo: n + 1, name: String(it.name ?? ''), category: str(it.category), menuGroup: str(it.group),
        qty: num(it.qty) ?? 1, netCents: toCents(it.net), grossCents: it.gross == null ? null : toCents(it.gross),
        voided: !!it.voided,
        // Not given means the order's own times, as the export rows read it; stored resolved, so a blank stays blank.
        orderedAt: it.orderedAt === undefined ? (o.openedAt ?? null) : it.orderedAt,
        sentAt: it.sentAt === undefined ? (it.voided ? null : (o.openedAt ?? null)) : it.sentAt,
        modifiers: it.modifiers ?? null,
      });
    });
    list(o.payments).forEach((p, n) => {
      if (!isObj(p)) return;
      payments.push({ checkId, paymentId: String(p.id ?? `pay-${n + 1}`), paidAt: p.paidAt ?? null, refundCents: toCents(p.refund), refundedAt: p.refundedAt ?? null });
    });
  });
  list(day?.labor).forEach((l, n) => {
    if (!isObj(l)) return;
    shifts.push({
      kind: 'worked', shiftNo: n + 1, employeeRef: str(l.employeeRef), role: str(l.role),
      startAt: l.inAt ?? null, endAt: l.outAt ?? null, hours: +l.hours || 0,
      regularHours: num(l.regularHours), overtimeHours: num(l.overtimeHours),
      rateCents: l.rate == null ? null : toCents(l.rate), wageCents: toCents(l.wages),
    });
  });
  const live = checks.filter((c) => !c.voided);
  const sum = (rows, k) => rows.reduce((s, r) => s + (r[k] || 0), 0);
  const totals = {
    checks: live.length,
    guests: live.some((c) => c.guests == null) ? null : sum(live, 'guests'),
    netCents: sum(live, 'netCents'), taxCents: sum(live, 'taxCents'), tipsCents: sum(live, 'tipsCents'),
    discountCents: sum(live, 'discountCents'), compCents: sum(live, 'compCents'), voidCents: sum(checks, 'voidCents'),
    laborHours: Math.round(sum(shifts, 'hours') * 100) / 100, wageCents: sum(shifts, 'wageCents'),
  };
  return {
    version: `${STD_VERSION}/${day?.version || POS_VERSION}`,
    date: String(day?.date ?? ''), source: String(day?.source ?? ''), tz: day?.tz ?? null,
    checks, lines, payments, shifts, totals, gaps: list(day?.gaps).map(String),
    people: isObj(day?.people) ? day.people : null,
  };
}

/** Standard rows (as stored) → the canonical day. `people` is the room's directory, when the reader may see names. */
export function fromStandard({ checks = [], lines = [], payments = [], shifts = [] }, { date, source, tz, gaps = [], people = null } = {}) {
  const byCheck = (rows) => {
    const m = new Map();
    for (const r of rows) m.set(r.checkId, [...(m.get(r.checkId) || []), r]);
    return m;
  };
  const L = byCheck([...lines].sort((a, b) => a.lineNo - b.lineNo));
  const P = byCheck(payments);
  const opt = (o, k, v) => { if (v != null) o[k] = v; };
  const orders = checks.map((c) => {
    const o = {
      id: c.checkId, openedAt: c.openedAt ?? null, closedAt: c.closedAt ?? null, channel: c.channel,
      guests: c.guests ?? null, net: dollars(c.netCents), tax: dollars(c.taxCents), tips: dollars(c.tipsCents),
      discounts: dollars(c.discountCents), voids: dollars(c.voidCents), comps: dollars(c.compCents),
      items: (L.get(c.checkId) || []).map((l) => {
        const it = { name: l.name, category: l.category ?? '', qty: l.qty, net: dollars(l.netCents) };
        opt(it, 'group', l.menuGroup); opt(it, 'gross', dollars(l.grossCents)); if (l.voided) it.voided = true;
        it.orderedAt = l.orderedAt ?? null;
        it.sentAt = l.sentAt ?? null;
        opt(it, 'modifiers', l.modifiers);
        return it;
      }),
    };
    opt(o, 'paidAt', c.paidAt); opt(o, 'diningOption', c.diningOption); opt(o, 'serverRef', c.serverRef); opt(o, 'table', c.tableRef);
    if (c.voided) o.voided = true;
    const pays = P.get(c.checkId) || [];
    if (pays.length) o.payments = pays.map((p) => ({ id: p.paymentId, paidAt: p.paidAt ?? null, refund: dollars(p.refundCents), refundedAt: p.refundedAt ?? null }));
    return o;
  });
  const labor = shifts.filter((s) => s.kind === 'worked').sort((a, b) => a.shiftNo - b.shiftNo).map((s) => {
    const l = { employeeRef: s.employeeRef ?? null, role: s.role ?? '', inAt: s.startAt ?? null, outAt: s.endAt ?? null, hours: s.hours, wages: dollars(s.wageCents) };
    opt(l, 'regularHours', s.regularHours); opt(l, 'overtimeHours', s.overtimeHours); opt(l, 'rate', dollars(s.rateCents));
    return l;
  });
  const day = { version: POS_VERSION, date, source, tz: tz ?? undefined, orders, labor, gaps: [...gaps] };
  if (people) day.people = people;
  if (day.tz === undefined) delete day.tz;
  return day;
}

/** A line's fingerprint: the same invoice line entered twice has the same one. */
const fingerprint = (parts) => parts.map((p) => String(p ?? '').trim().toLowerCase()).join('|');

/**
 * Data-page rows → invoice lines. `deliveries` rows are real invoice lines
 * (date, invoice number, billed and arrived); `invoices` rows are a period's
 * price and quantity per item. Rows that don't parse are skipped and counted.
 */
export function invoiceLines(kind, rows) {
  const out = [];
  let skipped = 0;
  for (const r of list(rows)) {
    const item = String(r?.item ?? '').trim();
    const price = num(r?.unit_price);
    const billed = num(kind === 'deliveries' ? r?.billed : r?.qty);
    if (!item || price == null || billed == null) { skipped++; continue; }
    const real = kind === 'deliveries' || !!r.invoice; // a line with its invoice's number is that invoice's line, not a period's price
    const day = real ? str(r.date) : null;
    const invoiceRef = real ? str(r.invoice) : null;
    const vendor = str(r.vendor);
    const unit = str(r.unit);
    out.push({
      source: kind, day, invoiceRef, vendor, item, unit, billedQty: billed,
      receivedQty: kind === 'deliveries' ? num(r.received) : null,
      unitCents: toCents(price), totalCents: Math.round(toCents(price) * billed),
      fingerprint: fingerprint([kind, day, invoiceRef, vendor, item, unit, billed, toCents(price)]),
    });
  }
  return { lines: out, skipped };
}

/** Same lines entered more than once in one set: the later copies, by index. */
export function duplicateLines(lines) {
  const seen = new Set();
  const dupes = [];
  list(lines).forEach((l, i) => { if (seen.has(l.fingerprint)) dupes.push(i); else seen.add(l.fingerprint); });
  return dupes;
}

/** Data-page count rows → count lines. */
export function countLines(rows, day = null) {
  const out = [];
  let skipped = 0;
  for (const r of list(rows)) {
    const item = String(r?.item ?? '').trim();
    const onHand = num(r?.close);
    if (!item || onHand == null) { skipped++; continue; }
    out.push({ day, item, unit: str(r.unit), onHand, opening: num(r.open), received: num(r.received), expected: num(r.expected), unitCents: r.unit_cost == null || r.unit_cost === '' ? null : toCents(r.unit_cost) });
  }
  return { lines: out, skipped };
}

/**
 * 7shifts shifts for one business day → scheduled shift rows. Only what the
 * schedule says: start, end, role and the person's reference (7shifts user id).
 * Hours are the scheduled length; wages are left out (7shifts' read token gives no pay).
 */
export function scheduledShifts(shifts, { roleName = (id) => (id == null ? null : String(id)), prefix = '7s' } = {}) {
  const out = [];
  list(shifts).forEach((s) => {
    if (!isObj(s) || s.deleted || s.draft || s.open) return;
    const start = Date.parse(s.start), end = Date.parse(s.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
    out.push({
      kind: 'scheduled', shiftNo: out.length + 1, employeeRef: s.user_id == null ? null : `${prefix}:${s.user_id}`, role: roleName(s.role_id),
      startAt: new Date(start).toISOString(), endAt: new Date(end).toISOString(), hours: Math.round(((end - start) / 36e5) * 100) / 100,
      regularHours: null, overtimeHours: null, rateCents: null, wageCents: null,
    });
  });
  return out;
}
