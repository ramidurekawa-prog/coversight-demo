// Covercast's kept results belong to one tenant's room and one exact set of
// inputs. Two groups with the same room name and the same dates never share a
// result; a corrected past day is worked out again; with no scope on the
// server nothing is kept at all.
import { describe, expect, it } from 'vitest';

import { boundedCache, fingerprint, seriesPrint } from '../lib/data/forecast/cache.js';
import { accuracyOf, dropForecastCache, modelsOf, seriesFromSample, shiftPulseOf } from '../lib/data/forecast/index.js';
import { SEED } from '../lib/data/seed.js';

const room = (SEED as any).rooms.oakland;
const base = () => seriesFromSample(room) as { days: any[]; hours: any[] };
/** Same room id, same dates, same row count, same last day: a different history in the middle. */
function otherHistory() {
  const s = base();
  const days = s.days.map((d, i) => (i > 10 && i < s.days.length - 5 ? { ...d, covers: Math.round(d.covers * 1.6), net: Math.round(d.net * 1.6) } : d));
  return { ...s, days };
}

describe('forecast cache isolation', () => {
  it('fingerprints every day, not just the last one and the count', () => {
    const a = base(), b = otherHistory();
    expect(a.days.length).toBe(b.days.length);
    expect(a.days.at(-1)).toEqual(b.days.at(-1));
    expect(seriesPrint(a)).not.toBe(seriesPrint(b));
    expect(seriesPrint(a)).toBe(seriesPrint(base()));
  });

  it('two groups with the same room and dates get their own results', () => {
    dropForecastCache();
    const a = accuracyOf(base(), { scope: 'org:A:room:oakland' });
    const b = accuracyOf(otherHistory(), { scope: 'org:B:room:oakland' });
    expect(b).not.toBe(a);
    expect(JSON.stringify(b.covers.days)).not.toBe(JSON.stringify(a.covers.days));
    // The same group asking again gets its own kept result back, never the other group's.
    expect(accuracyOf(base(), { scope: 'org:A:room:oakland' })).toBe(a);
    expect(accuracyOf(otherHistory(), { scope: 'org:B:room:oakland' })).toBe(b);
  });

  it('even under one scope, a different history is never served the old result', () => {
    dropForecastCache();
    const a = accuracyOf(base(), { scope: 'org:A:room:oakland' });
    const corrected = accuracyOf(otherHistory(), { scope: 'org:A:room:oakland' });
    expect(corrected).not.toBe(a);
    expect(JSON.stringify(corrected.covers.days)).not.toBe(JSON.stringify(a.covers.days));
  });

  it('a signal that changes only a number (an event lift) is a different result key', () => {
    dropForecastCache();
    const s = base();
    const day = s.days.at(-20).iso;
    const a = modelsOf(s, { scope: 'org:A:room:oakland', signals: { events: [{ date: day, name: 'Concert', lift: 10 }] } });
    const b = modelsOf(s, { scope: 'org:A:room:oakland', signals: { events: [{ date: day, name: 'Concert', lift: 40 }] } });
    expect(b).not.toBe(a);
  });

  it('with no scope on the server nothing is shared', () => {
    dropForecastCache();
    const a = shiftPulseOf(base(), { rate: 9 });
    const b = shiftPulseOf(base(), { rate: 9 });
    expect(a).not.toBe(b);
    expect(b).toEqual(a);
  });

  it('kept results are frozen, so one reader cannot change what the next one gets', () => {
    dropForecastCache();
    const a = accuracyOf(base(), { scope: 'org:A:room:oakland' });
    expect(Object.isFrozen(a)).toBe(true);
    expect(Object.isFrozen(a.covers)).toBe(true);
  });

  it('dropping a scope forgets only that tenant room', () => {
    dropForecastCache();
    const a = accuracyOf(base(), { scope: 'org:A:room:oakland' });
    const b = accuracyOf(otherHistory(), { scope: 'org:B:room:oakland' });
    dropForecastCache('org:A:room:oakland');
    expect(accuracyOf(base(), { scope: 'org:A:room:oakland' })).not.toBe(a);
    expect(accuracyOf(otherHistory(), { scope: 'org:B:room:oakland' })).toBe(b);
  });

  it('the store is bounded and time-limited', () => {
    let t = 0;
    const c = boundedCache({ max: 2, ttlMs: 100, now: () => t });
    c.set(c.key('s', 'a'), { v: 1 }); c.set(c.key('s', 'b'), { v: 2 }); c.set(c.key('s', 'c'), { v: 3 });
    expect(c.size).toBe(2);
    expect(c.get(c.key('s', 'a'))).toBeUndefined();
    t = 101;
    expect(c.get(c.key('s', 'c'))).toBeUndefined();
    expect(c.key(undefined, 'a')).toBeNull();
    expect(fingerprint('a')).not.toBe(fingerprint('b'));
  });
});
