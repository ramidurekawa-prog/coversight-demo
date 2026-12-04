/**
 * The giveaways consultant: comps, discounts and orders cancelled after the
 * kitchen got them, by person against each person's own normal range, by
 * reason, and how the room approves them. Written to lib/ai/consult/contract.js
 * the way purchasing.js is. Pure.
 *
 * It reads the register first (staffStats in lib/data/model.js, the same
 * limits the Giveaways page and the controls line check use, and the reason
 * column the Staff page reads), asks only what the register cannot say (who
 * may comp or cancel without a manager, a written policy, staff meals, a
 * promo, whether reasons are picked), and lays out the choices with what each
 * costs in guest goodwill and staff trust.
 *
 * People are handled with care: a person above their range is a pattern worth
 * a look, never proof. Facts, findings and options never name anyone; only a
 * private talking-points draft does, and only for a role that may see names
 * (can(role, 'staff.names')). Nothing here is counted as saved until the
 * register shows it holding; the room's share of sales is the measure, and
 * a change counts only when it is bigger than the room's normal week-to-week
 * swing and the register has two weeks after the change.
 *
 * It answers the question asked before the one it would pick: asked about
 * comps, discounts or a happy hour when the out-of-range pattern is cancelled
 * orders, it says where comps and discounts stand first. Asked about the bar,
 * it says what the register cannot see (free drinks never rung up) and what
 * catches them (a liquor count against bar sales). A reply that pushes back
 * ("my managers are slammed") is never read as an answer or kept in the
 * notebook; only a tapped answer or one said plainly up front is.
 */
import { can } from '../../auth/roles.js';
import { controlLimits, money } from '../../data/model.js';
import { staffPage } from '../../data/page/staff.js';

const $ = (n) => money(Math.round(n));
const low = (s) => String(s || '').toLowerCase();
const pct1 = (x) => `${(x * 100).toFixed(1)}%`;
/** The register's figures cover 28 days; weekly figures are a quarter of that (the model's own rule). */
const WEEKS = 4;

/** Each kind of giveaway in plain words. */
const KIND = {
  postVoid: { many: 'cooked orders cancelled', short: 'cancelled orders', act: 'cancels cooked orders', rule: 'cancel a cooked order' },
  comps: { many: 'comps', short: 'comps', act: 'comps food and drinks', rule: 'comp' },
  disc: { many: 'discounts', short: 'discounts', act: 'gives discounts', rule: 'discount' },
};
const KINDS = Object.keys(KIND);
/** A giveaway in the owner's own words: these are the area's core words, never another area's. */
const CORE = /\b(comp(s|ed|ing)?|void(s|ed|ing)?|discount\w*|theft|steal(s|ing)?|skimming|sweethearting|give ?aways?|freebies?|free stuff|giv(e|es|ing) (\w+ ){0,3}away)\b/;
/** Worry about watching staff, said about staff: it belongs to this conversation, never alone to labor's "servers". */
const STAFF_CARE = /\b(feel(s|ing)? (watched|spied on|accused)|micromanag\w*|trust (them|her|him|my|our)|(my|our) best (server|bartender))\b/;
/** Pushback inside a reply ("that won't work, my managers are slammed"): never read as a quick answer. */
const PUSHBACK = /\b(won'?t work|will not work|can'?t|cannot|because|slammed|too busy|no time|buried|short ?staffed|hard sell|not gonna|not going to)\b/;
/** Care about staff inside a reply ("I don't want them to feel watched"): the private talk is not the pick then. */
const CARE = new RegExp(`${STAFF_CARE.source}|\\b(don'?t|do not) want (to )?(make )?(them|my|our|her|him|staff|servers?)\\b`);
/** How a reply that answers nothing but pushes back is heard: said back in place, and the question moves on. */
function pushAck(text, voids) {
  const t = meaning(text);
  const what = voids ? 'cancel' : 'comp';
  if (CARE.test(t)) return `Fair, then nobody gets singled out. A reason on each ${what} watches the screen, not the person.`;
  if (PUSHBACK.test(t)) return `Fair, a manager OK is a hard sell on busy nights. A reason picked on each ${what} needs nobody to come to the screen.`;
  return null;
}
/** The message names comps or discounts (or a promo), not cancelled orders. */
const ASKS_GIVE = /\b(comp(s|ed|ing)?|discount\w*|happy hour|promos?|promotions?|specials?)\b/;
const ASKS_VOID = /\b(void(s|ed|ing)?|cancel\w*)\b/;
const ASKS_PROMO = /\b(happy hour|promos?|promotions?|specials?)\b/;
/** The message is about the bar. */
const ASKS_BAR = /\b(bar|bartenders?|drinks?|pours?|friends|buddies|booze|liquor)\b/;
const meaning = (s) => low(s).replace(/[’']/g, "'").replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
/** A typed reply that says the answer up front (or a tap, which has no text): only these go to the notebook. */
const plainly = (text, lead) => !text || (lead.test(meaning(text)) && !PUSHBACK.test(meaning(text)));

const WORDS = [/\bcomp(s|ed|ing)?\b/, /\bvoid(s|ed|ing)?\b/, /\bdiscount/, /\bgive ?aways?\b/, /\bgiv(e|es|ing) (stuff |food |it |drinks |things )?(too much |so much |a lot )?away\b/, /\bfree ?(stuff|bies?)\b/, /\bhook(s|ing|ed)? up (his |her |their |my )?(friends|regulars|buddies)\b/, /\bfree (food|drinks?|meals?|desserts?)\b/, /\bon the house\b/, /\b(staff|family) meals?\b/, /\bmanager (code|pin|ok|okay|approval|override)s?\b/, /\b(theft|steal(s|ing)?|skimming|sweethearting)\b/, /\bpromos?\b|\bpromotions?\b/, /\breason codes?\b/, /\bcancel(l?ed|s)? (orders?|after|cooked)\b/, /\bregister\b/];

const S = (d) => d?.staff || null;
const peopleOf = (d) => S(d)?.people || [];
/** Every person above their normal range, the biggest excess first: { k, p, excess, weekly, times }. */
function patterns(d) {
  const st = S(d);
  if (!st?.types) return [];
  const out = [];
  for (const k of KINDS) {
    const t = st.types[k];
    if (!t?.signals?.length) continue;
    // One pattern per kind (the line check's count); the person furthest past their limit leads it.
    const p = [...t.signals].sort((a, b) => b[`${k}Rate`] / b[`${k}Ucl`] - a[`${k}Rate`] / a[`${k}Ucl`])[0];
    out.push({ k, p, role: low(p.role || 'person'), excess: t.excess, weekly: t.excess / WEEKS, base: t.base, times: t.base > 0 ? Math.round(p[`${k}Rate`] / t.base) : null });
  }
  return out.sort((a, b) => b.excess - a.excess);
}
const lead = (d) => patterns(d)[0] || null;

/** Bartenders on the register (the role column says so), and the one furthest past their comp range, if any. */
function barComps(d) {
  const bar = peopleOf(d).filter((p) => /\bbar/i.test(p.role || ''));
  if (!bar.length) return null;
  const pat = patterns(d).find((x) => x.k === 'comps' && /\bbar/i.test(x.p.role || '')) || null;
  return { count: bar.length, pat };
}

/** The last day the register's figures reach: the POS sync's end, else the last week on the Giveaways chart (plus its six days). */
export function registerThrough(d) {
  const end = d?.room?.fromToast?.end;
  if (end && Number.isFinite(Date.parse(end))) return Date.parse(end);
  const iso = (d?.hist?.rows || []).at(-1)?.iso;
  return iso && Number.isFinite(Date.parse(iso)) ? Date.parse(iso) + 6 * 86400000 : null;
}
/** Two weeks of register data after a change, before anything is read into it. */
const SETTLE_DAYS = 14;

/** The weekly figure a choice is followed on, from the register (the same figures as the week fact). */
function weeklyOf(d, kind) {
  const st = S(d);
  if (!st?.types) return null;
  if (kind === 'all') return st.weekTotal;
  if (kind === 'give') return st.compsDiscWeek;
  return st.types[kind]?.week ?? null;
}

/** The same figure as a share of the register's sales (28 days), so a busy month and a slow one compare like with like. */
export function shareOf(d, kind) {
  const st = S(d);
  const wk = weeklyOf(d, kind);
  return st?.sales > 0 && Number.isFinite(wk) ? (wk * WEEKS) / st.sales : null;
}
/**
 * How far a share must move to be more than the room's normal week-to-week
 * swing: two standard deviations of the Giveaways chart's weekly share (its
 * own controlLimits), relative to its mean. One in ten when the chart is short.
 */
function swing(d) {
  const series = (d?.hist?.rows || []).slice(-13).map((r) => r.excPct).filter((v) => Number.isFinite(v));
  if (series.length < 4) return 0.1;
  const lim = controlLimits(series);
  return lim.mean > 0 && Number.isFinite(lim.sd) ? Math.max(0.05, (2 * lim.sd) / lim.mean) : 0.1;
}

const memo = new WeakMap();
/**
 * The share of comp and discount dollars with no reason picked, last 4 weeks,
 * summed from the Staff page's own per-person figures (its 'blank' measure).
 * Null when the register has no reason column.
 */
export function reasonShare(d) {
  if (!d || typeof d !== 'object') return null;
  if (memo.has(d)) return memo.get(d);
  let out = null;
  try {
    const page = d.room ? staffPage({ rooms: { [d.id]: d.room }, inputs: { [d.id]: d.inputs || {} } }, d.id) : null;
    const ppl = (page?.people || []).filter((p) => p.R?.hasReason);
    const give = ppl.reduce((s, p) => s + (p.R.give || 0), 0);
    const blank = ppl.reduce((s, p) => s + (p.R.noReason || 0), 0);
    if (ppl.length && give > 0) out = { share: blank / give, blank, give };
  } catch { out = null; }
  memo.set(d, out);
  return out;
}

/** The whole room's weekly share of sales on the Giveaways chart, against its usual range (the page's own controlLimits). */
function roomTrend(d) {
  const series = (d?.hist?.rows || []).slice(-13).map((r) => r.excPct).filter((v) => Number.isFinite(v));
  if (series.length < 3) return null;
  const lim = controlLimits(series);
  const last = series[series.length - 1];
  return Number.isFinite(lim.ucl) ? { last, ucl: lim.ucl, mean: lim.mean, above: last > lim.ucl } : null;
}

/** A proof on the controls lever in this group, verified (a policy that held), or null. */
function groupProof(d) {
  return (d?.allProof || []).find((p) => p.lever === 'Controls' && p.outcome === 'verified' && Number.isFinite(p.bookable)) || null;
}

const who = (d) => d?.profile?.gm || 'your managers';
const roomName = (d) => d?.profile?.name || 'our restaurant';

/* ------------------------------------------------------------------ drafts (the person sends them) */

/** The talking points for a private word. Names the person only for a role that may see names. */
export function talkDraft(d, pat, role) {
  const named = can(role, 'staff.names');
  const k = KIND[pat.k];
  const them = named ? pat.p.name : `the ${pat.role}`;
  const subject = named ? `${d?.profile?.short || roomName(d)}: a private word with ${pat.p.name}` : `${d?.profile?.short || roomName(d)}: one ${pat.role}'s ${k.short}`;
  const body = named
    ? `Talking points for a private word with ${String(pat.p.name).replace(/\.$/, '')}. This is a reason to talk, not an accusation.\n\n- Start with what the register shows: over the last 28 days, ${k.many} ran ${pct1(pat.p[`${pat.k}Rate`])} of ${pat.p.name}'s sales. The rest of the room ran ${pct1(pat.base)}.\n- Ask first: "Walk me through the last few. Was it the kitchen, a guest, or the screen?"\n- Listen for the usual causes: ringing the wrong item and fixing it, a regular who sends things back, working the big parties, or not knowing the rule.\n- Agree one thing: for the next few weeks a manager OKs each one.\n- Keep it private. Write down what you agreed, and we look at the register again in four weeks.\n- Never use the word stealing. It is a pattern, not proof.\n\n${roomName(d)}`
    : `Hi ${who(d)},\n\nThe Giveaways page shows one ${pat.role} above the normal range for ${k.many}, for their sales.\n\nCould you look at it by shift and by who approved each one, then have a private word? It is a pattern worth a look, not proof of anything.\n\nThanks,\n${roomName(d)}`;
  return { to: named ? `${who(d)} (private)` : who(d), subject, body };
}

/** The written comp policy, as an email to the managers. No figures: the room picks its own. */
export function policyDraft(d, slots = {}) {
  const lines = [
    'Every comp and discount gets a reason in the POS: guest recovery, kitchen mistake, manager hospitality, staff meal or promo.',
    'A manager OKs every comp, and every cancel after the kitchen has the order.',
    slots.meals === 'no' ? 'Staff meals get rung in under their own button, so we can see what they cost.' : 'Staff meals go under their own button, never as a comp.',
    slots.promo === 'yes' ? 'The promo has its own discount button, so it never looks like a giveaway.' : 'Any promo or happy hour gets its own discount button.',
    'Fixing a guest’s bad night is always OK. Tell a manager and pick the reason.',
    'We look at giveaways together once a week.',
  ];
  return {
    to: `the managers at ${roomName(d)}`,
    subject: `How we handle comps and discounts at ${roomName(d)}`,
    body: `Hi team,\n\nHere is how we handle comps, discounts and cancelled orders from today:\n\n${lines.map((l) => `- ${l}`).join('\n')}\n\nQuestions? Ask me before your next shift.\n\n${who(d)}, ${roomName(d)}`,
  };
}

/** Turning on a manager OK for comps and discounts in the POS, for whoever runs it. */
function approvalDraft(d) {
  return {
    to: who(d),
    subject: `Manager OK on comps and discounts at ${roomName(d)}`,
    body: `Hi ${who(d)},\n\nCan we change the POS permissions so a comp or a discount needs a manager's code and a reason?\n\nIt should never stop a manager fixing a guest's night. It only asks who and why.\n\nThanks,\n${roomName(d)}`,
  };
}

/** The cancelled-order report with who approved each one, for when a manager already OKs every cancel. */
function approverDraft(d) {
  return {
    to: who(d),
    subject: `Who approved the cancelled orders at ${roomName(d)}`,
    body: `Hi ${who(d)},

Could you pull the cancelled-order report from the POS for the last four weeks, with the manager who approved each one and the time?

A manager already OKs every cancel, so I want to see whether the same few approvals keep coming up. It is a pattern worth a look, not proof of anything.

Thanks,
${roomName(d)}`,
  };
}

/** Asking whoever runs the POS who can cancel an order after it is sent. */
function settingDraft(d) {
  return {
    to: who(d),
    subject: `Who can cancel a sent order at ${roomName(d)}?`,
    body: `Hi ${who(d)},

Quick one: in the POS permissions, who can cancel (void) an order after it has gone to the kitchen? Does it ask for a manager's code, and does it ask for a reason?

That tells me which fix makes sense.

Thanks,
${roomName(d)}`,
  };
}

/** Making the reason a required pick in the POS, with the short list to use. */
function reasonsDraft(d) {
  return {
    to: who(d),
    subject: `A reason on every comp and discount at ${roomName(d)}`,
    body: `Hi ${who(d)},\n\nCan we make the reason a required pick on every comp, discount and cancelled order in the POS? Five reasons cover almost everything:\n\n- Guest recovery\n- Kitchen mistake\n- Manager hospitality\n- Staff meal\n- Promo\n\nThen we can see what each one is for, and nobody has to explain it twice.\n\nThanks,\n${roomName(d)}`,
  };
}

/** Staff meals under their own button. */
function mealsDraft(d) {
  return {
    to: who(d),
    subject: `Staff meals under their own button at ${roomName(d)}`,
    body: `Hi ${who(d)},\n\nRight now staff meals go in as comps, so they hide the real comps. Can we add a staff meal button in the POS and ask everyone to use it from the next shift?\n\nThanks,\n${roomName(d)}`,
  };
}

/* ------------------------------------------------------------------ the consultant */

export const controls = {
  area: 'controls',
  page: 'controls',
  topics: ['comps'],
  name: 'giveaways',

  matches(message) {
    const q = low(message);
    const hits = WORDS.filter((w) => w.test(q)).length + (STAFF_CARE.test(q) ? 1 : 0);
    // The register's own words (a comp, a void, a discount, giving things away) outrank a word it shares with labor ("servers").
    const core = CORE.test(q);
    return Math.min(1, hits * 0.5 + (core ? 0.25 : 0) + (/\bsav(e|ing)\b|\bmoney\b/.test(q) && hits ? 0.25 : 0));
  },

  facts(d) {
    const st = S(d);
    const out = [];
    const f = (id, label, text, claim = 'obs', say) => out.push({ id: `controls:${id}`, topic: 'comps', label, go: 'controls', text, claim, ...(say ? { say } : {}) });
    if (st && peopleOf(d).length) {
      f('week', 'Giveaways', `Over the last 28 days the register shows comps of ${$(st.types.comps.week)} a week, discounts of ${$(st.types.disc.week)} a week and cooked orders cancelled of ${$(st.types.postVoid.week)} a week. Comps and discounts together are ${$(st.compsDiscWeek)} a week; ${$(st.weekTotal)} a week in all.`, 'obs', `Giveaways run ${$(st.weekTotal)} a week.`);
      for (const pat of patterns(d)) {
        const k = KIND[pat.k];
        f(`pattern:${pat.k}`, 'A pattern worth a look', `One ${pat.role}'s ${k.many} ran ${pct1(pat.p[`${pat.k}Rate`])} of their sales over the last 28 days${pat.times ? `, about ${pat.times} times the rest of the room's ${pct1(pat.base)}` : ''}. For their sales, up to ${pct1(pat.p[`${pat.k}Ucl`])} is normal. That is ${$(pat.excess)} above normal over 28 days, about ${$(pat.weekly)} a week. A pattern, not proof.`, 'obs', `One ${pat.role} ${k.act} more than normal.`);
      }
    }
    const r = reasonShare(d);
    if (r) f('reasons', 'Giveaways with no reason', `${Math.round(r.share * 100)}% of comp and discount dollars had no reason picked in the last 4 weeks.`, 'obs');
    const tr = roomTrend(d);
    if (tr) f('room', 'The whole room', `The whole room gave away ${tr.last.toFixed(1)}% of its sales last week. Its usual range goes up to ${tr.ucl.toFixed(1)}%, so it is ${tr.above ? 'above' : 'inside'} its usual range.`, 'obs');
    const pr = groupProof(d);
    if (pr) f('proof', pr.paused ? 'What was tried in your group' : 'What held up in your group', `${pr.loc === d?.id ? 'Here' : 'In another of your restaurants'}, "${pr.title}" was verified at ${$(pr.bookable)} a week${pr.paused ? ', then paused when comps crossed the limit again' : ''}. That is not this room's money.`, 'book');
    return out;
  },

  diagnose(d, ctx = {}) {
    const findings = [];
    const needs = [];
    if (!S(d) || !peopleOf(d).length) {
      const need = 'Register exceptions by person for the last 28 days: sales, cancelled orders, comps and discounts (from your POS, or typed in)';
      needs.push(need);
      findings.push({ id: 'no-data', title: 'No register data yet', say: 'I can’t see comps, discounts or cancelled orders by person yet. Add them and I will show who sits outside their normal range.', cites: ['inputs'], needs: need });
      return { findings, lead: findings[0], clear: true, needs };
    }
    const st = S(d);
    const pats = patterns(d);
    for (const pat of pats) {
      const k = KIND[pat.k];
      findings.push({
        id: `pattern:${pat.k}`, title: `One ${pat.role}'s ${k.short} are above normal`,
        say: pat.times ? `One ${pat.role} ${k.act} about ${pat.times} times as often as the rest of the room. That is about ${$(pat.weekly)} a week above normal.` : `One ${pat.role} ${k.act} more than normal for their sales. That is about ${$(pat.weekly)} a week above normal.`,
        detail: `Their ${k.many} ran ${pct1(pat.p[`${pat.k}Rate`])} of their sales; for their sales, up to ${pct1(pat.p[`${pat.k}Ucl`])} is normal. It is a pattern worth a look, not proof. Look at it by shift and by who approved each one before talking to anyone.`,
        stake: { value: pat.weekly, unit: 'a week', claim: 'obs' }, cites: ['controls'],
      });
    }
    findings.push({
      id: 'total', title: 'What the room gives away',
      say: `Comps, discounts and cancelled orders come to ${$(st.weekTotal)} a week. ${pats.length ? 'The rest is inside everyone’s normal range.' : 'Nobody is outside their normal range.'}`,
      detail: `Comps ${$(st.types.comps.week)}, discounts ${$(st.types.disc.week)} and cooked orders cancelled ${$(st.types.postVoid.week)} a week. Most giveaways are good hospitality; the aim is that each one has a reason.`,
      cites: ['controls'],
    });
    const r = reasonShare(d);
    if (r && r.blank > 0) findings.push({ id: 'reasons', title: 'Giveaways with no reason', say: `${Math.round(r.share * 100)}% of comp and discount dollars had no reason picked. Without one, nobody can tell a fixed bad night from a favor.`, cites: ['controls'] });
    const tr = roomTrend(d);
    if (tr?.above) findings.push({ id: 'room', title: 'The whole room is above its usual range', say: `The whole room gave away ${tr.last.toFixed(1)}% of its sales last week. That is above its usual range.`, cites: ['controls'] });
    if (!r) needs.push('A reason on each comp and discount, from your POS, to see what they are for');
    needs.push('Who approved each comp and cancelled order, and at what time, from your POS');
    const ranked = findings.filter((x) => x.stake).sort((a, b) => b.stake.value - a.stake.value);
    let top = ranked[0] || findings[0] || null;

    // The question asked comes first; the one Sous would look at follows it.
    const heard = meaning(ctx.heard);
    const then = top?.id?.startsWith('pattern:') ? pats.find((x) => `pattern:${x.k}` === top.id) : null;
    const lookAt = then ? `One thing I would look at is one ${then.role}'s ${KIND[then.k].short}.` : '';
    if (heard && ASKS_BAR.test(heard)) {
      // The register only sees what was rung. Free pours never are, so the bar's own count is the check.
      const bc = barComps(d);
      const barPat = bc?.pat || null;
      const alone = barPat && st.types.comps.signals.length === 1;
      const say = !bc ? 'The register shows no bartender, so I can’t see the bar’s comps on their own. Free drinks never rung up don’t show here, so a weekly liquor count is what catches them.'
        : barPat ? 'One bartender comps more than normal for their sales. Free drinks never rung up don’t show here at all, so a weekly liquor count catches the rest.'
          : 'Your bartenders’ rung-up comps are inside their normal range. Free drinks never rung up don’t show here, so a weekly liquor count is what catches them.';
      const other = then && then.k !== 'comps' ? `${lookAt} ${top.say}` : '';
      const bar = {
        id: 'bar', title: 'What the register shows for the bar', say,
        detail: `A count of the bottles against what the bar sold shows drinks that went out without a check. The Food & drink used page is where that count goes. It is a pattern check, never an accusation.${other ? ` ${other}` : ''}`,
        ...(alone ? { stake: { value: barPat.weekly, unit: 'a week', claim: 'obs' } } : {}),
        cites: ['controls', 'inventory'],
      };
      needs.unshift('A weekly liquor count against bar sales, to catch free drinks that never get rung up');
      findings.push(bar);
      top = bar;
    } else if (heard && ASKS_GIVE.test(heard) && !ASKS_VOID.test(heard) && then && then.k === 'postVoid' && !pats.some((x) => x.k !== 'postVoid')) {
      // Asked about comps, discounts or a happy hour, and nobody is out of range on them: say so, then the pattern that is.
      const first = ASKS_PROMO.test(heard)
        ? `Discounts run ${$(st.types.disc.week)} a week, and nobody is out of their normal range on them, happy hour included.`
        : `Comps and discounts run ${$(st.compsDiscWeek)} a week, and everyone is inside their normal range.`;
      const asked = { id: 'asked', title: 'Comps and discounts', say: `${first} ${lookAt}`, detail: `${top.say} ${top.detail}`, stake: top.stake, cites: ['controls'] };
      findings.push(asked);
      top = asked;
    }
    return { findings: top ? [top, ...findings.filter((x) => x !== top)] : [], lead: top, clear: !ranked.length && !tr?.above && top?.id !== 'bar', needs };
  },

  questions(d, ctx = {}, slots = {}) {
    const pat = lead(d);
    const r = reasonShare(d);
    const yes = [/^(yes|yeah|yep|yup|sure|we do|they do|they can)\b/];
    const no = [/^(no|nope|nah|not really|we don'?t|they don'?t|they can'?t)\b/];
    const unsure = [/\b(not sure|don'?t know|no idea|no clue|not a clue|beats me|maybe|unsure|i think|check|idk|dunno|kinda|sorta|kind of|sort of)\b/];
    const voids = pat?.k === 'postVoid';
    // A note is kept only for an answer tapped or said up front, never one found by a stray word in a longer reply.
    const ANYONE = /^(yes|yeah|yep|yup|sure|anyone|anybody|everyone|servers can|they can(?!'?t))\b/;
    const MANAGER = /^(no|nope|nah|not really|they can'?t|they don'?t|only (a |the )?(managers?|mgrs?)|a manager|managers?|needs? a)\b/;
    const all = [
      {
        id: 'approve', ask: voids ? 'Can staff cancel a cooked order without a manager?' : 'Can staff comp or discount without a manager?',
        why: 'If anyone can do it, a manager code fixes most of it without singling anyone out. If a manager already OKs them, we look at the approvals instead.',
        answers: [
          { id: 'anyone', label: 'Yes, anyone can', words: [...yes, /\b(anyone|anybody|everyone|servers can|no code|no pin)\b/] },
          // Only a plain "a manager has to" counts: "my managers are slammed" is pushback, not this answer.
          { id: 'manager', label: 'No, a manager OKs it', words: [...no, /\b(manager|mgr)s? (has to|have to|must|needs? to|approves?|oks?|okays?|signs? off)\b/, /\bneeds? (a |an )?(manager|pin|code|approval|override)\b/, /\bonly (a |the )?(managers?|mgrs?)\b/, /\bmanager (code|pin|approval|override|ok)s?\b/] },
          { id: 'unsure', label: 'Not sure', words: unsure },
        ],
        free: true, lasting: true,
        note: (a, text = '') => (a === 'manager' && plainly(text, MANAGER) ? `A manager OKs every ${voids ? 'cancelled cooked order' : 'comp and discount'} here` : a === 'anyone' && plainly(text, ANYONE) ? `Staff can ${voids ? 'cancel cooked orders' : 'comp and discount'} without a manager here` : null),
        ack: (a, text = '') => {
          if (!a && text) return pushAck(text, voids);
          if (a === 'unsure') return 'No problem. Your POS settings say who can, and I will add a quick way to check.';
          return null;
        },
      },
      {
        id: 'reasons', ask: 'Do staff pick a reason when they comp or discount?',
        why: 'A reason tells a fixed bad night from a favor. Without one, every number is a guess.',
        answers: [
          { id: 'yes', label: 'Yes, every time', words: [...yes, /\b(always|every time)\b/] },
          { id: 'some', label: 'Sometimes', words: [/\b(sometimes|some|not always|mostly|kinda|sorta)\b/] },
          { id: 'no', label: 'No', words: [...no, /\b(never|none)\b(?! of)/] },
        ],
        free: true, skipIf: !!r, lasting: true,
        note: (a, text = '') => (a === 'yes' && plainly(text, /^(yes|yeah|yep|yup|sure|we do|they do|always|every time)\b/) ? 'Staff pick a reason on every comp and discount here' : a === 'no' && plainly(text, /^(no|nope|nah|never|not really|we don'?t|they don'?t)\b/) ? 'Staff do not pick a reason on comps here' : null),
      },
      {
        // For cancelled cooked orders, the check that matters is whether anyone looks at them at close.
        id: 'close', ask: 'Does a manager look at the cancelled orders before closing each night?',
        why: 'A look at close catches a cancel made after the guest paid, and tells a slip from a habit.',
        answers: [
          { id: 'nightly', label: 'Every night', words: [...yes, /\b(every ?night|always|nightly|each night|every close)\b/] },
          { id: 'some', label: 'Sometimes', words: [/\b(sometimes|some nights|not always|now and then|when we remember|kinda|sorta)\b/] },
          { id: 'never', label: 'Never', words: [...no, /\b(never|nobody does|no one does)\b/] },
        ],
        free: true, skipIf: !voids, lasting: true, ack: (a, text = '') => (!a && text ? pushAck(text, voids) : null),
        note: (a, text = '') => (a === 'nightly' && plainly(text, /^(yes|yeah|yep|yup|sure|every|always|nightly|each|we do|they do)\b/) ? 'A manager looks at cancelled orders every night at close here' : a === 'never' && plainly(text, /^(no|nope|nah|never|not really|we don'?t|they don'?t|nobody|no one)\b/) ? 'Nobody looks at cancelled orders at close here' : null),
      },
      {
        id: 'policy', ask: 'Do you have a written comp policy?',
        why: 'A written policy lets staff fix a guest’s night with confidence and makes a talk about a pattern fair.',
        answers: [
          { id: 'yes', label: 'Yes, written down', words: [...yes, /\b(written|handbook|we have one)\b/] },
          // "We do, but nobody reads it" is a policy nobody follows: the "but" clause outweighs the "we do".
          { id: 'loose', label: 'Only by word of mouth', words: [/\b(word of mouth|kind of|kinda|sort of|sorta|informal|unwritten|everyone knows|loose|not really followed)\b/, /\bbut\b(?:\s+[\w']+)*?\s+(nobody|no one|never|not|old|outdated|ignored?|ignores|forgot(ten)?|lost)\b.*$/] },
          { id: 'no', label: 'No', words: [...no, /\b(none|never)\b(?! of)/] },
        ],
        free: true, skipIf: voids, lasting: true, ack: (a, text = '') => (!a && text ? pushAck(text, voids) : null),
        note: (a, text = '') => (a === 'yes' && plainly(text, /^(yes|yeah|yep|yup|sure|we do|we have|written)\b/) ? 'We have a written comp policy' : a === 'loose' ? 'Our comp policy is word of mouth, or nobody follows it' : a === 'no' && plainly(text, /^(no|nope|nah|not really|we don'?t|none$)\b/) ? 'We have no written comp policy' : null),
      },
      {
        id: 'meals', ask: 'Are staff meals rung in as comps?',
        why: 'Staff meals rung in as comps make comps look bigger and hide the real ones.',
        answers: [
          { id: 'comps', label: 'Yes, as comps', words: [...yes, /\bas comps?\b/] },
          { id: 'own', label: 'Under their own button', words: [/\b(own|separate|their own|staff meal) (button|key)\b/, /\bown button\b/] },
          { id: 'no', label: 'Not rung in', words: [...no, /\bnot rung\b/] },
        ],
        free: true, skipIf: voids, lasting: true,
        note: (a, text = '') => (a === 'comps' && plainly(text, /^(yes|yeah|yep|yup|sure|we do|they do|as comps?)\b/) ? 'Staff meals are rung in as comps here' : a === 'own' ? 'Staff meals have their own button here' : null),
      },
      {
        id: 'promo', ask: 'Is a promo or happy hour running on the register right now?',
        why: 'A promo shows up as discounts. A person can look high just because they work the promo shift.',
        answers: [{ id: 'yes', label: 'Yes', words: [...yes, /\b(happy hour|promo)\b/] }, { id: 'no', label: 'No', words: no }],
        free: true, skipIf: !(pat?.k === 'disc' || (!pat && (S(d)?.types?.disc?.week || 0) > 0)),
      },
    ];
    return all.filter((q) => !q.skipIf);
  },

  options(d, ctx = {}, slots = {}) {
    const out = [];
    if (!S(d) || !peopleOf(d).length) {
      out.push({
        id: 'add-data', title: 'Add your register exceptions',
        say: 'Export comps, discounts and cancelled orders by person for the last 28 days, or type them in.',
        tradeoff: 'It takes a few minutes in your POS reports. Until then I can only help with the policy.',
        effort: 'a few minutes', risk: { level: 'low', why: 'It changes nothing on the floor.' },
        act: { kind: 'go', page: 'inputs' }, proves: 'Once it is in, I show each person against their own normal range.', testable: false,
        chosen: { kind: 'data' },
      });
      out.push({
        id: 'policy', title: 'Write down a comp policy',
        say: 'A short policy your managers send to the team, ready to edit.',
        tradeoff: 'A policy only works if managers stick to it. Too strict, and staff stop fixing guests’ bad nights.',
        effort: 'today', risk: { level: 'low', why: 'Fixing a guest’s night stays allowed; it only adds a reason.' },
        act: { kind: 'email', ...policyDraft(d, slots) }, proves: 'Your register data, once it is in, shows comps and discounts week by week.', testable: false,
        chosen: { kind: 'data' },
      });
      return out;
    }
    const pats = patterns(d);
    const pat = pats[0] || null;
    const voids = pats.find((p) => p.k === 'postVoid');
    const give = pats.filter((p) => p.k !== 'postVoid');
    const giveStake = give.reduce((s, p) => s + p.weekly, 0);
    const r = reasonShare(d);
    const managerOk = slots.approve === 'manager';
    const knownRule = managerOk || slots.approve === 'anyone';
    const pr = groupProof(d);

    // The approval rule: a manager code on the kind that is out of range (cancelled orders have an approval sheet).
    // A rule the room already has is never offered again: with a manager already OKing every cancel, the approvals are what to look at.
    if (pat?.k === 'postVoid' && managerOk) {
      out.push({
        id: 'approver', title: 'Check which manager approved each one',
        say: 'A manager already OKs every cancel, so look at who approved them and when.',
        tradeoff: 'It needs the cancel report from your POS, and it can point at a manager, so keep it private.',
        effort: 'a few minutes', risk: { level: 'low', why: 'It changes nothing on the floor.' },
        act: { kind: 'email', ...approverDraft(d) }, proves: 'Whether the same few approvals keep coming up, by manager and by time of night.', testable: false,
        chosen: { kind: 'postVoid' },
      });
    } else if (pat?.k === 'postVoid' || (!pat && !managerOk)) {
      if (pat?.k === 'postVoid') {
        out.push({
          id: 'approval', title: 'Ask for a manager code to cancel a cooked order',
          say: 'A manager PIN and a reason on every cancel after the kitchen has the order. Nobody gets singled out.',
          tradeoff: 'Managers get called to the screen more on busy nights, and a slow OK can hold up a table.',
          stake: { value: voids.weekly, unit: 'a week', claim: 'obs' }, effort: 'today',
          // Honest: a PIN does hold the cancel until a manager comes.
          risk: { level: 'medium', why: 'A cancel waits for a manager. On a busy night that can hold a ticket, so keep a manager on the floor every shift.' },
          act: { kind: 'approve', id: 'void-reason' }, proves: 'The cancelled orders on the Giveaways chart, week by week, against the weeks before.', testable: true,
          chosen: { kind: 'postVoid' },
        });
        if (!knownRule) {
          out.push({
            id: 'check-setting', title: 'Check who can cancel a sent order',
            say: 'One look at your POS permissions tells us whether a manager code is already on.',
            tradeoff: 'It fixes nothing by itself, but it tells you which fix fits.',
            effort: 'a few minutes', risk: { level: 'low', why: 'It only asks a question.' },
            act: { kind: 'email', ...settingDraft(d) }, proves: 'Tell me what the setting says, and I will pick the fix that fits.', testable: false,
            chosen: { kind: 'setting' },
          });
        }
      } else {
        out.push({
          id: 'approval', title: 'Ask for a manager OK on comps and discounts',
          say: 'A manager code and a reason on every comp and discount.',
          tradeoff: 'Managers get called to the screen more on busy nights, and staff can feel watched.',
          effort: 'today', risk: { level: 'medium', why: 'A comp waits for a manager. On a busy night that can slow a table, so keep a manager on the floor.' },
          act: { kind: 'email', ...approvalDraft(d) }, proves: 'Comps and discounts on the Giveaways chart, week by week, against the weeks before.', testable: true,
          chosen: { kind: 'give' },
        });
      }
    } else if (give.length && !managerOk) {
      out.push({
        id: 'approval', title: 'Ask for a manager OK on comps and discounts',
        say: 'A manager code and a reason on every comp and discount, for everyone, so nobody is singled out.',
        tradeoff: 'Managers get called to the screen more on busy nights, and staff can feel watched.',
        stake: { value: giveStake, unit: 'a week', claim: 'obs' }, effort: 'today',
        risk: { level: 'medium', why: 'A comp waits for a manager. On a busy night that can slow a table, so keep a manager on the floor.' },
        act: { kind: 'email', ...approvalDraft(d) }, proves: 'Comps and discounts on the Giveaways chart, week by week, against the weeks before.', testable: true,
        chosen: { kind: 'give' },
      });
    }

    if (pat) {
      const named = can(ctx.role, 'staff.names');
      out.push({
        id: 'talk', title: named ? `Have a private word with the ${pat.role}` : `Ask your GM to have a private word with the ${pat.role}`,
        say: 'Talking points that start with a question, not a charge. It stays private.',
        tradeoff: managerOk ? 'Done badly it feels like an accusation and you can lose a good server. Check who approved each one first: the pattern may be a manager’s.' : 'Done badly it feels like an accusation and you can lose a good server. Ask before you tell.',
        stake: { value: pat.weekly, unit: 'a week', claim: 'obs' }, effort: 'a few minutes',
        risk: { level: 'medium', why: 'Trust is easy to lose. Keep it private and about the pattern, never the person.' },
        act: { kind: 'email', private: true, ...talkDraft(d, pat, ctx.role) }, proves: `Their ${KIND[pat.k].short} fall back inside their normal range on the next 28 days of register data.`, testable: true,
        // Pushback about watching or trusting staff is about this choice.
        objects: ['feel watched', 'trust', 'best server', 'accusation', 'singled out', 'talk'],
        chosen: { kind: pat.k },
      });
    }

    if (pat?.k === 'postVoid' && ['never', 'some'].includes(slots.close)) {
      out.push({
        id: 'nightly', title: 'Check the cancelled orders at close every night',
        say: 'A manager looks over the night’s cancels before closing. It catches one made after the guest paid.',
        tradeoff: 'It adds a few minutes to every close, and it fades if nobody owns it.',
        effort: 'a few minutes', risk: { level: 'low', why: 'It changes nothing for guests or staff.' },
        act: { kind: 'go', page: 'controls' }, proves: 'Cancelled orders on the Giveaways chart, week by week, against the weeks before.', testable: true,
        chosen: { kind: 'postVoid' },
      });
    }

    if ((r && r.blank > 0) || (!r && slots.reasons && slots.reasons !== 'yes')) {
      out.push({
        id: 'reasons', title: 'Make every comp and discount need a reason',
        say: r ? `${Math.round(r.share * 100)}% of comp and discount dollars have no reason. A required pick in the POS closes that.` : 'A required reason pick in the POS, from a short list.',
        tradeoff: 'One more tap at the screen. Staff pick the easiest reason if the list is long, so keep it short.',
        effort: 'a few minutes', risk: { level: 'low', why: 'It changes nothing for the guest.' },
        act: { kind: 'email', ...reasonsDraft(d) }, proves: r ? 'The share with no reason on the Staff page drops toward none.' : 'Once reasons are in your POS export, I can show what each giveaway is for.', testable: !!r,
        chosen: { kind: 'give' },
      });
    }

    if (slots.meals === 'comps') {
      out.push({
        id: 'meals', title: 'Give staff meals their own button',
        say: 'Staff meals stop hiding inside comps, so the real comps show.',
        tradeoff: 'Comps look lower overnight, but the food costs the same. It is about seeing clearly, not saving.',
        effort: 'a few minutes', risk: { level: 'low', why: 'Nothing changes for staff but the button.' },
        act: { kind: 'email', ...mealsDraft(d) }, proves: 'Comps on the register drop by what staff meals were; the meals show on their own.', testable: true,
        chosen: { kind: 'comps' },
      });
    }

    if (slots.policy !== 'yes') {
      // What the group's own proof says, as it is: a policy that held, or one that faded when nobody checked it.
      const tried = pr ? (pr.paused ? ' One of your restaurants tried this. It worked at first, then comps crept back.' : ' One of your restaurants did this and it held up.') : '';
      const loose = slots.policy === 'loose';
      out.push({
        id: 'policy', title: loose ? 'Re-send the policy and go over it at pre-shift' : 'Write down a comp policy',
        say: `${loose ? 'Your managers send it again and walk the team through it before a shift.' : 'A short policy your managers send to the team, ready to edit.'}${tried}`,
        tradeoff: loose || pr?.paused ? 'It fades unless someone checks it every week, so pair it with the weekly look.' : 'A policy only works if managers stick to it. Too strict, and staff stop fixing guests’ bad nights.',
        effort: 'today', risk: { level: 'low', why: 'Fixing a guest’s night stays allowed; it only adds a reason and an OK.' },
        act: { kind: 'email', ...policyDraft(d, slots) }, proves: 'The room’s giveaways as a share of sales on the Giveaways chart. The chart shows the change; it cannot prove the policy caused it.', testable: true,
        chosen: { kind: 'all' },
      });
    }

    out.push({
      id: 'review', title: 'Look at giveaways together every week',
      say: 'A few minutes with your managers on the Giveaways page, the same day each week.',
      tradeoff: 'It only works if one person owns it. Skip two weeks and it stops.',
      effort: 'a few minutes', risk: { level: 'low', why: 'It changes nothing on the floor.' },
      act: { kind: 'go', page: 'controls' }, proves: 'The room’s weekly share on the Giveaways chart stays inside its usual range.', testable: true,
      chosen: { kind: 'all' },
    });
    // At most five choices; the weekly review is the first to go. Each remembers the figure it is followed on, in dollars and as a share of sales.
    const five = out.length > 5 ? out.filter((o) => o.id !== 'review').slice(0, 5) : out;
    return five.map((o) => (o.chosen.kind === 'setting' ? o : { ...o, chosen: { ...o.chosen, was: weeklyOf(d, o.chosen.kind), wasShare: shareOf(d, o.chosen.kind) } }));
  },

  recommend(all, slots = {}) {
    let options = all;
    const has = (id) => options.some((o) => o.id === id);
    const opt = (id) => options.find((o) => o.id === id);
    const ap = slots.approve;
    const known = ap === 'anyone' || ap === 'manager';
    // A typed reply that pushed back ("my managers are slammed"): a manager OK is not the pick.
    const pushed = typeof ap === 'string' && !known && ap !== 'unsure' && (PUSHBACK.test(meaning(ap)) || CARE.test(meaning(ap)));
    // Said anywhere in the answers: they do not want staff to feel watched, so the private talk is never the pick.
    const careful = Object.values(slots).some((v) => typeof v === 'string' && CARE.test(meaning(v)));
    if (careful) options = options.filter((o) => o.id !== 'talk');
    const sheet = has('approval') && opt('approval').act?.kind === 'approve';
    if (has('add-data')) return { id: 'add-data', why: 'Without the register by person, I would only be guessing. The policy can go out while you wait.' };
    if (ap === 'manager' && slots.close === 'never' && has('nightly')) return { id: 'nightly', why: 'A manager OKs each cancel, but nobody looks at them afterward. A look at close is the missing check.' };
    if (ap === 'manager' && has('talk')) return { id: 'talk', why: 'A manager already OKs these, so the rule is there. Check who approved them, then have a private word.' };
    if (pushed && has('reasons')) return { id: 'reasons', why: 'A manager OK is a hard sell on busy nights. A reason picked on each one needs nobody at the screen.' };
    if (pushed && has('nightly')) return { id: 'nightly', why: 'A manager OK is a hard sell on busy nights. A look at close needs nobody at the screen during service.' };
    if (sheet && ap === 'anyone') return { id: 'approval', why: 'Anyone can cancel a cooked order now. A manager code settles most of it without singling anyone out.' };
    if (sheet && !known && !pushed) return { id: 'approval', why: 'First check who can cancel a sent order in your POS permissions. If anyone can, a manager code settles most of it.' };
    if (has('approval') && opt('approval').stake && ap !== 'manager' && !pushed) return { id: 'approval', why: 'A rule for everyone fixes the pattern without pointing at one person.' };
    if (slots.close === 'never' && has('nightly')) return { id: 'nightly', why: 'Nobody looks at the cancels after service. A few minutes at close catches the ones that need a question.' };
    if (slots.meals === 'comps' && has('meals')) return { id: 'meals', why: 'Staff meals inside comps hide the real ones. Fix the button first, then read the comps again.' };
    if (slots.policy === 'loose' && has('policy')) return { id: 'policy', why: 'A policy nobody follows is the usual gap. Re-send it, and keep the weekly look so it does not fade.' };
    if (slots.policy === 'no' && has('policy')) return { id: 'policy', why: 'Nothing written means every talk about comps is a matter of opinion. Write it down first.' };
    if (has('reasons')) return { id: 'reasons', why: 'A reason on each one is the cheapest fix and tells you what the rest are for.' };
    if (has('approval') && ap === 'anyone') return { id: 'approval', why: 'Anyone can do it now, so a manager OK is the simplest guard.' };
    if (has('review')) return { id: 'review', why: 'Nothing is out of range, so a short weekly look keeps it that way.' };
    const first = options[0] || all[0];
    return first ? { id: first.id, why: 'It is the quickest of these to do.' } : null;
  },

  followUp(d, ctx = {}, slots = {}, chosen = null) {
    if (!chosen) return { say: 'Nothing to check yet. Pick a choice and I will watch the register for it.', check: { status: 'unknown', proves: 'register' } };
    if (chosen.kind === 'data') {
      return peopleOf(d).length
        ? { say: 'Your register data is in. Now I can show each person against their normal range.', check: { status: 'worked', proves: 'register' } }
        : { say: 'No register data yet. Add comps, discounts and cancelled orders by person, and I will read them.', act: { kind: 'go', page: 'inputs' }, check: { status: 'waiting', proves: 'register' } };
    }
    if (chosen.kind === 'setting') {
      return { say: 'Tell me what the POS setting says, and I will pick the fix that fits.', detail: 'Who can cancel a sent order, and whether it asks for a manager code and a reason.', check: { status: 'unknown', proves: 'register' } };
    }
    const kind = KINDS.includes(chosen.kind) || ['give', 'all'].includes(chosen.kind) ? chosen.kind : 'all';
    const st = S(d);
    const was = Number(chosen.was);
    const now = weeklyOf(d, kind);
    const nowShare = shareOf(d, kind);
    // Compared as a share of sales, so a busy month does not look like a failure or a slow one like a win.
    // A thread saved before shares were kept falls back to its dollars over today's sales.
    const savedShare = Number(chosen.wasShare);
    const wasShare = Number.isFinite(savedShare) && chosen.wasShare !== '' && chosen.wasShare != null ? savedShare : Number.isFinite(was) && st?.sales > 0 ? (was * WEEKS) / st.sales : null;
    const label = kind === 'all' ? 'Giveaways' : kind === 'give' ? 'Comps and discounts' : KIND[kind].many.charAt(0).toUpperCase() + KIND[kind].many.slice(1);
    const what = KIND[kind]?.short || (kind === 'give' ? 'comps and discounts' : 'giveaways');
    const fresh = d?.room?.fromToast ? null : { kind: 'go', page: 'inputs' };
    if (!Number.isFinite(wasShare) || nowShare == null) {
      return { say: 'I can’t compare yet. Add the next 28 days of register data and I will check.', act: fresh, check: { status: 'unknown', proves: 'register' } };
    }
    // Too soon: the register's figures must reach two weeks past the day it was done.
    const done = Date.parse(chosen.doneAt || '');
    const through = registerThrough(d);
    if (Number.isFinite(done) && (through == null || through < done + SETTLE_DAYS * 86400000)) {
      return {
        say: `Too soon to tell. The register needs about two weeks of ${what} after the change, and I will check then.`,
        detail: `${label} are ${$(now)} a week on the register, from before the change.${fresh ? ' Add the next register exceptions on Data inputs once two weeks have passed.' : ' The next syncs from your POS bring the weeks I need.'}`,
        next: 'I will look again once two weeks of register data after the change are in.',
        later: 'I will look again once two weeks of register data after the change are in.',
        act: fresh, check: { status: 'waiting', proves: 'register', kind, now },
      };
    }
    const band = swing(d);
    const rel = wasShare > 0 ? (wasShare - nowShare) / wasShare : nowShare > 0 ? -1 : 0;
    if (rel > band) {
      const value = ((wasShare - nowShare) * st.sales) / WEEKS;
      return {
        say: `It is working. ${label} fell as a share of sales, worth about ${$(value)} a week at today’s sales.`,
        detail: `${label} are ${$(now)} a week now. The drop is bigger than the room’s normal week-to-week swing. The register is the proof, and it counts as saved only once it holds for six weeks.`,
        stake: { value, unit: 'a week', claim: 'obs' },
        check: { status: 'worked', proves: 'register', kind, now },
      };
    }
    if (rel < -band) {
      return {
        say: `It went the wrong way. ${label} are a bigger share of sales than before, ${$(now)} a week now.`,
        detail: 'Look at it by shift and by who approved each one on the Giveaways page before changing anything else.',
        act: { kind: 'go', page: 'controls' }, check: { status: 'worse', proves: 'register', kind, now },
      };
    }
    return {
      say: `No clear change yet. ${label} are ${$(now)} a week, inside the room’s normal swing.`,
      detail: fresh ? 'Add the next 28 days of register exceptions and I will read them again.' : 'Give it until the next sync from your POS.',
      act: fresh, check: { status: 'waiting', proves: 'register', kind, now },
    };
  },
};

export default controls;
