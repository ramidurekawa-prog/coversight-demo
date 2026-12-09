/**
 * Guided write-backs. Where a system has no open write API (Toast menu prices
 * are pre-release only; Toast permissions, delivery-app menus and kitchen
 * displays have none; 7shifts needs an account we don't have yet), an
 * approval becomes a task: exact steps for the manager to do in that system,
 * a Done button, and, where the data can show it, a check on the next data
 * upload that the change really happened.
 *
 * Pure JS: the server builds the steps and the check; screens show them.
 */

/** Where each system's change is made. */
export const WHERE = {
  'Toast menu': { app: 'Toast Web', path: 'Menus → Menu manager → find the item → Price', publish: 'Save, then Publish so the change reaches the POS' },
  Toast: { app: 'Toast Web', path: 'Employees → Job settings → Permissions (Voids: require manager approval and a void reason)', publish: 'Save; the permission applies at the next clock-in' },
  'Toast delivery menus': { app: 'Toast Web', path: 'Menus → Price levels → the DoorDash and Uber Eats price level (or each app’s menu in Toast Partner Connect)', publish: 'Save and publish; the apps pick it up within an hour' },
  '7shifts': { app: '7shifts', path: 'Schedule → next week → Edit', publish: 'Publish the schedule so the team is notified' },
  Coaching: { app: 'the floor', path: 'ten minutes with them before the shift, in private, with the numbers from Staff', publish: 'Write how it went in their notes on Staff' },
  'Kitchen display': { app: 'Toast Web', path: 'Kitchen → Display setup → Routing', publish: 'Save; the KDS updates on its next sync' },
  'The floor': { app: 'the pre-shift huddle', path: 'the host stand and the servers on the busy stretch below', publish: 'Say it at the huddle before that service' },
  'Over time': { app: 'Coversight', path: 'Scoreboard → Over time → What moved more than normal → this change → Show the weeks', publish: 'Fix what you found, or tap “I know why” on the change and say what it was' },
  'Your schedule': { app: 'your schedule (7shifts, a paper rota or the team chat)', path: 'the shift below', publish: 'Tell the person before their shift, then update the schedule on Data so it matches' },
};
const DEFAULT_WHERE = { app: 'the system', path: 'the relevant settings', publish: 'Save the change' };

/**
 * The two rule changes that are the same in every room, written once. Lever
 * Check shows them (lib/data/page/summary.js fixTask) and the server writes
 * the task from them (server/tasks.ts), so Lever Check and the task agree.
 * The size of the rise is MARKUP (lib/data/page/channels.js), the same value
 * the model sizes the finding with, passed in, never typed here.
 */
export const markupTask = (markup) => ({ system: 'Toast delivery menus', diff: [['Delivery prices', 'Same as dine-in', `${Math.round(markup * 100)}% higher`]] });
export const VOID_TASK = { title: 'Ask for a manager code to cancel a cooked order', system: 'Toast', diff: [['Cancelling a sent order (a void in Toast)', 'Anyone can cancel', 'Manager PIN and a reason']] };

/** The checklist for one approval: open the system, each change from the diff, publish, tap Done. */
export function stepsFor(system, diff = []) {
  const w = WHERE[system] || DEFAULT_WHERE;
  const changes = diff
    .filter(([what, was, now]) => what && now && now !== '—' && was !== now)
    .map(([what, was, now]) => (was && was !== '—' ? `${what}: change “${was}” to “${now}”` : `${what}: set to “${now}”`));
  return [`Open ${w.app} → ${w.path}`, ...changes, w.publish, LAST_STEP];
}

const LAST_STEP = 'Come back here and tap Done';
const FIXED_STEPS = new Set([...Object.values(WHERE), DEFAULT_WHERE].flatMap((w) => [`Open ${w.app} → ${w.path}`, w.publish]).concat(LAST_STEP));
/** A checklist without the wording every task of its system carries: only the lines written from this task's own changes. */
export const stepChanges = (steps) => (Array.isArray(steps) ? steps : []).filter((s) => typeof s === 'string' && !FIXED_STEPS.has(s));

/**
 * What the data can confirm, parsed from the approval id (never from the
 * client's text): a price change shows up as the new price in the next Toast
 * export. Everything else is confirmed by the manager's Done.
 */
export function expectFor(approvalId) {
  const m = /^price:([\w-]+):([\d.]+)$/.exec(approvalId || '');
  if (m) return { type: 'price', dish: m[1], price: +m[2] };
  // A staffing change is confirmed by the clock-ins entered after the shift (lib/data/page/staffing.js).
  const sh = /^shift:(\d{4}-\d{2}-\d{2}):(lunch|dinner):(start|end|add):/.exec(approvalId || '');
  if (sh) return { type: 'shift', date: sh[1], meal: sh[2], kind: sh[3] };
  return { type: 'manual' };
}

/** Does the room's data show the change? null = can't tell (yet). */
export function checkExpect(expect, room) {
  if (expect?.type !== 'price' || !room?.fromToast) return null;
  const item = room.menu.find((m) => m.key === expect.dish) || null;
  if (!item) return null;
  // The latest week's paid price (the menu price is a 4-week average, which lags a change).
  const ph = room.levers?.priceHistory?.[expect.dish];
  const latest = ph?.length ? ph[ph.length - 1].price : item.price;
  return Math.abs(latest - expect.price) <= 0.1;
}
