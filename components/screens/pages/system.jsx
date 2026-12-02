'use client';

import * as React from 'react';
import { PlatformHealth } from '../live';
import { Crew } from '../crew';
import { useEngine, useSaved } from '../../engine';
import { useCv, CV_D, CV_NOW, CV_ROOM, Pill, PageHead } from '../core';
import { casebook } from '../../../lib/ai/casebook';
import { LEVER_PAGE } from '../../../lib/ai/handled';
import { CV_PAGES } from '../../../lib/pages';
import { Icon } from '../../kit';

/* ================================================================ System (autonomy and the crew) */
/** Each lever's level and what it has earned: computed from its consultant's casebook (lib/ai/casebook.js), never typed. */
const cvLevers = (book) => Object.entries(CV_D.room.autonomy).map(([k, [now]]) => {
  const c = book.consultants.find((x) => x.lever === k);
  const earned = c?.earned.level ?? 0;
  const need = c?.earned.capped ? `Dropped back: ${c.earned.capped.why}` : c?.earned.next ? `A${c.earned.next.level} needs: ${c.earned.next.needs.join('; ').toLowerCase()}` : '';
  return { k, now: Math.min(now, earned), earned, need, name: c?.name };
});
function CvSystem() {
  const eng = useEngine();
  const cv = useCv();
  const own = eng.mode === 'server' && eng.org && !eng.org.sample;
  const CV_LEVERS = cvLevers(casebook(CV_D, own ? { windows: eng.windows || [] } : { today: CV_NOW.iso }));
  const [levels, saveLevels] = useSaved('autonomy', Object.fromEntries(CV_LEVERS.map((l) => [l.k, l.now])));
  const setLevels = (fn) => saveLevels(fn, 'Autonomy changed');
  const [real, setReal] = React.useState(null);
  React.useEffect(() => {
    if (eng.mode !== 'server') return;
    fetch('/api/activity', { credentials: 'same-origin' }).then((r) => r.json()).then((b) => setReal(b.activity || [])).catch(() => setReal([]));
  }, [eng.mode]);
  const when = (d) => new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const LV = ["Observes", "Recommends", "Drafts", "Executes within a fence", "Holds the line"];
  const at = (l) => Math.min(levels[l.k] ?? l.now, l.earned);
  const nameOf = (k) => { const pg = CV_PAGES[LEVER_PAGE[k]]; return pg ? pg.navTitle || pg.title : k; };
  const drafts = CV_LEVERS.filter((l) => at(l) >= 2).map((l) => nameOf(l.k));
  // The answer first. Write-back to Toast or 7shifts isn't built, so nothing changes without a person, whatever the level.
  const answer = drafts.length
    ? `You approve every change. ${drafts.join(' and ')} may also draft ${drafts.length === 1 ? 'its' : 'their'} changes for you.`
    : 'You approve every change. Coversight recommends; it never acts on its own.';
  return (
    <div className="cv-page wide">
      <PageHead over={`Autonomy · ${CV_ROOM.name}`} q={answer}
        sub="Coversight can't write to Toast or 7shifts yet, so an approval becomes a task on Today, never a change made for you. Each lever earns a higher level from its own record, and any guardrail breach drops it back." />
      {cv.tools && <PlatformHealth />}
      {cv.tools && <button type="button" className="cv-link cv-small" style={{ alignSelf: 'flex-start' }} onClick={() => cv.go('levers')}>Lever pilots (demo tools)</button>}
      <section className="cv-card">
        <div className="cv-card-head"><span className="cv-h4">What each lever may do</span><span className="cv-small cv-faint">Locked levels are not earned yet</span></div>
        <div className="cv-col" style={{ gap: 0 }}>
          {CV_LEVERS.map((l) => (
            <div key={l.k} className="cv-auto-row">
              <span className="cv-auto-name"><b>{nameOf(l.k)}</b><span className="cv-small cv-muted">{LV[at(l)]}</span></span>
              <div className="cv-dial" role="radiogroup" aria-label={`${nameOf(l.k)} autonomy`}>
                {[0, 1, 2, 3, 4].map((i) => (
                  <button key={i} role="radio" aria-checked={at(l) === i} className={`${at(l) === i ? "on" : ""} ${i <= l.earned ? "earned" : ""}`} disabled={i > l.earned}
                    title={i > l.earned ? l.need : LV[i]} aria-label={`A${i}: ${LV[i]}${i > l.earned ? ' (not earned yet)' : ''}`} onClick={() => setLevels((s) => ({ ...s, [l.k]: i }))}>A{i}</button>
                ))}
              </div>
              {l.need ? <span className="cv-small cv-muted cv-auto-need"><Icon name="Lock" size={14} />{l.need}.</span> : <span />}
            </div>
          ))}
        </div>
        <span className="cv-xs cv-faint">A0 observes · A1 recommends · A2 drafts · A3 executes within a fence · A4 holds the line</span>
      </section>
      <p className="cv-auto-never"><Icon name="ShieldCheck" size={18} /><span>No agent may change a price, schedule or menu, start a test, raise its own level, or send messages outside Coversight. Eleven rules in all, checked in code on every action.</span></p>
      <details className="cv-auto-fold">
        <summary><Icon name="ChevronDown" size={18} /><span><b>The crew behind it</b><span className="cv-small cv-muted">19 roles, one job each: who does what, what is waiting on a person, and all eleven rules</span></span></summary>
        <Crew />
      </details>
      {real && (
        <section className="cv-card flush">
          <div className="cv-row" style={{ padding: "14px 16px", borderBottom: "1px solid var(--border)", justifyContent: "space-between" }}>
            <span className="cv-h4">What people and jobs did</span><Pill icon="ScrollText">From the audit log</Pill>
          </div>
          <div className="cv-feed" style={{ maxHeight: 320, overflowY: "auto" }}>
            {real.length ? real.map((e, i) => <div key={i} className="ev"><span className="t">{when(e.at)}</span><span className="a">{e.who}</span><span className="m">{e.what}{e.room ? ` · ${e.room}` : ''}</span></div>) : <div className="ev"><span className="m">Nothing yet.</span></div>}
          </div>
        </section>
      )}
    </div>
  );
}

export { CvSystem };
