// The one set of moves a task can make, read by the server (server/tasks.ts)
// and by the browser-only demo (components/engine.js), so a task can never be
// somewhere on one that it could not reach on the other.
//
//   open ── done ──▶ done ── the data shows it ──▶ verified   (final)
//    │                │ └─ the data doesn't ─────▶ mismatch
//    └── cancel ──▶ cancelled (final)   ◀── cancel ── done, mismatch
//   done, mismatch ── reopen ──▶ open;  mismatch ── done ──▶ done
//
// verified and cancelled are final. A verified task is the record that the
// change showed up in the data (and may have started a test), so it is not
// reopened or cancelled; a cancelled one is restarted by approving it again,
// which makes a new task. Only the nightly check moves a task to verified or
// mismatch (server/tasks.ts verifyTasks); a person never does.

export const TASK_MOVES = {
  open: { done: 'done', cancel: 'cancelled' },
  done: { reopen: 'open', cancel: 'cancelled' },
  mismatch: { done: 'done', reopen: 'open', cancel: 'cancelled' },
  verified: {},
  cancelled: {},
};

export const TASK_ACTIONS = ['done', 'reopen', 'cancel'];

const WHY = {
  verified: 'The data already confirmed this change, so it stays on the record.',
  cancelled: 'This was cancelled. Approve it again to restart it.',
  done: 'This is already marked done.',
  open: 'This is still open.',
  mismatch: 'This is waiting on the data.',
};

/**
 * @param {string} status the task's status now
 * @param {string} action done | reopen | cancel
 * @returns {{ ok: true, to: string } | { ok: false, why: string }}
 */
export function taskMove(status, action) {
  const to = TASK_MOVES[status]?.[action];
  if (to) return { ok: true, to };
  if (!TASK_ACTIONS.includes(action)) return { ok: false, why: 'action must be done, reopen or cancel' };
  return { ok: false, why: WHY[status] || 'That can’t be done to this task now.' };
}
