/**
 * Make every week teach it something: for each move, the test that would show
 * what it did here, proposed by default.
 *
 * When a move changes a lever whose data is kept by the day (SWITCHBACK_LEVERS
 * in lib/data/switchback-room.js), the default is an alternating-day test: the
 * change runs on some days and not on matching days, picked ahead of time
 * (lib/data/switchback.js). Otherwise a lever the casebook knows is tested the
 * usual way, by a test window against matched weeks ('matched'), and a move
 * that changes no lever (a feed fix, a look at the register) has no test
 * ('none').
 *
 * Rules:
 *  - It only proposes. Nothing here saves a plan or starts a test: a person
 *    starts it from Proof (the 'brain.switchback' action key), as today.
 *  - The proposal passes the same rules the server holds for a saved plan
 *    (server/actions.ts 'brain.switchback' schema and guardSwitchback): an id
 *    of word characters and dashes up to 40, a title up to 200, a first day
 *    after the last day in the data and after today, 2 to 8 weeks, at least one
 *    open day. It is a Monday, so every weekday gets the same number of weeks.
 *  - A result is Causal; it books only once it finishes verified (server/proof.ts bookSwitchbacks).
 *    The only dollars here are the smallest change the test could see
 *    (switchbackPower().weekly, Modeled from past days), never a saving.
 *  - No clock and no Math.random: `today` is passed in, and the seed is a hash
 *    of the room, the lever and the first day, so the same proposal comes back
 *    every time it is worked out.
 *
 * Pure.
 */
import { CONSULTANTS } from './casebook.js';
import { fnv1a32 } from './train/dataset.js';
import { LEVER_METRIC, dailySeries, dataEnd } from '../data/readers.js';
import { MAX_WEEKS, MIN_WEEKS, SWITCHBACK_BILLABLE } from '../data/switchback.js';
import { SWITCHBACK_LEVERS, switchbackPower } from '../data/switchback-room.js';

export const TEST_PLAN_VERSION = 'test-plan-1';
/** Weeks a proposed alternating-day test runs: two pairs of each open weekday. */
export const DEFAULT_WEEKS = 4;
/** Plans the server keeps per room ('brain.switchback' holds at most this many). */
export const SAVED_MAX = 6;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const msOf = (iso) => Date.parse(`${iso}T12:00:00Z`);
const isoOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const validDay = (x) => typeof x === 'string' && ISO.test(x) && Number.isFinite(msOf(x)) && isoOf(msOf(x)) === x;

/** The casebook lever name a move's topic belongs to, or null. */
const consultantOf = (topic) => CONSULTANTS.find((c) => c.topic === topic) || null;

/**
 * The LEVER_METRIC key a move would be read by. Labor is server-hours above
 * what covers needed, unless the move is about overtime. A lever with no daily
 * or weekly reading (stock, kitchen) has none.
 */
const LEVER_KEY = { Labour: 'labour', Controls: 'void_comp', Menu: 'menu_margin', Throughput: 'turns', Purchasing: 'supplier', Channels: 'delivery' };
function leverKeyOf(move, consultant) {
  if (!consultant) return null;
  if (consultant.lever === 'Labour' && /overtime/i.test(String(move?.title || ''))) return 'overtime';
  return LEVER_KEY[consultant.lever] || null;
}

/** A look, a count or a note to someone is not a change to a lever, so there is nothing to test. */
const LOOK = /^\s*(look|check|spot-count|count|review|read|ask|talk|bring)\b/i;

/**
 * Weekdays (0 = Sunday) the room had a reading on in at least 3 of the last 4
 * weeks of its data. Covers by the day first; when the room keeps none, the
 * lever's own daily metric (`metric`), as the Proof form does. A closed day
 * (services 0) is no reading.
 * @param {any} room an applied room (d.room)
 * @param {{ seedNow?: string, own?: boolean, metric?: string }} [opts]
 * @returns {number[]} sorted
 */
export function openWeekdays(room, { seedNow, own = false, metric } = {}) {
  if (!room) return [];
  const end = dataEnd(room, seedNow);
  if (!validDay(end)) return [];
  const read = (m) => dailySeries(room, m, { seedNow, own }).filter((r) => r && validDay(r.date) && Number.isFinite(r.value) && r.services !== 0);
  let rows = read('covers');
  if (!rows.length && metric && metric !== 'covers') rows = read(metric);
  const weeks = new Map();
  for (const r of rows) {
    const back = Math.round((msOf(end) - msOf(r.date)) / DAY_MS);
    if (back < 0 || back >= 28) continue;
    const wd = new Date(msOf(r.date)).getUTCDay();
    if (!weeks.has(wd)) weeks.set(wd, new Set());
    weeks.get(wd).add(Math.floor(back / 7));
  }
  return [...weeks].filter(([, w]) => w.size >= 3).map(([wd]) => wd).sort((a, b) => a - b);
}

/**
 * The first Monday strictly after both today and the last day in the room's
 * data: the server refuses a plan that starts on a day the data already holds
 * or on a day already gone. Null without a valid today (there is no clock here).
 * @param {any} room @param {{ today: string, seedNow?: string, own?: boolean }} opts
 */
export function nextStart(room, { today, seedNow } = {}) {
  if (!validDay(today)) return null;
  const end = room ? dataEnd(room, seedNow) : null;
  const from = [today, validDay(end) ? end : null].filter(Boolean).sort().at(-1);
  let ms = msOf(from) + DAY_MS;
  while (new Date(ms).getUTCDay() !== 1) ms += DAY_MS;
  return isoOf(ms);
}

/** The plan's seed: 8 hex characters from the room, the lever and the first day. Deterministic. */
export function seedFor(roomId, lever, start) {
  return fnv1a32(`${TEST_PLAN_VERSION}:${roomId}:${lever}:${start}`).toString(16).padStart(8, '0');
}

const base = { claim: 'Causal', books: false, starts: 'person' };

/**
 * The test that would show what a move did here.
 * @param {any} move a move (lib/ai/moves.js): id, topic, title
 * @param {any} d a derived room (its `room` is read, as Proof reads CV_DS.rooms[id])
 * @param {{ today: string, seedNow?: string, own?: boolean, running?: any[] }} opts
 *   `running` the room's saved 'brain.switchback' list
 * @returns {{ design: 'switchback'|'matched'|'none', why: string, moveId: string|null, title: string, lever: string|null,
 *   proposal?: { id: string, lever: string, title: string, start: string, weeks: number, openDays: number[], seed: string },
 *   power?: any, claim: 'Causal', books: false, starts: 'person' }}
 */
export function testDesignFor(move, d, { today, seedNow, own = false, running = [] } = {}) {
  const title = String(move?.title || '').trim().slice(0, 200);
  const moveId = move?.id ? String(move.id) : null;
  const consultant = consultantOf(move?.topic);
  // The demand layer's moves (lib/data/demand.js) change who comes in certain hours, which no daily lever metric reads yet.
  if (consultant && /(^|:)demand:/.test(String(move?.checkId || moveId || ''))) {
    return { design: 'matched', why: 'This runs in chosen hours only, so a test compares guests in those hours on weeks with it to matched weeks without it.', moveId, title, lever: consultant.lever, ...base };
  }
  if (!consultant || LOOK.test(title)) {
    return { design: 'none', why: 'This does not change a lever, so there is nothing to test.', moveId, title, lever: null, ...base };
  }
  const lever = leverKeyOf(move, consultant);
  const matched = (why) => ({ design: 'matched', why, moveId, title, lever: lever || consultant.lever, ...base });
  const room = d?.room ?? null;
  const saved = (Array.isArray(running) ? running : []).filter((p) => p && typeof p === 'object');
  if (!lever || !SWITCHBACK_LEVERS.includes(lever)) {
    return matched('This lever is not kept by the day, so a test compares weeks with the change to matched weeks without it.');
  }
  if (saved.some((p) => p.lever === lever && !p.stoppedAt)) {
    return matched('An alternating-day test on this lever is already planned or running, so this one would be tested against matched weeks.');
  }
  if (saved.length >= SAVED_MAX) return matched('This room already keeps as many alternating-day plans as it can.');
  const spec = LEVER_METRIC[lever];
  const openDays = openWeekdays(room, { seedNow, own, metric: spec.metric });
  let start = nextStart(room, { today, seedNow });
  if (!room || !start || !openDays.length) return matched('There are not enough recent days in the data to plan days on and off.');
  // An id a stopped plan already holds is never reused: the next Monday gets a new one.
  const taken = new Set(saved.map((p) => p.id));
  let seed = seedFor(d?.id ?? room.id, lever, start);
  for (let k = 0; k < 8 && taken.has(`sb-${seed}`); k++) {
    start = isoOf(msOf(start) + 7 * DAY_MS);
    seed = seedFor(d?.id ?? room.id, lever, start);
  }
  if (taken.has(`sb-${seed}`)) return matched('There is no free day to plan a new test on yet.');
  /* Sized to the move: the fewest weeks (from DEFAULT_WEEKS up to MAX_WEEKS, in pairs of weeks) that catch a change
     the size of the move's weekly stake CATCH_RATE of the time. When even MAX_WEEKS can't, the plan says so (short). */
  const stake = move?.stake && Number.isFinite(move.stake.value) && move.stake.value > 0 && /week/.test(String(move.stake.unit || '')) ? move.stake.value : null;
  let weeks = Math.min(MAX_WEEKS, Math.max(MIN_WEEKS, DEFAULT_WEEKS));
  let power = switchbackPower(room, { lever, weeks, openDays, seedNow, own });
  if (!power) return matched('There are not enough past days to size an alternating-day test, so a test compares matched weeks.');
  if (stake != null && Number.isFinite(power.weekly)) {
    while (power.weekly > stake && weeks < MAX_WEEKS) {
      const next = switchbackPower(room, { lever, weeks: Math.min(MAX_WEEKS, weeks + 2), openDays, seedNow, own });
      if (!next) break;
      weeks = Math.min(MAX_WEEKS, weeks + 2); power = next;
    }
    power = { ...power, stake, short: power.weekly > stake };
  }
  return {
    design: 'switchback',
    why: 'This change can run on some days and not on others, and your data is kept by the day.',
    moveId, title, lever,
    proposal: { id: `sb-${seed}`, lever, title: title || spec.label, start, weeks, openDays, seed },
    power,
    ...base,
    billable: SWITCHBACK_BILLABLE,
  };
}

/** What Sous says about a design, in plain words. */
export function testPlanSay(design) {
  switch (design?.design) {
    case 'switchback':
      return {
        say: 'I would test this on alternating days: on some days and not on matching days, picked ahead of time. It shows what the change did here. It books nothing.',
        todo: 'Start the test from Proof when you are ready. You start it, not me.',
      };
    case 'matched':
      return {
        say: 'I would test this against matched weeks that did not change. Nothing counts as saved until that test verifies it.',
        todo: 'Make the change when you are ready. A test then measures it.',
      };
    default:
      return { say: 'This is not a change to a lever, so there is nothing to test.', todo: 'Do it when it suits you. Nothing needs testing.' };
  }
}

const dollars = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const inWords = (iso) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;

/**
 * The Sous fact for the tests that could teach this week. Null when no move
 * has an alternating-day test to propose. Dollars only as the smallest change
 * a test could see, Modeled, never as a saving.
 * @param {ReturnType<typeof testDesignFor>[]} designs
 */
export function testPlanFact(designs) {
  const sb = (Array.isArray(designs) ? designs : []).filter((x) => x?.design === 'switchback' && x.proposal);
  if (!sb.length) return null;
  const lines = sb.map((x) => {
    const p = x.proposal;
    const days = p.openDays.map((n) => DAY_NAMES[n]).join(', ');
    const see = x.power?.claim === 'mod' && Number.isFinite(x.power.weekly)
      ? ` It catches a change of about ${dollars(x.power.weekly)} a week or more, 4 times in 5 (Modeled from your past days, not a saving).${x.power.short ? ' That is bigger than this change is expected to be, so even this long a test may miss it.' : ''}`
      : x.power ? ` It catches a change of about ${x.power.perDay} ${x.power.unit.replace('/wk', '')} a day or more, 4 times in 5.` : '';
    return `"${p.title}": ${p.weeks} weeks from ${inWords(p.start)}, on ${days}.${see}`;
  });
  const { say, todo } = testPlanSay(sb[0]);
  return {
    id: 'test:alternating', topic: 'track', label: 'Tests that teach every week', go: 'proof',
    text: `I can test ${sb.length === 1 ? 'one change' : `${sb.length} changes`} on alternating days. ${lines.join(' ')} The result is Causal: it is booked only if the change wins on its days and the guardrails hold. You start each test, not me.`,
    say, todo,
  };
}
