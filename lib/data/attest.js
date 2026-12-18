/**
 * The outside check (Ramidu, 2026-12-18): an accountant who is not part of the
 * group signs off on a month's savings statement. Inside the group the
 * controller already matches every saving to the books and approves the month
 * (Accountant screen); this is the step an auditor or a lender would ask for:
 * someone with nothing to gain looks at the same statement and puts their name
 * to it, or declines with a reason.
 *
 * Rules:
 *  - Only an approved month can be sent, and what is sent is frozen: the
 *    statement is the approved package exactly as approved, with a code made
 *    from its contents (statementCode). If the month is approved again with
 *    different lines, the earlier sign-off stays on file but no longer covers it.
 *  - The reviewer ticks each thing they checked (ATTEST_CHECKS) and gives a
 *    name and firm; a decline needs a reason. A decision is final: a second
 *    one is refused.
 *  - Never a sample group: sample figures are never put in front of an outside
 *    reviewer as a restaurant's.
 *  - The link is a secret: only its hash is kept, it lasts ATTEST_DAYS, and the
 *    page shows the statement and nothing else of the group.
 *
 * Pure JS: the server (server/attest.ts), the public page and the tests share it.
 */
import { booksSplit } from './billing.js';
import { METHOD_LABEL } from './pilot.js';

export const ATTEST_VERSION = 'statement-1';
/** How long a link stays open. */
export const ATTEST_DAYS = 30;

/** What the outside reviewer confirms, each one ticked on its own. */
export const ATTEST_CHECKS = Object.freeze([
  { key: 'books', say: 'Each saving’s books figure matches the restaurant’s general ledger for the month.' },
  { key: 'method', say: 'Each saving was measured against a comparison picked before the result was known, as the statement says, and only its cautious end is counted.' },
  { key: 'independent', say: 'I am not an owner, manager or employee of this group, and I have no share in Coversight’s fee.' },
]);

const str = (x, n = 120) => String(x ?? '').trim().slice(0, n);
const cents = (x) => (Number.isFinite(Number(x)) ? Math.round(Number(x)) : 0);

/**
 * The statement an outside reviewer sees, built from an approved package (server/billing.ts stampApproval's
 * frozen lines). `roomName` turns a room id into its name; `methodOf` gives each saving's test method.
 * @param {{ group: string, period: string, approval: any, roomName?: (id: string) => string, methodOf?: (windowId: string) => string|null }} input
 */
export function buildStatement({ group, period, approval, roomName = (id) => id, methodOf = () => null }) {
  const accruals = Array.isArray(approval?.accruals) ? approval.accruals : [];
  const split = booksSplit(accruals);
  const lines = accruals.map((a) => {
    const m = methodOf(a.windowId);
    return {
      title: str(a.title, 200), room: str(roomName(a.roomId), 80), method: m ? (METHOD_LABEL[m] ?? m) : 'Not recorded',
      days: cents(a.days), measuredCents: cents(a.opCents ?? a.cents), booksCents: a.booksCents == null ? null : cents(a.booksCents), countedCents: cents(a.cents),
    };
  }).sort((x, y) => x.title.localeCompare(y.title) || x.room.localeCompare(y.room));
  return {
    v: ATTEST_VERSION,
    group: str(group, 120), period: str(period, 7),
    approvedBy: str(approval?.by?.name, 80) || null, approvedAt: typeof approval?.at === 'string' ? approval.at.slice(0, 10) : null, approval: Number.isInteger(approval?.version) ? approval.version : null,
    lines,
    totals: {
      measuredCents: lines.reduce((t, l) => t + l.measuredCents, 0),
      reconciledCents: cents(split.confirmedReconciledCents),
      notInBooksCents: cents(split.unsupportedByBooksCents),
      awaitingLines: split.pendingLines,
    },
    rule: 'A saving counts at the lower of what the test measured at its cautious end and what the books show for it. Nothing estimated or modeled is on this statement.',
  };
}

/** Keys in a fixed order, so the same statement always reads the same text (and gets the same code). */
export function canonical(x) {
  if (Array.isArray(x)) return `[${x.map(canonical).join(',')}]`;
  if (x && typeof x === 'object') return `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${canonical(x[k])}`).join(',')}}`;
  return JSON.stringify(x ?? null);
}

/** The short code printed on the statement, from the hash of its contents ("3F2A-91C0-7D4E"). @param {string} hashHex */
export const statementCode = (hashHex) => String(hashHex || '').slice(0, 12).toUpperCase().replace(/(.{4})(?=.)/g, '$1-');

/**
 * Where a request stands. `currentHash` is the hash of the month's statement as approved now (null: no
 * approval stands), so a sign-off on an earlier version says it no longer covers the month.
 * @param {any} req
 * @param {{ now?: number, currentHash?: string|null }} [opts]
 * @returns {'requested'|'signed'|'declined'|'expired'|'superseded'|null}
 */
export function attestState(req, { now = Date.now(), currentHash = undefined } = {}) {
  if (!req) return null;
  if (req.decision?.kind === 'signed') return currentHash !== undefined && currentHash !== req.hash ? 'superseded' : 'signed';
  if (req.decision?.kind === 'declined') return 'declined';
  if (currentHash !== undefined && currentHash !== req.hash) return 'superseded';
  return Date.parse(req.expiresAt) <= now ? 'expired' : 'requested';
}

/**
 * Check what the reviewer sent. Returns the clean decision or the first thing wrong with it, in words.
 * @returns {{ ok: true, decision: any } | { ok: false, error: string }}
 */
export function readDecision(input) {
  const kind = input?.decision === 'signed' || input?.decision === 'declined' ? input.decision : null;
  if (!kind) return { ok: false, error: 'Choose to sign off or to decline.' };
  const name = str(input.name, 80), firm = str(input.firm, 120), credential = str(input.credential, 80), note = str(input.note, 2000);
  if (name.length < 2) return { ok: false, error: 'Type your full name.' };
  if (kind === 'signed') {
    if (firm.length < 2) return { ok: false, error: 'Type your firm, or "Independent" if you work on your own.' };
    const ticked = ATTEST_CHECKS.filter((c) => input?.checks?.[c.key] === true).map((c) => c.key);
    if (ticked.length !== ATTEST_CHECKS.length) return { ok: false, error: 'Tick each thing you checked. If you could not check one, decline and say which.' };
    return { ok: true, decision: { kind, name, firm, credential: credential || null, note: note || null, checks: ticked } };
  }
  if (note.length < 5) return { ok: false, error: 'Say what you could not confirm, so the restaurant can fix it.' };
  return { ok: true, decision: { kind, name, firm: firm || null, credential: credential || null, note, checks: [] } };
}
