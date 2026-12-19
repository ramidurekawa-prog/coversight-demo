/**
 * Say it, asking back. After what someone said is read into rows
 * (lib/data/speak.js, or the server's AI held to the same figures), this
 * turns what is missing or unclear into a few short questions, each with
 * answers to tap, and reads the answer (tapped, typed or said) back into the
 * rows. Like a good bookkeeper on the phone: "Was 2,100 labor dollars or
 * hours?", "Which salmon, the fillet or the side?", "What were net sales?".
 *
 * Sharp, not chatty: it asks only what stops a save or what it truly can't
 * tell, and checks each figure against the room's own usual (a day's sales,
 * the last price paid for an item). A figure far off its usual is asked
 * about, with the likely slip offered ("124,000 is far above a usual day
 * here. Did you mean 12,400?"); one that sits right on it is taken without a
 * question ("labor 2,100" is dollars when a usual day's labor is $2,000).
 *
 * Its rules, the same as the reader's:
 * - A figure only ever comes from the person's own words: an answer that
 *   holds no number leaves the figure empty and asks again.
 * - Every question can be skipped: its mark stays for the review table.
 * - Pure: no server, no AI. Nothing is saved from here.
 */

import { nameChoices, scan, unitWords, WASTE_WORDS } from './speak.js';

const MAX = 3;
/* Off by this many times its usual is a slip worth asking about; within LIKE of it is taken as meant. */
const FAR = 3;
const LIKE = [0.4, 2.5];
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
 * @typedef {{ sales?: number|null, covers?: number|null, labor_cost?: number|null, labor_hours?: number|null }} Usual
 *   a usual day in this room, from its own records
 * @typedef {Record<string, { price: number, unit?: string }>} LastPrices  item name (lower case) to the last price paid
 */

const near = (v, u) => u > 0 && v / u >= LIKE[0] && v / u <= LIKE[1];
const far = (v, u) => u > 0 && v > 0 && (v / u >= FAR || v / u <= 1 / FAR);
/** The likely slip: the same digits with the point moved, landing near the usual. */
function slip(v, u) {
  const tries = [v / 10, v * 10, v / 100, v * 100, v / 1000, v * 1000].filter((c) => near(c, u));
  return tries.sort((a, b) => Math.abs(Math.log(a / u)) - Math.abs(Math.log(b / u)))[0] ?? null;
}

/**
 * Settle what the room's own usual settles, before asking anything: a labor
 * figure said with no "dollars" or "hours" goes where it sits near the usual.
 * @param {Read} r
 * @param {{ usual?: Usual }} o
 * @returns {Read}
 */
export function sharpen(r, { usual = {} } = {}) {
  if (r?.kind !== 'days') return r;
  const rows = r.rows.map((x) => ({ ...x }));
  let unsure = r.unsure.slice();
  rows.forEach((row, i) => {
    const n = i + 1;
    const u = unsure.find((x) => x.row === n && (x.k === 'labor_cost' || x.k === 'labor_hours') && /labor (dollars|hours)/i.test(x.why));
    if (!u || !row[u.k]) return;
    const v = Number(row[u.k]);
    const other = u.k === 'labor_cost' ? 'labor_hours' : 'labor_cost';
    if (row[other]) return;
    const to = near(v, usual.labor_cost ?? 0) && !near(v, usual.labor_hours ?? 0) ? 'labor_cost' : near(v, usual.labor_hours ?? 0) && !near(v, usual.labor_cost ?? 0) ? 'labor_hours' : null;
    if (!to) return;
    unsure = unsure.filter((x) => x !== u);
    if (to !== u.k) { row[to] = row[u.k]; row[u.k] = ''; }
  });
  return { ...r, rows, unsure };
}

/**
 * What to ask about a reading, most needed first, at most three.
 * @param {Read} r
 * @param {{ today: string, known?: { items?: string[], invoiceItems?: string[], vendors?: string[] }, usual?: Usual, lastPrices?: LastPrices }} o
 * @returns {Question[]}
 */
export function questionsFor(r, { today, known = {}, usual = {}, lastPrices = {} }) {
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
      // A figure far off this room's usual day: the likely slip, offered to tap.
      for (const [k, label] of [['sales', 'Net sales'], ['covers', 'Guests'], ['labor_cost', 'Labor']]) {
        const v = Number(row[k]), u = Number(usual[k] || 0);
        if (!row[k] || !far(v, u)) continue;
        const alt = slip(v, u);
        const was = String(Math.round(u));
        qs.push({ id: `check-${n}-${k}`, type: 'check', rows: [n], k, value: row[k],
          text: `${label} of ${show(v)} is far ${v > u ? 'above' : 'below'} a usual day here (about ${show(was)}). ${alt ? `Did you mean ${show(alt)}?` : 'Is that right?'}`,
          answers: [...(alt ? [{ id: k === 'covers' ? String(Math.round(alt)) : fig(alt), label: show(alt) }] : []), { id: 'keep', label: `${show(v)} is right` }], free: 'number' });
      }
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
      // Pack math: the sum said back before it is saved ("12 cases of 30 is 360 cans"), or the pack size asked for.
      const pk = doubt(n, qk)?.pack;
      if (pk && row[qk]) {
        const name = nameOf(n);
        const outer = `${show(pk.n)} ${unitWords(pk.outerUnit, pk.n)}`;
        if (pk.size != null) {
          // Singles with no unit of their own ("each") read as the item: "360 Coke".
          const u = row.unit || pk.inner;
          const got = u === 'each' ? `${show(row[qk])} ${name}` : `${show(row[qk])} ${unitWords(u, Number(row[qk]))}`;
          const sum = `${outer} of ${show(pk.size)}${pk.loose ? ` and ${show(pk.loose)} loose` : ''}`;
          qs.push({ id: `pack-${n}`, type: 'pack', rows: [n], k: qk, pack: pk,
            text: `${sum} is ${u === 'each' ? got : `${got} of ${name}`}. Count ${pk.kept ? 'it as ' : ''}${got}?`,
            answers: [{ id: 'total', label: got }, ...(pk.kept ? [] : [{ id: 'outer', label: `Just ${outer}` }])], free: 'number', hint: u === 'each' ? 'Or say the right number.' : `Or say the right number of ${unitWords(u, 2)}.` });
        } else {
          qs.push({ id: `pack-${n}`, type: 'pack', rows: [n], k: qk, pack: pk,
            text: `How many ${unitWords(pk.inner, 2)} come in a ${pk.outerUnit} of ${name}?`,
            answers: [...(pk.loose ? [] : [{ id: 'outer', label: `Keep ${outer}` }])], free: 'number', hint: 'Say the number on the case, like 24.' });
        }
      }
      if (r.kind === 'invoices' && !row.unit_price) qs.push({ id: `price-${n}`, type: 'number', rows: [n], k: 'unit_price', text: `What did ${nameOf(n).toLowerCase()} cost per ${row.unit || 'unit'}?`, hint: 'The price on the invoice.', answers: [], free: 'number' });
      const last = r.kind === 'invoices' ? lastPrices[String(row.item || '').toLowerCase()] : null;
      if (last && row.unit_price && (!last.unit || !row.unit || last.unit === row.unit) && far(Number(row.unit_price), last.price)) {
        const v = Number(row.unit_price), alt = slip(v, last.price);
        qs.push({ id: `check-${n}-unit_price`, type: 'check', rows: [n], k: 'unit_price', value: row.unit_price,
          text: `${row.item} was ${show(fig(last.price))}${last.unit ? ` a ${last.unit}` : ''} last time. You said ${show(v)}. ${alt ? `Did you mean ${show(alt)}?` : 'Is that right?'}`,
          answers: [...(alt ? [{ id: fig(alt), label: show(alt) }] : []), { id: 'keep', label: `${show(v)} is right` }], free: 'number' });
      }
      if (r.kind === 'invoices' && !row.unit) qs.push({ id: `unit-${n}`, type: 'pick', rows: [n], k: 'unit', text: `How is ${nameOf(n).toLowerCase()} sold?`, answers: UNIT_PICKS.map(([id, label]) => ({ id, label })), free: 'text' });
      if (r.kind === 'waste' && !row.reason) qs.push({ id: `reason-${n}`, type: 'pick', rows: [n], k: 'reason', text: `Why did the ${nameOf(n).toLowerCase()} get thrown out?`, answers: REASONS.map(([id, label]) => ({ id, label })), free: null });
    });
  }

  // A day that wasn't said: one question for every line it covers.
  const undated = r.kind !== 'days' ? [] : r.rows.map((_, i) => i + 1).filter((n) => /didn’t say the day/.test(doubt(n, 'date')?.why || ''));
  if (undated.length) {
    qs.push({ id: 'date', type: 'day', rows: undated, k: 'date', text: r.kind === 'waste' ? 'Which day was this thrown out?' : 'Which day was this?', answers: [0, -1, -2].map((b) => { const d = addDays(today, b); const w = dayWords(d, today); return { id: d, label: w[0].toUpperCase() + w.slice(1) }; }), free: 'day' });
  }

  // Numbers heard and placed nowhere: what were they?
  (r.kind === 'days' ? r.unused || [] : []).slice(0, 2).forEach((raw, j) => {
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

  // The ones that stop a save first, then meaning, then exactness.
  const order = { number: 0, pack: 1, check: 2, labor: 3, pick: 4, unused: 5, day: 6 };
  const rank = (q) => order[q.type] ?? 6;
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
  if (q.type === 'check' && !/\d/.test(text) && said.some((x) => ['yes', 'yeah', 'yep', 'right', 'correct', 'exactly', 'keep'].includes(x))) return q.answers.find((a) => a.id === 'keep');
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
  const numIn = () => {
    if (text == null) return null;
    const nums = scan(text, today).filter((x) => x.t === 'num' && !x.pct);
    // A price said the way people say prices: "eleven eighty" is 11.80.
    if (q.k === 'unit_price' && nums.length === 2 && Number.isInteger(nums[0].value) && Number.isInteger(nums[1].value) && nums[1].value >= 10 && nums[1].value < 100) return { ...nums[0], value: nums[0].value + nums[1].value / 100 };
    return nums[0] || null;
  };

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
  } else if (q.type === 'check') {
    const n = q.rows[0];
    let v = id && id !== 'keep' ? id : null;
    if (!v && id !== 'keep' && text != null) {
      const x = numIn();
      if (!x) return { again: `Tap one, or say the right figure.` };
      v = q.k === 'covers' ? String(Math.round(x.value)) : fig(x.value);
    }
    if (v) rows[n - 1][q.k] = v;
    clear(n, q.k);
  } else if (q.type === 'pack') {
    const n = q.rows[0], pk = q.pack, row = rows[n - 1];
    const yes = text != null && !/\d/.test(text) && words(text).some((x) => ['yes', 'yeah', 'yep', 'right', 'correct', 'exactly', 'sure'].includes(x));
    if (id === 'outer') { row[q.k] = fig(pk.n); row.unit = pk.outerUnit; }
    else if (id === 'total' || (yes && pk.size != null)) { /* the sum as read */ }
    else {
      const x = numIn();
      if (!x) return { again: pk.size != null ? 'Tap one, or say the right number.' : `Say how many ${unitWords(pk.inner, 2)} are in one ${pk.outerUnit}, like 24.` };
      if (pk.size != null) row[q.k] = fig(x.value);
      else {
        if (!(x.value > 1)) return { again: `How many ${unitWords(pk.inner, 2)} in one ${pk.outerUnit}? Say a number like 24.` };
        const size = x.value, total = pk.n * size + (pk.loose || 0);
        if (pk.kept) { row[q.k] = fig(pk.n + (pk.loose || 0) / size); row.unit = pk.outerUnit; }
        else { row[q.k] = fig(total); row.unit = pk.inner; }
      }
    }
    clear(n, q.k);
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
export const questionWords = (q) => `${q.text}${q.type !== 'check' && q.type !== 'pack' && q.answers.length > 1 && q.answers.length <= 4 ? ` ${q.answers.map((a) => a.label).join(', or ')}?` : ''}`;
