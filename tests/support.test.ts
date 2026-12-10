// Get help (server/support.ts): a report reaches Coversight's support inbox by
// account mail, never a group's outbox, and is kept on the person's own account.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../server/db/client';
import { outbox, users } from '../server/db/schema';
import { setAccountMailFetch } from '../server/account-mail';
import { loadActions } from '../server/actions';
import { createSampleOrg } from '../server/org';
import { myReports, reportRef, sendReport, supportReach, SUPPORT_KEEP } from '../server/support';
import { freshDb } from './helpers/db';

let db: Db;
let orgId: string;
let sent: { to: string[]; subject: string; text: string }[];
const ENV = ['RESEND_API_KEY', 'MAIL_FROM', 'SUPPORT_EMAIL', 'SUPPORT_PHONE', 'MAIL_CAPTURE_FILE'] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(async () => {
  for (const k of ENV) { saved[k] = process.env[k]; delete process.env[k]; }
  db = await freshDb();
  await db.insert(users).values([{ id: 'u1', name: 'Dana Owner', email: 'dana@example.com' }, { id: 'u2', name: 'Gus GM', email: 'gus@example.com' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  sent = [];
  setAccountMailFetch((async (_url: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body))); return new Response('{}', { status: 200 }); }) as typeof fetch);
});
afterEach(() => {
  setAccountMailFetch(null);
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, anonymous: false, rooms: null });
const gm = (rooms: string[]) => ({ orgId, userId: 'u2', role: 'gm' as const, anonymous: false, rooms });

describe('a help report', () => {
  it('with mail set up, goes to the support inbox with who, where and the reference, and is kept for the person', async () => {
    Object.assign(process.env, { RESEND_API_KEY: 'k', MAIL_FROM: 'Coversight <no-reply@example.com>', SUPPORT_EMAIL: 'help@example.com' });
    const out = await sendReport(db, owner(), { text: 'Net sales look $40 high on Tuesday', page: 'today', room: 'oakland', urgent: true });
    expect(out.report.sent).toBe('mailed');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toEqual(['help@example.com']);
    expect(sent[0]!.subject).toMatch(/^URGENT CV-[A-Z0-9]{6} · /);
    expect(sent[0]!.text).toContain('Dana Owner <dana@example.com>');
    expect(sent[0]!.text).toContain('Page: today, room oakland');
    expect(sent[0]!.text).toContain(out.report.ref);
    // Never through a group's outbox.
    expect(await db.select().from(outbox)).toHaveLength(0);
    expect((await myReports(db, owner()))[0]).toMatchObject({ ref: out.report.ref, page: 'today', room: 'oakland', urgent: true, sent: 'mailed' });
  });

  it('with no mail set up, is kept and said as not emailed', async () => {
    process.env.SUPPORT_PHONE = '+1 (510) 555-0100';
    const out = await sendReport(db, owner(), { text: 'The Service page is blank', page: 'service' });
    expect(out.report.sent).toBe('kept');
    expect(out.mails).toBe(false);
    expect(out.phone).toBe('+1 (510) 555-0100');
    expect(sent).toHaveLength(0);
  });

  it('a provider that refuses is said as kept, never as sent', async () => {
    Object.assign(process.env, { RESEND_API_KEY: 'k', MAIL_FROM: 'x@example.com', SUPPORT_EMAIL: 'help@example.com' });
    setAccountMailFetch((async () => new Response('no', { status: 500 })) as typeof fetch);
    expect((await sendReport(db, owner(), { text: 'Something broke', page: 'today' })).report.sent).toBe('kept');
  });

  it('never names a room the person is not given', async () => {
    const out = await sendReport(db, gm(['berkeley']), { text: 'Wrong labor figure', page: 'labour', room: 'oakland' });
    expect(out.report.room).toBeNull();
  });

  it('is the person’s own: a colleague never reads it', async () => {
    await sendReport(db, owner(), { text: 'Only mine to read', page: 'today' });
    const forGm = await loadActions(db, orgId, ['oakland', 'berkeley', 'walnut'], 'u2', 'gm');
    expect(JSON.stringify(forGm)).not.toContain('Only mine to read');
    expect(await myReports(db, gm(['oakland']))).toEqual([]);
  });

  it('refuses an empty report and keeps only the newest', async () => {
    await expect(sendReport(db, owner(), { text: ' ', page: 'today' })).rejects.toThrow(/few words/);
    for (let i = 0; i < SUPPORT_KEEP + 2; i++) await sendReport(db, owner(), { text: `report ${i}`, page: 'today' });
    const mine = await myReports(db, owner());
    expect(mine).toHaveLength(SUPPORT_KEEP);
    expect(mine[0]!.text).toBe(`report ${SUPPORT_KEEP + 1}`);
  });

  it('says where help comes from only when it is set, and a reference reads out clearly', () => {
    expect(supportReach()).toEqual({ email: null, phone: null, mails: false });
    process.env.SUPPORT_PHONE = 'call me';
    expect(supportReach().phone).toBeNull();
    expect(reportRef(() => 0)).toBe('CV-AAAAAA');
    expect(reportRef(() => 0.99)).toMatch(/^CV-[A-Z2-9]{6}$/);
  });
});
