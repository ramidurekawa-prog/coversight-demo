'use client';

import * as React from 'react';
import { Button } from '../../kit';
import { useCv, CV_D, CV_NOW, CV_ROOM, Pill, Callout, PageHead } from '../core';
import { useEngine, useSaved, useSaveState } from '../../engine';
import { casebook, LEVELS } from '../../../lib/ai/casebook';
import { can } from '../../../lib/auth/roles.js';
import { Empty, Held, SaveState, Waiting, useHold, useList, useRole } from '../states';

/** The limits the server works to when a room has saved none (lib/data/page/service.js FENCE_DEFAULTS, server/tasks.ts). */
const START = { version: 3, f: { minDinner: 4, minAny: 3, cutBy: "8:30 pm", lockHours: 24, maxPrice: 8, maxDelivery: 10, priceGap: 6, maxPar: 15 }, al: { push: true, sms: true, email: false, onePerService: true, quiet: true } };

/** A lever's working level, as System and Consultants show it: what was granted, never above what its consultant earned. */
function useLevel() {
  const eng = useEngine();
  const own = eng.mode === 'server' && eng.org && !eng.org.sample;
  const [levels] = useSaved('autonomy', {});
  const book = React.useMemo(() => casebook(CV_D, own ? { windows: eng.windows || [], levels } : { today: CV_NOW.iso, levels }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [own, eng.windows, eng.version, eng.room, levels]);
  /* A real group's levels rest on its tests: until that list has loaded (or if it failed) no level is claimed. */
  const tests = useList('windows');
  const unknown = own && (tests.loading || tests.failed);
  return (lever) => {
    if (unknown) return tests.loading ? <Waiting what="its level" inline /> : 'Level not loaded';
    const n = book.consultants.find((c) => c.lever === lever)?.working ?? 0;
    return `A${n} · ${LEVELS[n].name}`;
  };
}

/* ================================================================ Fences & alerts */
function CvFences() {
  const cv = useCv();
  const eng = useEngine();
  const [saved, setSaved] = useSaved("fences", START);
  /* Never saved for this room: the starting limits are the ones in effect (the server reads the same), and the page says so instead of a version number. */
  const isSaved = eng.actions?.[eng.room]?.fences !== undefined;
  const st = useSaveState("fences");
  const hold = useHold();
  const role = useRole();
  const canSet = !role || can(role, 'policy.write');
  const level = useLevel();
  /* Limits saved before a limit existed take its starting value (delivery has its own: teardown P1-22). */
  const [f, setF] = React.useState({ ...START.f, ...saved.f });
  const [al, setAl] = React.useState(saved.al);
  const dirty = JSON.stringify(f) !== JSON.stringify({ ...START.f, ...saved.f }) || JSON.stringify(al) !== JSON.stringify(saved.al);
  const num = (k, label, unit, min, max) => (
    <div className="cv-row nowrap" style={{ justifyContent: "space-between", gap: 12 }}>
      <label htmlFor={`f-${k}`} className="cv-small">{label}</label>
      <div className="cv-row nowrap" style={{ gap: 6 }}>
        <input id={`f-${k}`} type="number" min={min} max={max} value={f[k]} disabled={!canSet} onChange={(e) => setF({ ...f, [k]: +e.target.value })} className="input"
          style={{ width: 72, height: 32, padding: "0 8px", borderRadius: "var(--radius-md)", border: "1px solid var(--border-strong)", background: "var(--surface)", color: "var(--fg-1)", font: "inherit", textAlign: "right" }} />
        <span className="cv-xs cv-faint" style={{ width: 56 }}>{unit}</span>
      </div>
    </div>
  );
  const tog = (k, label, sub, off) => (
    <label className="cv-row nowrap" style={{ justifyContent: "space-between", gap: 12, cursor: off ? "not-allowed" : "pointer", opacity: off ? 0.6 : 1 }}>
      <span className="cv-col" style={{ gap: 2 }}><span className="cv-small">{label}</span>{sub && <span className="cv-xs cv-faint">{sub}</span>}</span>
      <input id={`a-${k}`} type="checkbox" checked={off ? false : al[k]} disabled={!!off || !canSet} onChange={(e) => setAl({ ...al, [k]: e.target.checked })} style={{ width: 18, height: 18, accentColor: "var(--primary)" }} />
    </label>
  );
  return (
    <div className="cv-page">
      <PageHead over={`Limits & alerts · ${CV_ROOM.name}`} q="Your limits"
        sub="What Coversight may do without asking, and when it speaks up. These are hard limits. Every draft and every automated change is checked against them, and a breach drops that lever back to recommending." />
      {!isSaved && (
        <Empty title="No limits saved yet for this location">These are Coversight’s starting limits, and they are the ones in effect until you save your own.</Empty>
      )}
      {!canSet && <Callout icon="Lock">Owners, admins, regional managers and GMs set these. You can see the limits in effect.</Callout>}
      <div className="cv-grid g2">
        <section className="cv-card">
          <div className="cv-card-head"><span className="cv-h4">Labor</span><Pill icon="Gauge">{level('Labour')}</Pill></div>
          {num("minDinner", "Fewest servers on dinner", "servers", 1, 10)}
          {num("minAny", "Fewest servers at any open hour", "servers", 1, 10)}
          {num("lockHours", "No schedule change within", "hours", 0, 72)}
          <div className="cv-row nowrap" style={{ justifyContent: "space-between" }}>
            <label htmlFor="f-cutBy" className="cv-small">Latest same-night cut</label>
            <select id="f-cutBy" value={f.cutBy} disabled={!canSet} onChange={(e) => setF({ ...f, cutBy: e.target.value })} className="input" style={{ height: 32, borderRadius: "var(--radius-md)", border: "1px solid var(--border-strong)", background: "var(--surface)", color: "var(--fg-1)", font: "inherit", padding: "0 8px" }}>
              {["7:30 pm", "8:00 pm", "8:30 pm", "9:00 pm"].map((t) => <option key={t}>{t}</option>)}
            </select>
          </div>
        </section>
        <section className="cv-card">
          <div className="cv-card-head"><span className="cv-h4">Menu and purchasing</span><Pill icon="Gauge">{level('Menu')}</Pill></div>
          {num("maxPrice", "Largest single menu price move", "%", 1, 25)}
          {num("maxDelivery", "Largest delivery markup over menu prices", "%", 0, 30)}
          {num("priceGap", "Weeks between moves on one item", "weeks", 1, 26)}
          {num("maxPar", "Largest par change at once", "%", 1, 50)}
          <span className="cv-xs cv-faint">Price changes are always recommended, never automatic. Each lever’s level is set on Autonomy and never goes above what its consultant has earned.</span>
        </section>
        <section className="cv-card">
          <span className="cv-h4">How we reach you</span>
          {tog("push", "In the app (the bell)", "Test results, reversed savings, changes that don't show up in Toast")}
          {tog("email", "Email", "The same alerts, to everyone who manages this location (sent once email is set up)")}
        </section>
        <section className="cv-card">
          <span className="cv-h4">Keeping it quiet</span>
          {tog("onePerService", "At most one email per person every 4 hours", "Fewer, better alerts: the rest wait in the bell")}
          {tog("quiet", "Quiet hours, 10 pm to 7 am", "Email waits until morning")}
          <Callout icon="Users">Everyone who works with this location hears about it. Invoices go only to people who see the books, the weekly roll-up only to people who see every location, and team changes only to owners and admins.</Callout>
        </section>
      </div>
      {st.error && <p className="cv-small" role="status">{isSaved ? `Version ${saved.version} is still the one in effect` : 'The starting limits are still in effect'}: every draft and change is checked against them until your edits save. What you changed is still on screen.</p>}
      <SaveState k="fences" what="your limits" />
      <Held reason={dirty ? hold : null} />
      <div className="cv-row"><Button icon="Check" disabled={!canSet || !dirty || st.saving || !!hold} onClick={() => { const version = isSaved ? saved.version + 1 : 1; /* false: held (the last refresh failed); the rules in effect stay as they were. */ if (setSaved({ version, f, al }, `Limits saved as version ${version}`) === false) return; cv.toast(`Limits saved as version ${version}. Drafts re-check them every time.`); }}>{st.saving ? 'Saving…' : 'Save limits'}</Button><span className="cv-xs cv-faint cv-num">In effect: {isSaved ? `v${saved.version}` : 'starting limits'}</span><span className="cv-xs cv-faint">Every change is versioned and shown on the verification packets it affects.</span></div>
    </div>
  );
}

export { CvFences };
