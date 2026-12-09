/**
 * Say it, asking back. After what someone said is read into rows
 * (lib/data/speak.js, or the server's AI held to the same figures), this
 * turns what is missing or unclear into a few short questions, each with
 * answers to tap, and reads the answer (tapped, typed or said) back into the
 * rows. Like a good bookkeeper on the phone: "Was 2,100 labor dollars or
 * hours?", "Which salmon, the fillet or the side?", "What were net sales?".
 *
 * Its rules, the same as the reader's:
 * - A figure only ever comes from the person's own words: an answer that
 *   holds no number leaves the figure empty and asks again.
 * - Every question can be skipped: its mark stays for the review table.
 * - Pure: no server, no AI. Nothing is saved from here.
 */

import { nameChoices, scan, WASTE_WORDS } from './speak.js';

const MAX = 5;
const fig = (v) => String(Math.round(v * 100) / 100);
const show = (v) => { const n = Number(v); return Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(v); };
const dayOf = (s) => new Date(`${s}T12:00:00Z`);
const addDays = (s, n) => { const d = new Date(dayOf(s).getTime() + n * 864e5); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`; };
const WD = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Yesterday", "Monday, Dec 7": a day the way someone would say it. */
export function dayWords(date, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return String(date || '');
  if (date === today) return 'today';
  if (date === addDays(today, -1)) return 'yesterday';
  const d = dayOf(date);
  return `${WD[d.getUTCDay()]}, ${MON[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/* The day columns a stray number could be, said plainly. */
const DAY_FIELDS = [['sales', 'Net sales'], ['covers', 'Guests'], ['labor_cost', 'Labor dollars'], ['labor_hours', 'Labor hours'], ['food_cost', 'Food cost'], ['voids_comps', 'Comps and voids'], ['overtime_minutes', 'Overtime minutes'], ['turn_minutes', 'Turn time']];
const FIELD_WORD = Object.fromEntries([...DAY_FIELDS.map(([k, l]) => [k, l.toLowerCase()]), ['qty', 'how many'], ['close', 'on hand'], ['unit_price', 'price']]);
const REASONS = [['spoiled', 'Spoiled'], ['dropped', 'Dropped'], ['overcooked', 'Cooked wrong'], ['returned', 'Sent back'], ['expired', 'Expired'], ['trim', 'Trim']];
const UNIT_PICKS = [['lb', 'Pound'], ['case', 'Case'], ['each', 'Each']];

/**
 * @typedef {{ id: string, label: string }} Answer
 * @typedef {{ id: string, type: string, text: string, rows: number[], k: string, answers: Answer[], free: null|'number'|'day'|'text', hint?: string, value?: string }} Question
 * @typedef {{ kind: string|null, rows: Record<string,string>[], unsure: { row: number, k: string, why: string, was?: string, about?: boolean, said?: string }[], unused: string[], heard?: string }} Read
 */

/**
 * What to ask about a reading, most needed first, at most five.
 * @param {Read} r
 * @param {{ today: string, known?: { items?: string[], invoiceItems?: string[], vendors?: string[] } }} o
 * @returns {Question[]}
 */
export function questionsFor(r, { today, known = {} }) {
  if (!r?.kind || !r.rows?.length) return [];
  const qs = [];
  const doubt = (row, k) => r.unsure.find((u) => u.row === row && u.k === k);
  const many = r.rows.length > 1;
  const nameOf = (row) => r.rows[row - 1]?.item || 'that';
  const lineOf = (row) => (many ? ` (line ${row})` : '');

  if (r.kind === 'days') {
    r.rows.forEach((row, i) => {
      const n = i + 1, on = dayWords(row.date, today);
      if (!row.sales && row.closed !== 'yes') {
        qs.push({ id: `sales-${n}`, type: 'number', rows: [n], k: 'sales', text: `What were net sales ${on === 'today' || on === 'yesterday' ? on : `on ${on}`}?`, hint: 'After discounts, before tax and tips.', answers: [{ id: 'closed', label: 'We were closed' }], free: 'number' });
      }
      const lab = ['labor_cost', 'labor_hours'].map((k) => doubt(n, k)).find((u) => u && /labor (dollars|hours)/i.test(u.why));
      if (lab && row[lab.k] && !row[lab.k === 'labor_cost' ? 'labor_hours' : 'labor_cost']) {
        qs.push({ id: `labor-${n}`, type: 'labor', rows: [n], k: lab.k, value: row[lab.k], text: `Was ${show(row[lab.k])} for labor dollars or hours?`, answers: [{ id: 'labor_cost', label: 'Dollars' }, { id: 'labor_hours', label: 'Hours' }], free: null });
      }
      r.unsure.filter((u) => u.row === n && u.was != null && row[u.k]).forEach((u) => {
        qs.push({ id: `fix-${n}-${u.k}`, type: 'pick', rows: [n], k: u.k, text: `For ${FIELD_WORD[u.k] || u.k}, you said ${show(u.was)} and then ${show(row[u.k])}. Which is right?`, answers: [{ id: u.was, label: show(u.was) }, { id: row[u.k], label: show(row[u.k]) }], free: 'number' });
      });
    });
  } else {
    const list = r.kind === 'invoices' ? known.invoiceItems || [] : known.items || [];
    r.rows.forEach((row, i) => {
      const n = i + 1;
      const it = doubt(n, 'item');
      const choices = it?.said ? nameChoices(it.said, list) : [];
      if (choices.length > 1) qs.push({ id: `item-${n}`, type: 'pick', rows: [n], k: 'item', text: `Which ${it.said.toLowerCase()} did you mean?`, answers: choices.slice(0, 4).map((c) => ({ id: c, label: c })), free: 'text' });
      const qk = r.kind === 'counts' ? 'close' : 'qty';
      if (!row[qk]) qs.push({ id: `${qk}-${n}`, type: 'number', rows: [n], k: qk, text: r.kind === 'counts' ? `How much ${nameOf(n).toLowerCase()} is on hand?` : r.kind === 'waste' ? `How much ${nameOf(n).toLowerCase()} was thrown out?` : `How many ${nameOf(n).toLowerCase()} on the invoice?`, answers: [], free: 'number', hint: row.unit ? `In ${row.unit}.` : undefined });
      if (r.kind === 'invoices' && !row.unit_price) qs.push({ id: `price-${n}`, type: 'number', rows: [n], k: 'unit_price', text: `What did ${nameOf(n).toLowerCase()} cost per ${row.unit || 'unit'}?`, hint: 'The price on the invoice.', answers: [], free: 'number' });
      if (r.kind === 'invoices' && !row.unit) qs.push({ id: `unit-${n}`, type: 'pick', rows: [n], k: 'unit', text: `How is ${nameOf(n).toLowerCase()} sold?`, answers: UNIT_PICKS.map(([id, label]) => ({ id, label })), free: 'text' });
      if (r.kind === 'waste' && !row.reason) qs.push({ id: `reason-${n}`, type: 'pick', rows: [n], k: 'reason', text: `Why did the ${nameOf(n).toLowerCase()} get thrown out?`, answers: REASONS.map(([id, label]) => ({ id, label })), free: null });
    });
  }

  // A day that wasn't said: one question for every line it covers.
  const undated = r.rows.map((_, i) => i + 1).filter((n) => /didn’t say the day/.test(doubt(n, 'date')?.why || ''));
  if (undated.length) {
    qs.push({ id: 'date', type: 'day', rows: undated, k: 'date', text: r.kind === 'waste' ? 'Which day was this thrown out?' : 'Which day was this?', answers: [0, -1, -2].map((b) => { const d = addDays(today, b); const w = dayWords(d, today); return { id: d, label: w[0].toUpperCase() + w.slice(1) }; }), free: 'day' });
  }

  // Numbers heard and placed nowhere: what were they?
  (r.unused || []).slice(0, 2).forEach((raw, j) => {
    const answers = [];
    if (r.kind === 'days') {
      const n = r.rows.length;
      DAY_FIELDS.filter(([k]) => !r.rows[n - 1][k]).slice(0, 4).forEach(([k, label]) => answers.push({ id: `${n}:${k}`, label }));
    } else {
      r.rows.forEach((row, i) => {
        if (r.kind === 'invoices' && !row.unit_price) answers.push({ id: `${i + 1}:unit_price`, label: `Price of ${row.item}` });
        const qk = r.kind === 'counts' ? 'close' : 'qty';
        if (!row[qk]) answers.push({ id: `${i + 1}:${qk}`, label: `How many ${row.item}` });
      });
    }
    if (!answers.length) return;
    qs.push({ id: `unused-${raw}-${j}`, type: 'unused', rows: [], k: '', value: raw, text: `You said ${show(raw)}. What was it?`, answers: [...answers.slice(0, 4), { id: 'drop', label: 'Leave it out' }], free: null });
  });

  // "About": the exact figure, if they have it.
  r.unsure.filter((u) => u.about && r.rows[u.row - 1]?.[u.k]).forEach((u) => {
    const v = r.rows[u.row - 1][u.k];
    const what = r.kind === 'days' ? FIELD_WORD[u.k] || u.k : `${nameOf(u.row).toLowerCase()} ${FIELD_WORD[u.k] || u.k}`;
    qs.push({ id: `about-${u.row}-${u.k}`, type: 'number', rows: [u.row], k: u.k, text: `You said about ${show(v)} for ${what}${lineOf(u.row)}. Is that the figure?`, answers: [{ id: 'keep', label: `Yes, ${show(v)}` }], free: 'number', hint: 'Or say the exact one.' });
  });

  // The ones that stop a save first, then meaning, then exactness.
  const order = { number: 0, labor: 1, pick: 2, unused: 3, day: 4 };
  const rank = (q) => (q.id.startsWith('about-') ? 9 : order[q.type] ?? 5);
  return qs.map((q, i) => ({ q, i })).sort((a, b) => rank(a.q) - rank(b.q) || a.i - b.i).slice(0, MAX).map((x) => x.q);
}

const words = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);

/** Which offered answer a typed or spoken reply names, if any. */
function namedAnswer(q, text) {
  const said = words(text);
  if (!said.length) return null;
  const hit = (a) => { const w = words(a.label); return w.length && w.every((x) => said.includes(x)); };
  const exact = q.answers.filter(hit);
  if (exact.length === 1) return exact[0];
  // One word from the label is enough when no other answer has it ("dollars", "fillet").
  const some = q.answers.filter((a) => words(a.label).some((x) => x.length > 2 && said.includes(x) && !q.answers.some((b) => b !== a && words(b.label).includes(x))));
  if (some.length === 1) return some[0];
  if (q.type === 'labor') return said.some((x) => ['dollar', 'dollars', 'bucks', 'money', 'cost'].includes(x)) ? q.answers[0] : said.some((x) => ['hour', 'hours', 'hrs'].includes(x)) ? q.answers[1] : null;
  // A waste reason said in other words: "it went bad", "burnt".
  if (q.k === 'reason') { const r = q.answers.find((a) => (WASTE_WORDS[a.id] || []).some((w) => said.includes(w))); if (r) return r; }
  if (said.some((x) => ['yes', 'yeah', 'yep', 'right', 'correct', 'exactly'].includes(x)) && q.answers.length === 1) return q.answers[0];
  return null;
}

/**
 * Put an answer into the rows. `ans` is a tapped answer ({ id }) or words
 * typed or said ({ text }). Returns the new reading, or `{ again }` with what
 * to say when the answer didn't hold what the question needs.
 * @param {Read} r
 * @param {Question} q
 * @param {{ id?: string, text?: string }} ans
 * @param {{ today: string }} o
 * @returns {{ read: Read, again?: undefined } | { read?: undefined, again: string }}
 */
export function applyAnswer(r, q, ans, { today }) {
  let id = ans.id;
  const text = ans.text != null ? String(ans.text) : null;
  if (id == null && text != null) id = namedAnswer(q, text)?.id;
  const rows = r.rows.map((x) => ({ ...x }));
  let unsure = r.unsure.slice();
  let unused = (r.unused || []).slice();
  const clear = (n, k) => { unsure = unsure.filter((u) => !(u.row === n && u.k === k)); };
  const numIn = () => (text == null ? null : scan(text, today).find((x) => x.t === 'num' && !x.pct));

  if (q.type === 'number') {
    const n = q.rows[0];
    if (id === 'closed') { rows[n - 1].closed = 'yes'; clear(n, 'sales'); }
    else if (id === 'keep') clear(n, q.k);
    else {
      const x = numIn();
      if (!x) return { again: 'I didn’t catch a number. Say just the figure, like 1,240.' };
      rows[n - 1][q.k] = q.k === 'covers' ? String(Math.round(x.value)) : fig(x.value);
      clear(n, q.k);
      if (x.about) unsure.push({ row: n, k: q.k, why: 'You said “about”. Put the exact figure in if you have it.' });
    }
  } else if (q.type === 'labor') {
    if (!id) return { again: 'Dollars or hours?' };
    const n = q.rows[0];
    const from = q.k, to = id;
    const v = rows[n - 1][from];
    clear(n, from);
    if (from !== to) { rows[n - 1][to] = v; rows[n - 1][from] = ''; }
  } else if (q.type === 'pick') {
    const n = q.rows[0];
    let v = id;
    if (v == null && text != null) {
      if (q.free === 'number') { const x = numIn(); v = x ? fig(x.value) : null; }
      else if (q.free === 'text') v = text.trim().replace(/[.!?]+$/, '').replace(/^\w/, (c) => c.toUpperCase()).slice(0, 60) || null;
    }
    if (v == null) return { again: q.answers.length ? `Pick one: ${q.answers.map((a) => a.label).join(', ')}.` : 'Say it again?' };
    rows[n - 1][q.k] = v;
    clear(n, q.k);
  } else if (q.type === 'day') {
    let d = /^\d{4}-\d{2}-\d{2}$/.test(String(id || '')) ? id : null;
    if (!d && text != null) d = scan(text, today).find((x) => x.t === 'day')?.date || null;
    if (!d) return { again: 'Which day? Say “yesterday”, “Monday” or a date like December 7.' };
    q.rows.forEach((n) => { rows[n - 1].date = d; clear(n, 'date'); });
  } else if (q.type === 'unused') {
    if (!id) return { again: `Pick one: ${q.answers.map((a) => a.label).join(', ')}.` };
    unused = unused.filter((u, i) => i !== unused.indexOf(q.value));
    if (id !== 'drop') {
      const [n, k] = String(id).split(':');
      const v = Number(String(q.value).replace(/[^0-9.]/g, ''));
      if (Number.isFinite(v)) {
        rows[Number(n) - 1][k] = k === 'covers' ? String(Math.round(v)) : fig(v);
        clear(Number(n), k);
      }
    }
  }
  return { read: { ...r, rows, unsure, unused } };
}

/** What a question sounds like read aloud: the question and its choices. */
export const questionWords = (q) => `${q.text}${q.answers.length > 1 && q.answers.length <= 4 ? ` ${q.answers.map((a) => a.label).join(', or ')}?` : ''}`;
