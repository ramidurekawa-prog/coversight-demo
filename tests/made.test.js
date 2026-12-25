// Proof that a fix beyond price and staffing was made (lib/data/made.js): each check reads only data that came in
// after the fix was marked done, against what the data said when it was approved.
import { describe, expect, it } from 'vitest';
import { checkMade, madeExpect, MADE_SOURCE, MADE_LEVER } from '../lib/data/made.js';
import { evidenceOf, evidenceFor } from '../lib/ai/evidence.js';

const APPROVED = '2026-11-02T15:00:00Z';
const DONE = '2026-11-03T15:00:00Z';

describe('supplier credit or price hold', () => {
  const room = { invoices: [{ item: 'salmon', vendor: 'Pacific', p0: 10, p1: 12, q0: 40, q1: 40, lines: 2, d0: '2026-09-30', d1: '2026-10-28' }] };
  const c = { id: 'own-vendor', lever: 'Purchasing', kind: 'vendor', skus: ['salmon'] };
  const ex = madeExpect(c, room, APPROVED);
  it('freezes the risen price and the price asked for', () => {
    expect(ex).toMatchObject({ type: 'made', check: 'supplier', finding: 'own-vendor', since: '2026-11-02', skus: [{ item: 'salmon', was: 12, target: 10, lines: 2, d1: '2026-10-28' }] });
  });
  it('waits for an invoice after the fix', () => {
    expect(checkMade(ex, room, DONE).ok).toBeNull();
  });
  it('confirms a price back at least half the way', () => {
    const later = { invoices: [{ ...room.invoices[0], p1: 10.5, lines: 3, d1: '2026-11-25' }] };
    const r = checkMade(ex, later, DONE);
    expect(r.ok).toBe(true);
    expect(r.note).toMatch(/salmon \$12\.00 → \$10\.50/);
  });
  it('says so when the next invoice still has the higher price', () => {
    const later = { invoices: [{ ...room.invoices[0], p1: 12, lines: 3, d1: '2026-11-25' }] };
    expect(checkMade(ex, later, DONE).ok).toBe(false);
  });
  it('is not sure about a small give-back', () => {
    const later = { invoices: [{ ...room.invoices[0], p1: 11.6, lines: 3, d1: '2026-11-25' }] };
    expect(checkMade(ex, later, DONE).ok).toBeNull();
  });
  it('a market drop the supplier kept is asked back to the market price', () => {
    const r2 = { invoices: [{ item: 'beef', vendor: 'V', p0: 10, p1: 10, q0: 5, q1: 5, lines: 2, d0: '2026-08-01', d1: '2026-10-01' }] };
    const e2 = madeExpect({ id: 'own-market-drop', lever: 'Purchasing', kind: 'vendor', skus: ['beef'], market: { beef: -20 } }, r2, APPROVED);
    expect(e2.skus[0]).toMatchObject({ was: 10, target: 8 });
    expect(checkMade(e2, { invoices: [{ ...r2.invoices[0], p1: 8.9, lines: 3 }] }, DONE).ok).toBe(true);
  });
});

describe('waste cut', () => {
  const counts = [{ item: 'greens', cost: 4 }];
  const before = Array.from({ length: 14 }, (_, i) => ({ item: 'greens', qty: 2, reason: 'Spoiled', date: `2026-10-${String(15 + i).padStart(2, '0')}` }));
  const room = { counts, waste: before };
  const ex = madeExpect({ id: 'own-waste', lever: 'Inventory', kind: 'fixed', skus: ['greens'] }, room, APPROVED);
  it('freezes a week of waste before the fix', () => {
    // 14 days × 2 × $4 = $112 over 14 days → $56 a week.
    expect(ex).toMatchObject({ check: 'waste', item: 'greens', weekCents: 5600 });
  });
  it('needs two weeks of the log after it was marked done', () => {
    const some = { counts, waste: [...before, { item: 'greens', qty: 1, reason: 'Spoiled', date: '2026-11-05' }] };
    expect(checkMade(ex, some, DONE).ok).toBeNull();
  });
  it('confirms a quarter less a week, and says so when it is as much', () => {
    const days = Array.from({ length: 14 }, (_, i) => `2026-11-${String(3 + i).padStart(2, '0')}`);
    const less = { counts, waste: [...before, ...days.map((date) => ({ item: 'greens', qty: 1, reason: 'Spoiled', date }))] };
    expect(checkMade(ex, less, DONE).ok).toBe(true);
    const same = { counts, waste: [...before, ...days.map((date) => ({ item: 'greens', qty: 2, reason: 'Spoiled', date }))] };
    expect(checkMade(ex, same, DONE).ok).toBe(false);
  });
});

describe('count gap closed', () => {
  const row = { item: 'cheese', open: 10, received: 40, close: 10, theo: 30, cost: 5, tol: 0.05, cat: 'Kitchen' };
  const room = { counts: [row], menu: [], waste: [] };
  const ex = madeExpect({ id: 'own-usage', lever: 'Inventory', kind: 'usage', skus: ['cheese'] }, room, APPROVED);
  it('freezes the gap', () => expect(ex.skus[0]).toMatchObject({ item: 'cheese', pct: 0.33 }));
  it('waits for a new count', () => expect(checkMade(ex, room, DONE).ok).toBeNull());
  it('confirms the gap at half or less, and says so when it holds', () => {
    expect(checkMade(ex, { ...room, counts: [{ ...row, close: 18 }] }, DONE).ok).toBe(true);
    expect(checkMade(ex, { ...room, counts: [{ ...row, close: 11 }] }, DONE).ok).toBe(false);
  });
});

describe('delivery prices raised', () => {
  const room = { channels: [{ k: 'dine', avg: 40, sales: 1000 }, { k: 'dd', avg: 30, sales: 600 }, { k: 'ue', avg: 32, sales: 400 }] };
  const ex = madeExpect({ kind: 'markup' }, room, APPROVED);
  it('freezes each app\'s average order', () => expect(ex.apps).toEqual([{ k: 'dd', avg: 30, sales: 600 }, { k: 'ue', avg: 32, sales: 400 }]));
  it('waits for a new statement', () => expect(checkMade(ex, room, DONE).ok).toBeNull());
  it('confirms a rise on every app, says so when neither moved', () => {
    expect(checkMade(ex, { channels: [{ k: 'dd', avg: 32, sales: 640 }, { k: 'ue', avg: 34, sales: 420 }] }, DONE).ok).toBe(true);
    expect(checkMade(ex, { channels: [{ k: 'dd', avg: 30.2, sales: 610 }, { k: 'ue', avg: 32.1, sales: 410 }] }, DONE).ok).toBe(false);
    // One app up, the other not yet: not a call either way.
    expect(checkMade(ex, { channels: [{ k: 'dd', avg: 32, sales: 640 }, { k: 'ue', avg: 32, sales: 400 }] }, DONE).ok).toBeNull();
  });
});

describe('kitchen rush', () => {
  const night = (iso, min) => ({ iso, hours: { 18: [20, min, 20], 19: [20, min, 20] } });
  const fridays = ['2026-10-02', '2026-10-09', '2026-10-16', '2026-10-23', '2026-10-30'];
  const room = { tickets: { own: true, target: 14, nights: fridays.map((d) => night(d, 20)) } };
  const ex = madeExpect({ id: 'own-kitchen', lever: 'Kitchen', kind: 'fixed' }, room, APPROVED);
  it('freezes the rush days and hours', () => expect(ex).toMatchObject({ check: 'kitchen', days: ['Fri'], from: 17, to: 22 }));
  const after = ['2026-11-06', '2026-11-13', '2026-11-20', '2026-11-27'];
  it('needs four rush nights after', () => {
    expect(checkMade(ex, { tickets: { ...room.tickets, nights: [...room.tickets.nights, night(after[0], 15)] } }, DONE).ok).toBeNull();
  });
  it('confirms a faster rush, and says so when it is not', () => {
    expect(checkMade(ex, { tickets: { ...room.tickets, nights: [...room.tickets.nights, ...after.map((d) => night(d, 16))] } }, DONE).ok).toBe(true);
    expect(checkMade(ex, { tickets: { ...room.tickets, nights: [...room.tickets.nights, ...after.map((d) => night(d, 20))] } }, DONE).ok).toBe(false);
  });
});

describe('what the data cannot show', () => {
  it('no expectation for a finding with no data behind it', () => {
    expect(madeExpect({ id: 'own-voids', lever: 'Controls', kind: 'voids' }, { invoices: [] })).toBeNull();
    expect(madeExpect({ id: 'own-kitchen', lever: 'Kitchen' }, { tickets: {} })).toBeNull();
    expect(madeExpect({ kind: 'markup' }, { channels: [{ k: 'dine', avg: 40 }] })).toBeNull();
  });
  it('a check is never run on a task not yet marked done', () => {
    expect(checkMade({ type: 'made', check: 'supplier', skus: [] }, {}, null).ok).toBeNull();
  });
  it('evidence reads the check\'s own source and lever', () => {
    const task = { id: 't1', title: 'Ask Pacific for a credit', approvalId: 'lever:own-vendor', status: 'verified', expect: { type: 'made', check: 'supplier' }, checkedAt: DONE };
    expect(evidenceOf(task)).toEqual({ state: 'confirmed', label: 'Done, and the data shows it', source: 'Invoices' });
    expect(evidenceOf({ ...task, status: 'done' }).state).toBe('not_seen');
    expect(evidenceFor([task]).rows[0].lever).toBe('Purchasing');
    expect(Object.keys(MADE_SOURCE).sort()).toEqual(Object.keys(MADE_LEVER).sort());
  });
});

/** A room on its own Toast weeks: `share` of each week's sales given away, and Saturday guests by hour. */
function ownRoom(end, { shares = [], rush = [], staff = [], ot = null } = {}) {
  const endMs = Date.parse(`${end}T00:00:00Z`);
  const week = (ago) => new Date(endMs - (6 + 7 * ago) * 864e5).toISOString().slice(0, 10);
  return {
    ownBase: true, fromToast: { end }, profile: { state: 'CA' }, staff, leversOwn: ['voidWeeks', 'serviceHours'],
    history: Array.from({ length: 12 }, (_, i) => ({ iso: week(11 - i), net: 10000, own: true, days: 7, ...(ot != null ? { otMin: ot } : {}) })),
    levers: {
      voidWeeks: shares.map((s, i) => ({ week: 12 - shares.length + i, server: 'S1', sales: 10000, exceptions: s * 10000 })),
      serviceHours: rush.map((covers, i) => ({ week: 4 - rush.length + i, day: 'Sat', hour: 18, covers, servers: 4 })),
    },
  };
}

describe('giveaways', () => {
  const ex = madeExpect({ lever: 'Controls', kind: 'voids' }, ownRoom('2026-11-01', { shares: [0.04, 0.04, 0.04, 0.04] }), APPROVED);
  it('freezes giveaways as a share of sales', () => { expect(ex).toMatchObject({ check: 'giveaways', share: 0.04 }); });
  it('waits for two whole weeks that started after the fix', () => {
    expect(checkMade(ex, ownRoom('2026-11-08', { shares: [0.04, 0.01] }), DONE).ok).toBeNull();
    expect(checkMade(ex, ownRoom('2026-11-15', { shares: [0.04, 0.01, 0.01] }), DONE).ok).toBeNull(); // the week of Nov 2 began before Done
  });
  it('confirms a real cut and says so when nothing changed', () => {
    expect(checkMade(ex, ownRoom('2026-11-22', { shares: [0.04, 0.02, 0.02] }), DONE)).toMatchObject({ ok: true });
    expect(checkMade(ex, ownRoom('2026-11-22', { shares: [0.04, 0.045, 0.04] }), DONE).ok).toBe(false);
    expect(checkMade(ex, ownRoom('2026-11-22', { shares: [0.04, 0.035, 0.035] }), DONE).ok).toBeNull();
  });
});

describe('overtime', () => {
  const crew = (h) => [{ name: 'A', hours: h, rate: 20 }, { name: 'B', hours: 30, rate: 20 }];
  const c = { id: 'own-ot-worked', lever: 'Labour', kind: 'fixed' };
  const ex = madeExpect(c, ownRoom('2026-11-01', { staff: crew(50) }), APPROVED);
  it('freezes the hours past the line', () => { expect(ex).toMatchObject({ check: 'overtime', hours: 10, unpaid: false }); });
  it('needs two weeks to confirm and four to say nothing changed', () => {
    expect(checkMade(ex, ownRoom('2026-11-08', { staff: crew(40) }), DONE).ok).toBeNull();
    expect(checkMade(ex, ownRoom('2026-11-22', { staff: crew(44) }), DONE).ok).toBe(true);
    expect(checkMade(ex, ownRoom('2026-11-22', { staff: crew(50) }), DONE).ok).toBeNull();
    expect(checkMade(ex, ownRoom('2026-12-06', { staff: crew(50) }), DONE).ok).toBe(false);
  });
  it('an unpaid finding is settled once the register shows overtime', () => {
    const unpaid = madeExpect({ ...c, prevent: true }, ownRoom('2026-11-01', { staff: crew(50), ot: 0 }), APPROVED);
    expect(checkMade(unpaid, ownRoom('2026-11-22', { staff: crew(50), ot: 600 }), DONE)).toMatchObject({ ok: true, note: expect.stringMatching(/10 hours/) });
  });
});

describe('tables', () => {
  const stretch = { dow: 'Sat', from: 18, to: 18, into: 19, guests: 16 };
  const ex = madeExpect({ id: 'own-shift', lever: 'Throughput', stretch }, ownRoom('2026-11-01', { rush: [60, 60, 60, 60] }), APPROVED);
  it('freezes the guests those hours seat', () => { expect(ex).toMatchObject({ check: 'tables', was: 60, guests: 16 }); });
  it('waits for two more Saturdays, then reads the move', () => {
    expect(checkMade(ex, ownRoom('2026-11-08', { rush: [60, 60, 60, 48] }), DONE).ok).toBeNull();
    expect(checkMade(ex, ownRoom('2026-11-15', { rush: [60, 60, 50, 48] }), DONE).ok).toBe(true);
    expect(checkMade(ex, ownRoom('2026-11-15', { rush: [60, 60, 62, 60] }), DONE).ok).toBe(false);
  });
  it('a filled quiet stretch is read the other way', () => {
    const fill = madeExpect({ id: 'own-fill', lever: 'Throughput', stretch: { dow: 'Sat', from: 18, to: 18, guests: 10 } }, ownRoom('2026-11-01', { rush: [20, 20, 20, 20] }), APPROVED);
    expect(checkMade(fill, ownRoom('2026-11-15', { rush: [20, 20, 28, 27] }), DONE).ok).toBe(true);
  });
});
