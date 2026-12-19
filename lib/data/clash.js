// Fixes that must not go on one plan together (engine pass, 2026-12-10).
//
// The plan (choosePlan in model.js) takes findings best value per manager-hour
// first. Two of them clash when:
//   - one says it covers the same dollars as the other (`overlaps`: a labor
//     share finding and a window trim are the same hours, counted twice), or
//   - both change the same dish (a price move and a plate rework at once: the
//     money is not additive and no test could tell them apart), or
//   - both take server hours off the same day and hours.
// The second of a clashing pair is left off the plan and says why (`clash`);
// it is still shown, and comes back the moment the first is done or set aside.
// The sample's written findings have no clashing pair, so its plans are unchanged.
//
// Pure.

const dishesOf = (c) => new Set([c.item, ...(Array.isArray(c.items) ? c.items : [])].filter(Boolean));
const windowOf = (c) => (Array.isArray(c.days) && Number.isFinite(c.from) && Number.isFinite(c.to) ? c : null);

/**
 * Why two findings can't both be on a plan, or null.
 * @param {any} a @param {any} b
 * @returns {string | null}
 */
export function clashOf(a, b) {
  if (!a || !b || a.id === b.id) return null;
  if ((Array.isArray(a.overlaps) && a.overlaps.includes(b.id)) || (Array.isArray(b.overlaps) && b.overlaps.includes(a.id))) {
    return 'It covers the same dollars as a fix already on the plan, so both would count them twice.';
  }
  const da = dishesOf(a), db = dishesOf(b);
  if ([...da].some((x) => db.has(x))) return 'It changes the same dish as a fix already on the plan. One change at a time, so the result can be read.';
  const wa = windowOf(a), wb = windowOf(b);
  if (wa && wb && wa.days.some((x) => wb.days.includes(x)) && wa.from < wb.to && wb.from < wa.to) {
    return 'It takes the same server hours as a fix already on the plan.';
  }
  return null;
}

/**
 * The first finding on `chosen` that `c` clashes with, and why; or null.
 * @param {any} c @param {any[]} chosen
 */
export function clashWith(c, chosen) {
  for (const x of chosen) {
    const why = clashOf(c, x);
    if (why) return { with: x.id, title: x.title, why };
  }
  return null;
}

/* ------------------------------------------------------------------ live tests
   A change that touches what a running test measures (same lever, and the same
   day and service when the test names them) would change the test's own
   result. It is never hidden: the card says so, and approving it leaves that
   day out of the test (the test reads one fewer day, never a mixed one). */
const DAY_NAME = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };
const norm = (s) => String(s || '').toLowerCase().replace(/^labour$/, 'labor');

/**
 * The running test a change would touch, or null.
 * @param {{ lever: string, day?: string, meal?: string } | null | undefined} scope  what the change touches
 * @param {any[]} proofs  the room's test records (outcome 'testing' is running)
 * @returns {null | { id: string, title: string, closes: string | null, say: string, short: string }}
 */
export function liveTestClash(scope, proofs) {
  if (!scope || !scope.lever || !Array.isArray(proofs)) return null;
  const t = proofs.find((p) => p.outcome === 'testing' && p.scope && norm(p.scope.lever) === norm(scope.lever)
    && (!p.scope.day || !scope.day || p.scope.day === scope.day)
    && (!p.scope.meal || !scope.meal || p.scope.meal === scope.meal));
  if (!t) return null;
  const when = [t.scope.day && DAY_NAME[t.scope.day], t.scope.meal].filter(Boolean).join(' ') || 'This';
  return {
    id: t.id, title: t.title, closes: t.closes ?? null,
    short: `${when} is in a test`,
    say: `“${t.title}” runs${t.closes ? ` until ${t.closes}` : ''}. Doing this tonight changes what that test measures, so tonight is left out of the test if you go ahead.`,
  };
}
