/**
 * Manager edits are lessons. When a person changes a call before they take it
 * (six servers to five, a prep amount, a par), the change and the one-tap
 * reason are kept, and once the same change has been made the same way often
 * enough, Sous starts from what the person changes it to.
 *
 *  - `addEdit()` the log ('brain.edits'): newest first, capped, one entry per
 *    call and field per day (a later edit that day replaces it)
 *  - `editStats()` per area, kind of move and field: how often it went down or
 *    up, the median change and the reasons (a "just this once" edit never teaches)
 *  - `editLesson()` / `editedStart()` the lesson and the number Sous starts from
 *  - `editFact()` says it in plain words for Sous
 *
 * A price is always the person's: Sous never starts from a learned price.
 * The values stay in this room: they are never pooled and never part of a
 * decision record or a shared record. Pure, no clock: `now` is passed in.
 */
import { MOVE_KINDS } from './record.js';
import { signalName } from './signals.js';

export const EDITS_VERSION = 'edits-1';
/** How many edits the log keeps, newest first. */
export const EDITS_MAX = 200;
/** Edits of one kind and field (not counting "just this once") before Sous learns anything from them. */
export const EDIT_MIN = 3;
export const EDIT_FIELDS = ['servers', 'hours', 'price', 'prep', 'par', 'other'];
export const EDIT_REASONS = ['busier', 'slower', 'short_staffed', 'cost', 'quality', 'one_off', 'other'];
export const EDIT_REASON_LABEL = {
  busier: 'Expect it busier',
  slower: 'Expect it slower',
  short_staffed: 'Short on staff',
  cost: 'Too costly',
  quality: 'Quality or guests',
  one_off: 'Just this once',
  other: 'Other',
};
/** Reasons that never teach: the person said it was a one-time change. */
export const ONE_OFF = ['one_off'];
/** Fields Sous may start from a learned number on. Never a price. */
export const START_FIELDS = ['servers', 'hours', 'prep', 'par'];
/**
 * Where a learned start is actually shown today, by "topic:field": the staffing
 * call's time choice (components/screens/staffing.jsx ShiftCall, startOption()).
 * Only these lessons say Sous starts from them; every other lesson is kept in
 * mind and says so, until a call of its kind carries that number.
 */
export const SHOWN_STARTS = ['labor:hours'];
/** The step each field's start is rounded to: hours to a quarter hour, counts to whole units. */
export const START_STEP = { servers: 1, hours: 0.25, prep: 1, par: 1 };
/** The limits the saved entry is held to (the Wire's zod schema for 'brain.edits' says the same). */
export const EDIT_LIMITS = { id: 120, topic: 40, note: 80 };
/** Share of the edits that must go one way before it is a lesson. */
export const EDIT_LEAN = 2 / 3;

const TOPIC = /^[\w-]+$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const keyOf = (topic, kind, field) => `${topic}:${kind}:${field}`;
const r2 = (n) => Math.round(n * 100) / 100;
const median = (list) => {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/**
 * Is this a well-formed edit? The same rules the saved key holds to: a call id
 * (1 to 120 characters), an area, a known kind of move, field and reason, two
 * different non-negative numbers, an optional short note and room day.
 * @param {any} e
 */
export function editOk(e) {
  if (!e || typeof e !== 'object') return false;
  if (typeof e.id !== 'string' || !e.id || e.id.length > EDIT_LIMITS.id) return false;
  if (typeof e.topic !== 'string' || !TOPIC.test(e.topic) || e.topic.length > EDIT_LIMITS.topic) return false;
  if (!MOVE_KINDS.includes(e.kind) || !EDIT_FIELDS.includes(e.field) || !EDIT_REASONS.includes(e.reason)) return false;
  if (!Number.isFinite(e.from) || !Number.isFinite(e.to) || e.from < 0 || e.to < 0 || e.from === e.to) return false;
  if (e.note !== undefined && (typeof e.note !== 'string' || e.note.length > EDIT_LIMITS.note)) return false;
  if (e.day !== undefined && (typeof e.day !== 'string' || !ISO_DAY.test(e.day))) return false;
  return true;
}

const dayOf = (e) => (ISO_DAY.test(e?.day) ? e.day : String(e?.at || '').slice(0, 10));

/**
 * Add one edit to the log, newest first, capped at EDITS_MAX. One entry per
 * call and field per day: a later edit that day replaces the earlier one.
 * Returns the same array when the edit is not well formed (including when
 * nothing changed, from === to).
 * @param {any[]} log the saved 'brain.edits'
 * @param {{ id: string, topic: string, kind: string, field: string, from: number, to: number, reason: string, note?: string, day?: string }} edit
 * @param {number} now
 */
export function addEdit(log, edit, now) {
  const list = Array.isArray(log) ? log : [];
  if (!editOk(edit) || !Number.isFinite(now)) return list;
  const next = {
    id: edit.id, topic: edit.topic, kind: edit.kind, field: edit.field, from: edit.from, to: edit.to, reason: edit.reason,
    ...(edit.note ? { note: edit.note } : {}), ...(edit.day ? { day: edit.day } : {}), at: new Date(now).toISOString(),
  };
  const day = dayOf(next);
  const rest = list.filter((e) => !(e?.id === next.id && e?.field === next.field && dayOf(e) === day));
  return [next, ...rest].slice(0, EDITS_MAX);
}

/**
 * What the edits add up to, keyed "topic:kind:field". "Just this once" edits
 * are left out. `medianRatio` is the median of to / from (null when every
 * edit started from zero); `medianDelta` the median of to − from.
 * @param {any[]} log
 * @returns {Record<string, { topic: string, kind: string, field: string, n: number, down: number, up: number, medianFrom: number, medianTo: number, medianRatio: number|null, medianDelta: number, reasons: Record<string, number> }>}
 */
export function editStats(log) {
  const by = {};
  for (const e of Array.isArray(log) ? log : []) {
    if (!editOk(e) || ONE_OFF.includes(e.reason)) continue;
    (by[keyOf(e.topic, e.kind, e.field)] ??= []).push(e);
  }
  const out = {};
  for (const [k, list] of Object.entries(by)) {
    const reasons = {};
    for (const e of list) reasons[e.reason] = (reasons[e.reason] || 0) + 1;
    const ratios = list.filter((e) => e.from > 0).map((e) => e.to / e.from);
    const ratio = median(ratios);
    out[k] = {
      topic: list[0].topic, kind: list[0].kind, field: list[0].field, n: list.length,
      down: list.filter((e) => e.to < e.from).length, up: list.filter((e) => e.to > e.from).length,
      medianFrom: r2(median(list.map((e) => e.from))), medianTo: r2(median(list.map((e) => e.to))),
      medianRatio: ratio == null ? null : r2(ratio), medianDelta: r2(median(list.map((e) => e.to - e.from))), reasons,
    };
  }
  return out;
}

const fmt = (field, n) => (field === 'price' ? `$${Number.isInteger(n) ? n : n.toFixed(2)}` : String(n));

/**
 * The lesson for one kind of call and field: which way the person changes it
 * and by how much. Null below EDIT_MIN, or when neither direction has at least
 * two thirds of the edits.
 * @param {ReturnType<typeof editStats>} stats
 * @param {{ topic: string, kind: string, field: string }} at
 */
export function editLesson(stats, { topic, kind, field } = {}) {
  const r = stats?.[keyOf(topic, kind, field)];
  if (!r || r.n < EDIT_MIN) return null;
  const direction = r.down >= EDIT_LEAN * r.n ? 'down' : r.up >= EDIT_LEAN * r.n ? 'up' : null;
  if (!direction || r.medianDelta === 0) return null;
  const top = Object.entries(r.reasons).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
  return {
    topic, kind, field, direction, medianDelta: r.medianDelta, medianRatio: r.medianRatio, n: r.n,
    reason: top || null, reasonLabel: top ? EDIT_REASON_LABEL[top] : null,
    text: `You usually change this from ${fmt(field, r.medianFrom)} to ${fmt(field, r.medianTo)}`,
    then: field === 'price' ? 'The price is always yours to set.'
      : START_FIELDS.includes(field) && SHOWN_STARTS.includes(`${topic}:${field}`) ? 'On the next call like this I show where you would start.'
        : 'I keep it in mind.',
  };
}

/**
 * Where Sous starts a call from once it has learned a lesson: the proposed
 * number plus the person's usual change, rounded to the field's step
 * (START_STEP: a quarter hour for hours, whole units otherwise) and never
 * below zero. Only for servers, hours, prep and par; never a price (null).
 * @param {number} proposed @param {ReturnType<typeof editLesson>} lesson
 * @returns {number|null}
 */
export function editedStart(proposed, lesson) {
  if (!lesson || !START_FIELDS.includes(lesson.field) || !Number.isFinite(proposed) || !Number.isFinite(lesson.medianDelta)) return null;
  const step = START_STEP[lesson.field] ?? 1;
  return Math.max(0, Math.round((proposed + lesson.medianDelta) / step) * step);
}

/**
 * The time choice a staffing call would start from, from the person's edits of
 * calls like it (topic 'labor', field 'hours', as EditReason saves them):
 * the option nearest the edited start, when it is not the suggested one.
 * Null with no lesson, or when the nearest option is the suggestion itself.
 * Nothing is chosen for the person: the call shows it, and they tap it or not.
 * @param {ReturnType<typeof editStats>} stats
 * @param {{ kind: string, options: { approvalId: string, minutes: number, label: string, recommended?: boolean }[] }} call
 * @returns {{ lesson: NonNullable<ReturnType<typeof editLesson>>, start: number, option: { approvalId: string, minutes: number, label: string } } | null}
 */
export function startOption(stats, { kind, options } = /** @type {any} */ ({})) {
  const list = Array.isArray(options) ? options.filter((o) => o && Number.isFinite(o.minutes) && o.approvalId) : [];
  const rec = list.find((o) => o.recommended);
  if (!rec) return null;
  const lesson = editLesson(stats, { topic: 'labor', kind, field: 'hours' });
  const start = editedStart(Math.round((rec.minutes / 60) * 100) / 100, lesson);
  if (!lesson || start == null) return null;
  const option = [...list].sort((a, b) => Math.abs(a.minutes - start * 60) - Math.abs(b.minutes - start * 60) || b.minutes - a.minutes)[0];
  if (!option || option.recommended) return null;
  return { lesson, start, option };
}

const FIELD_NOUN = { servers: 'servers', hours: 'hours', price: 'price', prep: 'prep amount', par: 'par', other: 'amount' };
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * What the person's edits have taught Sous, as a record it answers from.
 * Null until some kind of call and field has a lesson (EDIT_MIN edits, one
 * clear direction).
 * @param {ReturnType<typeof editStats>} stats
 */
export function editFact(stats) {
  const lessons = Object.values(stats || {})
    .map((r) => editLesson(stats, r))
    .filter(Boolean)
    .sort((a, b) => b.n - a.n || keyOf(a.topic, a.kind, a.field).localeCompare(keyOf(b.topic, b.kind, b.field)));
  if (!lessons.length) return null;
  const line = (l) => `${cap(signalName(l.topic, l.kind))}, ${FIELD_NOUN[l.field]}: ${l.text.charAt(0).toLowerCase()}${l.text.slice(1)}.${l.reasonLabel ? ` Your reason most often: ${l.reasonLabel}.` : ''} ${l.then}`;
  const lead = lessons[0];
  return {
    id: 'learn:edits', topic: 'track', label: 'What you change', go: 'consultants',
    text: `What you change before you take a call. ${lessons.map(line).join(' ')} Changes you mark as just this once teach me nothing. You still decide every call.`,
    say: line(lead),
    todo: 'When you change a call, tap why. It takes one tap.',
  };
}
