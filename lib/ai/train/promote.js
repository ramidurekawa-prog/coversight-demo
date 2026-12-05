/**
 * Promote or keep: the one place a pooled model earns use
 * (docs/NETWORK_LAYER.md section 6.2).
 *
 * A candidate replaces what is in use only when all of these hold, checked in
 * this order, and the first one that fails is the reason it was kept:
 *  1. the pool meets the network floor (NETWORK) and the trainer's minimum;
 *  2. it was checked on at least PROMOTE_MIN held-out restaurants and groups
 *     (the ones it covers, not just the ones held out);
 *  3. it beats the plain baseline by PROMOTE_MARGIN on those same restaurants
 *     (or the metric's coin-flip value, when that is stronger; see beats()),
 *     and wins at enough of the held-out groups one by one that luck is ruled
 *     out (CHANCE_ALPHA; in practice five or more groups, all or nearly all won);
 *  4. when a model is in use, it beats that model by PROMOTE_MARGIN head to
 *     head, on the held-out restaurants both cover (at least PROMOTE_MIN);
 *  5. its trainer says it is shareable (aggregates only, no ids).
 * A model in use that no longer beats the baseline on fresh held-out
 * restaurants is rolled back to the one before it, or to the rules.
 *
 * Synthetic rows never replace a model trained on real restaurants, and a
 * real pool never builds on a registry that holds synthetic records.
 *
 * Pure: no I/O, no clock (`now` is a parameter), no Math.random.
 */
import { NETWORK } from '../casebook.js';
import { buildDataset, splitByGroup } from './dataset.js';
import { evaluateCandidate, evaluateCurrent } from './evaluate.js';
import { freezeGolden, goldenHead, goldenOf, regression } from './golden.js';
import { evidenceKind, honestyGate, promotable } from './honesty.js';
import { REGISTRY_VERSION, addRecord, currentModel, emptyRegistry, nextVersion, previousVersion } from './registry.js';
import { endShadow, scoreShadow, shadowOf, shadowVerdict, startShadow } from './shadow.js';

export { promotable, honestyGate };

export const PROMOTE_MARGIN = 0.05;
/** Held-out restaurants and groups a candidate is checked on before it can be promoted. */
export const PROMOTE_MIN = { restaurants: 10, groups: 3 };
/** Share of groups held out (whole groups, by hash). */
export const HOLDOUT_SHARE = 0.3;

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const round = (x) => (fin(x) ? Math.round(x * 1e4) / 1e4 : null);

/**
 * Does `a` beat `b` by `margin` (relative) in the trainer's direction?
 * A trainer whose metric has a coin-flip value (`chance`, 0.5 for AUC) is
 * measured against whichever is stronger, `b` or that value: a baseline worse
 * than a coin must not make the bar easy, because a score below chance is no
 * stronger a reference than chance itself.
 */
export function beats(trainer, a, b, margin = PROMOTE_MARGIN) {
  if (!fin(a) || !fin(b)) return false;
  const lower = trainer?.better === 'lower';
  const c = trainer?.chance;
  const ref = fin(c) ? (lower ? Math.min(b, c) : Math.max(b, c)) : b;
  return lower ? a <= ref * (1 - margin) && a < ref : a >= ref * (1 + margin) && a > ref;
}

/** How unlikely a restaurant-by-restaurant win must be under pure luck before a model is promoted. */
export const CHANCE_ALPHA = 0.05;

/**
 * The chance floor: a one-sided sign test on the held-out groups. With
 * no real difference a candidate wins each group half the time, so the
 * win count must be one that luck alone gives less than CHANCE_ALPHA of the
 * time. Ties count for neither side.
 * @param {{ won: number, lost: number }} wins
 */
export function beyondChance(wins, alpha = CHANCE_ALPHA) {
  const won = Math.max(0, Math.floor(wins?.won ?? 0));
  const n = won + Math.max(0, Math.floor(wins?.lost ?? 0));
  if (!n) return false;
  let p = 0;
  let c = 1; // C(n, 0)
  for (let k = 0; k <= n; k += 1) {
    if (k >= won) p += c;
    c = (c * (n - k)) / (k + 1);
  }
  return p / 2 ** n < alpha;
}

const short = (c) => !c || c.restaurants < PROMOTE_MIN.restaurants || c.groups < PROMOTE_MIN.groups;

/**
 * Promote or keep.
 * @param {any} trainer
 * @param {any} ev from evaluateCandidate()
 * @param {any} cur from evaluateCurrent() with the candidate: `head` holds both models on the same units.
 *   A bare `{ value, n }` is compared only when n matches the candidate's.
 * @returns {{ decision: 'promote'|'keep', reason: string }}
 */
export function decide(trainer, ev, cur) {
  const keep = (reason) => ({ decision: /** @type {'keep'} */ ('keep'), reason });
  const tr = ev?.trainedOn || { restaurants: 0, groups: 0 };
  const ho = ev?.heldOut || { restaurants: 0, groups: 0 };
  const pool = { restaurants: tr.restaurants + ho.restaurants, groups: tr.groups + ho.groups };
  if (pool.restaurants < NETWORK.locations || pool.groups < NETWORK.groups) return keep(`The network needs ${NETWORK.locations} restaurants from ${NETWORK.groups} groups. It has ${pool.restaurants} from ${pool.groups}.`);
  const min = trainer?.min || { restaurants: 0, groups: 0 };
  if (pool.restaurants < min.restaurants || pool.groups < min.groups) return keep(`This model needs ${min.restaurants} restaurants from ${min.groups} groups. It has ${pool.restaurants} from ${pool.groups}.`);
  if (ho.restaurants < PROMOTE_MIN.restaurants || ho.groups < PROMOTE_MIN.groups) return keep(`It was checked on ${ho.restaurants} restaurants from ${ho.groups} groups it never saw. It needs ${PROMOTE_MIN.restaurants} from ${PROMOTE_MIN.groups}.`);
  if (!ev?.enough || ev.model == null) return keep(ev?.why || 'No model was fitted.');
  if (!fin(ev.candidate?.value)) return keep('The new model could not be scored on the restaurants it never saw.');
  if (!fin(ev.baseline?.value)) return keep('The plain baseline could not be scored, so there is nothing to beat.');
  const cov = ev.covered ?? ho;
  if (short(cov)) return keep(`It could only be checked on ${cov.restaurants ?? 0} restaurants from ${cov.groups ?? 0} groups it never saw. It needs ${PROMOTE_MIN.restaurants} from ${PROMOTE_MIN.groups}.`);
  if (ev.baseline.n !== ev.candidate.n) return keep('The new model and the baseline were not scored on the same restaurants, so they cannot be compared.');
  if (!beats(trainer, ev.candidate.value, ev.baseline.value)) return keep(`It did not beat ${ev.baseline.name || 'the baseline'} by enough on restaurants it never saw.`);
  if (ev.wins && !beyondChance(ev.wins)) return keep(`It beat ${ev.baseline.name || 'the baseline'} overall, but not at enough of the groups it never saw to rule out luck.`);
  if (cur) {
    const head = cur.head ?? (cur.n === ev.candidate.n ? { candidate: ev.candidate, current: cur, covered: cov } : null);
    if (!head) return keep('The model in use was not scored on the same restaurants, so the new one cannot be compared with it.');
    if (short(head.covered)) return keep(`The new model and the model in use share only ${head.covered?.restaurants ?? 0} restaurants they can both be checked on. They need ${PROMOTE_MIN.restaurants} from ${PROMOTE_MIN.groups} groups.`);
    if (!fin(head.current?.value) || !fin(head.candidate?.value)) return keep('The model in use could not be scored on the same restaurants, so the new one cannot be compared with it.');
    if (!beats(trainer, head.candidate.value, head.current.value)) return keep('It did not beat the model in use by enough on the same restaurants.');
  }
  let ok = false;
  try { ok = trainer.shareable(ev.model) === true; } catch { ok = false; }
  if (!ok) return keep('The model holds something that may not be shared, so it was not used.');
  return { decision: 'promote', reason: `It beat ${ev.baseline.name || 'the baseline'}${cur ? ' and the model in use' : ''} on restaurants it never saw.` };
}

/**
 * Has the model in use stopped beating the baseline on fresh held-out restaurants?
 * @param {any} trainer
 * @param {{ value: number|null } | null} cur
 * @param {{ value: number|null } | null} base
 */
export function shouldRollback(trainer, cur, base) {
  if (!cur || !base || !fin(cur.value) || !fin(base.value)) return false;
  return !beats(trainer, cur.value, base.value, 0);
}

/**
 * Stop using the current model: the one before it if its params are kept,
 * else nothing (rules / V1). The caller records why with addRecord().
 * @param {import('./registry.js').Registry} reg
 * @param {{ at?: string, reason?: string }} [_why]
 */
export function rollback(reg, _why = {}) {
  if (!reg || reg.v !== REGISTRY_VERSION) return reg;
  const prev = previousVersion(reg);
  const params = prev != null && reg.params[String(prev)] !== undefined ? { [String(prev)]: reg.params[String(prev)] } : {};
  return { ...reg, current: prev != null && params[String(prev)] !== undefined ? prev : null, params, history: [...reg.history] };
}

/** Does the JSON of `model` hold any of these ids as a string or key? */
function holdsIds(model, ids) {
  let s = '';
  try { s = JSON.stringify(model) ?? ''; } catch { return true; }
  for (const id of ids) if (id && s.includes(JSON.stringify(String(id)))) return true;
  return false;
}

const isoOf = (now) => {
  const t = now instanceof Date ? now.getTime() : typeof now === 'string' || typeof now === 'number' ? new Date(now).getTime() : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

/** Why a promote was held back by the golden set. */
export const GOLDEN_REASON = 'It did worse than the model in use on the fixed set of past nights.';
/** Why a promote became a shadow. */
export const SHADOW_REASON = 'Watching it next to the model in use before it replaces it.';

/**
 * One nightly step for one model: build the dataset, score a candidate and
 * the model in use on held-out restaurants, then promote, keep or roll back.
 *
 * Opt-in, both off by default (with both off the result is exactly what it
 * was before they existed, plus the additive `record.evidence`):
 *  - `golden`: freeze a fixed set of held-out restaurants (golden.js) into
 *    `registry.golden`, score the candidate and the model in use on it
 *    (`record.golden`), and turn a promote into a keep when the candidate is
 *    worse there by more than GOLDEN_TOL.
 *  - `shadow`: a promote starts a shadow (shadow.js) instead of replacing the
 *    model in use. While a shadow runs, each night scores it and applies
 *    shadowVerdict(); a later candidate waits its turn. A verdict 'promote'
 *    promotes the shadow's params (re-checked for ids and on the golden set).
 * `record.evidence` is always set: 'real', 'simulated' or 'mixed'. Decisions
 * for simulated pools are unchanged (the benchmark depends on them); the
 * server's servable() refuses them through promotable().
 * @param {any} trainer a Trainer (section 6.1)
 * @param {{ patterns?: any[], records?: any[] }} pool
 * @param {import('./registry.js').Registry | null} reg
 * @param {{ now: Date|string|number, validate?: (p: any) => any, share?: number, salt?: string, shadow?: boolean, golden?: boolean }} opts
 * @returns {{ registry: import('./registry.js').Registry, record: import('./registry.js').ModelRecord }}
 */
export function trainStep(trainer, pool, reg, { now, validate, share, salt, shadow = false, golden = false } = /** @type {any} */ ({})) {
  const split = { ...(share != null ? { share } : {}), ...(salt != null ? { salt } : {}) };
  const ds = buildDataset(pool, trainer, { validate });
  let registry = reg && reg.v === REGISTRY_VERSION && reg.model === trainer.id ? reg : emptyRegistry(trainer.id);
  // A real pool never builds on synthetic records: start clean.
  if (!ds.simulated && registry.history.some((h) => h.simulated)) registry = emptyRegistry(trainer.id);
  const realInUse = registry.history.some((h) => !h.simulated);

  const ev = evaluateCandidate(trainer, ds.units, split);
  const current = currentModel(registry, trainer);
  const cur = evaluateCurrent(trainer, current, ds.units, { ...split, candidate: ev.model });

  let { decision, reason } = /** @type {{ decision: 'promote'|'keep'|'rollback', reason: string }} */ (decide(trainer, ev, cur));
  if (decision === 'promote' && ds.simulated && realInUse) ({ decision, reason } = { decision: 'keep', reason: 'Simulated data never replaces a model trained on real restaurants.' });
  if (decision === 'promote' && holdsIds(ev.model, ds.units.flatMap((u) => [u.unit, u.group]))) ({ decision, reason } = { decision: 'keep', reason: 'The model holds something that may not be shared, so it was not used.' });
  // The model in use against the baseline on the restaurants the model in use covers, both scored on the same ones.
  const curBase = cur?.baseline;
  if (decision !== 'promote' && current && ev.enough && cur && !short(cur.covered) && curBase && curBase.n === cur.n && shouldRollback(trainer, cur, curBase)) {
    decision = 'rollback';
    reason = `The model in use no longer beats ${curBase.name || 'the baseline'} on restaurants it never saw.`;
  }

  const at = isoOf(now);
  const version = nextVersion(registry);
  /** @type {any} */
  let params = decision === 'promote' ? ev.model : undefined;
  /** @type {Record<string, any>} */
  const extra = {};
  let shown = { value: ev.candidate.value, baseline: ev.baseline.value };

  // The golden set: held-out restaurants only (never trained on by either model), real only.
  let goldenCheck = null;
  if (golden) {
    const { train, test } = splitByGroup(ds.units, split);
    const g = freezeGolden(registry.golden ?? null, test, { at, share: 1 });
    registry = g ? { ...registry, golden: g } : (() => { const { golden: _g, ...rest } = registry; return rest; })();
    goldenCheck = (model) => {
      if (!goldenOf(g)) return { ok: true, rec: { n: 0, candidate: null, live: null, baseline: null } };
      const h = goldenHead(trainer, model, current, test, g, train);
      const ref = current != null ? h.live : h.baseline;
      return { ok: regression(trainer, ref, h.candidate).ok, rec: { n: h.n, candidate: h.candidate, live: h.live, baseline: h.baseline } };
    };
    if (decision === 'promote') {
      const gc = goldenCheck(ev.model);
      extra.golden = gc.rec;
      if (!gc.ok) ({ decision, reason } = { decision: 'keep', reason: GOLDEN_REASON });
    }
  }

  if (shadow) {
    let s = shadowOf(registry);
    if (s && s.params?.version !== trainer.version) { registry = endShadow(registry); s = null; }
    let promoted = false;
    if (s) {
      registry = scoreShadow(registry, trainer, ds.units, { at, ...split });
      const v = shadowVerdict(registry, trainer);
      const sh = shadowOf(registry);
      if (v.decision === 'promote' && sh && !ds.simulated) {
        const ids = ds.units.flatMap((u) => [u.unit, u.group]);
        let ok = false;
        try { ok = trainer.shareable(sh.params) === true; } catch { ok = false; }
        const gc = goldenCheck ? goldenCheck(sh.params) : null;
        if (gc) extra.golden = gc.rec;
        if (!ok || holdsIds(sh.params, ids)) {
          ({ decision, reason } = { decision: 'keep', reason: 'The model holds something that may not be shared, so it was not used.' });
          registry = endShadow(registry);
        } else if (gc && !gc.ok) {
          ({ decision, reason } = { decision: 'keep', reason: GOLDEN_REASON });
          registry = endShadow(registry);
        } else {
          const last = [...sh.runs].reverse().find((r) => r.simulated === false) || null;
          decision = 'promote';
          reason = v.reason;
          params = sh.params;
          shown = { value: last?.vsLive ? last.candidate : last?.alone ?? null, baseline: last?.baseline ?? null };
          extra.shadow = { version: sh.version, nights: v.nights, real: v.real };
          registry = endShadow(registry);
          promoted = true;
        }
      } else if (v.decision === 'drop') {
        registry = endShadow(registry);
        extra.shadow = { version: s.version, nights: v.nights, dropped: true };
        if (decision !== 'promote' && decision !== 'rollback') reason = v.reason;
      } else if (decision === 'promote') {
        // A shadow is already running: the new candidate waits its turn.
        ({ decision, reason } = { decision: 'keep', reason: `${SHADOW_REASON} ${v.reason}` });
        params = undefined;
        extra.shadow = { version: s.version, nights: v.nights };
      } else if (decision === 'keep') {
        extra.shadow = { version: s.version, nights: v.nights };
      }
    }
    if (!promoted && decision === 'promote') {
      registry = startShadow(registry, { version, params: ev.model, at });
      ({ decision, reason } = { decision: 'keep', reason: SHADOW_REASON });
      params = undefined;
      extra.shadow = { version, nights: 0 };
    }
  }

  /** @type {import('./registry.js').ModelRecord} */
  const record = {
    v: REGISTRY_VERSION, model: trainer.id, version, format: trainer.version,
    trainedAt: at, trainedOn: { ...ev.trainedOn }, heldOut: { ...(ev.enough ? ev.covered : ev.heldOut) },
    metric: trainer.metric, value: round(shown.value), baseline: { name: ev.baseline.name, value: round(shown.baseline) },
    current: current && registry.current != null ? { version: registry.current, value: round(cur?.value ?? null) } : null,
    decision, reason, simulated: ds.simulated,
    evidence: evidenceKind(pool, ds.simulated),
    ...(extra.shadow ? { shadow: extra.shadow } : {}),
    ...(extra.golden ? { golden: extra.golden } : {}),
  };
  if (decision === 'rollback') registry = rollback(registry, { at: at ?? undefined, reason });
  registry = addRecord(registry, record, decision === 'promote' ? params : undefined);
  return { registry, record };
}
