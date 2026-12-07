// One staffing call, said one way (B4.2b): Today's tonight tile and the Service page read the same call, in the
// same words, with the time it was taken; a stale or missing call is a short sentence, never a figure read as now.
import { describe, expect, it } from 'vitest';

import { covercastRoom } from '../lib/data/forecast/index.js';
import { LIVE } from '../lib/data/live.js';
import { deriveRoom } from '../lib/data/model.js';
import { callOver, callTitle, callView, sampleCall, sampleDecision, samplePace, staleCall } from '../lib/data/page/service-call.js';
import { tonight } from '../lib/data/page/today-brief.js';
import { NOW, SEED } from '../lib/data/seed.js';

const fresh = (call, over = {}) => ({ state: 'fresh', why: null, meal: 'dinner', date: '2026-10-29', at: '2026-10-30T02:12:00.000Z', time: '19:12', source: 'toast', covers: 61, pace: -8, call: { mode: 'quiet', at: null, serversNow: 5, checkAt: null, why: null, over: false, ...call }, failedAt: null, ...over });
const none = (why) => ({ state: 'missing', why, meal: 'dinner', date: '2026-10-29', at: null, time: null, source: null, covers: null, pace: null, call: null, failedAt: null });

describe('the words for a staffing call', () => {
  it('names each call the way Service’s headline does', () => {
    expect(callTitle({ mode: 'cut', at: 20 * 60 + 15 })).toBe('Send 1 server home at 8:15 pm');
    expect(callTitle({ mode: 'wait', checkAt: 19 * 60 + 45 })).toBe('Looks quiet. Next check 7:45 pm');
    expect(callTitle({ mode: 'wait', why: 'history' })).toBe('Looks quiet, but too few past days to act');
    expect(callTitle({ mode: 'late' })).toBe('Keep everyone on to close');
    expect(callTitle({ mode: 'early', checkAt: 17 * 60 + 45 })).toBe('First check at 5:45 pm');
    expect(callTitle({ mode: 'unknown' })).toBe('No staffing call yet');
    expect(callTitle({ mode: 'stale' })).toBe('No call until Toast catches up');
    expect(callTitle({ mode: 'quiet' })).toBe('Keep everyone on');
    expect(callTitle(null)).toBeNull();
  });

  it('a night running above its likely range keeps everyone on, before any "looks quiet"', () => {
    expect(callOver({ so: 70, cmp: 60, spread: 0.1 })).toBe(true);
    expect(callOver({ so: 66, cmp: 60, spread: 0.1 })).toBe(false);
    expect(callTitle({ mode: 'wait', checkAt: 1185, over: true, serversNow: 5 })).toBe('Keep all 5 servers on');
    expect(callTitle({ mode: 'quiet', over: true, serversNow: null })).toBe('Keep everyone on');
    // A send-home already decided, or Toast being late, is said first, as on Service.
    expect(callTitle({ mode: 'cut', at: 1215, over: true })).toBe('Send 1 server home at 8:15 pm');
    expect(callTitle({ mode: 'stale', over: true })).toBe('No call until Toast catches up');
  });
});

describe('how a page shows the kept call', () => {
  it('fresh: the call and the time it was taken', () => {
    const v = callView(fresh({ mode: 'cut', at: 20 * 60 + 15 }));
    expect(v).toMatchObject({ state: 'fresh', title: 'Send 1 server home at 8:15 pm', asOf: '7:12 pm', say: null, covers: 61 });
    expect(v.fact).toBe('Send 1 server home at 8:15 pm (as of 7:12 pm)');
  });

  it('stale: a sentence with its time and why, and the call is never offered as now', () => {
    const changed = callView(fresh({ mode: 'cut', at: 1215 }, { state: 'stale', why: 'changed' }));
    expect(changed).toMatchObject({ state: 'stale', title: 'Send 1 server home at 8:15 pm', asOf: '7:12 pm' });
    expect(changed.say).toBe('This staffing call is from 7:12 pm. A floor rule, tonight’s release or the forecast changed since.');
    expect(changed.fact).toBe('Send 1 server home at 8:15 pm (from 7:12 pm, out of date)');
    expect(callView(fresh({}, { state: 'stale', why: 'error' })).say).toBe('This staffing call is from 7:12 pm. Toast has not answered since.');
    // The age is the rule's own number, not a typed one.
    expect(callView(fresh({}, { state: 'stale', why: 'old' })).say).toBe(`This staffing call is from 7:12 pm, more than ${LIVE.staleMs / 60_000} minutes ago.`);
  });

  it('missing: a sentence and no figure, never a zero', () => {
    const v = callView(none('not-taken'));
    expect(v).toMatchObject({ state: 'missing', title: null, asOf: null, covers: null, say: 'No staffing call yet today.', fact: 'None yet today' });
    const off = callView(none('not-connected'));
    expect(off).toMatchObject({ state: 'missing', title: null, covers: null, say: 'No staffing call: Toast is not connected.', fact: 'None: Toast is not connected' });
    for (const x of [v, off]) expect(JSON.stringify(x)).not.toMatch(/\b0\b/);
    expect(callView(null)).toBeNull();
    expect(callView(undefined)).toBeNull();
  });
});

describe('Service says a kept call is stale from decision.state', () => {
  it('stale: the sentence, what the call said, and why nobody is sent home on it', () => {
    const x = staleCall(fresh({ mode: 'cut', at: 1215 }, { state: 'stale', why: 'error' }));
    expect(x.said).toBe('This staffing call is from 7:12 pm. Toast has not answered since. It said: Send 1 server home at 8:15 pm.');
    expect(x.hold).toBe('This staffing call is from 7:12 pm. Toast has not answered since. Wait for a new call, or type your count, before sending anyone home.');
    expect(staleCall(fresh({}, { state: 'stale', why: 'changed' })).said).toContain('changed since. It said: Keep everyone on.');
  });

  it('fresh or missing: nothing to say (Service shows its own call, or its own "not connected")', () => {
    expect(staleCall(fresh({}))).toBeNull();
    expect(staleCall(none('not-taken'))).toBeNull();
    expect(staleCall(none('not-connected'))).toBeNull();
    expect(staleCall(null)).toBeNull();
  });
});

describe('Today and Service show the same covers and call for the same room', () => {
  for (const id of Object.keys(SEED.rooms)) {
    const room = SEED.rooms[id];
    if (!room.service) continue;
    const d = deriveRoom(SEED, id);
    for (const [label, cc] of [['on Covercast', covercastRoom(room, { accuracy: false })], ['without a forecast', null]]) {
      it(`${id}, ${label}: one count of covers, one pace, one call, one time`, () => {
        // Today's tile reads tonight(); Service's sample night reads samplePace() and sampleCall(); the tile's call is sampleDecision().
        const today = tonight(d, NOW, cc ? { covercast: cc } : null);
        const service = samplePace(room.service, cc, NOW.iso);
        const dec = sampleDecision(room, cc, NOW);
        expect(today).not.toBeNull();
        expect([dec.covers, dec.pace]).toEqual([today.so, today.pace]);
        expect([dec.covers, dec.pace]).toEqual([service.so, service.pace]);
        expect(dec.call).toEqual(sampleCall(room, service));
        expect(dec).toMatchObject({ state: 'fresh', why: null, source: 'sample', date: NOW.iso });
        const v = callView(dec);
        expect(v.title).toBe(callTitle(sampleCall(room, service)));
        expect(v.asOf).toBe(NOW.time);
        // The scene's own call stands.
        expect(dec.call.mode).toBe(room.service.mode === 'cut' ? 'cut' : room.service.mode === 'wait' ? 'wait' : 'quiet');
      });
    }
  }

  it('a room with no sample night has no call to show', () => {
    expect(sampleDecision({ ...SEED.rooms.oakland, service: null }, null, NOW)).toBeNull();
  });
});
