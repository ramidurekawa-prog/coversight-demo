// What a finding can do next, honestly: which test measures it (if any), where
// it stands against the room's test windows, and whether it may be acted on
// at all. Pure; screens and tests share it.

/**
 * The test that would measure this finding, or null when no metric for it is
 * read from the data yet (it can still be acted on, but not verified).
 * @param {{ kind: string, item?: string, id: string, lever: string, prevent?: boolean }} c
 * @returns {{ lever: string, dish?: string } | null}
 */
export function findingTest(c) {
  if (c.prevent) return null; // a prevented cost is never booked, so never tested
  // Guests moved between hours: filling a quiet stretch is read by those hours; moving guests out of a rush has no dollars to read.
  if (c.stretch) return c.stretch.into == null ? { lever: 'hours', dish: `${c.stretch.dow} ${c.stretch.from}-${c.stretch.to}` } : null;
  if (c.testLever) return { lever: c.testLever }; // a room's own finding names its test (findings-own.js)
  if (c.kind === 'price' && c.item) return { lever: 'menu_margin', dish: c.item };
  if (c.kind === 'voids' || c.kind === 'comps') return { lever: 'void_comp' };
  // What the supplier asks change is a price on the invoice; what a delivery price changes is what an order leaves.
  if (c.kind === 'vendor' && c.skus?.length) return { lever: 'supplier', dish: c.skus.join('; ') };
  if (c.kind === 'markup') return { lever: 'delivery' };
  if (c.lever === 'Labour') return { lever: c.id === 'ot' ? 'overtime' : 'labour' };
  if (c.lever === 'Throughput') return { lever: 'turns' };
  return null;
}

const OPEN = new Set(['running', 'waiting']);

/**
 * Where this finding stands against the room's windows. The newest matching
 * window wins (a dish test only matches the same dish).
 * @param {{ kind: string, item?: string, id: string, lever: string, prevent?: boolean }} c
 * @param {{ roomId: string, lever: string, dish?: string | null, status: string, startedAt?: string }[]} windows
 * @param {string} roomId
 * @returns {{ state: 'untestable' | 'none' | 'testing' | 'verified' | 'reversed' | 'ended', window?: object }}
 */
export function findingStatus(c, windows, roomId) {
  const t = findingTest(c);
  if (!t) return { state: 'untestable' };
  const mine = (windows || [])
    .filter((w) => w.roomId === roomId && w.lever === t.lever && (!t.dish || w.dish === t.dish))
    .sort((a, b) => String(b.startedAt ?? '').localeCompare(String(a.startedAt ?? '')));
  const w = mine[0];
  if (!w) return { state: 'none' };
  if (OPEN.has(w.status)) return { state: 'testing', window: w };
  if (w.status === 'verified') return { state: 'verified', window: w };
  if (w.status === 'reversed') return { state: 'reversed', window: w };
  return { state: 'ended', window: w };
}

/** The feed each input kind arrives on (the names in model.js BASE_FEEDS). */
export const NEEDS_FEED = { recipes: 'Recipe costs', counts: 'Inventory counts', waste: 'Waste log', invoices: 'Invoices', channels: 'Delivery statements', exceptions: 'Toast', toast: 'Toast', time: '7shifts', kitchen: 'Kitchen display' };

/**
 * The one rule for "this can't be acted on yet", shared by every page, the
 * plan, Sous and the crew. A finding is held when its dish's plate cost is a
 * guess, or when the feed it needs isn't current (recipe costs the room has
 * just entered count as current). A held finding is shown for context, never
 * chosen for the plan and never suggested.
 * @param {{ kind: string, item?: string, needs?: string }} c
 * @param {{ menu?: { key: string, costEstimated?: boolean }[], recipesEntered?: boolean }} room
 * @param {{ name: string, state: string, last?: string }[]} feeds the room's derived feeds (d.feeds)
 * @returns {string | null}
 */
export function heldReason(c, room, feeds) {
  if (c.kind === 'price' && c.item) {
    const dish = (room.menu || []).find((m) => m.key === c.item);
    if (dish?.costEstimated) return 'This dish’s plate cost is estimated. Enter its recipe cost before changing its price.';
  }
  if (c.needs && !(c.needs === 'recipes' && room.recipesEntered)) {
    const feed = (feeds || []).find((f) => f.name === NEEDS_FEED[c.needs]);
    if (feed && feed.state !== 'healthy') return `Needs current ${feed.name.toLowerCase()} (last ${feed.last}). Bring them in on Data inputs first.`;
  }
  return null;
}

/**
 * Why a finding is held, or null. deriveRoom stamps every candidate with
 * `blocked` (heldReason against the room's feeds), so this answers the same
 * as blockedReason on every page; a dish whose cost became a guess since is
 * still caught from the room passed in.
 * @param {{ kind: string, item?: string, needs?: string, blocked?: string | null }} c
 * @param {{ menu?: { key: string, costEstimated?: boolean }[], recipesEntered?: boolean }} room
 * @returns {string | null} why it's blocked, or null
 */
export function findingBlocked(c, room) {
  const cost = heldReason({ kind: c.kind, item: c.item }, room, []);
  if (cost) return cost;
  if ('blocked' in c) return c.blocked ?? null;
  if (c.needs === 'recipes' && !room.recipesEntered) return 'This rests on recipe costs that aren’t current. Update them before acting.';
  return null;
}
