'use client';

import * as React from 'react';
import { Icon, Button, RowMark } from '../../kit';
import { useCv, CV_DS, CV_D, Claim, Callout, PageHead, Pill, cvMoney } from '../core';
import * as M from '../../../lib/data/model';
import { useEngine, useSaved } from '../../engine';
import { ShadowSaved } from '../brain-ui';
import { Failed, fetchJson, useList, useLoad, useRole } from '../states';
import { can } from '../../../lib/auth/roles.js';
import { ME } from '../../engine';
import { openHelp } from '../../help';
import { firstHour, firstWeeks } from '../../../lib/data/page/start';
import { tieoutCurrent, tieoutResult } from '../../../lib/data/tieout';
import { QuickLoad } from '../quick-load';
import { Editor } from './inputs-editor';
import { SidePanel } from './inputs-panels';

/* ================================================================ The first hour */
/* What a new restaurant does on day one, in order, each read from what has actually happened: bring the sales in,
   check them against the POS to the dollar, cost the top dishes, ask Sous, take a first fix, invite the team. */

const fmtFig = (f, v) => (v == null ? '–' : f.money ? cvMoney(Math.round(v)) : Math.round(v).toLocaleString('en-US'));
const VERDICT = {
  match: { tone: 'good', icon: 'Check', say: () => 'Matches' },
  close: { tone: 'warn', icon: null, say: (r) => `Off by ${r.money ? cvMoney(Math.abs(Math.round(r.diff))) : Math.abs(r.diff)}` },
  off: { tone: 'bad', icon: 'X', say: (r) => `Off by ${r.money ? cvMoney(Math.abs(Math.round(r.diff))) : Math.abs(r.diff)}` },
  ours: { tone: 'neutral', icon: null, say: (r, w) => (r.k === 'covers' && w?.partGuests ? 'Some checks have no guest count, so guests can’t be checked this week' : 'Not in your data yet') },
};

/** Check the numbers: the room's newest week beside what the owner's POS report says. Saved as 'start.check'. */
export function NumbersCheck({ week, saved, onSave, canSave }) {
  const [typed, setTyped] = React.useState(() => (tieoutCurrent(saved, week) ? Object.fromEntries(Object.entries(saved.entered || {}).map(([k, v]) => [k, v == null ? '' : String(v)])) : {}));
  const [shown, setShown] = React.useState(() => tieoutCurrent(saved, week));
  const clean = (v) => (v == null || String(v).trim() === '' ? null : Number(String(v).replace(/[$,\s]/g, '')));
  const entered = Object.fromEntries(Object.entries(typed).map(([k, v]) => [k, clean(v)]).filter(([, v]) => v != null && Number.isFinite(v)));
  const res = tieoutResult(week, entered);
  const pos = week.fromToast ? 'Toast' : 'your POS';
  const check = (e) => {
    e.preventDefault();
    setShown(true);
    if (res.state !== 'incomplete' && canSave) onSave({ week: week.start, entered: { net: entered.net ?? null, covers: entered.covers != null ? Math.round(entered.covers) : null, labour: entered.labour ?? null }, state: res.state, at: new Date().toISOString() });
  };
  const tell = () => openHelp([
    `The numbers don’t match ${pos} for ${week.label}.`,
    ...res.rows.filter((r) => r.state === 'close' || r.state === 'off').map((r) => `${r.label}: Coversight ${fmtFig(r, r.ours)}, ${pos} ${fmtFig(r, r.theirs)}.`),
  ].join('\n'));
  return (
    <form className="cv-col" style={{ gap: 10 }} onSubmit={check} aria-label="Check the numbers">
      <span className="cv-small">Open {pos}’s report for <strong>{week.label}</strong>{week.days != null && week.days < 7 ? ` (Coversight has ${week.days} of the 7 days)` : ''} and type what it says.</span>
      <div className="cv-col" style={{ gap: 0 }}>
        {res.rows.map((r) => {
          const v = shown && r.state !== 'blank' ? VERDICT[r.state] : null;
          return (
            <div key={r.k} style={{ borderTop: '1px solid var(--border)', padding: '10px 0' }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.1fr)', gap: 10, alignItems: 'center' }}>
                <label htmlFor={`tie-${r.k}`} className="cv-col" style={{ gap: 2 }}>
                  <span className="cv-small" style={{ fontWeight: 600 }}>{r.label}</span>
                  {week.fromToast && <span className="cv-xs cv-faint">{r.toast}</span>}
                </label>
                <span className="cv-col" style={{ gap: 2 }}>
                  <span className="cv-row nowrap" style={{ gap: 6 }}><span className="cv-xs cv-faint">Coversight</span><Claim k="obs" /></span>
                  <span className="cv-num" style={{ fontWeight: 700 }}>{fmtFig(r, r.ours)}</span>
                </span>
                <span className="cv-col" style={{ gap: 4 }}>
                  <span className="cv-xs cv-faint">{week.fromToast ? 'Toast says' : 'Your report says'}</span>
                  <input id={`tie-${r.k}`} className="input cv-num" inputMode="decimal" autoComplete="off" value={typed[r.k] ?? ''} disabled={r.ours == null}
                    onChange={(e) => { setTyped({ ...typed, [r.k]: e.target.value }); setShown(false); }} placeholder={r.ours == null ? 'Not needed' : r.money ? '$0' : '0'} style={{ minHeight: 44, width: '100%' }} />
                </span>
              </div>
              {v && <div className="cv-row" style={{ gap: 8, marginTop: 6 }}><Pill tone={v.tone} icon={v.icon}>{v.say(r, week)}</Pill>{r.pct != null && r.state !== 'match' && <span className="cv-xs cv-muted">{(r.pct * 100).toFixed(1)}% of {pos}’s figure</span>}</div>}
              {v && r.reasons.length > 0 && (
                <details style={{ marginTop: 6 }}>
                  <summary className="cv-xs" style={{ cursor: 'pointer', minHeight: 32 }}>Why it might differ</summary>
                  <ul className="cv-ul cv-xs">{r.reasons.map((x) => <li key={x}>{x}</li>)}</ul>
                </details>
              )}
            </div>
          );
        })}
      </div>
      {shown && res.state === 'match' && <span className="cv-small" role="status" style={{ color: 'var(--success-700, var(--success-600))', fontWeight: 600 }}>Every figure you typed matches {pos} to the dollar.</span>}
      {shown && (res.state === 'off' || res.state === 'close') && <span className="cv-small" role="status">Something doesn’t line up. Check the dates first; if it still differs, send it to us and we’ll find out why.</span>}
      {shown && res.state === 'incomplete' && <span className="cv-small" role="status">Type net sales from the report first.</span>}
      {!canSave && <span className="cv-xs cv-muted">You can check the numbers here; an owner, GM or floor manager saves the result.</span>}
      <div className="cv-row" style={{ gap: 8 }}>
        <Button type="submit" size="sm" variant="primary">Check</Button>
        {shown && (res.state === 'off' || res.state === 'close') && <Button type="button" size="sm" variant="secondary" onClick={tell}>Send this to Coversight</Button>}
      </div>
    </form>
  );
}

const sticky = { step: null };
const LINK = { background: 'none', border: 0, padding: 0, cursor: 'pointer', textDecoration: 'underline', color: 'inherit', font: 'inherit' };

/** What a step looks like (its words, why, and the thing to do), by its id in lib/data/page/start.js. */
function stepWords(id, { name, estimated, dishes }) {
  return {
    data: { k: `Bring in ${name}’s data`, why: 'Drop every file you have at once. Most restaurants are loaded in under 10 minutes.' },
    check: { k: 'Check the numbers match your POS', why: 'Three figures from one week’s report. If one is off, you’ll see why before you trust anything else.' },
    costs: { k: estimated ? `Add plate costs (${estimated} of ${dishes} dishes not costed yet)` : 'Add plate costs for your dishes', why: 'Food cost and dish prices need what each plate costs. Start with your 15 best sellers.' },
    sous: { k: 'Ask Sous what needs you today', why: 'Sous reads your numbers and answers in a sentence or two.' },
    fix: { k: 'Take your first fix', why: 'Today lists what Coversight found in your data. Approve one and it’s tracked until it’s proven.' },
    team: { k: 'Invite your GM and accountant', why: 'Each person sees only what their role allows.' },
  }[id];
}

/** The reads the first hour is worked out from, in one place for Getting started and Today. */
function useFirstHour() {
  const eng = useEngine();
  const teamRead = useLoad(() => fetchJson('/api/team'), [eng.org?.id]);
  const taskList = useList('tasks');
  const [saved, save] = useSaved('start.check', null);
  const asked = Object.values(eng.actions?.[ME]?.['sous.me']?.asked || {}).some((n) => n > 0);
  const tasks = (eng.tasks || []).filter((t) => !t.roomId || t.roomId === eng.room);
  const fh = firstHour({ room: CV_D.room, check: saved, asked, tasks, taskRead: taskList, team: teamRead.data, teamRead });
  return { fh, saved, save, teamRead };
}

/**
 * The first hour as a checklist: every step read from what has actually happened, the current one open with the
 * thing to do right here. Drawn on Getting started, and on Today (onToday) until it's done, so a new group sees
 * what's left where it starts its day.
 */
export function FirstHour({ onToday = false }) {
  const cv = useCv();
  const role = useRole();
  const canWrite = role != null && can(role, 'room.write');
  const canConnect = role != null && can(role, 'group.manage');
  const { fh, saved, save, teamRead } = useFirstHour();
  // Kept across the remount a save causes, so a step loading files stays open to show how it went.
  const [openStep, setOpenStepState] = React.useState(sticky.step);
  const setOpenStep = (v) => { sticky.step = v; setOpenStepState(v); };
  // A file from the drop that needs a fix opens here, beside the list, and closes back to it.
  const [fix, setFix] = React.useState(null);
  const here = CV_D.room;
  const name = here?.profile?.short || here?.profile?.name || 'this location';
  const week = fh.week;
  const act = {
    data: <div className="cv-col" style={{ gap: 10 }}>
      {canWrite ? <QuickLoad compact onReview={setFix} onBusy={() => setOpenStep('data')} onDone={() => setOpenStep(null)} doneLabel="Next step" /> : <span className="cv-small cv-muted">Someone who can change data loads the files.</span>}
      <span className="cv-xs cv-muted">No files? {canConnect && <><button type="button" className="cv-link" onClick={() => cv.go('connect')} style={LINK}>Connect Toast</button> or </>}<button type="button" className="cv-link" onClick={() => cv.go('inputs')} style={LINK}>type in a week</button>.</span>
    </div>,
    check: week ? <NumbersCheck key={week.start} week={week} saved={saved} onSave={(v) => save(v, `Checked the numbers for the week of ${week.start}: ${v.state}`)} canSave={canWrite} /> : <span className="cv-small cv-muted">This opens once {name} has a week of sales.</span>,
    costs: canWrite ? <QuickLoad compact onReview={setFix} onBusy={() => setOpenStep('costs')} onDone={() => setOpenStep(null)} doneLabel="Next step" /> : <Button size="sm" onClick={() => cv.go('inputs')}>Add plate costs</Button>,
    sous: <Button size="sm" onClick={() => cv.ask?.('What needs me before we open?')}>Ask Sous</Button>,
    // On Today the first fix is the to-do just below; elsewhere it opens Today.
    fix: onToday ? <span className="cv-small cv-muted">Your to-do below lists what Coversight found. Approve one to finish this step.</span> : <Button size="sm" onClick={() => cv.go('today')}>Open Today</Button>,
    team: <Button size="sm" onClick={() => cv.go('team')}>Invite people</Button>,
  };
  // On Today the list is short: only what is left, each opened with a tap, so the to-do above stays the first thing.
  const first = fh.steps.map((x, i) => ({ ...x, n: i + 1, ...stepWords(x.id, { name, estimated: fh.estimated, dishes: fh.dishes }), act: act[x.id] })).filter((x) => !onToday || x.s !== 'done');
  const cur = openStep ?? (onToday ? null : fh.current);
  return (
    <section className="cv-card" aria-label={onToday ? 'Getting started' : 'Your first hour'} data-first-hour>
      {teamRead.failed && onToday && <Failed what="your team" error={teamRead.error} kept="Its step shows as not checked, not as not done." onRetry={teamRead.retry} />}
      <div className="cv-row" style={{ justifyContent: 'space-between', gap: 8 }}>
        <span className="cv-h4">{onToday ? `Getting started: ${fh.minutesLeft} minutes left` : 'Your first hour'}</span>
        <span className="cv-small cv-muted">{fh.done} of {fh.total} done</span>
      </div>
      <div className="progress is-good" role="progressbar" aria-valuemin={0} aria-valuemax={fh.total} aria-valuenow={fh.done} aria-label="First hour progress"><span style={{ width: `${(fh.done / fh.total) * 100}%` }} /></div>
      <ol className="cv-col" style={{ gap: 0, listStyle: 'none', padding: 0, margin: 0 }}>
        {first.map((x) => {
          const open = cur === x.id;
          return (
            <li key={x.id} style={{ borderTop: '1px solid var(--border)' }}>
              <button type="button" className="cv-row nowrap" aria-expanded={open} onClick={() => setOpenStep(open ? '' : x.id)}
                style={{ gap: 10, padding: '12px 0', width: '100%', background: 'none', border: 0, textAlign: 'left', cursor: 'pointer', minHeight: 48, color: 'inherit' }}>
                <RowMark name={x.s === 'done' ? 'CircleCheck' : x.s === 'off' ? 'CircleX' : 'Circle'} size={18} color={x.s === 'done' ? 'var(--success-600)' : x.s === 'off' ? 'var(--error-600)' : x.s === 'close' ? 'var(--warning-600)' : x.s === 'now' ? 'var(--accent)' : 'var(--fg-3)'} />
                <span className="cv-small" style={{ flex: 1, fontWeight: x.s === 'now' || open ? 700 : 400, color: x.s === 'next' ? 'var(--fg-2)' : 'var(--fg-1)' }}>{x.n}. {x.k}</span>
                {x.s === 'checking' && <span className="cv-xs cv-muted" role="status">Checking…</span>}
                {x.s === 'unknown' && <span className="cv-xs cv-muted">Couldn’t check</span>}
                {x.s === 'off' && <span className="cv-xs" style={{ color: 'var(--error-600)' }}>Didn’t match</span>}
                {x.s === 'close' && <span className="cv-xs" style={{ color: 'var(--warning-700, var(--warning-600))' }}>Close, not exact</span>}
                {x.s !== 'done' && x.s !== 'checking' && x.s !== 'unknown' && x.s !== 'off' && x.s !== 'close' && <span className="cv-xs cv-faint cv-num">{x.min} min</span>}
                <Icon name={open ? 'ChevronDown' : 'ChevronRight'} size={15} />
              </button>
              {open && (
                <div className="cv-col" style={{ gap: 10, padding: '0 0 14px 28px' }}>
                  <span className="cv-small cv-muted">{x.why}</span>
                  {x.act}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {fix && (
        <SidePanel workspace over={name} title="Fix this file" onClose={() => setFix(null)}>
          <Editor key={fix.id} kind={fix.kind} seed={fix} startMode="csv" />
        </SidePanel>
      )}
      <span className="cv-xs cv-muted">
        Stuck on a step? <button type="button" className="cv-link" onClick={() => openHelp()} style={LINK}>Get help</button> and we’ll walk you through it.
        {onToday && <> Or <button type="button" className="cv-link" onClick={() => cv.go('start')} style={LINK}>see your first six weeks</button>.</>}
      </span>
    </section>
  );
}

/** Today's line for a new group: the first-hour checklist until it's done, then one link to the weeks after it. */
export function TodayStart({ linkClass }) {
  const cv = useCv();
  const { fh } = useFirstHour();
  if (!fh.finished) return <FirstHour onToday />;
  return <button type="button" className={linkClass} onClick={() => cv.go('start')}><Icon name="ListChecks" size={15} />Getting started: your first six weeks<Icon name="ArrowRight" size={14} /></button>;
}

const SIX = {
  sales: (x) => `Added sales for every location, from Toast or typed in (${x.own} of ${x.of})`,
  fences: () => 'Set your fences and alerts',
  test: () => 'Started the first 28-day test',
  verified: () => 'First test verified (around 4 weeks after it starts)',
  month: () => 'Accountant approved a month',
  email: (x) => `Email turned on for alerts and invites${x.owner ? '' : ' (your owner turns this on)'}`,
};

function StartReal() {
  const cv = useCv();
  const eng = useEngine();
  // A step whose evidence hasn't loaded, or failed to, is never shown as not done: it says it's still being checked.
  // The outbox is the owner's (group.manage): anyone else isn't asked, and the email step says who turns it on.
  const role = useRole();
  const canMail = role != null && can(role, 'group.manage');
  const mailRead = useLoad(() => (canMail ? fetchJson('/api/outbox') : Promise.resolve(null)), [eng.org?.id, canMail]);
  const tests = useList('windows');
  const { fh, teamRead } = useFirstHour();
  const rooms = Object.values(CV_DS.rooms);
  const six0 = firstWeeks({ rooms, actions: eng.actions || {}, windows: eng.windows || [], testRead: tests, mail: mailRead.data, mailRead });
  const six = { ...six0, steps: six0.steps.map((x) => (x.id === 'email' ? { ...x, owner: canMail } : x)) };
  const failedReads = [teamRead.failed && ['your team', teamRead], mailRead.failed && ['the email setup', mailRead]].filter(Boolean);
  return (
    <div className="cv-page">
      <PageHead over={`Getting started · ${eng.org?.name ?? ''}`} q={fh.finished ? 'Your first hour is done. Next: the first proven dollar.' : `Your first hour: ${fh.minutesLeft} minutes left`}
        sub="Each step is read from what has actually happened. Do them in order." />
      {failedReads.map(([what, r]) => <Failed key={what} what={what} error={r.error} kept="Its step shows as not checked, not as not done." onRetry={r.retry} />)}
      {tests.failed && <Failed what="your tests" error={tests.error} kept="The test steps show as not checked, not as not done." onRetry={tests.retry} />}
      <FirstHour />
      {six.own > 0 && <ShadowSaved />}
      <section className="cv-card" aria-label="Your first six weeks">
        <div className="cv-row" style={{ justifyContent: 'space-between', gap: 8 }}>
          <span className="cv-h4">Your first six weeks</span>
          <span className="cv-small cv-muted">{six.done} of {six.total} done</span>
        </div>
        {six.steps.map((x) => (
          <div key={x.id} className="cv-row nowrap" style={{ gap: 10, padding: '8px 0', borderTop: '1px solid var(--border)' }}>
            <RowMark name={x.s === 'done' ? 'CircleCheck' : 'Circle'} size={18} className={x.s === 'done' ? 'ok' : ''} />
            <span className="cv-small" style={{ flex: 1, fontWeight: x.s === 'now' ? 700 : 400 }}>{SIX[x.id](x)}</span>
            {x.s === 'checking' && <span className="cv-xs cv-muted" role="status">Checking…</span>}
            {x.s === 'unknown' && <span className="cv-xs cv-muted">Couldn’t check</span>}
            {x.s !== 'done' && x.s !== 'checking' && !(x.id === 'email' && !x.owner) && <Button size="sm" variant="ghost" onClick={() => cv.go(x.go)}>Go</Button>}
          </div>
        ))}
      </section>
      <Callout icon="Info">The first weeks usually cost more than they save: tests take 28 days to close, and only closed tests can be billed.</Callout>
    </div>
  );
}

function CvStart() {
  const eng = useEngine();
  if (eng.mode === 'server' && eng.org && !eng.org.sample) return <StartReal />;
  return <CvStartSample />;
}

/**
 * The sample's first weeks, read from its own record: the room whose first
 * verified test ran a stated window, that test's dates (the window ends the day
 * it started accruing), and the room's findings, prevented costs and vendor
 * moves as its data shows them. The days before the first change (connecting,
 * the baseline, the first plan) are the onboarding steps, placed before it.
 */
function sampleStart() {
  const year = +String(CV_DS.now?.iso || '2026').slice(0, 4);
  const day = (s) => { const t = Date.parse(`${s}, ${year} 00:00 UTC`); return Number.isFinite(t) ? t : null; };
  const fmt = (t) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const firsts = (CV_DS.proof || []).filter((p) => (p.outcome === 'verified' || p.outcome === 'limited') && /(\d+)-week window/.test(p.method || '') && day(p.since) != null && CV_DS.rooms[p.loc]);
  const p = firsts.sort((a, b) => day(a.since) - day(b.since))[0];
  if (!p) return null;
  const weeks = +/(\d+)-week window/.exec(p.method)[1];
  const close = day(p.since), start = close - weeks * 7 * 864e5, at = (n) => fmt(start + n * 864e5);
  const d = M.deriveRoom(CV_DS, p.loc);
  const prevent = d.candidates.filter((c) => c.prevent);
  const found = d.candidates.filter((c) => !c.prevent);
  const rise = [...(d.inv.invoices || [])].filter((r) => r.pct > 0).sort((a, b) => b.pct - a.pct)[0];
  return {
    room: d.profile.short, p, recipesOn: at(-18), firstWeeks: Math.round((21 + weeks * 7) / 7),
    steps: [
      { when: at(-21), k: "Connected Toast, 7shifts and your invoice inbox", s: "done" },
      { when: at(-20), k: "Built a baseline from 13 weeks of history", s: "done" },
      { when: at(-19), k: "First findings, as estimates", s: "done" },
      { when: at(-13), k: `First weekly plan chosen (${d.room.managerHours} manager-hours)`, s: "done" },
      { when: at(0), k: `First change starts: ${p.title.charAt(0).toLowerCase()}${p.title.slice(1)}`, s: "now" },
      { when: at(weeks * 7 / 2), k: "First checkpoint", s: "next" },
      { when: fmt(close), k: "First window closes: first dollar you can bank", s: "next" },
    ],
    prevented: prevent.reduce((t, c) => t + c.value, 0), preventN: prevent.length, preventBefore: prevent[0]?.title.match(/before (\w+)/)?.[1] || null,
    foundN: found.length, exposure: d.exposure, rise,
  };
}

function CvStartSample() {
  const cv = useCv();
  const S = sampleStart();
  if (!S) return null;
  const SETUP = [["Toast", "Connected", true], ["7shifts", "Connected, write-back on", true], ["Invoice inbox", "Forwarding set up", true], ["Recipe costs, top 15 items", `Uploaded ${S.recipesOn}`, true], ["QuickBooks Online", "Connect for reconciliation", false], ["Fences", "Set your limits", false]];
  const steps = S.steps;
  return (
    <div className="cv-page">
      <PageHead over={`Getting started · ${S.room}: the first weeks, and what its data finds before anything is proven`} q="What do I get before anything is proven?"
        sub={`Nothing is counted as saved until a test closes, and here the first one closed ${S.firstWeeks} weeks after connecting. So the first weeks have to be useful on their own: findings, prevented costs, data fixes and tests in flight.`} />
      <div className="cv-grid g4">
        <div className="cv-card" style={{ gap: 6 }}><span className="cv-xs cv-faint">Banked so far</span><span className="cv-fig md">$0</span><span className="cv-xs cv-faint">Expected. Nothing counts until a window closes.</span></div>
        <div className="cv-card" style={{ gap: 6 }}><span className="cv-xs cv-faint">Avoided so far, potential</span><span className="cv-fig md cv-up">{cvMoney(Math.round(S.prevented))}</span><div className="cv-row" style={{ gap: 6 }}><Claim k="obs" /><span className="cv-xs cv-faint">never counted as saved</span></div></div>
        <div className="cv-card" style={{ gap: 6 }}><span className="cv-xs cv-faint">Findings</span><span className="cv-fig md cv-exp">{S.foundN}</span><div className="cv-row" style={{ gap: 6 }}><Claim k="est" /><span className="cv-xs cv-faint">{cvMoney(Math.round(S.exposure))}/wk</span></div></div>
        <div className="cv-card" style={{ gap: 6 }}><span className="cv-xs cv-faint">Data problems fixed</span><span className="cv-fig md">2</span><span className="cv-xs cv-faint">KDS export, recipe costs</span></div>
      </div>
      <ShadowSaved />
      <div className="cv-grid g-hero">
        <section className="cv-card">
          <span className="cv-h4">Where you are</span>
          <div className="cv-col" style={{ gap: 0 }}>
            {steps.map((s, i) => (
              <div key={s.k} style={{ display: "grid", gridTemplateColumns: "64px 22px minmax(0, 1fr)", gap: 10, alignItems: "start", padding: "8px 0" }}>
                <span className="cv-xs cv-num cv-faint" style={{ paddingTop: 2 }}>{s.when}</span>
                <RowMark name={s.s === "done" ? "CircleCheck" : "Circle"} size={18} color={s.s === "done" ? "var(--success-600)" : s.s === "now" ? "var(--accent)" : "var(--fg-3)"} />
                <span className="cv-small" style={{ fontWeight: s.s === "now" ? 700 : 400, color: s.s === "next" ? "var(--fg-2)" : "var(--fg-1)" }}>{s.k}{s.s === "now" && <span className="cv-faint" style={{ fontWeight: 400 }}> · you are here</span>}</span>
              </div>
            ))}
          </div>
        </section>
        <section className="cv-card">
          <span className="cv-h4">Useful already</span>
          <ul className="cv-ul">
            {S.preventN > 0 && <li><Icon name="ShieldCheck" size={15} />{S.preventN === 1 ? 'One overtime move' : `${S.preventN} overtime moves`}{S.preventBefore ? ` before ${S.preventBefore}` : ''} {S.preventN === 1 ? 'keeps' : 'keep'} {cvMoney(Math.round(S.prevented))} of premium from happening. We show it, and we never bill it.</li>}
            {S.rise && <li><Icon name="Truck" size={15} />{S.rise.vendor} raised {S.rise.item.toLowerCase()} {S.rise.pct.toFixed(1)}%. That&apos;s a phone call you can make today, no test needed.</li>}
            <li><Icon name="Cable" size={15} />Your kitchen display was exporting hourly averages only. Fixed, so ticket times can now be measured.</li>
            <li><Icon name="Timer" size={15} />The first test is registered before it starts, so nobody can move the goalposts later.</li>
          </ul>
          <Callout icon="Info">Slow on purpose. A restaurant week is noisy, and a saving has to stand out from an ordinary busy or quiet night before we'll put it on an invoice.</Callout>
        </section>
      </div>
      <section className="cv-card">
        {(() => {
          // Goal gradient: how far along setup is, as a bar that fills toward done.
          const done = SETUP.filter((x) => x[2]).length;
          return (
            <div className="cv-col" style={{ gap: 8 }}>
              <span className="cv-h4">{done === SETUP.length ? "Setup is done" : `Setup checklist: ${done} of ${SETUP.length} done`}</span>
              <div className="progress is-good" role="progressbar" aria-valuemin={0} aria-valuemax={SETUP.length} aria-valuenow={done} aria-label="Setup progress" style={{ maxWidth: 420 }}><span style={{ width: `${(done / SETUP.length) * 100}%` }} /></div>
            </div>
          );
        })()}
        <div className="cv-grid g3">
          {SETUP.map(([k, v, ok]) => (
            <div key={k} className="cv-row nowrap" style={{ gap: 10, alignItems: "flex-start" }}>
              <RowMark name={ok ? "CircleCheck" : "Circle"} size={18} color={ok ? "var(--success-600)" : "var(--fg-3)"} />
              <div className="cv-col" style={{ gap: 2 }}><span style={{ fontWeight: 600 }}>{k}</span><span className="cv-xs cv-faint">{v}</span></div>
            </div>
          ))}
        </div>
        <div className="cv-row"><Button size="sm" onClick={() => cv.go("fences")}>Set your fences</Button><Button size="sm" variant="secondary" onClick={() => cv.go("sources")}>See every feed</Button></div>
      </section>
    </div>
  );
}

export { CvStart };
