/**
 * The tables consultant: when the room runs out of tables, how long tables
 * stay, how fast they reset, who sits where, and how bookings and walk-ins
 * arrive. Written to lib/ai/consult/contract.js the way purchasing.js is. Pure.
 *
 * It reads the Tables page's own model first (lib/data/page/throughput.js:
 * tablesModel and tablesMove, the one source for every table figure; a
 * hand-entered floor or wait count passed in ctx is read the same way the
 * page reads it), and the Kitchen speed page's own model beside it
 * (lib/data/page/kitchen.js kitchenPage), because a table that stays long on
 * a full night is often waiting on food. It asks only what the records cannot
 * say (where guests wait when the kitchen data is silent, how many walk out,
 * reservations and how they are paced, whether tables join, the bar), and
 * lays out the choices in the order an experienced operator tries them: the
 * kitchen when it runs late on the full stretch, a count of who leaves before
 * any money is claimed, the seating rule, and only then the service steps.
 *
 * It says the scale out loud: a room that ran full only a few short stretches
 * has a filling problem, not a turning problem, and is told so. Busy tables are
 * compared with the room's own usual stay, never with its quickest quarter.
 * Minutes a table sat empty are not called a slow reset: the model cannot tell
 * a dirty table from nobody waiting. What the person says in their own words
 * counts: guests walking out leads to a count, and "we can't rush people"
 * takes the service-steps choice off the table.
 *
 * Guest experience comes first. Quiet hours are never rushed, a faster turn
 * is worth money only on full stretches where someone waited, and that money
 * counts as $0 until a waitlist or a hand count shows guests leaving. On the
 * sample the seatings and waits are modeled from the room's own table times,
 * and the floor is a sample layout until the manager enters theirs.
 */
import { money } from '../../data/model.js';
import { kitchenPage } from '../../data/page/kitchen.js';
import { DAY_NAME, PLAN_RESET_MIN, WINDOW_DAYS, hourRange, tablesModel, tablesMove } from '../../data/page/throughput.js';

const $ = (n) => money(Math.round(n));
const low = (s) => String(s || '').toLowerCase();
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const WORDS = [
  /\btables?\b/, /\bturn(s|ing)? (the )?tables?\b/, /\bturn ?times?\b/, /\btable turns?\b/, /\bseat(s|ed|ing)?\b/, /\bwait ?list\b/, /\bwaits?\b(?! staff)/,
  /\bwalk[- ]?(ins?|aways?|outs?)\b/, /\breservations?\b/, /\bbookings?\b/, /\bopen ?table\b|\bresy\b|\btock\b/, /\bhost( stand)?\b/,
  /\bfull room\b|\broom (is |gets |was )?full\b/, /\bpacing\b|\bpace (the|our) /, /\bpre-?bus(s)?(ing)?\b|\bbussers?\b/, /\bthroughput\b/,
  /\b(two|four|six)-?tops?\b/, /\bparty size/, /\bfloor plan\b/, /\bcovers per seat\b/, /\breset(ting)? (the )?tables?\b/, /\bcamp(s|ing|ers)?\b/, /\bwait(ing)? (at|by) the (door|host|bar)\b/,
];

/**
 * Pushback inside a yes or a no ("no, we can't rush people"): the reply is not
 * an answer to a yes-or-no question, so it is asked again. Read on the
 * engine's cleaned text (lower case, punctuation gone, apostrophes kept).
 */
const OBJ = "(?!.*\\b(can'?t|cannot|won'?t|wont|because|cuz|rush\\w*|hurry\\w*)\\b)";
const yesAt = (more = '') => new RegExp(`^(yes|yeah|yep|yup|sure|we do${more})\\b${OBJ}`);
const noAt = () => new RegExp(`^(no|nope|nah)\\b${OBJ}`);
/** A plain "not sure". A hedge alone ("kinda", "i guess") is left to the engine, which reads it as a shrug only when nothing else matched. */
const UNSURE = [/\b(not sure|don'?t know|dont know|no idea|unsure|depends|idk|dunno|no clue|not really sure|hard to say)\b/];
/** Words that make an answer too loose for the notebook: it is used in this conversation only. */
const HEDGE = /\b(idk|dunno|maybe|i guess|kinda|kind of|sort of|i think|probably|not sure|honestly|a third|a quarter|half|(mostly|mainly) walk)\b/;
const OBJ_RE = new RegExp(`\\b(can'?t|cannot|won'?t|wont|because|rush\\w*)\\b`);
/** A lasting note only from a tap or a plain answer: never from a hedge or pushback. */
const plainly = (text) => !text || !(HEDGE.test(low(text)) || OBJ_RE.test(low(text)));

/** Guests walking out, in the person's own words. */
const WALKOUT = /\b(walk(ed|s|ing)? (out|away|off)|walk[- ]?(outs?|aways?)|(they|people|guests|customers|folks|parties) (leave|left|bail|bailed|give up|gave up|go elsewhere)|leav(e|es|ing) (without|before)|left without|brutal|give up waiting|gave up waiting)\b/;
const heardWalk = (ctx) => WALKOUT.test(low(ctx?.heard));
/** The person will not hurry guests: in what they just said, the notebook, or an answer in this thread. */
const NO_RUSH = /\b((can'?t|cant|cannot|won'?t|wont|never|don'?t|dont|do not|will not|not going to) (ever )?(rush|hurry|push)\w*|no rushing|fine dining|tasting menu)\b/;
function noRush(ctx = {}, slots = {}) {
  const said = [ctx.heard, ...(ctx.notes || []).map((n) => n?.text), ...(ctx.facts || []).filter((f) => String(f?.id || '').startsWith('told:')).map((f) => f.text), ...Object.values(slots || {})];
  return said.some((s) => NO_RUSH.test(low(s)));
}

/** The floor the conversation reads: the derived room's, or the page's own model with the manager's saved floor and wait count. */
const memo = new WeakMap();
export function tablesView(d, ctx = {}) {
  const floor = Array.isArray(ctx.floor) ? ctx.floor : [];
  const waits = Array.isArray(ctx.waits) ? ctx.waits : [];
  if (!(floor.length || waits.length) || !d?.room) return d?.tables || { ready: false, why: 'Tables needs dine-in checks with a table number.', source: null };
  const hit = memo.get(d);
  if (hit && hit.floor === ctx.floor && hit.waits === ctx.waits) return hit.v;
  const v = tablesModel(d.room, { floor, waits });
  memo.set(d, { floor: ctx.floor, waits: ctx.waits, v });
  return v;
}

const busy = (v) => !!(v?.ready && v.full?.window > 0 && v.full.stretch);
const whenOf = (v) => (v?.full?.stretch ? `${DAY_NAME[v.full.stretch.dow]} ${hourRange(v.full.stretch.from, v.full.stretch.to)}` : null);
const dayOf = (v) => (v?.full?.stretch ? DAY_NAME[v.full.stretch.dow] : 'busy night');
const claimOf = (v) => (v?.source === 'toast' ? 'obs' : 'mod');
const nameOf = (d) => d?.profile?.short || d?.profile?.name || 'The room';
const TOP = { 2: 'two-tops', 4: 'four-tops', 6: 'six-tops', 8: 'eight-tops' };
const OUTCOME = { inconclusive: 'too small to tell', verified: 'it worked', reversed: 'it did not hold', testing: 'still running', directional: 'it leaned the right way, not proven', limited: 'it worked only in part', data: 'waiting on data' };
/** The manager's own count of who waited (the page's `throughput.waits`, inside the model's window), summed as the model sums it; null when none. */
const handCount = (v) => {
  const w = v?.handWaits || [];
  if (!w.length) return null;
  return { waiting: w.reduce((s, x) => s + (x.waiting || 0), 0), left: w.reduce((s, x) => s + (x.left || 0), 0), nights: new Set(w.map((x) => x.date)).size, rows: w.length };
};
const testsOf = (d) => (d?.proofs || []).filter((p) => p.lever === 'Throughput');

/** Busy tables against the room's own usual stay (like with like), in minutes; null when either is missing. */
const longerBy = (v) => (v?.kpis?.turnAtBusy != null && v.kpis.turn != null ? v.kpis.turnAtBusy - v.kpis.turn : null);

/**
 * The scale gate. A room that ran full at most FEW.lastWeek short stretches
 * last week, with few waits in its window (modeled, or a hand count with
 * nobody leaving), has a filling problem, not a turning problem.
 */
const FEW = { lastWeek: 1, waitsPerWeek: 2, waitShare: 0.004 };
const WEEKS = WINDOW_DAYS / 7;
/* Few waits for the room's size: at most 0.4% of its seatings waited (about two a week on 84 seats), so a bigger room is held to the same bar. */
const fewWaitsFor = (v) => (v.kpis.waited || 0) <= Math.max(FEW.waitsPerWeek * WEEKS, FEW.waitShare * (Number(v.seatings) || 0));
export function fewFull(v) {
  if (!busy(v) || v.full.lastWeek > FEW.lastWeek) return false;
  const hc = handCount(v);
  if (hc) return hc.left === 0;
  if (v.waitsSource === 'modeled') return fewWaitsFor(v);
  return v.full.window <= FEW.lastWeek * WEEKS;
}
/** Waits the model saw are few (or none were seen): "my records only show a few waits". */
const fewWaits = (v) => v?.waitsSource === 'modeled' && fewWaitsFor(v);
/** Guests walking out, said now or answered in this thread. */
const walked = (ctx, slots) => heardWalk(ctx) || ['few', 'many'].includes(slots?.left);
/** Filling, not turning: the scale gate, unless the person says many guests walk out. */
const filling = (v, ctx, slots) => fewFull(v) && !heardWalk(ctx) && slots?.left !== 'many';

/** The Kitchen speed page's own model for this room (the kitchen consultant reads the same one). */
const kmemo = new WeakMap();
function kitchenOf(d) {
  if (!d || typeof d !== 'object') return null;
  if (kmemo.has(d)) return kmemo.get(d);
  let P = null;
  try {
    const feed = (d.feeds || []).find((f) => f.name === 'Kitchen display') || null;
    P = d.room ? kitchenPage(d.room, { proofs: d.proofs || [], feed, roomId: d.id || 'room' }) : null;
  } catch { P = null; }
  kmemo.set(d, P);
  return P;
}

/**
 * The kitchen running late on the same hours the room runs full, from the
 * Kitchen speed page's model: only when that page marks the kitchen as
 * drifting (its own "watch") and a late hour falls on the full stretch.
 */
export function kitchenLate(d, v) {
  if (!busy(v)) return null;
  const P = kitchenOf(d);
  if (!P || P.locked || !P.broken) return null;
  const st = v.full.stretch;
  const hours = (P.late || []).filter((c) => c.dow === st.dow && c.hour >= st.from && c.hour <= st.to);
  if (!hours.length) return null;
  return { hours, late: P.late.length, of: P.busyHours, target: P.target, station: P.jam?.name ? low(P.jam.name) : null };
}
const stationOf = (late) => (late?.station ? `the ${late.station}` : 'the kitchen');

/** The host-stand note: who sits where on busy nights. The person sends it. */
export function hostDraft(d, v, slots = {}) {
  const room = d?.profile?.name || 'our restaurant';
  const join = slots.combine === 'yes' || slots.combine === 'some';
  return {
    to: 'the host team',
    subject: `Seating on ${dayOf(v)}s`,
    body: `Hi team,\n\nWhen we get full on ${whenOf(v) || 'busy nights'}, small parties have been landing at big tables, so the next big party waits.\n\n- Seat twos at two-tops first, even if a bigger table is free.\n- Keep the four- and six-tops for parties that fill them.\n${join ? '- For a four with no four-top free, push two two-tops together.\n' : ''}- If a couple asks for the booth, offer it once the rush is over.\n\nGuests come first: nobody is moved once they are seated.\n\nThanks,\n${d?.profile?.gm || 'The manager'}, ${room}`,
  };
}

/**
 * The floor-team note for quick resets when someone is waiting. The person
 * sends it. It carries no "empty minutes" figure: the records cannot tell a
 * slow reset from nobody waiting, so the team is never blamed for an empty room.
 */
export function resetDraft(d, v) {
  const room = d?.profile?.name || 'our restaurant';
  return {
    to: 'the floor team',
    subject: `Quick resets on ${dayOf(v)}s`,
    body: `Hi team,\n\nOn ${whenOf(v) || 'busy nights'}, when guests are waiting at the door, a table that is still being cleared keeps them standing. When someone is waiting, let's have the table ready within ${PLAN_RESET_MIN} minutes.\n\n- Clear plates as each guest finishes, not all at the end.\n- Keep set-ups ready at the station before the rush.\n- Once a check is paid and someone is waiting, resetting that table comes next.\n- One person owns resets during the rush.\n\nThis is about the empty table, not the full one: nobody gets rushed out.\n\nThanks,\n${d?.profile?.gm || 'The manager'}, ${room}`,
  };
}

/** The host-team note on pacing bookings over the full stretch. No cap figure: the room sets it. */
export function paceDraft(d, v, slots = {}) {
  const room = d?.profile?.name || 'our restaurant';
  return {
    to: 'the host team',
    subject: `Booking pace for ${whenOf(v) || 'busy nights'}`,
    body: `Hi team,\n\nOn ${whenOf(v) || 'busy nights'} the room fills up all at once, so the door, the floor and the kitchen get hit together.\n\n- ${slots.pace === 'cap' ? 'Lower our booking cap for each fifteen-minute slot on that stretch a little.' : 'Set a cap on how many tables can book in each fifteen-minute slot on that stretch.'} Start with what the kitchen can fire at once.\n- When a slot is full, offer the slot before or after.\n- Keep a few tables for walk-ins.\n- If the kitchen says it is backed up, slow the seating, even with tables free.\n\nWe will look at it again after a couple of ${dayOf(v)}s.\n\nThanks,\n${d?.profile?.gm || 'The manager'}, ${room}`,
  };
}

/** The host-team note asking for a tally of who waited and who left, for rooms whose waits nobody counts. */
export function countDraft(d) {
  const room = d?.profile?.name || 'our restaurant';
  return {
    to: 'the host team',
    subject: 'Counting who waits',
    body: `Hi team,\n\nOn our busy nights, please keep a tally each hour at the host stand: how many parties waited for a table, and how many left without sitting.\n\nA sheet by the stand is fine. I will add it each night. It shows whether we are losing guests at the door, which our checks can't.\n\nThanks,\n${d?.profile?.gm || 'The manager'}, ${room}`,
  };
}

export const throughput = {
  area: 'throughput',
  page: 'throughput',
  topics: ['seats', 'kitchen'],
  name: 'tables and turns',

  matches(message) {
    const q = low(message);
    const hits = WORDS.filter((w) => w.test(q)).length;
    return Math.min(1, hits * 0.5);
  },

  facts(d, ctx = {}) {
    const v = tablesView(d, ctx);
    const F = (id, text, claim, extra = {}) => ({ id: `tables:${id}`, topic: 'seats', label: 'Tables', go: 'throughput', text, ...(claim ? { claim } : {}), ...extra });
    const out = [];
    testsOf(d).forEach((p, i) => out.push(F(`test:${i}`, `You tested "${p.title}" on Tables: ${OUTCOME[p.outcome] || 'no clear result'}. ${p.reason || ''}`.trim(), null)));
    if (!v?.ready) return out;
    const k = v.kpis;
    const c = claimOf(v);
    const name = nameOf(d);
    const w = whenOf(v);
    out.push(F('full', v.full.window
      ? `${name} ran full (9 of every 10 tables seated) for ${v.full.window} fifteen-minute stretches in the last 4 weeks, ${v.full.lastWeek} of them last week${w ? `, mostly ${w}` : ''}.`
      : `${name} never ran out of tables in the last 4 weeks.`, c));
    out.push(F('use', `Seats were in use ${k.seatUse}% of open hours and tables ${k.tableUse}%. Each table turned ${k.turnsPerTable} times a meal, and the average party stayed ${k.turn} minutes.`, c));
    if (k.turnAtBusy != null) {
      const by = longerBy(v);
      out.push(F('turn', `At busy times (3 of every 4 tables seated, or someone waiting) tables stay ${k.turnAtBusy} minutes${by > 0 ? `, ${by} minutes longer than your usual ${k.turn}` : `, about your usual ${k.turn}`}.`, c));
    }
    if (k.reset != null) out.push(F('reset', `At busy times a table sat empty about ${k.reset} minutes between guests. That includes time nobody was waiting, so it is not all slow resets. Coversight's call: when someone is waiting, have the table ready within ${PLAN_RESET_MIN} minutes.`, c));
    const late = kitchenLate(d, v);
    if (late) out.push(F('kitchen', `On ${w}, when your room runs full, the kitchen runs late too: ${late.late} of ${late.of} busy dinner hours went over the ${late.target} minute ticket goal${late.station ? `, and the ${late.station} holds the most late tickets` : ''}.`, c, { topic: 'kitchen' }));
    if (k.smallOnBig || k.waitedOpen) out.push(F('fit', `When the room was full, ${k.smallOnBig} parties sat at a table with 2 or more empty seats.${k.waitedOpen ? ` ${k.waitedOpen} parties waited while a table was free, because it was too small.` : ''}`, 'mod'));
    const sizes = {};
    for (const t of v.tables || []) sizes[t.seats] = (sizes[t.seats] || 0) + 1;
    const mix = Object.entries(sizes).sort((a, b) => a[0] - b[0]).map(([s, n]) => `${n} ${TOP[s] || `${s}-seat tables`}`);
    out.push(F('floor', `Your floor${v.floorSource === 'hand' ? '' : v.floorSource === 'guessed' ? ' (guessed from the biggest party each table held)' : ' (a sample layout until you enter your own)'} has ${v.nTables} tables and ${v.seats} seats: ${list(mix)}.`, v.floorSource === 'hand' ? 'obs' : 'mod'));
    const total = (v.bySize || []).reduce((s, x) => s + x.parties, 0);
    if (total) {
      const small = (v.bySize || []).filter((x) => x.guests <= 2).reduce((s, x) => s + x.parties, 0);
      const big = (v.bySize || []).filter((x) => x.guests >= 5).reduce((s, x) => s + x.parties, 0);
      out.push(F('party', `In the last 4 weeks ${small} of ${total} parties were 1 or 2 guests, and ${big} were 5 or more.`, c));
    }
    const hc = handCount(v);
    if (v.waitsSource === 'modeled') out.push(F('waits', `About ${k.waited} parties waited for a table in the last 4 weeks, ${k.waitMin} minutes on average. These waits are modeled from your table times, not counted, so they can miss guests who left.`, 'mod'));
    else if (!hc) out.push(F('waits', 'Nobody has counted who waited yet. Toast records who sat down, not who waited at the door.', null));
    if (hc) out.push(F('count', `Your hand count: ${hc.waiting} parties waited and ${hc.left} left without sitting, over ${plural(hc.nights, 'night')}.`, 'obs'));
    const m = tablesMove(v);
    if (m) out.push(F('worth', `If busy tables moved quicker on ${m.when}, the most it could add is about ${$(v.ceilingWeek)} a week, from guests who waited then. It counts as $0 until a waitlist or a hand count shows guests leaving.`, 'est'));
    return out;
  },

  diagnose(d, ctx = {}) {
    const v = tablesView(d, ctx);
    const findings = [];
    const needs = [];
    const walk = heardWalk(ctx);
    if (!v?.ready) {
      needs.push('Dine-in checks with a table number, from Toast');
      needs.push('A count of who waited and who left on your busiest nights');
      const nd = { id: 'no-data', title: 'No table times yet', say: 'I can not see your tables yet. I need dine-in checks with a table number from Toast.', detail: 'With them I can see when you run out of tables and how long each table stays. Who waited at the door still needs a count or a waitlist.', cites: ['inputs'], needs: needs[0] };
      if (walk) {
        const wf = { id: 'walkout', title: 'Guests walking out', say: 'You see guests walking out. I can not see your tables yet, so let us count who leaves first.', detail: nd.detail, cites: ['throughput'], needs: needs[1] };
        return { findings: [wf, nd], lead: wf, clear: true, needs };
      }
      findings.push(nd);
      return { findings, lead: findings[0], clear: true, needs };
    }
    const k = v.kpis;
    const w = whenOf(v);
    const m = tablesMove(v);
    const by = longerBy(v);
    const hc = handCount(v);
    const late = kitchenLate(d, v);
    const fill = filling(v, ctx, {});
    let lead = null;

    // What the person said comes first: guests walking out is the record this consultant lacks.
    if (walk) {
      lead = {
        id: 'walkout', title: `Guests walking out on ${dayOf(v)}s`,
        say: hc
          ? `You see guests walking out. Your hand count: ${hc.waiting} parties waited and ${hc.left} left without sitting.`
          : `You see guests walking out on ${busy(v) ? `${dayOf(v)}s` : 'busy nights'}. ${fewWaits(v) ? 'My records only show a few waits, so let us count them.' : 'My records can not see who left, so let us count them.'}`,
        detail: v.waitsSource === 'modeled'
          ? `About ${k.waited} parties waited in the last 4 weeks, ${k.waitMin} minutes on average. That is modeled from your table times and may be undercounting. A tally at the host stand shows who left.`
          : 'Toast records who sat down, not who waited or left. A tally at the host stand shows who left.',
        cites: ['throughput'],
      };
      findings.push(lead);
    }
    if (busy(v) && late && !fill) {
      const kf = {
        id: 'kitchen-first', title: `The kitchen runs late when the room is full on ${w}`,
        say: `Tables stay longer on busy ${dayOf(v)}s, and ${stationOf(late)} runs late at the same hours. Food first, then tables.`,
        detail: `${late.late} of ${late.of} busy dinner hours went over the ${late.target} minute ticket goal.${by > 0 ? ` At busy times tables stay ${k.turnAtBusy} minutes, ${by} longer than your usual ${k.turn}.` : ''}`,
        cites: ['throughput', 'kitchen'],
      };
      findings.push(kf);
      lead = lead || kf;
    }
    if (fill) {
      const lw = v.full.lastWeek ? `, ${v.full.lastWeek} of them last week` : ', none of them last week';
      const ff = {
        id: 'filling', title: 'A filling problem, not a turning problem',
        say: `You ran full only ${v.full.window} short stretches in 4 weeks${lw}. Tables are not what holds you back: filling the quiet hours is.`,
        detail: `Seats were in use ${k.seatUse}% of open hours.${v.waitsSource === 'modeled' ? ` About ${k.waited} parties waited, ${k.waitMin} minutes on average, modeled from your table times.` : ''}${late ? ` When you do fill up, ${stationOf(late)} runs late, so food comes first.` : ''}`,
        cites: ['throughput'],
      };
      findings.push(ff);
      lead = lead || ff;
    } else if (m && by > 0) {
      const sf = {
        id: 'slow', title: `Busy tables stay longer than usual on ${w}`,
        say: `Your room fills up mostly on ${w}. Then tables stay ${k.turnAtBusy} minutes, ${by} longer than your usual ${k.turn}.`,
        detail: `Seats were in use ${k.seatUse}% of open hours, so most of the week a quicker table adds nothing. On that stretch it could add about ${$(v.ceilingWeek)} a week at most, and counts as $0 until someone counts guests leaving.`,
        stake: { value: v.ceilingWeek, unit: 'a week', claim: 'est' }, cites: ['throughput'],
      };
      findings.push(sf);
      lead = lead || sf;
    } else if (busy(v) && k.turnAtBusy != null && k.goal != null) {
      const pf = { id: 'pace-ok', title: 'Busy nights turn at a good pace', say: `Your room fills up mostly on ${w}, and tables already move well then. If it is not broken, we do not fix it.`, detail: `At busy times tables stay ${k.turnAtBusy} minutes${by > 0 ? `, ${by} longer than your usual ${k.turn}` : `, about your usual ${k.turn}`}.`, cites: ['throughput'] };
      findings.push(pf);
      lead = lead || pf;
    } else if (busy(v)) {
      needs.push('More table times, to set your own pace goal');
      const gf = { id: 'no-goal', title: 'Not enough table times for a goal', say: `Your room fills up mostly on ${w}. I need more table times before I can tell if tables stay too long.`, cites: ['throughput'], needs: 'More table times, to set your own pace goal' };
      findings.push(gf);
      lead = lead || gf;
    } else {
      const qf = { id: 'quiet', title: 'You always had a free table', say: 'You never ran out of tables in the last 4 weeks. A faster turn adds nothing, so let guests take their time.', detail: `Seats were in use ${k.seatUse}% of open hours.`, cites: ['throughput'] };
      findings.push(qf);
      lead = lead || qf;
    }
    if (busy(v) && !fill && k.reset != null && k.reset > PLAN_RESET_MIN) findings.push({ id: 'empty', title: 'Tables sit empty between guests', say: `Tables sat empty about ${k.reset} minutes between guests at busy times. I can not tell if that is a slow reset or nobody waiting.`, cites: ['throughput'] });
    if (busy(v) && k.smallOnBig > 0) findings.push({ id: 'fit', title: 'Small parties at big tables', say: `When you were full, ${plural(k.smallOnBig, 'small party', 'small parties')} sat at bigger tables. Seating twos at two-tops first keeps the big tables for big parties.`, detail: k.waitedOpen ? `${k.waitedOpen} parties waited while a table was free, because it was too small.` : '', cites: ['throughput'] });
    if (hc && lead?.id !== 'walkout') findings.push({ id: 'count', title: 'Your count of who waited', say: `Your hand count: ${hc.waiting} parties waited and ${hc.left} left without sitting.`, cites: ['throughput'] });
    if (v.waitsSource === 'modeled') findings.push({ id: 'waits', title: 'Who waited is modeled', say: `About ${k.waited} parties waited for a table in the last 4 weeks, ${k.waitMin} minutes on average. That is modeled from your table times, not counted.`, cites: ['throughput'] });
    else if (!hc) findings.push({ id: 'waits', title: 'Nobody counts who waits', say: 'I can not see who waited at the door. Toast records who sat down, not who waited.', cites: ['throughput'], needs: 'A count of who waited and who left on your busiest nights' });
    testsOf(d).slice(0, 1).forEach((p) => findings.push({ id: 'test', title: 'Your last tables test', say: `You tested a tables change before. The result: ${OUTCOME[p.outcome] || 'no clear result'}.`, detail: `"${p.title}". ${p.reason || ''}`.trim(), cites: ['proof'] }));
    if (!hc) needs.push('A count of who waited and who left on your busiest nights');
    if (v.floorSource !== 'hand') needs.push('Your own floor plan: each table and its seats');
    if (v.source === 'sample') needs.push('Your own table times from Toast checks with a table number');
    if (!fill) needs.push('How you take bookings and how many per slot');
    return { findings: lead ? [lead, ...findings.filter((f) => f !== lead)] : findings, lead, clear: !m || fill || !!late, needs: [...new Set(needs)] };
  },

  questions(d, ctx = {}, slots = {}) {
    const v = tablesView(d, ctx);
    const k = v?.kpis || {};
    const w = whenOf(v);
    const ready = !!v?.ready;
    const hot = !ready || busy(v);
    const kitchen = slots.door === 'kitchen';
    const late = ready ? kitchenLate(d, v) : null;
    const fill = ready && filling(v, ctx, slots);
    const hc = ready ? handCount(v) : null;
    const left = {
      id: 'left', ask: `On ${w ? `busy ${dayOf(v)}s` : 'your busiest nights'}, how many parties walk out when there is a wait?`,
      why: 'If guests leave, quicker tables are worth real money. If nobody leaves, there is nothing to win at the door. My records can not see who left.',
      answers: [
        { id: 'none', label: 'Hardly any', words: [noAt(), /\b(none|nobody|no one|rarely|hardly( any| ever)?|almost none|never)\b/] },
        { id: 'few', label: 'A few', words: [/\b(a few|few|a couple|couple|one or two|handful|not many|once in a while|sometimes|some)\b/, /\b[12]\b/] },
        { id: 'many', label: 'A lot', words: [/\b(lots|a lot|a ton|tons|loads|many|dozens?|plenty|several|all the time|every (night|week|friday|saturday)|constantly)\b/, /\b([3-9]|\d{2,})\b/] },
        { id: 'unsure', label: 'Not sure', words: UNSURE },
      ],
      free: false, skipIf: !hot || !!hc,
    };
    const all = [
      {
        id: 'door', ask: `On ${w ? `busy ${dayOf(v)}s` : 'your busiest nights'}, where do guests wait most: at the door for a table, or at the table for food?`,
        why: `${ready && longerBy(v) > 0 ? 'Tables stay longer when you are busy. ' : ''}If the wait is the food, faster tables only pile more tickets on the kitchen. Then the fix is in the kitchen.`,
        answers: [
          { id: 'door', label: 'At the door', words: [/\b(at the )?door\b/, /\bfor a table\b/, /\bhost( stand)?\b/, /\bwait ?list\b/, /\blobby\b/, /\boutside\b/, /\bentrance\b/] },
          { id: 'kitchen', label: 'At the table, for food', words: [/\bfood\b/, /\bkitchen\b/, /\btickets?\b/, /\bthe line\b/, /\bfor (their |the )?(food|meals?|entrees?)\b/] },
          { id: 'both', label: 'Both', words: [/\bboth\b/, /\beverywhere\b/] },
          { id: 'unsure', label: 'Not sure', words: UNSURE },
        ],
        // The kitchen's own ticket times answer it when they run late on the full stretch.
        free: true, skipIf: (ready && !busy(v)) || !!late || fill,
      },
      {
        id: 'book', ask: 'Do you take reservations?',
        why: 'Bookings can be paced so the rush does not land at once. A walk-in room needs honest wait quotes instead.',
        answers: [
          { id: 'yes', label: 'Yes, mostly bookings', words: [yesAt(), /\b(mostly|mainly|almost all|all) (bookings|reservations|booked)\b/] },
          { id: 'some', label: 'Some, plus walk-ins', words: [/\b(some|a few|half|a third|a quarter|sometimes|on weekends|weekends|both|mix(ed)?)\b/, /\bwalk[- ]?ins? too\b/, /\bplus walk[- ]?ins?\b/, /\band walk[- ]?ins?\b/, /\b(mostly|mainly) walk[- ]?ins?\b/, /\bwalk[- ]?ins? (mostly|mainly)\b/, /\b(open ?table|resy|tock|yelp)\b/] },
          { id: 'no', label: 'Walk-ins only', words: [noAt(), /\bno (reservations|bookings)\b/, /\bwalk[- ]?ins? only\b/, /\bonly walk[- ]?ins?\b/, /\bfirst come\b/, /\bdon'?t (take|do) (reservations|bookings)\b/] },
        ],
        free: false, skipIf: !hot || fill, lasting: true,
        note: (a, text) => (!plainly(text) ? null : a === 'yes' ? 'We mostly take reservations' : a === 'some' ? 'We take reservations and walk-ins' : a === 'no' ? 'We take walk-ins only' : null),
      },
      {
        id: 'pace', ask: 'Do you cap how many tables can book in each fifteen-minute slot?',
        why: 'A cap per slot spreads the rush, so the door, the floor and the kitchen are not hit all at once.',
        answers: [
          { id: 'cap', label: 'Yes, we cap it', words: [yesAt(), /\bcap(ped|s)?\b/, /\blimit(ed|s)?\b/] },
          { id: 'open', label: 'No cap', words: [noAt(), /^not really\b(?! sure)/, /\bno (cap|limit)\b/, /\bdon'?t (cap|limit)\b/, /\bany ?time\b/, /\bas many as\b/] },
          { id: 'unsure', label: 'Not sure', words: UNSURE },
        ],
        free: false, skipIf: !hot || fill || !['yes', 'some'].includes(slots.book), lasting: true,
        note: (a, text) => (!plainly(text) ? null : a === 'cap' ? 'We cap bookings per slot' : a === 'open' ? 'We do not cap bookings per slot' : null),
      },
      {
        id: 'combine', ask: 'Can you push tables together for bigger parties?',
        why: 'If tables move, more two-tops give you room to join them for fours. If they are fixed, it is about who sits where.',
        answers: [
          { id: 'yes', label: 'Yes, easily', words: [yesAt('|we can'), /\beasily\b/] },
          { id: 'some', label: 'Some of them', words: [/\b(some|a few|a couple)\b/] },
          { id: 'no', label: 'No, they are fixed', words: [noAt(), /\bfixed\b/, /\bbooths?\b/, /\bbolted\b/, /\bcan'?t\b/] },
        ],
        free: false, skipIf: !ready || !busy(v) || kitchen || !(k.smallOnBig > 0 || k.waitedOpen > 0), lasting: true,
        note: (a, text) => (!plainly(text) && !/\b(fixed|booths?|bolted)\b/.test(low(text)) ? null : a === 'yes' ? 'Our tables can be pushed together' : a === 'some' ? 'Some of our tables can be pushed together' : a === 'no' ? 'Our tables are fixed' : null),
      },
      {
        id: 'bar', ask: 'Do you seat walk-ins at the bar for dinner?',
        why: 'Bar seats are the quickest way to take a walk-in single or two without a table.',
        answers: [
          { id: 'yes', label: 'Yes, full menu', words: [yesAt(), /\bfull menu\b/, /\bdinner\b/] },
          { id: 'drinks', label: 'Drinks only', words: [/\bdrinks?\b/, /\bjust (a )?drinks?\b/] },
          { id: 'no', label: 'No bar seats', words: [noAt(), /\bno bar\b/] },
        ],
        free: false, skipIf: !ready || !busy(v) || kitchen || fill || slots.book === 'yes', lasting: true,
        note: (a, text) => (!plainly(text) ? null : a === 'yes' ? 'We serve the full menu at the bar' : a === 'drinks' ? 'Our bar is drinks only' : a === 'no' ? 'We have no bar seats' : null),
      },
    ];
    // Guests walking out, said in their own words: how many comes first. Otherwise it waits behind the rest.
    const ordered = heardWalk(ctx) ? [left, ...all] : [...all, left];
    return ordered.filter((q) => !q.skipIf);
  },

  options(d, ctx = {}, slots = {}) {
    const v = tablesView(d, ctx);
    const out = [];
    const said = slots.door;
    const kitchen = said === 'kitchen';
    const k = v?.kpis || {};
    const late = v?.ready ? kitchenLate(d, v) : null;
    const walk = walked(ctx, slots);
    const kitchenSay = kitchen
      ? 'The wait is the food, so faster tables would only pile more tickets on the line. Let us look at kitchen speed first.'
      : said === 'both'
        ? 'Guests wait at both ends. The food side comes first, since faster tables would only pile more tickets on the line.'
        : late
          ? `${stationOf(late).replace(/^t/, 'T')} runs late on ${whenOf(v)}, the same hours the room is full. Let us look at kitchen speed first.`
          : 'Let us check ticket times on your busy stretch first. It tells us if the wait is the food.';
    const kitchenOpt = {
      id: 'kitchen', title: kitchen ? 'Fix the kitchen before the tables' : 'Check kitchen speed before the tables',
      say: kitchenSay,
      tradeoff: 'Tables stay as they are for now. Pacing the seating still helps both.',
      effort: 'this week', risk: { level: 'low', why: 'Nothing changes for guests until we know where the line backs up.' },
      act: { kind: 'go', page: 'kitchen' }, handoff: { area: 'kitchen' }, proves: 'Kitchen speed shows how long tickets take on your busy nights.', testable: false,
      chosen: { metric: 'kitchen' },
    };
    const countOpt = (before) => ({
      id: 'count', title: 'Have the host count who waits and who leaves',
      say: 'A tally at the host stand each busy hour: who waited for a table and who left.',
      tradeoff: 'A count by hand misses some. Even a rough one beats a guess.',
      effort: 'a few minutes', risk: { level: 'low', why: 'Counting changes nothing for guests.' },
      act: { kind: 'email', ...countDraft(d) }, proves: 'Your count on the Tables page shows who waited and who left. That turns the estimate into a real figure.', testable: false,
      chosen: { metric: 'counted', before },
    });
    if (!v?.ready) {
      if (['kitchen', 'both'].includes(said)) out.push(kitchenOpt);
      out.push({
        id: 'connect', title: 'Send your table checks from Toast',
        say: 'Dine-in checks with a table number show when each table sat and how long it stayed.',
        tradeoff: 'Toast does not record who waited at the door. That still needs a count or a waitlist.',
        effort: 'today', risk: { level: 'low', why: 'It only reads what your POS already keeps.' },
        act: { kind: 'go', page: 'inputs' }, proves: 'The Tables page fills in with your own table times.', testable: false,
        chosen: { metric: 'ready', before: 0 },
      });
      out.push({ ...countOpt(0), proves: 'Once you add the count, I can say whether you lose guests at the door.' });
      return out;
    }
    const m = tablesMove(v);
    const w = whenOf(v);
    const hc = handCount(v);
    const counted = hc?.rows || 0;
    const keep = (busyRoom) => ({
      id: 'keep', title: 'Keep tables unhurried',
      say: busyRoom ? 'Tables are not what holds you back, so nobody needs rushing. Keep the pace guests like.' : 'You never ran out of tables, so nobody needs rushing. Keep the pace guests like.',
      tradeoff: 'If guests leave at the door, your checks can not show it. A count on a few busy nights would.',
      effort: 'a few minutes', risk: { level: 'low', why: 'Nothing changes for guests.' },
      act: { kind: 'go', page: 'throughput' }, proves: 'The Tables page shows if the room starts filling up.', testable: false,
      chosen: { metric: 'full', before: v.full.window },
    });
    if (!busy(v)) {
      out.push(keep(false));
      out.push({ ...countOpt(counted), title: 'Count who waits on your busiest night' });
      return out;
    }
    const fitOpt = () => {
      const join = slots.combine === 'yes' || slots.combine === 'some';
      return {
        id: 'fit', title: join ? 'Seat twos at two-tops, and join tables for fours' : 'Seat twos at two-tops first',
        say: 'Hold the big tables for big parties when you are full. It is a host rule, not new furniture.',
        tradeoff: v.floorSource === 'hand' ? 'A couple may want the booth. Offer it once the rush is over.' : 'Your floor here is a sample layout. Enter your own tables on the Tables page, or this read is a guess.',
        effort: 'a few minutes', risk: { level: 'low', why: 'Nobody waits longer: twos still sit at once when a two-top is free.' },
        act: { kind: 'email', ...hostDraft(d, v, slots) }, proves: 'Small parties at big tables when full, on the Tables page, goes down.', testable: false,
        chosen: { metric: 'smallOnBig', before: k.smallOnBig },
      };
    };
    const hasFit = !kitchen && (k.smallOnBig > 0 || k.waitedOpen > 0);
    const foodFirst = ['kitchen', 'both'].includes(said) || (!!late && said !== 'door');
    if (foodFirst || said === 'unsure') out.push(kitchenOpt);

    // A filling problem: count, keep, and the free seating rule. Nothing that hurries anyone.
    if (filling(v, ctx, slots)) {
      if (!hc) out.push(countOpt(counted));
      if (hasFit) out.push(fitOpt());
      out.push(keep(true));
      return out;
    }

    if (m && longerBy(v) > 0 && !foodFirst && !noRush(ctx, slots)) out.push({
      id: 'hold-turn', title: `Tighten the service steps on ${w}`,
      say: 'Take the order soon after guests sit, fire courses on time, offer dessert promptly, and have the check ready the moment they ask. Only on that stretch: quiet hours stay unhurried.',
      tradeoff: 'Guests who feel rushed do not come back. Nobody gets the check before they ask for it.',
      stake: { value: v.ceilingWeek, unit: 'a week', claim: 'est' }, effort: 'today', risk: { level: 'medium', why: 'It touches how guests feel. Done badly it costs more than it gains.' },
      act: { kind: 'go', page: 'throughput', goId: m.id }, proves: `Your table times on the next ${dayOf(v)}s, against the ones before. It is money only once a count shows guests leaving.`, testable: true,
      chosen: { metric: 'turnAtBusy', before: k.turnAtBusy },
    });
    if (k.reset != null && k.reset > PLAN_RESET_MIN) out.push({
      id: 'reset', title: `Have a table ready within ${PLAN_RESET_MIN} minutes when someone waits`,
      say: 'Pre-bus as guests finish, keep set-ups ready, and have one person own resets in the rush.',
      tradeoff: `Tables sat empty about ${k.reset} minutes between guests, but some of that was nobody waiting. Count who waits first, or this may fix nothing.${m ? ` It is part of the same ${$(v.ceilingWeek)} a week, not on top of it.` : ''}`,
      effort: 'today', risk: { level: 'low', why: 'Guests never feel it: the table is already empty.' },
      act: { kind: 'email', ...resetDraft(d, v) }, proves: 'The Tables page shows minutes empty between guests at busy times. Compare it after a couple of busy nights.', testable: false,
      chosen: { metric: 'reset', before: k.reset },
    });
    if (hasFit) out.push(fitOpt());
    if (['yes', 'some'].includes(slots.book)) {
      const tried = testsOf(d)[0];
      out.push({
        id: 'pace', title: slots.pace === 'cap' ? `Lower the booking cap on ${w}` : `Cap bookings per slot on ${w}`,
        say: 'Spread bookings so the door, the floor and the kitchen are not hit at once. Offer the slot before or after.',
        tradeoff: `You will turn down some bookings at the most popular time.${tried ? ` Your last tables test was ${OUTCOME[tried.outcome] || 'unclear'}, so give this enough busy nights.` : ' Most guests take the slot next to it.'}`,
        effort: 'today', risk: { level: 'medium', why: 'Turning bookings away hurts if the slots next to it do not fill.' },
        act: { kind: 'email', ...paceDraft(d, v, slots) }, proves: 'Fewer parties waiting on the full stretch, in your hand count or a waitlist.', testable: false,
        chosen: { metric: v.kpis.waited != null ? 'waited' : 'counted', before: v.kpis.waited != null ? v.kpis.waited : counted },
      });
    }
    if (!hc && slots.book !== 'no') out.push(countOpt(counted));
    if (slots.book !== 'yes') out.push({
      id: 'quote', title: 'Quote honest waits and count who leaves',
      say: ['yes', 'drinks'].includes(slots.bar) ? 'Quote a wait a little longer than you expect, take a phone number, and offer the bar. Count who leaves.' : 'Quote a wait a little longer than you expect and take a phone number. Count who walks away.',
      tradeoff: 'A long quote can send some guests away. A short one that runs over loses them for good.',
      effort: 'today', risk: { level: 'low', why: 'Counting changes nothing for guests, and an honest quote keeps their trust.' },
      act: { kind: 'go', page: 'throughput', goId: 'waits' }, proves: 'Your count on the Tables page shows who waited and who left. That turns the estimate into a real figure.', testable: false,
      chosen: { metric: 'counted', before: counted },
    });
    return out;
  },

  recommend(options, slots = {}, d = null, ctx = {}) {
    const has = (id) => options.some((o) => o.id === id);
    const v = d ? tablesView(d, ctx) : null;
    const late = v?.ready ? kitchenLate(d, v) : null;
    if (has('kitchen') && slots.door === 'kitchen') return { id: 'kitchen', why: 'The wait is the food. Faster tables would only make the kitchen wait longer.' };
    if (has('kitchen') && slots.door === 'both') return { id: 'kitchen', why: 'Guests wait at both ends. Start with the food: quicker tables would only pile more on the line.' };
    if (walked(ctx, slots)) {
      if (has('count')) return { id: 'count', why: 'You see guests walking out, and my records can not count them. A count shows what it really costs you.' };
      if (has('quote')) return { id: 'quote', why: 'You see guests walking out. Honest quotes keep some, and counting who leaves shows what it costs.' };
    }
    if (has('kitchen') && late && slots.door !== 'door') return { id: 'kitchen', why: `Let us see if it is the food first: ${stationOf(late)} runs late on ${dayOf(v)}s.` };
    if (has('connect')) return { id: 'connect', why: 'Without table times I would be guessing. Your checks are the place to start.' };
    if (has('count') && slots.left === 'unsure') return { id: 'count', why: 'Nobody knows how many walk out yet. A count for a couple of busy nights settles it.' };
    if (has('keep')) return { id: 'keep', why: busy(v) ? 'Tables are not what holds you back, so the best move here is no move.' : 'You always had a free table, so the best move is no move.' };
    if (has('pace') && slots.book === 'yes') return { id: 'pace', why: 'You book most tables, so spreading the bookings is the root fix. It eases the door and the kitchen together.' };
    if (has('quote') && slots.book === 'no') return { id: 'quote', why: 'You take walk-ins, so the money only shows once someone counts who leaves. Honest quotes keep the rest.' };
    if (has('count')) return { id: 'count', why: 'Your waits are modeled, not counted. A tally for a couple of busy nights shows if the rest is worth doing.' };
    if (has('reset')) return { id: 'reset', why: 'It frees tables without hurrying anyone. Try it before asking guests to move faster.' };
    if (has('fit')) return { id: 'fit', why: 'It is a seating rule, so it costs nothing and nobody feels rushed.' };
    if (has('quote')) return { id: 'quote', why: 'Counting who leaves is what turns an estimate into money you can trust.' };
    if (has('kitchen')) return { id: 'kitchen', why: 'Ticket times tell us if the wait is the food. That is the cheapest thing to rule out.' };
    if (has('hold-turn')) return { id: 'hold-turn', why: 'It is the one change left, and only on your full stretch.' };
    return options[0] ? { id: options[0].id, why: 'It is the quickest of these to do.' } : null;
  },

  followUp(d, ctx = {}, slots = {}, chosen = null) {
    const v = tablesView(d, ctx);
    const metric = chosen?.metric;
    if (!metric) return { say: 'Nothing to check yet. Pick a choice and I will watch your tables for it.', check: { status: 'unknown', proves: 'tables' } };
    if (metric === 'kitchen') return { say: 'That one is with the kitchen now. Ask me about kitchen speed and I will read the ticket times.', act: { kind: 'go', page: 'kitchen' }, check: { status: 'unknown', proves: 'kitchen' } };
    if (metric === 'ready') {
      return v?.ready
        ? { say: 'Your table times are in. Ask me again and I will read them from the start.', check: { status: 'worked', proves: 'tables' } }
        : { say: 'No table times yet. Once your Toast checks with a table number come in, I will read them.', act: { kind: 'go', page: 'inputs' }, check: { status: 'waiting', proves: 'tables' } };
    }
    if (!v?.ready) return { say: 'I can not see your table times any more. Add your latest checks and I will look again.', act: { kind: 'go', page: 'inputs' }, check: { status: 'unknown', proves: 'tables' } };
    const k = v.kpis;
    if (metric === 'counted') {
      const hc = handCount(v);
      if (hc && hc.rows > (Number(chosen.before) || 0)) return { say: `Your count is in: ${hc.waiting} parties waited and ${hc.left} left without sitting.`, detail: 'Now the money behind faster tables can be counted, not just estimated.', check: { status: 'worked', proves: 'count', now: hc.waiting }, reopen: true };
      return { say: 'No count yet. Add a busy night on the Tables page and I will read it.', act: { kind: 'go', page: 'throughput', goId: 'waits' }, check: { status: 'waiting', proves: 'count' } };
    }
    if (metric === 'full') {
      const was = Number(chosen.before) || 0;
      if (v.full.window > was) return { say: `Your room is running out of tables more often, mostly on ${whenOf(v)}. Let us look at it again.`, check: { status: 'worse', proves: 'tables' }, reopen: true };
      return { say: busy(v) ? 'No more full stretches than before. Nothing to change.' : 'Still a free table every hour. Nothing to change.', check: { status: 'worked', proves: 'tables' } };
    }
    const SAY = {
      turnAtBusy: (n) => `Tables at busy times now stay ${n} minutes.`,
      reset: (n) => `Tables now sit empty about ${n} minutes between guests at busy times.`,
      smallOnBig: (n) => `When full, ${plural(n, 'small party', 'small parties')} sat at bigger tables.`,
      waited: (n) => `About ${n} parties waited for a table in the last 4 weeks.`,
    };
    const now = k[metric];
    const was = Number(chosen.before);
    if (!SAY[metric] || now == null || !Number.isFinite(was)) return { say: 'I can not read that one from your tables yet. Tell me how it went.', check: { status: 'unknown', proves: 'tables' } };
    const sample = v.source === 'sample' ? ' These table times are a sample, so they move only when your own checks come in.' : '';
    if (now < was) return { say: `It worked. ${SAY[metric](now)}`, detail: `Keep it on busy nights only.${metric === 'turnAtBusy' ? ' It counts as money once a count shows fewer guests leaving.' : ''}`, check: { status: 'worked', proves: 'tables', metric, before: was, now } };
    if (now > was) return { say: `It went the wrong way. ${SAY[metric](now)}`, detail: 'Talk it through at the next pre-shift huddle, or try another choice.', act: { kind: 'go', page: 'throughput' }, check: { status: 'worse', proves: 'tables', metric, before: was, now } };
    return { say: `No change yet. ${SAY[metric](now)}`, detail: `Give it a couple of ${dayOf(v)}s.${sample}`, check: { status: 'waiting', proves: 'tables', metric, before: was, now } };
  },
};

export default throughput;
