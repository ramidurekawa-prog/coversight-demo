// Lever Check on a real restaurant's own data: each lever's fix comes from the room's own findings
// (lib/data/findings-own.js), shares of sales are never taken over a week with no sales, and a finding
// the weekly meeting or the plan already put on Today is never offered as a second task (B4.4e).
import { describe, expect, test } from 'vitest';
import { deriveRoom } from '../lib/data/model.js';
import { fixTask, fixTaskIds, fixTaskOnToday, leverSummary } from '../lib/data/page/summary.js';
import { SEED } from '../lib/data/seed.js';
import { OWN_SETS, ownDataset, ownRoom, toastSummary, TEAM, INVOICES, brokenText } from './helpers/own-rooms.js';
import { reducePeople } from '../lib/data/people.js';

const levers = (d, opts = { windows: [] }) => Object.fromEntries(leverSummary(d, opts).levers.map((l) => [l.id, l]));
const TEAM_OUTLIER = [
  ...TEAM,
  ...['Cam', 'Dee', 'Eli', 'Fay'].map((n) => ({ employee: n, role: 'Server', sales: 5000, post_send_voids: 25, comps: 25, discounts: 25, hours: 30, rate: 18 })),
  { employee: 'Gus', role: 'Server', sales: 5000, post_send_voids: 400, comps: 400, discounts: 25, hours: 30, rate: 18 },
];

describe('Lever Check on a room’s own data', () => {
  test('Toast export files: Tables, Labor and the first move come from the room’s own findings', () => {
    const d = ownRoom({ toast: [toastSummary()] });
    const v = leverSummary(d, { windows: [] });
    const by = Object.fromEntries(v.levers.map((l) => [l.id, l]));
    const fill = d.candidates.find((c) => c.id === 'own-fill');
    expect(fill.value).toBeGreaterThan(0.5);
    expect(by.throughput.fix?.id).toBe('own-fill');
    expect(by.labour.fix?.id).toBe(d.candidates.filter((c) => c.lever === 'Labour' && c.value > 0.5 && !c.prevent).sort((a, b) => b.value - a.value)[0].id);
    // A ready labor fix worth more than half a percent of the week's sales is amber, and never "normal or lower".
    expect(by.labour.fix.value / d.week.net).toBeGreaterThan(0.005);
    expect(by.labour.status).toBe('watch');
    expect(by.labour.good?.text ?? '').not.toMatch(/normal or lower/);
    // Worth nothing in dollars yet: never offered as a fix.
    expect(by.kitchen.fix).toBeNull();
    // Every own finding is an estimate, so the first move is the best estimate, labelled so.
    expect(v.top.kind).toBe('move');
    expect(v.top.claim).toBe('est');
    expect(d.candidates.find((c) => c.id === v.top.move.id)?.own).toBe(true);
    expect(brokenText(v.levers.map(({ big, good, bad, fix }) => ({ big, good, bad, fix })))).toEqual([]);
  });

  test('a week with no sales on file is never divided by $1', () => {
    const counts = levers(ownRoom(OWN_SETS['counts only']));
    expect(counts.inventory.fix?.id).toBe('own-usage');
    expect(counts.inventory.status).toBe('watch'); // was red: $7 over "$1 of sales"
    const team = levers(ownRoom({ exceptions: TEAM_OUTLIER }));
    expect(team.controls.fix?.id).toBe('own-voids');
    expect(team.controls.good).toBeNull(); // was "Giveaways are 32875.0% of sales"
    const inv = levers(ownRoom({ invoices: [...INVOICES, { item: 'Ground beef', unit: 'lb', vendor: 'Metro Meats', unit_price: 6.6, qty: 40 }] }));
    expect(inv.purchasing.fix?.id).toBe('own-vendor');
    expect(inv.purchasing.status).toBe('watch');
  });

  test('a good line is never a zero: no "0 of 1 items are right on", no "0 more guests"', () => {
    const counts = levers(ownRoom(OWN_SETS['counts only']));
    expect(counts.inventory.good).toBeNull();
    const days = levers(ownRoom(OWN_SETS['days only']));
    expect(days.sales.good?.text ?? '').not.toMatch(/^0 /);
  });

  test('the sample keeps its fixes: a pours-and-portion fix shows on both Bar and Food used', () => {
    const wc = levers(deriveRoom(SEED, 'walnut'), { matchedWeeks: SEED.matchedWeeks });
    expect(wc.bar.fix?.id).toBe('wc-pours');
    expect(wc.inventory.fix?.id).toBe('wc-pours');
    // The sample's Tables findings are worth $0, so Tables still offers none.
    expect(wc.throughput.fix).toBeNull();
  });
});

describe('a fix already on Today is not offered again (B4.4e)', () => {
  const d = deriveRoom(SEED, 'oakland');
  const by = levers(d, { matchedWeeks: SEED.matchedWeeks });
  const labourFix = by.labour.fix; // lever:shoulder
  const task = (approvalId, extra = {}) => ({ id: `t-${approvalId}`, roomId: 'oakland', approvalId, status: 'open', createdAt: '2026-12-01T10:00:00Z', ...extra });

  test('the ids are Lever Check’s own plus every id the meeting, the plan and the lever pages use', () => {
    expect(fixTaskIds(labourFix, d.candidates)).toEqual(expect.arrayContaining(['lever:shoulder', 'agent:shoulder', 'menu:shoulder']));
    expect(fixTaskIds(by.controls.fix, d.candidates)).toEqual(expect.arrayContaining(['void-reason', `agent:${by.controls.fix.id}`]));
    expect(fixTaskIds(null)).toEqual([]);
  });

  test('a meeting’s or plan’s task counts as on Today, but is not Lever Check’s to undo', () => {
    const fromMeeting = fixTaskOnToday(labourFix, [task('agent:shoulder')], 'oakland', d.candidates);
    expect(fromMeeting).toMatchObject({ mine: false, task: { approvalId: 'agent:shoulder' } });
    const voids = fixTaskOnToday(by.controls.fix, [task(`agent:${by.controls.fix.id}`)], 'oakland', d.candidates);
    expect(voids?.mine).toBe(false);
  });

  test('its own task is found first and is its to undo; cancelled tasks and other rooms don’t count', () => {
    const own = fixTask(labourFix).approvalId;
    const both = fixTaskOnToday(labourFix, [task('agent:shoulder', { createdAt: '2026-12-05T00:00:00Z' }), task(own)], 'oakland', d.candidates);
    expect(both).toMatchObject({ mine: true, task: { approvalId: own } });
    expect(fixTaskOnToday(labourFix, [task(own, { status: 'cancelled' })], 'oakland', d.candidates)).toBeNull();
    expect(fixTaskOnToday(labourFix, [task(own, { roomId: 'berkeley' })], 'oakland', d.candidates)).toBeNull();
    expect(fixTaskOnToday(labourFix, [], 'oakland', d.candidates)).toBeNull();
  });
});

describe('a role that may not see people gets the same overtime finding, or none', () => {
  // Found walking Lever Check as the accountant: the team's job-group rows (a whole role's hours) were read as one
  // person, so the finding said "1 person, 259 hours over, $2,532" where the owner saw "6 people, 47 hours, $515".
  test('the figure is worked out from everyone’s rows, so it matches the owner’s', () => {
    const ds = ownDataset({ toast: [toastSummary()] });
    const owner = deriveRoom(ds, 'oakland').candidates.find((c) => c.id === 'own-ot-worked');
    expect(owner).toBeTruthy();
    const { base } = reducePeople(ds, {});
    const hidden = deriveRoom(base, 'oakland');
    expect(hidden.room.peopleHidden).toBe(true);
    const seen = hidden.candidates.find((c) => c.id === 'own-ot-worked');
    expect(seen?.value).toBeCloseTo(owner.value, 6);
    expect(seen?.why).toBe(owner.why);
    expect(levers(hidden).labour.fix?.value).toBeCloseTo(levers(deriveRoom(ds, 'oakland')).labour.fix.value, 6);
  });

  test('fewer than three people over: no figure is carried, so no one person’s hours or pay', () => {
    const ds = ownDataset({ toast: [toastSummary()] });
    const room = ds.rooms.oakland;
    const law = 40;
    let kept = 0;
    // Keep two people over the line, bring everyone else under it.
    room.staff = room.staff.map((p) => (p.hours > law && p.rate > 0 && kept++ < 2 ? p : { ...p, hours: Math.min(p.hours, law) }));
    expect(deriveRoom(ds, 'oakland').candidates.some((c) => c.id === 'own-ot-worked')).toBe(true);
    const { base } = reducePeople(ds, {});
    expect(base.rooms.oakland.overtimeWorked).toBeUndefined();
    expect(deriveRoom(base, 'oakland').candidates.some((c) => c.id === 'own-ot-worked')).toBe(false);
  });
});
