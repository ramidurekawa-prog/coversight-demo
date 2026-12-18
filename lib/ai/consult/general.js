/**
 * The whole-restaurant consultant: "where do I start?", "how do I make more
 * money?", "what should I worry about?". It triages, the way a good operator
 * coming in for a day would: read the week and the levers first, find the one
 * or two areas where the money is, say what each is worth and how sure that
 * figure is, then hand the person to that area's consultant in the same
 * conversation (an option's `handoff`, which lib/ai/converse.js follows).
 * Written to lib/ai/consult/contract.js, in the shape of the purchasing
 * reference. Pure.
 *
 * One source for every figure: the levers are the model's own candidates
 * (lib/data/model.js valueCandidates, the same values the plan, Today and the
 * finding screens show); the week, tonight and what is proven are the facts
 * sousFacts() already writes; prime cost and what Sous cannot see yet come
 * from lib/ai/understanding.js. Nothing is added up across areas: each figure
 * keeps its own claim.
 *
 * It opens the way a turnaround consultant does: the state of the business
 * first (what last week kept and why, prime cost), then the most money it can
 * win back. Each move is said in the area consultant's plain words, never a
 * POS term. When an area's own check starts from a different figure (what the
 * price rises cost, against the part that can be won back), the triage
 * says both and what each measures before it hands over, so no number moves
 * without a reason.
 *
 * It asks only what the records cannot say and what changes the first move:
 * the goal this quarter (cash, time or growth), what keeps the person up at
 * night, and, only when it would change the pick, how much time they can
 * give. On a room with little data it asks nothing and starts with the input
 * that would teach it most.
 *
 * An operator's order of work, written as options: the worry first (it is
 * where a fix sticks), then, when time is short, the quickest low-risk move;
 * cash goes to the firmest figure. Slow nights are a guest-count problem: a
 * price rise is never put against them, and when no lever brings guests in it
 * says so and starts with the firmest money. A guest-facing price change is
 * never approved from here: it goes to the menu consultant, who asks first
 * whether the dish is one never to change. Every act is a screen or a
 * handoff; Sous never changes anything.
 */
import { money } from '../../data/model.js';
import { weekBrief } from '../../data/weekbrief.js';
import { understand } from '../understanding.js';
import { channels } from './channels.js';
import { CLAIM_SAY } from './contract.js';
import { controls } from './controls.js';
import { inventory } from './inventory.js';
import { kitchen } from './kitchen.js';
import { labor } from './labor.js';
import { menu } from './menu.js';
import { purchasing } from './purchasing.js';
import { throughput } from './throughput.js';

const $ = (n) => money(Math.round(n));
const low = (s) => String(s || '').toLowerCase();
const lowerFirst = (s) => String(s || '').charAt(0).toLowerCase() + String(s || '').slice(1);
const upperFirst = (s) => String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1);
const plainNeed = (s) => String(s || '').replace(/[’]/g, "'").replace(/\.$/, '');
/** A need without where it comes from: "A day's sales and covers, from your POS" → "A day's sales and covers". */
const shortNeed = (s) => plainNeed(s).split(/,\s*(?=from )/)[0];

/**
 * What an experienced operator knows about each lever: whose area it is, its
 * honest downside, how risky it is, and how we will know it worked (and
 * whether the data can show it: lib/data/readers.js LEVER_METRIC and
 * lib/ai/evidence.js CHECKABLE). `kind` is what it does for the business:
 * costs, staff, price (more from each guest) or traffic (more guests in).
 * `whole` names what the area consultant's own first figure measures, when
 * that figure is the whole of which the move is a part (`wholeId`, when set,
 * is the finding that figure must come from, so another lead is never called
 * the whole). No figures: those come from the room. Supplier prices' whole is
 * riseTotal() (lib/ai/consult/purchasing.js), the figure its page leads with.
 */
export const LEVERS = {
  Purchasing: { area: 'purchasing', page: 'purchasing', name: 'supplier prices', kind: 'costs', whole: 'Altogether, supplier prices added', wholeId: 'creep', tradeoff: 'Suppliers can say no, and a saving only counts once an invoice shows it.', risk: ['low', 'You keep the supplier either way.'], proves: 'The next invoices show the price.', testable: true },
  Inventory: { area: 'inventory', page: 'inventory', name: 'food and drink used', kind: 'costs', whole: 'The gap on your last count is', tradeoff: 'A count takes a manager about an hour, and part of the gap can be count error.', risk: ['low', 'Counting changes nothing on the line until you know the cause.'], proves: 'The next count shows whether the gap shrank. Only your count can show it.', testable: false },
  Controls: { area: 'controls', page: 'controls', name: 'giveaways', kind: 'costs', tradeoff: 'It means a talk with the team about patterns. Never blame a person for a pattern.', risk: ['low', 'Asking for a reason costs nothing and protects good staff.'], proves: 'Giveaways after the change, against the weeks before.', testable: true },
  Labour: { area: 'labor', page: 'labour', name: 'labor', kind: 'staff', tradeoff: 'Cut too close and a busy night runs short. Move hours before you cut them.', risk: ['medium', 'Staff feel schedule changes first.'], proves: 'Clock-ins show the hours moved.', testable: true },
  Kitchen: { area: 'kitchen', page: 'kitchen', name: 'kitchen speed', kind: 'staff', tradeoff: 'Moving a dish changes how the line works on the busiest night. Walk it with the chef first.', risk: ['medium', 'A new station setup is slow for the first few nights.'], proves: 'Ticket times by the hour. They are averages, so it stays estimated.', testable: false },
  Menu: { area: 'menu', page: 'menu', name: 'menu prices', kind: 'price', tradeoff: 'A higher price can cost a few plates a week. Change one dish at a time so a test can read it.', risk: ['medium', 'Guests notice prices, so go in small steps.'], proves: 'Sales after the change, read against matched weeks.', testable: true },
  Channels: { area: 'channels', page: 'channels', name: 'delivery', kind: 'price', whole: 'The app fees come to', tradeoff: 'Higher app prices can lose some delivery orders.', risk: ['medium', 'Delivery guests compare prices.'], proves: 'Delivery statements show what each order leaves. No test reads it yet, so it stays estimated.', testable: false },
  Throughput: { area: 'throughput', page: 'throughput', name: 'tables and turns', kind: 'traffic', tradeoff: 'Faster tables can feel rushed to guests.', risk: ['low', 'Nothing changes for the guest until they ask for the check.'], proves: "Table times. Without a waitlist, faster turns can't be claimed.", testable: false },
};

/** Moves in the words the area's own consultant uses, by the model's move kind; anything else keeps its title. */
const PLAIN = {
  voids: 'A reason and a manager OK on every cancelled cooked order',
  comps: 'Coach the bar on when food and drinks can go out free',
};
/** How we will know, by move kind, where the lever's own line is too broad. */
const PROVES = {
  voids: 'Cancelled orders after the change, against the weeks before.',
  comps: 'Free food and drinks after the change, against the weeks before.',
};
/** A move as an owner reads it. */
const moveSay = (c) => PLAIN[c?.kind] || c?.title || '';

/** Firmer claims first: what cash-minded advice leads with. */
const FIRM = { book: 0, cau: 1, obs: 2, mod: 3, est: 4, sim: 5 };
const RISKY = { low: 0, medium: 1, high: 2 };
const claimWord = (c) => CLAIM_SAY[c] || 'estimated';

/** Manager hours a candidate takes (lib/data/model.js `hours`), as the words a person reads. */
const effortOf = (hours) => (hours <= 0.25 ? 'a few minutes' : hours <= 0.5 ? 'today' : hours <= 2 ? 'this week' : 'a few weeks');

const STRONG = [/\bwhere (do|should|can) (i|we) (start|begin)\b/, /\bwhat should (i|we) (do|focus|work|worry|fix|start)/, /\b(make|earn|keep) more (money|profit)\b/, /\bwhole (restaurant|business|place)\b/, /\bbiggest (opportunit|win|lever|problem|thing)/, /\bhow (are|is) (we|the (restaurant|business|place)) doing\b/, /\bwhat keeps\b/, /\bprime cost\b/, /\bscorecard\b/, /\bwhat matters most\b/, /\bwhere('s| is) (the|my) money\b/, /\b(improve|fix|grow) (the|my|our) (restaurant|business|profit|margins?)\b/, /\bwhat (do|should) i worry about\b/, /\bwhat should i worry\b/, /\bhelp me (run|grow|improve)\b/];
const WEAK = [/\bsave (some )?money\b/, /\bcut costs?\b/, /\bmore profit/, /\bwhere to start\b/];
/** Words that name an area: then that area's consultant should have the message, not the triage. */
const AREA_WORDS = /\b(supplier|vendor|invoice|purchas|menu|dish|price|labou?r|staff|schedul|overtime|shift|inventory|stock|waste|count|comps?|voids?|discount|giveaway|delivery|doordash|uber|kitchen|ticket|grill|table|turns?|seat)/;

/* ------------------------------------------------------------------ what the records say */

const known = new WeakMap();
/** What Sous knows and does not know about the room (lib/ai/understanding.js), read once per room. */
function u(d) {
  if (!d || typeof d !== 'object') return { levels: [], smarter: [] };
  if (!known.has(d)) known.set(d, understand(d));
  return known.get(d);
}

/** The model's candidates worth money now, by lever: one per lever, the biggest that is not held. */
function levers(d) {
  const byLever = new Map();
  for (const c of d?.candidates || []) {
    if (!LEVERS[c.lever] || c.blocked || !(c.value > 0.5)) continue;
    const had = byLever.get(c.lever);
    if (!had || c.value > had.value) byLever.set(c.lever, c);
  }
  return [...byLever.values()].sort((a, b) => b.value - a.value).map((c) => ({ c, L: LEVERS[c.lever] }));
}

/** Moves the model priced but holds back until data catches up, with the stale feed that holds each. */
function held(d) {
  const feeds = d?.feeds || [];
  return (d?.candidates || []).filter((c) => c.blocked && c.value > 0.5 && LEVERS[c.lever]).map((c) => ({ c, feed: feeds.find((f) => f.input && f.input === c.needs) || null })).sort((a, b) => b.c.value - a.c.value);
}

const fact = (ctx, id) => (ctx?.facts || []).find((f) => f.id === id) || null;
const lineOf = ({ c, L }) => `${L.name}: ${lowerFirst(moveSay(c))}, about ${$(c.value)} a week (${claimWord(c.claim)})`;
const roomName = (d, ctx) => ctx?.room || d?.profile?.short || d?.profile?.name || 'your restaurant';

/* ------------------------------------------------------------------ the state of the business */

/** Why last week's kept money moved, in a few plain words, from the week brief's biggest part. */
function causeOf(driver) {
  const up = driver.amount >= 0;
  if (driver.key === 'sales') return up ? 'sales rose' : 'sales fell';
  if (driver.key === 'food') return up ? 'food cost went down' : 'food cost went up';
  return up ? 'labor went down' : 'labor went up';
}

/**
 * Last week against the week before (lib/data/weekbrief.js, the same brief the
 * `week-change` fact is written from, so its figure is in the facts), or null
 * when that fact is not there to back it.
 */
function weekState(d, ctx) {
  if (!fact(ctx, 'week-change')) return null;
  const wb = weekBrief(d?.hist?.rows || []);
  if (!wb || !(Math.round(Math.abs(wb.vsLast.earned)) >= 1)) return null;
  return {
    say: `Last week you kept ${$(Math.abs(wb.vsLast.earned))} ${wb.vsLast.earned < 0 ? 'less' : 'more'} than the week before, mostly because ${causeOf(wb.driver)}.`,
    salesDrop: wb.driver.key === 'sales' && wb.driver.amount < 0,
  };
}

/** True when last week's drop came mostly from sales: then slow nights may be the worry. */
const salesFell = (d) => {
  const wb = weekBrief(d?.hist?.rows || []);
  return !!wb && wb.vsLast.earned < 0 && wb.driver.key === 'sales' && wb.driver.amount < 0;
};

/* ------------------------------------------------------------------ one figure per area, named */

/** Each area's own consultant, to read the figure it opens with. */
const AREA = { purchasing, inventory, labor, menu, controls, channels, throughput, kitchen };
const gapsSeen = new WeakMap();

/**
 * The figure the area's own consultant opens with, when it differs from the
 * move's: the price rises cost more than the part that can be won back. Read
 * with that consultant's own diagnose, so the number the person sees after the
 * handoff is the one named here. Null when they agree, or that figure is not
 * weekly money.
 */
function gapOf(d, ctx, { c, L }) {
  const k = AREA[L.area];
  if (!k || !d || typeof d !== 'object') return null;
  if (!gapsSeen.has(d)) gapsSeen.set(d, new Map());
  const seen = gapsSeen.get(d);
  const key = `${L.area}:${c.id}:${(ctx?.quotes || []).length}`;
  if (seen.has(key)) return seen.get(key);
  let g = null;
  try {
    const base = ctx?.facts || [];
    const own = k.facts ? k.facts(d, { ...ctx, facts: base }) : [];
    const lead = k.diagnose(d, { ...ctx, facts: [...base, ...own] })?.lead;
    const s = lead?.stake;
    if (s && s.unit === 'a week' && Number.isFinite(s.value) && Math.round(s.value) !== Math.round(c.value)) g = { value: s.value, claim: s.claim, id: lead?.id || null };
  } catch {
    g = null;
  }
  seen.set(key, g);
  return g;
}

/** True when the area's own figure is the whole the move is a part of (and comes from the finding that names it). */
const isWhole = (g, { c, L }) => !!g && !!L.whole && g.value > c.value && (!L.wholeId || g.id === L.wholeId);

/** The two figures for one area, each said for what it measures. */
function gapLine(g, { c, L }) {
  if (!g) return '';
  if (isWhole(g, { c, L })) return `${L.whole} about ${$(g.value)} a week. About ${$(c.value)} of that is what I think you can win back.`;
  return `When we open ${L.name}, I start with a different move there, about ${$(g.value)} a week.`;
}

/** The inputs that would teach Sous the most, in order (stale feeds first). */
const smarter = (d) => u(d).smarter || [];

/** What the worry and goal answers point at. Slow nights are a guest-count problem: traffic levers only. */
const KIND_OF = { costs: 'costs', staff: 'staff', sales: 'traffic' };

/** What a person can give, when the slots say they are short of time. */
const shortOfTime = (slots) => slots.goal === 'time' || slots.hours === 'one';

const meta = (o) => o.chosen || {};
const kindOf = (o) => LEVERS[meta(o).lever]?.kind || null;
/** The quickest change with the least risk to the guest, then the most money. */
const quickest = (list) => [...list].sort((a, b) => (RISKY[a.risk?.level] ?? 9) - (RISKY[b.risk?.level] ?? 9) || (meta(a).hours ?? 1) - (meta(b).hours ?? 1) || meta(b).value - meta(a).value)[0];
/** The firmest figure, then the most money. */
const firmest = (list) => [...list].sort((a, b) => (FIRM[meta(a).claim] ?? 9) - (FIRM[meta(b).claim] ?? 9) || meta(b).value - meta(a).value)[0];

const NO_TRAFFIC = "Slow nights need more guests, and I can't put a price on that yet.";

export const general = {
  area: 'restaurant',
  page: 'today',
  topics: ['plan', 'week', 'costs', 'today', 'data', 'saved', 'tests', 'know', 'track'],
  name: 'the whole restaurant',

  matches(message) {
    const q = low(message);
    const strong = STRONG.some((w) => w.test(q));
    const weak = WEAK.some((w) => w.test(q));
    if (!strong && !weak) return 0;
    // "Make more money on the menu" belongs to the menu consultant.
    if (AREA_WORDS.test(q) && !/\bwhole (restaurant|business|place)\b/.test(q)) return 0.25;
    return strong ? 0.75 : 0.5;
  },

  facts(d, ctx = {}) {
    const room = roomName(d, ctx);
    const out = [];
    const ls = levers(d);
    if (ls.length) out.push({ id: 'restaurant:levers', topic: 'plan', label: 'Where the money is', go: 'plan', text: `Where the money is at ${room}, one move per area, biggest first: ${ls.map(lineOf).join('; ')}. Each figure has its own certainty, so they are never added up.`, say: `The most money is in ${ls[0].L.name}.`, todo: upperFirst(`${lowerFirst(moveSay(ls[0].c))}.`) });
    // Where an area's own consultant opens with a different figure, both are on the record, each named.
    const gaps = ls.slice(0, 3).map((l) => ({ l, g: gapOf(d, ctx, l) })).filter((x) => x.g);
    if (gaps.length) out.push({ id: 'restaurant:gaps', topic: 'plan', label: 'Two figures, two measures', go: 'plan', text: `Where an area's own check opens with a different figure at ${room}: ${gaps.map(({ l, g }) => `${isWhole(g, l) ? `${l.L.name}: ${lowerFirst(l.L.whole).replace(/^altogether, /, '')} about ${$(g.value)} a week in all` : `${l.L.name}, its check opens at about ${$(g.value)} a week`} (${claimWord(g.claim)}), and the move I think you can win back is about ${$(l.c.value)} a week (${claimWord(l.c.claim)})`).join('; ')}. The two measure different things, so they never replace each other.` });
    const hs = held(d);
    if (hs.length) out.push({ id: 'restaurant:held', topic: 'data', label: 'On hold for data', go: 'sources', text: `On hold until data catches up at ${room}: ${hs.map(({ c, feed }) => `${moveSay(c)}, about ${$(c.value)} a week (${claimWord(c.claim)}), waiting on ${feed ? low(feed.name) : 'newer data'}`).join('; ')}.`, say: `${moveSay(hs[0].c)} is on hold until ${hs[0].feed ? low(hs[0].feed.name) : 'the data'} is up to date.` });
    const prime = (u(d).levels.find((l) => l.id === 'location')?.known || []).find((k) => /^Food and labor took/.test(k.text));
    if (prime) out.push({ id: 'restaurant:prime', topic: 'costs', label: 'Prime cost', go: 'week', claim: 'obs', text: `Prime cost: ${prime.text}`, say: prime.text });
    const needs = smarter(d).slice(0, 3);
    out.push({
      id: 'restaurant:trust', topic: 'data', label: 'Can I trust this', go: 'sources',
      text: `Every figure Sous gives for ${room} comes from its own records, and each one says how sure it is: from your records, modeled, estimated, or verified once a test proves it. Nothing is saved until a test or an invoice shows it.${needs.length ? ` What I can't see yet: ${needs.map((g) => low(plainNeed(g.need))).join('; ')}.` : ''}`,
      say: 'I only use your own records, and I say how sure each number is.',
      ...(needs[0] ? { todo: `To make me sharper: ${lowerFirst(plainNeed(needs[0].need))}.` } : {}),
    });
    return out;
  },

  diagnose(d, ctx = {}) {
    const ls = levers(d);
    const findings = [];
    const needs = smarter(d).slice(0, 3).map((g) => plainNeed(g.need));
    // The state of the business first: what last week kept and why, then prime cost.
    const state = weekState(d, ctx);
    const prime = fact(ctx, 'restaurant:prime');
    if (ls.length) {
      const [a, b] = ls;
      const next = b ? `Next is ${b.L.name}, about ${$(b.c.value)} a week, ${claimWord(b.c.claim)}.` : '';
      const gap = gapLine(gapOf(d, ctx, a), a);
      findings.push({
        id: 'money', title: `The most money is in ${a.L.name}`,
        say: state
          ? `${state.say} The most money I can win back is in ${a.L.name}, about ${$(a.c.value)} a week, ${claimWord(a.c.claim)}.`
          : `The most money I can win back is in ${a.L.name}: ${lowerFirst(moveSay(a.c))}, about ${$(a.c.value)} a week, ${claimWord(a.c.claim)}.${next ? ` ${next}` : ''}`,
        detail: [prime?.say, state ? `${upperFirst(a.L.name)}: ${lowerFirst(moveSay(a.c))}.` : '', gap, state ? next : '', `I looked at every area of ${roomName(d, ctx)} and took the biggest move in each. These figures are never added up: each one has its own certainty.`].filter(Boolean).join(' '),
        stake: { value: a.c.value, unit: 'a week', claim: a.c.claim }, cites: [a.L.page], area: a.L.area,
      });
    }
    if (prime) findings.push({ id: 'prime', title: 'Prime cost', say: prime.say, detail: 'Prime cost is food and labor together. It is the number most owners watch first.', cites: ['week'] });
    const wk = fact(ctx, 'week-change');
    // The lead already said the week when there was money to lead with; otherwise it is said here.
    if (wk?.say && !(state && ls.length)) findings.push({ id: 'week', title: 'Last week', say: wk.say, detail: wk.text, cites: ['week'] });
    ls.slice(1, 3).forEach(({ c, L }) => findings.push({
      id: `lever:${L.area}`, title: upperFirst(L.name),
      say: `${upperFirst(L.name)}: ${lowerFirst(moveSay(c))}, about ${$(c.value)} a week, ${claimWord(c.claim)}.`,
      detail: [gapLine(gapOf(d, ctx, { c, L }), { c, L }), !PLAIN[c.kind] && c.why && !/\d/.test(c.why) ? c.why : ''].filter(Boolean).join(' '),
      stake: { value: c.value, unit: 'a week', claim: c.claim }, cites: [L.page], area: L.area,
    }));
    held(d).slice(0, 1).forEach(({ c, feed }) => findings.push({
      id: 'held', title: `${moveSay(c)} is on hold`,
      say: `${moveSay(c)} is on hold. It needs ${feed ? low(feed.name) : 'newer data'} brought up to date first.`,
      detail: 'I never pick a move that rests on numbers that are out of date.', stake: { value: c.value, unit: 'a week', claim: c.claim }, cites: [feed ? 'sources' : 'inputs'],
    }));
    const tonight = fact(ctx, 'check:today:today-plan');
    if (tonight?.say && tonight.status !== 'needs') findings.push({ id: 'tonight', title: 'Today', say: tonight.say, detail: [fact(ctx, 'check:today:forecast-record')?.say, 'A forecast is a modeled figure, not a promise.'].filter(Boolean).join(' '), cites: ['today'] });
    const saved = fact(ctx, 'saved');
    if (saved?.say && d?.banked?.week > 0) findings.push({ id: 'proven', title: 'Proven so far', say: saved.say, detail: saved.text, stake: { value: d.banked.week, unit: 'a week', claim: 'book' }, cites: ['proof'] });
    const stale = fact(ctx, 'data');
    if (stale?.say && (d?.feeds || []).some((f) => f.state === 'stale')) findings.push({ id: 'data', title: 'Data out of date', say: stale.say, detail: stale.text, cites: ['sources'] });
    if (needs.length) findings.push({ id: 'unknown', title: "What I can't see yet", say: ls.length ? `What would teach me most: ${lowerFirst(shortNeed(needs[0]))}.` : `I can't see where the money is yet. What would teach me most is ${lowerFirst(shortNeed(needs[0]))}.`, detail: `I only use your own records, and I say how sure each number is. Next on my list: ${needs.slice(1).map(lowerFirst).join('; ') || 'nothing else'}.`, cites: ['sources'], needs: needs[0] });
    if (!ls.length && !findings.some((f) => f.id === 'unknown')) findings.push({ id: 'clear', title: 'Nothing big waiting', say: 'Nothing big is waiting on you right now.', cites: ['today'] });
    // With no money found yet, the lead is what would teach Sous most.
    const lead = findings.find((f) => f.id === 'money') || findings.find((f) => f.id === 'unknown') || findings[0] || null;
    const ordered = lead ? [lead, ...findings.filter((f) => f !== lead)] : [];
    return { findings: ordered, lead, clear: !ls.length, needs };
  },

  questions(d, ctx = {}, slots = {}) {
    const ls = levers(d);
    const kinds = new Set(ls.map((l) => l.L.kind));
    const fell = salesFell(d);
    const hasTraffic = kinds.has('traffic');
    const worryAnswers = [
      { id: 'costs', label: 'Costs creeping up', words: [/\b(costs?|prices?|expensive|creep|spend)/] },
      { id: 'staff', label: 'Staffing', words: [/\b(staff|people|team|hiring|crew|call ?outs?)/] },
      { id: 'sales', label: 'Slow nights', words: [/\b(slow|quiet|empty|guests|sales|nights?)\b/] },
      { id: 'unsure', label: 'Nothing in particular', words: [/\b(nothing|not sure|no idea|everything|all of it|dunno)\b/] },
    ];
    // Time only matters when it changes the first move: the quickest change is not the one I would pick anyway.
    const pickWith = (hours) => {
      const s = { ...slots, hours };
      return general.recommend(general.options(d, ctx, s), s)?.id || null;
    };
    const hoursMatter = ls.length > 0 && slots.goal !== 'time' && pickWith('one') !== pickWith('more');
    return [
      {
        id: 'goal', ask: 'What matters most to you this quarter?',
        why: 'Cash, time and growth each point to a different first move.',
        answers: [
          { id: 'cash', label: 'More cash in the bank', words: [/\b(cash|money|profit|bank|bills|costs?|margins?)\b/] },
          { id: 'time', label: 'Getting my time back', words: [/\b(time|my life|burn(ed|t)? out|tired|free up|less work|too busy)\b/] },
          { id: 'growth', label: 'Growing sales', words: [/\b(grow|growth|sales|more guests|busier|expand|revenue)\b/] },
        ],
        free: true, lasting: true, skipIf: !ls.length,
        note: (a) => ({ cash: 'Our goal this quarter is more cash', time: 'Our goal this quarter is getting time back', growth: 'Our goal this quarter is growing sales' }[a] || null),
      },
      {
        id: 'worry', ask: 'What keeps you up at night?',
        why: fell ? 'Sales fell last week, so slow nights may be part of it. The thing you worry about is where a fix sticks.' : 'The thing you worry about is where a fix sticks, because you will follow it through.',
        // When sales drove last week's drop, slow nights come first.
        answers: fell ? [worryAnswers[2], worryAnswers[0], worryAnswers[1], worryAnswers[3]] : worryAnswers,
        free: true, lasting: true,
        // Worth asking when more than one kind of area has money in it, or when sales fell (slow nights then matter either way).
        skipIf: !ls.length || (kinds.size < 2 && !fell),
        note: (a) => ({ costs: 'What worries us most is costs creeping up', staff: 'What worries us most is staffing', sales: 'What worries us most is slow nights' }[a] || null),
        // Said honestly when nothing priced brings guests in.
        ack: (a) => (a === 'sales' && !hasTraffic ? NO_TRAFFIC : null),
      },
      {
        id: 'hours', ask: 'How much time a week can you give to changes?',
        why: 'If you only have an hour, I start with the quickest, safest change instead of the biggest.',
        answers: [
          { id: 'one', label: 'About an hour', words: [/\b(an hour|one hour|1 hour|not much|very little|barely|none|no time)\b/] },
          { id: 'more', label: 'A few hours or more', words: [/\b(few hours|couple( of)? hours|[2-9] hours|some time|half a day|a day|days|lots|plenty|whatever it takes)\b/] },
        ],
        free: true, lasting: true,
        // "Getting my time back" already says it, and it is asked only when the answer changes the pick.
        skipIf: !hoursMatter,
        note: (a) => ({ one: 'We can give about an hour a week to changes', more: 'We can give a few hours or more a week to changes' }[a] || null),
      },
    ].filter((q) => !q.skipIf);
  },

  options(d, ctx = {}, slots = {}) {
    const ls = levers(d);
    const out = [];
    if (ls.length) {
      // The three biggest areas, plus the one the person worries about and, short of time, the quickest.
      const want = KIND_OF[slots.worry] || null;
      const short = shortOfTime(slots);
      const fastFirst = (list) => [...list].sort((x, y) => (RISKY[x.L.risk[0]] ?? 9) - (RISKY[y.L.risk[0]] ?? 9) || (x.c.hours ?? 1) - (y.c.hours ?? 1) || y.c.value - x.c.value)[0] || null;
      const ofKind = want ? ls.filter((l) => l.L.kind === want) : [];
      const worried = ofKind.length ? (short ? fastFirst(ofKind) : ofKind[0]) : null;
      const fast = short ? fastFirst(worried ? ofKind : ls) : null;
      const must = [worried, fast].filter((x, i, a) => x && a.indexOf(x) === i);
      // Keep what must be there, then fill with the biggest, three areas in all.
      // Slow nights: a price rise is never offered against an empty room.
      const pool = want === 'traffic' ? ls.filter((l) => l.L.kind !== 'price') : ls;
      const pick = [...must, ...pool.filter((l) => !must.includes(l))].slice(0, Math.max(3, must.length)).sort((x, y) => ls.indexOf(x) - ls.indexOf(y));
      pick.forEach((l) => {
        const { c, L } = l;
        const gap = gapLine(gapOf(d, ctx, l), l);
        out.push({
          id: `area:${L.area}`, title: `Start with ${L.name}`,
          say: `${moveSay(c)}. ${gap || 'I will walk you through it.'}`,
          tradeoff: L.tradeoff,
          stake: { value: c.value, unit: 'a week', claim: c.claim }, effort: effortOf(c.hours ?? 1), risk: { level: L.risk[0], why: L.risk[1] },
          act: { kind: 'go', page: 'finding', goId: c.id }, handoff: { area: L.area },
          proves: PROVES[c.kind] || L.proves, testable: L.testable,
          chosen: { kind: 'lever', lever: c.lever, area: L.area, cand: c.id, value: c.value, claim: c.claim, hours: c.hours ?? 1 },
        });
      });
      const hs = held(d).find((h) => h.feed && h.feed.state === 'stale');
      if (hs) out.push({
        id: 'unblock', title: `Bring ${low(hs.feed.name)} up to date`,
        say: `That frees up a move I am holding back: ${lowerFirst(moveSay(hs.c))}.`,
        tradeoff: `It is a chore, and the move it frees is still ${claimWord(hs.c.claim)} until a test reads it.`,
        stake: { value: hs.c.value, unit: 'a week', claim: hs.c.claim }, effort: 'today', risk: { level: 'low', why: 'Fresh numbers change nothing on the floor.' },
        act: { kind: 'go', page: hs.feed.input ? 'inputs' : 'sources' }, proves: `Data shows ${low(hs.feed.name)} as up to date.`, testable: true,
        chosen: { kind: 'data', feed: hs.feed.name, cand: hs.c.id, value: hs.c.value, claim: hs.c.claim, hours: 0.5 },
      });
      // Slow nights with nothing priced that brings guests in: say so, and offer the look that shows which nights.
      if (want === 'traffic' && !worried && out.length < 5) out.push({
        id: 'traffic', title: 'See which nights are slow',
        say: "Your guest counts week by week, on Trends. Add your reservations or waitlist and I can see why they're slow.",
        tradeoff: "It shows the problem, it doesn't fix it. I can't put a price on more guests yet.",
        effort: 'a few minutes', risk: { level: 'low', why: 'Looking changes nothing on the floor.' },
        act: { kind: 'go', page: 'trends' }, proves: 'Covers by night, against the weeks before.', testable: false,
        chosen: { kind: 'look', page: 'trends', need: 'Covers by night, and your reservations or waitlist' },
      });
      return out.slice(0, 5);
    }
    // Nothing priced yet: the inputs that would teach Sous most, best first.
    smarter(d).slice(0, 3).forEach((g, i) => {
      const feed = g.stale ? (d?.feeds || []).find((f) => `${f.name}, brought up to date` === g.need) : null;
      out.push({
        id: `data:${i}`, title: feed ? `Bring ${feed.name} up to date` : `Add ${lowerFirst(shortNeed(g.need))}`,
        say: `${upperFirst(plainNeed(g.need))}. ${i === 0 ? 'This would teach me the most.' : 'This would teach me more.'}`,
        tradeoff: 'It takes a little time to add, and nothing changes until the numbers are in.',
        effort: feed ? 'a few minutes' : 'today', risk: { level: 'low', why: 'Adding data changes nothing on the floor.' },
        act: { kind: 'go', page: feed && !feed.input ? 'sources' : 'inputs' }, proves: 'Once it is in, I can price what it unlocks.', testable: true,
        chosen: { kind: 'data', need: g.need, ...(feed ? { feed: feed.name } : {}) },
      });
    });
    return out;
  },

  recommend(options, slots = {}) {
    if (!options.length) return null;
    const areas = options.filter((o) => o.id.startsWith('area:'));
    if (!areas.length) return { id: options[0].id, why: 'It teaches me the most. Then I can find where the money is.' };
    const short = shortOfTime(slots);
    // The worry first: it is where a fix sticks. Short of time, the quickest of those.
    const want = KIND_OF[slots.worry];
    if (want) {
      const worried = areas.filter((o) => kindOf(o) === want);
      if (worried.length) {
        const o = short ? quickest(worried) : worried[0];
        return { id: o.id, why: short ? 'It goes at what keeps you up at night, and it is the quickest of those.' : 'It goes straight at what keeps you up at night.' };
      }
      if (want === 'traffic') {
        // A price rise does nothing for an empty room: the firmest money that is not a price change.
        const pool = areas.filter((o) => kindOf(o) !== 'price');
        const o = short ? quickest(pool.length ? pool : areas) : firmest(pool.length ? pool : areas);
        return { id: o.id, why: `${NO_TRAFFIC} This is the firmest money in the meantime.` };
      }
    }
    if (short) {
      const o = quickest(areas);
      return { id: o.id, why: 'You are short on time. This is the quickest change, and the safest for your guests.' };
    }
    if (slots.goal === 'growth') {
      const traffic = areas.find((o) => kindOf(o) === 'traffic');
      if (traffic) return { id: traffic.id, why: 'You want growth, and this brings more guests in.' };
      const per = areas.find((o) => kindOf(o) === 'price');
      if (per) return { id: per.id, why: 'You want growth. This gets more from each guest you already have. It does not bring new guests in.' };
    }
    if (slots.goal === 'cash') {
      const firm = firmest(areas);
      return { id: firm.id, why: meta(firm).claim === 'obs' || meta(firm).claim === 'book' ? 'You want cash, so start where the number is firmest: it is in your own records.' : 'You want cash, and this is the firmest number I have.' };
    }
    const top = areas[0];
    return { id: top.id, why: meta(top).claim === 'obs' ? 'It is the most money, and it comes from your own records.' : 'It is the most money I can see. The figure is a model until a test reads it.' };
  },

  followUp(d, ctx = {}, slots = {}, chosen = null) {
    if (!chosen?.kind) return { say: 'Nothing to check yet. Pick a choice and I will watch the data for it.', check: { status: 'unknown', proves: 'data' } };
    if (chosen.kind === 'look') return { say: 'Slow nights show in covers by night. Give it a week of new days, then ask me where to start again.', detail: 'Adding your reservations or waitlist lets me see why a night is slow.', act: { kind: 'go', page: chosen.page || 'trends' }, check: { status: 'waiting', proves: 'records' } };
    if (chosen.kind === 'data') {
      if (chosen.feed) {
        const f = (d?.feeds || []).find((x) => x.name === chosen.feed);
        if (f && f.state === 'stale') return { say: `${chosen.feed} is still out of date.`, detail: f.note || '', act: { kind: 'go', page: f.input ? 'inputs' : 'sources' }, check: { status: 'waiting', proves: 'feed', feed: chosen.feed } };
        const freed = chosen.cand ? (d?.candidates || []).find((c) => c.id === chosen.cand && !c.blocked) : null;
        return freed
          ? { say: `${chosen.feed} is up to date. ${moveSay(freed)} is free to go.`, stake: { value: freed.value, unit: 'a week', claim: freed.claim }, check: { status: 'worked', proves: 'feed', feed: chosen.feed } }
          : { say: `${chosen.feed} is up to date. Thank you.`, check: { status: 'worked', proves: 'feed', feed: chosen.feed } };
      }
      const still = smarter(d).some((g) => g.need === chosen.need);
      return still
        ? { say: 'I do not see it in your data yet. Add it on Data inputs and ask me again.', act: { kind: 'go', page: 'inputs' }, check: { status: 'waiting', proves: 'input' } }
        : { say: 'It is in. Ask me where to start again and I will use it.', check: { status: 'worked', proves: 'input' } };
    }
    // A lever: the model's own figure for the same move, read again.
    const now = (d?.candidates || []).find((c) => c.id === chosen.cand) || null;
    const was = Number(chosen.value);
    const testing = (d?.proofs || []).find((p) => p.lever === chosen.lever && p.outcome === 'testing');
    if (!now || !(now.value > 0.5)) return { say: 'Your records no longer show the gap. That is the sign it worked.', detail: testing ? `A test on ${low(chosen.lever)} is still running. Only a finished test counts as saved.` : 'Only a finished test or an invoice counts as saved.', check: { status: 'worked', proves: 'records', cand: chosen.cand } };
    const stake = { value: now.value, unit: 'a week', claim: now.claim };
    if (Number.isFinite(was) && now.value < was * 0.75) return { say: `It is working. The gap is down to about ${$(now.value)} a week.`, stake, check: { status: 'worked', proves: 'records', cand: chosen.cand } };
    if (Number.isFinite(was) && now.value > was * 1.1) return { say: `It went the wrong way. The gap is up to about ${$(now.value)} a week.`, stake, act: { kind: 'go', page: 'finding', goId: now.id }, check: { status: 'worse', proves: 'records', cand: chosen.cand } };
    return { say: `No change in your records yet. It is still about ${$(now.value)} a week.`, detail: testing ? `A test on ${low(chosen.lever)} is running now.` : 'Give it a week of new data, then ask me again.', stake, act: { kind: 'go', page: 'finding', goId: now.id }, check: { status: 'waiting', proves: 'records', cand: chosen.cand } };
  },
};

export default general;
