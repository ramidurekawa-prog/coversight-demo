/**
 * Covercast: Coversight's demand forecast. Covers and sales for every day,
 * week, service (lunch, dinner), hour and 15 minutes ahead, from the room's
 * own history, with a range that says how sure it is.
 *
 * How it works, in order:
 *  1. Six methods each forecast every day (methods.js), from the room's own
 *     days only.
 *  2. Each method is scored on the room's recent days the way it would have
 *     been used (forecast made h days ahead, nothing after the origin seen),
 *     and weighted by 1 / error². Methods that have been wrong lately count
 *     for less, per room, per figure and per horizon.
 *  3. A slow bias check nudges the blend when it has been running high or low
 *     (shrunk, and capped at ±15%).
 *  4. Days that aren't normal days are handled on their own: holidays (from
 *     the calendar) and events take the room's own past effect for that day;
 *     closures are zero; rain, reservations and events add what the room's
 *     history says they're worth, or the manager's own estimate, labelled.
 *  5. The range is the room's own recent misses (10th to 90th percentile of
 *     actual ÷ forecast), so "80% of days land inside" is measured, not assumed.
 *  6. Days split into services, hours and 15-minute slots by the weekday's
 *     recent shape, so every level adds up to the day.
 *  7. During service, the rest of the day is re-forecast from covers so far,
 *     trusting the pace more as more of the day is in (tuned on past days).
 *
 * Everything here is pure: the browser and the server run the same code.
 */
import { addDays, daysBetween, holidayOn, isIso, wdOf, WEEKDAYS } from './calendar.js';
import { keysFor, METHODS, METHOD_KEYS, median, methodForecasts, sameWeekday, V1_KEYS } from './methods.js';

export const ENGINE = 'Covercast';
export const VERSION = 'covercast-1';
export const TUNING = {
  minHistory: 28, // days before any forecast is made
  weightWindow: 56, // recent scored days that set the weights
  combine: 'select', // 'select' (ensemble selection on recent days) or 'inverse' (1 / error^power)
  selectWindow: 182, // recent scored days ensemble selection looks at
  selectSteps: 20, // picks; each is 1/20th of the blend
  weightPower: 3, // weight = 1 / error^power
  trim: 0, // off: tried 1.05–1.3 (a method that far behind the best gets no weight); it never beat plain 1/error³ weighting
  specialGate: 2.5, // a special day's past effect is used only once |mean log effect| × √sightings clears this many plain-day σ (0 = off)
  specialShrink: 1, // until a room has enough special days to measure it: pull a learned effect halfway to none after one sighting
  minScored: 14, // a method needs this many scored days to get a weight
  biasWindow: 28,
  biasShrink: 30,
  biasCap: 0.15,
  rangeWindow: 91,
  minRange: 20, // scored days before the range is calibrated
  quantiles: [0.09, 0.91], // was [0.1, 0.9]: on 4 years of real sales (15 stores) that held 78%; this holds 80% (2026-12-10)
  evalDays: 182, // days in the accuracy report
  warmDays: 120,
  maxHorizon: 14,
  shapeDays: 12, // same weekdays behind an hour pattern
  shapeHalfLife: 8, // …recent ones weighted more, halving every 8
  shapePool: 0.4, // share of the pattern taken from days of the same kind (Mon–Thu, Fri, weekend); tested 0–0.5, see the PR
  kappas: [0, 0.03, 0.06, 0.1, 0.2, 0.4, 1, 1e9], // intraday pace trust, tuned per room
};
/** Lunch is every hour before 4 pm, dinner from 4 pm (the same split as the Service page). */
export const SHIFTS = [{ key: 'lunch', label: 'Lunch', from: 0, to: 16 }, { key: 'dinner', label: 'Dinner', from: 16, to: 24 }];
export const shiftOf = (hour) => (hour >= 16 ? 'dinner' : 'lunch');

const sum = (a) => a.reduce((s, x) => s + x, 0);
export const mean = (a) => sum(a) / a.length;
export function quantile(a, q) {
  const s = [...a].sort((x, y) => x - y);
  const p = (s.length - 1) * q, i = Math.floor(p);
  return s[i] + (s[Math.min(i + 1, s.length - 1)] - s[i]) * (p - i);
}
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const roundTo = (metric) => (metric === 'covers' ? (x) => Math.round(x) : (x) => Math.round(x));

/* ------------------------------------------------------------ the days */

/**
 * The contiguous run of days the methods read, from the first day of history
 * to `through` (or the last day), plus `ahead` future days.
 * @param {{ iso: string, covers?: number|null, net?: number|null }[]} days
 * @param {'covers'|'net'} metric
 * @param {{ ahead?: number, special?: Map<string, { kind: string, key: string, label: string }>, closed?: Set<string>, through?: string }} [opt]
 */
export function buildDays(days, metric, { ahead = 0, special = new Map(), closed = new Set(), through, capacity = new Map() } = {}) {
  const rows = days.filter((d) => isIso(d.iso)).sort((a, b) => (a.iso < b.iso ? -1 : 1));
  if (!rows.length) return { D: [], last: -1 };
  const val = new Map(rows.map((d) => [d.iso, d[metric]]));
  const first = rows[0].iso, end = through ?? rows.at(-1).iso;
  const n = daysBetween(first, end) + 1;
  const D = [];
  for (let i = 0; i < n + ahead; i++) {
    const iso = addDays(first, i);
    const raw = i < n ? val.get(iso) : null;
    const v = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null; // no sales = closed or missing, never zero
    const hol = holidayOn(iso);
    const sp = special.get(iso) ?? (hol ? { kind: 'holiday', key: hol.key, label: hol.name } : null);
    // A sold-out day: the guests turned away were demand too. Without a count, the day is
    // only a floor on demand (censored): it neither sets the baseline nor scores a method.
    const cap = capacity.get(iso);
    const away = metric === 'covers' && cap?.turnedAway != null ? cap.turnedAway : null;
    const censored = !!cap?.soldOut && away == null && v != null;
    const vv = v != null && away != null ? v + away : v;
    D.push({ iso, wd: wdOf(iso), v: closed.has(iso) ? null : vv, skip: !!sp || closed.has(iso) || censored, special: sp, closed: closed.has(iso), censored, turnedAway: away });
  }
  return { D, last: n - 1 };
}

const logRatio = (D, i) => {
  const base = sameWeekday(D, i - 1, i, 8);
  return base.length >= 3 && D[i].v != null ? Math.log(D[i].v / median(base)) : null;
};
const PRIOR = new WeakMap();
/**
 * How far to trust one sighting of a special day on this room (empirical
 * Bayes): plain-day noise σ² against how much this room's special days
 * really move, τ² (their spread beyond the noise). A room whose holidays look
 * like any other day gets its effects pulled almost to none; one whose
 * holidays swing hard keeps nearly all of what it saw.
 */
function specialPrior(D, o) {
  if (!PRIOR.has(D)) PRIOR.set(D, new Map());
  const memo = PRIOR.get(D);
  const key = o >> 3; // close enough within a week
  if (memo.has(key)) return memo.get(key);
  const plain = [], special = [];
  for (let i = Math.max(7, o - 364); i <= o; i++) {
    if (D[i].closed || D[i].v == null) continue;
    if (D[i].special) { const r = logRatio(D, i); if (r != null) special.push(r); }
    else if (i > o - 182) { const r = logRatio(D, i); if (r != null) plain.push(r); }
  }
  let k = TUNING.specialShrink;
  const sigma = plain.length >= 28 ? Math.sqrt(sum(plain.map((x) => x * x)) / plain.length) : null;
  if (plain.length >= 28 && special.length >= 3) {
    const sigma2 = sigma * sigma;
    const tau2 = Math.max(1e-4, sum(special.map((x) => x * x)) / special.length - sigma2);
    k = clamp(sigma2 / tau2, 0.02, 50);
  }
  const out = { k, sigma };
  memo.set(key, out);
  return out;
}

/** The room's own past effect of a special day (holiday or named event): actual ÷ what a normal day would have been, shrunk toward none by how much this room's special days really move. */
export function specialEffect(D, o, key) {
  const r = [];
  for (let i = 7; i <= o; i++) {
    if (D[i].special?.key !== key) continue;
    const x = logRatio(D, i);
    if (x != null) r.push(x);
  }
  if (!r.length) return null;
  const { k, sigma } = specialPrior(D, o);
  /* A day whose past moves are no bigger than this room's plain-day noise could have been noise: say nothing about it
     until the sightings clear it (|mean| × √n above specialGate × σ). Big days (July 4, Christmas Eve) clear it at
     once; soft ones (Valentine's, St. Patrick's) wait until they repeat. */
  const m = sum(r) / r.length;
  if (TUNING.specialGate > 0 && sigma != null && Math.abs(m) * Math.sqrt(r.length) < TUNING.specialGate * sigma) return { mult: 1, seen: r.length, gated: true };
  return { mult: Math.exp(sum(r) / (r.length + k)), seen: r.length };
}

/* -------------------------------------------------------- the ensemble */

/**
 * One forecast from the methods' numbers and the scored days before it.
 * `past` holds scored days (actual known, target on or before the origin), oldest first.
 */
export function blend(f, past, memo = null) {
  const weights = {};
  for (const k of METHOD_KEYS) {
    if (f[k] == null) continue;
    let err = 0, act = 0, n = 0;
    for (let j = past.length - 1; j >= 0 && n < TUNING.weightWindow; j--) {
      const p = past[j];
      if (p.special || p.f[k] == null) continue;
      err += Math.abs(p.actual - p.f[k]); act += p.actual; n++;
    }
    if (n >= TUNING.minScored && act > 0) weights[k] = 1 / Math.max(err / act, 0.01) ** TUNING.weightPower;
  }
  // Ensemble selection: build the blend by repeatedly adding (with
  // replacement) whichever method most cuts the recent miss of the blend so
  // far. A method that's clearly best ends up carrying most of the weight;
  // methods that cancel each other's errors get picked together.
  if (TUNING.combine === 'select' && Object.keys(weights).length > 1) {
    const ks = Object.keys(weights);
    // Within a walk, the pick changes slowly: redo it once a week of scored days.
    const key = `${ks.join()}|${Math.floor(past.length / 7)}`;
    if (memo?.has(key)) {
      const count = memo.get(key);
      for (const k of ks) { if (count[k]) weights[k] = count[k]; else delete weights[k]; }
    } else {
    const recent = [];
    for (let j = past.length - 1; j >= 0 && recent.length < TUNING.selectWindow; j--) {
      const p = past[j];
      if (!p.special && ks.every((k) => p.f[k] != null)) recent.push(p);
    }
    if (recent.length >= TUNING.minScored) {
      const count = Object.fromEntries(ks.map((k) => [k, 0]));
      const acc = recent.map(() => 0);
      for (let step = 1; step <= TUNING.selectSteps; step++) {
        let best = ks[0], bestE = Infinity;
        for (const k of ks) {
          let e = 0;
          for (let r = 0; r < recent.length; r++) e += Math.abs(recent[r].actual - (acc[r] + recent[r].f[k]) / step);
          if (e < bestE) { bestE = e; best = k; }
        }
        count[best]++;
        for (let r = 0; r < recent.length; r++) acc[r] += recent[r].f[best];
      }
      for (const k of ks) { if (count[k]) weights[k] = count[k]; else delete weights[k]; }
      memo?.set(key, count);
    }
    }
  }
  // Methods well behind the best lately sit out (they only add noise).
  if (TUNING.trim) {
    const best = Math.max(...Object.values(weights));
    for (const k of Object.keys(weights)) if (weights[k] < best / TUNING.trim ** TUNING.weightPower) delete weights[k];
  }
  let keys = Object.keys(weights), scored = true;
  if (!keys.length) { keys = METHOD_KEYS.filter((k) => f[k] != null); scored = false; keys.forEach((k) => { weights[k] = 1; }); }
  if (!keys.length) return null;
  const W = sum(keys.map((k) => weights[k]));
  const raw = sum(keys.map((k) => weights[k] * f[k])) / W;
  // Bias: has the blend been running high or low lately?
  const logs = [];
  for (let j = past.length - 1; j >= 0 && logs.length < TUNING.biasWindow; j--) {
    const p = past[j];
    if (p.special || !p.raw) continue;
    logs.push(Math.log(p.actual / p.raw));
  }
  const bias = logs.length ? clamp(Math.exp((sum(logs) / logs.length) * (logs.length / (logs.length + TUNING.biasShrink))), 1 - TUNING.biasCap, 1 + TUNING.biasCap) : 1;
  // Range: the room's own recent misses.
  const ratios = [];
  for (let j = past.length - 1; j >= 0 && ratios.length < TUNING.rangeWindow; j--) {
    const p = past[j];
    if (p.special || !p.final) continue;
    ratios.push(p.actual / p.final);
  }
  const calibrated = ratios.length >= TUNING.minRange;
  const q = calibrated ? TUNING.quantiles.map((x) => quantile(ratios, x)) : [0.7, 1.3];
  return {
    raw, bias, final: raw * bias, q, calibrated, scored,
    weights: Object.fromEntries(keys.map((k) => [k, Math.round((weights[k] / W) * 1000) / 1000])),
  };
}

/**
 * Forecast every day in [tFrom, tTo] made h days ahead, in date order, each
 * blended only from scored days its origin could have known. This is the
 * backtest and also how the live forecast learns its weights.
 */
export function walk(D, h, tFrom, tTo, keys = V1_KEYS) {
  const out = [];
  let ready = 0; // out[0..ready) have target <= current origin
  const memo = new Map();
  for (let t = Math.max(tFrom, TUNING.minHistory + h); t <= tTo; t++) {
    const o = t - h;
    while (ready < out.length && out[ready].t <= o) ready++;
    const f = methodForecasts(D, o, t, keys);
    const b = blend(f, out.slice(0, ready).filter((p) => p.actual != null), memo);
    if (!b) continue;
    let final = b.final;
    const sp = D[t].special;
    if (D[t].closed) final = 0;
    else if (sp) { const e = specialEffect(D, o, sp.key); if (e) final *= e.mult; }
    // `mult`: what the day's kind did to the blend (closed 0, a learned special effect, else 1), so one method alone can be scored with it too.
    out.push({ t, iso: D[t].iso, h, f, actual: D[t].v, special: !!sp || D[t].closed || D[t].censored, censored: D[t].censored, raw: b.raw, final, mult: b.final ? final / b.final : D[t].closed ? 0 : 1, q: b.q, calibrated: b.calibrated });
  }
  return out;
}

/**
 * One night's day-before call by V1 and by another day model, as each would have been made the day before
 * (the walk, from TUNING.warmDays before it), with the actual. For the shadow trial of a day pick on a real
 * room (index.js `trial`, kept by Mise): null when the night is not on file or a model has no figure for it.
 * Models other than V1 and V2 are one method alone with the day's own special effect, as backtestDays scores them.
 * @param {any[]} days @param {string} metric @param {{ iso: string, model: string, special?: any, closed?: any, capacity?: any }} opt
 */
export function nightCalls(days, metric, { iso, model, special, closed, capacity }) {
  const { D } = buildDays(days, metric, { special, closed, capacity });
  const t = D.findIndex((d) => d.iso === iso);
  if (t < 0 || D[t].v == null) return null;
  const from = Math.max(0, t - TUNING.warmDays);
  const v1 = walk(D, 1, from, t).find((r) => r.t === t);
  if (!v1) return null;
  const solo = model !== 'v1' && model !== 'v2' && METHOD_KEYS.includes(model) ? model : null;
  const v2 = model === 'v2' || solo === 'gbm';
  const row = v2 ? walk(D, 1, from, t, keysFor('v2')).find((r) => r.t === t) : v1;
  const own = !row ? null : solo ? (row.f[solo] == null ? null : row.f[solo] * row.mult) : row.final;
  if (own == null || !Number.isFinite(own)) return null;
  const r1 = (n) => Math.round(n * 10) / 10;
  return { iso, live: r1(v1.final), candidate: r1(own), actual: D[t].v, model };
}

/* ---------------------------------------------------- accuracy (backtest) */

/** Sum |actual − forecast| ÷ sum actual, MAPE, bias and range coverage over scored rows. */
export function score(rows, pick) {
  const ok = rows.filter((r) => r.actual != null && pick(r) != null);
  if (!ok.length) return null;
  const A = sum(ok.map((r) => r.actual));
  const E = sum(ok.map((r) => Math.abs(r.actual - pick(r))));
  const B = sum(ok.map((r) => pick(r) - r.actual));
  return {
    n: ok.length,
    wape: Math.round((E / A) * 10000) / 100,
    mape: Math.round(mean(ok.map((r) => Math.abs(r.actual - pick(r)) / r.actual)) * 10000) / 100,
    bias: Math.round((B / A) * 10000) / 100,
  };
}

/**
 * Hit rate: of the scored rows with something to hit, the share the forecast
 * landed within 10% and within 20% of what happened. A plain count, for the
 * accuracy report; it changes no forecast.
 */
export function hitRate(rows, pick) {
  const ok = rows.filter((r) => r.actual > 0 && pick(r) != null);
  if (!ok.length) return null;
  const within = (tol) => Math.round((ok.filter((r) => Math.abs(pick(r) - r.actual) / r.actual <= tol).length / ok.length) * 1000) / 10;
  return { n: ok.length, within10: within(0.1), within20: within(0.2) };
}

/**
 * The accuracy report for one room and figure: Covercast against the current
 * method and each method alone, a day ahead and a week ahead, over the last
 * `evalDays` days, plus week totals and how often the range held.
 *
 * When a model was picked for the room (select.js), pass `from` (the first
 * day of its report period) and `model` (what runs): only days from `from`
 * on are scored, so no figure here comes from a day that helped pick the
 * model or confirm it, and `covercast` is the model that runs. One method
 * alone (or the network prior, with `prior` and `net`) is scored with the
 * day's own special effect; its range is not scored here.
 * @param {any[]} days @param {string} metric
 * @param {{ evalDays?: number, special?: any, closed?: any, capacity?: any, version?: string, from?: string | null, model?: string | null, prior?: any, net?: any }} [opt]
 */
export function backtestDays(days, metric, { evalDays = TUNING.evalDays, special, closed, capacity, version = 'v1', from: fromIso = null, model = null, prior = null, net = null } = {}) {
  const { D, last } = buildDays(days, metric, { special, closed, capacity });
  if (last < TUNING.minHistory + 14) return null;
  const solo = model && model !== 'v1' && model !== 'v2' && (METHOD_KEYS.includes(model) || (model === 'prior' && prior && net?.day)) ? model : null;
  if (model === 'v2' || solo === 'gbm') version = 'v2';
  let evalFrom = Math.max(TUNING.minHistory + 14, last - evalDays + 1);
  if (fromIso) {
    const at = D.findIndex((d) => d.iso >= fromIso);
    if (at < 0 || at > last) return null;
    evalFrom = Math.max(evalFrom, at);
  }
  const from = Math.max(0, evalFrom - TUNING.warmDays);
  const byH = {};
  for (let h = 1; h <= 7; h++) {
    byH[h] = walk(D, h, from, last, keysFor(version));
    if (solo) for (const r of byH[h]) {
      const own = solo === 'prior' ? net.day(D, r.t - r.h, r.t, prior) : r.f[solo];
      r.final = own == null ? null : own * r.mult;
      r.calibrated = false;
    }
  }
  const inEval = (r) => r.t >= evalFrom;
  const horizons = {};
  for (const h of [1, 7]) {
    const rows = byH[h].filter(inEval);
    const normal = rows.filter((r) => !r.special);
    horizons[h] = {
      covercast: score(rows, (r) => r.final),
      normalDays: { covercast: score(normal, (r) => r.final), current: score(normal, (r) => r.f.current) },
      specialDays: { covercast: score(rows.filter((r) => r.special), (r) => r.final), current: score(rows.filter((r) => r.special), (r) => r.f.current) },
      current: score(rows, (r) => r.f.current),
      hit: { covercast: hitRate(rows, (r) => r.final), current: hitRate(rows, (r) => r.f.current) },
      methods: Object.fromEntries(METHOD_KEYS.map((k) => [k, score(normal, (r) => r.f[k])])),
      coverage: (() => {
        const c = normal.filter((r) => r.calibrated && r.actual != null);
        return c.length ? Math.round((c.filter((r) => r.actual >= r.final * r.q[0] && r.actual <= r.final * r.q[1]).length / c.length) * 1000) / 10 : null;
      })(),
      rangeWidth: (() => {
        const c = normal.filter((r) => r.calibrated);
        return c.length ? Math.round(mean(c.map((r) => r.q[1] - r.q[0])) * 1000) / 10 : null;
      })(),
    };
  }
  // Weeks, Monday to Sunday, forecast the Sunday before.
  const at = Object.fromEntries(Object.entries(byH).map(([h, rows]) => [h, new Map(rows.map((r) => [r.t, r]))]));
  const weeks = [];
  for (let s = evalFrom; s + 6 <= last; s++) {
    if (D[s].wd !== 1) continue;
    const parts = [0, 1, 2, 3, 4, 5, 6].map((d) => at[d + 1].get(s + d));
    if (parts.some((p) => !p || p.f.current == null || p.final == null)) continue;
    const actual = sum(parts.map((p) => p.actual ?? 0));
    if (!(actual > 0)) continue;
    weeks.push({ start: D[s].iso, actual, final: sum(parts.map((p) => p.final)), current: sum(parts.map((p) => (p.actual == null ? 0 : p.f.current))) });
  }
  return {
    metric, through: D[last].iso, from: D[evalFrom].iso, days: last - evalFrom + 1,
    // What `covercast` is here, and whether the days are a report period kept apart from the pick.
    ...(model || fromIso ? { model: solo ?? (version === 'v2' ? 'v2' : 'v1'), heldOut: !!fromIso } : {}),
    horizons,
    week: { covercast: score(weeks, (w) => w.final), current: score(weeks, (w) => w.current), n: weeks.length },
  };
}

/* --------------------------------------------------- shapes within a day */

/** hours → Map(iso → Map(hour → value)) for one figure. */
export function byDay(rows, key, field) {
  const m = new Map();
  for (const r of rows || []) {
    if (!m.has(r.iso)) m.set(r.iso, new Map());
    const d = m.get(r.iso);
    d.set(r[key], (d.get(r[key]) ?? 0) + (r[field] || 0));
  }
  return m;
}

/** Days whose hour pattern is alike: Monday to Thursday, Friday, and the weekend. */
const shapeGroup = (wd) => (wd === 0 || wd === 6 ? 'weekend' : wd === 5 ? 'friday' : 'weekday');

/** Weighted mean share per slot over matching days before `iso`. */
function shares(detail, iso, { skip, n, maxBack, match }) {
  const acc = new Map();
  let used = 0, W = 0;
  for (let k = 1; k <= maxBack && used < n; k++) {
    const d = addDays(iso, -k);
    if (!match(d)) continue;
    const m = detail.get(d);
    if (!m || skip.has(d)) continue;
    const tot = sum([...m.values()]);
    if (!(tot > 0)) continue;
    const w = 0.5 ** (used / TUNING.shapeHalfLife);
    for (const [sl, v] of m) acc.set(sl, (acc.get(sl) ?? 0) + (w * v) / tot);
    W += w; used++;
  }
  return used >= 2 ? { map: new Map([...acc].map(([sl, v]) => [sl, v / W])), used } : null;
}

/**
 * The share of a day that falls in each slot (hour or 15 minutes) on this
 * weekday: recent same weekdays, blended with recent days of the same kind
 * (Mon–Thu, Friday, weekend) so one odd week doesn't bend the pattern.
 * Null with fewer than two same weekdays.
 * @param {Map<string, Map<number, number>>} detail
 */
export function shapeFor(detail, iso, { skip = new Set(), n = TUNING.shapeDays } = {}) {
  const wd = wdOf(iso), g = shapeGroup(wd);
  const same = shares(detail, iso, { skip, n, maxBack: 7 * (n + 4), match: (d) => wdOf(d) === wd });
  if (!same) return null;
  const kin = TUNING.shapePool > 0 ? shares(detail, iso, { skip, n: 3 * n, maxBack: 7 * 6, match: (d) => shapeGroup(wdOf(d)) === g }) : null;
  const lam = kin ? TUNING.shapePool : 0;
  const keys = [...new Set([...same.map.keys(), ...(kin ? kin.map.keys() : [])])].sort((a, b) => a - b);
  const out = new Map(keys.map((sl) => [sl, (1 - lam) * (same.map.get(sl) ?? 0) + lam * (kin?.map.get(sl) ?? 0)]));
  return { shares: out, days: same.used };
}

/** The usual hour (the pages' current way): the mean of up to 8 recent same weekdays. */
export function usualSlots(detail, iso, n = 8) {
  const nights = [];
  for (let k = 1; k <= 12 && nights.length < n; k++) { const m = detail.get(addDays(iso, -7 * k)); if (m && sum([...m.values()]) > 0) nights.push(m); }
  if (nights.length < 2) return null;
  const keys = new Set(nights.flatMap((m) => [...m.keys()]));
  return new Map([...keys].sort((a, b) => a - b).map((s) => [s, mean(nights.map((m) => m.get(s) ?? 0))]));
}

/**
 * Hour and service accuracy, a day ahead: Covercast (the day's blend split by
 * the weekday's shape) against the usual hour, on the same hours. Then the
 * rest of the day re-forecast during service, the pace trust tuned on the
 * first half of the days and scored on the second.
 *
 * When a model was picked for the room (select.js), pass `from` (the first
 * day no pick read: the latest report period of the day, service and slot
 * tasks) and `model` (the day model that runs). An hour or a service is that
 * model's day split by the weekday's shape, which is how the live forecast
 * makes them, so that is what is scored, on days from `from` on only; the
 * rest of the day is scored there too, on days the pace trust was not tuned
 * on. The pace trust and its range (`kappa`, `q`), which the live re-forecast
 * runs on, are tuned on the first half of the days with the model that runs
 * (V1 when nothing is picked, so those rooms are unchanged).
 * @param {any[]} days @param {any[]} hours @param {string} metric
 * @param {{ special?: any, closed?: any, capacity?: any, from?: string | null, model?: string | null, prior?: any, net?: any }} [opt]
 */
export function backtestHours(days, hours, metric, { special, closed, capacity, from: fromIso = null, model = null, prior = null, net = null } = {}) {
  const field = metric === 'covers' ? 'covers' : 'sales';
  const detail = byDay(hours, 'hour', field);
  const isos = [...detail.keys()].sort();
  if (isos.length < 21) return null;
  const { D, last } = buildDays(days, metric, { special, closed, capacity });
  const idx = new Map(D.map((d, i) => [d.iso, i]));
  const firstT = idx.get(isos[0]) ?? 0;
  const start = Math.max(0, firstT - TUNING.warmDays);
  const rows = walk(D, 1, start, last);
  const dayF = new Map(rows.map((r) => [r.iso, r]));
  // What runs, when it is not V1: V2's blend, one method alone or the network prior, with the day's own special effect (as backtestDays).
  const held = !!(model || fromIso);
  const solo = model && model !== 'v1' && model !== 'v2' && (METHOD_KEYS.includes(model) || (model === 'prior' && prior && net?.day)) ? model : null;
  const v2 = model === 'v2' || solo === 'gbm';
  const runs = v2 || solo
    ? new Map((v2 ? walk(D, 1, start, last, keysFor('v2')) : rows).map((r) => {
      const own = !solo ? r.final : solo === 'prior' ? net.day(D, r.t - 1, r.t, prior) : r.f[solo];
      return [r.iso, own == null ? null : solo ? own * r.mult : own];
    }))
    : null;
  const skip = new Set(D.filter((d) => d.skip).map((d) => d.iso));
  const cells = { hour: [], shift: [] };
  const tests = [];
  let scored = 0, scoredFrom = null;
  for (const iso of isos) {
    const r = dayF.get(iso);
    const shape = shapeFor(detail, iso, { skip });
    const usual = usualSlots(detail, iso);
    const act = detail.get(iso);
    if (!r || !shape || !usual || !act || skip.has(iso)) continue;
    const hrs = [...new Set([...act.keys(), ...shape.shares.keys(), ...usual.keys()])].sort((a, b) => a - b);
    const fc = new Map(hrs.map((h) => [h, r.final * (shape.shares.get(h) ?? 0)]));
    // The day as the model that runs has it, and its hours. Null: that model had no figure for the day, or the day is before `from`.
    const day = runs ? runs.get(iso) ?? null : r.final;
    // `own`: the day as the model that runs has it, on every day (the pace trust is tuned on it); `run`: the same, only on days no pick read (scored).
    const own = day == null ? null : { day, fc: runs ? new Map(hrs.map((h) => [h, day * (shape.shares.get(h) ?? 0)])) : fc };
    const run = own && !(fromIso && iso < fromIso) ? own : null;
    if (run) {
      for (const h of hrs) cells.hour.push({ actual: act.get(h) ?? 0, final: run.fc.get(h), current: usual.get(h) ?? 0 });
      for (const s of SHIFTS) {
        const pick = (m) => sum(hrs.filter((h) => h >= s.from && h < s.to).map((h) => m.get(h) ?? 0));
        cells.shift.push({ shift: s.key, actual: pick(act), final: pick(run.fc), current: pick(usual) });
      }
      scored++;
      scoredFrom ??= iso;
    }
    tests.push({ iso, hrs, act, fc, usual, day: r.final, run, own });
  }
  const pos = (rows) => rows.filter((c) => c.actual > 0 || c.final > 0);
  // `model`, `heldOut`, `from`: what `covercast` is here, and whether the days are kept apart from every pick.
  const out = { metric, days: held ? scored : tests.length, ...(held ? { model: solo ?? (model === 'v2' ? 'v2' : 'v1'), heldOut: !!fromIso, from: fromIso ?? scoredFrom } : {}) };
  for (const k of ['hour', 'shift']) {
    out[k] = { covercast: score(pos(cells[k]), (c) => c.final), current: score(pos(cells[k]), (c) => c.current) };
  }
  out.byShift = Object.fromEntries(SHIFTS.map((s) => {
    const c = cells.shift.filter((x) => x.shift === s.key);
    return [s.key, { covercast: score(c, (x) => x.final), current: score(c, (x) => x.current), hit: { covercast: hitRate(c, (x) => x.final), current: hitRate(c, (x) => x.current) } }];
  }));
  // Intraday: re-forecast the rest of the day at each cut.
  const cuts = [12, 15, 18, 19];
  const half = Math.floor(tests.length / 2);
  const remaining = (t, cut, kappa) => {
    const before = t.hrs.filter((h) => h < cut), after = t.hrs.filter((h) => h >= cut);
    const A = sum(before.map((h) => t.act.get(h) ?? 0));
    const E = sum(before.map((h) => t.fc.get(h)));
    const R = sum(after.map((h) => t.fc.get(h)));
    const actual = sum(after.map((h) => t.act.get(h) ?? 0));
    const share = t.day > 0 ? E / t.day : 0;
    const w = kappa >= 1e9 ? 0 : share / (share + kappa || 1);
    const covercast = R * ((A + 1) / (E + 1)) ** w;
    const C = sum(before.map((h) => t.usual.get(h) ?? 0));
    const current = (C > 0 ? A / C : 1) * sum(after.map((h) => t.usual.get(h) ?? 0));
    return { actual, covercast, current, prior: R };
  };
  // The pace trust and its range are tuned on the model that runs (V1 unless a day pick runs), as the live re-forecast uses them (B8.1 point 7).
  const asRun = (t) => (t.own ? { ...t, fc: t.own.fc, day: t.own.day } : t);
  const tune = tests.slice(0, half).map(asRun), hold = tests.slice(half).map(asRun);
  out.intraday = Object.fromEntries(cuts.map((cut) => {
    let best = TUNING.kappas[0], bestE = Infinity;
    for (const k of TUNING.kappas) {
      const e = sum(tune.map((t) => { const x = remaining(t, cut, k); return Math.abs(x.actual - x.covercast); }));
      if (e < bestE) { bestE = e; best = k; }
    }
    const rs = hold.map((t) => remaining(t, cut, best)).filter((x) => x.actual > 0);
    const ratios = rs.filter((x) => x.covercast > 0).map((x) => x.actual / x.covercast);
    // Scored: the model that runs with the trust that runs, on days that trust was not tuned on and no pick read.
    const sc = held ? hold.filter((t) => t.run).map((t) => remaining(t, cut, best)).filter((x) => x.actual > 0) : rs;
    return [cut, {
      kappa: best,
      covercast: score(sc, (x) => x.covercast), current: score(sc, (x) => x.current), noUpdate: score(sc, (x) => x.prior),
      q: ratios.length >= 10 ? TUNING.quantiles.map((p) => Math.round(quantile(ratios, p) * 1000) / 1000) : null,
    }];
  }));
  return out;
}

/* ------------------------------------------------------- the live forecast */

/** Spread an hour into four 15-minute slots by the slope of the hours around it (when no order times exist). */
function quartersFromHours(hourly) {
  const hs = [...hourly.keys()].sort((a, b) => a - b);
  const out = [];
  for (const h of hs) {
    const v = hourly.get(h);
    const prev = hourly.get(h - 1) ?? v, next = hourly.get(h + 1) ?? v;
    const w = [0, 1, 2, 3].map((q) => Math.max(0.0001, q < 2 ? v + ((prev - v) * (1.5 - q)) / 4 : v + ((next - v) * (q - 1.5)) / 4));
    const W = sum(w);
    w.forEach((x, q) => out.push({ min: h * 60 + q * 15, value: (v * x) / W }));
  }
  return out;
}

const fmtPct = (m) => `${m >= 1 ? '+' : '−'}${Math.round(Math.abs(m - 1) * 100)}%`;

/**
 * A single method standing alone (when the per-task pick says it beats the
 * blend on this room): its own number, with a range from its own misses.
 */
function soloBlend(f, past, k) {
  if (f[k] == null) return null;
  const ratios = [];
  for (let j = past.length - 1; j >= 0 && ratios.length < TUNING.rangeWindow; j--) {
    const p = past[j];
    if (!p.special && p.f[k]) ratios.push(p.actual / p.f[k]);
  }
  const calibrated = ratios.length >= TUNING.minRange;
  return { raw: f[k], bias: 1, final: f[k], q: calibrated ? TUNING.quantiles.map((x) => quantile(ratios, x)) : [0.7, 1.3], calibrated, scored: true, weights: { [k]: 1 } };
}

/**
 * The forecast from today on: every day for `days` days (each with services
 * and hours, and 15-minute slots for the first), the weeks they make up, and
 * what each number rests on.
 * @param {{ days: any[], hours?: any[], quarters?: any[] }} series
 * @param {'covers'|'net'} metric
 * @param {{ today: string, days?: number, signals?: any, rate?: number|null, model?: string, prior?: any, net?: { day: Function, shape: Function } | null }} opt
 *   model: 'v1' (default), 'v2', or one method's key, from the per-task pick (select.js);
 *          'prior' (restaurants like yours, network-prior.js) only when a `prior` is passed
 *   prior: a network prior (docs/NETWORK_LAYER.md 4.1), with `net` its functions ({ day: priorDay, shape: priorShape }
 *          from network-prior.js, passed in by index.js: importing them here would close an import cycle through
 *          seed.js). With no prior, nothing here changes.
 */
export function forecast(series, metric, { today, days: span = 14, signals = {}, rate = null, model = 'v1', prior = null, net = null }) {
  if (!net?.day || !net?.shape) prior = null;
  const priorDay = (D, o, t, p) => net.day(D, o, t, p);
  const priorShape = (p, wd) => net.shape(p, wd);
  const sig = normalizeSignals(signals);
  const history = series.days.filter((d) => d.iso < today);
  const through = history.length ? history.at(-1).iso : null;
  if (!through) return { engine: ENGINE, version: VERSION, metric, ready: false, why: 'No days on file yet. Connect Toast or enter a few days by hand.', days: [], weeks: [] };
  const { special, closed, capacity } = dayContext(sig);
  const ahead = daysBetween(through, today) - 1 + span;
  const { D, last } = buildDays(history, metric, { ahead, special, closed, through, capacity });
  if (last + 1 < TUNING.minHistory) {
    return { engine: ENGINE, version: VERSION, metric, ready: false, why: `Covercast needs ${TUNING.minHistory} days of history; ${last + 1} on file.`, need: TUNING.minHistory, have: last + 1, days: [], weeks: [] };
  }
  const round = roundTo(metric);
  const field = metric === 'covers' ? 'covers' : 'sales';
  const hourly = byDay(series.hours, 'hour', field);
  const quarterly = byDay(series.quarters, 'min', field);
  const skip = new Set(D.filter((d) => d.skip).map((d) => d.iso));
  const learned = learnSignals(D, last, sig, history);
  // Scored days at each horizon up to a week (beyond a week, the week's weights).
  const walks = {};
  // The network prior stands alone like a method (its range from its own misses), and only when one is passed.
  const solo = model !== 'v1' && model !== 'v2' && (METHOD_KEYS.includes(model) || (model === 'prior' && prior)) ? model : null;
  const keys = model === 'v2' || solo === 'gbm' ? keysFor('v2') : V1_KEYS;
  // Worked out only for a horizon some day ahead is forecast at: a one-day call scores one horizon, not seven
  // (the same rows, so the same numbers; the day loop's last-7-day record makes seven of these on every page).
  const walkAt = (h) => {
    if (!walks[h]) {
      walks[h] = walk(D, h, Math.max(0, last - TUNING.warmDays - TUNING.rangeWindow), last, keys).filter((r) => r.actual != null);
      if (solo === 'prior') for (const r of walks[h]) r.f = { ...r.f, prior: priorDay(D, r.t - r.h, r.t, prior) };
    }
    return walks[h];
  };
  const out = [];
  for (let t = last + 1; t < D.length; t++) {
    const iso = D[t].iso;
    if (iso < today) continue;
    const h = t - last;
    const f = methodForecasts(D, last, t, keys);
    if (solo === 'prior') f.prior = priorDay(D, last, t, prior);
    const scored = walkAt(Math.min(h, 7));
    const b = (solo && soloBlend(f, scored, solo)) || blend(f, scored);
    if (!b) continue;
    const adj = [];
    let value = b.final, widen = 1;
    if (D[t].closed) { value = 0; adj.push({ kind: 'closed', label: 'Closed (entered by you)', mult: 0, source: 'manual' }); }
    const sp = D[t].special;
    if (sp && !D[t].closed) {
      const e = specialEffect(D, last, sp.key);
      if (e) { value *= e.mult; adj.push({ kind: sp.kind, label: `${sp.label}: ${fmtPct(e.mult)} on past ${sp.kind === 'holiday' ? 'years' : 'times'}`, mult: e.mult, source: 'learned', seen: e.seen }); }
      else {
        const ev = sp.kind === 'event' ? sig.events.find((x) => x.date === iso) : null;
        if (ev?.lift != null) { value *= 1 + ev.lift / 100; adj.push({ kind: 'event', label: `${sp.label}: ${fmtPct(1 + ev.lift / 100)} (your estimate)`, mult: 1 + ev.lift / 100, source: 'manual' }); }
        else adj.push({ kind: sp.kind, label: `${sp.label}: no past ${sp.kind === 'holiday' ? 'year' : 'time'} on file to learn from, so not adjusted`, mult: 1, source: 'none' });
        widen = 1.5;
      }
    }
    const wx = sig.weather.find((w) => w.date === iso);
    if (wx && !D[t].closed) {
      if (wx.rainIn >= 0.1 && learned.rain) { value *= learned.rain.mult; adj.push({ kind: 'weather', label: `Rain forecast: ${fmtPct(learned.rain.mult)} on past rainy days`, mult: learned.rain.mult, source: 'learned', seen: learned.rain.seen }); }
      else if (wx.rainIn >= 0.1) adj.push({ kind: 'weather', label: `Rain forecast, but too few rainy days on file to know its effect (${learned.rainSeen} of ${RAIN_MIN})`, mult: 1, source: 'none' });
    }
    const book = sig.reservations.filter((r) => r.date === iso).sort((a, b) => (a.asOf < b.asOf ? 1 : -1))[0];
    if (book && metric === 'covers' && !D[t].closed) {
      const lead = daysBetween(book.asOf, iso);
      const p = learned.pickup(lead);
      if (p) {
        const pick = book.covers * p.mult;
        adj.push({ kind: 'reservations', label: `${book.covers} booked; booked days like this finish at ${p.mult.toFixed(2)}× bookings`, mult: (0.5 * value + 0.5 * pick) / value, source: 'learned', seen: p.seen });
        value = 0.5 * value + 0.5 * pick;
      } else if (book.covers > value) {
        adj.push({ kind: 'reservations', label: `${book.covers} already booked, more than the forecast, so raised to bookings`, mult: book.covers / value, source: book.source });
        value = book.covers;
      } else adj.push({ kind: 'reservations', label: `${book.covers} booked so far`, mult: 1, source: book.source });
    }
    const lowM = 1 - (1 - b.q[0]) * widen, highM = 1 + (b.q[1] - 1) * widen;
    const day = {
      iso, weekday: WEEKDAYS[D[t].wd], horizon: h,
      value: round(value), low: round(value * lowM), high: round(value * highM),
      calibrated: b.calibrated && widen === 1,
      methods: Object.fromEntries(METHOD_KEYS.map((k) => [k, f[k] == null ? null : round(f[k])])),
      weights: b.weights, bias: Math.round(b.bias * 1000) / 1000, adjustments: adj,
      drivers: drivers({ weekday: WEEKDAYS[D[t].wd], usual: f.current, base: b.final, adj, wx, book, metric, round }),
      shifts: /** @type {any} */ (null), hours: /** @type {any[] | null} */ (null), quarters: /** @type {any[] | null} */ (null),
    };
    // Services and hours from the weekday's shape.
    // A room with no hours of its own (typed-in days) borrows the hour shape of restaurants like it, when a prior is passed.
    const own = shapeFor(hourly, iso, { skip });
    const shape = own ?? (prior ? priorShape(prior, D[t].wd) : null);
    if (shape && !own) day.shapeFrom = 'network';
    if (shape && value > 0) {
      const hrs = [...shape.shares].map(([hour, s]) => {
        const v = value * s;
        const need = rate ? Math.max(1, Math.ceil(v / rate)) : null;
        return { hour, value: round(v), low: round(v * lowM), high: round(v * highM), servers: v > 0.5 && need ? need : v > 0.5 ? null : 0, serversHigh: rate && v > 0.5 ? Math.max(1, Math.ceil((v * highM) / rate)) : null };
      });
      day.hours = hrs;
      day.shapeDays = shape.days;
      day.shifts = Object.fromEntries(SHIFTS.map((s) => {
        const v = value * sum([...shape.shares].filter(([hh]) => hh >= s.from && hh < s.to).map(([, x]) => x));
        return [s.key, { value: round(v), low: round(v * lowM), high: round(v * highM) }];
      }));
      if (out.length === 0) {
        const qShape = shapeFor(quarterly, iso, { skip });
        day.quarters = qShape
          ? [...qShape.shares].map(([min, s]) => ({ min, value: Math.round(value * s * 10) / 10 }))
          : quartersFromHours(new Map([...shape.shares].map(([hh, s]) => [hh, value * s]))).map((q) => ({ min: q.min, value: Math.round(q.value * 10) / 10 }));
        day.quartersFrom = qShape ? 'orders' : 'hours';
      }
    }
    out.push(day);
  }
  // Weeks (Monday to Sunday) that the forecast fully covers.
  const weeks = [];
  for (let i = 0; i + 6 < out.length; i++) {
    if (WEEKDAYS.indexOf(out[i].weekday) !== 1) continue;
    const part = out.slice(i, i + 7);
    weeks.push({ start: part[0].iso, value: sum(part.map((d) => d.value)), low: sum(part.map((d) => d.low)), high: sum(part.map((d) => d.high)), note: 'Range adds up each day’s range, so it’s wider than a week usually swings.' });
  }
  return {
    engine: ENGINE, version: VERSION, model: solo ?? (model === 'v2' ? 'v2' : 'v1'), metric, ready: true, through, today,
    history: { days: last + 1, from: D[0].iso, withHours: hourly.size, withQuarters: quarterly.size, sources: [...new Set(history.map((d) => d.source))] },
    learned: { rain: learned.rain, rainSeen: learned.rainSeen, pickupPairs: learned.pickupPairs },
    days: out, weeks,
  };
}

/**
 * Re-forecast the rest of today from the covers (or sales) so far. The pace
 * counts for more as more of the day's usual business is in; kappa sets how
 * fast (from backtestHours, else a middle setting).
 * @param {{ value: number, low: number, high: number, hours: { hour: number, value: number }[] | null }} day  today’s forecast
 * @param {Map<number, number> | Record<number, number> | number} soFar  actual by hour (complete hours), or a total since fromHour
 * @param {{ nowHour: number, fromHour?: number, kappa?: number, q?: number[] | null }} opt
 */
export function reforecast(day, soFar, { nowHour, fromHour = 0, kappa = 0.1, q = null }) {
  if (!day?.hours?.length) return null;
  const get = (h) => (soFar instanceof Map ? soFar.get(h) : soFar?.[h]) ?? 0;
  const before = day.hours.filter((x) => x.hour >= fromHour && x.hour < nowHour), after = day.hours.filter((x) => x.hour >= nowHour);
  // soFar is covers by hour, or one total since fromHour (a manager's count).
  const A = typeof soFar === 'number' ? soFar : sum(before.map((x) => get(x.hour)));
  const E = sum(before.map((x) => x.value));
  const share = day.value > 0 ? E / day.value : 0;
  const w = share / (share + kappa || 1);
  const factor = ((A + 1) / (E + 1)) ** w;
  const rest = after.map((x) => ({ hour: x.hour, value: Math.round(x.value * factor) }));
  const R = sum(rest.map((x) => x.value));
  const qq = q ?? [1 - (1 - day.low / Math.max(1, day.value)) * (1 - share), 1 + (day.high / Math.max(1, day.value) - 1) * (1 - share)];
  return {
    soFar: A, expectedSoFar: Math.round(E), pace: E > 0 ? Math.round((A / E - 1) * 100) : null, trust: Math.round(w * 100),
    rest, restTotal: R, restLow: Math.round(R * qq[0]), restHigh: Math.round(R * qq[1]),
    total: A + R, low: A + Math.round(R * qq[0]), high: A + Math.round(R * qq[1]),
  };
}

/**
 * What's moving a day's number, in plain words, biggest first: the usual
 * day, the room's recent trend against it, then each adjustment (holiday,
 * event, weather, bookings, closure), and what isn't on file yet. pct is the
 * change each one makes; null when it makes none.
 */
function drivers({ weekday, usual, base, adj, wx, book, metric, round }) {
  const unit = metric === 'covers' ? 'covers' : 'sales';
  const items = [];
  if (usual != null && usual > 0) {
    const pct = Math.round((base / usual - 1) * 100);
    items.push({
      key: 'trend', pct: Math.abs(pct) >= 1 ? pct : 0, source: 'learned',
      label: Math.abs(pct) < 1 ? `In line with a usual ${weekday}` : `Recent weeks running ${Math.abs(pct)}% ${pct > 0 ? 'above' : 'below'} a usual ${weekday}`,
    });
  }
  for (const a of adj) {
    const pct = a.mult === 0 ? -100 : Math.round((a.mult - 1) * 100);
    items.push({ key: a.kind, pct: a.source === 'none' ? null : pct, source: a.source, label: a.label });
  }
  const has = (k) => adj.some((a) => a.kind === k);
  if (!has('holiday') && !has('event') && !has('closed')) items.push({ key: 'event', pct: null, source: 'none', label: 'No holiday or event on file' });
  if (!wx) items.push({ key: 'weather', pct: null, source: 'none', label: 'No weather on file for this day' });
  else if (!has('weather')) items.push({ key: 'weather', pct: 0, source: wx.source, label: wx.rainIn >= 0.1 ? 'Rain forecast' : `Dry${wx.tempF != null ? `, ${wx.tempF}°F` : ''}: no effect` });
  if (metric === 'covers' && !book) items.push({ key: 'reservations', pct: null, source: 'none', label: 'No bookings on file' });
  const rank = (x) => (x.pct == null ? -1 : Math.abs(x.pct));
  return { usual: usual == null ? null : round(usual), unit, items: items.sort((a, b) => rank(b) - rank(a)) };
}

/* ------------------------------------------------------------- signals */

export const RAIN_MIN = 5;
/**
 * What a manager entered or a feed sent, cleaned:
 *  events [{ date, name, lift? (% they expect), by? }], closures [date],
 *  weather [{ date, rainIn, tempF?, source }], reservations [{ date, covers, asOf, source }].
 */
export function normalizeSignals(s = {}) {
  const arr = (x) => (Array.isArray(x) ? x : []);
  const n = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  return {
    events: arr(s.events).filter((e) => isIso(e?.date) && typeof e.name === 'string' && e.name.trim()).map((e) => ({ date: e.date, name: e.name.trim(), lift: n(e.lift), by: e.by ?? null })),
    closures: arr(s.closures).filter(isIso),
    weather: arr(s.weather).filter((w) => isIso(w?.date) && n(w.rainIn) != null).map((w) => ({ date: w.date, rainIn: n(w.rainIn), tempF: n(w.tempF), source: w.source ?? 'manual' })),
    reservations: arr(s.reservations).filter((r) => isIso(r?.date) && n(r.covers) != null && isIso(r.asOf)).map((r) => ({ date: r.date, covers: Math.round(n(r.covers)), asOf: r.asOf, source: r.source ?? 'manual' })),
    capacity: arr(s.capacity).filter((c) => isIso(c?.date)).map((c) => ({ date: c.date, service: c.service === 'lunch' || c.service === 'dinner' ? c.service : null, soldOut: !!c.soldOut, turnedAway: n(c.turnedAway) == null ? null : Math.max(0, Math.round(n(c.turnedAway))), source: c.source ?? 'manual' })),
  };
}

/**
 * The day-level knowledge a manager's signals carry, as buildDays reads it:
 * named events, closures, and sold-out days (turned-away guests added to the
 * day's demand; a sellout with no count marks the day as a floor on demand).
 */
export function dayContext(sig) {
  const special = new Map(sig.events.map((e) => [e.date, { kind: 'event', key: `event:${e.name.toLowerCase()}`, label: e.name }]));
  const capacity = new Map();
  for (const c of sig.capacity || []) {
    const x = capacity.get(c.date) ?? { soldOut: false, turnedAway: null };
    x.soldOut = x.soldOut || c.soldOut;
    if (c.turnedAway != null) x.turnedAway = (x.turnedAway ?? 0) + c.turnedAway;
    capacity.set(c.date, x);
  }
  return { special, closed: new Set(sig.closures), capacity };
}

/** What the room's own past says rain and bookings are worth. */
function learnSignals(D, last, sig, history) {
  const idx = new Map(D.map((d, i) => [d.iso, i]));
  const ratioAt = (iso) => {
    const i = idx.get(iso);
    if (i == null || i > last || D[i].v == null) return null;
    const base = sameWeekday(D, i - 1, i, 8);
    return base.length >= 3 ? D[i].v / median(base) : null;
  };
  const wet = [], dry = [];
  for (const w of sig.weather) { const r = ratioAt(w.date); if (r != null && !D[idx.get(w.date)].skip) (w.rainIn >= 0.1 ? wet : dry).push(r); }
  let rain = null;
  if (wet.length >= RAIN_MIN && dry.length >= 3 * RAIN_MIN) {
    const e = median(wet) / median(dry);
    rain = { mult: Math.exp(Math.log(e) * (wet.length / (wet.length + 5))), seen: wet.length };
  }
  const actual = new Map(history.map((d) => [d.iso, d.covers]));
  const pairs = sig.reservations.filter((r) => actual.get(r.date) > 0 && r.covers > 0).map((r) => ({ lead: daysBetween(r.asOf, r.date), ratio: actual.get(r.date) / r.covers }));
  const bucket = (l) => (l <= 1 ? 0 : l <= 3 ? 1 : l <= 7 ? 2 : 3);
  return {
    rain, rainSeen: wet.length, pickupPairs: pairs.length,
    pickup: (lead) => {
      const p = pairs.filter((x) => bucket(x.lead) === bucket(lead));
      return p.length >= 6 ? { mult: median(p.map((x) => x.ratio)), seen: p.length } : null;
    },
  };
}

export { METHODS };
