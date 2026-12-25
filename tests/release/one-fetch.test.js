// Every request a page makes to the app's own API goes through one of the two helpers that name the group the tab
// is showing (`api` in components/engine.js, `groupFetch` in lib/client/backend.js). The server refuses a request
// that names another group than the browser's (server/session.ts, reason group_switched), so a person who switched
// group in another tab can never save into, or read, the wrong group from this one (release record B1, gate
// "Tenant and roles"). This test fails when a new plain fetch to /api/ appears in a browser file.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = new URL('../../', import.meta.url).pathname;

/** Plain fetches that may stay, and why. Keyed by file, then by a piece of the line. */
const ALLOWED = {
  'components/engine.js': { 'await fetch(path, { credentials': 'the engine\'s own helper: it adds the group header' },
  'components/confirm-identity.jsx': { 'window.fetch': 'the wrapper itself', '/api/account/confirm': 'confirming it is you is about the person, not a group' },
  'components/auth/LoginFlow.jsx': { '': 'sign-in: there is no group yet' },
  'components/public/AttestForm.jsx': { '': 'a public page with no session' },
  'components/screens/live.jsx': { "fetch('/api/health')": 'the public health check, about the database, not a group' },
  'components/screens/brain-ui.jsx': { '/api/orgs/switch': 'its job is to change group' },
  // Held by open pull requests (sous.jsx: 185, connect.jsx: 192, how.jsx: 183): reads, moved once those merge.
  'components/sous.jsx': { '/api/sous?room=': 'read; move to groupFetch after PR 185 merges' },
  'components/screens/pages/connect.jsx': { "fetch('/api/toast'": 'read; move to groupFetch after PR 192 merges' },
  'components/screens/pages/how.jsx': { '/api/brain/training': 'read; move to groupFetch after PR 183 merges' },
};

function files(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return f === 'node_modules' ? [] : files(p);
    return /\.(jsx?|tsx)$/.test(f) ? [p] : [];
  });
}

describe('one way to call the API from a page', () => {
  it('no plain fetch in a browser file except the ones listed with a reason', () => {
    const found = [];
    for (const p of [...files(join(ROOT, 'components')), ...files(join(ROOT, 'app')).filter((f) => !f.includes('/api/'))]) {
      const rel = relative(ROOT, p);
      readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
        if (!/(^|[^A-Za-z.])fetch\(/.test(line) || /groupFetch\(/.test(line)) return;
        const ok = ALLOWED[rel] && Object.keys(ALLOWED[rel]).some((piece) => line.includes(piece));
        if (!ok) found.push(`${rel}:${i + 1}`);
      });
    }
    expect(found, 'use groupFetch from lib/client/backend.js (or add the file to ALLOWED with a reason)').toEqual([]);
  });
});
