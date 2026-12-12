// Say it, hearing: a recording of what someone said, turned into words by a
// speech-to-text service that is told the room's own names first (its items,
// suppliers, and restaurant words like covers and comps), so "Sysco" and
// "romaine hearts" come back spelled the way the room writes them and numbers
// come back as digits. Switches on with DEEPGRAM_API_KEY. Without it, or when
// the service fails, the browser's own speech-to-text is used, as before.
// The recording is passed through and never stored; the audit log keeps a count.
import { z } from 'zod';

import { aiAllowance } from './ai/claude';
import type { Db } from './db/client';
import { auditLog } from './db/schema';
import { InputError } from './org';
import type { Viewer } from './session';

export const hearConfigured = (env: NodeJS.ProcessEnv = process.env) => !!env.DEEPGRAM_API_KEY;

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
  const q = new URLSearchParams({ model: 'nova-3', smart_format: 'true', numerals: 'true', punctuate: 'true', language: 'en-US' });
  keyterms(p.data.terms).forEach((t) => q.append('keyterm', t));
  let text = '';
  try {
    const res = await fetchImpl(`https://api.deepgram.com/v1/listen?${q}`, {
      method: 'POST',
      headers: { Authorization: `Token ${env.DEEPGRAM_API_KEY}`, 'Content-Type': p.data.mime.split(';')[0] },
      body: audio,
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`hear ${res.status}`);
    const j = (await res.json()) as { results?: { channels?: { alternatives?: { transcript?: string }[] }[] } };
    text = String(j.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? '').trim().slice(0, 4000);
  } catch {
    throw new InputError('Couldn’t hear that clearly. Your browser’s words are used instead.');
  }
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'input.heard', detail: { engine: 'ai', bytes: audio.length, words: text ? text.split(/\s+/).length : 0 } });
  return { text, engine: 'service' };
}
