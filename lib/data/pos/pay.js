/**
 * Pay for a POS that keeps clock hours with no pay rate (Clover).
 *
 * The owner types each person's hourly rate once (server/pos-feeds.ts savePayRates). Here a time row with no rate
 * and no pay takes that person's rate, and its pay is its hours times the rate: Calculated, plain arithmetic on the
 * room's own clock hours and a rate the owner gave. A row the POS priced itself is never touched, and a person with
 * no typed rate stays unpriced (listed in `missing`), never given an average or a guess.
 *
 * What it leaves out, and says: pay is straight time, so the overtime premium is not added to labor cost here
 * (the same as lib/data/pos/overtime.js), and a rate that changed mid-quarter prices every kept shift at today's.
 *
 * Pure JS.
 */

const key = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const num = (v) => { const n = Number(String(v ?? '').replace(/[$,]/g, '')); return Number.isFinite(n) ? n : 0; };
const money = (n) => (Math.round(n * 100) / 100).toFixed(2);

/**
 * @param {Record<string,string>[]} rows export-shaped time rows (Employee, Wage, 'Payable Hours', 'Total Hours', 'Total Pay')
 * @param {Record<string, number>} rates hourly rate by person's name as the POS spells it
 * @returns {{ rows: Record<string,string>[], filled: number, missing: string[] }} new rows; `filled` = rows priced here,
 *   `missing` = people with unpriced hours and no typed rate
 */
export function fillPay(rows, rates) {
  const by = new Map(Object.entries(rates || {}).filter(([, r]) => Number.isFinite(+r) && +r > 0).map(([n, r]) => [key(n), +r]));
  const missing = new Set();
  let filled = 0;
  const out = (Array.isArray(rows) ? rows : []).map((r) => {
    if (num(r.Wage) > 0 || num(r['Total Pay']) > 0) return r;
    const hours = num(r['Payable Hours']) || num(r['Total Hours']);
    if (!(hours > 0)) return r;
    const rate = by.get(key(r.Employee));
    if (rate == null) { if (key(r.Employee)) missing.add(String(r.Employee).trim()); return r; }
    filled += 1;
    return { ...r, Wage: money(rate), 'Total Pay': money(rate * hours) };
  });
  return { rows: out, filled, missing: [...missing].sort() };
}

/** The people on the time rows whose hours carry no pay, each once, as the POS spells them. */
export function unpricedPeople(rows) {
  return fillPay(rows, {}).missing;
}
