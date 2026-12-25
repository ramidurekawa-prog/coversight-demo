/**
 * Done or not: whether a change a person approved shows up in the data.
 *
 * An approval becomes a task (server/tasks.ts createTask). A person ticks it
 * off, and where the data can show the change the nightly check moves it to
 * verified or mismatch (server/tasks.ts verifyTasks; the moves a task can make
 * are lib/data/task-state.js). This module does not check anything again: it
 * reads the status the one verifier left and says, in plain words, how much
 * that status is worth as evidence.
 *
 *   verified   the data shows it                       confirmed
 *   mismatch   the data shows it was not made          contradicted
 *   done       ticked off, data has not shown it yet   not_seen
 *              ticked off, nothing can ever show it    unknown
 *   open       approved, nobody has made it            waiting
 *   cancelled  never a change, left out everywhere
 *
 * Only a confirmed change may count toward a result or a record shared with
 * other restaurants (`countable`). A person's tick is their word, which is
 * worth showing and never worth counting.
 *
 * Pure. Takes task rows as listTasks() returns them. Every count here is a
 * count of those rows; nothing is estimated and no dollar is stated.
 */
import { expectFor } from '../data/writebacks.js';
import { MADE_LEVER, MADE_SOURCE } from '../data/made.js';
import { MIN_RATE_N } from './casebook.js';

export const EVIDENCE_VERSION = 'evidence-1';

/** The five states, in the words a person reads. */
export const EVIDENCE = {
  confirmed: 'Done, and the data shows it',
  not_seen: 'Marked done, not in the data yet',
  contradicted: 'Marked done, but the data shows it was not made',
  waiting: 'Approved, not made yet',
  unknown: 'Marked done, and no data can show it',
};
export const EVIDENCE_STATES = Object.keys(EVIDENCE);

/**
 * Which kinds of change the data can show, keyed by the task's `expect.type`
 * (lib/data/writebacks.js expectFor, parsed from the approval id on the
 * server). These are the only kinds server/tasks.ts verifyTasks ever moves
 * to verified or mismatch:
 *   price  the paid price in the room's Toast data (writebacks.js checkExpect)
 *   shift  the clock-ins entered for that service (lib/data/page/staffing.js shiftCheck)
 *   made   a supplier, waste, count, delivery or kitchen, overtime, giveaway or table fix (lib/data/made.js checkMade)
 * Everything else is `manual` (coaching, a send-home, a permission, a schedule
 * note, an agent's plan): the manager's Done is all there is.
 * A new check in verifyTasks needs a new line here.
 */
export const CHECKABLE = {
  price: { source: 'Toast sales', lever: 'Menu', needs: 'fromToast' },
  shift: { source: 'Clock-ins', lever: 'Labour', needs: null },
  /* A supplier credit, less waste, a closed count gap, higher delivery prices or a faster rush (lib/data/made.js):
     its source and lever are the check's own (MADE_SOURCE, MADE_LEVER). */
  made: { source: 'Your data', lever: null, needs: null },
};
/** The source a task's check reads, in a person's words. */
const sourceOf = (task, check) => (kindOf(task) === 'made' ? MADE_SOURCE[task?.expect?.check] || check.source : check.source);

/** The lever a task belongs to, where its approval id says so (casebook.js spelling). A send-home is labor even though no data can show it. */
const LEVER_BY_PREFIX = { price: 'Menu', shift: 'Labour', cut: 'Labour' };
const STATE_BY_STATUS = { verified: 'confirmed', mismatch: 'contradicted', open: 'waiting' };

const iso = (v) => {
  if (!v) return null;
  const t = v instanceof Date ? v.getTime() : Date.parse(String(v));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What kind of change a task is: the server's own `expect`, else the same parse of its approval id. */
export function kindOf(task) {
  const type = task?.expect?.type || expectFor(String(task?.approvalId || '')).type;
  return typeof type === 'string' ? type : 'manual';
}

/**
 * How much one task's status is worth as evidence.
 * @param {{ status?: string, approvalId?: string, expect?: { type?: string } | null }} task a task row
 * @param {{ room?: any }} [opts] the room's data, when the caller has it: a price change in a room with no Toast feed can never be checked, so it reads as unknown, not as "not yet"
 * @returns {{ state: 'confirmed'|'not_seen'|'contradicted'|'waiting'|'unknown', label: string, source: string | null } | null} null for a cancelled task or a row that is not a task
 */
export function evidenceOf(task, { room } = {}) {
  const status = task?.status;
  if (!status || status === 'cancelled') return null;
  const check = CHECKABLE[kindOf(task)] || null;
  const reachable = !!check && !(check.needs && room && !room[check.needs]);
  const state = STATE_BY_STATUS[status] || (status === 'done' ? (reachable ? 'not_seen' : 'unknown') : null);
  if (!state) return null;
  return { state, label: EVIDENCE[state], source: check ? sourceOf(task, check) : null };
}

/**
 * Every approved change in a room and where it stands.
 * @param {any[]} tasks task rows (any rooms; cancelled ones are ignored)
 * @param {string} [roomId] leave out to read every room passed in
 * @param {{ room?: any }} [opts] passed to evidenceOf
 * @returns {{ rows: { id: string, title: string, lever?: string, state: string, label: string, source: string | null, at: string | null }[], counts: { confirmed: number, not_seen: number, contradicted: number, waiting: number, unknown: number }, checked: number, rate: number | null }}
 *   `checked` is the changes the data could speak to and a person said were made (confirmed + not_seen + contradicted);
 *   `rate` is confirmed / checked, null below MIN_RATE_N (counts before rates, as in the casebook).
 */
export function evidenceFor(tasks, roomId, opts = {}) {
  const counts = Object.fromEntries(EVIDENCE_STATES.map((k) => [k, 0]));
  const rows = [];
  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (!t || (roomId && t.roomId && t.roomId !== roomId)) continue;
    const e = evidenceOf(t, opts);
    if (!e) continue;
    counts[e.state] += 1;
    const lever = LEVER_BY_PREFIX[String(t.approvalId || '').split(':')[0]] || (kindOf(t) === 'made' ? MADE_LEVER[t.expect?.check] : undefined);
    const at = e.state === 'confirmed' || e.state === 'contradicted' ? iso(t.checkedAt) || iso(t.doneAt) : e.state === 'waiting' ? null : iso(t.doneAt);
    rows.push({ id: String(t.id), title: String(t.title || ''), ...(lever ? { lever } : {}), state: e.state, label: e.label, source: e.source, at: at || iso(t.createdAt) });
  }
  rows.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  const checked = counts.confirmed + counts.not_seen + counts.contradicted;
  return { rows, counts, checked, rate: checked >= MIN_RATE_N ? counts.confirmed / checked : null };
}

/** Only a change the data confirms may count toward a result or a shared record. Takes a state, or anything with a `state`. */
export function countable(evidence) {
  return (typeof evidence === 'string' ? evidence : evidence?.state) === 'confirmed';
}

/**
 * What Sous knows about follow-through, as one fact. It sits with the day
 * loop's follow checks (lib/ai/loop.js), so its topic is theirs: today.
 * @param {ReturnType<typeof evidenceFor>} ev
 * @param {string} [roomName]
 * @returns {{ id: 'done', topic: 'today', label: string, go: 'today', text: string, say: string, todo: string } | null} null when nothing has been approved
 */
export function evidenceFact(ev, roomName) {
  const c = ev?.counts;
  if (!c) return null;
  const total = EVIDENCE_STATES.reduce((s, k) => s + (c[k] || 0), 0);
  if (!total) return null;
  const where = roomName ? `At ${roomName}, ` : '';
  const first = (state) => ev.rows.find((r) => r.state === state);
  const parts = [
    c.confirmed ? `${c.confirmed} ${c.confirmed === 1 ? 'is' : 'are'} confirmed by the data` : '',
    c.not_seen ? `${c.not_seen} ${c.not_seen === 1 ? 'is' : 'are'} marked done and not in the data yet` : '',
    c.contradicted ? `${c.contradicted} ${c.contradicted === 1 ? 'was' : 'were'} marked done but the data shows otherwise` : '',
    c.waiting ? `${c.waiting} ${c.waiting === 1 ? 'is' : 'are'} approved and not made yet` : '',
    c.unknown ? `${c.unknown} ${c.unknown === 1 ? 'is' : 'are'} marked done with no data that can show it` : '',
  ].filter(Boolean);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  const rate = ev.rate == null ? '' : ` Of the ${ev.checked} the data can check, ${c.confirmed} showed up.`;
  const lead = total === 1 ? `the one change you approved ${list.replace(/^1 /, '')}` : `of the ${total} changes you approved, ${list}`;
  const text = `${where}${where ? lead : lead.replace(/^./, (x) => x.toUpperCase())}.${rate} Only a change the data confirms counts toward a result.`;
  const bad = first('contradicted'), wait = first('waiting');
  const say = bad ? `“${bad.title}” was marked done, but the data does not show it.`
    : wait ? `${plural(c.waiting, 'change')} you approved ${c.waiting === 1 ? 'has' : 'have'} not been made yet.`
      : c.not_seen ? `${plural(c.not_seen, 'change')} ${c.not_seen === 1 ? 'is' : 'are'} marked done. I am waiting for the data to show ${c.not_seen === 1 ? 'it' : 'them'}.`
        : c.confirmed ? `${c.confirmed === total ? 'Every change' : `${c.confirmed} of the ${total} changes`} you approved shows up in the data.`
          : `${plural(c.unknown, 'change')} ${c.unknown === 1 ? 'is' : 'are'} marked done. I have no data that can show ${c.unknown === 1 ? 'it' : 'them'}.`;
  const todo = bad ? 'Check it was saved and published, then mark it done again.'
    : wait ? `Make “${wait.title}” today, or hand it to someone.`
      : c.not_seen ? 'Nothing to do. The next data upload checks it.'
        : 'Nothing to do.';
  return { id: 'done', topic: 'today', label: 'Done or not', go: 'today', text: text.replace(/\s+/g, ' ').trim(), say, todo };
}

/**
 * The approval ids a case, a logged call or a move can be tied to. A task is
 * joined by its `approvalId` (one live task per approval per room), so only
 * things that carry or imply one can be matched:
 *   - anything with `approvalId` (a Today card's `approval`, a staffing call)
 *   - a move whose act opens an approval (`act: { kind: 'approve', id }`, lib/ai/moves.js)
 *   - a logged plan call `do:plan:<finding>`: the crew's task for that finding is `agent:<finding>`
 *     (lib/agents/crew.js) and Summary's is `lever:<finding>` (lib/data/page/summary.js)
 *   - a dish test (a window or case with `dish`): started by a verified `price:<dish>:<price>` task (verifyTasks)
 * Returns exact ids and id prefixes.
 */
function keysOf(x) {
  const exact = [], prefix = [];
  if (typeof x?.approvalId === 'string' && x.approvalId) exact.push(x.approvalId);
  if (typeof x?.approval === 'string' && x.approval) exact.push(x.approval);
  if (x?.act?.kind === 'approve' && typeof x.act.id === 'string') exact.push(x.act.id);
  const plan = /^do:plan:(.+)$/.exec(String(x?.id || ''));
  if (plan) exact.push(`agent:${plan[1]}`, `lever:${plan[1]}`);
  if (typeof x?.dish === 'string' && x.dish) prefix.push(`price:${x.dish}:`);
  return { exact, prefix };
}
/** When several tasks answer one call, the strongest evidence stands: a confirmed change stays confirmed after a later re-approval. */
const STRENGTH = ['confirmed', 'contradicted', 'not_seen', 'unknown', 'waiting'];

/**
 * Was this call actually carried out? For a casebook case, a logged call
 * (`sous.calls`), a move or a test window.
 * Returns 'unknown' when nothing ties it to a task: most casebook cases and
 * logged calls carry no approval id, and a title is never used as a key.
 * @param {any} caseOrCall
 * @param {any[]} tasks task rows
 * @param {{ room?: any }} [opts] passed to evidenceOf
 * @returns {'confirmed'|'not_seen'|'contradicted'|'waiting'|'unknown'}
 */
export function execOf(caseOrCall, tasks, opts = {}) {
  const { exact, prefix } = keysOf(caseOrCall);
  if (!exact.length && !prefix.length) return 'unknown';
  const roomId = caseOrCall?.roomId || caseOrCall?.room || null;
  const states = (Array.isArray(tasks) ? tasks : [])
    .filter((t) => t && (!roomId || !t.roomId || t.roomId === roomId))
    .filter((t) => exact.includes(t.approvalId) || prefix.some((p) => String(t.approvalId || '').startsWith(p)))
    .map((t) => evidenceOf(t, opts)?.state).filter(Boolean);
  return STRENGTH.find((s) => states.includes(s)) || 'unknown';
}
