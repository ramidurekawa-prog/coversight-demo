import { describe, expect, it } from 'vitest';

import { SEED } from '../lib/data/seed.js';
import { deriveGroup, deriveRoom, choosePlan, money as cvMoney } from '../lib/data/model.js';
import { densify } from '../lib/data/dense.js';
import {
  awaitingData, bankedFromWindows, blockedReason, buildCommit, calendarCheck, comparators, decompose, holidaysIn, industryNumbers, planState, primeCost, setItemStatus,
  trimReviews, weekDigest, weekOf, weekView, REVIEW_KEEP,
} from '../lib/data/page/week.js';

const NOW = new Date('2026-10-27T12:00:00Z');
const MW = SEED.matchedWeeks;
const view = (id, opts = {}) => weekView(deriveRoom(SEED, id), { matchedWeeks: MW, now: NOW, ...opts });

describe('This week, on the sample', () => {
  const d = deriveRoom(SEED, 'oakland');
  const v = view('oakland');

  it('names the week from the data, and says whether it is complete', () => {
    expect(weekOf(d.hist.rows)).toEqual({ start: '2026-10-19', end: '2026-10-25', label: 'Oct 19 – 25' });
    expect(v.status).toBe('complete');
    expect(v.dataThrough).toBe('2026-10-25');
  });

  it('charts the last twelve weeks, ending on this one, from the same rows', () => {
    expect(v.history).toHaveLength(12);
    expect(v.history.at(-1)).toMatchObject({ iso: d.hist.rows.at(-1).iso, current: true });
    expect(v.history.at(-1).earned).toBeCloseTo(v.contribution.value, 2);
    expect(v.history.filter((h) => h.current)).toHaveLength(1);
  });

  it('weekly totals reconcile with Daily, in every room', () => {
    for (const id of Object.keys(SEED.rooms)) {
      const dd = deriveRoom(SEED, id);
      const days = densify(dd.room).days.slice(-7);
      const sum = (k) => days.reduce((t, x) => t + x[k], 0);
      expect(days[0].iso).toBe('2026-10-19');
      expect(Math.round(sum('net'))).toBe(Math.round(dd.week.net));
      expect(Math.round(sum('earned'))).toBe(Math.round(dd.week.earned));
      expect(sum('covers')).toBe(dd.week.covers);
      expect(view(id).contribution.value).toBe(dd.week.earned);
    }
  });

  it('a partial week is labelled partial, never passed off as complete', () => {
    const partial = weekView({ ...d, room: { ...d.room, fromToast: { end: '2026-10-22', weeks: 1, files: [] } } }, { matchedWeeks: MW, now: NOW });
    expect(partial.status).toBe('partial');
    expect(partial.contribution.limitations.join(' ')).toMatch(/isn’t complete/);
  });

  it('comparators read the right weeks', () => {
    const rows = d.hist.rows;
    const list = comparators(rows, { matchedWeeks: MW });
    const by = Object.fromEntries(list.map((c) => [c.id, c]));
    expect(by.last.row.earned).toBe(rows[rows.length - 2].earned);
    expect(by.avg4.row.earned).toBeCloseTo(rows.slice(-5, -1).reduce((t, r) => t + r.earned, 0) / 4, 9);
    expect(by.matched.row.earned).toBeCloseTo(d.hist.matchedMean, 9); // the same baseline as the pinned margin move
    expect(by.prior.available).toBe(false); // 52 weeks of history: no same week last year
    expect(by.budget.available).toBe(false);
    expect(v.comparator.id).toBe('matched');
    expect(v.decomposition.contribution.change).toBeCloseTo(d.hist.marginMove, 6);
    expect(view('oakland', { comparator: 'last' }).decomposition.contribution.change).toBe(rows[rows.length - 1].earned - rows[rows.length - 2].earned);
    expect(view('oakland', { comparator: 'prior' }).comparator.id).toBe('matched'); // unavailable falls back
  });

  it('the decomposition adds up exactly', () => {
    for (const c of ['last', 'avg4', 'matched']) {
      const dec = view('walnut', { comparator: c }).decomposition;
      const parts = dec.lines.filter((l) => l.effect != null).reduce((t, l) => t + l.effect, 0);
      expect(parts).toBeCloseTo(dec.contribution.change, 6);
    }
    expect(decompose({ net: 100, covers: 4, food: 30, labour: 20, earned: 50 }, { net: 80, covers: 4, food: 25, labour: 25, earned: 30 }).lines.find((l) => l.key === 'check').change).toBe(5);
  });

  it('verified amounts agree with Proof and Portfolio, and accrual is kept apart from run-rate', () => {
    const group = deriveGroup(SEED);
    for (const id of Object.keys(SEED.rooms)) {
      const w = view(id);
      expect(w.banked.week).toBe(deriveRoom(SEED, id).banked.week);
      expect(w.banked.week).toBe(group.rows.find((r) => r.id === id).banked);
      expect(w.banked.accrued).toBeLessThanOrEqual(w.banked.week + 1e-9);
    }
  });

  it('a menu move that needs stale recipe costs is blocked and can’t be committed (scenario 2)', () => {
    const salmon = v.plan.proposal.find((p) => p.id === 'salmon');
    expect(salmon.blocked).toMatch(/recipe costs/);
    expect(v.plan.next.id).not.toBe('salmon');
    expect(() => buildCommit(v, { week: v.period.start, items: [{ id: 'salmon', owner: 'Marcus', due: '2026-11-01' }] })).toThrow(/can’t be committed/);
    // With fresh recipe costs entered, it isn't blocked any more.
    const fresh = { ...d, feeds: d.feeds.map((f) => (f.name === 'Recipe costs' ? { ...f, state: 'healthy' } : f)) };
    expect(blockedReason(d.candidates.find((c) => c.id === 'salmon'), fresh)).toBeNull();
  });

  it('explains each action quickly in plain words, using only its own computed numbers', () => {
    for (const id of ['oakland', 'berkeley', 'walnut']) for (const c of view(id).plan.ranked) {
      const said = c.talk.join(' ');
      expect(c.talk.length).toBe(c.blocked ? 3 : 2);
      expect(said.length).toBeLessThan(330);
      expect(said).not.toMatch(/elasticity|old engine/i);
      expect(said).toContain(cvMoney(Math.round(c.value)));
      if (c.conservative > 0 && Math.round(c.conservative) < Math.round(c.value)) expect(said).toContain(cvMoney(Math.round(c.conservative)));
      if (c.blocked) expect(said).toMatch(/First, bring in current/);
    }
  });

  it('marks each of the last weeks green or red against the same normal week the page compares with', () => {
    const g = v.green;
    expect(g.line).toBeCloseTo(v.decomposition.contribution.then, 6);
    expect(g.now).toBe(v.decomposition.contribution.change >= 0);
    expect(g.weeks.length).toBe(v.history.length);
    expect(g.count).toBe(g.weeks.filter((w) => w.earned >= g.line).length);
    expect(g.weeks.at(-1).current).toBe(true);
  });

  it('chooses the plan the way The plan page does, with the saved hours and set-aside findings', () => {
    const at2 = view('oakland', { hours: 2 });
    const ref = choosePlan(d.candidates, 2);
    expect(at2.plan.chosen.map((c) => c.id)).toEqual(ref.sorted.filter((c) => ref.chosen.has(c.id)).map((c) => c.id));
    const top = at2.plan.chosen[0].id;
    expect(view('oakland', { hours: 2, dismissed: { [top]: '2026-12-01T00:00:00.000Z' } }).plan.chosen.map((c) => c.id)).not.toContain(top);
    expect(view('oakland', { hours: 2, dismissed: { [top]: '2026-10-01T00:00:00.000Z' } }).plan.chosen.map((c) => c.id)).toContain(top);
  });

  it('collects what needs attention, each linked to where it’s handled', () => {
    const ids = v.attention.map((a) => a.id);
    expect(ids.some((i) => i.startsWith('paused:'))).toBe(true);
    expect(ids.some((i) => i.startsWith('data:'))).toBe(true);
    expect(ids.filter((i) => i.startsWith('feed:'))).toHaveLength(d.feeds.filter((f) => f.state === 'stale').length);
    expect(v.attention.every((a) => a.go && a.cta)).toBe(true);
    const late = view('oakland', { tasks: [{ id: 't', roomId: 'oakland', status: 'open', title: 'Publish the ribeye price', createdAt: '2026-10-20T00:00:00Z' }] });
    expect(late.attention.map((a) => a.id)).toContain('tasks:late');
    expect(v.inFlight.map((t) => t.id)).toEqual(d.proofs.filter((p) => p.outcome === 'testing').map((p) => p.id));
  });
});

describe('the committed plan', () => {
  const v = view('oakland');
  const items = [{ id: 'ribeye', owner: 'Marcus Rivera', due: '2026-10-30' }, { id: 'vendor', owner: 'Maria', due: '2026-11-03' }];

  it('is built from the server’s week, not the client’s numbers, and refuses junk', () => {
    const plan = buildCommit(v, { week: v.period.start, items: items.map((i) => ({ ...i, title: 'Free money', value: 1e9 })) });
    expect(plan[0]).toMatchObject({ id: 'ribeye', title: 'Raise the ribeye steak from $42 to $45', owner: 'Marcus Rivera', status: 'planned' });
    expect(plan[0].value).toBe(Math.round(v.plan.ranked.find((c) => c.id === 'ribeye').value));
    expect(() => buildCommit(v, { week: '2026-10-12', items })).toThrow(/another week/);
    expect(() => buildCommit(v, { week: v.period.start, items: [items[0], items[0]] })).toThrow(/twice/); // one action, one claim
    expect(() => buildCommit(v, { week: v.period.start, items: [{ id: 'nope', owner: 'x', due: '2026-10-30' }] })).toThrow(/isn’t one of/);
    expect(() => buildCommit(v, { week: v.period.start, items: [{ ...items[0], owner: ' ' }] })).toThrow(/Name who owns/);
    expect(() => buildCommit(v, { week: v.period.start, items: [{ ...items[0], due: '2027-03-01' }] })).toThrow(/due date/);
    expect(() => buildCommit(v, { week: v.period.start, items: [] })).toThrow(/1 to 5/);
  });

  it('a completed task moves its action along', () => {
    const committed = { week: v.period.start, committedAt: 'x', revision: 1, items: buildCommit(v, { week: v.period.start, items }) };
    const open = planState(v, committed, [{ roomId: 'oakland', approvalId: 'price:ribeye:45', status: 'open', createdAt: '2026-10-26T00:00:00Z' }]);
    expect(open.items.find((i) => i.id === 'ribeye')).toMatchObject({ status: 'doing', progress: 'In Today’s tasks' });
    const done = planState(v, committed, [{ roomId: 'oakland', approvalId: 'price:ribeye:45', status: 'verified', createdAt: '2026-10-26T00:00:00Z' }]);
    expect(done.items.find((i) => i.id === 'ribeye')).toMatchObject({ status: 'done', progress: 'Confirmed in the data' });
    expect(setItemStatus(committed, 'vendor', 'dropped').items.find((i) => i.id === 'vendor').status).toBe('dropped');
    expect(() => setItemStatus(committed, 'vendor', 'finished')).toThrow(/Unknown status/);
  });

  it('fresh data never overwrites an approved plan; it shows up as revisions to review', () => {
    const committed = { week: v.period.start, committedAt: 'x', revision: 1, items: buildCommit(v, { week: v.period.start, items }) };
    // New data: ribeye is no longer proposed (set aside), vendor stays.
    const later = view('oakland', { dismissed: { ribeye: '2027-01-01T00:00:00.000Z' } });
    const st = planState(later, committed);
    expect(st.items.map((i) => i.id)).toEqual(['ribeye', 'vendor']); // still the committed plan
    expect(st.revisions.dropped.map((i) => i.id)).toEqual(['ribeye']);
    // Last week's plan doesn't carry into a new week.
    expect(planState(v, { ...committed, week: '2026-10-12' }).committed).toBeNull();
  });
});

describe('This week, for a real group', () => {
  const ds = { ...SEED, proof: [] };
  const d = deriveRoom(ds, 'oakland');
  const win = (o) => ({ id: o.id, roomId: 'oakland', title: o.title || o.id, status: 'running', day: 0, bookedCents: 0, lowCents: null, pointCents: null, closedAt: null, reversedAt: null, startedAt: '2026-10-05', ...o });
  const real = (windows, opts = {}) => weekView(d, { windows, matchedWeeks: MW, now: NOW, ...opts });

  it('never uses template weeks as a baseline or a contribution', () => {
    const v = real([]);
    expect(v.comparators.every((c) => !c.available)).toBe(true);
    expect(v.decomposition).toBeNull();
    expect(v.contribution.value).toBeNull();
    expect(v.headline).toMatch(/no earlier week/);
    expect(v.history).toEqual([]);
    // Own rows count.
    const own = { ...d, hist: { ...d.hist, rows: d.hist.rows.map((r, i) => (i >= d.hist.rows.length - 2 ? { ...r, own: true } : r)) } };
    const w = weekView(own, { windows: [], matchedWeeks: MW, now: NOW });
    expect(w.comparators.filter((c) => c.available).map((c) => c.id)).toEqual(['last']);
  });

  it('banks only verified windows, at their lower bound, and keeps this week’s accrual apart', () => {
    const windows = [
      win({ id: 'a', status: 'verified', bookedCents: 7000, lowCents: 7000, pointCents: 9000, closedAt: '2026-10-21T12:00:00Z' }),
      win({ id: 'b', status: 'running', day: 14 }),
      win({ id: 'c', roomId: 'berkeley', status: 'verified', bookedCents: 5000, closedAt: '2026-10-01T00:00:00Z' }),
    ];
    const v = real(windows);
    expect(v.banked.week).toBe(70);
    expect(v.banked.accrued).toBe(40); // Oct 22 – 25 of the week of Oct 19 – 25
    expect(v.banked.toDate).toBe(60); // Oct 22 through today, Oct 27
    expect(v.banked.newly.map((x) => x.id)).toEqual(['a']);
    expect(v.inFlight).toEqual([expect.objectContaining({ id: 'b', day: 14, progress: 50, next: 'Checkpoint at day 21', review: '2026-11-02' })]);
    expect(v.attention.some((a) => a.id.startsWith('paused:') || a.id.startsWith('alarm:'))).toBe(false);
  });

  it('a reversal stops accruing, shows as suspended and needs attention (scenario 5)', () => {
    const windows = [win({ id: 'r', status: 'reversed', lowCents: 7000, closedAt: '2026-10-13T12:00:00Z', reversedAt: '2026-10-22T08:00:00Z' })];
    const b = bankedFromWindows(windows, 'oakland', NOW, { start: '2026-10-19', end: '2026-10-25' });
    expect(b.week).toBe(0);
    expect(b.accrued).toBe(30); // Oct 19 – 21, then nothing
    const v = real(windows);
    expect(v.banked.suspended.map((x) => x.id)).toEqual(['r']);
    expect(v.attention.map((a) => a.id)).toContain('reversed:r');
  });

  it('a new room shows no numbers until its own sales are in', () => {
    const room = { ...SEED.rooms.oakland, profile: { ...SEED.rooms.oakland.profile, awaitingData: true } };
    expect(awaitingData(room)).toBe(true);
    expect(awaitingData({ ...room, fromToast: { end: '2026-10-24', weeks: 13, files: [] } })).toBe(false);
  });
});

describe('the digest and the review record', () => {
  it('writes the week as a few plain lines, every dollar from the view', () => {
    const v = view('walnut');
    const g = weekDigest(v);
    expect(g.title).toBe(`${v.short}: the week of ${v.period.label}`);
    expect(g.body.split('\n')[0]).toBe(v.headline);
    expect(g.body).toMatch(/Contribution after food and labor/);
    expect(['info', 'warn']).toContain(g.severity);
  });

  it('keeps the newest weeks only', () => {
    const rec = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`2026-${String(1 + Math.floor(i / 4)).padStart(2, '0')}-${String(1 + (i % 4) * 7).padStart(2, '0')}`, { at: 'x' }]));
    const kept = trimReviews(rec);
    expect(Object.keys(kept)).toHaveLength(REVIEW_KEEP);
    expect(Object.keys(kept)).toContain('2026-10-22');
    expect(Object.keys(kept)).not.toContain('2026-01-01');
  });
});

describe('prime cost', () => {
  it('is food plus labor over sales for both weeks, and lower is better', () => {
    const p = primeCost(decompose({ net: 1000, covers: 40, food: 300, labour: 280, earned: 420 }, { net: 900, covers: 38, food: 290, labour: 270, earned: 340 }));
    expect(p.now).toBeCloseTo(0.58, 10);
    expect(p.then).toBeCloseTo(560 / 900, 10);
    expect(p.points).toBeCloseTo((0.58 - 560 / 900) * 100, 10);
    expect(p.good).toBe(true);
  });
  it('is left out when there is nothing to compare or no sales', () => {
    expect(primeCost(null)).toBeNull();
    expect(primeCost(decompose({ net: 0, covers: 0, food: 0, labour: 0, earned: 0 }, { net: 900, covers: 38, food: 290, labour: 270, earned: 340 }))).toBeNull();
  });
});

describe('industry numbers', () => {
  const d = { week: { net: 40000, food: 12000, labour: 11000, exceptions: 800 }, room: { staff: [{ hours: 300, rate: 20 }, { hours: 100, rate: 25 }] }, usage: { rows: [{ theo: 100, actual: 110, cost: 5 }, { theo: 0, actual: 3, cost: 2 }] } };
  it('come from the week figures, with nothing guessed', () => {
    const n = Object.fromEntries(industryNumbers(d, null).map((x) => [x.key, x]));
    expect(n.food.value).toBeCloseTo(0.3, 10);
    expect(n.labour.value).toBeCloseTo(0.275, 10);
    expect(n.splh.value).toBeCloseTo(100, 10);
    expect(n.exc.value).toBeCloseTo(0.02, 10);
    expect(n.avt.value).toBeCloseTo(0.1, 10);
    expect(n.avt.good).toBe(false);
  });
  it('leave out what a real room has not measured', () => {
    const keys = industryNumbers(d, null, { real: true, labourMeasured: false, ownExceptions: false }).map((x) => x.key);
    expect(keys).not.toContain('splh');
    expect(keys).not.toContain('exc');
    expect(industryNumbers({ week: { net: 0 } }, null)).toEqual([]);
  });
});

describe('holiday weeks', () => {
  it('names the holidays inside a week', () => {
    expect(holidaysIn('2026-11-23')).toEqual(['Thanksgiving Eve', 'Thanksgiving', 'Black Friday']);
    expect(holidaysIn('2026-10-19')).toEqual([]);
  });
  it('flags a comparison with a holiday on one side only, and offers the same week last year', () => {
    const comps = [{ id: 'prior', available: true }];
    // Weeks clear of every federal holiday (Columbus Day, October 12, and Veterans Day, November 11, 2026 are holidays too).
    expect(calendarCheck('2026-11-23', { id: 'avg4', weeks: ['2026-11-02', '2026-11-16'] }, comps)).toMatchObject({ fair: false, suggest: 'prior' });
    expect(calendarCheck('2026-10-19', { id: 'avg4', weeks: ['2026-09-28', '2026-10-05'] }, comps)).toMatchObject({ fair: true, suggest: null });
    expect(calendarCheck('2026-11-23', { id: 'prior', weeks: ['2025-11-24'] }, comps)).toMatchObject({ fair: true, suggest: null });
    expect(calendarCheck('2026-10-19', { id: 'matched', weeks: ['2025-10-06', '2025-10-20', '2025-10-27', '2026-09-14', '2026-09-21', '2026-09-28'] }, comps).fair).toBe(true); // one holiday week in six is not a warning
  });
});

describe('the scorecard', () => {
  it('scores sales, food and labor against the same normal week, each with the best ready fix from the plan', () => {
    for (const id of ['oakland', 'berkeley', 'walnut']) {
      const v = view(id);
      expect(v.score.map((f) => f.key)).toEqual(['net', 'food', 'labour']);
      const total = v.score.reduce((t, f) => t + f.effect, 0);
      expect(total).toBeCloseTo(v.decomposition.contribution.change, 6);
      for (const f of v.score) {
        expect(f.good).toBe(f.effect >= 0);
        if (!f.fix) continue;
        const item = v.plan.ranked.find((i) => i.id === f.fix.id);
        expect(item).toBeTruthy();
        expect(item.blocked).toBeFalsy();
        expect(f.fix.worth).toBe(item.value); // the same figure The plan, the meeting and the lever page show
      }
    }
  });
});
