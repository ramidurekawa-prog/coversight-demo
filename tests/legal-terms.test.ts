// The terms and privacy box at account setup (lib/legal.js, server/account.ts setupAccount).
// Off until Coversight publishes both and names a version; then nobody finishes setup without
// ticking it, and each person's yes is kept with the version they saw.
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';

import { LEGAL_KIND, legalTerms } from '../lib/legal.js';
import { setupAccount } from '../server/account';
import { snapshots, users } from '../server/db/schema';
import { freshDb } from './helpers/db';

const ON = { LEGAL_TERMS_VERSION: '2027-01', LEGAL_TERMS_URL: 'https://coversight.example/terms', LEGAL_PRIVACY_URL: 'https://coversight.example/privacy' };

describe('lib/legal.js legalTerms', () => {
  it('is off unless a version and two https links are all set', () => {
    expect(legalTerms({})).toBeNull();
    expect(legalTerms({ ...ON, LEGAL_TERMS_VERSION: '' })).toBeNull();
    expect(legalTerms({ ...ON, LEGAL_PRIVACY_URL: 'http://coversight.example/privacy' })).toBeNull();
    expect(legalTerms({ ...ON, LEGAL_TERMS_URL: 'javascript:alert(1)' })).toBeNull();
    expect(legalTerms({ ...ON, LEGAL_TERMS_VERSION: 'two words' })).toBeNull();
    expect(legalTerms(ON)).toEqual({ version: '2027-01', terms: 'https://coversight.example/terms', privacy: 'https://coversight.example/privacy' });
  });
});

describe('setupAccount and the terms', () => {
  const saved = { ...process.env };
  afterEach(() => { for (const k of Object.keys(ON)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

  it('asks nothing and keeps nothing while the terms are off', async () => {
    const db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: '', email: 'a@example.com' });
    const r = await setupAccount(db, 'u1', false, { name: 'Ana', group: 'Ana’s' });
    expect(r.created).toBe(true);
    expect(await db.select().from(snapshots).where(eq(snapshots.kind, LEGAL_KIND))).toHaveLength(0);
  });

  it('once on, refuses setup without the current version and keeps the yes per person', async () => {
    Object.assign(process.env, ON);
    const db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: '', email: 'a@example.com' });
    await expect(setupAccount(db, 'u1', false, { name: 'Ana', group: 'Ana’s' })).rejects.toThrow(/Tick the box/);
    await expect(setupAccount(db, 'u1', false, { name: 'Ana', group: 'Ana’s', agreed: '2026-12' })).rejects.toThrow(/Tick the box/);
    const r = await setupAccount(db, 'u1', false, { name: 'Ana', group: 'Ana’s', agreed: '2027-01' });
    const [row] = await db.select().from(snapshots).where(and(eq(snapshots.orgId, r.orgId), eq(snapshots.roomId, 'u1'), eq(snapshots.kind, LEGAL_KIND)));
    expect(row?.data).toMatchObject({ version: '2027-01' });
  });
});
