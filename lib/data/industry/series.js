/**
 * Industry data registry (docs/NETWORK_LAYER.md section 5.1). Pure.
 *
 * This file names the public series Coversight can read about the industry:
 * food price indexes, minimum wage floors and calendars. It holds NO values.
 * Every value comes from a feed (switched on by an env key, see
 * server/industry-feeds.ts) or from a manual entry (manual.js). With neither,
 * the consumer says what is missing (index.js industryNeeds()).
 *
 * Source codes (`source.ref`): a ref is the source's own series code, copied
 * from its published catalog with that catalog page in `source.page`. None of
 * the codes could be confirmed against the live catalog when this file was
 * written, so every ref is null and the feed reports 'needs-ref' until someone
 * copies the code from the catalog. Never guess a code.
 *
 * Industry data is kept per group and is never pooled.
 */

export const INDUSTRY_VERSION = 'industry-1';

export const FOOD_CATEGORIES = ['beef', 'pork', 'poultry', 'seafood', 'dairy', 'eggs', 'produce', 'grains_bakery', 'fats_oils', 'beverages'];

/** Days after which a value is stale, by cadence. Shape rules, not industry figures. */
export const STALE_AFTER = { monthly: 45, yearly: 400, event: 30 };

const FOOD_LABEL = {
  beef: 'Beef prices',
  pork: 'Pork prices',
  poultry: 'Poultry prices',
  seafood: 'Seafood prices',
  dairy: 'Dairy prices',
  eggs: 'Egg prices',
  produce: 'Produce prices',
  grains_bakery: 'Grain and bakery prices',
  fats_oils: 'Fats and oils prices',
  beverages: 'Beverage prices',
};

/** Where the food indexes come from. Host is on the allow list; the code is not yet confirmed. */
const PPI_SOURCE = Object.freeze({
  name: 'US Bureau of Labor Statistics, Producer Price Index',
  host: 'api.bls.gov',
  ref: null,
  page: 'https://www.bls.gov/ppi/',
});

const freezeDef = (d) => Object.freeze({ ...d, source: Object.freeze({ ...d.source }) });

const foodDef = (category) => freezeDef({
  id: `food.index.${category}`,
  kind: 'food_index',
  label: `${FOOD_LABEL[category]}, producer index`,
  unit: 'index',
  region: 'US',
  cadence: 'monthly',
  category,
  source: PPI_SOURCE,
  staleAfterDays: STALE_AFTER.monthly,
});

const HOLIDAYS = freezeDef({
  id: 'calendar.holidays.US',
  kind: 'calendar',
  label: 'US holidays',
  unit: 'dates',
  region: 'US',
  cadence: 'event',
  // Read from lib/data/forecast/calendar.js holidaysOfYear(). Dates only:
  // no effect size is ever attached; Covercast learns effects per room.
  source: { name: 'Coversight calendar rules', host: null, ref: null, page: null },
  staleAfterDays: STALE_AFTER.event,
});

/** The fixed registry: the food indexes and the US holiday calendar. */
export const SERIES = Object.freeze([...FOOD_CATEGORIES.map(foodDef), HOLIDAYS]);

const STATE_RE = /^[A-Z]{2}$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** 'Walnut Creek' -> 'walnut-creek'. Empty string when nothing usable is left. */
export function citySlug(city) {
  return String(city ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

const normState = (state) => {
  const s = String(state ?? '').trim().toUpperCase();
  return STATE_RE.test(s) ? s : null;
};

/**
 * The minimum wage series for a state, or a city in it. Made on demand.
 * Manual only (host null): no allow-listed feed publishes it. Null for a bad state.
 */
export function wageSeriesFor(state, city) {
  const st = normState(state);
  if (!st) return null;
  const slug = city ? citySlug(city) : '';
  const local = !!slug;
  return freezeDef({
    id: local ? `wage.floor.${st}.${slug}` : `wage.floor.${st}`,
    kind: 'wage_floor',
    label: local ? `Minimum wage, ${String(city).trim()} ${st}` : `Minimum wage, ${st}`,
    unit: 'usd_per_hour',
    region: local ? `${st}:${slug}` : st,
    cadence: 'yearly',
    source: { name: local ? 'City labor office' : 'State labor department', host: null, ref: null, page: null },
    staleAfterDays: STALE_AFTER.yearly,
  });
}

/** Local events for a state. Manual only. Null for a bad state. */
export function eventSeriesFor(state) {
  const st = normState(state);
  if (!st) return null;
  return freezeDef({
    id: `calendar.events.${st}`,
    kind: 'calendar',
    label: `Local events, ${st}`,
    unit: 'dates',
    region: st,
    cadence: 'event',
    source: { name: 'Entered by you', host: null, ref: null, page: null },
    staleAfterDays: STALE_AFTER.event,
  });
}

/** The def for any series id, including made-on-demand wage and event ids. Null when unknown. */
export function seriesById(id) {
  if (typeof id !== 'string' || id.length > 80) return null;
  const fixed = SERIES.find((s) => s.id === id);
  if (fixed) return fixed;
  let m = /^wage\.floor\.([A-Z]{2})$/.exec(id);
  if (m) return wageSeriesFor(m[1]);
  m = /^wage\.floor\.([A-Z]{2})\.([a-z0-9-]{1,40})$/.exec(id);
  if (m && SLUG_RE.test(m[2])) {
    // The label needs a place name; the slug is the best we have from an id alone.
    const place = m[2].split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
    const def = wageSeriesFor(m[1], place);
    return def && def.id === id ? def : null;
  }
  m = /^calendar\.events\.([A-Z]{2})$/.exec(id);
  if (m) return eventSeriesFor(m[1]);
  return null;
}
