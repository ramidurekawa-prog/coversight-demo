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
