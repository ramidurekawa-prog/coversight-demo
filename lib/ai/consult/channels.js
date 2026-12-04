/**
 * The sales channels consultant: dine-in, takeout and the delivery apps, and
 * what each keeps of every dollar after food, fees, packaging and refunds.
 * Written to lib/ai/consult/contract.js the way purchasing.js is. Pure.
 *
 * It reads the room's own channel week first (channelStats in
 * lib/data/model.js through channelsView in lib/data/page/channels.js, the
 * packaging model in lib/data/packaging.js, the channels line check and the
 * plan's delivery candidate), so every figure is the one the Sales channels
 * page, Lever Check and Today already show. It asks only what the records
 * cannot say (whether app prices are already above the dining room, whether
 * guests can order from the restaurant directly, who packs the bags, which
 * plan the room is on with each app), then lays out the choices in the order
 * an experienced operator tries them: price the app menu to cover its cut,
 * win orders back to a direct link, stop refunds at the packing shelf, trim
 * what goes in the bag, ask the app about a smaller plan, and pause an app
 * only at the rush, never when the kitchen is quiet.
 *
 * It hears the person the way a channels consultant would: an objection to
 * app prices ("our regulars will go elsewhere") is answered once (the dining
 * room stays the same), a late answer to an earlier question fills that
 * question (the slots are re-read by readSlots), "should I drop Uber Eats?"
 * gets that app's own record, and an app that warned the room about cards in
 * its bags takes the bag card off the table for good (a lasting note).
 *
 * Channels is a price-setting lever: nothing here reads or pools what other
 * restaurants charge (lib/ai/record.js PRIVATE_LEVERS), and no app's plan or
 * commission rate is ever typed in: the room's own statement is the source.
 * Proof is the next week's sales by channel (and packaging invoices); there
 * is no test reader for channels, so a result is the person's own records,
 * never "verified".
 */
import { money } from '../../data/model.js';
import { MARKUP, channelsView, keptOf } from '../../data/page/channels.js';
import { lineCheck } from '../playbook.js';

const $ = (n) => money(Math.round(n));
const $c = (n) => money(n, { cents: true });
const low = (s) => String(s || '').toLowerCase();
const r2 = (n) => Math.round(n * 100) / 100;
const pctOf = (x) => `${Math.round(x * 1000) / 10}%`;
const plural = (r) => `${low(r.name)}s`;
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const WORDS = [/\bbag cards?\b/, /\b(drop|get rid of|quit|turn off|ditch|cancel|stop using) (door ?dash|uber ?eats|grub ?hub|uber|the apps?|delivery)\b/, /\bdeliver(y|ies|ing)\b/, /\bdoor ?dash\b/, /\buber ?eats\b/, /\bgrub ?hub\b/, /\btake ?-?out\b/, /\bto-?go\b/, /\bpick ?-?up orders?\b/, /\bchannels?\b/, /\bcommissions?\b/, /\bapp (fees?|cut|orders?|prices?|menu)\b/, /\bthe apps\b/, /\bdelivery apps?\b/, /\bthird[- ]party\b/, /\bpackaging\b/, /\b(to-?go )?(boxes|bags|containers)\b/, /\bonline ordering\b/, /\border(ing)? (link|direct(ly)?)\b/, /\bmark ?-?ups?\b/, /\bdine-?in\b/, /\bnapkins?\b/, /\bcutlery\b/];

/* ------------------------------------------------------------------ how a reply is heard */

/** A shrug, said any way. */
const UNSURE = /\b(not sure|don'?t know|dunno|no idea|maybe|unsure|check|idk|i dunno|never (looked|checked)|not really|dont think so|no clue)\b/;
/** Pushback on app prices that is really about the dining room: "our regulars will go elsewhere if we charge more". */
const OBJECTION = /\b(won'?t work|will not work|regulars|lose (guests|customers|regulars)|go (to )?(somewhere|elsewhere|another place|the place|down the street)|down the street|charge more|too expensive|price (us|them) out)\b/;
/** Plainly wanting app prices left alone. */
const KEEP_PLAIN = /\b(keep (it|them|prices)( the same)?|rather (not|keep)|don'?t want to|leave (it|them))\b/;
/** An app warned the room about cards in its bags: never suggest one again. */
const FLAGGED = /\b(flagged|got (a )?warn(ed|ing)|warned us|against (their|the|its) (rules|terms|policy)|not allowed|banned (us|it)|got in trouble)\b/;
/** The room says an app's terms allow a card in its bags. */
const TERMS_OK = /\b((bag )?cards?|inserts?|flyers?)\b.*\b(allowed|are fine|is fine|are ok(ay)?|is ok(ay)?)\b|\bterms allow\b/;
/** Asking whether to drop an app ("should I drop Uber Eats?", "is DoorDash worth it?"). */
const DROP = /\b(drop(ping)?|get rid of|quit|turn (it )?off|ditch|cancel|stop using|worth it|worth keeping|keep using)\b/;

/**
 * The quick answers to each question, with the words that mean them. Shared by
 * questions() and readSlots(), so a late answer to an earlier question (said
 * while another was open) is heard where it belongs.
 */
const ANSWERS = {
  markup: [
    { id: 'same', label: 'No, the same', words: [/^(no|nope|nah)\b/, /\bsame\b/, /\bnot (higher|marked up)\b/] },
    { id: 'higher', label: 'Yes, already higher', words: [/^(yes|yeah|yep|yup)\b/, /\b(higher|already|marked up|mark ?up)\b/] },
    { id: 'keep', label: 'Same, and I want to keep it', words: [KEEP_PLAIN, OBJECTION] },
    { id: 'unsure', label: 'Not sure', words: [UNSURE] },
  ],
  direct: [
    { id: 'yes', label: 'Yes, we have a link', words: [/^(yes|yeah|yep|yup|we do|sure)\b/, /\b(our (own )?(site|website|link)|have (one|a link)|toast online|online ordering|order (online|on our site))\b/] },
    { id: 'no', label: 'No, only the apps', words: [/^(no|nope|nah)\b/, /\b(only (do |use )?(the )?apps|phone only|just the apps)\b/] },
    { id: 'unsure', label: 'Not sure', words: [UNSURE, /\b(kinda|sort of|call ?in|by phone|phone orders?)\b/] },
  ],
  packer: [
    { id: 'one', label: 'One set person', words: [/\b(one (set )?person|same person|a packer|expo|dedicated|we have someone)\b/] },
    { id: 'anyone', label: 'Whoever is free', words: [/\b(whoever|anyone|anybody|everyone|depends|free|servers?|host(ess)?|bartenders?|no ?one|nobody)\b/] },
    { id: 'cooks', label: 'The cooks', words: [/\b(cooks?|the (guys|cooks) on the line|line cooks?|the line|kitchen)\b/] },
  ],
  plan: [
    { id: 'top', label: 'The biggest one', words: [/\b(biggest|top|premier|premium|highest|most)\b/] },
    { id: 'lower', label: 'A smaller one', words: [/\b(smaller|basic|lowest|cheap(er|est)?|lite|small)\b/] },
    { id: 'unsure', label: 'Not sure', words: [UNSURE, /^(no|nope|nah)\b/] },
  ],
};

/** The answer whose words cover the most of `text`, or null. `loose` leaves out the words that only lead a reply ("yes", "no"). */
function hear(text, qid, loose = false) {
  const t = low(text);
  let best = null;
  for (const a of ANSWERS[qid] || []) {
    let len = 0;
    for (const w of a.words) {
      if (loose && w.source.startsWith('^')) continue;
      const m = t.match(w);
      if (m) len += m[0].length;
    }
    if (len && (!best || len > best.len)) best = { id: a.id, len };
  }
  return best?.id || null;
}

/** A free reply that answers another of the questions ("we have Toast online ordering", said about who packs): that question and its answer. */
function heardElsewhere(text, qid) {
  for (const other of Object.keys(ANSWERS)) {
    if (other === qid) continue;
    const id = hear(text, other, true);
    if (id && id !== 'unsure') return { q: other, id };
  }
  return null;
}

const isAnswer = (qid, v) => (ANSWERS[qid] || []).some((a) => a.id === v);

/**
 * The slots as heard: a free reply that matches its own question's words is
 * that answer; one that answers another question fills that one instead
 * (over "not sure" or a reply that said nothing), and its own question is
 * left open. A reply that answers nothing is read as not knowing.
 */
export function readSlots(slots = {}) {
  const out = { ...slots };
  const free = [];
  for (const qid of Object.keys(ANSWERS)) {
    const v = slots[qid];
    if (v == null || isAnswer(qid, v)) continue;
    const own = hear(v, qid);
    if (own) { out[qid] = own; continue; }
    delete out[qid];
    free.push([qid, v]);
  }
  for (const [qid, v] of free) {
    const x = heardElsewhere(v, qid);
    if (x && (out[x.q] == null || out[x.q] === 'unsure')) out[x.q] = x.id;
  }
  return out;
}

/** Every word the room has said in this conversation and its notebook, to look for a warning from an app. */
function said(slots = {}, ctx = {}) {
  return [
    ...Object.values(slots || {}),
    ...(ctx.notes || []).map((n) => n?.text),
    ...(ctx.facts || []).filter((f) => /^told:/.test(f?.id || '')).map((f) => f.text),
  ].filter((x) => typeof x === 'string').map(low);
}

/* ------------------------------------------------------------------ the records */

/**
 * Everything the consultant reads, from the model's own figures (one week: the
 * channels input is that week's sales). Null when the room has no channel week.
 */
function read(d) {
  if (!d?.chan?.channels?.length) return null;
  const v = channelsView(d);
  const apps = (d.chan.delivery || []).filter((c) => !c.none && c.sales > 0);
  const known = apps.filter((c) => c.per100 != null);
  const priced = apps.length > 0 && known.length === apps.length && !!v.dine && !!v.del;
  const worst = priced ? [...known].sort((a, b) => a.per100 - b.per100)[0] : null;
  const take = v.groups.find((g) => g.k === 'take') || null;
  const appFees = priced ? known.reduce((s, c) => s + c.fees, 0) : null;
  const cand = (d.candidates || []).find((c) => c.id === 'delivery' && Number.isFinite(c.value)) || null;
  const use = d.pack?.use?.flagged?.length ? d.pack.use : null;
  const checks = lineCheck('channels', d)?.checks || [];
  const check = (id) => checks.find((c) => c.id === `channels:${id}`) || null;
  return {
    v, apps, priced, worst, take, appFees, cand, use, check,
    refunds: d.chan.deliveryRefunds || 0,
    moreDirect: priced && take?.left != null && v.del?.left != null && take.left > v.del.left ? take.left - v.del.left : null,
    standard: d.pack?.priced?.standard || 0,
    foodKnown: d.week?.foodRate != null,
  };
}

/** The first word of an app's name, as people say it ("uber", "doordash"). */
const appRe = (c) => new RegExp(`\\b${low(c.name).split(/\s+/)[0].replace(/[^a-z0-9]/g, '')}`);
const leftWeek = (c) => (c.sales * c.per100) / 100;
/** The delivery menu's range in owner words: a low end below zero is said as what it could lose. */
const rangeSay = (cand) => (cand.lo < 0
  ? `If many guests stop ordering it could lose about ${$(Math.abs(cand.lo))} a week. If they keep ordering it could be worth up to ${$(cand.hi)}.`
  : `Anywhere from ${$(cand.lo)} to ${$(cand.hi)} a week, depending on how many guests keep ordering.`);

/** The app a message asks about dropping ("should I drop Uber Eats?"), when its costs are known, or null. */
function dropAsked(x, heard) {
  const q = low(heard);
  if (!x?.priced || !q || !DROP.test(q)) return null;
  return x.apps.find((c) => c.per100 != null && appRe(c).test(q.replace(/\s+/g, ''))) || x.apps.find((c) => c.per100 != null && appRe(c).test(q)) || null;
}

/**
 * Where app prices stand, as the person told it: 'same', 'higher', 'keep'
 * (they want them left alone), 'objection' (a worry about the dining room,
 * answered once), 'mixed' (different on each app: `same` names the apps still
 * priced like the dining room, `higher` the others) or 'unknown'.
 */
function markupState(x, slots = {}) {
  const s = readSlots(slots);
  const text = low(slots['markup:text'] || (isAnswer('markup', slots.markup) ? '' : slots.markup) || '');
  if (x?.apps?.length > 1 && text) {
    const by = {};
    for (const part of text.split(/[,;]|\bbut\b|\band\b|\bwhile\b|\bwhereas\b/)) {
      const app = x.apps.find((c) => appRe(c).test(part.replace(/\s+/g, '')) || appRe(c).test(part));
      if (!app) continue;
      const st = /\b(same|not (higher|marked up)|match(es)?|equal)\b/.test(part) ? 'same' : /\b(higher|more|marked up|mark ?up|already)\b/.test(part) ? 'higher' : ['same', 'higher'].includes(s.markup) ? s.markup : null;
      if (st) by[app.name] = st;
    }
    const same = Object.keys(by).filter((k) => by[k] === 'same');
    const higher = Object.keys(by).filter((k) => by[k] === 'higher');
    if (same.length && higher.length) return { state: 'mixed', same, higher };
  }
  // "That won't work, the app flagged our bag card" is about the bag card, not app prices.
  if (s.markup === 'keep' && FLAGGED.test(text) && !KEEP_PLAIN.test(text)) return { state: 'unknown' };
  if (s.markup === 'keep') return { state: text && OBJECTION.test(text) && !KEEP_PLAIN.test(text) ? 'objection' : 'keep' };
  if (['same', 'higher'].includes(s.markup)) return { state: s.markup };
  return { state: 'unknown' };
}

const roomName = (d) => d?.profile?.name || 'our restaurant';
const signer = (d) => d?.profile?.gm || 'The manager';

/* ------------------------------------------------------------------ drafts (the person sends them) */

/** A short card for every app bag, pointing guests to the restaurant's own ordering link. No discount: the room sets its own. */
export function bagCardDraft(d) {
  const room = roomName(d);
  return {
    to: `the team at ${room}`,
    subject: 'A card in every delivery bag',
    body: `Hi team,\n\nFrom this week, every app order goes out with a small card in the bag:\n\n"Thanks for ordering from ${room}! Next time, order pickup straight from us at [your ordering link]. It helps a local restaurant."\n\nKeep it friendly and short. No discount code on the card unless I set one.\n\nThanks,\n${signer(d)}`,
  };
}

/** Asking the POS company about online ordering for pickup. `check` asks first whether the room already has it. */
export function directDraft(d, check = false) {
  const room = roomName(d);
  return {
    to: 'your POS company',
    subject: `Online ordering for pickup at ${room}`,
    body: `Hi,\n\n${check ? `Do we already have online ordering for pickup turned on for ${room}? If not, we would like to.` : `We would like guests to order pickup from ${room} directly, on our own website or a link.`}\n\nCould you tell us:\n- what it costs a month, and per order\n- how quickly it can go live\n- whether it can show our own menu and prices\n\nThanks,\n${signer(d)}, ${room}`,
  };
}

/** The packing checklist that stops most app refunds, and the weekly refund review. */
export function packingDraft(d, slots = {}) {
  const room = roomName(d);
  const who = slots.packer === 'one' ? 'Whoever packs' : 'From today, one person per shift packs every to-go order. They';
  return {
    to: `the team at ${room}`,
    subject: 'Checking every to-go bag before it leaves',
    body: `Hi team,\n\nMissing and wrong items are what the apps refund us for. ${who} check each bag against the ticket before it goes:\n\n- every item on the ticket, and every sauce and side\n- drinks and anything the guest asked for in the notes\n- sealed, with the ticket on the outside\n- a quick photo of big orders before sealing\n\nOnce a week a manager looks at refunds in each app's merchant site and disputes any the ticket or photo shows we got right.\n\nThanks,\n${signer(d)}`,
  };
}

/** Napkins and cutlery only when the guest asks. */
export function onRequestDraft(d, names) {
  const room = roomName(d);
  return {
    to: `the team at ${room}`,
    subject: `${names.charAt(0).toUpperCase()}${names.slice(1)} only on request`,
    body: `Hi team,\n\nWe hand out more ${names} than our orders need. From today:\n\n- ask "Need cutlery and napkins?" on phone and counter orders\n- turn on the setting in each delivery app that lets guests ask for cutlery\n- pack every bag to the spec, nothing extra by habit\n\nThanks,\n${signer(d)}`,
  };
}

/** Asking an app what plan the room is on and what the smaller plans change. The room's own rate only. */
export function planDraft(d, app) {
  const room = roomName(d);
  return {
    to: `${app.name} merchant support`,
    subject: `Our plan and commission at ${room}`,
    body: `Hi,\n\nOur statements for ${room} show ${pctOf(app.fee)} of each sale going to ${app.name}.\n\nCould you tell us:\n- which plan we are on\n- what a smaller plan would take, and what changes: how many guests see us, and our delivery area\n- whether any promotions we run are charged on top\n\nThanks,\n${signer(d)}, ${room}`,
  };
}

/** Putting the room's own ordering link where its own guests already look. Nothing goes in the apps' bags. */
export function linkDraft(d) {
  const room = roomName(d);
  return {
    to: `the team at ${room}`,
    subject: 'Our ordering link, everywhere our guests look',
    body: `Hi team,\n\nWe want regulars to order pickup straight from us. From this week our ordering link goes:\n\n- on every receipt, printed and emailed\n- on our own pickup bags and menus\n- on our Google listing and our website, at the top\n\nNothing goes in the delivery apps' bags: each app has rules about that.\n\nThanks,\n${signer(d)}`,
  };
}

/** Pausing the weakest app only when tickets back up. */
export function pauseDraft(d, app) {
  const room = roomName(d);
  return {
    to: `the team at ${room}`,
    subject: `Pausing ${app.name} at the rush`,
    body: `Hi team,\n\nWhen tickets back up at the rush, pause ${app.name} on its tablet until the kitchen catches up. It keeps the least of every dollar of any way we sell.\n\nNever pause it when the kitchen is quiet: those orders still leave us money.\n\nWrite down each pause, the time and how long, so we can see what it did.\n\nThanks,\n${signer(d)}`,
  };
}

/* ------------------------------------------------------------------ the consultant */

export const channels = {
  area: 'channels',
  page: 'channels',
  topics: ['delivery'],
  name: 'delivery and takeout',

  matches(message) {
    const q = low(message);
    const hits = WORDS.filter((w) => w.test(q)).length;
    return Math.min(1, hits * 0.5 + (/\b(sav(e|ing)|worth it|profit|make money)\b/.test(q) && hits ? 0.25 : 0));
  },

  facts(d, ctx = {}) {
    const x = read(d);
    if (!x) return [];
    const out = [];
    const add = (id, label, text, claim, say) => out.push({ id: `chan:${id}`, topic: 'delivery', label, go: 'channels', text, claim, ...(say ? { say } : {}) });
    add('sales', 'Sales by channel', `Last week: ${d.chan.channels.filter((c) => c.sales > 0).map((c) => `${c.name} ${$(c.sales)} from about ${Math.round(c.orders)} orders`).join('; ')}. Delivery apps were ${pctOf(d.chan.deliveryShare || 0)} of sales.`, 'obs');
    x.apps.forEach((c, i) => {
      const t = c.per100 != null
        ? `${c.name} takes ${pctOf(c.fee)} of each sale, ${$(c.fees)} last week, and refunded ${$(c.refunds)}. It keeps you ${keptOf(c)} of every $1, or ${$c(c.per.left)} an order: about ${$(leftWeek(c))} a week before staff pay, which dropping it would give up unless guests switch to pickup. Each point off its cut is about ${$(c.sales / 100)} a week.`
        : `${c.name} sold ${$(c.sales)} last week and refunded ${$(c.refunds)}. What it takes and what it leaves you are not known yet.`;
      add(`app:${i}`, 'Delivery apps', t, c.per100 != null ? 'mod' : 'obs');
    });
    if (x.priced) {
      add('kept', 'What each way of selling keeps', `Of every $1 after food, fees, packaging and refunds: ${x.v.groups.map((g) => `${low(g.name)} ${/s$/.test(g.name) ? 'keep' : 'keeps'} ${keptOf(g)}`).join(', ')}. An order leaves you: ${x.v.groups.map((g) => `${low(g.name)} ${$c(g.left)}`).join(', ')}.${x.moreDirect != null ? ` A pickup order leaves ${$c(x.moreDirect)} more than an app order.` : ''} These are before staff pay.`, 'mod',
        `Delivery keeps ${keptOf(x.v.del)} of every $1. Dine-in keeps ${keptOf(x.v.dine)}.`);
      add('fees', 'App fees', `The delivery apps took ${$(x.appFees)} in fees last week. ${x.worst.name} keeps you the least: ${keptOf(x.worst)} of every $1.`, 'obs');
    }
    if (x.refunds > 0) add('refunds', 'App refunds', `The apps refunded ${$(x.refunds)} last week: ${x.apps.filter((c) => c.refunds > 0).map((c) => `${c.name} ${$(c.refunds)}, ${pctOf(c.refunds / c.sales)} of its sales`).join('; ')}.`, 'obs');
    if (x.cand && x.priced) add('markup', 'Delivery menu', `A delivery menu priced ${Math.round(MARKUP * 100)}% above dine-in, on the apps only (dining room prices stay the same): about ${$(x.cand.value)} a week if orders hold. ${rangeSay(x.cand)} Estimated; only a test can say.`, 'est');
    // "Should I drop DoorDash?": that app's own record, said the way it is asked, so an answer mid-conversation finds it.
    const drop = dropAsked(x, ctx.heard);
    if (drop) add('drop', `Dropping ${drop.name}`, `Should you drop ${drop.name}? ${drop.name} keeps you ${keptOf(drop)} of every $1 and leaves about ${$(leftWeek(drop))} a week before staff pay. Dropping ${drop.name} gives up those orders unless guests switch to pickup, so drop it only if that is less than the extra kitchen and packing work it takes. Pausing it only at the rush, or asking about a smaller plan, comes first.`, 'mod',
      `${drop.name} keeps you ${keptOf(drop)} of every $1, before staff pay. Dropping it gives up those orders unless guests switch to pickup.`);
    if (x.use) add('pack-use', 'Packaging', `About ${$(x.use.week)} a week of ${list(x.use.flagged.map(plural))} goes out beyond what orders need, estimated.`, 'est');
    return out;
  },

  diagnose(d, ctx = {}) {
    const x = read(d);
    if (!x) return { findings: [], lead: null, clear: true, needs: ['Sales by channel for one week: sales, orders, refunds and each app’s commission'] };
    if (!x.apps.length) return { findings: [], lead: null, clear: true, needs: [] };
    const findings = [];
    const needs = [];
    if (!x.priced) {
      const need = x.foodKnown ? 'Each app’s commission, from its statement' : 'Each app’s commission, from its statement, and your recipe costs';
      needs.push(need);
      findings.push({ id: 'costs', title: 'What each app costs you is not known', say: 'I can see your app sales, but not what each app charges you. Add that and I can show what every order leaves you.', cites: ['inputs'], needs: need });
    } else if (x.v.gap > 0) {
      findings.push({
        id: 'gap', title: 'Delivery keeps much less of every dollar',
        say: `Delivery keeps ${keptOf(x.v.del)} of every $1, and dine-in keeps ${keptOf(x.v.dine)}. The apps took about ${$(x.appFees)} in fees last week.`,
        detail: `${x.worst.name} keeps you the least: ${keptOf(x.worst)} of every $1.${x.moreDirect != null ? ` A pickup order leaves ${$c(x.moreDirect)} more than an app order.` : ''} These are before staff pay. The fees are the price of those orders, not money you can simply save.`,
        cites: ['channels'],
      });
    } else {
      findings.push({ id: 'even', title: 'Delivery keeps as much as dine-in', say: `Delivery keeps ${keptOf(x.v.del)} of every $1, as much as dine-in. The apps are pulling their weight.`, cites: ['channels'] });
    }
    if (x.cand && x.priced && x.v.gap > 0) findings.push({ id: 'markup', title: 'A delivery menu could cover the app’s cut', say: `A delivery menu priced to cover the app’s cut could be worth about ${$(x.cand.value)} a week. Only a test can say.`, detail: `${rangeSay(x.cand)} Dining room prices stay the same.`, stake: { value: x.cand.value, unit: 'a week', claim: 'est' }, cites: ['channels'] });
    if (x.refunds > 0) findings.push({ id: 'refunds', title: 'The apps refunded orders', say: `The apps refunded ${$(x.refunds)} last week. Missing and wrong items are the usual cause.`, stake: { value: x.refunds, unit: 'a week', claim: 'obs' }, cites: ['channels'] });
    if (x.use) findings.push({ id: 'pack-use', title: 'More in the bag than orders need', say: `About ${$(x.use.week)} a week of ${list(x.use.flagged.map(plural))} goes out beyond what orders need.`, stake: { value: x.use.week, unit: 'a week', claim: 'est' }, cites: ['channels'] });
    if (x.standard > 0 && x.check('packaging')?.status === 'needs') {
      const need = 'Your packaging invoice lines: box, bag and cup prices, with the count per case';
      needs.push(need);
      findings.push({ id: 'pack-price', title: 'Some packaging prices are typical ones', say: 'Some of your packaging prices are typical ones, not yours. Add your box and bag invoice lines to make them exact.', cites: ['channels'], needs: need });
    }
    needs.push('Orders by hour for each app, to see when they help and when they crowd the kitchen');
    // "Should I drop Uber Eats?": that app's own record, answered first.
    const drop = dropAsked(x, ctx.heard);
    if (drop) findings.unshift({
      id: 'drop', title: `What dropping ${drop.name} gives up`,
      say: `${drop.name} keeps you ${keptOf(drop)} of every $1, before staff pay. Dropping it gives up those orders unless guests switch to pickup.`,
      detail: `It leaves you about ${$(leftWeek(drop))} a week before staff pay. Drop it only if that is less than the extra kitchen and packing work it takes. Try pausing it only at the rush, or asking about a smaller plan, first.`,
      cites: ['channels'],
    });
    // What each app costs leads when it is unknown: nothing else can be sized without it. Then the app asked about, then the gap.
    // App fees are the price of those orders, never a saving: the gap carries the largest thing the room can act on as its stake.
    const ranked = findings.filter((f) => f.stake).sort((a, b) => b.stake.value - a.stake.value);
    const gap = findings.find((f) => f.id === 'gap');
    if (gap && ranked[0]) gap.stake = { ...ranked[0].stake };
    const lead = findings.find((f) => f.id === 'costs') || findings.find((f) => f.id === 'drop') || gap || ranked[0] || findings[0] || null;
    return { findings: lead ? [lead, ...findings.filter((f) => f !== lead)] : [], lead, clear: x.priced && !ranked.length, needs };
  },

  questions(d, ctx = {}, slots = {}) {
    const x = read(d);
    if (!x?.apps.length) return [];
    const app = x.worst?.name || 'each app';
    const NOTES = {
      markup: (a) => (a === 'same' ? 'Our app prices are the same as the dining room' : a === 'higher' ? 'Our app prices are already higher than the dining room' : a === 'keep' ? 'We want app prices to stay the same as the dining room' : null),
      direct: (a, text) => (a === 'yes' ? `Guests can order pickup from us directly${text && /\b(at|on|through|via)\b/i.test(text) ? `: ${text.replace(/^(yes|yeah|yep|yup|sure)[,. ]*/i, '')}` : ''}` : a === 'no' ? 'We have no direct ordering link' : null),
      packer: (a) => (a === 'one' ? 'One set person packs our to-go orders' : a === 'anyone' ? 'Whoever is free packs our to-go orders' : a === 'cooks' ? 'The cooks pack our to-go orders' : null),
      plan: (a) => (a === 'top' ? `We are on the biggest plan with ${app}` : a === 'lower' ? `We are on a smaller plan with ${app}` : null),
    };
    const objected = (qid, a, t) => qid === 'markup' && a === 'keep' && !!t && OBJECTION.test(t) && !KEEP_PLAIN.test(t);
    // The objection to app prices, answered once: the dining room is never touched.
    const easy = `Your dining room prices stay the same. Only app guests see the change${x.moreDirect != null ? `, and some of them switch to pickup, which leaves you ${$c(x.moreDirect)} more an order` : ''}.`;
    // App prices that differ by app ("higher on DoorDash, same on Uber"): never noted as all one way.
    const mixed = (qid, a, text) => { if (qid !== 'markup' || !text) return null; const ms = markupState(x, { markup: a, 'markup:text': text }); return ms.state === 'mixed' ? ms : null; };
    const hearing = (qid) => ({
      answers: ANSWERS[qid],
      free: true, lasting: true,
      // What goes to the notebook: an app's warning about bag cards wherever it is said, a late answer under its own question, never a worry read as a wish.
      note: (a, text = '') => {
        const t = low(text);
        if (t && FLAGGED.test(t)) return 'A delivery app warned us about cards in its bags';
        if (objected(qid, a, t) || mixed(qid, a, text)) return null;
        if (!a && t) { const o = heardElsewhere(text, qid); return o ? NOTES[o.q](o.id, '') : null; }
        return NOTES[qid](a, text);
      },
      ack: (a, text = '') => {
        const t = low(text);
        if (t && FLAGGED.test(t)) return 'Got it. Then I will not suggest cards in the app bags.';
        if (objected(qid, a, t)) return easy;
        const mx = mixed(qid, a, text);
        if (mx) return `Got it: higher on ${list(mx.higher)}, the same on ${list(mx.same)}.`;
        if (!a && t) {
          const o = heardElsewhere(text, qid);
          const n = o ? NOTES[o.q](o.id, '') : null;
          if (n) return `Good to know: ${n.charAt(0).toLowerCase()}${n.slice(1)}.`;
        }
        return null;
      },
    });
    const all = [
      {
        id: 'markup', ask: 'Are your prices on the apps higher than in your dining room?',
        why: 'If they are the same, the guest who picks delivery is not paying for it. If they are already higher, we look elsewhere first.',
        ...hearing('markup'), skipIf: !x.priced,
      },
      {
        id: 'direct', ask: 'Can guests order pickup from you directly, on your own website or a link?',
        why: 'An order that comes to you directly skips the app’s cut. If you have a link, we send guests to it. If not, setting one up comes first.',
        ...hearing('direct'),
      },
      {
        id: 'packer', ask: 'Who packs the to-go orders at the rush?',
        why: 'Missing items are what the apps refund. One person with a checklist stops most of it.',
        ...hearing('packer'), skipIf: !(x.refunds > 0),
      },
      {
        id: 'plan', ask: `Do you know which plan you are on with ${app}?`,
        why: 'The apps sell plans. A smaller one takes a smaller cut but shows you to fewer guests. Your statement says which.',
        ...hearing('plan'), skipIf: !x.worst,
      },
    ];
    return all.filter((q) => !q.skipIf);
  },

  options(d, ctx = {}, slots0 = {}) {
    const x = read(d);
    if (!x?.apps.length) return [];
    const slots = readSlots(slots0);
    const m = markupState(x, slots0);
    const words = said(slots0, ctx);
    const flaggedUs = words.some((w) => FLAGGED.test(w));
    const termsOk = !flaggedUs && words.some((w) => TERMS_OK.test(w));
    const out = [];
    const flagged = x.use ? list(x.use.flagged.map(plural)) : '';
    if (!x.priced) out.push({
      id: 'fees', title: 'Add what each app charges you',
      say: 'Type in each app’s cut from its last statement, with the week’s sales.',
      tradeoff: 'It is data entry, not a saving. But nothing else here can be sized without it.',
      effort: 'a few minutes', risk: { level: 'low', why: 'It changes nothing for guests.' },
      act: { kind: 'go', page: 'inputs' }, proves: 'Once it is in, I can show what every order leaves you.', testable: false,
      chosen: { kind: 'fees', item: 'What each app charges' },
    });
    const markupOn = x.priced && x.cand && x.v.gap > 0;
    // Not known whether app prices are already above the dining room: look first. Many rooms raised them when they joined an app.
    if (markupOn && m.state === 'unknown') out.push({
      id: 'check-prices', title: 'Check your app prices against the dining room',
      say: 'Open each app’s menu and compare three dishes with your dining room menu.',
      tradeoff: 'It is a few minutes of looking, not a saving yet. But a second price rise on top of an old one loses guests.',
      effort: 'a few minutes', risk: { level: 'low', why: 'You only look. Nothing changes for guests.' },
      act: { kind: 'go', page: 'channels' }, proves: 'Then tell me what you found, and I will say if a delivery menu is worth testing.', testable: false,
      chosen: { kind: 'check-prices', item: 'App menu prices' },
    });
    if (markupOn && ['same', 'unknown', 'objection'].includes(m.state)) out.push({
      id: 'markup', title: 'Test a delivery menu priced to cover the app’s cut',
      say: 'Charge a little more on the apps than in the dining room, so the guest who picks delivery pays for it. Dining room prices stay the same.',
      tradeoff: 'Some app guests order less or pick another place. That is why it starts as a test, not a sure thing.',
      stake: { value: x.cand.value, unit: 'a week', claim: 'est' }, effort: 'today', risk: { level: 'medium', why: 'Orders can drop if the prices jump too far. A small step and a test keep it safe.' },
      act: { kind: 'go', page: 'finding', goId: 'delivery' }, proves: 'What a delivery order leaves you, in your weekly sales by channel. Only a test shows orders held.', testable: true,
      chosen: { kind: 'markup', item: 'What it left', price: r2(x.v.del.left), unit: 'delivery order' },
    });
    // Higher on one app, the same on another: only the one still priced like the dining room.
    if (markupOn && m.state === 'mixed') out.push({
      id: 'markup-app', title: `Price the ${m.same[0]} menu like your ${m.higher[0]} one`,
      say: `${list(m.same)} still ${m.same.length > 1 ? 'charge' : 'charges'} what your dining room does. Raise ${m.same.length > 1 ? 'them' : 'it'} to match ${m.higher[0]}.`,
      tradeoff: 'Some guests on that app order less or switch apps. Start small and watch its orders.',
      effort: 'today', risk: { level: 'medium', why: 'Orders on that app can drop if its prices jump too far.' },
      act: { kind: 'go', page: 'channels' }, proves: 'What a delivery order leaves you, in your weekly sales by channel.', testable: true,
      chosen: { kind: 'markup', item: 'What it left', price: r2(x.v.del.left), unit: 'delivery order', vendor: m.same[0] },
    });
    const directStake = x.moreDirect != null ? { stake: { value: x.moreDirect, unit: 'for every order that moves', claim: 'mod' } } : {};
    const takeChosen = { kind: 'direct', item: 'Takeout sales', price: Math.round(x.take?.sales || 0), unit: 'week' };
    if (slots.direct === 'yes') {
      // The safe way first: the link where the room's own guests already look. Nothing goes in an app's bag.
      out.push({
        id: 'direct', title: 'Put your ordering link where your guests already look',
        say: 'Put your ordering link on your receipts, your own pickup bags, your Google listing and your website.',
        tradeoff: 'It reaches guests who already know you, so regulars move over slowly, not overnight.',
        ...directStake, effort: 'today', risk: { level: 'low', why: 'Nothing changes on the apps or for guests who stay on them.' },
        act: { kind: 'email', ...linkDraft(d) }, proves: 'More takeout sales and fewer app orders in your weekly sales by channel.', testable: true,
        chosen: takeChosen,
      });
      // A card in the apps' own bags only once the room says its terms allow it, and never after an app warned it.
      if (termsOk) out.push({
        id: 'bag-card', title: 'Add a card to app bags, as your terms allow',
        say: 'A friendly card in every app bag asks guests to order pickup from you next time.',
        tradeoff: 'Some guests only ever use the apps, and a hard sell can still get you warned.',
        ...directStake, effort: 'today', risk: { level: 'medium', why: 'Each app has rules about cards that send guests elsewhere. Check your merchant terms first.' },
        act: { kind: 'email', ...bagCardDraft(d) }, proves: 'More takeout sales and fewer app orders in your weekly sales by channel.', testable: true,
        chosen: takeChosen,
      });
    } else out.push({
      id: 'direct-setup', title: slots.direct === 'no' ? 'Set up your own link for pickup orders' : 'Find out if guests can order from you directly',
      say: 'Ask your POS company about online ordering for pickup, so regulars can skip the app.',
      tradeoff: 'It has its own monthly or per-order fee, and it only pays off if you tell guests about it.',
      ...directStake, effort: 'a few weeks', risk: { level: 'low', why: 'The apps keep running while you set it up.' },
      act: { kind: 'email', ...directDraft(d, slots.direct !== 'no') }, proves: 'More takeout sales and fewer app orders in your weekly sales by channel.', testable: true,
      chosen: takeChosen,
    });
    if (x.refunds > 0) out.push({
      id: 'refunds', title: 'Check every bag before it leaves',
      say: `${slots.packer === 'one' ? 'Give your packer' : 'Make one person the packer, with'} a short checklist, and dispute refunds the ticket shows were wrong.`,
      tradeoff: 'It adds a moment to every bag at the rush. Some refunds will still be fair ones.',
      effort: 'today', risk: { level: 'low', why: 'It only changes how bags are packed.' },
      act: { kind: 'email', ...packingDraft(d, slots) }, proves: 'Next week’s app refunds, in your weekly sales by channel.', testable: true,
      chosen: { kind: 'refunds', item: 'App refunds', price: Math.round(x.refunds), unit: 'week' },
    });
    if (x.use) out.push({
      id: 'packaging', title: 'Hand out napkins and cutlery only on request',
      say: `Ask "Need cutlery?" and turn on the setting in each app, so ${flagged} go only to guests who want them.`,
      tradeoff: 'A few guests will forget to ask and be annoyed. Most eating at home do not need them.',
      stake: { value: x.use.week, unit: 'a week', claim: 'est' }, effort: 'a few minutes', risk: { level: 'low', why: 'You can go back the same day.' },
      act: { kind: 'email', ...onRequestDraft(d, flagged) }, proves: 'Your next packaging invoices show fewer of them bought.', testable: true,
      chosen: { kind: 'packaging', item: 'Packaging beyond what orders need', price: Math.round(x.use.week), unit: 'week' },
    });
    // Each point off the cut is computed from the app's own sales: modeled, since no new rate is known.
    if (x.worst && slots.plan !== 'lower') out.push({
      id: 'plan', title: `Ask ${x.worst.name} about a smaller plan`,
      say: `${x.worst.name} keeps you the least of any way you sell. Ask what a smaller plan would take and what it changes.`,
      tradeoff: 'A smaller plan takes a smaller cut, but shows you to fewer guests and can shrink your delivery area.',
      stake: { value: x.worst.sales / 100, unit: 'a week for each point off its cut', claim: 'mod' }, effort: 'a few minutes', risk: { level: 'medium', why: 'Orders can fall on a smaller plan. Watch them for a few weeks.' },
      act: { kind: 'email', ...planDraft(d, x.worst) }, proves: 'The new rate on the app’s statement, entered with your weekly sales.', testable: true,
      chosen: { kind: 'plan', item: `${x.worst.name}'s cut`, vendor: x.worst.name, price: Math.round(x.worst.fees), unit: 'week', rate: x.worst.fee },
    });
    if (x.worst && x.v.gap > 0) out.push({
      id: 'pause', title: `Pause ${x.worst.name} only when the kitchen is slammed`,
      say: 'When tickets back up, pause the app that keeps the least until the kitchen catches up.',
      tradeoff: 'Pausing can push you down the app’s list. Never pause when it is quiet: those orders still leave you money.',
      effort: 'a few minutes', risk: { level: 'medium', why: 'Paused hours lose those orders for good.' },
      act: { kind: 'email', ...pauseDraft(d, x.worst) }, proves: 'Your data has no app orders by hour, so I cannot measure this one. Keep a note of each pause.', testable: false,
      chosen: { kind: 'pause', item: `${x.worst.name} sales`, vendor: x.worst.name, price: Math.round(x.worst.sales), unit: 'week' },
    });
    // Asked about dropping an app: the two ways to keep its money without dropping it stay on the table.
    const keepOn = dropAsked(x, ctx.heard) ? new Set(['plan', 'pause']) : new Set();
    const kept = out.filter((o) => keepOn.has(o.id));
    const room5 = new Set([...out.filter((o) => !keepOn.has(o.id)).slice(0, 5 - kept.length), ...kept]);
    return out.filter((o) => room5.has(o)).slice(0, 5);
  },

  recommend(options, slots0 = {}, d = null, ctx = {}) {
    const has = (id) => options.some((o) => o.id === id);
    const slots = readSlots(slots0);
    const x = d ? read(d) : null;
    const m = markupState(x, slots0);
    if (has('fees')) return { id: 'fees', why: 'Nothing else can be sized until I know what each app takes.' };
    // "Should I drop it?": keep its money and fix the worst hours first.
    if (x && dropAsked(x, ctx?.heard)) {
      if (has('pause')) return { id: 'pause', why: 'Dropping an app gives up every order it brings. Pausing it only at the rush keeps the quiet-hour orders, which still leave you money.' };
      if (has('plan')) return { id: 'plan', why: 'Dropping an app gives up every order it brings. A smaller plan keeps the orders and costs less.' };
    }
    if (has('check-prices')) {
      const worth = options.find((o) => o.id === 'markup')?.stake;
      return { id: 'check-prices', why: worth ? `Look before you raise anything. If they match, a delivery menu could be worth about ${money(Math.round(worth.value))} a week.` : 'Look before you raise anything. Many places raised app prices when they joined.' };
    }
    if (has('markup') && m.state === 'same') return { id: 'markup', why: 'Your app prices match the dining room, so the guest who picks delivery is not paying for it. A test keeps it safe.' };
    if (has('markup-app')) return { id: 'markup-app', why: 'One app is still priced like your dining room, so its guests are not paying for delivery.' };
    if (has('direct') && slots.direct === 'yes') return { id: 'direct', why: 'You already have your own link. Every order it wins skips the app’s cut.' };
    if (has('refunds') && ['anyone', 'cooks'].includes(slots.packer)) return { id: 'refunds', why: 'Nobody owns the bags at the rush, and missing items are what the apps refund. A checklist fixes most of it.' };
    if (has('plan') && slots.plan === 'top') return { id: 'plan', why: 'You are on the biggest plan. Asking what a smaller one changes costs nothing.' };
    if (has('packaging')) return { id: 'packaging', why: 'It takes a few minutes, guests barely notice, and the invoices will show it.' };
    if (has('refunds')) return { id: 'refunds', why: 'It only changes how bags are packed, and next week’s refunds show if it worked.' };
    return options[0] ? { id: options[0].id, why: 'It is the quickest of these to do.' } : null;
  },

  followUp(d, ctx = {}, slots = {}, chosen = null) {
    const x = read(d);
    const enter = { kind: 'go', page: 'inputs' };
    const waiting = (say) => ({ say, detail: 'Enter this week’s sales by channel and I will check again.', act: enter });
    if (!chosen?.kind) return { say: 'Nothing to check yet. Pick a choice and I will watch your sales by channel for it.', check: { status: 'unknown', proves: 'channels' } };
    if (!x) return { say: 'I can’t see your sales by channel any more. Add this week’s and I will check.', act: enter, check: { status: 'unknown', proves: 'channels' } };
    const was = Number(chosen.price);
    const moved = (now) => (!Number.isFinite(was) || !Number.isFinite(now) ? 0 : now > was + 0.004 ? 1 : now < was - 0.004 ? -1 : 0);
    switch (chosen.kind) {
      case 'fees':
        return x.priced
          ? { say: 'Thanks. Now I can see what every order leaves you.', check: { status: 'worked', proves: 'channels' }, reopen: true }
          : { ...waiting('Not yet. I still can’t see what each app charges you.'), check: { status: 'waiting', proves: 'channels' } };
      case 'markup': {
        const now = x.v.del?.left;
        const m = moved(now);
        if (m > 0) return { say: `It is working. A delivery order now leaves you ${$c(now)}, up from ${$c(was)}.`, detail: 'That is from your weekly sales by channel. Watch the number of app orders too: a test is the only way to show they held.', stake: { value: (now - was) * (x.v.del.orders || 0), unit: 'a week', claim: 'mod' }, check: { status: 'worked', proves: 'channels', before: was, now } };
        if (m < 0) return { say: `It went the wrong way. A delivery order now leaves you ${$c(now)}, down from ${$c(was)}.`, detail: 'Look at the app menu prices and this week’s refunds before going further.', act: { kind: 'go', page: 'channels' }, check: { status: 'worse', proves: 'channels', before: was, now } };
        return { ...waiting(`No change yet. A delivery order still leaves you ${$c(now)}.`), check: { status: 'waiting', proves: 'channels', before: was, now } };
      }
      case 'direct': {
        const now = Math.round(x.take?.sales || 0);
        const m = moved(now);
        if (m > 0) return { say: `Good sign. Takeout is ${$(now)} a week now, up from ${$(was)}.`, detail: 'Check that app orders went down too: that is what shows guests moved to you.', check: { status: 'worked', proves: 'channels', before: was, now } };
        if (m < 0) return { say: `Takeout went down. It is ${$(now)} a week now, from ${$(was)}.`, detail: 'Make sure the link is on the card and works on a phone.', check: { status: 'worse', proves: 'channels', before: was, now } };
        return { ...waiting(`No change yet. Takeout is still ${$(now)} a week.`), check: { status: 'waiting', proves: 'channels', before: was, now } };
      }
      case 'refunds': {
        const now = Math.round(x.refunds);
        const m = moved(now);
        if (m < 0) return { say: `It worked. App refunds are ${$(now)} a week now, down from ${$(was)}.`, stake: { value: was - now, unit: 'a week', claim: 'obs' }, check: { status: 'worked', proves: 'channels', before: was, now } };
        if (m > 0) return { say: `Refunds went up. They are ${$(now)} a week now, up from ${$(was)}.`, detail: 'Look at which items the apps refunded, and whether the checklist is being used at the rush.', act: { kind: 'email', ...packingDraft(d, slots) }, check: { status: 'worse', proves: 'channels', before: was, now } };
        return { ...waiting(`No change yet. App refunds are still ${$(now)} a week.`), check: { status: 'waiting', proves: 'channels', before: was, now } };
      }
      case 'packaging': {
        const now = Math.round(x.use?.week || 0);
        const m = moved(now);
        if (m < 0) return { say: now ? `It is working. About ${$(now)} a week goes out beyond what orders need, down from ${$(was)}.` : `It worked. Packaging is in line with what orders need, down from ${$(was)} a week.`, stake: { value: was - now, unit: 'a week', claim: 'est' }, check: { status: 'worked', proves: 'packaging invoices', before: was, now } };
        if (m > 0) return { say: `It went the wrong way. About ${$(now)} a week goes out beyond what orders need.`, act: { kind: 'go', page: 'channels' }, check: { status: 'worse', proves: 'packaging invoices', before: was, now } };
        return { say: 'No change yet. Add your next packaging invoice and I will check.', detail: 'Napkins and cutlery show up when you next buy them.', act: { kind: 'go', page: 'channels' }, check: { status: 'waiting', proves: 'packaging invoices', before: was, now } };
      }
      case 'plan': {
        const app = x.apps.find((c) => c.name === chosen.vendor);
        const rate = Number(chosen.rate);
        if (!app) return { say: `I can't see ${chosen.vendor} in your sales by channel any more.`, act: enter, check: { status: 'unknown', proves: 'statement' } };
        if (Number.isFinite(rate) && app.fee != null && app.fee < rate - 0.0001) {
          const saved = (rate - app.fee) * app.sales;
          return { say: `It worked. ${app.name} now takes ${pctOf(app.fee)} of each sale, about ${$(saved)} a week less.`, detail: 'Watch its orders for a few weeks: a smaller plan can show you to fewer guests.', stake: { value: saved, unit: 'a week', claim: 'obs' }, check: { status: 'worked', proves: 'statement', before: rate, now: app.fee } };
        }
        return { ...waiting(`No change yet. ${app.name} still takes ${pctOf(app.fee ?? 0)} of each sale.`), detail: 'When its statement shows a new rate, enter it with the week’s sales.', check: { status: 'waiting', proves: 'statement' } };
      }
      case 'check-prices':
        return { say: 'Once you have looked, tap "See the other choices". If app prices match your dining room, the delivery menu is the one to try.', detail: 'Compare three dishes on each app with your dining room menu.', act: { kind: 'go', page: 'channels' }, check: { status: 'unknown', proves: 'app menus' } };
      case 'pause':
      default:
        return { say: 'I can’t measure this one from your data. How did the rush go with the pauses?', detail: 'Your data has no app orders by hour. Your notes on each pause are the record.', check: { status: 'unknown', proves: 'notes' } };
    }
  },
};

export default channels;
