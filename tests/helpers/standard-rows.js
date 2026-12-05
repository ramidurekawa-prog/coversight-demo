/**
 * Hand-written rows in the standard shapes (lib/data/standard.js toStandard,
 * the std_* tables in server/db/schema.ts), for tests of lib/data/detail.js,
 * lib/data/day-quality.js and server/brain-detail.ts. No names: people are opaque references. Every
 * figure here is made up for the test.
 *
 * One business day, Saturday 2026-10-24 in America/Los_Angeles (UTC-7):
 *   lunch   c1 12:05 (2 guests, $42.50), c2 12:40 (3, $61.00)
 *   dinner  c3 18:10 (4, $128.75), c4 18:50 (2, $73.00), c5 19:15 voided, c6 19:30 (5, $180.40)
 *   late    c7 00:30 the next morning (2, $24.00): still Saturday's business day
 *   worked  w1 server 11-15, w2 server 17-22, w3 server 17-21, w4 cook 16:30-22:30
 *   sched   the same, except s3 was scheduled 17-22 (w3 went home an hour early)
 */
export const TZ = 'America/Los_Angeles';
export const DATE = '2026-10-24';

const check = (checkId, openedAt, guests, netCents, over = {}) => ({
  checkId, openedAt, closedAt: null, paidAt: null, channel: 'dine_in', diningOption: null,
  guests, netCents, taxCents: Math.round(netCents * 0.1), tipsCents: 0, discountCents: 0, voidCents: 0, compCents: 0,
  voided: false, serverRef: 'srv:a1', tableRef: null, ...over,
});

export const CHECKS = [
  check('c1', '2026-10-24T19:05:00Z', 2, 4250),
  check('c2', '2026-10-24T19:40:00Z', 3, 6100),
  check('c3', '2026-10-25T01:10:00Z', 4, 12875),
  check('c4', '2026-10-25T01:50:00Z', 2, 7300),
  check('c5', '2026-10-25T02:15:00Z', 2, 3000, { voided: true, voidCents: 3000 }),
  check('c6', '2026-10-25T02:30:00Z', 5, 18040),
  check('c7', '2026-10-25T07:30:00Z', 2, 2400),
];

const line = (checkId, lineNo, name, qty, netCents, over = {}) => ({
  checkId, lineNo, name, category: 'Food', menuGroup: null, qty, netCents, grossCents: null, voided: false, orderedAt: null, sentAt: null, modifiers: null, ...over,
});

export const LINES = [
  line('c1', 1, 'Dish A', 2, 4250),
  line('c2', 1, 'Dish B', 3, 6100),
  line('c3', 1, 'Dish A', 2, 5000),
  line('c3', 2, 'Dish C', 2, 7875),
  line('c4', 1, 'Dish B', 2, 7300, { voided: false }),
  line('c4', 2, 'Dish C', 1, 0, { voided: true }),
  line('c5', 1, 'Dish A', 1, 3000),
  line('c6', 1, 'Dish C', 5, 18040),
  line('c7', 1, 'Dish B', 1, 2400),
];

const shift = (kind, shiftNo, employeeRef, role, startAt, endAt, hours) => ({
  kind, shiftNo, employeeRef, role, startAt, endAt, hours,
  regularHours: kind === 'worked' ? hours : null, overtimeHours: kind === 'worked' ? 0 : null,
  rateCents: kind === 'worked' ? 1800 : null, wageCents: kind === 'worked' ? hours * 1800 : null,
});

export const WORKED = [
  shift('worked', 1, 'emp:01', 'Server', '2026-10-24T18:00:00Z', '2026-10-24T22:00:00Z', 4),
  shift('worked', 2, 'emp:02', 'Server', '2026-10-25T00:00:00Z', '2026-10-25T05:00:00Z', 5),
  shift('worked', 3, 'emp:03', 'Server', '2026-10-25T00:00:00Z', '2026-10-25T04:00:00Z', 4),
  shift('worked', 4, 'emp:04', 'Line Cook', '2026-10-24T23:30:00Z', '2026-10-25T05:30:00Z', 6),
];

export const SCHEDULED = [
  shift('scheduled', 1, '7s:01', 'Server', '2026-10-24T18:00:00Z', '2026-10-24T22:00:00Z', 4),
  shift('scheduled', 2, '7s:02', 'Server', '2026-10-25T00:00:00Z', '2026-10-25T05:00:00Z', 5),
  shift('scheduled', 3, '7s:03', 'Server', '2026-10-25T00:00:00Z', '2026-10-25T05:00:00Z', 5),
  shift('scheduled', 4, '7s:04', 'Line Cook', '2026-10-24T23:30:00Z', '2026-10-25T05:30:00Z', 6),
];

/** One stored std day: the latest revision's rows. */
export const STD_DAY = { date: DATE, source: 'toast', tz: TZ, revision: 1, checks: CHECKS, lines: LINES, shifts: [...WORKED, ...SCHEDULED] };

/** A second day where one check's guests are unknown. */
export const STD_DAY_UNKNOWN = {
  date: '2026-10-25', source: 'toast', tz: TZ, revision: 1,
  checks: [check('d1', '2026-10-25T19:00:00Z', 2, 3000), check('d2', '2026-10-25T19:20:00Z', null, 2500)],
  lines: [], shifts: [],
};

/** Revisions of std day rows (one per revision), as the std_days table keeps them. */
export const REVISIONS = [
  { date: '2026-10-20', source: 'toast', revision: 1, totals: { checks: 80, guests: 200, netCents: 500000, laborHours: 60, wageCents: 108000 }, gaps: [], builtAt: '2026-10-21T10:00:00Z' },
  { date: '2026-10-20', source: 'toast', revision: 2, totals: { checks: 80, guests: 200, netCents: 560000, laborHours: 60, wageCents: 108000 }, gaps: [], builtAt: '2026-10-23T10:00:00Z' },
  // A small correction (1%) stays in.
  { date: '2026-10-21', source: 'toast', revision: 1, totals: { checks: 70, guests: 180, netCents: 400000, laborHours: 55, wageCents: 99000 }, gaps: [], builtAt: '2026-10-22T10:00:00Z' },
  { date: '2026-10-21', source: 'toast', revision: 2, totals: { checks: 70, guests: 180, netCents: 404000, laborHours: 55, wageCents: 99000 }, gaps: [], builtAt: '2026-10-23T10:00:00Z' },
  // The POS could not give covers this day.
  { date: '2026-10-22', source: 'square', revision: 1, totals: { checks: 75, guests: null, netCents: 450000, laborHours: 58, wageCents: 104400 }, gaps: ['guests'], builtAt: '2026-10-23T10:00:00Z' },
];

/** Invoice lines: salmon rose 3.3% (with a duplicate and a cheaper same-day line), lemons 1.7%, one line too old. */
const inv = (day, invoiceRef, vendor, item, unit, billedQty, unitCents, fp) => ({
  source: 'deliveries', day, invoiceRef, vendor, item, unit, billedQty, receivedQty: billedQty, unitCents, totalCents: Math.round(unitCents * billedQty), fingerprint: fp,
});
export const INVOICE_LINES = [
  inv('2026-03-01', 'i0', 'Vendor A', 'Salmon', 'lb', 10, 900, 'fp0'),
  inv('2026-09-01', 'i1', 'Vendor A', 'Salmon', 'lb', 10, 1200, 'fp1'),
  inv('2026-09-01', 'i1', 'Vendor A', 'Salmon', 'lb', 10, 1200, 'fp1'),
  inv('2026-09-15', 'i2', 'Vendor A', 'Salmon', 'lb', 10, 1210, 'fp2'),
  inv('2026-09-15', 'i3', 'Vendor A', 'Salmon', 'lb', 5, 1180, 'fp3'),
  inv('2026-10-20', 'i4', 'Vendor A', 'Salmon', 'lb', 10, 1240, 'fp4'),
  inv('2026-09-01', 'i1', 'Vendor B', 'Lemons', 'case', 2, 3000, 'fp5'),
  inv('2026-10-20', 'i4', 'Vendor B', 'Lemons', 'case', 2, 3050, 'fp6'),
];

export const COUNT_LINES = [
  { day: '2026-10-25', item: 'Salmon', unit: 'lb', onHand: 17, opening: 25, received: 20, expected: 20, unitCents: 1200 },
  { day: '2026-10-25', item: 'Lemons', unit: 'case', onHand: 3, opening: 4, received: 2, expected: null, unitCents: 3050 },
];

/**
 * The canonical POS day these rows came from (127's fromStandard, by hand
 * here, the twin of lib/data/standard.js fromStandard): fed to toExportRows()
 * and seriesFromOrders() it must give what seriesFromStandard() gives, and
 * server/storage.ts storeDay() stores it as these same rows.
 * @param {{ date: string, source: string, tz?: string, checks?: any[], lines?: any[], shifts?: any[] }} day
 */
export function canonicalOf({ date, source, tz, checks = [], lines = [], shifts = [] }) {
  const d = (c) => (c == null ? null : c / 100);
  return {
    version: 'pos-1', date, source, tz, gaps: [],
    orders: checks.map((c) => ({
      id: c.checkId, openedAt: c.openedAt, closedAt: c.closedAt, channel: c.channel, guests: c.guests,
      net: d(c.netCents), tax: d(c.taxCents), tips: d(c.tipsCents), discounts: d(c.discountCents), voids: d(c.voidCents), comps: d(c.compCents),
      ...(c.voided ? { voided: true } : {}),
      items: lines.filter((l) => l.checkId === c.checkId).sort((a, b) => a.lineNo - b.lineNo).map((l) => ({
        name: l.name, category: l.category ?? '', qty: l.qty, net: d(l.netCents), ...(l.voided ? { voided: true } : {}), orderedAt: l.orderedAt ?? c.openedAt, sentAt: l.sentAt,
      })),
    })),
    labor: shifts.filter((s) => s.kind === 'worked').map((s) => ({ employeeRef: s.employeeRef, role: s.role, inAt: s.startAt, outAt: s.endAt, hours: s.hours, wages: d(s.wageCents) })),
  };
}
