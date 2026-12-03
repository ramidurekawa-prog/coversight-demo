/* The sample group's monthly close, computed from its verification packets.
   Pure. A packet accrues its bookable rate a day at a time from the day it
   started (\`since\`) until it paused or until now; a month's operational
   claim is those days at the lower bound, its point estimate the same days
   at the point. Reconciled is the lesser of the claim and what the books
   showed (\`close.books\`). The fee is the subscription per room plus the fee
   share of reconciled savings (lib/data/billing.js DEFAULT_PRICING). */
import { DEFAULT_PRICING } from './billing.js';

const MON = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const DAY = 864e5;
/** "Jun 22" in the sample's year → UTC ms. */
function parseDay(s, year) {
  const m = /([A-Z][a-z]{2}) (\d{1,2})/.exec(String(s || ''));
  return m ? Date.UTC(year, MON[m[1]], +m[2]) : null;
}

/** Days a packet accrued inside one month ("2026-09"), counting the start day, up to the pause or today. */
export function accrualDaysIn(p, ym, nowIso) {
  const year = +nowIso.slice(0, 4);
  const start = parseDay(p.since, year);
  if (start == null) return 0;
  const paused = /Paused/.test(p.held || '') ? parseDay(p.held, year) : null; // the pause day itself does not accrue
  const end = paused ?? Date.parse(`${nowIso}T00:00:00Z`); // through yesterday: today has not closed
  const [y, m] = ym.split('-').map(Number);
  const from = Math.max(start, Date.UTC(y, m - 1, 1));
  const to = Math.min(end, Date.UTC(y, m, 1));
  return Math.max(0, Math.round((to - from) / DAY));
}

const accrues = (p) => p.outcome === 'verified' || p.outcome === 'limited';

/**
 * One month's package: a row per claim (operational lower bound, point,
 * books, reconciled), the reversals, and the total reconciled.
 * @param {any} ds the dataset (proof, close, now, rooms)
 * @param {string} ym e.g. "2026-09"
 */
export function samplePackage(ds, ym) {
  const close = ds.close || { books: {}, gl: {} };
  const now = ds.now?.iso;
  const roomName = (id) => ds.rooms?.[id]?.profile?.short || id;
  const rows = ds.proof.filter(accrues).map((p) => {
    const days = accrualDaysIn(p, ym, now);
    const op = (p.bookable / 7) * days;
    const point = p.point != null ? (p.point / 7) * days : null;
    const b = ym === close.period ? close.books?.[p.id] : null;
    // A claim whose guardrail has paused it is held out of the package until it is back inside.
    const eligible = !p.paused;
    const rec = !eligible ? 0 : b?.ledger != null ? Math.min(op, b.ledger) : op;
    return { id: p.id, claim: p.title, room: roomName(p.loc), gl: close.gl?.[p.id] || null, days, op, point, books: b?.ledger ?? null, timing: b?.timing ?? null, variance: b?.variance ?? null, varianceNote: b?.varianceNote ?? null, rec, eligible };
  }).filter((r) => r.days > 0);
  const reversed = ds.proof.filter((p) => p.outcome === 'reversed' && p.removed).map((p) => ({ id: p.id, claim: p.title, room: roomName(p.loc), gl: close.gl?.[p.id] || null, removed: p.removed, since: p.since, held: p.held }));
  return { period: ym, rows, reversed, reconciled: rows.reduce((t, r) => t + r.rec, 0), approvedOn: ym === close.period ? close.approvedOn : null };
}

/** The sample's invoices for a run of months: subscription for every room, the fee on what was reconciled. */
export function sampleInvoices(ds, months, pricing = DEFAULT_PRICING) {
  const rooms = Object.keys(ds.rooms || {}).length;
  const sub = (pricing.perRoomMonthlyCents / 100) * rooms;
  const fee = pricing.feePct / 100;
  return months.map((ym) => {
    const pk = samplePackage(ds, ym);
    const r = Math.round(pk.reconciled);
    return { period: ym, reconciled: r, sub, fee: r * fee, kept: r - sub - r * fee, rooms, perRoom: pricing.perRoomMonthlyCents / 100, feePct: pricing.feePct };
  });
}
