'use client';

import { Failed, Held, ListState, useHold, useList } from '../states';
import * as React from 'react';
import { Icon, Button, Tabs, RowMark } from '../../kit';
import { useCv, cvMoney, CV_D, CV_DS, CV_NOW, CV_ROOM, Claim, Pill, Callout, Interval, PageHead, cvScale } from '../core';
import { leverReport } from '../../../lib/data/levers.js';
import { menuView } from '../../../lib/data/page/menu.js';
import { useLevers } from '../lever';
import { tablesMove } from '../../../lib/data/page/throughput.js';
import { windowState, METHOD_LABEL, MAGNITUDE_FLOOR_PCT } from '../../../lib/data/pilot.js';
import { billable, shadowHold } from '../../../lib/data/billing.js';
import { LEVER_METRIC, dataEnd } from '../../../lib/data/readers.js';
import { supplierItems } from '../../../lib/data/supplier-test.js';
import { findingTest } from '../../../lib/data/findings.js';
import { testGap } from '../../../lib/data/testable.js';
import { engine, useEngine } from '../../engine';
import { pilotOf, locOf } from '../live';
import { liveTestClash } from '../../../lib/data/clash.js';
import { testClock } from '../../../lib/data/tests.js';

/** The lever page whose own call the picker offers for each tested lever. */
const PICK_PAGE = { void_comp: 'controls', labour: 'labour' };

/** What each lever in the test picker touches, so a lever already in a running test isn't offered again. */
const DAY3 = /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)/;
const LEVER_SCOPE = {
  labour: (l) => ({ lever: 'Labour', day: DAY3.exec(l.scope || '')?.[1], meal: /lunch/i.test(l.scope || '') ? 'lunch' : /dinner/i.test(l.scope || '') ? 'dinner' : undefined }),
  overtime: () => ({ lever: 'Labour', day: 'Sat', meal: 'close' }),
};

/* ================================================================ Test windows */
const STATUS = {
  running: { label: 'Running', tone: 'info', icon: 'Timer' },
  waiting: { label: 'Waiting on data', tone: 'warn', icon: 'CirclePause' },
  verified: { label: 'Verified', tone: 'good', icon: 'BadgeCheck' },
  rejected: { label: 'Rejected', tone: 'bad', icon: 'CircleX' },
  reversed: { label: 'Reversed', tone: 'bad', icon: 'Undo2' },
  stopped: { label: 'Stopped', tone: 'neutral', icon: 'CircleMinus' },
};
const fmtUnit = (p, v, signed = false) => {
  const s = signed && v > 0 ? '+' : '';
  if (p.unit === '$') return `${s}${v < 0 ? '−' : ''}$${Math.abs(v).toFixed(Math.abs(p.baseline) < 100 ? 2 : 0)}`;
  return `${s}${v < 0 ? '−' : ''}${Math.abs(v).toFixed(0)} ${p.unit}`;
};
const dollars = (c) => Math.round(c / 100);

function CheckpointChart({ p, w, controls }) {
  const W = 1000, H = 220, P = { l: 64, r: 16, t: 14, b: 28 };
  const pts = p.checkpoints.map((c) => ({ ...c, adj: c.observed - (controls ? c.controlDelta : 0) }));
  const vals = [p.baseline, ...pts.map((c) => c.observed), ...pts.map((c) => c.adj)];
  const lo = Math.min(...vals), hi = Math.max(...vals), pad = (hi - lo) * 0.2 || 1;
  const x = cvScale(0, 35, P.l, W - P.r), y = cvScale(lo - pad, hi + pad, H - P.b, P.t);
  return (
    <svg className="cv-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${p.metric}: baseline and weekly checkpoints`}>
      <line className="grid" x1={P.l} x2={W - P.r} y1={y(p.baseline)} y2={y(p.baseline)} strokeDasharray="4 3" />
      <text x={P.l - 6} y={y(p.baseline) + 3} textAnchor="end">{fmtUnit(p, p.baseline)}</text>
      <text className="lbl" x={W - P.r} y={y(p.baseline) - 6} textAnchor="end">baseline, 4 weeks before Start</text>
      <rect x={x(0)} y={P.t} width={x(28) - x(0)} height={H - P.b - P.t} fill="var(--accent)" opacity="0.05" />
      <line className="axis" x1={x(w.day)} x2={x(w.day)} y1={P.t} y2={H - P.b} stroke="var(--accent)" />
      {[0, 7, 14, 21, 28, 35].map((d) => <text key={d} x={x(d)} y={H - 8} textAnchor="middle">{d === 0 ? 'Start' : `day ${d}`}</text>)}
      {pts.map((c) => {
        const done = c.day <= w.day;
        return (
          <g key={c.day} opacity={done ? 1 : 0.3}>
            {controls && <line x1={x(c.day)} x2={x(c.day)} y1={y(c.observed)} y2={y(c.adj)} stroke="var(--fg-3)" strokeDasharray="2 2" />}
            <circle cx={x(c.day)} cy={y(c.observed)} r={controls ? 3.5 : 5} fill={controls ? 'var(--surface)' : 'var(--accent)'} stroke="var(--accent)" strokeWidth="1.5" />
            {controls && <circle cx={x(c.day)} cy={y(c.adj)} r="5" fill="var(--accent)" />}
          </g>
        );
      })}
    </svg>
  );
}

/* ---------------------------------------------------------------- the group's own tests */
const fmtM = (unit, v) => (v == null ? '—' : unit === '$/wk' ? `$${Math.round(v).toLocaleString('en-US')}` : `${(Math.round(v * 10) / 10).toLocaleString('en-US')} ${unit.replace('/wk', '').replace('/turn', '')}`);

function SeriesChart({ w }) {
  const W = 1000, H = 160, P = { l: 64, r: 16, t: 12, b: 24 };
  const pts = w.series || [];
  if (pts.length < 2) return null;
  const vals = [w.baseline, ...pts.map((p) => p.value)];
  const lo = Math.min(...vals), hi = Math.max(...vals), pad = (hi - lo) * 0.2 || 1;
  const x = cvScale(0, pts.length - 1, P.l, W - P.r), y = cvScale(lo - pad, hi + pad, H - P.b, P.t);
  const startIdx = pts.findIndex((p) => p.weekEnd > w.startedAt);
  return (
    <svg className="cv-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${w.title}: weekly values against the baseline`}>
      <line className="grid" x1={P.l} x2={W - P.r} y1={y(w.baseline)} y2={y(w.baseline)} strokeDasharray="4 3" />
      <text x={P.l - 6} y={y(w.baseline) + 3} textAnchor="end">{fmtM(w.unit, w.baseline)}</text>
      {startIdx > 0 && <rect x={x(startIdx - 0.5)} y={P.t} width={x(pts.length - 1) - x(startIdx - 0.5) + 8} height={H - P.b - P.t} fill="var(--accent)" opacity="0.06" />}
      <polyline fill="none" stroke="var(--accent)" strokeWidth="2" points={pts.map((p, i) => `${x(i)},${y(p.value)}`).join(' ')} />
      {pts.map((p, i) => <circle key={p.weekEnd} cx={x(i)} cy={y(p.value)} r={p.weekEnd > w.startedAt ? 5 : 3} fill={p.weekEnd > w.startedAt ? 'var(--accent)' : 'var(--surface)'} stroke="var(--accent)" />)}
      {pts.map((p, i) => (i % 2 === pts.length % 2 ? null : <text key={`t${p.weekEnd}`} x={x(i)} y={H - 6} textAnchor="middle">{p.weekEnd.slice(5)}</text>))}
    </svg>
  );
}

/** The room's tests in flight, from the same records This week and Proof read: one bar each, day N of 28. */
function RunningNow() {
  const running = (CV_D.proofs || []).filter((p) => p.outcome === 'testing');
  if (!running.length) return <Callout icon="Timer">No test is running at {CV_ROOM.short}. Approve a change on Today or Last week and its test shows here.</Callout>;
  return (
    <section className="cv-card" aria-labelledby="running-now">
      <div className="cv-card-head"><span className="cv-h4" id="running-now">Running at {CV_ROOM.short}</span><Pill icon="FlaskConical">Sample</Pill></div>
      <RunningList running={running} />
    </section>
  );
}

/** Each running test: its day count out of its own length, from the test record (the same one Proof reads). */
function RunningList({ running }) {
  const cv = useCv();
  return (
      <div className="cv-col" style={{ gap: 18 }}>
        {running.map((t) => {
          const c = t.clock ?? testClock(t, CV_NOW.iso);
          return (
            <div key={t.id} style={{ display: 'grid', gap: 8 }}>
              <span className="cv-row" style={{ justifyContent: 'space-between', gap: 12 }}>
                <span style={{ fontWeight: 600, fontSize: 17 }}>{t.title}</span>
                {c && <span className="cv-small cv-muted" style={{ whiteSpace: 'nowrap' }}>Day {c.day} of {c.days}</span>}
              </span>
              <span role="img" aria-label={`${c?.pct ?? t.progress ?? 0}% of the way through`} style={{ display: 'block', height: 10, borderRadius: 99, background: 'var(--surface-sunken)', overflow: 'hidden' }}>
                <span style={{ display: 'block', height: '100%', width: `${c?.pct ?? t.progress ?? 0}%`, borderRadius: 99, background: 'var(--fg-1)' }} />
              </span>
              <span className="cv-small cv-muted">{[t.checkpoint, t.held].filter(Boolean).join(' · ')} · nothing is counted as saved until it closes</span>
              <button type="button" className="cv-link cv-small" style={{ justifySelf: 'start' }} onClick={() => cv.go('packet', { id: t.id })}>Open the evidence <Icon name="ArrowRight" size={13} /></button>
            </div>
          );
        })}
      </div>
  );
}

function YourTests() {
  const cv = useCv();
  const eng = useEngine();
  const [lever, setLever] = React.useState('labour');
  const [dish, setDish] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [startErr, setStartErr] = React.useState(/** @type {string | null} */ (null));
  const [stopping, setStopping] = React.useState(/** @type {string | null} */ (null));
  const [stopErr, setStopErr] = React.useState(/** @type {{ id: string, error: string } | null} */ (null));
  const room = CV_D.room;
  const mine = (eng.windows || []).filter((w) => w.roomId === CV_D.id);
  // A sample group's tests are the sample's own records (the same ones This week, Today and Proof read),
  // so this page counts and shows them too, never "nothing running" beside pages that say two are.
  const sampleRunning = eng.org?.sample ? (CV_D.proofs || []).filter((p) => p.outcome === 'testing') : [];
  // A lever already in a test here is not offered again: two tests on one lever would measure each other.
  const inTest = (l) => mine.some((w) => (w.status === 'running' || w.status === 'waiting') && w.lever === l.key && l.key !== 'menu_margin')
    || sampleRunning.some((p) => liveTestClash(LEVER_SCOPE[l.key]?.(l), [p]));
  /* The menu lever offers the Menu page's own call (teardown P1-13): one recommendation list, so a dish the menu says to
     keep is never offered here, and a dish held on stale costs is offered as held. */
  const menuCall = React.useMemo(() => { try { return menuView(CV_D, { matchedWeeks: CV_DS?.matchedWeeks || [] }); } catch { return null; } }, [room]);
  /* Every other lever offers the figure its own lever page shows (teardown P2-15): Lever Check's read, the one each page draws. */
  const leverRead = useLevers();
  const report = leverReport(room, CV_D).filter((l) => !inTest(l)).map((l) => {
    const page = PICK_PAGE[l.key];
    const fix = page ? leverRead(page)?.fix : null;
    // Overtime offers Labor's overtime move; table turns the Tables page's own "turn faster" move (its weekly worth).
    if (l.key === 'overtime') { const ot = (CV_D.candidates || []).find((c) => c.ot && c.value > 0); return ot ? { ...l, scope: ot.title, weekly: ot.value, range: null } : l; }
    if (l.key === 'turns') { const tm = tablesMove(CV_D.tables); return tm ? { ...l, scope: tm.title, weekly: tm.week ?? 0, range: null } : { ...l, weekly: 0, scope: 'No busy stretch worth a faster turn' }; }
    if (l.key !== 'menu_margin' && fix && fix.value != null) return { ...l, scope: fix.title || l.scope, weekly: fix.value, range: fix.lo != null && fix.hi != null && fix.claim === 'est' ? [fix.lo, fix.hi] : null };
    if (l.key !== 'menu_margin' || !menuCall) return l;
    const top = menuCall.all.find((m) => m.kind === 'price' && m.ready) || null;
    const held = !top && menuCall.all.find((m) => m.kind === 'price');
    return { ...l, scope: top ? top.title : held ? 'Prices on hold until recipe costs are current' : 'No dish worth repricing', weekly: top ? top.value : 0 };
  });
  /* The three tests read against a frozen basket: offered only where this room's data can carry them. */
  const own = !!eng.org && !eng.org.sample;
  const items = React.useMemo(() => supplierItems(room, dataEnd(room), { own }), [room, own]);
  const found = (key) => (CV_D.candidates || []).find((c) => c.value > 0 && findingTest(c)?.lever === key);
  /* The hours a tables change is about: the plan's own finding, else the rush the Tables page would turn faster. */
  const rush = own ? tablesMove(CV_D.tables) : null;
  const hours = found('hours') ? { dish: findingTest(found('hours')).dish, scope: found('hours').title, weekly: found('hours').value }
    : rush ? { dish: `${rush.dow} ${rush.from}-${rush.to}`, scope: rush.title, weekly: rush.week ?? 0 } : null;
  const extra = [
    items.length ? { key: 'supplier', name: 'Supplier price', scope: 'one item, from your invoices', weekly: 0 } : null,
    testGap({ lever: 'delivery' }, room, { own }) ? null : { key: 'delivery', name: 'Delivery prices', scope: 'what each app order leaves you', weekly: found('delivery')?.value ?? 0 },
    hours && !testGap({ lever: 'hours', dish: hours.dish }, room, { own }) ? { key: 'hours', name: 'Table sales', ...hours } : null,
  ].filter((l) => l && !inTest(l));
  const picks = [...report, ...extra];
  const needsPick = lever === 'menu_margin' || lever === 'supplier';
  const dishes = room.menu.filter((m) => room.levers?.priceHistory?.[m.key]);
  const tests = useList('windows');
  /* A test starts only on a known state: the tests list is in (one may already run), no live test on the same
     lever here would compete with it, and the screen's numbers are current (#58). */
  const live = mine.find((w) => (w.status === 'running' || w.status === 'waiting') && w.lever === lever && (lever !== 'menu_margin' || w.dish === dish));
  const hold = useHold(tests.loading ? 'Checking which tests are already running here.' : tests.failed ? 'Couldn’t check which tests are already running here. Try again first.' : live ? `“${live.title}” is already testing this lever here. Two tests on one lever would measure each other.` : shadowHold(eng.org?.shadow));
  const start = async () => {
    if (hold) return;
    setBusy(true);
    setStartErr(null);
    const r = await engine.startWindow(lever, { dish: needsPick ? dish : lever === 'hours' ? hours?.dish : undefined });
    setBusy(false);
    // A start that failed stays on the page with its reason and Try again, never only a passing toast (#57).
    if (r.ok) cv.toast('Test started. Baseline frozen at the last 4 weeks; each new week of Toast data is a checkpoint.');
    else setStartErr(r.error || 'It wasn’t started.');
  };
  const stop = async (w) => {
    setStopping(w.id);
    setStopErr(null);
    const r = await engine.stopWindow(w.id);
    setStopping(null);
    if (r.ok) cv.toast('Stopped. Nothing is booked from it.');
    else setStopErr({ id: w.id, error: r.error || 'It wasn’t stopped.' });
  };
  if (eng.mode !== 'server') return <RunningNow />;
  return (
    <section className="cv-card" aria-labelledby="your-tests">
      <div className="cv-card-head">
        <div className="cv-col" style={{ gap: 2 }}>
          <span className="cv-h4" id="your-tests">Tests at {CV_ROOM.short}</span>
          <span className="cv-xs cv-faint">Measured in weeks of {room.fromToast ? `your Toast data (through ${room.fromToast.end})` : eng.org && !eng.org.sample ? 'this location’s own data' : 'this location’s data (sample until you load your Toast exports)'}. The daily proof loop records checkpoints and closes each one at day 28.</span>
        </div>
        <Pill icon="Timer">{mine.filter((w) => w.status === 'running' || w.status === 'waiting').length + sampleRunning.length} running</Pill>
      </div>
      <ListState name="windows" what="the tests here" />
      {sampleRunning.length > 0 && <RunningList running={sampleRunning} />}
      {tests.ready && mine.length === 0 && !sampleRunning.length && <span className="cv-small cv-muted">No tests here yet. Start one on the lever worth the most below, or from Today.</span>}
      {mine.map((w) => {
        const st = STATUS[w.status] || STATUS.running;
        return (
          <div key={w.id} className="cv-col" style={{ gap: 8, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
            <div className="cv-row nowrap" style={{ gap: 10 }}>
              <span className="cv-col" style={{ gap: 2, flex: 1 }}>
                <span style={{ fontWeight: 600 }}>{w.title}</span>
                <span className="cv-xs cv-faint">{LEVER_METRIC[w.lever]?.label} · {w.direction === 'down' ? 'down is better' : 'up is better'} · started on data to {w.startedAt} · day {w.day} of 28{w.staleDays > 9 && (w.status === 'running' || w.status === 'waiting') ? ` · no new data for ${w.staleDays} days` : ''}</span>
              </span>
              <Pill tone={st.tone} icon={st.icon}>{st.label}</Pill>
              {(w.status === 'running' || w.status === 'waiting') && <Button size="sm" variant="ghost" disabled={stopping === w.id} onClick={() => stop(w)}>{stopping === w.id ? 'Stopping…' : 'Stop'}</Button>}
            </div>
            {stopErr?.id === w.id && <Failed what="the stop" save error={stopErr.error} kept="The test is still running." onRetry={() => stop(w)} />}
            <SeriesChart w={w} />
            <dl className="cv-kv">
              <dt>Baseline (frozen)</dt><dd>{fmtM(w.unit, w.baseline)}</dd>
              <dt>Checkpoints</dt><dd>{w.checkpoints.length ? w.checkpoints.map((c) => `day ${c.day}: ${fmtM(w.unit, c.observed)}`).join(' · ') : 'none yet'}</dd>
              {w.method && <><dt>Method</dt><dd style={{ fontFamily: 'var(--font-sans)' }}>{METHOD_LABEL[w.method]}</dd></>}
              {w.pointCents != null && w.checkpoints.length >= 2 && <><dt>Measured, a week</dt><dd>${(w.pointCents / 100).toFixed(2)} point · ${(Math.max(0, w.lowCents) / 100).toFixed(2)} lower bound</dd></>}
              <dt>Booked</dt><dd><Claim k={w.status === 'verified' ? 'book' : 'none'} /> {w.status === 'verified' ? `$${(w.bookedCents / 100).toFixed(2)} a week${billable(w) ? '' : ' · shown, not billed: measured with no comparison'}` : '$0 until it verifies'}</dd>
            </dl>
          </div>
        );
      })}
      <div className="cv-row" style={{ gap: 8, borderTop: '1px solid var(--border)', paddingTop: 12, alignItems: 'center' }}>
        <span className="cv-small" style={{ fontWeight: 600 }}>Start a test</span>
        <select className="input" style={{ width: 'auto' }} value={lever} onChange={(e) => { setLever(e.target.value); setDish(''); }} aria-label="Lever to test">
          {picks.map((l) => <option key={l.key} value={l.key}>{l.name} · {l.scope}{l.range ? ` · $${Math.round(l.range[0])} to $${Math.round(l.range[1])}/wk` : l.weekly > 0 ? ` · ~$${Math.round(l.weekly)}/wk` : ''}</option>)}
        </select>
        {lever === 'menu_margin' && (
          <select className="input" style={{ width: 'auto' }} value={dish} onChange={(e) => setDish(e.target.value)} aria-label="Dish">
            <option value="">Pick a dish…</option>
            {dishes.map((m) => <option key={m.key} value={m.key}>{m.name}</option>)}
          </select>
        )}
        {lever === 'supplier' && (
          <select className="input" style={{ width: 'auto' }} value={dish} onChange={(e) => setDish(e.target.value)} aria-label="Item">
            <option value="">Pick an item…</option>
            {items.map((m) => <option key={m.item} value={m.item}>{m.item} · ${m.weekly.toLocaleString('en-US')} a week{m.compared ? '' : ' · shown, not billed'}</option>)}
          </select>
        )}
        <Button size="sm" icon="Play" disabled={busy || !!hold || (needsPick && !dish)} onClick={start}>{busy ? 'Starting…' : 'Start'}</Button>
      </div>
      <Held reason={hold} />
      {startErr && <Failed what="the test" save error={startErr} kept="No test was started." onRetry={start} busy={busy} />}
    </section>
  );
}

function CvWindows() {
  const cv = useCv();
  const roomId = cv.loc === 'all' ? CV_D.id : cv.loc;
  // A real group's room has no sample walk-through (its pilot is null): the page is its own tests only.
  const p = pilotOf(roomId);
  return (
    <div className="cv-page wide">
      <PageHead over={`Test windows · ${locOf(roomId)?.name ?? CV_ROOM.name}`} q="Is each change working yet?"
        sub="A window opens when you press Start, a checkpoint lands with every new week of data, and at day 28 it closes Verified at the lower bound of its interval, or Rejected. Nothing is booked before then."
        right={cv.loc === 'all' && <Pill icon="Building2">{`Showing ${CV_ROOM.short}; pick a location in the top bar`}</Pill>} />

      <YourTests />

      {p && <SampleWalk p={p} roomId={roomId} />}
{cv.tools && <Callout tone="warn" icon="TriangleAlert">
        Still to come: a window opens when you press Start (or when Toast confirms a price change), not on other evidence the change happened; no matched control rooms are subtracted yet, so every real window is a before/after; and "couldn't tell" and "didn't work" both close as Rejected. <button className="cv-link" onClick={() => cv.go('proof')}>See the Proof screen</button>
      </Callout>}
    </div>
  );
}

/** The sample room's window, run forward with the same estimator: how a test works, for a room that has the sample's pilot. */
function SampleWalk({ p, roomId }) {
  const TODAY = 21;
  const [day, setDay] = React.useState(TODAY);
  const [controls, setControls] = React.useState(true);
  const [breach, setBreach] = React.useState(false);
  const [feedFailing, setFeedFailing] = React.useState(false);
  React.useEffect(() => { setDay(TODAY); setBreach(false); setFeedFailing(false); }, [roomId]);
  const w = windowState(p, { day, controls, breach, feedFailing });
  const st = STATUS[w.status];
  const e = w.effect;
  const d = w.recorded.map((c) => p.sign * (c.observed - p.baseline) - (controls ? p.sign * c.controlDelta : 0));
  const showInterval = e.n >= 2;
  return (
      <details className="cv-details">
        <summary className="cv-h4" style={{ cursor: 'pointer', minHeight: 40, display: 'flex', alignItems: 'center', gap: 8 }}><Icon name="ChevronRight" size={16} />How a test runs: the sample walk-through</summary>
        <div className="cv-col" style={{ gap: 16, marginTop: 12 }}>
        <span className="cv-small cv-muted">The sample location&apos;s window, computed with the same estimator. Drag the day to run it forward.</span>

      <section className="cv-card">
        <div className="cv-card-head">
          <div className="cv-col" style={{ gap: 2 }}>
            <span className="cv-over">{p.lever} · started {p.start.label} · closes Nov 3</span>
            <span className="cv-h4">{p.action}</span>
          </div>
          <Pill tone={st.tone} icon={st.icon}>{st.label}</Pill>
        </div>
        <dl className="cv-kv">
          <dt>Metric</dt><dd style={{ fontFamily: 'var(--font-sans)' }}>{p.metric} · {p.direction === 'down' ? 'down is better' : 'up is better'}</dd>
          <dt>Baseline (frozen at Start)</dt><dd>{fmtUnit(p, p.baseline)}</dd>
          <dt>Dollars per unit, fixed at Start</dt><dd style={{ fontFamily: 'var(--font-sans)' }}>{p.convert}</dd>
          <dt>Method</dt><dd style={{ fontFamily: 'var(--font-sans)' }}>{METHOD_LABEL[e.method]}</dd>
        </dl>
      </section>

      <section className="cv-card">
        <div className="cv-row" style={{ justifyContent: 'space-between', gap: 12 }}>
          <label className="cv-col" style={{ gap: 4, flex: 1, minWidth: 220 }}>
            <span className="cv-small" style={{ fontWeight: 600 }}>Day {day} since Start{day === TODAY ? ' · today' : day > p.windowDays ? ' · after the window' : day > TODAY ? ' · ahead of today, from the sample' : ''}</span>
            <input type="range" min={0} max={35} step={1} value={day} onChange={(ev) => setDay(+ev.target.value)} aria-label="Day since Start" style={{ accentColor: "var(--accent)" }} />
          </label>
          <Tabs value={controls ? 'did' : 'ba'} onChange={(v) => setControls(v === 'did')} tabs={[{ value: 'did', label: 'With matched controls' }, { value: 'ba', label: 'Before and after only' }]} />
        </div>
        <div className="cv-row cv-small" style={{ gap: 16 }}>
          <label className="cv-row nowrap" style={{ gap: 6 }}><input type="checkbox" checked={feedFailing} onChange={(ev) => setFeedFailing(ev.target.checked)} />Toast sync failing</label>
          <label className="cv-row nowrap" style={{ gap: 6 }}><input type="checkbox" checked={breach} onChange={(ev) => setBreach(ev.target.checked)} />Average check falls 7% after it closes</label>
        </div>
        <CheckpointChart p={p} w={w} controls={controls} />
        <span className="cv-xs cv-faint">{controls ? 'Hollow dots are the room as observed; solid dots subtract what matched control services did over the same stretch. ' : 'Each dot is one weekly checkpoint against the frozen baseline. '}The shaded band is the 28-day window.</span>
      </section>

      <div className="cv-grid g-hero">
        <section className="cv-card">
          <div className="cv-card-head"><span className="cv-over">{w.status === 'verified' ? 'Booked, per week' : w.status === 'reversed' ? 'Removed' : 'Running estimate, per week'}</span><Claim k={w.status === 'verified' ? 'book' : e.n ? 'cau' : 'none'} /></div>
          <span className={`cv-fig xl ${w.status === 'verified' ? 'cv-up' : w.status === 'reversed' ? 'cv-down' : ''}`}>
            {w.status === 'verified' ? cvMoney(dollars(w.bookedCents)) : w.status === 'reversed' ? `−${cvMoney(dollars(e.bookableWeeklyCents))}` : e.n ? cvMoney(dollars(e.pointCents)) : '—'}
          </span>
          {showInterval && <Interval lo={dollars(e.lowCents)} pt={dollars(e.pointCents)} hi={dollars(e.highCents)} min={Math.min(0, dollars(e.lowCents)) - 10} max={dollars(e.highCents) + 10} billedLabel={w.status === 'verified' ? 'booked' : 'what would book'} />}
          {e.n === 1 && <Callout icon="Hourglass">One checkpoint has no spread to measure, so nothing would book yet.</Callout>}
          {e.n === 0 && <Callout icon="Timer">Window open. The first checkpoint lands on day 7 ({p.checkpoints[0].date}).</Callout>}
          {w.status === 'waiting' && <Callout tone="warn" icon="CirclePause">The Toast feed is failing, so the window waits rather than fails. The pilot runner already has an alert email; the window picks up from its cursor once credentials are updated.</Callout>}
          {w.status === 'rejected' && <Callout tone="bad" icon="CircleX">Closed Rejected: {w.gates.filter((g) => !g.ok).map((g) => g.label.toLowerCase()).join(', ')}. Nothing books.</Callout>}
          {w.status === 'reversed' && <Callout tone="bad" icon="Undo2">The weekly reverification found average check down {Math.abs(w.guard.rows[0].pct).toFixed(1)}%, past the 5% limit. The verified dollars are reversed.</Callout>}
        </section>
        <section className="cv-card">
          <span className="cv-h4">Four gates</span>
          <div className="cv-col" style={{ gap: 10 }}>
            {w.gates.map((g) => (
              <div key={g.key} className="cv-row nowrap" style={{ gap: 8, alignItems: 'flex-start' }}>
                <RowMark name={g.ok ? 'CircleCheck' : g.pending ? 'CircleDot' : 'CircleX'} size={17} className={g.ok ? 'ok' : g.pending ? 'warn' : 'no'} />
                <div className="cv-col" style={{ gap: 2 }}><span className="cv-small" style={{ fontWeight: 600 }}>{g.label}</span><span className="cv-xs cv-faint">{g.detail}</span></div>
              </div>
            ))}
          </div>
        </section>
      </div>

      <section className="cv-card flush">
        <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Scrollable table">
          <table className="cv-table">
            <thead><tr><th>Checkpoint</th><th className="r">Observed</th><th className="r">Move vs baseline</th><th className="r">Control Δ</th><th className="r">Services</th><th className="r">Effect counted</th><th>State</th></tr></thead>
            <tbody>
              {p.checkpoints.map((c, i) => {
                const done = c.day <= day;
                const dpct = (p.sign * (c.observed - p.baseline) / Math.abs(p.baseline)) * 100;
                return (
                  <tr key={c.day} style={{ opacity: done ? 1 : 0.45 }}>
                    <td>{c.date} · day {c.day}</td>
                    {/* A checkpoint still to come shows nothing measured (teardown P2-06). */}
                    <td className="r">{done ? fmtUnit(p, c.observed) : '—'}</td>
                    <td className="r">{done ? `${dpct >= 0 ? '+' : '−'}${Math.abs(dpct).toFixed(1)}%` : '—'}</td>
                    <td className="r">{done && controls ? fmtUnit(p, c.controlDelta, true) : '—'}</td>
                    <td className="r">{done ? c.services : '—'}</td>
                    <td className="r">{done ? fmtUnit(p, d[i] ?? 0, true) : '—'}</td>
                    <td className="cv-small cv-muted">{done ? 'Recorded by the proof loop' : 'Due'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <div className="cv-grid g2">
        <section className="cv-card">
          <span className="cv-h4">The arithmetic</span>
          <div className="cv-formula" style={{ fontSize: 'var(--text-xs)' }}>
            {`d_i = ${p.sign > 0 ? '+' : '−'}(observed − baseline)${controls ? ` ${p.sign > 0 ? '−' : '+'} control Δ` : ''}\n`}
            {e.n ? `d = [${d.map((x) => x.toFixed(2)).join(', ')}]   n = ${e.n}\nmean = ${e.pointUnits.toFixed(2)}` : 'no checkpoints yet'}
            {e.n >= 2 ? `\n90% interval = mean ± t(${e.n - 1}) × sd/√n = [${e.lowUnits.toFixed(2)}, ${e.highUnits.toFixed(2)}]\n× ${p.centsPerUnitWeek}¢ per unit a week = [${cvMoney(dollars(e.lowCents))}, ${cvMoney(dollars(e.highCents))}]/wk\nbooks max($0, lower bound) = ${cvMoney(dollars(e.bookableWeeklyCents))}/wk` : ''}
          </div>
          <span className="cv-xs cv-faint">Gate 1 floor: each of the last two moves at least {MAGNITUDE_FLOOR_PCT}% of the baseline, with 5 or more services compared.</span>
        </section>
        <section className="cv-card">
          <div className="cv-card-head"><span className="cv-h4">Weekly guardrail check</span><span className="cv-xs cv-faint">Set at this location's first window</span></div>
          <div className="cv-tablewrap"><table className="cv-table">
            <thead><tr><th>Guardrail</th><th className="r">Baseline</th><th className="r">This week</th><th>Limit</th><th /></tr></thead>
            <tbody>
              {w.guard.rows.map((g) => (
                <tr key={g.key}>
                  <td>{g.label}</td>
                  <td className="r">{g.base == null ? 'No baseline' : g.unit === '$' ? `$${g.base.toFixed(2)}` : `${g.base} min`}</td>
                  <td className="r">{g.missing ? 'No reading' : <>{g.unit === '$' ? `$${g.now.toFixed(2)}` : `${g.now} min`} <span className="cv-xs cv-faint">({g.pct >= 0 ? '+' : '−'}{Math.abs(g.pct).toFixed(1)}%)</span></>}</td>
                  <td className="cv-small cv-muted">{g.limit}</td>
                  <td>{g.waived ? <span className="cv-xs cv-faint">Not needed for this test</span> : <span className={g.ok ? 'cv-up' : 'cv-down'}><RowMark name={g.ok ? 'CircleCheck' : 'CircleX'} size={16} className={g.ok ? 'ok' : 'no'} /> {g.ok ? 'Passed' : 'Not yet'}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </section>
      </div>

        </div>
      </details>
  );
}

export { CvWindows };
