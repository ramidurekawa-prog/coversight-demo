// The sample's test records (seed `proof`) in the test-window shape the
// verified record and the bills read (teardown P0-02): the sample's Verified
// record shows the same results Proof shows, never $0 beside Proof's figure.
// Only results that verified (or were verified and then reversed or paused)
// are passed; running, quarantined and unproven tests never are.
//
// Pure. Never used for a real group: its windows are its own.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Aug 24" (or "Reversed Aug 24") in `year` → "2026-08-24". */
function isoOf(label, year) {
  const m = /([A-Z][a-z]{2})\s+(\d{1,2})/.exec(String(label || ''));
  if (!m) return null;
  const mi = MONTHS.indexOf(m[1]);
  return mi < 0 ? null : `${year}-${String(mi + 1).padStart(2, '0')}-${String(+m[2]).padStart(2, '0')}`;
}
/** A sample method sentence → the method key billing reads. Matched controls and difference-in-differences compare. */
const methodOf = (m) => (/difference|matched/i.test(String(m || '')) ? 'diff_in_diff' : null);

/**
 * @param {any[]} proofs  the sample's test records (deriveRoom(...).proofs, or the group's)
 * @param {string} nowIso  the sample's today
 */
export function sampleWindows(proofs, nowIso) {
  const year = +String(nowIso).slice(0, 4);
  const out = [];
  for (const p of proofs || []) {
    const verified = p.outcome === 'verified' || p.outcome === 'limited';
    const reversed = p.outcome === 'reversed';
    if (!verified && !reversed) continue;
    const closedAt = isoOf(p.since, year);
    if (!closedAt) continue;
    const weekly = Math.round(Math.abs(verified ? p.bookable : (p.ledger?.[2] ?? p.point ?? 0)) * 100);
    out.push({
      id: p.id, title: p.title, roomId: p.loc, lever: p.lever ?? null, method: methodOf(p.method),
      status: reversed ? 'reversed' : 'verified', closedAt,
      bookedCents: verified ? weekly : 0, bookedCentsBeforeReversal: reversed ? weekly : undefined,
      reversedAt: reversed ? isoOf(p.held, year) : null,
      pausedAt: verified && p.paused ? isoOf(p.held, year) : null,
    });
  }
  return out;
}
