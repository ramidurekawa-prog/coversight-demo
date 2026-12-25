// Two guards every API route shares (release record B9.6): how much a request
// may send, and how often a person may call a costly route.
//
// `readJson` stops reading at its byte limit, so an oversized body is refused
// (413) before it is held in memory or parsed. `limit` counts calls in the
// shared store Better Auth's own limits use (`rate:` rows in `verifications`,
// under an advisory lock, pruned by `pruneAuthStore`), so the count holds
// across every server instance. `errorResponse` (server/session.ts) turns the
// two errors into 413 and 429 with Retry-After.
import { countInWindow, rateLimitStorage, requestIp } from './auth-store';
import type { Db } from './db/client';

/** Byte limits for a request body. A route takes `standard` unless it names another. */
export const BODY = {
  /** Every ordinary request: a decision, a form, a question. The biggest saved value is 20,000 characters (server/actions.ts). */
  standard: 256 * 1024,
  /** A whole meeting agenda with its notes and events (lib/data/page/meeting.js MEETING_LIMITS). */
  meeting: 1024 * 1024,
  /** SCIM: what the route already allowed, now enforced while reading. */
  scim: 100_000,
  /** Imports: committed rows, a month of uploaded days, a 3 MB photo or PDF in base64. This is the hosting platform's own request cap, so nothing that worked before is refused. */
  large: Math.floor(4.5 * 1024 * 1024),
} as const;

export class TooLargeError extends Error {
  constructor(public max: number) {
    super('That is too large to send.');
    this.name = 'TooLargeError';
  }
}

/** What a 429 says, from the seconds left: "in a moment" under a minute, else the minutes rounded up, so an hour-long limit does not promise a moment. */
export function rateLimitMessage(retryAfter: number | null | undefined) {
  const seconds = Number.isFinite(retryAfter) ? Math.max(1, Math.ceil(retryAfter as number)) : 1;
  if (seconds < 60) return 'Too many requests. Try again in a moment.';
  const minutes = Math.ceil(seconds / 60);
  return `Too many requests. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
}

export class RateLimitError extends Error {
  constructor(public retryAfter: number) {
    super(rateLimitMessage(retryAfter));
    this.name = 'RateLimitError';
  }
}

/** The request body as text, read no further than `max` bytes. Throws TooLargeError past it. */
export async function readText(req: Request, max: number = BODY.standard): Promise<string> {
  const said = req.headers.get('content-length');
  if (said != null && Number(said) > max) {
    // Refused on what the request says about itself: not one byte is read.
    await req.body?.cancel().catch(() => null);
    throw new TooLargeError(max);
  }
  if (!req.body) return '';
  // The header can be missing or wrong, so the bytes are counted as they arrive.
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => null);
      throw new TooLargeError(max);
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return new TextDecoder().decode(all);
}

/**
 * The request's JSON body, or null when it is empty or not JSON (each route's
 * own checks then say what is missing, as before). Throws TooLargeError past
 * `max` bytes, before anything is parsed.
 */
export async function readJson(req: Request, max: number = BODY.standard): Promise<unknown> {
  const text = await readText(req, max);
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

/** How often a costly route may be called: `max` calls per `window` seconds, per person and group (or per address where there is no session). */
export const RATE = {
  /** Looking up or accepting an invite link: slows guessing a token. */
  invite: { window: 60, max: 20 },
  /** A group's identity provider. A first sync sends many calls from one address, so this is wide. */
  scim: { window: 60, max: 600 },
  /** A provisioning call with a wrong or missing secret, per address. */
  scimGuess: { window: 60, max: 20 },
  /** The server fetches an outside link. */
  fetch: { window: 60, max: 20 },
  /** An AI answer, on top of the group's daily allowance. */
  ai: { window: 60, max: 10 },
  /** Reading photos and PDFs: several are dropped at once. */
  extract: { window: 60, max: 30 },
  /** Supplier invoices: a stack of photos dropped at once, then each one saved. */
  bills: { window: 60, max: 60 },
  /** Photos a "try the sample" visitor may add in a day: each one is stored. */
  billSample: { window: 86_400, max: 20 },
  /** Supplier emails landing at one room's invoice address (server/bill-mail.ts). */
  billMail: { window: 3600, max: 120 },
  /** Writes an invite or an email draft. */
  mail: { window: 60, max: 30 },
  /** Help reports from one address: a person with a real problem sends one or two. */
  support: { window: 3600, max: 10 },
  /** Calls Toast with a group's credentials. */
  toast: { window: 60, max: 10 },
  /** "Run now" for a job or the crew. */
  run: { window: 60, max: 12 },
  /** Drafting, finalizing or resending an invoice. */
  billing: { window: 60, max: 12 },
  /** Sign-in rules, company sign-in, provisioning, devices. */
  admin: { window: 60, max: 20 },
  /** "Confirm it's you" with a password before a sensitive change (server/step-up.ts): slows guessing it. */
  confirm: { window: 60, max: 5 },
  /** Deleting a group. */
  remove: { window: 60, max: 5 },
  /** Creating a group. */
  group: { window: 3600, max: 5 },
  /** The owner's full export. */
  export: { window: 60, max: 5 },
  /**
   * Every everyday save by one person in one group, all together: decisions, imports, tasks, test windows,
   * the bell, the page saves, team changes. Wide on purpose: five saves a second, kept up for a whole
   * minute. Nobody working a restaurant does that; a script stuck in a loop does. A first setting, not a
   * measured one, and the founder's to change (release record B9.6d).
   */
  save: { window: 60, max: 300 },
} as const;

type Who = { orgId: string; userId: string } | { userId: string } | { group: string } | Headers;

/**
 * Count one call to `name` for this person (or, given headers, this address).
 * Throws RateLimitError with the seconds to wait once the rule is used up.
 */
export async function limit(db: Db, name: string, rule: { window: number; max: number }, who: Who) {
  const id = who instanceof Headers ? `ip:${requestIp(who) ?? 'unknown'}` : 'group' in who ? `group:${who.group}` : `${'orgId' in who ? who.orgId : '-'}:${who.userId}`;
  const r = await rateLimitStorage(() => db).consume(`api:${name}:${id}`, rule);
  if (!r.allowed) throw new RateLimitError(r.retryAfter ?? rule.window);
}

/**
 * Count one everyday save for this person in this group (`RATE.save`), all save routes together.
 * Routes reach it through `saverFor` (server/session.ts). Unlike `limit`, it takes no lock and
 * writes one row per person, not one per call (`countInWindow`).
 */
export async function limitSaves(db: Db, who: { orgId?: string; userId: string }) {
  const r = await countInWindow(db, `save:${who.orgId ?? '-'}:${who.userId}`, RATE.save);
  if (!r.allowed) throw new RateLimitError(r.retryAfter);
}
