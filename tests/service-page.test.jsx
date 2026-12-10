// The Service page drawn as the shell draws it (finish-service, 2026-12-08): each state it can be in, for a real
// group on its own typed data as well as the sample, and what each role is offered. A real group's room is built on
// lib/data/empty.js with its past services and schedule typed in (no Toast, no 7shifts), so the manual path is the
// one that has to carry the page.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { emptyRoom } from '../lib/data/empty.js';
import { buildSeed } from '../lib/data/seed.js';
import { hang, loadApp, reply, words } from './helpers/page-render.jsx';
import { DAYS } from './helpers/own-rooms.js';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

// Tuesday 2026-12-01, 9 am in the room's time zone (Pacific): before lunch, so a send-home from the plan is still ahead.
const NOW = new Date(Date.UTC(2026, 11, 1, 17, 0));
const TUE = '2026-12-01';
const tuesdays = (n) => Array.from({ length: n }, (_, i) => new Date(Date.parse(`${TUE}T12:00:00Z`) - (i + 1) * 7 * 864e5).toISOString().slice(0, 10));
// Five servers on all dinner; the quiet end needs fewer: the plan has a spare server late (the default minimum is 4).
const DINNER = [['17:00', 40, 5], ['18:00', 80, 5], ['19:00', 95, 5], ['20:00', 50, 5], ['21:00', 15, 5], ['22:00', 8, 5]];
const services = (n) => tuesdays(n).flatMap((date) => DINNER.map(([hour, covers, servers]) => ({ date, hour, covers, servers })));
const entry = (rows) => ({ rows, n: rows.length, date: '2026-11-30', label: 'typed' });

/** A real group: Oakland on its own data, with the given kinds typed in. */
function realState(role, kinds) {
  const base = buildSeed();
  base.rooms = { oakland: emptyRoom({ id: 'oakland', name: 'Harbor Grill', short: 'Harbor', seats: 90 }) };
  base.proof = [];
  const inputs = { oakland: Object.fromEntries(Object.entries(kinds).map(([k, rows]) => [k, entry(rows)])) };
  return { org: { id: 'group-r', name: 'Harbor', sample: false }, viewer: { userId: 'u1', role, name: 'Pat' }, base, inputs, log: [], actions: {}, room: 'oakland' };
}
const real = (role, kinds, routes = {}) => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  return loadApp({ role, sample: false, routes: { '/api/state': () => reply(realState(role, kinds)), ...routes } });
};
// A Toast-connected room's figures never come up here: any sample figure on a real room is a leak.
const SAMPLE_WORDS = /Rosewood|Oakland|Sample night|Jess M\./;

describe('Service on a real group’s own typed data', () => {
  it('with nothing typed: waits for the forecast, never a sample figure, $0 or “all clear”', async () => {
    const app = await real('owner', { days: DAYS }, { '/api/forecast': hang });
    const w = words(app.render('service'));
    expect(w).toMatch(/No dinner data yet/);
    expect(w).not.toMatch(SAMPLE_WORDS);
    expect(w).not.toMatch(/\$0\b|all clear|caught up/i);
  });

  it('with eight weeks of dinners typed by hour: plans from them, and the owner may approve the send-home', async () => {
    const app = await real('owner', { days: DAYS, services: services(8) });
    const w = words(app.render('service', { demoRole: 'owner' }));
    expect(w).not.toMatch(/No dinner history yet/);
    expect(w).toMatch(/1 server can go home at 8 pm/);
    expect(w).toMatch(/from your last 8 Tuesdays|recent Tuesdays/);
    expect(w).toMatch(/Approve 8 pm send-home/);
    expect(w).toMatch(/Not tonight/);
    // The manual count is the live path with no Toast: it is offered to whoever may write the room.
    expect(w).toMatch(/Save count/);
    expect(w).not.toMatch(SAMPLE_WORDS);
  });

  it('with tonight’s schedule typed: the plan and the before-the-shift call read one schedule and agree', async () => {
    // Five servers 4:30 to 10:30 pm: the 10 pm hour is thin (a 10:30 finish doesn't cover 10:30 to 11).
    const shifts = ['Ana', 'Ben', 'Cara', 'Dev', 'Eli'].map((name) => ({ date: TUE, role: 'Server', start: '16:30', end: '22:30', name }));
    const app = await real('owner', { days: DAYS, services: services(8), shifts });
    const w = words(app.render('service'));
    // Both calls point the same way at the same hour: one more server at 10 pm, never "too many" or a send-home.
    expect(w).toMatch(/Add 1 server from 10 pm to 11 pm/);
    expect(w).toMatch(/Add 1 server for the 10 pm rush/);
    expect(w).not.toMatch(/server too many|can go home|Approve 8 pm send-home/);
    expect(w).toMatch(/0 scheduled tonight/);
  });

  it('a floor manager types counts and hands the call to the GM, never approves it', async () => {
    const app = await real('floor', { days: DAYS, services: services(8) });
    const w = words(app.render('service'));
    expect(w).toMatch(/1 server can go home at 8 pm/);
    expect(w).not.toMatch(/Approve 8 pm send-home|Not tonight/);
    expect(w).toMatch(/A GM or the owner approves a send-home/);
    expect(w).toMatch(/Request approval/);
    expect(w).toMatch(/Save count/);
  });

  it('says which figures are missing days before anything is read from them', async () => {
    // Days are typed through Sun Nov 29; on Tue Dec 1 last night (Mon Nov 30) is missing.
    const app = await real('gm', { days: DAYS, services: services(8) });
    const w = words(app.render('service'));
    expect(w).toMatch(/Sales, guests and labor complete through Sun, Nov 29: 1 day missing/);
    expect(w).toMatch(/Add the missing days/);
  });

  it('an accountant reads the page and is offered nothing to change', async () => {
    const app = await real('accountant', { days: DAYS, services: services(8) });
    const w = words(app.render('service'));
    expect(w).toMatch(/1 server can go home at 8 pm/);
    expect(w).not.toMatch(/Approve 8 pm send-home|Not tonight|Hand to GM|Request approval|Save count|Add past services/);
    expect(w).toMatch(/A GM or the owner approves a send-home/);
    // The before-the-shift call reads, but offers nothing to fix or approve.
    expect(w).not.toMatch(/Add today’s dinner schedule Pay rate|Approve:|Ask the GM to approve|Keep the schedule/);
  });
});

describe('Service while it loads, and the sample', () => {
  it('draws its frame while tonight’s forecast is worked out, never a zero', async () => {
    const app = await loadApp({ role: 'owner', routes: { '/api/forecast': hang, '/api/page/service': hang } });
    const html = app.render('service');
    expect(html).toMatch(/aria-label="Working out tonight&#x27;s forecast"|aria-label="Working out tonight's forecast"/);
    expect(words(html)).not.toMatch(/\b0 guests|\$0\b/);
  });

});
