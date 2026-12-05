/**
 * Don't count a result twice. When two changes ran in the same room in the
 * same weeks, the data can't tell which one moved the number, so when the
 * brain *learns* from them it splits the credit between them instead of
 * giving each the whole of it.
 *
 *  - `windowSpan()` the days a test window covered: from its start to its
 *    end, or WINDOW_DAYS from its start while it has no end, never past the
 *    day it is read on
 *  - `overlaps()` the pairs of tests in one room that shared days, and how
 *    many (never chained: A with B and B with C says nothing of A and C)
 *  - `creditShares()` each test's share of its own measured result for
 *    learning: full credit for the days it ran alone, and on each shared day
 *    a part in proportion to what each test running that day estimated (an
 *    equal split when none estimated anything)
 *  - `creditedPoint()` / `creditedCases()` a measured result times its share
 *  - `overlapFact()` says it in plain words for Sous
 *
 * For learning only. Nothing here touches a booked, billed or verified
 * figure, the casebook's record or a test's own read: those stay exactly as
 * measured (tests/figures.test.js pins them). Pure, no clock: the day it is
 * read on is always passed in.
 */

export const OVERLAP_VERSION = 'overlap-2';
/** How long a test window runs when it has no end yet (the usual four-week test, lib/ai/casebook.js). */
export const WINDOW_DAYS = 28;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 864e5;
const t = (iso) => Date.parse(`${iso}T00:00:00Z`);
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayOf = (v) => (typeof v === 'string' && ISO_DAY.test(v.slice(0, 10)) ? v.slice(0, 10) : null);

/**
 * The days one test covered, as ISO days. Null when it has no start, or when
 * it starts after `asOf` (it has not run yet).
 * @param {{ since?: string|null, ended?: string|null }} c a case (casesFrom)
 * @param {string} [asOf] YYYY-MM-DD, the day it is read on
 * @returns {{ from: string, to: string } | null}
 */
export function windowSpan(c, asOf) {
  const from = dayOf(c?.since);
  if (!from) return null;
  const cap = dayOf(asOf);
  if (cap && from > cap) return null;
  let to = dayOf(c?.ended) || iso(t(from) + (WINDOW_DAYS - 1) * DAY_MS);
  if (to < from) to = from;
  if (cap && to > cap) to = cap;
  return { from, to };
}

/** Every case with a span, by room, in a fixed order. */
function spansByRoom(cases, asOf) {
  const rows = (Array.isArray(cases) ? cases : [])
    .filter((c) => c && c.id != null && c.room)
    .map((c) => ({ c, span: windowSpan(c, asOf) }))
    .filter((x) => x.span)
    .sort((a, b) => String(a.c.room).localeCompare(String(b.c.room)) || a.span.from.localeCompare(b.span.from) || String(a.c.id).localeCompare(String(b.c.id)));
  const by = new Map();
  for (const x of rows) by.set(x.c.room, [...(by.get(x.c.room) ?? []), x]);
  return by;
}

const later = (a, b) => (a > b ? a : b);
const earlier = (a, b) => (a < b ? a : b);
/** Days from `from` to `to`, both counted. */
const daysIn = (from, to) => Math.round((t(to) - t(from)) / DAY_MS) + 1;

/**
 * Pairs of tests in the same room that shared at least one day, with the days
 * they shared. Pairs only: A with B and B with C never makes A with C.
 * @param {any[]} cases from casesFrom()
 * @param {string} [asOf]
 * @returns {{ ids: string[], room: string, from: string, to: string, days: number }[]}
 */
export function overlaps(cases, asOf) {
  const out = [];
  for (const [room, xs] of spansByRoom(cases, asOf)) {
    for (let i = 0; i < xs.length; i++) {
      for (let j = i + 1; j < xs.length; j++) {
        const from = later(xs[i].span.from, xs[j].span.from), to = earlier(xs[i].span.to, xs[j].span.to);
        if (from <= to) out.push({ ids: [String(xs[i].c.id), String(xs[j].c.id)], room, from, to, days: daysIn(from, to) });
      }
    }
  }
  return out;
}

/**
 * Each test's share of its measured result, for learning. A test keeps full
 * credit for every day it ran alone; only the days it shared are split, day
 * by day, between the tests running that day, by what each estimated
 * (|est| over that day's total), or equally when none estimated anything.
 * The share is the credit it kept over its own days, so a test that shared
 * one day of 28 keeps nearly all of it, and tests that never shared a day
 * never touch each other's credit. `with` names the tests it shared days with.
 * @param {any[]} cases from casesFrom()
 * @param {string} [asOf]
 * @returns {Record<string, { share: number, with: string[] }>}
 */
export function creditShares(cases, asOf) {
  const out = {};
  for (const [, xs] of spansByRoom(cases, asOf)) {
    const w = (c) => (Number.isFinite(c.est) ? Math.abs(c.est) : 0);
    for (const x of xs) {
      const own = daysIn(x.span.from, x.span.to);
      const others = xs.filter((y) => y !== x && y.span.from <= x.span.to && y.span.to >= x.span.from);
      let kept = own;
      if (others.length) {
        // Walk only the days some other test also ran on; every other day is the test's own.
        const edges = new Set();
        for (const y of others) { edges.add(later(y.span.from, x.span.from)); edges.add(iso(t(earlier(y.span.to, x.span.to)) + DAY_MS)); }
        const cuts = [...edges].filter((d) => d >= x.span.from && d <= iso(t(x.span.to) + DAY_MS)).sort();
        for (let k = 0; k + 1 < cuts.length; k++) {
          const from = cuts[k], to = iso(t(cuts[k + 1]) - DAY_MS);
          const on = others.filter((y) => y.span.from <= from && y.span.to >= from);
          if (!on.length) continue;
          const all = [x, ...on];
          const total = all.reduce((s, y) => s + w(y.c), 0);
          const mine = total > 0 ? w(x.c) / total : 1 / all.length;
          kept -= daysIn(from, to) * (1 - mine);
        }
      }
      out[String(x.c.id)] = { share: own > 0 ? kept / own : 1, with: others.map((y) => String(y.c.id)) };
    }
  }
  return out;
}

/**
 * A case's measured result times its share of the credit. Null when nothing
 * was measured; the whole result when the case has no share on record.
 * @param {{ id: any, point?: number|null }} c
 * @param {ReturnType<typeof creditShares>} shares
 */
export function creditedPoint(c, shares) {
  if (!c || !Number.isFinite(c.point)) return null;
  const s = shares?.[String(c.id)]?.share;
  return c.point * (Number.isFinite(s) ? s : 1);
}

/**
 * The cases with their measured results (point, lo, hi) credited, for
 * learning only: each gets `share` and `with`. The same array comes back when
 * nothing overlapped. Never feed this to the casebook's record, billing or
 * the verified record: those keep what was measured.
 * @param {any[]} cases @param {string} [asOf]
 */
export function creditedCases(cases, asOf) {
  const list = Array.isArray(cases) ? cases : [];
  const shares = creditShares(list, asOf);
  if (!Object.values(shares).some((s) => s.share !== 1)) return list;
  const mul = (v, s) => (Number.isFinite(v) ? v * s : v);
  return list.map((c) => {
    const s = shares[String(c?.id)];
    if (!s || s.share === 1) return c;
    return { ...c, point: mul(c.point, s.share), lo: mul(c.lo, s.share), hi: mul(c.hi, s.share), share: s.share, with: s.with };
  });
}

const COUNT = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const countWord = (n) => COUNT[n] || String(n);

/**
 * What Sous says about overlapping tests. Null when none overlapped.
 * @param {ReturnType<typeof overlaps>} clusters
 * @param {string} [roomName]
 */
export function overlapFact(clusters, roomName = 'this room') {
  const list = Array.isArray(clusters) ? clusters.filter((k) => k?.ids?.length > 1) : [];
  if (!list.length) return null;
  const tests = new Set(list.flatMap((k) => k.ids)).size;
  const say = `${countWord(tests)} of your tests ran in the same weeks. I split the credit between them when I learn, so ${tests === 2 ? 'neither' : 'none'} counts twice.`;
  return {
    id: 'learn:overlap', topic: 'track', label: 'Changes that overlapped', go: 'consultants',
    text: `${say} This changes what I learn only. It never changes a booked or billed result, or what a test measured at ${roomName}.`,
    say,
    todo: 'Start one change at a time in a room when you can.',
    claim: undefined,
  };
}
