// One place to say "this room's data changed". Anything that keeps a derived
// result in memory (the Service page's forecast, Covercast's slow parts)
// registers here and forgets what it kept, so the next read is worked out from
// what is stored now. Writers call dataChanged() after their write commits.
//
// In-memory only: it clears this server instance. Other instances are bounded
// by their own short time limits and by content fingerprints in their keys
// (lib/data/forecast/cache.js), so a stale entry can be late but never wrong
// for long, and never another group's.
type Listener = (orgId: string, roomId?: string) => void;
const listeners = new Set<Listener>();

export function onDataChange(fn: Listener) { listeners.add(fn); return () => { listeners.delete(fn); }; }

/** A room's inputs, signals or synced days changed (no room: the whole group). */
export function dataChanged(orgId: string, roomId?: string) {
  for (const fn of listeners) { try { fn(orgId, roomId); } catch { /* a cache that fails to clear must not fail the write */ } }
}
