/**
 * Menu prices: everything the Menu page shows for one room, pure, from
 * deriveRoom(ds, roomId). The browser and the server call the same code.
 *
 * The headline and status follow the Lever Check card for this lever
 * ("Menu prices"): the ready price changes add up to the big number, or,
 * with none ready, what a plate leaves after food. Nothing here is typed in;
 * every figure comes from the room's menu, its 52 weeks and its candidates.
 */
import { money } from '../model.js';
import { balance, learn, predict, trackRecord } from './menu-lab.js';
import { blockedReason, comparators, defaultComparator, findingTaskIds, weekOf } from './week.js';
import { TEST_LEVER } from '../coverage.js';

/** Food cost a point above a normal week is a problem; a quarter point is worth watching (Lever Check's rule). */
export const RATE_LIMIT = 0.01;
const WATCH = 0.0025;
/** A dish whose plate cost is over 40% of its price "costs too much to make" (Lever Check's rule). */
export const HIGH_FOOD = 0.4;
/** How many weeks a "cost of waiting" is counted over: four weeks, about a month. */
export const WAIT_WEEKS = 4;
/** Price changes go out a few at a time, one menu update each: the best five first. */
export const ROUND_SIZE = 5;

const round = (n) => Math.round(n);
const pc = (n, dp = 0) => `${(n * 100).toFixed(dp)}%`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const mean = (xs) => xs.reduce((s, x) => s + x, 0) / (xs.length || 1);
const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const say = (n) => words[n] ?? String(n);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** Which of the four corners of the plate map a dish sits in. */
export function cornerOf(m, meanUnits, cmWeighted) {
  const busy = m.units >= meanUnits;
  const rich = m.cm >= cmWeighted;
  return busy && rich ? 'star' : busy ? 'thin' : rich ? 'gem' : 'rethink';
}
export const CORNERS = {
  star: { short: 'Stars', label: 'Sells a lot, earns a lot', tip: 'Keep these just as they are.', tone: 'good' },
  thin: { short: 'Crowd pleasers', label: 'Sells a lot, earns a little', tip: 'Guests love these. A small price step is often safe.', tone: 'warn' },
  gem: { short: 'Hidden gems', label: 'Sells a little, earns a lot', tip: 'Put these where guests look first.', tone: 'good' },
  rethink: { short: 'Rethink', label: 'Sells a little, earns a little', tip: 'Fix the recipe, or make room on the menu.', tone: 'mute' },
};

/** Task ids a menu change is tracked under: price:<dish>:<price> for a price, menu:<id> for the rest. */
export const taskIdOf = (c) => (c.kind === 'price' && c.item && c.to != null ? `price:${c.item}:${c.to}` : `menu:${c.id}`);

/** A verified or limited result banks a week; a real group counts only its own verified windows. */
export function menuBanked(d, windows = null) {
  if (Array.isArray(windows)) {
    return windows.filter((w) => w.roomId === d.id && w.status === 'verified' && TEST_LEVER[w.lever] === 'Menu')
      .map((w) => ({ id: w.id, title: w.title, week: (w.bookedCents || 0) / 100 }));
  }
  return d.proofs.filter((p) => p.lever === 'Menu' && (p.outcome === 'verified' || p.outcome === 'limited') && !p.paused && p.bookable > 0)
    .map((p) => ({ id: p.id, title: p.title, week: p.bookable }));
}

/**
 * @param {any} d deriveRoom(ds, roomId)
 * @param {{ tasks?: any[], windows?: any[] | null, matchedWeeks?: number[], fence?: number, keepOrders?: number }} [opts]
 *   fence: the room's limit on one price move, in percent. keepOrders: the least share of a dish's orders a move may keep.
 */
export function menuView(d, { tasks = [], windows = null, matchedWeeks = [], fence = 8, keepOrders = 0.9 } = {}) {
  const real = Array.isArray(windows);
  const menu = d.menu.menu;
  const dishes = menu.filter((m) => m.units > 0);
  const cmW = d.menu.cmWeighted;
  const meanUnits = mean(menu.map((m) => m.units));
  const rows = d.hist.rows;
  const cur = rows[rows.length - 1];
  const period = weekOf(rows)?.label ?? cur?.label ?? 'this week';

  /* Food cost against a normal week: the same comparator Lever Check uses. */
  const base = cur ? defaultComparator(comparators(rows, { matchedWeeks, real })) : null;
  const rate = (r) => (r?.net ? r.food / r.net : 0);
  const food = base ? { now: rate(cur), then: rate(base.row), vs: base.label } : null;
  if (food) food.status = food.now - food.then > RATE_LIMIT ? 'bad' : food.now - food.then > WATCH ? 'watch' : 'good';

  /* The changes: the Balanced menu's price moves (Price Lab), plus any menu
     change that isn't a price (a placement test). Done = already a task. */
  const lab = learn(d);
  const openTask = (pred) => tasks.some((t) => t.roomId === d.id && pred(t.approvalId) && t.status !== 'cancelled');
  const priceBlock = (m) => {
    if (m.costEstimated) return 'Its plate cost is a guess. Enter what it costs to make first.';
    const c = d.candidates.find((x) => x.kind === 'price' && x.item === m.key);
    return c ? blockedReason(c, d) : null;
  };
  const bal = balance(d, { lab, maxPrice: fence, keepOrders, skip: priceBlock });
  const priceMoves = [...bal.moves.map((b) => ({ b, blocked: null })), ...bal.held.map((b) => ({ b, blocked: b.why }))].map(({ b, blocked }) => {
    const item = menu.find((m) => m.key === b.key);
    return {
      id: `price-${b.key}`, taskId: `price:${b.key}:${b.to}`, kind: 'price', item: b.key,
      title: `${b.to > b.from ? 'Raise' : 'Lower'} the ${b.name.toLowerCase()} from ${money(b.from, { cents: b.from % 1 !== 0 })} to ${money(b.to, { cents: b.to % 1 !== 0 })}`, why: '',
      claim: item?.costEstimated ? 'est' : 'mod', value: b.kept, lo: b.bad, hi: b.good, sales: b.sales,
      from: b.from, to: b.to, lost: b.lost, units: b.units,
      blocked, ready: !blocked, done: openTask((id) => id.startsWith(`price:${b.key}:`)),
      needsCost: !!blocked,
    };
  });
  const otherMoves = d.candidates
    .filter((c) => c.lever === 'Menu' && c.kind !== 'price' && c.value > 0.5 && !c.prevent)
    .map((c) => {
      const blocked = blockedReason(c, d);
      const id = taskIdOf(c);
      /* The same finding may already be a task made by the meeting, This Week or Lever Check under its own id
         (agent:, lever:, or one named by findingBehind): any of them means it is already added (B4.4e). */
      const ids = new Set([id, ...findingTaskIds(c.id, d.candidates)]);
      return { id: c.id, taskId: id, kind: c.kind, item: null, title: c.title, why: c.why || '', claim: c.claim, value: c.value, lo: c.lo, hi: c.hi, sales: null, from: null, to: null, lost: null, units: null, blocked, ready: !blocked, done: openTask((x) => ids.has(x)), needsCost: false };
    });
  const all = [...priceMoves, ...otherMoves].sort((a, b) => Number(b.ready) - Number(a.ready) || b.value - a.value);
  /* This round: every change already made, then the best ready ones up to ROUND_SIZE, then what waits on data. */
  const doneOnes = all.filter((m) => m.done);
  const fresh = all.filter((m) => !m.done && m.ready).slice(0, Math.max(0, ROUND_SIZE - doneOnes.length));
  const moves = [...all.filter((m) => m.ready && (m.done || fresh.includes(m))), ...all.filter((m) => !m.ready && !m.done)];
  const later = all.filter((m) => !moves.includes(m));
  const ready = moves.filter((m) => m.ready);
  const sum = ready.reduce((s, c) => s + c.value, 0);
  const waiting = moves.filter((m) => !m.ready);
  const waitingSum = waiting.reduce((s, c) => s + c.value, 0);
  const pick = ready.find((m) => !m.done) || null;
  /* The count and the dollars "to go" are the ready changes only, the same ones the headline adds up.
     A change waiting on a plate cost is counted apart (waiting, waitingSum), never in both. */
  const doneCount = ready.filter((m) => m.done).length;
  const doneSum = moves.filter((m) => m.done).reduce((t, c) => t + c.value, 0);
  const openSum = ready.filter((m) => !m.done).reduce((t, c) => t + c.value, 0);
  const badSum = ready.reduce((s, c) => s + c.lo, 0);
  const track = trackRecord(d);

  /* Good and bad, one line each (Lever Check's lines). */
  const best = [...dishes].sort((a, b) => b.cm * b.units - a.cm * a.units)[0] || null;
  const high = dishes.filter((m) => !m.balancing && m.cost / m.price > HIGH_FOOD).sort((a, b) => b.cost / b.price - a.cost / a.price);
  const status = food?.status === 'bad' ? 'bad' : food?.status === 'watch' || high.length ? 'watch' : 'good';

  const big = ready.length
    ? { value: `${money(round(sum))}/wk`, label: `more a week from ${ready.length === 1 ? 'one change' : `${ready.length} changes`}`, claim: 'mod', sum, bad: badSum }
    : { value: money(cmW, { cents: true }), label: 'left per plate after food', claim: 'obs', sum: 0 };
  const headline = ready.length
    ? `${cap(ready.length === 1 ? 'one change' : `${say(ready.length)} changes`)} could add ${money(round(sum))} a week.`
    : status === 'good' ? `Your menu is earning well. Each plate leaves ${money(cmW, { cents: true })}.`
    : `Each plate leaves ${money(cmW, { cents: true })} after food.`;

  /* How this week's plate compares with the room's own recent weeks. */
  /* Only weeks that carry a plate margin count: a room on its own data has none until its weeks are costed. */
  const recent = rows.slice(-13, -1).filter((r) => r.wcm != null);
  const beat = cur?.wcm != null ? recent.filter((r) => r.wcm < cur.wcm).length : 0;
  let streak = 0;
  const avg = recent.length ? mean(recent.map((r) => r.wcm)) : null;
  if (avg != null) for (let i = rows.length - 1; i >= Math.max(0, rows.length - 13); i--) { if (rows[i].wcm != null && rows[i].wcm >= avg) streak++; else break; }
  const slide = rows.length > 13 && cur?.wcm != null && rows[rows.length - 14].wcm != null ? rows[rows.length - 14].wcm - cur.wcm : 0;

  /* Every dish, with the corner it sits in and what +$1 would do. */
  const list = menu.map((m) => {
    const up = m.balancing ? null : predict(lab, m, m.price + 1);
    const L = lab.dishes[m.key];
    return { ...m, foodRate: m.cost / m.price, corner: cornerOf(m, meanUnits, cmW), plusOne: up ? up.kept : null, reaction: L?.e ?? null, priceChanges: L?.changes ?? 0 };
  });
  const corners = Object.fromEntries(Object.keys(CORNERS).map((k) => [k, list.filter((m) => m.corner === k && !m.balancing).length]));
  const banked = menuBanked(d, windows);
  const bankedWeek = banked.reduce((s, b) => s + b.week, 0);
  const estimated = menu.filter((m) => m.costEstimated);

  /* Where each ready price change moves its dish on the Plate Map (Coversight's
     call), and the average plate once every ready change is made (the target).
     Both are Modeled: potential until a test proves them. */
  const calls = ready.filter((m) => m.kind === 'price' && !m.done).map((m) => {
    const item = menu.find((x) => x.key === m.item);
    const r = item && predict(lab, item, m.to);
    return r ? { key: item.key, from: { units: item.units, cm: item.cm }, to: { units: r.plates, cm: m.to - item.cost }, price: m.to, value: m.value } : null;
  }).filter(Boolean);
  const after = menu.map((m) => { const c = calls.find((x) => x.key === m.key); return c ? c.to : { units: m.units, cm: m.cm }; });
  const afterUnits = after.reduce((s, x) => s + x.units, 0);
  const target = calls.length && afterUnits ? { cm: after.reduce((s, x) => s + x.cm * x.units, 0) / afterUnits, claim: 'mod' } : null;

  /* The road for Price changes: what is proven now, Coversight's call (this
     round, approved or not), the target (every ready change, later rounds too)
     and what a plate cost would unlock. Counted from the same changes as the
     headline and Balanced, never on their own. */
  const laterSum = later.filter((m) => m.ready && !m.done).reduce((t, c) => t + c.value, 0);
  const road = { now: bankedWeek, done: doneSum, round: openSum, later: laterSum, waiting: waitingSum, call: doneSum + openSum, target: doneSum + openSum + laterSum, claim: 'mod' };

  /* What the dishes earned after food this week: the per-dish rows add up to it. */
  /* Dishes earn at menu prices; the books are net sales less food (after comps, discounts and waste), so the two differ (teardown P2-12). */
  const books = d.week?.net != null && d.week?.food != null ? d.week.net - d.week.food : null;
  const contribution = { week: menu.reduce((t, m) => t + m.cm * m.units, 0), plates: menu.reduce((t, m) => t + m.units, 0), perPlate: cmW, books };

  return {
    period, status, headline, big, road, contribution, best, high, food, meanUnits, cmWeighted: cmW,
    good: best ? `${best.name} makes you the most money` : null,
    bad: high[0] ? `${high[0].name} costs too much to make (${pc(high[0].cost / high[0].price)} of its price)` : null,
    moves, ready, waiting, waitingSum, pick, sum, doneCount, doneSum, openSum, badSum, lab, balanced: bal, track, later, all, fence, keepOrders,
    progress: { done: doneCount, of: ready.length },
    waitCost: pick ? pick.value * WAIT_WEEKS : 0,
    weeks: { beat, of: recent.length, streak, slide, avg, wcm: cur?.wcm ?? cmW },
    list, corners, banked, bankedWeek, estimated, calls, target,
    dishes: menu.length,

  };
}

/**
 * The rows a plate-cost fix saves: what the room already entered for recipes,
 * with this dish's row replaced. Recipes replace their whole entry on save,
 * so the earlier rows travel with it.
 */
export function plateCostRows(prior, dish, cost) {
  const norm = (s) => String(s || '').trim().toLowerCase();
  const keep = (prior || []).filter((r) => norm(r.dish) !== norm(dish.name) && norm(r.dish) !== norm(dish.key));
  return [...keep, { dish: dish.name, price: dish.price, cost, ...(dish.added ? { units: dish.units, category: dish.cat } : {}) }];
}

/** Where a refused plate cost save is kept for the page to say (SaveState): one per dish, so the notice sits beside the field it is about. */
export const fixSlot = (dish) => `input:recipes:${dish.key}`;

/* What a person typed for a dish when a colleague's list was saved first. Their list is shown and nothing is merged,
 * so the field may be drawn again from their rows: the typed figure is kept here to redo, for as long as the page
 * still says the save was refused (engine.saveErrors), and no longer. In this tab only. */
const typed = new Map();
export const plateDraft = {
  keep(roomId, dish, text) { typed.set(`${roomId}/${dish.key}`, String(text)); },
  drop(roomId, dish) { typed.delete(`${roomId}/${dish.key}`); },
  /** @returns {string | null} */
  read(roomId, dish, eng) {
    const k = `${roomId}/${dish.key}`;
    if (!typed.has(k)) return null;
    if (!eng?.saveErrors?.[`${roomId}/${fixSlot(dish)}`]) { typed.delete(k); return null; }
    return typed.get(k);
  },
};

export { pc as pct, plural };

/* ------------------------------------------------------------------ change tracking */
/** What happens after a price change is approved, in order. Delivery only when the room sells on the apps. */
export const ROLLOUT = [
  { k: 'toast', label: 'Change the price in Toast', who: 'owner' },
  { k: 'apps', label: 'Update DoorDash and Uber Eats', who: 'owner', needs: 'apps' },
  { k: 'print', label: 'Reprint menus and table cards', who: 'gm' },
  { k: 'staff', label: 'Tell the team', who: 'gm' },
  { k: 'check', label: 'First receipt shows the new price', who: 'auto' },
];
const APP = /doordash|uber|grubhub|postmates|caviar/i;
const parsePrice = (id) => { const m = /^price:([\w-]+):([\d.]+)$/.exec(id || ''); return m ? { dish: m[1], to: +m[2] } : null; };
const dayOf = (iso) => String(iso || '').slice(0, 10);

/**
 * Every approved price change in this room, as menu versions: the changes
 * approved on the same day make one version. Each change carries its rollout
 * steps (ticked by a person, or by the data for "first receipt"), the test
 * that measures it, and what the reprint is waiting for.
 * @param {any} d deriveRoom
 * @param {{ tasks?: any[], rollout?: Record<string, Record<string, string>>, windows?: any[] }} [opts]
 */
export function menuChanges(d, { tasks = [], rollout = {}, windows = [] } = {}) {
  const apps = (d.room.channels || []).some((c) => APP.test(c.name) && c.sales > 0);
  const steps = ROLLOUT.filter((s) => s.needs !== 'apps' || apps);
  const ph = d.room.levers?.priceHistory || {};
  const rows = tasks
    .filter((t) => t.roomId === d.id && t.status !== 'cancelled' && parsePrice(t.approvalId))
    .map((t) => {
      const { dish, to } = parsePrice(t.approvalId);
      const m = d.menu.menu.find((x) => x.key === dish);
      const saved = rollout[t.approvalId] || {};
      const lastPaid = ph[dish]?.at(-1)?.price;
      const seen = lastPaid != null && Math.abs(lastPaid - to) < 0.01;
      const ticks = Object.fromEntries(steps.map((s) => [s.k, s.k === 'check' ? (seen ? 'data' : saved.check || null) : (saved[s.k] || (s.k === 'toast' && t.status === 'done' ? t.doneAt || t.createdAt : null))]));
      const w = windows.find((x) => x.roomId === d.id && x.dish === dish && x.status !== 'cancelled');
      const done = steps.filter((s) => ticks[s.k]).length;
      return {
        id: t.approvalId, taskId: t.id, dish, name: m?.name || dish, from: m ? m.price : null, to, at: t.createdAt, day: dayOf(t.createdAt),
        ticks, done, of: steps.length, live: !!ticks.toast, complete: done === steps.length,
        test: w ? { status: w.status, startedAt: w.startedAt } : null,
      };
    })
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const days = [...new Set(rows.map((r) => r.day))];
  const versions = days.map((day, i) => ({ n: i + 2, day, changes: rows.filter((r) => r.day === day) })).reverse();
  const printQueue = rows.filter((r) => r.live && !r.ticks.print);
  return { steps, rows, versions, printQueue, open: rows.filter((r) => !r.complete).length, apps };
}

/** One line for the team, in plain words, for every live change not yet told. */
export function teamNote(rows) {
  const list = rows.filter((r) => !r.ticks.staff);
  if (!list.length) return null;
  const parts = list.map((r) => `${r.name} is now ${money(r.to, { cents: r.to % 1 !== 0 })}${r.from != null ? ` (was ${money(r.from, { cents: r.from % 1 !== 0 })})` : ''}`);
  return `Heads up: ${parts.join('; ')}. Same dish, same portion. If a guest asks, say we updated a few prices to keep quality where it is.`;
}
