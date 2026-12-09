// Connect your POS (components/screens/pages/connect.jsx), signed in: each state of the Toast and 7shifts cards drawn
// as the page draws it, from what GET /api/toast and GET /api/staff answer. A connection that hasn't loaded, or
// failed to, is never shown as "Not connected" with a form to connect again; only an owner gets the form; the secret
// is never on the page.
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { emptyRoom } from '../lib/data/empty.js';
import { buildSeed } from '../lib/data/seed.js';
import { loadApp, reply, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

const ready = (data) => ({ status: 'ready', data, error: null, loading: false, failed: false, retry() {} });
const loading = { status: 'loading', data: undefined, error: null, loading: true, failed: false, retry() {} };
const failed = (error) => ({ status: 'error', data: undefined, error, loading: false, failed: true, retry() {} });
const noStaff = ready({ connection: null });

const CONNECTED = {
  host: 'ws-api.toasttab.com', clientId: 'abcd…', status: 'connected', checkedAt: '2026-12-07T18:00:00Z', lastError: null,
  restaurants: [{ guid: 'g-1', roomId: 'oakland', name: 'Rosewood Oakland', tz: 'America/Los_Angeles' }],
  sync: { state: 'live', at: '2026-12-08T08:00:00Z', rooms: { oakland: { days: 91, missing: 0, newest: '2026-12-07', orders: 412, shifts: 37 } } },
};

/** A real group; `blank`: its Oakland room is built on its own data (lib/data/empty.js) and holds none yet. */
function group(blank, role = 'owner') {
  const base = buildSeed();
  if (blank) { base.rooms.oakland = emptyRoom({ id: 'oakland', name: 'Harbor Grill', short: 'Harbor', seats: 90 }); base.proof = []; }
  return () => reply({ org: { id: 'group-b', name: 'Harbor', sample: false }, viewer: { userId: 'u1', role, name: 'Pat' }, base, inputs: {}, log: [], actions: {} });
}

async function drawHtml(role, preload, { blank = false } = {}) {
  const app = await loadApp({ role, sample: false, routes: { '/api/state': group(blank, role) } });
  const { CvConnectReal } = await import('../components/screens/pages/connect.jsx');
  return app.renderEl(<CvConnectReal preload={preload} />);
}
const draw = async (...a) => words(await drawHtml(...a));
const button = (html, label) => new RegExp(`<button[^>]*>(?:(?!</button>).)*${label}(?:(?!</button>).)*</button>`).test(html);

describe('Connect your POS, signed in', () => {
  it('the shell draws the signed-in page, not the walkthrough', async () => {
    const app = await loadApp({ role: 'owner', sample: false });
    const w = words(app.render('connect'));
    expect(w).toMatch(/How does our Toast data get in\?/);
    expect(w).not.toMatch(/Simulate revoked credentials|Fill in sample credentials/);
  });

  it('loading: says what is loading, never "Not connected" or the form', async () => {
    const w = await draw('owner', { toast: loading, staff: loading });
    expect(w).toMatch(/Loading the Toast connection…/);
    expect(w).toMatch(/Loading the 7shifts connection…/);
    expect(w).not.toMatch(/Not connected|Store the credentials|Client secret/);
  });

  it('failed: says so with Try again, and nothing was changed; no form to replace a working connection', async () => {
    const w = await draw('owner', { toast: failed('No connection.'), staff: noStaff });
    expect(w).toMatch(/Couldn’t load the Toast connection\. No connection\. Nothing was changed\./);
    expect(w).toMatch(/Try again/);
    expect(w).not.toMatch(/Store the credentials|Client secret/);
  });

  it('not connected: an owner gets the steps and the form; a GM is told only an owner can connect', async () => {
    const owner = await draw('owner', { toast: ready({ connection: null, canStore: true }), staff: noStaff });
    expect(owner).toMatch(/Not connected/);
    expect(owner).toMatch(/Create Standard API credentials/);
    expect(owner).toMatch(/Store the credentials/);
    expect(owner).toMatch(/Paste it here and press Check/);
    const gm = await draw('gm', { toast: ready({ connection: null, canStore: true }), staff: noStaff });
    expect(gm).toMatch(/Only an owner can connect Toast\./);
    expect(gm).toMatch(/Only an owner can connect 7shifts\./);
    expect(gm).not.toMatch(/Store the credentials|Store the token/);
  });

  it('no CREDENTIALS_KEY: says credentials won’t be stored', async () => {
    const w = await draw('owner', { toast: ready({ connection: null, canStore: false }), staff: noStaff });
    expect(w).toMatch(/no CREDENTIALS_KEY yet, so it won’t store credentials/);
  });

  it('connected: the sync by room, Sync now for whoever may manage the group, Disconnect for the owner only, and never a secret', async () => {
    const owner = await draw('owner', { toast: ready({ connection: CONNECTED, canStore: true }), staff: noStaff });
    expect(owner).toMatch(/Credentials work/);
    expect(owner).toMatch(/Live · nightly/);
    expect(owner).toMatch(/91 of 91 days/);
    expect(owner).toMatch(/Sync now/);
    expect(owner).toMatch(/Disconnect/);
    expect(owner).not.toMatch(/secret[^,.]*:\s*\S{8,}/i);
    const admin = await drawHtml('admin', { toast: ready({ connection: CONNECTED, canStore: true }), staff: noStaff });
    expect(button(admin, 'Sync now')).toBe(true);
    expect(button(admin, 'Disconnect')).toBe(false);
    const gm = await drawHtml('gm', { toast: ready({ connection: CONNECTED, canStore: true }), staff: noStaff });
    expect(button(gm, 'Sync now')).toBe(false);
    const floor = await drawHtml('floor', { toast: ready({ connection: CONNECTED, canStore: true }), staff: noStaff });
    expect(button(floor, 'Sync now')).toBe(false);
  });

  it('failing: Toast’s refusal is shown in its words', async () => {
    const w = await draw('owner', { toast: ready({ connection: { ...CONNECTED, status: 'failing', lastError: 'Toast refused the client secret.', sync: { state: 'failing', rooms: {} } }, canStore: true }), staff: noStaff });
    expect(w).toMatch(/Failing/);
    expect(w).toMatch(/Toast refused the client secret\./);
    expect(w).toMatch(/Sync failing/);
  });

  it('a real room with no Toast data is not called sample data', async () => {
    const w = await draw('owner', { toast: ready({ connection: null, canStore: true }), staff: noStaff }, { blank: true });
    expect(w).toMatch(/Harbor: no Toast data yet/);
    expect(w).not.toMatch(/is on sample data/);
  });
});
