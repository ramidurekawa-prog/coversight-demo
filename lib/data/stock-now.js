/* What is on the shelf now (pure). The last count, worked forward: what was
 * counted, plus what arrived since (deliveries checked at the door and saved
 * supplier invoices, never the same one twice), less what the room has used since at the
 * rate its own count period showed. Nothing here is a scale reading, so every
 * "on hand" is Modeled and says when it was counted; the count itself is
 * Observed. A count older than STALE_DAYS stops the estimate (it would drift
 * too far to act on) and asks for a new count instead.
 *
 * Read once per room in deriveRoom (`d.stock`), so the Food & drink used page,
 * the prep list and Sous all show the same "days left". Coversight never
 * orders: an order is a draft a person copies or sends from their own email. */

import { addDays } from './forecast/calendar.js';

/** A count older than this many days is too old to work forward from. */
export const STALE_DAYS = 14;
/** Days a count period covers: usageStats reads counts as 28 days (a week is a quarter of it). */
export const COUNT_DAYS = 28;
/** Order when fewer than this many days are left: a delivery usually takes a day or two to arrive. */
export const REORDER_DAYS = 3;
/** With no two deliveries of an item to measure the gap, an order covers a week. Said on the page. */
export const DEFAULT_CYCLE = 7;

const DAY = 864e5;
const ms = (iso) => Date.parse(`${iso}T00:00:00Z`);
const daysBetween = (a, b) => Math.round((ms(b) - ms(a)) / DAY);
const norm = (s) => String(s || '').toLowerCase().replace(/\s*\(.*\)$/, '').trim();
const r1 = (x) => Math.round(x * 10) / 10;

/** The Sunday before the week `today` falls in: where the sample's 4-week count closes. */
export function lastWeekEnd(today) {
  const dow = (new Date(ms(today)).getUTCDay() + 6) % 7; // Monday 0
  return addDays(today, -dow - 1);
}

/**
 * When the room's count was taken: the date a person entered with it, else the
 * end of the last whole week (the sample's counts close their 4 weeks there).
 * null for a room with no counts.
 */
export function countDateOf(d, today) {
  if (!d?.room?.counts?.length) return null;
  const typed = d.inputs?.counts?.date;
  if (typed && /^\d{4}-\d{2}-\d{2}$/.test(typed)) return typed;
  return lastWeekEnd(today);
}

/** The usual days between deliveries of one item, from the room's own deliveries; null with fewer than two dates. */
export function cycleOf(deliveries, item) {
  const dates = [...new Set((deliveries || []).filter((r) => norm(r.item) === norm(item) && r.date).map((r) => r.date))].sort();
  if (dates.length < 2) return null;
  const gaps = dates.slice(1).map((x, i) => daysBetween(dates[i], x)).filter((g) => g > 0).sort((a, b) => a - b);
  return gaps.length ? gaps[Math.floor((gaps.length - 1) / 2)] : null;
}

/**
 * Everything that has arrived, one line each: deliveries checked at the door,
 * plus saved invoices nobody checked at the door. The check wins when both are
 * there (same supplier and invoice number, or the same item from the same
 * supplier within a day), so one delivery is never on the shelf twice.
 * @returns {{ item: string, vendor: string, unit: string, date: string, received: number }[]}
 */
export function arrivals(room) {
  const checked = room?.deliveries || [];
  const seen = new Set(checked.filter((x) => x.invoice).map((x) => `${norm(x.vendor)}|${norm(x.invoice)}`));
  const billed = (room?.bills || []).filter((b) => b.date && b.qty > 0 && !seen.has(`${norm(b.vendor)}|${norm(b.invoice)}`)
    && !checked.some((x) => x.date && norm(x.item) === norm(b.item) && norm(x.vendor) === norm(b.vendor) && Math.abs(daysBetween(x.date, b.date)) <= 1));
  return [...checked, ...billed.map((b) => ({ item: b.item, vendor: b.vendor, unit: b.unit, date: b.date, received: b.qty }))];
}

/** How many items on an invoice go straight onto the shelf figure: counted here, in the same unit, and dated after the count. */
export function addsToStock(stock, draft) {
  if (!stock?.ready || !draft?.date || draft.date <= stock.countDate || draft.date > stock.asOf) return 0;
  return draft.lines.filter((l) => stock.rows.some((r) => norm(r.item) === norm(l.item) && r.unit === l.unit)).length;
}

/**
 * An order in the unit the item is bought in. A bar item counted in ounces is
 * bought by the case: the case's size is its invoice price over the count's
 * cost per ounce, both the room's own figures. Same unit, or no price: as counted.
 */
function orderIn(want, r, inv) {
  const price = inv?.p1 ?? inv?.price ?? null;
  const size = inv && inv.unit && inv.unit !== r.unit && price > 0 && r.cost > 0 ? price / r.cost : null;
  if (size && size > 1) { const qty = Math.ceil(want / size); return { qty, unit: inv.unit, value: Math.round(qty * price), claim: 'mod' }; }
  const qty = Math.ceil(want);
  return { qty, unit: r.unit, value: Math.round(qty * (r.cost || 0)), claim: 'mod' };
}

/**
 * Every counted item, worked forward to `today`.
 * @param {any} d the derived room (needs d.usage, d.room, d.inputs)
 * @param {{ today: string }} opts
 */
export function stockNow(d, { today }) {
  const rows = d?.usage?.rows || [];
  const countDate = countDateOf(d, today);
  if (!rows.length || !countDate) return { ready: false, needs: 'An inventory count', rows: [], low: [], countDate: null, since: null, asOf: today };
  const since = Math.max(0, daysBetween(countDate, today));
  const stale = since > STALE_DAYS;
  // The invoice line an item is bought on: same name, or the same name before a comma ("House red" → "House red, bottle").
  const head = (x) => norm(x).split(',')[0].trim();
  const invOf = (r) => (d.room.invoices || []).find((x) => norm(x.item) === norm(r.item)) || (d.room.invoices || []).find((x) => head(x.item) === head(r.label || r.item));
  const came = arrivals(d.room);
  const out = rows.map((r) => {
    const dailyUse = r.actual > 0 ? r.actual / COUNT_DAYS : 0;
    const since0 = came.filter((x) => norm(x.item) === norm(r.item) && x.date > countDate && x.date <= today);
    const arrived = since0.filter((x) => x.unit === r.unit)
      .reduce((t, x) => t + (+x.received || 0), 0);
    const cycleMeasured = cycleOf(came, r.item);
    const cycle = cycleMeasured ?? DEFAULT_CYCLE;
    const inv = invOf(r);
    const base = { item: r.item, label: String(r.label || r.item).replace(/\s*\(.*\)$/, ''), unit: r.unit, cat: r.cat, otherUnit: since0.find((x) => x.unit !== r.unit)?.unit ?? null, counted: r.close, countDate, vendor: inv?.vendor || null, cost: r.cost };
    if (stale) return { ...base, state: 'needs', needs: 'A count from the last two weeks', onHand: null, dailyUse: r1(dailyUse), daysLeft: null, order: null, cycle, cycleFrom: cycleMeasured ? 'deliveries' : 'assumed' };
    if (!(dailyUse > 0)) return { ...base, state: 'needs', needs: 'Use over a count period', onHand: r1(r.close + arrived), dailyUse: 0, daysLeft: null, order: null, cycle, cycleFrom: cycleMeasured ? 'deliveries' : 'assumed' };
    const onHand = Math.max(0, r.close + arrived - dailyUse * since);
    const daysLeft = onHand / dailyUse;
    const state = onHand <= 0 ? 'out' : daysLeft < REORDER_DAYS ? 'low' : 'ok';
    // Enough to reach the next delivery after this one, less what is still on the shelf.
    const want = dailyUse * (cycle + REORDER_DAYS) - onHand;
    const order = state === 'ok' || want <= 0 ? null : orderIn(want, r, inv);
    return { ...base, state, needs: null, onHand: r1(onHand), arrived: r1(arrived), dailyUse: r1(dailyUse), daysLeft: r1(daysLeft), order, cycle, cycleFrom: cycleMeasured ? 'deliveries' : 'assumed' };
  });
  const rank = { out: 0, low: 1, ok: 2, needs: 3 };
  out.sort((a, b) => rank[a.state] - rank[b.state] || (a.daysLeft ?? 1e9) - (b.daysLeft ?? 1e9));
  return {
    ready: !stale, needs: stale ? 'A count from the last two weeks' : null, rows: out, low: out.filter((r) => r.state === 'low' || r.state === 'out'),
    countDate, since, asOf: today, claim: 'mod',
  };
}

/**
 * Order drafts for the low items, one per supplier. Never sent by Coversight:
 * the person copies it, or opens it in their own email.
 * @param {ReturnType<typeof stockNow>} stock
 * @param {{ room?: string, marked?: Record<string, { state: string }> }} [opts]
 */
export function orderDraft(stock, { room = '', marked = {} } = {}) {
  const by = new Map();
  for (const r of stock?.low || []) {
    if (!r.order || marked[r.item]?.state === 'ordered') continue;
    const v = r.vendor || 'Your supplier';
    (by.get(v) ?? by.set(v, []).get(v)).push(r);
  }
  return [...by].map(([vendor, rows]) => ({
    vendor,
    items: rows.map((r) => ({ item: r.item, label: r.label, qty: r.order.qty, unit: r.order.unit })),
    value: rows.reduce((t, r) => t + (r.order.value || 0), 0),
    subject: `Order${room ? ` for ${room}` : ''}: ${rows.map((r) => r.label.toLowerCase()).join(', ')}`,
    body: [`Hi,`, '', `Please send the following${room ? ` to ${room}` : ''} on the next delivery:`, '', ...rows.map((r) => `- ${r.label}: ${r.order.qty} ${r.order.unit}`), '', 'Thank you'].join('\n'),
  }));
}
