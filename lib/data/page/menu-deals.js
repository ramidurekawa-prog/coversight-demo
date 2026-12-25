/**
 * Specials and deals: what a deal really costs, what it most likely does,
 * and what it has done since it went live. Pure; browser and server share it.
 *
 * Three kinds:
 *   bundle     "Buy 3 tacos, get 1 free". For the guests who take it, the
 *              dish is cheaper by one in (buy + 1); the Price Lab's learned
 *              reaction says how many more they order. The free plate costs
 *              its food, not its menu price.
 *   threshold  "Free appetizer with $75 or more". Each one costs the
 *              appetizer's food; it pays for itself when guests spend up to
 *              the line. How many checks reach it is the owner's count (or
 *              Toast's check sizes when they come in), never a typed guess.
 *   comeback   "Free dessert on your next visit within 30 days", handed out on
 *              the receipt. It pays for itself when enough cards bring a
 *              guest back; the room's own money kept per guest says how many.
 *
 * Results come from the owner's weekly redemption count (or the POS discount
 * report when it's connected), and for a bundle the dish's own weeks.
 */
import { predict } from './menu-lab.js';
import { RECIPES } from '../seed.js';

const sum = (xs) => xs.reduce((s, x) => s + x, 0);
export const DEAL_KINDS = {
  bundle: { label: 'Buy some, get one free', icon: 'Gift', example: 'Buy 3 tacos, get 1 free' },
  threshold: { label: 'Free item over a check size', icon: 'Receipt', example: 'Free appetizer with $75 or more' },
  comeback: { label: 'Come-back offer', icon: 'Repeat', example: 'Free dessert on your next visit' },
};

/** What one guest brings in, kept after food and staff, from this room's week: the value of a return visit. */
export function keptPerGuest(d) {
  const w = d.week;
  return w.covers ? w.earned / w.covers : 0;
}
/** Food cost as a share of sales: what is kept from each extra dollar a guest spends, before staff. */
const marginRate = (d) => (d.week.net ? 1 - d.week.food / d.week.net : 0.7);

/**
 * @param {any} d deriveRoom
 * @param {any} lab learn(d)
 * @param {{ kind: string, dish?: string, buy?: number, free?: string, threshold?: number, checks?: number, takeUp?: number, cards?: number, days?: number }} deal
 */
/**
 * A deal's name, from the menu and the deal alone (the same words dealEconomics gives it), so the server can write its
 * Toast setup task from the saved deal without the economics. Null when a dish it names is not on the menu.
 * @param {{ key: string, name: string }[]} menu @param {any} deal
 */
export function dealTitle(menu, deal) {
  const find = (k) => (Array.isArray(menu) ? menu.find((m) => m.key === k) : null);
  if (!deal || typeof deal !== 'object') return null;
  if (deal.kind === 'bundle') { const m = find(deal.dish); return m ? `Buy ${Math.max(1, Math.round(deal.buy || 3))} ${m.name.toLowerCase()}, get 1 free` : null; }
  if (deal.kind === 'threshold') { const f = find(deal.free); return f ? `Free ${f.name.toLowerCase()} with $${Math.max(1, deal.threshold || 75)} or more` : null; }
  if (deal.kind === 'comeback') { const f = find(deal.free); return f ? `Free ${f.name.toLowerCase()} on your next visit within ${deal.days || 30} days` : null; }
  return null;
}

/** The Toast setup task for a deal that went live: one text for the Menu page and the server (server/tasks.ts refuseDeal). */
export function dealTask(menu, deal) {
  const title = dealTitle(menu, deal);
  if (!title) return null;
  return { title: `Set up the deal: ${title}`, system: 'Toast', diff: [['Discount in Toast', 'None', title], ['Who can use it', '—', deal.kind === 'comeback' ? 'Guests with the card' : 'Every guest']] };
}

export function dealEconomics(d, lab, deal) {
  const menu = d.menu.menu;
  const find = (k) => menu.find((m) => m.key === k);
  if (deal.kind === 'bundle') {
    const m = find(deal.dish);
    const buy = Math.max(1, Math.round(deal.buy || 3));
    if (!m) return null;
    const takeUp = Math.min(1, Math.max(0, deal.takeUp ?? 0.3));
    const share = 1 / (buy + 1);
    const effective = m.price * (1 - share);
    const base = { ...m, units: m.units * takeUp };
    const r = predict(lab, base, effective);
    const freePerWeek = r ? (r.plates * share) : (m.units * takeUp * share);
    return {
      kind: 'bundle', dish: m, buy, freeCost: m.cost, guestValue: m.price,
      perWeek: { free: freePerWeek, foodCost: freePerWeek * m.cost },
      kept: r ? r.kept : null, good: r ? r.good : null, bad: r ? r.bad : null, extraPlates: r ? r.plates - base.units : null,
      takeUp,
      breakEven: m.price - m.cost > 0 ? Math.ceil((freePerWeek * m.cost) / (m.price - m.cost)) : null,
      title: dealTitle(menu, deal),
    };
  }
  if (deal.kind === 'threshold') {
    const f = find(deal.free);
    const T = Math.max(1, deal.threshold || 75);
    if (!f) return null;
    const checks = Math.max(0, deal.checks ?? 0);
    const cost = checks * f.cost;
    const rate = marginRate(d);
    const spendUp = rate > 0 ? cost / rate : null;
    return {
      kind: 'threshold', dish: f, threshold: T, freeCost: f.cost, guestValue: f.price, checks,
      perWeek: { free: checks, foodCost: cost },
      spendUp, kept: null, good: null, bad: null,
      title: dealTitle(menu, deal),
    };
  }
  if (deal.kind === 'comeback') {
    const f = find(deal.free);
    if (!f) return null;
    const cards = Math.max(0, deal.cards ?? 0);
    const visit = keptPerGuest(d);
    const net = visit - f.cost;
    return {
      kind: 'comeback', dish: f, freeCost: f.cost, guestValue: f.price, cards, days: deal.days || 30,
      visit, netPerReturn: net,
      /* Some guests who redeem would have come back anyway; the offer pays when at
         least this share of redemptions are visits that wouldn't have happened. */
      newShare: visit > 0 ? Math.min(1, f.cost / visit) : null,
      perWeek: { free: null, foodCost: null },
      kept: null, good: null, bad: null,
      title: dealTitle(menu, deal),
    };
  }
  return null;
}

/**
 * What a deal must do to pay for itself, and what to count before approving
 * it, in plain words. A deal is judged on what it adds, not on how often it
 * is used: a free item many guests would have qualified for anyway loses money.
 * @param {any} d deriveRoom
 * @param {any} e dealEconomics(...)
 */
export function dealChecks(d, e) {
  if (!e) return null;
  const name = e.dish.name.toLowerCase();
  if (e.kind === 'bundle') {
    return {
      breakEven: e.breakEven != null ? `${e.breakEven} more ${e.breakEven === 1 ? 'plate' : 'plates'} a week at full price` : null,
      measure: `${capWord(name)} plates a week before it starts, and how many guests use the deal`,
    };
  }
  if (e.kind === 'threshold') {
    const rate = marginRate(d);
    const perCheck = rate > 0 ? e.freeCost / rate : null;
    return {
      breakEven: perCheck != null ? `each check that reaches $${e.threshold} adds about $${perCheck.toFixed(2)} it wouldn't have` : null,
      measure: `How many checks already reach $${e.threshold} today. If most do, the free item is a giveaway.`,
    };
  }
  return {
    breakEven: e.newShare ? `1 in ${Math.max(1, Math.round(1 / e.newShare))} cards brings back a guest who wouldn't have come` : null,
    measure: 'Cards handed out and cards brought back, each week',
  };
}
const capWord = (t) => t.charAt(0).toUpperCase() + t.slice(1);

/**
 * What a live deal has done: free plates given and their food, from the
 * weekly counts entered (or the POS discount report), and for a come-back
 * offer the share of cards that brought a guest back.
 * @param {any} deal saved deal with counts: [{ week, redeemed, given? }]
 */
export function dealResults(d, deal) {
  const counts = deal.counts || [];
  if (!counts.length) return null;
  const f = d.menu.menu.find((m) => m.key === (deal.kind === 'bundle' ? deal.dish : deal.free));
  const redeemed = sum(counts.map((c) => c.redeemed || 0));
  const given = sum(counts.map((c) => c.given || 0));
  const food = f ? redeemed * f.cost : 0;
  const out = { weeks: counts.length, redeemed, food, guestValue: f ? redeemed * f.price : 0 };
  if (deal.kind === 'comeback') {
    const visit = keptPerGuest(d);
    out.given = given;
    out.returnRate = given ? redeemed / given : null;
    out.kept = redeemed * visit - food;
  }
  return out;
}

/**
 * Guests by visit number, when guest data is connected: how many came once,
 * twice, three times or more, and the share who made it from each visit to
 * the next. Null without guest data, so nothing is claimed.
 * @param {{ visits?: number[] } | null} guests visits[i] = guests seen at least i+1 times
 */
export function visitLadder(guests) {
  const v = guests?.visits;
  if (!v || v.length < 2 || !v[0]) return null;
  return v.map((n, i) => ({ visit: i + 1, guests: n, onward: i + 1 < v.length && n ? v[i + 1] / n : null }));
}

/* ------------------------------------------------------------------ Coversight's deal picks
 * Deals Coversight recommends, from what the room buys and sells:
 *   - supplier prices (invoices) joined to each dish's recipe, so a deal never
 *     gives away a plate whose ingredients are climbing, and a plate that got
 *     cheaper to make is the first choice to give away;
 *   - how guests react to each dish's price (the Price Lab), so a bundle is
 *     picked only where the extra orders more than pay for the free plate;
 *   - what a plate costs against what guests see on the menu, so the free item
 *     feels big and costs little;
 *   - what a guest visit leaves the room, so a come-back offer's break-even is
 *     the room's own.
 * Every figure is computed by dealEconomics() on the same draft the builder
 * opens, so a pick and the deal it becomes always show the same number. */

/** A supplier move this large counts as rising or falling. */
export const COST_RISE = 0.05;
export const COST_FALL = -0.03;
/** A bundle is recommended only when it most likely keeps at least this much a week. */
export const DEAL_MIN = 5;
const pctOf = (r) => (r.p0 ? r.p1 / r.p0 - 1 : 0);

/** Each dish's ingredients with what their supplier price did, from the room's invoices. */
export function supplierMoves(d) {
  const inv = d.inv?.invoices || [];
  /** @type {Record<string, { item: string, vendor: string, pct: number }[]>} */
  const out = {};
  for (const m of d.menu.menu) {
    const parts = (RECIPES[m.key] || []).map(([item]) => inv.find((r) => r.item === item)).filter(Boolean);
    out[m.key] = parts.map((r) => ({ item: r.item, vendor: r.vendor, pct: pctOf(r) }));
  }
  return out;
}

/** The one supplier move that matters most for a dish: the largest rise, else the largest fall, else steady. */
export function costTrend(moves) {
  if (!moves?.length) return null;
  const up = [...moves].sort((a, b) => b.pct - a.pct)[0];
  if (up.pct >= COST_RISE) return { ...up, dir: 'up' };
  const down = [...moves].sort((a, b) => a.pct - b.pct)[0];
  if (down.pct <= COST_FALL) return { ...down, dir: 'down' };
  return { ...up, dir: 'flat' };
}

/** Another, busier dish that already uses one of this dish's ingredients. */
function sharedWith(d, m) {
  const mine = new Set((RECIPES[m.key] || []).map(([s]) => s));
  if (!mine.size) return null;
  const other = d.menu.menu.filter((x) => x.key !== m.key && !x.balancing && x.units > m.units && (RECIPES[x.key] || []).some(([s]) => mine.has(s)))
    .sort((a, b) => b.units - a.units)[0];
  if (!other) return null;
  const item = (RECIPES[other.key] || []).find(([s]) => mine.has(s))[0];
  return { item, dish: other };
}


/**
 * Up to four deals Coversight recommends, best first, plus the dishes to keep
 * out of deals because their costs are climbing.
 * @param {any} d deriveRoom
 * @param {any} lab learn(d)
 */
export function dealPicks(d, lab) {
  const menu = d.menu.menu.filter((m) => !m.balancing && m.units > 0);
  if (!menu.length) return { picks: [], avoid: [] };
  const moves = supplierMoves(d);
  const trend = Object.fromEntries(menu.map((m) => [m.key, costTrend(moves[m.key])]));
  const rising = (m) => trend[m.key]?.dir === 'up';
  const perGuest = d.week.covers ? d.week.net / d.week.covers : 0;
  const signals = (m) => {
    const t = trend[m.key];
    const out = [];
    if (t?.dir === 'down') out.push({ tone: 'good', icon: 'TrendingDown', text: `${t.item} down ${Math.round(-t.pct * 100)}% at ${t.vendor}` });
    else if (t?.dir === 'flat') out.push({ tone: 'good', icon: 'Minus', text: `${t.item}: supplier price steady` });
    const sh = sharedWith(d, m);
    if (sh) out.push({ tone: 'info', icon: 'Package', text: `Uses ${sh.item.toLowerCase()} you already buy for the ${sh.dish.name.toLowerCase()}` });
    return out;
  };
  const picks = [];

  /* 1. More plates: a bundle on a dish whose guests react to price strongly
     enough that the extra orders pay for the free plate. */
  const bundles = menu.filter((m) => !rising(m)).flatMap((m) => [2, 3, 4].map((buy) => {
    const draft = { kind: 'bundle', dish: m.key, buy, takeUp: 0.25 };
    const e = dealEconomics(d, lab, draft);
    return e && e.kept != null && e.kept >= DEAL_MIN ? { m, draft, e } : null;
  }).filter(Boolean)).sort((a, b) => b.e.kept - a.e.kept);
  const seen = new Set();
  for (const b of bundles) {
    if (seen.has(b.m.key) || seen.size >= 2) continue;
    seen.add(b.m.key);
    picks.push({
      id: `pick-bundle-${b.m.key}`, kind: 'bundle', draft: b.draft, econ: b.e, dish: b.m,
      drives: 'More plates', drivesIcon: 'UtensilsCrossed', value: b.e.kept, claim: 'mod',
      why: `Guests order a lot more ${b.m.name.toLowerCase()} when it costs less, so the free one pays for itself.`,
      signals: [{ tone: 'good', icon: 'Users', text: 'Guests react strongly to its price' }, ...signals(b.m)],
    });
  }

  /* The free item: most for guests per dollar it costs to make, never a dish
     whose costs are climbing. A plate that got cheaper to make wins a tie. */
  const ratio = (m) => (m.cost > 0 ? m.price / m.cost : 0) * (trend[m.key]?.dir === 'down' ? 1.1 : 1);
  const freebie = (pred) => menu.filter((m) => !rising(m) && m.price <= 12 && pred(m)).sort((a, b) => ratio(b) - ratio(a))[0] || null;

  /* 2. Bigger checks: a free starter once a check passes a line a little
     above what a table of two spends here. */
  const starter = freebie((m) => m.cat === 'Food');
  if (starter && perGuest > 0) {
    const two = perGuest * 2;
    const threshold = Math.ceil((two * 1.25) / 5) * 5;
    const draft = { kind: 'threshold', free: starter.key, threshold, checks: 0 };
    const e = dealEconomics(d, lab, draft);
    if (e) picks.push({
      id: `pick-threshold-${starter.key}`, kind: 'threshold', draft, econ: e, dish: starter,
      drives: 'Bigger checks', drivesIcon: 'Receipt', value: null, claim: null, tableOfTwo: two, threshold,
      why: `A table of two spends about $${Math.round(two)} here. Free ${starter.name.toLowerCase()} at $${threshold} gives them a reason to add one more thing.`,
      signals: signals(starter),
    });
  }

  /* 3. More return visits: a free dessert on the next visit, paid for when a
     few redemptions are guests who wouldn't have come back otherwise. */
  const sweet = freebie((m) => m.cat === 'Dessert') || freebie((m) => m.cat !== 'Alcohol' && m.key !== starter?.key);
  if (sweet) {
    const draft = { kind: 'comeback', free: sweet.key, days: 30, cards: 0 };
    const e = dealEconomics(d, lab, draft);
    if (e && e.newShare != null && e.visit > 0) picks.push({
      id: `pick-comeback-${sweet.key}`, kind: 'comeback', draft, econ: e, dish: sweet,
      drives: 'More return visits', drivesIcon: 'Repeat', value: null, claim: null,
      why: `A guest visit leaves you about $${Math.round(e.visit)}. The free ${sweet.name.toLowerCase()} pays for itself if 1 in ${Math.max(1, Math.round(1 / e.newShare))} cards brings back a guest who wouldn't have come.`,
      signals: signals(sweet),
    });
  }

  /* Keep out of deals: plates whose ingredients are climbing. */
  const avoid = menu.filter(rising).map((m) => ({ key: m.key, name: m.name, item: trend[m.key].item, vendor: trend[m.key].vendor, pct: trend[m.key].pct }))
    .sort((a, b) => b.pct - a.pct);
  return { picks: picks.slice(0, 4), avoid };
}
