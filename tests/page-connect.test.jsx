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
    expect(w).toMatch(/How does our POS data get in\?/);
    expect(w).not.toMatch(/Simulate revoked credentials|Fill in sample credentials/);
  });

  it('loading: says what is loading, never "Not connected" or the form', async () => {
    const w = await draw('owner', { toast: loading, staff: loading });
    expect(w).toMatch(/Loading the Toast connection…/);
    expect(w).toMatch(/Loading the schedule connection…/);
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
    expect(gm).toMatch(/Only an owner can connect a scheduling tool\./);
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

  const pos = (over = {}) => ready({ on: { 'toast-sftp': true, square: false, clover: true, simphony: true }, 'toast-sftp': null, square: null, clover: null, simphony: null, ...over });
  const PUBLIC = 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAACAQC coversight-toast-export';

  const base = { toast: ready({ connection: null, canStore: true }), staff: noStaff };
  const at = (choose, role = 'owner', over = {}) => drawHtml(role, { ...base, pos: pos(), choose, ...over });

  it('pick your POS: only that system’s ways in are shown, Toast first', async () => {
    const toast = await at('toast');
    for (const id of ['toast', 'square', 'clover', 'simphony', 'aloha', 'other']) expect(toast).toContain(`data-pos="${id}"`);
    const w = words(toast);
    expect(w).toMatch(/Which POS do you use\?/);
    expect(w).toMatch(/Bring your data in by itself/);
    expect(button(toast, 'Make the key')).toBe(true);
    expect(w).toMatch(/Toast API credentials/);
    expect(w).not.toMatch(/Connect Clover|Oracle MICROS|Aloha only lets/);
    const gm = words(await at('toast', 'gm'));
    expect(gm).not.toMatch(/Make the key/);
    const waiting = words(await at('toast', 'owner', { pos: loading }));
    expect(waiting).toMatch(/Loading the POS connections…/);
  });

  it('Square and Clover: Connect for what is switched on, "Coming soon" for what isn’t; no Toast cards', async () => {
    const clover = await at('clover');
    expect(button(clover, 'Connect Clover')).toBe(true);
    expect(words(clover)).not.toMatch(/Toast API credentials|Make the key|Load your Toast data exports/);
    expect(clover).toMatch(/<img[^>]+src="\/logos\/clover\.png"[^>]+alt=""/);
    const square = await at('square');
    expect(button(square, 'Connect Square')).toBe(false);
    expect(words(square)).toMatch(/Coming soon Square sign-in isn’t switched on for Coversight yet/);
    expect(words(await at('clover', 'gm'))).toMatch(/Only an owner can connect Clover\./);
  });

  it('Micros asks for Oracle’s API account; Aloha and any other POS say plainly it is files', async () => {
    const micros = await at('simphony');
    expect(words(micros)).toMatch(/Oracle MICROS Simphony/);
    expect(button(micros, 'Connect Micros')).toBe(true);
    for (const label of ['Sign-in server address', 'Application server address', 'Enterprise short name', 'API account username', 'API account password']) expect(micros).toContain(`data-help-for="${label}"`);
    const aloha = await at('aloha');
    expect(words(aloha)).toMatch(/Aloha only lets approved partners connect/);
    expect(button(aloha, 'Drop Aloha files')).toBe(true);
    const other = await at('other');
    expect(words(other)).toMatch(/Revel or any other system/);
    expect(button(other, 'Drop your files')).toBe(true);
    expect(words(other)).not.toMatch(/Bring your data in by itself/);
  });

  it('the schedule: one card for every tool Coversight reads, each with its mark and only the fields that tool needs', async () => {
    const html = await drawHtml('owner', { toast: ready({ connection: null, canStore: true }), staff: noStaff, pos: pos() });
    for (const id of ['7shifts', 'homebase', 'sling', 'fourth', 'square', 'manual']) expect(html).toContain(`data-scheduler="${id}"`);
    expect(words(html)).toMatch(/No tool, enter by hand/);
    const w = words(html);
    expect(w).toMatch(/Which scheduling tool do you use\?/);
    expect(w).toMatch(/Toast Scheduling \(Sling\)/);
    expect(w).toMatch(/HotSchedules/);
    expect(w).toMatch(/Access token/); // 7shifts is picked first
    expect(w).not.toMatch(/Sling password/);
    expect(w).not.toMatch(/Square Shifts Coming soon/);
    const off = await draw('owner', { toast: ready({ connection: null, canStore: true }), pos: pos(), staff: ready({ connection: null, squareOn: false }) });
    expect(off).toMatch(/Square Shifts Coming soon/);
    const on = await draw('owner', { toast: ready({ connection: null, canStore: true }), pos: pos(), staff: ready({ connection: { provider: 'homebase', companyId: 'homebase', locations: [{ locationId: 'a', roomId: 'oakland', name: 'Harbor Grill' }], serverRoles: [], status: 'connected', lastError: null, checkedAt: '2026-12-08T08:00:00Z' } }) });
    expect(on).toMatch(/Homebase schedule/);
    expect(on).toMatch(/Harbor Grill → Oakland/);
    expect(on).not.toMatch(/Which scheduling tool/);
  });

  it('every field a person types has a "where to find" tip beside its label', async () => {
    const html = await drawHtml('owner', { toast: ready({ connection: null, canStore: true }), staff: noStaff, pos: pos() });
    for (const label of ['API hostname', 'Client ID', 'Client secret', 'Restaurants \\(GUID → location\\)', 'Access token']) {
      expect(html).toMatch(new RegExp(`data-help-for="${label}"`));
    }
    expect(html).not.toMatch(/<label[^>]*>(?:(?!<\/label>).)*<button/s); // nothing inside a label steals its input's name
  });

  it('Toast’s nightly export: the key to copy, the steps, and how it is running; never the private key', async () => {
    const st = { publicKey: PUBLIC, username: 'rosewood', exports: [{ exportId: 'exp1', roomId: 'oakland' }], checked: { at: '2026-12-08T08:00:00Z', ok: true, folders: 3, error: null }, sync: { state: 'live', at: '2026-12-08T08:00:00Z', error: null, rooms: { oakland: { days: 7, newest: '2026-12-07', missing: 0 } } } };
    const html = await drawHtml('owner', { toast: ready({ connection: null, canStore: true }), staff: noStaff, pos: pos({ 'toast-sftp': st }) });
    const w = words(html);
    expect(html).toContain(PUBLIC);
    expect(button(html, 'Copy the key')).toBe(true);
    expect(w).toMatch(/Reports, then Settings, then SSH keys/);
    expect(w).toMatch(/Connected\. 3 nightly files found\./);
    expect(w).toMatch(/Running every night/);
    expect(w).toMatch(/Oakland: 7 days, newest 2026-12-07/);
    expect(w).not.toMatch(/PRIVATE KEY|Sealed/);
  });

  it('Square connected: each location matched to a room, how it is running, and what Square can’t say', async () => {
    const sq = { merchant: '…3456', env: 'production', connectedAt: '2026-12-08T08:00:00Z', locations: [{ id: 'L1', name: 'Harbor Grill', tz: 'America/Los_Angeles', roomId: null }], sync: { state: 'failing', at: '2026-12-08T08:00:00Z', error: 'The POS sign-in ran out or was taken back. Tap Connect again.', rooms: {} } };
    const w = await draw('owner', { toast: ready({ connection: null, canStore: true }), staff: noStaff, choose: 'square', pos: pos({ square: sq }) });
    expect(w).toMatch(/Pick a restaurant/);
    expect(w).toMatch(/Harbor Grill/);
    expect(w).toMatch(/Stopped/);
    expect(w).toMatch(/Tap Connect again\. Dropping the files on the Data page still works meanwhile\./);
    expect(w).toMatch(/Square doesn’t count guests/);
  });
  it('what a POS doesn’t hold: pick a kind of data; MarginEdge takes a key, the rest say Coming soon', async () => {
    const html = await at('toast');
    for (const id of ['invoices', 'payroll', 'delivery', 'bookings', 'stock']) expect(html).toContain(`data-more="${id}"`);
    const w = words(html);
    expect(w).toMatch(/Everything your POS doesn.t hold/);
    expect(html).toMatch(/data-help-for="MarginEdge API key"/);
    expect(button(html, 'Connect')).toBe(true);
    for (const id of ['quickbooks', 'restaurant365', 'xtrachef']) expect(html).toContain(`data-more-tool="${id}"`);
    expect(w).toMatch(/QuickBooks\s*Coming soon/);
    expect(w).not.toMatch(/DoorDash/); // only the picked kind is shown
    const gm = words(await at('toast', 'gm'));
    expect(gm).toMatch(/An owner connects MarginEdge\./);
    const delivery = words(await at('toast', 'owner', { more: 'delivery' }));
    expect(delivery).toMatch(/DoorDash\s*Coming soon/);
    expect(delivery).toMatch(/download each app’s statement and drop it on the Data page/);
    expect(delivery).not.toMatch(/MarginEdge API key/);
  });

  it('MarginEdge connected: each location matched, how it is running, never the key', async () => {
    const me = { connectedAt: '2026-12-08T08:00:00Z', units: [{ id: '77', name: 'Harbor Grill', roomId: null }], sync: { state: 'failing', at: '2026-12-08T08:00:00Z', error: 'MarginEdge refused the key. Make a new one in MarginEdge and paste it here.', rooms: {} } };
    const html = await at('toast', 'owner', { pos: pos({ books: { on: { marginedge: true }, marginedge: me } }) });
    const w = words(html);
    expect(w).toMatch(/Match a restaurant/);
    expect(w).toMatch(/Harbor Grill/);
    expect(w).toMatch(/MarginEdge refused the key\./);
    expect(button(html, 'Disconnect')).toBe(true);
    expect(html).not.toMatch(/data-help-for="MarginEdge API key"/);
    const live = words(await at('toast', 'owner', { pos: pos({ books: { on: { marginedge: true }, marginedge: { ...me, units: [{ id: '77', name: 'Harbor Grill', roomId: 'oakland' }], sync: { state: 'live', at: '2026-12-08T08:00:00Z', error: null, rooms: {} } } } }) }));
    expect(live).toMatch(/Running every night/);
  });
  it('SpotOn: the key and location IDs, each with where to find it; connected shows its locations', async () => {
    const html = await at('spoton', 'owner', { pos: pos({ on: { 'toast-sftp': true, square: false, clover: true, simphony: true, spoton: true }, spoton: null }) });
    expect(html).toContain('data-pos="spoton"');
    for (const label of ['SpotOn API key', 'SpotOn location IDs']) expect(html).toMatch(new RegExp(`data-help-for="${label}"`));
    expect(button(html, 'Connect SpotOn')).toBe(true);
    expect(words(html)).toMatch(/guests, tables, voided items, pay and overtime/);
    const so = { merchant: '…oc-1', env: 'production', connectedAt: '2026-12-08T08:00:00Z', locations: [{ id: 'loc-1', name: 'Harbor Grill', tz: 'America/Los_Angeles', roomId: null }], sync: { state: 'off', at: null, error: null, rooms: {} } };
    const w = words(await at('spoton', 'owner', { pos: pos({ on: { 'toast-sftp': true, square: false, clover: true, simphony: true, spoton: true }, spoton: so }) }));
    expect(w).toMatch(/Pick a restaurant/);
    expect(w).toMatch(/Harbor Grill/);
    expect(w).not.toMatch(/SpotOn API key/);
  });

  it('Clover connected: says guests are estimated, and only the owner is offered pay rates', async () => {
    const cl = { merchant: '…4567', env: 'us', connectedAt: '2026-12-08T08:00:00Z', locations: [{ id: 'M1', name: 'Harbor Grill', tz: 'America/Los_Angeles', roomId: null }], sync: { state: 'off', at: null, error: null, rooms: {} }, payRates: 0 };
    const html = await at('clover', 'owner', { pos: pos({ clover: cl }) });
    expect(words(html)).toMatch(/guests are estimated from the main dishes on each check and marked Estimated on every page/);
    expect(words(html)).toMatch(/No pay rates yet, so labor cost is blank\./);
    expect(button(html, 'Add pay rates')).toBe(true);
    const some = await at('clover', 'owner', { pos: pos({ clover: { ...cl, payRates: 3 } }) });
    expect(words(some)).toMatch(/Pay rates typed for 3 people\./);
    expect(button(some, 'Change pay rates')).toBe(true);
    expect(await at('clover', 'gm', { pos: pos({ clover: cl }) })).not.toMatch(/data-pay-rates/);
  });
  it('TouchBistro, Lightspeed and Shift4 Dine say Coming soon, why, and that files work', async () => {
    for (const [id, name] of [['touchbistro', 'TouchBistro'], ['lightspeed', 'Lightspeed Restaurant'], ['shift4', 'Shift4 Dine']]) {
      const html = await at(id);
      const w = words(html);
      expect(html).toContain(`data-feed="${id}"`);
      expect(w).toMatch(/Coming soon/);
      expect(button(html, `Drop ${name} files`)).toBe(true);
    }
  });
});
