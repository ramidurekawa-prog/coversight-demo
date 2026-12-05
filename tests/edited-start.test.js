import { describe, expect, it } from 'vitest';

import { SEED } from '../lib/data/seed.js';
import { applyInputs } from '../lib/data/apply.js';
import { validate } from '../lib/data/ingest.js';
import { staffingDecision } from '../lib/data/page/staffing.js';
import { addEdit, editStats, startOption } from '../lib/ai/edits.js';
import { moveKind } from '../lib/ai/record.js';

/* Item 2 end to end: three edits of a real staffing call's time (saved the way
 * components/screens/staffing.jsx EditReason saves them) show where the next
 * call like it would start (EditedStart), and that start is a time the call allows. */
const TUE = '2026-11-24';
const add = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const PAST = Array.from({ length: 21 }, (_, i) => add(TUE, -(i + 1)));
const HOURS = [[16, 6, 3], [17, 20, 4], [18, 36, 4], [19, 40, 4], [20, 24, 4], [21, 12, 4]];
const SERVICES = PAST.flatMap((d) => HOURS.map(([h, covers, servers]) => ({ date: d, hour: `${h}:00`, covers, servers })));
const sh = (name, start, end) => ({ date: TUE, role: 'Server', name, start, end, rate: 24 });
const SHIFTS = [sh('Ana', '16:00', '22:00'), sh('Ben', '16:00', '22:00'), sh('Carlos', '16:00', '22:00'), sh('Diana', '4:30 pm', '22:00')];
const ENTRIES = { shifts: { at: '2026-11-23T18:00:00Z', date: '2026-11-23' }, services: { at: '2026-11-23T18:00:00Z', date: '2026-11-23' } };
const rows = (kind, r) => validate(kind, r).rows;
// Five servers all night: the call trims one, and offers nearer times (as tests/staffing-feedback.test.js reads it).
const WIDE = [...SHIFTS.slice(0, 3), sh('Diana', '16:00', '22:00'), sh('Eve', '16:00', '22:00')];
const room = { ...applyInputs(SEED, { oakland: { services: { rows: rows('services', SERVICES) }, shifts: { rows: rows('shifts', WIDE) } } }).rooms.oakland, id: 'oakland' };

describe('a person\'s edits of a staffing call set where the next one starts', () => {
  it('three shorter picks show the shorter time on the next call, and fewer show nothing', () => {
    const dec = staffingDecision(room, { date: TUE, meal: 'dinner', today: TUE, nowMin: 12 * 60, entries: ENTRIES });
    expect(dec.state).toBe('act');
    expect(dec.options.length).toBeGreaterThan(1);
    const rec = dec.options.find((o) => o.recommended);
    const shorter = dec.options.filter((o) => !o.recommended).at(-1);
    const hours = (m) => Math.round((m / 60) * 100) / 100;
    const edit = (i) => ({ id: `${dec.id}:${i}`, topic: 'labor', kind: moveKind(dec.title), field: 'hours', from: hours(rec.minutes), to: hours(shorter.minutes), reason: 'slower', day: add(TUE, -7 * (i + 1)) });
    const log = [0, 1, 2].reduce((l, i) => addEdit(l, edit(i), Date.parse('2026-11-01T12:00:00Z') + i * 864e5), []);
    expect(startOption(editStats(log.slice(0, 2)), { kind: moveKind(dec.title), options: dec.options })).toBeNull();
    const got = startOption(editStats(log), { kind: moveKind(dec.title), options: dec.options });
    expect(got.option.approvalId).toBe(shorter.approvalId);
    expect(got.lesson.then).toBe('On the next call like this I show where you would start.');
    // Tapping it is the person's choice: the call then carries that time, re-checked like any other pick.
    const picked = staffingDecision(room, { date: TUE, meal: 'dinner', today: TUE, nowMin: 12 * 60, entries: ENTRIES, choose: got.option.approvalId });
    expect(picked.edited).toMatchObject({ to: shorter.label });
  });
});
