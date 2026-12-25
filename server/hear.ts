// Say it, hearing: a recording of what someone said, turned into words by a
// speech-to-text service that is told the room's own names first (its items,
// suppliers, and restaurant words like covers and comps), so "Sysco" and
// "romaine hearts" come back spelled the way the room writes them and numbers
// come back as digits. Two services, each switching on with its own key:
// ElevenLabs Scribe v2 first (ELEVENLABS_API_KEY; fewest word errors on the
// public AA-WER test, 2.2% against Deepgram Nova-3's 5.2%, Aug 2026), then
// Deepgram Nova-3 (DEEPGRAM_API_KEY). One that fails hands over to the next;
// with neither key, or both failing, the browser's own speech-to-text is used,
// as before.
// The recording is passed through and never stored; the audit log keeps a count.
import { z } from 'zod';

import { aiAllowance } from './ai/claude';
import { aiAllowed, noteEgress } from './egress';
import type { Db } from './db/client';
import { auditLog } from './db/schema';
import { InputError } from './org';
import type { Viewer } from './session';

export const hearConfigured = (env: NodeJS.ProcessEnv = process.env) => !!(env.ELEVENLABS_API_KEY || env.DEEPGRAM_API_KEY);
/** ElevenLabs' model for recorded speech. One setting. */
export const ELEVENLABS_STT_MODEL = 'scribe_v2';

/** Words every restaurant says, told to the service with the room's own names. */
export const HEAR_WORDS = ['covers', 'comps', 'voids', 'net sales', 'labor', 'overtime', 'invoice', 'case', 'cases', 'per pound', 'eighty-sixed', 'walk-in', 'waste', 'spoiled'];

/** At most 60 seconds of compressed speech. */
const MAX_AUDIO = 1_400_000;
const body = z.object({
  audio: z.string().min(100).max(Math.ceil((MAX_AUDIO * 4) / 3) + 4),
  mime: z.string().regex(/^audio\/(webm|ogg|mp4|mpeg|wav|x-wav|aac)(;\s*codecs=[\w.,"' -]+)?$/i).max(80),
  terms: z.array(z.string().trim().min(2).max(40)).max(200).default([]),
});

/** The terms to boost: the room's names first, then restaurant words, within the service's limit. */
export function keyterms(terms: string[], max = 50): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of [...terms, ...HEAR_WORDS]) {
    const k = t.toLowerCase();
    if (!t || seen.has(k) || /\d{3,}/.test(t)) continue;
    seen.add(k); out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

export type Heard = { text: string; engine: 'service' };

export async function hearAudio(db: Db, v: Pick<Viewer, 'orgId' | 'userId'>, raw: unknown, fetchImpl: typeof fetch = fetch, env: NodeJS.ProcessEnv = process.env): Promise<Heard> {
  if (!hearConfigured(env)) throw new InputError('Hearing on the server is off. Your browser listens instead.');
  const p = body.safeParse(raw);
  if (!p.success) throw new InputError('That recording can’t be read. Try again, or type it.');
  const audio = Buffer.from(p.data.audio, 'base64');
  if (audio.length > MAX_AUDIO) throw new InputError('That was too long. Say it in parts of a minute or less.');
  if (!(await aiAllowance(db, v.orgId, 'hear'))) throw new InputError('Today’s listening allowance is used up. Your browser listens instead.');
  if (!(await aiAllowed(db, v.orgId))) throw new InputError('An owner has turned AI off for this group. Your browser listens instead.');
  const terms = keyterms(p.data.terms);
  const mime = p.data.mime.split(';')[0]!;
  let text: string | null = null;
  let by: 'elevenlabs' | 'deepgram' | null = null;
  // Each service in turn, the most accurate first; a failure moves on to the next.
  if (env.ELEVENLABS_API_KEY) {
    text = await elevenLabs(audio, mime, terms, env.ELEVENLABS_API_KEY, fetchImpl);
    await noteEgress({ db, orgId: v.orgId }, 'elevenlabs', 'hear', audio, text != null);
    if (text != null) by = 'elevenlabs';
  }
  if (text == null && env.DEEPGRAM_API_KEY) {
    text = await deepgram(audio, mime, terms, env.DEEPGRAM_API_KEY, fetchImpl);
    await noteEgress({ db, orgId: v.orgId }, 'deepgram', 'hear', audio, text != null);
    if (text != null) by = 'deepgram';
  }
  if (text == null) throw new InputError('Couldn’t hear that clearly. Your browser’s words are used instead.');
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'input.heard', detail: { engine: 'ai', by, bytes: audio.length, words: text ? text.split(/\s+/).length : 0 } });
  return { text, engine: 'service' };
}

/** ElevenLabs speech to text: the room's terms as keyterms, the words back as text. Null when it fails. */
async function elevenLabs(audio: Buffer, mime: string, terms: string[], key: string, fetchImpl: typeof fetch): Promise<string | null> {
  try {
    const form = new FormData();
    form.append('model_id', ELEVENLABS_STT_MODEL);
    form.append('language_code', 'en');
    form.append('tag_audio_events', 'false');
    form.append('timestamps_granularity', 'none');
    // Its limits: 50 characters and 5 words a term.
    for (const t of terms) if (t.length <= 50 && t.split(/\s+/).length <= 5) form.append('keyterms', t);
    form.append('file', new Blob([new Uint8Array(audio)], { type: mime }), `said.${mime.split('/')[1] ?? 'webm'}`);
    const res = await fetchImpl('https://api.elevenlabs.io/v1/speech-to-text', { method: 'POST', headers: { 'xi-api-key': key }, body: form, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return null;
    const j = (await res.json()) as { text?: unknown };
    return typeof j.text === 'string' ? j.text.trim().slice(0, 4000) : null;
  } catch {
    return null;
  }
}

/** Deepgram Nova-3: the room's terms as keyterms. Null when it fails. */
async function deepgram(audio: Buffer, mime: string, terms: string[], key: string, fetchImpl: typeof fetch): Promise<string | null> {
  const q = new URLSearchParams({ model: 'nova-3', smart_format: 'true', numerals: 'true', punctuate: 'true', language: 'en-US' });
  terms.forEach((t) => q.append('keyterm', t));
  try {
    const res = await fetchImpl(`https://api.deepgram.com/v1/listen?${q}`, {
      method: 'POST',
      headers: { Authorization: `Token ${key}`, 'Content-Type': mime },
      body: new Uint8Array(audio),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { results?: { channels?: { alternatives?: { transcript?: string }[] }[] } };
    return String(j.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? '').trim().slice(0, 4000);
  } catch {
    return null;
  }
}
