// The public website: the offer, the sample it shows, and a visit request.
import { existsSync } from 'node:fs';

import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';

import { PUBLIC_SITE } from '../lib/auth/gate.js';
import { DEFAULT_PRICING, SHADOW_DAYS } from '../lib/data/billing.js';
import { deriveRoom } from '../lib/data/model.js';
import { SEED } from '../lib/data/seed.js';
import { hoursToCover, OFFER } from '../lib/marketing/offer.js';
import { leaks, nightCall, nights, results } from '../lib/marketing/scene.js';
import { LISTED, siteUrl } from '../lib/marketing/site.js';
import { setAccountMailFetch } from '../server/account-mail';
import { setDb } from '../server/db/client';
import { sendVisit, visitReach } from '../server/visits';
import { freshDb } from './helpers/db';

describe('the offer', () => {
  test('the free days and the regular price are the ones the app bills', () => {
    expect(OFFER.freeDays).toBe(SHADOW_DAYS);
    expect(OFFER.regular * 100).toBe(DEFAULT_PRICING.perRoomMonthlyCents);
    expect(OFFER.founding).toBeLessThan(OFFER.regular);
  });
  test('the price in server hours is plain arithmetic, rounded up to a half hour', () => {
    expect(hoursToCover(249, 25)).toBe(2.5); // $57.46 a week / $25
    expect(hoursToCover(249, 0)).toBeNull();
    expect(hoursToCover(249, Number('1.2.3'))).toBeNull();
  });
});

describe('the sample on the front page', () => {
  test('each hour adds up: needed, spare and short', () => {
    expect(nights().map((n) => n!.day)).toEqual(['Thu', 'Fri', 'Sat']);
    for (const n of nights()) for (const h of n!.hours) {
      expect(h.on - h.spare + h.short).toBe(h.need);
      expect(h.spare && h.short).toBe(0);
    }
  });
  test('a night with nobody to send home shows no dollar figure', () => {
    for (const n of nights()) expect(n!.worth == null).toBe(n!.move == null);
  });
  test('the words follow the hours', () => {
    const h = (hour: number, short: number) => ({ hour, short });
    expect(nightCall([h(17, 0), h(18, 1)], null)).toBe('1 server short at 6 pm');
    expect(nightCall([h(17, 1), h(18, 2)], null)).toBe('Up to 2 servers short, 5 pm to 7 pm');
    expect(nightCall([h(17, 0), h(18, 0)], 17)).toBe('More servers than you need all night');
    expect(nightCall([h(17, 0)], null)).toBe('The floor fits the night');
  });
  test('findings and results are the model’s own, and the low end is what counts', () => {
    const own = deriveRoom(SEED, 'berkeley').candidates;
    for (const l of leaks()) expect(own.find((c: { id: string }) => c.id === l.id)).toMatchObject({ title: l.title, claim: l.claim });
    const { held, back } = results();
    expect(held.counted).toBe(held.low);
    expect(back.seen).toBeGreaterThan(back.limit);
  });
});

test('every listed page exists, and the address follows the settings', () => {
  for (const p of PUBLIC_SITE) expect(existsSync(`app/${p}/page.tsx`), p).toBe(true);
  expect(LISTED).not.toContain('/scorecard/');
  expect(siteUrl({ SITE_URL: 'https://example.com/' } as never)).toBe('https://example.com');
  expect(siteUrl({ VERCEL_PROJECT_PRODUCTION_URL: 'x.vercel.app' } as never)).toBe('https://x.vercel.app');
});

describe('a visit request', () => {
  const good = { name: 'Dana', restaurant: 'Harbor\nBcc: x', reach: '(510) 555-0100', when: 'Tue', from: { source: 'fb', campaign: 'c1', content: 'a' } };
  const mails: { to: string[]; subject: string; text: string }[] = [];
  let answer = 200;
  const on = () => {
    vi.stubEnv('RESEND_API_KEY', 'k'); vi.stubEnv('MAIL_FROM', 'Coversight <a@example.com>'); vi.stubEnv('LEADS_EMAIL', 'leads@example.com');
    setAccountMailFetch((async (_u: unknown, i: RequestInit) => { mails.push(JSON.parse(String(i.body))); return new Response('{}', { status: answer }); }) as typeof fetch);
  };
  beforeAll(async () => { setDb(await freshDb()); });
  afterEach(() => { vi.unstubAllEnvs(); setAccountMailFetch(null); mails.length = 0; answer = 200; });

  test('is mailed with where the person came from, and a typed line break adds no line', async () => {
    on();
    expect(visitReach().open).toBe(true);
    expect(await sendVisit(good)).toEqual({ ok: true });
    expect(mails[0]!.to).toEqual(['leads@example.com']);
    expect(mails[0]!.subject).toBe('Visit request: Harbor Bcc: x');
    expect(mails[0]!.text).toContain('Came from: fb / c1 / a');
    expect(mails[0]!.text.split('\n')).toHaveLength(5);
  });
  test('needs a name, a restaurant and a real way to reach them', async () => {
    on();
    for (const bad of [{ ...good, name: ' ' }, { ...good, restaurant: '' }, { ...good, reach: 'call me' }, { ...good, reach: '12345' }, null]) expect(await sendVisit(bad)).toMatchObject({ ok: false, status: 400 });
    expect(mails).toEqual([]);
  });
  test('a filled hidden box sends nothing', async () => {
    on();
    expect(await sendVisit({ ...good, website: 'http://spam' })).toEqual({ ok: true });
    expect(mails).toEqual([]);
  });
  test('says so when it could not be sent, and is not offered without mail', async () => {
    on(); answer = 500;
    expect(await sendVisit(good)).toMatchObject({ ok: false, status: 502 });
    vi.unstubAllEnvs();
    expect(visitReach().open).toBe(false);
    expect(await sendVisit(good)).toMatchObject({ ok: false, status: 503 });
  });
  test('the route slows one address down', async () => {
    on();
    const { POST } = await import('../app/api/visit/route');
    const send = () => POST(new Request('http://localhost/api/visit', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' }, body: JSON.stringify(good) }));
    for (let i = 0; i < 5; i++) expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(429);
    expect(mails).toHaveLength(5);
  });
});
