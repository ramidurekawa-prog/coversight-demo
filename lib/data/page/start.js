/* Getting started (pure): where a new group is on its first hour and its first six weeks, each step read from what
 * has actually happened, never ticked by hand. The Getting started page (components/screens/pages/start.jsx) and
 * the checklist on Today read the same answer, so the two can never disagree about what is left. */

import { onOwnData } from '../own.js';
import { tieoutCurrent, tieoutResult, tieoutWeek } from '../tieout.js';

/** A room has its own data from Toast or from days typed in on Data; a blank room has neither yet. */
export const ownRoom = (r) => !!r && (!!r.fromToast || (onOwnData(r) && !r.blank));

/** A read that hasn't arrived, or failed, is 'checking' or 'unknown', never "not done". */
export const readState = (r) => (!r ? null : r.loading ? 'checking' : r.failed && r.data === undefined ? 'unknown' : null);

/** Fair minutes for someone doing each step for the first time. */
export const FIRST_HOUR_MINUTES = { data: 8, check: 3, costs: 8, sous: 2, fix: 3, team: 3 };

/**
 * The first hour, in order: bring the data in, check it against the POS, cost the dishes, ask Sous, take a first
 * fix, invite the team. Each step is 'done', 'now', 'next', 'off' / 'close' (the number check didn't match),
 * 'checking' or 'unknown'.
 * @param {{ room: any, check?: any, asked?: boolean, tasks?: any[], taskRead?: any, team?: any, teamRead?: any }} x
 *   room: the room in view; check: its saved 'start.check'; asked: whether this person has asked Sous anything;
 *   tasks: the room's tasks; taskRead / teamRead: the reads behind them ({ loading, failed, data })
 */
export function firstHour({ room, check = null, asked = false, tasks = [], taskRead = null, team = null, teamRead = null }) {
  const own = ownRoom(room);
  const week = own ? tieoutWeek(room) : null;
  const menu = room?.menu || [];
  // A dish with no plate cost at all (a Toast menu arrives without them) is as unknown as an estimated one.
  const estimated = menu.filter((m) => m.costEstimated || !(m.cost > 0)).length;
  // The verdict is worked out again from what was typed, against this week's figures as they stand now: a day added
  // since the check can change it.
  const now = week && tieoutCurrent(check, week) ? tieoutResult(week, check.entered || {}).state : null;
  const off = now === 'off' ? 'off' : now === 'close' ? 'close' : null;
  const steps = [
    { id: 'data', s: own ? 'done' : 'now' },
    { id: 'check', s: now === 'match' ? 'done' : !own ? 'next' : off || 'now' },
    { id: 'costs', s: !own ? 'next' : menu.length && !estimated ? 'done' : 'now' },
    { id: 'sous', s: asked ? 'done' : own ? 'now' : 'next' },
    { id: 'fix', s: readState(taskRead) ?? (tasks.length ? 'done' : own ? 'now' : 'next') },
    { id: 'team', s: readState(teamRead) ?? ((team?.people?.length || 0) > 1 ? 'done' : 'now') },
  ].map((x) => ({ ...x, min: FIRST_HOUR_MINUTES[x.id] }));
  const done = steps.filter((x) => x.s === 'done').length;
  return {
    own, week, estimated, dishes: menu.length, steps, done, total: steps.length,
    finished: done === steps.length,
    minutesLeft: steps.filter((x) => x.s !== 'done').reduce((t, x) => t + x.min, 0),
    current: steps.find((x) => x.s === 'now' || x.s === 'off' || x.s === 'close')?.id ?? null,
  };
}

/**
 * After day one: the weeks up to the first proven dollar.
 * @param {{ rooms: any[], actions?: Record<string, any>, windows?: any[], testRead?: any, mail?: any, mailRead?: any }} x
 */
export function firstWeeks({ rooms, actions = {}, windows = [], testRead = null, mail = null, mailRead = null }) {
  const own = rooms.filter(ownRoom).length;
  const tests = readState(testRead);
  const steps = [
    { id: 'sales', own, of: rooms.length, s: own === rooms.length && own > 0 ? 'done' : own ? 'now' : 'next', go: 'inputs' },
    { id: 'fences', s: Object.values(actions).some((a) => a?.fences) ? 'done' : 'next', go: 'fences' },
    { id: 'test', s: windows.length ? 'done' : tests ?? (own ? 'now' : 'next'), go: 'windows' },
    { id: 'verified', s: windows.some((w) => w.status === 'verified') ? 'done' : tests ?? (windows.length ? 'now' : 'next'), go: 'proof' },
    { id: 'month', s: actions['']?.billing?.status === 'approved' ? 'done' : 'next', go: 'accountant' },
    { id: 'email', s: readState(mailRead) ?? (mail?.provider ? 'done' : 'next'), go: 'system' },
  ];
  return { own, steps, done: steps.filter((x) => x.s === 'done').length, total: steps.length };
}
