/**
 * Fix inputs first: which of a room's days are fit to learn from.
 *
 * Before anything trains on a room's history or scores itself against it
 * (Covercast's nightly score, the cost of a miss, a lever's size), the days
 * that look wrong are set aside. A day is left out when:
 *
 *   typo           its sales are far off its weekday's usual: the day loop's
 *                  own odd-day rule (lib/ai/loop.js dataChecks), applied to
 *                  the whole history wherever a weekday has enough earlier days
 *   partial        the POS said it could not give the covers (a std day with a
 *                  covers gap, or guests unknown), or the latest day under a
 *                  stale POS feed came in at under half its weekday's usual
 *   stale          the day is after a stale sales feed's last good day
 *   corrected      the POS changed the day after it first sent it by more than
 *                  5%, and the latest revision is under 2 days old (it may
 *                  still be moving)
 *   closed_marked  a person marked the day closed, yet it has sales
 *
 * A missing day is never invented and never "blocked": it is absent already,
 * and is only counted (`counts.missing`). A person's note on a day (they
 * checked it) lifts the typo, partial and closed reasons: their word is the
 * record. A holiday, or a day marked as an event in the forecast signals
 * (`special`), is busy or quiet for a reason: it is never called a typo or a
 * short day (only a jump of oddFactor squared, an extra zero, is a typo there), so Covercast can still learn what those days are worth. Only a room's own days are judged: the sample's days (source
 * 'sample') are the demo's fixed record and are never left out, so every
 * sample figure, forecast and move stays byte-for-byte the same.
 *
 * Pure: no clock (asOf is passed in), no randomness, no server imports.
 */

export const QUALITY_VERSION = 'quality-1';
export const BLOCK_REASONS = ['typo', 'partial', 'stale', 'corrected', 'closed_marked'];

/**
 * The same numbers as LOOP in lib/ai/loop.js (oddFactor, usualDays), mirrored
 * here rather than imported: loop.js pulls in Covercast, and Covercast may
 * later read this module. Keep the two in step; tests/day-quality.test.js
 * checks they match.
 */
export const QUALITY = {
  /** A day this many times off its weekday's usual is probably a typo (LOOP.oddFactor). */
  oddFactor: 2.5,
  /** Earlier days of the same weekday needed before a weekday has a usual (LOOP.usualDays). */
  usualDays: 3,
  /** How many earlier same weekdays the usual is the middle of (as in loop.js). */
  peerDays: 6,
  /** A revised day counts as corrected when a total moved by more than this share. */
  correctedShare: 0.05,
  /** A corrected day is used again once its latest revision is this many days old. */
  settleDays: 2,
  /** The latest day under a stale POS feed is partial below this share of its weekday's usual covers. */
  partialShare: 0.5,
};

/** Feeds whose staleness makes the sales days after them untrustworthy. */
const SALES_FEED = /toast|square|clover|lightspeed|revel|spoton|\bpos\b|sales/i;

import { holidayOn } from './forecast/calendar.js';

const DAY_MS = 864e5;
/** Weekday of an ISO date, 0 = Sunday (local here: page/service.js pulls in Covercast, which may read this module). */
const dayOfDate = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay();
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const msOf = (v) => {
  if (v == null || v === '') return null;
  const s = String(v);
  const t = Date.parse(ISO.test(s) ? `${s}T12:00:00Z` : s);
  return Number.isFinite(t) ? t : null;
};
const median = (xs) => { const a = [...xs].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const dateLabel = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

const WORDS = {
  typo: 'looks like a typo',
  partial: 'covers came in short or unknown',
  stale: 'came after the sales feed stopped',
  corrected: 'was changed by the POS after the fact',
  closed_marked: 'was marked closed but has sales',
};

/** Earlier days of the same weekday (up to QUALITY.peerDays), as loop.js reads them. */
function peersOf(days, i, key) {
  const dow = dayOfDate(days[i].iso);
  const out = [];
  for (let j = i - 1; j >= 0 && out.length < QUALITY.peerDays; j--) {
    if (dayOfDate(days[j].iso) === dow && finite(days[j][key])) out.unshift(days[j][key]);
  }
  return out;
}

/**
 * std day revisions → per date: the first and latest revision. Rows are
 * stored day rows ({ date, source, revision, totals, gaps, builtAt }); one
 * row per revision, any order.
 */
function revisionsByDate(std) {
  const by = new Map();
  for (const r of Array.isArray(std) ? std : []) {
    if (!r || !ISO.test(String(r.date || ''))) continue;
    const key = r.date;
    const g = by.get(key) ?? { first: r, latest: r };
    if ((+r.revision || 1) < (+g.first.revision || 1)) g.first = r;
    if ((+r.revision || 1) >= (+g.latest.revision || 1)) g.latest = r;
    by.set(key, g);
  }
  return by;
}

const moved = (a, b) => {
  if (!finite(a) || !finite(b)) return false;
  if (a === 0) return b !== 0;
  return Math.abs(b - a) / Math.abs(a) > QUALITY.correctedShare;
};

/**
 * Judge a room's days.
 * @param {{ days: { iso: string, covers: number|null, net: number|null, source?: string }[] } | null} series
 * @param {{ asOf?: string, feeds?: { name: string, state: string, lastDay?: string, dataEnd?: string }[], closed?: string[] | Set<string>, notes?: Record<string, string | { note?: string }>, std?: any[] | null, special?: string[] | Set<string> }} [opt]
 * @returns {{ version: string, days: { iso: string, ok: boolean, reasons: string[], note: string }[], blocked: Set<string>, counts: Record<string, number> }}
 */
export function dayQuality(series, { asOf, feeds = [], closed = [], notes = {}, std = null, special = [] } = {}) {
  const days = [...(series?.days || [])].filter((d) => d && ISO.test(String(d.iso || ''))).sort((a, b) => (a.iso < b.iso ? -1 : 1));
  const counts = Object.fromEntries([...BLOCK_REASONS, 'missing'].map((k) => [k, 0]));
  const blocked = new Set();
  if (!days.length) return { version: QUALITY_VERSION, days: [], blocked, counts };

  const closedSet = closed instanceof Set ? closed : new Set(Array.isArray(closed) ? closed : []);
  const noteOf = (iso) => { const n = notes?.[iso]; return typeof n === 'string' ? n : n && typeof n === 'object' ? String(n.note ?? '') || 'Checked by a person' : ''; };
  const specialSet = special instanceof Set ? special : new Set(Array.isArray(special) ? special : []);
  const confirmed = (iso) => !!notes?.[iso];
  /** A holiday or a marked event: its odd size is the point, never a typo. */
  const reasoned = (iso) => specialSet.has(iso) || !!holidayOn(iso);
  const asOfMs = msOf(asOf);
  const revs = revisionsByDate(std);

  // A stale sales feed: days after its last good day are not trusted.
  const staleFeeds = (feeds || []).filter((f) => f && f.state === 'stale' && SALES_FEED.test(String(f.name || '')));
  const staleAfter = staleFeeds.map((f) => f.lastDay ?? f.dataEnd).filter((x) => ISO.test(String(x || ''))).sort()[0] ?? null;
  const posStale = staleFeeds.length > 0;
  const lastIso = days.at(-1).iso;

  const out = days.map((d, i) => {
    const reasons = [];
    if (d.source !== 'sample') {
      const sure = confirmed(d.iso);
      const known = reasoned(d.iso);
      // typo: the loop's odd-day rule, on every day with enough earlier days of its weekday.
      if (!sure && finite(d.net) && d.net > 0) {
        const peers = peersOf(days, i, 'net');
        if (peers.length >= QUALITY.usualDays) {
          const ratio = d.net / median(peers);
          // A holiday or event may run far from its weekday: only an extra-zero-sized jump is a typo there.
          const f = known ? QUALITY.oddFactor ** 2 : QUALITY.oddFactor;
          if (ratio >= f || ratio <= 1 / f) reasons.push('typo');
        }
      }
      // partial: the POS could not say the covers, or the last day under a stale feed came in short.
      const rv = revs.get(d.iso);
      const latest = rv?.latest;
      const coversGap = latest && ((Array.isArray(latest.gaps) && latest.gaps.some((g) => /cover|guest/i.test(String(g)))) || (latest.totals && latest.totals.guests === null));
      let short = false;
      if (!known && posStale && d.iso === lastIso && finite(d.covers)) {
        const peers = peersOf(days, i, 'covers');
        if (peers.length >= QUALITY.usualDays && d.covers < QUALITY.partialShare * median(peers)) short = true;
      }
      if (!sure && (coversGap || short)) reasons.push('partial');
      // stale: after the stale sales feed's last good day.
      if (staleAfter && d.iso > staleAfter) reasons.push('stale');
      // corrected: changed after the fact by more than 5%, until the latest revision has settled.
      if (rv && (+latest.revision || 1) > 1 && rv.first !== latest) {
        const a = rv.first.totals || {}, b = latest.totals || {};
        if (moved(a.netCents, b.netCents) || moved(a.guests, b.guests)) {
          const at = msOf(latest.builtAt) ?? msOf(d.iso);
          if (asOfMs == null || at == null || asOfMs - at < QUALITY.settleDays * DAY_MS) reasons.push('corrected');
        }
      }
      // closed_marked: a person said closed, the day has sales.
      if (!sure && closedSet.has(d.iso) && ((finite(d.net) && d.net > 0) || (finite(d.covers) && d.covers > 0))) reasons.push('closed_marked');
    }
    for (const r of reasons) counts[r]++;
    if (reasons.length) blocked.add(d.iso);
    const note = noteOf(d.iso) || (reasons.length ? `Left out: ${WORDS[reasons[0]]}.` : '');
    return { iso: d.iso, ok: reasons.length === 0, reasons, note };
  });

  // Missing days: inside the span on file, on a weekday the room opens, not marked closed. Counted, never invented.
  const have = new Set(days.map((d) => d.iso));
  const openDows = new Set(days.map((d) => dayOfDate(d.iso)));
  for (let iso = days[0].iso; iso <= lastIso; iso = addDays(iso, 1)) {
    if (!have.has(iso) && !closedSet.has(iso) && openDows.has(dayOfDate(iso))) counts.missing++;
  }
  return { version: QUALITY_VERSION, days: out, blocked, counts };
}

/** Whether a day was left out. */
export function isBlocked(quality, iso) {
  return !!quality?.blocked?.has?.(iso);
}

/**
 * The series without its blocked days: gone from days, hours, quarters and
 * daily items, so a left-out day reads as missing, never as zero. The same
 * object back when nothing is blocked.
 */
export function cleanSeries(series, quality) {
  if (!series || !quality?.blocked?.size) return series;
  const keep = (rows) => (Array.isArray(rows) ? rows.filter((r) => !quality.blocked.has(r?.iso)) : rows);
  return { ...series, days: keep(series.days), hours: keep(series.hours), quarters: keep(series.quarters), items: keep(series.items) };
}

/**
 * A Sous fact for the Data Steward: which days were left out and why. Null
 * when nothing was. Every figure in `say` is in `text`.
 */
export function qualityFact(quality, roomName = '') {
  const left = (quality?.days || []).filter((d) => !d.ok);
  if (!left.length) return null;
  const n = left.length;
  const names = left.map((d) => dateLabel(d.iso));
  const list = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
  const shown = names.slice(0, 3);
  const said = names.length > 3 ? `${shown.join(', ')} and others` : list(shown);
  const where = roomName ? ` at ${roomName}` : '';
  const text = `${n} ${n === 1 ? 'day' : 'days'}${where} left out of learning and scoring: ${left.map((d) => `${dateLabel(d.iso)} (${d.reasons.map((r) => WORDS[r]).join('; ')})`).join(', ')}. A left-out day reads as missing, never as zero.`;
  return {
    id: 'data:blocked', topic: 'data', label: 'Days left out', go: 'inputs', text,
    say: `I left out ${n} ${n === 1 ? 'day' : 'days'} that ${n === 1 ? 'looks' : 'look'} wrong before learning from ${n === 1 ? 'it' : 'them'}: ${said}.`,
    // Only a fixed figure, or the day marked as an event, brings a day back: never promise that a bare "confirm" does.
    todo: n === 1 ? 'Check that day on Add & Manage Data. Fix the figure, or mark it as an event if it was one, and I will use it again.' : 'Check those days on Add & Manage Data. Fix the figures, or mark a day as an event if it was one, and I will use them again.',
  };
}
