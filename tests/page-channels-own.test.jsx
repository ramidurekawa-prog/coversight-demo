// Sales channels on a real restaurant's own data (finish-channels, 2026-12-08): both pilot lanes (typed in on Data,
// Toast export files) say exactly what is still missing, the page takes fee rates and a packaging price right
// where it asks for them, and once every channel is costed the page shows the room's own cents and call. A delivery
// price can't be tested, so the page and the approval sheet never say a test will measure it.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { channelsMissing, channelsNeeds, channelsView } from '../lib/data/page/channels.js';
import { leverSummary } from '../lib/data/page/summary.js';
import { deriveRoom } from '../lib/data/model.js';
import { buildSeed } from '../lib/data/seed.js';
import { emptyRoom } from '../lib/data/empty.js';
import { DAYS, MENU, ownDataset, toastSummary } from './helpers/own-rooms.js';
import { loadApp, reply, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());
vi.setConfig({ testTimeout: 30_000 }); // each render loads the whole app

const TYPED = [
  { channel: 'Dine-in', sales: 7000, orders: 140, refunds: 0 },
  { channel: 'Takeout', sales: 1000, orders: 40, refunds: 0 },
  { channel: 'DoorDash', sales: 1400, orders: 35, refunds: 20 },
];
const FEES = TYPED.map((r) => ({ ...r, fee_pct: r.channel === 'DoorDash' ? 25 : 2.9 }));
const BAG = [{ item: 'Delivery bag', unit: 'case of 250', unit_price: 75, qty: 1 }];
const room = (kinds) => deriveRoom(ownDataset(kinds), 'oakland');
const lever = (d) => leverSummary(d, { windows: [], group: [d] }).levers.find((l) => l.id === 'channels');
const open = (d) => channelsNeeds(d).filter((x) => !x.done).map((x) => x.k);

describe('what a real room still needs, step by step', () => {
  it('typed in: sales by channel first, then the fee rates, packaging and plate costs it lacks', () => {
    expect(open(room({}))).toEqual(['sales']);
    expect(open(room({ channels: TYPED }))).toEqual(['fees', 'packaging', 'food']);
    expect(channelsNeeds(room({ channels: TYPED })).find((x) => x.k === 'fees').channels).toEqual(['Dine-in', 'Takeout', 'DoorDash']);
    expect(open(room({ channels: FEES, recipes: MENU }))).toEqual(['packaging']);
    expect(open(room({ channels: FEES, recipes: MENU, invoices: BAG }))).toEqual([]);
  });
  it('Toast exports: the channels come from the export; fees, packaging and plate costs are still asked for', () => {
    const d = room({ toast: [toastSummary()] });
    expect(open(d)).toEqual(['fees', 'packaging', 'food']);
    expect(lever(d)).toMatchObject({ status: 'nodata', big: null, fix: null });
  });
  it('Lever Check asks for the same steps, in the same words', () => {
    const d = room({ channels: TYPED, days: DAYS });
    expect(lever(d).missing).toEqual(channelsMissing(d));
    expect(lever(d).missing[0]).toBe('the fee rate for Dine-in, Takeout and DoorDash');
  });
  it('once every channel is costed, the room’s own cents and call show, and nothing is borrowed from the sample', () => {
    const d = room({ channels: FEES, recipes: MENU, days: DAYS, invoices: BAG });
    const l = lever(d);
    expect(l.status).not.toBe('nodata');
    const v = channelsView(d);
    expect(v.groups.map((g) => g.k)).toEqual(['dine', 'take', 'delivery']);
    expect(l.big.value).toBe(`${Math.round(v.del.per100)}¢`);
    expect(l.fix).toMatchObject({ claim: 'est' });
    expect(d.chan.delivery.map((c) => c.name)).toEqual(['DoorDash']);
  });
});

/** The app loaded as a real group whose first room is on its own data with these inputs. */
async function ownApp(inputs) {
  const base = buildSeed();
  const id = Object.keys(base.rooms)[0];
  base.rooms[id] = emptyRoom({ id, name: 'Harbor Grill', short: 'Harbor', seats: 90 });
  base.proof = [];
  const entries = Object.fromEntries(Object.entries(inputs).map(([k, rows]) => [k, { rows, n: rows.length, date: '2026-11-30', label: 'test' }]));
  const state = { org: { id: 'group-a', name: 'Harbor', sample: false }, viewer: { userId: 'u1', role: 'owner', name: 'Pat' }, base, inputs: { [id]: entries }, log: [], actions: {} };
  return loadApp({ role: 'owner', sample: false, routes: { '/api/state': () => reply(state) } });
}

describe('the page on a real room', () => {
  it('lists what is missing and takes the fees right there, never a sample figure', async () => {
    const app = await ownApp({ channels: TYPED, days: DAYS });
    const w = words(app.render('channels'));
    expect(w).toMatch(/Add the fee rate for Dine-in, Takeout and DoorDash to switch sales channels on/);
    expect(w).not.toMatch(/No data for this yet/); // the page's own list, not the shell's gate
    expect(w).toMatch(/3 things left before every order is split to the cent/);
    expect(w).toMatch(/Enter DoorDash’s fee/);
    expect(w).toMatch(/Enter a packaging price/);
    expect(w).toMatch(/Add plate costs on Data/);
    expect(w).not.toMatch(/¢ of every \$1/);
  });
  it('with nothing by channel yet, only the headline asks: no setup list', async () => {
    const app = await ownApp({ days: DAYS });
    const w = words(app.render('channels'));
    expect(w).toMatch(/Add sales by channel/);
    expect(w).not.toMatch(/things left/);
  });
  it('costed: the room’s own cents, and the call says a delivery price can’t be tested yet', async () => {
    const app = await ownApp({ channels: FEES, recipes: MENU, days: DAYS, invoices: BAG });
    const w = words(app.render('channels'));
    expect(w).toMatch(/Delivery keeps \d+¢ of every \$1/);
    expect(w).toMatch(/can’t be tested here yet/);
    expect(w).not.toMatch(/6-week test/);
  });
});

describe('saves on the page', () => {
  it('fee rates, packaging prices and specs save with the version on screen, so a colleague’s save is never overwritten', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync(new URL('../components/screens/pages/channels.jsx', import.meta.url), 'utf8');
    expect(src).toMatch(/saveList\(\{ roomId: CV_D\.id, kind, rows: res\.rows/);
    expect(src).not.toMatch(/jfetch\('\/api\/inputs'/);
  });
});
