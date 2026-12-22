/**
 * The live platform's proof loop, in the browser. A line-for-line port of the
 * monorepo's estimator (packages/engine/src/verification/effect.ts) and the
 * pilot's window rules, so the demo shows what the real platform computes
 * today rather than the finished product.
 *
 * Per checkpoint i the improvement-signed effect, in metric units, is
 *   d_i = s × (observed_i − baseline) − s × controlDelta_i
 * with s = +1 when up is better, −1 when down is better. With control
 * readings that is difference-in-differences (against a matched comparison)
 * or guest-adjusted (against what the week's guests would predict, `comparison:
 * 'guests'`); without, a before/after against the frozen baseline. What gets booked is the lower bound of a
 * two-sided 90% Student-t interval, in whole cents a week, never below $0.
 *
 * Pure JS (no React): screens and tests import it.
 */

/** Two-sided 90% Student-t critical values, df = 1…30. */
const T90 = [
  6.314, 2.92, 2.353, 2.132, 2.015, 1.943, 1.895, 1.86, 1.833, 1.812, 1.796, 1.782, 1.771, 1.761,
  1.753, 1.746, 1.74, 1.734, 1.729, 1.725, 1.721, 1.717, 1.714, 1.711, 1.708, 1.706, 1.703, 1.701,
  1.699, 1.697,
];
export function t90(df) {
  if (df < 1) return Number.POSITIVE_INFINITY;
  return T90[Math.min(df, 30) - 1] ?? 1.645;
}

/**
 * @param {{ baselineValue: number, targetDirection: 'up' | 'down', centsPerUnitWeek: number | null,
 *           checkpoints: { observedValue: number, controlDelta?: number | null }[], comparison?: 'matched' | 'guests' }} inputs
 */
export function measureEffect(inputs) {
  const { checkpoints, centsPerUnitWeek } = inputs;
  const n = checkpoints.length;
  if (centsPerUnitWeek === null || !Number.isFinite(centsPerUnitWeek) || n === 0) {
    return { method: 'unmeasured', n, pointUnits: 0, lowUnits: 0, highUnits: 0, pointCents: 0, lowCents: 0, highCents: 0, bookableWeeklyCents: 0 };
  }
  const sign = inputs.targetDirection === 'up' ? 1 : -1;
  const withControl = checkpoints.every((c) => c.controlDelta != null);
  /* Which comparison the control readings came from: the matched one (other dishes) or the guests who came (readers.js guestFit). */
  const compared = inputs.comparison === 'guests' ? 'guest_adjusted' : 'diff_in_diff';
  const d = checkpoints.map((c) => sign * (c.observedValue - inputs.baselineValue) - (withControl ? sign * (c.controlDelta ?? 0) : 0));
  const mean = d.reduce((s, x) => s + x, 0) / n;
  // One checkpoint has no spread to measure: book nothing rather than guess.
  const half = n < 2 ? Number.POSITIVE_INFINITY : t90(n - 1) * Math.sqrt(d.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1) / n);
  const lowUnits = mean - half;
  const highUnits = mean + half;
  const cents = (u) => (Number.isFinite(u) ? Math.round(u * centsPerUnitWeek) : 0);
  const lowCents = Number.isFinite(lowUnits) ? cents(lowUnits) : 0;
  return {
    method: withControl ? compared : 'before_after',
    n, pointUnits: mean, lowUnits, highUnits,
    pointCents: cents(mean), lowCents, highCents: cents(highUnits),
    bookableWeeklyCents: Math.max(0, lowCents),
  };
}

export const METHOD_LABEL = {
  before_after: 'Before/after against the frozen baseline',
  diff_in_diff: 'Difference-in-differences against matched controls',
  unmeasured: 'Not measured yet',
  /* Against what the guests who came would have predicted, from the room's own weeks before the test (readers.js guestFit). */
  guest_adjusted: 'Against what this many guests (or orders, where guests aren’t counted) would predict, from your own weeks before the test',
  /* The alternating-day test at one restaurant (lib/data/switchback.js): its On days against matching Off days picked ahead of time. */
  switchback: 'Alternating days at this restaurant',
};

/** Gate 1's floor: a move counts once it is at least 5% of the baseline. */
export const MAGNITUDE_FLOOR_PCT = 5;
/** Gate 1 also needs at least 5 services compared at the last checkpoint. */
export const MIN_SERVICES = 5;
/**
 * The services a checkpoint week needs for a room open `openDays` days a week
 * (founder's decision D2, 2026-12-02: a share of the room's open days). The
 * share is the old rule's, 5 of 7, rounded up: 7 or 6 open days need 5, 5
 * need 4, 4 and 3 need 3, 2 need 2, 1 needs 1. Unknown open days: 5, as
 * before. Frozen on the test when it starts.
 */
export function minServicesFor(openDays) {
  if (!Number.isInteger(openDays) || openDays < 1 || openDays > 7) return MIN_SERVICES;
  return Math.max(1, Math.ceil((openDays * MIN_SERVICES) / 7));
}

/** Improvement-signed move at one checkpoint, as % of the baseline (null when the baseline is missing or zero: unknown, never a zero denominator). */
export function checkpointDeltaPct(pilot, c) {
  if (!Number.isFinite(pilot.baseline) || pilot.baseline === 0 || !Number.isFinite(c.observed)) return null;
  return (pilot.sign * (c.observed - pilot.baseline) / Math.abs(pilot.baseline)) * 100;
}

const finitePos = (x) => typeof x === 'number' && Number.isFinite(x) && x > 0;

/**
 * Which guardrails each lever's test must read (founder's decision D1,
 * 2026-12-02: a written list per lever). `required`: no reading makes the
 * test wait and book nothing. `watched`: checked whenever the room has a
 * reading, and a breach still fails or reverses the test, but a room that
 * does not collect it is not held up. The list is frozen on the test when it
 * starts; a test started before this table keeps both as required.
 */
export const LEVER_GUARDS = {
  /* Fewer server-hours can slow the floor and lower what guests spend: both must be read. */
  labour: { required: ['avgCheck', 'turn'], watched: [] },
  /* Less overtime trims hours at the edges of a shift: spend must hold; turn time is watched. */
  overtime: { required: ['avgCheck'], watched: ['turn'] },
  /* Tighter voids, comps and discounts happen at the register: spend must hold; turn time is watched. */
  void_comp: { required: ['avgCheck'], watched: ['turn'] },
  /* A price or menu change shows up in what guests spend: it must hold; turn time is watched. */
  menu_margin: { required: ['avgCheck'], watched: ['turn'] },
  mix: { required: ['avgCheck'], watched: ['turn'] },
  /* Turn time is the thing being measured, so it cannot also be its own guardrail: spend must hold. */
  turns: { required: ['avgCheck'], watched: [] },
  /* Paying less for the same item in the same unit changes nothing a guest sees: the supplier's other prices are inside the figure itself (supplier-test.js). */
  supplier: { required: [], watched: [] },
  /* An offer or a faster table can bring cheaper checks all day: spend must hold. */
  hours: { required: ['avgCheck'], watched: ['turn'] },
  /* Lost delivery orders are inside the figure itself (channel-test.js); the dining room is not touched. */
  delivery: { required: [], watched: [] },
};
const ALL_GUARDS = ['avgCheck', 'turn'];
export const GUARD_LIMITS = Object.freeze({ avgCheck: { label: 'Average check', maxDropPct: 5 }, turn: { label: 'Turn time', maxRisePct: 15 } });

/**
 * How far this room's average check falls in an ordinary week, as the percent
 * drop its guardrail allows. A flat 5% failed 5 of 14 plain stretches at a real
 * full-service room with nothing changed (audit, 2026-12-22): its check moves
 * more than that by itself. The limit is twice the room's usual week-to-week
 * swing against the four weeks before, never tighter than 5% and never looser
 * than AVG_CHECK_MAX_PCT, read only from weeks before the test and frozen with
 * it. Too few weeks to know the swing keeps 5%.
 * @param {{ weekEnd: string, value: number }[]} series the room's weekly average check @param {string} before the test's start
 */
export const AVG_CHECK_MAX_PCT = 12;
export function avgCheckLimit(series, before) {
  const flat = GUARD_LIMITS.avgCheck.maxDropPct;
  const xs = series.filter((p) => p.weekEnd <= before && p.value > 0).map((p) => p.value);
  const drops = xs.slice(4).map((x, i) => { const base = (xs[i] + xs[i + 1] + xs[i + 2] + xs[i + 3]) / 4; return ((base - x) / base) * 100; });
  if (drops.length < 6) return flat;
  const mid = (list) => { const s = [...list].sort((a, b) => a - b); const h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
  const m = mid(drops);
  const swing = 1.4826 * mid(drops.map((x) => Math.abs(x - m)));
  return Math.round(Math.min(AVG_CHECK_MAX_PCT, Math.max(flat, 2 * swing)) * 10) / 10;
}
/** The guardrail limits a test is held to: the shared ones, with the average-check drop it froze when it started. */
export const limitsFor = (guard) => (Number.isFinite(guard?.avgDropPct) ? { ...GUARD_LIMITS, avgCheck: { ...GUARD_LIMITS.avgCheck, maxDropPct: guard.avgDropPct } } : GUARD_LIMITS);
/** A lever's guardrail list; a lever with no entry gets every guardrail as required (the strict rule). */
export const guardsFor = (lever) => LEVER_GUARDS[lever] ?? { required: ALL_GUARDS, watched: [] };

/**
 * Weekly guardrail readings against the limits set at the first window.
 * A required guardrail with no baseline or no reading that week is `missing`:
 * it is not a pass (nothing was observed) and not a breach (nothing was
 * observed either). The caller waits for the reading. A watched guardrail
 * with no reading is `waived` (shown, never counted as checked).
 */
export function guardrailCheck(pilot, week, breach = false) {
  const g = pilot.guardrails;
  const required = Array.isArray(g.required) ? g.required : ALL_GUARDS;
  const watched = Array.isArray(g.watched) ? g.watched.filter((k) => !required.includes(k)) : [];
  const r = g.weekly[Math.min(week, g.weekly.length - 1)] || {};
  const row = (key, spec, base, now, unit, limit, pass) => {
    const none = !finitePos(base) || !(typeof now === 'number' && Number.isFinite(now));
    const need = required.includes(key);
    const pct = none ? null : ((now - base) / base) * 100;
    return { key, label: spec.label, base: finitePos(base) ? base : null, now: none ? null : now, pct, limit: need ? limit : `${limit} (checked when you have readings)`, required: need, missing: none, waived: none && !need, ok: !none && pass(pct), unit };
  };
  const avgCheck = breach && finitePos(g.avgCheckBase) ? Math.round(g.avgCheckBase * 0.93 * 100) / 100 : r.avgCheck;
  const rows = [
    row('avgCheck', g.avgCheck, g.avgCheckBase, avgCheck, '$', `may not fall more than ${g.avgCheck.maxDropPct}%`, (pct) => pct > -g.avgCheck.maxDropPct),
    row('turn', g.turn, g.turnBase, r.turn, 'min', `may not rise more than ${g.turn.maxRisePct}%`, (pct) => pct < g.turn.maxRisePct),
  ].filter((x) => required.includes(x.key) || watched.includes(x.key));
  const missing = rows.some((x) => x.required && x.missing);
  return { rows, missing, ok: rows.every((x) => x.ok || x.waived), breached: rows.some((x) => !x.missing && !x.ok) };
}

/**
 * After a result verifies, does the saving itself still show? (Value-engine
 * fit check, 2026-12-15: the weekly re-check read only the guardrails, so a
 * saving that crept back kept accruing.) The latest week after the close is
 * read the way the test read its weeks: against the frozen baseline, net of
 * the comparison when the test had one. A week that keeps less than
 * SLIP_SHARE of the weekly amount booked has slipped: no new savings accrue
 * until a later week holds again. The result itself is never changed here.
 *
 * `comparison`: true when the test was measured against a comparison, so a
 * week with no comparison reading is unread (never judged on another basis).
 */
export const SLIP_SHARE = 0.5;
/**
 * @param {{ baseline: number, direction: string, centsPerUnitWeek: number, bookedCents: number, observed?: number|null, controlDelta?: number|null, comparison?: boolean }} w
 * @returns {{ status: 'holds'|'slipped'|'unread'|'none', units: number|null, bookedUnits: number|null }}
 */
export function holdCheck({ baseline, direction, centsPerUnitWeek, bookedCents, observed, controlDelta = null, comparison = false }) {
  const bookedUnits = finitePos(centsPerUnitWeek) && finitePos(bookedCents) ? bookedCents / centsPerUnitWeek : null;
  if (bookedUnits == null || !Number.isFinite(baseline)) return { status: 'none', units: null, bookedUnits };
  if (!Number.isFinite(observed) || (comparison && !Number.isFinite(controlDelta))) return { status: 'unread', units: null, bookedUnits };
  const sign = direction === 'up' ? 1 : -1;
  const units = sign * (observed - baseline) - (Number.isFinite(controlDelta) ? sign * controlDelta : 0);
  return { status: units >= SLIP_SHARE * bookedUnits ? 'holds' : 'slipped', units, bookedUnits };
}

/** What a closed window found. Kept apart from its lifecycle status: 'rejected' alone doesn't say why. */
export const VERDICT = {
  verified: 'Verified: the cautious end of the measured effect is above zero and every check passed.',
  inconclusive: 'Inconclusive: the measured range includes zero, so nothing is booked.',
  no_effect: 'No measurable effect: the move was not big and steady enough to count.',
  guardrail_failed: 'A guardrail was outside its limit during the window.',
  /* Real-sales placebo (2026-12-10, 24 stores, no change made): before/after called 15-18% of plain windows a win. */
  no_comparison: 'Moved, but not proven: with nothing to compare against, a busy or quiet stretch looks the same.',
};

/**
 * The window as the daily proof loop sees it on a given day since Start.
 * Days 0–28 run the window; day 35 is the first weekly reverification after
 * it closes.
 *
 * Verified needs every gate, including a finite lower bound above zero at the
 * documented 90% level. A range that includes zero is inconclusive; missing
 * checkpoints or guardrail readings make the window wait with a reason. Booked
 * cents are zero for anything but verified.
 * @param {object} pilot the room's seed.pilot
 * @param {{ day: number, controls?: boolean, breach?: boolean, feedFailing?: boolean }} opts
 */
export function windowState(pilot, { day, controls = false, breach = false, feedFailing = false }) {
  const recorded = pilot.checkpoints.filter((c) => c.day <= day);
  const effect = measureEffect({
    baselineValue: pilot.baseline,
    targetDirection: pilot.direction,
    centsPerUnitWeek: pilot.centsPerUnitWeek,
    checkpoints: recorded.map((c) => ({ observedValue: c.observed, controlDelta: controls ? c.controlDelta : null })),
    comparison: pilot.comparison,
  });
  const deltas = recorded.map((c) => checkpointDeltaPct(pilot, c));
  const trailing = deltas.slice(-2);
  const last = recorded[recorded.length - 1];
  const closed = day >= pilot.windowDays;
  const week = Math.floor(day / 7);
  const needed = pilot.windowDays / pilot.checkpointEvery;
  const baselineKnown = Number.isFinite(pilot.baseline) && pilot.baseline !== 0;
  const minServices = Number.isInteger(pilot.minServices) && pilot.minServices >= 1 ? Math.min(pilot.minServices, MIN_SERVICES) : MIN_SERVICES;
  /* The verdict uses the readings up to the close; a breach after it is the weekly reverification's to catch. */
  const guardAtClose = guardrailCheck(pilot, Math.min(week, pilot.windowDays / 7), false);
  const guard = guardrailCheck(pilot, week, breach && day > pilot.windowDays);
  const services = last && Number.isFinite(last.services) ? last.services : null;
  const lowerAboveZero = Number.isFinite(effect.lowUnits) && effect.lowUnits > 0 && effect.bookableWeeklyCents > 0;
  const pct = (x) => (x == null ? 'unknown' : `${x.toFixed(1)}%`);
  const gates = [
    {
      key: 'magnitude', label: 'Moved enough, for long enough',
      ok: baselineKnown && trailing.length === 2 && trailing.every((x) => x != null && x >= MAGNITUDE_FLOOR_PCT) && services != null && services >= minServices,
      pending: trailing.length < 2,
      detail: !baselineKnown ? 'no baseline to compare against' : trailing.length < 2 ? `${recorded.length} of 2 checkpoints needed` : `last two moves ${trailing.map(pct).join(' and ')} vs a ${MAGNITUDE_FLOOR_PCT}% floor · ${services == null ? 'services not counted' : `${services} services (needs ${minServices})`}`,
    },
    {
      key: 'interval', label: 'The cautious end is above zero',
      ok: lowerAboveZero, pending: recorded.length < 2,
      detail: recorded.length < 2 ? 'needs two checkpoints to measure a range' : lowerAboveZero ? 'the low end of the 90% range is a gain' : 'the 90% range includes zero or a loss',
    },
    { key: 'data', label: 'Feed healthy through the window', ok: !feedFailing, pending: feedFailing, detail: feedFailing ? 'No new data; the window waits rather than fails' : 'Data arrived for every week' },
    {
      key: 'guardrails', label: 'No guardrail failed', ok: guardAtClose.ok, pending: guardAtClose.missing && !guardAtClose.breached,
      detail: !guardAtClose.rows.length ? 'none needed: what could go wrong is counted inside the figure itself' : guardAtClose.ok ? `${guardAtClose.rows.filter((x) => x.ok).map((x) => x.label.toLowerCase()).join(' and ')} inside ${guardAtClose.rows.filter((x) => x.ok).length === 1 ? 'its limit' : 'their limits'}` : guardAtClose.breached ? 'a guardrail is outside its limit' : `no reading yet for ${guardAtClose.rows.filter((x) => x.required && x.missing).map((x) => x.label.toLowerCase()).join(' and ')}`,
    },
    {
      key: 'compared', label: 'Compared side by side', ok: effect.method !== 'before_after' && effect.method !== 'unmeasured', pending: effect.method === 'unmeasured',
      detail: effect.method === 'before_after' ? 'no comparison: before and after only, which a busy or quiet stretch can fake' : effect.method === 'unmeasured' ? 'not measured yet' : METHOD_LABEL[effect.method],
    },
    {
      key: 'window', label: 'Watched the full window', ok: closed && recorded.length >= needed, pending: !closed || recorded.length < needed,
      detail: `day ${Math.min(day, pilot.windowDays)} of ${pilot.windowDays} · ${recorded.length} of ${needed} checkpoints`,
    },
  ];
  const gate = (k) => gates.find((g) => g.key === k);
  let status = 'running';
  let verdict = null;
  let reason = null;
  /* A feed that can't be read records no checkpoint: the proof loop retries the window rather than failing it. */
  if (feedFailing) { status = 'waiting'; reason = 'No new data has arrived for this room.'; }
  else if (closed) {
    if (recorded.length < needed) { status = 'waiting'; reason = `A week inside the window has no data (${recorded.length} of ${needed} checkpoints).`; }
    else if (guardAtClose.breached) { status = 'rejected'; verdict = 'guardrail_failed'; }
    else if (guardAtClose.missing) { status = 'waiting'; reason = gate('guardrails').detail; }
    else if (!gate('magnitude').ok) { status = 'rejected'; verdict = lowerAboveZero ? 'inconclusive' : 'no_effect'; }
    else if (!lowerAboveZero) { status = 'rejected'; verdict = 'inconclusive'; }
    /* A before/after reading is never proof: it is shown as moved, not proven, and books nothing. */
    else if (effect.method === 'before_after') { status = 'rejected'; verdict = 'no_comparison'; }
    else { status = 'verified'; verdict = 'verified'; }
    if (verdict) reason = VERDICT[verdict];
  }
  /* After a verified close, only an observed breach reverses; a week with no reading is not a breach. */
  if (status === 'verified' && guard.breached) status = 'reversed';
  const bookedCents = status === 'verified' ? effect.bookableWeeklyCents : 0;
  return { day, recorded, effect, deltas, gates, guard, status, verdict, reason, bookedCents, nextCheckpoint: pilot.checkpoints.find((c) => c.day > day) || null };
}

/* ------------------------------------------------------------------ worker and health
   The real worker's queues and schedules (apps/worker), and what /statusz
   returns. Times are UTC in the platform; shown here on the room's clock. */
export const WORKER_JOBS = [
  { queue: 'heartbeat', schedule: 'Every minute', what: 'Stamps the worker alive; /statusz turns 503 after 5 minutes without one', last: '7:14 pm' },
  { queue: 'toast-incremental-sync', schedule: 'Every 15 minutes', what: 'Pulls new orders and clock-ins from each connected Toast restaurant', last: '7:00 pm' },
  { queue: 'toast-backfill', schedule: 'On connect', what: 'Pulls 13 weeks of history once, then hands over to the incremental sync', last: 'Sep 14' },
  { queue: 'nightly-detection', schedule: 'Daily, 2:00 am', what: 'Refreshes rollups, then runs the seven detectors', last: '2:00 am' },
  { queue: 'daily-proof-loop', schedule: 'Daily, 4:00 am', what: 'Records due checkpoints and closes windows that reached day 28', last: '4:00 am' },
  { queue: 'weekly-reverification', schedule: 'Mondays, 3:00 am', what: 'Checks average check and turn time against each room\'s guardrails; a breach reverses', last: 'Mon 3:00 am' },
];

/** What /statusz returns for a group: secret-free, platform-wide counts only. */
export function statusz({ workerOk = true, rooms = 3, failing = 0 } = {}) {
  return {
    ok: workerOk,
    worker: { ok: workerOk, lastBeatAt: workerOk ? '2026-10-28T02:14:00.000Z' : '2026-10-28T02:03:00.000Z' },
    toast: { connections: rooms, failing },
  };
}

/** Toast's own error text for each way a connect check fails, as the platform shows it. */
export const TOAST_ERRORS = {
  secret: 'Toast rejected the client ID or secret. Re-copy the secret (Toast shows it once) or create new credentials.',
  host: 'Couldn’t reach that API host. Use the hostname shown on the Toast credentials page.',
  guid: 'Can’t access this restaurant: these credentials don’t cover it, or the orders or labor scope is missing.',
};
