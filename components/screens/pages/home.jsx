'use client';

import * as React from 'react';

import { COLORS, SavedArea, ShareBars, TestBars, WeekBars, WeeksLine } from './home-charts';
import { roomNow } from '../../../lib/data/room-clock';
import { canOpen, CV_PAGES } from '../../../lib/pages';
import { homeView, weekAhead } from '../../../lib/data/page/home';
import { EXAMPLES } from '../../../lib/ai/commands';
import { about, monthOf, STAGE, yearOf } from '../../../lib/data/page/home-outcome';
import {
  addWidget, cleanLayout, hiddenWidgets, hideWidget, HOME_WIDGETS, LINK_PAGES, MAX_LINKS, moveWidget, placeWidget, resizeWidget, toggleLink,
} from '../../../lib/data/page/home-layout';
import { STATUS, STATUS_ORDER } from '../../../lib/data/page/summary';
import { useEngine, useSaved } from '../../engine';
import { Button, Icon } from '../../kit';
import { CV_D, CV_DS, CV_GROUP, CV_NOW, CV_ROOM, Money, PageHead, cvMoney, useCv } from '../core';
import { useCovercastState } from '../covercast';
import { ClaimDot, FixPanel, HealthRing, StartHere, TONE } from '../lever-parts';
import { AsOf, Empty, Failed, ListState, useList, useRole } from '../states';
import s from './home.module.css';

/* ================================================================ Home
 * Where an owner starts: the whole restaurant on one page, above every other.
 *   - the outcome: what Coversight has proven it brings back a month and a year, and what is still on the table;
 *   - the next problem to fix, fixed here, and quick links;
 *   - widgets, each one number and one picture, and each a door: a click anywhere on it opens the page it reads.
 * "Customize" lets a person move, resize, hide and add widgets and pick their links. The layout is theirs alone and
 * only ever holds ids (lib/data/page/home-layout.js). Every figure is read by lib/data/page/home.js from the page
 * that owns it; nothing is worked out here. */

const usd = (n) => cvMoney(Math.round(n));

/** The number, its claim mark, and one line under it. */
const Fig = ({ children, claim, tone = '', say }) => (
  <div className={s.fig}>
    <span className={s.figTop}><span className={`${s.big} ${tone}`}>{children}</span>{claim && <ClaimDot k={claim} />}</span>
    {say && <span className={s.say}>{say}</span>}
  </div>
);
const Say = ({ children }) => <p className={s.say}>{children}</p>;
const toneOf = (status) => (status === 'good' ? s.up : status === 'bad' ? s.down : s.flat);
/** "$1,230 more than a normal week", in the colour its own page gives it. */
const Change = ({ by, status, normal }) => (
  Math.abs(by) < 1 ? <>Same as {normal}</> : <><b className={toneOf(status)}>{usd(Math.abs(by))} {by > 0 ? 'more' : 'less'}</b> than {normal}</>
);

/* ---------------------------------------------------------------- the widgets
 * Each draws from { v, real, wide, cv }: homeView's answer, whether this is a real group, and its own width. */
function Profit({ v, wide }) {
  const p = v.profit;
  if (p.kept == null) return <Fig say={p.missing ?? 'Needs a full week of sales, food cost and staff pay.'}>—</Fig>;
  return (
    <>
      <Fig claim={p.claim} say={<>{p.change != null && <><Change by={p.change} status={p.status} normal={p.normal} />. </>}Before rent and other bills.</>}><Money id="earned-week">{usd(p.kept)}</Money></Fig>
      <WeeksLine points={p.series} name="Kept after food and staff pay" verb="kept" tall={wide}
        usual={p.then == null ? null : { label: p.normal === 'the week before' ? 'The week before' : 'Normal week', value: p.then }}
        could={wide && p.could != null ? { label: 'If every fix works', value: p.could } : null} />
    </>
  );
}

/** A real group's savings and tests come from its tests list: until it is in there is no figure, never a $0. */
const useTests = (real) => { const t = useList('windows'); return { ...t, unknown: real && (t.loading || (t.failed && !t.at)) }; };

/* ---------------------------------------------------------------- the outcome
 * Two answers side by side, never added up: money proven to be coming back, and money the waiting fixes could bring.
 * Both are this week's own totals said over a month and a year (lib/data/page/home-outcome.js). */
function Outcome({ v, real, cv }) {
  const tests = useTests(real);
  const { week, tests: running } = v.saved;
  const pot = v.potential;
  return (
    <section className={s.outcome} aria-label="What Coversight is worth to you">
      <button type="button" className={`${s.half} ${!tests.unknown && week > 0 ? s.halfWon : ''}`} onClick={() => cv.go('proof')}>
        <span className={s.halfName}>Back in your pocket</span>
        {tests.unknown ? <span className={s.say}>{tests.failed ? 'Your proven savings couldn’t load. Open Proof to try again.' : 'Loading your proven savings…'}</span> : week > 0 ? (
          <>
            <span className={s.huge}>{usd(monthOf(week))}<small>a month</small></span>
            <span className={s.say}><b>{usd(yearOf(week))} a year</b> if it holds. Proven by tests. <ClaimDot k="book" /></span>
          </>
        ) : (
          <><span className={`${s.huge} ${s.none}`}>Nothing yet</span><span className={s.say}>{running ? `${running === 1 ? 'One fix is' : `${running} fixes are`} being tested. ` : ''}Money counts here once a test proves it.</span></>
        )}
      </button>
      <button type="button" className={s.half} onClick={() => cv.go('plan')}>
        <span className={s.halfName}>Still on the table</span>
        {pot ? (
          <>
            <span className={s.huge}>{usd(about(monthOf(pot.value)))}<small>a month</small></span>
            <span className={s.say}><b>About {usd(about(yearOf(pot.value)))} a year</b> if every fix works and holds. <ClaimDot k={pot.claim} /></span>
          </>
        ) : <><span className={`${s.huge} ${s.none}`}>Nothing waiting</span><span className={s.say}>New fixes show here as Coversight finds them.</span></>}
      </button>
    </section>
  );
}

/** Each money problem as one bar: solid is money already back, outlined is what is left to win. */
function Problems({ v, real, cv }) {
  const tests = useTests(real);
  if (tests.unknown) return <ListState name="windows" what="your results" lines={4} />;
  if (!v.problems.length) return <Say>Coversight checks your numbers for new problems and lists them here.</Say>;
  const max = Math.max(...v.problems.map((p) => p.back + p.left), 1);
  return (
    <>
      <div className={s.keys}><span className={s.key}><i className={s.key_back} aria-hidden="true" />Proven, back each month</span><span className={s.key}><i className={s.key_left} aria-hidden="true" />Could come back each month, not proven</span></div>
      <ol className={s.problems}>
        {v.problems.map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => cv.go(p.to)}>
              <span className={s.probName}>{p.name}</span>
              <span className={`${s.stage} ${s[`stage_${p.stage}`]}`}>{STAGE[p.stage]}</span>
              <b>{p.back > 0 ? <>{usd(monthOf(p.back))}<span className="sr-only"> a month proven{p.left > 0 ? `, about ${usd(about(monthOf(p.left)))} more possible` : ''}</span></> : p.left > 0 ? <>{usd(about(monthOf(p.left)))}<span className="sr-only"> a month possible, not proven</span></> : null}</b>
              <span className={s.probBar} aria-hidden="true">
                {p.back > 0 && <i className={s.back} style={{ width: `${(p.back / max) * 100}%` }} />}
                {p.left > 0 && <i className={s.left} style={{ width: `${(p.left / max) * 100}%` }} />}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </>
  );
}

function Saved({ v, real, wide }) {
  const tests = useTests(real);
  const { toDate, week, series, tests: running } = v.saved;
  if (tests.unknown) return <ListState name="windows" what="your proven savings" lines={3} />;
  return (
    <>
      {real && tests.failed && <Failed what="the latest results" error={tests.error} kept="These are from the last good load." onRetry={tests.retry} />}
      {toDate > 0 ? (
        <>
          <Fig claim="book" tone={s.up} say={v.saved.payback?.times > 1 ? `so far, proven by tests. Paid for itself ${v.saved.payback.times.toFixed(1)} times in ${v.saved.payback.month}.` : week > 0 ? 'so far, proven by tests' : 'so far, proven by tests. Nothing new is counting this week.'}>{usd(toDate)}</Fig>
          <SavedArea series={series} tall={wide} />
        </>
      ) : <Fig say={`${running ? `${running === 1 ? 'One change is' : `${running} changes are`} being tested now. ` : ''}Savings count once a change passes its test.`}>Nothing yet</Fig>}
      {real && tests.at && <AsOf at={tests.at} label="Tests as of" />}
    </>
  );
}

function Possible({ v }) {
  const pot = v.potential;
  if (!pot) return <Say>No fixes are waiting right now.</Say>;
  const max = v.biggest[0]?.value || 1;
  return (
    <>
      <Fig claim={pot.claim} tone={s.up} say="a week if every fix works. Not proven yet.">{usd(pot.value)}</Fig>
      <ol className={s.top} aria-label="Biggest fixes">
        {v.biggest.map((b) => (
          <li key={b.id}><span className={s.topName}>{b.title}</span><b>{usd(b.value)} <ClaimDot k={b.claim} /></b><span className={s.barTrack} aria-hidden="true"><i className={s.bar_could} style={{ width: `${(b.value / max) * 100}%` }} /></span></li>
        ))}
      </ol>
    </>
  );
}

/** Every lever as a door to its own page, under the one word for how it is doing. */
function InCheck({ v, wide, cv }) {
  const { levers, count } = v.levers;
  return (
    <div className={s.check}>
      {wide && <HealthRing levers={levers} good={count.good} />}
      <div className={s.lights}>
        {STATUS_ORDER.filter((k) => levers.some((l) => l.status === k)).map((k) => (
          <div key={k} className={s.lightRow}>
            <span className={s.lightName}><i style={{ background: TONE[k] }} aria-hidden="true" />{STATUS[k].label}</span>
            <span className={s.pills}>{levers.filter((l) => l.status === k).map((l) => <button key={l.id} type="button" className={s.pill} onClick={() => cv.go(l.go)}>{l.name}</button>)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function Ahead({ server, wide }) {
  const { cc, pending, failed, retry } = useCovercastState(CV_D.room, CV_D.id, server);
  const w = weekAhead(cc, roomNow(CV_D.room).date);
  if (pending) return <div className="cv-skel cv-skel-block" role="status"><span className="sr-only">Working out the week ahead…</span></div>;
  if (failed) return <Failed what="the forecast" onRetry={retry} />;
  if (!w) return <Say>This fills in once there are enough days of sales to forecast from.</Say>;
  const diff = w.usual ? w.total - w.usual : null;
  const busiest = new Date(`${w.busiest.iso}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  return (
    <>
      <Fig claim="mod" say={<>{diff != null && (Math.abs(diff) < w.usual * 0.01 ? 'About a usual week. ' : `${usd(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than usual. `)}{busiest} looks busiest.</>}>{usd(w.total)}</Fig>
      <WeekBars w={w} wide={wide} />
    </>
  );
}

const TESTS_SHOWN = 3;
function Tests({ v, real }) {
  const tests = useTests(real);
  if (tests.unknown) return <ListState name="windows" what="your tests" lines={4} />;
  if (!v.timeline.length) return <Say>No changes tested yet. Approve a fix and its test shows here.</Say>;
  const running = v.timeline.filter((r) => r.kind === 'testing').length;
  return (
    <>
      <Fig say={running === 1 ? 'change being tested now' : 'changes being tested now'}>{running}</Fig>
      <TestBars rows={v.timeline.slice(0, TESTS_SHOWN)} today={v.today} />
    </>
  );
}

function Sales({ v, wide }) {
  const x = v.vitals?.sales;
  if (!x) return <Say>Needs a full week of sales.</Say>;
  return (
    <>
      <Fig say={<><Change by={x.change} status={x.status} normal={v.profit.normal} />.</>}>{usd(x.now)}</Fig>
      <WeeksLine points={v.vitals.series} name="Sales" verb="in sales" tall={wide} usual={{ label: v.profit.normal === 'the week before' ? 'The week before' : 'Normal week', value: x.then }} />
    </>
  );
}

function Share({ v, k, need }) {
  const x = v.vitals?.[k];
  if (!x) return <Say>{need}</Say>;
  const same = Math.abs(x.change) < 0.0005;
  return (
    <>
      <Fig say={same ? <>of each $1 of sales. Same as {v.profit.normal}.</> : <>of each $1 of sales. <b className={toneOf(x.status)}>{x.change > 0 ? 'Higher' : 'Lower'}</b> than {v.profit.normal}.</>}>{(x.now * 100).toFixed(1)}¢</Fig>
      <ShareBars now={x.now} then={x.then} period={v.period} normal={v.profit.normal === 'the week before' ? 'Week before' : 'Normal week'} tone={x.status} />
    </>
  );
}

function Dollar({ v }) {
  const c = v.profit.cents;
  if (!c) return <Say>Needs a full week of sales, food cost and staff pay.</Say>;
  return (
    <>
      <Fig say="of each $1 kept, before rent and other bills">{c.kept}¢</Fig>
      <div className={s.split} role="img" aria-label={`Of each dollar of sales, ${c.food} cents went to food, ${c.staff} cents to staff pay and ${c.kept} cents was kept`}>
        {[['food', 'Food'], ['staff', 'Staff'], ['kept', 'Kept']].map(([k, l]) => c[k] > 0 && <span key={k} className={s[`split_${k}`]} style={{ flex: c[k] }}>{l} {c[k]}¢</span>)}
      </div>
    </>
  );
}

const BODY = {
  problems: Problems, profit: Profit, saved: Saved, check: InCheck, possible: Possible, ahead: Ahead, tests: Tests, sales: Sales,
  food: (p) => <Share {...p} k="food" need="Needs food cost for a full week." />,
  staff: (p) => <Share {...p} k="labour" need="Needs staff pay for a full week." />,
  dollar: Dollar,
};

/* ---------------------------------------------------------------- one widget's frame
 * Reading: the whole card opens its page, and its title is the same door for a keyboard. Customizing: the picture
 * rests and the frame carries the controls, each of which also works without dragging. */
function Widget({ item, first, last, editing, change, drag, setDrag, ...body }) {
  const { cv } = body;
  const w = HOME_WIDGETS[item.id];
  const wide = item.size === 'wide';
  const Body = BODY[item.id];
  const over = drag?.over === item.id && drag.id !== item.id;
  if (!editing) {
    return (
      <section className={`cv-card ${s.card} ${wide ? s.wide : ''}`} aria-label={w.title} data-widget={item.id}
        onClick={(e) => { if (!e.target.closest('button, a')) cv.go(w.to); }}>
        <button type="button" className={s.title} onClick={() => cv.go(w.to)}><span>{w.title}</span><span className={s.to}><span className="sr-only">Open </span>{CV_PAGES[w.to].title}<Icon name="ChevronRight" size={16} /></span></button>
        <Body {...body} wide={wide} />
      </section>
    );
  }
  return (
    <section className={`cv-card ${s.card} ${s.editing} ${wide ? s.wide : ''} ${over ? s.over : ''} ${drag?.id === item.id ? s.held : ''}`} aria-label={w.title} data-widget={item.id} draggable
      onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', item.id); setDrag({ id: item.id, over: null }); }}
      onDragOver={(e) => { if (!drag) return; e.preventDefault(); if (drag.over !== item.id) setDrag({ ...drag, over: item.id }); }}
      onDrop={(e) => { e.preventDefault(); if (drag) change((l) => placeWidget(l, drag.id, item.id), `${HOME_WIDGETS[drag.id].title} moved`); setDrag(null); }}
      onDragEnd={() => setDrag(null)}>
      <div className={s.tools}>
        <span className={s.toolName}>{w.title}</span>
        <button type="button" data-tool="earlier" disabled={first} aria-label={`Move ${w.title} earlier`} onClick={() => change((l) => moveWidget(l, item.id, -1), `${w.title} moved earlier`)}><Icon name="ChevronLeft" size={18} /></button>
        <button type="button" data-tool="later" disabled={last} aria-label={`Move ${w.title} later`} onClick={() => change((l) => moveWidget(l, item.id, 1), `${w.title} moved later`)}><Icon name="ChevronRight" size={18} /></button>
        <button type="button" data-tool="size" className={s.toolSize} aria-label={`Make ${w.title} ${wide ? 'smaller' : 'wider'}`} onClick={() => change((l) => resizeWidget(l, item.id), `${w.title} is ${wide ? 'small' : 'wide'}`)}>{wide ? 'Smaller' : 'Wider'}</button>
        <button type="button" data-tool="hide" aria-label={`Hide ${w.title}`} onClick={() => change((l) => hideWidget(l, item.id), `${w.title} hidden`)}><Icon name="X" size={18} /></button>
      </div>
      <div className={s.rest} inert><Body {...body} wide={wide} /></div>
    </section>
  );
}

function CvHome() {
  const cv = useCv();
  const eng = useEngine();
  const role = useRole();
  const real = eng.mode === 'server' && !!eng.org && !eng.org.sample;
  const row = CV_GROUP.rows.find((r) => r.id === CV_D.id);
  const v = React.useMemo(
    () => homeView(row, { windows: real ? eng.windows || [] : null, matchedWeeks: CV_DS.matchedWeeks || [], now: real ? Date.now() : Date.parse(`${CV_NOW.iso}T12:00:00Z`) }),
    [row, real, eng.windows],
  );
  const [saved, setSaved] = useSaved('home.layout', null, { person: true });
  const layout = cleanLayout(saved);
  const [fixing, setFixing] = React.useState(null);
  const [editing, setEditing] = React.useState(false);
  const [drag, setDrag] = React.useState(null);
  const [said, setSaid] = React.useState('');
  const change = (f, say) => { setSaved((cur) => f(cleanLayout(cur)), 'Home layout', { quiet: true }); setSaid(say); };

  const over = [CV_ROOM.name, v.period && `Week of ${v.period}`, real && v.through && `data through ${v.through}`].filter(Boolean).join(' · ');
  if (v.waiting) {
    return (
      <div className={`cv-page ${s.page}`}>
        <PageHead over={CV_ROOM.name} q={v.headline} />
        <Empty title="Your profit, savings and every lever will show here" action={{ label: 'Add your sales', onClick: () => cv.go('inputs') }}>Nothing on this page is filled in from a sample. One week of your own sales starts it.</Empty>
      </div>
    );
  }
  const pages = LINK_PAGES.filter((p) => canOpen(role, p.id));
  const links = pages.filter((p) => layout.links.includes(p.id));
  const hidden = hiddenWidgets(layout);
  const body = { v, real, cv, server: eng.mode === 'server' };
  return (
    <div className={`cv-page ${s.page}`} style={COLORS}>
      <PageHead over={over} q={v.headline} sub={v.sub} right={<Button variant={editing ? 'primary' : 'secondary'} size="sm" aria-pressed={editing} onClick={() => { setEditing(!editing); setFixing(null); setDrag(null); setSaid(''); }}>{editing ? 'Done' : 'Customize'}</Button>} />
      {v.old && <p className="cv-held" role="note"><b>These numbers stop at {v.through}</b> ({v.age} days ago). Bring your data up to date on Data to see last week.</p>}

      {editing ? (
        <section className={s.tray} aria-label="Customize Home">
          <div className={s.trayRow}>
            <h3>Add a widget</h3>
            <div className={s.adds}>{hidden.length ? hidden.map((id) => (
              <button key={id} type="button" className={s.add} onClick={() => change((l) => addWidget(l, id), `${HOME_WIDGETS[id].title} added at the end`)}><b>{HOME_WIDGETS[id].title}</b><span>{HOME_WIDGETS[id].about}</span></button>
            )) : <span className={s.say}>Every widget is on your page.</span>}</div>
          </div>
          <div className={s.trayRow}>
            <h3>Quick links <span>{links.length} of {MAX_LINKS}</span></h3>
            <div className={s.pills}>{pages.map((p) => {
              const on = layout.links.includes(p.id);
              return <button key={p.id} type="button" className={`${s.pill} ${on ? s.pillOn : ''}`} aria-pressed={on} disabled={!on && layout.links.length >= MAX_LINKS} onClick={() => change((l) => toggleLink(l, p.id), `${p.title} link ${on ? 'removed' : 'added'}`)}>{on && <Icon name="Check" size={14} />}{p.title}</button>;
            })}</div>
          </div>
          <div className={s.trayRow}>
            <h3>Or just say it</h3>
            <div className={s.pills}>{EXAMPLES.home.map((x) => <button key={x} type="button" className={s.pill} onClick={() => cv.ask(x)}>“{x}”</button>)}<Button variant="secondary" size="sm" onClick={() => cv.ask()}>Tell Sous what you want</Button></div>
          </div>
          <div className={s.trayFoot}><span className={s.say}>Drag a widget to move it, or use its arrows. Saved as you go, for you only.</span><Button variant="ghost" size="sm" onClick={() => change(() => cleanLayout(null), 'Back to the starting layout')}>Start over</Button></div>
        </section>
      ) : (
        <>
          {!(v.old && v.profit.kept == null) && <Outcome {...body} />}
          <StartHere view={v.levers} go={cv.go} onFix={setFixing} brief />
          {fixing && <FixPanel f={fixing} onClose={() => setFixing(null)} />}
          {links.length > 0 && <nav className={s.links} aria-label="Quick links">{links.map((p) => <button key={p.id} type="button" className={s.link} onClick={() => cv.go(p.id)}>{p.title}</button>)}</nav>}
        </>
      )}
      <span className="sr-only" role="status">{said}</span>

      {layout.items.length > 0 ? (
        <div className={s.grid}>
          {layout.items.map((item, i) => <Widget key={item.id} item={item} first={i === 0} last={i === layout.items.length - 1} editing={editing} change={change} drag={drag} setDrag={setDrag} {...body} />)}
        </div>
      ) : !editing && <Empty title="No widgets on your page" action={{ label: 'Choose widgets', onClick: () => setEditing(true) }}>Pick what you want to see first each day.</Empty>}
    </div>
  );
}

export { CvHome };
