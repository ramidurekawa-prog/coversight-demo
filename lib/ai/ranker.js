/**
 * The learned ranking: Coversight's own small model for the order suggestions
 * are shown in. It is trained only on this product's own records (calls a
 * person approved or set aside, and how the tested ones ended), and it is used
 * ONLY when it orders calls it has never seen better than the simple rules do.
 *
 * The pattern is the one Covercast uses to pick a forecast model
 * (lib/data/forecast/select.js): fit on the earlier part of the record, check
 * on the later part, which played no part in the fit, and fall back to the
 * rules unless the challenger wins by a clear margin. On a short record a
 * margin alone is won by luck too often, so the challenger must also land
 * clearly above a coin flip (CHANCE_Z) on the calls it had not seen.
 *
 *  - an example is one answered call: its area, the kind of move, how far the
 *    room trusted that kind at the time, how such tests ended at similar
 *    restaurants (when there are enough to say), the estimate as a share of
 *    weekly sales, the claim behind it, and the label (1 = approved and, when
 *    tested, held; 0 = set aside, ignored or reversed)
 *  - the model is a logistic regression fitted by plain gradient descent, so
 *    every weight can be read; the inputs' means and spreads are stored in the
 *    model, so the same model always gives the same score
 *  - the baseline it must beat is the rules' own order (lib/ai/learn.js
 *    `rankMoves`: trusted kinds first, kinds the room keeps passing on last)
 *
 * It only ever reorders suggestions. Anything urgent (an open loop, something
 * noticed, today's decisions) stays exactly where it was, and it never starts,
 * approves or changes anything.
 *
 * Pure and deterministic: no randomness, no dates read from the clock. The
 * same examples always give the same model, the same report and the same order.
 */
import { CONSULTANTS } from './casebook.js';

export const RANKER_VERSION = 'ranker-1';
/** Answered calls needed to fit on, and to check on, before the learned ranking can be considered at all. */
export const TRAIN_MIN = 40;
export const HOLDOUT_MIN = 15;
/** How much better (AUC) the learned ranking must be than the rules on unseen calls to replace them. */
export const MARGIN = 0.05;
/**
 * How far above a coin flip (in standard errors of the AUC on labels with no pattern) the learned
 * ranking must land on the unseen calls. On a short record two orderings differ by MARGIN by luck
 * alone about one time in four; this keeps luck from switching the model on.
 */
export const CHANCE_Z = 1.64;
/** The share of the record, oldest first, the model is fitted on. The rest is the check. */
export const TRAIN_SHARE = 0.7;

/** The areas a call can be in: one per consultant, and 'other' for everything else. */
export const RANKER_TOPICS = [...CONSULTANTS.map((k) => k.topic), 'other'];
/** The kinds of move, the same words `moveKind()` in lib/ai/record.js gives. */
export const RANKER_KINDS = ['add', 'cut', 'move', 'par', 'price', 'policy', 'other'];
/** Claim strength as an ordered number: nothing behind it, estimated, modeled, causal, bookable or observed. */
const CLAIM = { none: 0, sim: 0.25, simulated: 0.25, est: 0.25, estimated: 0.25, mod: 0.5, modelled: 0.5, modeled: 0.5, causal: 0.75, book: 1, bookable: 1, obs: 1, observed: 1 };
/** An estimate above this share of weekly sales is clipped: one outsized call must not steer the fit. */
const EST_CLIP = 0.1;
const FIT = { iterations: 400, rate: 0.5, l2: 0.05 };

const unit = (x, fallback) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : fallback);
const sigmoid = (z) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));
const pct = (x) => `${Math.round(x * 100)}%`;

/** The names of the columns `featurize()` returns, in order. */
export const FEATURES = [...RANKER_TOPICS.map((t) => `topic:${t}`), ...RANKER_KINDS.map((k) => `kind:${k}`), 'trust', 'netHeld', 'netHeld:missing', 'est', 'est:missing', 'claim', 'bias'];

/**
 * One example as a fixed-length row of numbers.
 * @param {{ topic?: string, kind?: string, trust?: number, netHeld?: number|null, est?: number|null, claim?: string }} example
 * @returns {number[]} FEATURES.length numbers
 */
export function featurize(example) {
  const e = example || {};
  const topic = RANKER_TOPICS.includes(e.topic) ? e.topic : 'other';
  const kind = RANKER_KINDS.includes(e.kind) ? e.kind : 'other';
  const net = Number.isFinite(e.netHeld);
  const est = Number.isFinite(e.est);
  return [
    ...RANKER_TOPICS.map((t) => (t === topic ? 1 : 0)),
    ...RANKER_KINDS.map((k) => (k === kind ? 1 : 0)),
    unit(e.trust, 0.5),
    net ? unit(e.netHeld, 0) : 0, net ? 0 : 1,
    est ? Math.min(EST_CLIP, Math.max(-EST_CLIP, e.est)) / EST_CLIP : 0, est ? 0 : 1,
    CLAIM[String(e.claim || 'none').toLowerCase()] ?? 0,
    1,
  ];
}

/** Examples that can be learned from: a 0/1 label and a real time. Oldest first, ties in the order given. */
function answered(examples) {
  return (Array.isArray(examples) ? examples : [])
    .map((e, i) => ({ e, i, t: Date.parse(e?.at) }))
    .filter((x) => (x.e?.label === 0 || x.e?.label === 1) && Number.isFinite(x.t))
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .map((x) => x.e);
}

/**
 * Fit the model: logistic regression by gradient descent with L2, a fixed
 * number of steps from zero weights. Inputs are standardised with the training
 * rows' own mean and spread, which are kept in the model.
 * @param {any[]} examples
 * @returns {{ version: string, weights: number[], mean: number[], sd: number[], n: number }}
 */
export function trainRanker(examples) {
  const rows = (Array.isArray(examples) ? examples : []).filter((e) => e?.label === 0 || e?.label === 1);
  const n = rows.length;
  const F = FEATURES.length;
  const X = rows.map(featurize);
  const y = rows.map((e) => e.label);
  const mean = new Array(F).fill(0);
  const sd = new Array(F).fill(1);
  // A column that never varies (the bias, an area this room has never had a call in) is left as it is.
  for (let f = 0; f < F - 1 && n; f++) {
    const m = X.reduce((s, x) => s + x[f], 0) / n;
    const v = X.reduce((s, x) => s + (x[f] - m) ** 2, 0) / n;
    if (v > 1e-12) { mean[f] = m; sd[f] = Math.sqrt(v); }
  }
  const Z = X.map((x) => x.map((v, f) => (v - mean[f]) / sd[f]));
  const w = new Array(F).fill(0);
  for (let it = 0; it < FIT.iterations && n; it++) {
    const g = new Array(F).fill(0);
    for (let r = 0; r < n; r++) {
      let z = 0;
      for (let f = 0; f < F; f++) z += w[f] * Z[r][f];
      const err = sigmoid(z) - y[r];
      for (let f = 0; f < F; f++) g[f] += err * Z[r][f];
    }
    for (let f = 0; f < F; f++) w[f] -= FIT.rate * (g[f] / n + (f === F - 1 ? 0 : FIT.l2 * w[f]));
  }
  return { version: RANKER_VERSION, weights: w, mean, sd, n };
}

/** The model's probability that a call like this one is approved and holds. 0.5 when there is no usable model. */
export function scoreWith(model, example) {
  if (!model || model.version !== RANKER_VERSION || !Array.isArray(model.weights) || model.weights.length !== FEATURES.length) return 0.5;
  const x = featurize(example);
  let z = 0;
  for (let f = 0; f < x.length; f++) z += model.weights[f] * ((x[f] - (model.mean?.[f] ?? 0)) / (model.sd?.[f] || 1));
  return sigmoid(z);
}

/**
 * The baseline: the rules' order as a score. The rules (`rankMoves`) put kinds
 * the room has proven or acts on first and kinds it keeps passing on last,
 * which is the room's trust in that kind and nothing else.
 */
export function ruleScore(example) {
  return unit(example?.trust, 0.5);
}

/**
 * How often a score puts a 1 above a 0 (ties count half). Null when the labels are all the same.
 * @param {number[]} scores @param {number[]} labels
 */
export function auc(scores, labels) {
  const rows = scores.map((s, i) => ({ s, y: labels[i] })).filter((r) => Number.isFinite(r.s) && (r.y === 0 || r.y === 1)).sort((a, b) => a.s - b.s);
  const pos = rows.filter((r) => r.y === 1).length;
  const neg = rows.length - pos;
  if (!pos || !neg) return null;
  let rankSum = 0;
  for (let i = 0; i < rows.length;) {
    let j = i;
    while (j < rows.length && rows[j].s === rows[i].s) j++;
    const rank = (i + 1 + j) / 2; // the average rank of a tied run
    for (let k = i; k < j; k++) if (rows[k].y === 1) rankSum += rank;
    i = j;
  }
  return (rankSum - (pos * (pos + 1)) / 2) / (pos * neg);
}

/** Fit on the earlier 70%, score the later 30% with the model and with the rules. Shared by the report and the pick. */
function trial(examples) {
  const rows = answered(examples);
  const n = rows.length;
  const need = TRAIN_MIN + HOLDOUT_MIN;
  const base = { n, need, train: 0, holdout: 0, modelAuc: null, ruleAuc: null, floor: null, use: false };
  if (n < need) return { model: null, report: { ...base, reason: `Not enough answered calls yet: ${n} of ${need}.` } };
  const cut = Math.floor(n * TRAIN_SHARE);
  const fit = rows.slice(0, cut);
  const held = rows.slice(cut);
  const labels = held.map((e) => e.label);
  const sizes = { train: fit.length, holdout: held.length };
  if (!labels.includes(0) || !labels.includes(1)) {
    return { model: null, report: { ...base, ...sizes, reason: `The last ${held.length} calls all ended the same way, so there is nothing to compare yet. The rules stay.` } };
  }
  const model = trainRanker(fit);
  const modelAuc = auc(held.map((e) => scoreWith(model, e)), labels);
  const ruleAuc = auc(held.map(ruleScore), labels);
  // Better than the rules by the margin, and clearly better than a coin: beating rules that had a bad run is not enough.
  const pos = labels.filter((y) => y === 1).length;
  const floor = 0.5 + CHANCE_Z * Math.sqrt((held.length + 1) / (12 * pos * (held.length - pos)));
  const use = modelAuc >= ruleAuc + MARGIN && modelAuc >= floor;
  return {
    model: use ? model : null,
    report: {
      ...base, ...sizes, modelAuc, ruleAuc, floor, use,
      reason: use ? `The learned ranking beat the rules on ${held.length} calls it had not seen.` : `The learned ranking did no better than the rules on the last ${held.length} calls, so the rules stay.`,
    },
  };
}

/**
 * The honest check: does the learned ranking order unseen calls better than the rules?
 * @param {any[]} examples
 * @returns {{ n: number, need: number, train: number, holdout: number, modelAuc: number|null, ruleAuc: number|null, floor: number|null, use: boolean, reason: string }}
 */
export function evaluateRanker(examples) {
  return trial(examples).report;
}

/**
 * The ranking to use. The model is the very one that was checked (fitted on
 * the earlier calls only), so what is in use is what was proven, and it is
 * null whenever the rules stay.
 * @param {any[]} examples
 * @returns {{ use: boolean, model: ReturnType<typeof trainRanker>|null, report: ReturnType<typeof evaluateRanker> }}
 */
export function pickRanker(examples) {
  const { model, report } = trial(examples);
  return { use: report.use, model, report };
}

/** The same guard as `rankMoves`: an open loop, something noticed and today's decisions are never reordered. */
const urgent = (m) => Boolean(m?.loop) || m?.source === 'noticed' || m?.source === 'today';

/**
 * Order suggestions by the learned ranking, when it has earned its place.
 * Urgent moves keep their exact positions; the rest are sorted, best score
 * first, into the places the rest held, and tagged `learnedRank: true`. A move
 * `toExample` cannot describe stays put too. When the pick is not in use the
 * moves come back untouched.
 * @param {any[]} moves @param {(m: any) => any} toExample a move → an example (no label needed), or null
 * @param {{ use: boolean, model: any }} pick from `pickRanker()`
 */
export function learnedRank(moves, toExample, pick) {
  if (!Array.isArray(moves) || !pick?.use || !pick.model || typeof toExample !== 'function') return moves;
  const open = [];
  moves.forEach((m, i) => {
    if (urgent(m)) return;
    const ex = toExample(m);
    if (ex) open.push({ m, i, s: scoreWith(pick.model, ex) });
  });
  if (!open.length) return moves;
  const slots = open.map((x) => x.i);
  const sorted = [...open].sort((a, b) => b.s - a.s || a.i - b.i);
  const out = [...moves];
  sorted.forEach((x, k) => { out[slots[k]] = { ...x.m, learnedRank: true }; });
  return out;
}

/**
 * Which ranking is in use and why, as a record Sous can answer from. It only
 * ever compares the learned ranking with the simple rules, on the room's own
 * answered calls: never with a person or a consultant.
 * @param {ReturnType<typeof evaluateRanker>} report
 */
export function rankerFact(report) {
  const r = report || { n: 0, need: TRAIN_MIN + HOLDOUT_MIN, holdout: 0, modelAuc: null, ruleAuc: null, use: false, reason: `Not enough answered calls yet: 0 of ${TRAIN_MIN + HOLDOUT_MIN}.` };
  const scored = Number.isFinite(r.modelAuc) && Number.isFinite(r.ruleAuc);
  const detail = scored ? ` On those ${r.holdout} calls it put a call that was approved above one that was not ${pct(r.modelAuc)} of the time. The simple rules did ${pct(r.ruleAuc)}.` : '';
  if (r.use) {
    return {
      id: 'learn:ranking', topic: 'track', label: 'Learned ranking', go: 'consultants',
      text: `The order of my suggestions comes from the learned ranking, which is built only from your own ${r.n} answered calls. ${r.reason}${detail} Anything urgent stays first, and it goes back to the simple rules if it stops doing better.`,
      say: `I order suggestions by what your answers have taught me. It did better than my simple rules on ${r.holdout} calls it had not seen.`,
      todo: 'Nothing to do. I check it again as you answer more.',
    };
  }
  return {
    id: 'learn:ranking', topic: 'track', label: 'Learned ranking', go: 'consultants',
    text: `The order of my suggestions comes from the simple rules: kinds of change proven here first, kinds you keep setting aside last. ${r.reason}${detail} The learned ranking takes over only when it does clearly better than the rules on calls it has not seen.`,
    say: r.n < r.need ? `I am ordering suggestions by simple rules. I have ${r.n} of the ${r.need} answered calls I need to learn a better order.` : 'I am ordering suggestions by simple rules. What I learned from your answers did no better yet.',
    todo: 'Keep approving or setting aside what I suggest. Each answer teaches me.',
  };
}
