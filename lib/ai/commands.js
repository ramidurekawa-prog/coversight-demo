// Telling Coversight what you want it to look like, or where to go, in your own words (Ramidu, 2026-12-21: "everything
// to be able to be molded, talked to"). Typed or spoken to Sous, read here before a question is answered. Pure, and
// needs no AI.
//
// What a person can ask for:
//   - shape Home or Today: add, hide, move, resize, "only show…", "lead with…", start over, undo;
//   - rearrange any other page: move or hide its parts (lib/data/page/parts.js);
//   - open a page, switch location, or switch between light and dark;
//   - enter figures, which only ever opens Say it with the words in it, for the person to check and save.
//
// It never changes a figure, sends, approves or saves data: those stay with the person. A question is never read as an
// instruction ("how do we hide less food cost?"), and a request that is only half understood says which half.

import { CV_NAV, CV_PAGES, CV_TABS, canOpen } from '../pages.js';
import { can } from '../auth/roles.js';
import { numbersIn, readSpoken } from '../data/speak.js';
import { DEFAULT_LAYOUT, HOME_WIDGETS, LINK_PAGES, MAX_LINKS, addWidget, hideWidget, toggleLink } from '../data/page/home-layout.js';
import { PAGE_PARTS, arrange, canArrange, partTitle, partsOn } from '../data/page/parts.js';

const clean = (s) => ` ${String(s || '').toLowerCase().replace(/[’]/g, "'").replace(/[^a-z0-9$'&\s,-]/g, ' ').replace(/labour/g, 'labor').replace(/\s+/g, ' ').trim()} `;

/* ------------------------------------------------------------------ the words for each thing */
/** What people call each Home widget. The longest phrase wins, so "food cost" is not read as "food". */
const HOME_WORDS = {
  problems: ['problems coversight is fixing', 'money problems', 'problems'],
  profit: ['profit'],
  saved: ['coversight saved you', 'proven savings', 'savings', 'saved'],
  check: ['everything in check', 'in check', 'lever check', 'levers'],
  possible: ['you could still add', 'could still add', 'biggest fixes'],
  ahead: ['the week ahead', 'week ahead', 'forecast'],
  tests: ['being tested', 'tests running', 'tests'],
  sales: ['sales'],
  food: ['food cost', 'food costs', 'food'],
  staff: ['staff pay', 'labor cost', 'labor costs', 'staff cost', 'payroll', 'labor', 'staff'],
  dollar: ['where each $1 went', 'where each dollar went', 'where my money goes', 'where the money went', 'each dollar'],
};
const TODAY_WORDS = {
  now: ['kept so far today', 'kept so far'],
  tonight: ['tonight'],
  sales: ['sales'],
  labor: ['staff pay', 'labor cost', 'labor costs', 'labor'],
  covers: ['covers', 'guests'],
  margin: ['left after food & labor', 'left after food and labor', 'what is left', "what's left", 'margin', 'profit'],
  food: ['food cost', 'food costs', 'food'],
};
/** What people call a page, beside its title and tab names. */
const PAGE_WORDS = {
  today: ['the day'], week: ['this week', 'the week'], inputs: ['data', 'data entry', 'add data'], sources: ['connections'], labour: ['schedule', 'staffing'],
  staff: ['my team', 'employees'], throughput: ['tables', 'seating'], channels: ['delivery', 'takeout'], menu: ['menu', 'prices'], purchasing: ['suppliers', 'vendors', 'invoices'],
  inventory: ['inventory', 'stock', 'food used'], kitchen: ['kitchen'], controls: ['comps', 'voids'], summary: ['levers'], proof: ['savings'], windows: ['tests'],
  accountant: ['books', 'the books', 'month end'], team: ['settings', 'team'], fences: ['limits', 'alerts'], system: ['autonomy'], trends: ['trends'], meeting: ['meeting'], how: ['how you work'],
};
let pageNames = null;
/** Every name each page answers to, longest first. */
function namesOfPages() {
  if (pageNames) return pageNames;
  const out = new Map();
  const put = (name, id) => { const n = clean(name).trim(); if (n && !out.has(n)) out.set(n, id); };
  for (const id of CV_NAV.flatMap((g) => g.items)) { put(CV_PAGES[id].title, id); if (CV_PAGES[id].navTitle) put(CV_PAGES[id].navTitle, id); }
  for (const tabs of Object.values(CV_TABS)) for (const [id, label] of tabs) put(label, id);
  for (const [id, p] of Object.entries(CV_PAGES)) if (!p.hidden) put(p.title, id);
  for (const [id, words] of Object.entries(PAGE_WORDS)) words.forEach((w) => put(w, id));
  pageNames = [...out].sort((a, b) => b[0].length - a[0].length);
  return pageNames;
}

/** The things named in a stretch of words, in the order said. Each word is used once. */
function named(text, words) {
  const all = Object.entries(words).flatMap(([id, ws]) => ws.map((w) => [clean(w).trim(), id])).sort((a, b) => b[0].length - a[0].length);
  let rest = clean(text).replace(/,/g, ' , ');
  const hits = [];
  for (const [w, id] of all) {
    for (let at = rest.indexOf(` ${w} `); at >= 0; at = rest.indexOf(` ${w} `)) {
      hits.push([at, id]);
      rest = `${rest.slice(0, at + 1)}${'_'.repeat(w.length)}${rest.slice(at + 1 + w.length)}`;
    }
  }
  return [...new Set(hits.sort((a, b) => a[0] - b[0]).map((h) => h[1]))];
}
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/* ------------------------------------------------------------------ is it an instruction at all */
const POLITE = /^ (?:(?:hey|hi|ok|okay|so|and|then|now|please|just|sous|coversight|can you|could you|would you|will you|can we|can i|could we|let's|lets|i want you to|i want to|i'd like to|i would like to|i need to|i'd like you to|go ahead and),? )+/;
const QUESTION = /^ (?:how|what|what's|why|when|who|who's|where|which|is|are|am|do|does|did|should|was|were|has|have|will|would)\b/;

/* ------------------------------------------------------------------ shaping a page */
const VERBS = [
  ['reset', /\b(?:start over|reset|(?:back to|restore)(?: the)? (?:normal|defaults?|starting layout)|default layout)\b/],
  ['only', /\b(?:only (?:show|keep|want|see)|(?:show|keep|see|want)(?: me)? (?:only|just)|nothing but)\b/],
  ['hide', /\b(?:hide|remove|take (?:off|away|out)|get rid of|don't (?:show|want|need)|do not (?:show|want|need)|stop showing)\b|\btake\b.*\b(?:off|away)\b/],
  ['big', /\b(?:bigger|wider|larger|big|wide)\b/],
  ['small', /\b(?:smaller|narrower|small)\b/],
  ['before', /\b(?:put|move|bring)\b.*\b(?:before|above|ahead of|in front of)\b/],
  ['after', /\b(?:put|move|bring)\b.*\b(?:after|below|under|behind|next to|beside)\b/],
  ['last', /\b(?:put|move|send)\b.*\b(?:last|bottom|end|down)\b/],
  ['first', /\b(?:put|move|bring)\b.*\b(?:first|top|start|front|up)\b|\b(?:lead with|start with|focus on|i(?: mostly| really| only)? care(?: most| more| mostly)? about)\b/],
  ['add', /\b(?:add|show|include|bring back|pin|put)\b/],
];
/** Phrases that are names, not verbs: "you could still add", "the week ahead". */
const NAMES_WITH_VERBS = /(?:you )?could still add|week ahead of/g;
const SPLIT = /,? and then |,? then |,? and also |(?:, ?(?:and )?|;? and )(?=(?:hide|remove|add|show|put|move|bring|make|take|get rid|don't show|lead with|keep only|only show|start over|reset)\b)/;
const SPOT = / (?:widget|widgets|card|cards|tile|tiles|box|layout|home page|homepage|home screen|my home|quick links?|shortcuts?) | (?:on|from|to|off|of) home /;
const ON_TODAY = / (?:on|from|off) (?:my |the )?today | (?:my |the )?today (?:page|screen|layout) /;

const verbOf = (part) => VERBS.find(([, re]) => re.test(part.replace(NAMES_WITH_VERBS, ' ')))?.[0] || null;

/** One surface's list of ids, changed by one instruction. Returns [next ids, what was done] or null. */
function reorder(ids, verb, hits, part, words) {
  const rest = ids.filter((x) => !hits.includes(x));
  if (verb === 'only') return hits;
  if (verb === 'hide') return rest;
  if (verb === 'first') return [...hits, ...rest];
  if (verb === 'last') return [...rest, ...hits];
  if (verb === 'before' || verb === 'after') {
    const cue = part.search(verb === 'before' ? /\b(?:before|above|ahead of|in front of)\b/ : /\b(?:after|below|under|behind|next to|beside)\b/);
    const what = named(part.slice(0, cue), words), by = named(part.slice(cue), words).find((x) => !what.includes(x));
    if (!what.length || !by || !ids.includes(by)) return null;
    const others = ids.filter((x) => !what.includes(x));
    const at = others.indexOf(by) + (verb === 'after' ? 1 : 0);
    return [...others.slice(0, at), ...what, ...others.slice(at)];
  }
  return [...ids, ...hits.filter((x) => !ids.includes(x))];
}
const DID = { only: (n) => `only ${n} showing`, hide: (n, be) => `${n} ${be} hidden`, first: (n, be) => `${n} ${be} first`, last: (n, be) => `${n} ${be} last`, before: (n) => `${n} has moved`, after: (n) => `${n} has moved`, add: (n, be) => `${n} ${be} on the page`, big: (n, be) => `${n} ${be} bigger`, small: (n, be) => `${n} ${be} smaller` };
const sentence = (xs) => { const t = list(xs); return `${t.charAt(0).toUpperCase()}${t.slice(1)}.`; };

/** Page links named in a stretch of words. */
function pagesIn(text) {
  const words = {};
  for (const [name, id] of namesOfPages()) if (LINK_PAGES.some((p) => p.id === id)) (words[id] ||= []).push(name);
  return named(text, words);
}

/**
 * @param {string[]} parts the request, one instruction each
 * @param {'home'|'today'} surface
 */
function shape(parts, surface, { home, today, role }) {
  const words = surface === 'home' ? HOME_WORDS : TODAY_WORDS;
  const title = (id) => (surface === 'home' ? HOME_WIDGETS[id].title : today.names[id]);
  let h = home, t = today?.layout, verb = null;
  const did = [], missed = [];
  for (const part of parts) {
    verb = verbOf(part) || verb;
    if (!verb) { missed.push(part.trim()); continue; }
    if (verb === 'reset') { h = DEFAULT_LAYOUT; if (today) t = today.start; did.push('back to the starting layout'); continue; }
    if (surface === 'home' && / (?:quick )?(?:links?|shortcuts?) /.test(part)) {
      const pages = pagesIn(part.replace(/ (?:on|from|to|off) (?:my )?home /, ' ')).filter((id) => canOpen(role, id));
      const off = verb === 'hide';
      const change = pages.filter((id) => h.links.includes(id) === off);
      if (!pages.length || !['add', 'hide'].includes(verb)) { missed.push(part.trim()); continue; }
      const before = h.links;
      for (const id of change) h = toggleLink(h, id);
      const done = change.filter((id) => before.includes(id) !== h.links.includes(id));
      if (done.length) did.push(`${list(done.map((id) => CV_PAGES[id].title))} link${done.length === 1 ? '' : 's'} ${off ? 'removed' : 'added'}`);
      else did.push(!change.length ? `${list(pages.map((id) => CV_PAGES[id].title))} ${off ? 'wasn’t a quick link' : 'is already a quick link'}` : `quick links are full at ${MAX_LINKS}, so take one off first`);
      continue;
    }
    const hits = named(part, words);
    if (!hits.length) { missed.push(part.trim()); continue; }
    const names = list(hits.map(title));
    if (surface === 'home') {
      if (verb === 'big' || verb === 'small') {
        const size = verb === 'big' ? 'wide' : 'small';
        for (const id of hits) h = addWidget(h, id);
        h = { ...h, items: h.items.map((x) => (hits.includes(x.id) ? { ...x, size } : x)) };
      } else if (verb === 'hide') h = hits.reduce(hideWidget, h);
      else {
        const next = reorder(h.items.map((x) => x.id), verb, hits, part, words);
        if (!next) { missed.push(part.trim()); continue; }
        h = { ...h, items: next.map((id) => h.items.find((x) => x.id === id) || { id, size: HOME_WIDGETS[id].size }) };
      }
    } else {
      if (verb === 'big' || verb === 'small') { missed.push(part.trim()); continue; }
      const next = reorder(t.metrics, verb, hits, part, words);
      if (!next) { missed.push(part.trim()); continue; }
      if (!next.length) { did.push('Today keeps at least one number, so that one stays'); continue; }
      if (next.length > today.max) {
        // A number asked for in a place of its own pushes out the last one; one simply added to a full row does not.
        if (verb === 'add') { did.push(`Today is full at ${today.max} numbers, so hide one first`); continue; }
        t = { ...t, metrics: next.slice(0, today.max) };
      } else t = { ...t, metrics: next };
    }
    did.push(DID[verb](verb === 'before' || verb === 'after' ? title(hits[0]) : names, hits.length === 1 ? 'is' : 'are'));
  }
  if (!did.length) return null;
  const before = surface === 'home' ? home : today.layout, next = surface === 'home' ? h : t;
  const changed = JSON.stringify(before) !== JSON.stringify(next);
  const say = [
    changed ? `Done. ${sentence(did)}` : did.some((x) => /^(Today|quick links)/.test(x)) ? sentence(did) : `${surface === 'home' ? 'Home' : 'Today'} is already set up that way.`,
    missed.length ? `I didn’t catch “${missed.join(', ')}”.` : '',
  ].filter(Boolean).join(' ');
  return { kind: 'shape', surface, next: changed ? next : null, say };
}

/* ------------------------------------------------------------------ rearranging any other page */
/** Words that may sit beside a part's name. Anything else ("add Jess to tonight") means it was about the business. */
const SMALL_WORDS = new Set('the a an my our this that these those it them me i i\'d and or to on of off from at in for with up back please again here now just only all everything page screen section sections part parts card cards bit chart list want need like see show hide remove take away out get rid don\'t do not stop showing put move bring send add include pin keep first last top bottom start end front down lead focus care most mostly really about before after above below under behind next beside ahead nothing but shown visible right very'.split(' '));
const partWords = (page) => Object.fromEntries(PAGE_PARTS[page].map((p) => [p.id, [p.title, ...(p.words || [])]]));
/** The words with the parts' names taken out, so "big numbers" or "next 4 weeks" is never read as a verb or a figure. */
function withoutNames(part, words) {
  let rest = clean(part).replace(/,/g, ' , ');
  for (const w of Object.values(words).flat().map((x) => clean(x).replace(/,/g, ' ').trim()).sort((a, b) => b.length - a.length)) rest = rest.replaceAll(` ${w} `, '  ').replaceAll(` ${w} `, '  ');
  return clean(rest);
}
/** Nothing in the request but the parts' names and small words. */
const onlyAboutParts = (part, words) => withoutNames(part, words).split(/[\s,]+/).filter(Boolean).every((w) => SMALL_WORDS.has(w));
const EVERYTHING = /\b(?:show|bring back|add|unhide)(?: me)? (?:(?:it|them) all|all|everything)(?: back| again| of it| the parts| the sections)*(?= )/;

/** The page this request is about: the one named ("on Service"), else the one in view. Also the words without its name. */
function pageMeant(t, page) {
  const on = / (?:on|from|off|for) (?:my |the )?(.+?)(?: page| screen)?(?: please)? $/.exec(t);
  const id = on && namesOfPages().find(([n]) => n === on[1])?.[1];
  return id && canArrange(id) ? { page: id, named: true, text: `${t.slice(0, on.index)} ` } : { page, named: false, text: t };
}

/**
 * Move or hide the parts of one page. Null when the request isn't plainly about them.
 * @param {string} t the request @param {string} page
 * @param {{ layouts: any, drawn: string[]|null, spelled: boolean }} ctx `drawn`: the parts on screen right now, when known
 */
function shapePage(t, page, { layouts, drawn, spelled }) {
  const words = partWords(page), title = (id) => partTitle(page, id), kept = (id) => !!PAGE_PARTS[page].find((p) => p.id === id).keep;
  let { order, hidden } = partsOn(page, layouts);
  const did = [], notes = [], missed = [];
  const be = (ids) => (ids.length > 1 || (/s$/.test(title(ids[0])) && !/^How /.test(title(ids[0]))) ? 'are' : 'is');
  let verb = null;
  for (const part of t.trim().split(SPLIT).map((x) => ` ${x.replace(/^(?:and|then) /, '').trim()} `).filter((x) => x.trim())) {
    if (EVERYTHING.test(part)) { hidden = []; did.push('everything is showing'); continue; }
    verb = verbOf(withoutNames(part, words)) || verb;
    if (verb === 'reset') { order = PAGE_PARTS[page].map((p) => p.id); hidden = []; did.push('back to the starting layout'); continue; }
    const all = named(part, words), hits = drawn ? all.filter((id) => drawn.includes(id)) : all;
    if (!verb || !all.length || !onlyAboutParts(part.replace(/\b(?:bigger|wider|larger|big|wide|smaller|narrower|small|make)\b/g, ' '), words)) { missed.push(part.trim()); continue; }
    // "Show me the chart" is a question, unless the chart is one they hid.
    if (verb === 'add' && / show /.test(part) && !spelled && !hits.some((id) => hidden.includes(id))) { missed.push(part.trim()); continue; }
    if (!hits.length) { notes.push(`${list(all.map(title))} ${be(all)}n’t on this page right now.`); continue; }
    if (verb === 'big' || verb === 'small') { notes.push('I can move or hide parts here, but not change their size.'); continue; }
    if (verb === 'only' || verb === 'hide') {
      const asked = verb === 'only' ? order.filter((id) => !hits.includes(id)) : hits;
      const go = asked.filter((id) => !kept(id));
      hidden = [...new Set([...hidden.filter((id) => verb === 'hide' || !hits.includes(id)), ...go])];
      const stay = asked.filter((id) => kept(id) && (!drawn || drawn.includes(id)));
      if (verb === 'only') did.push(`only ${list([...hits, ...stay].map(title))} showing`);
      else if (go.length) did.push(DID.hide(list(go.map(title)), be(go)));
      if (stay.length) notes.push(`${list(stay.map(title))} always ${be(stay) === 'is' ? 'stays' : 'stay'}, because the page needs ${be(stay) === 'is' ? 'it' : 'them'}. I can move ${be(stay) === 'is' ? 'it' : 'them'}.`);
      continue;
    }
    const next = verb === 'add' ? order : reorder(order, verb, hits, part, words);
    if (!next) { missed.push(part.trim()); continue; }
    order = next;
    hidden = hidden.filter((id) => !hits.includes(id));
    did.push(DID[verb](verb === 'before' || verb === 'after' ? title(hits[0]) : list(hits.map(title)), be(hits)));
  }
  if (!did.length && !notes.length) return null;
  const next = arrange(page, layouts, { order, hidden });
  const changed = JSON.stringify(partsOn(page, next)) !== JSON.stringify(partsOn(page, layouts));
  return {
    kind: 'shape', surface: page, next: changed ? next : null,
    say: [did.length ? (changed ? `Done. ${sentence(did)}` : 'This page is already set up that way.') : '', ...notes, missed.length ? `I didn’t catch “${missed.join(', ')}”.` : ''].filter(Boolean).join(' '),
  };
}

/** What a person can say on a page of its own parts: the last one first, and one that may be hidden. */
function examplesOn(page) {
  const parts = PAGE_PARTS[page], hide = parts.find((p) => !p.keep), last = parts.filter((p) => p !== hide).at(-1);
  const said = (p) => p.title.replace(/^The /, 'the ').replace(/^(Your|Each|Every|What|How|Why|When|By|On|At|Do|All) /, (m) => m.toLowerCase());
  return [last && `Put ${said(last)} first`, hide && `Hide ${said(hide)}`, 'Dark mode'].filter(Boolean);
}

/** What a person can say, for the help answer and the chips. */
export const EXAMPLES = Object.freeze({
  home: ['Put profit first', 'Hide the week ahead', 'Add food cost'],
  today: ['Put labor first', 'Hide food cost'],
  other: ['Open Labor', 'Put profit first on Home', 'Dark mode'],
});
const examplesFor = (page) => EXAMPLES[page] || (canArrange(page) ? examplesOn(page) : EXAMPLES.other);
export const HELP_ASK = 'What can I change by talking?';

/**
 * Read an instruction. Null: it isn't one, so Sous answers it as a question.
 * @param {string} message
 * @param {{ page?: string, role?: string|null, owner?: boolean, rooms?: { id: string, name?: string, short?: string }[], room?: string, home?: any, today?: { layout: any, start: any, names: Record<string,string>, max: number } | null, date?: string, known?: any, open?: boolean, layouts?: any, drawn?: string[]|null }} ctx
 *   `owner`: Home is this person's page (it is only the owner's, admin's and regional's).
 *   `layouts`: how they arranged the other pages (`page.layout`). `drawn`: the parts of `page` on screen now.
 *   `open`: a conversation is waiting for an answer, so only plain instructions are taken from it.
 * @returns {null | { kind: string, say: string, [k: string]: any }}
 */
export function readCommand(message, { page = '', role = null, owner = true, rooms = [], room = '', home = DEFAULT_LAYOUT, today = null, date = '2000-01-01', known = {}, open = false, layouts = {}, drawn = null } = {}) {
  const raw = clean(message);
  if (raw.length > 400) return null;
  const t = clean(raw.replace(/\bpage's\b/g, 'page')).replace(POLITE, ' ').replace(/,? please $/, ' ');
  const canShape = owner;

  if (/^ (?:undo|undo (?:that|it)|put (?:it|that) back|change (?:it|that) back) $/.test(t)) return { kind: 'undo', say: '' };
  if (/^ what (?:can|could) (?:i|you) (?:change|say|do)\b/.test(raw) || /^ (?:help me )?(?:customize|personalize|rearrange|change) (?:this|my|the|home|today)(?: \w+)?(?: page| screen)? $/.test(t)) {
    return { kind: 'help', say: canArrange(page) ? `Tell me what to move or hide on this page: ${list(PAGE_PARTS[page].map((p) => p.title))}. I can shape ${owner ? 'Home and Today' : 'Today'} too, open any page, switch location, and take your sales, counts, invoices or waste.` : 'Tell me what you want on any page, and I’ll move it or hide it. I can also open any page, switch location, and take your sales, counts, invoices or waste.', suggest: examplesFor(page) };
  }
  if (QUESTION.test(t) || /\?\s*$/.test(String(message)) && !POLITE.test(raw)) return null;

  const theme = /^ (?:(?:use|turn on|switch to|go|make (?:it|everything|the screen)|change to) )?(?:the )?(dark|light)(?:er)?(?: mode| theme)? $/.exec(t);
  if (theme) return { kind: 'theme', value: theme[1], say: `Done. It’s ${theme[1]} now.` };

  /* Open a page, or another location, or both ("open Labor for Berkeley"). */
  const go = /^ (?:open|go (?:back )?to|take me (?:back )?to|bring me to|jump to|switch (?:me )?to|show me the (?=.* (?:page|screen|tab) $)|pull up) ?(.+) $/.exec(t);
  if (go) {
    const said = ` ${go[1]} `;
    const at = rooms.find((r) => r.id !== 'all' && [r.short, r.name, r.id].some((n) => n && said.includes(clean(n))));
    let rest = said;
    if (at) for (const n of [at.name, at.short, at.id]) if (n) rest = rest.replace(clean(n), ' ');
    rest = clean(rest).replace(/ (?:the|my|our|a|page|screen|tab|for|at|in|location|restaurant|please)(?= )/g, '').trim();
    const id = rest ? namesOfPages().find(([n]) => n === rest || n.replace(/^the /, '') === rest)?.[1] : null;
    if (rest && !id) return null;
    if (id && (!canOpen(role, id) || (id === 'home' && !owner))) return { kind: 'no', say: `${CV_PAGES[id].title} isn’t open to your role. Ask the owner if you need it.` };
    if (!id && !at) return null;
    return { kind: 'open', page: id || null, room: at && at.id !== room ? at.id : null, say: [id && `Opening ${CV_PAGES[id].title}`, at && (id ? `for ${at.short || at.name}` : `Showing ${at.short || at.name}`)].filter(Boolean).join(' ') };
  }
  if (open) return null;

  /* Figures: only ever opened in Say it, where the person checks and saves them. */
  const told = /^ (?:enter|log|record|put in|type in|write down|add|count) /.test(t);
  const plain = /^ (?:(?:yesterday|today|last night|tonight|on \w+day|\w+day),? )?we (?:did|sold|made|took in|rang|had|threw out|wasted|tossed) /.test(t) && !/ sold out | if /.test(t);
  if ((told || plain) && numbersIn(message, date).length) {
    const r = readSpoken(message, { today: date, known });
    if (r.kind && r.rows.length && (told || r.kind === 'days' || r.kind === 'waste')) {
      return can(role ?? 'owner', 'room.write') ? { kind: 'enter', text: String(message).trim(), figures: r.kind, say: 'Here’s what I heard. Check it, then save.' } : { kind: 'no', say: 'Your role can’t enter figures. Ask a manager to add these.' };
    }
  }
  const meant = pageMeant(t, page);
  const onPart = canArrange(meant.page);
  if (numbersIn(onPart ? withoutNames(meant.text, partWords(meant.page)) : message.replace(/\$1\b/g, ''), date).length) return null;

  /* Shape a page. */
  const verb = verbOf(t);
  if (!verb && !EVERYTHING.test(t)) return null;
  const surface = ON_TODAY.test(t) ? 'today' : SPOT.test(t) && !(page === 'today' && !/ home/.test(t)) ? 'home' : page === 'home' || page === 'today' ? page : null;
  const spelled = SPOT.test(t) || ON_TODAY.test(t);
  if (onPart && (meant.named || !surface)) {
    if (!canOpen(role, meant.page)) return { kind: 'no', say: `${CV_PAGES[meant.page].title} isn’t open to your role. Ask the owner if you need it.` };
    const here = meant.named || / (?:this|my) (?:page|screen) /.test(t);
    const done = shapePage(meant.text, meant.page, { layouts, drawn: meant.page === page ? drawn : null, spelled: here });
    if (done || !here) return done;
    return { kind: 'no', say: `I don’t see that on ${CV_PAGES[meant.page].title}. I can move or hide ${list(PAGE_PARTS[meant.page].map((p) => p.title))}.`, suggest: examplesFor(meant.page) };
  }
  if (!surface) return / (?:this|my) (?:page|screen) /.test(t) ? { kind: 'no', say: 'This page stays the same for everyone. I can shape the others.', suggest: EXAMPLES.other } : null;
  // "Show me sales" is a question unless the page itself is named; so is "add" or "show" with nothing I know.
  if (/^ show(?: me)? /.test(t) && !spelled && verb === 'add') return null;
  if (surface === 'home' && !canShape) return { kind: 'no', say: 'Home belongs to the owner. I can change Today for you.' };
  if (surface === 'today' && !today) return null;
  const parts = t.trim().split(SPLIT).map((x) => ` ${x.replace(/^(?:and|then) /, '').trim()} `).filter((x) => x.trim());
  const done = shape(parts, surface, { home, today, role });
  if (done) return done;
  if (!spelled) return null;
  const have = surface === 'home' ? Object.values(HOME_WIDGETS).map((w) => w.title) : Object.values(today.names);
  return { kind: 'no', say: `I don’t have that for ${surface === 'home' ? 'Home' : 'Today'}. I can show ${list(have)}.`, suggest: examplesFor(surface) };
}
