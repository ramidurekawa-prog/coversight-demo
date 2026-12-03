/**
 * The labor consultant: overtime before it happens, paid hours nobody needs,
 * short hours at the rush, the schedule draft waiting for approval, and the
 * wage rules for where the room is. Written to lib/ai/consult/contract.js,
 * in the shape of the purchasing reference. Pure.
 *
 * It reads the room's own records first: the labor line check
 * (lib/ai/playbook.js, the same figures the Labor page and every agent use),
 * the week's services hour by hour (lib/data/page/labour.js, the page's own
 * functions), the plan's labor candidates, the schedule draft and the labor
 * tests. It asks only what the records cannot say and what changes the
 * advice (what matters more right now, promised shifts, the fewest servers
 * the room will run, how far ahead the schedule is posted, who is
 * cross-trained), and never suggests going under the room's minimum.
 *
 * An experienced operator's order of work, written as options: stop the
 * overtime that has not happened yet (prevented, never counted as saved),
 * move hours before adding or cutting them, write shorter shifts into the
 * schedule instead of sending people home on the night, and only then trim.
 * A wage rule is said only where lib/ai/playbook.js has a table for the place,
 * always as a summary to confirm with payroll; where there is no table it
 * names no hour count and no premium, only "check overtime with payroll".
 * Every act is a screen or the existing schedule approval sheet; Sous never
 * changes a schedule.
 *
 * Shorter shifts come out only at a shift's start or end (start a server
 * later, send one home earlier, in the schedule): a spare hour in the middle
 * of a shift is never counted, because taking it out splits the shift. A day
 * with a labor test running is left alone until the test closes. "I don't cut
 * hours" is heard as that: no trims and no shorter shifts, only moves.
 */
import { money } from '../../data/model.js';
import { dayName, dayOfTitle, sampleServices, shortPhrase, weekDays, weekSummary, weekTotals, numWord, listOf } from '../../data/page/labour.js';
import { DINNER_FROM, fencesOf } from '../../data/page/service.js';
import { lineCheck, payRuleCheck, rulesFor } from '../playbook.js';

const low = (s) => String(s || '').toLowerCase();
const first = (name) => String(name || 'Someone').split(' ')[0];
/** A person as the owner knows them: the first name, or the full staff name when someone else on the staff shares it ("Ana B."). */
const named = (d, name) => {
  const f = first(name);
  return (d?.room?.staff || []).some((s) => s.name !== name && first(s.name) === f) ? String(name) : f;
};
/** A check's dollar figure ("$160") as the number it already is. Never a second calculation. */
const valueOf = (v) => (v == null ? null : Number(String(v).replace(/[^0-9.-]/g, '')) || null);
/** The floors the "fewest servers" answer can set, as words a person reads. */
const FLOORS = { f2: 2, f3: 3, f4: 4, f5: 5 };
const LABEL = 'Labor specialist';
/** Dinners the weekend minimum covers when the person gives two ("3 weeknights, 5 on Friday and Saturday"). */
const WEEKEND = new Set(['Fri', 'Sat']);
const WEEKEND_WORDS = /\b(week ?ends?|fri(day)?s?|sat(urday)?s?|busy nights?|big nights?)\b/;
/** "We don't cut hours here": no trims and no shorter shifts, only moves. */
const NOCUT = /\b(no|don'?t|do not|won'?t|will not|can'?t|cannot|never|not)\s+(\w+\s+)?(cut|cutting|trim|trimming)\b|\bno cuts?\b|\b(lose|losing) (my |our |the )?(best |good )?(people|staff|servers|team|crew)\b/;
const NOCUT_NOTE = 'We don\'t cut hours here: we move them instead';
// Said back in the person's terms; not a plain "Got it: ..." echo, so it stays when the choices come up.
const NOCUT_ACK = 'No cutting hours, then. We move them instead.';
/** A shrug to "what matters more": read as both. */
const SHRUG = /\b(idk|dunno|not sure|don'?t know|no idea|whatever|either way|i guess|no preference)\b/;
/** Server counts in a reply ("3 weeknights, 5 on fri and sat"); never a clock time ("after 5 pm"). */
const NUMS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const NUM_RE = /\b([1-9]|one|two|three|four|five|six|seven|eight|nine)\b(?!\s*(am\b|pm\b|o'?clock|:|%|weeks?\b|days?\b|hours?\b))/g;
function numsIn(text) {
  return [...low(text).matchAll(NUM_RE)].map((m) => NUMS[m[1]] ?? Number(m[1])).filter((n) => n >= 1 && n <= 9);
}
/** The floor a typed reply gives: one number, or a weeknight and a weekend one. Two numbers with no weekend word: the higher, to be safe. */
function parseFloor(text) {
  const ns = numsIn(text);
  if (!ns.length) return null;
  const lo = Math.min(...ns);
  const hi = Math.max(...ns);
  if (lo !== hi && WEEKEND_WORDS.test(low(text))) return { low: lo, high: hi };
  return { low: hi, high: hi };
}
/** A quick answer's words for a floor: its own numbers, and never when the reply names a second count (that reply is read as a split). */
const floorWords = (mine) => {
  const all = ['2', 'two', '3', 'three', '4', 'four', '5', 'five', '6', 'six', '7', 'seven', '8', 'eight', '9', 'nine'];
  const others = all.filter((w) => !mine.includes(w));
  const t = '(?!\\s*(am\\b|pm\\b|o\'?clock|:|weeks?\\b|days?\\b|hours?\\b))';
  return [new RegExp(`^(?!.*\\b(${others.join('|')})\\b${t}).*?\\b(${mine.join('|')})\\b${t}`)];
};
const isNocut = (v) => typeof v === 'string' && NOCUT.test(low(v));
/** The person said they don't cut hours: in this conversation, or in the notebook. */
const nocutOf = (slots = {}, ctx = {}) => [slots.promised, slots['promised:text'], slots.floor, slots['floor:text']].some(isNocut)
  || (ctx.notes || []).some((n) => low(n?.text).startsWith(low(NOCUT_NOTE)));
/** Promised shifts are ruled out only by a plain "no"; anything else (a hedge, a refusal, free words) counts as some may be. */
const promisedOf = (slots = {}) => slots.promised != null && slots.promised !== 'no';

const WORDS = [/\blabou?r\b/, /\bstaff(ing|ed)?\b/, /\bschedul/, /\bshifts?\b/, /\bover ?time\b/, /\bot\b/, /\bpayroll\b/, /\bwages?\b/, /\bhours\b/, /\bservers?\b/, /\bcooks?\b/, /\b(meal|rest) breaks?\b/, /\bbreaks\b/, /\bclock(ed)?[ -]?(in|out)s?\b/, /\bsend(ing)? (people |someone |them |staff )?home\b/, /\b(under|over)[ -]?staff/, /\bshort[ -]staffed\b/, /\bhir(e|ing)\b/, /\bfair work ?week\b/, /\bminimum wage\b/, /\btip (credit|pool)/, /\bcrew\b/, /\bcross[ -]?train/];

/** "Are we overstaffed?", "am I short-staffed?": answered first, from the week. */
const BALANCE = /\b(over|under)[ -]?staff|\bshort[ -]?staff|\btoo (many|few) (people|staff|servers|hands)\b|\b(right|properly)[ -]staffed\b|\bstaffed right\b/;

/* ------------------------------------------------------------------ what the records say */

/** The labor line check's own checks, by short id (ot-coming, spare, short, ...). */
function checks(d) {
  const lc = lineCheck('labour', d);
  return Object.fromEntries((lc?.checks || []).map((c) => [c.id.replace(/^labour:/, ''), c]));
}

/** The week hour by hour, from the page's own functions. Sample-shaped rooms only; a room on its own data has none here. */
function week(d) {
  const services = sampleServices(d?.room?.labour);
  if (!services.length) return null;
  const days = weekDays(services);
  return { services, days, totals: weekTotals(days), summary: weekSummary(days) };
}

/** 24-hour clock of an "4 PM" label, or null. */
const hourOf = (label) => { const m = /^(\d{1,2}) (AM|PM)$/.exec(label || ''); if (!m) return null; const h = Number(m[1]) % 12; return m[2] === 'PM' ? h + 12 : h; };

/**
 * The minimum crew in force: the person's answer for dinner (a quick answer,
 * or typed words with one number or a weeknight and a weekend one), else the
 * room's saved fences, else the product's defaults. `weekend` is the dinner
 * minimum on Friday and Saturday.
 */
function floorsOf(ctx = {}, slots = {}) {
  const f = fencesOf(ctx.fences ?? null);
  let said = FLOORS[slots.floor];
  let weekend = said;
  if (said == null && typeof slots.floor === 'string' && !isNocut(slots.floor)) {
    const p = parseFloor(slots.floor);
    if (p) { said = p.low; weekend = p.high; }
  }
  const minDinner = said ?? f.minDinner;
  return { minDinner, weekend: weekend ?? minDinner, minAny: Math.min(f.minAny, said ?? f.minAny), split: (weekend ?? minDinner) !== minDinner, saved: !!ctx.fences };
}

/** The minimum at one hour of one day. */
function floorAt(fl, day, label) {
  const hr = hourOf(label);
  if (hr == null || hr < DINNER_FROM) return fl.minAny;
  return WEEKEND.has(day) ? (fl.weekend ?? fl.minDinner) : fl.minDinner;
}

/** Weekdays with a labor test still running: left alone until the test closes, so its read stays clean. */
function testDays(d) {
  const out = new Set();
  for (const p of d?.proofs || []) {
    if (p.lever !== 'Labour' || p.outcome !== 'testing' || (p.loc && p.loc !== d.id)) continue;
    const day = dayOfTitle(p.title);
    if (day) out.add(day);
  }
  return out;
}

/**
 * Spare server-hours that can come out of one service without splitting a
 * shift and without going under the minimum. The schedule is read as stacked
 * shifts (the top server at an hour is the shortest shift); a shift can lose
 * hours at its start (start later) or its end (go home earlier), never in the
 * middle. Returns what comes out at each end and what is stuck mid-shift.
 */
function edgesOf(svc, fl) {
  const hours = svc.hours;
  const c = hours.map((h) => h.sched);
  const t = hours.map((h) => Math.max(h.need, floorAt(fl, svc.day, h.label)));
  const top = Math.max(0, ...c);
  let late = 0, early = 0, mid = 0;
  const lateAt = new Set(), earlyAt = new Set();
  for (let k = 1; k <= top; k++) {
    let i = 0;
    while (i < c.length) {
      if (c[i] < k) { i++; continue; }
      let j = i;
      while (j + 1 < c.length && c[j + 1] >= k) j++;
      // One shift at level k, hours i..j. Spare where the hour needs fewer than k.
      const spare = (x) => t[x] < k;
      let a = i;
      while (a <= j && spare(a)) { lateAt.add(hours[a].label); a++; late++; }
      if (a <= j) {
        let b = j;
        while (b > a && spare(b)) { earlyAt.add(hours[b].label); b--; early++; }
        for (let x = a; x <= b; x++) if (spare(x)) mid++;
      }
      i = j + 1;
    }
  }
  const order = (set) => hours.map((h) => h.label).filter((l) => set.has(l));
  return { late, early, mid, n: late + early, lateAt: order(lateAt), earlyAt: order(earlyAt) };
}

/** Spare server-hours that can come out of the week's schedule: shift ends only, never under the minimum, never on a day in a test. */
function cuttable(w, fl, skip = new Set()) {
  const out = { n: 0, mid: 0, days: [] };
  if (!w) return out;
  for (const svc of w.services) {
    if (skip.has(svc.day)) continue;
    const e = edgesOf(svc, fl);
    out.n += e.n;
    out.mid += e.mid;
    if (e.n) out.days.push({ day: svc.day, ...e });
  }
  return out;
}

/** Spare server-hours on days with no test running: what a move can take from. */
const spareOutside = (w, skip) => (w ? w.days.filter((x) => x.svc && !skip.has(x.day)).reduce((a, x) => a + (x.cov?.spare || 0), 0) : 0);
/** The shortest service on a day with no test running. */
const shortestOutside = (w, skip) => (w ? [...w.days].filter((x) => x.svc && !skip.has(x.day) && x.cov?.short).sort((a, b) => b.cov.short - a.cov.short)[0] || null : null);
/** "Tuesday is in a test until it closes, so I left it alone." */
const testNote = (days) => (days.length ? `${listOf(days.map(dayName))} ${days.length === 1 ? 'is' : 'are'} in a test until it closes, so I left ${days.length === 1 ? 'it' : 'them'} alone.` : '');

/** The plan's labor candidates (the same ones the Labor page and the plan show). */
const candidates = (d) => (d?.plan?.sorted || d?.candidates || []).filter((c) => c.lever === 'Labour');
/** People tracking past the weekly overtime line this week, from the staff file. */
const heading = (d) => { const law = rulesFor(d?.profile); return (d?.room?.staff || []).filter((s) => s.projected > law.weekly); };
const staleFeed = (d) => (d?.feeds || []).find((f) => f.name === '7shifts' && f.state === 'stale') || null;
const draftOf = (d) => { const dr = d?.draft?.approval ? d.draft : d?.room?.labour?.draft; return dr?.approval && dr.note ? dr : null; };
/** The candidate the schedule draft carries out: the same weekday, not an overtime move. */
const draftCand = (d) => { const dr = draftOf(d); const day = dr && (dayOfTitle(dr.day) || dayOfTitle(dr.note)); return day ? candidates(d).find((c) => !c.prevent && dayOfTitle(c.title) === day) || null : null; };
/** Hours named in a title ("3–5 pm") as 24-hour clock, end exclusive, or null. */
function hoursIn(title) {
  const m = /(\d{1,2})\s*[–-]\s*(\d{1,2})\s*(am|pm)/i.exec(title || '');
  if (!m) return null;
  const pm = /pm/i.test(m[3]);
  const to24 = (h) => (pm && h < 12 ? h + 12 : h);
  return { from: to24(Number(m[1]) % 12), to: to24(Number(m[2]) % 12) };
}

/** A trim the plan suggests that would take the floor under the minimum, or would cut promised shifts. */
function trimBlocked(c, w, fl) {
  const day = dayOfTitle(c.title);
  const span = hoursIn(c.title);
  const svc = w?.services.find((s) => s.day === day);
  if (!svc || !span) return null;
  const hit = svc.hours.filter((h) => { const hr = hourOf(h.label); return hr != null && hr >= span.from && hr < span.to; });
  if (!hit.length) return null;
  return hit.some((h) => h.sched - 1 < floorAt(fl, svc.day, h.label)) ? 'floor' : 'ok';
}

/** The pay rules a schedule change has to clear, as one line for an option, or the payroll note where there is no table. */
function rulesLine(d) {
  const pr = payRuleCheck(d?.profile || {}, {});
  if (!pr.known) return 'There is no pay-rule table for where you are, so check the change with payroll first.';
  const law = rulesFor(d.profile);
  return `In ${law.where}, overtime starts after ${law.weekly} hours a week${law.daily ? ` or ${law.daily} in a day` : ''}. That is a summary: confirm with payroll.`;
}

/** The overtime line said only where lib/ai/playbook.js has a table for the place, always as a summary; else the payroll note with no hour count. */
const otRule = (law) => (law.known ? `Overtime starts after ${law.weekly} hours a week here. That is a summary: confirm with payroll.` : 'There is no pay-rule table for where you are, so check overtime with payroll.');
const SUMMARY = 'That is a summary: confirm with payroll.';

/** Someone in the same role with room this week, the way the labor line check finds them. */
function cover(d, s, law) {
  return (d?.room?.staff || []).find((x) => x !== s && x.role === s.role && !x.projected && x.hours > 0 && x.hours < law.weekly - 4) || null;
}

/* ------------------------------------------------------------------ the consultant */

// The Labor page's route id (an old code key, not copy).
const LABOR_PAGE = 'labour';

export const labor = {
  area: 'labor',
  page: 'labour',
  topics: ['labor', 'service', 'today'],
  name: 'labor',

  matches(message) {
    const q = low(message);
    const hits = WORDS.filter((w) => w.test(q)).length;
    return Math.min(1, hits * 0.5 + (/\bsav(e|ing)\b|\bcut (my |our )?costs?\b/.test(q) && hits ? 0.25 : 0));
  },

  /** The records behind every figure this consultant says. Each comes from the room, the page's own functions or the saved fences. */
  facts(d, ctx = {}) {
    const out = [];
    const put = (id, text, claim = null) => out.push({ id: `labor:${id}`, topic: 'labor', label: LABEL, go: 'labour', text, ...(claim ? { claim } : {}) });
    const name = d?.profile?.short || d?.profile?.name || 'this room';
    const w = week(d);
    if (w) {
      const s = w.summary;
      const short = s.shortage ? ` ${s.shortage.svc.label} is the shortest: ${shortPhrase(s.shortage.cov.shortAt)}.` : '';
      const spare = s.excess ? ` ${s.excess.svc.label} has the most spare: ${s.excess.cov.spare} server-hours, at ${listOf(s.excess.cov.spareAt.map((x) => x.label))}.` : '';
      put('week', `Across the week's services, ${name}'s schedule is ${w.totals.short} server-hours short of what the covers need and ${w.totals.spare} server-hours over.${short}${spare}`, 'obs');
      if (w.totals.spare > 0) {
        const fl = floorsOf(ctx);
        const skip = testDays(d);
        const held = [...skip].filter((x) => w.services.some((s) => s.day === x));
        const floors = [...new Set([2, 3, 4, 5, 6, 7, fl.minDinner])];
        for (const n of floors) {
          const k = cuttable(w, { minDinner: n, weekend: n, minAny: Math.min(fl.minAny, n) }, skip);
          const where = k.days.map((x) => `${dayName(x.day)}${x.lateAt.length ? `, start later at ${listOf(x.lateAt)}` : ''}${x.earlyAt.length ? `, home earlier at ${listOf(x.earlyAt)}` : ''}`).join('; ');
          put(`floor:${n}`, `Keeping at least ${n} servers at dinner and ${Math.min(fl.minAny, n)} at other times, ${k.n} of the ${w.totals.spare} spare server-hours can come out of the schedule by starting a server later or sending one home earlier${where ? `: ${where}` : ''}.${k.mid ? ` ${k.mid} more sit in the middle of a shift and only come out by splitting it.` : ''}${held.length ? ` ${testNote(held)}` : ''}`);
        }
      }
    }
    if (ctx.fences) { const f = fencesOf(ctx.fences); put('fences', `${name}'s saved minimum is ${f.minDinner} servers at dinner and ${f.minAny} at other times.`); }
    const law = rulesFor(d?.profile);
    for (const s of heading(d)) put(`ot:${first(s.name)}`, `${s.name} (${low(s.role)}) has worked ${s.hours} hours so far this week and is tracking to ${s.projected}. ${otRule(law)}`, 'obs');
    for (const c of candidates(d)) put(`cand:${c.id}`, `${c.title}. Worth ${money(Math.round(c.value || 0))} a week${c.prevent ? ' this week, prevented cost' : ''}. ${c.why || ''}`.trim(), c.claim || 'est');
    const dr = draftOf(d);
    if (dr) put('draft', `Next week's schedule draft is waiting for approval. ${dr.note}`);
    for (const p of (d?.proofs || []).filter((x) => x.lever === 'Labour' && (!x.loc || x.loc === d.id))) {
      put(`proof:${p.id}`, `Labor test "${p.title}": ${p.outcome}${p.outcome === 'verified' && p.bookable ? `, holding ${money(p.bookable)} a week` : ''}${p.held ? ` (${p.held})` : ''}.`, p.outcome === 'verified' ? 'book' : null);
    }
    const late = staleFeed(d);
    if (late) put('feed', `${late.name} last updated ${late.last}, so the schedule here may not be who is actually on.`);
    const pr = payRuleCheck(d?.profile || {}, {});
    put('rules', pr.known ? `${pr.rules.map((r) => `${r.name}: ${r.text}`).join(' ')} ${pr.caveat}` : pr.caveat);
    return out;
  },

  diagnose(d, ctx = {}) {
    const ck = checks(d);
    const w = week(d);
    const findings = [];
    const late = staleFeed(d);
    const hold = late ? ` ${late.name} last updated ${late.last}, so check who is on first.` : '';
    const law0 = rulesFor(d?.profile);
    const ot = ck['ot-coming'];
    if (ot?.status === 'found') {
      const coming = heading(d);
      // Two people with the same first name: the owner hears which one.
      let say = ot.say;
      for (const s of coming) { const nm = named(d, s.name); if (nm !== first(s.name)) say = say.replace(new RegExp(`\\b${first(s.name)}\\b`), nm); }
      // The line check's text names the overtime line; with no table for the place, only who is tracking where, and the payroll note.
      const text = law0.known ? `${ot.text} ${SUMMARY}` : `${listOf(coming.map((s) => `${named(d, s.name)} is tracking to ${s.projected} hours`))} this week. ${otRule(law0)}`;
      findings.push({ id: 'ot', title: 'Overtime about to happen', say, detail: `${text} This is prevented cost, so it is never counted as saved.${hold}`, stake: { value: valueOf(ot.value), unit: 'this week', claim: ot.claim || 'obs' }, cites: ['labour'] });
    }
    // "Are we overstaffed?": answered first, from the week, because the answer changes everything.
    if (w && BALANCE.test(low(ctx.heard)) && (w.totals.short || w.totals.spare)) {
      const { short: sh, spare: sp } = w.totals;
      const under = /\b(under|short)[ -]?staff|\btoo few\b/.test(low(ctx.heard));
      const both = `${sh} server-hours short at the rush and ${sp} over on quiet nights`;
      const say = sh > sp
        ? (under ? `Yes, at the rush: you are ${both}. Move hours before you add any.` : `Not overall: you are ${both}. Move hours before you cut any.`)
        : sp > sh
          ? (under ? `Not overall: you are ${both}. Take out the quiet hours first.` : `Yes, on quiet nights: you are ${both}. Take out the quiet hours first.`)
          : `About even: you are ${both}. Move hours before you cut any.`;
      findings.push({ id: 'balance', title: 'Overstaffed or short', say, detail: `Read from the week's services, hour by hour, against the covers. ${sh > sp ? 'Cutting while you are short at the rush loses guests.' : 'Spare hours on quiet nights are the first to come out, in the schedule.'}`, cites: ['labour'] });
    }
    const spare = ck.spare;
    if (spare?.status === 'found') findings.push({ id: 'spare', title: 'Paid hours with nobody to serve', say: spare.say, detail: `${spare.text} ${spare.how}`, stake: { value: valueOf(spare.value), unit: 'a week', claim: spare.claim || 'est' }, cites: ['labour'] });
    const short = ck.short;
    if (short?.status === 'found') {
      const s = w?.summary?.shortage;
      findings.push({ id: 'short', title: 'Short at the rush', say: short.say, detail: `${s ? `${s.svc.label} is the shortest: ${shortPhrase(s.cov.shortAt)}. ` : ''}${short.how} What a short hour costs in lost guests is not measured yet, so I put no figure on it.`, cites: ['labour', 'service'] });
    }
    const worked = ck['ot-worked'];
    if (worked?.status === 'found') findings.push({ id: 'ot-worked', title: worked.name, say: worked.say, detail: `${worked.text} ${worked.how}`, stake: { value: valueOf(worked.value), unit: 'a week', claim: worked.claim || 'est' }, cites: ['labour'] });
    const rate = ck.rate;
    if (rate?.status === 'found') findings.push({ id: 'rate', title: rate.name, say: 'Labor took a bigger share of sales than usual last week. Look at sales first: the same schedule on a slower week does this.', detail: `${rate.text} ${rate.how}`, stake: { value: valueOf(rate.value), unit: 'last week', claim: rate.claim || 'obs' }, cites: ['labour'] });
    const dr = draftOf(d);
    if (dr) findings.push({ id: 'draft', title: 'A schedule draft is waiting', say: 'Next week\'s schedule draft is ready for you to review. Nothing changes until you approve it.', detail: dr.note, cites: ['labour'] });
    for (const p of (d?.proofs || []).filter((x) => x.lever === 'Labour' && x.outcome === 'verified' && x.bookable > 0 && (!x.loc || x.loc === d.id)).slice(0, 1)) {
      findings.push({ id: `proof:${p.id}`, title: 'A labor change that held', say: `${p.title} held up in a test. It is worth ${money(p.bookable)} a week, verified.`, detail: `Held ${p.held}. That is the kind of change that works here.`, stake: { value: p.bookable, unit: 'a week', claim: 'book' }, cites: ['proof'] });
    }
    if (late) findings.push({ id: 'feed', title: `${late.name} is behind`, say: `${late.name} last updated ${late.last}. Check who is actually on before you change a shift.`, cites: ['sources'], needs: `${late.name} brought up to date` });

    // What it cannot check yet: the rules that need punches, and the rest the room has not shared.
    const needs = [];
    const lawNeeds = Object.values(ck).filter((c) => c.status === 'needs');
    lawNeeds.forEach((c) => { if (c.needs && !needs.includes(c.needs)) needs.push(c.needs); });
    if (late) needs.push(`${late.name} brought up to date`);
    if (!w && (d?.room?.staff || []).some((s) => s.hours > 0)) needs.push('Guests and servers by hour, to check the schedule against the covers');
    const law = rulesFor(d?.profile);
    if (ck.hours) findings.push({ id: 'hours', title: 'No hours on file', say: 'I can\'t see any hours or wages yet, so I can\'t check labor. Add your time entries and I will.', cites: ['inputs'], needs: ck.hours.needs });
    else if (!law.known) findings.push({ id: 'place', title: 'No pay rules for where you are', say: 'I don\'t have pay rules for where you are. Tell me the state and city, and check every change with payroll.', cites: ['labour'], needs: 'The state and city this room is in' });
    else if (ck.breaks || ck['daily-ot']) findings.push({ id: 'rules', title: 'Breaks and daily overtime', say: `Missed breaks and overtime by the day are the usual wage claims in ${law.where}. I need your clock-in and out times to check them.`, detail: `${[ck.breaks?.rule, ck['daily-ot']?.rule].filter(Boolean).join(' ')}`, cites: ['labour'], needs: 'Clock-in and clock-out times by day, with break punches' });

    const lead = findings.find((f) => f.id === 'balance') || findings.find((f) => f.id === 'ot')
      || findings.filter((f) => f.stake && f.id !== 'ot-worked' && !f.id.startsWith('proof:')).sort((a, b) => b.stake.value - a.stake.value)[0]
      || findings.find((f) => f.id === 'short') || findings[0] || null;
    const rest = findings.filter((f) => f !== lead).sort((a, b) => (b.stake ? 1 : 0) - (a.stake ? 1 : 0) || (b.stake?.value || 0) - (a.stake?.value || 0));
    const acting = findings.some((f) => ['ot', 'spare', 'short', 'ot-worked', 'rate', 'balance'].includes(f.id));
    return { findings: lead ? [lead, ...rest] : [], lead, clear: !acting, needs };
  },

  questions(d, ctx = {}, slots = {}) {
    const w = week(d);
    const law = rulesFor(d?.profile);
    const spare = (w?.totals.spare || 0) > 0;
    const short = (w?.totals.short || 0) > 0;
    const trims = candidates(d).some((c) => !c.prevent && /^trim\b/i.test(c.title));
    const nocut = nocutOf(slots, ctx);
    const fl = floorsOf(ctx, {});
    const all = [
      {
        id: 'aim', ask: 'What matters more to you right now: a smaller labor bill, or better service at the rush?',
        why: 'It decides which fix comes first: taking out hours nobody needs, or putting people where guests are waiting.',
        example: 'Do you want to spend less on pay, or have more hands when it gets busy?',
        answers: [{ id: 'cost', label: 'A smaller labor bill', words: [/\b(cost|costs|money|cheaper|save|saving|bill|spend|smaller|lower|cut)\b/] }, { id: 'service', label: 'Better service', words: [/\b(service|guests?|rush|peak|turns?|busy|faster|wait(ing)?)\b/] }, { id: 'both', label: 'Both', words: [/\bboth\b/, /\b(equal(ly)?|same|either)\b/, SHRUG] }],
        free: true, skipIf: !(spare && short),
        // A shrug or words that name neither are heard as both, and said so; recommend() reads anything but cost or service as both.
        ack: (a, text) => (!a || (a === 'both' && !/\bboth\b/.test(low(text)) && SHRUG.test(low(text))) ? 'OK, I will weigh both.' : null),
      },
      {
        id: 'notice', ask: 'How far ahead do you post the schedule?',
        why: law.fairWorkweek ? `${law.city}'s schedule rules can owe extra pay for late changes, so a posted schedule changes what we can move this week.` : 'It decides whether we change this week or fix it in the next schedule.',
        example: 'When people see next week\'s schedule, how many days or weeks before is that?',
        answers: [{ id: 'two', label: 'Two weeks or more', words: [/\b(two|three|2|3) weeks?\b/, /\bfortnight\b/] }, { id: 'one', label: 'About a week', words: [/\b(one|a|1) week\b/, /\bweekly\b/, /\bseven days\b/] }, { id: 'late', label: 'A few days or less', words: [/\b(few|couple( of)?|two|three|four|2|3|4) days\b/, /\blast minute\b/, /\bday before\b/, /\bdays?\b/] }],
        free: true, lasting: true, skipIf: !law.fairWorkweek,
        note: (a) => (a === 'two' ? 'We post the schedule two weeks ahead' : a === 'one' ? 'We post the schedule about a week ahead' : a === 'late' ? 'We post the schedule a few days ahead' : null),
      },
      {
        id: 'promised', ask: 'Are any shifts promised to someone, like set hours or a guaranteed shift?',
        why: 'A promised shift should not be the one we trim. If some are, we move hours instead of cutting them.',
        example: 'Does anyone have hours you have told them you will not cut?',
        // A plain "no" only: "no, I can't cut hours" is a stance, not "nothing is promised".
        answers: [{ id: 'yes', label: 'Yes, some are', words: [/^(yes|yeah|yep|some|a few)\b/, /\b(promised|guaranteed|set hours|union|contract|a couple|some of them)\b/] }, { id: 'no', label: 'No', words: [/^(no|nope|nah|none)\b(?!.*\b(cut|cuts|cutting|trim|trimming|lose|losing)\b)/, /\bnot (really|promised)\b(?!.*\b(cut|cuts|cutting|trim|trimming)\b)/] }, { id: 'unsure', label: 'Not sure', words: [/\b(not sure|don'?t know|no idea|maybe|unsure|check|kinda|kind of|sort of|depends)\b/] }],
        free: true, lasting: true, skipIf: !(spare || trims),
        note: (a, text) => (a === 'yes' ? 'Some of our shifts are promised to people' : a === 'no' ? 'No shifts here are promised or guaranteed' : !a && isNocut(text) ? NOCUT_NOTE : null),
        ack: (a, text) => (isNocut(text) ? NOCUT_ACK : !a ? 'OK, I will treat that as not sure, so I will not cut anyone\'s shift without asking.' : null),
      },
      {
        id: 'floor', ask: 'What is the fewest servers you will ever run dinner with?',
        why: 'I never suggest going under your minimum. It decides which spare hours can really come out.',
        example: 'On your slowest dinner, how many servers do you keep on no matter what?',
        // Typed words are read too: one number, a weeknight and a weekend one, "I don't cut hours", or anything else (then the usual minimum stays).
        answers: [{ id: 'f2', label: 'Two', words: floorWords(['two', '2']) }, { id: 'f3', label: 'Three', words: floorWords(['three', '3']) }, { id: 'f4', label: 'Four', words: floorWords(['four', '4']) }, { id: 'f5', label: 'Five or more', words: floorWords(['five', '5', 'six', '6', 'seven', '7', 'eight', '8', 'nine', '9']) }],
        free: true, lasting: true, skipIf: !spare || !!ctx.fences || nocut,
        note: (a, text) => {
          if (FLOORS[a]) return `We never run dinner with fewer than ${numWord(FLOORS[a])} servers`;
          if (isNocut(text)) return NOCUT_NOTE;
          const p = parseFloor(text);
          if (!p) return null;
          return p.low === p.high ? `We never run dinner with fewer than ${numWord(p.low)} servers` : `On weeknights we run dinner with at least ${numWord(p.low)} servers, and ${numWord(p.high)} on Friday and Saturday`;
        },
        ack: (a, text) => {
          if (isNocut(text)) return NOCUT_ACK;
          if (FLOORS[a]) return null;
          const p = parseFloor(text);
          if (p && p.low !== p.high) return `So ${numWord(p.low)} on weeknights and ${numWord(p.high)} on Friday and Saturday.`;
          if (p) return `Got it: never fewer than ${numWord(p.low)} servers at dinner.`;
          return `OK, I will keep at least ${numWord(fl.minDinner)} servers at dinner for now.`;
        },
      },
      {
        id: 'cross', ask: 'Can anyone cover another role at the rush, like a busser who can serve?',
        why: 'A cross-trained person can cover a short hour without adding a shift.',
        example: 'If it gets busy, is there someone who can jump in to serve, even if it is not their usual job?',
        answers: [{ id: 'yes', label: 'Yes, a few can', words: [/^(yes|yeah|yep|sure|a few|some)\b/, /\b(can|trained|cover)\b/] }, { id: 'no', label: 'Not yet', words: [/^(no|nope|nah|not)\b/, /\b(nobody|no one|none)\b/] }],
        free: true, lasting: true, skipIf: !short,
        note: (a) => (a === 'yes' ? 'Some of our team can cover another role at the rush' : a === 'no' ? 'Nobody here is cross-trained yet' : null),
      },
    ];
    // Schedule notice is asked only where a schedule-notice rule is on file; it then comes right after the aim.
    return all.filter((q) => !q.skipIf);
  },

  options(d, ctx = {}, slots = {}) {
    const ck = checks(d);
    const w = week(d);
    const law = rulesFor(d?.profile);
    const fl = floorsOf(ctx, slots);
    const late = staleFeed(d);
    const hold = late ? ` ${late.name} last updated ${late.last}, so check who is on first.` : '';
    const rules = rulesLine(d);
    const fwLate = !!law.fairWorkweek && slots.notice === 'two';
    // Promised shifts are ruled out only by a plain "no"; a hedge or free words count as some may be.
    const promised = promisedOf(slots);
    const nocut = nocutOf(slots, ctx);
    const skip = testDays(d);
    const held = w ? [...skip].filter((x) => w.services.some((s) => s.day === x)) : [];
    const out = [];

    // 1. Overtime that has not happened yet: the cheapest certain fix, and nobody loses their week.
    const coming = heading(d);
    const otCand = candidates(d).find((c) => c.prevent && c.value > 0);
    if (coming.length && (otCand || ck['ot-coming']?.status === 'found')) {
      const who = otCand?.who || coming[0].name;
      const s = (d?.room?.staff || []).find((x) => x.name === who) || coming[0];
      const nm = named(d, who);
      const to = s ? cover(d, s, law) : null;
      const role = s?.role ? `${low(s.role)} ` : '';
      const value = otCand ? otCand.value : valueOf(ck['ot-coming'].value);
      out.push({
        id: 'ot', title: otCand ? otCand.title : ck['ot-coming'].do,
        say: `Give ${nm}'s extra ${role}hours to ${to ? named(d, to.name) : 'someone in the same role'}${law.known ? `, who is under ${law.weekly},` : ''} before the shift is worked.`,
        tradeoff: `${fwLate ? `${law.city}'s schedule rules can owe extra pay for changing a posted schedule. ` : ''}It is prevented cost, so it never counts as saved. ${rules}`,
        stake: { value, unit: 'this week', claim: otCand?.claim || 'obs' }, effort: 'a few minutes',
        risk: { level: fwLate ? 'medium' : 'low', why: `${fwLate ? 'A change to a posted schedule can owe extra pay.' : 'The hours still get worked; only who works them changes.'}${hold}` },
        act: otCand ? { kind: 'go', page: 'finding', goId: otCand.id } : { kind: 'check', page: 'labour', id: 'labour:ot-coming' },
        proves: law.known ? `${nm}'s clock-ins finish the week at ${law.weekly} hours or under.` : `${nm}'s clock-ins finish the week with no overtime, as your payroll counts it.`, testable: true,
        chosen: { kind: 'ot', item: who, fw: fwLate },
      });
    }

    // 2. The schedule draft: the existing approval sheet.
    const dr = draftOf(d);
    if (dr) {
      const c = draftCand(d);
      // A draft that adds hours raises the bill now; only the covers it wins back are modeled.
      const adds = Number.isFinite(dr.net) ? dr.net > 0 : (!!c && !/^trim\b/i.test(c.title));
      const costly = adds && slots.aim === 'cost';
      out.push({
        id: 'draft', title: 'Approve next week\'s schedule draft',
        say: dr.note,
        tradeoff: `${adds ? 'It adds pay now, and the covers it wins back are modeled. ' : ''}It is a draft, so nothing is published until you approve it. ${c && c.value > 0 ? (adds ? 'The gain stays modeled until a test measures it.' : 'The gain is modeled until a test measures it.') : 'Check it against who is free that week.'} ${rules}`,
        ...(c && c.value > 0 ? { stake: { value: c.value, unit: 'a week', claim: c.claim || 'mod' } } : {}),
        effort: 'a few minutes', risk: { level: costly ? 'medium' : 'low', why: `${costly ? 'You want a smaller bill, and this adds pay before the gain is proven.' : 'You see every change on the sheet before it goes out.'}${hold}` },
        act: { kind: 'approve', id: dr.approval },
        proves: 'Next week\'s clock-ins show the change on the night. A test on the Labor page can measure what it earns.', testable: true,
        chosen: { kind: 'draft', approval: dr.approval, ...(w ? { before: w.totals.short } : {}) },
      });
    }

    // 3. Move before you add: spare hours on quiet nights to the rush, at no extra pay. Never from or to a day in a test.
    const s3 = shortestOutside(w, skip);
    if (w && s3 && spareOutside(w, skip) > 0) {
      out.push({
        id: 'move', title: `Move spare hours to ${s3.svc.label}`,
        say: `Take the hours nobody needs on quiet nights and put them where you are short.${slots.cross === 'yes' ? ' Start with someone cross-trained.' : ''}`,
        tradeoff: `No extra pay, but some people's nights change. What a short hour costs in lost guests is not measured yet, so I put no figure on it.${held.length ? ` ${testNote(held)}` : ''}`,
        effort: 'this week', risk: { level: 'low', why: `The total hours stay the same.${hold}` },
        act: { kind: 'go', page: LABOR_PAGE },
        proves: 'The next weeks of clock-ins against covers show fewer short hours at the rush.', testable: true,
        chosen: { kind: 'short', before: w.totals.short },
      });
    }

    // 4. Write shorter shifts into the schedule: only at a shift's start or end, never under the minimum,
    // never on a day in a test, never by sending people home on the night, and never for someone who does not cut hours.
    const spareChk = ck.spare;
    if (w && w.totals.spare > 0 && spareChk?.status === 'found' && !nocut) {
      const cut = cuttable(w, fl, skip);
      const k = cut.n;
      const value = valueOf(spareChk.value);
      if (k > 0 && value) {
        const lateDays = cut.days.filter((x) => x.late).map((x) => dayName(x.day));
        const earlyDays = cut.days.filter((x) => x.early).map((x) => dayName(x.day));
        const how = [lateDays.length ? `start a server later on ${listOf(lateDays)}` : '', earlyDays.length ? `send one home earlier on ${listOf(earlyDays)}` : ''].filter(Boolean).join(' and ');
        // The count is said only where the records carry it: a single minimum (a weeknight and weekend one is in the stake alone).
        const count = fl.split ? '' : `, so ${k} of the ${w.totals.spare} spare server-hours come out`;
        out.push({
          id: 'stagger', title: 'Write shorter shifts where nobody needs serving',
          say: `${how.charAt(0).toUpperCase()}${how.slice(1)}${count}. Never under your minimum.`,
          tradeoff: `${promised ? 'Some shifts are promised, so talk to those people first. ' : ''}Shorter shifts mean less pay for someone. Put it in the schedule, not on the night: sending people home early can owe extra pay.${cut.mid ? ' Spare hours in the middle of a shift stay in: taking them out would split the shift.' : ''}${held.length ? ` ${testNote(held)}` : ''}`,
          stake: { value: (value * k) / w.totals.spare, unit: 'a week', claim: spareChk.claim || 'est' }, effort: 'this week',
          risk: { level: promised ? 'high' : 'medium', why: `${promised ? 'Cutting a promised shift costs trust.' : 'Side work and cleanup still need doing in those hours.'}${hold}` },
          act: { kind: 'go', page: LABOR_PAGE },
          proves: 'The next weeks of clock-ins against covers show fewer idle server-hours. A test on the Labor page can measure it.', testable: true,
          chosen: { kind: 'spare', before: w.totals.spare },
        });
      }
    }

    // 5. The plan's own trims, unless they cut promised shifts or go under the minimum.
    for (const c of candidates(d).filter((x) => !x.prevent && x !== draftCand(d) && x.value > 0)) {
      if (out.length >= 5) break;
      const isTrim = /^trim\b/i.test(c.title);
      const blocked = isTrim ? trimBlocked(c, w, fl) : null;
      if (isTrim && (promised || nocut || blocked === 'floor')) continue;
      const running = (d?.proofs || []).some((p) => p.id === c.id && p.outcome === 'testing');
      // Another change on a day whose test is still running would spoil that test's read.
      if (!running && skip.has(dayOfTitle(c.title))) continue;
      out.push({
        id: `cand:${c.id}`, title: c.title,
        say: c.why || c.title,
        tradeoff: `${running ? 'A test of this is already running, so its read comes first. ' : ''}${isTrim ? `Someone loses hours.${blocked ? '' : ' Check it does not take you under your minimum.'}` : 'It adds pay before the gain is proven.'} The figure is modeled until a test measures it.`,
        stake: { value: c.value, unit: 'a week', claim: c.claim || 'mod' }, effort: 'this week',
        risk: { level: c.lo < 0 ? 'high' : 'medium', why: `${c.lo < 0 ? 'It could lose money, so test it first.' : 'Not proven here until a test verifies it.'}${hold}` },
        act: { kind: 'go', page: 'finding', goId: c.id },
        proves: 'A test on the Labor page measures it over the next weeks.', testable: true,
        chosen: { kind: isTrim ? 'spare' : 'short', ...(w ? { before: isTrim ? w.totals.spare : w.totals.short } : {}) },
      });
    }

    // Nothing to change until the data is in: say what is missing and where to add it.
    if (ck.hours) {
      out.push({ id: 'data', title: 'Add your time entries', say: 'Add hours and pay rates from your POS or scheduling tool. Then I check overtime, idle hours and breaks.', tradeoff: 'It takes a few minutes with an export. Until then I can\'t say anything about labor.', effort: 'today', risk: { level: 'low', why: 'Adding data changes nothing on the floor.' }, act: { kind: 'go', page: 'inputs' }, proves: 'Once they are in, the Labor page shows your week.', testable: false, chosen: { kind: 'data', need: 'hours' } });
    } else if (!w && !out.length) {
      out.push({ id: 'data', title: 'Add guests and servers by hour', say: 'Add a sales-by-hour report with servers on. Then I check every hour of the schedule against the covers.', tradeoff: 'It needs a few weeks of the same weekdays before the advice is firm.', effort: 'today', risk: { level: 'low', why: 'Adding data changes nothing on the floor.' }, act: { kind: 'go', page: 'inputs' }, proves: 'Once they are in, the Labor page shows short and spare hours.', testable: false, chosen: { kind: 'data', need: 'services' } });
    }
    return out.slice(0, 5);
  },

  recommend(options, slots = {}, d = null, ctx = {}) {
    const has = (id) => options.some((o) => o.id === id);
    const fwLate = options.find((o) => o.id === 'ot')?.chosen?.fw;
    const promised = promisedOf(slots);
    const w = d ? week(d) : null;
    // Shorter at the rush than over on quiet nights: cutting now loses guests, so hours move first.
    const shortHeavy = !!w && w.totals.short > w.totals.spare;
    if (has('data') && options.length === 1) return { id: 'data', why: 'Nothing about labor can be checked until the hours are in.' };
    if (slots.aim === 'service') {
      if (has('move')) return { id: 'move', why: 'You want better service, and moving spare hours to the rush costs no extra pay.' };
      if (has('draft')) return { id: 'draft', why: 'You want better service, and the draft puts people at the rush.' };
    }
    if (nocutOf(slots, ctx) && has('move') && slots.aim !== 'cost') return { id: 'move', why: 'You don\'t cut hours, so we move them: the spare ones on quiet nights go to the rush, at no extra pay.' };
    if (slots.aim === 'cost' && shortHeavy && has('move')) return { id: 'move', why: 'You are more short at the rush than over on quiet nights, so cutting now loses guests. Move the spare hours first, and do the overtime move too: it saves money in minutes.' };
    if (slots.aim === 'cost' && !promised && has('stagger')) return { id: 'stagger', why: 'You want a smaller bill, and the spare hours are the biggest weekly cost. Do the overtime move too: it takes minutes.' };
    if (has('ot') && !fwLate) return { id: 'ot', why: 'It is certain money this week, it takes minutes, and nobody loses their week.' };
    if (fwLate && has('draft')) return { id: 'draft', why: 'Your schedule is already posted, so fix it in the next one. A late change can owe extra pay.' };
    if (has('move')) return { id: 'move', why: 'Move hours before you add or cut any: it costs nothing extra.' };
    if (has('draft')) return { id: 'draft', why: 'The draft is ready, and nothing changes until you approve it.' };
    if (has('stagger') && !promised) return { id: 'stagger', why: 'It takes out hours nobody needs without going under your minimum.' };
    return options[0] ? { id: options[0].id, why: 'It is the quickest of these to do.' } : null;
  },

  followUp(d, ctx = {}, slots = {}, chosen = null) {
    const law = rulesFor(d?.profile);
    if (!chosen?.kind) return { say: 'Nothing to check yet. Pick a choice and I will watch the clock-ins for it.', check: { status: 'unknown', proves: 'clock-ins' } };
    if (chosen.kind === 'data') {
      const ready = chosen.need === 'hours' ? (d?.room?.staff || []).some((s) => s.hours > 0) : !!week(d);
      return ready
        ? { say: 'Your data is in. Here is what I see now.', check: { status: 'worked', proves: 'data' }, reopen: true }
        : { say: 'I don\'t see it yet. Add it on the Data page and ask me again.', act: { kind: 'go', page: 'inputs' }, check: { status: 'waiting', proves: 'data' } };
    }
    if (chosen.kind === 'ot') {
      const s = (d?.room?.staff || []).find((x) => x.name === chosen.item);
      const name = named(d, chosen.item);
      if (!s) return { say: `I can't see ${name} in the hours any more. Add the latest time entries and I will check.`, act: { kind: 'go', page: 'inputs' }, check: { status: 'unknown', proves: 'clock-ins', item: chosen.item } };
      // The hour count and the premium are said only where there is a table for the place, as a summary.
      if (s.hours > law.weekly) {
        return law.known
          ? { say: `${name} is already past ${law.weekly} hours, so those hours cost overtime. Move the rest of the week now.`, detail: `In ${law.where}, overtime starts after ${law.weekly} hours a week. ${SUMMARY}`, act: { kind: 'go', page: 'labour' }, check: { status: 'worse', proves: 'clock-ins', item: chosen.item } }
          : { say: `${name} has already worked ${s.hours} hours this week. Move the rest of the week now, and check overtime with payroll.`, detail: otRule(law), act: { kind: 'go', page: 'labour' }, check: { status: 'worse', proves: 'clock-ins', item: chosen.item } };
      }
      if (s.projected > law.weekly) return { say: `${name} is still tracking to ${s.projected} hours. Move the hours before the shift is worked.`, detail: 'Once the schedule changes, the clock-ins will show it.', act: { kind: 'go', page: 'labour' }, check: { status: 'waiting', proves: 'clock-ins', item: chosen.item } };
      return { say: law.known ? `${name} is no longer heading past ${law.weekly} hours. No overtime this week.` : `${name} is no longer tracking into overtime this week.`, detail: `It is prevented cost, so it is never counted as saved.${law.known ? ` ${SUMMARY}` : ` ${otRule(law)}`}`, check: { status: 'worked', proves: 'clock-ins', item: chosen.item } };
    }
    const w = week(d);
    if (!w) return { say: 'I can\'t see the schedule against the covers yet. Add guests and servers by hour and I will check.', act: { kind: 'go', page: 'inputs' }, check: { status: 'unknown', proves: 'clock-ins' } };
    if (chosen.kind === 'draft' && !(ctx.approvals && ctx.approvals[chosen.approval])) {
      return { say: 'The schedule draft is not approved yet. Nothing changes until you approve it.', act: { kind: 'approve', id: chosen.approval }, check: { status: 'waiting', proves: 'approval' } };
    }
    const key = chosen.kind === 'spare' ? 'spare' : 'short';
    const now = w.totals[key];
    const was = Number(chosen.before);
    const what = key === 'spare' ? 'server-hours nobody needs' : 'server-hours short at the rush';
    if (Number.isFinite(was) && now < was) return { say: `It worked. Your schedule now has ${now} ${what}, fewer than when we chose this.`, detail: 'Read from clock-ins against covers. What it is worth in dollars needs a test.', check: { status: 'worked', proves: 'clock-ins', before: was, now } };
    if (Number.isFinite(was) && now > was) return { say: `It went the wrong way: your schedule now has ${now} ${what}.`, detail: 'Look at the week on the Labor page before the next schedule goes out.', act: { kind: 'go', page: 'labour' }, check: { status: 'worse', proves: 'clock-ins', before: was, now } };
    return { say: `No change yet. Your schedule still has ${now} ${what}.`, detail: 'It shows once a week with the new schedule has been worked.', act: { kind: 'go', page: 'labour' }, check: { status: 'waiting', proves: 'clock-ins', before: Number.isFinite(was) ? was : null, now } };
  },
};

export default labor;
