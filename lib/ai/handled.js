/**
 * What Coversight is handling: every operational issue in a room, once, with
 * one stage, one owner and the one thing Coversight is doing about it. Pure;
 * shared by Today, the Levers board and the server.
 *
 * Nothing here is new data. An issue is read from what already exists:
 *  - Today's cards (lib/data/page/today.js todayCards) and where each stands
 *    (cardState against the saved queue),
 *  - the room's findings (d.candidates), with the one held rule (heldReason,
 *    stamped by deriveRoom as `blocked`),
 *  - the room's tests (d.proofs) and its verified changes (d.banked.live).
 *
 * Three bands, the same three lanes as the Sous Pass:
 *  - you: needs a person's yes, at most NEEDS_YOU_MAX shown (the rest wait in `more`);
 *  - handling: Coversight is working on it (chasing data, waiting on the team,
 *    checking the data shows it was done, testing, or lined up for the plan);
 *  - proven: verified changes at their bookable rate.
 * Closed issues (done today, declined, snoozed, tests that didn't prove out)
 * sit in `closed` and count in no band.
 *
 * Money keeps its claim. Totals are per claim and unit and are never added
 * across claims; a prevented cost is never counted.
 */

import { assigneeLabel, cardState, worthOf } from '../data/page/today.js';
import { areaOf } from '../data/page/today-brief.js';

export const NEEDS_YOU_MAX = 5;

/**
 * The life of every action, four plain steps, drawn as a four-part bar so a
 * person sees where it is without reading (Ramidu, 2026-12-10: Suggested,
 * Approved, Done, Proven). Each stage sits on one step. "Done" means made;
 * "Proven" is only ever a verified test at its bookable rate.
 */
export const TRACK = ['Suggested', 'Approved', 'Done', 'Proven'];

/** What each step means, in four words or fewer, so nobody has to guess. */
export const TRACK_HINT = ['Coversight found it', 'Someone is on it', 'Made, being checked', 'It worked'];

/**
 * The three lists Today shows the actions in, and what is kept out of them:
 *  - todo: needs a person's yes or a look;
 *  - doing: approved and under way (with the team, being checked, being tested);
 *  - results: finished (the data shows it, proven, done today, or didn't prove out);
 *  - later: Coversight's own queue (lined up, or held for data), under To do;
 *  - skipped: set aside (in the history only).
 */
export const TABS = [
  { id: 'todo', label: 'To do' },
  { id: 'doing', label: 'In progress' },
  { id: 'results', label: 'Results' },
];

/** The lever page each finding lever opens. */
export const LEVER_PAGE = {
  Labour: 'labour', Menu: 'menu', Purchasing: 'purchasing', Inventory: 'inventory',
  Controls: 'controls', Throughput: 'throughput', Kitchen: 'kitchen', Channels: 'channels',
};

/**
 * Every stage, its band and what Coversight does at that stage, in plain words.
 * `who` is who the issue is waiting on: 'you', 'team' or 'coversight'.
 */
export const STAGES = {
  needs_you: { step: 0, band: 'you', tab: 'todo', who: 'you', label: 'Needs your yes', doing: 'Ready. One tap.' },
  check_it: { step: 2, band: 'you', tab: 'todo', who: 'you', label: 'Didn’t match', doing: 'Data doesn’t show it yet.' },
  waiting_data: { step: 0, band: 'handling', tab: 'later', who: 'coversight', label: 'Getting the data', doing: 'Chasing the data.' },
  with_team: { step: 1, band: 'handling', tab: 'doing', who: 'team', label: 'Approved', doing: 'Waiting to be made.' },
  checking: { step: 2, band: 'handling', tab: 'doing', who: 'coversight', label: 'Made', doing: 'Checking the data shows it.' },
  testing: { step: 2, band: 'handling', tab: 'doing', who: 'coversight', label: 'Testing', doing: 'Measuring. Guardrails watched daily.' },
  lined_up: { step: 0, band: 'handling', tab: 'later', who: 'coversight', label: 'Lined up', doing: 'Next in line.' },
  confirmed: { step: 2, band: 'closed', tab: 'results', who: 'coversight', label: 'The data shows it', doing: 'Made, and the data shows it.' },
  proven: { step: 3, band: 'proven', tab: 'results', who: 'coversight', label: 'Proven', doing: 'Checking it holds.' },
  done: { step: 2, band: 'closed', tab: 'results', who: 'coversight', label: 'Done', doing: 'Done today.' },
  set_aside: { step: 0, band: 'closed', tab: 'skipped', who: 'coversight', label: 'Set aside', doing: 'Back if numbers change.' },
  learned: { step: 2, band: 'closed', tab: 'results', who: 'coversight', label: 'Didn’t prove out', doing: 'Lesson kept.' },
  paused: { step: 3, band: 'handling', tab: 'results', who: 'coversight', label: 'Proven, paused', doing: 'Paused until back inside its limit.' },
};

const CARD_STAGE = {
  ready: 'needs_you', needs_review: 'needs_you', blocked: 'waiting_data',
  assigned: 'with_team', approved: 'with_team', prepared: 'with_team',
  executed: 'checking', mismatch: 'check_it', confirmed: 'confirmed',
  completed: 'done', declined: 'set_aside', snoozed: 'set_aside',
};

/** A task's status, as a stage (lib/data/task-state.js): open is approved and waiting to be made. */
const TASK_STAGE = { open: 'with_team', done: 'checking', mismatch: 'check_it', verified: 'confirmed' };
/** A task the data confirmed stays in Results this long, then leaves the list (its record stays in history). */
export const RESULT_DAYS = 14;

/** The finding a task's approval names, by the same families server/task-events.ts reads. */
const findingOfTask = (t) => t.findingId || /^(?:agent|lever|menu):([\w.-]+)$/.exec(String(t.approvalId || ''))?.[1] || null;

/** Who has a task and by when, as the list from /api/tasks gives it (server/tasks.ts listTasks), or as this browser kept it. */
const taskOwner = (t) => (t ? { owner: t.owner || null, ownerId: t.ownerId || null, due: t.due || null } : { owner: null, ownerId: null, due: null });

// Read from the test record itself: 'limited' is verified (with a shorter window) and bills; a paused one is proven
// but not counting, so it never shows as plainly Proven (teardown P1-07).
const PROOF_STAGE = { testing: 'testing', verified: 'proven', limited: 'proven', data: 'waiting_data', inconclusive: 'learned', reversed: 'learned', directional: 'learned', ended: 'learned' };

/** The finding a card stands for, by the same links todayCards uses. */
function findingIdOf(card, ids) {
  if (card.id.startsWith('find:')) return card.id.slice(5);
  if (/^cand:/.test(card.when || '')) return card.when.slice(5);
  return ids.has(card.id) ? card.id : null;
}

/** A unit short enough for a chip: "/wk", "tonight", "this week", or none. */
export function shortUnit(unit) {
  const u = String(unit || '');
  if (!u) return null;
  if (u.startsWith('/wk')) return '/wk';
  if (/tonight/.test(u)) return 'tonight';
  if (/this week/.test(u)) return 'this week';
  return null;
}

const money = (dollars, unit, claim, prevent = false) =>
  Number.isFinite(dollars) && dollars > 0 ? { dollars: Math.round(dollars), unit: shortUnit(unit), claim: claim || null, prevent: !!prevent } : null;

/** How far a test has run, 0 to 1, from its own progress or "Week 2 of 4" / "Checkpoint 1 of 2". */
function testProgress(p) {
  // `progress` on a test record is a percent (0–100).
  if (Number.isFinite(p.progress)) return Math.max(0, Math.min(1, p.progress / 100));
  const m = /(\d+)\s+of\s+(\d+)/.exec(String(p.checkpoint || ''));
  return m && Number(m[2]) > 0 ? Math.min(1, Number(m[1]) / Number(m[2])) : null;
}

/**
 * The room's issues, one record each.
 * @param {any} d deriveRoom(ds, roomId)
 * @param {{ cards?: any[], view?: any, profile?: any }} [ctx] `cards` from todayCards(d, …); `view` from queueView(…)
 * @returns {{ id: string, title: string, lever: string|null, page: string|null, stage: string, band: string, who: string, owner: string, doing: string, held: string|null, money: { dollars: number, unit: string|null, claim: string|null, prevent: boolean }|null, from: string, rank: number }[]}
 */
export function handledIssues(d, { cards = [], view = null, profile = null, tasks = [], now = Date.now() } = {}) {
  const cands = d.candidates || [];
  const byId = new Map(cands.map((c) => [c.id, c]));
  const used = new Set();
  const out = [];
  const v = view || { done: {}, refused: {}, snoozed: {}, assigned: {} };
  const push = (issue) => {
    const s = STAGES[issue.stage];
    out.push({ progress: null, owner: null, ownerTo: null, due: null, taskId: null, ...issue, band: s.band, tab: s.tab, who: s.who, step: s.step, label: s.label, doing: s.doing, rank: out.length + 1 });
  };
  const roomTasks = (tasks || []).filter((t) => !t.roomId || t.roomId === d.room?.id);
  const liveTask = (approvalId) => roomTasks.find((t) => t.approvalId === approvalId && TASK_STAGE[t.status]) || null;
  const linkedIds = new Set();

  // 1. Today's cards, in their ranked order.
  for (const c of cards) {
    const fid = findingIdOf(c, byId);
    const f = fid ? byId.get(fid) : null;
    if (f) used.add(f.id);
    const stage = CARD_STAGE[cardState(c, v)] || 'needs_you';
    const w = worthOf(c);
    const a = v.assigned?.[c.id];
    const t = c.linked ? liveTask(c.linked.approvalId) : null;
    if (c.linked) linkedIds.add(c.linked.approvalId);
    const held = taskOwner(t);
    const owner = held.owner || (a ? assigneeLabel(a.to, profile, a.name) : stage === 'with_team' ? null : STAGES[stage].who === 'you' ? 'You' : 'Coversight');
    push({
      taskId: t?.id || null, version: t?.version ?? null, ownerId: held.ownerId, ownerTo: a?.to || null, due: held.due || (c.deadline === 'today' ? 'today' : null),
      id: f ? `issue:${f.id}` : `card:${c.id}`,
      title: c.title,
      lever: f?.lever || null,
      page: f ? LEVER_PAGE[f.lever] || null : c.go || null,
      stage, owner, cardId: c.id, area: areaOf(c),
      held: c.blocked || null,
      money: f ? money(f.value, '/wk', f.claim, f.prevent) : w.dollars != null ? money(w.dollars, w.unit, c.claim, /prevent/i.test(String(c.value))) : null,
      from: 'card',
    });
  }

  // 2. Work approved anywhere else (Service, a lever page, the weekly meeting, Sous): every guided task that is not
  //    already one of today's cards, so whatever was approved on any page is tracked here. A finding with a task is
  //    that task, never also "lined up". A confirmed one stays in Results for RESULT_DAYS.
  for (const t of roomTasks) {
    if (linkedIds.has(t.approvalId) || !TASK_STAGE[t.status]) continue;
    const at = Date.parse(t.checkedAt || t.doneAt || t.createdAt || '');
    if (t.status === 'verified' && !(now - at < RESULT_DAYS * 864e5)) continue;
    linkedIds.add(t.approvalId);
    const fid = findingOfTask(t);
    const f = fid ? byId.get(fid) : null;
    if (f) used.add(f.id);
    const held = taskOwner(t);
    push({
      id: `task:${t.id}`, title: t.title, lever: f?.lever || null, page: f ? LEVER_PAGE[f.lever] || null : null,
      stage: TASK_STAGE[t.status], owner: held.owner, ownerId: held.ownerId, due: held.due, taskId: t.id, version: t.version ?? null,
      system: t.system || null, held: null,
      money: f ? money(f.value, '/wk', f.claim, f.prevent) : null,
      from: 'task',
    });
  }

  // 3. Findings not on today's list: lined up, or held for data.
  for (const f of cands) {
    if (used.has(f.id) || !(f.value > 0.5)) continue;
    push({
      id: `issue:${f.id}`, title: f.title, lever: f.lever, page: LEVER_PAGE[f.lever] || null,
      stage: f.blocked ? 'waiting_data' : 'lined_up', owner: 'Coversight', held: f.blocked || null,
      money: money(f.value, '/wk', f.claim, f.prevent), from: 'finding',
    });
  }

  // 4. Tests and verified changes.
  const live = new Map((d.banked?.live || []).map((p) => [p.id, p]));
  for (const p of d.proofs || []) {
    const stage = p.paused ? 'paused' : PROOF_STAGE[p.outcome] || 'testing';
    const won = live.get(p.id);
    push({
      id: `test:${p.id}`, title: p.title, lever: p.lever || null, page: LEVER_PAGE[p.lever] || 'proof',
      stage, owner: 'Coversight', held: p.paused ? (p.reason || 'Paused') : null,
      money: won ? money(won.bookable, '/wk', 'book') : null,
      progress: stage === 'testing' ? testProgress(p) : null,
      from: 'test',
    });
  }
  return out;
}

/**
 * Money per band, per claim and unit, never added across claims. Prevented
 * costs are left out: they are never booked.
 * @param {ReturnType<typeof handledIssues>} issues
 */
export function bandTotals(issues) {
  const t = {};
  for (const i of issues) {
    if (!i.money || i.money.prevent) continue;
    const key = `${i.money.claim || 'none'}|${i.money.unit || ''}`;
    const b = (t[i.band] ||= {});
    b[key] ||= { claim: i.money.claim, unit: i.money.unit, dollars: 0, count: 0 };
    b[key].dollars += i.money.dollars;
    b[key].count += 1;
  }
  return Object.fromEntries(Object.entries(t).map(([band, m]) => [band, Object.values(m).sort((a, b) => b.dollars - a.dollars)]));
}

/**
 * The board Today and the Levers page draw: the three bands, what's closed,
 * and counts. `you` shows at most NEEDS_YOU_MAX; the rest are `more`.
 * @param {any} d
 * @param {Parameters<typeof handledIssues>[1]} [ctx]
 */
export function handledBoard(d, ctx = {}) {
  const issues = handledIssues(d, ctx);
  const band = (b) => issues.filter((i) => i.band === b);
  const you = band('you');
  return {
    you: you.slice(0, NEEDS_YOU_MAX),
    more: Math.max(0, you.length - NEEDS_YOU_MAX),
    handling: band('handling'),
    proven: band('proven'),
    closed: band('closed'),
    totals: bandTotals(issues),
    tabs: actionTabs(issues),
    counts: { you: you.length, handling: band('handling').length, proven: band('proven').length, closed: band('closed').length, all: issues.length },
    allClear: you.length === 0,
  };
}

/**
 * The one short line at the top of Today. No figures: the money is on the
 * chips, each with its own claim, so nothing is added across claims.
 * @param {ReturnType<typeof handledBoard>} board
 */
export function handledLine(board) {
  const n = board.counts.you, h = board.counts.handling;
  const lead = n === 0 ? 'All clear.' : `${n} thing${n === 1 ? '' : 's'} need${n === 1 ? 's' : ''} you.`;
  return h ? `${lead} Coversight is on ${h} more.` : lead;
}

/**
 * The three lists Today shows (TABS), plus Coversight's own queue (`later`), each with its money per claim and unit.
 * To do and In progress carry potential money: never "saved". Results counts only proven money (a verified test at
 * its bookable rate); a change the data shows was made is a result with no money of its own. Prevented costs are
 * never counted. Nothing is added across claims.
 * @param {ReturnType<typeof handledIssues>} issues
 */
export function actionTabs(issues) {
  const of = (tab) => issues.filter((i) => i.tab === tab);
  const lists = { todo: of('todo'), doing: of('doing'), results: of('results'), later: of('later') };
  const money = (list) => {
    const t = {};
    for (const i of list) {
      if (!i.money || i.money.prevent) continue;
      const key = `${i.money.claim || 'none'}|${i.money.unit || ''}`;
      t[key] ||= { claim: i.money.claim, unit: i.money.unit, dollars: 0, count: 0 };
      t[key].dollars += i.money.dollars;
      t[key].count += 1;
    }
    return Object.values(t).sort((a, b) => b.dollars - a.dollars);
  };
  return {
    ...lists,
    counts: { todo: lists.todo.length, doing: lists.doing.length, results: lists.results.length, later: lists.later.length },
    money: { todo: money(lists.todo), doing: money(lists.doing), results: money(lists.results.filter((i) => i.stage === 'proven')) },
  };
}

/**
 * Where an action stands against its date, in the room's own day: 'late' (past it and not made), 'today', or null.
 * Only an approved action that is not made yet can be late; a made one is waiting on the data, not on a person.
 * @param {{ due: string|null, stage: string }} i
 * @param {string} today YYYY-MM-DD
 */
export function dueState(i, today) {
  if (!i.due || i.stage !== 'with_team') return i.due === 'today' ? 'today' : null;
  if (i.due === 'today' || i.due === today) return 'today';
  return /^\d{4}-\d{2}-\d{2}$/.test(i.due) && i.due < today ? 'late' : null;
}
