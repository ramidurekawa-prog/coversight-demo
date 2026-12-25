// Say it: what someone said (or typed the way they talk) read into rows for
// review. The built-in reader (lib/data/speak.js) always runs; with
// ANTHROPIC_API_KEY, Claude reads it too, through the shared AI engine, and
// its rows are held to what was said: a figure that isn't one the person
// said, or the built-in reader's arithmetic on one, is dropped and marked.
// Nothing is saved here: the rows go to the Data page's review, which checks
// them like any upload. The words are not stored; the audit log keeps counts.
import { z } from 'zod';

import { SCHEMAS } from '../lib/data/ingest.js';
import { numbersIn, readSpoken, scan, SPOKEN_KINDS } from '../lib/data/speak.js';
import { aiAllowance, aiConfigured, askClaude } from './ai/claude';
import type { Db } from './db/client';
import { auditLog } from './db/schema';
import { InputError } from './org';
import type { Viewer } from './session';

export const speakConfigured = () => aiConfigured('speak');

const names = z.array(z.string().max(80)).max(400).default([]);
const body = z.object({
  text: z.string().trim().min(1).max(4000),
  kind: z.enum(SPOKEN_KINDS as [string, ...string[]]).nullable().optional(),
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  known: z.object({ items: names, invoiceItems: names, vendors: names, units: z.record(z.string().max(80), z.string().max(20)).optional() }).partial().default({}),
});

type Row = Record<string, string>;
type Doubt = { row: number; k: string; why: string; pack?: unknown };
export type Spoken = { kind: string | null; rows: Row[]; unsure: Doubt[]; unused: string[]; heard: string; engine: 'ai' | 'rules' };

const DESCRIBE: Record<string, string> = {
  days: 'one line per day of the restaurant\'s totals: net sales, guests (covers), labor cost and hours',
  invoices: 'supplier invoice lines: item, supplier, unit, price per unit and quantity',
  counts: 'an inventory count: item, how many are on hand, unit',
  waste: 'a waste log: item, quantity, reason, date',
};

const columnsFor = (kind: string) => (SCHEMAS as Record<string, { columns: { k: string; label: string; type: string; unit?: string; options?: string[]; required: boolean }[] }>)[kind].columns;

function prompt(text: string, kind: string | null, today: string, known: z.infer<typeof body>['known']) {
  const kinds = (kind ? [kind] : SPOKEN_KINDS).map((k) => `- "${k}": ${DESCRIBE[k]}. Columns: ${columnsFor(k).map((c) => `${c.k} (${c.label}${c.unit ? `, ${c.unit}` : ''}${c.required ? ', required' : ''}${c.options ? `; one of ${c.options.join(' / ')}` : ''})`).join(', ')}`).join('\n');
  const list = (label: string, xs?: string[]) => (xs?.length ? `${label}: ${xs.slice(0, 200).join('; ')}\n` : '');
  return `A restaurant manager said this out loud (a speech-to-text transcript, so expect filler words, self-corrections and numbers in words):

"""${text}"""

Today is ${today} on the restaurant's clock.
${kind ? `It is ${DESCRIBE[kind]}. Use kind "${kind}".` : 'First decide which kind it is:'}
${kinds}

${list('Items already on their list (use the exact name when it is clearly the same thing)', [...(known.items || []), ...(known.invoiceItems || [])])}${list('Suppliers already on their list', known.vendors)}
Rules:
- Only figures they said. Never estimate, compute or fill in a figure that wasn't said; leave the cell empty instead.
- When they corrected themselves ("2,100, no wait 2,150"), use the corrected figure and list it in unsure.
- Numbers as plain digits with no $ or commas (12400, 32.5). Dates as YYYY-MM-DD; "yesterday", "last night" and weekday names are relative to today.
- List in unsure every cell you are not sure of, with a short plain reason a busy manager understands: said with "about", corrected mid-sentence, a name matched to their list, a day that wasn't said.
- Rows are numbered from 1 in unsure.`;
}

const shape = (kind: string | null) => ({
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'columns', 'rows', 'unsure'],
  properties: {
    kind: { type: 'string', enum: kind ? [kind] : [...SPOKEN_KINDS] },
    columns: { type: 'array', items: { type: 'string' } },
    rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
    unsure: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['row', 'column', 'why'], properties: { row: { type: 'integer' }, column: { type: 'string' }, why: { type: 'string' } } } },
  },
});

/**
 * Hold AI rows to what was said. A number cell keeps its value only when the
 * person said that number, or the built-in reader worked it out from what
 * they said (a unit price from a total, overtime hours as minutes). A date
 * must be one they said, or today. Anything else is emptied and marked.
 */
export function holdToWords(kind: string, rows: Row[], unsure: Doubt[], text: string, today: string, rules: Spoken): { rows: Row[]; unsure: Doubt[] } {
  const said = new Set((numbersIn(text, today) as number[]).map((n) => Math.round(n * 100)));
  const ruleVals = new Set(rules.kind === kind ? rules.rows.flatMap((r) => Object.values(r)) : []);
  const dates = new Set<string>([today, ...(scan(text, today) as { t: string; date?: string }[]).filter((x) => x.t === 'day').map((x) => String(x.date))]);
  const cols = columnsFor(kind);
  const out: Doubt[] = [...unsure];
  const held = rows.map((r, i) => {
    const row: Row = { ...r };
    for (const c of cols) {
      const v = String(row[c.k] ?? '').trim();
      if (!v) continue;
      if (c.type === 'money' || c.type === 'number') {
        const n = Number(v.replace(/[$,\s]/g, ''));
        if (!Number.isFinite(n) || !(said.has(Math.round(n * 100)) || ruleVals.has(v) || ruleVals.has(String(n)))) {
          row[c.k] = '';
          out.push({ row: i + 1, k: c.k, why: `I couldn’t match ${v} to a figure you said, so it’s left empty. Fill it in if you know it.` });
        }
      } else if (c.k === 'date' && !(dates.has(v))) {
        row[c.k] = today;
        out.push({ row: i + 1, k: c.k, why: 'You didn’t say the day, so this is today.' });
      } else if (c.type === 'enum' && c.options && !c.options.includes(v)) {
        row[c.k] = '';
        out.push({ row: i + 1, k: c.k, why: 'Pick one from the list.' });
      }
    }
    return row;
  });
  // One reason per cell: the first said.
  const seen = new Set<string>();
  return { rows: held, unsure: out.filter((u) => { const key = `${u.row}:${u.k}`; if (seen.has(key) || !held[u.row - 1] || !(u.k in held[u.row - 1])) return false; seen.add(key); return true; }) };
}

export async function readSpeech(db: Db, v: Pick<Viewer, 'orgId' | 'userId'>, raw: unknown, fetchImpl?: typeof fetch): Promise<Spoken> {
  const p = body.safeParse(raw);
  if (!p.success) throw new InputError(p.error.issues[0]?.path.join('.') === 'text' ? 'Say or type something first (up to 4,000 characters).' : `Can’t read that: ${p.error.issues[0]?.message}`);
  const { text, today, known } = p.data;
  const kind = p.data.kind ?? null;
  const rules: Spoken = { ...readSpoken(text, { kind, today, known }), engine: 'rules' };
  let result = rules;
  // Pack math ("12 cases of 30") is the reader's own sum, asked back before saving: the AI only re-reads lines without it.
  const packed = rules.unsure.some((u) => u.pack);
  const hold = !packed && aiConfigured('speak') ? await aiAllowance(db, v.orgId, 'speak', v.userId) : null;
  if (hold) {
    const r = await askClaude<{ kind?: string; columns?: unknown; rows?: unknown; unsure?: unknown }>({
      system: 'You turn what a restaurant manager said into rows for them to check before anything is saved. You write down only what they said and never fill a gap with a guess, because these rows become the figures the restaurant is run on.',
      job: 'speak',
      schema: shape(kind),
      maxTokens: 6000,
      timeoutMs: 30_000,
      messages: [{ role: 'user', content: prompt(text, kind, today, known) }],
    }, fetchImpl);
    const k = r.ok && (SPOKEN_KINDS as string[]).includes(String(r.data.kind)) ? String(r.data.kind) : null;
    if (r.ok && k && Array.isArray(r.data.rows)) {
      const cols = columnsFor(k).map((c) => c.k);
      const given = Array.isArray(r.data.columns) ? r.data.columns.map(String) : [];
      const rows = r.data.rows.filter((row): row is unknown[] => Array.isArray(row)).slice(0, 200)
        .map((row) => Object.fromEntries(cols.map((c) => { const i = given.indexOf(c); const cell = i < 0 ? '' : row[i]; return [c, cell == null ? '' : String(cell).slice(0, 120)]; })))
        .filter((row) => Object.values(row).some((x) => x !== ''));
      const doubts: Doubt[] = (Array.isArray(r.data.unsure) ? r.data.unsure : [])
        .map((u) => u as { row?: unknown; column?: unknown; why?: unknown })
        .filter((u) => Number.isInteger(u.row) && cols.includes(String(u.column)))
        .map((u) => ({ row: Number(u.row), k: String(u.column), why: String(u.why ?? '').slice(0, 200) || 'Check this one.' }));
      if (rows.length) {
        const held = holdToWords(k, rows, doubts, text, today, rules);
        result = { kind: k, rows: held.rows, unsure: held.unsure, unused: rules.kind === k ? rules.unused : [], heard: rules.heard, engine: 'ai' };
      }
    }
  }
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'input.spoken', detail: { engine: result.engine, kind: result.kind, rows: result.rows.length } });
  await hold?.done();
  return result;
}
