// Today's tonight tile draws the kept staffing call (B4.2b): the same call Service makes, with its time; a stale or
// missing call is one sentence through the shared states (AsOf on the tile, Held behind the tap), never a call
// read as now and never a zero.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { deriveRoom } from '../lib/data/model.js';
import { callView, sampleDecision } from '../lib/data/page/service-call.js';
import { tonight } from '../lib/data/page/today-brief.js';
import { NOW, SEED } from '../lib/data/seed.js';
import { loadApp, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

const d = deriveRoom(SEED, 'oakland');
const call = { mode: 'cut', at: 20 * 60 + 15, serversNow: 5, checkAt: null, why: null, over: false };
const kept = (over = {}) => ({ state: 'fresh', why: null, meal: 'dinner', date: '2026-10-29', at: '2026-10-30T02:12:00.000Z', time: '19:12', source: 'toast', covers: 61, pace: -8, call, failedAt: null, ...over });
const none = (why) => ({ state: 'missing', why, meal: 'dinner', date: '2026-10-29', at: null, time: null, source: null, covers: null, pace: null, call: null, failedAt: null });
// A room's own Toast night, as /api/page/today/live answers it and tonight() hands it to the tile.
const lt = { live: true, source: 'toast', so: 58, usual: 63, pace: -8, asOf: '2026-10-30T02:14:00.000Z', weekday: 'Thursday', nights: 6, comp: null, actual: null, servers: 5, serversFrom: '7shifts', feeds: { toast: 'ok', staff: 'ok' }, started: true };

async function draw(decision, { sv = lt, live = { inService: true, tz: 'America/Los_Angeles', tonight: lt } } = {}) {
  const app = await loadApp({ role: 'owner' });
  const P = await import('../components/screens/pages/today.parts.jsx');
  const tiles = P.tileData({ d, dense: null, sv, flags: {}, now: NOW, live, decision });
  const face = app.renderEl(<P.Tiles ids={['tonight']} tiles={tiles} onOpen={() => {}} />);
  const panel = app.renderEl(<P.TilePanel t={tiles.tonight} onClose={() => {}} onGo={() => {}} />);
  return { t: tiles.tonight, face, panel, faceWords: words(face), panelWords: words(panel) };
}

describe('Today’s tonight tile shows Service’s call', () => {
  it('fresh: the call and "as of" its time, on the tile and behind the tap', async () => {
    const x = await draw(kept());
    expect(x.faceWords).toContain('Send 1 server home at 8:15 pm');
    expect(x.face).toMatch(/class="cv-asof">As of 7:12 pm</);
    expect(x.face).not.toMatch(/cv-held/);
    expect(x.panelWords).toContain('Staffing call Send 1 server home at 8:15 pm (as of 7:12 pm)');
    expect(x.panel).not.toMatch(/cv-held/);
    // The tile's own pace stands beside it.
    expect(x.faceWords).toContain('58 covers vs 63 usual');
  }, 60_000);

  for (const [why, tail] of [['changed', 'A floor rule, tonight’s release or the forecast changed since.'], ['error', 'Toast has not answered since.'], ['old', 'more than 20 minutes ago.']]) {
    it(`stale (${why}): said with its time, and the call is not on the tile as now`, async () => {
      const x = await draw(kept({ state: 'stale', why }));
      expect(x.faceWords).toContain('Staffing call from 7:12 pm · out of date');
      expect(x.faceWords).not.toContain('Send 1 server home');
      expect(x.panel).toMatch(/class="cv-held"/);
      expect(x.panelWords).toContain('On hold. This staffing call is from 7:12 pm');
      expect(x.panelWords).toContain(tail);
      expect(x.panelWords).toContain('Send 1 server home at 8:15 pm (from 7:12 pm, out of date)');
    }, 60_000);
  }

  it('missing during service: one sentence, no call and no zero', async () => {
    const x = await draw(none('not-taken'));
    expect(x.faceWords).toContain('No staffing call yet today.');
    expect(x.faceWords).not.toMatch(/Send 1 server|Keep everyone|As of/);
    expect(x.panel).toMatch(/class="cv-held"/);
    expect(x.panelWords).toContain('On hold. No staffing call yet today.');
    expect(x.panelWords).toContain('Staffing call None yet today');
    expect(x.panelWords).not.toMatch(/Staffing call 0\b/);
    // Today's own pace is not blanked by a missing call.
    expect(x.faceWords).toContain('58 covers vs 63 usual');
  }, 60_000);

  it('Toast not connected: the tile already says so, and the call is only named behind the tap', async () => {
    const off = { ...lt, live: false, so: null, pace: null, comp: null, feeds: { toast: 'off', staff: 'off' } };
    const x = await draw(none('not-connected'), { sv: null, live: { inService: true, tz: 'America/Los_Angeles', tonight: off } });
    expect(x.faceWords).toContain('No live feed · enter covers');
    expect(x.faceWords).not.toMatch(/staffing call/i);
    expect(x.panel).not.toMatch(/cv-held/);
    expect(x.panelWords).toContain('Staffing call None: Toast is not connected');
  }, 60_000);

  it('no decision at all (out of service, or an older server): the tile is as it was', async () => {
    const x = await draw(null);
    expect(x.t.call).toBeUndefined();
    expect(x.faceWords).not.toMatch(/staffing call/i);
    expect(x.panelWords).not.toMatch(/Staffing call/);
  }, 60_000);

  it('the sample: the sample night’s own call, as of the sample’s clock', async () => {
    const sv = tonight(d, NOW, null);
    const dec = sampleDecision(SEED.rooms.oakland, null, NOW);
    const x = await draw(dec, { sv, live: null });
    expect(x.faceWords).toContain(callView(dec).title);
    expect(x.face).toMatch(/class="cv-asof">As of 7:15 pm</);
    // The covers beside it are the ones the call was read from.
    expect(x.faceWords).toContain(`${dec.covers} covers vs`);
  }, 60_000);

  it('the sample: the Today page draws no call until the forecast is in, as Service does', async () => {
    // Changed on purpose (review of B4.2b): this render used to show the call paced from the usual night while
    // Covercast was still being worked out, which could differ from Service's (Walnut Creek: "Looks quiet" against
    // "Keep all 5 servers on"). A server-side render never loads the forecast, so here the tile shows its pace and
    // no call; the call once the forecast is in is held equal to Service's in tests/consistency.test.js and was
    // seen in a browser.
    const app = await loadApp({ role: null });
    const title = callView(sampleDecision(SEED.rooms[app.engine.get().room], null, NOW)).title;
    expect(title).toBeTruthy();
    const w = words(app.render('today'));
    expect(w).not.toContain(title);
    expect(w).not.toContain(`As of ${NOW.time}`);
    // Until the forecast is in, the headline and tiles wait instead of showing a pace that flips (teardown P0).
    expect(w).toMatch(/Checking tonight’s pace/);
  }, 60_000);
});
