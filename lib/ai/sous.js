/**
 * Sous, Coversight's AI teammate. This file is the part of Sous that needs no
 * AI provider: it reads a derived room (deriveRoom) into plain-sentence facts,
 * spots what's unusual against the room's own history, writes the brief and
 * answers questions from those facts only. It is pure and runs the same in the
 * browser, on the server and in tests.
 *
 * When an AI provider is switched on (server/ai/sous.ts), Claude writes the
 * brief and the answers from the same facts, and numbersOk() throws out any
 * text that contains a figure the facts don't. So every number a person reads
 * from Sous was computed by lib/data/model.js, never typed and never guessed.
 */
import { REORDER_DAYS } from '../data/stock-now.js';
import { money, tmpl } from '../data/model.js';
import { weekBrief } from '../data/weekbrief.js';
import { DEFAULT_TZ, isActive, localDay, queueView, todayCards } from '../data/page/today.js';
import { cardTrust } from '../data/page/today-brief.js';
import { tablesSentence } from '../data/page/throughput.js';
import { casebook, casebookFacts } from './casebook.js';
import { playbookFacts } from './network.js';
import { understand, understandingFacts } from './understanding.js';
import { learnedFact, noteFacts, noteWords } from './learn.js';
import { lineCheckFacts } from './playbook.js';
import { onOwnData } from '../data/own.js';
import { atRiskOf } from '../data/at-risk.js';
import { shadowFact, shadowReport } from '../data/shadow.js';
import { rankerExamples } from './brain.js';
import { evidenceFact, evidenceFor } from './evidence.js';
import { formatFact } from './formats.js';
import { evaluateRanker, rankerFact } from './ranker.js';
import { signalFact, signalStats } from './signals.js';
import { benchmarkFacts } from './benchmarks.js';
import { networkRankerFact } from './network-ranker.js';
import { patternFacts } from './patterns.js';
import { priorFact } from '../data/forecast/network-prior.js';
import { industryNeedsFact, supplierRiseFact, wageFact } from '../data/industry/index.js';
import { qualityFact } from '../data/day-quality.js';
import { behind, freshness } from '../data/freshness.js';

export const SOUS = {
  name: 'Sous',
  tagline: 'Your AI teammate',
  promise: 'Sous reads every number in your restaurant, tells you what changed and what to do next, and answers from your own records.',
};

/** Which parts of the business a floor manager's Sous talks about: tonight, stock and data. No P&L. */
const FLOOR_TOPICS = new Set(['today', 'service', 'stock', 'data', 'kitchen', 'help']);
/**
 * The facts a role may read: a floor manager gets tonight, stock and data (FLOOR_TOPICS) and the room's notes, never
 * labor cost, forecasts or the P&L. Every list of facts Sous answers from goes through it, including ones added after
 * sousFacts() (the detailed rows, server/brain-detail.ts), so a fact never skips the role's scope.
 */
export const scopeFacts = (facts, role) => (role === 'floor' ? facts.filter((f) => FLOOR_TOPICS.has(f.topic) || f.topic === 'notes') : facts);
/** Viewer roles Sous knows. An admin reads like an owner. */
export const sousRole = (role) => (role === 'gm' || role === 'floor' || role === 'accountant' ? role : 'owner');

const pct = (x, digits = 1) => `${(x * 100).toFixed(digits)}%`;
const $ = (n) => money(Math.round(n));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
const CLAIM_WORD = { est: 'estimated', mod: 'modeled', cau: 'measured in a test', book: 'verified', obs: 'observed', Simulated: 'simulated on past days', sim: 'simulated on past days' };

/** How many prior weeks a number is compared with, and how far out counts as unusual. */
export const NOTICE = { weeks: 8, sigma: 2 };

/* ------------------------------------------------------------------ noticed */

const WEEK_METRICS = [
  { k: 'net', label: 'Net sales', f: $, up: 'good', go: 'trends' },
  { k: 'covers', label: 'Covers', f: (x) => Math.round(x).toLocaleString('en-US'), up: 'good', go: 'trends' },
  { k: 'foodRate', label: 'Food cost', f: (x) => `${pct(x)} of sales`, up: 'warn', go: 'purchasing' },
  { k: 'labourRate', label: 'Labor cost', f: (x) => `${pct(x)} of sales`, up: 'warn', go: 'labour' },
  { k: 'check', label: 'Average spend per cover', f: (x) => money(x, { cents: true }), up: 'good', go: 'trends' },
  { k: 'excPct', label: 'Comps, voids and discounts', f: (x) => `${x.toFixed(1)}% of sales`, up: 'warn', go: 'controls' },
];

/**
 * What stands out in a room: weekly numbers outside the room's own normal
 * range, a register pattern past its control limit, stock used past tolerance,
 * a supplier price jump, and data that has gone stale. Every item is computed
 * from the room's data; an empty list means nothing stood out.
 * @param {any} d a derived room
 * @returns {{ id: string, topic: string, tone: 'warn'|'good'|'info', icon: string, title: string, text: string, claim: string, go: string, weight: number }[]}
 */
export function sousNoticed(d) {
  const out = [];
  const rows = (d.hist?.rows || []).filter((r) => Number.isFinite(r.net));
  const cur = rows[rows.length - 1];
  const prior = rows.slice(-(NOTICE.weeks + 1), -1);
  if (cur && prior.length >= 4) {
    for (const m of WEEK_METRICS) {
      const xs = prior.map((r) => r[m.k]).filter(Number.isFinite);
      if (xs.length < 4 || !Number.isFinite(cur[m.k])) continue;
      const mu = mean(xs);
      const sd = Math.sqrt(xs.reduce((s, x) => s + (x - mu) ** 2, 0) / (xs.length - 1));
      if (!(sd > 0)) continue;
      const z = (cur[m.k] - mu) / sd;
      if (Math.abs(z) < NOTICE.sigma) continue;
      const high = z > 0;
      const tone = (high ? m.up : m.up === 'good' ? 'warn' : 'good');
      out.push({
        id: `week:${m.k}`, topic: 'noticed', tone, icon: high ? 'TrendingUp' : 'TrendingDown', claim: 'obs', go: m.go, weight: Math.abs(z) * 100,
        title: `${m.label} ran ${high ? 'high' : 'low'} last week`,
        text: `${m.label} was ${m.f(cur[m.k])} in the week of ${cur.label}. Over the ${xs.length} weeks before, it usually sat between ${m.f(mu - sd)} and ${m.f(mu + sd)}.`,
      });
    }
  }
  for (const [k, word] of [['postVoid', 'voids after payment'], ['comps', 'comps'], ['disc', 'discounts']]) {
    const t = d.staff?.types?.[k];
    for (const s of t?.signals || []) {
      out.push({
        id: `register:${k}:${out.length}`, topic: 'comps', tone: 'warn', icon: 'ShieldCheck', claim: 'obs', go: 'controls', weight: 150 + (t.excess || 0) / 10,
        title: `One ${String(s.role || 'person').toLowerCase()}'s ${word} are above the normal range`,
        text: `One ${String(s.role || 'person').toLowerCase()}'s ${word} ran ${pct(s[`${k}Rate`])} of their sales. For their volume, anything up to ${pct(s[`${k}Ucl`])} is normal. It is a pattern to look into, not proof of anything.`,
      });
    }
  }
  const flagged = d.usage?.flagged || [];
  if (flagged.length) {
    const top = [...flagged].sort((a, b) => b.dollars - a.dollars)[0];
    out.push({
      id: 'stock:usage', topic: 'stock', tone: 'warn', icon: 'Package', claim: 'est', go: 'inventory', weight: 120 + top.dollars / 10,
      title: `${top.label} is being used faster than the recipes explain`,
      text: `${plural(flagged.length, 'item')} used more than recipes and sales explain. The biggest is ${top.label.toLowerCase()}: ${pct(top.pct)} over, about ${$(top.dollars)} since the last count (estimated). A spot count tells waste from portioning.`,
    });
  }
  const jump = [...(d.inv?.invoices || [])].filter((i) => i.pct >= 10 && i.priceLeg > 0).sort((a, b) => b.priceLeg - a.priceLeg)[0];
  if (jump) {
    out.push({
      id: 'vendor:price', topic: 'purchasing', tone: 'warn', icon: 'Truck', claim: 'obs', go: 'purchasing', weight: 110 + jump.priceLeg / 10,
      title: `${jump.vendor} raised ${jump.item.toLowerCase()} by ${Math.round(jump.pct)}%`,
      text: `${jump.vendor} raised ${jump.item.toLowerCase()} from ${money(jump.p0, { cents: true })} to ${money(jump.p1, { cents: true })} a ${jump.unit}, up ${Math.round(jump.pct)}%. At what you buy, that price change alone costs ${$(jump.priceLeg)} over the invoice period.`,
    });
  }
  const stale = (d.feeds || []).filter((f) => f.state === 'stale');
  if (stale.length) {
    const worst = [...stale].sort((a, b) => (b.risk || 0) - (a.risk || 0))[0];
    out.push({
      id: 'data:stale', topic: 'data', tone: 'warn', icon: 'Cable', claim: 'obs', go: 'sources', weight: 100 + (worst.risk || 0) / 10,
      title: `${stale.map((f) => f.name).join(' and ')} ${stale.length === 1 ? 'is' : 'are'} out of date`,
      text: `${stale.map((f) => `${f.name} was last updated ${f.last}`).join('; ')}.${worst.note ? ` ${worst.note}` : ''}`,
    });
  }
  return out.sort((a, b) => b.weight - a.weight);
}

/* ------------------------------------------------------------------ today */

/**
 * The card Sous leads with: the first one still open on Today, by the Today
 * page's own rules, so Sous never sends someone to a decision already made.
 * @param {any} d a derived room
 * @param {{ stored?: any, dismissed?: any, windows?: any[], tasks?: any[], now?: number }} [ctx] the room's saved queue and findings decisions, its tests and tasks
 * @returns {{ card: any | null, open: any[], view: any, today: string }}
 */
export function sousToday(d, { stored = null, dismissed = {}, windows = [], tasks = [], now = Date.now() } = {}) {
  const tz = d.room?.tz || DEFAULT_TZ;
  const today = localDay(now, tz, d.room?.dayStartsAt);
  const testing = windows.filter((w) => w.roomId === d.id && (w.status === 'running' || w.status === 'waiting')).map((w) => w.lever);
  const cards = todayCards(d, { today, testing, dismissed: dismissed || {}, tasks: tasks.filter((t) => t.roomId === d.id) });
  const view = queueView(stored, { today, own: onOwnData(d.room), now, tz, cards });
  const open = cards.filter((c) => isActive(c, view));
  return { card: open[0] || null, open, view, today };
}

/* ------------------------------------------------------------------ links */

/**
 * One ingredient seen from several pages at once: its supplier's price, how
 * fast it is being used, the dish it goes into and what the plan says to do.
 * This is what no single page shows. Each figure keeps its own claim: they
 * are never added together, because an observed cost and an estimate are not
 * the same kind of money.
 * @returns {{ id: string, topic: 'link', also: string[], label: string, go: string, text: string }[]}
 */
export function sousLinks(d) {
  const name = d.profile?.short || d.profile?.name || 'this location';
  const fill = (s) => tmpl(String(s ?? ''), d.tokens || {});
  const out = [];
  const jumps = (d.inv?.invoices || []).filter((i) => i.pct >= 10 && i.priceLeg > 0);
  const items = new Set([...jumps.map((i) => i.item), ...(d.usage?.flagged || []).map((f) => f.item)]);
  for (const item of items) {
    const inv = jumps.find((i) => i.item === item);
    const use = (d.usage?.flagged || []).find((f) => f.item === item);
    // The dish is the one the count's own note names ("142 grilled salmon a week").
    const dish = (d.menu?.menu || []).find((m) => (use?.why || '').toLowerCase().includes(m.name.toLowerCase()));
    const plan = dish && (d.plan?.sorted || []).find((c) => c.kind === 'price' && c.item === dish.key);
    const parts = [], also = [];
    if (inv) { parts.push(`${inv.vendor} raised its price ${Math.round(inv.pct)}%, which added ${$(inv.priceLeg)} over the invoice period (observed)`); also.push('purchasing'); }
    if (use) { parts.push(`it is being used ${pct(use.pct)} faster than recipes and sales explain, about ${$(use.dollars)} since the last count (estimated)`); also.push('stock'); }
    if (dish) { parts.push(`it goes into ${dish.name}, which sold ${dish.units} last week at ${$(dish.price)}`); also.push('menu'); }
    if (parts.length < 2) continue;
    if (plan) also.push('plan');
    out.push({
      weight: parts.length * 1e6 + (inv?.priceLeg || 0) + (use?.dollars || 0),
      id: `link:${item.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, topic: 'link', also, label: 'Across pages', go: inv ? 'purchasing' : 'inventory',
      short: `${item} connects ${[inv && 'Purchasing', use && 'Inventory', dish && 'Menu'].filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' and $1')}: one ingredient, ${parts.length === 2 ? 'two' : 'three'} places it is costing you.`,
      text: `${item} shows up in ${parts.length === 2 ? 'two' : 'three'} places at ${name}: ${parts.join('; ')}.${plan ? ` The plan's answer on the menu side: ${fill(plan.title).charAt(0).toLowerCase()}${fill(plan.title).slice(1)}.` : ''} Each figure has its own certainty, so they are not added together.`,
    });
  }
  // The two strongest connections: more would be a list, not an insight.
  return out.sort((a, b) => b.weight - a.weight).slice(0, 2).map(({ weight, ...l }) => l);
}

/* ------------------------------------------------------------------ facts */

/**
 * Everything Sous knows about a room, as plain sentences. Each fact carries
 * the screen it comes from and how sure its dollars are.
 * @param {any} d a derived room
 * @param {{ role?: string, windows?: any[], card?: any, open?: any[], noticed?: any[], group?: any, notes?: any[], learned?: any, day?: any, levels?: any, network?: any, signals?: any[], calls?: any[], ranker?: any, forecast?: any, shadow?: any, learning?: any[] }} [ctx] `learning` learningFacts() (lib/ai/learning.js); `signals` the saved 'brain.signals' and `calls` the saved 'sous.calls' (the brain's taps and call log); `forecast` the room's Covercast object or `shadow` a shadowReport(), for what past days say would have been saved; `network` is GET /api/network for a signed-in group (its `playbook`); `day` is the day loop's context (lib/ai/loop.js); `notes` is the room's notebook and `learned` is sousLearned(); `card` and `open` come from sousToday() (the Today page's own pick); `windows` are live test windows; `group` is deriveGroup() for people who see every room
 * @returns {{ id: string, topic: string, text: string, claim?: string, go?: string, label: string }[]}
 */
export function sousFacts(d, ctx = {}) {
  const role = sousRole(ctx.role);
  const name = d.profile?.short || d.profile?.name || 'This location';
  const fill = (s) => tmpl(String(s ?? ''), d.tokens || {});
  const facts = [];
  const add = (id, topic, label, go, text, claim) => facts.push({ id, topic, label, go, text: text.replace(/\s+/g, ' ').trim(), ...(claim ? { claim } : {}) });

  const wb = weekBrief(d.hist?.rows || []);
  if (wb) {
    const wk = wb.week;
    add('kept', 'week', 'Last week', 'week', `${name} kept ${$(wk.earned)} after food and labor in the week of ${wk.label}.`, 'mod');
    add('week', 'week', 'Last week', 'week', `${name} took ${$(wk.net)} in net sales in the week of ${wk.label}${wk.covers == null ? '' : ` from ${wk.covers.toLocaleString('en-US')} covers`}, and kept ${$(wk.earned)} after food and labor.`, 'obs');
    const dir = (n) => (n >= 0 ? 'more' : 'less');
    /* A room on its own data may have weeks missing: name the week compared against when it is not the one just before. */
    const before = wb.prev?.adjacent === false ? `the week of ${wb.prev.label}` : 'the week before';
    add('week-change', 'week', 'Last week', 'week', `That is ${$(Math.abs(wb.vsLast.earned))} ${dir(wb.vsLast.earned)} kept than ${before}${wb.weeksBefore >= 2 ? `, and ${$(Math.abs(wb.vsAvg4.earned))} ${dir(wb.vsAvg4.earned)} than the average of the ${wb.weeksBefore >= 4 ? 'four' : wb.weeksBefore === 3 ? 'three' : 'two'} weeks before` : ''}. The biggest reason against ${before} was ${wb.driver.label.toLowerCase()}, which ${wb.driver.amount >= 0 ? 'added' : 'took away'} ${$(Math.abs(wb.driver.amount))}.`, 'obs');
    const row = (d.hist?.rows || []).find((r) => r.label === wk.label);
    if (row?.labour > 0) add('labor-cost', 'labor', 'Labor', 'labour', `Hourly labor at ${name} was ${$(row.labour)} in the week of ${wk.label}, ${pct(wk.labourRate)} of sales.`, 'obs');
    add('rates', 'costs', 'Trends', 'trends', `Food cost was ${pct(wk.foodRate)} of sales and labor was ${pct(wk.labourRate)} of sales in the week of ${wk.label}.`, 'obs');
  } else if (d.week && d.week.netKnown === false) {
    /* A room on its own data with no sales entered yet: there is no week to describe, and Sous says so. */
  } else if (d.week && (d.week.covers == null || d.week.earned == null)) {
    /* Only what was entered: guests, and what was kept after food and labor, are left out until they are known. */
    const guests = d.week.covers == null ? '' : ` from ${d.week.covers.toLocaleString('en-US')} covers`;
    const missing = [d.week.food == null && 'recipe costs', d.week.labour == null && 'labor'].filter(Boolean).join(' and ');
    add('week', 'week', 'Last week', 'week', `${name} took ${$(d.week.net)} in net sales last week${guests}.${missing ? ` What it kept after food and labor is not known yet: it needs ${missing}.` : ''}`, 'obs');
  } else if (d.week) {
    add('week', 'week', 'Last week', 'week', `${name} took ${$(d.week.net)} in net sales last week from ${d.week.covers.toLocaleString('en-US')} covers, and kept ${$(d.week.earned)} after food and labor.`, 'obs');
  }

  const live = d.banked?.live || [];
  if (d.banked?.week > 0) {
    add('saved', 'saved', 'Proof', 'proof', `${name} has ${plural(live.length, 'verified change')} saving ${$(d.banked.week)} a week, counted at the low end of what was measured: ${live.map((p) => p.title).join('; ')}. Verified savings to date are ${$(d.banked.toDate)}.`, 'book');
  } else {
    add('saved', 'saved', 'Proof', 'proof', `Nothing at ${name} is verified yet, so nothing is counted as saved. Findings stay estimates until a 28-day test measures them.`);
  }
  const testing = (d.proofs || []).filter((p) => p.outcome === 'testing');
  if (testing.length) add('tests', 'tests', 'Proof', 'proof', `${plural(testing.length, 'change')} ${testing.length === 1 ? 'is' : 'are'} being tested now: ${testing.map((p) => p.title).join('; ')}. Nothing from a test counts as saved until it finishes.`);
  const wins = (ctx.windows || []).filter((w) => w.roomId === d.id);
  if (wins.length) {
    const open = wins.filter((w) => w.status === 'running' || w.status === 'waiting');
    add('windows', 'tests', 'Test windows', 'windows', `${plural(wins.length, 'test')} started here, ${open.length} still open: ${wins.slice(0, 6).map((w) => `${w.title} (${w.status === 'waiting' ? 'waiting for the next week of data' : w.status})`).join('; ')}.`);
  }
  const reversed = d.banked?.reversed || [];
  if (reversed.length) add('reversed', 'saved', 'Proof', 'proof', `${plural(reversed.length, 'saving')} ${reversed.length === 1 ? 'was' : 'were'} reversed after a guardrail slipped: ${reversed.map((p) => p.title).join('; ')}. Reversed savings are removed from the total.`);

  const chosen = (d.plan?.sorted || []).filter((c) => d.plan.chosen?.has?.(c.id));
  if (chosen.length) {
    add('plan', 'plan', 'The plan', 'plan', `This week's plan at ${name} has ${plural(chosen.length, 'move')}, best return on a manager's hour first: ${chosen.map((c) => `${c.title} (about ${$(c.value)} a week, ${CLAIM_WORD[c.claim] || 'estimated'}${c.needs ? `, waiting on ${c.needs}` : ''})`).join('; ')}. These are potential, not saved, until tested.`, chosen[0].claim);
    add('top', 'plan', 'The plan', 'plan', `The best next move at ${name} is: ${chosen[0].title}. It is worth about ${$(chosen[0].value)} a week (${CLAIM_WORD[chosen[0].claim] || 'estimated'}; likely between ${$(chosen[0].lo)} and ${$(chosen[0].hi)}). ${chosen[0].why || ''}`, chosen[0].claim);
  }

  /* Every change found, added up once (lib/data/potential.js): the same weekly total every money page leads with. */
  const pot = d.potential;
  if (pot?.count > 0 && pot.value > 0.5) {
    add('potential', 'plan', 'This week', 'week', `Every change found at ${name}, added up once with no dollar counted twice, is worth about ${$(pot.value)} a week across ${plural(pot.count, 'change')} (likely between ${$(pot.lo)} and ${$(pot.hi)})${pot.held.count ? `; ${$(pot.held.value)} of it waits on data` : ''}. It is potential, not saved, until each change is tested.`, pot.claim);
  }

  const queue = ctx.open || d.queue || [];
  const card = ctx.card === undefined ? queue[0] : ctx.card;
  if (queue.length) add('today', 'today', 'Today', 'today', `${plural(queue.length, 'thing')} on Today at ${name}: ${queue.map((c) => fill(c.title)).join('; ')}.`);
  /* A room with no data has nothing on Today because nothing was read, not because nothing needs anyone. */
  else if (d.blank) add('today', 'today', 'Today', 'today', `${name} has no data yet, so Today has nothing to show. Add a day’s sales to start.`);
  else if (ctx.open) add('today', 'today', 'Today', 'today', `Nothing is waiting on you on Today at ${name} right now.`);
  // Advice resting on a feed that is behind is held back, the way Today holds it back.
  const late = card ? cardTrust(card, d, null).delayed : null;
  if (card) add('today-first', 'today', 'Today', 'today', `${late ? `First on Today, check before you act: ${fill(card.title)}. ${late.name} was last updated ${late.last}, so confirm who is on first.` : `First on Today: ${fill(card.title)}.`} ${fill(card.body)}${card.value && card.claim && card.claim !== 'none' ? ` Worth ${fill(card.value)} (${CLAIM_WORD[card.claim] || 'estimated'}).` : ''}`, card.claim && card.claim !== 'none' ? card.claim : undefined);

  const feeds = d.feeds || [];
  const stale = feeds.filter((f) => f.state === 'stale');
  /* 'Up to date' is only said about sources that are connected: with none, the next fact says what is not connected. */
  if (feeds.length && (stale.length || feeds.some((f) => f.state !== 'off'))) add('data', 'data', 'Sources', 'sources', stale.length
    ? `${plural(stale.length, 'data source')} at ${name} ${stale.length === 1 ? 'is' : 'are'} out of date: ${stale.map((f) => `${f.name} (last updated ${f.last})`).join('; ')}. ${stale.map((f) => f.note).filter(Boolean).join(' ')}`
    : `Every connected data source at ${name} is up to date.`);
  const off = feeds.filter((f) => f.state === 'off');
  /* What each figure is complete through, on the business day (lib/data/freshness.js): the same answer Today, Service and Connections give. */
  const through = Object.keys(d.dataThrough || {}).length ? freshness(d.dataThrough, localDay(ctx.now ?? Date.now(), d.room?.tz || DEFAULT_TZ, d.room?.dayStartsAt)).filter((r) => r.state !== 'none') : [];
  const lateDays = behind(through);
  if (through.length) add('data-through', 'data', 'Sources', 'sources', lateDays.length
    ? `${lateDays.map((r) => r.say).join(' ')}${lateDays.some((r) => r.missing) ? ` Figures that read ${lateDays.length === 1 ? 'it' : 'them'} stop at that day until the missing days come in.` : ''}`
    : `${through.map((r) => r.say).join(' ')}`, 'obs');
  if (off.length) add('data-off', 'data', 'Sources', 'sources', `${plural(off.length, 'data source')} not connected yet: ${off.map((f) => `${f.name}${f.note ? ` (${f.note})` : ''}`).join('; ')}`);

  if (d.chan?.deliverySales > 0) add('delivery', 'delivery', 'Delivery & channels', 'channels', `Delivery was ${$(d.chan.deliverySales)} last week, ${pct(d.chan.deliveryShare)} of sales, with ${$(d.chan.deliveryRefunds)} refunded. ${[...(d.chan.delivery || []), d.chan.channels?.[0]].some((c) => c && c.per100 == null) ? 'What each channel leaves after food, fees and packaging is not known yet: it needs each channel’s commission and packaging cost, and recipe costs.' : `${(d.chan.delivery || []).map((c) => `${c.name} leaves about ${$(c.per100)} of every $100 after food, fees and packaging`).join('; ')}; dine-in leaves about ${$(d.chan.channels?.[0]?.per100 ?? 0)}.`}`, 'obs');

  const c2 = (n) => money(n, { cents: true });
  const perOrder = (d.chan?.groups || []).filter((g) => g.per && g.orders > 0);
  if (perOrder.length) add('per-order', 'delivery', 'Sales channels', 'channels', `What each order left after food, fees, packaging and refunds, before staff pay: ${perOrder.map((g) => `${g.name.toLowerCase()} ${c2(g.per.left)} from a ${c2(g.per.check)} order`).join('; ')}.`, 'mod');
  const togo = (d.chan?.channels || []).filter((c) => c.box && c.orders > 0);
  if (togo.length && d.pack) {
    const est = d.pack.priced.standard;
    const top = togo[0].box.lines[0];
    const use = d.pack.use;
    if (use?.flagged.length) add('packaging-use', 'delivery', 'Sales channels', 'channels', `In the last 28 days ${use.flagged.map((r) => `${Math.round(r.bought)} ${r.name.toLowerCase()}s were bought for about ${Math.round(r.needed)} that orders needed`).join('; ')}. That is about ${$(use.week)} a week of packaging going out beyond the spec, estimated.`, 'est');
    add('packaging', 'delivery', 'Sales channels', 'channels', `Packaging costs ${togo.map((c) => `${c2(c.per.packaging)} per ${c.name} order`).join(', ')}. The biggest piece is the ${top.name.toLowerCase()} at ${c2(top.unitCost)}. ${est ? `${plural(est, 'supply price')} ${est === 1 ? 'is a typical case price' : 'are typical case prices'} until your invoices replace them.` : 'Every supply price is from your invoices.'}`, est ? 'est' : 'mod');
  }

  if (d.staff?.weekTotal > 0) add('comps', 'comps', 'Controls', 'controls', `Comps, voids and discounts ran ${$(d.staff.weekTotal)} a week at ${name}. ${d.staff.signalCount ? `${plural(d.staff.signalCount, 'pattern')} sat above the normal range for that person's volume.` : 'Nobody is outside the normal range for their volume.'}`, 'obs');

  const flagged = d.usage?.flagged || [];
  if (flagged.length) add('stock', 'stock', 'Inventory & waste', 'inventory', `${plural(flagged.length, 'item')} at ${name} used more than recipes and sales explain: ${flagged.map((f) => `${f.label} (${pct(f.pct)} over, about ${$(f.dollars)})`).join('; ')}. Together that runs about ${$(d.usage.week)} a week (estimated). A spot count separates waste from portioning.`, 'est');

  // What is on the shelf now (lib/data/stock-now.js): the last count worked forward. Modeled; the order is only ever a draft.
  const low = d.stock?.ready ? d.stock.low : [];
  const lowList = low.map((r) => r.label + ' (about ' + r.onHand + ' ' + r.unit + ' left, ' + r.daysLeft + ' days)').join('; ');
  if (low.length) add('stock-now', 'stock', 'Food & drink used', 'inventory', `Worked forward from the count on ${d.stock.countDate}, ${plural(low.length, 'item')} at ${name} ${low.length === 1 ? 'runs' : 'run'} out in under ${REORDER_DAYS} days: ${lowList}. Food & drink used has an order draft for each supplier; Coversight never sends it.`, 'mod');
  else if (d.stock?.ready) add('stock-now', 'stock', 'Food & drink used', 'inventory', `Worked forward from the count on ${d.stock.countDate}, every counted item at ${name} lasts at least ${REORDER_DAYS} more days.`, 'mod');

  const inv = d.inv;
  if (inv?.byVendor?.length && inv.priceLeg > 0) add('purchasing', 'purchasing', 'Purchasing', 'purchasing', `Supplier price changes added ${$(inv.priceLeg)} to ${name}'s invoices this period. Most of it: ${inv.byVendor.filter((v) => v.leg > 0).slice(0, 3).map((v) => `${v.vendor} ${$(v.leg)}`).join('; ')}.`, 'obs');

  const menu = d.menu?.menu || [];
  if (menu.length) {
    const byProfit = [...menu].sort((a, b) => b.cm * b.units - a.cm * a.units);
    add('menu', 'menu', 'Menu', 'menu', `${name}'s menu earns ${money(d.menu.cmWeighted, { cents: true })} a dish after food cost, on average. The biggest earners last week: ${byProfit.slice(0, 3).map((m) => `${m.name} (${m.units} sold at ${$(m.price)}, ${money(m.cm, { cents: true })} each after food cost)`).join('; ')}.`, 'obs');
  }
  const t = d.room?.tickets;
  if (t?.bottleneck) add('kitchen', 'kitchen', 'Kitchen', 'kitchen', `${t.manager ? tmpl(t.manager, d.tokens || {}) : `The ${t.bottleneck} station is the bottleneck.`} ${t.fix ? `What would help: ${t.fix}` : ''}`, 'obs');
  if (d.room?.labour?.note) add('labor', 'labor', 'Labor', 'labour', tmpl(d.room.labour.note, d.tokens || {}), 'obs');
  // Where the day's prep list and next week's schedule are: both sized from Covercast on their pages.
  add('prep', 'kitchen', 'Kitchen', 'kitchen', 'Kitchen speed has today’s prep list, dish by dish, sized to Covercast’s guest forecast, with each dish’s ingredients held against what is on the shelf.');
  add('schedule', 'labor', 'Labor', 'labour', 'Labor can build next week’s schedule: servers sized to Covercast’s forecast by the hour and filled from the team, with overtime and close-then-open warnings. A GM or owner approves it, and it downloads for 7shifts.');
  const tablesSaid = tablesSentence(d.tables, name);
  if (tablesSaid) add('seats', 'seats', 'Throughput', 'throughput', tablesSaid, 'obs');

  // The rest of the group, for people who run all of it: this is what lets one page's agent compare rooms.
  const others = role === 'gm' || role === 'floor' ? [] : (ctx.group?.rows || []).filter((r) => r.id !== d.id);
  if (others.length) {
    const all = ctx.group.rows;
    add('group', 'group', 'All locations', 'portfolio', `Across the group's ${all.length} rooms last week: ${all.map((r) => `${r.name} kept ${$(r.earned)} on ${$(r.net)} of sales${r.banked > 0 ? `, with ${$(r.banked)} a week verified saved` : ''}`).join('; ')}. Verified savings across the group are ${$(ctx.group.banked)} a week.`, 'obs');
    // The same ranking as the Scoreboard: money at risk a week (lib/data/at-risk.js, teardown P1-06).
    const risked = all.map((r) => ({ r, risk: r.d ? atRiskOf(r.d, { matchedWeeks: ctx.group.matchedWeeks || [], real: onOwnData(r.d.room) }) : null }));
    const top = risked.filter((x) => x.risk?.total > 0).sort((a, b) => b.risk.total - a.risk.total)[0];
    if (top) {
      const why = [top.risk.below > 0 ? `${$(top.risk.below)} under its green line last week` : '', top.risk.paused > 0 ? `${$(top.risk.paused)} a week of verified savings paused` : ''].filter(Boolean).join(' and ');
      add('group-needs', 'group', 'All locations', 'portfolio', `The room with the most money at risk is ${top.r.name}: ${why}${top.r.stale ? `, and ${plural(top.r.stale, 'data source')} there ${top.r.stale === 1 ? 'is' : 'are'} out of date` : ''}.`);
    }
  }

  for (const l of sousLinks(d)) facts.push(l);

  const noticed = ctx.noticed || sousNoticed(d);
  noticed.forEach((n) => add(`noticed:${n.id}`, n.topic === 'noticed' ? 'noticed' : n.topic, 'Sous noticed', n.go, n.text, n.claim));
  /* 'Inside its normal range' needs a range: the latest week and at least four before it. */
  if (!noticed.length && (d.hist?.rows || []).filter((r) => Number.isFinite(r.net)).length >= 5) add('noticed:none', 'noticed', 'Sous noticed', 'trends', `Nothing unusual at ${name} last week: sales, covers, food cost and labor all sat inside their normal range.`);

  // The spoken version of each record: one or two short sentences the way a person would say it across the pass,
  // and the one thing to do. This is what an answer shows first; the full record waits behind "Show why".
  const more = (n) => (n >= 0 ? 'more' : 'less');
  const chans = d.chan?.delivery || [];
  const worstChan = chans.every((c) => c.per100 != null) && d.chan?.channels?.[0]?.per100 != null ? [...chans].sort((x, y) => x.per100 - y.per100)[0] : null;
  const best = [...menu].sort((x, y) => y.cm * y.units - x.cm * x.units)[0];
  const SAY = {
    week: wb && [`You kept ${$(wb.week.earned)} last week, after food and labor.`],
    'week-change': wb && [`You kept ${$(Math.abs(wb.vsLast.earned))} ${more(wb.vsLast.earned)} than the week before. The main reason was ${wb.driver.label.toLowerCase()}.`],
    'labor-cost': wb && [`Labor took ${pct(wb.week.labourRate)} of your sales last week.`, 'Open Labor to see where the hours went.'],
    rates: wb && [`Food took ${pct(wb.week.foodRate)} of sales last week. Labor took ${pct(wb.week.labourRate)}.`],
    saved: d.banked?.week > 0 ? [`You are saving ${$(d.banked.week)} a week. That is proven, not a guess.`] : ['Nothing is proven yet, so I count nothing as saved.', 'Start one test. A test is how a saving gets proven.'],
    tests: [`${plural(testing.length, 'change')} ${testing.length === 1 ? 'is' : 'are'} being tested right now. I will tell you when ${testing.length === 1 ? 'it finishes' : 'they finish'}.`],
    top: chosen[0] && [`Your best next move is worth about ${$(chosen[0].value)} a week. It is not saved until we test it.`, `${chosen[0].title}.`],
    potential: pot?.count > 0 && pot.value > 0.5 && [`Everything I found, added up, could keep about ${$(pot.value)} a week.`, 'None of it is saved until we test it. Start with the best move.'],
    plan: chosen[0] && [`You have ${plural(chosen.length, 'move')} on this week's plan. The first is the best use of an hour.`, `${chosen[0].title}.`],
    today: queue.length ? [`${plural(queue.length, 'thing')} ${queue.length === 1 ? 'needs' : 'need'} you today.`] : d.blank ? ['There is no data yet, so I have nothing to check today.', 'Add a day’s sales to start.'] : ['Nothing needs you today.'],
    'today-first': card && [late ? `Check who is working before you do this. ${late.name} is out of date.` : 'Do this first today.', `${fill(card.title).replace(/^Approve:\s*/i, '').replace(/^./, (c) => c.toUpperCase())}.`],
    data: [stale.length ? `${stale.map((f) => f.name).join(' and ')} ${stale.length === 1 ? 'is' : 'are'} out of date. I can't fully trust numbers that depend on ${stale.length === 1 ? 'it' : 'them'}.` : 'All your data is up to date.', stale.length ? 'Open Sources and reconnect.' : ''],
    'data-off': [`${plural(off.length, 'data source')} ${off.length === 1 ? 'is' : 'are'} not connected yet.`, 'Connect one, or type the numbers in by hand.'],
    delivery: worstChan && [`${worstChan.name} leaves you about ${$(worstChan.per100)} of every $100. Dine-in leaves about ${$(d.chan.channels?.[0]?.per100 ?? 0)}.`],
    'per-order': perOrder.length && [`${perOrder.map((g) => `A ${g.name.toLowerCase().replace(/ apps$/, '')} order leaves you ${c2(g.per.left)}`).join('. ')}.`],
    'packaging-use': d.pack?.use?.flagged.length && [`You buy more ${d.pack.use.flagged.map((r) => r.name.toLowerCase()).join(' and ')} than your orders need. That is about ${$(d.pack.use.week)} a week.`, 'Hand cutlery and napkins out only when the guest asks.'],
    packaging: togo.length && d.pack && [`Packaging costs ${c2(togo[0].per.packaging)} on every ${togo[0].name.toLowerCase()} order.`, d.pack.priced.standard ? 'Add what you pay for boxes and bags, and it becomes yours.' : ''],
    comps: d.staff && [d.staff.signalCount ? `Comps, voids and discounts ran ${$(d.staff.weekTotal)} a week. ${plural(d.staff.signalCount, 'pattern')} ${d.staff.signalCount === 1 ? 'looks' : 'look'} unusual.` : `Comps, voids and discounts ran ${$(d.staff.weekTotal)} a week. Nothing looks unusual.`, d.staff.signalCount ? 'Look at the pattern before you talk to anyone.' : ''],
    stock: flagged.length && [`${plural(flagged.length, 'item')} ${flagged.length === 1 ? 'is' : 'are'} being used up too fast. That is about ${$(d.usage.week)} a week, estimated.`, 'Count them this week.'],
    'stock-now': d.stock?.ready && (low.length ? [`${low[0].label} ${low[0].daysLeft > 0 ? `runs out in about ${low[0].daysLeft} days` : 'may already be out'}${low.length > 1 ? ', and others soon after' : ''}.`, 'Order it today. The draft is ready on Food & drink used.'] : [`Everything you counted lasts at least ${REORDER_DAYS} more days.`]),
    prep: ['Today’s prep list is on Kitchen speed, dish by dish.', 'Prep to it, and tick each dish off.'],
    schedule: ['I can build next week’s schedule from the forecast.', 'Open Labor and tap Build next week’s schedule.'],
    purchasing: inv?.priceLeg > 0 && [`Suppliers raised prices. It added ${$(inv.priceLeg)} to your invoices.`, 'Ask for the old price back. I can draft the email.'],
    menu: best && [`Your biggest earner is ${best.name}.`],
    kitchen: t?.bottleneck && [`${t.bottleneck} is what slows your kitchen down.`, t.fix || ''],
    'noticed:none': ['Nothing unusual last week. Everything was in its normal range.'],
    'data-through': lateDays.length ? [lateDays[0].say, lateDays[0].state === 'failing' ? 'Check the Toast connection on the Data page.' : lateDays[0].source === 'Toast' ? 'Upload the latest Toast export, or check the connection.' : 'Add the missing days on the Data page.'] : null,
  };
  for (const f of facts) {
    const sp = SAY[f.id] || (f.id.startsWith('noticed:') ? [`${noticed.find((n) => `noticed:${n.id}` === f.id)?.title || firstSentence(f.text).replace(/\.$/, '')}.`] : null);
    if (sp?.[0]) { f.say = sp[0]; if (sp[1]) f.todo = sp[1]; }
  }

  // What the room has taught Sous: its notebook, and which kinds of change have worked here.
  for (const n of noteFacts(ctx.notes)) facts.push(n);
  const taught = ctx.learned ? learnedFact(d, ctx.learned) : null;
  if (taught) facts.push(taught);
  // Each consultant's casebook: how often its calls held up, how good its estimates are, the level it has earned.
  // A floor lead is not shown the group's record; it is about whole rooms.
  // Mise's understanding, level by level, and what would teach it more.
  if (role !== 'floor') {
    const rooms = Object.fromEntries((ctx.group?.rows || []).map((r) => [r.id, r.name]));
    const own = (ctx.windows || []).length ? ctx.windows : undefined;
    const book = casebook(d, { windows: own, rooms, levels: ctx.levels, playbook: ctx.network?.playbook });
    for (const f of casebookFacts(book, name)) facts.push(f);
    // What restaurants like this one in other groups learned, once a signed-in group has the network to read.
    if (ctx.network?.playbook) for (const f of playbookFacts(ctx.network.playbook)) facts.push(f);
    // The network layer (docs/NETWORK_LAYER.md): each only when the server passed it in.
    for (const f of networkFacts(ctx.network)) facts.push(f);
    for (const f of understandingFacts(understand(d, { group: ctx.group, book, tasks: ctx.day?.tasks, notes: ctx.notes, mem: ctx.mem, day: ctx.day }))) facts.push(f);
  }

  // What each specialist's line check found, could not check yet, and the rules it works to.
  for (const c of lineCheckFacts(d, ctx.day || {})) facts.push(c);

  // The brain (docs/BRAIN.md): the kind of place, what this room's taps taught it, whether approved changes
  // show in the data, which ranking is in use, and what past days say it would have saved. Each only when
  // what it is built from was passed in; none of them adds a figure of its own.
  facts.push(formatFact(d));
  // What was learned sits with the track record ('track'), and a simulation with the tests that would prove it
  // ('tests'): neither is ever the answer to "what have we saved".
  if (Array.isArray(ctx.signals) && ctx.signals.length) {
    const learnedTaps = signalFact(signalStats(ctx.signals));
    if (learnedTaps) facts.push(learnedTaps);
    facts.push(rankerFact(ctx.ranker || evaluateRanker(rankerExamples(d, { signals: ctx.signals, calls: ctx.calls }))));
  } else if (ctx.ranker) facts.push(rankerFact(ctx.ranker));
  if (Array.isArray(ctx.day?.tasks)) {
    const done = evidenceFact(evidenceFor(ctx.day.tasks, d.id, { room: d.room }), name);
    if (done) facts.push(done);
  }
  const shadow = ctx.shadow || (ctx.forecast ? shadowReport(d, { forecast: ctx.forecast }) : null);
  const past = shadow ? shadowFact(shadow) : null;
  if (past) facts.push(past);
  // What the brain learned from measured results, the person's edits, overlapping tests, effect sizes, the tests that
  // could teach this week and its second choices (lib/ai/learning.js learningFacts), each only past its own floor.
  for (const f of Array.isArray(ctx.learning) ? ctx.learning : []) if (f?.id && f.say) facts.push(f);
  // Covercast's self-check (scored calls, misses in dollars, the range, a changed restaurant) and the days left out.
  for (const f of forecastFacts(ctx.forecast, name)) facts.push(f);

  return scopeFacts(facts, role);
}

/**
 * What Covercast's self-check says (lib/data/forecast/tune.js: every day-before
 * call scored by kind of night and service, misses priced, the range checked, a
 * changed restaurant noticed) and the days it left out before learning
 * (lib/data/day-quality.js). Each is silent below its own floor, so a sample
 * room's forecast adds nothing.
 * @param {any} cc a room's Covercast (covercastRoom() or the server's forecast) @param {string} [name]
 */
export function forecastFacts(cc, name = '') {
  if (!cc?.ready) return [];
  const out = [...(Array.isArray(cc.tune?.facts) ? cc.tune.facts : [])];
  const q = cc.quality?.days?.length ? qualityFact(cc.quality, name) : null;
  if (q) out.push(q);
  return out.filter((f) => f?.id && f.say);
}

/**
 * Facts from the network layer, each only when its part was passed in
 * (`{ sharing, pattern, benchmarks, prior, ranker, industry }`), so a caller
 * that passes none gets none and nothing else changes. Each is silent below
 * its floor, so a group that has not said yes to sharing, with an empty
 * network and no outside data on file, gets exactly the facts it had before.
 * The one exception is the owner's own choice: a group that said yes gets the
 * `network:pattern` fact (what it shares) whatever the pool's size, because
 * server/network-layer.ts layerFor() passes `pattern` only under that yes.
 * That adds a fact (and so changes Sous's facts and Mise's brief hash); it
 * never changes the forecast or the move order.
 *  - `pattern` (buildPattern()'s result): only once the pattern is built;
 *  - `benchmarks`: only rows with a band (benchmarkFacts is empty when off);
 *  - `prior` (priorStatus()): only while it is on, never the "Off" sentence;
 *  - `ranker` (pickNetworkRanker().report): only once the room has enough
 *    answered calls for the gate to have judged it;
 *  - `industry`: a supplier's rise only against a fresh index point for the
 *    same months, the wage only when one is on file, and what is missing only
 *    once some outside data is on file.
 * Benchmarks are bands, never another restaurant's value; industry figures are
 * only fed or entered ones, and a wage is always a summary to confirm with payroll.
 * @param {any} network
 */
export function networkFacts(network) {
  const n = network && typeof network === 'object' ? network : {};
  const out = [];
  if (n.pattern?.pattern) out.push(...patternFacts({ ...n.pattern, ...(typeof n.sharing === 'boolean' ? { sharing: n.sharing } : {}) }));
  if (n.benchmarks) out.push(...benchmarkFacts(n.benchmarks));
  if (n.prior?.on === true) out.push(priorFact(n.prior));
  const r = n.ranker;
  if (r && Number.isFinite(r.n) && Number.isFinite(r.need) && r.n >= r.need) out.push(networkRankerFact(r));
  const ind = n.industry;
  if (ind && Array.isArray(ind.points)) {
    for (const s of Array.isArray(ind.supplier) ? ind.supplier : []) {
      const f = supplierRiseFact({ ...s, points: ind.points, today: ind.today });
      if (f) out.push(f);
    }
    const onFile = ind.points.some((p) => typeof p?.value === 'number');
    if (ind.state) {
      // wageFact claims Observed only when a rate is on file; with none it would only ask for one.
      const w = wageFact(ind.points, { state: ind.state, city: ind.city, today: ind.today });
      if (w.claim) out.push(w);
    }
    const needs = onFile ? industryNeedsFact(ind.needs) : null;
    if (needs) out.push(needs);
  }
  return out;
}

/* ------------------------------------------------------------------ brief */

/**
 * The brief Sous opens with: one headline, up to three short lines, and the
 * one thing to do. Ordered for the person reading it.
 * @param {any} d a derived room
 * @param {{ role?: string, facts?: any[], noticed?: any[], card?: any, open?: any[], windows?: any[] }} [ctx]
 */
export function sousBrief(d, ctx = {}) {
  const role = sousRole(ctx.role);
  const noticed = (ctx.noticed || sousNoticed(d)).filter((n) => role !== 'floor' || FLOOR_TOPICS.has(n.topic));
  const facts = ctx.facts || sousFacts(d, { ...ctx, noticed });
  const by = Object.fromEntries(facts.map((f) => [f.id, f]));
  const name = d.profile?.short || 'This location';
  const line = (f, icon, label) => (f ? { id: f.id, icon, label, text: f.text, claim: f.claim || null, go: f.go } : null);
  const top = noticed[0] && by[`noticed:${noticed[0].id}`];
  const pool = {
    week: line(by['week-change'] || by.week, 'CalendarRange', 'What changed'),
    saved: line(by.saved, 'BadgeCheck', 'Verified so far'),
    plan: line(by.top, 'Route', 'Biggest opportunity'),
    noticed: top ? line(top, noticed[0].icon, 'Sous noticed') : line(by['noticed:none'], 'Sparkles', 'Sous noticed'),
    data: by.data && /out of date/.test(by.data.text) ? line(by.data, 'Cable', 'Needs updating') : null,
    today: line(by.today, 'ListChecks', 'On Today'),
    tests: line(by.tests || by.windows, 'Timer', 'In test'),
  };
  const order = { owner: ['week', 'noticed', 'plan', 'saved'], gm: ['today', 'noticed', 'week', 'data'], floor: ['today', 'noticed', 'data'], accountant: ['saved', 'tests', 'data', 'week'] }[role];
  const lines = order.map((k) => pool[k]).filter(Boolean).slice(0, 3);
  const wk = by.week;
  const openCount = (ctx.open || d.queue || []).length;
  const headline = role === 'floor' || !wk
    ? (by['today-first'] ? `${plural(openCount, 'thing')} to handle at ${name} today.` : d.blank ? `${name} has no data yet, so there is nothing to report.` : `Nothing is waiting on you at ${name} today.`)
    : role === 'accountant' ? (by.saved?.text.split(':')[0] ?? wk.text).replace(/, counted.*$/, '.') : (by.kept || wk).text;
  const card = ctx.card === undefined ? (d.queue || [])[0] : ctx.card;
  const fill = (s) => tmpl(String(s ?? ''), d.tokens || {});
  const late = card ? cardTrust(card, d, null).delayed : null;
  const action = card && role !== 'accountant'
    ? {
      title: late ? fill(card.title).replace(/^Approve:\s*/i, 'Check first: ') : fill(card.title),
      why: late ? `${late.name} was last updated ${late.last}. Confirm who is on before acting on this.` : fill(card.body),
      value: card.claim && card.claim !== 'none' ? fill(card.value) : null, claim: card.claim && card.claim !== 'none' ? card.claim : null, go: 'today', cta: 'Open it on Today',
    }
    : by.saved ? { title: 'Check what is verified and what is still in test', why: by.tests?.text || by.saved.text, value: null, claim: null, go: 'proof', cta: 'Open Proof' } : null;
  return { room: name, role, headline, lines, action, noticed: noticed.map(({ weight, ...n }) => n) };
}

/** Questions worth asking, picked from what this room's facts can answer. */
export function sousSuggest(facts, role = 'owner') {
  const has = (t) => facts.some((f) => f.topic === t);
  const all = [
    ['week', 'How did last week go?'], ['plan', 'What should we do first?'], ['saved', 'What have we actually saved?'],
    ['today', 'What needs me today?'], ['costs', 'Why is food cost where it is?'], ['delivery', 'Is delivery worth it?'],
    ['stock', 'Where are we losing product?'], ['data', 'Is my data up to date?'], ['kitchen', 'What is slowing the kitchen down?'],
  ];
  const first = { owner: ['week', 'plan', 'saved', 'delivery'], gm: ['today', 'week', 'stock', 'plan'], floor: ['today', 'stock', 'kitchen', 'data'], accountant: ['saved', 'data', 'week', 'costs'] }[sousRole(role)];
  const ranked = [...all].sort((a, b) => (first.indexOf(a[0]) + 1 || 99) - (first.indexOf(b[0]) + 1 || 99));
  return ranked.filter(([t]) => has(t)).slice(0, 4).map(([, q]) => q);
}

/* ------------------------------------------------------------------ answers */

const TOPIC_WORDS = {
  week: ['week', 'sales', 'revenue', 'kept', 'profit', 'margin', 'go\\b', 'going', 'doing', 'perform', 'covers', 'busy', 'slow', 'changed', 'down\\b', 'up\\b', 'earn'],
  costs: ['food cost', 'labor cost', 'labour', 'cost', 'prime', 'percent', 'rate'],
  saved: ['saved', 'saving', 'verified', 'bank', 'proof', 'proven', 'paid', 'roi', 'return', 'works', 'worked', 'learn', 'taught'],
  tests: ['test', 'tested', 'window', 'measur', 'trial', 'stuck', 'waiting'],
  plan: ['plan', 'decide', 'first', 'next', 'priorit', 'should', 'opportunit', 'recommend', 'biggest', 'best', 'focus', 'improve', 'price', 'raise'],
  today: ['today', 'tonight', 'tomorrow', 'now', 'needs me', 'to do', 'decide', 'approve', 'urgent', 'last night', 'yesterday', 'happened', 'before we open', 'never got done', 'got done', 'follow', 'forecast'],
  service: ['tonight', 'floor', 'servers?\\b', 'staffed', 'staffing', 'send.?home', 'rush', 'lunch', 'dinner', 'short\\b', 'covers', 'busy'],
  data: ['data', 'typo', 'missing', 'gap', 'measuring', 'fresh', 'stale', 'sync', 'toast', 'upload', 'up to date', 'connected', '7shifts', 'source', 'trust'],
  delivery: ['deliver', 'doordash', 'uber', 'channel', 'takeout', 'online'],
  comps: ['comp', 'void', 'discount', 'normal', 'theft', 'register', 'server'],
  stock: ['stock', 'inventory', 'waste', 'usage', 'count', 'losing', 'shrink', 'portion', 'product'],
  purchasing: ['vendor', 'supplier', 'invoice', 'purchas', 'buy', 'price increase', 'food cost'],
  menu: ['menu', 'dish', 'dishes', 'earn', 'item', 'seller', 'sell', 'margin', 'price'],
  kitchen: ['kitchen', 'ticket', 'slow', 'bottleneck', 'station', 'grill', 'wait'],
  labor: ['labor', 'labour', 'staff', 'schedul', 'server', 'hours', 'overtime', 'shift', 'roster', 'break', 'wage', 'law', 'rule', 'legal', 'complian', 'tip', 'payroll', 'overstaff', 'short\\b'],
  group: ['room', 'rooms', 'group', 'location', 'compare', 'other', 'which'],
  seats: ['seat', 'turn', 'table', 'full', 'capacity', 'throughput'],
  know: ['know about', 'understand', 'smarter', 'learn more', 'missing', 'mise', 'brain', 'manager', 'team', 'staff', 'our group', 'location'],
  track: ['consultant', 'track record', 'calls? (are|were|have been) right', 'how often', 'accura', 'right', 'wrong', 'estimat', 'trust', 'autonom', 'on (its|their) own', 'learn', 'better than'],
  noticed: ['unusual', 'notice', 'anomal', 'wrong', 'strange', 'odd', 'alert', 'watch', 'worry', 'concern', 'problem', 'issue'],
};

/** The facts that bear on a question, best first. Empty when none do. */
export function sousRelevant(question, facts, max = 3, focus = null) {
  const q = String(question || '').toLowerCase();
  // "What should I do here?" on a page means that page's area.
  if (focus && /\b(here|this (page|screen)|looking at|on this)\b/.test(q)) {
    const mine = facts.filter((f) => (focus.includes(f.topic) || f.also?.some((t) => focus.includes(t))) && f.id !== 'kept').sort((a, b) => (focus.indexOf(a.topic) + 99) % 99 - (focus.indexOf(b.topic) + 99) % 99);
    if (mine.length) return mine.slice(0, max);
  }
  const qWords = new Set(noteWords(q));
  const score = (f) => {
    let s = 0;
    // Something the person told Sous answers a question that shares a real word with it, or one about what Sous knows.
    if (f.topic === 'notes') return noteWords(f.text).filter((w) => qWords.has(w)).length * 2 + (/\b(told you|remember|notebook|know about (us|me)|what do you know)\b/.test(q) ? 3 : 0);
    for (const w of TOPIC_WORDS[f.topic] || []) if (new RegExp(`\\b${w}`, 'i').test(q)) s += 2;
    // A link between areas answers "why" questions about any of them.
    if (f.also && /\b(why|connect|related|link|cause|because|behind|explain|whole picture)\b/.test(q) && f.also.some((t) => (TOPIC_WORDS[t] || []).some((w) => new RegExp(`\\b${w}`, 'i').test(q)))) s += 10;
    // A noticed fact about another area also answers a question about that area.
    if (f.id.startsWith('noticed:') && f.topic !== 'noticed') for (const w of TOPIC_WORDS.noticed) if (new RegExp(`\\b${w}`, 'i').test(q)) s += 2;
    // Words shared with the record itself only break ties: on their own they prove nothing ("Saturday").
    // A page's agent leans toward its own area when a question could go either way.
    if (s > 0 && (focus?.includes(f.topic) || f.also?.some((t) => focus?.includes(t)))) s += 1;
    // A specialist's check has to be about the question itself, not only its area, to come before the area's own record.
    if (s > 0 && f.id.startsWith('check:')) {
      s += Math.min(6, String(f.tags || '').split(' ').filter((w) => w && q.includes(w)).length * 2);
      // "Which rules should I watch?" is answered by the rules themselves.
      if (f.kind === 'law' && /\b(rules?|laws?|legal|complian\w*|regulat\w*)\b/.test(q)) s += 5;
    }
    if (s > 0 && f.id.startsWith('check:')) s += Math.min(4.5, new Set((f.text.toLowerCase().match(/[a-z]{5,}/g) || []).filter((w) => q.includes(w))).size * 1.5) - 1;
    else if (s > 0) s += Math.min(1.5, (f.text.toLowerCase().match(/[a-z]{5,}/g) || []).filter((w) => q.includes(w)).length * 0.5);
    return s;
  };
  // 'kept' is the headline's short form of 'week'; the plan and its top item say the same thing at two lengths.
  const wantsOne = /\b(first|next|best|biggest|top|should)\b/i.test(q);
  const pool = facts.filter((f) => f.id !== 'kept' && f.id !== (wantsOne ? 'plan' : 'top'));
  return pool.map((f) => ({ f, s: score(f) })).filter((x) => x.s >= 2).sort((a, b) => b.s - a.s).slice(0, max).map((x) => x.f);
}

/** Screens the answer drew on, one per screen. */
export function sousCites(used) {
  const seen = new Set();
  return used.filter((f) => f.go && !seen.has(f.go) && seen.add(f.go)).map((f) => ({ label: f.label, go: f.go }));
}

/** The first sentence of a record. */
export const firstSentence = (text) => `${String(text).split(/(?<=[a-z)%\d])\.\s+(?=[A-Z])/)[0].replace(/\.$/, '')}.`;

/**
 * Answer a question from the facts alone. When no fact bears on it, say so
 * and offer what Sous can answer, instead of guessing.
 * @returns {{ text: string, used: string[], cites: { label: string, go: string }[], claim: string | null, grounded: boolean, suggest: string[] }}
 */
export function sousAnswer(question, facts, { room = 'this restaurant', role = 'owner', focus = null } = {}) {
  const used = sousRelevant(question, facts, 3, focus);
  if (!used.length) {
    return { text: `I don't have that in ${room}'s records yet, and I won't guess. Here is what I can answer from your data right now.`, used: [], cites: [], claim: null, grounded: false, suggest: sousSuggest(facts, role) };
  }
  // The answer is the first sentence of the best record; the rest waits behind "Show why".
  // What the person reads first is the spoken version; then the one thing to do.
  const short = used[0].say || used[0].short || firstSentence(used[0].text);
  return { text: used.map((f) => f.text).join('\n\n'), short, todo: used[0].todo || null, used: used.map((f) => f.id), cites: sousCites(used), claim: used.find((f) => f.claim)?.claim ?? null, grounded: true, suggest: [] };
}

/* ------------------------------------------------------------------ the guard */

const numbersIn = (s) => (String(s).match(/\d[\d,]*(?:\.\d+)?/g) || []).map((x) => x.replace(/,/g, '').replace(/\.0+$/, ''));

/**
 * Each figure with what it is a figure of: dollars, a percentage, or a size word (97K, 97 thousand). A record's
 * "$97" is not "97%" or "$97K", so a figure passes only as the kind of thing the record says it is.
 */
const FIGURE = /(\$\s?)?(\d[\d,]*(?:\.\d+)?)(%|\s?percent\b|\s?dollars?\b|(?:k|m|bn)\b|\s?(?:thousand|million|billion)\b)?/gi;
const SIZE = { k: 'k', thousand: 'k', m: 'm', million: 'm', bn: 'b', billion: 'b' };
function figuresOf(s) {
  const out = [];
  for (const m of String(s).matchAll(FIGURE)) {
    const unit = (m[3] || '').trim().toLowerCase();
    const n = m[2].replace(/,/g, '').replace(/\.0+$/, '');
    out.push({ n, money: !!m[1] || /^dollars?$/.test(unit), pct: unit === '%' || unit === 'percent', size: SIZE[unit] || '' });
  }
  return out;
}
/** `strict`: dollars and percentages are told apart too. Without it only the number and its size are (the floor reads loose text, where a record's dollars may be written bare). */
const kinds = (f, strict) => [f.n, ...(strict && f.money ? [`${f.n}|$`] : []), ...(strict && f.pct ? [`${f.n}|%`] : []), ...(f.size ? [`${f.n}|${f.size}`] : [])];
/**
 * The words a number is spelled with, each with its value. One list for every check that reads a number in words:
 * an amount with its unit (SPELLED), a count that earns a record (citesOk) and a read's own money (ownMoneyOk).
 */
const NUMBER_VALUE = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  hundred: 100, thousand: 1e3, million: 1e6, billion: 1e9,
};
const NUMBER_WORDS = Object.keys(NUMBER_VALUE).join('|');
/** A run of number words: "four hundred and seventy-nine", "four seventy-nine". */
const NUMBER_RUN = `\\b(?:${NUMBER_WORDS})\\b(?:[\\s-]+(?:and\\s+)?(?:${NUMBER_WORDS})\\b)*`;
/** An amount spelled out in words ("ninety thousand dollars") can't be matched to a record, so it never passes. */
const SPELLED = new RegExp(`${NUMBER_RUN}\\s+(?:dollars?|bucks|percent|grand)\\b`, 'i');
/** Number words written as one word ("fourhundred", "seventynine", "fourhundredseventynine", and with the "and" inside, once or more, "fourhundredandseventynine", "fourhundredandandseventynine"): the same number, so it is read as one. */
const RUN_TOGETHER = new RegExp(`\\b(?:${NUMBER_WORDS})(?:(?:and)*(?:${NUMBER_WORDS}))+\\b`, 'gi');
const LONGEST_FIRST = new RegExp(Object.keys(NUMBER_VALUE).sort((a, b) => b.length - a.length).join('|'), 'gi');
/**
 * Every hyphen and dash Unicode has (the dash-punctuation class, plus the minus sign and the hyphen bullet, which sit
 * outside it) as the keyboard's hyphen, and every character that shows nothing (the soft hyphen, zero-width spaces
 * and joiners) as nothing: "seventy‑nine", "half–a–grand" and "half\u200Ba\u200Bgrand" are the words they look like.
 * One exception: an en or em dash between two whole number words is a range or an aside ("two–three servers"), so
 * the two are read as two numbers, not one.
 */
const DASHES = /[\p{Pd}\u2212\u2043]/gu;
const UNSEEN = /\p{Cf}/gu;
const RANGE = new RegExp(`\\b(${NUMBER_WORDS})[\\u2013\\u2014](?=(?:${NUMBER_WORDS})\\b)`, 'gi');
const plainDashes = (text) => String(text ?? '').replace(UNSEEN, '').replace(RANGE, '$1 to ').replace(DASHES, '-');
/** A text with its dashes made plain and its run-together number words set apart ("fourhundred seventynine" reads "four hundred seventy nine"). Every check that reads a number in words reads this. */
const apart = (text) => plainDashes(text).replace(RUN_TOGETHER, (word) => word.replace(LONGEST_FIRST, ' $& ').replace(/\b(?:and){2,}\b/g, 'and').trim().replace(/\s+/g, ' '));
/**
 * An amount said in slang or by a rough share ("half a grand", "a grand", "5 grand", "a couple hundred", "a few
 * thousand bucks"), with spaces or hyphens between the words ("half-a-grand") or nothing at all ("halfagrand",
 * "couplehundred"). No record holds one, so a text that must be held to a record (ownMoneyOk) never passes with one.
 * A list, not a reading of English: what it misses is still held by the other checks only as far as they read it.
 */
const SLANG_AMOUNT = new RegExp(
  `\\b(?:half|quarter|third|couple|few|several|dozens?)(?:[\\s-]*(?:a|an|of|dozen)){0,2}[\\s-]*(?:grand|hundred|thousand|million|billion|bucks|dollars|mil|k)\\b`
  + `|(?:\\b(?:a|an|per|${NUMBER_WORDS})|\\d)[\\s-]*grand\\b(?!\\s+(?:opening|reopening|total|finale|prize))`, 'gi');
/**
 * The number a run of number words says. Three ways people say one: digit by digit ("four seven nine"), the short
 * way with the hundreds left unsaid ("four seventy-nine", "nineteen forty"), and in full ("four hundred and
 * seventy-nine thousand"). A run read the wrong way gives a number no record holds, which only refuses more.
 */
function spelledValue(run) {
  const v = String(run).toLowerCase().split(/[\s-]+/).filter((w) => w !== 'and').map((w) => NUMBER_VALUE[w]);
  if (v.length > 1 && v.every((x) => x < 10)) return Number(v.join(''));
  const tail = v.slice(1);
  const twoDigits = (tail.length === 1 && tail[0] >= 10 && tail[0] < 100) || (tail.length === 2 && tail[0] >= 20 && tail[0] < 100 && tail[1] < 10);
  if (v[0] < 100 && twoDigits) return v[0] * 100 + tail.reduce((a, b) => a + b, 0);
  let total = 0;
  let cur = 0;
  for (const x of v) {
    if (x < 100) cur += x;
    else if (x === 100) cur = (cur || 1) * 100;
    else { total += (cur || 1) * x; cur = 0; }
  }
  return total + cur;
}
/** The numbers a text spells out, each with its words. "One" on its own is left out: it is as often not a count ("the one thing", "Here is one"). */
const spelledOf = (text) => [...apart(text).matchAll(new RegExp(NUMBER_RUN, 'gi'))].filter((m) => !/^one$/i.test(m[0])).map((m) => ({ words: m[0], value: spelledValue(m[0]) }));
/** A spelled number as a record may hold it: bare (479000), or at a size (479K). The keys are a number at its size, as ownMoneyOk reads one. */
const spelledKeys = (value) => [`${value}|`, ...[['k', 1e3], ['m', 1e6], ['b', 1e9]].filter(([, by]) => value >= by).map(([size, by]) => `${value / by}|${size}`)];
/** The figures of `text` that `sources` do not hold as the same kind of thing. */
function unknownFigures(text, sources, strict = false) {
  const known = new Set(sources.flatMap((x) => figuresOf(x).flatMap((f) => kinds(f, strict))));
  const missing = figuresOf(text).filter((f) => !kinds(f, strict).every((k) => known.has(k))).map((f) => f.n);
  return SPELLED.test(apart(text)) ? [...missing, 'words'] : missing;
}

/**
 * True when every figure in `text` appears in `corpus` (the facts) or in the
 * question itself, at the same size (97 is not 97K or 97 thousand, and an
 * amount spelled out in words never passes). AI-written text that fails this is thrown away: Sous never
 * shows a number the model computed or made up.
 */
export function numbersOk(text, corpus, question = '') {
  return unknownFigures(text, [corpus, question]).length === 0;
}

/**
 * The source-linked check, on top of numbersOk() (which stays the floor):
 * AI-written text names the ids of the records it used (`cited`), and every
 * figure in it must be in one of those records. A figure that is somewhere in
 * the room's records but not in a record the reply cited does not pass, so a
 * true number can't be attached to the wrong thing, and it must be the same
 * kind of figure there (a record's $97 is not 97%). An id that is not one of
 * `facts` is no source at all. `question` is the person's own words: their
 * figures may be said back only by a reply that cites no record (a reply that
 * stands on records is shown as checked, and a figure the person typed is not
 * a record); `also` is built-in text the reply re-words (a brief line), which
 * is already made from the records.
 * @param {string} text @param {unknown} cited @param {{ id: string, label?: string, text: string }[]} facts
 * @param {{ question?: string, also?: string }} [opt]
 * @returns {{ ok: boolean, used: any[], missing: string[] }} used: the cited facts that exist, in the facts' order
 */
export function sourcedOk(text, cited, facts, { question = '', also = '' } = {}) {
  const ids = new Set((Array.isArray(cited) ? cited : []).filter((x) => typeof x === 'string'));
  const used = (facts || []).filter((f) => ids.has(f.id));
  const missing = unknownFigures(text, [...used.map((f) => `${f.label ?? ''} ${f.text}`), also, used.length ? '' : question], true);
  return { ok: missing.length === 0, used, missing };
}

/**
 * The things a room's records are about, by name: its dishes, the items it buys and who sells them, and its people.
 * For pairsOk(). Room and group names are left out (a record about a room does not always say its name; whose money
 * a read speaks of is ownMoneyOk's job). Names shorter than 3 letters are left out.
 * @param {any} d a derived room (lib/data/model.js deriveRoom)
 * @returns {string[]}
 */
export function roomNames(d) {
  const out = new Set();
  const add = (x) => { const t = typeof x === 'string' ? x.trim() : ''; if (t.length >= 3) out.add(t); };
  for (const m of d?.menu?.menu || []) add(m?.name);
  for (const i of d?.inv?.invoices || []) { add(i?.item); add(i?.vendor); }
  for (const v of d?.inv?.byVendor || []) add(v?.vendor);
  for (const p of d?.staff?.people || []) add(p?.name);
  return [...out];
}

const escapeRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The names a text mentions, whole words, any case. A name that is part of a longer name it also mentions counts once (the longer). */
const namesIn = (text, names) => {
  const t = String(text ?? '');
  const hit = (names || []).filter((n) => new RegExp(`(?<![\\w])${escapeRe(n)}(?![\\w])`, 'i').test(t));
  return hit.filter((n) => !hit.some((m) => m !== n && m.toLowerCase().includes(n.toLowerCase())));
};

/**
 * Names and figures go together (release record B8.2 open point 1). sourcedOk() passes a figure that is in any record
 * the reply cited, so "Grilled Salmon is up $2.25" could carry the ribeye's $2.25 while citing the ribeye's record. Here,
 * in each sentence that names one of the room's things (roomNames) and holds a figure, every figure must be in a cited
 * record that names one of those same things. A sentence that names nothing, or holds no figure, is not judged here.
 * @param {string} text @param {unknown} cited the reply's record ids @param {any[]} facts @param {string[]} names
 * @returns {{ ok: boolean, wrong: { sentence: string, names: string[] }[] }}
 */
export function pairsOk(text, cited, facts, names) {
  const ids = new Set((Array.isArray(cited) ? cited : []).filter((x) => typeof x === 'string'));
  const used = (facts || []).filter((f) => ids.has(f.id));
  const wrong = [];
  for (const sentence of sentencesOf(text)) {
    // The figures as figureKeys() reads them: a digit in a name ("7shifts") or a numbered label ("Step 1") is not one.
    const said = namesIn(sentence, names);
    if (!said.length) continue;
    const plain = apart(sentence.replace(new RegExp(said.map(escapeRe).join('|'), 'gi'), ' ').replace(IN_WORD, ' ').replace(LABELLED, ' ')).replace(LABELLED_IN_WORDS, ' ');
    if (!figuresOf(plain).length) continue;
    const about = used.filter((f) => namesIn(`${f.label ?? ''} ${f.text}`, said).length);
    const missing = about.length ? unknownFigures(plain, about.map((f) => `${f.label ?? ''} ${f.text}`), true).filter((x) => x !== 'words') : ['none'];
    if (missing.length) wrong.push({ sentence: sentence.slice(0, 160), names: said });
  }
  return { ok: wrong.length === 0, wrong };
}

/** A full stop that belongs to an abbreviation, not the end of a sentence (vs., approx., e.g., i.e., a.m., p.m.). */
const ABBREVIATED = /\b(?:vs|approx|e\.g|i\.e|a\.m|p\.m)\.[)"”’]*$/i;
/**
 * The sentences of a text: ended by . ! or ? before a space and a capital, a figure or an opening quote. A decimal, an
 * amount and "Co. raised" do not end one, and neither does an abbreviation's full stop whatever follows it ("9 a.m.
 * Tuesday", "approx. $97"): a sentence that really ends on one is read on with the next, which only tightens a bound.
 */
const sentencesOf = (text) => {
  const out = [];
  for (const part of String(text ?? '').split(/(?<=[.!?][)"”’]*)\s+(?=["“‘(]?[A-Z0-9$])/)) {
    if (out.length && ABBREVIATED.test(out[out.length - 1])) out[out.length - 1] += ` ${part}`;
    else out.push(part);
  }
  return out.filter((x) => /\w/.test(x));
};
/** Digits inside a word are part of a name, not a figure ("7shifts", "Q3"). A size keeps its number: 97K, 97m, 97bn. */
const IN_WORD = /[A-Za-z_]+\d\w*|\d[\d,.]*(?!(?:k|m|bn)\b)[A-Za-z_]\w*/gi;
/** A numbered label is a name too ("Step 1", "phase 2", "Table 12", "no. 4", "#3"): the number says which, not how much. */
const LABEL = '(?:step|phase|stage|part|option|item|lane|level|tier|round|table|station|number|no\\.)';
const LABELLED = new RegExp(`\\b${LABEL}\\s*#?\\d+\\b(?![.,]\\d|%)|#\\d+\\b`, 'gi');
/** The same label with its number in words ("Step two", "phase twenty-one"): still a name. */
const LABELLED_IN_WORDS = new RegExp(`\\b${LABEL}\\s+${NUMBER_RUN}`, 'gi');
/** What follows a number word when it counts something: a word that is not more of the number ("two tests"; not "Twenty." or "Yes, thirty."). */
const COUNTS = new RegExp(`^[\\s-]+(?!(?:${NUMBER_WORDS}|and)\\b)[A-Za-z]`, 'i');
/**
 * The figures a sentence holds, each as a number at its size: a number written in digits, or a count said in words
 * ("two tests" is the figure 2; "one" alone is not a count, and neither is a number word that counts nothing:
 * "Twenty.", "Yes, thirty."). $97, 97 dollars and "ninety-seven dollars" are one figure, said three ways; $97K is
 * another. Digits and number words that belong to a name are left out ("Step 1", "Step two").
 */
const figureKeys = (sentence) => {
  const plain = apart(String(sentence).replace(IN_WORD, ' ').replace(LABELLED, ' ')).replace(LABELLED_IN_WORDS, ' ');
  // A number in words is read by no other check (the floor refuses one only with a unit), so here it is a figure only
  // when it says how many of something: a word on its own ("Twenty.") is not a count, and is not a reason to cite a record.
  const counts = [...plain.matchAll(new RegExp(NUMBER_RUN, 'gi'))].filter((m) => !/^one$/i.test(m[0]) && COUNTS.test(plain.slice(m.index + m[0].length)));
  return [...figuresOf(plain).map((f) => `${f.n}|${f.size}`), ...counts.map((m) => `${spelledValue(m[0])}|`)];
};

/**
 * How many records an answer may stand on: at most one cited record per sentence that brings a figure. sourcedOk()
 * passes a figure that is in any record the reply cited, so a one-line reply that cites every record could put a
 * true figure on the wrong thing; under this bound the records behind a reply are few enough to read against it.
 * Only a sentence with a figure the answer has not already said earns a record: one that holds none ("Good
 * question.", "Here it is.", "Call them first.") has nothing a record is needed for, one that says a figure again
 * ("That is $97 a week. Yes, $97.") needs no second record for it, and a digit inside a name ("7shifts", "Step 1")
 * is no figure, so neither padding nor repeating raises the bound. An answer with no figure at all may still stand
 * on one record.
 * `used` is the cited records that exist (sourcedOk().used): an id that is no record is no source and is not counted.
 * For answers people read as checked (Sous's answer, the Staff coach); two records in two sentences that each
 * bring a figure is kept (the answers pinned in the tests).
 * @param {string} text @param {unknown[]} used
 * @returns {{ ok: boolean, sentences: number, max: number }} sentences: all of them; max: the records the answer may cite
 */
export function citesOk(text, used) {
  const all = sentencesOf(text);
  const said = new Set();
  let earned = 0;
  for (const sentence of all) {
    const fresh = figureKeys(sentence).filter((k) => !said.has(k));
    if (fresh.length) earned += 1;
    for (const k of fresh) said.add(k);
  }
  const max = all.length ? Math.max(1, earned) : 0;
  return { ok: all.length > 0 && (Array.isArray(used) ? used.length : 0) <= max, sentences: all.length, max };
}

/**
 * The dollar figures of a text that is written about one thing (a level, a consultant) must be that thing's own:
 * each is in the record `own`, and the reply cited it. sourcedOk() lets a figure in through any cited record, so
 * "Oakland has $479 a week in verified savings" passed by also citing the group's record; this does not.
 * Money is not always written as money ("479 a week in verified savings", "479 bucks", "USD 479"), so a figure
 * with no dollar sign is read as dollars too when another cited record holds that number as a dollar figure and
 * the own record does not hold the number at all: what it is can only have come from that other record. Other
 * counts, and anything written as a percentage, may still come from any record the reply cited. A text with no
 * such figure passes.
 * A number spelled out ("four hundred seventy-nine a week", "four seventy-nine a week") says nothing of what it
 * counts and is in no record as words, so each one must be a number the own record holds; a read that spells out a
 * number its own record does not hold is refused, even a harmless count, and the built-in read stands instead.
 * Number words run together ("fourhundred seventynine") are read as the number they say, and an amount in slang
 * ("half a grand", "a couple hundred") is refused wherever it is said: no record holds one.
 * @param {string} text @param {unknown} cited @param {{ id: string, label?: string, text: string }[]} facts @param {string} own the id of the one record
 * @returns {{ ok: boolean, missing: string[] }}
 */
export function ownMoneyOk(text, cited, facts, own) {
  const ids = Array.isArray(cited) ? cited : [];
  const of = (f) => figuresOf(`${f.label ?? ''} ${f.text}`);
  const mine = ids.includes(own) ? (facts || []).filter((x) => x.id === own).flatMap(of) : [];
  const known = new Set(mine.flatMap((x) => kinds(x, true)));
  // A number at its size (479 is not 479K), whatever it is a figure of.
  const at = (x) => `${x.n}|${x.size}`;
  const held = new Set(mine.map(at));
  const others = new Set((facts || []).filter((x) => x.id !== own && ids.includes(x.id)).flatMap(of).filter((x) => x.money).map(at));
  const missing = figuresOf(text).filter((x) => (x.money ? !kinds(x, true).every((k) => known.has(k)) : !x.pct && others.has(at(x)) && !held.has(at(x)))).map((x) => x.n);
  // A number in words carries no mark of what it is a figure of, and no other check reads it (the floor only refuses one
  // with a unit), so it is held to the own record whatever it counts.
  const words = spelledOf(text).filter((x) => !spelledKeys(x.value).some((k) => held.has(k))).map((x) => x.words);
  // Written as one word it is the same number (spelledOf reads it apart); in slang it is no record's number at all.
  missing.push(...words, ...(apart(text).match(SLANG_AMOUNT) || []));
  return { ok: missing.length === 0, missing };
}

/* ------------------------------------------------------------------ claim words */

/** Words that promise an outcome. Nothing AI-written may add one (a brief line here, a conversation turn in lib/ai/converse.js). */
export const PROMISE = /\b(guarantee[ds]?|promise[ds]?|definitely|certainly|certain|for sure|will save|risk[- ]free|locked in|money in the bank)\b/i;

/**
 * The words that say how sure a figure is, per claim strength. Not a new vocabulary: for each strength, the word
 * every record carries on the sheet (CLAIM_WORD: estimated, modeled, measured in a test, verified, observed,
 * simulated), the strength's own name (CV_CLAIM in components/screens/core.jsx: Estimated, Modeled, Causal,
 * Bookable, Observed, Simulated) and the other words the records already use for it: "being tested" for a test,
 * and for verified money "saving", "Verified savings", "counted as saved", "booked", the Pass's "Proven".
 */
const CLAIM_NAME = { est: 'estimated', mod: 'modeled', cau: 'causal', book: 'bookable', obs: 'observed', sim: 'simulated', Simulated: 'simulated' };
const CLAIM_ALSO = { mod: ['modelled'], cau: ['tested'], book: ['booked', 'banked', 'save', 'saves', 'saved', 'saving', 'savings', 'proven', 'proved', 'confirmed', 'verify', 'verifies', 'verifiable', 'verification'] };
const CLAIM_TERMS = Object.fromEntries(Object.keys(CLAIM_WORD).map((k) => [k, [...new Set([CLAIM_WORD[k].split(' ')[0], CLAIM_NAME[k], ...(CLAIM_ALSO[k] || [])])]]));
const CLAIM_ALL = [...new Set(Object.values(CLAIM_TERMS).flat())];
/* "save" and "saves" are a claim only when said of money ("saves $42 a week"), not in "save the date". */
const CLAIM_RE = new RegExp(`\\b(?:${CLAIM_ALL.map((w) => (/^saves?$/.test(w) ? `${w}(?=\\s+(?:\\w+\\s+){0,2}\\$)` : w)).join('|')})\\b`, 'gi');
/** Words that hang a sentence on the one before it, so a cited record's claim word can't be lent to another figure. */
const LEANS = /\b(it|its|all|everything|both|same|too|also|like|as)\b/i;
/** The claim words by strength, for the tests and anything that needs to say them. */
export const claimWords = () => Object.fromEntries(Object.entries(CLAIM_TERMS).map(([k, v]) => [k, [...v]]));
/** The claim words in a text, in the order they are said. */
const claimsIn = (s) => [...new Set((String(s ?? '').match(CLAIM_RE) || []).map((w) => w.toLowerCase()))];

/**
 * A re-wording keeps what the built-in line claims. The figure checks tie a number to its record; they cannot see
 * "Oakland kept $18,940" become "Oakland has $18,940 a week in verified savings": the same figure, a different claim.
 * So a re-wording may not add a claim word (verified, saved, proven, booked, estimated and the like) or a promise
 * that the built-in line does not have. Two things allow one: the line's own claim strength (`claim`, its chip),
 * and a cited record of that strength (`cited`: the records the reply named, sourcedOk().used), but then only in a
 * sentence whose figures are all that record's, and at least one, with the word said after the figure and nothing
 * that hangs the sentence on the one before it, so the word can't lean on the built-in line's figure
 * ("Oakland kept $18,940. All of it is verified, like the $97 a week.").
 * The word list is a floor, not a proof: a claim made in words outside it is not caught.
 * @param {string} text the re-wording @param {string} builtIn the line it re-words
 * @param {{ claim?: string | null, cited?: { label?: string, text: string, claim?: string }[] }} [opt]
 * @returns {{ ok: boolean, added: string[] }} added: the claim words it had no right to
 */
export function claimsOk(text, builtIn, { claim = null, cited = [] } = {}) {
  const base = new Set([...claimsIn(builtIn), ...((claim && CLAIM_TERMS[claim]) || [])]);
  const added = [];
  for (const sentence of String(text ?? '').split(/(?<=[.!?])\s+/)) {
    const fresh = claimsIn(sentence).filter((w) => !base.has(w));
    if (!fresh.length) continue;
    const hasFigure = figuresOf(sentence).length > 0;
    for (const w of fresh) {
      const from = (cited || []).filter((f) => (CLAIM_TERMS[f.claim] || []).includes(w)).map((f) => `${f.label ?? ''} ${f.text}`);
      const at = sentence.toLowerCase().indexOf(w), first = sentence.search(/\d/);
      if (!from.length || !hasFigure || at < first || LEANS.test(sentence) || unknownFigures(sentence, from, true).length) added.push(w);
    }
  }
  if (PROMISE.test(String(text ?? '')) && !PROMISE.test(String(builtIn ?? ''))) added.push(String(text).match(PROMISE)[0].toLowerCase());
  // A hedge the built-in words carry is kept (release record B8.2c limit a): "$515 a week, estimated" may not become "$515 a week".
  // Any one of the hedges keeps it, since the claim strength is the same ("potential" for "estimated" is fine); only when the
  // re-wording holds a figure, so a line with no money in it may drop its hedge with the money.
  const dropped = HEDGE.test(String(builtIn ?? '')) && !HEDGE.test(String(text ?? '')) && figuresOf(apart(String(text ?? ''))).length > 0 ? [`dropped:${String(builtIn).match(HEDGE)[0].toLowerCase()}`] : [];
  return { ok: added.length === 0 && dropped.length === 0, added: [...new Set([...added, ...dropped])] };
}

/** The words that say a figure is not yet proven. A re-wording keeps one when the words it re-words had one (claimsOk). */
const HEDGE = /\b(?:estimated|estimate|estimates|potential|potentially|modeled|modelled|simulated|could|not yet|until (?:it is |it's |each one is )?(?:tested|verified|proven))\b/i;

/** The facts as the numbered record sheet the AI answers from. */
export function sousSheet(facts) {
  return facts.map((f) => `[${f.id}] (${f.label}${f.claim ? `; ${CLAIM_WORD[f.claim]}` : ''}) ${f.text}`).join('\n');
}

/** A short stable fingerprint of the facts, so a written brief is reused until the data changes. */
export function sousHash(facts) {
  let h = 2166136261;
  for (const ch of sousSheet(facts)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}
