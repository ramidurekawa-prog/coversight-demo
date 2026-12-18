/**
 * Every POS adapter in one place, so any POS lands in the canonical day.
 *
 *   POS_ADAPTERS  id → { id, label, adapt(input, opts) → CanonicalDay, detect(input) → 0..1 }
 *   detectPos     which POS an input came from, by its shape only
 *   adaptDay      run one adapter and check the result; never throws
 *
 * Detection reads only key names and header fingerprints, never values, so
 * it can run on anything a person drops in. 'sure' at 0.9 and up, 'likely'
 * at 0.6 and up, else no answer.
 *
 * Pure JS: no network, no server imports, no credentials.
 */

import { figuresAllowed, validateDay } from './canonical.js';
import { fromClover } from './clover.js';
import { fromGeneric, sniffColumns } from './generic.js';
import { fromLightspeed } from './lightspeed.js';
import { fromRevel } from './revel.js';
import { fromSimphony } from './simphony.js';
import { fromSpotOn } from './spoton.js';
import { fromSquare } from './square.js';
import { fromToast } from './toast.js';

const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const first = (x) => (Array.isArray(x) ? x.find(isObj) : null);
const keys = (o) => (isObj(o) ? Object.keys(o) : []);
const hasAll = (o, ks) => isObj(o) && ks.every((k) => k in o);
const hasAny = (o, ks) => isObj(o) && ks.some((k) => k in o);

/* --------------------------------------------------------------- detectors */
function detectToast(input) {
  const o = first(input?.orders);
  if (o && Array.isArray(o.checks) && 'guid' in o) return 0.95;
  const t = first(input?.timeEntries);
  if (t && hasAny(t, ['employeeReference', 'jobReference'])) return 0.9;
  if (o && hasAny(o, ['openedDate', 'numberOfGuests', 'diningOption']) && 'guid' in o) return 0.7;
  return 0;
}
function detectSquare(input) {
  const o = first(input?.orders);
  if (o && hasAny(o, ['line_items', 'total_money']) && !('final_total' in o)) return 0.95;
  const s = first(input?.shifts);
  if (s && 'team_member_id' in s) return 0.9;
  if (first(input?.teamMembers) && 'given_name' in first(input.teamMembers)) return 0.7;
  return 0;
}
function detectClover(input) {
  const o = first(input?.orders);
  if (o && isObj(o.lineItems) && Array.isArray(o.lineItems.elements)) return 0.95;
  if (o && typeof o.createdTime === 'number' && hasAny(o, ['orderType', 'employee', 'lineItems', 'total'])) return 0.8;
  const p = first(input?.payments);
  if (p && isObj(p.order) && hasAny(p, ['tipAmount', 'result']) && typeof p.createdTime === 'number') return 0.75;
  const s = first(input?.shifts);
  if (s && isObj(s.employee) && hasAny(s, ['inTime', 'overrideInTime'])) return 0.75;
  return 0;
}
function detectSimphony(input) {
  const g = first(input?.guestChecks);
  if (g && hasAny(g, ['chkNum', 'guestCheckId']) && hasAny(g, ['opnUTC', 'detailLines', 'gstCnt'])) return 0.95;
  const t = first(input?.timeCards);
  if (t && hasAny(t, ['clkInUTC', 'regHrs'])) return 0.9;
  return 0;
}
function detectLightspeed(input) {
  const a = first(input?.sales) || first(input?.receipts);
  if (a && Array.isArray(a.salesLines)) return 0.95;
  if (a && hasAny(a, ['accountReference', 'timeOfCloseAndPaid', 'nbCovers'])) return 0.8;
  return 0;
}
function detectRevel(input) {
  const o = first(input?.orders);
  if (o && hasAny(o, ['final_total', 'number_of_people', 'dining_option']) && hasAny(o, ['created_date', 'subtotal'])) return 0.95;
  const it = first(input?.items);
  if (it && hasAny(it, ['pure_sales', 'product_name']) && 'order' in it) return 0.75;
  const t = first(input?.timesheets);
  if (t && hasAny(t, ['clock_in', 'clock_out'])) return 0.7;
  return 0;
}
function detectSpotOn(input) {
  const o = first(input?.checks) || first(input?.orders);
  if (o && hasAll(o, ['guestCount', 'orderType']) && hasAny(o, ['subtotal', 'taxTotal', 'discountTotal'])) return 0.95;
  if (o && hasAny(o, ['taxTotal', 'tipTotal', 'discountTotal']) && !('line_items' in o)) return 0.75;
  const t = first(input?.timecards);
  if (t && hasAny(t, ['clockIn', 'clockOut']) && 'employeeId' in t) return 0.7;
  return 0;
}
/** Headers alone, or tables of headers. Only an order-level or day-level table the sniffer is sure of counts. */
function detectGeneric(input) {
  const tables = Array.isArray(input?.tables) ? input.tables : Array.isArray(input?.headers) ? [input] : [];
  if (!tables.length) return 0;
  const sniffed = tables.map((t) => sniffColumns(Array.isArray(t?.headers) ? t.headers : []));
  if (sniffed.some((s) => s.kind && s.sure)) return 0.9;
  if (sniffed.some((s) => Object.keys(s.map).length >= 2)) return 0.4;
  return 0;
}

/* ---------------------------------------------------------------- adapters */
const genericAdapt = (input, opts = {}) => {
  const tables = Array.isArray(input?.tables) ? input.tables : Array.isArray(input?.headers) ? [input] : [];
  const out = fromGeneric(tables, { ...opts, date: opts.date ?? input?.date, tz: opts.tz ?? input?.tz, maps: opts.maps ?? input?.maps });
  const want = opts.date ?? input?.date;
  const day = want ? out.days.find((d) => d.date === String(want).slice(0, 10)) : out.days[0];
  if (!day) {
    const why = out.manualDays.length ? 'This file holds one row per day, not orders. Use it as manual days.' : 'No orders could be read from this file.';
    throw new Error([why, ...out.report.cannot].join(' '));
  }
  if (!want && out.days.length > 1) throw new Error(`This file holds ${out.days.length} business days. Pick one date.`);
  return day;
};
const withOpts = (fn) => (input, opts = {}) => fn({ ...(isObj(input) ? input : {}), ...(opts.date ? { date: opts.date } : {}), ...(opts.tz ? { tz: opts.tz } : {}) });

export const POS_ADAPTERS = {
  toast: { id: 'toast', label: 'Toast', adapt: withOpts(fromToast), detect: detectToast },
  square: { id: 'square', label: 'Square', adapt: withOpts(fromSquare), detect: detectSquare },
  clover: { id: 'clover', label: 'Clover', adapt: withOpts(fromClover), detect: detectClover },
  lightspeed: { id: 'lightspeed', label: 'Lightspeed Restaurant', adapt: withOpts(fromLightspeed), detect: detectLightspeed },
  revel: { id: 'revel', label: 'Revel', adapt: withOpts(fromRevel), detect: detectRevel },
  spoton: { id: 'spoton', label: 'SpotOn', adapt: withOpts(fromSpotOn), detect: detectSpotOn },
  simphony: { id: 'simphony', label: 'Oracle MICROS Simphony', adapt: withOpts(fromSimphony), detect: detectSimphony },
  generic: { id: 'generic', label: 'Another POS (CSV export)', adapt: genericAdapt, detect: detectGeneric },
};

/**
 * Which POS this input came from, by shape only.
 * @param {object | { headers: string[] }} input
 * @returns {{ id: string|null, confidence: 'sure'|'likely'|null, why: string }}
 */
export function detectPos(input) {
  if (!isObj(input) || !keys(input).length) return { id: null, confidence: null, why: 'Nothing to read.' };
  let best = { id: null, score: 0 };
  for (const a of Object.values(POS_ADAPTERS)) {
    let s = 0;
    try { s = Number(a.detect(input)) || 0; } catch { s = 0; }
    if (s > best.score) best = { id: a.id, score: s };
  }
  if (best.score >= 0.9) return { id: best.id, confidence: 'sure', why: `The fields match ${POS_ADAPTERS[best.id].label}.` };
  if (best.score >= 0.6) return { id: best.id, confidence: 'likely', why: `The fields look like ${POS_ADAPTERS[best.id].label}. Check before using it.` };
  return { id: null, confidence: null, why: 'These fields do not match any POS we read.' };
}

/**
 * Run one adapter, then check the day. Never throws.
 * `allowed` is figuresAllowed(day), plus `wages: false` and a sentence when
 * the POS gave no pay (canonical figuresAllowed() does not know that gap yet).
 * @returns {{ ok: boolean, day: object|null, errors: string[], gaps: string[], allowed: ReturnType<typeof figuresAllowed> & { wages?: boolean } }}
 */
export function adaptDay(id, input, opts = {}) {
  const none = { covers: false, overtime: false, say: [] };
  const a = Object.prototype.hasOwnProperty.call(POS_ADAPTERS, id) ? POS_ADAPTERS[id] : null;
  if (!a) return { ok: false, day: null, errors: [`No adapter for '${String(id).slice(0, 30)}'.`], gaps: [], allowed: none };
  let day;
  try {
    day = a.adapt(input, isObj(opts) ? opts : {});
  } catch (e) {
    return { ok: false, day: null, errors: [String(e?.message || e).slice(0, 500)], gaps: [], allowed: none };
  }
  let v;
  try { v = validateDay(day); } catch (e) { v = { ok: false, errors: [String(e?.message || e)] }; }
  if (!v.ok) return { ok: false, day: null, errors: v.errors, gaps: Array.isArray(day?.gaps) ? day.gaps : [], allowed: none };
  const allowed = { ...figuresAllowed(day) };
  if (day.gaps.includes('wages')) {
    allowed.wages = false;
    allowed.say = [...allowed.say, 'This POS gave no pay rate, so labor cost cannot be read from this day.'];
  }
  return { ok: true, day, errors: [], gaps: [...day.gaps], allowed };
}
