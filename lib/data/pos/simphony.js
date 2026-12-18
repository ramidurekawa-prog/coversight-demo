/**
 * Oracle MICROS Simphony → the canonical POS day. Ready, not connected.
 *
 * Written from the field names in Oracle's Business Intelligence API
 * reference (Reporting and Analytics 20.1, /bi/v1/{org}/…), not run against a
 * live Simphony site: confirm on the first real one.
 *   https://docs.oracle.com/en/industries/food-beverage/back-office/20.1/biapi/
 *
 *   getGuestChecks          guestChecks[]: guestCheckId, chkNum, opnUTC, clsdUTC,
 *                           clsdFlag, gstCnt, subTtl, dscTtl (negative), chkTtl,
 *                           tipTotal, taxes[].taxCollTtl, tblName, otNum, empNum,
 *                           detailLines[]: dspQty, aggTtl, vdFlag, detailUTC,
 *                           and one of menuItem { miNum }, discount, tenderMedia
 *   getTimeCardDetails      timeCardDetails[]: empNum, jcNum, clkInUTC, clkOutUTC,
 *                           regHrs, ovt1Hrs…ovt4Hrs, regPay, ovt1Pay…ovt4Pay
 *   get…Dimensions          menuItems[] (num, name, majGrpName, famGrpName),
 *                           employees[] (num, fName, lName), orderTypes[] (num,
 *                           name), jobCodes[] (num, name)
 *
 * Money arrives in the currency's own units (dollars), as decimals. A check's
 * net is built from its own lines (menu item totals less discounts) so it does
 * not lean on how one site defines subTtl.
 *
 * What this reading does not say is listed in `gaps`, never guessed:
 *   comps   comps arrive as discounts.
 *   guests  only when a check has no gstCnt at all.
 *
 * Pure JS: no network, no server imports, no credentials.
 */
import { localStamp } from '../toast-api.js';
import { CHANNEL_LABEL, DEFAULT_TZ, POS_VERSION, channelFromLabel, instant } from './canonical.js';

const list = (x) => (Array.isArray(x) ? x : []);
const obj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
/** A Simphony amount → a number; missing is 0; anything unreadable is refused. */
function amount(v, at) {
  if (v == null || v === '') return 0;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) throw new Error(`${at}: '${String(v).slice(0, 20)}' is not an amount`);
  return n;
}
const c2 = (n) => Math.round(n * 100) / 100;
const byNum = (rows) => new Map(list(rows).filter(obj).map((r) => [String(r.num), r]));
const ref = (n) => (n == null || n === '' ? '' : `sim:${String(n).replace(/[\s@]/g, '')}`);

/**
 * @param {{ guestChecks?: any[], timeCards?: any[], menuItems?: any[], employees?: any[], orderTypes?: any[], jobCodes?: any[], date?: string, tz?: string }} input
 * @returns the canonical day (./canonical.js), source 'simphony'
 */
export function fromSimphony({ guestChecks = [], timeCards = [], menuItems = [], employees = [], orderTypes = [], jobCodes = [], date, tz = DEFAULT_TZ } = {}) {
  const items = byNum(menuItems), types = byNum(orderTypes), jobs = byNum(jobCodes);
  const people = {};
  for (const e of list(employees)) {
    if (!obj(e) || e.num == null) continue;
    const name = `${String(e.fName ?? '').trim()} ${String(e.lName ?? '').trim()}`.trim();
    if (name) people[ref(e.num)] = name;
  }
  const gaps = new Set(['comps']);
  const orders = [];
  list(guestChecks).forEach((g, gi) => {
    if (!obj(g)) return;
    const at = `guestChecks[${gi}]`;
    const id = String(g.guestCheckId ?? g.chkNum ?? '');
    const openedAt = instant(g.opnUTC), closedAt = instant(g.clsdUTC);
    const lines = [], payments = [];
    let gross = 0, voids = 0, lineOff = 0;
    list(g.detailLines).forEach((d, j) => {
      if (!obj(d)) return;
      const lat = `${at}.detailLines[${j}]`;
      const total = amount(d.aggTtl, `${lat}.aggTtl`);
      const voided = d.vdFlag === true;
      if (obj(d.menuItem)) {
        const mi = items.get(String(d.menuItem.miNum));
        const qty = d.dspQty == null ? 1 : amount(d.dspQty, `${lat}.dspQty`);
        if (voided) voids += Math.abs(total); else gross += total;
        const when = instant(d.detailUTC) ?? openedAt;
        lines.push({ name: String(mi?.name ?? `Item ${d.menuItem.miNum ?? ''}`).trim(), category: String(mi?.majGrpName ?? ''), group: String(mi?.famGrpName ?? ''), qty, net: c2(voided ? 0 : total), gross: c2(Math.abs(total)), voided, orderedAt: when, sentAt: when });
      } else if (obj(d.discount) && !voided) {
        lineOff += Math.abs(total);
      } else if (obj(d.tenderMedia) && !voided) {
        payments.push({ id: `${id}:${d.dtlId ?? j}`, paidAt: instant(d.detailUTC) ?? closedAt, refund: 0, refundedAt: null });
      }
    });
    // The check's own discount total when it sends one; else the discount lines.
    const discounts = g.dscTtl != null && g.dscTtl !== '' ? Math.abs(amount(g.dscTtl, `${at}.dscTtl`)) : lineOff;
    const tax = list(g.taxes).reduce((s, t, k) => s + amount(t?.taxCollTtl, `${at}.taxes[${k}].taxCollTtl`), 0);
    const tips = amount(g.tipTotal, `${at}.tipTotal`);
    const voided = lines.length > 0 && lines.every((l) => l.voided);
    const label = String(types.get(String(g.otNum))?.name ?? '').trim();
    const channel = channelFromLabel(label);
    let guests = null;
    if (g.gstCnt != null && g.gstCnt !== '' && Number.isFinite(+g.gstCnt)) guests = Math.max(0, Math.round(+g.gstCnt));
    else if (!voided) gaps.add('guests');
    orders.push({
      id, openedAt, closedAt, paidAt: closedAt, channel, diningOption: label || CHANNEL_LABEL[channel], guests,
      serverRef: ref(g.empNum), table: String(g.tblName ?? ''),
      net: c2(voided ? 0 : gross - discounts), tax: c2(voided ? 0 : Math.max(0, tax)), tips: c2(voided ? 0 : Math.max(0, tips)), discounts: c2(voided ? 0 : discounts),
      voids: c2(voids), comps: 0, voided, items: lines, payments,
    });
  });

  const labor = [];
  list(timeCards).forEach((t, i) => {
    if (!obj(t)) return;
    const at = `timeCards[${i}]`;
    const sum = (keys) => keys.reduce((s, k) => s + amount(t[k], `${at}.${k}`), 0);
    const reg = amount(t.regHrs, `${at}.regHrs`), ot = sum(['ovt1Hrs', 'ovt2Hrs', 'ovt3Hrs', 'ovt4Hrs']);
    const pay = amount(t.regPay, `${at}.regPay`) + sum(['ovt1Pay', 'ovt2Pay', 'ovt3Pay', 'ovt4Pay']);
    labor.push({
      employeeRef: ref(t.empNum), role: String(jobs.get(String(t.jcNum))?.name ?? ''), inAt: instant(t.clkInUTC), outAt: instant(t.clkOutUTC),
      hours: c2(Math.max(0, reg + ot)), wages: c2(Math.max(0, pay)), regularHours: c2(Math.max(0, reg)), overtimeHours: c2(Math.max(0, ot)),
    });
  });

  const day = { version: POS_VERSION, date: '', source: 'simphony', tz, currency: 'USD', orders, labor, people, gaps: [...gaps] };
  const first = [...orders.map((o) => o.openedAt), ...labor.map((l) => l.inAt)].filter(Boolean).sort()[0];
  day.date = date ? String(date).slice(0, 10) : first ? localStamp(first, tz).slice(0, 10) : '';
  return day;
}
