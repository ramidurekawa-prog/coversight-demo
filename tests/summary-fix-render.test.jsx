// Lever Check's fix panel, rendered as the app renders it (tests/helpers/page-render.jsx): approving in place for a
// person who may, view only for one who may not, already on Today when the meeting or the plan put it there
// (B4.4e), and held while Today's list is still loading.
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { deriveRoom } from '../lib/data/model.js';
import { leverSummary } from '../lib/data/page/summary.js';
import { SEED } from '../lib/data/seed.js';
import { hang, loadApp, reply, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

const fix = Object.fromEntries(leverSummary(deriveRoom(SEED, 'oakland'), { matchedWeeks: SEED.matchedWeeks }).levers.map((l) => [l.id, l])).labour.fix;
const task = (approvalId) => ({ id: 't1', roomId: 'oakland', approvalId, status: 'open', createdAt: '2026-12-01T10:00:00Z', title: 'x' });

async function panel(opts) {
  const app = await loadApp(opts);
  const { FixPanel } = await import('../components/screens/pages/summary.jsx');
  return words(app.renderEl(<FixPanel f={fix} onClose={() => {}} />));
}

describe('the fix panel', () => {
  it('an owner approves it here', async () => {
    const w = await panel({ role: 'owner' });
    expect(w).toContain('Approve this fix');
    expect(w).not.toContain('View only');
  });

  it('an accountant reads it and is told a manager approves it', async () => {
    const w = await panel({ role: 'accountant' });
    expect(w).not.toContain('Approve this fix');
    expect(w).toContain('View only: an owner or manager approves this.');
    expect(w).toContain('Suggested fix');
  });

  it('a finding the weekly meeting put on Today shows as on Today, with no second approve and no undo here', async () => {
    const w = await panel({ role: 'owner', routes: { '/api/tasks': () => reply({ tasks: [task(`agent:${fix.id}`)] }) } });
    expect(w).toContain('On Today');
    expect(w).toContain('Already on Today from your weekly meeting or plan.');
    expect(w).not.toContain('Approve this fix');
    expect(w).not.toContain('Undo');
  });

  it('its own approval shows as approved, with undo', async () => {
    const w = await panel({ role: 'owner', routes: { '/api/tasks': () => reply({ tasks: [task(`lever:${fix.id}`)] }) } });
    expect(w).toContain('Approved');
    expect(w).toContain('Undo');
  });

  it('while Today’s list is loading it is held, never offered as new', async () => {
    const w = await panel({ role: 'owner', routes: { '/api/tasks': () => hang() } });
    expect(w).toContain('Checking whether this is already on Today.');
  });
});
