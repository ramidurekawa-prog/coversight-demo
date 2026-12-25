// Lever Check, as data. Pure: one surface-level read of every money lever in a
// room, with the good, the bad and the one thing that matters most. It replaces
// the Coverage map. Every figure comes from deriveRoom() (lib/data/model.js),
// the This week comparators (so "a normal week" means the same thing on both
// pages) or the room's own test windows. Nothing here is typed in.
//
// Status, matched to real urgency and impact (Ramidu, 2026-11-16):
//   good   green: on track, not worse than a normal week, no limit crossed
//   watch  amber: drifting, a cost creeping past WATCH_SHARE of sales, or the data is delayed
//   bad    red:   worse than a normal week, or a limit was crossed, with dollars on it
//   nodata grey:  the data this lever reads isn't in yet; never shown as zero

import { coverageOf, TEST_LEVER } from '../coverage.js';
import { money, SUBSCRIPTION } from '../model.js';
import { DEFAULT_PRICING, provenNow } from '../billing.js';
import { awaitingData, bankedFromWindows, blockedReason, comparators, defaultComparator, findingTaskIds, weekOf } from './week.js';
import { channelsMissing, keptOf, MARKUP } from './channels.js';
import { freeTablesText } from './throughput.js';
import { menuView } from './menu.js';
import { markupTask, VOID_TASK } from '../writebacks.js';

export const STATUS = {
  good: { label: 'Good', tone: 'good', icon: 'CircleCheck' },
  watch: { label: 'Watch', tone: 'warn', icon: 'TriangleAlert' },
  bad: { label: 'Fix now', tone: 'bad', icon: 'CircleAlert' },
  nodata: { label: 'No data yet', tone: 'neutral', icon: 'Unplug' },
  // A check that couldn't run (its figures failed to compute): never read as good, and named so the review is not taken as complete.
  failed: { label: 'Couldn’t check', tone: 'warn', icon: 'TriangleAlert' },
};
export const STATUS_ORDER = ['bad', 'failed', 'watch', 'good', 'nodata'];

/**
 * Every part of running the restaurant, in three groups: bringing guests in,
 * running the shift, and what food and drink cost. area: the coverage rule
 * that says which feeds a lever needs (none for sales: it reads the POS).
 */
export const GROUPS = [
  { id: 'guests', name: 'Guests & sales', about: 'Who comes in and what they spend' },
  { id: 'shift', name: 'Your team & the shift', about: 'Staff, the kitchen and the register' },
  { id: 'costs', name: 'Food & drink costs', about: 'What you buy, charge and use' },
];
export const LEVERS = [
  { id: 'sales', group: 'guests', name: 'Sales & guests', about: 'How many guests came and what they spent', icon: 'TrendingUp', go: 'week', lever: 'Sales', area: null },
  { id: 'throughput', group: 'guests', name: 'Tables', about: 'Whether you run out of seats', icon: 'Armchair', go: 'throughput', lever: 'Throughput', area: 'foh' },
  { id: 'channels', group: 'guests', name: 'Sales channels', about: 'What each dine-in, takeout and delivery order leaves you', icon: 'Bike', go: 'channels', lever: 'Channels', area: 'channels' },
  { id: 'labour', group: 'shift', name: 'Labor', about: 'What you pay your team', icon: 'Users', go: 'labour', lever: 'Labour', area: 'labour' },
  { id: 'kitchen', group: 'shift', name: 'Kitchen speed', about: 'How fast food gets to guests', icon: 'ChefHat', go: 'kitchen', lever: 'Kitchen', area: 'kitchen' },
  { id: 'controls', group: 'shift', name: 'Giveaways', about: 'Free food, discounts and cancelled orders', icon: 'ShieldCheck', go: 'controls', lever: 'Controls', area: 'controls' },
  { id: 'menu', group: 'costs', name: 'Menu prices', about: 'What you charge for each dish', icon: 'UtensilsCrossed', go: 'menu', lever: 'Menu', area: 'menu' },
  { id: 'purchasing', group: 'costs', name: 'Supplier prices', about: 'What you pay for food and drink', icon: 'Truck', go: 'purchasing', lever: 'Purchasing', area: 'purchasing' },
  { id: 'inventory', group: 'costs', name: 'Food used', about: 'Kitchen food used but not sold', icon: 'Package', go: 'inventory', lever: 'Inventory', area: 'inventory' },
  { id: 'bar', group: 'costs', name: 'Bar & drinks', about: 'Drinks poured but not sold', icon: 'Wine', go: 'inventory', lever: 'Inventory', area: 'bar' },
];
/** Parts of the business Coversight doesn't read yet, said once so nothing looks covered that isn't. */
export const NOT_TRACKED = ['guest reviews', 'equipment and repairs'];
const BAR_MOVE = /pour|bar|wine|bourbon|cocktail|beer/i;
/**
 * Which usage fixes show on Bar & drinks and which on Food used. A room's own finding names its items (skus), so it
 * goes by their count category, on one lever only. The sample's written ones go by their words, as before: a fix
 * that pours drinks and portions food ("Measured pours on bourbon, portion the turkey") shows on both.
 */
const ownBar = (c, d) => c.skus.some((k) => d.usage.rows.find((r) => r.item === k)?.cat === 'Bar');
const onBar = (c, d) => (c.own && Array.isArray(c.skus) ? ownBar(c, d) : BAR_MOVE.test(c.title));
const onKitchen = (c, d) => (c.own && Array.isArray(c.skus) ? !ownBar(c, d) : !BAR_MOVE.test(c.title) || /portion|salmon|turkey|burger/i.test(c.title));

/** Points a food or labor rate may drift above a normal week before it turns red. */
export const RATE_LIMIT = 0.01;
/** A weekly cost as a share of weekly sales: amber past WATCH_SHARE, red past RED_SHARE when no fix is ready. */
export const WATCH_SHARE = 0.005;
export const RED_SHARE = 0.02;
const round = (n) => Math.round(n);
/** A weekly amount as a share of the week's sales, or null when the week has no sales on file (never divided by $1). */
const shareOf = (amount, d) => (d.week.net > 0 ? amount / d.week.net : null);
const pts = (n) => `${n >= 0 ? '+' : '−'}${Math.abs(n * 100).toFixed(1)} pts`;
const pc = (n, dp = 1) => `${(n * 100).toFixed(dp)}%`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const lower1 = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const listing = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const cleanLabel = (l) => l.replace(/\s*\(.*\)$/, '').replace(/,.*$/, '').toLowerCase();

/**
 * What verified changes bank a week, per plan lever. A real group counts only
 * its own verified test windows; the sample counts its verification packets.
 */
export function bankedByLever(d, windows = null) {
  const out = {};
  if (Array.isArray(windows)) {
    for (const w of windows) {
      if (w.roomId !== d.id || w.status !== 'verified') continue;
      const lever = TEST_LEVER[w.lever];
      if (lever) out[lever] = (out[lever] || 0) + provenNow(w) / 100;
    }
    return out;
  }
  for (const p of d.proofs) {
    if ((p.outcome === 'verified' || p.outcome === 'limited') && !p.paused) out[p.lever] = (out[p.lever] || 0) + p.bookable;
  }
  return out;
}

/** Changes that would help this lever and can be done now, best first. */
function readyMoves(d, lever) {
  return d.candidates
    .filter((c) => c.lever === lever && c.value > 0.5 && !c.prevent && !blockedReason(c, d))
    .sort((a, b) => b.value - a.value);
}
const moveOf = (c) => (c ? { id: c.id, kind: c.kind, item: c.item, to: c.to, lever: c.lever, why: c.why, title: c.title, value: c.value, lo: c.lo, hi: c.hi, claim: c.claim } : null);

/** Where each kind of fix is made, for the guided steps (lib/data/writebacks.js WHERE). */
const FIX_SYSTEM = { price: 'Toast menu', markup: 'Toast delivery menus', voids: 'Toast', Labour: '7shifts', Kitchen: 'Kitchen display' };
/**
 * A fix as the task Lever Check approves in place. It uses the same approval
 * ids the lever pages use (a price change is checked against the next Toast
 * data), so approving here or there is one task, never two.
 */
export function fixTask(f) {
  if (!f) return null;
  if (f.kind === 'price') {
    const m = /from \$(\d+(?:\.\d+)?) to \$(\d+(?:\.\d+)?)/.exec(f.title);
    const dish = f.title.replace(/^Raise (the )?/, '').replace(/ from .*$/, '');
    return { approvalId: `price:${f.item}:${f.to}`, system: FIX_SYSTEM.price, title: f.title, diff: [[`${dish} price`, m ? `$${m[1]}` : '—', `$${f.to}`]] };
  }
  if (f.kind === 'markup') return { approvalId: 'delivery-markup', title: f.title, ...markupTask(MARKUP) };
  if (f.kind === 'voids') return { approvalId: 'void-reason', ...VOID_TASK };
  return { approvalId: `lever:${f.id}`, system: FIX_SYSTEM[f.lever] || null, title: f.title, diff: [[f.title, '—', 'Done']] };
}

/**
 * Every approval id the fix's one task on Today can carry: Lever Check's own (fixTask), and the ids the weekly
 * meeting, This week's plan, the crew and the lever pages file the same finding under (findingTaskIds). A finding
 * the meeting or the plan already put on Today is already approved here, never a second task (B4.4e).
 * @param {any} f a lever's fix (moveOf) @param {any[]} [candidates] deriveRoom(...).candidates
 */
export function fixTaskIds(f, candidates = []) {
  const t = fixTask(f);
  if (!t) return [];
  return [...new Set([t.approvalId, ...findingTaskIds(f.id, candidates)])];
}

/**
 * The fix's task on Today, if any screen made it: Lever Check's own id first, else the newest under the others.
 * Cancelled tasks don't count. `mine` is false when another screen made it (the meeting, the plan), so Lever Check
 * shows it as on Today and leaves undoing it to the screen that made it.
 * @param {any} f @param {any[]} tasks @param {string} roomId @param {any[]} [candidates]
 */
export function fixTaskOnToday(f, tasks, roomId, candidates = []) {
  const ids = fixTaskIds(f, candidates);
  const own = fixTask(f)?.approvalId;
  const live = (tasks || []).filter((x) => x.roomId === roomId && ids.includes(x.approvalId) && x.status !== 'cancelled');
  const task = live.find((x) => x.approvalId === own) ?? [...live].sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))[0] ?? null;
  return task ? { task, mine: task.approvalId === own } : null;
}

/* ------------------------------------------------------------------ the week's vitals */
/**
 * Sales, food cost, labor and what the room kept, this week against a normal
 * week (the This week page's default comparator), or null with no baseline.
 */
export function vitalsOf(d, { matchedWeeks = [], real = false } = {}) {
  const rows = d.hist.rows;
  const cur = rows[rows.length - 1];
  const base = defaultComparator(comparators(rows, { matchedWeeks, real }));
  if (!cur || !base) return null;
  const b = base.row;
  /* A cost either week doesn't hold has no rate: its line is null (the page shows a dash), never 0.0%. */
  const rate = (r, k) => (r.net && r[k] != null ? r[k] / r.net : null);
  const pair = (k) => { const x = { now: rate(cur, k), then: rate(b, k) }; return x.now == null || x.then == null ? null : x; };
  const food = pair('food');
  const labour = pair('labour');
  const kept = cur.earned == null || b.earned == null ? null : { now: cur.earned, then: b.earned, change: cur.earned - b.earned, status: cur.earned >= b.earned ? 'good' : cur.earned < b.earned * 0.97 ? 'bad' : 'watch' };
  const rateStatus = (x) => (x.now - x.then > RATE_LIMIT ? 'bad' : x.now - x.then > 0.0025 ? 'watch' : 'good');
  const salesChange = cur.net - b.net;
  return {
    comparator: base.label,
    /* With only one earlier week on file the comparison is last week, and every line says so (release record F50). */
    normal: base.id === 'last' ? 'last week' : 'a normal week',
    period: weekOf(rows)?.label ?? cur.label,
    sales: { now: cur.net, then: b.net, change: salesChange, pct: b.net ? salesChange / b.net : 0, status: salesChange / (b.net || 1) < -0.03 ? 'bad' : salesChange < 0 ? 'watch' : 'good' },
    food: food && { ...food, change: food.now - food.then, status: rateStatus(food) },
    labour: labour && { ...labour, change: labour.now - labour.then, status: rateStatus(labour) },
    guests: { now: cur.covers, then: b.covers, change: cur.covers == null || b.covers == null ? null : Math.round(cur.covers - b.covers) },
    check: { now: cur.covers ? cur.net / cur.covers : 0, then: b.covers ? b.net / b.covers : 0 },
    kept,
  };
}

/* ------------------------------------------------------------------ one lever each */
/**
 * Each lever returns: status, big (value, unit, claim, period), good and bad
 * (one short line each, or null), facts behind the click, and the best fix.
 */
function leverRead(id, d, ctx) {
  const { vitals, banked } = ctx;
  const feed = (n) => d.feeds.find((f) => f.name === n);
  const late = (n) => { const f = feed(n); return f && f.state !== 'healthy' && f.state !== 'off'; };
  switch (id) {
    case 'sales': {
      const v = vitals;
      const cur = d.hist.rows.at(-1);
      if (!v) return { status: 'good', big: { value: money(round(d.week.net)), label: 'sales this week', claim: 'obs' }, good: d.week.covers == null ? null : { text: `${d.week.covers.toLocaleString('en-US')} guests this week`, claim: 'obs' }, bad: null, facts: [], fix: null };
      /* Guest counts not on file for both weeks (a room on its own data): sales against a normal week, and nothing said about guests. */
      if (cur?.covers == null || v.guests.then == null) {
        return { status: v.sales.status, big: { value: money(round(v.sales.now)), label: 'sales this week', claim: 'obs' }, delta: { text: `${money(round(v.sales.change), { sign: true })} vs ${v.normal}`, good: v.sales.change >= 0 }, good: null, bad: null, facts: [], fix: null };
      }
      const gUp = v.guests.change >= 0;
      const cUp = v.check.now >= v.check.then;
      return {
        status: v.sales.status,
        big: { value: money(round(v.sales.now)), label: 'sales this week', claim: 'obs' },
        delta: { text: `${money(round(v.sales.change), { sign: true })} vs ${v.normal}`, good: v.sales.change >= 0 },
        good: v.guests.change === 0 ? { text: `As many guests as ${v.normal}`, claim: 'obs' }
          : gUp ? { text: `${Math.abs(v.guests.change).toLocaleString('en-US')} more guests than ${v.normal}`, claim: 'obs' }
          : cUp ? { text: `Each guest spent ${money(v.check.now, { cents: true })}, more than usual`, claim: 'obs' } : null,
        bad: !gUp ? { text: `${Math.abs(v.guests.change).toLocaleString('en-US')} fewer guests than ${v.normal}`, claim: 'obs' }
          : !cUp ? { text: `Each guest spent less than usual (${money(v.check.now, { cents: true })})`, claim: 'obs' } : null,
        facts: [
          ['Guests this week', (cur?.covers ?? d.week.covers).toLocaleString('en-US'), 'obs'],
          [v.normal === 'last week' ? 'Guests last week' : 'Guests in a normal week', round(v.guests.then).toLocaleString('en-US'), 'obs'],
          ['Spent per guest', money(v.check.now, { cents: true }), 'obs'],
          [v.normal === 'last week' ? 'Spent per guest, last week' : 'Spent per guest, normal week', money(v.check.then, { cents: true }), 'obs'],
        ],
        fix: null,
      };
    }
    case 'bar': {
      const rows = d.usage.rows.filter((r) => r.cat === 'Bar');
      const flagged = rows.filter((r) => r.flag);
      const wk = d.usage.barWeek;
      const share = shareOf(wk, d);
      const partial = late('Inventory counts');
      const moves = readyMoves(d, 'Inventory').filter((c) => onBar(c, d));
      return {
        status: share != null && share > RED_SHARE && !partial ? 'bad' : flagged.length ? 'watch' : 'good',
        big: wk > 0 ? { value: `${money(round(wk))}/wk`, label: 'a week of drinks poured but not sold', claim: 'est' } : { value: 'All good', label: 'pours match what you sold', claim: 'obs' },
        good: rows.length > flagged.length ? { text: `${rows.length - flagged.length} of ${rows.length} drinks are right on`, claim: 'obs' } : null,
        bad: flagged.length ? { text: `Too much ${listing(flagged.map((r) => cleanLabel(r.label)))} poured`, claim: 'est' } : null,
        facts: rows.map((r) => [r.label, r.flag ? `${money(round(r.dollars))} over in 4 weeks` : 'right on', r.flag ? 'est' : 'obs']),
        fix: moveOf(moves[0]),
      };
    }
    case 'labour': {
      const lab = vitals?.labour;
      /* No labor cost on file at all: nothing to judge, and never "$0 staff pay". */
      if (!lab && d.week.labour == null) return { status: 'nodata', big: null, delta: null, good: null, bad: null, facts: [], fix: null, dataNote: 'Add labor cost by day to see this.' };
      const wk = banked.Labour || 0;
      const moves = readyMoves(d, 'Labour');
      const ot = d.candidates.filter((c) => c.lever === 'Labour' && c.prevent && c.value > 0.5);
      const stale = late('7shifts');
      /* A ready fix worth more than WATCH_SHARE of the week's sales is a cost on the table: amber, as on every lever. */
      const costly = moves[0] && (shareOf(moves[0].value, d) ?? 0) > WATCH_SHARE;
      const status = lab?.status === 'bad' ? 'bad' : lab?.status === 'watch' || ot.length || costly ? 'watch' : 'good';
      return {
        status,
        big: lab ? { value: pc(lab.now), label: 'of sales goes to staff pay', claim: 'obs' } : { value: money(round(d.week.labour)), label: 'staff pay this week', claim: 'obs' },
        delta: lab ? { text: `${pts(lab.change)} vs ${vitals.comparator.toLowerCase()}`, good: lab.change <= 0 } : null,
        good: wk > 0 ? { text: `Saving you ${money(round(wk))} every week`, claim: 'book' }
          : lab && lab.change <= 0 && !costly ? { text: 'Staff costs are normal or lower', claim: 'obs' }
          : d.week.labour > 0 ? { text: `Each $1 of staff pay brought in ${money(d.week.net / d.week.labour, { cents: true })}`, claim: 'obs' } : null,
        dataNote: stale ? 'Your schedule app hasn’t sent new shifts lately, so staff numbers may be a few days old.' : null,
        bad: ot.length ? { text: `${plural(ot.length, 'person', 'people')} about to get overtime pay`, claim: 'obs' }
          : moves[0] ? { text: `${moves[0].title}`, claim: moves[0].claim } : null,
        facts: [
          ['Staff pay this week', money(round(d.week.labour)), 'obs'],
          lab && [vitals.normal === 'last week' ? 'Staff pay last week' : 'Staff pay in a normal week', pc(lab.then), 'obs'],
          ['Saved every week', money(round(wk)), wk ? 'book' : 'none'],
          ot[0] && ['Overtime you can avoid', `${money(round(ot.reduce((s, c) => s + c.value, 0)))} this week`, 'obs'],
        ],
        fix: moveOf(moves[0]),
      };
    }
    case 'menu': {
      const moves = readyMoves(d, 'Menu');
      /* The Menu page's own set of changes (teardown P2-13): the same count and dollars on both pages. */
      const mv = (() => { try { return menuView(d, { matchedWeeks: ctx.matchedWeeks || [] }); } catch { return null; } })();
      const ready = mv ? mv.ready : moves;
      const blocked = mv ? mv.waiting : d.candidates.filter((c) => c.lever === 'Menu' && c.value > 0.5 && blockedReason(c, d));
      const dishes = d.menu.menu.filter((m) => m.units > 0);
      const best = [...dishes].sort((a, b) => b.cm * b.units - a.cm * a.units)[0];
      const high = dishes.filter((m) => m.cost / m.price > 0.4).sort((a, b) => b.cost / b.price - a.cost / a.price);
      const sum = ready.reduce((s, c) => s + c.value, 0);
      const fr = vitals?.food;
      const status = fr?.status === 'bad' ? 'bad' : fr?.status === 'watch' || high.length ? 'watch' : 'good';
      return {
        status,
        big: ready.length ? { value: `${money(round(sum))}/wk`, label: `more a week from ${ready.length === 1 ? 'one change' : `${ready.length} changes`}`, claim: 'mod' }
          : { value: money(d.menu.cmWeighted, { cents: true }), label: 'left per plate after food', claim: 'obs' },
        delta: null,
        good: best ? { text: `${best.name} makes you the most money`, claim: 'obs' } : null,
        dataNote: blocked.length ? `Your recipe costs are out of date, so ${plural(blocked.length, 'change waits', 'changes wait')} until they’re updated.` : null,
        bad: high[0] ? { text: `${high[0].name} costs too much to make (${pc(high[0].cost / high[0].price, 0)} of its price)`, claim: 'obs' } : null,
        facts: [
          ['Left per plate after food', money(d.menu.cmWeighted, { cents: true }), 'obs'],
          fr && ['Food cost this week', pc(fr.now), 'obs'],
          ['Dishes that cost too much to make', String(high.length), 'obs'],
          ...moves.slice(0, 3).map((c) => [c.title, `${money(round(c.value))}/wk`, c.claim]),
        ],
        fix: moveOf(moves[0]),
      };
    }
    case 'purchasing': {
      const moves = readyMoves(d, 'Purchasing');
      const rises = d.inv.priceLeg;
      const top = d.inv.byVendor[0];
      const held = d.inv.invoices.filter((r) => r.p1 <= r.p0).length;
      const weekly = rises / 4;
      const share = shareOf(weekly, d);
      /* With no sales on file the rise can't be weighed against them: a rise is amber, never red. */
      const status = share == null ? (rises > 0.5 ? 'watch' : 'good') : share > RED_SHARE && !moves.length ? 'bad' : share > WATCH_SHARE ? 'watch' : 'good';
      return {
        status,
        big: { value: money(round(Math.max(0, rises))), label: 'extra paid to suppliers in 4 weeks', claim: 'obs' },
        delta: null,
        good: held ? { text: `${held} of ${d.inv.invoices.length} items didn’t go up`, claim: 'obs' } : null,
        bad: top && top.leg > 0 ? { text: `${top.vendor} raised their prices`, claim: 'obs' } : null,
        facts: [
          ...d.inv.byVendor.filter((v) => v.leg > 0).slice(0, 3).map((v) => [v.vendor, `${money(round(v.leg), { sign: true })} in 28 days`, 'obs']),
          ['From buying more or less', `${money(round(d.inv.mixLeg), { sign: true })} in 28 days`, 'obs'],
        ],
        fix: moveOf(moves[0]),
      };
    }
    case 'inventory': {
      const all = d.usage;
      const rowsK = all.rows.filter((r) => r.cat !== 'Bar');
      const u = { rows: rowsK, flagged: rowsK.filter((r) => r.flag), week: all.kitchenWeek };
      const moves = readyMoves(d, 'Inventory').filter((c) => onKitchen(c, d));
      const partial = late('Inventory counts');
      const wasteOff = feed('Waste log')?.state === 'off';
      const share = shareOf(u.week, d);
      const status = share == null ? (u.flagged.length ? 'watch' : 'good') : share > RED_SHARE && !partial ? 'bad' : share > WATCH_SHARE / 2 ? 'watch' : 'good';
      return {
        status,
        big: u.week > 0 ? { value: `${money(round(u.week))}/wk`, label: 'a week of kitchen food used but not sold', claim: 'est' } : { value: 'All good', label: 'no food going missing', claim: 'obs' },
        delta: null,
        good: u.rows.length > u.flagged.length ? { text: `${u.rows.length - u.flagged.length} of ${u.rows.length} items are right on`, claim: 'obs' } : null,
        bad: u.flagged.length ? { text: `Too much ${listing([...u.flagged.slice(0, 2).map((r) => cleanLabel(r.label)), ...(u.flagged.length > 2 ? [`${u.flagged.length - 2} more`] : [])])} used`, claim: 'est' } : null,
        facts: [
                    ['Last stock count', partial ? `${feed('Inventory counts').last}, about ±3%` : feed('Inventory counts')?.last ?? '—', 'obs'],
          wasteOff && ['Waste log', 'Not started yet', 'none'],
        ],
        fix: moveOf(moves[0]),
      };
    }
    case 'kitchen': {
      const t = d.room.tickets;
      const hours = [...t.fri, ...t.sat].filter((v) => v != null);
      const onTime = hours.filter((v) => v <= t.target).length;
      const peak = Math.max(...t.sat.filter((v) => v != null));
      const kds = feed('Kitchen display');
      const stale = kds && kds.state === 'stale';
      // A slow line costs money only when it costs a table: no dollars here, so never red.
      const status = peak > t.target + 3 ? 'watch' : 'good';
      const [station, share] = t.stations[0] || [];
      return {
        status,
        big: { value: `${peak.toFixed(1)} min`, label: t.target == null ? 'longest wait for food' : `longest wait for food (goal: ${t.target} min)`, claim: 'obs' },
        delta: null,
        good: onTime ? { text: `On time ${onTime} of ${hours.length} busy hours`, claim: 'obs' } : null,
        dataNote: stale ? `Kitchen times are from ${kds.last}, when the kitchen screen last sent them.` : null,
        bad: station && onTime < hours.length ? { text: `The ${station.toLowerCase()} is the slowest spot`, claim: 'obs' } : null,
        facts: t.stations.slice(0, 3).map(([s, v]) => [`${s}: share of slow orders`, `${v}%`, 'obs']),
        fix: null,
        note: 'A slow kitchen only costs money when guests can’t get a table, so we don’t put a dollar on it.',
      };
    }
    case 'throughput': {
      // The Tables page's own model (lib/data/page/throughput.js): the same figures, one source.
      const T = d.tables;
      if (!T?.ready) return { status: 'nodata', big: null, delta: null, good: null, bad: null, facts: [], fix: null, dataNote: T?.why ?? null };
      const wl = feed('Waitlist');
      const full = T.full.lastWeek;
      const share = T.full.lastWeekSlots ? full / T.full.lastWeekSlots : 0;
      const moves = readyMoves(d, 'Throughput');
      const status = share > 0.03 ? 'watch' : 'good';
      return {
        status,
        big: { value: String(full), label: `${full === 1 ? 'time' : 'times'} the room was full last week`, claim: 'obs' },
        delta: null,
        good: share <= 0.03 ? { text: freeTablesText(T), claim: 'obs' } : { text: `Seats in use ${T.kpis.seatUse}% of open hours`, claim: 'obs' },
        bad: share > 0.03 ? { text: 'Some nights you ran out of tables', claim: 'obs' } : null,
        dataNote: wl?.state !== 'healthy' ? (wl?.state === 'off' ? 'With a waitlist connected we could also count guests who left.' : 'The waitlist is only partly connected, so some guests who left aren’t counted.') : null,
        facts: [
          ['Seats in use, open hours', `${T.kpis.seatUse}%`, 'obs'],
          ['Average table stays', T.kpis.turn != null ? `${T.kpis.turn} min` : '—', 'obs'],
          ['Busiest vs quietest meal', T.kpis.bestWorst != null ? `${T.kpis.bestWorst}×` : '—', 'obs'],
          /* Nobody counted who waited (a room on its own checks): no dollar to show, never a "$0" that reads as "nothing to win". */
          T.waitsSource == null && !T.ceilingWeek ? ['Most faster tables could add', 'Needs a count of who waited', 'none'] : ['Most faster tables could add', `${money(T.ceilingWeek)}/wk`, 'est'],
        ],
        /* The Tables specialist's ready move (a room's own demand finding); the sample's written ones are worth $0 and stay off. */
        fix: moveOf(moves[0]),
      };
    }
    case 'controls': {
      const moves = readyMoves(d, 'Controls');
      const s = d.staff;
      const over = round(s.types.postVoid.excess + s.types.comps.excess + s.types.disc.excess);
      const people = s.hidden ? s.overPeople : new Set(['postVoid', 'comps', 'disc'].flatMap((k) => s.types[k].signals.map((p) => p.name))).size;
      /* Say which kind it is when everyone over their limit is over it on the same thing. */
      const kind = ['postVoid', 'comps', 'disc'].find((k) => !s.hidden && new Set(s.types[k].signals.map((p) => p.name)).size === people) ?? 'any';
      const paused = d.proofs.filter((p) => p.lever === 'Controls' && p.paused);
      const status = s.signalCount ? 'bad' : paused.length ? 'watch' : 'good';
      return {
        status,
        big: s.signalCount ? { value: money(over), label: 'given away too much in 4 weeks', claim: 'obs' } : { value: 'All good', label: 'no one gives away too much', claim: 'obs' },
        delta: null,
        good: shareOf(s.weekTotal, d) == null ? null : { text: `Giveaways are ${pc(shareOf(s.weekTotal, d))} of sales`, claim: 'obs' },
        bad: s.signalCount ? { text: plural(people, ...GIVES[kind]), claim: 'obs' }
          : paused.length ? { text: 'A fix that was working slipped', claim: 'none' } : null,
        facts: [
          ['Cancelled after cooking, a week', money(round(s.types.postVoid.week)), 'obs'],
          ['Free food, a week', money(round(s.types.comps.week)), 'obs'],
          ['Discounts, a week', money(round(s.types.disc.week)), 'obs'],
        ],
        fix: moveOf(moves[0]),
      };
    }
    case 'channels': {
      const moves = d.candidates.filter((c) => c.lever === 'Channels' && c.hi > 0.5 && !c.prevent && !blockedReason(c, d));
      const c = d.chan;
      const g = (k) => c.groups.find((x) => x.k === k);
      const dine = g('dine'), del = g('delivery');
      const delSales = del?.sales || 0;
      const gap = dine && del ? dine.per100 - del.per100 : 0;
      const status = delSales && gap > 20 && c.deliveryShare > 0.1 ? 'watch' : 'good';
      const cents = (v) => money(v, { cents: true });
      return {
        status,
        big: delSales ? { value: keptOf(del), label: 'kept from every $1 of delivery sales, after every cost', claim: 'mod' }
          : c.deliverySales > 0 ? { value: '—', label: 'left per delivery order: add the app’s commission to see it', claim: 'none' }
          : { value: '$0', label: 'delivery sales this week', claim: 'obs' },
        delta: null,
        good: dine?.per ? { text: `Dine-in keeps ${keptOf(dine)} of every $1`, claim: 'mod' } : null,
        bad: delSales ? { text: `Apps take ${cents(del.per.rateFee + del.per.flatFee)} of each delivery order, and refunds cost ${money(round(c.deliveryRefunds))} this week`, claim: 'obs' } : null,
        facts: c.groups.filter((x) => x.per).map((x) => [`${x.name}: kept of every $1`, keptOf(x), 'mod']),
        fix: moves[0] ? { ...moveOf(moves[0]), range: true } : null,
      };
    }
    default: return null;
  }
}


/* ------------------------------------------------------------------ the hub's extras */
/** Weeks shown in each lever's trend line. */
export const TREND_WEEKS = 12;
const WINDOW_DAYS = 28;

/**
 * The weekly series behind a lever's headline, oldest first, from the room's
 * history (a real group's own weeks only). null when the lever has no weekly series.
 */
export function trendOf(id, d, { real = false } = {}) {
  const rows = d.hist.rows.filter((r) => !real || r.own).slice(-TREND_WEEKS);
  if (rows.length < 4) return null;
  const pick = {
    sales: (r) => r.net,
    kept: (r) => r.earned,
    labour: (r) => (r.net ? r.labour / r.net : null),
    menu: (r) => (r.net ? r.food / r.net : null),
    controls: (r) => (r.excPct != null ? r.excPct / 100 : null),
  }[id];
  if (!pick) return null;
  const values = rows.map(pick);
  if (values.some((v) => v == null || !Number.isFinite(v))) return null;
  return { values, weeks: rows.map((r) => r.label), lowerIsBetter: id !== 'sales' && id !== 'kept' };
}

/** How each lever compares across rooms: [value, higher is better]. */
const RANK = {
  sales: (d) => [d.week.covers ? d.week.net / d.week.covers : null, true],
  bar: (d) => [d.usage.barWeek / (d.week.net || 1), false],
  labour: (d) => [d.week.labourRate, false],
  menu: (d) => [d.week.foodRate, false],
  purchasing: (d) => [d.inv.priceLeg / 4 / (d.week.net || 1), false],
  inventory: (d) => [d.usage.kitchenWeek / (d.week.net || 1), false],
  kitchen: (d) => [Math.max(...d.room.tickets.sat.filter((v) => v != null)), false],
  controls: (d) => [d.staff.weekTotal / (d.week.net || 1), false],
  channels: (d) => {
    const del = d.chan.delivery;
    const sales = del.reduce((s, x) => s + x.sales, 0);
    return [sales ? del.reduce((s, x) => s + x.contrib, 0) / sales : null, true];
  },
};
const ORD = ['', '1st', '2nd', '3rd'];
const RANK_WHAT = { sales: 'spend per guest', bar: 'drinks poured', labour: 'staff costs', menu: 'food costs', purchasing: 'supplier prices', inventory: 'food used', kitchen: 'kitchen speed', controls: 'giveaways', channels: 'sales channels' };
/** Where this room ranks on a lever among the group's rooms that have their data in. */
export function rankOf(id, d, group = []) {
  const f = RANK[id];
  const rooms = group.filter((g) => !awaitingData(g.room));
  if (!f || rooms.length < 2 || !rooms.some((g) => g.id === d.id)) return null;
  const vals = rooms.map((g) => ({ id: g.id, v: f(g)[0] })).filter((x) => x.v != null && Number.isFinite(x.v));
  const [mine, higher] = f(d);
  if (mine == null || vals.length < 2) return null;
  const rank = 1 + vals.filter((x) => x.id !== d.id && (higher ? x.v > mine : x.v < mine)).length;
  const n = vals.length;
  const what = RANK_WHAT[id];
  const text = rank === 1 ? `Best ${what} of your ${n} rooms` : rank === n ? `Behind your other ${n - 1} rooms on ${what}` : `${ORD[rank] || `${rank}th`} of your ${n} rooms on ${what}`;
  return { rank, of: n, text, tone: rank === 1 ? 'good' : rank === n ? 'bad' : 'neutral' };
}

/**
 * What Coversight is doing on a lever right now: a test running, a change
 * verified and banking, or one held. A real group reads its own test windows.
 */
export function handledOf(L, d, windows = null) {
  if (Array.isArray(windows)) {
    const mine = windows.filter((w) => w.roomId === d.id && TEST_LEVER[w.lever] === L.lever);
    const run = mine.find((w) => w.status === 'running' || w.status === 'waiting');
    if (run) return { kind: 'testing', text: run.title, sub: `Day ${run.day ?? 0} of ${WINDOW_DAYS}`, progress: Math.min(100, Math.round(((run.day ?? 0) / WINDOW_DAYS) * 100)) };
    const ok = mine.find((w) => w.status === 'verified');
    if (ok) return { kind: 'verified', text: ok.title, sub: `${money(Math.round((ok.bookedCents || 0) / 100))}/wk banked`, claim: 'book' };
    return null;
  }
  const ps = d.proofs.filter((p) => p.lever === L.lever);
  const run = ps.find((p) => p.outcome === 'testing');
  if (run) return { kind: 'testing', text: run.title, sub: run.closes ? `answer by ${run.closes}` : run.held, progress: run.progress ?? null };
  const ok = ps.find((p) => (p.outcome === 'verified' || p.outcome === 'limited') && !p.paused);
  if (ok) return { kind: 'verified', text: ok.title, sub: `saving ${money(ok.bookable)} a week`, claim: 'book' };
  const held = ps.find((p) => p.paused || p.outcome === 'data');
  if (held) return { kind: 'held', text: held.title, sub: held.paused ? 'paused until things settle' : 'waiting on new numbers' };
  return null;
}

/**
 * What a lever still needs on a room on its own data (lib/data/empty.js): a
 * lever is read only from rows the room entered for it, and until then it
 * says what to add instead of showing a figure.
 */
export function leverNeeds(id, d) {
  const chans = d.chan?.channels || [];
  const need = {
    sales: d.hist.rows.length ? [] : ['your daily sales'],
    labour: d.hist.rows.length && d.week.labour != null ? [] : ['labor by day, or your team’s hours and pay'],
    menu: d.menu.menu.length && !d.menu.uncosted ? [] : [d.menu.menu.length ? 'recipe costs' : 'your menu'],
    purchasing: d.room.invoices.some((i) => i.lines > 1) ? [] : [d.room.invoices.length ? 'a later invoice for the same items' : 'invoice lines'],
    inventory: d.usage.rows.some((r) => r.cat !== 'Bar') ? [] : ['an inventory count'],
    bar: d.usage.rows.some((r) => r.cat === 'Bar') ? [] : ['a bar count'],
    kitchen: d.room.tickets?.own ? [] : ['kitchen timings'],
    throughput: d.tables?.ready ? [] : ['table seatings'],
    controls: d.staff.people.length || d.staff.counted ? [] : ['each person’s giveaways'],
    /* What Sales channels still needs, step by step (lib/data/page/channels.js channelsNeeds: the page lists the same steps). */
    channels: chans.length && chans.every((c) => c.contrib != null) ? [] : channelsMissing(d),
  };
  return need[id] ?? ['your data'];
}

/** What the people over their limit do too much of, for one person and for more. */
const GIVES = {
  postVoid: ['staff member cancels too many cooked orders', 'staff members cancel too many cooked orders'],
  comps: ['staff member gives away too much free food', 'staff members give away too much free food'],
  disc: ['staff member gives too many discounts', 'staff members give too many discounts'],
  any: ['staff member gives away too much', 'staff members give away too much'],
};
const CLAIM_RANK = ['est', 'mod', 'cau', 'calc', 'obs', 'book'];
/** The proof band: what's banked, what this week's plan is worth, and payback on the fee. */
export function outcomeOf(d, { windows = null, waiting = false } = {}) {
  const real = Array.isArray(windows);
  const bw = real ? bankedFromWindows(windows, d.id) : null;
  const week = real ? bw.week : d.banked.week;
  const toDate = real ? bw.toDate : d.banked.toDate;
  const plan = waiting ? [] : d.plan.sorted.filter((c) => d.plan.chosen.has(c.id) && c.value > 0.5 && !c.prevent && !blockedReason(c, d));
  const weakest = plan.reduce((w, c) => (CLAIM_RANK.indexOf(c.claim) < CLAIM_RANK.indexOf(w) ? c.claim : w), 'book');
  const tests = real ? windows.filter((w) => w.roomId === d.id && (w.status === 'running' || w.status === 'waiting')).length : d.proofs.filter((p) => p.outcome === 'testing').length;
  return {
    week, toDate, tests,
    /* Payback is the sample's September package; a real group's shows once a month closes on the Accountant page. */
    /* Savings ÷ everything billed that month: the subscription and the performance fee on those savings (teardown P1-01). */
    payback: !real && d.banked.sept > 0 ? (() => { const fee = SUBSCRIPTION + d.banked.sept * (DEFAULT_PRICING.feePct / 100); return { times: d.banked.sept / fee, month: 'September', fee }; })() : null,
    plan: plan.length ? { value: plan.reduce((s, c) => s + c.value, 0), count: plan.length, hours: plan.reduce((s, c) => s + c.hours, 0), claim: weakest } : null,
  };
}

/**
 * Everything Lever Check shows for one room.
 * @param {any} d deriveRoom(ds, roomId)
 * @param {{ windows?: any[] | null, matchedWeeks?: number[], group?: any[] }} [opts]
 *   windows: a real group's test windows (null for the sample's packets).
 *   group: every room of the group, derived (for the rank on each lever).
 */
export function leverSummary(d, { windows = null, matchedWeeks = [], group = [] } = {}) {
  const real = Array.isArray(windows);
  const waiting = awaitingData(d.room);
  const vitals = waiting ? null : vitalsOf(d, { matchedWeeks, real });
  const banked = bankedByLever(d, windows);
  const areas = Object.fromEntries(coverageOf(d).map((a) => [a.id, a]));
  const levers = LEVERS.map((L) => {
    const area = areas[L.area];
    const missing = waiting ? ['your sales'] : d.room.ownBase ? leverNeeds(L.id, d) : L.area ? area?.missing ?? [] : [];
    if (missing.length) {
      return {
        ...L, status: 'nodata', big: null, delta: null, good: null, bad: null, facts: [], fix: null,
        missing, next: { label: `Add ${missing[0]}`, go: missing[0] === 'Toast' ? 'connect' : 'inputs' },
      };
    }
    try {
      return { ...L, ...leverRead(L.id, d, { vitals, banked, matchedWeeks }), missing: [], trend: trendOf(L.id, d, { real }), rank: rankOf(L.id, d, group), handled: L.id === 'bar' || L.id === 'sales' ? null : handledOf(L, d, windows) };
    } catch (err) {
      return { ...L, status: 'failed', big: null, delta: null, good: null, bad: null, facts: [], fix: null, missing: [], error: String(err?.message || err).slice(0, 200), next: { label: 'Check the data', go: 'sources' } };
    }
  });
  const count = Object.fromEntries(Object.keys(STATUS).map((k) => [k, levers.filter((l) => l.status === k).length]));
  const bankedWeek = Object.values(banked).reduce((s, v) => s + v, 0);

  /* The one thing that matters most: the best ready move by value per manager-hour (The plan's order). */
  /* An estimate leads only when no stronger move is ready: a real room's own findings are mostly estimates (findings-own.js). */
  const ready = waiting ? [] : d.plan.sorted.filter((c) => c.value > 0.5 && !c.prevent && !blockedReason(c, d));
  const first = ready.find((c) => c.claim !== 'est') ?? ready[0] ?? null;
  const firstLever = first && LEVERS.find((l) => l.lever === first.lever && l.id !== 'bar');
  const worst = levers.filter((l) => l.status === 'bad');
  const top = first
    ? { kind: 'move', move: moveOf(first), title: first.title, value: first.value, claim: first.claim, lever: firstLever?.name ?? first.lever, go: firstLever?.go ?? 'plan', hours: first.hours }
    : worst[0] && !waiting ? { kind: 'fix', title: worst[0].bad?.text ?? worst[0].name, lever: worst[0].name, go: worst[0].go } : null;

  const n = levers.length;
  const headline = waiting
    ? 'Your levers light up as soon as your first week of sales comes in.'
    : `${count.good} of ${n} money levers look good.${count.bad ? ` ${count.bad === 1 ? 'One needs' : `${count.bad} need`} fixing now.` : count.failed ? '' : ' Nothing needs fixing now.'}${count.failed ? ` ${count.failed === 1 ? 'One check' : `${count.failed} checks`} couldn’t run, so this review isn’t complete.` : ''}`;

  const trends = waiting ? {} : { sales: trendOf('sales', d, { real }), kept: trendOf('kept', d, { real }) };
  const outcome = outcomeOf(d, { windows, waiting });
  const handled = levers.filter((l) => l.handled).length;
  return { vitals, levers, count, top, banked: bankedWeek, headline, waiting, period: vitals?.period ?? null, trends, outcome, handled };
}
