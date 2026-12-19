/**
 * What works at restaurants like yours: the shared playbook.
 *
 * Every group that says yes (`network.share`) adds its rooms' shared decision
 * records (lib/ai/record.js `shareable()`) to one pool. For the room in view,
 * this finds the restaurants most like it (same kind of place, a similar
 * size, the same state counts extra) in *other* groups and says, per lever,
 * how the changes they tested came out. Learning inside a group stays in the
 * casebook; this adds what other groups learned.
 *
 * Honesty rules (docs/NETWORK.md):
 *  - Nothing shows until the pool holds the spec's floor (`NETWORK`: 20
 *    restaurants from 5 groups). Until then the screen says "not yet" and how far.
 *  - A lever's entry needs at least `MIN_LOCATIONS` similar restaurants, so no
 *    entry can be traced to one place.
 *  - Counts before rates: a typical result shows only with `MIN_RATE_N` clear reads.
 *  - Results are shares of weekly sales from other restaurants. They are never
 *    turned into this room's dollars and never added to anything: they say
 *    what happened elsewhere, not what will happen here.
 *  - A result counts as held only when nothing says the change was not made:
 *    a record whose change is still waiting, is not in the data or is
 *    contradicted by it (`exec`, lib/ai/evidence.js) is "tested, not
 *    confirmed". It counts in `tested` and `unconfirmed`, never in `held`.
 *  - Sample groups never join the pool (they are all copies of one sample).
 *
 * Pure.
 */
import { CONSULTANTS, MIN_RATE_N, NETWORK, endingOf } from './casebook.js';
import { shownCount } from './benchmarks.js';
import { K_ANON } from './patterns.js';
import { PRIVATE_LEVERS, bandIndex, execState, notMade } from './record.js';

/** Similar restaurants a lever needs before its entry shows. */
export const MIN_LOCATIONS = 3;

/**
 * How alike two situations are: null when not comparable (a different kind of
 * place, or sizes more than one band apart), else a score (higher is closer).
 */
export function likeness(a, b) {
  if (!a || !b || a.format !== b.format || (a.industry || 'restaurant') !== (b.industry || 'restaurant')) return null;
  const ia = bandIndex(a.size);
  const ib = bandIndex(b.size);
  if (ia < 0 || ib < 0 || Math.abs(ia - ib) > 1) return null;
  return 1 + (ia === ib ? 1 : 0) + (a.state && a.state === b.state ? 1 : 0);
}

/** Restaurants and groups in a pool. */
export function poolSize(pool) {
  const rows = (pool || []).filter((p) => p && p.group && p.location);
  return { locations: new Set(rows.map((p) => p.location)).size, groups: new Set(rows.map((p) => p.group)).size };
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * The playbook for one room.
 * @param {{ group: string, location: string, situation: any, records: any[] }[]} pool every shared room
 * @param {any} situation the room in view (record.js situationOf())
 * @param {{ group?: string }} [opts] the viewer's own group, left out (its learning is already in the casebook)
 */
export function playbook(pool, situation, { group } = {}) {
  const size = poolSize(pool);
  const on = size.locations >= NETWORK.locations && size.groups >= NETWORK.groups;
  const like = (pool || []).filter((p) => p && p.group !== group && likeness(situation, p.situation) != null);
  const similar = poolSize(like);
  const levers = {};
  if (on) {
    for (const c of CONSULTANTS.filter((x) => !PRIVATE_LEVERS.includes(x.lever))) {
      const rows = like.flatMap((p) => (p.records || []).filter((r) => r && r.lever === c.lever && r.done === 'tested').map((r) => ({ ...r, at: p.location })));
      const places = new Set(rows.map((r) => r.at)).size;
      if (places < MIN_LOCATIONS) continue;
      const clear = rows.filter((r) => r.ending !== 'open' && !endingOf(r.ending).noRead && endingOf(r.ending).result);
      // A change nobody can show was made cannot have held, and cannot have failed either: it is left out
      // of the results counted (`reads`) altogether and reported beside them as `unconfirmed`.
      const unconfirmed = clear.filter((r) => endingOf(r.ending).held && notMade(r));
      const read = clear.filter((r) => !unconfirmed.includes(r));
      const held = read.filter((r) => endingOf(r.ending).held);
      const shares = held.map((r) => r.measured?.point).filter(Number.isFinite);
      levers[c.lever] = {
        lever: c.lever, area: c.area, locations: places, tested: rows.length,
        reads: read.length, held: held.length,
        // Held results whose change the data itself shows was made, and results left out of `reads` and `held` because it was not.
        confirmed: held.filter((r) => execState(r) === 'confirmed').length, unconfirmed: unconfirmed.length,
        reversed: read.filter((r) => r.ending === 'reversed').length,
        open: rows.filter((r) => r.ending === 'open').length,
        // Which kinds of move were tested, most first, so a cut is read beside cuts.
        kinds: Object.entries(rows.reduce((m, r) => ({ ...m, [r.kind || 'other']: (m[r.kind || 'other'] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1]).map(([kind, n]) => ({ kind, n })),
        // The typical held result, as a share of weekly sales, only with enough clear reads.
        typical: read.length >= MIN_RATE_N && shares.length ? median(shares) : null,
      };
    }
  }
  return { on, size, need: NETWORK, similar, levers };
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const pct = (x) => `${(Math.round(x * 1000) / 10).toFixed(1)}%`;

/** One sentence on a lever's entry, for a person who will not read more. */
export function playbookSay(e) {
  if (!e) return '';
  const loose = e.unconfirmed ? ` ${e.unconfirmed === 1 ? '1 more was' : `${e.unconfirmed} more were`} tested but the change was never confirmed, so ${e.unconfirmed === 1 ? 'it is' : 'they are'} not counted.` : '';
  if (!e.reads) return `${plural(e.tested, 'change')} in ${e.area} at ${plural(e.locations, 'restaurant')} like yours. None has a clear result yet.${e.unconfirmed ? loose.replace(' more', '') : ''}`;
  const typical = Number.isFinite(e.typical) ? ` When it held, the typical result was ${pct(e.typical)} of weekly sales there.` : '';
  return `At ${plural(e.locations, 'restaurant')} like yours, ${e.held} of ${plural(e.reads, 'clear result')} in ${e.area} held up${e.reversed ? `, ${e.reversed} broke a guardrail` : ''}.${loose}${typical}`;
}

/** Where the network stands, in one sentence. */
export function networkSay(book) {
  const s = book?.size || { locations: 0, groups: 0 };
  const n = book?.similar?.locations || 0;
  if (book?.on) return `${plural(s.locations, 'restaurant')} from ${plural(s.groups, 'group')} share what worked. ${n === 1 ? '1 is' : `${n} are`} like yours.`;
  // Never the exact count below the floor: read to read it would show one restaurant joining (shownCount).
  const shown = shownCount(s.locations, K_ANON.restaurants);
  return `Not yet: this needs ${NETWORK.locations} restaurants from ${NETWORK.groups} groups. ${shown ? `At least ${shown}` : `Fewer than ${K_ANON.restaurants}`} so far.`;
}

/**
 * The network as records Sous answers from: where it stands, and each lever
 * with an entry. Figures are counts and shares already in the playbook.
 */
export function playbookFacts(book) {
  if (!book) return [];
  const out = [{
    id: 'network', topic: 'track', label: 'Restaurants like yours', go: 'how',
    text: `${networkSay(book)} Results from other restaurants say what happened there, not what will happen here; nothing from them counts as saved.`,
    say: networkSay(book),
    todo: book.on ? 'Look for the "Restaurants like yours" line on a move.' : 'Say yes to sharing on How We Work, so you count toward it.',
  }];
  for (const e of Object.values(book.levers || {})) {
    const c = CONSULTANTS.find((x) => x.lever === e.lever);
    out.push({ id: `network:${c.page}`, topic: 'track', also: [c.topic], label: `${e.area.charAt(0).toUpperCase()}${e.area.slice(1)} elsewhere`, go: 'how', text: playbookSay(e), say: playbookSay(e), todo: '' });
  }
  return out;
}
