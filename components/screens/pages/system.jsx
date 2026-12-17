'use client';

import * as React from 'react';
import { PlatformHealth, SystemHealth } from '../live';
import { Crew } from '../crew';
import { useEngine, useSaved } from '../../engine';
import { useCv, CV_D, CV_NOW, CV_ROOM, Pill, Callout, PageHead } from '../core';
import { casebook, LEVELS } from '../../../lib/ai/casebook';
import { AsOf, Failed, agoWords, SaveState, Waiting, fetchJson, useLoad } from '../states';

/* ================================================================ System (autonomy and the crew) */
/** Each lever's level and what it has earned: computed from its consultant's casebook (lib/ai/casebook.js), never typed. */
/* A room with no levels of its own yet (a real group's new room) lists every consultant's lever at A0, not an empty card. */
const cvLevers = (book) => (Object.keys(CV_D.room.autonomy || {}).length ? Object.entries(CV_D.room.autonomy) : book.consultants.map((c) => [c.lever, [0]])).map(([k, [now]]) => {
  const c = book.consultants.find((x) => x.lever === k);
  const earned = c?.earned.level ?? 0;
  const need = c?.earned.capped ? `Dropped back: ${c.earned.capped.why}` : c?.earned.next ? `A${c.earned.next.level} needs: ${c.earned.next.needs.join('; ').toLowerCase()}` : '';
  return { k, now: Math.min(now, earned), earned, need, name: c?.area ? c.area[0].toUpperCase() + c.area.slice(1) : null };
});
function CvSystem() {
  const eng = useEngine();
  const cv = useCv();
  const own = eng.mode === 'server' && eng.org && !eng.org.sample;
  const CV_LEVERS = cvLevers(casebook(CV_D, own ? { windows: eng.windows || [] } : { today: CV_NOW.iso }));
  const [levels, saveLevels] = useSaved('autonomy', Object.fromEntries(CV_LEVERS.map((l) => [l.k, l.now])));
  const setLevels = (fn) => saveLevels(fn, 'Autonomy changed');
  // A failed read of the audit log is never shown as "Nothing yet": an empty history and a missing one are different.
  const log = useLoad(eng.mode === 'server' ? () => fetchJson('/api/activity') : null, [eng.mode, eng.org?.id]);
  const real = eng.mode === 'server' ? log.data?.activity ?? null : null;
  // The sample runs on its own clock (Oct 27): its log says how long ago, never a real date beside it.
  const when = (d) => (own ? new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : agoWords(new Date(d).getTime()));
  /* The same level names as Consultants and Limits & alerts (lib/ai/casebook.js LEVELS). */
  const LV = LEVELS.map((l) => l.name);
  return (
    <div className="cv-page wide">
      <PageHead over="System" q="How much Coversight may do on its own"
        sub="Autonomy is granted per lever and per location, never globally. Each level is earned by the lever consultant's own record (see Consultants), and any guardrail breach drops that lever back to recommending." />
      <SystemHealth />
      {cv.tools && <PlatformHealth />}
      {cv.tools && <button type="button" className="cv-link cv-small" style={{ alignSelf: 'flex-start' }} onClick={() => cv.go('levers')}>Lever pilots (demo tools)</button>}
      <Callout icon="Info">At every level, Coversight never changes Toast or 7shifts by itself. At <b>Drafts</b> it writes the change for you; a person approves it and makes it, as a guided step on Today.</Callout>
      <section className="cv-card">
        <div className="cv-card-head"><span className="cv-h4">What Coversight does on its own at {CV_ROOM.name}</span><span className="cv-small cv-faint">{LEVELS.map((l) => `A${l.n} ${l.name.toLowerCase()}`).join(' · ')}</span></div>
        <div className="cv-col" style={{ gap: 14 }}>
          {CV_LEVERS.map((l) => (
            <div key={l.k} style={{ display: "grid", gridTemplateColumns: "minmax(0, 140px) minmax(0, 320px) minmax(0, 1fr)", gap: 16, alignItems: "center" }} className="cv-lever-row">
              <span style={{ fontWeight: 600 }}>{l.name || l.k}</span>
              <div className="cv-dial" role="radiogroup" aria-label={`${l.name || l.k} autonomy`}>
                {[0, 1, 2, 3, 4].map((i) => (
                  <button key={i} role="radio" aria-checked={Math.min(levels[l.k] ?? l.now, l.earned) === i} className={`${Math.min(levels[l.k] ?? l.now, l.earned) === i ? "on" : ""} ${i <= l.earned ? "earned" : ""}`} disabled={i > l.earned}
                    title={i > l.earned ? l.need : LV[i]} onClick={() => setLevels((s) => ({ ...s, [l.k]: i }))}>A{i}</button>
                ))}
              </div>
              <span className="cv-small cv-muted">{LV[Math.min(levels[l.k] ?? l.now, l.earned)]}. {l.need ? l.need + "." : ""}</span>
            </div>
          ))}
        </div>
        <SaveState k="autonomy" what="the autonomy change" />
      </section>
      {cv.tools && <Crew />}
      {eng.mode === 'server' && !real && (log.failed
        ? <Failed what="the audit log" error={log.error} kept="Nothing in it was lost; it just didn’t load." onRetry={log.retry} />
        : <Waiting what="the audit log" lines={3} />)}
      {real && (
        <section className="cv-card flush">
          <div className="cv-row" style={{ padding: "14px 16px", borderBottom: "1px solid var(--border)", justifyContent: "space-between" }}>
            <span className="cv-h4">What people and jobs did</span><Pill icon="ScrollText">From the audit log</Pill>
          </div>
          <div className="cv-feed" style={{ maxHeight: 320, overflowY: "auto" }}>
            {real.length ? real.map((e, i) => <div key={i} className="ev"><span className="t">{when(e.at)}</span><span className="a">{e.who}</span><span className="m">{e.what}{e.room ? ` · ${e.room}` : ''}</span></div>) : <div className="ev"><span className="m">No one has done anything here yet. Approvals, saves and jobs show up here as they happen.</span></div>}
          </div>
          <div style={{ padding: '8px 16px' }}><AsOf at={log.at ?? undefined} label="Log as of" /></div>
          {log.failed && <Failed what="the newest entries" error={log.error} kept="What’s above is from the last good load." onRetry={log.retry} />}
        </section>
      )}
    </div>
  );
}

export { CvSystem };
