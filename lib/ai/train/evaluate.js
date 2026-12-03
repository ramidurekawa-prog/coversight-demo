/**
 * Score a candidate on restaurants it never saw (docs/NETWORK_LAYER.md 6.2).
 *
 * The candidate is fitted on the training groups only and scored on the
 * held-out groups; the model returned is exactly the one scored (no refit on
 * all the data afterwards, which would hand out a model nobody measured).
 *
 * Every comparison is made on the same restaurants. A model may not cover
 * every held-out restaurant (a prior has no cell for a format it never saw in
 * training, a ranker has no rows for a restaurant with none). Leaving the hard
 * ones out of one side only would let a model win by skipping them, so:
 *  - the candidate and the baseline are both scored on the held-out
 *    restaurants the candidate covers (`covered`);
 *  - the model in use and the baseline are both scored on the held-out
 *    restaurants the model in use covers (for rollback);
 *  - the candidate and the model in use are compared head to head on the
 *    restaurants both cover (`head`).
 * A restaurant is covered when the trainer scores it alone with n > 0.
 *
 * Pure: no I/O, no clock, no Math.random.
 */
import { countUnits, splitByGroup } from './dataset.js';

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const meets = (c, min) => c.restaurants >= (min?.restaurants ?? 0) && c.groups >= (min?.groups ?? 0);
const NONE = Object.freeze({ value: null, n: 0 });

/** The split, with any restaurant that somehow sits on both sides kept out of training. */
function sides(units, opts) {
  const { train, test } = splitByGroup(units, opts);
  const held = new Set(test.map((u) => u.unit));
  return { train: train.filter((u) => !held.has(u.unit)), test };
}

/** The units this model can score at all (scored alone, n > 0). */
export function coveredBy(trainer, model, units) {
  if (model == null) return [];
  return (Array.isArray(units) ? units : []).filter((u) => {
    try {
      return (trainer.score(model, [u])?.n ?? 0) > 0;
    } catch {
      return false;
    }
  });
}

function scoreOn(trainer, model, units) {
  if (!units.length) return { ...NONE };
  try {
    const s = trainer.score(model, units);
    return { value: num(s?.value), n: s?.n ?? 0 };
  } catch {
    return { ...NONE };
  }
}

function baselineOn(trainer, train, units) {
  if (!units.length) return { name: '', value: null, n: 0 };
  try {
    const b = trainer.baseline(train, units);
    return { name: String(b?.name ?? ''), value: num(b?.value), n: b?.n ?? 0 };
  } catch {
    return { name: '', value: null, n: 0 };
  }
}

/**
 * Group by group: at how many held-out groups does the candidate score better
 * than the baseline, and at how many worse? A pooled score can be carried by
 * one group, or by luck; promote.js asks that the win holds across groups (a
 * sign test) before a model is used. Groups are the unit, not restaurants:
 * sister restaurants move together, so counting each one would overstate the
 * evidence. A group either side cannot score counts for neither.
 * @returns {{ won: number, lost: number, tied: number }}
 */
export function winsOn(trainer, model, train, units) {
  const out = { won: 0, lost: 0, tied: 0 };
  const lower = trainer.better === 'lower';
  const byGroup = new Map();
  for (const u of units) byGroup.set(u.group, [...(byGroup.get(u.group) || []), u]);
  for (const g of [...byGroup.keys()].sort()) {
    const us = byGroup.get(g);
    const c = scoreOn(trainer, model, us).value;
    const b = baselineOn(trainer, train, us).value;
    if (c == null || b == null) continue;
    if (c === b) out.tied += 1;
    else if (lower ? c < b : c > b) out.won += 1;
    else out.lost += 1;
  }
  return out;
}

/**
 * Fit on the training groups, score on the held-out groups the candidate covers.
 * The baseline is scored on exactly those same restaurants.
 * @param {any} trainer a Trainer (section 6.1)
 * @param {any[]} units from buildDataset()
 * @param {{ share?: number, salt?: string }} [opts]
 */
export function evaluateCandidate(trainer, units, opts = {}) {
  const { train, test } = sides(units, opts);
  const trainedOn = countUnits(train);
  const heldOut = countUnits(test);
  const off = (why) => ({ trainedOn, heldOut, covered: countUnits([]), candidate: { ...NONE }, baseline: { name: '', value: null, n: 0 }, model: null, enough: false, why });
  if (!meets(trainedOn, trainer.min)) return off(`Training needs ${trainer.min?.restaurants ?? 0} restaurants from ${trainer.min?.groups ?? 0} groups. It has ${trainedOn.restaurants} from ${trainedOn.groups}.`);
  if (!test.length) return off('No restaurants were held out to check it on.');
  let model = null;
  try {
    model = trainer.fit(train);
  } catch {
    model = null;
  }
  if (model == null) return off('The model could not be fitted.');
  const on = coveredBy(trainer, model, test);
  const wins = winsOn(trainer, model, train, on);
  return { trainedOn, heldOut, covered: countUnits(on), candidate: scoreOn(trainer, model, on), baseline: baselineOn(trainer, train, on), wins, model, enough: true };
}

/**
 * The model in use on the held-out restaurants it covers, with the baseline on
 * those same restaurants, and (given the candidate) both models head to head
 * on the restaurants both cover.
 * @param {any} trainer
 * @param {any} current the model in use, or null
 * @param {any[]} units from buildDataset()
 * @param {{ share?: number, salt?: string, candidate?: any }} [opts]
 * @returns {{ value: number|null, n: number, covered: { restaurants: number, groups: number, rows: number },
 *   baseline: { name: string, value: number|null, n: number },
 *   head?: { candidate: { value: number|null, n: number }, current: { value: number|null, n: number }, covered: { restaurants: number, groups: number, rows: number } } } | null}
 */
export function evaluateCurrent(trainer, current, units, opts = {}) {
  if (current == null) return null;
  const { candidate, ...split } = opts;
  const { train, test } = sides(units, split);
  const on = coveredBy(trainer, current, test);
  const out = { ...scoreOn(trainer, current, on), covered: countUnits(on), baseline: baselineOn(trainer, train, on) };
  if (candidate == null) return out;
  const cand = new Set(coveredBy(trainer, candidate, test).map((u) => u.unit));
  const both = on.filter((u) => cand.has(u.unit));
  return { ...out, head: { candidate: scoreOn(trainer, candidate, both), current: scoreOn(trainer, current, both), covered: countUnits(both) } };
}
