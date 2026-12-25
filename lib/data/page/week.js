// The This week page, as data. Pure: the screen, the week API and the Monday
// digest all call weekView(), so the browser and the server always say the
// same thing about a week.
//
// Two sources for what's been proven:
//  - the sample group: its verification packets (d.proofs, d.banked), and
//  - a real group: its own test windows (the server's test_windows rows),
//    passed in as `windows`. A real group never shows a sample packet.
// Every dollar comes from lib/data/model.js (deriveRoom) or a window row.
//
// Words used on the page (spec §2.4):
//  - contribution: net sales − food cost − hourly labour. Not profit.
//  - run-rate: what verified changes accrue per week.
//  - accrued this week: what they actually accrued on the days of this week.

import { choosePlan, money } from '../model.js';
import { heldReason } from '../findings.js';
import { beforeReversal, bookedBetween, utcDay } from '../billing.js';
import { weekBrief } from '../weekbrief.js';
import { dataEnd } from '../readers.js';
import { holidayOn } from '../forecast/calendar.js';
import { primeDrift } from '../drift.js';
import { foodNeed } from '../food-cost.js';

export const REVIEW_KEY = 'week.review';
export const PLAN_KEY = 'week.plan';
/** How many past reviews a room keeps (the rest drop off the oldest end). */
export const REVIEW_KEEP = 26;
/** The plan shows this many actions at first (spec §7.6). */
export const PLAN_TOP = 3;
export const PLAN_MAX = 5;
export const ITEM_STATUS = ['planned', 'doing', 'done', 'dropped'];
const WINDOW_DAYS = 28;
const CHECK_EVERY = 7;
const MS_DAY = 864e5;
const CALC_VERSION = 'week/2';

const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const at = (d) => Date.parse(`${d}T00:00:00Z`);
const short = (d) => new Date(at(d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const mean = (xs) => xs.reduce((s, x) => s + x, 0) / (xs.length || 1);
const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(at(s));

/** The week the room's data ends on: its first day, last day and a label ("Oct 19 – 25"). */
export function weekOf(rows) {
  const last = rows?.[rows.length - 1];
  if (!last?.iso) return null;
  const end = iso(at(last.iso) + 6 * MS_DAY);
  const a = short(last.iso), b = short(end);
  const label = a.split(' ')[0] === b.split(' ')[0] ? `${a} – ${b.split(' ')[1]}` : `${a} – ${b}`;
  return { start: last.iso, end, label };
}

/** A room created for a real group shows the template's numbers until its own sales come in. */
export function awaitingData(room) {
  /* A room on its own data (lib/data/empty.js) is waiting only while it holds none. */
  if (room?.ownBase) return !!room.blank;
  return !!room?.profile?.awaitingData && !room.fromToast;
}

/* ------------------------------------------------------------------ comparators (spec §7.4) */
const FIELDS = ['net', 'covers', 'food', 'labour', 'earned'];
/* A figure any of the weeks doesn't hold is unknown for the average too: null is never averaged in as zero. */
const avgRow = (rows) => Object.fromEntries(FIELDS.map((k) => [k, rows.every((r) => r[k] != null) ? mean(rows.map((r) => r[k])) : null]));
/** a − b, or null when either is unknown (a room that has typed sales but no recipe costs has no food cost, not a $0 one). */
const diff = (a, b) => (a != null && b != null ? a - b : null);
const neg = (x) => (x == null ? null : -x);

/**
 * The baselines this week can be compared with. A real group's rows count
 * only when they are its own data (row.own): template weeks are never a baseline.
 */
export function comparators(rows, { matchedWeeks = [], real = false } = {}) {
  const n = rows.length;
  const usable = (r) => r && (!real || r.own);
  const opt = (id, label, desc, picked, need) => {
    const ok = picked.length > 0 && picked.every(usable);
    return { id, label, desc, available: ok, reason: ok ? null : need, row: ok ? avgRow(picked) : null, weeks: picked.map((r) => r?.iso).filter(Boolean) };
  };
  const prior = n >= 53 ? [rows[n - 53]] : [];
  return [
    opt('last', 'Last week', `The week of ${rows[n - 2]?.label ?? '—'}`, n >= 2 ? [rows[n - 2]] : [], 'Needs the week before this one.'),
    opt('avg4', '4-week average', 'The average of the four weeks before this one', n >= 5 ? rows.slice(-5, -1) : [], 'Needs four earlier weeks of your own data.'),
    /* The sample's six are described as they were picked. A real group's are its own, and are only ever chosen from its own weeks. */
    opt('matched', real ? 'Matched weeks' : '6 matched weeks', real ? 'Weeks picked from your own history to match this one' : 'Six weeks picked to match this one: the three weeks just after it last year, and late September to early October this year', matchedWeeks.length ? matchedWeeks.map((i) => rows[i]) : [], 'Needs a year of your own data to pick matched weeks.'),
    // Teardown P1-11: say what the weekly history holds; Day by day compares single days with last year from the daily records.
    opt('prior', 'Same week last year', 'The same week a year ago', prior, n ? `Weekly totals start the week of ${rows[0]?.label ?? '—'}, ${n - 1} weeks back, one short of a year. Day by day compares days with last year.` : 'Needs a year of weekly totals.'),
    { id: 'budget', label: 'Budget', desc: 'Your budget for this week', available: false, reason: 'No budget has been entered for this location.', row: null, weeks: [] },
  ];
}
/** Matched weeks when there are enough, else the 4-week average, else last week. */
export function defaultComparator(list) {
  return (['matched', 'avg4', 'last'].map((id) => list.find((c) => c.id === id && c.available))[0] ?? list.find((c) => c.available) ?? null);
}

/** Every component of the change, in the same units; contribution = sales − food − labour exactly. */
export function decompose(cur, base) {
  const check = (r) => (r.covers == null ? null : r.covers ? r.net / r.covers : 0);
  /* A line either week doesn't hold has no change and no effect (`known: false`): the page says what it needs. */
  const known = (k) => cur[k] != null && base[k] != null;
  return {
    lines: [
      { key: 'net', label: 'Net sales', now: cur.net, then: base.net, change: diff(cur.net, base.net), money: true, effect: diff(cur.net, base.net), known: known('net') },
      { key: 'covers', label: 'Covers', now: cur.covers, then: base.covers, change: diff(cur.covers, base.covers), money: false, known: known('covers') },
      { key: 'check', label: 'Sales per guest, all channels', now: check(cur), then: check(base), change: diff(check(cur), check(base)), money: true, cents: true, known: known('covers') },
      { key: 'food', label: 'Food cost', now: cur.food, then: base.food, change: diff(cur.food, base.food), money: true, effect: neg(diff(cur.food, base.food)), known: known('food') },
      { key: 'labour', label: 'Labor cost', now: cur.labour, then: base.labour, change: diff(cur.labour, base.labour), money: true, effect: neg(diff(cur.labour, base.labour)), known: known('labour') },
    ],
    contribution: { now: cur.earned, then: base.earned, change: diff(cur.earned, base.earned), known: known('earned') },
  };
}

/**
 * Prime cost: food plus hourly labor as a share of net sales, this week and in
 * the week it is compared with. Lower is better. Null when either week has no sales.
 * @param {ReturnType<typeof decompose> | null} dec
 */
export function primeCost(dec) {
  if (!dec) return null;
  const l = (k) => dec.lines.find((x) => x.key === k);
  const net = l('net'), food = l('food'), labour = l('labour');
  if (!(net.now > 0) || !(net.then > 0)) return null;
  /* Food plus labor needs both: with one missing there is no prime cost, never "$0 food". */
  if (!food.known || !labour.known) return null;
  const now = (food.now + labour.now) / net.now;
  const then = (food.then + labour.then) / net.then;
  return { now, then, points: (now - then) * 100, good: now <= then, food: food.now, labour: labour.now, net: net.now };
}

/**
 * The numbers operators and their accountants already use, for the week in
 * view, each from the same model figures as the rest of the page. A number is
 * left out (never guessed) when its data is not there.
 * @param {any} d the derived room
 * @param {ReturnType<typeof decompose> | null} dec
 * @param {{ real?: boolean, labourMeasured?: boolean, ownExceptions?: boolean }} [o]
 */
export function industryNumbers(d, dec, { real = false, labourMeasured = true, ownExceptions = true } = {}) {
  const out = [];
  const w = d.week;
  if (!w || !(w.net > 0)) return out;
  const l = (k) => dec?.lines.find((x) => x.key === k);
  const then = (k) => (dec && l('net').then > 0 && l(k).then != null ? l(k).then / l('net').then : null);
  const share = (key, label, plain, now, was, claim, go) => out.push({ key, label, plain, unit: 'pct', value: now, then: was, good: was == null ? null : now <= was, claim, go });
  if (w.food != null) share('food', 'Food cost %', 'of every sales dollar goes to ingredients', w.food / w.net, then('food'), 'mod', 'inventory');
  if (w.labour != null) share('labour', 'Labor %', 'of every sales dollar goes to hourly wages', w.labour / w.net, then('labour'), labourMeasured ? 'obs' : 'est', 'labour');
  const hours = (d.room?.staff || []).reduce((t, p) => t + (p.hours > 0 ? p.hours : 0), 0);
  if (hours > 0 && (!real || labourMeasured)) out.push({ key: 'splh', label: 'Sales per labor hour', plain: `in sales for each of ${Math.round(hours).toLocaleString('en-US')} hours worked`, unit: 'money', value: w.net / hours, then: null, good: null, claim: 'obs', go: 'labour' });
  if (w.exceptions != null && (!real || ownExceptions)) out.push({ key: 'exc', label: 'Comps, voids and discounts', plain: 'of sales given away or taken off checks', unit: 'pct', value: w.exceptions / w.net, then: null, good: null, claim: 'obs', go: 'controls' });
  const counted = (d.usage?.rows || []).filter((r) => r.theo > 0 && r.cost > 0);
  if (counted.length) {
    const theo = counted.reduce((t, r) => t + r.theo * r.cost, 0), actual = counted.reduce((t, r) => t + r.actual * r.cost, 0);
    out.push({ key: 'avt', label: 'Actual vs theoretical food', plain: `${actual >= theo ? 'more' : 'less'} used than recipes call for, on ${counted.length} counted items over 28 days`, unit: 'pct', value: Math.abs(actual / theo - 1), then: null, good: actual <= theo * 1.02, claim: 'obs', go: 'inventory' });
  }
  return out;
}

/** The holidays inside a week that starts on `iso` (names, in order). */
export function holidaysIn(iso) {
  const start = Date.parse(`${iso}T00:00:00Z`);
  if (Number.isNaN(start)) return [];
  const out = [];
  for (let i = 0; i < 7; i++) { const h = holidayOn(new Date(start + i * 86_400_000).toISOString().slice(0, 10)); if (h) out.push(h.name); }
  return out;
}

/**
 * Whether this week and the weeks it is compared with are the same kind of
 * week. A holiday on one side only makes the comparison unfair, so the page
 * says so and offers the same week last year when there is one.
 * @param {string} weekIso @param {{ id: string, weeks: string[] } | null} comp @param {any[]} comps
 */
export function calendarCheck(weekIso, comp, comps = []) {
  const now = holidaysIn(weekIso);
  const weeks = comp?.weeks || [];
  const withHoliday = weeks.filter((w) => holidaysIn(w).length > 0);
  const then = [...new Set(withHoliday.flatMap(holidaysIn))];
  // Unfair only when most of the other side differs: one holiday week among six matched weeks is not a reason to warn.
  const thenIsHoliday = weeks.length > 0 && withHoliday.length * 2 >= weeks.length;
  const fair = !comp || !weeks.length || (now.length > 0) === thenIsHoliday;
  const prior = comps.find((c) => c.id === 'prior' && c.available);
  return { now, then, fair, suggest: !fair && comp?.id !== 'prior' && prior ? 'prior' : null };
}

/** One sentence, only as strong as the arithmetic allows. */
export function headline(dec, comparatorLabel) {
  if (!dec) return 'There is no earlier week of your own data to compare this one with yet.';
  const parts = dec.lines.filter((l) => l.effect != null);
  const total = dec.contribution.change;
  /* What was left can't be worked out without food and labor: say what moved that is known, and what is missing. */
  if (total == null) {
    const net = dec.lines.find((l) => l.key === 'net');
    const need = ['food', 'labour'].filter((k) => !dec.lines.find((l) => l.key === k).known).map((k) => (k === 'food' ? 'food cost' : 'labor cost')).join(' and ');
    return `Sales ${net.change >= 0 ? 'rose' : 'fell'} ${money(Math.abs(Math.round(net.change)))} against ${comparatorLabel.toLowerCase()}. What was left after costs needs your ${need || 'costs'}.`;
  }
  const dir = total >= 0 ? 'rose' : 'fell';
  const top = parts.reduce((a, b) => (Math.abs(b.effect) > Math.abs(a.effect) ? b : a));
  const share = Math.abs(top.effect) / (parts.reduce((s, p) => s + Math.abs(p.effect), 0) || 1);
  const reason = { net: top.effect >= 0 ? 'higher sales' : 'lower sales', food: top.effect >= 0 ? 'a lower food cost' : 'a higher food cost', labour: top.effect >= 0 ? 'a lower labor cost' : 'a higher labor cost' }[top.key];
  const amount = money(Math.abs(Math.round(total)));
  if (share >= 0.6 && Math.sign(top.effect) === Math.sign(total)) return `Contribution ${dir} ${amount} against ${comparatorLabel.toLowerCase()}, mostly from ${reason}.`;
  return `Contribution ${dir} ${amount} against ${comparatorLabel.toLowerCase()}, but no single part explains it reliably.`;
}

/**
 * One cost line against the room's normal week, exactly as This week compares
 * it (same comparator, same rows), for any page that shows that cost.
 * @param {any} d deriveRoom @param {'food' | 'labour'} key
 * @returns {{ vs: string, change: number, now: number, then: number } | null} change in dollars, now/then as a share of sales
 */
export function costVsNormal(d, key, { matchedWeeks = [], real = false } = {}) {
  const rows = d.hist?.rows || [];
  const cur = rows[rows.length - 1];
  const comp = cur ? defaultComparator(comparators(rows, { matchedWeeks, real })) : null;
  if (!comp || !(cur.net > 0) || !(comp.row.net > 0)) return null;
  if (cur[key] == null || comp.row[key] == null) return null;
  return { vs: comp.label.toLowerCase(), change: cur[key] - comp.row[key], now: cur[key] / cur.net, then: comp.row[key] / comp.row.net };
}

/* ------------------------------------------------------------------ the scorecard (Ramidu, 2026-11-18)
   "Sell the outcome": the three things an owner runs (sales, food, labor), each green or red
   against the normal week, and for each the one action from the plan that wins the most back. */
const FOCUS = [
  { key: 'net', name: 'Sales', levers: ['Menu', 'Channels', 'Throughput', 'Controls'] },
  { key: 'food', name: 'Food cost', levers: ['Purchasing', 'Inventory', 'Kitchen'] },
  { key: 'labour', name: 'Labor', levers: ['Labour'] },
];
/** @param {ReturnType<typeof decompose> | null} dec @param {any[]} ranked plan items, best first */
export function scorecard(dec, ranked, needsFood = 'recipe costs') {
  if (!dec) return null;
  const line = (k) => dec.lines.find((l) => l.key === k);
  // The same figure every other page shows for the move; the amount to plan on until it's tested rides beside it (planOn).
  const worth = (i) => i.value;
  const rate = (k) => { const n = line('net'), l = line(k); return n.now > 0 && n.then > 0 ? { now: l.now / n.now, then: l.then / n.then } : null; };
  return FOCUS.map((f) => {
    const l = line(f.key);
    /* The room's data doesn't hold this line (no recipe costs, no labor entered): no verdict, no dollars, only what to add. */
    if (!l.known) return { key: f.key, name: f.name, missing: true, need: f.key === 'food' ? `Add ${needsFood} to see food cost` : f.key === 'labour' ? 'Add labor cost to see labor' : 'Add sales to see this', effect: null, good: null, even: false, rate: null, sub: null, fix: null };
    // Picked by the amount to plan on (the low end), so the surest fix leads; shown at the figure every page shows.
    const sure = (i) => i.conservative ?? i.value;
    const fix = ranked.filter((i) => f.levers.includes(i.lever) && !i.blocked && sure(i) >= 1).sort((a, b) => sure(b) - sure(a))[0] || null;
    let sub;
    if (f.key === 'net') {
      const cov = line('covers'), chk = line('check');
      const n = cov.known ? Math.abs(Math.round(cov.change)) : null;
      sub = n == null ? `Sales ${l.change >= 0 ? 'higher' : 'lower'}` : n ? `${n.toLocaleString('en-US')} ${cov.change > 0 ? 'more' : 'fewer'} guests` : `Guests spent ${money(Math.abs(chk.change), { cents: true })} ${chk.change >= 0 ? 'more' : 'less'} each`;
    } else sub = `${f.key === 'food' ? 'Ingredients' : 'Hourly wages'} ${l.change > 0 ? 'cost more' : 'cost less'}`;
    /* A cost that rose only because sales rose isn't a problem: food and labor are judged by their share
       of sales, the number Lever Check, Labor and Trends show. `even` = more dollars, same or better share. */
    const r = f.key === 'net' ? null : rate(f.key);
    /* The same share means the same to a tenth of a point, as it is shown: a cost worked out as sales × a rate is not
       "costing you" over floating-point dust. A cost that did not move at all is even too, never "working for you" at $0. */
    const SAME = 5e-4;
    const even = !!r && l.effect < 0.5 && r.now <= r.then + SAME;
    // More dollars only because sales rose: say both halves, so "cost more" never sits beside a share that fell.
    if (even && r.now < r.then - SAME) sub = `${f.key === 'food' ? 'Ingredients' : 'Hourly wages'} cost more in dollars, a smaller share of sales,`;
    return {
      key: f.key, name: f.name, effect: l.effect, good: !even && l.effect >= 0, even, rate: r, sub,
      fix: fix && { id: fix.id, title: fix.title, worth: worth(fix), planOn: fix.conservative != null && Math.round(fix.conservative) < Math.round(fix.value) ? fix.conservative : null, prevent: !!fix.prevent, go: fix.go },
    };
  });
}

/* ------------------------------------------------------------------ the page's one answer */
const VS_WORDS = { last: 'last week', avg4: 'your 4-week average', matched: 'similar weeks', prior: 'the same week last year', budget: 'budget' };
/** How the page names the week it compares with. */
export const vsPhrase = (c) => (c ? VS_WORDS[c.id] || String(c.label).toLowerCase() : 'before');

/**
 * This week's headline: one verdict, never green over a red number. What was kept decides green or red; a cost line
 * that ran over its share of sales (the scorecard's red) is named in the same line, so the headline and the boxes
 * under it say the same thing (sim-user test 2026-12-08: "A green week" sat over a red prime cost and "Costing you").
 * @param {ReturnType<typeof weekView>} v
 */
export function weekAnswer(v) {
  const dec = v.decomposition;
  if (!dec) return 'Your week in review';
  const vs = vsPhrase(v.comparator);
  const usd = (x) => money(Math.round(x));
  const ch = dec.contribution.change;
  /* Without food and labor there is no "kept": the answer is what is known, sales. */
  if (ch == null) {
    const n = dec.lines.find((l) => l.key === 'net').change;
    return Math.abs(n) < 50 ? `Sales in line with ${vs}` : `Sales ${n > 0 ? 'up' : 'down'} ${usd(Math.abs(n))} on ${vs}`;
  }
  const red = (v.score || []).filter((f) => !f.missing && !f.good && !f.even).sort((a, b) => a.effect - b.effect);
  const over = (f) => (f.key === 'net' ? `sales came in ${usd(-f.effect)} under ${vs}` : `${f.name.toLowerCase()} ran ${usd(-f.effect)} over ${vs}`);
  const steady = Math.abs(ch) < Math.max(50, Math.abs(dec.contribution.then) * 0.005);
  if (steady) return red.length ? `A steady week, but ${over(red[0])}` : v.drift ? `A steady week, but prime cost is up ${v.drift.pts} points since ${v.drift.from.label}` : `A steady week, in line with ${vs}`;
  // A green week inside a slow slide says both: the week was good, the months are not (teardown P1-03).
  const slide = v.drift ? `prime cost is up ${v.drift.pts} points since ${v.drift.from.label}` : null;
  if (ch > 0) return red.length ? `A green week, but ${over(red[0])}` : slide ? `A green week, but ${slide}` : `A green week: you kept ${usd(ch)} more than ${vs}`;
  return `A red week: you kept ${usd(-ch)} less than ${vs}`;
}

/* ------------------------------------------------------------------ verified (spec §7.5) */
/** Banked from a real group's own test windows: verified ones accrue their lower bound. */
export function bankedFromWindows(windows, roomId, now = new Date(), period = null) {
  const mine = (windows || []).filter((w) => w.roomId === roomId);
  const proven = mine.filter((w) => w.status === 'verified' || w.status === 'reversed')
    .map((w) => ({ ...w, bookedCentsBeforeReversal: w.bookedCentsBeforeReversal ?? beforeReversal(w) }));
  const live = proven.filter((w) => w.status === 'verified');
  const today = utcDay(now) + 1;
  const weekCents = live.reduce((t, w) => t + (w.bookedCents ?? 0), 0);
  const toDateCents = proven.reduce((t, w) => t + bookedBetween(w, 0, today).cents, 0);
  const inWeek = period ? [utcDay(at(period.start)), utcDay(at(period.end)) + 1] : null;
  const accruedCents = inWeek ? proven.reduce((t, w) => t + bookedBetween(w, inWeek[0], inWeek[1]).cents, 0) : null;
  const within = (d) => inWeek && d && utcDay(new Date(d)) >= inWeek[0] && utcDay(new Date(d)) < inWeek[1];
  const lead = [...live].sort((a, b) => (b.bookedCents ?? 0) - (a.bookedCents ?? 0))[0] || null;
  return {
    week: weekCents / 100, toDate: toDateCents / 100, accrued: accruedCents == null ? null : accruedCents / 100, live, lead,
    running: mine.filter((w) => w.status === 'running' || w.status === 'waiting'),
    newly: live.filter((w) => within(w.closedAt)),
    suspended: proven.filter((w) => w.status === 'reversed' && within(w.reversedAt)),
  };
}

/* ------------------------------------------------------------------ plan readiness (spec §7.6) */
const INPUT_FEED = { recipes: 'Recipe costs', counts: 'Inventory counts', waste: 'Waste log', invoices: 'Invoices', channels: 'Delivery statements', exceptions: 'Toast' };
const SAFETY = {
  Labour: 'Staffing fences apply: never below the room’s minimum servers, and no change inside 24 hours of a shift without the GM.',
  Menu: 'Tested for 28 days of data; reverses if average check drops 5% or turn time rises 15%.',
  Purchasing: 'No change to service or recipes; the saving shows on the next invoices.',
  Controls: 'A conversation with the people over the limit, not a policy change.',
  Inventory: 'Portion and prep changes go through the kitchen lead first.',
  Throughput: 'Watched against turn time and covers walked.',
  Channels: 'Delivery prices change on the platforms, not in the room.',
  Kitchen: 'Station changes go through the kitchen lead first.',
};
/** Why a candidate can't be acted on yet, or null. A blocked candidate can't be committed. */
export function blockedReason(c, d) {
  return c.overFence || heldReason(c, d.room, d.feeds);
}

/** The limit on one price move when the room has not set its own (Limits & alerts), as Menu prices uses. */
export const DEFAULT_PRICE_FENCE = 8;
/**
 * Hold any price move past the room's own limit on one price change (`fences.f.maxPrice`, percent), so the plan never
 * proposes a move Menu prices would refuse (page-grades: the plan used the default 8% while Menu used the saved limit).
 * The figures are not recomputed: the move is held with its reason, and Menu prices shows the move inside the limit.
 * @param {any[]} cands @param {{ key: string, price: number }[]} menu @param {number} [fence] percent
 */
export function withFence(cands, menu, fence = DEFAULT_PRICE_FENCE) {
  if (!Number.isFinite(fence)) return cands;
  return cands.map((c) => {
    if (c.kind !== 'price' || !Number.isFinite(c.to)) return c;
    const item = (menu || []).find((m) => m.key === c.item);
    if (!item || !(item.price > 0) || Math.abs(c.to / item.price - 1) * 100 <= fence + 1e-6) return c;
    const why = `Past your ${fence}% limit for one price change. Menu prices shows the move inside it.`;
    return { ...c, blocked: c.blocked || why, overFence: why };
  });
}
/* ------------------------------------------------------------------ the why, said like a consultant would (Ramidu, 2026-11-18)
   Two short sentences: what I see and what it's worth, then what it takes and what keeps it safe
   ("quick and precise"). Template-built from the candidate's own numbers, so it works with no AI
   key. Only computed figures appear; jargon from the finding text (elasticity, "the old engine") is left out. */
const HOW = {
  Menu: 'Change the price in Toast and tell the servers',
  Purchasing: 'A call or two with the suppliers',
  Channels: 'Change it on the delivery apps',
  Controls: 'A quick word with the people involved',
  Labour: 'A schedule change',
  Inventory: 'A prep and portion change with the kitchen lead',
  Throughput: 'A change to how the floor runs',
  Kitchen: 'A station change with the kitchen lead',
};
const GUARD = {
  Menu: 'we roll it back if checks drop',
  Purchasing: 'guests won’t notice a thing',
  Channels: 'dine-in guests won’t notice',
  Controls: 'nobody else’s routine changes',
  Labour: 'you never go below your minimum staffing',
  Inventory: 'the kitchen lead signs off first',
  Throughput: 'we back off if turn times slip',
  Kitchen: 'the kitchen lead signs off first',
};
const plainWhy = (why) => why.split(/(?<=\.)\s+(?=[A-Z])/).filter((x) => x && !/old engine|needs current|prevented cost|never counted as saved/i.test(x)).map((x) => x.replace(/\s*\((?:price )?elasticity[^)]*\)/i, '').replace(/a looser elasticity estimate/i, 'a less certain read on how guests react to the price').replace(/elasticity/gi, 'price sensitivity'));
/** The reasoning behind one action: two short sentences, plus what's needed first when it's blocked. */
export function talkFor(item) {
  const seen = plainWhy(item.why || '')[0] || '';
  const lo = item.conservative, hi = Math.round(item.value);
  const worth = item.prevent
    ? `That’s about ${money(hi)} a week you don’t have to spend.`
    : lo != null && lo > 0 && Math.round(lo) < hi
      ? `That’s worth about ${money(hi)} a week; I’d plan on ${money(Math.round(lo))} until it’s tested.`
      : lo === 0
        ? `It could be worth ${money(hi)} a week, but only a test will tell.`
        : `That’s worth about ${money(hi)} a week.`;
  const out = [`${seen ? `${seen} ` : ''}${worth}`];
  const how = item.lever === 'Menu' && !item.approvalId ? 'A change to the menu layout' : HOW[item.lever] || 'A small change';
  const guard = item.lever === 'Menu' && !item.approvalId ? 'we switch it back if sales dip' : GUARD[item.lever];
  out.push(`${how}, about ${Math.round(item.hours * 60)} minutes${guard ? `, and ${guard}` : ''}.`);
  if (item.blocked) {
    const m = /^Needs current (.+?) \(last (.+?)\)/.exec(item.blocked);
    out.push(m ? `First, bring in current ${m[1]}: mine are from ${m[2]}.` : `First: ${item.blocked.split('.')[0].toLowerCase()}.`);
  }
  return out;
}

const goFor = { Menu: 'menu', Purchasing: 'purchasing', Labour: 'labour', Throughput: 'throughput', Controls: 'controls', Inventory: 'inventory', Channels: 'channels', Kitchen: 'kitchen' };
function planItem(c, d) {
  const blocked = blockedReason(c, d);
  const item = {
    id: c.id, title: c.title, why: c.why || '', lever: c.lever, hours: c.hours, p: c.p, claim: c.claim, prevent: !!c.prevent,
    value: c.value, conservative: Number.isFinite(c.lo) ? Math.max(0, c.lo) : null,
    blocked, ready: !blocked, safety: SAFETY[c.lever] || null, go: goFor[c.lever] || 'plan',
    approvalId: c.kind === 'price' && c.item && c.to != null ? `price:${c.item}:${c.to}` : null,
    /* Every id the finding's one task on Today can carry (findingTaskIds), for planState. */
    taskIds: findingTaskIds(c.id, d.candidates),
  };
  return { ...item, talk: talkFor(item) };
}

/* ------------------------------------------------------------------ the week */
/**
 * Everything the This week page shows for one room.
 * @param {any} d deriveRoom(ds, roomId)
 * @param {{ windows?: any[] | null, hours?: number, dismissed?: Record<string, string>, matchedWeeks?: number[], comparator?: string, tasks?: any[], now?: Date, fence?: number }} [opts]
 *   windows: the group's test windows (a real group), or null for the sample's packets.
 *   hours: manager hours saved on The plan. dismissed: findings set aside ("Not for us") until a date. fence: the room’s limit on one price change, percent.
 */
export function weekView(d, { windows = null, hours, dismissed = {}, matchedWeeks = [], comparator, tasks = [], now = new Date(), fence = DEFAULT_PRICE_FENCE } = {}) {
  const real = Array.isArray(windows);
  const rows = d.hist.rows;
  const period = weekOf(rows);
  const through = dataEnd(d.room);
  const status = period && through >= period.end ? 'complete' : 'partial';
  const own = !!d.room.fromToast;
  const files = d.room.fromToast?.files || [];
  const brief = weekBrief(real ? rows.filter((r) => r.own) : rows);

  /* Comparisons. */
  const comps = comparators(rows, { matchedWeeks, real });
  const chosenComp = comps.find((c) => c.id === comparator && c.available) || defaultComparator(comps);
  const cur = rows[rows.length - 1];
  const curOk = cur && (!real || cur.own);
  const dec = chosenComp && curOk ? decompose(cur, chosenComp.row) : null;

  /* Contribution, with what it rests on (spec §2.5). */
  /* Labor is measured from Toast time entries, or (a room on its own data) from the labor entered for the week. */
  const byHand = !!d.room.ownBase && !d.room.fromToast;
  const labourMeasured = !real || files.includes('time') || (byHand && d.week.labour != null);
  const contribution = {
    id: 'contribution', label: 'Contribution after food and labor', value: curOk ? d.week.earned : null, unit: 'USD/week',
    definition: 'Net sales − food cost − hourly labor. Rent, utilities and other costs are not deducted.',
    status: !curOk ? 'unavailable' : labourMeasured ? 'observed' : 'estimated',
    // A combined figure takes its weakest label (teardown P2-02): food is recipe cost x plates, so kept is Modeled at best.
    claim: labourMeasured ? 'mod' : 'est',
    period, dataThrough: through, source: own ? `Toast data through ${through}` : byHand && through ? `Your data through ${through}` : real ? 'No data of your own yet' : 'Sample restaurant data',
    limitations: [
      'Food cost is plates sold × recipe cost, not invoices.',
      ...(labourMeasured ? [] : [byHand ? 'Labor isn’t on file for this week yet: add labor by day, or your team’s hours and pay.' : 'Labor isn’t measured yet: add Toast TimeEntries to replace the starting staff list.']),
      ...(status === 'partial' && through ? [`The week isn’t complete: data runs through ${through}.`] : []),
    ],
    version: CALC_VERSION,
  };

  /* The plan, exactly as The plan page chooses it, with readiness. */
  const nowIso = now.toISOString();
  const planHours = Number.isFinite(hours) ? hours : d.room.managerHours;
  const cands = withFence(d.candidates.filter((c) => !(dismissed[c.id] && dismissed[c.id] > nowIso)), d.room.menu, fence);
  const plan = choosePlan(cands, planHours);
  const chosen = plan.sorted.filter((c) => plan.chosen.has(c.id));
  const next = chosen.find((c) => !c.prevent && !blockedReason(c, d)) || null;
  /* A held finding is never chosen (choosePlan), but the best one stays in view under the plan, with what unlocks it. */
  const heldTop = plan.sorted.filter((c) => c.value > 0.5 && !c.prevent && blockedReason(c, d)).slice(0, 1);
  const proposal = [...chosen, ...heldTop.filter((h) => !chosen.includes(h))].map((c) => planItem(c, d)).sort((a, b) => Number(!!a.blocked) - Number(!!b.blocked));
  const ranked = plan.sorted.filter((c) => c.value > 0.5).map((c) => planItem(c, d));

  /* Verified: the sample's packets, or the group's own verified windows. */
  let banked;
  if (real) {
    const b = bankedFromWindows(windows, d.id, now, period);
    banked = {
      source: 'windows', week: b.week, accrued: b.accrued ?? 0, toDate: b.toDate, liveCount: b.live.length, running: b.running.length,
      newly: b.newly.map((w) => ({ id: w.id, title: w.title, bookable: (w.bookedCents ?? 0) / 100 })),
      suspended: b.suspended.map((w) => ({ id: w.id, title: w.title, bookable: (w.bookedCentsBeforeReversal ?? 0) / 100 })),
      lead: b.lead ? { id: b.lead.id, title: b.lead.title, bookable: (b.lead.bookedCents ?? 0) / 100, point: b.lead.pointCents != null ? b.lead.pointCents / 100 : null } : null,
      coverage: null,
    };
  } else {
    const b = d.banked;
    banked = {
      source: 'packets', week: b.week,
      accrued: b.live.reduce((s, p) => s + (p.bookable / 7) * Math.min(7, p.accrualDays ?? 7), 0),
      toDate: b.toDate, liveCount: b.live.length, running: d.proofs.filter((p) => p.outcome === 'testing').length,
      newly: b.live.filter((p) => (p.accrualDays ?? 99) <= 7).map((p) => ({ id: p.id, title: p.title, bookable: p.bookable })),
      suspended: b.accruing.filter((p) => p.paused).map((p) => ({ id: p.id, title: p.title, bookable: p.bookable })),
      lead: b.lead ? { id: b.lead.id, title: b.lead.title, bookable: b.lead.bookable, point: b.lead.point, lo: b.lead.lo, hi: b.lead.hi, held: b.lead.held } : null,
      coverage: b.coverage,
    };
  }

  /* Against matched weeks: only what's banked is ever accounted for. */
  const matched = comps.find((c) => c.id === 'matched');
  const move = matched?.available ? d.hist.marginMove : null;
  const claimable = move == null ? 0 : Math.max(0, Math.min(banked.week, move));
  const margin = { move, claimable, unexplained: move == null ? null : move - claimable, matchedMean: matched?.available ? d.hist.matchedMean : null };

  /* Tests in flight (spec §7.8). */
  const day = (w) => Math.min(WINDOW_DAYS, w.day ?? 0);
  const inFlight = real
    ? windows.filter((w) => w.roomId === d.id && (w.status === 'running' || w.status === 'waiting')).map((w) => {
      const nextCp = Math.min(WINDOW_DAYS, (Math.floor(day(w) / CHECK_EVERY) + 1) * CHECK_EVERY);
      return {
        id: w.id, title: w.title, kind: 'window', waiting: w.status === 'waiting', owner: w.ownerName ?? null,
        started: w.startedAt, day: day(w), days: WINDOW_DAYS, progress: Math.round((day(w) / WINDOW_DAYS) * 100),
        next: `Checkpoint at day ${nextCp}`, review: iso(at(w.startedAt) + WINDOW_DAYS * MS_DAY),
        coverage: w.staleDays != null && w.staleDays > 9 ? `Last week of data is ${w.staleDays} days old` : 'Weekly data arriving',
        guardrail: w.status === 'waiting' ? 'Paused: waiting for data' : 'Inside limits', verified: 'Nothing verified yet; nothing accrues until day 28.',
        go: 'windows',
      };
    })
    : d.proofs.filter((p) => p.outcome === 'testing').map((p) => ({
      id: p.id, title: p.title, kind: 'packet', waiting: false, owner: p.owner ?? null, started: p.since ?? null,
      day: p.clock?.day ?? null, days: p.clock?.days ?? null, progress: p.progress || 10, next: p.checkpoint, review: p.closes,
      coverage: 'Weekly data arriving', guardrail: 'Inside limits', verified: 'Nothing verified yet; nothing accrues until the window closes.',
      go: 'packet',
    }));

  /* Needs attention (spec §7.7): only material items, each linked to where it's handled. */
  const attention = [];
  if (real) {
    const ownExc = !!(d.inputs?.exceptions || d.inputs?.toast?.rows?.[0]?.rows?.exceptions?.length);
    if (ownExc) {
      for (const [k, label] of [['postVoid', 'voids after send'], ['comps', 'comps'], ['disc', 'discounts']]) {
        const s = d.staff.types[k]?.signals || [];
        if (s.length) attention.push({ id: `signal:${k}`, kind: 'exception', tone: 'warn', icon: 'Siren', title: `${plural(s.length, 'person', 'people')} over the control limit on ${label}`, body: `${s.map((p) => p.name).join(', ')}. About ${money(Math.round(d.staff.types[k].excess))} over the limit in 28 days.`, go: 'controls', cta: 'See the control charts' });
      }
    }
    const recent = now.getTime() - 14 * MS_DAY;
    for (const w of windows.filter((x) => x.status === 'reversed' && x.reversedAt && Date.parse(x.reversedAt) >= recent)) {
      attention.push({ id: `reversed:${w.id}`, kind: 'guardrail', tone: 'bad', icon: 'Undo2', title: `${w.roomId === d.id ? '' : 'Elsewhere in the group: '}${w.title} reversed`, body: 'A guardrail broke after it verified, so it stopped accruing from the day the metric turned.', go: 'windows', cta: 'Open the test' });
    }
  } else {
    for (const a of d.alarms) attention.push({ id: `alarm:${a.title}`, kind: 'exception', tone: 'warn', icon: 'Siren', title: a.title, body: a.body, go: a.go, cta: 'See it' });
    for (const p of d.allProof.filter((x) => x.paused && x.loc !== d.id)) {
      attention.push({ id: `paused:${p.id}`, kind: 'guardrail', tone: 'neutral', icon: 'CirclePause', title: `Elsewhere in the group: ${p.title.charAt(0).toLowerCase()}${p.title.slice(1)} is paused`, body: p.reason, go: 'packet', goId: p.id, cta: 'Open the packet' });
    }
    for (const p of d.proofs.filter((x) => x.outcome === 'data')) {
      attention.push({ id: `data:${p.id}`, kind: 'blocked', tone: 'warn', icon: 'DatabaseZap', title: `${p.title}: quarantined`, body: p.reason, go: p.unblockedBy ? 'inputs' : 'sources', cta: p.unblockedBy ? 'Enter the data' : 'Fix the feed' });
    }
  }
  if (move != null && move < 0 && contribution.value && -move > 0.05 * contribution.value) {
    attention.push({ id: 'deterioration', kind: 'financial', tone: 'warn', icon: 'TrendingDown', title: `Contribution is ${money(Math.abs(Math.round(move)))} below matched weeks`, body: 'More than 5% under comparable weeks. Daily shows which days it came from.', go: 'daily', cta: 'Open Daily' });
  }
  /* A slow slide no single week shows: prime cost by month (lib/data/drift.js). Listed first: it is the money. */
  const drift = primeDrift(d.hist?.rows);
  if (drift) {
    attention.unshift({ id: 'drift:prime', kind: 'financial', tone: 'warn', icon: 'TrendingUp', title: `Prime cost has crept up ${drift.pts} points since ${drift.from.label}`,
      body: `Food plus labor went from ${(drift.from.prime * 100).toFixed(1)}% of sales in ${drift.from.label} to ${(drift.to.prime * 100).toFixed(1)}% in ${drift.to.label}, the highest of the last six months. On the last four weeks’ sales that is about ${money(drift.dollars)} (Calculated). No single week shows it.`,
      go: 'trends', cta: 'See it over time' });
  }
  for (const f of d.feeds.filter((x) => x.state === 'stale')) {
    attention.push({ id: `feed:${f.name}`, kind: 'data', tone: 'warn', icon: 'Unplug', title: `${f.name} is stale`, body: `Last data ${f.last}.${f.note ? ` ${f.note}` : ''}`, go: 'sources', cta: 'Check the feed' });
  }
  const late = (tasks || []).filter((t) => t.roomId === d.id && t.status === 'open' && t.createdAt && now.getTime() - Date.parse(t.createdAt) > 3 * MS_DAY);
  if (late.length) attention.push({ id: 'tasks:late', kind: 'delayed', tone: 'warn', icon: 'Timer', title: `${plural(late.length, 'task')} open for more than 3 days`, body: late.map((t) => t.title).slice(0, 3).join('; '), go: 'today', cta: 'Open Today' });

  /* The last 12 weeks for the weekly chart; a real group's own weeks only. */
  const history = (real ? rows.filter((r) => r.own) : rows).slice(-12).map((r) => ({
    iso: r.iso, label: r.label, net: r.net, covers: r.covers, earned: r.earned, labourRate: r.net && r.labour != null ? r.labour / r.net : null, current: r === cur,
  }));

  /* Green weeks (Ramidu, 2026-11-18: "every week is in the green"): a week is green when it kept at
     least the normal week the page compares with. The same line is next week's target. */
  const line = chosenComp && curOk && cur.earned != null ? chosenComp.row.earned : null;
  const green = line == null ? null : {
    line, weeks: history.map((h) => ({ iso: h.iso, label: h.label, earned: h.earned, green: h.earned >= line, current: h.current })),
    count: history.filter((h) => h.earned >= line).length, of: history.length, now: cur.earned >= line,
  };

  const open = d.candidates.filter((c) => !c.prevent && c.value > 0);
  return {
    roomId: d.id, room: d.profile.name, short: d.profile.short, real, sample: !real, own,
    awaiting: awaitingData(d.room),
    period, status, dataThrough: through, brief, history,
    comparators: comps.map(({ row, ...c }) => c), comparator: chosenComp ? { id: chosenComp.id, label: chosenComp.label, desc: chosenComp.desc } : null,
    decomposition: dec, headline: headline(dec, chosenComp?.label ?? ''), green, score: scorecard(dec, ranked, foodNeed(d.menu)),
    prime: primeCost(dec),
    industry: curOk ? industryNumbers(d, dec, { real, labourMeasured, ownExceptions: !real || !!(d.inputs?.exceptions || d.inputs?.toast?.rows?.[0]?.rows?.exceptions?.length) }) : [],
    calendar: period ? calendarCheck(period.start, chosenComp, comps) : null,
    contribution,
    earned: { value: d.week.earned, net: d.week.net, covers: d.week.covers, vsLast: brief?.vsLast.earned ?? null },
    banked, margin,
    exposure: { value: d.exposure, count: d.potential?.count ?? open.length },
    plan: { hours: planHours, used: plan.used, chosen, next, proposal, ranked },
    inFlight, attention, drift,
  };
}

/* ------------------------------------------------------------------ the committed plan (spec §7.9) */
/**
 * Check a plan someone is committing against the week as computed now. Returns
 * the plan to store; every title and figure comes from the view, never the client.
 * @param {ReturnType<typeof weekView>} view
 * @param {{ week?: unknown, items?: unknown }} input
 */
export function buildCommit(view, input) {
  if (!view.period) throw new Error('This location has no week to plan yet.');
  if (input?.week !== view.period.start) throw new Error(`This plan is for the week of ${view.period.label}; the page was showing another week. Reload and try again.`);
  const items = Array.isArray(input?.items) ? input.items : null;
  if (!items || items.length < 1 || items.length > PLAN_MAX) throw new Error(`A plan has 1 to ${PLAN_MAX} actions.`);
  const seen = new Set();
  const latest = iso(at(view.period.end) + 35 * MS_DAY);
  return items.map((raw) => {
    const id = typeof raw?.id === 'string' ? raw.id : '';
    const c = view.plan.ranked.find((x) => x.id === id);
    if (!c) throw new Error(`'${id.slice(0, 40)}' isn’t one of this week’s candidates.`);
    if (seen.has(id)) throw new Error(`'${c.title}' is in the plan twice.`);
    seen.add(id);
    if (c.blocked) throw new Error(`'${c.title}' can’t be committed yet: ${c.blocked}`);
    const owner = typeof raw.owner === 'string' ? raw.owner.trim() : '';
    if (!owner || owner.length > 80) throw new Error(`Name who owns '${c.title}' (up to 80 characters).`);
    const due = raw.due;
    if (!isDay(due) || due < view.period.start || due > latest) throw new Error(`Pick a due date for '${c.title}' between ${view.period.start} and ${latest}.`);
    return { id, title: c.title, lever: c.lever, hours: c.hours, value: Math.round(c.value), conservative: c.conservative == null ? null : Math.round(c.conservative), claim: c.claim, owner, due, status: 'planned' };
  });
}

/**
 * The finding an approval id outside the three families is the work of, where the code that makes the id shows it:
 *  - `void-reason`: Lever Check's fix for the voids finding (fixTask in ./summary.js), checked by the server
 *    against the room's first finding of kind `voids`;
 *  - `delivery-markup`: Lever Check's, the plan's and the finding page's fix for the delivery finding (kind `markup`);
 *  - `today:ot`: Today's written overtime card, whose hours and dollars the model fills from the room's overtime
 *    finding (the first with `ot`, lib/data/model.js).
 * Null for any other id, and when the room has no such finding (the void rule also stands on a room's own register
 * exceptions with no written finding: it is then its own piece of work).
 * @param {string} approvalId @param {any[]} candidates deriveRoom(...).candidates
 */
export function findingBehind(approvalId, candidates = []) {
  const pick = { 'void-reason': (c) => c.kind === 'voids', 'delivery-markup': (c) => c.kind === 'markup', 'today:ot': (c) => !!c.ot }[approvalId];
  return (pick && (candidates || []).find(pick)) || null;
}
const OTHER_IDS = ['void-reason', 'delivery-markup', 'today:ot'];

/**
 * The approval ids a finding's own task can carry: `agent:` is the one the crew, the weekly meeting and
 * This Week make; Lever Check and the Menu page file the same finding under `lever:` and `menu:`. With the room's
 * findings given, also the id outside those families that is the same work (findingBehind).
 * @param {string} findingId @param {any[]} [candidates]
 */
export const findingTaskIds = (findingId, candidates = []) => [
  ...['agent', 'lever', 'menu'].map((family) => `${family}:${findingId}`),
  ...OTHER_IDS.filter((id) => findingBehind(id, candidates)?.id === findingId),
];

const t0 = (t) => t?.outcome?.reported?.how ?? null;

/** Move one committed item along. Done and dropped can be reopened. */
export function setItemStatus(plan, id, status) {
  if (!plan) throw new Error('There is no committed plan for this week.');
  if (!ITEM_STATUS.includes(status)) throw new Error('Unknown status.');
  if (!plan.items.some((i) => i.id === id)) throw new Error('That action isn’t in the plan.');
  return { ...plan, items: plan.items.map((i) => (i.id === id ? { ...i, status } : i)) };
}

/**
 * The plan as the page shows it: the committed one (never regenerated) with
 * progress from Today's tasks, plus what fresh data would change, as revisions to review.
 */
export function planState(view, committed, tasks = []) {
  const live = committed && committed.week === view.period?.start ? committed : null;
  if (!live) return { committed: null, items: view.plan.proposal.slice(0, PLAN_TOP), more: view.plan.proposal.slice(PLAN_TOP), revisions: null };
  const items = live.items.map((i) => {
    const now = view.plan.ranked.find((x) => x.id === i.id);
    const approvalId = now?.approvalId;
    // The item's one action on Today: the approved change (a price), else the finding's own task, whichever screen made it.
    const ids = approvalId ? [approvalId] : now?.taskIds ?? findingTaskIds(i.id);
    const task = (tasks || []).filter((t) => t.roomId === view.roomId && ids.includes(t.approvalId) && t.status !== 'cancelled').sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] ?? null;
    // No live task, and the latest one was declined or replaced on Today or in the meeting: the item is dropped there too (one state).
    const ended = task ? null : (tasks || []).filter((t) => t.roomId === view.roomId && ids.includes(t.approvalId) && t.status === 'cancelled' && ['decline', 'supersede'].includes(t.outcome?.reported?.how)).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] ?? null;
    const progress = task ? ({ open: 'In Today’s tasks', done: t0(task) === 'partly' ? 'Marked partly made; waiting for the data' : 'Marked done; waiting for the data to confirm it', verified: 'Confirmed in the data', mismatch: 'Marked done, but the data doesn’t show it yet' }[task.status] ?? null)
      : ended ? (ended.outcome.reported.how === 'supersede' ? 'Replaced by another change' : 'Declined') : null;
    // An approved change under way moves the item along by itself, as before. The finding's own task is made when the
    // item is committed, so there the status stays the one a person set.
    const status = ended && i.status !== 'done' ? 'dropped' : task && approvalId && i.status === 'planned' ? (task.status === 'open' ? 'doing' : 'done') : i.status;
    return { ...i, status, progress, task: task ? { id: task.id, status: task.status } : null, blocked: now?.blocked ?? null, why: now?.why ?? '', talk: now?.talk ?? [], safety: now?.safety ?? null, go: now?.go ?? 'plan', stillProposed: !!now };
  });
  const proposedTop = view.plan.proposal.filter((p) => !p.blocked).slice(0, PLAN_TOP).map((p) => p.id);
  const added = view.plan.proposal.filter((p) => proposedTop.includes(p.id) && !live.items.some((i) => i.id === p.id));
  const dropped = items.filter((i) => i.status !== 'done' && i.status !== 'dropped' && (!i.stillProposed || i.blocked));
  return { committed: live, items, more: [], revisions: added.length || dropped.length ? { added, dropped } : null };
}

/* ------------------------------------------------------------------ digest + reviews */
/** The Monday digest: a short text version of the week, for the bell and email. */
export function weekDigest(v) {
  const lines = [v.headline];
  if (v.contribution.value != null) lines.push(`Contribution after food and labor: ${money(Math.round(v.contribution.value))}${v.contribution.status === 'estimated' ? ' (estimated: labor not measured yet)' : ''}.`);
  lines.push(v.banked.week > 0
    ? `Verified run-rate ${money(v.banked.week, { cents: true })}/wk from ${plural(v.banked.liveCount, 'verified change')}; ${money(v.banked.accrued, { cents: true })} accrued this week.`
    : v.banked.running ? `Nothing verified yet; ${plural(v.banked.running, 'test')} running.` : 'Nothing verified yet.');
  if (v.inFlight.length) lines.push(`In flight: ${v.inFlight.map((t) => t.title).join('; ')}.`);
  if (v.attention.length) lines.push(`Needs attention: ${v.attention.map((a) => a.title).join('; ')}.`);
  if (v.plan.next) lines.push(`Proposed first: ${v.plan.next.title} (estimated ${money(Math.round(v.plan.next.value))}/wk, ${Math.round(v.plan.next.p * 100)}% chance it verifies).`);
  return {
    title: v.period ? `${v.short}: the week of ${v.period.label}` : `${v.short}: no week of data yet`,
    body: lines.join('\n'),
    severity: v.attention.some((a) => a.tone === 'warn' || a.tone === 'bad') ? 'warn' : 'info',
  };
}

/** Keep a room's review record bounded: the newest REVIEW_KEEP weeks. */
export function trimReviews(rec) {
  const keys = Object.keys(rec || {}).sort().slice(-REVIEW_KEEP);
  return Object.fromEntries(keys.map((k) => [k, rec[k]]));
}
