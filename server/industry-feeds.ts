// Industry feeds (docs/NETWORK_LAYER.md section 5.4). Public data about the
// industry, kept per group and never pooled.
//
// Each feed switches on with its key in the environment and stays off (never
// an error) without it; a manual entry (`industry.entries`, no form yet)
// covers the same ground either way and wins over a feed for the same month.
// Notes are owner copy: they never name an env variable.
//
//  - BLS_API_KEY: US Bureau of Labor Statistics Public Data API v2
//    (https://www.bls.gov/developers/api_signature_v2.htm). Request is a POST
//    to /publicAPI/v2/timeseries/data/ with the key in the JSON body; the
//    answer is Results.series[].data[] of { year, period 'M01'..'M13', value }.
//  - FRED_API_KEY: Federal Reserve Bank of St. Louis FRED API
//    (https://fred.stlouisfed.org/docs/api/fred/series_observations.html).
//    GET /fred/series/observations; the answer is observations[] of
//    { date 'YYYY-MM-DD', value } where '.' means no value.
//
// Written from those documented shapes. The ten food index codes were checked
// on data.bls.gov on 2026-12-19 (lib/data/industry/series.js PPI_REF); a live
// keyed call has not been made from here. FRED republishes the same ten
// series under the same codes (each opened on fred.stlouisfed.org/series/<code>
// on 2026-12-19): a food index is read from BLS when its key is set, else from
// FRED when that key is set (`source.mirror`), never from a different series.
//
// Rules: only INDUSTRY_HOSTS are ever called; a def naming any other host is
// refused before any request. Never throws into a caller. 8 s timeout per
// request, 6 h in-memory cache. Keys are never logged, returned, or put in a
// note; error text from the network is never passed through (it can carry
// the request URL, which for FRED holds the key).

import { holidaysOfYear } from '../lib/data/forecast/calendar.js';
import { MANUAL_PATH, VALUE_RANGE } from '../lib/data/industry/manual.js';

type Fetch = typeof fetch;

export type SeriesDef = {
  id: string;
  kind: 'food_index' | 'wage_floor' | 'calendar';
  label: string;
  unit: 'index' | 'usd_per_hour' | 'dates';
  region: string;
  cadence: 'monthly' | 'yearly' | 'event';
  category?: string;
  source: { name: string; host: string | null; ref: string | null; page: string | null; mirror?: { name: string; host: string; ref: string; page: string } };
  staleAfterDays: number;
};
export type IndustryPoint = { series: string; period: string; value: number | null; label?: string; asOf: string; from: 'feed' | 'manual' };

export const INDUSTRY_HOSTS = ['api.bls.gov', 'api.stlouisfed.org'] as const;
type Host = (typeof INDUSTRY_HOSTS)[number];
export type IndustryFeedState = 'off' | 'ok' | 'down' | 'needs-ref' | 'not-allowed';
export type IndustryFeedStatus = { series: string; state: IndustryFeedState; note: string; asOf?: string };

const KEY_ENV: Record<Host, 'BLS_API_KEY' | 'FRED_API_KEY'> = { 'api.bls.gov': 'BLS_API_KEY', 'api.stlouisfed.org': 'FRED_API_KEY' };
const HOST_NAME: Record<Host, string> = { 'api.bls.gov': 'Bureau of Labor Statistics', 'api.stlouisfed.org': 'St. Louis Fed (FRED)' };
const REF_RE = /^[A-Za-z0-9_.-]{1,40}$/;
const TIMEOUT_MS = 8000;
const CACHE_MS = 6 * 36e5;
const MANUAL: string = MANUAL_PATH;

const cache = new Map<string, { at: number; points: IndustryPoint[] }>();
/** For tests: forget cached feed answers. */
export function clearIndustryCache(): void { cache.clear(); }

const isHost = (h: unknown): h is Host => typeof h === 'string' && (INDUSTRY_HOSTS as readonly string[]).includes(h);
const day = (d: Date) => d.toISOString().slice(0, 10);

/** A value as a number in the unit's range, or null (dropped, never zeroed). */
function num(raw: unknown, unit: SeriesDef['unit']): number | null {
  if (typeof raw !== 'number' && typeof raw !== 'string') return null;
  const s = typeof raw === 'string' ? raw.trim() : raw;
  if (s === '' || s === '.' || s === '-') return null;
  const n = typeof s === 'number' ? s : Number(s);
  const range = VALUE_RANGE[unit] as readonly [number, number] | null;
  if (!Number.isFinite(n) || !range || n < range[0] || n > range[1]) return null;
  return n;
}

const periodFor = (cadence: SeriesDef['cadence'], date: string): string | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return cadence === 'monthly' ? date.slice(0, 7) : cadence === 'yearly' ? date.slice(0, 4) : date;
};

/**
 * Run one request and read its JSON body under one hard timeout, even if
 * fetchImpl ignores the signal. The timer runs until the body is read: a
 * server that sends headers and then stalls the body is still cut off.
 */
async function timedJson(fetchImpl: Fetch, url: string, init: RequestInit): Promise<unknown> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, rej) => { timer = setTimeout(() => { ctl.abort(); rej(new Error('timeout')); }, TIMEOUT_MS); });
  const read = (async () => {
    const res = await fetchImpl(url, { ...init, signal: ctl.signal });
    if (!res || !res.ok) throw new Error('bad status');
    return res.json();
  })();
  read.catch(() => {});   // a late failure after the timeout is not unhandled
  try {
    return await Promise.race([read, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function readBls(def: SeriesDef, key: string, fetchImpl: Fetch, now: Date, asOf: string): Promise<IndustryPoint[]> {
  const y = now.getUTCFullYear();
  const j = (await timedJson(fetchImpl, 'https://api.bls.gov/publicAPI/v2/timeseries/data/', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ seriesid: [def.source.ref], startyear: String(y - 2), endyear: String(y), registrationkey: key }),
  })) as { status?: string; Results?: { series?: { seriesID?: string; data?: { year?: unknown; period?: unknown; value?: unknown }[] }[] } };
  if (j?.status !== 'REQUEST_SUCCEEDED') throw new Error('not succeeded');
  const series = Array.isArray(j.Results?.series) ? j.Results!.series! : [];
  const hit = series.find((s) => s?.seriesID === def.source.ref) ?? (series.length === 1 ? series[0] : undefined);
  const out: IndustryPoint[] = [];
  for (const r of Array.isArray(hit?.data) ? hit!.data! : []) {
    const year = typeof r?.year === 'string' || typeof r?.year === 'number' ? String(r.year) : '';
    const per = typeof r?.period === 'string' ? r.period : '';
    if (!/^\d{4}$/.test(year)) continue;
    let period: string | null = null;
    const m = /^M(\d{2})$/.exec(per);
    if (def.cadence === 'monthly' && m && +m[1] >= 1 && +m[1] <= 12) period = `${year}-${m[1]}`;   // M13 (annual average) is dropped
    else if (def.cadence === 'yearly' && (per === 'A01' || per === 'M13')) period = year;
    if (!period) continue;
    const value = num(r?.value, def.unit);
    if (value === null) continue;
    out.push({ series: def.id, period, value, asOf, from: 'feed' });
  }
  return out;
}

async function readFred(def: SeriesDef, key: string, fetchImpl: Fetch, now: Date, asOf: string): Promise<IndustryPoint[]> {
  const start = `${now.getUTCFullYear() - 2}-01-01`;
  const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${encodeURIComponent(def.source.ref!)}&api_key=${encodeURIComponent(key)}&file_type=json&observation_start=${start}`;
  const j = (await timedJson(fetchImpl, url, { headers: { accept: 'application/json' } })) as { observations?: { date?: unknown; value?: unknown }[] };
  const out: IndustryPoint[] = [];
  for (const o of Array.isArray(j?.observations) ? j.observations : []) {
    const period = typeof o?.date === 'string' ? periodFor(def.cadence, o.date) : null;
    if (!period) continue;
    const value = num(o?.value, def.unit);
    if (value === null) continue;
    out.push({ series: def.id, period, value, asOf, from: 'feed' });
  }
  return out;
}

/** Remove anything key-shaped from a string we are about to return. */
function scrub(s: string): string {
  let out = s;
  for (const env of Object.values(KEY_ENV)) {
    const k = process.env[env];
    if (k && k.length >= 4) out = out.split(k).join('[key]');
  }
  return out;
}

const statusOf = (series: string, state: IndustryFeedState, note: string, asOf?: string): IndustryFeedStatus =>
  (asOf ? { series, state, note: scrub(note), asOf } : { series, state, note: scrub(note) });

/** Holidays come from the calendar rules: this year and next, dates only. */
function holidayPoints(def: SeriesDef, now: Date): IndustryPoint[] {
  const y = now.getUTCFullYear();
  const asOf = day(now);
  return [y, y + 1].flatMap((yr) => holidaysOfYear(yr).map((h: { iso: string; name: string }) => ({ series: def.id, period: h.iso, value: null, label: h.name, asOf, from: 'feed' as const })));
}

/** One series from its feed, or the reason there isn't one. */
export async function industryFeed(def: SeriesDef, { fetchImpl = fetch, now = new Date() }: { fetchImpl?: Fetch; now?: Date } = {}): Promise<{ status: IndustryFeedStatus; points: IndustryPoint[] }> {
  const id = typeof def?.id === 'string' ? def.id.slice(0, 80) : 'unknown';
  try {
    if (!def || typeof def !== 'object' || !def.source) return { status: statusOf(id, 'off', `No feed for this series. ${MANUAL}`), points: [] };
    if (def.id === 'calendar.holidays.US') {
      const points = holidayPoints(def, now);
      return { status: statusOf(id, 'ok', 'Holiday dates from the calendar rules.', day(now)), points };
    }
    // The series' own host, or the same series on its mirror when only the mirror's key is set.
    const m = def.source.mirror;
    const useMirror = !!m && isHost(def.source.host) && !process.env[KEY_ENV[def.source.host]] && isHost(m.host) && !!process.env[KEY_ENV[m.host]];
    const host = useMirror ? m!.host : def.source.host;
    if (host === null || host === undefined) return { status: statusOf(id, 'off', `No feed covers this. ${MANUAL}`), points: [] };
    if (!isHost(host)) return { status: statusOf(id, 'not-allowed', `That source is not on the allowed list. ${MANUAL}`), points: [] };
    const env = KEY_ENV[host];
    const key = process.env[env];
    if (!key) return { status: statusOf(id, 'off', `This feed is not switched on yet. ${MANUAL}`), points: [] };
    const ref = useMirror ? m!.ref : def.source.ref;
    if (!ref || !REF_RE.test(ref)) return { status: statusOf(id, 'needs-ref', `This feed is not set up yet. ${MANUAL}`), points: [] };
    if (def.unit === 'dates' || !VALUE_RANGE[def.unit]) return { status: statusOf(id, 'off', `No feed covers this. ${MANUAL}`), points: [] };

    const nowMs = now.getTime();
    const ck = `${host}|${ref}|${def.id}|${def.cadence}|${def.unit}`;
    const hit = cache.get(ck);
    let points: IndustryPoint[];
    if (hit && nowMs - hit.at < CACHE_MS) points = hit.points;
    else {
      const asOf = day(now);
      points = host === 'api.bls.gov' ? await readBls(def, key, fetchImpl, now, asOf) : await readFred({ ...def, source: { ...def.source, ref } }, key, fetchImpl, now, asOf);
      if (!points.length) return { status: statusOf(id, 'down', `The ${HOST_NAME[host]} feed answered with no usable values. ${MANUAL}`), points: [] };
      if (cache.size > 500) cache.clear();
      cache.set(ck, { at: nowMs, points });
    }
    return { status: statusOf(id, 'ok', `${points.length} values from the ${HOST_NAME[host]}.`, day(now)), points: points.map((p) => ({ ...p })) };
  } catch {
    // Never pass the error through: it can carry the request URL.
    return { status: statusOf(id, 'down', `The feed did not answer. ${MANUAL}`), points: [] };
  }
}

/** Several series at once. Never throws. */
export async function industryFeeds(defs: SeriesDef[], opts: { fetchImpl?: Fetch; now?: Date } = {}): Promise<{ statuses: IndustryFeedStatus[]; points: IndustryPoint[] }> {
  const list = Array.isArray(defs) ? defs : [];
  const results = await Promise.all(list.map((d) => industryFeed(d, opts)));
  return { statuses: results.map((r) => r.status), points: results.flatMap((r) => r.points) };
}
