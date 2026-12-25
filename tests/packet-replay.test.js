// The verification packet says, per locked version, whether running it again from its own inputs gives the same
// figures (lib/data/replay.js, put on each version by server/proof.ts listWindows as `replay`).
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadApp, reply } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

export const PAGE_FILES = ['components/screens/pages/packet.jsx'];

const WID = '5d1c2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const at = '2026-12-01T12:00:00.000Z';
const version = (n, replay) => ({ windowId: WID, version: n, cause: 'closed', status: 'verified', bookedCents: 4200, createdAt: at, replay });
const win = (versions) => ({
  id: WID, orgId: 'group-a', roomId: 'oakland', lever: 'menu_margin', metric: 'dishMargin', dish: 'ribeye', title: 'Ribeye price: Oakland', direction: 'up',
  baseline: 1400, centsPerUnitWeek: 100, startedAt: '2026-11-01', guard: {}, status: 'verified', verdict: 'verified', bookedCents: 4200, lowCents: 4200, pointCents: 6100,
  method: 'diff_in_diff', day: 28, closedAt: at, updatedAt: at, calcVersion: 'pilot-1/std-1',
  checkpoints: [7, 14, 21, 28].map((day) => ({ day, observed: 1500, controlDelta: 20, services: 7 })), series: [], unit: '$/wk', staleDays: 2, versions,
});
const draw = async (versions) => (await loadApp({ sample: false, routes: { '/api/windows': () => reply({ windows: [win(versions)] }) } })).render('packet', { id: WID });

// The first draw loads the whole app (cold imports), which can pass 5 s on a slow runner.
describe('the packet’s locked result history', { timeout: 30000 }, () => {
  it('says a version was checked again from its own inputs, and when the figures differ', async () => {
    const html = await draw([version(1, 'matches'), version(2, 'differs')]);
    expect(html).toContain('checked again from its own inputs: same figures');
    expect(html).toContain('checked again from its own inputs: the figures differ');
  });

  it('says when a version cannot be checked again, and adds nothing when the check was not run', async () => {
    expect(await draw([version(1, 'not_replayable')])).toContain('cannot be checked again from its inputs');
    expect(await draw([version(1, null)])).not.toContain('checked again');
  });
});
