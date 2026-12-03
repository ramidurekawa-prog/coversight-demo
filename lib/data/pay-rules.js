/* Wage-and-hour rules by state and city, as tables. Pure: the model prices
   overtime from them, and the playbook states them (lib/ai/playbook.js re-exports
   rulesFor). Never type a pay rate or state a rule for a place with no table. */

/** Federal wage-and-hour basics, used when a room's state is not known or has no table of its own. */
export const FEDERAL = { name: 'Federal', weekly: 40, premium: 0.5, daily: null };
/**
 * State rules. `weekly`/`daily` are the hours after which overtime starts and
 * `premium` is the extra share of the base wage it costs (0.5 = time and a half).
 */
const STATES = {
  CA: {
    name: 'California', weekly: 40, premium: 0.5, daily: 8, doubleAfter: 12, seventhDay: true, tipCredit: false,
    breaks: 'A 30-minute meal break has to start before the end of the fifth hour of work, and there is a paid 10-minute rest break for every four hours. Each day one is missed or late, the employee is owed one extra hour of pay.',
    reporting: 'Someone sent home before half their scheduled shift is owed reporting-time pay: half the shift, at least 2 hours and at most 4.',
    split: 'A shift split by an unpaid gap of more than an hour can owe a split-shift premium of one hour at minimum wage.',
    exempt: 'A salaried manager is only exempt from overtime if they earn at least twice the state minimum wage for full-time work and spend most of their time managing. A chef who mostly works the line usually is not.',
  },
};
/** City rules on top of the state's, keyed by state then city. */
const CITIES = {
  CA: {
    Oakland: { minWage: 'Oakland sets its own minimum wage above the state’s and raises it every January.' },
    Berkeley: { minWage: 'Berkeley sets its own minimum wage above the state’s and raises it every July.', fairWorkweek: 'Berkeley’s Fair Workweek rules can require two weeks’ notice of schedules, with extra pay for late changes. Whether they apply depends on how many people the group employs.' },
  },
};

/** The rules for where a room is. `known` is false when the room has no state on file. */
export function rulesFor(profile = {}) {
  const st = STATES[String(profile.state || '').toUpperCase()];
  const city = CITIES[String(profile.state || '').toUpperCase()]?.[profile.city] || {};
  return { known: !!st, where: st ? st.name : FEDERAL.name, city: profile.city || '', ...(st || FEDERAL), ...city };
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
