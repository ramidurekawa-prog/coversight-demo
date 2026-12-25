/* Wage-and-hour rules by state, county and city. Pure: the model prices
   overtime from them, and the playbook states them (lib/ai/playbook.js re-exports
   rulesFor). The rules themselves live in lib/data/labor-law/ as dated, sourced
   tables; this file only looks them up. Never type a pay rate or state a rule
   here: a place or a figure the tables do not hold is never guessed. */

import { AS_OF, sourcesOf } from './labor-law/sources.js';
import { FEDERAL, STATES } from './labor-law/states.js';
import { FAIR_WORKWEEK, LOCAL, REGIONS } from './labor-law/local.js';

export { AS_OF as RULES_AS_OF, FEDERAL };

/** How sure a figure must be before it is used to flag a wage (labor-law/sources.js). */
const TRUSTED = new Set(['official', 'two-sources', 'calculated']);
export const isTrusted = (check) => TRUSTED.has(check);

const iso = (d) => (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10) : new Date().toISOString().slice(0, 10));
const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/^(city|town|village) of\s+/, '').replace(/[.’']/g, '').replace(/\s+/g, ' ');
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "January 1, 2027" from an ISO date. */
export const longDate = (d) => `${MONTHS[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}, ${d.slice(0, 4)}`;
const usd = (n) => `$${n.toFixed(2)}`;

/** The step in effect on a date and the next one after it. Steps are oldest first. */
function stepAt(steps = [], on) {
  let cur = null;
  let next = null;
  for (const s of steps) {
    if (s.from <= on) cur = s;
    else if (!next) next = s;
  }
  return { cur, next };
}

function view(step, where) {
  if (!step) return null;
  const tierRates = (step.tiers || []).map((t) => t.rate).filter((r) => r > 0);
  const tierCash = (step.tiers || []).map((t) => t.cash).filter((r) => r > 0);
  const cashCheck = step.cashCheck || step.check;
  return {
    where, from: step.from, rate: step.rate, cash: step.cashUnknown ? null : step.cash,
    tipCredit: step.cashUnknown ? null : step.cash < step.rate,
    floor: Math.min(step.rate, ...tierRates), cashFloor: step.cashUnknown ? null : Math.min(step.cash, ...tierCash),
    tiers: step.tiers || [], check: step.check, trusted: isTrusted(step.check), cashTrusted: !step.cashUnknown && isTrusted(cashCheck),
    note: [step.note, step.cashNote].filter(Boolean).join(' '), sources: sourcesOf(step.src),
  };
}

/** The local place (city or county) for a profile, if the tables have one. */
function placeFor(st, profile) {
  const city = norm(profile.city);
  const county = norm(profile.county).replace(/ county$/, '');
  return (LOCAL[st] || []).find((p) => {
    const names = [p.name, ...(p.aliases || [])].map(norm);
    if (city && names.includes(city)) return true;
    if (p.kind !== 'county') return false;
    if (county && county === norm(p.name).replace(/ county$/, '')) return true;
    return !p.unincorporated && !!city && (p.cities || []).map(norm).includes(city);
  }) || null;
}

/** A state region (New York downstate, Oregon metro or nonurban) for a profile. */
function regionFor(st, profile) {
  const city = norm(profile.city);
  const county = norm(profile.county).replace(/ county$/, '');
  const r = (REGIONS[st] || []).find((g) => (city && g.cities.map(norm).includes(city)) || (county && g.counties.map(norm).includes(county)));
  return r ? r.id : null;
}

/**
 * The minimum wage for a place on a date: the state's (or its region's) and the
 * city's or county's, whichever is higher, plus the next scheduled step. A step
 * dated in the future switches on by itself on its date.
 * `rate`/`cash` are the main rate; `floor`/`cashFloor` the lowest any tier allows.
 * Null when the state is not in the tables.
 */
export function wageAt(profile = {}, on, nested = false) {
  const day = iso(on);
  const st = String(profile.state || '').toUpperCase();
  const s = STATES[st];
  if (!s) return null;
  const region = regionFor(st, profile);
  const reg = region ? s.regions?.[region] : null;
  const stateWhere = reg ? `${s.name} (${reg.name})` : s.name;
  const place = placeFor(st, profile);
  const a = stepAt(reg?.wage || s.wage, day);
  const b = place?.wage ? stepAt(place.wage, day) : { cur: null, next: null };
  const sv = view(a.cur, stateWhere);
  const lv = view(b.cur, place?.name);
  const current = lv && (!sv || lv.rate >= sv.rate) ? lv : sv;
  // What can be relied on: the highest confirmed rate of the two (a city's unconfirmed rate never lowers or replaces the state's).
  const sure = [sv, lv].filter((x) => x?.trusted).sort((x, y) => y.rate - x.rate)[0] || null;
  // The next date either table changes, and what applies from then (computed the same way, so a future step switches on by itself).
  const nextDay = [a.next?.from, b.next?.from].filter(Boolean).sort()[0];
  const then = nextDay && !nested ? wageAt(profile, nextDay, true) : null;
  const next = then?.current && current && (then.current.rate !== current.rate || then.current.where !== current.where) ? { ...then.current, sure: then.sure } : null;
  const later = place?.next ? `${place.name} changes its rate every ${place.next}; the next rate is not announced yet.` : (s.nextNote || '');
  return { on: day, state: st, current, sure, stateRate: sv, localRate: lv, next, later, placeNote: place?.note || '', sectors: s.sectors || [] };
}

/** One plain sentence on the minimum wage in effect and the next step. Rates only from the tables. */
export function wageSentence(w) {
  if (!w?.current) return '';
  const c = w.current;
  const tip = c.tipCredit == null ? '' : c.tipCredit ? ` Tipped staff can be paid ${usd(c.cash)} in cash if tips make up the rest.` : ' There is no tip credit, so tipped staff get the full minimum before tips.';
  const sure = c.trusted ? '' : w.sure ? ` This rate is reported but not yet confirmed; ${usd(w.sure.rate)} (${w.sure.where}) is confirmed.` : ' This rate is reported but not yet confirmed.';
  const n = w.next;
  const nx = !n ? (w.later ? ` ${w.later}` : '')
    : n.trusted ? ` It goes to ${usd(n.rate)} on ${longDate(n.from)}.`
    : n.sure && n.sure.rate > c.rate ? ` On ${longDate(n.from)} it goes to at least ${usd(n.sure.rate)} (${n.sure.where}); ${n.where}’s own new rate is reported as ${usd(n.rate)} but not yet confirmed.`
    : ` ${n.where}’s rate from ${longDate(n.from)} is reported as ${usd(n.rate)} but not yet confirmed.`;
  return `The minimum wage in ${c.where} is ${usd(c.rate)} an hour since ${longDate(c.from)}.${tip}${sure}${nx}`;
}

/**
 * The rules for where a room is, on a date (today by default). `known` is
 * false when the room has no state on file or one the tables do not hold; then
 * only the federal overtime line is used and no rule is stated.
 */
/** Days after the tables were last checked before every rule says to re-check it. */
export const RULES_STALE_DAYS = 45;

/** Days since the tables were last checked, on a date (today by default). */
export function rulesAge(on) {
  const day = on ? String(on).slice(0, 10) : new Date().toISOString().slice(0, 10);
  return Math.max(0, Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${AS_OF}T00:00:00Z`)) / 86400000));
}

export function rulesFor(profile = {}, on) {
  const age = rulesAge(on);
  const stale = age > RULES_STALE_DAYS;
  const staleSay = stale ? ` These rules were last checked on ${longDate(AS_OF)}, so a newer change may be missing; confirm with payroll.` : '';
  const st = String(profile?.state || '').toUpperCase();
  const s = STATES[st];
  const place = s ? placeFor(st, profile) : null;
  const wage = s ? wageAt(profile, on) : null;
  const fwId = place?.fairWorkweek || s?.fairWorkweek || null;
  const fw = fwId ? FAIR_WORKWEEK[fwId] : null;
  const base = s || FEDERAL;
  return {
    known: !!s, state: s ? st : '', where: s ? s.name : FEDERAL.name, name: s ? s.name : FEDERAL.name, city: profile?.city || '', asOf: AS_OF,
    weekly: 40, premium: 0.5, daily: base.daily ?? null, doubleAfter: base.doubleAfter ?? null, seventhDay: !!base.seventhDay, dailyNote: base.dailyNote || '',
    tipCredit: wage?.current ? wage.current.tipCredit : null,
    stale, staleSay: staleSay.trim(),
    wage, minWage: wage?.current ? wageSentence(wage) + staleSay : undefined, local: place?.wage ? place.name : null,
    breaks: s?.breaks?.text, breaksSay: s?.breaks?.say, breaksPenalty: !!s?.breaks?.penalty,
    reporting: s?.reporting?.text, reportingClearMin: s?.reporting?.clearAfterMin ?? null, reportingTodo: s?.reporting?.todo || '',
    split: s?.split?.text, splitSay: s?.split?.say, splitTodo: s?.split?.todo, exempt: base.exempt?.text,
    fairWorkweek: fw ? `${fw.place}’s fair workweek law covers ${fw.covers}. Post schedules ${fw.noticeDays} days ahead; ${fw.change}.${fw.restHours ? ` Rest between shifts: ${fw.restHours} hours, or ${fw.restPay}.` : ''}${fw.coverageNote ? ` ${fw.coverageNote}` : ''}` : undefined,
    fairWorkweekInfo: fw ? { id: fwId, ...fw, sources: sourcesOf(fw.src) } : null,
    rest: fw?.restHours ? `${fw.place}’s fair workweek law (for ${fw.covers}) requires ${fw.restHours} hours between a close and the next shift, or ${fw.restPay}.` : undefined,
    restHours: fw?.restHours ?? null,
    sources: s ? sourcesOf([...new Set([...(s.otSrc || []), ...(s.breaks?.src || []), ...(s.reporting?.src || []), ...(s.split?.src || []), ...(wage?.current?.sources || []).map((x) => x.id), ...(fw?.src || [])])]) : [],
  };
}

/** What the hours past the weekly line cost on top of base pay, for one person. null when anything is missing. */
export function overtimePremium(person, profile = {}) {
  const law = rulesFor(profile);
  if (!person || !(person.projected > law.weekly) || !(person.rate > 0)) return null;
  const hours = person.projected - law.weekly;
  return { hours, rate: person.rate, premium: law.premium, weekly: law.weekly, value: hours * person.rate * law.premium };
}

/**
 * Hours-weighted pay rate of the people `pick` keeps (all of them by default),
 * from their own rates and hours. null when nobody has both. Never a default rate.
 */
export function blendedRate(people, pick = () => true) {
  const xs = (people || []).filter((p) => pick(p) && p.hours > 0 && p.rate > 0);
  const h = xs.reduce((t, p) => t + p.hours, 0);
  return h ? Math.round((xs.reduce((t, p) => t + p.hours * p.rate, 0) / h) * 100) / 100 : null;
}
/** A server's job, by title. */
export const isServerRole = (role) => /server|waiter|waitress|captain/i.test(String(role || ''));
/** A job that usually gets tips (where a tip credit may apply). */
export const isTippedRole = (role) => /server|waiter|waitress|captain|bartender|barback|busser|runner/i.test(String(role || ''));
