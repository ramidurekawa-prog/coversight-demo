// Size and rate limits on the API (release record B9.6). An oversized body is
// refused (413) before it is held or parsed; a costly route refuses (429, with
// Retry-After) once its rule is used up and answers again when the window ends.
// These fail if `readJson` stops counting, a route goes back to `req.json()`,
// or a `limit()` call is taken out.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { getAuth, resetAuth } from '../server/auth';
import { loadActions } from '../server/actions';
import { setDb, type Db } from '../server/db/client';
import { BODY, limit, RATE, RateLimitError, readJson, TooLargeError } from '../server/http';
import { errorResponse, viewerFor } from '../server/session';
import { freshDb } from './helpers/db';

const enc = new TextEncoder();

/** A request whose body arrives in pieces with no content-length, counting how many pieces were asked for. */
function streamed(pieces: string[]) {
  const seen = { pulled: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (seen.pulled >= pieces.length) return c.close();
      c.enqueue(enc.encode(pieces[seen.pulled++]!));
    },
    cancel() { seen.cancelled = true; },
  }, { highWaterMark: 0 });
  const req = new Request('http://localhost/api/x', { method: 'POST', body, duplex: 'half' } as RequestInit);
  return { req, seen };
}

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('reading a request body', () => {
  it('refuses a body that says it is over the limit without reading or parsing it', async () => {
    const parse = vi.spyOn(JSON, 'parse');
    const { req, seen } = streamed(['{"a":1}']);
    req.headers.set('content-length', '101');
    await expect(readJson(req, 100)).rejects.toBeInstanceOf(TooLargeError);
    expect(seen.pulled).toBe(0);
    expect(parse.mock.calls.some(([text]) => String(text).includes('"a"'))).toBe(false);
  });

  it('stops reading as soon as the bytes pass the limit when no length is given', async () => {
    const parse = vi.spyOn(JSON, 'parse');
    const pieces = ['{"a":"', ...Array.from({ length: 50 }, () => 'x'.repeat(40)), '"}'];
    const { req, seen } = streamed(pieces);
    expect(req.headers.get('content-length')).toBeNull();
    await expect(readJson(req, 100)).rejects.toBeInstanceOf(TooLargeError);
    expect(seen.pulled).toBeLessThan(10);
    expect(seen.cancelled).toBe(true);
    expect(parse.mock.calls.some(([text]) => String(text).includes('"a"'))).toBe(false);
  });

  it('counts bytes, not characters: one byte over is refused, the limit itself is read', async () => {
    const at = JSON.stringify({ a: 'é'.repeat(46) }); // 8 + 92 bytes
    expect(enc.encode(at).byteLength).toBe(100);
    expect(at.length).toBeLessThan(100);
    expect(await readJson(streamed([at]).req, 100)).toEqual({ a: 'é'.repeat(46) });
    await expect(readJson(streamed([JSON.stringify({ a: 'é'.repeat(46) + 'x' })]).req, 100)).rejects.toBeInstanceOf(TooLargeError);
  });

  it('an empty body or one that is not JSON reads as nothing, as before', async () => {
    expect(await readJson(new Request('http://localhost/api/x', { method: 'POST' }))).toBeNull();
    expect(await readJson(new Request('http://localhost/api/x', { method: 'POST', body: '{nope' }))).toBeNull();
    expect(await readJson(new Request('http://localhost/api/x', { method: 'POST', body: '{"job":"sync"}' }))).toEqual({ job: 'sync' });
  });

  it('answers 413 and 429 with stable codes, and says how long to wait', async () => {
    const big = errorResponse(new TooLargeError(100));
    expect(big.status).toBe(413);
    expect(await big.json()).toEqual({ error: 'That is too large to send.', code: 'too_large' });
    const often = errorResponse(new RateLimitError(17));
    expect(often.status).toBe(429);
    expect(often.headers.get('retry-after')).toBe('17');
    expect(await often.json()).toMatchObject({ code: 'rate_limited' });
  });
});

describe('on the routes', () => {
  let db: Db;
  let owner: Headers;
  let orgId: string;
  let userId: string;
  beforeAll(async () => {
    db = await freshDb();
    setDb(db);
    resetAuth();
    const res = await getAuth().api.signUpEmail({ body: { email: 'owner@example.com', password: 'correct horse battery', name: 'Owner' }, asResponse: true });
    owner = new Headers({ cookie: res.headers.get('set-cookie')!.split(';')[0]! });
    ({ orgId, userId } = await viewerFor(owner, db));
  }, 120_000);

  it('an oversized save is refused with 413 and nothing is parsed or saved', async () => {
    const { POST } = await import('../app/api/actions/route');
    const post = (value: unknown) => POST(new Request('http://localhost/api/actions', { method: 'POST', headers: new Headers([...owner, ['content-type', 'application/json']]), body: JSON.stringify({ roomId: '', key: 'today.layout', value }) }));
    const parse = vi.spyOn(JSON, 'parse');
    const before = parse.mock.calls.length;
    const res = await post({ pad: 'x'.repeat(BODY.standard) });
    // Nothing the size of the body ever reached the parser.
    expect(parse.mock.calls.slice(before).every(([text]) => String(text).length < BODY.standard)).toBe(true);
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ code: 'too_large' });
    expect((await loadActions(db, orgId, null, userId, 'owner'))['']?.['today.layout']).toBeUndefined();
    // The same route still reads an ordinary body: this one reaches the key's own check.
    expect((await post({ pad: 'x' })).status).not.toBe(413);
  }, 60_000);

  it('the limiter refuses after the limit, per person and group, and recovers when the window ends', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const rule = { window: 60, max: 3 };
    const me = { orgId: 'g1', userId: 'u1' };
    for (let i = 0; i < rule.max; i++) await limit(db, 'test', rule, me);
    const refused = await limit(db, 'test', rule, me).catch((e) => e);
    expect(refused).toBeInstanceOf(RateLimitError);
    expect(refused.retryAfter).toBeGreaterThan(0);
    expect(refused.retryAfter).toBeLessThanOrEqual(rule.window);
    // Someone else, the same person in another group, and another route are not held up.
    await limit(db, 'test', rule, { orgId: 'g1', userId: 'u2' });
    await limit(db, 'test', rule, { orgId: 'g2', userId: 'u1' });
    await limit(db, 'other', rule, me);
    vi.setSystemTime(Date.now() + rule.window * 1000 + 1);
    await limit(db, 'test', rule, me);
  }, 60_000);

  it('limits that protect the platform follow the person across groups; provisioning is counted per group', async () => {
    const rule = { window: 60, max: 2 };
    // Creating a group moves the person into it, so this count must not be keyed on the group in view.
    for (let i = 0; i < rule.max; i++) await limit(db, 'p', rule, { userId: 'u1' });
    await expect(limit(db, 'p', rule, { userId: 'u1' })).rejects.toBeInstanceOf(RateLimitError);
    for (const f of ['app/api/orgs/route.ts', 'app/api/export/route.ts', 'app/api/org/delete/route.ts', 'app/api/account/security/route.ts']) {
      expect(readFileSync(f, 'utf8'), f).toMatch(/limit\(db, '[\w-]+', RATE\.\w+, \{ userId: v\.userId \}\)/);
    }
    // Two groups whose provider calls from one address never use up each other's allowance.
    for (let i = 0; i < rule.max; i++) await limit(db, 's', rule, { group: 'g1' });
    await expect(limit(db, 's', rule, { group: 'g1' })).rejects.toBeInstanceOf(RateLimitError);
    await limit(db, 's', rule, { group: 'g2' });
    const scim = readFileSync('app/api/scim/v2/[...path]/route.ts', 'utf8');
    expect(scim).toMatch(/limit\(db, 'scim', RATE\.scim, \{ group: orgId \}\)/);
    expect(scim).toMatch(/limit\(db, 'scim-guess', RATE\.scimGuess, req\.headers\)/);
  }, 60_000);

  it('an invite link looked up too often from one address answers 429 with Retry-After, then answers again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { GET } = await import('../app/api/invites/[token]/route');
    const peek = (ip: string) => GET(new Request('http://localhost/api/invites/x', { headers: { 'x-forwarded-for': ip } }), { params: Promise.resolve({ token: 'x'.repeat(32) }) });
    for (let i = 0; i < RATE.invite.max; i++) expect((await peek('203.0.113.9')).status).toBe(404);
    const res = await peek('203.0.113.9');
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await res.json()).toMatchObject({ code: 'rate_limited' });
    expect((await peek('203.0.113.10')).status).toBe(404);
    vi.setSystemTime(Date.now() + RATE.invite.window * 1000 + 1);
    expect((await peek('203.0.113.9')).status).toBe(404);
  }, 60_000);
});

describe('every route', () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : n === 'route.ts' ? [p.replace(/\\/g, '/')] : []; });
  const files = walk('app/api');

  it('reads its body through the byte limit, never straight from the request', () => {
    // Better Auth reads its own bodies and has its own limits.
    const raw = files.filter((f) => f !== 'app/api/auth/[...all]/route.ts').filter((f) => /\b(req|request|_req)\.(json|text|formData|arrayBuffer|blob|body)\b/.test(readFileSync(f, 'utf8')));
    expect(raw).toEqual([]);
  });

  it('that is costly or easy to abuse counts its calls', () => {
    const limited = ['invites/[token]', 'invites/accept', 'scim/v2/[...path]', 'inputs/link', 'inputs/links', 'inputs/extract', 'agents/ask', 'sous', 'page/staff/coach',
      'team/invites', 'outbox', 'toast/check', 'toast/connect', 'toast/recheck', 'staff', 'jobs', 'agents/run', 'billing/draft', 'billing/finalize', 'billing/retry',
      'org/delete', 'org/sso', 'org/scim', 'org/security', 'account/security', 'orgs', 'export'];
    for (const r of limited) expect(readFileSync(`app/api/${r}/route.ts`, 'utf8'), r).toMatch(/await limit\(\w+(\(\))?, '[\w-]+', RATE\.\w+, /);
    // Both owner-only writes on the sign-in rules are counted.
    expect(readFileSync('app/api/org/security/route.ts', 'utf8').split('await limit(').length - 1).toBe(2);
  });

  it('takes imports up to the platform cap, so nothing that worked is refused', () => {
    for (const r of ['inputs', 'inputs/extract', 'page/daily']) expect(readFileSync(`app/api/${r}/route.ts`, 'utf8'), r).toContain('readJson(req, BODY.large)');
    // A 3 MB photo in base64 with its envelope, and the largest commit the save path takes, both fit.
    expect(BODY.large).toBeGreaterThan(Math.ceil((3 * 1024 * 1024 * 4) / 3) + 10_000);
    expect(BODY.large).toBeGreaterThan(2_000_000);
  });
});
