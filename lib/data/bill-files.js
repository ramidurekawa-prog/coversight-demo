/* A supplier's own file (CSV or Excel, from its website or attached to its
 * email) as one raw invoice per invoice number. No AI is needed: the columns
 * say what they are. Pure, so the browser and the server read it the same. */
import { mapColumns, gridToTable, parseRows } from './ingest.js';
import { rowsToBills } from './bills.js';
import { route } from './sniff.js';

export const SHEET = /\.(csv|tsv|txt|xlsx|zip)$/i;

/**
 * @param {{ name: string, bytes?: Uint8Array, text?: string, type?: string }[]} files
 * @returns {{ bills: any[], loose: number }} raw invoices for toDraft(), and how many lines had no invoice number or supplier
 */
export function sheetBills(files) {
  const bills = [];
  let loose = 0;
  for (const m of route(files).manual) {
    const kind = m.kind === 'invoices' || m.also?.includes('invoices') ? 'invoices' : null;
    if (!kind) continue;
    const t = gridToTable(parseRows(m.csv));
    const { map } = mapColumns(t.headers, kind);
    const rows = t.rows.map((r) => Object.fromEntries(Object.entries(map).map(([h, k]) => [k, r[h]])));
    const out = rowsToBills(rows);
    bills.push(...out.bills);
    loose += out.loose.length;
  }
  return { bills, loose };
}
