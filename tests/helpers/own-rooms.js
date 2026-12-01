// Rooms on their own data (lib/data/empty.js) at each stage of being filled
// in, shared by the tests that check the engine and every reader of it.
import { applyInputs } from '../../lib/data/apply.js';
import { emptyRoom } from '../../lib/data/empty.js';
import { deriveRoom } from '../../lib/data/model.js';
import { buildSeed } from '../../lib/data/seed.js';
import { readToastExports } from '../../lib/data/toast.js';
import { toastFixture } from './toast-fixture.js';

const entry = (rows, opts) => ({ rows, opts, n: rows.length, date: '2026-11-30', label: 'test' });

/** The sample group with Oakland swapped for a room on its own data, then the given inputs. */
export function ownDataset(kinds = {}) {
  const ds = buildSeed();
  ds.rooms.oakland = emptyRoom({ id: 'oakland', name: 'Harbor Grill', short: 'Harbor', seats: 90 });
  /* A new group has no tests on record. */
  ds.proof = [];
  return applyInputs(ds, { oakland: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, Array.isArray(v) ? entry(v) : v])) });
}
export const ownRoom = (kinds) => deriveRoom(ownDataset(kinds), 'oakland');
export { entry };

/* Two full weeks, Mon Nov 16 to Sun Nov 29 2026. $1,000 a day in week one, $1,200 in week two; 50 guests a day; $300 labor a day. */
const day = (date, sales, extra = {}) => ({ date, sales, covers: 50, labor_cost: 300, ...extra });
export const WEEK1 = ['16', '17', '18', '19', '20', '21', '22'].map((d) => day(`2026-11-${d}`, 1000));
export const WEEK2 = ['23', '24', '25', '26', '27', '28', '29'].map((d) => day(`2026-11-${d}`, 1200));
export const DAYS = [...WEEK1, ...WEEK2];
export { day };
/* Menu: 100 burgers at $20 (cost $6) and 50 salads at $12 (cost $3). Sales 2,600, food 750, rate 750/2600. */
export const MENU = [
  { dish: 'Burger', category: 'Food', price: 20, cost: 6, units: 100 },
  { dish: 'Salad', category: 'Food', price: 12, cost: 3, units: 50 },
];
export const MENU_RATE = 750 / 2600;
export const TEAM = [
  { employee: 'Ana', role: 'Server', sales: 6000, post_send_voids: 30, comps: 60, discounts: 40, hours: 30, rate: 18 },
  { employee: 'Ben', role: 'Server', sales: 4000, post_send_voids: 20, comps: 20, discounts: 20, hours: 20, rate: 18 },
];
export const INVOICES = [{ item: 'Ground beef', unit: 'lb', vendor: 'Metro Meats', unit_price: 5.5, qty: 40 }];
export const COUNTS = [{ item: 'Ground beef', unit: 'lb', open: 20, received: 40, close: 15, unit_cost: 5.5, expected: 40 }];
export const CHANNELS = [
  { channel: 'Dine-in', sales: 7000, orders: 140, refunds: 0 },
  { channel: 'DoorDash', sales: 1400, orders: 35, refunds: 20 },
];
export const PROFILE = [{ name: 'Harbor Grill', seats: 90, covers: 400 }];

export const toastSummary = () => readToastExports(Object.entries(toastFixture()).map(([name, text]) => ({ name, text })));

/** Each stage a real room passes through, by name. */
export const OWN_SETS = {
  'nothing yet': {},
  'days only': { days: DAYS },
  'menu only': { recipes: MENU },
  'team only': { exceptions: TEAM },
  'invoices only': { invoices: INVOICES },
  'counts only': { counts: COUNTS },
  'channels only': { channels: CHANNELS },
  'profile only': { profile: PROFILE },
  'days and menu': { days: DAYS, recipes: MENU },
  'days with no guest counts, and menu': { days: DAYS.map(({ covers, ...r }) => r), recipes: MENU },
  'three weeks with one missing, and menu': { days: [...['02', '03', '04', '05', '06', '07', '08'].map((x) => day(`2026-11-${x}`, 900)), ...WEEK2], recipes: MENU },
  everything: { days: DAYS, recipes: MENU, exceptions: TEAM, invoices: INVOICES, counts: COUNTS, channels: CHANNELS, profile: PROFILE },
};

/** Every number anywhere in a value, with its path. */
export function numbers(x, path = 'd', out = [], seen = new Set(), depth = 0) {
  if (depth > 9 || (x && typeof x === 'object' && seen.has(x))) return out;
  if (typeof x === 'number') out.push([path, x]);
  else if (Array.isArray(x)) { seen.add(x); x.forEach((y, i) => numbers(y, `${path}[${i}]`, out, seen, depth + 1)); }
  else if (x && typeof x === 'object' && !(x instanceof Set) && !(x instanceof Map)) { seen.add(x); for (const [k, y] of Object.entries(x)) numbers(y, `${path}.${k}`, out, seen, depth + 1); }
  return out;
}
/** Every string anywhere in a value, with its path. */
export function strings(x, path = 'd', out = [], seen = new Set(), depth = 0) {
  if (depth > 9 || (x && typeof x === 'object' && seen.has(x))) return out;
  if (typeof x === 'string') out.push([path, x]);
  else if (Array.isArray(x)) { seen.add(x); x.forEach((y, i) => strings(y, `${path}[${i}]`, out, seen, depth + 1)); }
  else if (x && typeof x === 'object' && !(x instanceof Set) && !(x instanceof Map)) { seen.add(x); for (const [k, y] of Object.entries(x)) strings(y, `${path}.${k}`, out, seen, depth + 1); }
  return out;
}
export const notFinite = (x) => numbers(x).filter(([, n]) => !Number.isFinite(n)).map(([p]) => p);
/** Text that shows a broken figure to a person: NaN, undefined, null, Infinity, or a money sign with nothing after it. */
export const brokenText = (x) => strings(x).filter(([, s]) => /\bNaN\b|\bundefined\b|\bnull\b|Infinity|\$(?![\d(\/−-])/.test(s)).map(([p, s]) => `${p}: ${s.slice(0, 120)}`);
