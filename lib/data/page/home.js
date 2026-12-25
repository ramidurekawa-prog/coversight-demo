// Home, as data. Pure: the owner's three answers and the picture behind each.
//   1. Is profit on track?      what the room kept after food and staff pay, against a normal week
//   2. What has Coversight saved? proven dollars only, day by day; what is still possible stays apart
//   3. Is everything in check?  every lever's status, and the one to do first
// then the week ahead and a timeline of every change tested.
//
// Home works nothing out for itself. Each figure is read from the page that owns it, so it can never disagree:
// Scoreboard's portfolioView (kept, its claim, what is missing, how old), Lever Check's leverSummary (the change
// against a normal week, the levers, the first move, what is saved), d.potential (the full weekly total) and
// Covercast. tests/page-home.test.js holds them together.

import { billable, bookedBetween, beforeReversal, pausedNow, utcDay } from '../billing.js';
import { dayLabel, portfolioView } from './portfolio.js';
import { SAY, windowOutcome } from './proof-words.js';
import { TEST_LEVER } from '../coverage.js';
import { LEVER_PAGE } from '../../ai/handled.js';
import { outcomeLine, problemsOf } from './home-outcome.js';
import { leverSummary } from './summary.js';
import { areaOf } from './today-brief.js';

const DAY = 864e5;
const dayN = (iso) => Math.floor(Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`) / DAY);
const isoOf = (n) => new Date(n * DAY).toISOString().slice(0, 10);
/** The claim chip each of Scoreboard's statuses is drawn with. */
const CLAIM = { observed: 'obs', calculated: 'calc', estimated: 'est', verified: 'book' };

/** "Aug 24" in the sample's records as a day number: the latest such day that isn't after `last`. */
function sampleDay(text, today, last = today) {
  const m = /([A-Z][a-z]{2}) (\d{1,2})\b/.exec(String(text || ''));
  if (!m) return null;
  const year = +isoOf(today).slice(0, 4);
  for (const y of [year + 1, year, year - 1]) {
    const t = Date.parse(`${m[1]} ${m[2]}, ${y} 00:00 UTC`);
    if (Number.isFinite(t) && t / DAY <= last) return t / DAY;
  }
  return null;
}

/* ------------------------------------------------------------------ saved, over time */
/**
 * Proven savings added up from the first day one counted to today, a point a week. The last point is the same
 * total Lever Check and the ledger show. Empty when nothing has been proven yet.
 * @returns {{ iso: string, value: number }[]}
 */
export function savedSeries(d, { windows = null, today }) {
  const at = Array.isArray(windows)
    ? (() => {
      const ws = windows.filter((w) => w.roomId === d.id && (w.status === 'verified' || w.status === 'reversed') && w.closedAt)
        .map((w) => ({ ...w, bookedCentsBeforeReversal: w.bookedCentsBeforeReversal ?? beforeReversal(w) }));
      return { from: ws.map((w) => utcDay(w.closedAt) + 1), sum: (n) => ws.reduce((t, w) => t + bookedBetween(w, 0, n + 1).cents, 0) / 100 };
    })()
    : (() => {
      const ps = d.banked.accruing.map((p) => ({ from: sampleDay(p.since, today), days: p.accrualDays || 0, perDay: p.bookable / 7 })).filter((p) => p.from != null && p.days > 0);
      return { from: ps.map((p) => p.from), sum: (n) => ps.reduce((t, p) => t + p.perDay * Math.max(0, Math.min(p.days, n - p.from)), 0) };
    })();
  if (!at.from.length) return [];
  const start = Math.min(...at.from);
  const out = [];
  for (let n = today; n > start; n -= 7) out.unshift({ iso: isoOf(n), value: at.sum(n) });
  out.unshift({ iso: isoOf(start), value: 0 });
  return out.length > 1 && out.at(-1).value > 0 ? out : [];
}

/* ------------------------------------------------------------------ every change tested, on one line of time */
const KIND = { verified: 'proven', limited: 'proven', testing: 'testing', data: 'wait', directional: 'wait', moved: 'wait', inconclusive: 'failed', reversed: 'failed' };
const ORDER = { testing: 0, proven: 1, paused: 1, wait: 2, failed: 3 };
export const TIMELINE_MAX = 6;

/**
 * Each change tested in this room as a bar: when it started, when it ended or its answer is due, and how it stands
 * in Proof's own words. A stopped test is left out, as on Proof. Open ones first, then the newest.
 */
export function testTimeline(d, { windows = null, today }) {
  const rows = [];
  const add = (id, title, outcome, from, to, extra = {}) => {
    if (from == null || !KIND[outcome]) return;
    const kind = extra.paused ? 'paused' : KIND[outcome];
    rows.push({ id, title, lever: extra.lever ?? null, kind, label: extra.paused ? 'Paused' : SAY[outcome], from: isoOf(from), to: isoOf(Math.max(from + 1, to ?? today)), due: extra.due != null ? isoOf(extra.due) : null, value: extra.value || 0 });
  };
  if (Array.isArray(windows)) {
    for (const w of windows) {
      if (w.roomId !== d.id || w.status === 'stopped' || !w.startedAt) continue;
      const day = (x) => (x ? utcDay(x) : null);
      const o = windowOutcome(w);
      /* A test is measured in days of the room's own data: the answer is due once the days left have come in. */
      const due = w.status === 'running' ? today + Math.max(1, 28 - (w.day ?? 0)) : null;
      const live = w.status === 'verified' && o === 'verified';
      add(w.id, w.title, o, live ? day(w.closedAt) : day(w.startedAt), w.status === 'running' ? due : live || w.status === 'waiting' ? today : day(w.reversedAt) ?? day(w.closedAt), { due, lever: TEST_LEVER[w.lever] ?? null, paused: live && pausedNow(w), value: live && !pausedNow(w) && billable(w) ? (w.bookedCents || 0) / 100 : 0 });
    }
  } else {
    for (const p of d.proofs) {
      const from = sampleDay(p.since, today);
      const due = p.outcome === 'testing' ? sampleDay(p.closes, today, today + 180) : null;
      const proven = p.outcome === 'verified' || p.outcome === 'limited';
      add(p.id, p.title, p.outcome, from, due ?? (proven ? today : sampleDay(p.held, today)), { due, lever: p.lever, paused: proven && p.paused, value: proven && !p.paused ? p.bookable : 0 });
    }
  }
  return rows.sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || (a.from < b.from ? 1 : -1));
}

/* ------------------------------------------------------------------ the week ahead */
/** The next seven days of sales as Covercast calls them, each beside that weekday's usual. Null without a forecast. */
export function weekAhead(cc, todayIso) {
  const days = (cc?.sales?.days || []).filter((x) => x.iso >= todayIso).slice(0, 7);
  if (days.length < 7) return null;
  const rows = days.map((x) => ({ iso: x.iso, day: x.weekday.slice(0, 3), value: x.value, low: x.low ?? null, high: x.high ?? null, usual: x.drivers?.usual ?? null }));
  const sum = (k) => (rows.every((r) => r[k] != null) ? rows.reduce((t, r) => t + r[k], 0) : null);
  const busiest = rows.reduce((a, b) => (b.value > a.value ? b : a));
  return { days: rows, total: sum('value'), usual: sum('usual'), busiest };
}

/* ------------------------------------------------------------------ where the week's money went */
/**
 * One week's sales and what they became: food, staff pay and what was kept, in whole dollars that add up. The amounts
 * are Scoreboard's own; a cost that is not in yet is a `missing` part, never a guess. Null without sales.
 */
export function moneyFlow(money, vitals) {
  const sales = money.revenue.value;
  if (!(sales > 0)) return null;
  const total = Math.round(sales), kept = money.contribution.value;
  const food = money.foodPct == null ? null : Math.round(sales * money.foodPct);
  // Whole dollars that close: staff pay takes the odd dollar rounding leaves.
  const staff = money.labourPct == null ? null : food != null && kept != null ? total - food - Math.round(kept) : Math.round(sales * money.labourPct);
  const cost = (id, name, value, v) => ({ id, name, value, share: value == null ? null : value / total, status: v?.status ?? null, change: v?.change ?? null });
  const parts = [cost('food', 'Food', food, vitals?.food), cost('staff', 'Staff pay', staff, vitals?.labour)].filter((p) => p.value != null);
  if (kept != null) parts.push({ id: 'kept', name: kept < 0 ? 'Short' : 'You kept', value: Math.round(kept), share: kept / sales, status: vitals?.kept?.status ?? null, change: vitals?.kept?.change ?? null });
  else parts.push({ id: 'missing', name: 'Not known yet', value: total - parts.reduce((t, p) => t + p.value, 0), share: null, status: null, change: null });
  return { sales: total, status: vitals?.sales?.status ?? null, change: vitals?.sales?.change ?? null, parts };
}

/* ------------------------------------------------------------------ what matters most */
/** A card on Today that one of the other two things already says. */
const saidBy = (card, { cut, page }) => (cut && card.deadline === 'today' && areaOf(card) === 'labor') || (page && (card.go === page || AREA_PAGE[areaOf(card)] === page));
const AREA_PAGE = { comps: 'controls', delivery: 'channels', stock: 'inventory' };
const minsOf = (card) => card.effort?.manager ?? card.mins ?? null;

/**
 * What to know before moving on to another page, at most three, each naming the exact thing to do. A staffing change
 * tonight has a clock on it, so it leads, as a question with what to check first; then the biggest problem (or the best move when nothing is wrong), how
 * tonight is going when there is nothing to change, and the next decision on Today. Each is said by the page that
 * owns it: Lever Check's `levers`, Today's headline and pace with Service's own `call` for `tonight` (null when
 * nothing is live), and Today's `ready` cards, never one the other two already cover.
 */
export function firstThings({ levers, tonight = null, ready = [], biggest = null }) {
  const bad = levers.levers.find((l) => l.status === 'bad');
  const out = [];
  const cut = tonight?.call?.mode === 'cut' ? tonight.call : null;
  if (cut) out.push({ id: 'cut', title: `${tonight.title}?`, mins: cut.minsLeft, check: cut.check ?? null, pace: tonight.pace, act: 'See tonight', to: 'service' });
  if (bad) out.push({ id: 'fix', title: bad.bad?.text ?? bad.name, worth: bad.fix ?? null, act: `Fix ${bad.name.toLowerCase()}`, fix: bad.fix ?? null, to: bad.go });
  else if (levers.top) out.push({ id: 'move', title: levers.top.title, worth: levers.top, act: 'Do it now', fix: levers.top.move ?? null, to: levers.top.go });
  if (tonight && !cut) out.push({ id: 'tonight', title: tonight.over ? `${tonight.headline} ${tonight.title}` : tonight.headline.replace(/\.$/, ''), pace: tonight.pace, act: 'See tonight', to: 'service' });
  const left = ready.filter((c) => !saidBy(c, { cut, page: bad?.go ?? null }));
  const next = left.find((c) => c.deadline === 'today') ?? left.find((c) => c.deadline) ?? left[0];
  // With room left, the change worth the most when it isn't the one already named, so the biggest money is never missing from the list.
  const named = bad?.fix ?? (bad ? null : levers.top);
  if (biggest?.to && biggest.value > (named?.value ?? 0) && biggest.title !== named?.title && biggest.to !== bad?.go && out.length + (next ? 1 : 0) < 3) out.push({ id: 'biggest', title: biggest.title, worth: biggest, act: 'See why', to: biggest.to });
  if (next) out.push({ id: 'today', title: next.title.replace(/^Approve:\s*(.)/i, (_, c) => c.toUpperCase()), effort: minsOf(next), more: left.length - 1, act: 'Open Today', to: 'today', card: next.id });
  return out;
}

/* ------------------------------------------------------------------ the page */
/**
 * The page's first words: how the restaurant is doing (how far profit moved, and which parts of it need fixing), and
 * over the savings, what Coversight is doing about it. The change is the one the kept figure below is shown with. Data too old to know asks for new data instead of selling anything.
 */
const usd = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const listOf = (xs) => (xs.length < 3 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
export function homeHeadline(v) {
  if (v.waiting) return { headline: 'Add your first week of sales and this page fills itself in.', outcome: null };
  const p = v.profit;
  if (v.old && p.kept == null) return { headline: `Your numbers stop at ${v.through}. Bring them up to date to see your profit.`, outcome: null };
  const was = v.old ? 'was' : 'is';
  const say = p.kept == null ? 'Your profit isn’t known yet'
    : p.change == null ? `You ${v.old ? 'made' : 'are making'} ${p.kept < 0 ? 'a loss' : 'money'}`
    : Math.abs(p.change) < 1 ? `Profit ${was} the same as ${p.normal}`
    : p.change > 0 ? `Profit ${was} up ${usd(p.change)} on ${p.normal}`
    : `Profit ${was} ${usd(-p.change)} ${p.status === 'bad' ? 'down on' : 'under'} ${p.normal}`;
  const bad = v.levers.levers.filter((l) => l.status === 'bad');
  const parts = bad.length ? ` ${bad.length === 1 ? 'One part needs' : `${bad.length} parts need`} fixing: ${listOf(bad.map((l) => l.name.toLowerCase()))}.` : '';
  const headline = `${v.old ? `In the week of ${v.period}, ${say[0].toLowerCase()}${say.slice(1)}` : say}.${parts}`;
  // Without a profit figure, finding no problems is not good news yet, so nothing is said about it.
  return { headline, outcome: p.kept == null && !v.problems.length ? null : outcomeLine(v.problems) };
}

/**
 * @param {any} row the room's row of deriveGroup(ds).rows ({ id, d, stale, … })
 * @param {{ windows?: any[] | null, matchedWeeks?: number[], now: number }} opts
 *   windows: a real group's test windows; null for the sample, which reads its own records.
 */
export function homeView(row, { windows = null, matchedWeeks = [], now }) {
  const d = row.d;
  const real = Array.isArray(windows);
  const today = Math.floor(now / DAY);
  const levers = leverSummary(d, { windows, matchedWeeks });
  const room = portfolioView({ rows: [row] }, { real, windows: windows || [], now }).rooms[0];
  const con = room.money.contribution;
  const v = levers.vitals;
  const waiting = levers.waiting;
  /* Lever Check's own words: "a normal week", or the week before when that is all there is to compare with. */
  const normal = v?.normal === 'last week' ? 'the week before' : 'a normal week';
  /* The change is said only beside the kept figure it belongs to. */
  const kept = waiting ? null : con.value;
  const pot = d.potential && d.potential.count > 0 && d.potential.value > 0.5 ? d.potential : null;
  const timeline = testTimeline(d, { windows, today });
  const out = {
    waiting, period: v?.period ?? null,
    /* More than a week behind, or gone quiet: the page says the week by its dates, never "last week". */
    old: real && (room.state === 'stale' || room.state === 'offline') && !!v?.period,
    through: room.dataThrough ? dayLabel(room.dataThrough) : null, age: room.dataAge,
    profit: {
      kept, claim: CLAIM[con.status] ?? null,
      change: kept == null || !v?.kept ? null : v.kept.change, then: kept == null || !v?.kept ? null : v.kept.then,
      status: kept == null || !v?.kept ? null : v.kept.status, normal,
      sales: waiting ? null : room.money.revenue.value, missing: con.value == null ? con.limitations[0] ?? null : null,
      series: waiting ? [] : room.money.series.map((p) => (p ? { label: p.label, value: p.contribution } : null)),
      could: kept != null && pot ? kept + pot.value : null, couldClaim: pot?.claim ?? null,
    },
    /* Lever Check's own three lines against a normal week, for the widgets that show one each. */
    vitals: kept == null && room.money.revenue.value == null ? null : { sales: v?.sales ?? null, food: v?.food ?? null, labour: v?.labour ?? null, series: waiting ? [] : room.money.series.map((p) => (p ? { label: p.label, value: p.revenue } : null)) },
    flow: waiting ? null : moneyFlow(room.money, v),
    saved: { toDate: levers.outcome.toDate, week: levers.outcome.week, tests: levers.outcome.tests, payback: levers.outcome.payback, series: savedSeries(d, { windows, today }) },
    potential: waiting ? null : pot,
    /* The biggest changes inside that total, each as its own finding values it. */
    biggest: waiting || !pot ? [] : d.candidates.filter((c) => pot.ids.includes(c.id)).sort((a, b) => b.value - a.value).slice(0, 3).map((c) => ({ id: c.id, title: c.title, value: c.value, claim: c.claim, lo: c.lo, hi: c.hi, to: LEVER_PAGE[c.lever] ?? null })),
    levers,
    timeline,
    problems: waiting ? [] : problemsOf(d, { windows, timeline }),
    today: isoOf(today),
  };
  return { ...out, ...homeHeadline(out) };
}
