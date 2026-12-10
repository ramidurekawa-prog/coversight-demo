// The plan's odds learn from this restaurant's own tests (engine pass, 2026-12-10).
//
// Every finding carries `p`, the chance it verifies, which with its worth,
// how long it lasts and the manager time it takes ranks the plan (worth x p x
// lasting / hours, model.js). A detector's p is a planning assumption. Once a
// real room has closed tests of a kind (the test lever a finding names:
// labour, overtime, void_comp, turns, menu_margin), p moves toward what those
// tests showed: verified ones count as verifying, rejected and reversed ones
// as not, read as a beta-binomial with the detector's own p worth ODDS_PRIOR
// tests. Only from ODDS_MIN closed tests of that kind; running, waiting and
// stopped tests teach nothing.
//
//  - Only a room on its own data learns (`room.ownBase`). The sample and every
//    sample copy keep their written odds byte for byte, whatever tests a
//    visitor starts.
//  - It changes the order and the expected value only. A bookable rate, a
//    verified figure and every booked dollar are untouched (CLAUDE.md:
//    verified rates are frozen).
//  - The server (server/dataset.ts) and the browser (components/engine.js)
//    both call applyOdds on the same dataset and windows, so every page and
//    Sous read one number.
//
// Pure.

/** How many tests the detector's own odds count as. */
export const ODDS_PRIOR = 4;
/** Closed tests of a kind before its odds move at all. */
export const ODDS_MIN = 3;
export const ODDS_VERSION = 'odds-1';

const VERIFIES = new Set(['verified']);
const READ = new Set(['verified', 'rejected', 'reversed']);

/**
 * Closed tests per room and test lever: { [roomId]: { [lever]: { reads, verified } } }.
 * @param {any[] | null | undefined} windows the group's test windows
 */
export function oddsTable(windows) {
  const out = {};
  for (const w of Array.isArray(windows) ? windows : []) {
    if (!w || !READ.has(w.status) || !w.roomId || !w.lever) continue;
    const r = ((out[w.roomId] ??= {})[w.lever] ??= { reads: 0, verified: 0 });
    r.reads += 1;
    if (VERIFIES.has(w.status)) r.verified += 1;
  }
  return out;
}

/**
 * A finding's odds after its kind's tests here, or null while there are too few.
 * @param {number} p the detector's own odds @param {{ reads: number, verified: number } | null | undefined} rec
 */
export function learnedP(p, rec) {
  if (!rec || !(rec.reads >= ODDS_MIN) || !Number.isFinite(p)) return null;
  return (p * ODDS_PRIOR + rec.verified) / (ODDS_PRIOR + rec.reads);
}

/**
 * The dataset with each real room's closed tests on it (`room.testRecord`),
 * for valueCandidates to read. The same object when nothing would change, so
 * a sample, or a real group with no closed tests, derives exactly as before.
 * @param {any} ds @param {any[] | null | undefined} windows
 */
export function applyOdds(ds, windows) {
  const table = oddsTable(windows);
  let out = ds;
  for (const [id, rec] of Object.entries(table)) {
    const room = ds?.rooms?.[id];
    if (!room?.ownBase || !Object.values(rec).some((r) => r.reads >= ODDS_MIN)) continue;
    if (out === ds) out = { ...ds, rooms: { ...ds.rooms } };
    out.rooms[id] = { ...room, testRecord: rec };
  }
  return out;
}

/** What in a set of windows the odds read, as one string: equal keys derive the same plan. */
export function oddsKey(windows) {
  return JSON.stringify(Object.entries(oddsTable(windows)).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([id, r]) => [id, Object.entries(r).sort()]));
}

/** "3 of 4 tests of this kind verified here", for the finding's own page and Sous. */
export function oddsNote(odds) {
  if (!odds) return null;
  const was = Math.round(odds.prior * 100), now = Math.round(odds.p * 100);
  return `${odds.verified} of ${odds.reads} tests of this kind verified here, so its chance moved from ${was}% to ${now}%.`;
}
