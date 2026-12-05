// Tonight's staffing call, said one way on every page that shows it (B4.2b).
//
// Service works the call out; the server keeps it as one row per room and
// service and both routes answer with it as `decision` (server/page/service.ts
// `ServiceDecision`: state fresh / stale / missing, why, the moment it was
// taken, covers, the call). This file is the words: Service's headline and
// Today's tonight tile both read `callTitle`, and both say a stale or missing
// call with `callView`'s sentence, never as a call for now and never as zero.
//
// The sample has no server call: its fixed dinner scene is read here in the
// same shape (`sampleDecision`), from the same pace Service's sample night
// uses (`samplePace`), so the two pages cannot differ on the sample either.
import { covercastPace } from '../forecast/shift-pulse.js';
import { LIVE } from '../live.js';
import { serviceCut } from '../model.js';
import { bandSpread, clockLabel, clockMinutes, hhmm, pacing } from './service.js';

/** Covers so far above the top of the likely range by now: nobody goes home, whatever else the call says. */
export const callOver = ({ so, cmp, spread }) => so > Math.round(cmp * (1 + spread));

/**
 * The call in a few words, as Service's headline says it.
 * @param {{ mode: string, at?: number|null, serversNow?: number|null, checkAt?: number|null, why?: string|null, over?: boolean } | null | undefined} c
 */
export function callTitle(c) {
  if (!c) return null;
  if (c.mode === 'cut') return `Send 1 server home at ${clockLabel(c.at)}`;
  if (c.mode === 'stale') return 'No call until Toast catches up';
  if (c.over) return c.serversNow != null ? `Keep all ${c.serversNow} servers on` : 'Keep everyone on';
  if (c.mode === 'wait') return c.why === 'history' ? 'Looks quiet, but too few past days to act' : `Looks quiet. Next check ${clockLabel(c.checkAt)}`;
  if (c.mode === 'late') return 'Keep everyone on to close';
  if (c.mode === 'unknown') return 'No staffing call yet';
  if (c.mode === 'early') return `First check at ${clockLabel(c.checkAt)}`;
  return 'Keep everyone on';
}

/** Why a kept call is not one for now, after "This staffing call is from 7:12 pm". */
const STALE = {
  changed: '. A floor rule, tonight’s release or the forecast changed since.',
  error: '. Toast has not answered since.',
  old: `, more than ${Math.round(LIVE.staleMs / 60_000)} minutes ago.`,
};

/**
 * What a page shows for the kept call: its words and time when there is one, and the sentence to say when it is
 * stale or missing. `title` is only ever shown as now while `state` is fresh.
 * @param {any} decision  a route's `decision`, or `sampleDecision()`
 * @returns {null | { state: 'fresh'|'stale'|'missing', why: string|null, title: string|null, asOf: string|null, covers: number|null, say: string|null, fact: string }}
 */
export function callView(decision) {
  if (!decision || !decision.state) return null;
  const mins = decision.time ? clockMinutes(decision.time) : null;
  const asOf = mins != null ? clockLabel(mins) : null;
  if (decision.state === 'missing' || !decision.call) {
    const off = decision.why === 'not-connected';
    return { state: 'missing', why: decision.why ?? null, title: null, asOf: null, covers: null, say: off ? 'No staffing call: Toast is not connected.' : 'No staffing call yet today.', fact: off ? 'None: Toast is not connected' : 'None yet today' };
  }
  const title = callTitle(decision.call);
  if (decision.state === 'stale') {
    return { state: 'stale', why: decision.why ?? null, title, asOf, covers: decision.covers ?? null, say: `This staffing call is from ${asOf ?? 'earlier'}${STALE[decision.why] ?? STALE.old}`, fact: `${title} (from ${asOf ?? 'earlier'}, out of date)` };
  }
  return { state: 'fresh', why: null, title, asOf, covers: decision.covers ?? null, say: null, fact: asOf ? `${title} (as of ${asOf})` : title };
}

/* ------------------------------------------------------------------ the sample's fixed night */

const START = 17 * 60;

/**
 * The sample night's pace: Covercast's when it has the day, else the scene's usual night. Service's sample night
 * and Today's call both read this.
 */
export function samplePace(sv, cc, date) {
  const cp = cc ? covercastPace(cc, date, { actual: sv.actual, now: sv.now, start: START, slots: sv.comp.length, service: 'dinner' }) : null;
  if (cp) return cp;
  return { comp: sv.comp, engine: null, ...pacing({ comp: sv.comp, actual: sv.actual, now: sv.now, spread: sv.mode === 'wait' ? 0.2 : bandSpread(sv.now, sv.comp.length) * 0.65 }) };
}

/** The sample scene's own call (send one home, wait, or keep everyone), in the server call's shape. */
export function sampleCall(room, pace) {
  const sv = room.service;
  const tile = (sv.tiles || []).find((t) => t[0] === 'Servers on');
  const mode = sv.mode === 'cut' ? 'cut' : sv.mode === 'wait' ? 'wait' : 'quiet';
  return { mode, at: mode === 'cut' ? serviceCut(room)?.at ?? null : null, serversNow: tile ? +tile[1] : null, checkAt: mode === 'wait' ? 19 * 60 + 45 : null, why: null, over: pace ? callOver(pace) : false };
}

/**
 * The sample's call as a `decision`: always "fresh" as of the sample's own clock, and labelled a sample by its source.
 * @param {any} room  the seed room
 * @param {any} cc    Covercast for the room, or null
 * @param {{ iso: string, time: string }} now  the sample's clock (seed NOW)
 */
export function sampleDecision(room, cc, now) {
  const sv = room?.service;
  if (!sv || !Array.isArray(sv.actual) || !Array.isArray(sv.comp)) return null;
  const p = samplePace(sv, cc, now.iso);
  const mins = clockMinutes(now.time);
  return { state: 'fresh', why: null, meal: 'dinner', date: now.iso, at: null, time: mins != null ? hhmm(mins) : null, source: 'sample', covers: p.so, pace: p.pace, call: sampleCall(room, p), failedAt: null };
}

/**
 * The sample's call for Today, which waits for the forecast the way Service's does: while Covercast is still being
 * worked out, or its load failed, there is no call to show (a call paced from the usual night would differ from
 * the one Service shows once the forecast is in). A room with too little history for a forecast (`cc` null, not
 * pending, not failed) paces from the usual night on both pages.
 * @param {any} room
 * @param {{ cc: any, pending?: boolean, failed?: boolean }} forecast  `useCovercastState()`
 * @param {{ iso: string, time: string }} now
 */
export function sampleDecisionWhen(room, forecast, now) {
  if (forecast?.pending || forecast?.failed) return null;
  return sampleDecision(room, forecast?.cc ?? null, now);
}

/**
 * On Service: a kept call that is not one for now (`decision.state` stale), or null. `said` is the sentence with
 * what the call was; `hold` is why a send-home waits on it.
 */
export function staleCall(decision) {
  const v = callView(decision);
  if (!v || v.state !== 'stale') return null;
  return { ...v, said: v.title ? `${v.say} It said: ${v.title}.` : v.say, hold: `${v.say} Wait for a new call, or type your count, before sending anyone home.` };
}
