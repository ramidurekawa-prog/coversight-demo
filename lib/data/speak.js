/**
 * Say it: loose words into rows for review. Someone talks (or types the way
 * they talk) — "we did twelve four hundred, um, 140 covers, labor was 2,100,
 * no wait 2,150" — and this reads it into the rows of one kind of data, the
 * same rows the Data page's editor checks and previews before anything is
 * saved.
 *
 * Pure and built in, so it works with no AI and no server. Its rules:
 * - Only figures the person said. A number that can't be tied to a field is
 *   listed as heard-but-not-used, never placed by guesswork.
 * - Anything read with doubt is marked (`unsure`) with a plain reason: a
 *   number said with "about", one changed mid-sentence, a day that wasn't
 *   said, a name matched to the room's own list, a unit price worked out
 *   from a total.
 * - Nothing is saved from here: the rows go to the review step.
 */

/* ------------------------------------------------------------------ words */
const SMALL = { zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES = { thousand: 1000, k: 1000, grand: 1000, million: 1e6, mil: 1e6 };
const FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'uhm', 'er', 'erm', 'ah', 'hmm', 'mm', 'okay', 'ok', 'alright', 'yeah', 'so', 'basically', 'literally']);
const ABOUT = new Set(['about', 'around', 'roughly', 'approximately', 'approx', 'like', 'maybe', 'probably', 'ish', 'almost', 'nearly', 'over', 'under']);
const CORRECTIONS = [['no', 'wait'], ['wait', 'no'], ['scratch', 'that'], ['make', 'that'], ['i', 'mean'], ['no', 'no'], ['sorry'], ['actually'], ['correction'], ['wait']];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_SHORT = Object.fromEntries(MONTHS.map((m, i) => [m.slice(0, 3), i]).concat([['sept', 8]]));
const ORDINAL = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20, thirtieth: 30 };

export const UNITS = {
  lb: ['lb', 'lbs', 'pound', 'pounds'], oz: ['oz', 'ounce', 'ounces'], case: ['case', 'cases', 'cs'], each: ['each', 'ea', 'piece', 'pieces', 'pcs', 'pc', 'unit', 'units'],
  gal: ['gal', 'gallon', 'gallons'], qt: ['qt', 'quart', 'quarts'], pt: ['pt', 'pint', 'pints'], dozen: ['dozen', 'doz'], bunch: ['bunch', 'bunches'],
  bag: ['bag', 'bags'], box: ['box', 'boxes'], bottle: ['bottle', 'bottles'], can: ['can', 'cans'], kg: ['kg', 'kilo', 'kilos', 'kilogram', 'kilograms'],
  g: ['gram', 'grams'], L: ['liter', 'liters', 'litre', 'litres'], head: ['head', 'heads'], tray: ['tray', 'trays'], flat: ['flat', 'flats'], jar: ['jar', 'jars'],
  tub: ['tub', 'tubs'], keg: ['keg', 'kegs'], sleeve: ['sleeve', 'sleeves'], loaf: ['loaf', 'loaves'], portion: ['portion', 'portions'],
  pack: ['pack', 'packs', 'pk', 'pks', 'pkg', 'pkgs'],
};
const UNIT_OF = Object.fromEntries(Object.entries(UNITS).flatMap(([u, ws]) => ws.map((w) => [w, u])));

export const WASTE_WORDS = {
  spoiled: ['spoiled', 'spoilt', 'spoil', 'rotten', 'moldy', 'mouldy', 'bad', 'off', 'slimy', 'wilted', 'turned'],
  dropped: ['dropped', 'drop', 'fell', 'spilled', 'spilt', 'spill'],
  overcooked: ['overcooked', 'burnt', 'burned', 'burn', 'undercooked', 'refired', 'remade', 'remake'],
  returned: ['returned', 'sent', 'return', 'complaint'],
  expired: ['expired', 'dated', 'outdated', 'expiry'],
  trim: ['trim', 'trimmed', 'trimming', 'scraps', 'peel', 'peels'],
};
const REASON_OF = Object.fromEntries(Object.entries(WASTE_WORDS).flatMap(([r, ws]) => ws.map((w) => [w, r])));

/* What each kind is said with, to tell them apart when nobody picked one. */
const KIND_WORDS = {
  days: ['sales', 'revenue', 'covers', 'guests', 'labor', 'labour', 'payroll', 'wages', 'net', 'did', 'comps', 'overtime', 'turn', 'diners', 'closed'],
  invoices: ['invoice', 'invoices', 'delivery', 'delivered', 'billed', 'bought', 'ordered', 'charged', 'sysco', 'supplier', 'vendor'],
  counts: ['count', 'counted', 'counting', 'inventory', 'hand', 'have', 'left', 'shelf', 'stock', 'walk'],
  waste: ['waste', 'wasted', 'threw', 'tossed', 'binned', 'trash', 'trashed', 'garbage', ...Object.keys(REASON_OF)],
};
export const SPOKEN_KINDS = ['days', 'invoices', 'counts', 'waste'];

/* Words that say a number is money. */
const MONEY_AFTER = new Set(['dollars', 'dollar', 'bucks', 'buck', 'grand']);

/* ------------------------------------------------------------------ tokens */
/** Lowercase tokens with their original text: numbers keep their value, punctuation splits clauses. */
export function tokenize(text) {
  const s = String(text || '').replace(/[‘’]/g, "'").replace(/[–—]/g, ' - ');
  const re = /\$|\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|[a-zA-Z]+(?:'[a-zA-Z]+)?|[.,;:!?\n]|%|@|\//g;
  const out = [];
  let m;
  while ((m = re.exec(s))) {
    const raw = m[0];
    if (/^\d/.test(raw)) out.push({ t: 'num', v: Number(raw.replace(/,/g, '')), raw });
    else if (raw === '$') out.push({ t: 'dollar', raw });
    else if (/^[.,;:!?\n]$/.test(raw)) {
      // A full stop inside "12. 5" style dictation is still a stop; decimals came in with the number.
      out.push({ t: 'stop', raw });
    } else if (raw === '%' || raw === '@' || raw === '/') out.push({ t: 'sym', raw });
    else {
      const w = raw.toLowerCase().replace(/'s$/, '');
      out.push({ t: 'word', w, raw });
    }
  }
  // "12k", "1.2k" come in as a number then a "k".
  return out;
}

const isNumWord = (tok) => tok && tok.t === 'word' && (tok.w in SMALL || tok.w in TENS || tok.w === 'hundred' || tok.w in SCALES) && tok.w !== 'oh';

/**
 * Read one number starting at token i: digits ("12,400", "12.5k", "$1,200")
 * or words ("twelve thousand four hundred", "a hundred and twenty",
 * "two and a half", "twelve point five"). Returns { value, end } (end
 * exclusive) or null.
 */
function readNumber(toks, i) {
  let j = i;
  let total = 0, current = 0, seen = false, last = null; // last: 'unit' | 'teen' | 'tens' | 'hundred' | 'scale' | 'digit'
  const peek = (k) => toks[k];
  if (peek(j)?.t === 'word' && peek(j).w === 'a' && peek(j + 1)?.t === 'word' && (peek(j + 1).w === 'hundred' || peek(j + 1).w in SCALES) && peek(j + 1).w !== 'k') { current = 1; j++; seen = true; last = 'unit'; }
  for (; j < toks.length; j++) {
    const tok = peek(j);
    if (tok.t === 'num') {
      if (seen && last !== 'scale' && last !== 'hundred') break;
      if (seen && tok.v >= (last === 'hundred' ? 100 : 1000)) break;
      current += tok.v; seen = true; last = 'digit';
      continue;
    }
    if (tok.t !== 'word') break;
    const w = tok.w;
    if (w in SMALL && w !== 'oh') {
      if (seen && !(last === 'tens' && SMALL[w] < 10 && SMALL[w] > 0) && last !== 'hundred' && last !== 'scale') break;
      current += SMALL[w]; seen = true; last = SMALL[w] >= 10 ? 'teen' : 'unit';
    } else if (w in TENS) {
      if (seen && last !== 'hundred' && last !== 'scale') break;
      current += TENS[w]; seen = true; last = 'tens';
    } else if (w === 'hundred') {
      if (!seen || last === 'hundred') break;
      current = (current || 1) * 100; last = 'hundred';
    } else if (w in SCALES) {
      if (!seen || last === 'scale') break;
      // "k" only right after digits ("12k", "12.5 k"); "grand" and the rest after anything.
      if (w === 'k' && last !== 'digit' && last !== 'unit' && last !== 'teen' && last !== 'tens') break;
      total += (current || 1) * SCALES[w]; current = 0; last = 'scale';
      // "9.8k", "8 grand": shorthand ends the number, so "9.8k 210 guests" stays two numbers.
      if (w === 'k' || w === 'grand') { j++; break; }
    } else if (w === 'and' && seen) {
      // "a hundred and twenty", "two and a half"
      const n1 = peek(j + 1), n2 = peek(j + 2);
      if (n1?.t === 'word' && n1.w === 'a' && n2?.t === 'word' && n2.w === 'half') { current += 0.5; j += 2; last = 'digit'; continue; }
      if ((last === 'hundred' || last === 'scale') && (isNumWord(n1) || n1?.t === 'num')) continue;
      break;
    } else if (w === 'point' && seen) {
      // "twelve point five", "two point seven five"
      let k = j + 1, frac = '';
      while (peek(k) && ((peek(k).t === 'word' && peek(k).w in SMALL && SMALL[peek(k).w] < 10) || (peek(k).t === 'num' && Number.isInteger(peek(k).v) && peek(k).raw.length <= 2))) {
        frac += peek(k).t === 'num' ? peek(k).raw : String(SMALL[peek(k).w]); k++;
      }
      if (!frac) break;
      current += Number(`0.${frac}`); j = k - 1; last = 'digit';
    } else break;
  }
  if (!seen) return null;
  return { value: Math.round((total + current) * 10000) / 10000, end: j };
}

const iso = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
const dayOf = (s) => new Date(`${s}T12:00:00Z`);
const addDays = (s, n) => iso(new Date(dayOf(s).getTime() + n * 864e5));

/**
 * A day said in words, at token i: today, tonight, yesterday, last night,
 * the day before yesterday, (last) Monday, Dec 3, December 3rd, the 3rd,
 * 12/3. Relative to `today` (YYYY-MM-DD, the room's own clock). A weekday is
 * the latest one on or before today; a date with no month is this month, or
 * last month when that day hasn't come yet.
 */
function readDay(toks, i, today) {
  const w = (k) => (toks[k]?.t === 'word' ? toks[k].w : null);
  const a = w(i);
  if (a === 'today' || a === 'tonight') return { date: today, end: i + 1 };
  if (a === 'yesterday') return { date: addDays(today, -1), end: i + 1 };
  if (a === 'last' && (w(i + 1) === 'night')) return { date: addDays(today, -1), end: i + 2 };
  if (a === 'this' && (w(i + 1) === 'morning' || w(i + 1) === 'afternoon' || w(i + 1) === 'evening')) return { date: today, end: i + 2 };
  if (a === 'the' && w(i + 1) === 'day' && w(i + 2) === 'before' && w(i + 3) === 'yesterday') return { date: addDays(today, -2), end: i + 4 };
  const wd = (x) => WEEKDAYS.indexOf(x);
  let k = i;
  if ((a === 'last' || a === 'this' || a === 'on') && wd(w(i + 1)) >= 0) k = i + 1;
  if (wd(w(k)) >= 0) {
    const back = (dayOf(today).getUTCDay() - wd(w(k)) + 7) % 7;
    const night = w(k + 1) === 'night' ? 1 : 0;
    return { date: addDays(today, -(a === 'last' && back === 0 ? 7 : back)), end: k + 1 + night };
  }
  // Month name then a day: "december 3", "dec 3rd", "december third"
  const mon = (x) => (x == null ? -1 : MONTHS.indexOf(x) >= 0 ? MONTHS.indexOf(x) : (x in MONTH_SHORT ? MONTH_SHORT[x] : -1));
  const dayNum = (k2) => {
    const t = toks[k2];
    if (t?.t === 'num' && Number.isInteger(t.v) && t.v >= 1 && t.v <= 31) return { d: t.v, end: k2 + 1 + (/^(st|nd|rd|th)$/.test(w(k2 + 1) || '') ? 1 : 0) };
    if (t?.t === 'word' && t.w in ORDINAL) return { d: ORDINAL[t.w], end: k2 + 1 };
    if (t?.t === 'word' && t.w in TENS && w(k2 + 1) in ORDINAL) return { d: TENS[t.w] + ORDINAL[w(k2 + 1)], end: k2 + 2 };
    return null;
  };
  const at = (m, d, end) => {
    const t = dayOf(today);
    let y = t.getUTCFullYear();
    if (m > t.getUTCMonth() || (m === t.getUTCMonth() && d > t.getUTCDate())) y -= 1;
    const dt = new Date(Date.UTC(y, m, d, 12));
    return dt.getUTCMonth() === m ? { date: iso(dt), end } : null;
  };
  let s0 = i;
  if (a === 'on') s0 = i + 1;
  if (mon(w(s0)) >= 0 && w(s0) !== 'may' || (w(s0) === 'may' && dayNum(s0 + 1))) {
    const dn = dayNum(s0 + 1);
    if (dn) return at(mon(w(s0)), dn.d, dn.end);
  }
  // "the 3rd", "the third", "the 3rd of december"
  if (w(s0) === 'the') {
    const dn = dayNum(s0 + 1);
    if (dn && (toks[s0 + 1]?.t === 'word' || /^(st|nd|rd|th)$/.test(w(s0 + 2) || '') || w(dn.end) === 'of')) {
      if (w(dn.end) === 'of' && mon(w(dn.end + 1)) >= 0) return at(mon(w(dn.end + 1)), dn.d, dn.end + 2);
      const t = dayOf(today);
      const m = dn.d > t.getUTCDate() ? (t.getUTCMonth() + 11) % 12 : t.getUTCMonth();
      return at(m, dn.d, dn.end);
    }
  }
  // 12/3 or 12/3/2026
  const t0 = toks[s0];
  if (t0?.t === 'num' && toks[s0 + 1]?.raw === '/' && toks[s0 + 2]?.t === 'num') {
    const m = t0.v - 1, d = toks[s0 + 2].v;
    if (m >= 0 && m < 12 && d >= 1 && d <= 31) {
      if (toks[s0 + 3]?.raw === '/' && toks[s0 + 4]?.t === 'num') {
        const y = toks[s0 + 4].v < 100 ? 2000 + toks[s0 + 4].v : toks[s0 + 4].v;
        const dt = new Date(Date.UTC(y, m, d, 12));
        return dt.getUTCMonth() === m ? { date: iso(dt), end: s0 + 5 } : null;
      }
      return at(m, d, s0 + 3);
    }
  }
  return null;
}

/* ------------------------------------------------------------------ the reading, one pass */
/**
 * Every number, day, filler and correction in the words, in order. Each
 * number knows whether it was said as money, with "about", or right after a
 * correction.
 */
export function scan(text, today) {
  const toks = tokenize(text);
  const items = [];
  let pendingAbout = false, pendingFix = false, pendingDollar = false;
  for (let i = 0; i < toks.length;) {
    const tok = toks[i];
    // Corrections: "no wait", "I mean", "actually"
    const fix = tok.t === 'word' && CORRECTIONS.find((c) => c.every((x, k) => toks[i + k]?.t === 'word' && toks[i + k].w === x));
    if (fix && (fix.length > 1 || tok.w !== 'wait' || toks[i + 1]?.t === 'num' || isNumWord(toks[i + 1]))) {
      // "actually" and "sorry" only count when a number follows soon.
      const soon = toks.slice(i + fix.length, i + fix.length + 4).some((x) => x.t === 'num' || isNumWord(x));
      if (soon || fix.length > 1) { items.push({ t: 'fix', i }); pendingFix = true; i += fix.length; continue; }
    }
    const day = today ? readDay(toks, i, today) : null;
    if (day) { items.push({ t: 'day', date: day.date, i, end: day.end, raw: toks.slice(i, day.end).map((x) => x.raw).join(' ') }); i = day.end; continue; }
    if (tok.t === 'dollar') { pendingDollar = true; i++; continue; }
    if (tok.t === 'word' && FILLERS.has(tok.w)) { i++; continue; }
    if (tok.t === 'word' && ABOUT.has(tok.w) && (toks[i + 1]?.t === 'num' || isNumWord(toks[i + 1]) || toks[i + 1]?.t === 'dollar')) { pendingAbout = true; i++; continue; }
    const n = readNumber(toks, i);
    if (n) {
      let end = n.end;
      let money = pendingDollar;
      if (toks[end]?.t === 'word' && MONEY_AFTER.has(toks[end].w)) { money = true; end++; }
      if (toks.slice(i, n.end).some((x) => x.t === 'word' && x.w === 'grand')) money = true;
      // "dollars and fifty cents"
      if (money && toks[end]?.t === 'word' && toks[end].w === 'and') {
        const c = readNumber(toks, end + 1);
        if (c && toks[c.end]?.t === 'word' && /^cents?$/.test(toks[c.end].w) && c.value < 100) { n.value = Math.round((n.value + c.value / 100) * 100) / 100; end = c.end + 1; }
      }
      const pct = toks[end]?.t === 'sym' && toks[end].raw === '%' || (toks[end]?.t === 'word' && toks[end].w === 'percent');
      if (pct) end++;
      const ish = toks[end]?.t === 'word' && toks[end].w === 'ish';
      if (ish) end++;
      items.push({ t: 'num', value: n.value, money, pct, about: pendingAbout || ish, fixed: pendingFix, i, end, raw: toks.slice(i, end).map((x) => x.raw).join(' ') });
      pendingAbout = false; pendingFix = false; pendingDollar = false;
      i = end; continue;
    }
    items.push({ t: tok.t === 'stop' ? 'stop' : 'word', w: tok.w, raw: tok.raw, i, sym: tok.t === 'sym' ? tok.raw : undefined });
    if (tok.t === 'stop') pendingDollar = false;
    i++;
  }
  return items;
}

/** Every number in the words, as said. What AI-read rows are held to: a figure not in here wasn't said. */
export function numbersIn(text, today = '2000-01-01') {
  return scan(text, today).filter((x) => x.t === 'num').map((x) => x.value);
}

/** The words, tidied: fillers out, spacing and capitals fixed. What "What you said" shows. */
export function tidy(text) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ');
  const out = words.filter((w) => !FILLERS.has(w.toLowerCase().replace(/[^a-z]/g, '')) || /\d/.test(w));
  const s = out.join(' ').replace(/\s+([,.;:!?])/g, '$1').replace(/,+/g, ',').replace(/^[,\s]+/, '');
  return s ? s[0].toUpperCase() + s.slice(1) : '';
}

/* ------------------------------------------------------------------ which kind */
/** The kind the words sound like, or null when nothing points anywhere. */
export function guessKind(text) {
  const words = tokenize(text).filter((x) => x.t === 'word').map((x) => x.w);
  const score = Object.fromEntries(SPOKEN_KINDS.map((k) => [k, words.filter((w) => KIND_WORDS[k].includes(w)).length]));
  // A price said per unit is an invoice line.
  const joined = ` ${words.join(' ')} `;
  if (/ (a|per|each) (pound|lb|case|each|gallon|box|bag|dozen) /.test(joined) || / at \d| at (one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty)/.test(` ${String(text).toLowerCase()} `)) score.invoices += 2;
  if (/ on hand | we have | we got /.test(joined)) score.counts += 2;
  if (/ threw out | went bad | thrown out /.test(joined)) score.waste += 2;
  const best = SPOKEN_KINDS.reduce((a, b) => (score[b] > score[a] ? b : a), 'days');
  return score[best] > 0 ? best : null;
}

/* ------------------------------------------------------------------ days: one line per day */
const DAY_HINTS = {
  sales: ['sales', 'sale', 'revenue', 'net', 'sold', 'rang', 'made', 'gross', 'took', 'brought', 'did', 'business'],
  covers: ['covers', 'cover', 'guests', 'guest', 'people', 'heads', 'diners', 'customers', 'pax'],
  hours: ['hours', 'hour', 'hrs', 'hr'],
  labor: ['labor', 'labour', 'payroll', 'wages', 'wage', 'staff', 'staffing'],
  food: ['food', 'cogs', 'ingredients'],
  overtime: ['overtime', 'ot'],
  minutes: ['minutes', 'minute', 'mins', 'min'],
  comps: ['comps', 'comp', 'comped', 'voids', 'void', 'voided', 'discounts', 'discount', 'discounted'],
  turn: ['turn', 'turns', 'turnover', 'turned'],
  cost: ['cost', 'costs'],
};
const HINT_OF = Object.fromEntries(Object.entries(DAY_HINTS).flatMap(([h, ws]) => ws.map((w) => [w, h])));
// "did" and "business" are weak: any nearer, plainer word wins.
const WEAK = new Set(['did', 'business', 'made', 'took', 'brought']);

const money2 = (v) => String(Math.round(v * 100) / 100);

/**
 * Hints near a number: up to 3 words after it and 5 before, stopping at a
 * full stop or another number. Words after count a little more ("140 covers").
 * Only the nearest hint and the hint words right next to it are used, so
 * "70 labor hours, overtime 45 minutes" reads 70 as labor hours, not overtime.
 */
function hintsNear(items, idx) {
  const found = [];
  for (let k = idx + 1, d = 1; k < items.length && d <= 3; k++) {
    const x = items[k];
    if (x.t === 'num' || x.t === 'stop' || x.t === 'day' || x.t === 'fix') break;
    if (x.t === 'word' && HINT_OF[x.w]) found.push({ h: HINT_OF[x.w], w: x.w, side: 1, d, score: d + (WEAK.has(x.w) ? 1.5 : 0) });
    if (x.t === 'word') d++;
  }
  for (let k = idx - 1, d = 1; k >= 0 && d <= 5; k--) {
    const x = items[k];
    if (x.t === 'num' || x.t === 'stop' || x.t === 'day') break;
    if (x.t === 'fix') continue;
    if (x.t === 'word' && HINT_OF[x.w]) found.push({ h: HINT_OF[x.w], w: x.w, side: -1, d, score: d + 0.5 + (WEAK.has(x.w) ? 1.5 : 0) });
    if (x.t === 'word') d++;
  }
  found.sort((a, b) => a.score - b.score);
  if (!found.length) return found;
  // The nearest hint, and the hint words joined to it on the same side ("labor hours", "food cost").
  const group = [found[0]];
  for (let grew = true; grew;) {
    grew = false;
    for (const x of found) {
      if (group.includes(x) || x.side !== found[0].side || !group.some((g) => Math.abs(g.d - x.d) === 1)) continue;
      // One word says what is measured; a second one belongs to the next figure ("70 labor hours overtime 45").
      if (!UNITISH.has(x.h) && group.some((g) => !UNITISH.has(g.h))) continue;
      // ...and a head word comes before its unit when read ("labor hours"), never after ("45 minutes comps").
      if (!UNITISH.has(x.h) && group.some((g) => UNITISH.has(g.h) && x.side * x.d > g.side * g.d)) continue;
      group.push(x); grew = true;
    }
  }
  // A unit alone ("45 minutes", "62 hours") borrows the nearest word that says what it measures.
  if (group.every((g) => UNITISH.has(g.h))) { const other = found.find((x) => !group.includes(x) && !UNITISH.has(x.h)); if (other) group.push(other); }
  return group;
}
const UNITISH = new Set(['minutes', 'hours', 'cost']);

/** Which day column a number is, from the words around it. { k, why? } or null. */
function dayField(n, hints) {
  const has = (h) => hints.some((x) => x.h === h);
  const first = hints[0]?.h;
  if (!first || (first === 'cost' && hints.length === 1)) return null;
  if (has('overtime')) return has('hours') && !has('minutes') ? { k: 'overtime_minutes', hours: true } : { k: 'overtime_minutes' };
  if (has('turn') && (has('minutes') || first === 'turn')) return { k: 'turn_minutes' };
  if (first === 'comps' || (has('comps') && !has('sales'))) return { k: 'voids_comps' };
  if (first === 'food' || (has('food') && !has('sales') && !has('covers'))) return { k: 'food_cost' };
  if (first === 'covers') return { k: 'covers' };
  if (first === 'hours' || (has('hours') && has('labor') && !n.money)) return { k: 'labor_hours' };
  if (first === 'labor' || (first === 'cost' && has('labor'))) {
    if (n.money || has('cost')) return { k: 'labor_cost' };
    // "labor was 2,100": a sum that size is dollars, but it wasn't said as dollars.
    return n.value >= 200 ? { k: 'labor_cost', why: 'Read as labor dollars, not hours. Change it if it was hours.' } : { k: 'labor_hours', why: 'Read as labor hours, not dollars. Change it if it was dollars.' };
  }
  if (first === 'sales') return { k: 'sales', ...(hints[0].w === 'gross' ? { why: 'You said gross. This column is net sales, after discounts.' } : {}) };
  if (has('covers')) return { k: 'covers' };
  if (has('sales')) return { k: 'sales' };
  return null;
}

function readDays(items, today) {
  // Each day said starts its own line; numbers said before the first day go with it.
  const dayIdx = items.map((x, i) => (x.t === 'day' ? i : -1)).filter((i) => i >= 0);
  const segs = dayIdx.length <= 1
    ? [{ date: dayIdx.length ? items[dayIdx[0]].date : null, from: 0, to: items.length }]
    : dayIdx.map((d, j) => ({ date: items[d].date, from: j === 0 ? 0 : d, to: j + 1 < dayIdx.length ? dayIdx[j + 1] : items.length }));
  const rows = [], unsure = [], unused = [];
  segs.forEach((seg) => {
    const row = { date: seg.date || today };
    const why = {}, was = {}, rough = {};
    if (!seg.date) why.date = 'You didn’t say the day, so this is today. Change it if it was another day.';
    let lastK = null;
    for (let i = seg.from; i < seg.to; i++) {
      const n = items[i];
      if (n.t === 'word' && n.w === 'closed' && !items.slice(seg.from, seg.to).some((x) => x.t === 'num')) { row.closed = 'yes'; }
      if (n.t !== 'num') continue;
      if (n.pct) { unused.push(n.raw); continue; }
      let f = dayField(n, hintsNear(items, i));
      // "labor was 2,100, no wait, 2,150": a bare number after a correction replaces the one before it.
      if (!f && n.fixed && lastK) f = { k: lastK };
      if (!f) { unused.push(n.raw); continue; }
      let v = n.value;
      if (f.hours) v = v * 60;
      const said = row[f.k];
      row[f.k] = f.k === 'covers' ? String(Math.round(v)) : money2(v);
      const notes = [];
      if (said != null && said !== row[f.k]) notes.push(`You said ${said} and then ${row[f.k]}. I kept ${row[f.k]}.`);
      else if (n.fixed) notes.push('You changed this while talking. Check it’s the right one.');
      if (n.about) notes.push(`You said “about”. Put the exact figure in if you have it.`);
      if (f.hours) notes.push(`You said ${n.value} hours of overtime: that’s ${v} minutes.`);
      if (f.why) notes.push(f.why);
      if (notes.length) why[f.k] = notes.join(' '); else delete why[f.k];
      // What a question needs: the figure said first, and whether it was a rough one.
      if (said != null && said !== row[f.k]) was[f.k] = said; else delete was[f.k];
      if (n.about) rough[f.k] = true; else delete rough[f.k];
      lastK = f.k;
    }
    const filled = Object.keys(row).filter((k) => k !== 'date');
    if (!filled.length) return;
    if (!row.sales && row.closed !== 'yes') why.sales = 'Net sales is needed for the day. I didn’t hear it.';
    rows.push(row);
    const r = rows.length;
    Object.entries(why).forEach(([k, w]) => unsure.push({ row: r, k, why: w, ...(was[k] != null ? { was: was[k] } : {}), ...(rough[k] ? { about: true } : {}) }));
  });
  return { rows, unsure, unused };
}

/* ------------------------------------------------------------------ lines: invoices, counts, waste */
const STOP = new Set(['of', 'the', 'a', 'an', 'we', 'have', 'had', 'got', 'get', 'there', 'is', 'are', 'was', 'were', 'on', 'hand', 'counted', 'count', 'counting', 'left',
  'at', 'for', 'each', 'per', 'from', 'invoice', 'invoices', 'i', 'and', 'in', 'total', 'it', 'they', 'them', 'some', 'that', 'those', 'this', 'to', 'with', 'our', 'my', 'of',
  'threw', 'thrown', 'throw', 'out', 'tossed', 'toss', 'wasted', 'waste', 'binned', 'trashed', 'because', 'cause', 'since', 'due', 'it', 'its', 'were', 'be', 'been', 'went',
  'came', 'come', 'delivery', 'delivered', 'ordered', 'bought', 'billed', 'charged', 'price', 'priced', 'cost', 'costs', 'paid', 'pay', 'dollars', 'dollar', 'bucks', 'cents',
  'also', 'then', 'next', 'plus', 'another', 'more', 'just', 'only', 'still', 'all', 'about', 'around', 'like', 'roughly', 'think', 'guess', 'says', 'said', 'shelf', 'walk', 'in',
  'inventory', 'stock', 'today', 'yesterday', 'tonight', 'kitchen', 'bar', 'supplier', 'vendor', 'had', 'lot', 'bit', 'into', 'up', 'down', 'off', 'by', 'their', 'us', 'you', 'please',
  'too', 'hey', 'hi', 'chef', 'guys', 'team', 'thanks', 'thank',
  'put', 'add', 'log', 'enter', 'record', 'write', 'down', 'note', 'so', 'now', 'here', 'what', 'how', 'many', 'much', 'over', 'under', 'ish', 'week', 'last', 'night']);
const SPLIT_WORDS = new Set(['then', 'next', 'also', 'plus']);

const title = (s) => s.replace(/\b([a-z])/g, (c) => c.toUpperCase());
const sing = (w) => (w.length > 3 && w.endsWith('ies') ? `${w.slice(0, -3)}y` : w.length > 3 && /(ches|shes|xes|oes)$/.test(w) ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
const wordsOf = (s) => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(sing);

/**
 * A spoken item name against the room's own names: an exact name is taken as
 * it is; one name holding every spoken word is taken and marked; several are
 * named in the note and the spoken words kept.
 */
export function matchName(said, known = []) {
  const w = wordsOf(said);
  if (!w.length) return { name: '' };
  const exact = known.find((k) => wordsOf(k).join(' ') === w.join(' '));
  if (exact) return { name: exact };
  const hits = [...new Set(known.filter((k) => { const kw = wordsOf(k); return w.every((x) => kw.includes(x)); }))];
  if (hits.length === 1) return { name: hits[0], why: `You said “${said}”. Matched to “${hits[0]}” on your list.` };
  if (hits.length > 1) return { name: title(said), why: `Could be ${hits.slice(0, 3).map((h) => `“${h}”`).join(' or ')}. Pick the one you meant.` };
  return { name: title(said), why: known.length ? 'Not on your list yet: it’s added as a new item.' : null };
}

/** Every name on the room's own list that holds each spoken word: the choices when one name could be several. */
export function nameChoices(said, known = []) {
  const w = wordsOf(said);
  if (!w.length) return [];
  return [...new Set(known.filter((k) => { const kw = wordsOf(k); return w.every((x) => kw.includes(x)); }))];
}

/** Split into one chunk per line item: at full stops and commas, "then", "next", and an "and" right before a number. */
function chunks(items) {
  const out = [];
  let cur = [];
  const push = () => { if (cur.length) out.push(cur); cur = []; };
  items.forEach((x, i) => {
    if (x.t === 'stop') { push(); return; }
    if (x.t === 'word' && SPLIT_WORDS.has(x.w)) { push(); return; }
    if (x.t === 'word' && x.w === 'and' && items[i + 1]?.t === 'num' && cur.some((y) => y.t === 'num')) { push(); return; }
    // "6 cases of romaine 4 cases of kale": a new quantity after an item's words starts a new line.
    if (x.t === 'num' && cur.some((y) => y.t === 'num') && cur.some((y) => y.t === 'word' && !STOP.has(y.w) && !UNIT_OF[y.w])) {
      const prev = items[i - 1];
      const priceLike = prev && prev.t === 'word' && ['at', 'for', 'each', 'per', 'a'].includes(prev.w);
      const lastIsWord = cur[cur.length - 1]?.t === 'word' && !STOP.has(cur[cur.length - 1].w) && !UNIT_OF[cur[cur.length - 1].w];
      if (!priceLike && !x.money && lastIsWord && !(items[i + 1]?.t === 'word' && ['a', 'per', 'each'].includes(items[i + 1].w))) push();
    }
    cur.push(x);
  });
  push();
  return out;
}

/** "from Sysco", "the Sysco invoice", "Restaurant Depot delivery": the supplier said anywhere. */
function vendorIn(items, known) {
  for (let i = 0; i < items.length; i++) {
    const x = items[i];
    if (x.t === 'word' && x.w === 'from') {
      const name = [];
      for (let k = i + 1; k < items.length && name.length < 3; k++) {
        const y = items[k];
        if (y.t !== 'word' || STOP.has(y.w) || UNIT_OF[y.w]) break;
        name.push(y.raw);
      }
      if (name.length) return matchVendor(name.join(' '), known);
    }
  }
  // "Sysco invoice", "the Restaurant Depot delivery": the words right before it.
  for (let i = 1; i < items.length; i++) {
    if (items[i].t !== 'word' || !['invoice', 'delivery', 'order', 'bill'].includes(items[i].w)) continue;
    const name = [];
    for (let k = i - 1; k >= 0 && name.length < 3; k--) {
      const y = items[k];
      if (y.t !== 'word' || STOP.has(y.w) || UNIT_OF[y.w] || FILLERS.has(y.w)) break;
      name.unshift(y.raw);
    }
    if (name.length) return matchVendor(name.join(' '), known);
  }
  const words = items.filter((x) => x.t === 'word').map((x) => x.w);
  const hit = known.find((k) => { const kw = wordsOf(k); return kw.length && kw.every((w) => words.map(sing).includes(w)); });
  return hit ? { name: hit } : null;
}
function matchVendor(said, known) {
  const m = matchName(said, known);
  return { name: m.name, why: m.why && known.length ? m.why.replace('item', 'supplier') : null };
}

function priceOf(chunk, qtyIdx) {
  // A price: after "at", "@", "for", "$", or with "dollars"; or a number followed by "a"/"per"/"each" and a unit.
  for (let k = 0; k < chunk.length; k++) {
    const x = chunk[k];
    if (x.t !== 'num' || k === qtyIdx) continue;
    const prev = chunk[k - 1], next = chunk[k + 1], next2 = chunk[k + 2];
    const per = next?.t === 'word' && (['a', 'per', 'each', 'an'].includes(next.w)) ? (next.w === 'each' ? 'each' : next2?.t === 'word' ? UNIT_OF[next2.w] || null : null) : null;
    const lead = (prev?.t === 'word' && ['at', 'for'].includes(prev.w)) || prev?.sym === '@';
    if (x.money || lead || per || next?.w === 'each') {
      const total = prev?.t === 'word' && prev.w === 'for' && !per && next?.w !== 'each';
      return { k, value: x.value, per: per || (next?.w === 'each' ? 'each' : null), total, about: x.about, fixed: x.fixed };
    }
  }
  return null;
}

/* ------------------------------------------------------------------ packs: "12 cases of Coke, 30 packs" */
/* What things come in, and what they are counted by once opened. */
const OUTER = new Set(['case', 'box', 'flat', 'tray', 'sleeve', 'pack', 'bag']);
const SIZE_WORDS = new Set(['count', 'ct']);
const PLURAL = { box: 'boxes', each: 'each', loaf: 'loaves', bunch: 'bunches', lb: 'lb', oz: 'oz', kg: 'kg', g: 'g', L: 'L', gal: 'gal', qt: 'qt', pt: 'pt' };
/** A unit said the way people say it: "1 case", "360 cans". */
export const unitWords = (u, n) => (n === 1 ? u : PLURAL[u] || `${u}s`);

/**
 * The pack math in one line, if any: the outer count ("12 cases"), how many
 * come in one ("30 packs", "of 24", "12 to a case", "a dozen 24-packs") and any
 * loose ones beside them ("and 5 bottles"). `drop` is the tokens it used up,
 * so they are neither the item's name nor a number heard and not placed.
 */
function packOf(chunk) {
  const w = (k) => (chunk[k]?.t === 'word' ? chunk[k].w : null);
  const isNum = (k) => chunk[k]?.t === 'num' && !chunk[k].money && !chunk[k].pct;
  const u = (k) => UNIT_OF[w(k)] || null;
  const drop = new Set();
  let outer = -1, outerUnit = null, size = null, inner = null, loose = null, looseUnit = null;
  // "12 30-packs of Coke", "12 24 count"
  for (let k = 0; k < chunk.length && outer < 0; k++) {
    if (isNum(k) && isNum(k + 1) && (u(k + 2) === 'pack' || SIZE_WORDS.has(w(k + 2)))) {
      outer = k; outerUnit = 'pack'; size = chunk[k + 1].value; drop.add(k + 1);
      if (SIZE_WORDS.has(w(k + 2))) drop.add(k + 2);
    }
  }
  if (outer < 0) for (let k = 0; k < chunk.length && outer < 0; k++) if (isNum(k) && OUTER.has(u(k + 1))) { outer = k; outerUnit = u(k + 1); }
  if (outer < 0) return null;
  for (let j = 0; j < chunk.length; j++) {
    if (j === outer || drop.has(j) || !isNum(j)) continue;
    const v = chunk[j].value;
    // "of 24" right after the outer unit: "12 cases of 24", "12 cases of 24 cans".
    if (size == null && j > outer + 1 && w(j - 1) === 'of' && (j === outer + 3 || !isNum(j + 1))) {
      size = v; drop.add(j - 1).add(j);
      if (u(j + 1) && !OUTER.has(u(j + 1))) { inner = u(j + 1); drop.add(j + 1); }
      continue;
    }
    // "30 packs", "24 count"
    if (size == null && (u(j + 1) === 'pack' || SIZE_WORDS.has(w(j + 1)))) { size = v; drop.add(j).add(j + 1); continue; }
    // "12 to a case", "24 per case", "6 in a case", "24 a case", "24 in each case"
    const via = w(j + 1);
    if (size == null && ['to', 'per', 'in', 'a', 'each'].includes(via)) {
      const at = OUTER.has(u(j + 2)) ? j + 2 : ['a', 'an', 'each', 'the'].includes(w(j + 2)) && OUTER.has(u(j + 3)) ? j + 3 : -1;
      if (at > 0) { size = v; for (let x = j; x <= at; x++) drop.add(x); continue; }
    }
    // "and 5 bottles": loose ones beside the cases.
    if (loose == null && u(j + 1) && !OUTER.has(u(j + 1))) { loose = v; looseUnit = u(j + 1); drop.add(j).add(j + 1); }
  }
  if (size == null && loose == null) return null;
  if (size != null && !(size > 1)) return null;
  return { outerTok: chunk[outer], n: chunk[outer].value, outerUnit, size, inner: inner || looseUnit, loose, drop };
}

/** Pack words said on their own after a comma ("…, 12 to a case") belong to the line before; "2 cases" then "5 bottles of red" are one line. */
function mergePacks(list) {
  const out = [];
  const nameIn = (c) => c.some((x) => x.t === 'word' && !STOP.has(x.w) && !FILLERS.has(x.w) && !UNIT_OF[x.w] && !SIZE_WORDS.has(x.w) && !['to', 'per', 'a', 'an', 'each', 'in'].includes(x.w));
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const sizeOnly = !nameIn(c) && c.some((x) => x.t === 'num') && c.some((x) => x.t === 'word' && (OUTER.has(UNIT_OF[x.w]) || SIZE_WORDS.has(x.w)));
    const outerOnly = c.length === 2 && c[0].t === 'num' && OUTER.has(UNIT_OF[c[1].w]);
    if (outerOnly && list[i + 1] && list[i + 1][0]?.t === 'num' && UNIT_OF[list[i + 1][1]?.w] && !OUTER.has(UNIT_OF[list[i + 1][1]?.w])) { list[i + 1] = [...c, ...list[i + 1]]; continue; }
    // "12 cases of Coke 30 packs", "4 cases of Coke and 6 cans": the size or the loose ones of the line before.
    const prev = out[out.length - 1];
    const prevOuter = prev && prev.some((x, k) => x.t === 'num' && OUTER.has(UNIT_OF[prev[k + 1]?.w])) && nameIn(prev);
    const loneUnit = !nameIn(c) && c.length === 2 && c[0].t === 'num' && UNIT_OF[c[1].w] && !OUTER.has(UNIT_OF[c[1].w]);
    // "Coke, 10 cases, 24 to a case": a name said alone, then its numbers.
    if (prev && !prev.some((x) => x.t === 'num') && nameIn(prev) && !nameIn(c) && c.some((x) => x.t === 'num')) { out[out.length - 1] = [...prev, ...c]; continue; }
    if (prevOuter && (loneUnit || (outerOnly && UNIT_OF[c[1].w] === 'pack'))) { out[out.length - 1] = [...prev, ...c]; continue; }
    if (sizeOnly && out.length && !outerOnly) { out[out.length - 1] = [...out[out.length - 1], ...c]; continue; }
    out.push(c);
  }
  return out;
}

function readLines(kind, items, today, known) {
  const rows = [], unsure = [], unused = [];
  const vendor = kind === 'invoices' ? vendorIn(items, known.vendors || []) : null;
  const words = items.filter((x) => x.t === 'word').map((x) => x.w);
  const area = kind === 'counts' ? (words.includes('bar') ? 'Bar' : words.includes('kitchen') ? 'Kitchen' : null) : null;
  const firstDay = items.find((x) => x.t === 'day');
  const oneReason = kind === 'waste' ? (() => { const r = [...new Set(words.map((w) => REASON_OF[w]).filter(Boolean))]; return r.length === 1 ? r[0] : null; })() : null;
  mergePacks(chunks(items)).forEach((said0) => {
    // Pack math first: its own numbers are used up, the outer count stays as the quantity.
    const pk = kind === 'counts' || kind === 'waste' ? packOf(said0) : null;
    const chunk = pk ? said0.filter((_, i) => !pk.drop.has(i)) : said0;
    const nums = chunk.map((x, k) => (x.t === 'num' ? k : -1)).filter((k) => k >= 0);
    if (!nums.length) {
      // "Threw out 4 pounds of salmon, it spoiled": a reason said after the line belongs to it.
      const r = kind === 'waste' && rows.length ? chunk.map((x) => (x.t === 'word' ? REASON_OF[x.w] : null)).find(Boolean) : null;
      const prev = rows[rows.length - 1];
      if (r && prev && !prev.reason) {
        prev.reason = r;
        const at = unsure.findIndex((u) => u.row === rows.length && u.k === 'reason');
        if (at >= 0) unsure.splice(at, 1);
      }
      return;
    }
    const qtyAt = pk ? chunk.indexOf(pk.outerTok) : nums.find((k) => { const p = chunk[k - 1]; return !chunk[k].money && !(p && p.t === 'word' && ['at', 'for'].includes(p.w)) && p?.sym !== '@'; });
    const price = kind === 'invoices' ? priceOf(chunk, qtyAt) : null;
    const qtyIdx = qtyAt != null && (!price || price.k !== qtyAt) ? qtyAt : null;
    const qty = qtyIdx != null ? chunk[qtyIdx] : null;
    // The unit: a unit word right after the quantity ("6 cases"), else the price's ("a pound").
    const after = qtyIdx != null ? chunk[qtyIdx + 1] : null;
    let unit = after?.t === 'word' && UNIT_OF[after.w] ? UNIT_OF[after.w] : null;
    if (!unit && qty) { const before = chunk[qtyIdx - 1]; if (before?.t === 'word' && UNIT_OF[before.w] && kind !== 'invoices') unit = UNIT_OF[before.w]; }
    if (!unit && price?.per) unit = price.per;
    let reason = null;
    // Name words: not a stop word, unit, reason, or the supplier said with "from".
    const isName = (x, k) => {
      if (!x || x.t !== 'word') return false;
      if (kind === 'waste' && REASON_OF[x.w]) return false;
      if (STOP.has(x.w) || FILLERS.has(x.w) || UNIT_OF[x.w]) return false;
      if (vendor && wordsOf(vendor.name).includes(sing(x.w)) && chunk.some((y) => y.t === 'word' && y.w === 'from')) return false;
      return !(x.w === 'went' || (x.w === 'sent' && chunk[k + 1]?.w === 'back'));
    };
    chunk.forEach((x) => { if (x.t === 'word' && kind === 'waste' && REASON_OF[x.w]) reason = reason || REASON_OF[x.w]; });
    // The item is the words next to its quantity: after it ("4 lb salmon", "6 cases of romaine"), else before it ("salmon 14 pounds").
    let nameWords = [];
    if (qtyIdx != null) {
      let k = qtyIdx + 1;
      while (chunk[k]?.t === 'word' && (UNIT_OF[chunk[k].w] || chunk[k].w === 'of' || chunk[k].w === 'the')) k++;
      for (; isName(chunk[k], k); k++) nameWords.push(chunk[k].raw);
      if (!nameWords.length) {
        k = qtyIdx - 1;
        while (chunk[k]?.t === 'word' && UNIT_OF[chunk[k].w]) k--;
        for (; isName(chunk[k], k) && nameWords.length < 4; k--) nameWords.unshift(chunk[k].raw);
      }
    } else chunk.forEach((x, k) => { if (isName(x, k)) nameWords.push(x.raw); });
    // Drop a supplier's name said in the line from the item ("romaine from sysco").
    const said = nameWords.join(' ').replace(/\b(back|night)\b/gi, '').trim();
    if (!said) { chunk.filter((x) => x.t === 'num').forEach((x) => unused.push(x.raw)); return; }
    const list = kind === 'invoices' ? known.invoiceItems || [] : known.items || [];
    const m = matchName(said, list);
    const row = {}, why = {};
    row.item = m.name; if (m.why) why.item = m.why;
    const rough = {};
    if (qty?.about) rough[kind === 'counts' ? 'close' : 'qty'] = true;
    if (price?.about) rough.unit_price = true;
    const qWhy = qty ? [qty.about ? 'You said “about”. Put the exact figure in if you have it.' : null, qty.fixed ? 'You changed this while talking. Check it’s the right one.' : null].filter(Boolean).join(' ') : '';
    if (kind === 'invoices') {
      if (vendor) { row.vendor = vendor.name; if (vendor.why) why.vendor = vendor.why; }
      if (unit) row.unit = unit;
      if (qty) { row.qty = money2(qty.value); if (qWhy) why.qty = qWhy; } else why.qty = 'I didn’t hear how many. Fill it in.';
      if (price) {
        if (price.total && qty && qty.value > 0) {
          row.unit_price = money2(price.value / qty.value);
          why.unit_price = `Worked out from the $${money2(price.value)} total you said, for ${money2(qty.value)}${unit ? ` ${unit}` : ''}. Put the price per ${unit || 'unit'} from the invoice if it differs.`;
        } else {
          row.unit_price = money2(price.value);
          const pw = [price.about ? 'You said “about”.' : null, price.fixed ? 'You changed this while talking.' : null, price.total ? 'Said as a total, but I didn’t hear how many.' : null].filter(Boolean);
          if (pw.length) why.unit_price = pw.join(' ');
        }
      } else why.unit_price = 'I didn’t hear a price. Fill it in from the invoice.';
      if (!unit) why.unit = 'No unit said (lb, case, each). Add it so a pack-size change isn’t read as a price change.';
      if (firstDay) row.date = firstDay.date;
    } else if (kind === 'counts') {
      if (qty) { row.close = money2(qty.value); if (qWhy) why.close = qWhy; } else why.close = 'I didn’t hear how many are on hand.';
      if (unit) row.unit = unit;
      if (area) row.area = area;
    } else {
      if (qty) { row.qty = money2(qty.value); if (qWhy) why.qty = qWhy; } else why.qty = 'I didn’t hear how much.';
      row.reason = reason || oneReason || '';
      if (!row.reason) why.reason = 'I didn’t hear why. Pick a reason.';
      else if (!reason) why.reason = 'You said this once for the whole list. Check it fits this item.';
      row.date = firstDay?.date || today;
      if (!firstDay) why.date = 'You didn’t say the day, so this is today.';
    }
    // Packs: placed in the unit this room counts the item in, with the sum shown and asked about.
    let pack = null;
    const qk = kind === 'counts' ? 'close' : 'qty';
    const mine = known.units?.[String(row.item || '').toLowerCase()];
    const roomUnit = mine ? UNIT_OF[String(mine).toLowerCase()] || String(mine).toLowerCase() : null;
    if (!pk && (kind === 'counts' || kind === 'waste') && OUTER.has(row.unit) && roomUnit && roomUnit !== row.unit && row[qk] && !OUTER.has(roomUnit)) {
      // "3 cases of Coke" where Coke is counted in cans: ask the case size rather than save cases into a cans row.
      why[qk] = `You count ${row.item} in ${unitWords(roomUnit, 2)}. How many come in a ${row.unit}?`;
      pack = { n: Number(row[qk]), outerUnit: row.unit, size: null, loose: 0, total: null, inner: roomUnit, kept: false };
    }
    if (pk && kind !== 'invoices') {
      if (pk.size != null) {
        const total = pk.n * pk.size + (pk.loose || 0);
        const innerUnit = pk.inner || (roomUnit && roomUnit !== pk.outerUnit ? roomUnit : 'each');
        const said = `${pk.n} ${unitWords(pk.outerUnit, pk.n)} of ${pk.size}${pk.loose ? ` and ${pk.loose} ${unitWords(innerUnit, pk.loose)}` : ''}`;
        if (roomUnit === pk.outerUnit) {
          row[qk] = money2(pk.n + (pk.loose || 0) / pk.size); row.unit = pk.outerUnit;
          why[qk] = `${said}: kept in ${unitWords(pk.outerUnit, 2)}, the way you count ${row.item}.`;
        } else {
          row[qk] = money2(total); row.unit = innerUnit;
          why[qk] = `${pk.n} ${unitWords(pk.outerUnit, pk.n)} × ${pk.size}${pk.loose ? ` + ${pk.loose}` : ''} = ${total} ${unitWords(innerUnit, total)}.`;
        }
        pack = { n: pk.n, outerUnit: pk.outerUnit, size: pk.size, loose: pk.loose || 0, total, inner: innerUnit, kept: roomUnit === pk.outerUnit };
      } else {
        why[qk] = `How many ${unitWords(pk.inner || 'each', 2)} come in a ${pk.outerUnit}? I need it to add the ${pk.loose} loose.`;
        row.unit = pk.outerUnit;
        pack = { n: pk.n, outerUnit: pk.outerUnit, size: null, loose: pk.loose || 0, total: null, inner: pk.inner || 'each', kept: roomUnit === pk.outerUnit };
      }
    }
    // Other numbers in the line that went nowhere.
    chunk.forEach((x, k) => { if (x.t === 'num' && k !== qtyIdx && k !== price?.k) unused.push(x.raw); });
    rows.push(row);
    Object.entries(why).forEach(([k, w]) => unsure.push({ row: rows.length, k, why: w, ...(rough[k] ? { about: true } : {}), ...(k === 'item' && m.why ? { said } : {}), ...(pack && (k === 'close' || k === 'qty') ? { pack } : {}) }));
  });
  return { rows, unsure, unused };
}

/* ------------------------------------------------------------------ the one entry point */
/**
 * Read what someone said into rows of one kind, for review.
 * @param {string} text what was said or typed
 * @param {{ kind?: string|null, today: string, known?: { items?: string[], invoiceItems?: string[], vendors?: string[] } }} o
 *   today: YYYY-MM-DD on the room's own clock. known: the room's own names, so "salmon" becomes "Salmon fillet".
 * @returns {{ kind: string|null, rows: Record<string,string>[], unsure: { row: number, k: string, why: string }[], unused: string[], heard: string }}
 *   unsure rows count from 1, like the editor's issues.
 */
export function readSpoken(text, { kind = null, today, known = {} } = /** @type {any} */ ({})) {
  const heard = tidy(text);
  const k = kind && SPOKEN_KINDS.includes(kind) ? kind : guessKind(text);
  if (!k) return { kind: null, rows: [], unsure: [], unused: numbersIn(text, today).map(String), heard };
  const items = scan(text, today);
  const r = k === 'days' ? readDays(items, today) : readLines(k, items, today, known);
  // Strings, like a typed row.
  const rows = r.rows.map((row) => Object.fromEntries(Object.entries(row).map(([c, v]) => [c, v == null ? '' : String(v)])));
  return { kind: k, rows, unsure: r.unsure, unused: r.unused, heard };
}

/** What to say, per kind: shown as the example under the mic. */
export const SAY_EXAMPLES = {
  days: 'Yesterday we did 12,400 in sales, 310 covers, labor was 2,150, 96 hours.',
  invoices: 'Sysco invoice: 6 cases of romaine at 32.50 a case, 20 pounds of salmon at 11.80 a pound.',
  counts: 'Salmon 14 pounds, romaine 3 cases, lemons 2 bags.',
  waste: 'Threw out 4 pounds of salmon, it spoiled. Dropped 2 steaks.',
};
