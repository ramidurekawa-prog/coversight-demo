/**
 * The network ranking (docs/NETWORK_LAYER.md 4.2): the same small model as
 * the room's own learned ranking (lib/ai/ranker.js), trained on what many
 * restaurants did with the calls they were offered, from pooled decision
 * records (lib/ai/record.js `shareable()` form) only.
 *
 * Label: 1 when the call went to a test (`done === 'tested'`), 0 when it was
 * set aside. What happened after the decision (`ending`, `measured`,
 * `heldWeeks`, `exec`, `design`) is never a feature: it was not known when the
 * call was made. Nor is `est`: in the pooled form (lib/ai/record.js
 * decisionRecords) only a call that went to a test carries an estimate, and a
 * set-aside one always has `est: null`, so the estimate, or its absence, would
 * give the label away.
 *
 * It earns its place twice:
 *  - across the pool, leave one restaurant out: each restaurant's records are
 *    scored by a model fitted without any record of that restaurant's group,
 *    against the lever-and-kind rates fitted on the same rows;
 *  - per room, on rooms the model never saw: it must order the room's own
 *    answered calls better than the simple rules (and than the room's own
 *    learned ranking, once that is in play) by a margin, and clearly better
 *    than a coin flip.
 *
 * It only reorders suggestions; anything urgent keeps its place. It never
 * compares itself with a person or a consultant.
 *
 * Pure and deterministic: no clock, no randomness, no I/O.
 */
import { CONSULTANTS, leverOf } from './casebook.js';
import { CHANCE_Z, MARGIN, RANKER_KINDS, RANKER_TOPICS, TRAIN_SHARE, auc, ruleScore } from './ranker.js';
import { FORMATS, PRIVATE_LEVERS, SIZE_BANDS, bandIndex } from './record.js';

/**
 * The contract's version (docs/NETWORK_LAYER.md 4.2). `est` and `est:missing` left the features (they gave the
 * label away in pooled records), so a model fitted before has the wrong length and is refused by scoreNetwork()
 * and shareable().
 */
export const NET_RANKER_VERSION = 'net-ranker-1';
const FORMAT_IDS = Object.keys(FORMATS);
export const NET_FEATURES = [
  ...RANKER_TOPICS.map((t) => `topic:${t}`), ...RANKER_KINDS.map((k) => `kind:${k}`),
  ...FORMAT_IDS.map((f) => `format:${f}`), 'size', 'size:missing', 'bias',
];
/** Before any fit: restaurants, groups and records in the pool. */
export const NET_MIN = { restaurants: 20, groups: 5, rows: 200 };
/** Same as ranker.js. */
export const NET_FIT = { iterations: 400, rate: 0.5, l2: 0.05 };
/** Answered calls a room needs before the network ranking is checked on it, and where the room's own ranking comes into play. */
export const ROOM_MIN = 15;
export const ROOM_RANKER_FROM = 55;
/** Default for K_ANON (lib/ai/patterns.js), a parameter here; the wiring test checks they match. */
export const DEFAULT_K_ANON = { restaurants: 5, groups: 3 };
const SIZE_IDS = SIZE_BANDS.map((b) => b.id);
const TOPIC_OF = Object.fromEntries(CONSULTANTS.map((c) => [c.lever, c.topic]));

const sigmoid = (z) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const pct = (x) => `${Math.round(x * 100)}%`;

/**
 * A room's own example (moveExample() row) plus its situation, as the network sees it.
 * @param {{ topic?: string, kind?: string }} example @param {{ format?: string, size?: string|null }} situation
 */
export function toNetworkExample(example, situation) {
  const e = example || {};
  return {
    topic: RANKER_TOPICS.includes(e.topic) ? e.topic : 'other',
    kind: RANKER_KINDS.includes(e.kind) ? e.kind : 'other',
    format: FORMATS[situation?.format] ? situation.format : null,
    size: SIZE_IDS.includes(situation?.size) ? situation.size : null,
  };
}

/**
 * A pooled record as a labeled example, or null. Null (rejected, never
 * trimmed) when the call is still open, on a price-setting lever, on a lever
 * no consultant has, or holds a value outside its closed vocabulary or range
 * (a free-text kind, an unknown format, a dollar where a share belongs).
 */
export function recordExample(record) {
  const r = record;
  if (!r || typeof r !== 'object') return null;
  const label = r.done === 'tested' ? 1 : r.done === 'set_aside' ? 0 : null;
  if (label == null) return null;
  const lever = leverOf(r.lever);
  if (!lever || lever !== r.lever || PRIVATE_LEVERS.includes(lever) || !TOPIC_OF[lever]) return null;
  if (!RANKER_KINDS.includes(r.kind)) return null;
  const s = r.situation;
  if (!s || typeof s !== 'object' || !FORMATS[s.format]) return null;
  if (!(s.size == null || SIZE_IDS.includes(s.size))) return null;
  if (!(r.est == null || (fin(r.est) && Math.abs(r.est) <= 1))) return null;
  // `est` is checked (a dollar where a share belongs rejects the record) but never kept: see the header.
  return { topic: TOPIC_OF[lever], kind: r.kind, format: s.format, size: s.size ?? null, label };
}

/** One example as NET_FEATURES.length numbers. */
export function featurizeNet(ex) {
  const e = ex || {};
  const topic = RANKER_TOPICS.includes(e.topic) ? e.topic : 'other';
  const kind = RANKER_KINDS.includes(e.kind) ? e.kind : 'other';
  const bi = bandIndex(e.size);
  return [
    ...RANKER_TOPICS.map((t) => (t === topic ? 1 : 0)),
    ...RANKER_KINDS.map((k) => (k === kind ? 1 : 0)),
    ...FORMAT_IDS.map((f) => (f === e.format ? 1 : 0)),
    bi >= 0 ? bi / 3 : 0, bi >= 0 ? 0 : 1,
    1,
  ];
}

/**
 * Logistic regression by gradient descent with L2, from zero weights, inputs
 * standardised with the training rows' own mean and spread (kept in the model).
 * @param {any[]} rows NetExamples with label 0|1
 */
export function trainNetworkRanker(rows) {
  const data = (Array.isArray(rows) ? rows : []).filter((e) => e?.label === 0 || e?.label === 1);
  const n = data.length, F = NET_FEATURES.length;
  const X = data.map(featurizeNet), y = data.map((e) => e.label);
  const mean = new Array(F).fill(0), sd = new Array(F).fill(1);
  for (let f = 0; f < F - 1 && n; f++) {
    const m = X.reduce((s, x) => s + x[f], 0) / n;
    const v = X.reduce((s, x) => s + (x[f] - m) ** 2, 0) / n;
    if (v > 1e-12) { mean[f] = m; sd[f] = Math.sqrt(v); }
  }
  const Z = X.map((x) => x.map((v, f) => (v - mean[f]) / sd[f]));
  const w = new Array(F).fill(0);
  for (let it = 0; it < NET_FIT.iterations && n; it++) {
    const g = new Array(F).fill(0);
    for (let r = 0; r < n; r++) {
      let z = 0;
      for (let f = 0; f < F; f++) z += w[f] * Z[r][f];
      const err = sigmoid(z) - y[r];
      for (let f = 0; f < F; f++) g[f] += err * Z[r][f];
    }
    for (let f = 0; f < F; f++) w[f] -= NET_FIT.rate * (g[f] / n + (f === F - 1 ? 0 : NET_FIT.l2 * w[f]));
  }
  return { version: NET_RANKER_VERSION, weights: w, mean, sd, n };
}

/** The model's score for an example; 0.5 when there is no usable model. */
export function scoreNetwork(model, ex) {
  const F = NET_FEATURES.length;
  if (!model || model.version !== NET_RANKER_VERSION || !Array.isArray(model.weights) || model.weights.length !== F
    || !Array.isArray(model.mean) || model.mean.length !== F || !Array.isArray(model.sd) || model.sd.length !== F) return 0.5;
  const x = featurizeNet(ex);
  let z = 0;
  for (let f = 0; f < F; f++) z += model.weights[f] * ((x[f] - model.mean[f]) / (model.sd[f] || 1));
  return sigmoid(z);
}

/**
 * The rules on pooled data: how often calls of this lever (area) and kind went
 * to a test in the training rows, with one added each way (Laplace).
 */
export function leverRateScore(trainRows) {
  const by = new Map();
  for (const e of Array.isArray(trainRows) ? trainRows : []) {
    if (!(e?.label === 0 || e?.label === 1)) continue;
    const k = `${e.topic}:${e.kind}`;
    const c = by.get(k) ?? { t: 0, n: 0 };
    c.t += e.label; c.n += 1;
    by.set(k, c);
  }
  return (ex) => {
    const c = by.get(`${ex?.topic}:${ex?.kind}`) ?? { t: 0, n: 0 };
    return (c.t + 1) / (c.n + 2);
  };
}

/** Clearly above a coin flip on these labels (ranker.js's formula). */
function chanceFloor(labels) {
  const n = labels.length, pos = labels.filter((y) => y === 1).length;
  if (!pos || pos === n) return null;
  return 0.5 + CHANCE_Z * Math.sqrt((n + 1) / (12 * pos * (n - pos)));
}

/** Pool rows as labeled examples tagged with their restaurant and group (kept inside this module). */
function poolRows(pool) {
  const out = [];
  for (const p of Array.isArray(pool) ? pool : []) {
    if (!p || typeof p.group !== 'string' || !p.group || typeof p.location !== 'string' || !p.location) continue;
    for (const r of Array.isArray(p.records) ? p.records : []) {
      const ex = recordExample(r && !r.situation && p.situation ? { ...r, situation: p.situation } : r);
      if (ex) out.push({ ex, group: p.group, location: p.location, simulated: p.simulated === true });
    }
  }
  return out;
}

/**
 * Leave one restaurant out, across the pool. For each restaurant, a model
 * fitted on every record not from its group scores its records (one fit per
 * group, since every restaurant of a group has the same training rows). The
 * lever rates are fitted on the same rows. Used only when the model beats the
 * lever rates by MARGIN and is clearly above a coin flip.
 * @param {any[]} pool PoolRecords[]
 * @param {{ fit?: (rows: any[]) => any }} [opt] the fitter (tests pass a spy)
 */
export function evaluateNetworkRanker(pool, { fit = trainNetworkRanker } = {}) {
  const rows = poolRows(pool);
  const restaurants = new Set(rows.map((r) => r.location)).size, groups = new Set(rows.map((r) => r.group)).size;
  const simulated = rows.some((r) => r.simulated);
  const base = { n: rows.length, restaurants, groups, auc: null, baselineAuc: null, use: false, ...(simulated ? { simulated: true } : {}) };
  if (restaurants < NET_MIN.restaurants || groups < NET_MIN.groups || rows.length < NET_MIN.rows) {
    return { ...base, reason: `Not enough shared calls yet: ${restaurants} of ${NET_MIN.restaurants} restaurants, ${groups} of ${NET_MIN.groups} groups, ${rows.length} of ${NET_MIN.rows} calls.` };
  }
  const scores = [], rules = [], labels = [];
  for (const g of [...new Set(rows.map((r) => r.group))].sort()) {
    const train = rows.filter((r) => r.group !== g).map((r) => r.ex);
    const held = rows.filter((r) => r.group === g);
    const model = fit(train);
    const rate = leverRateScore(train);
    for (const r of held) { scores.push(scoreNetwork(model, r.ex)); rules.push(rate(r.ex)); labels.push(r.ex.label); }
  }
  const a = auc(scores, labels), b = auc(rules, labels), floor = chanceFloor(labels);
  if (a == null || b == null || floor == null) return { ...base, reason: 'Every shared call ended the same way, so there is nothing to compare yet.' };
  const use = a >= b + MARGIN && a >= floor;
  return {
    ...base, auc: a, baselineAuc: b, use,
    reason: use
      ? `On restaurants it had not seen, the network ranking ordered calls better than the lever rates (${pct(a)} against ${pct(b)}).`
      : `On restaurants it had not seen, the network ranking did not clearly beat the lever rates (${pct(a)} against ${pct(b)}), so it is not used.`,
  };
}

/** The room's answered examples, oldest first (the rows ranker.js learns from). */
function answered(examples) {
  return (Array.isArray(examples) ? examples : [])
    .map((e, i) => ({ e, i, t: Date.parse(e?.at) }))
    .filter((x) => (x.e?.label === 0 || x.e?.label === 1) && Number.isFinite(x.t))
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .map((x) => x.e);
}

/**
 * The per-room gate, on a room the model never saw (the pool leaves the
 * viewer's group out). With the room's own ranking in play (55 or more
 * answered calls), the comparison is on the room's newest 30% (the room
 * ranking's own check) against the better of the rules and the room ranking.
 * From 15 to 54 calls, on all of them against the rules. Fewer, or calls that
 * all ended the same way: not used.
 * @param {any[]} roomExamples rankerExamples() rows @param {any} model @param {any} situation situationOf(d)
 * @param {{ roomReport?: { modelAuc?: number|null } }} [opt]
 */
export function pickNetworkRanker(roomExamples, model, situation, { roomReport = null } = {}) {
  const rows = answered(roomExamples);
  const n = rows.length;
  const base = { n, need: ROOM_MIN, holdout: 0, netAuc: null, ruleAuc: null, roomAuc: null, floor: null, use: false, ...(model?.simulated ? { simulated: true } : {}) };
  const off = (reason, extra = {}) => ({ use: false, model: null, report: { ...base, ...extra, reason } });
  if (!model || model.version !== NET_RANKER_VERSION) return off('No network ranking has been trained yet.');
  if (n < ROOM_MIN) return off(`Not enough answered calls here yet: ${n} of ${ROOM_MIN}.`);
  const held = n >= ROOM_RANKER_FROM ? rows.slice(Math.floor(n * TRAIN_SHARE)) : rows;
  const labels = held.map((e) => e.label);
  const floor = chanceFloor(labels);
  if (floor == null) return off(`The last ${held.length} calls all ended the same way, so there is nothing to compare yet.`, { holdout: held.length });
  const netAuc = auc(held.map((e) => scoreNetwork(model, toNetworkExample(e, situation))), labels);
  const ruleAuc = auc(held.map(ruleScore), labels);
  const roomAuc = n >= ROOM_RANKER_FROM && fin(roomReport?.modelAuc) ? roomReport.modelAuc : null;
  const bar = Math.max(ruleAuc, roomAuc ?? ruleAuc) + MARGIN;
  const use = netAuc >= bar && netAuc >= floor;
  const report = {
    ...base, holdout: held.length, netAuc, ruleAuc, roomAuc, floor, use,
    reason: use
      ? `What restaurants like yours chose ordered your last ${held.length} calls better than the simple rules${roomAuc != null ? ' and your own learned ranking' : ''}.`
      : `What restaurants like yours chose did not order your last ${held.length} calls clearly better${roomAuc != null ? ' than your own learned ranking or the simple rules' : ' than the simple rules'}, so it is not used.`,
  };
  return { use, model: use ? model : null, report };
}

/** The same guard as rankMoves and learnedRank: an open loop, something noticed and today's decisions never move. */
const urgent = (m) => Boolean(m?.loop) || m?.source === 'noticed' || m?.source === 'today';

/**
 * Order suggestions by the network ranking when it earned its place, with
 * learnedRank's exact semantics: urgent moves keep their slots, the rest are
 * sorted best first into the slots the rest held, tagged `networkRank: true`.
 * @param {any[]} moves @param {(m: any) => any} toExample a move to a NetExample, or null @param {{ use: boolean, model: any }} pick
 */
export function networkRank(moves, toExample, pick) {
  if (!Array.isArray(moves) || !pick?.use || !pick.model || typeof toExample !== 'function') return moves;
  const open = [];
  moves.forEach((m, i) => {
    if (urgent(m)) return;
    const ex = toExample(m);
    if (ex) open.push({ m, i, s: scoreNetwork(pick.model, ex) });
  });
  if (!open.length) return moves;
  const slots = open.map((x) => x.i);
  const sorted = [...open].sort((a, b) => b.s - a.s || a.i - b.i);
  const out = [...moves];
  sorted.forEach((x, k) => { out[slots[k]] = { ...x.m, networkRank: true }; });
  return out;
}

/**
 * Which order is in use, as a fact. It only ever compares the network ranking
 * with the simple rules and the room's own learned ranking, never with a
 * person or a consultant.
 * @param {any} report pickNetworkRanker().report
 */
export function networkRankerFact(report) {
  const r = report || { n: 0, need: ROOM_MIN, holdout: 0, use: false, reason: 'No network ranking has been trained yet.' };
  const sim = r.simulated ? ' This is Simulated data, not a real result.' : '';
  if (r.use) {
    return {
      id: 'learn:network-ranking', topic: 'track', label: 'Ranking from restaurants like yours', go: 'consultants',
      text: `My suggestions are ordered by what restaurants like yours chose to test. ${r.reason} Anything urgent stays first, and I go back to the simple rules if it stops doing better.${sim}`,
      say: `I order suggestions by what restaurants like yours chose to test. It did better on ${r.holdout} of your calls.`,
      todo: 'Nothing to do. I check it again as you answer more.',
    };
  }
  return {
    id: 'learn:network-ranking', topic: 'track', label: 'Ranking from restaurants like yours', go: 'consultants',
    text: `The network ranking is not used here. ${r.reason}${sim}`,
    say: 'I am not using what restaurants like yours chose to order your suggestions yet.',
    todo: '',
  };
}

/* --------------------------------------------------------------- trainer (section 6.1) */

const MODEL_KEYS = ['version', 'weights', 'mean', 'sd', 'n', 'restaurants', 'groups', 'simulated'];

/**
 * The ranker trainer. `regionOf` (lib/ai/patterns.js) only labels each unit's
 * cohort; the ranker does not use it.
 */
export function rankerTrainer({ kAnon = DEFAULT_K_ANON, regionOf = () => 'unknown' } = {}) {
  const flat = (units) => units.flatMap((u) => u.rows || []);
  const aucOn = (scoreFn, units) => {
    const rows = flat(units).filter((e) => e?.label === 0 || e?.label === 1);
    return { value: auc(rows.map(scoreFn), rows.map((e) => e.label)), n: rows.length, restaurants: units.filter((u) => (u.rows || []).length).length };
  };
  return {
    id: 'ranker', version: NET_RANKER_VERSION, metric: 'auc', better: 'higher',
    min: { restaurants: NET_MIN.restaurants, groups: NET_MIN.groups },
    toUnits(pool) {
      return (pool?.records || []).filter((p) => p && typeof p.location === 'string' && typeof p.group === 'string').map((p) => {
        const rows = (p.records || []).map((r) => recordExample(r && !r.situation && p.situation ? { ...r, situation: p.situation } : r)).filter(Boolean);
        const s = p.situation || {};
        return { unit: p.location, group: p.group, cohort: `${s.format ?? 'full_service'}|${regionOf(s.state ?? null)}|${s.size ?? 'na'}`, rows, ...(p.simulated ? { simulated: true } : {}) };
      }).filter((u) => u.rows.length);
    },
    fit(units) {
      const model = trainNetworkRanker(flat(units));
      const used = units.filter((u) => (u.rows || []).length);
      model.restaurants = new Set(used.map((u) => u.unit)).size;
      model.groups = new Set(used.map((u) => u.group)).size;
      if (used.some((u) => u.simulated)) model.simulated = true;
      return model;
    },
    score(model, units) {
      if (!model || model.version !== NET_RANKER_VERSION) return { value: null, n: 0, restaurants: 0 };
      return aucOn((e) => scoreNetwork(model, e), units);
    },
    baseline(trainUnits, testUnits) {
      const rate = leverRateScore(flat(trainUnits));
      const s = aucOn(rate, testUnits);
      return { name: 'lever rates', value: s.value, n: s.n };
    },
    shareable(model) {
      const F = NET_FEATURES.length;
      if (!model || typeof model !== 'object' || model.version !== NET_RANKER_VERSION) return false;
      if (Object.keys(model).some((k) => !MODEL_KEYS.includes(k))) return false;
      const nums = (a) => Array.isArray(a) && a.length === F && a.every(fin);
      if (!nums(model.weights) || !nums(model.mean) || !nums(model.sd)) return false;
      if (!Number.isInteger(model.n) || !Number.isInteger(model.restaurants) || !Number.isInteger(model.groups)) return false;
      if (model.restaurants < Math.max(3, kAnon.restaurants) || model.groups < Math.max(3, kAnon.groups)) return false;
      if ('simulated' in model && model.simulated !== true) return false;
      return true;
    },
  };
}

export const RANKER_TRAINER = rankerTrainer();
