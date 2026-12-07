// A task's or a meeting action's owner, date and history, said in plain words (release record B4.1b, the screen part).
// Pure: the lines come from the server (server/task-events.ts historyOf), already shaped for the reader's role, so a
// name here is the name that role is given. Nothing here is a figure, and no word is printed that a line did not carry.

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** `2026-11-13` as "Fri, Nov 13". A date that is not a calendar day (an old row's text) is said as written. */
export function dayWords(ymd) {
  if (typeof ymd !== 'string' || !ymd) return '';
  if (!DAY.test(ymd)) return ymd;
  return new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** When a change was made: "Nov 10, 5:10 pm", on the reader's own clock (`timeZone` only for tests). */
export function whenWords(iso, timeZone) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...(timeZone ? { timeZone } : {}) }).replace(/\s/g, ' ').replace(/ (AM|PM)$/, (m) => m.toLowerCase());
}

/**
 * The owner and the date to draw beside a task or an action: only what is typed, never a stand-in. `besides`: an
 * owner and date already drawn next to it (a plan item's own), so only what differs is said and nothing twice.
 */
export function ownerDueWords(x, besides = null) {
  const owner = typeof x?.owner === 'string' ? x.owner.trim() : '';
  const due = dayWords(x?.due);
  const same = (a, b) => typeof b === 'string' && a.toLowerCase() === b.trim().toLowerCase();
  return [...(owner && !same(owner, besides?.owner) ? [owner] : []), ...(due && !(besides && x.due === besides.due) ? [`Due ${due}`] : [])];
}

const STATUS = { done: 'marked it done', cancelled: 'cancelled it', deferred: 'put it off', open: 'reopened it' };
const nameOf = (x) => (x && typeof x === 'object' && typeof x.owner === 'string' && x.owner.trim() ? x.owner.trim() : null);

/**
 * One history line as a short sentence: who did what. `line` is { event, from, to, by } as the server hands it.
 * The data's own verdicts (confirmed, not showing yet) are said as the data's, not as a person's.
 */
export function historyWords(line) {
  const by = line?.by || 'Someone';
  const { event, from, to } = line || {};
  if (event === 'created') return `${by} added it`;
  if (event === 'owner') {
    const [was, now] = [nameOf(from), nameOf(to)];
    if (was && now) return `${by} moved it from ${was} to ${now}`;
    if (now) return `${by} gave it to ${now}`;
    return was ? `${by} took ${was} off it. No owner now` : `${by} left it with no owner`;
  }
  if (event === 'due') {
    const [was, now] = [dayWords(from), dayWords(to)];
    if (was && now) return `${by} moved the date from ${was} to ${now}`;
    return now ? `${by} set the date: ${now}` : `${by} took the date off`;
  }
  if (event === 'status') {
    if (to === 'verified') return 'The data confirmed it';
    if (to === 'mismatch') return 'The data does not show it yet';
    return STATUS[to] ? `${by} ${STATUS[to]}` : `${by} changed it`;
  }
  if (event === 'steps') return `${by} changed what is to be done`;
  if (event === 'evidence') return `${by} checked the data again`;
  return `${by} changed it`;
}
