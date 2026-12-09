// What a role that may not see people is given (founder's decision, 2026-12-03:
// "Schedule names only. Floor managers keep names on the schedule; nobody below
// GM, and no accountant, gets any person's sales, voids, comps or pay.").
//
// This is removal, not renaming. A dataset reduced here holds no row about one
// person: no name next to sales, voids, comps, discounts, hours or a pay rate,
// and no unnamed row for one person either. What stays are the room's totals,
// worked out once from everyone's rows with the model's own functions
// (staffStats, voidComp) and carried as figures, so nothing the room adds up
// to is computed a second way:
//   room.staff        one row per job with three or more people (hours and the
//                     hours-weighted rate), smaller jobs folded together
//   room.staffTotals  staffStats() of everyone, without the people
//   levers.voidWeeks  one row a week for the whole room
//   levers.voidFixed  the voids and comps lever as worked out per server,
//                     with a count where it named servers
// applyInputs() keeps these as they came (keepTeam in apply.js): nothing typed
// in a browser can rebuild them.
//
// Pure: the server calls it before a reply (server/page/staff.ts redactStaff)
// and tests call it on the sample.
import { can } from '../auth/roles.js';
import { applyInputs } from './apply.js';
import { voidComp } from './levers.js';
import { overtimeOver } from './findings-own.js';
import { staffStats, EXCEPTION_TYPES } from './model.js';
import { FOH } from './page/labour.js';
import { parseShiftId, shiftKeyOf } from './page/staffing.js';
import { stepChanges } from './writebacks.js';

/** A job with fewer people than this is folded into a wider row, so no row is one person's hours or pay. */
export const MIN_GROUP = 3;
/** Input kinds whose rows are about named people. */
export const PEOPLE_KINDS = ['exceptions'];
/** Input kinds whose rows are the schedule: names stay for a role that runs it. */
export const SCHEDULE_KINDS = ['shifts'];

const OTHER = { true: 'Other front of house', false: 'Other kitchen' };

/**
 * The team as role totals: { name: '', role, people, hours, rate } per job (plus a row for hours nobody has a rate for),
 * where hours and rate cover the people with both (so hours x rate adds up to
 * the same labor cost as the rows it came from).
 */
export function teamGroups(staff) {
  const by = new Map();
  for (const p of staff || []) {
    const role = String(p.role || 'Team');
    const g = by.get(role) || { role, foh: FOH.test(role), people: 0, hours: 0, cost: 0, unpaid: 0 };
    g.people += 1;
    if (p.hours > 0 && p.rate > 0) { g.hours += p.hours; g.cost += p.hours * p.rate; } else if (p.hours > 0) g.unpaid += p.hours;
    by.set(role, g);
  }
  const merge = (into, g) => { into.people += g.people; into.hours += g.hours; into.cost += g.cost; into.unpaid += g.unpaid; };
  let groups = [...by.values()];
  // Small jobs fold into one row per side of the house.
  for (const side of [true, false]) {
    const small = groups.filter((g) => g.foh === side && g.people < MIN_GROUP);
    if (!small.length) continue;
    const other = { role: OTHER[side], foh: side, people: 0, hours: 0, cost: 0, unpaid: 0, folded: true };
    small.forEach((g) => merge(other, g));
    groups = [...groups.filter((g) => !small.includes(g)), other];
  }
  // A folded row that is still small joins the largest row left (its own side first).
  for (;;) {
    const small = groups.find((g) => g.people < MIN_GROUP);
    if (!small || groups.length === 1) break;
    const rest = groups.filter((g) => g !== small);
    const into = [...rest].sort((a, b) => (b.foh === small.foh) - (a.foh === small.foh) || b.people - a.people)[0];
    merge(into, small);
    groups = rest;
  }
  const row = (g, people, hours, rate) => ({ name: '', role: g.role, people, sales: 0, postVoid: 0, comps: 0, disc: 0, hours, rate });
  // Hours with no pay rate (a room that has not entered rates) ride on a row of their own, so the paid hours' rate is not thinned.
  return groups.flatMap((g) => [row(g, g.people, g.hours, g.hours > 0 ? g.cost / g.hours : null), ...(g.unpaid > 0 ? [row(g, 0, g.unpaid, null)] : [])]);
}

/** staffStats() without anyone's row: the totals and the counts. */
export function teamTotals(stats) {
  const types = {};
  EXCEPTION_TYPES.forEach(({ k }) => { const { signals, ...t } = stats.types[k]; types[k] = { ...t, over: signals.length }; });
  return { counted: stats.people.length, sales: stats.sales, types, weekTotal: stats.weekTotal, compsDiscWeek: stats.compsDiscWeek, signalCount: stats.signalCount, overPeople: stats.overPeople };
}

const shiftKey = (r) => [r.date, r.role, r.start, r.name].map((x) => String(x ?? '').trim().toLowerCase()).join('|');
const personKey = (r) => [r.role, r.name].map((x) => String(x ?? '').trim().toLowerCase()).join('|');
/**
 * Schedule rows saved by a role that is given the schedule without pay rates: a row that names a person and
 * carries no rate keeps the rate the stored schedule has for that shift, or for that person in that job, so
 * saving the list back never wipes rates the role could not see. A rate the person typed stands.
 */
export function keepRates(rows, stored) {
  const byShift = new Map(), byPerson = new Map();
  for (const r of stored || []) if (r?.name && r.rate != null && r.rate !== '') { byShift.set(shiftKey(r), r.rate); byPerson.set(personKey(r), r.rate); }
  return (rows || []).map((r) => {
    if (!r || typeof r !== 'object' || !r.name || (r.rate != null && r.rate !== '')) return r;
    const rate = byShift.get(shiftKey(r)) ?? byPerson.get(personKey(r));
    return rate == null ? r : { ...r, rate };
  });
}

/** Voids by server and week, as one row a week for the room. */
export function weeksOnly(rows) {
  const by = new Map();
  for (const r of rows || []) {
    const w = by.get(r.week) || { week: r.week, server: '', checks: 0, sales: 0, exceptions: 0 };
    w.checks += r.checks || 0; w.sales += r.sales || 0; w.exceptions += r.exceptions || 0;
    by.set(r.week, w);
  }
  return [...by.values()].sort((a, b) => a.week - b.week);
}

const hasVoidWeeks = (L) => (L?.voidWeeks || []).some((r) => r.week < 8 && r.sales > 0) && (L?.voidWeeks || []).some((r) => r.week >= 8 && r.sales > 0);

/** The voids and comps lever from everyone's rows, saying how many servers where it named them. */
function fixedVoid(L) {
  if (!hasVoidWeeks(L)) return null;
  const v = voidComp(L);
  return v.flagged ? { ...v, scope: v.flagged === 1 ? 'One server' : `${v.flagged} servers` } : v;
}

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Every string under a value (object keys are not text a person reads). */
function strings(v, out = []) {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => strings(x, out));
  return out;
}
/**
 * One test for "says one of these people": a person's first name (so their full name too) as a whole word, with
 * the capitals it is written with. "Don" is found in "Ask Don" and "Don’s week", never in "Done" or "donut".
 * A roster that carries full surnames ("Dana Whitlock") is read by the surname too ("Whitlock’s section"): every
 * later word of a name that starts with a capital and is two letters or more. An initial ("Cruz C.") is never a
 * name by itself, nor is a particle ("de", "la"). A surname is always read with its capital, even where a first
 * name is read in any capitals: many surnames are also words (Price, Cook, Long), and "the old price" names nobody.
 */
function nameTest(people, anyCase = false) {
  const words = (people || []).map((n) => String(n).trim().split(/\s+/).filter(Boolean));
  const firsts = [...new Set(words.map((w) => w[0]).filter(Boolean))];
  const lasts = [...new Set(words.flatMap((w) => w.slice(1)).map((w) => w.replace(/[.,]+$/, '')).filter((w) => /^\p{Lu}[\p{L}’'-]+$/u.test(w)))];
  const whole = (list, flags) => (list.length ? new RegExp(`(^|[^\\p{L}])(?:${list.map(esc).join('|')})(?![\\p{L}]|[’']t(?![\\p{L}]))`, flags) : null);
  const first = whole(firsts, anyCase ? 'iu' : 'u'), last = whole(lasts, 'u');
  return first || last ? { test: (s) => !!first?.test(s) || !!last?.test(s) } : null;
}
/**
 * Does any string under `v` say this person's full name, or their first name, as a word?
 * `anyCase`: in whatever capitals. A schedule typed "diana" is written "Diana" where it opens a line, so a text
 * built from a schedule row is checked this way (shapeTask); a finding's own words keep the capitals test, so a
 * server called Don hides nothing that says "don’t".
 */
function names(v, people, anyCase = false) {
  const re = nameTest(people, anyCase);
  return !!re && strings(v).some((s) => re.test(s));
}

/** Everyone a room's rows name: the team, the hours behind it and the schedule. Read from the room as stored, never from a reduced one. */
export function peopleOf(room) {
  return [...new Set([...(room?.staff || []).map((s) => s.name), ...(room?.staffShifts?.names || []).map((n) => n[0]), ...(room?.shifts || []).map((r) => r.name)].filter((n) => typeof n === 'string' && n.trim()))];
}

/** Everyone a group's dataset names, in every room (peopleOf each room as stored). Null when there is no dataset to read. */
export const groupPeople = (ds) => (ds?.rooms ? [...new Set(Object.values(ds.rooms).flatMap((room) => peopleOf(room)))] : null);

/** Does this text (a task's title and steps, a card) say one of these people's names? The same test a reduced room's findings and cards are dropped by. */
export const namesAnyone = (value, people) => !!people?.length && names(value, people);

/**
 * Is this note in the room's notebook ('sous.notes': people's own words, "Iris never works Sundays") held back
 * from a role that is not given people? When its text says the name of someone in `people` (everyone the group
 * names, in any room: groupPeople), in whatever capitals, since it is typed by hand; and when that cannot be told (`people` null).
 */
export const noteAbout = (note, people) => !Array.isArray(people) || names([note?.text], people, true);

/**
 * Hand-typed words anywhere else (a day's note, a meeting note, a week's review, a plan item): are they held back
 * from a role that is not given people? The notebook's test (noteAbout) on any value: every string under `value`
 * is read, in whatever capitals, against everyone the group names; held back too when that cannot be told (`people` null).
 */
export const wordsAbout = (value, people) => !Array.isArray(people) || names(value, people, true);

/** How an event whose name names someone is said to a role that is not given people: the event and its lift stay, so the forecast reads the same. */
export const EVENT_SAYS = 'An event';

/**
 * A list saved whole (the notebook, the call log) as it is stored when a role that is given it without some of
 * its entries saves it. The entries held back from that role (`hidden`) are kept first, all of them, whatever was
 * sent: an entry sent under a held-back id is dropped, and what the person sent is trimmed to the room that is
 * left under the list's limit (its newest entries stay). Only then is the list put newest first, so neither the
 * number of entries sent nor the dates on them can push a held-back entry out. Pure.
 */
export function keepHeld(sent, hidden, max) {
  const held = new Set(hidden.map((x) => x.id));
  const newest = (list) => list.map((x, i) => ({ x, i })).sort((a, b) => Date.parse(b.x.at) - Date.parse(a.x.at) || a.i - b.i).map((e) => e.x);
  const mine = newest((sent || []).filter((x) => !held.has(x.id))).slice(0, Math.max(0, max - hidden.length));
  // Stable: entries of the same moment keep the order they were sent in, ahead of the ones kept for them.
  return newest([...mine, ...hidden]);
}

/**
 * The notebook as it is stored when a role that is given it without those notes saves it. The list is saved
 * whole, so the notes held back from that role stay, whatever was sent; what the person sent goes around them,
 * newest first, in the room left under the notebook's limit (keepHeld). Pure.
 */
export function keepNotes(sent, stored, people, max = 50) {
  const hidden = (Array.isArray(stored) ? stored : []).filter((n) => noteAbout(n, people));
  return hidden.length ? keepHeld(sent, hidden, max) : sent;
}

/** A call logged by a conversation with Sous (lib/ai/converse.js talkMove): the room's own moves never have this id. */
export const talkCall = (call) => typeof call?.id === 'string' && call.id.startsWith('talk:');

/**
 * The consultants' call log (`sous.calls`) with each call marked `person`: is it about one person? Decided where
 * a call is logged (the nightly job, or a save by someone who is given people), so that reading the log for a role
 * that is not given people is a look at the mark and never a second run of the model.
 *  - a call whose title says someone's name is about them;
 *  - a call the room builds now is about one person when the room without its people does not build it;
 *  - a call the data no longer builds keeps the mark it has, and with none is not about a person;
 *  - a call a conversation logged (`talk:…`) is one the room never builds: it is marked where it is logged
 *    (server/ai/sous.ts talkSous) and keeps that mark here. With no mark it is left with none, which a read
 *    holds back (callAbout): this cannot tell whose pattern "Have a private word with the server" is.
 * `only`: decide these ids and leave every other call as it is. Returns the same array when no mark changed.
 * Pure. `fullIds`/`seenIds`: the ids of the moves the room offers as stored and with its people removed.
 * @param {any[]} log
 * @param {{ fullIds: Set<string>, seenIds: Set<string>, people?: string[], only?: Set<string> | null }} how
 */
export function markCalls(log, { fullIds, seenIds, people = [], only = null }) {
  const list = Array.isArray(log) ? log : [];
  let changed = false;
  const out = list.map((c) => {
    if (!c || typeof c !== 'object' || (only && !only.has(c.id))) return c;
    const named = namesAnyone([c.title], people);
    if (!named && talkCall(c) && !fullIds.has(c.id)) return c;
    const person = named || (fullIds.has(c.id) ? !seenIds.has(c.id) : c.person === true);
    if (c.person === person) return c;
    changed = true;
    return { ...c, person };
  });
  return changed ? out : log;
}

/**
 * Is this logged call held back from a role that is not given people? The mark decides. A call with no mark
 * (logged before calls were marked, or added by a browser since the last nightly run) is read by its words
 * alone: held back when its title says the name of someone in `people` (everyone the group names: groupPeople), and
 * also when that cannot be told: no list of the room's people (`null`), or no title to read. A conversation's
 * call with no mark is always held back: it can be about one person without a name in it.
 */
export function callAbout(call, people) {
  if (call?.person === true) return true;
  if (call?.person === false) return false;
  if (talkCall(call)) return true;
  if (!Array.isArray(people) || typeof call?.title !== 'string') return true;
  return namesAnyone([call.title], people);
}

/* ------------------------------------------------------------------ Today's saved decisions (`queue`)
 * The saved value is five records keyed by card id (done, refused, snoozed, assigned, meta). A card about one
 * person (a server's overtime, with what it is worth) is not built for a role that is not given people, so a
 * decision on it is not theirs to read, change or drop either. Card ids carry no words to read, so the server keeps
 * the answer with the value: `person[id]`, true when the room as stored builds the card and the room without its
 * people does not (server/page/today.ts, where a decision is saved and the room is in hand). A read is a filter:
 * the model is never run for it. An id with no mark cannot be told apart, so it is held back like one marked true.
 */
const QUEUE_PARTS = ['done', 'refused', 'snoozed', 'assigned', 'meta'];
const isRecord = (x) => !!x && typeof x === 'object' && !Array.isArray(x);

/** Every card id a saved queue holds a decision for. */
export function queueIds(queue) {
  return isRecord(queue) ? [...new Set(QUEUE_PARTS.flatMap((k) => (isRecord(queue[k]) ? Object.keys(queue[k]) : [])))] : [];
}
/** The ids nothing has been said about yet: saved before decisions were marked, or saved whole by a browser. */
export const queueUnmarked = (queue) => queueIds(queue).filter((id) => typeof queue.person?.[id] !== 'boolean');
/** The ids held back from a role that is not given people: marked as about one person, or not marked at all. */
export const queueHeld = (queue) => queueIds(queue).filter((id) => queue.person?.[id] !== false);

/**
 * The saved queue as a role that is not given people reads it: no entry under a held id, and no marks at all
 * (a mark is an answer about a card the role is not given). `marks`: answers to read ids by when the value holds
 * none for them (an older row of the same room, read with the latest row's marks). Pure.
 * @param {any} queue
 * @param {Record<string, boolean> | null} [marks]
 */
export function queueSeen(queue, marks = null) {
  if (!isRecord(queue)) return queue;
  const q = marks ? { ...queue, person: { ...marks, ...(queue.person || {}) } } : queue;
  const held = new Set(queueHeld(q));
  const { person: _marks, ...out } = queue;
  void _marks;
  for (const k of QUEUE_PARTS) if (isRecord(out[k])) out[k] = Object.fromEntries(Object.entries(out[k]).filter(([id]) => !held.has(id)));
  return out;
}

/**
 * The value to store when a role that is not given people saves the queue: every held entry stands as stored,
 * with its mark, whatever was sent (left out, or a stand-in under its id); the rest is what was sent. Pure.
 */
export function queueKeep(stored, sent) {
  if (!isRecord(stored) || !isRecord(sent)) return sent;
  const held = new Set(queueHeld(stored));
  if (!held.size) return sent;
  const pick = (rec, keep) => Object.fromEntries(Object.entries(isRecord(rec) ? rec : {}).filter(([id]) => held.has(id) === keep));
  const out = { ...sent };
  for (const k of [...QUEUE_PARTS, 'person']) {
    const kept = pick(stored[k], true);
    if (isRecord(sent[k]) || Object.keys(kept).length) out[k] = { ...pick(sent[k], false), ...kept };
  }
  return out;
}

/**
 * The server's marks on a queue about to be stored. A mark sent with the value is never taken. Each decided id
 * gets the answer just worked out for it (`marks`), else the one the stored value has; an id with neither stays
 * unmarked. Marks for ids with no decision left are dropped, so the record stays as small as the decisions. Pure.
 * @param {any} queue
 * @param {any} [stored]
 * @param {Record<string, boolean> | null} [marks]
 */
export function queueMarks(queue, stored = null, marks = null) {
  if (!isRecord(queue)) return queue;
  const { person: _sent, ...out } = queue;
  void _sent;
  const person = {};
  for (const id of queueIds(out)) {
    const m = typeof marks?.[id] === 'boolean' ? marks[id] : stored?.person?.[id];
    if (typeof m === 'boolean') person[id] = m;
  }
  return Object.keys(person).length ? { ...out, person } : out;
}

/** What a role is given of a room's people: everything ('people'), names on the schedule only ('schedule'), or nobody ('none'). */
export const givenOf = (role) => (can(role, 'staff.names') ? 'people' : can(role, 'schedule.names') ? 'schedule' : 'none');
const GIVEN_RANK = { none: 0, schedule: 1, people: 2 };

/**
 * Is a person's saved conversation with Sous in one room (an entry of 'sous.thread') held back from them now?
 * A conversation is written from the room as the person's role was given it then, and it is saved with that
 * (`given`). When their role has since been given less (a GM made a floor manager, a floor manager made the
 * accountant), what Sous said then (a name next to hours or pay) is no longer theirs to read: the thread and
 * its re-wording are held back, and the next turn starts a new one. Their supplier quotes stay.
 * An entry saved before conversations carried `given` is read by its words: held back when it says the name of
 * someone in `people` (peopleOf the room as stored), and also when that cannot be told (`people` null).
 */
export function talkHeld(entry, role, people) {
  if (!entry || (!entry.thread && !entry.reword) || can(role, 'staff.names')) return false;
  if (entry.given in GIVEN_RANK) return GIVEN_RANK[entry.given] > GIVEN_RANK[givenOf(role)];
  return !Array.isArray(people) || names([entry.thread, entry.reword], people, true);
}
/** The entry as the person may read it now: itself, or without its thread and re-wording when held back. */
export function talkSeen(entry, role, people) {
  if (!talkHeld(entry, role, people)) return entry;
  const { reword: _reword, given: _given, ...rest } = entry;
  void _reword; void _given;
  return { ...rest, thread: null };
}

/** A dollar figure worked out at the room's average wage. Anything else on a staffing change is one person's rate. */
const roomRate = (estimate) => !!estimate && (estimate.rateFrom === 'toast' || estimate.rateFrom === 'sample');

/** Every string under `v` with `from` (a whole word) said as `to`, capitalised where it opens the line. */
function reword(v, from, to) {
  const re = new RegExp(`(^|[^\\p{L}])${esc(from)}(?![\\p{L}])`, 'gu');
  const walk = (x) => {
    if (typeof x === 'string') return x.replace(re, (m, pre, at) => `${pre}${at === 0 && !pre ? to.charAt(0).toUpperCase() + to.slice(1) : to}`);
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === 'object' && !(x instanceof Date)) return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y)]));
    return x;
  };
  return walk(v);
}

/**
 * A task as a role is given it (founder, 2026-12-03). Every path that hands a task to a person goes
 * through here (server/tasks.ts tasksFor): the list, the answer to making or ticking one, Staffing and Today.
 *  - `pay` (staff.names): the task as stored.
 *  - without it: no pay. The shift's rate goes, and so does every dollar figure priced at one person's rate:
 *    the estimate kept with the approval (unless it was priced at the room's average wage) and the dollars on
 *    the stored outcome. Minutes, times and the clock-ins stay.
 *  - without `schedule` either (schedule.names; the accountant): no name. The person on a staffing change is
 *    said by their job ("the server") in the title, steps, note, evidence and outcome, and the id loses their
 *    name; other servers on the outcome are "Another server". A staffing change that cannot be said without a
 *    name (no evidence kept to say whose shift it was, or a name of someone in `people` is still there, in
 *    any capitals) is not handed over: null.
 * Pure. `people`: everyone the room names, as stored (peopleOf).
 */
export function shapeTask(task, { pay = false, schedule = false, people = [] } = {}) {
  if (pay || !task) return task;
  const id = parseShiftId(task.approvalId);
  const ev = task.evidence && typeof task.evidence === 'object' ? task.evidence : null;
  const out = { ...task };
  const priced = roomRate(ev?.estimate);
  if (ev) {
    const { rate: _rate, ...shift } = ev.change?.shift || {};
    void _rate;
    out.evidence = { ...ev, ...(ev.change ? { change: { ...ev.change, shift: ev.change.shift ? shift : ev.change.shift } } : {}), ...('estimate' in ev ? { estimate: priced ? ev.estimate : null } : {}) };
  }
  const seen = task.outcome?.observed;
  if (seen) {
    const { rate: _r, ...sh } = seen.shift || {};
    void _r;
    out.outcome = { ...task.outcome, observed: { ...seen, ...(seen.shift ? { shift: sh } : {}), ...(priced ? {} : { rateCents: null, cents: null, offsetCents: null, netCents: null }) } };
  }
  if (schedule || !/^shift:/.test(String(task.approvalId || ''))) return out;
  // From here: a staffing change for a role that gets no names.
  if (!id) return null;
  const sh = out.evidence?.change?.shift ?? null;
  if (id.kind !== 'add' && !sh) return null;
  const obs = out.outcome?.observed;
  if (obs) out.outcome = { ...out.outcome, observed: { ...obs, ...(obs.shift ? { shift: { ...obs.shift, name: null } } : {}), offsetsBy: (obs.offsetsBy || []).map((o) => ({ ...o, who: 'Another server' })) } };
  if (sh?.name) {
    const job = `the ${String(sh.role || 'person').toLowerCase()}`;
    const key = shiftKeyOf(sh.role, null, sh.start);
    const parts = String(task.approvalId).split(':');
    parts[4] = key;
    // The name as the schedule has it, and as the call writes it where it opens a line ("diana" is "Diana starts…", staffing.js whoCap).
    const spellings = [...new Set([String(sh.name), String(sh.name).charAt(0).toUpperCase() + String(sh.name).slice(1)])];
    const said = spellings.reduce((v, name) => reword(v, name, job), { title: out.title, steps: out.steps, note: out.note ?? null, outcome: out.outcome ?? null, change: out.evidence.change });
    Object.assign(out, { approvalId: parts.join(':'), title: said.title, steps: said.steps, note: said.note, outcome: said.outcome });
    out.evidence = { ...out.evidence, approvalId: parts.join(':'), change: { ...said.change, shift: { ...said.change.shift, key, name: null } } };
  }
  const left = [out.title, stepChanges(out.steps), out.note, out.outcome, out.evidence?.change, out.evidence?.estimate?.rateLabel];
  // Whatever capitals a name is still said in, the change is not handed over: nothing above has to have caught every spelling.
  return names(left, people, true) ? null : out;
}

function reduceRoom(room, full, opts) {
  const stats = staffStats(full.staff || []);
  const people = [...new Set([...(room.staff || []), ...(full.staff || [])].map((s) => s.name).filter(Boolean)), ...(room.staffShifts?.names || []).map((n) => n[0]), ...(full.staffShifts?.names || []).map((n) => n[0])];
  const { staffShifts: _shifts, ...rest } = room;
  void _shifts;
  // staffShiftsOn: the stored room has hours by shift (which go with the people), so nothing asks this role to add a schedule the room has.
  const out = { ...rest, peopleHidden: true, staff: teamGroups(full.staff), staffTotals: teamTotals(stats), staffSet: full.staffSet, staffShiftsOn: (full.staffShifts?.rows || []).length > 0 };
  // Overtime worked, from everyone's own hours (findings-own.js), as a room figure: only when MIN_GROUP or more people
  // went over, so it is never one or two people's hours and pay. Fewer, and this role gets no overtime finding.
  const ot = overtimeOver(full.staff, full.profile ?? room.profile);
  if (ot && ot.people >= MIN_GROUP) out.overtimeWorked = ot;
  if (room.levers) {
    const fixed = fixedVoid(full.levers);
    out.levers = { ...room.levers, ...(room.levers.voidWeeks ? { voidWeeks: weeksOnly(room.levers.voidWeeks) } : {}), ...(fixed ? { voidFixed: fixed } : {}) };
  }
  // A call about one person is priced from that person's hours and pay, so it goes.
  if (Array.isArray(room.candidates)) out.candidates = room.candidates.filter((c) => !c.who && !names(c, people));
  if (Array.isArray(room.queue)) {
    const onTeam = new Set((full.staff || []).map((s) => s.name));
    out.queue = room.queue.flatMap((c) => {
      const who = typeof c.when === 'string' && c.when.startsWith('staff:') ? c.when.slice(6) : null;
      if (who == null) return names(c, people) ? [] : [c];
      // A card that only waits on someone being on the team keeps its place without their name; one written about them goes.
      const { when: _when, ...card } = c;
      void _when;
      return !onTeam.has(who) || names(card, people) ? [] : [card];
    });
  }
  // The draft schedule is a schedule: the name on a change stays for a role that runs it.
  if (room.labour?.draft?.changes && !opts.schedule) {
    out.labour = { ...room.labour, draft: { ...room.labour.draft, changes: room.labour.draft.changes.map(({ name, ...c }) => {
      if (!name) return names(c, people) ? { ...c, label: `${c.role} ${c.when}` } : c;
      const label = String(c.label || '').replace(` (${name})`, '').replace(name, '').replace(/\s{2,}/g, ' ').trim();
      return { ...c, label: names({ label }, people) ? `${c.role} ${c.when}` : label };
    }) } };
  }
  return out;
}

function reduceKinds(kinds, opts) {
  const out = { ...kinds };
  for (const kind of PEOPLE_KINDS) if (out[kind]) out[kind] = { ...out[kind], rows: [], peopleHidden: true };
  // A shift's pay rate is one person's pay: it goes for everyone here. The name stays for a role that runs the schedule.
  for (const kind of SCHEDULE_KINDS) {
    if (!out[kind]) continue;
    const rows = (out[kind].rows || []).map(({ name, rate: _r, ...r }) => { void _r; return opts.schedule && name != null ? { ...r, name } : r; });
    out[kind] = opts.schedule ? { ...out[kind], rows } : { ...out[kind], peopleHidden: true, rows };
  }
  const t = out.toast?.rows?.[0];
  if (t) {
    const { exceptions: _e, ...rows } = t.rows || {};
    const { staffShifts: _s, ...toast } = t.toast || {};
    void _e; void _s;
    if (toast.voidWeeks) toast.voidWeeks = weeksOnly(toast.voidWeeks);
    out.toast = { ...out.toast, peopleHidden: true, rows: [{ ...t, peopleHidden: true, rows, toast }, ...out.toast.rows.slice(1)] };
  }
  return out;
}

/**
 * A dataset and its inputs with every person's rows removed and the room's
 * totals kept. `opts.schedule`: the viewer runs the schedule, so names stay on
 * schedule rows (the shifts input and the draft schedule's changes).
 */
export function reducePeople(base, inputs = {}, opts = {}) {
  const full = applyInputs(base, inputs || {});
  const rooms = Object.fromEntries(Object.entries(base.rooms || {}).map(([id, room]) => [id, reduceRoom(room, full.rooms[id], opts)]));
  const ins = Object.fromEntries(Object.entries(inputs || {}).map(([id, kinds]) => [id, reduceKinds(kinds || {}, opts)]));
  return { base: { ...base, rooms }, inputs: ins };
}

/** The parts of a reduced room that change when its inputs do, for a save's reply (the browser keeps the rest of the base it loaded). */
export function peoplePatch(base) {
  return Object.fromEntries(Object.entries(base.rooms || {}).filter(([, r]) => r.peopleHidden).map(([id, r]) => [id, { staff: r.staff, staffTotals: r.staffTotals, staffSet: r.staffSet, overtimeWorked: r.overtimeWorked ?? null, voidFixed: r.levers?.voidFixed ?? null }]));
}

/** Put a save reply's patch onto the base a browser holds. */
export function withPeoplePatch(base, patch) {
  if (!patch || !base?.rooms) return base;
  const rooms = { ...base.rooms };
  for (const [id, p] of Object.entries(patch)) {
    const r = rooms[id];
    if (!r?.peopleHidden) continue;
    const levers = r.levers ? { ...r.levers } : r.levers;
    if (levers) { if (p.voidFixed) levers.voidFixed = p.voidFixed; else delete levers.voidFixed; }
    const { overtimeWorked: _ot, ...kept } = r;
    void _ot;
    rooms[id] = { ...kept, staff: p.staff, staffTotals: p.staffTotals, staffSet: p.staffSet, ...(p.overtimeWorked ? { overtimeWorked: p.overtimeWorked } : {}), levers };
  }
  return { ...base, rooms };
}
