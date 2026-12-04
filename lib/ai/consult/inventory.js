/**
 * The inventory consultant: food and drink used beyond what was sold, waste,
 * over-prep, pars, counts, receiving, trim and pours. Written to
 * lib/ai/consult/contract.js, in the shape of purchasing.js. Pure.
 *
 * It reads the room's own count first (d.usage from lib/data/model.js
 * usageStats, the same rows the inventory line check reads), the waste log,
 * the count feed and any inventory test already running. It says how old the
 * count is, and while it is old (the count feed is not healthy) it recommends
 * finding out before changing how anyone works: a fresh count, the waste
 * sheet they already keep, a check at the door. It asks only what a count
 * cannot say (what the person thinks the gap is, then what that answer
 * needs: who checks deliveries, whether fish is cut in house, whether staff
 * meals are rung, how prep is set, how pours are made, whether waste is
 * written down), and every answer changes the choices or the pick. Typed
 * replies are read for what a consultant would hear in them ("our chef
 * weighs everything already", "deliveries twice a week", "we count every
 * Sunday"), and a reply it cannot place is said back as not sure, never as
 * understood. A running test is respected by what it covers: a prep or pars
 * test holds prep and pars, a pour test holds pours. It lays out the fixes in
 * the order a good operator tries them and drafts the note to the kitchen,
 * the bar or whoever receives. The next count is the proof. Nothing here is a
 * second calculation of a figure: every dollar is a usage row's own, or the
 * model's weekly sum, and every one is Estimated (recipes times sales,
 * against a hand count) except logged waste, which is the kitchen's own record.
 */
import { money } from '../../data/model.js';

const $ = (n) => money(Math.round(n));
const pct = (x) => `${(x * 100).toFixed(1)}%`;
const qty = (x) => (Math.round(x * 10) / 10).toLocaleString('en-US');
const low = (s) => String(s || '').toLowerCase();
const lowerFirst = (s) => String(s || '').charAt(0).toLowerCase() + String(s || '').slice(1);
const upperFirst = (s) => String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1);
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** A count's usage figures cover this many weeks (usageStats divides by it). */
const WEEKS = 4;
/** Waste reasons (lib/data/ingest.js WASTE_REASONS) grouped by what fixes them. */
const SPOIL = new Set(['spoiled', 'expired']);
const LINE = new Set(['dropped', 'overcooked', 'returned']);

const WORDS = [/\binventory\b/, /\bstock\b/, /\bwast(e|ed|ing)\b/, /\bthrow(n|ing)? (out|away)\b/, /\bspoil/, /\bshrink/, /\busage\b/, /\bvariance\b/, /\b(spot|stock|inventory) ?count/, /\bcount(ing)? (the )?(walk ?in|shelf|stock|inventory|bar)/, /\bportion/, /\bover ?-?prep/, /\bprep (list|sheet|par)/, /\bpars?\b/, /\btheft\b/, /\bstealing\b/, /\bwalk(ing|s)? out\b/, /\bpour(s|ing)?\b/, /\bjigger/, /\b(bar|liquor|pour|beverage) cost/, /\blosing (product|food)/, /\bfood (and|&) drink used\b/, /\btheoretical\b/, /\brunning (out|over)\b/, /\busing (so|too) much\b/, /\bgo(es|ing)? (bad|off)\b/, /\bproduct (is )?(going|missing|disappear)/, /\bwhere (is|does|did) (all )?(our |my |the )?(product|food|stock|booze|liquor)\b/];

/* What a consultant hears in a typed reply, whichever question it answered. */
/** Fish or meat cut in house: trim and yield. */
const TRIM = /\b(trim|yield|cut (it|them|sides|whole|our own)|butcher\w*|fillet (it|them|ourselves)|(whole )?sides|we cut|(cut|fillet)\w* (it |them )?(ourselves|in ?house))\b/;
/** Food that leaves without a sale but not by theft: staff meals, comps, freebies. */
const STAFF = /\b(staff meals?|family meals?|eat(s|ing)? it|comps?|comped|freebies?|not rung|unrung|giv(e|ing) (it |them )?away)\b/;
/** Portions are already weighed: the scale is not the fix. */
const WEIGHED = /\b(already (weigh|scale|portion)\w*|weighs? everything|we weigh|scale every\w*)\b/;
/** Deliveries come twice a week: food waits longer between them. */
const TWICE = /\bdeliver\w*\b[^.]{0,40}\b(twice|two (times|days))\b|\b(twice|two (times|days)|2x) (a|per|each) week\b/;
/** "We count every Sunday": counts kept that are not in the records. */
const COUNTED = /\b(?:count|counts|counted) (?:every|each|on) (sunday|monday|tuesday|wednesday|thursday|friday|saturday|week|night|day|morning)s?\b/;
/** A wine sold by the glass: poured to a line or from a carafe, never with a jigger. */
const WINE = /\b(wine|red|white|ros[eé]|cabernet|merlot|pinot|chardonnay|sauvignon|prosecco|champagne|sparkling|zinfandel|syrah|malbec|riesling)\b/;
const UNSURE = /\b(idk|i dunno|dunno|no clue|beats me|not sure|don'?t know|no idea|unsure|could be anything|hard to say)\b/;

const usage = (d) => d?.usage || { rows: [], flagged: [], week: 0, kitchenWeek: 0, barWeek: 0, wasteWeek: 0 };
const flaggedOf = (d) => [...(usage(d).flagged || [])].sort((a, b) => b.dollars - a.dollars);
const label = (r) => r.label || r.item;
const weekOf = (r) => r.dollars / WEEKS;
const rowFor = (d, item) => (usage(d).rows || []).find((r) => r.item === item || label(r) === item) || null;
const countFeed = (d) => (d?.feeds || []).find((f) => f.input === 'counts' || f.name === 'Inventory counts') || null;
const wasteRows = (d) => (Array.isArray(d?.room?.waste) ? d.room.waste : []);
const isWine = (r) => r.cat === 'Bar' && (WINE.test(low(label(r))) || WINE.test(low(r.item)));
/** How often the room counts, when its count feed says so in words ("Counted once a month by hand"). */
const cadenceFromData = (d) => {
  const note = low(countFeed(d)?.note);
  return /once a month|monthly/.test(note) ? 'month' : /once a week|weekly/.test(note) ? 'week' : null;
};
/** The date of the last full count, in the count feed's own words ("Oct 1"), while that count is old (the feed is not healthy); else null. */
function staleCount(d) {
  const feed = countFeed(d);
  if (!usage(d).rows?.length || !feed || feed.state === 'healthy' || /nothing|not connected|no counts/i.test(feed.last || '')) return null;
  return String(feed.last || '').replace(/\s*count$/i, '').trim() || null;
}
/** Inventory tests in this room that are still running: a second change would muddy them. */
const runningTests = (d) => (d?.proofs || []).filter((p) => p.lever === 'Inventory' && p.outcome === 'testing' && (!p.loc || p.loc === d.id));
/** What a running test covers, by its own title and method: 'pour' (the bar) or 'prep' (prep and pars; also any test that names neither). */
const testKind = (p) => (/\b(pours?|jigger|spirits?|wine|bar)\b/.test(low(`${p.title} ${p.method}`)) ? 'pour' : 'prep');
const testOf = (d, kind) => runningTests(d).find((p) => testKind(p) === kind) || null;
const HOLDS = { prep: 'Changing prep or pars now would muddy it.', pour: 'Changing pours now would muddy it.' };
const BUSY = { prep: 'A prep test is already running here; changing prep now would muddy it.', pour: 'A pour test is already running here; changing pours now would muddy it.' };

/** Everything the person typed in this conversation (answers and the words beyond them), for what a consultant hears in it. */
const said = (slots) => low(Object.values(slots || {}).filter((v) => typeof v === 'string').join(' . '));

/**
 * The answers as this consultant reads them. A typed reply that matched no
 * quick answer is kept as its words by converse(); here it counts as not
 * sure, and what it said ("we weigh everything") is read on its own.
 */
function read(slots = {}) {
  const heard = said(slots);
  const one = (id, known) => (slots[id] == null ? null : known.includes(slots[id]) ? slots[id] : 'unsure');
  const counted = heard.match(COUNTED);
  return {
    cause: one('cause', ['portion', 'spoil', 'walk', 'unsure']),
    prep: one('prep', ['sheet', 'eye', 'unsure']),
    pour: one('pour', ['jigger', 'free', 'unsure']),
    waste: one('waste', ['paper', 'sometimes', 'no']),
    receive: one('receive', ['yes', 'sometimes', 'no']),
    cut: TRIM.test(heard) ? 'yes' : one('cut', ['yes', 'no']),
    unrung: one('unrung', ['yes', 'sometimes', 'no']) || (STAFF.test(heard) ? 'sometimes' : null),
    cadence: counted ? 'week' : one('cadence', ['week', 'month', 'rarely']),
    countDay: counted ? counted[1] : null,
    weighed: WEIGHED.test(heard),
    twice: TWICE.test(heard),
  };
}

/** How a typed reply is heard back when it says something on its own, or null. */
function heardBack(text) {
  const t = low(text);
  if (!t) return null;
  if (WEIGHED.test(t)) return 'Good, so portions are not it. I will leave the scale out.';
  if (TWICE.test(t)) return 'Deliveries twice a week, noted. Less should sit between deliveries.';
  const c = t.match(COUNTED);
  if (c) return `You count every ${['week', 'night', 'day', 'morning'].includes(c[1]) ? c[1] : upperFirst(c[1])}. Add those counts and I will use them.`;
  return null;
}
const MISSED = 'I didn’t catch which one that is, so I will take it as not sure.';
/** The echo for a question: what the reply says on its own, else the answer's own line, else said back as not sure. */
const ackWith = (lines) => (id, text) => heardBack(text) || (id ? (typeof lines[id] === 'function' ? lines[id](low(text)) : lines[id]) : MISSED) || null;

/** Logged waste by reason, priced at each counted item's cost when it has one. From the kitchen's own log. */
function wasteByReason(d) {
  const by = {};
  for (const w of wasteRows(d)) {
    const r = rowFor(d, w.item);
    const k = w.reason || 'other';
    by[k] = by[k] || { reason: k, qty: 0, dollars: 0 };
    by[k].qty += +w.qty || 0;
    by[k].dollars += (+w.qty || 0) * (r?.cost || 0);
  }
  return Object.values(by).sort((a, b) => b.dollars - a.dollars || b.qty - a.qty);
}

/** What the waste log says the gap mostly is, when it says: 'spoil', 'portion' (line mistakes) or null. */
function causeFromWaste(d) {
  const top = wasteByReason(d)[0];
  if (!top) return null;
  return SPOIL.has(top.reason) ? 'spoil' : LINE.has(top.reason) ? 'portion' : null;
}

/** The note to the kitchen (or bar, or whoever receives). The person sends it; Sous never does. */
function teamNote(d, to, subject, lines) {
  const room = d?.profile?.name || 'the restaurant';
  return { kind: 'email', to, subject, body: `Hi team,\n\n${lines.filter(Boolean).join('\n\n')}\n\nThanks,\n${d?.profile?.gm || 'The manager'}, ${room}` };
}

/** The facts this consultant speaks from: one per counted item, the split, the count, the waste log, a running test. */
function inventoryFacts(d) {
  const u = usage(d);
  const base = { topic: 'stock', label: 'Food and drink used', go: 'inventory' };
  const out = (u.rows || []).map((r, i) => ({
    ...base, id: `inv:item:${i}`, claim: 'est',
    text: `${label(r)}: recipes and sales explain ${qty(r.theo)} ${r.unit} in the 28 days; the count shows ${qty(r.actual)} ${r.unit} used. That is ${pct(r.pct)} over, against an allowance of ${pct(r.tol)}${r.flag ? ', so it is past it' : ', inside it'}. ${r.waste > 0 ? `${qty(r.waste)} ${r.unit} was logged as waste.` : 'No waste was logged for it.'} About ${$(r.dollars)} since the count, ${$(weekOf(r))} a week (estimated). What it goes into: ${r.why}.`,
    say: r.flag ? `${label(r)} is being used ${pct(r.pct)} faster than recipes explain.` : `${label(r)} is inside its allowance.`,
  }));
  if (u.flagged?.length) out.push({ ...base, id: 'inv:split', claim: 'est', text: `Past the allowance, the kitchen runs about ${$(u.kitchenWeek)} a week and the bar about ${$(u.barWeek)} a week (estimated), ${$(u.week)} a week in all.` });
  const feed = countFeed(d);
  if (feed) out.push({ ...base, id: 'inv:counts', text: `Inventory counts: ${feed.what}. Last: ${feed.last}. ${feed.note || ''}`.trim() });
  const reasons = wasteByReason(d);
  out.push(reasons.length
    ? { ...base, id: 'inv:waste', claim: 'obs', text: `Logged waste: ${reasons.map((x) => `${x.reason} ${qty(x.qty)}${x.dollars ? ` (about ${$(x.dollars)})` : ''}`).join(', ')}. On counted items that is about ${$(u.wasteWeek)} a week, from the kitchen's own log.` }
    : { ...base, id: 'inv:waste', text: 'Waste log: none in the records yet, so none of a usage gap is explained by waste.' });
  runningTests(d).forEach((p, i) => out.push({ ...base, id: `inv:test:${i}`, go: 'packet', text: `A test is running here: ${p.title}. ${p.held || ''}. Nothing from it counts as saved until it closes.`.replace(/\.\./g, '.') }));
  return out;
}

export const inventory = {
  area: 'inventory',
  page: 'inventory',
  topics: ['stock'],
  name: 'food and drink used',

  matches(message) {
    const q = low(message);
    const hits = WORDS.filter((w) => w.test(q)).length;
    return Math.min(1, hits * 0.5 + (/\bsav(e|ing)\b/.test(q) && hits ? 0.25 : 0));
  },

  facts(d) {
    return inventoryFacts(d);
  },

  diagnose(d) {
    const u = usage(d);
    const flagged = flaggedOf(d);
    const findings = [];
    const needs = [];
    const asOf = staleCount(d);
    const tests = runningTests(d);
    if (!u.rows?.length) {
      needs.push('An inventory count');
      findings.push({ id: 'no-count', title: 'No count yet', say: 'I have no count to set against what you sold. One count on your top items is enough to start.', detail: 'Add what is on the shelf, what came in and what it cost in Data inputs. I will compare it with your recipes and sales.', cites: ['inputs'], needs: 'An inventory count' });
    } else if (flagged.length) {
      const top = flagged[0];
      const rest = flagged.slice(1);
      const head = asOf
        ? `On your ${asOf} count, ${low(label(top))} ran ${pct(top.pct)} over what recipes and sales explain.`
        : `${label(top)} is being used ${pct(top.pct)} faster than recipes and sales explain.`;
      // The lead carries what a consultant says up front: how old the count is, and a test it must not disturb.
      const t0 = tests[0];
      findings.push({
        id: 'over', title: 'Used faster than recipes explain',
        say: `${head} ${rest.length ? `${rest.length <= 3 ? `With ${list(rest.map((r) => low(label(r))))}` : `With ${plural(rest.length, 'other item')}`}, that is about ${$(u.week)} a week.` : `That is about ${$(u.week)} a week.`}`,
        detail: [
          `The count shows ${qty(top.actual)} ${top.unit} used; recipes and sales explain ${qty(top.theo)}. ${top.waste > 0 ? `${qty(top.waste)} ${top.unit} was logged as waste.` : 'No waste was logged, so none of it is explained yet.'} Gaps inside the ${pct(top.tol)} allowance are counting noise, so I left them out.`,
          asOf ? `That count is from ${asOf}, so first we check the gap is still there.` : '',
          t0 ? `A test is already running here: ${lowerFirst(t0.title)}. ${HOLDS[testKind(t0)]}` : '',
        ].filter(Boolean).join(' '),
        stake: { value: u.week, unit: 'a week', claim: 'est' }, cites: ['inventory'],
      });
      const kitchen = flagged.filter((r) => r.cat !== 'Bar');
      const bar = flagged.filter((r) => r.cat === 'Bar');
      const barFix = bar.every(isWine) ? 'A pour line on the glass and a count of open bottles tell you fast.' : bar.some(isWine) ? 'A jigger for spirits, a pour line for wine and a count of open bottles tell you fast.' : 'A jigger and a count of open bottles tell you fast.';
      if (top.cat !== 'Bar' && bar.length) findings.push({ id: 'bar', title: 'The bar runs over too', say: `At the bar, ${list(bar.map((r) => low(label(r))))} ${bar.length === 1 ? 'runs' : 'run'} over too. That is about ${$(u.barWeek)} a week.`, detail: `Free pouring is the usual cause. ${barFix}`, stake: { value: u.barWeek, unit: 'a week', claim: 'est' }, cites: ['inventory'] });
      if (top.cat === 'Bar' && kitchen.length) findings.push({ id: 'kitchen', title: 'The kitchen runs over too', say: `In the kitchen, ${list(kitchen.map((r) => low(label(r))))} ${kitchen.length === 1 ? 'runs' : 'run'} over too. That is about ${$(u.kitchenWeek)} a week.`, stake: { value: u.kitchenWeek, unit: 'a week', claim: 'est' }, cites: ['inventory'] });
    }
    const reasons = wasteByReason(d);
    if (reasons.length) {
      const r0 = reasons[0];
      const means = SPOIL.has(r0.reason) ? 'That points at ordering and prep, not portions.' : LINE.has(r0.reason) ? 'That points at the line, not the order.' : 'Trim points at how it is cut or bought.';
      findings.push({ id: 'waste', title: 'What the waste log says', say: `Most logged waste is ${r0.reason === 'other' ? 'marked other' : r0.reason}. ${means}`, detail: `On counted items logged waste is about ${$(u.wasteWeek)} a week.`, ...(u.wasteWeek > 0 ? { stake: { value: u.wasteWeek, unit: 'a week', claim: 'obs' } } : {}), cites: ['inventory'] });
    } else {
      needs.push('A waste log');
      findings.push({ id: 'waste', title: 'No waste log in your records', say: 'I don’t have a waste log in your records yet, so I can’t tell spoilage from big portions.', cites: ['inputs'], needs: 'A waste log' });
    }
    const feed = countFeed(d);
    if (asOf) {
      needs.push('A spot count on the items running over');
      findings.push({ id: 'count', title: 'The count is old', say: `Your last full count was on ${asOf}. A spot count on the top items tells us if the gap is still there.`, detail: feed?.note || '', cites: ['inputs'], needs: 'A spot count on the items running over' });
    }
    tests.forEach((p) => findings.push({ id: `test:${p.id}`, title: 'A test is already running', say: `A test is already running here: ${lowerFirst(p.title)}. ${HOLDS[testKind(p)]}`, detail: p.held || '', cites: ['packet'] }));
    needs.push('Your par levels and order days for the top items');
    const ranked = findings.filter((f) => f.stake).sort((a, b) => b.stake.value - a.stake.value);
    const lead = findings.find((f) => f.id === 'over') || ranked[0] || findings[0] || null;
    return { findings: lead ? [lead, ...findings.filter((f) => f !== lead)] : [], lead, clear: !flagged.length, needs };
  },

  questions(d, ctx = {}, slots = {}) {
    const u = usage(d);
    const flagged = flaggedOf(d);
    const top = flagged[0];
    const kTop = flagged.find((r) => r.cat !== 'Bar');
    const bar = flagged.filter((r) => r.cat === 'Bar');
    const item = top ? low(label(top)) : 'your top items';
    const kItem = kTop ? low(label(kTop)) : 'your top items';
    const leadBar = top?.cat === 'Bar';
    const s = read(slots);
    const heard = said(slots);
    const cause = s.cause || causeFromWaste(d);
    const q = {
      cause: {
        id: 'cause', ask: `When ${item} runs over, what do you think it is?`,
        why: 'Each cause has its own fix: a scale for big portions, smaller orders for spoilage, a check at the door for product leaving.',
        answers: [
          { id: 'portion', label: leadBar ? 'Pours run big' : 'Portions run big', words: [/\b(portion|portions|big|heavy|generous|over ?pour|pour)/, TRIM] },
          { id: 'spoil', label: 'It goes bad first', words: [/\b(spoil|spoils|spoiled|goes bad|go bad|goes off|expire|expired|old|throw)/, /\bover ?prep/] },
          { id: 'walk', label: 'Some may walk out', words: [/\b(walk|walks|walking|steal|stealing|theft|stolen|missing|taking)/, STAFF] },
          { id: 'unsure', label: 'Not sure', words: [UNSURE] },
        ],
        free: true, skipIf: !top || !!causeFromWaste(d),
        ack: ackWith({
          portion: (t) => (TRIM.test(t) ? 'You cut it yourselves, so trim is the first place to look.' : leadBar ? 'Big pours, then measuring will tell us fast.' : 'Big portions, then a scale will tell us fast.'),
          spoil: 'If it goes bad first, the fix is in prep and ordering.',
          walk: (t) => (STAFF.test(t) ? 'Staff meals and freebies count too, so we make sure they get rung.' : 'If it might walk out, we check it at the door and count it at close.'),
          unsure: 'Not sure is fine. A few checks will tell us.',
        }),
      },
      cut: {
        id: 'cut', ask: `Do you cut ${kItem} here, or does it come ready to cook?`,
        why: 'Trim is the most common reason fish and meat run over. What comes off a whole side is often less than the recipe card thinks.',
        answers: [
          { id: 'yes', label: 'We cut it here', words: [/^(yes|yeah|yep|we do)\b/, /\b(we cut|in ?house|ourselves|whole|sides?|butcher\w*)\b/, TRIM] },
          { id: 'no', label: 'It comes ready', words: [/^(no|nope|nah)\b/, /\b(ready|pre ?cut|portioned|already cut|comes cut)\b/] },
        ],
        free: true, skipIf: !kTop || leadBar || kTop.unit !== 'lb' || cause !== 'portion' || TRIM.test(heard), lasting: true,
        note: (a) => (a === 'yes' ? `We cut ${kItem} in house` : a === 'no' ? `${upperFirst(kItem)} comes in ready to cook` : null),
        ack: ackWith({ yes: 'Then trim is the first place to look.', no: 'Then trim is not it.' }),
      },
      unrung: {
        id: 'unrung', ask: 'Do staff meals and comps always get rung in?',
        why: 'Food that leaves without being rung looks just like food that walked out. It is the kinder answer, and the first one to check.',
        answers: [
          { id: 'yes', label: 'Yes, every time', words: [/^(yes|yeah|yep|always)\b/, /\b(every time|always)\b/] },
          { id: 'sometimes', label: 'Not always', words: [/\b(not always|sometimes|usually|mostly|kinda|kind of|we try)\b/] },
          { id: 'no', label: 'No', words: [/^(no|nope|nah|never)\b/, /\b(we don'?t|never)\b/] },
        ],
        free: true, skipIf: !kTop || cause !== 'walk' || STAFF.test(heard), lasting: true,
        note: (a) => (a === 'yes' ? 'Staff meals and comps here are always rung in' : a === 'no' ? 'Staff meals and comps here are not rung in' : null),
        ack: ackWith({ yes: 'Good, so comps are not it.', sometimes: 'Then some of the gap may be meals that were never rung.', no: 'Then some of the gap may be meals that were never rung.' }),
      },
      receive: {
        id: 'receive', ask: `When ${kItem} comes in, does someone ${kTop?.unit === 'lb' ? 'weigh it' : 'count it'} against the invoice?`,
        why: 'What came in is read from the invoice. A short delivery that nobody catches shows up as product used.',
        answers: [
          { id: 'yes', label: 'Yes, every time', words: [/^(yes|yeah|yep|always)\b/, /\b(every time|always|we weigh|we check|we count)\b/] },
          { id: 'sometimes', label: 'Sometimes', words: [/\b(sometimes|not always|kinda|kind of|when we can|usually|mostly|on and off)\b/] },
          { id: 'no', label: 'No, we just sign', words: [/^(no|nope|nah|never)\b/, /\b(just sign|sign for it|we don'?t|nobody|no one)\b/] },
        ],
        // Not asked when the bar leads and the person blames pours: it is about the kitchen's item.
        free: true, skipIf: !kTop || (leadBar && cause === 'portion'), lasting: true,
        note: (a) => (a === 'yes' ? 'Deliveries here are checked against the invoice' : a === 'no' ? 'Deliveries here are signed for without a check' : null),
        ack: ackWith({ yes: 'Good, so short deliveries are not it.', sometimes: 'Sometimes leaves a gap. A short delivery can look like product used.', no: 'Then a short delivery looks just like product used.' }),
      },
      prep: {
        id: 'prep', ask: `Who preps ${kItem}, and from what?`,
        why: 'Prep by eye is the most common cause of over-prep. A sheet tied to the night’s forecast stops it at the source.',
        answers: [
          { id: 'sheet', label: 'A written prep sheet', words: [/\b(sheet|list|written|par sheet|prep list)\b/] },
          { id: 'eye', label: 'The cook decides', words: [/\b(eye|by feel|cook decides|they decide|experience|gut|whatever|no sheet|nothing)\b/, /\b(just make it|chef does it|chef decides|they just (make|do) it|wing it|no list)\b/] },
          { id: 'unsure', label: 'Not sure', words: [UNSURE] },
        ],
        // Not asked when the cause already fixes the advice (walking out, big portions).
        free: true, skipIf: (!kTop && !!top) || cause === 'walk' || cause === 'portion', lasting: true,
        note: (a) => (a === 'sheet' ? 'Prep here runs from a written prep sheet' : a === 'eye' ? 'Prep here is done by eye, without a prep sheet' : null),
        ack: ackWith({ sheet: 'A sheet is good. Then the question is what sets the numbers on it.', eye: 'By eye is where over-prep starts.', unsure: 'OK, we can find out.' }),
      },
      pour: {
        id: 'pour', ask: 'How do bartenders pour here?',
        why: 'A free pour runs over without anyone meaning to. A jigger for spirits or a line on the wine glass is the cheapest fix at the bar.',
        answers: [
          { id: 'jigger', label: 'Measured every time', words: [/\b(jigger|measure|measured|pourer|spout|pour line|carafe)/] },
          { id: 'free', label: 'Free pour', words: [/\b(free ?pour|by eye|eyeball|no jigger|to the top|count (to|the pour))/] },
          { id: 'unsure', label: 'Not sure', words: [UNSURE] },
        ],
        // Asked whenever the bar is part of the stake, unless a pour test is already measuring it.
        free: true, skipIf: !bar.length || !(u.barWeek > 0) || !!testOf(d, 'pour'), lasting: true,
        note: (a) => (a === 'jigger' ? 'Bartenders here measure every pour' : a === 'free' ? 'Bartenders here free pour' : null),
        ack: ackWith({ jigger: 'They measure already, so we check the sizes.', free: 'A free pour runs over without anyone meaning to.', unsure: 'OK, a count of open bottles will tell us.' }),
      },
      cadence: {
        id: 'cadence', ask: `How often do you count ${item}?`,
        why: 'A single count can be a little off. If you count often, a gap is real; if not, we count again before we change anything.',
        answers: [
          { id: 'week', label: 'Every week', words: [/\b(week|weekly|every week|daily|every day|each week|sunday|monday)\b/] },
          { id: 'month', label: 'Once a month', words: [/\b(month|monthly)\b/] },
          { id: 'rarely', label: 'Hardly ever', words: [/\b(rarely|hardly|never|not often|when we can)\b/] },
        ],
        free: true, skipIf: !!cadenceFromData(d) || !!s.cadence, lasting: true,
        note: (a) => (a === 'week' ? 'We count the main items every week' : a === 'month' ? 'We count stock once a month' : a === 'rarely' ? 'We hardly ever count stock' : null),
        ack: ackWith({ week: 'Weekly counts make a gap real.', month: 'Once a month, so we recount before changing anything.', rarely: 'Then a fresh count comes first.' }),
      },
      waste: {
        id: 'waste', ask: 'Does the kitchen write down what gets thrown out?',
        why: 'A week of written waste tells spoilage from mistakes from over-prep. Each has a different fix.',
        answers: [
          { id: 'paper', label: 'Yes, on paper', words: [/^(yes|yeah|yep|we do|sure)\b/, /\b(paper|sheet|clipboard|notebook|write it|i think so)\b/] },
          { id: 'sometimes', label: 'Sometimes', words: [/\b(sometimes|kinda|kind of|we try|not always|on and off)\b/] },
          { id: 'no', label: 'No', words: [/^(no|nope|nah|not really|never)\b/, /\b(don'?t|do not)\b/] },
        ],
        free: true, skipIf: wasteRows(d).length > 0, lasting: true,
        note: (a) => (a === 'paper' ? 'The kitchen keeps a waste sheet on paper' : a === 'no' ? 'The kitchen does not write down waste' : null),
        ack: ackWith({ paper: 'Good, that sheet can tell us a lot once it is in.', sometimes: 'Sometimes is a start. Every shift makes it useful.', no: 'Then a short sheet by the bin is a cheap first step.' }),
      },
    };
    // After the cause, the questions its answer needs most; at most three are asked in all.
    const order = !u.rows?.length ? ['cadence', 'waste', 'prep']
      : cause === 'portion' ? ['cut', 'pour', 'receive', 'waste', 'cadence']
        : cause === 'spoil' ? ['prep', 'waste', 'receive', 'cadence', 'pour']
          : cause === 'walk' ? ['unrung', 'receive', 'waste', 'cadence', 'pour']
            : ['receive', 'waste', 'pour', 'prep', 'cadence'];
    return [q.cause, ...order.map((k) => q[k])].filter((x) => !x.skipIf);
  },

  options(d, ctx = {}, slots = {}) {
    const u = usage(d);
    const flagged = flaggedOf(d);
    const kitchen = flagged.filter((r) => r.cat !== 'Bar');
    const bar = flagged.filter((r) => r.cat === 'Bar');
    const kTop = kitchen[0];
    const kName = kTop ? low(label(kTop)) : '';
    const s = read(slots);
    const asOf = staleCount(d);
    const prepTest = testOf(d, 'prep');
    const pourTest = testOf(d, 'pour');
    const logged = wasteRows(d).length > 0;
    const implied = causeFromWaste(d);
    const cause = s.cause || implied;
    const pick = (r, kind) => ({ kind, item: r.item, pct: Math.round(r.pct * 10000) / 10000, used: Math.round(r.actual * 100) / 100, dollars: Math.round(r.dollars * 100) / 100 });
    const over = (r) => `${low(label(r))} running ${pct(r.pct)} over`;
    const out = [];

    if (!u.rows?.length) {
      out.push({
        id: 'first-count', title: 'Count your top items once',
        say: 'Count what is on the shelf for your most expensive items, and add it with what came in.',
        tradeoff: 'It saves nothing by itself. It takes an hour, and it is the starting line for everything else here.',
        effort: 'today', risk: { level: 'low', why: 'Counting changes nothing in the kitchen.' },
        act: { kind: 'go', page: 'inputs' }, proves: 'Once it is in, I set it against your recipes and sales.', testable: true,
        chosen: { kind: 'first-count' },
      });
    }

    if (flagged.length && s.cadence === 'week' && asOf) {
      // They keep counts the records do not have: those come first.
      const day = s.countDay && !['week', 'night', 'day', 'morning'].includes(s.countDay) ? `${upperFirst(s.countDay)} ` : 'weekly ';
      out.push({
        id: 'add-counts', title: `Add your ${day}counts`,
        say: 'Type the counts you already keep into Data inputs, and I will use them instead of the old one.',
        tradeoff: 'It saves nothing by itself. It takes a few minutes, and then I work from this week, not your last full count.',
        effort: 'a few minutes', risk: { level: 'low', why: 'Typing in counts changes nothing in the kitchen.' },
        act: { kind: 'go', page: 'inputs' }, proves: 'The new counts show whether the gap is still there.', testable: true,
        chosen: pick(flagged[0], 'count'),
      });
    }

    if (flagged.length) {
      const counted = flagged.slice(0, 3);
      const kc = counted.filter((r) => r.cat !== 'Bar');
      const bc = counted.filter((r) => r.cat === 'Bar');
      const names = (rs) => list(rs.map((r) => low(label(r))));
      const also = cause === 'portion' && kc.length ? `While you count, weigh a few ${low(label(kc[0]))} portions against the recipe card.`
        : cause === 'spoil' ? 'Write down anything thrown out, and why.' : '';
      out.push({
        id: 'count', title: `Spot-count ${names(counted)} before the next order`,
        say: 'Count just these, open and close, for one week. Check that specials are rung under the right buttons too.',
        tradeoff: 'It saves nothing by itself. It tells us which fix is right before anyone changes how they work.',
        effort: 'today', risk: { level: 'low', why: 'Counting changes nothing in the kitchen.' },
        act: teamNote(d, kc.length && bc.length ? 'The kitchen and bar leads' : bc.length ? 'The bar team' : 'The kitchen team', 'A short spot count this week', [
          `Our last count shows ${list(counted.map(over))} what recipes and sales explain.`,
          kc.length ? `Before the next order, please count ${names(kc)} on hand at open and at close for one week, and write the numbers on the sheet by the walk-in.` : '',
          bc.length ? `At the bar, please count open and full bottles of ${names(bc)} at close each night for one week, to the tenth of a bottle.` : '',
          'If a special uses any of these, note which button it was rung under.',
          also,
          'This is about the numbers, not about anyone. I will add the counts and we will see what they say.',
        ]),
        proves: 'The new count shows whether the gap is still there.', testable: true,
        chosen: pick(flagged[0], 'count'),
        ...(asOf ? { stale: true, asOf } : {}),
        ...(flagged[0].cat === 'Bar' ? { leadBar: true } : {}),
      });
    }

    if (kTop && (s.receive === 'no' || s.receive === 'sometimes')) {
      const lb = kTop.unit === 'lb';
      out.push({
        id: 'receive', title: lb ? `Weigh ${kName} and count cases at the door for two weeks` : `Count ${kName} at the door for two weeks`,
        say: `Check every ${kName} delivery against the invoice before signing, and note any short ${lb ? 'weight' : 'count'} on it.`,
        tradeoff: 'It takes a few minutes per delivery and drivers may wait. A short delivery you catch is a credit from the supplier.',
        stake: { value: weekOf(kTop), unit: 'a week', claim: 'est' }, effort: 'a few minutes', risk: { level: 'low', why: 'Checking deliveries changes nothing on the plate.' },
        act: teamNote(d, 'Whoever takes deliveries', `Checking ${kName} at the door`, [
          `Our count shows ${over(kTop)} what recipes and sales explain, and part of that can be short deliveries.`,
          `For the next two weeks, please ${lb ? 'weigh' : 'count'} every ${kName} delivery and count the cases against the invoice before signing. Write any short ${lb ? 'weight' : 'count'} on the invoice and tell me, so we get a credit.`,
          'Drivers may have to wait a few minutes. That is fine.',
        ]),
        proves: `Two weeks of checked deliveries show whether ${kName} comes in short, and the next count shows the gap shrink.`, testable: true,
        chosen: pick(kTop, 'receive'),
      });
    }

    if (kTop && s.cut === 'yes') {
      out.push({
        id: 'yield', title: `Run a yield test on ${kName}`,
        say: 'Weigh what comes in before and after cutting, once, and set the recipe card to what really comes off it.',
        tradeoff: 'It takes about an hour once. If the yield is worse than the card, the recipe cost goes up, which is the honest number.',
        stake: { value: weekOf(kTop), unit: 'a week', claim: 'est' }, effort: 'today', risk: { level: 'low', why: 'Weighing changes nothing on the plate.' },
        act: teamNote(d, 'The kitchen team', `A yield test on ${kName}`, [
          `Our count shows ${over(kTop)} what recipes and sales explain. Trim is the usual reason.`,
          `On the next delivery, please weigh the ${kName} before cutting, then weigh the usable portions and the trim separately. Write all three down.`,
          'If the trim is more than the recipe card allows, we fix the card or ask how it is cut. Nobody is in trouble.',
        ]),
        proves: `The yield test shows how much of the ${kName} gap is trim, and the next count shows the rest.`, testable: true,
        chosen: pick(kTop, 'yield'),
      });
    }

    if (kTop && (s.unrung === 'no' || s.unrung === 'sometimes')) {
      out.push({
        id: 'ring', title: 'Ring every staff meal and comp',
        say: 'Staff meals and comps go through the register at no charge, with a reason, so the count can explain them.',
        tradeoff: 'Staff may feel watched at first. Staff still eat; it only makes the numbers honest.',
        stake: { value: weekOf(kTop), unit: 'a week', claim: 'est' }, effort: 'a few minutes', risk: { level: 'low', why: 'Nothing changes for guests or staff meals.' },
        act: teamNote(d, 'The managers', 'Ringing staff meals and comps', [
          `Our count shows ${over(kTop)} what we sold, and food that leaves without being rung looks just like missing product.`,
          'Starting this week, please ring every staff meal and every comp at no charge, with a reason. Staff meals stay the same.',
        ]),
        proves: `Rung staff meals and comps show on the next count, and the ${kName} gap left over is the real one.`, testable: true,
        chosen: pick(kTop, 'ring'),
      });
    }

    if (kTop && !s.weighed) {
      out.push({
        id: 'portion', title: `Weigh ${kName} portions on the line`,
        say: 'Put a scale at the station and weigh every portion against the recipe for one week.',
        tradeoff: 'It slows the line a little at first, and cooks may push back. Check the recipe card is right before blaming anyone.',
        stake: { value: weekOf(kTop), unit: 'a week', claim: 'est' }, effort: 'today', risk: { level: 'low', why: 'Guests get the plate the recipe promises.' },
        act: teamNote(d, 'The kitchen team', `Weighing ${kName} portions`, [
          `Our count shows ${over(kTop)} what recipes and sales explain.`,
          'Starting this week there will be a scale at the station. Please weigh every portion against the recipe card, and tell me if the card looks wrong.',
          'We will count again at the end of the week to see if the gap closes.',
        ]),
        proves: `The next count shows ${kName} back inside its allowance.`, testable: true,
        chosen: pick(kTop, 'portion'),
      });
    }

    if (bar.length) {
      const wine = bar.filter(isWine);
      const spirits = bar.filter((r) => !isWine(r));
      const names = (rs) => list(rs.map((r) => low(label(r))));
      const measured = s.pour === 'jigger';
      const how = [spirits.length ? `a jigger for ${names(spirits)}` : '', wine.length ? `a pour line on the glass or a measured carafe for ${names(wine)}` : ''].filter(Boolean);
      const catchOf = wine.length && spirits.length ? 'Pour-line glasses cost a little, and regulars may notice. Make it the rule for everyone.'
        : wine.length ? 'Glasses with a pour line cost a little, and regulars may notice a smaller-looking pour.'
          : 'A measured pour can look less generous to regulars, and bartenders may feel watched. Make it the rule for everyone.';
      out.push({
        id: 'pour', title: measured ? `Check pours of ${names(bar)} against the recipe` : `Measure pours of ${names(bar)}`,
        say: measured ? 'They already measure, so check the jigger and glass sizes match the recipe, and count open bottles at close.' : `${upperFirst(how.join(', '))}, and a count of open bottles at close.`,
        tradeoff: `${pourTest ? 'A pour test is already running here, so this waits until it closes. ' : ''}${measured ? 'It takes a few minutes. If the sizes are right, the gap is elsewhere, like comps not rung.' : catchOf}`,
        stake: { value: u.barWeek, unit: 'a week', claim: 'est' }, effort: 'a few minutes',
        risk: pourTest ? { level: 'medium', why: BUSY.pour } : { level: 'low', why: 'Guests get the drink the recipe promises.' },
        act: teamNote(d, 'The bar team', 'Measured pours', [
          `Our count shows ${list(bar.map(over))} what we sold.`,
          measured ? 'Please check that our jiggers and wine glass lines match the recipe sizes, and count the open bottles at close.' : `Starting this week, please ${[spirits.length ? `use a jigger on every pour of ${names(spirits)}` : '', wine.length ? `pour ${names(wine)} to the line on the glass, or from a measured carafe` : ''].filter(Boolean).join(', and ')}. Count the open bottles at close too.`,
          'This is for everyone on the bar, and we will count again in a week to see if it closes.',
        ]),
        proves: 'The next bar count shows these back inside their allowance.', testable: true,
        chosen: pick(bar[0], 'pour'),
        ...(pourTest ? { busy: 'pour' } : {}),
      });
    }

    if (kTop) {
      const busyLine = prepTest ? `${BUSY.prep} Wait until it closes. ` : '';
      const sheet = s.prep === 'sheet';
      out.push({
        id: 'prep', title: sheet ? `Tie the ${kName} prep sheet to the night’s forecast` : s.prep === 'eye' ? `Prep ${kName} to the forecast, not by eye` : `Prep ${kName} to the night’s forecast`,
        say: sheet ? 'Each morning, set the numbers on the prep sheet from the covers forecast on Today, and write down what is left at close.' : 'Each morning, set the prep from the covers forecast on Today, and write down what is left at close.',
        tradeoff: `${busyLine}Someone has to read the forecast every morning, and a surprise busy night can run short. Keep a little back-up prepped.`,
        stake: { value: weekOf(kTop), unit: 'a week', claim: 'est' }, effort: 'this week',
        risk: prepTest ? { level: 'medium', why: BUSY.prep } : { level: 'medium', why: 'Prep set too tight runs out in the rush.' },
        act: teamNote(d, 'The kitchen team', `Prepping ${kName} to the forecast`, [
          `Our count shows ${over(kTop)} what we sold.`,
          sheet ? 'Starting this week, please set the numbers on the prep sheet each morning from the covers forecast on the Today screen, and write down what is left at close.' : 'Starting this week, please set the prep each morning from the covers forecast on the Today screen, and write down what is left at close.',
          'If we run short, tell me the time it ran out so we can adjust.',
        ]),
        proves: `The next count shows the ${kName} gap shrink, and the waste log shows less thrown out.`, testable: true,
        chosen: pick(kTop, 'prep'),
        ...(prepTest ? { busy: 'prep' } : {}),
      });
      out.push({
        id: 'pars', title: `Order less ${kName} at a time`,
        say: s.twice ? 'Lower the order par one step, so less waits in the walk-in between deliveries. Ask if the supplier can add a delivery day.' : 'Lower the order par one step, so less sits in the walk-in before it is used.',
        tradeoff: prepTest ? `${BUSY.prep.replace('changing prep', 'changing pars')} Cut too far and you run out.` : 'Cut too far and you run out on a busy night. Cut a little, then check.',
        stake: { value: weekOf(kTop), unit: 'a week', claim: 'est' }, effort: 'a few minutes',
        risk: prepTest ? { level: 'medium', why: BUSY.prep } : { level: 'medium', why: 'Running out costs sales and guests.' },
        act: teamNote(d, 'The kitchen team', `A smaller order par for ${kName}`, [
          `Our count shows ${over(kTop)} what we sold.`,
          'Please lower its order par one step on the next order, and tell me if we run short.',
        ]),
        proves: `The next count shows the ${kName} gap shrink without running out.`, testable: true,
        chosen: pick(kTop, 'pars'),
        ...(prepTest ? { busy: 'prep' } : {}),
      });
      if (cause === 'walk') {
        out.push({
          id: 'secure', title: `Lock the walk-in and count ${kName} every day`,
          say: 'Two people count it at close each day for two weeks, and the walk-in is locked after close.',
          tradeoff: 'It can feel like distrust. Make it the rule for every item and every shift, never about one person.',
          stake: { value: weekOf(kTop), unit: 'a week', claim: 'est' }, effort: 'this week', risk: { level: 'medium', why: 'Handled badly, it costs trust with the team.' },
          act: teamNote(d, 'The managers', `Closing counts on ${kName}`, [
            `Our count shows ${over(kTop)} what we sold, ${logged ? 'more than the waste log explains' : 'with no waste logged to explain it'}.`,
            'For the next two weeks, two of us count it at close each day, and the walk-in is locked after close. It is the same rule for everyone.',
          ]),
          proves: `Daily counts show where the ${kName} goes, and the next count shows the gap close.`, testable: true,
          chosen: pick(kTop, 'secure'),
        });
      }
    }

    if (!logged && (flagged.length || !u.rows?.length)) {
      if (s.waste === 'paper') {
        out.push({
          id: 'waste-in', title: 'Add last week’s waste sheet',
          say: 'Type in last week’s waste sheet and I can tell spoilage from mistakes.',
          tradeoff: 'It saves nothing by itself. It takes a few minutes, and the sheet you already keep starts to pay off.',
          effort: 'a few minutes', risk: { level: 'low', why: 'Typing it in changes nothing in the kitchen.' },
          act: { kind: 'go', page: 'inputs' }, proves: 'Once it is in, I can split the gap into spoilage, mistakes and over-prep.', testable: false,
          chosen: { kind: 'waste' },
        });
      } else {
        const some = s.waste === 'sometimes';
        out.push({
          id: 'waste-log', title: some ? 'Make the waste sheet an every-shift habit' : 'Start a waste sheet on the line',
          say: some ? 'Keep the sheet by the bin and check it at close, so every throw-out gets a line.' : 'A sheet by the bin: item, how much, and why. One week tells spoilage from mistakes.',
          tradeoff: 'It saves nothing by itself, and only works if people write every time. Keep it short.',
          effort: 'this week', risk: { level: 'low', why: 'Writing it down changes nothing on the plate.' },
          act: { kind: 'go', page: 'inputs' }, proves: 'A week of entries shows how much of the gap is waste.', testable: false,
          chosen: { kind: 'waste' },
        });
      }
    }

    if (implied) out.forEach((o) => { o.cause = implied; });
    const rec = inventory.recommend(out, slots);
    // Spoilage puts prep and ordering ahead of portions and pours.
    const ORDER = cause === 'spoil'
      ? ['first-count', 'add-counts', 'waste-in', 'count', 'receive', 'prep', 'pars', 'waste-log', 'yield', 'ring', 'portion', 'pour', 'secure']
      : ['first-count', 'add-counts', 'waste-in', 'count', 'receive', 'yield', 'ring', 'portion', 'pour', 'secure', 'prep', 'waste-log', 'pars'];
    const ordered = [...out].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
    const keep = new Set([rec?.id, ...ordered.map((o) => o.id)].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).slice(0, 5));
    return ordered.filter((o) => keep.has(o.id));
  },

  recommend(options, slots = {}) {
    const has = (id) => options.find((o) => o.id === id);
    const s = read(slots);
    const cause = s.cause || options.find((o) => o.cause)?.cause || null;
    const count = has('count');
    const asOf = count?.stale ? count.asOf : null;
    const prepBusy = has('prep')?.busy === 'prep' || has('pars')?.busy === 'prep';
    const pourBusy = has('pour')?.busy === 'pour';
    if (has('first-count')) return { id: 'first-count', why: 'Without a count there is nothing to compare. One count on your top items starts it.' };
    if (has('add-counts')) return { id: 'add-counts', why: `You count every week, but the last count I have is ${asOf ? `from ${asOf}` : 'old'}. Add those counts and I will use them.` };
    // First the checks: they find out without changing how anyone works.
    if (cause === 'walk') {
      if (has('ring')) return { id: 'ring', why: 'Food that leaves without being rung looks just like food that walked out. Ringing it comes before any lock.' };
      if (s.receive === 'no' && has('receive')) return { id: 'receive', why: 'Nobody checks it at the door, so a short delivery looks like missing product. Check that before anyone is suspected.' };
      if (has('secure')) return { id: 'secure', why: 'Counting often and locking up stops it without pointing at anyone.' };
    }
    if (cause === 'portion' && has('yield')) return { id: 'yield', why: 'You cut it yourselves, and trim is the most common reason fish and meat run over. A yield test settles it in one delivery.' };
    if (s.receive === 'no' && has('receive')) return { id: 'receive', why: 'Nobody checks it at the door, so a short delivery looks like product used. Two weeks of checking tells us fast.' };
    if (has('waste-in') && (!cause || cause === 'unsure' || cause === 'spoil')) return { id: 'waste-in', why: 'You already write waste down. Type in last week’s sheet and I can tell spoilage from mistakes.' };
    // An old count: find out if the gap is still there before anyone changes how they work.
    if (asOf && count) {
      const then = cause === 'portion' ? (count.leadBar ? (pourBusy ? 'The pour test running now is measuring pours already.' : 'If it is, measured pours are next.') : s.weighed ? 'If it is, we look past portions next.' : 'If it is, the scale is next.')
        : cause === 'spoil' ? (prepBusy ? 'A prep test is running, so prep changes wait until it closes anyway.' : 'If it is, prep and ordering are next.')
          : s.pour === 'free' ? 'If it is, measured pours are next.' : '';
      return { id: 'count', why: `Your last count is from ${asOf}. A fresh count on these few items tells us if the gap is still there.${then ? ` ${then}` : ''}` };
    }
    if (cause === 'portion' && has('portion')) return { id: 'portion', why: 'You think portions run big. A scale settles it in a week, and the next count proves it.' };
    if (cause === 'portion' && s.weighed && count) return { id: 'count', why: 'Portions are weighed already, so the gap is somewhere else. A recount on a few items shows where.' };
    if (cause === 'portion' && count?.leadBar && has('pour') && !pourBusy) return { id: 'pour', why: 'You think pours run big. A measured pour is the cheapest fix there is.' };
    if (s.pour === 'free' && has('pour') && !pourBusy) return { id: 'pour', why: 'A free pour runs over without anyone meaning to. Measuring fixes it.' };
    if (cause === 'spoil') {
      if (prepBusy) {
        const hold = has('waste-log') || count;
        if (hold) return { id: hold.id, why: 'A prep test is running, so we count and log waste until it closes, then change prep.' };
      }
      if (s.twice && has('pars')) return { id: 'pars', why: 'Deliveries come twice a week, so food waits longer. A smaller order each time means less goes bad.' };
      if (s.prep !== 'sheet' && has('prep')) return { id: 'prep', why: 'Food goes bad when more is prepped than sold. Prepping to the forecast stops it at the source.' };
      if (has('pars')) return { id: 'pars', why: 'You prep from a sheet, so the extra is sitting in the walk-in. A smaller order fixes that.' };
      if (has('prep')) return { id: 'prep', why: 'Your prep sheet is the lever. Tie its numbers to the forecast.' };
    }
    if (s.prep === 'eye' && has('prep') && !prepBusy) return { id: 'prep', why: 'Prep by eye is the most common cause of over-prep. A forecast takes the guessing out.' };
    if (s.cadence === 'week' && has('portion')) return { id: 'portion', why: 'You count every week, so the gap is real. Portions are the most common cause, so check them first.' };
    if (count) return { id: 'count', why: 'Count first, then decide. A recount on a few items tells us which fix is right.' };
    if (has('waste-log')) return { id: 'waste-log', why: 'Writing waste down is the first step to knowing where food goes.' };
    return options[0] ? { id: options[0].id, why: 'It is the quickest of these to do.' } : null;
  },

  followUp(d, ctx = {}, slots = {}, chosen = null) {
    if (chosen?.kind === 'first-count') {
      const u = usage(d);
      if (!u.rows?.length) return { say: 'No count yet. Add it in Data inputs and I will set it against your recipes.', act: { kind: 'go', page: 'inputs' }, check: { status: 'waiting', proves: 'count' } };
      return u.flagged.length
        ? { say: `Your count is in, and ${plural(u.flagged.length, 'item')} ${u.flagged.length === 1 ? 'runs' : 'run'} over what recipes explain.`, stake: { value: u.week, unit: 'a week', claim: 'est' }, check: { status: 'worked', proves: 'count' }, reopen: true }
        : { say: 'Your count is in, and everything is inside its allowance. Nothing to fix.', check: { status: 'worked', proves: 'count' } };
    }
    if (chosen?.kind === 'waste') {
      const reasons = wasteByReason(d);
      if (!reasons.length) return { say: 'No waste entries yet. Add the sheet in Data inputs once a week of it is written.', act: { kind: 'go', page: 'inputs' }, check: { status: 'waiting', proves: 'waste' } };
      return { say: `The waste sheet is in. Most of it is ${reasons[0].reason}.`, ...(usage(d).wasteWeek > 0 ? { stake: { value: usage(d).wasteWeek, unit: 'a week', claim: 'obs' } } : {}), check: { status: 'worked', proves: 'waste' }, reopen: true };
    }
    if (!chosen?.item) return { say: 'Nothing to check yet. Pick a choice and I will watch the next count for it.', check: { status: 'unknown', proves: 'count' } };
    const row = rowFor(d, chosen.item);
    const name = row ? label(row) : chosen.item;
    if (!row) return { say: `I can't see ${low(name)} on your count any more. Add the latest count and I will check.`, act: { kind: 'go', page: 'inputs' }, check: { status: 'unknown', proves: 'count', item: chosen.item } };
    const was = Number(chosen.pct);
    const same = Number.isFinite(was) && Math.abs(row.pct - was) < 0.00005 && Math.abs(row.actual - Number(chosen.used)) < 0.01;
    if (same) {
      return {
        say: `No new count yet. ${name} still shows ${pct(row.pct)} over on the last one.`,
        detail: 'Count it at the end of the week and add it in Data inputs. The count is the only proof.',
        act: { kind: 'go', page: 'inputs' },
        check: { status: 'waiting', proves: 'count', item: row.item, before: was, now: row.pct },
      };
    }
    if (chosen.kind === 'count') {
      return row.flag
        ? { say: `The new count is in. ${name} still shows ${pct(row.pct)} over, so the gap is real.`, detail: 'Now we pick the fix.', check: { status: 'worked', proves: 'count', item: row.item, before: was, now: row.pct }, reopen: true }
        : { say: `The new count shows ${low(name)} inside its allowance. The gap was counting error, so nothing to fix.`, check: { status: 'worked', proves: 'count', item: row.item, before: was, now: row.pct } };
    }
    if (row.pct < was && !row.flag) {
      const back = (Number(chosen.dollars) - row.dollars) / WEEKS;
      return {
        say: `It worked. ${name} is back inside its allowance on the new count.`,
        detail: 'The count is the proof. Keep the new habit, and count again next month to see it hold.',
        ...(back > 0 ? { stake: { value: back, unit: 'a week', claim: 'est' } } : {}),
        check: { status: 'worked', proves: 'count', item: row.item, before: was, now: row.pct },
      };
    }
    if (row.pct < was) {
      return { say: `Better, but not there yet. ${name} now shows ${pct(row.pct)} over.`, detail: 'Give it another week before changing anything else.', act: { kind: 'go', page: 'inventory' }, check: { status: 'waiting', proves: 'count', item: row.item, before: was, now: row.pct } };
    }
    return { say: `It went the wrong way. ${name} now shows ${pct(row.pct)} over.`, detail: 'Recount before changing anything else, then we try the next fix.', act: { kind: 'go', page: 'inputs' }, check: { status: 'worse', proves: 'count', item: row.item, before: was, now: row.pct } };
  },
};

export default inventory;
