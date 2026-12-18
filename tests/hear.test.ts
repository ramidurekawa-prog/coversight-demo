// Say it, hearing on the server (server/hear.ts): a recording becomes words
// with the room's own names told to the speech service first; off without a
// key; the recording and the key are never stored or returned.
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../server/db/client';
import { auditLog, users } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { hearAudio, keyterms } from '../server/hear';
import { freshDb } from './helpers/db';

let db: Db;
let orgId: string;
const owner = () => ({ orgId, userId: 'u1' });
const audio = Buffer.alloc(2000, 7).toString('base64');
const env = { DEEPGRAM_API_KEY: 'dg-test-key' } as unknown as NodeJS.ProcessEnv;

function fakeService(reply: unknown, status = 200) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response(JSON.stringify(reply), { status }); }) as unknown as typeof fetch;
  return { f, calls };
}

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values({ id: 'u1', name: 'O', email: 'o@example.com' });
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
});

describe('hearing a recording', () => {
  it('sends the room’s names as terms to expect and returns the words', async () => {
    const svc = fakeService({ results: { channels: [{ alternatives: [{ transcript: 'Sysco invoice, 6 cases of romaine hearts at $32.50 a case.' }] }] } });
    const r = await hearAudio(db, owner(), { audio, mime: 'audio/webm;codecs=opus', terms: ['Romaine hearts', 'Sysco'] }, svc.f, env);
    expect(r).toEqual({ text: 'Sysco invoice, 6 cases of romaine hearts at $32.50 a case.', engine: 'service' });
    const url = new URL(svc.calls[0]!.url);
    expect(url.searchParams.get('model')).toBe('nova-3');
    expect(url.searchParams.getAll('keyterm').slice(0, 2)).toEqual(['Romaine hearts', 'Sysco']);
    expect((svc.calls[0]!.init.headers as Record<string, string>)['Content-Type']).toBe('audio/webm');
    const log = await db.select().from(auditLog).where(eq(auditLog.action, 'input.heard'));
    expect(log).toHaveLength(1);
    expect(JSON.stringify(log)).not.toContain('romaine');
    expect(JSON.stringify(log)).not.toContain('dg-test-key');
  });

  it('is off without a key, and a failed service says so in plain words', async () => {
    await expect(hearAudio(db, owner(), { audio, mime: 'audio/webm', terms: [] }, fakeService({}).f, {} as NodeJS.ProcessEnv)).rejects.toThrow(/browser listens/);
    await expect(hearAudio(db, owner(), { audio, mime: 'audio/webm', terms: [] }, fakeService({ err: 1 }, 500).f, env)).rejects.toThrow(/Couldn’t hear/);
    await expect(hearAudio(db, owner(), { audio, mime: 'text/html', terms: [] }, fakeService({}).f, env)).rejects.toThrow(/can’t be read/);
  });

  it('hears with ElevenLabs first when its key is set, and hands over to Deepgram, then the browser, when it fails', async () => {
    const both = { ELEVENLABS_API_KEY: 'el-test-key', DEEPGRAM_API_KEY: 'dg-test-key' } as unknown as NodeJS.ProcessEnv;
    const calls: { url: string; init: RequestInit }[] = [];
    const answer = (eleven: { status: number; body: unknown }) => (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return url.includes('elevenlabs')
        ? new Response(JSON.stringify(eleven.body), { status: eleven.status })
        : new Response(JSON.stringify({ results: { channels: [{ alternatives: [{ transcript: 'from deepgram' }] }] } }), { status: 200 });
    }) as unknown as typeof fetch;

    const r = await hearAudio(db, owner(), { audio, mime: 'audio/webm;codecs=opus', terms: ['Romaine hearts', 'Sysco', 'one two three four five six'] }, answer({ status: 200, body: { text: ' Sysco, 6 cases of romaine hearts. ' } }), both);
    expect(r).toEqual({ text: 'Sysco, 6 cases of romaine hearts.', engine: 'service' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.elevenlabs.io/v1/speech-to-text');
    expect((calls[0]!.init.headers as Record<string, string>)['xi-api-key']).toBe('el-test-key');
    const form = calls[0]!.init.body as FormData;
    expect(form.get('model_id')).toBe('scribe_v2');
    expect(form.getAll('keyterms').slice(0, 2)).toEqual(['Romaine hearts', 'Sysco']);
    expect(form.getAll('keyterms')).not.toContain('one two three four five six');
    expect((form.get('file') as Blob).type).toBe('audio/webm');

    calls.length = 0;
    expect(await hearAudio(db, owner(), { audio, mime: 'audio/webm', terms: [] }, answer({ status: 500, body: {} }), both)).toEqual({ text: 'from deepgram', engine: 'service' });
    expect(calls.map((c) => new URL(c.url).host)).toEqual(['api.elevenlabs.io', 'api.deepgram.com']);

    const onlyEleven = { ELEVENLABS_API_KEY: 'el-test-key' } as unknown as NodeJS.ProcessEnv;
    await expect(hearAudio(db, owner(), { audio, mime: 'audio/webm', terms: [] }, answer({ status: 200, body: { nope: 1 } }), onlyEleven)).rejects.toThrow(/browser’s words/);

    const log = await db.select().from(auditLog).where(eq(auditLog.action, 'input.heard'));
    expect(log.map((l) => (l.detail as { by: string }).by)).toEqual(['elevenlabs', 'deepgram']);
    expect(JSON.stringify(log)).not.toContain('el-test-key');
    expect(JSON.stringify(log)).not.toContain('romaine');
  });

  it('keeps the terms within the service’s limit, names first, never a long number', () => {
    const t = keyterms(['Salmon fillet', 'salmon fillet', 'Item 12345', ...Array.from({ length: 80 }, (_, i) => `Thing ${i}`)]);
    expect(t[0]).toBe('Salmon fillet');
    expect(t.filter((x) => x.toLowerCase() === 'salmon fillet')).toHaveLength(1);
    expect(t).not.toContain('Item 12345');
    expect(t).toHaveLength(50);
  });
});
