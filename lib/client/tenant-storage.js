// What this browser keeps that belongs to one group: unsaved rows on the Data
// page, the latest save attempts, meeting notes, daily entries and the room in
// view. These are stored under a room id, and room ids are not unique across
// groups (every copy of the sample has the same ones), so without an owner
// stamp a second person on the same browser, or the same person in another
// group, would be shown the first group's rows.
//
// The stamp is the person and the group together. When either changes, what
// the last one left is removed before anything reads it. Preferences that say
// nothing about a restaurant (theme, which sidebar groups are open, layouts)
// are kept.

export const OWNER_KEY = 'cv-owner';

/** Exact keys and key prefixes that hold a group's own data. A new browser store for restaurant data must be added here. */
export const TENANT_KEYS = ['coversight-demo:v2', 'coversight-demo:v1', 'cv-input-attempts', 'coversight-daily:v1', 'cv-pos-choice'];
export const TENANT_PREFIXES = ['cv-input-draft:', 'coversight-demo:meeting:', 'cv-last-upload:'];

let claimed = false;
/** False until this page load knows whose stored data it is looking at. Readers of tenant keys return nothing before then. */
export const storageClaimed = () => claimed;

const isTenantKey = (k) => TENANT_KEYS.includes(k) || TENANT_PREFIXES.some((p) => k.startsWith(p));

/** Remove everything a group left in this browser. @param {Storage} storage */
export function clearTenantStorage(storage) {
  const gone = [];
  for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k && isTenantKey(k)) gone.push(k); }
  gone.forEach((k) => storage.removeItem(k));
  return gone.length;
}

/** The stamp for a signed-in person in a group, or the browser-only demo. */
export function ownerOf(viewer, org) {
  return viewer?.userId && org?.id ? `${viewer.userId}:${org.id}` : 'local';
}

/**
 * Make this browser's stored data belong to `owner`. If it was someone
 * else's (or nobody stamped it), it is cleared first.
 * @param {Storage} storage
 * @param {string} owner
 * @returns {boolean} true when stored data was cleared
 */
export function claimStorage(storage, owner) {
  claimed = true;
  const was = storage.getItem(OWNER_KEY);
  if (was === owner) return false;
  // The browser-only demo on a host with no backend, never stamped: nobody else's data can be here, so it is kept.
  if (was === null && owner === 'local') { storage.setItem(OWNER_KEY, owner); return false; }
  clearTenantStorage(storage);
  storage.setItem(OWNER_KEY, owner);
  return true;
}
