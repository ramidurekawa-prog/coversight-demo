/**
 * City and county rules on top of the state's, dated and sourced as of AS_OF
 * (sources.js). Pure data: lib/data/pay-rules.js reads it. Same step format
 * as states.js (`from`, `rate`, `cash`, `tiers`, `check`, `src`).
 *
 * Covered: every US city or county with its own minimum wage above its state's
 * in the sources named (California, Washington, Colorado, Arizona, Illinois,
 * Maryland, Maine, Minnesota, New Mexico, Nebraska), plus every city or state
 * with a fair workweek (schedule notice and rest between shifts) law that can
 * reach restaurants. A county ordinance that covers only unincorporated land
 * matches only when the room's county or city is that county.
 *
 * Where sources disagree, or only one gives a figure, the step is marked
 * one-source: it is said as "reported, not yet confirmed" and never used to
 * flag a wage. Hotel-only and healthcare-only rates are left out.
 */

const w = (from, rate, cash, src, check = 'two-sources', extra = {}) => ({ from, rate, cash: cash ?? rate, src, check, ...extra });
const CA26 = ['dwtJan2026', 'berkeleyLC', 'epiTracker'];
const CA27 = ['berkeleyLC', 'adp2027'];
const CAJUL = ['dwtJul2026', 'berkeleyLC', 'littler2026'];
const WA26 = ['waLocal'];
const WA27 = ['millerNash2027', 'adp2027'];

/* California cities and counties: no tip credit anywhere in the state. */
const CA = [
  { name: 'Alameda', wage: [w('2026-07-01', 17.76, null, CAJUL)], next: 'July 1' },
  { name: 'Belmont', wage: [w('2026-01-01', 18.95, null, CA26), w('2027-01-01', 19.6, null, CA27)] },
  { name: 'Berkeley', wage: [w('2026-07-01', 19.61, null, CAJUL)], next: 'July 1', fairWorkweek: 'berkeley' },
  { name: 'Burlingame', wage: [w('2026-01-01', 17.86, null, CA26), w('2027-01-01', 18.47, null, CA27)] },
  { name: 'Cupertino', wage: [w('2026-01-01', 18.7, null, CA26), w('2027-01-01', 19.25, null, CA27)] },
  { name: 'Daly City', wage: [w('2026-01-01', 17.5, null, CA26), w('2027-01-01', 18.1, null, CA27)] },
  { name: 'East Palo Alto', wage: [w('2026-01-01', 17.9, null, CA26), w('2027-01-01', 18.5, null, ['adp2027'], 'one-source', { note: 'Sources disagree on the 2027 rate ($18.50 and $19.25); the city had not confirmed it when checked.' })] },
  { name: 'El Cerrito', wage: [w('2026-01-01', 18.82, null, CA26), w('2027-01-01', 19.36, null, CA27)] },
  { name: 'Emeryville', wage: [w('2026-07-01', 20.34, null, CAJUL)], next: 'July 1', fairWorkweek: 'emeryville' },
  { name: 'Foster City', wage: [w('2026-01-01', 17.85, null, CA26), w('2027-01-01', 18.36, null, CA27)] },
  { name: 'Fremont', wage: [w('2026-07-01', 18.05, null, CAJUL)], next: 'July 1' },
  { name: 'Half Moon Bay', wage: [w('2026-01-01', 17.91, null, CA26), w('2027-01-01', 18.52, null, CA27)] },
  { name: 'Hayward', wage: [w('2026-01-01', 17.79, null, CA26, 'two-sources', { tiers: [{ who: 'Employers with 25 or fewer employees', rate: 16.9 }] }), w('2027-01-01', 18.39, null, CA27, 'two-sources', { tiers: [{ who: 'Employers with 25 or fewer employees', rate: 17.4 }] })] },
  { name: 'Los Altos', wage: [w('2026-01-01', 18.7, null, CA26), w('2027-01-01', 19.25, null, CA27)] },
  { name: 'Los Angeles', wage: [w('2026-07-01', 18.42, null, CAJUL)], next: 'July 1', note: 'Hotel workers have a higher rate of their own.' },
  { name: 'Los Angeles County', kind: 'county', unincorporated: true, wage: [w('2026-07-01', 18.47, null, CAJUL)], next: 'July 1' },
  { name: 'Malibu', wage: [w('2026-07-01', 17.91, null, CAJUL)], next: 'July 1' },
  { name: 'Menlo Park', wage: [w('2026-01-01', 17.55, null, CA26), w('2027-01-01', 18.05, null, CA27)] },
  { name: 'Milpitas', wage: [w('2026-07-01', 18.5, null, CAJUL)], next: 'July 1' },
  { name: 'Mountain View', wage: [w('2026-01-01', 19.7, null, CA26), w('2027-01-01', 20.25, null, CA27)] },
  { name: 'Novato', wage: [w('2026-01-01', 17.73, null, ['dwtJan2026', 'epiTracker'], 'two-sources', { note: 'For employers with 100 or more employees.', tiers: [{ who: 'Employers with 26 to 99 employees', rate: 17.46 }, { who: 'Employers with 25 or fewer employees', rate: 16.9 }] }), w('2027-01-01', 18.25, null, ['adp2027'], 'one-source', { note: 'Only one source gives the rate for employers with 100 or more employees.', tiers: [{ who: 'Employers with 26 to 99 employees', rate: 17.97 }, { who: 'Employers with 25 or fewer employees', rate: 17.4 }] })] },
  { name: 'Oakland', wage: [w('2026-01-01', 17.34, null, ['oaklandMW', ...CA26], 'official'), w('2027-01-01', 17.85, null, ['adp2027'], 'one-source', { note: 'Reported by one source; the city had not posted its 2027 rate when checked on December 10, 2026.' })], note: 'Hotel workers have a higher rate of their own.' },
  { name: 'Palo Alto', wage: [w('2026-01-01', 18.7, null, CA26), w('2027-01-01', 19.25, null, CA27)] },
  { name: 'Pasadena', wage: [w('2026-07-01', 18.57, null, CAJUL)], next: 'July 1' },
  { name: 'Petaluma', wage: [w('2026-01-01', 18.31, null, CA26), w('2027-01-01', 18.93, null, CA27)] },
  { name: 'Redwood City', wage: [w('2026-01-01', 18.65, null, CA26), w('2027-01-01', 19.3, null, CA27)] },
  { name: 'Richmond', wage: [w('2026-01-01', 19.18, null, CA26), w('2027-01-01', 19.61, null, CA27, 'two-sources', { tiers: [{ who: 'Employers paying at least $1.50 an hour toward health benefits', rate: 18.11 }] })] },
  { name: 'San Carlos', wage: [w('2026-01-01', 17.75, null, CA26), w('2027-01-01', 18.35, null, CA27)] },
  { name: 'San Diego', wage: [w('2026-01-01', 17.75, null, CA26), w('2027-01-01', 18.35, null, [...CA27, 'polsinelli2027'])] },
  { name: 'San Francisco', wage: [w('2026-07-01', 19.61, null, CAJUL)], next: 'July 1', fairWorkweek: 'sf' },
  { name: 'San Jose', wage: [w('2026-01-01', 18.45, null, CA26), w('2027-01-01', 19.0, null, CA27)] },
  { name: 'San Mateo', wage: [w('2026-01-01', 18.6, null, CA26), w('2027-01-01', 19.25, null, CA27)] },
  { name: 'San Mateo County', kind: 'county', unincorporated: true, wage: [w('2026-01-01', 17.95, null, CA26), w('2027-01-01', 18.58, null, CA27)] },
  { name: 'Santa Clara', wage: [w('2026-01-01', 18.7, null, CA26), w('2027-01-01', 19.25, null, CA27)] },
  { name: 'Santa Monica', wage: [w('2026-07-01', 18.47, null, CAJUL)], next: 'July 1', note: 'Hotels and businesses on hotel premises have a higher rate of their own.' },
  { name: 'Santa Rosa', wage: [w('2026-01-01', 18.21, null, CA26), w('2027-01-01', 18.83, null, CA27)] },
  { name: 'Sonoma', wage: [w('2026-01-01', 18.47, null, CA26, 'two-sources', { tiers: [{ who: 'Employers with 25 or fewer employees', rate: 17.38 }] }), w('2027-01-01', 19.1, null, CA27, 'two-sources', { tiers: [{ who: 'Employers with 25 or fewer employees', rate: 17.97 }] })] },
  { name: 'South San Francisco', wage: [w('2026-01-01', 18.15, null, CA26), w('2027-01-01', 18.75, null, CA27)] },
  { name: 'Sunnyvale', wage: [w('2026-01-01', 19.5, null, CA26), w('2027-01-01', 20.05, null, CA27)] },
  { name: 'West Hollywood', wage: [w('2026-01-01', 20.25, null, CA26), w('2027-01-01', 20.94, null, CA27)] },
];

/* Washington: no tip credit anywhere in the state. */
const WA = [
  { name: 'Bellingham', wage: [w('2026-01-01', 19.13, null, WA26, 'official'), w('2027-01-01', 19.73, null, WA27)] },
  { name: 'Burien', wage: [w('2026-05-27', 21.78, null, [...WA26, 'littler2026'], 'official', { note: 'For employers with more than 500 employees.', tiers: [{ who: 'Employers with 16 to 500 employees', rate: 20.78 }, { who: 'Employers with 15 or fewer employees', rate: 19.28 }] }), w('2027-01-01', 22.49, null, WA27, 'two-sources', { note: 'For employers with more than 15 employees. Burien’s rate is the subject of a lawsuit over conflicting ballot and council rates.', tiers: [{ who: 'Employers with 15 or fewer employees', rate: 20.49 }] })] },
  { name: 'Everett', wage: [w('2026-01-01', 20.77, null, WA26, 'official', { note: 'For employers with more than 500 employees.', tiers: [{ who: 'Employers with 15 to 499 employees', rate: 18.77 }] }), w('2026-07-01', 20.77, null, WA26, 'official', { tiers: [{ who: 'Employers with 15 to 499 employees', rate: 19.77 }] }), w('2027-01-01', 21.52, null, WA27, 'two-sources', { tiers: [{ who: 'Employers with 15 to 499 employees', rate: 20.52 }] }), w('2027-07-01', 21.52, null, ['millerNash2027'], 'one-source', { tiers: [{ who: 'Employers with 15 to 499 employees', rate: 21.52 }] })], note: 'Employers with fewer than 15 employees and under $2 million in revenue pay the state rate.' },
  { name: 'King County', kind: 'county', unincorporated: true, wage: [w('2026-01-01', 20.82, null, WA26, 'official', { note: 'For employers with more than 500 employees.', tiers: [{ who: 'Employers with 16 to 499 employees, or 15 or fewer with $2 million or more in revenue', rate: 19.82 }, { who: 'Employers with 15 or fewer employees and under $2 million in revenue', rate: 18.32 }] }), w('2027-01-01', 21.57, null, WA27, 'two-sources', { tiers: [{ who: 'Employers with 15 or fewer employees and under $2 million in revenue', rate: 19.57 }] })] },
  { name: 'Renton', wage: [w('2026-01-01', 21.57, null, WA26, 'official', { note: 'For employers with more than 500 employees.', tiers: [{ who: 'Employers with 15 to 500 employees', rate: 20.57 }] }), w('2026-07-01', 21.57, null, [...WA26, 'littler2026'], 'official'), w('2027-01-01', 22.28, null, WA27)], note: 'Employers with fewer than 15 employees and under $2 million in revenue pay the state rate.' },
  { name: 'SeaTac', wage: [w('2026-01-01', 20.74, null, WA26, 'official'), w('2027-01-01', 21.47, null, WA27)], note: 'Covers hospitality and transportation employers only.' },
  { name: 'Seattle', wage: [w('2026-01-01', 21.3, null, WA26, 'official'), w('2027-01-01', 22.14, null, [...WA27, 'polsinelli2027'])], fairWorkweek: 'seattle' },
  { name: 'Tukwila', wage: [w('2026-01-01', 21.65, null, WA26, 'official'), w('2027-01-01', 22.45, null, WA27)] },
];

const CO = [
  { name: 'Denver', wage: [w('2026-01-01', 19.29, 16.27, ['denver'], 'official'), w('2027-01-01', 19.84, 16.82, ['polsinelli2027', 'adp2027', 'epi2027'])] },
  { name: 'Boulder', wage: [w('2026-01-01', 16.82, 13.8, ['boulderCity', 'epi2027'], 'official'), w('2027-01-01', 18.17, 15.15, ['boulderCity', 'polsinelli2027', 'adp2027'], 'official', { cashCheck: 'calculated', cashNote: 'Boulder caps the tip credit at $3.02.' })] },
  { name: 'Boulder County', kind: 'county', unincorporated: true, wage: [w('2026-01-01', 16.82, 13.8, ['boulderCounty'], 'official'), w('2027-01-01', 17.43, 14.41, ['boulderCounty', 'adp2027'], 'official')] },
  { name: 'Edgewater', wage: [w('2026-01-01', 18.17, 13.5, ['edgewater'], 'official', { note: 'Edgewater raised its tip credit to $4.67 in 2026.' }), w('2027-01-01', 19.84, 19.84, ['adp2027', 'epi2027'], 'one-source', { cashUnknown: true, note: 'Sources disagree on the 2027 rate: the city’s page says $19.99, two compilations say $19.84 after an amendment. The tipped wage for 2027 was not set when checked.' })] },
];

const AZ = [
  { name: 'Flagstaff', wage: [w('2026-01-01', 18.35, null, ['epiTracker', 'epi2027']), w('2027-01-01', 18.95, null, ['polsinelli2027', 'adp2027', 'epi2027'])], note: 'Flagstaff allows no tip credit.' },
  { name: 'Tucson', wage: [w('2026-01-01', 15.45, 12.45, ['epiTracker', 'epi2027']), w('2027-01-01', 16.0, 13.0, ['polsinelli2027', 'adp2027', 'epi2027'])] },
];

const IL = [
  { name: 'Chicago', wage: [w('2026-07-01', 17.05, 12.96, ['littler2026', 'epiTracker'])], next: 'July 1', fairWorkweek: 'chicago', note: 'Chicago is phasing out the tip credit: full minimum for tipped staff from July 1, 2030 at employers with 21 or more employees (2033 for smaller ones).' },
  { name: 'Cook County', kind: 'county', wage: [w('2026-07-01', 15.4, 9.25, ['littler2026', 'epiTracker'])], next: 'July 1', note: 'Applies only where a town has not opted out of the county ordinance.' },
];

const MD = [
  { name: 'Montgomery County', kind: 'county', cities: ['Bethesda', 'Silver Spring', 'Rockville', 'Gaithersburg', 'Germantown', 'Wheaton', 'Potomac', 'Chevy Chase', 'Takoma Park', 'Olney', 'Kensington', 'Damascus', 'Poolesville', 'Clarksburg', 'Burtonsville', 'Aspen Hill'], wage: [w('2026-07-01', 18.0, 4.0, ['montgomeryMD', 'littler2026'], 'official', { note: 'For employers with 51 or more employees.', tiers: [{ who: 'Employers with 11 to 50 employees', rate: 16.5 }, { who: 'Employers with 10 or fewer employees', rate: 15.95 }] })], next: 'July 1' },
  { name: 'Howard County', kind: 'county', cities: ['Columbia', 'Ellicott City', 'Elkridge', 'Clarksville', 'Laurel', 'Jessup', 'Fulton', 'Savage', 'Marriottsville'], wage: [w('2026-01-01', 16.0, 3.63, ['epi2027', 'littler2026']), w('2027-01-01', 16.45, 3.63, ['adp2027'], 'one-source', { note: 'Reported by one source for larger employers; not confirmed by the county when checked.' })] },
];

const ME = [
  { name: 'Portland', wage: [w('2026-01-01', 16.75, 8.38, ['epi2027'], 'one-source'), w('2027-01-01', 17.75, 8.88, ['adp2027', 'epi2027'], 'two-sources', { cashCheck: 'one-source' })] },
  { name: 'Rockland', wage: [w('2026-01-01', 16.02, 8.01, ['epi2027'], 'one-source'), w('2027-01-01', 16.6, 8.3, ['adp2027'], 'one-source', { cashUnknown: true })] },
];

const MN = [
  { name: 'Minneapolis', wage: [w('2026-01-01', 16.37, null, ['mnDli2026'], 'official'), w('2027-01-01', 17.02, null, ['polsinelli2027', 'adp2027', 'epi2027'])] },
  { name: 'Saint Paul', aliases: ['St. Paul', 'St Paul'], wage: [w('2026-07-01', 16.37, null, ['mnDli2026', 'littler2026'], 'official', { note: 'For employers with 6 or more employees.', tiers: [{ who: 'Employers with 5 or fewer employees', rate: 14.25 }] }), w('2027-01-01', 17.02, null, ['stPaul2027'], 'official', { note: 'For employers with 101 or more employees.', tiers: [{ who: 'Employers with 6 to 100 employees', rate: 16.37 }, { who: 'Employers with 5 or fewer employees', rate: 14.25 }] }), w('2027-07-01', 17.02, null, ['stPaul2027'], 'official', { tiers: [{ who: 'Employers with 5 or fewer employees', rate: 15.0 }] })] },
];

const NM = [
  { name: 'Albuquerque', wage: [w('2027-01-01', 13.0, 7.2, ['polsinelli2027', 'adp2027', 'littler2026'], 'two-sources', { tiers: [{ who: 'Employers giving at least $2,500 a year in health or childcare benefits', rate: 12.0 }] })], note: 'Until January 1, 2027 Albuquerque matches the state’s $12.00.' },
  { name: 'Las Cruces', wage: [w('2026-01-01', 13.01, 5.2, ['epi2027'], 'one-source'), w('2027-01-01', 13.47, 5.39, ['polsinelli2027', 'adp2027', 'epi2027'])] },
  { name: 'Santa Fe', wage: [w('2026-03-01', 15.4, 3.0, ['littler2026'], 'one-source'), w('2027-01-01', 17.5, 17.5, ['adp2027'], 'one-source', { cashUnknown: true, note: 'Reported by one source; Santa Fe usually changes its rate on March 1.' })] },
  { name: 'Santa Fe County', kind: 'county', unincorporated: true, wage: [w('2026-03-01', 15.4, 4.62, ['littler2026'], 'one-source')] },
];

const NE = [
  { name: 'Lincoln', wage: [w('2026-07-18', 15.0, 2.13, ['littler2026'], 'one-source', { note: 'The same as the state rate; a court challenge was possible when it started.' })] },
];

/* New York and Oregon set their rates by region inside the state law (states.js `regions`). */
const NY_DOWNSTATE = ['New York', 'New York City', 'NYC', 'Manhattan', 'Brooklyn', 'Queens', 'Bronx', 'The Bronx', 'Staten Island', 'Yonkers', 'White Plains', 'New Rochelle', 'Mount Vernon', 'Hempstead', 'Long Beach', 'Glen Cove', 'Huntington', 'Babylon', 'Islip', 'Smithtown', 'Brookhaven', 'Garden City', 'Mineola', 'Freeport', 'Port Chester', 'Scarsdale', 'Rye', 'Peekskill', 'Southampton', 'East Hampton', 'Riverhead', 'Montauk'];
const NY_DOWNSTATE_COUNTIES = ['New York', 'Kings', 'Queens', 'Bronx', 'Richmond', 'Nassau', 'Suffolk', 'Westchester'];
const OR_METRO = ['Portland', 'Beaverton', 'Hillsboro', 'Gresham', 'Lake Oswego', 'Tigard', 'Tualatin', 'West Linn', 'Oregon City', 'Milwaukie', 'Happy Valley', 'Wilsonville', 'Sherwood', 'Troutdale', 'Fairview', 'Wood Village', 'Forest Grove', 'Cornelius', 'Gladstone'];
const OR_NONURBAN_COUNTIES = ['Baker', 'Coos', 'Crook', 'Curry', 'Douglas', 'Gilliam', 'Grant', 'Harney', 'Jefferson', 'Klamath', 'Lake', 'Malheur', 'Morrow', 'Sherman', 'Umatilla', 'Union', 'Wallowa', 'Wheeler'];
const OR_NONURBAN = ['Pendleton', 'Hermiston', 'Klamath Falls', 'Roseburg', 'Coos Bay', 'North Bend', 'Ontario', 'La Grande', 'Baker City', 'Prineville', 'Madras', 'Burns', 'Lakeview', 'Brookings', 'Gold Beach', 'John Day', 'Enterprise', 'Joseph', 'Boardman', 'Fossil', 'Condon', 'Moro'];

/** Which region of a state a city or county is in, for states that set rates by region. */
export const REGIONS = {
  NY: [{ id: 'downstate', cities: NY_DOWNSTATE, counties: NY_DOWNSTATE_COUNTIES }],
  OR: [{ id: 'metro', cities: OR_METRO, counties: [] }, { id: 'nonurban', cities: OR_NONURBAN, counties: OR_NONURBAN_COUNTIES }],
};

/** @type {Record<string, any[]>} */
export const LOCAL = {
  CA, WA, CO, AZ, IL, MD, ME, MN, NM, NE,
  NY: [{ name: 'New York City', aliases: ['New York', 'NYC', 'Manhattan', 'Brooklyn', 'Queens', 'Bronx', 'The Bronx', 'Staten Island'], fairWorkweek: 'nyc' }],
  PA: [{ name: 'Philadelphia', fairWorkweek: 'philadelphia', note: 'Pennsylvania does not let Philadelphia set its own minimum wage, so the state’s $7.25 applies.' }],
};

/**
 * Fair workweek laws (posted schedules, rest between shifts, pay for late
 * changes). Each says who it covers, because most reach only larger chains.
 */
export const FAIR_WORKWEEK = {
  berkeley: {
    place: 'Berkeley', covers: 'restaurants with at least 10 employees in Berkeley and 100 or more worldwide (franchises count the network)', noticeDays: 14, restHours: 11, restPay: 'time and a half for hours worked inside the 11 hours',
    change: 'one hour of pay for a change with less than 14 days’ notice; for a cut or cancel with less than 24 hours’ notice, 4 hours or the hours cut, whichever is less', src: ['berkeleyFWW'], check: 'official',
  },
  emeryville: {
    place: 'Emeryville', covers: 'fast food chains with 56 or more employees worldwide and 20 or more in Emeryville, and retail with 56 or more worldwide; full-service restaurants are not named', noticeDays: 14, restHours: null, restPay: '',
    change: 'for a cut shift, the remaining hours or 4 hours of pay, whichever is less', src: ['emeryvilleFWW'], check: 'official',
  },
  sf: {
    place: 'San Francisco', covers: 'formula retail businesses (40 or more locations worldwide and 20 or more employees in San Francisco), which can include chain restaurants', noticeDays: 14, restHours: null, restPay: '',
    change: '1 to 4 hours of pay for a change with less than 7 days’ notice, and 2 to 4 hours for an on-call shift not used', src: ['sfFRERO'], check: 'official', coverageNote: 'Whether a restaurant counts as formula retail depends on the city’s planning definition.',
  },
  seattle: {
    place: 'Seattle', covers: 'food service employers with 500 or more employees worldwide; full-service restaurants also need 40 or more full-service locations', noticeDays: 14, restHours: 10, restPay: 'time and a half for hours worked between a close and an open less than 10 hours apart',
    change: 'one hour of pay for added or moved hours, and half the hours lost when someone is sent home early', src: ['seattleFWW'], check: 'official',
  },
  oregon: {
    place: 'Oregon', covers: 'food service, retail and hospitality employers with 500 or more employees worldwide', noticeDays: 14, restHours: 10, restPay: 'time and a half for hours worked inside the 10 hours',
    change: 'one hour of pay for added or moved hours, and half pay for each scheduled hour cut or cancelled without 14 days’ notice', src: ['oregonFWW'], check: 'official',
  },
  chicago: {
    place: 'Chicago', covers: 'restaurants in large chains (the city’s thresholds), for staff earning up to $33.85 an hour or $64,945.55 a year from July 1, 2026', noticeDays: 14, restHours: 10, restPay: '1.25 times the normal rate for a shift starting less than 10 hours after the last one ended, with written consent',
    change: 'one hour of pay for a change with less than 14 days’ notice, and half the lost pay for a change within 24 hours', src: ['chicagoFWW', 'chicagoFWW2026'], check: 'two-sources',
  },
  philadelphia: {
    place: 'Philadelphia', covers: 'food service, retail and hospitality employers with 250 or more employees and 30 or more locations worldwide', noticeDays: 14, restHours: 9, restPay: '$40 for each shift inside the 9 hours, with consent',
    change: 'one hour of pay for added or moved hours, and half pay for each scheduled hour cut', src: ['phillyFWW'], check: 'official',
  },
  nyc: {
    place: 'New York City', covers: 'fast food chains with 30 or more locations nationally (full-service restaurants are not covered)', noticeDays: 14, restHours: 11, restPay: '$100 for each close then open less than 11 hours apart, with written consent',
    change: '$10 to $75 per change, by how late the notice is and whether hours were cut', src: ['nycFWW'], check: 'official',
  },
};
