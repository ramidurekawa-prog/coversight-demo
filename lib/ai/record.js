/**
 * The decision record: one shape for every call Coversight makes, on every
 * lever, so calls can be compared across restaurants.
 *
 * Each record says what the situation was (the kind of place, its size and
 * state, the month), which lever the call was on, what was estimated, what
 * happened to it (tested and how it ended, or set aside) and what was
 * measured. Money is kept as a share of the room's weekly sales, never as
 * dollars, so restaurants of different sizes can be compared and no record
 * gives away what a restaurant takes.
 *
 * Two forms:
 *  - `decisionRecords()` the room's own full records (with the call's title),
 *    for the room itself.
 *  - `shareable()` the same records with everything that could name the
 *    restaurant, its people or its dishes removed. Only this form ever leaves
 *    the group, and only when the owner has said yes (`network.share`).
 *
 * Each record also says whether the change was really made (`exec`, from
 * lib/ai/evidence.js): 'confirmed' when the data shows it, 'not_seen',
 * 'contradicted' or 'waiting' when it does not, and 'unknown' when no data can
 * show it or nothing ties the call to an approved task. A record written
 * before the field existed has none and is read as 'unknown'.
 *
 * Pure. Built from the casebook (lib/ai/casebook.js), which is built from the
 * room's proofs, test windows and call log: nothing here invents a figure.
 */
import { endingOf } from './casebook.js';
import { EVIDENCE_STATES, execOf } from './evidence.js';

export const RECORD_VERSION = 'record-1';

/** The kinds of place Coversight knows. A room with no `format` in its profile is full service. */
export const FORMATS = {
  full_service: 'Full-service restaurant',
  bar: 'Bar',
  quick_service: 'Counter service',
  pizza: 'Pizza and slices',
  cafe: 'Coffee shop',
};
export const formatOf = (profile) => (profile?.format && FORMATS[profile.format] ? profile.format : 'full_service');

/**
 * Levers that set prices. Their records never leave the group: pooling what
 * competitors charge to suggest prices is the kind of sharing antitrust law
 * forbids, so menu and delivery-price learning stays inside each restaurant
 * until a lawyer has signed off (docs/NETWORK.md).
 */
export const PRIVATE_LEVERS = ['Menu', 'Channels'];

/**
 * The kind of move a call was, in a few standard words per lever, so a cut at
 * one restaurant is compared with a cut at another, not with a new start time.
 * Read from the call's own title; anything else is 'other'.
 */
const KINDS = [
  ['add', /\b(add|extra|another|one more)\b/i],
  ['cut', /\b(trim|cut|reduce|drop|fewer|less|send .* home|early out)\b/i],
  ['move', /\b(move|shift|start|push|pull|back to|later|earlier)\b/i],
  ['par', /\b(par|prep|batch|order|reorder|stock)\b/i],
  ['price', /\b(price|raise|charge|\$\d)/i],
  ['policy', /\b(rule|policy|approval|limit|cap|check)\b/i],
];
/** The standard words for a kind of move. */
export const MOVE_KINDS = [...KINDS.map(([k]) => k), 'other'];
export const moveKind = (title) => (KINDS.find(([, re]) => re.test(String(title || ''))) || ['other'])[0];

/** Yearly sales bands (from the room's week × 52). Wide on purpose: a band never points at one restaurant. */
export const SIZE_BANDS = [
  { id: 's1', max: 750_000, label: 'Under $750k a year' },
  { id: 's2', max: 1_500_000, label: '$750k to $1.5M a year' },
  { id: 's3', max: 3_000_000, label: '$1.5M to $3M a year' },
  { id: 's4', max: Infinity, label: 'Over $3M a year' },
];
const bandOf = (yearly) => (Number.isFinite(yearly) && yearly > 0 ? SIZE_BANDS.find((b) => yearly < b.max).id : null);
export const bandIndex = (id) => SIZE_BANDS.findIndex((b) => b.id === id);

/** Weekly net sales of the room in view, the base every share is taken of. */
const weekNet = (d) => (Number.isFinite(d?.week?.net) && d.week.net > 0 ? d.week.net : null);

/**
 * The situation a call was made in: what kind of place, how big, which state.
 * No name, address, city or seat count: those, put together, could point at one room.
 * @param {any} d a derived room
 */
export function situationOf(d) {
  const net = weekNet(d);
  return { industry: 'restaurant', format: formatOf(d?.profile), size: bandOf(net ? net * 52 : NaN), state: String(d?.profile?.state || '').toUpperCase().slice(0, 2) || null };
}

/** A dollar figure a week as a share of weekly sales, to four places (0.0123 = 1.23%). */
const shareOf = (v, net) => (Number.isFinite(v) && net ? Math.round((v / net) * 1e4) / 1e4 : null);
const monthOf = (iso) => (typeof iso === 'string' && /^\d{4}-\d{2}/.test(iso) ? iso.slice(0, 7) : null);
/** How a result was measured, in two kinds: against matched services that did not change, or before and after only. */
const designOf = (method) => (/matched|control|difference|vs\s+\d/i.test(String(method || '')) ? 'matched' : method ? 'before_after' : null);

/**
 * The room's own decision records: every call of this room's consultants that
 * went to a test, then every logged call a person set aside.
 * @param {any} d a derived room
 * @param {any} book casebook() for the room
 * @param {{ tasks?: any[] }} [ctx] the group's task rows, to say whether each change was made (`exec`)
 */
export function decisionRecords(d, book, { tasks = [] } = {}) {
  const made = (x) => execOf({ ...x, roomId: d.id }, tasks, { room: d.room });
  const net = weekNet(d);
  const situation = situationOf(d);
  const tested = (book?.cases || []).filter((c) => c.room === d.id && c.lever).map((c) => {
    const e = endingOf(c.outcome);
    return {
      v: RECORD_VERSION, lever: c.lever, kind: moveKind(c.title), title: c.title, situation, month: monthOf(c.since),
      done: 'tested', ending: e.open ? 'open' : c.outcome,
      est: shareOf(c.est, net),
      measured: e.result && !e.noRead ? { point: shareOf(c.point, net), lo: shareOf(c.lo, net), hi: shareOf(c.hi, net) } : null,
      design: designOf(c.method), heldWeeks: c.heldWeeks || 0, exec: made(c),
    };
  });
  const lever = Object.fromEntries((book?.consultants || []).map((k) => [k.topic, k.lever]));
  const aside = (book?.consultants || []).flatMap((k) => k.calls?.list || []).filter((c) => c.state === 'aside' && lever[c.topic]).map((c) => ({
    v: RECORD_VERSION, lever: lever[c.topic], kind: moveKind(c.title), title: c.title, situation, month: monthOf(c.at),
    done: 'set_aside', ending: null, est: null, measured: null, design: null, heldWeeks: 0, exec: 'unknown',
  }));
  return [...tested, ...aside];
}

/** Every field a shared record may carry. Anything else (a title, a name, a dollar figure, an id) is dropped. `exec` leaves only as one of EXEC_STATES. */
/**
 * The wording an owner said yes to when they turned on sharing (How We Work, "Restaurants like yours"; docs/PRIVACY.md).
 * Saved with the choice. Bump it when what is pooled, or what the owner is told about it, changes materially:
 * a yes given to older wording then stops counting until the owner says yes again.
 */
export const SHARE_TERMS = 'share-terms-1';

export const SHARED_FIELDS = ['v', 'lever', 'kind', 'situation', 'month', 'done', 'ending', 'est', 'measured', 'design', 'heldWeeks', 'exec'];
const SHARED = SHARED_FIELDS;

/** The only words `exec` may hold (lib/ai/evidence.js). */
export const EXEC_STATES = EVIDENCE_STATES;
/** A record's `exec` as one of the standard words: anything else, or none (an older record), is 'unknown'. */
export const execState = (r) => (EXEC_STATES.includes(r?.exec) ? r.exec : 'unknown');
/**
 * Was the change made, as far as anything shows? False only when a task says
 * it was not: approved and not made yet, marked done with nothing in the data,
 * or marked done while the data shows otherwise. 'unknown' (no data can show
 * it) is not a no: most changes are made by hand and leave no trace to check.
 */
export const notMade = (r) => ['waiting', 'not_seen', 'contradicted'].includes(execState(r));

/**
 * The records as they may leave the group: the allowed fields only, and never
 * a price-setting lever's.
 * @param {any[]} records from decisionRecords()
 */
export function shareable(records) {
  return (records || []).filter((r) => r && !PRIVATE_LEVERS.includes(r.lever)).map((r) => Object.fromEntries(SHARED.filter((k) => r[k] !== undefined).map((k) => [k, k === 'situation' ? { industry: r.situation?.industry ?? null, format: r.situation?.format ?? null, size: r.situation?.size ?? null, state: r.situation?.state ?? null } : k === 'exec' ? execState(r) : r[k]])));
}
