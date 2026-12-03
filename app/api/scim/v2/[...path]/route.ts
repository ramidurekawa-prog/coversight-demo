// The address a group's identity provider calls to add and remove people
// (SCIM 2.0). Not a way to sign in: there is no session here. The provider
// proves itself with the group's secret, and server/scim.ts holds every rule
// on what it may do.
import { getAuth } from '../../../../../server/auth';
import { getDb, hasDatabase } from '../../../../../server/db/client';
import { BODY, limit, RATE, RateLimitError, readText, TooLargeError } from '../../../../../server/http';
import { scimHandle, scimOrg } from '../../../../../server/scim';

export const dynamic = 'force-dynamic';

const SCIM = { 'content-type': 'application/scim+json; charset=utf-8', 'cache-control': 'no-store' };
const reply = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: SCIM });
const error = (status: number, detail: string) => reply(status, { schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: String(status), detail });

async function handle(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  try {
    if (!hasDatabase()) return error(503, 'Not available.');
    const db = getDb();
    const orgId = await scimOrg(db, req.headers.get('authorization'));
    // A wrong secret is counted by address, so guessing is slowed. A right one is counted per group, so
    // two groups whose provider calls from the same address never use up each other's allowance.
    if (!orgId) {
      await limit(db, 'scim-guess', RATE.scimGuess, req.headers);
      return error(401, 'The secret is missing or no longer valid.');
    }
    await limit(db, 'scim', RATE.scim, { group: orgId });
    let body: unknown = null;
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
      const text = await readText(req, BODY.scim);
      try { body = JSON.parse(text); } catch { return error(400, 'The request isn’t valid JSON.'); }
    }
    const r = await scimHandle(db, orgId, req.method, (await ctx.params).path, new URL(req.url).searchParams, body, String(getAuth().options.baseURL ?? '').replace(/\/+$/, ''));
    return reply(r.status, r.body);
  } catch (err) {
    if (err instanceof TooLargeError) return error(413, 'Too large.');
    if (err instanceof RateLimitError) return new Response(JSON.stringify({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: '429', detail: 'Too many requests. Try again in a moment.' }), { status: 429, headers: { ...SCIM, 'retry-after': String(err.retryAfter) } });
    const traceId = crypto.randomUUID();
    console.error(`[${traceId}] scim`, err);
    return error(500, `Something went wrong on our side (${traceId}).`);
  }
}

type Ctx = { params: Promise<{ path: string[] }> };
export async function GET(req: Request, ctx: Ctx) { return handle(req, ctx); }
export async function POST(req: Request, ctx: Ctx) { return handle(req, ctx); }
export async function PUT(req: Request, ctx: Ctx) { return handle(req, ctx); }
export async function PATCH(req: Request, ctx: Ctx) { return handle(req, ctx); }
export async function DELETE(req: Request, ctx: Ctx) { return handle(req, ctx); }
