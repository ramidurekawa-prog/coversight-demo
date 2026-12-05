/**
 * Checking the confidence. Covercast says "8 nights in 10 land inside the
 * range"; this checks that on the room's own scored nights and, when the
 * range has clearly held less often than that, widens it just enough that it
 * would have held. It never narrows: a range that holds more often than it
 * says is reported, not tightened.
 *
 * The same check for the consultants' claims: across tests that gave a
 * clear read, what was measured against what was estimated, per claim
 * strength. This side reports only: it tells the person how to read the
 * estimates. The estimate a brief shows is corrected by its own consultant's
 * record (lib/ai/casebook.js adjustEstimate), never by this check;
 * `toneEstimate()` is what a corrected figure would be, for a caller that
 * shows one and says so.
 *
 * Pure: no clock, nothing random.
 */

export const CAL_TARGET = 0.8;
/** Ranged nights before the range is judged. */
export const CAL_MIN = 30;
/** The most the range is ever widened (each side's log distance from the call × this). */
export const CAL_MAX_WIDEN = 1.5;
/** Latest ranged nights the check reads (the engine's own range window). */
export const CAL_WINDOW = 91;
/** Wilson interval at 90%. */
const Z90 = 1.645;
/** The casebook's rules (lib/ai/casebook.js MIN_RATE_N and AIM_BAND; held equal by tests/forecast-calibration.test.js). Copied, not imported: casebook reads the seed, and the forecast must not. */
export const CLAIM_MIN = 5;
export const CLAIM_BAND = 0.25;
const CLAIM_KINDS = ['Estimated', 'Modelled', 'Causal'];
/** A case's claim as the casebook and moves write it ('est', 'mod', 'cau') or spelled out, as one of CLAIM_KINDS. */
const CLAIM_OF = { est: 'Estimated', estimated: 'Estimated', mod: 'Modelled', modelled: 'Modelled', modeled: 'Modelled', cau: 'Causal', causal: 'Causal' };
export const claimKindOf = (c) => CLAIM_OF[String(c?.claim ?? '').toLowerCase()] ?? 'Estimated';
/** Endings that gave a clear read (casebook ENDING: a result, and not "too small to tell"). */
const CLEAR_READ = new Set(['verified', 'limited', 'directional', 'reversed']);

const r3 = (x) => Math.round(x * 1000) / 1000;

/** Wilson score interval for k of n. */
function wilson(k, n, z = Z90) {
  if (!n) return { lo: null, hi: null };
  const p = k / n, z2 = z * z;
  const c = (p + z2 / (2 * n)) / (1 + z2 / n);
  const h = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return { lo: r3(Math.max(0, c - h)), hi: r3(Math.min(1, c + h)) };
}

/** The whole-day nights that had a range, latest CAL_WINDOW. */
const rangedNights = (nights) => (nights || []).filter((x) => x.service === 'day' && x.inside != null && x.low > 0 && x.high > 0 && x.call > 0)
  .sort((a, b) => (a.iso < b.iso ? -1 : 1)).slice(-CAL_WINDOW);

/**
 * How often the range held. 'too_narrow' only when even the top of the 90%
 * interval is under CAL_TARGET; 'too_wide' only when its bottom is over it.
 * @param {{ service: string, inside: boolean|null, low: number|null, high: number|null, call: number, actual: number }[]} nights
 */
export function rangeCalibration(nights) {
  const ns = rangedNights(nights);
  const inside = ns.filter((x) => x.inside).length;
  const n = ns.length;
  const { lo, hi } = wilson(inside, n);
  const state = n < CAL_MIN ? 'collecting' : hi < CAL_TARGET ? 'too_narrow' : lo > CAL_TARGET ? 'too_wide' : 'ok';
  return { n, inside, rate: n ? r3(inside / n) : null, lo, hi, state, target: CAL_TARGET };
}

/**
 * How much to widen the range: 1 unless it is too narrow; then the smallest
 * s in [1, CAL_MAX_WIDEN] (steps of 0.05) that would have put CAL_TARGET of
 * the same nights inside (low = call × (low ÷ call)^s, high likewise). Never under 1.
 * @param {any[]} nights @param {ReturnType<typeof rangeCalibration>} cal
 */
export function widenFor(nights, cal) {
  if (cal?.state !== 'too_narrow') return 1;
  const ns = rangedNights(nights);
  if (!ns.length) return 1;
  for (let i = 0; i <= Math.round((CAL_MAX_WIDEN - 1) / 0.05); i++) {
    const s = Math.round((1 + i * 0.05) * 100) / 100;
    const k = ns.filter((x) => {
      const lo = x.call * (x.low / x.call) ** s, hi = x.call * (x.high / x.call) ** s;
      return x.actual >= lo && x.actual <= hi;
    }).length;
    if (k / ns.length >= CAL_TARGET) return s;
  }
  return CAL_MAX_WIDEN;
}

/**
 * Per claim strength: clear reads, measured ÷ estimated (sums), and how many
 * landed within CLAIM_BAND of the estimate. A case's strength is its `claim`
 * (the codes 'est', 'mod', 'cau' or the names), else Estimated.
 * @param {{ outcome: string, est: number|null, point: number|null, claim?: string }[]} cases
 */
export function claimCalibration(cases) {
  const out = {};
  for (const kind of CLAIM_KINDS) {
    const aimed = (cases || []).filter((c) => c && claimKindOf(c) === kind)
      .filter((c) => CLEAR_READ.has(c.outcome) && c.est > 0 && Number.isFinite(c.point));
    const est = aimed.reduce((s, c) => s + c.est, 0), pt = aimed.reduce((s, c) => s + c.point, 0);
    out[kind] = {
      n: aimed.length,
      ratio: aimed.length && est > 0 ? r3(pt / est) : null,
      onTarget: aimed.filter((c) => Math.abs(c.point - c.est) <= CLAIM_BAND * c.est).length,
    };
  }
  return out;
}

/** 'collecting' below CLAIM_MIN reads; 'runs_high' when measured came under (1 − CLAIM_BAND) of estimates; 'runs_low' over (1 + CLAIM_BAND); else 'as_said'. */
export function toneFor(cal) {
  if (!cal || cal.n < CLAIM_MIN || !Number.isFinite(cal.ratio)) return 'collecting';
  if (cal.ratio < 1 - CLAIM_BAND) return 'runs_high';
  if (cal.ratio > 1 + CLAIM_BAND) return 'runs_low';
  return 'as_said';
}

/**
 * An estimate of one claim strength read against that strength's record:
 * scaled by the measured ratio only when it runs high or low, and still an
 * estimate. Null when it says as it should, or there is too little to go on.
 */
export function toneEstimate(value, claimCal, claim = 'Estimated') {
  const cal = claimCal?.[claim];
  const tone = toneFor(cal);
  if (!(value > 0) || (tone !== 'runs_high' && tone !== 'runs_low')) return null;
  return { value: value * cal.ratio, ratio: cal.ratio, n: cal.n, tone, claim: 'Estimated' };
}

const pct = (x) => `${Math.round(x * 100)}%`;

/**
 * Both checks as one Sous fact. Null while both are collecting (or fine) and nothing is off.
 * @param {ReturnType<typeof rangeCalibration>} rangeCal
 * @param {ReturnType<typeof claimCalibration> | null} claimCal
 * @param {number} [widen]
 * @param {{ claim?: 'Simulated'|'Observed' }} [opt]  the range nights' claim: Simulated for the backtest's re-run calls (the default)
 */
export function calibrationFact(rangeCal, claimCal, widen = 1, { claim = 'Simulated' } = {}) {
  let ranged = false;
  const says = [], texts = [];
  let todo = null;
  if (rangeCal && rangeCal.state !== 'collecting') {
    const held = `Covercast's range held on ${rangeCal.inside} of ${rangeCal.n} nights.`;
    ranged = rangeCal.state !== 'ok';
    if (rangeCal.state === 'too_narrow') {
      says.push(`${held} ${widen > 1 ? 'I widened it until it holds 8 in 10.' : 'It should hold 8 in 10.'}`);
      texts.push(`${held} It aims to hold 8 in 10 nights; ${widen > 1 ? `each side is now ${widen} times as wide from the call.` : 'it is already as wide as I let it go.'}`);
      todo = 'Staff to the top of the range on nights that matter.';
    } else if (rangeCal.state === 'too_wide') {
      says.push(`${held} That is more than 8 in 10, so it is on the careful side.`);
      texts.push(`${held} It aims to hold 8 in 10 nights. I do not narrow it on my own.`);
    } else texts.push(`${held} It aims to hold 8 in 10 nights, and it does.`);
  }
  const off = Object.entries(claimCal || {}).filter(([, c]) => ['runs_high', 'runs_low'].includes(toneFor(c)));
  for (const [kind, c] of off) {
    const high = toneFor(c) === 'runs_high';
    // Describe only: nothing here changes a figure on a move (see the note at the top).
    says.push(`My ${kind} figures have run ${high ? 'high' : 'low'}: tests measured ${pct(c.ratio)} of what I said. Expect results ${high ? 'below' : 'above'} my ${kind} figures for now.`);
    texts.push(`${kind}: across ${c.n} tests with a clear read, what was measured came to ${pct(c.ratio)} of the estimate; ${c.onTarget} of ${c.n} landed within ${pct(CLAIM_BAND)}.`);
    todo ??= 'Nothing to do. Read my estimates with this in mind until more tests close.';
  }
  if (!says.length) return null;
  const say = says.join(' ');
  return {
    id: 'forecast:calibration', topic: 'forecast', label: 'How sure Covercast should be', go: 'service',
    text: `${say} ${texts.join(' ')}`, say, todo: todo ?? 'Nothing to do.',
    // The tests' reads are Observed; the range is checked on the backtest's nights unless they were logged.
    claim: ranged && claim !== 'Observed' ? 'Simulated' : 'Observed',
  };
}
