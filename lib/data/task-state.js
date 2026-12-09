// The one set of moves a task can make, read by the server (server/tasks.ts)
// and by the browser-only demo (components/engine.js), so a task can never be
// somewhere on one that it could not reach on the other.
//
//   open ── done ──▶ done ── the data shows it ──▶ verified   (final)
//    │                │ └─ the data doesn't ─────▶ mismatch
//    └── cancel ──▶ cancelled (final)   ◀── cancel ── done, mismatch
//   done, mismatch ── reopen ──▶ open;  mismatch ── done ──▶ done
//   partly is done for the status (the data decides how much); decline and
//   supersede end it like cancel, and each keeps what was said (`REPORTED`).
//
// verified and cancelled are final. A verified task is the record that the
// change showed up in the data (and may have started a test), so it is not
// reopened or cancelled; a cancelled one is restarted by approving it again,
// which makes a new task. Only the nightly check moves a task to verified or
// mismatch (server/tasks.ts verifyTasks); a person never does.

export const TASK_MOVES = {
  open: { done: 'done', partly: 'done', cancel: 'cancelled', decline: 'cancelled', supersede: 'cancelled' },
  done: { reopen: 'open', cancel: 'cancelled', decline: 'cancelled', supersede: 'cancelled' },
  mismatch: { done: 'done', partly: 'done', reopen: 'open', cancel: 'cancelled', decline: 'cancelled', supersede: 'cancelled' },
  verified: {},
  cancelled: {},
};

export const TASK_ACTIONS = ['done', 'partly', 'reopen', 'cancel', 'decline', 'supersede'];

/**
 * What the manager said happened, apart from what the data later shows (loop audit, stage 4): "Approved", "the
 * manager says it happened" and "the records confirm it" are three events. Kept on the task's outcome as
 * `reported`; the status still says where the task is (partly made waits for the data like done; declined and
 * superseded end it like cancel, never as "nothing was changed").
 */
export const REPORTED = {
  done: { label: 'Made', say: 'Marked made.' },
  partly: { label: 'Partly made', say: 'Marked partly made. The data shows how much of it happened.' },
  decline: { label: 'Declined', say: 'Declined. Nothing was changed, and the reason stays on the record.' },
  supersede: { label: 'Replaced by another change', say: 'Marked replaced by another change.' },
  cancel: { label: 'Cancelled', say: 'Cancelled. Nothing was changed.' },
};

const WHY = {
  verified: 'The data already confirmed this change, so it stays on the record.',
  cancelled: 'This was cancelled. Approve it again to restart it.',
  done: 'This is already marked done.',
  open: 'This is still open.',
  mismatch: 'This is waiting on the data.',
};

/**
 * @param {string} status the task's status now
 * @param {string} action done | partly | reopen | cancel | decline | supersede
 * @returns {{ ok: true, to: string } | { ok: false, why: string }}
 */
export function taskMove(status, action) {
  const to = TASK_MOVES[status]?.[action];
  if (to) return { ok: true, to };
  if (!TASK_ACTIONS.includes(action)) return { ok: false, why: 'action must be done, partly, reopen, cancel, decline or supersede' };
  return { ok: false, why: WHY[status] || 'That can’t be done to this task now.' };
}
