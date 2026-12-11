/**
 * Wage-and-hour rules for all 50 states and DC, dated and sourced, as of
 * AS_OF (sources.js). Pure data: lib/data/pay-rules.js reads it.
 *
 * `wage` is a list of minimum wage steps, oldest first. Each step holds from
 * its `from` date until the next one starts, so a step dated in the future
 * (January 1, 2027 and later) switches on by itself on that day:
 *   rate   the hourly minimum
 *   cash   the least an employer may pay a tipped employee in cash when it
 *          takes a tip credit; equal to `rate` where the state allows none
 *   tiers  other rates for some employers (by size, region or benefits)
 *   check  how sure we are (see sources.js); only official, two-sources and
 *          calculated figures are ever used to flag a wage
 *   src    source ids (sources.js)
 * Overtime is weekly after 40 hours at time and a half everywhere (the FLSA
 * covers nearly every restaurant). `daily`, `doubleAfter`, `seventhDay`
 * add the state's own lines. Break, reporting-time and split-shift rules are
 * plain-language summaries of the rule in the source named; every one is shown
 * with "confirm with your payroll provider". Never legal advice.
 *
 * Places a restaurant would choose that have no state rule above the federal
 * one carry the federal figures, marked as such, so a room anywhere gets
 * the rules that really apply and never a California rule by mistake.
 */

const w = (from, rate, cash, src, check = 'official', extra = {}) => ({ from, rate, cash: cash ?? rate, src, check, ...extra });
const FED = (note) => [w('2009-07-24', 7.25, 2.13, ['flsa', 'dolTipped'], 'official', { note: note || 'The federal minimum applies: the state has no higher rate of its own.' })];
const DOL = ['dolMin', 'dolTipped'];
const J27 = ['polsinelli2027', 'adp2027'];

const MEAL = 'dolMeal';
const REST = 'dolRest';

/** @type {Record<string, any>} */
export const STATES = {
  AL: { name: 'Alabama', wage: FED('Alabama has no state minimum wage, so the federal one applies.') },
  AK: {
    name: 'Alaska', daily: 8, wage: [w('2026-07-01', 14.0, null, DOL)],
    dailyNote: 'Daily overtime applies to employers with four or more employees.',
    exempt: { text: 'A salaried manager must earn at least $1,120 a week (twice the state minimum for a 40-hour week) to be exempt from overtime.', src: ['littler2026'], check: 'one-source' },
  },
  AZ: {
    name: 'Arizona', wage: [w('2026-01-01', 15.15, 12.15, DOL), w('2027-01-01', 15.65, 12.65, J27, 'two-sources', { cashCheck: 'calculated', cashNote: 'Arizona fixes the tip credit at $3.00, so the cash wage is the minimum less $3.00.' })],
  },
  AR: { name: 'Arkansas', wage: [w('2021-01-01', 11.0, 2.63, DOL)] },
  CA: {
    name: 'California', daily: 8, doubleAfter: 12, seventhDay: true, otSrc: ['caOvertime'],
    wage: [w('2026-01-01', 16.9, null, ['dolMin', 'dolTipped', 'dwtJan2026']), w('2027-01-01', 17.4, null, ['caDir2027', ...J27])],
    sectors: [{ who: 'Limited-service restaurants in chains with more than 60 locations nationally', rate: 20.0, check: 'summary', src: ['dwtJan2026'] }],
    breaks: {
      text: 'A 30-minute meal break has to start before the end of the fifth hour of work, and there is a paid 10-minute rest break for every four hours. Each day one is missed or late, the employee is owed one extra hour of pay.',
      say: 'Give a 30-minute meal break before the fifth hour ends, and a 10-minute rest every four hours. Miss one and you owe an extra hour of pay.',
      penalty: true, src: [MEAL, REST], check: 'official',
    },
    reporting: { text: 'Someone sent home before half their scheduled shift is owed reporting-time pay: half the shift, at least 2 hours and at most 4.', clearAfterMin: 240, todo: 'Send home someone who has worked at least half their scheduled shift.', src: ['reportingLittler'], check: 'summary' },
    split: { text: 'A shift split by an unpaid gap of more than an hour can owe a split-shift premium of one hour at minimum wage.', say: 'A lunch-then-dinner double with a long unpaid gap can cost you an extra hour of pay.', todo: 'Keep the gap under an hour, or use two people.', src: ['caOvertime'], check: 'summary' },
    exempt: { text: 'A salaried manager is only exempt from overtime if they earn at least twice the state minimum wage for full-time work ($70,304 a year in 2026, $72,384 from January 1, 2027) and spend most of their time managing. A chef who mostly works the line usually is not.', src: ['caDir2027'], check: 'official' },
  },
  CO: {
    name: 'Colorado', daily: 12, dailyNote: 'Overtime also starts after 12 consecutive hours, even across two days.',
    wage: [w('2026-01-01', 15.16, 12.14, DOL), w('2027-01-01', 15.71, 12.69, J27, 'two-sources')],
    breaks: { text: 'A 30-minute meal break for a shift over five hours, and a paid 10-minute rest break for every four hours worked.', say: 'Give a 30-minute meal break on any shift over five hours, and a 10-minute rest every four hours.', src: [MEAL, REST], check: 'official' },
  },
  CT: {
    name: 'Connecticut',
    wage: [w('2026-01-01', 16.94, 6.38, DOL, 'official', { tiers: [{ who: 'Bartenders who get tips', cash: 8.23 }] }), w('2027-01-01', 17.48, 6.38, J27, 'two-sources', { cashCheck: 'calculated', cashNote: 'Connecticut fixes the tipped cash wages in dollars ($6.38, bartenders $8.23).', tiers: [{ who: 'Bartenders who get tips', cash: 8.23 }] })],
    breaks: { text: 'A 30-minute meal break for anyone working seven and a half hours in a row, given after the first two hours and before the last two.', say: 'Anyone on seven and a half hours in a row gets a 30-minute meal break, after the first two hours and before the last two.', src: [MEAL], check: 'official' },
    reporting: { text: 'In restaurants and hotels, someone who reports for work is owed at least 2 hours of pay.', clearAfterMin: 120, todo: 'Keep anyone sent home on the clock for at least 2 hours, or pay the 2 hours.', src: ['reportingLittler'], check: 'summary' },
  },
  DE: {
    name: 'Delaware', wage: [w('2025-01-01', 15.0, 2.23, DOL)],
    breaks: { text: 'A 30-minute meal break for anyone working seven and a half hours in a row, given after the first two hours and before the last two.', say: 'Anyone on seven and a half hours in a row gets a 30-minute meal break, after the first two hours and before the last two.', src: [MEAL], check: 'official' },
  },
  DC: {
    name: 'District of Columbia', wage: [w('2026-07-01', 18.4, 10.3, ['dolMin', 'dolTipped', 'littler2026'])], nextNote: 'Washington, DC changes its minimum every July 1; the July 2027 rate is not announced yet.',
    reporting: { text: 'Someone who reports for a scheduled shift and gets less than 4 hours of work is owed 4 hours of pay, or their scheduled hours if the shift was shorter.', clearAfterMin: 240, todo: 'Keep anyone sent home on the clock for at least 4 hours, or pay the 4 hours.', src: ['reportingLittler'], check: 'summary' },
  },
  FL: { name: 'Florida', wage: [w('2026-09-30', 15.0, 11.98, ['dolTipped', 'littler2026'])], nextNote: 'Florida reached $15 on September 30, 2026; yearly inflation changes start in 2028.' },
  GA: { name: 'Georgia', wage: FED('Georgia’s own minimum is below the federal one, so the federal $7.25 applies to almost every restaurant.') },
  HI: { name: 'Hawaii', wage: [w('2024-01-01', 16.0, 14.75, DOL, 'official', { note: 'A tip credit is allowed only when cash wage plus tips is at least $7.00 above the minimum.' })], nextNote: 'Hawaii’s next step is $18.00 on January 1, 2028.' },
  ID: { name: 'Idaho', wage: [w('2009-07-24', 7.25, 3.35, DOL)] },
  IL: {
    name: 'Illinois', wage: [w('2025-01-01', 15.0, 9.0, DOL)],
    breaks: { text: 'A 20-minute meal break for anyone working seven and a half hours in a row, starting no later than the fifth hour.', say: 'Anyone on seven and a half hours in a row gets a 20-minute meal break, starting by the fifth hour.', src: [MEAL], check: 'official' },
  },
  IN: { name: 'Indiana', wage: [w('2009-07-24', 7.25, 2.13, DOL)] },
  IA: { name: 'Iowa', wage: [w('2009-07-24', 7.25, 4.35, DOL)] },
  KS: { name: 'Kansas', wage: [w('2009-07-24', 7.25, 2.13, DOL)] },
  KY: {
    name: 'Kentucky', wage: [w('2009-07-24', 7.25, 2.13, DOL)],
    breaks: { text: 'A meal break, usually 30 minutes, between the third and fifth hour of work, and a paid 10-minute rest break for every four hours.', say: 'Give a meal break between the third and fifth hour, and a 10-minute rest every four hours.', src: [MEAL, REST], check: 'official' },
  },
  LA: { name: 'Louisiana', wage: FED('Louisiana has no state minimum wage, so the federal one applies.') },
  ME: {
    name: 'Maine', wage: [w('2026-01-01', 15.1, 7.55, DOL), w('2027-01-01', 15.7, 7.85, J27, 'two-sources')],
    breaks: { text: 'A 30-minute break after six hours in a row, except where fewer than three people are on duty and they can take frequent paid breaks.', say: 'Give a 30-minute break after six hours in a row.', src: [MEAL], check: 'official' },
  },
  MD: { name: 'Maryland', wage: [w('2024-01-01', 15.0, 3.63, DOL)] },
  MA: {
    name: 'Massachusetts', wage: [w('2023-01-01', 15.0, 6.75, DOL)],
    breaks: { text: 'A 30-minute meal break for every six hours worked in a day, free of all duties.', say: 'Give a 30-minute meal break for every six hours worked.', src: [MEAL], check: 'official' },
    reporting: { text: 'Someone scheduled for three or more hours who is sent home with less work is owed at least 3 hours of pay at the minimum wage.', clearAfterMin: 180, todo: 'Keep anyone sent home on the clock for at least 3 hours, or pay the 3 hours.', src: ['reportingLittler'], check: 'summary' },
  },
  MI: { name: 'Michigan', wage: [w('2026-01-01', 13.73, 5.49, DOL), w('2027-01-01', 15.0, 6.3, ['dolTipped', ...J27], 'two-sources')], nextNote: 'Michigan’s tipped cash wage keeps rising each year until it is half the minimum in 2031.' },
  MN: {
    name: 'Minnesota', wage: [w('2026-01-01', 11.41, null, ['dolMin', 'dolTipped', 'mnDli2026']), w('2027-01-01', 11.87, null, J27, 'two-sources')],
    breaks: { text: 'Since January 1, 2026: a paid rest break of at least 15 minutes for every four hours in a row, and an unpaid 30-minute meal break for six or more hours in a row.', say: 'Give a paid 15-minute rest every four hours, and a 30-minute meal break on six hours or more.', src: ['mnDli2026'], check: 'official' },
  },
  MS: { name: 'Mississippi', wage: FED('Mississippi has no state minimum wage, so the federal one applies.') },
  MO: { name: 'Missouri', wage: [w('2026-01-01', 15.0, 7.5, DOL)], nextNote: 'Missouri stays at $15.00 in 2027 (no inflation change).' },
  MT: { name: 'Montana', wage: [w('2026-01-01', 10.85, null, DOL, 'official', { note: 'For businesses with sales over $110,000 a year.' }), w('2027-01-01', 11.2, null, J27, 'two-sources')] },
  NE: { name: 'Nebraska', wage: [w('2026-01-01', 15.0, 2.13, DOL), w('2027-01-01', 15.26, 2.13, J27, 'two-sources')] },
  NV: {
    name: 'Nevada', daily: 8, wage: [w('2024-07-01', 12.0, null, DOL)],
    dailyNote: 'Daily overtime is owed only to people paid less than one and a half times the minimum wage ($18.00 an hour).',
    breaks: { text: 'A 30-minute meal break for eight hours in a row, and a paid 10-minute rest break for every four hours.', say: 'Give a 30-minute meal break on an eight-hour shift, and a 10-minute rest every four hours.', src: [MEAL, REST], check: 'official' },
  },
  NH: {
    name: 'New Hampshire', wage: [w('2009-07-24', 7.25, 3.27, DOL)],
    breaks: { text: 'A 30-minute meal break after five hours in a row, unless the person can eat while working and the employer allows it.', say: 'Give a 30-minute meal break after five hours in a row.', src: [MEAL], check: 'official' },
    reporting: { text: 'Someone who reports for a scheduled shift is owed at least 2 hours of pay.', clearAfterMin: 120, todo: 'Keep anyone sent home on the clock for at least 2 hours, or pay the 2 hours.', src: ['reportingLittler'], check: 'summary' },
  },
  NJ: {
    name: 'New Jersey',
    wage: [w('2026-01-01', 15.92, 6.05, DOL, 'official', { tiers: [{ who: 'Employers with fewer than six employees, and seasonal employers', rate: 15.23 }] }), w('2027-01-01', 16.48, 6.61, J27, 'two-sources', { cashCheck: 'one-source', tiers: [{ who: 'Employers with fewer than six employees, and seasonal employers', rate: 16.25 }] })],
    reporting: { text: 'Someone who reports for work at the employer’s request is owed at least 1 hour of pay, unless they were offered the hours agreed for that day.', clearAfterMin: 60, todo: 'Keep anyone sent home on the clock for at least 1 hour, or pay the hour.', src: ['reportingLittler'], check: 'summary' },
  },
  NM: { name: 'New Mexico', wage: [w('2023-01-01', 12.0, 3.0, DOL)] },
  NY: {
    name: 'New York',
    wage: [w('2026-01-01', 16.0, null, ['dolMin', 'polsinelli2027'], 'official', { cashUnknown: true, note: 'Upstate rate. New York City, Long Island and Westchester pay more (below). The upstate tipped cash wage was not confirmed on an official page in this pass.' })],
    regions: {
      downstate: { name: 'New York City, Long Island and Westchester', wage: [w('2026-01-01', 17.0, 11.35, ['dolMin', 'nyTipped', 'polsinelli2027'])] },
    },
    nextNote: 'New York’s rates stay the same on January 1, 2027.',
    breaks: { text: 'A 30-minute meal break for a shift over six hours that runs through the 11 am to 2 pm lunch period; 20 more minutes between 5 and 7 pm for a shift that starts before 11 am and runs past 7 pm; and 45 minutes midway through a shift over six hours that starts between 1 pm and 6 am.', say: 'A shift over six hours gets a meal break, and a long double gets a second one.', src: [MEAL], check: 'official' },
    reporting: { text: 'In restaurants, someone who reports for one shift and is sent home is owed at least 3 hours of pay (6 hours for two shifts, 8 for three), or the scheduled hours if fewer.', clearAfterMin: 180, todo: 'Keep anyone sent home on the clock for at least 3 hours, or pay the 3 hours.', src: ['reportingLittler', 'nyHospitality'], check: 'summary' },
    split: { text: 'When the first start to the last finish of someone’s day is more than 10 hours, they are owed one extra hour at the basic minimum wage (spread of hours).', say: 'A day that runs more than 10 hours from first start to last finish costs an extra hour of pay.', todo: 'Keep each person’s day inside 10 hours, start to finish, or use two people.', src: ['nyHospitality'], check: 'summary' },
    exempt: { text: 'A salaried manager must earn at least $1,275 a week in New York City, Long Island and Westchester, or $1,199.10 a week in the rest of the state, to be exempt from overtime. These stay the same in 2027.', src: ['polsinelli2027'], check: 'one-source' },
  },
  NC: { name: 'North Carolina', wage: [w('2009-07-24', 7.25, 2.13, DOL)] },
  ND: {
    name: 'North Dakota', wage: [w('2009-07-24', 7.25, 4.86, DOL)],
    breaks: { text: 'A 30-minute meal break on a shift over five hours when two or more people are on duty.', say: 'Give a 30-minute meal break on any shift over five hours.', src: [MEAL], check: 'official' },
  },
  OH: { name: 'Ohio', wage: [w('2026-01-01', 11.0, 5.5, DOL, 'official', { note: 'For larger employers; smaller ones pay $7.25.' }), w('2027-01-01', 11.4, 5.7, J27, 'two-sources', { note: 'For employers with gross receipts over $419,000 a year; smaller ones pay $7.25.' })] },
  OK: { name: 'Oklahoma', wage: [w('2009-07-24', 7.25, 2.13, ['dolMin', 'dolTipped', 'okSQ832'], 'official', { note: 'Voters rejected State Question 832 on June 16, 2026, so no state increase is scheduled.' })] },
  OR: {
    name: 'Oregon', wage: [w('2026-07-01', 15.55, null, ['dolMin', 'dolTipped', 'littler2026'], 'official', { note: 'Standard rate. The Portland metro area pays more and nonurban counties less (below).' })],
    regions: {
      metro: { name: 'the Portland metro area', wage: [w('2026-07-01', 16.8, null, ['dolMin', 'dolTipped', 'littler2026'])] },
      nonurban: { name: 'a nonurban county', wage: [w('2026-07-01', 14.55, null, ['dolMin', 'dolTipped', 'littler2026'])] },
    },
    nextNote: 'Oregon changes its rates every July 1; the July 2027 rates are not announced yet.',
    breaks: { text: 'A 30-minute meal break for a shift of six hours or more, and a paid 10-minute rest break for every four hours.', say: 'Give a 30-minute meal break on six hours or more, and a 10-minute rest every four hours.', src: [MEAL, REST], check: 'official' },
    fairWorkweek: 'oregon',
  },
  PA: { name: 'Pennsylvania', wage: [w('2009-07-24', 7.25, 2.83, DOL)] },
  RI: {
    name: 'Rhode Island', wage: [w('2026-01-01', 16.0, 3.89, DOL), w('2027-01-01', 17.0, 3.89, J27, 'two-sources', { cashCheck: 'one-source' })],
    breaks: { text: 'A 20-minute meal break in a six-hour shift and 30 minutes in an eight-hour shift, where three or more people are on the shift.', say: 'Give a 20-minute break on a six-hour shift and 30 minutes on an eight-hour one.', src: [MEAL], check: 'official' },
    reporting: { text: 'Someone who reports for a scheduled shift is owed at least 3 hours of pay.', clearAfterMin: 180, todo: 'Keep anyone sent home on the clock for at least 3 hours, or pay the 3 hours.', src: ['reportingLittler'], check: 'summary' },
  },
  SC: { name: 'South Carolina', wage: FED('South Carolina has no state minimum wage, so the federal one applies.') },
  SD: { name: 'South Dakota', wage: [w('2026-01-01', 11.85, 5.93, DOL), w('2027-01-01', 12.3, 6.15, J27, 'two-sources')] },
  TN: {
    name: 'Tennessee', wage: FED('Tennessee has no state minimum wage, so the federal one applies.'),
    breaks: { text: 'An unpaid 30-minute break for anyone scheduled six hours in a row, not in the first hour. Tipped servers and bartenders may waive it in writing.', say: 'Give a 30-minute break on a six-hour shift. Tipped staff can waive it in writing.', src: [MEAL], check: 'official' },
  },
  TX: { name: 'Texas', wage: [w('2009-07-24', 7.25, 2.13, DOL)] },
  UT: { name: 'Utah', wage: [w('2009-07-24', 7.25, 2.13, DOL)] },
  VT: {
    name: 'Vermont', wage: [w('2026-01-01', 14.42, 7.21, DOL), w('2027-01-01', 14.91, 7.46, J27, 'two-sources')],
    breaks: { text: 'Reasonable chances during each shift to eat and use the restroom. No set length.', say: 'Give everyone a fair chance to eat and use the restroom on every shift.', src: [MEAL, REST], check: 'official' },
  },
  VA: { name: 'Virginia', wage: [w('2026-01-01', 12.77, 2.13, DOL), w('2027-01-01', 13.75, 2.13, [...J27, 'littler2026'], 'two-sources')], nextNote: 'Virginia’s next step is $15.00 on January 1, 2028.' },
  WA: {
    name: 'Washington', wage: [w('2026-01-01', 17.13, null, DOL), w('2027-01-01', 17.73, null, [...J27, 'millerNash2027'], 'two-sources')],
    breaks: { text: 'A 30-minute meal break for a shift over five hours, given between the second and fifth hour, and a paid 10-minute rest break for every four hours, with no more than three hours in a row without one.', say: 'Give a 30-minute meal break on any shift over five hours, and a 10-minute rest every four hours.', src: [MEAL, REST], check: 'official' },
  },
  WV: {
    name: 'West Virginia', wage: [w('2016-01-01', 8.75, 2.62, DOL)],
    breaks: { text: 'A 20-minute meal break for a shift of six hours or more, where people do not get breaks or cannot eat while working.', say: 'Give a 20-minute meal break on a six-hour shift.', src: [MEAL], check: 'official' },
  },
  WI: { name: 'Wisconsin', wage: [w('2009-07-24', 7.25, 2.33, DOL)] },
  WY: { name: 'Wyoming', wage: FED('Wyoming’s own minimum is below the federal one, so the federal $7.25 applies to almost every restaurant.') },
};

/** Federal rules, for a room whose state is not on file. Never shown as a state's rule. */
export const FEDERAL = { name: 'Federal', weekly: 40, premium: 0.5, daily: null, wage: [w('2009-07-24', 7.25, 2.13, ['flsa', 'dolTipped'])], exempt: { text: 'Under federal law a salaried manager must earn at least $684 a week to be exempt from overtime.', src: ['dolOvertime'], check: 'official' } };
