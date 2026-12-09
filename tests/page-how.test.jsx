// How We Work (finish-how, 2026-12-08): Covercast's accuracy reads one figure on every page, held out from the
// days its model was picked and confirmed on; the sharing choice asks the one roles list.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyInputs } from '../lib/data/apply.js';
import { covercastRoom, seriesFromSample } from '../lib/data/forecast/index.js';
import { pickModels, reportStart } from '../lib/data/forecast/select.js';
import { SEED } from '../lib/data/seed.js';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

const ds = applyInputs(SEED, {});

describe('Covercast’s accuracy: one held-out figure', () => {
  it('How We Work reads exactly the figure Labor’s next-week card reads, on the report period only', async () => {
    const { backtestRecord } = await import('../components/screens/covercast.js');
    for (const room of Object.values(ds.rooms)) {
      // Labor's line: `cast.accuracy.covers.days.horizons[1].covercast` from the same browser call.
      const labor = covercastRoom(room).accuracy.covers.days;
      const how = backtestRecord(room);
      expect(how, room.id).not.toBeNull();
      expect(how.cc).toBe(labor.horizons[1].covercast.wape);
      expect(how.n).toBe(labor.horizons[1].covercast.n);
      expect(how.usual).toBe(labor.horizons[1].current.wape);
      // Held out: scored from the report period the server's pick leaves out, never the whole six months.
      const from = reportStart(seriesFromSample(room).days);
      expect(from, room.id).toBeTruthy();
      expect(labor.from).toBe(from);
      expect(labor.from >= pickModels(seriesFromSample(room)).reportFrom).toBe(true);
      expect(how.n).toBeLessThanOrEqual(92);
    }
  }, 120_000);

  it('with no pick, the browser scores the same days and model the server scores with its pick', () => {
    for (const room of Object.values(ds.rooms)) {
      const browser = covercastRoom(room).accuracy.covers.days;
      const server = covercastRoom(room, { models: true }).accuracy.covers.days;
      expect(browser.from, room.id).toBe(server.from);
      expect(browser.horizons[1].covercast.wape, room.id).toBe(server.horizons[1].covercast.wape);
      expect(browser.horizons[1].covercast.n, room.id).toBe(server.horizons[1].covercast.n);
    }
  }, 120_000);

  it('reads the server’s figure when signed in, from the same route as the live record', () => {
    const how = readFileSync(new URL('../components/screens/pages/how.jsx', import.meta.url), 'utf8');
    expect(how).toMatch(/dayAheadRecord\(b\.forecast\.accuracy\?\.covers\?\.days\)/);
    // It no longer sends the reader to a page that draws no accuracy.
    expect(how).not.toMatch(/on the Service page/);
  });

  it('signed in, waits for the record by name and never shows "not enough days" while loading', async () => {
    const { hang, loadApp, words } = await import('./helpers/page-render.jsx');
    const app = await loadApp({ role: 'owner', sample: false, routes: { '/api/forecast': hang } });
    const w = words(app.render('how'));
    expect(w).toMatch(/Loading Covercast’s record at/);
    expect(w).not.toMatch(/once it has enough days/);
  });
});

describe('the sharing choice asks the one roles list', () => {
  it('uses can() with the permission the server checks, never a role name', () => {
    const how = readFileSync(new URL('../components/screens/pages/how.jsx', import.meta.url), 'utf8');
    const actions = readFileSync(new URL('../server/actions.ts', import.meta.url), 'utf8');
    expect(actions).toMatch(/'network\.share': \{[^}]*writers: rolesWith\('group\.own'\)/);
    expect(how).toMatch(/can\(eng\.viewer\?\.role, 'group\.own'\)/);
    expect(how).not.toMatch(/role === '/);
  });
});

describe('Restaurants like yours, on a real group', () => {
  it('waits for the group’s sharing by name, and never says "0 so far" before the read arrives', async () => {
    const { hang, loadApp, words } = await import('./helpers/page-render.jsx');
    const app = await loadApp({ role: 'owner', sample: false, routes: { '/api/network': hang, '/api/forecast': hang } });
    const w = words(app.render('how'));
    expect(w).toMatch(/Loading whether your group shares/);
    expect(w).not.toMatch(/so far\. Results from other restaurants/);
    expect(w).not.toMatch(/Share what worked|Stop sharing/);
  });

  it('reads the network through its own load with a failed state and Try again, never a silent catch', () => {
    const how = readFileSync(new URL('../components/screens/pages/how.jsx', import.meta.url), 'utf8');
    expect(how).toMatch(/fetchJson\(`\/api\/network\?room=/);
    expect(how).toMatch(/read\.failed \? <Failed what=/);
    expect(how).not.toMatch(/useNetwork\(/);
  });
});
