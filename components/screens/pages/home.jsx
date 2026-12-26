'use client';

import * as React from 'react';

import { COLORS, MoneyFlow, SavedArea, ShareBars, TestBars, WeekBars, WeeksLine } from './home-charts';
import { roomNow } from '../../../lib/data/room-clock';
import { canOpen, CV_PAGES } from '../../../lib/pages';
import { firstThings, homeView, weekAhead } from '../../../lib/data/page/home';
import { EXAMPLES } from '../../../lib/ai/commands';
import { about, billPayback, monthOf, STAGE, yearOf } from '../../../lib/data/page/home-outcome';
import {
  addWidget, cleanLayout, hiddenWidgets, hideWidget, HOME_WIDGETS, LINK_PAGES, MAX_LINKS, moveWidget, placeWidget, resizeWidget, toggleLink,
} from '../../../lib/data/page/home-layout';
import { GROUPS, STATUS, STATUS_ORDER } from '../../../lib/data/page/summary';
import { DEFAULT_TZ } from '../../../lib/data/page/today';
import { liveTestClash } from '../../../lib/data/clash';
import { callView, sampleDecisionWhen } from '../../../lib/data/page/service-call';
import { isCutFor } from '../../../lib/data/page/service';
import { behindFeeds, briefing, clockMinutes, tonight } from '../../../lib/data/page/today-brief';
import { useClock } from '../../clock';
import { useEngine, useSaved } from '../../engine';
import { Button, Icon } from '../../kit';
import { NavArt } from '../../nav-art';
import { CV_D, CV_DS, CV_GROUP, CV_NOW, CV_ROOM, Money, PageHead, cvMoney, useCv } from '../core';
import { useCovercastState } from '../covercast';
import { ClaimDot, FixPanel, monthText } from '../lever-parts';
import { useLive } from '../tonight-live';
import { AsOf, Empty, Failed, fetchJson, ListState, useList, useLoad, useRole } from '../states';
import { can } from '../../../lib/auth/roles';
import { useTodayQueue } from './today.badge';
import s from './home.module.css';

/* ================================================================ Home
 * Where a manager starts, before Today or any other page: the whole restaurant as one picture, read in seconds (Ramidu, 2026-12-25: "painting the
 * picture very clearly and quickly"). Top to bottom:
 *   - how it is going, in a sentence;
 *   - what Coversight is worth: everything there is to save in a month beside what is already coming back, to scale;
 *     next to it, the three things that matter most right now, each naming what to do, anything with a clock first;
 *   - last week's money as it flowed: what came in, what food and staff took, what was kept before rent;
 *   - every part of the restaurant by area, coloured by how it is doing and why, and the week ahead. These are
 *     widgets, each a door to the page it reads, and more can be added.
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

/* ---------------------------------------------------------------- what Coversight is worth
 * Leads with everything there is to save in a month (Ramidu, 2026-12-25: "show the scale"), then draws it: what is
 * available beside what is already coming back, two bars on one scale, never added up. Before anything is proven the
 * bars are the biggest problems that make up the total. Under them, whether it paid for itself and the biggest fix.
 * Every amount is this week's own total said over a month and a year (lib/data/page/home-outcome.js). */
function Worth({ v, real, cv }) {
  const tests = useTests(real);
  const { week, toDate, tests: running } = v.saved;
  // A real group's payback is its own finalized bill, for the people who may see billing; the sample has its September.
  const role = useRole();
  const org = useEngine().org?.id;
  const bill = useLoad(real && can(role, 'books.view') ? () => fetchJson('/api/billing') : null, [org, real, role]);
  const payback = real ? billPayback(bill.data?.invoices, CV_GROUP.rows.length) : v.saved.payback;
  const pot = v.potential;
  const back = tests.unknown ? null : Math.max(0, week);
  const paid = payback?.times > 1 ? payback : null;
  const biggest = v.biggest[0];
  const month = pot && about(monthOf(pot.value));
  const byProblem = pot && back === 0;
  const rows = byProblem ? v.problems.filter((p) => p.left > 0).sort((a, b) => b.left - a.left).slice(0, 3).map((p) => [p.id, 'could', p.name, about(monthOf(p.left)), pot.claim])
    : [pot && ['could', 'could', 'Available', month, pot.claim], back > 0 && ['back', 'back', 'Saving now', monthOf(back), 'book']].filter(Boolean);
  const top = Math.max(...rows.map((r) => r[3]), 1);
  const soFar = toDate > 0 && <>{usd(toDate)} back so far <ClaimDot k="book" /></>;
  return (
    <section className={`cv-card ${s.worth}`} aria-label="What Coversight is worth to you">
      <div className={s.worthTop}>
        <h3 className={s.worthLead}>{pot ? <>You could save about <b>{usd(month)} a month</b> <ClaimDot k={pot.claim} /></> : v.outcome ?? 'What Coversight is worth to you'}</h3>
        {pot && <p className={s.say}>About {usd(about(yearOf(pot.value)))} a year if every fix works. Not proven yet.</p>}
      </div>
      {rows.length > 0 && (
        <ul className={`${s.paid} ${byProblem ? s.found : ''}`} aria-label={byProblem ? 'Where the money is, a month' : 'Available and saving now, a month'}>
          {rows.map(([key, tone, name, n, claim]) => (
            <li key={key}><span>{name}</span><span className={s.paidBar} aria-hidden="true"><i className={s[`paid_${tone}`]} style={{ width: `${Math.max(1, (n / top) * 100)}%` }} /></span><span className={s.paidFig}><b>{usd(n)}</b><span className={s.per}>a month</span> <ClaimDot k={claim} /></span></li>
          ))}
        </ul>
      )}
      <div className={s.worthDoors}>
        <button type="button" onClick={() => cv.go('proof')}>
          {paid && back != null ? <><span className={s.worthName}>Coversight paid for itself</span><span className={s.worthFig}><b>{paid.times.toFixed(1)} times</b> in {paid.month}</span><span className={s.say}>{usd(paid.fee)} bill <ClaimDot k="calc" />, <span className={s.keep}>{usd(paid.fee * paid.times)} back <ClaimDot k="book" /></span>{paid.rooms > 1 && `, across your ${paid.rooms} restaurants`}</span></> : (
            <>
              <span className={s.worthName}>Proven savings</span>
              {back == null ? <span className={s.say}>{tests.failed ? 'Your proven savings couldn’t load. Open Proof to try again.' : 'Loading your proven savings…'}</span>
                : back > 0 ? <><span className={s.worthFig}><b>{usd(yearOf(back))}</b> a year <ClaimDot k="book" /></span><span className={s.say}>If it holds. {soFar}</span></>
                  : <><span className={s.worthFig}><b className={s.none}>Nothing yet</b></span><span className={s.say}>{soFar || (running ? `${running === 1 ? 'One fix is' : `${running} fixes are`} being tested` : 'Counts once a test proves it')}</span></>}
            </>
          )}
        </button>
        <button type="button" onClick={() => cv.go('plan')}>
          <span className={s.worthName}>{biggest ? 'Biggest fix' : 'Fixes waiting'}</span>
          {biggest ? <><span className={s.worthFig}><b className={s.maybe}>{monthText(biggest).replace(' a month', '')}</b> a month <ClaimDot k={biggest.claim} /></span><span className={s.say}>{biggest.title}</span></>
            : <><span className={s.worthFig}><b className={s.none}>Nothing waiting</b></span><span className={s.say}>New fixes show here</span></>}
        </button>
      </div>
    </section>
  );
}

/** Tonight in Today's own words with Service's own staffing call, from the same live read, or null when nothing is live. Held until the forecast it is read against is in. */
function useTonight(server) {
  const own = !!CV_D.room.fromToast;
  const { tasks } = useEngine();
  const [night] = useSaved('service.night', null);
  const clock = useClock({ own, tz: CV_D.room.tz || DEFAULT_TZ });
  const live = useLive(own);
  const cast = useCovercastState(CV_D.room, CV_D.id, server, !own);
  const now = { label: clock.label, time: clock.time, iso: clock.iso };
  const data = own ? live.data : cast.cc ? { covercast: cast.cc } : null;
  const sv = !own && cast.pending ? null : tonight(CV_D, now, data);
  if (!sv) return null;
  const decision = own ? (live.data?.inService ? live.data.decision ?? null : null) : sampleDecisionWhen(CV_D.room, cast, now);
  const say = callView(decision);
  const at = decision?.call?.at, mins = clockMinutes(now.time);
  const over = say?.state === 'fresh' && !!decision.call.over;
  // Answered on Service or Today already, or put off until later: it is no longer the thing to do.
  const until = night?.date === now.iso && night.answer === 'later' && night.until ? clockMinutes(night.until) : null;
  const answered = (night?.date === now.iso && (night.answer === 'yes' || night.answer === 'no' || until > mins)) || (tasks || []).some((t) => t.roomId === CV_D.id && t.status !== 'cancelled' && isCutFor(t.approvalId, now.iso));
  // Only a call for now, for an hour still ahead, is something to do. What Service asks to be checked first is said here too, so it never reads as an order.
  const call = say?.state === 'fresh' && at != null && mins != null && at > mins && !answered ? {
    mode: decision.call.mode, minsLeft: at - mins,
    check: behindFeeds(CV_D).some((f) => f.labor) ? 'Check who’s on the floor first' : liveTestClash({ lever: 'Labour', day: now.label.slice(0, 3), meal: decision.meal }, CV_D.proofs) ? 'A test is running tonight, so look before you decide' : null,
  } : null;
  return { headline: briefing(CV_D, { cards: [], view: {}, now, live: data, over }).headline, pace: sv.pace, title: say?.title ?? null, over, call };
}

const paceSay = (n) => (n ? `${Math.abs(n)}% ${n > 0 ? 'above' : 'below'} the usual pace` : 'At the usual pace');
const minutes = (n) => `${n} minute${n === 1 ? '' : 's'}`;
/** What to know before moving on: at most three, each the exact thing to do, the problem fixed right here. */
function First({ v, cv, server, onFix }) {
  const { ready } = useTodayQueue();
  const things = firstThings({ levers: v.levers, tonight: useTonight(server), ready, biggest: v.biggest[0] });
  return (
    <section className={`cv-card ${s.first}`} aria-label="Most important right now">
      <h3 className={s.head}>Most important right now</h3>
      {things.length ? (
        <ol className={s.things}>
          {things.map((t, i) => (
            <li key={t.id} className={t.id === 'fix' ? s.thingBad : ''}>
              <span className={s.thingTitle}>{t.title}</span>
              <div className={s.thingDo}>
                <span className={s.say}>
                  {t.worth && <>Could add <span className={s.whole}><b>{monthText(t.worth)}</b> <ClaimDot k={t.worth.claim} /></span></>}
                  {t.id === 'cut' && <>{minutes(t.mins)} left to decide. {t.check ?? 'You have more than you need'}</>}
                  {t.id === 'tonight' && t.pace != null && paceSay(t.pace)}
                  {t.id === 'today' && [t.effort && `Takes ${minutes(t.effort)}`, t.more > 0 && `${t.more} more after this`].filter(Boolean).join('. ')}
                </span>
                <Button variant={i === 0 ? 'primary' : 'secondary'} size="sm" onClick={() => (t.fix ? onFix(t.fix) : cv.go(t.to, t.card ? { card: t.card } : undefined))}>{t.act}</Button>
              </div>
            </li>
          ))}
        </ol>
      ) : <Say>Nothing needs you right now.</Say>}
    </section>
  );
}

/** Last week's money as one picture: what came in, and what it became. */
function MoneyPicture({ v, cv }) {
  const f = v.flow;
  return (
    <section className={`cv-card ${s.card} ${s.wide} ${s.money}`} aria-label="Where the money went" onClick={(e) => { if (!e.target.closest('button, a')) cv.go('week'); }}>
      <button type="button" className={s.title} onClick={() => cv.go('week')}><span>Where {v.old ? 'that' : 'last'} week’s money went</span><span className={s.to}><span className="sr-only">Open </span>{CV_PAGES.week.title}<Icon name="ChevronRight" size={16} /></span></button>
      {f ? <MoneyFlow flow={f} normal={v.profit.normal} claim={v.profit.claim && <ClaimDot k={v.profit.claim} />} /> : <Say>{v.profit.missing ?? 'Needs a full week of sales.'}</Say>}
      {f?.parts.some((p) => p.id === 'missing') && <div className={s.needs}><Say>{v.profit.missing ?? 'Food cost or staff pay isn’t in yet.'}</Say><Button variant="secondary" size="sm" onClick={() => cv.go('inputs')}>Add it</Button></div>}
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

/** An area in a few words, for a phone, where its parts stay folded until it is tapped: "1 to fix, 2 to watch". */
const areaSay = (rows) => {
  const n = (k) => rows.filter((l) => l.status === k).length;
  const rest = rows.length - n('bad') - n('watch') - n('good');
  return [n('bad') && `${n('bad')} to fix`, n('watch') && `${n('watch')} to watch`, rest && `${rest} need${rest === 1 ? 's' : ''} data`].filter(Boolean).join(', ') || 'All good';
};
const AREA_ART = { guests: 'guests', shift: 'team', costs: 'food' };
/** The whole restaurant by area, in the menu's own pictures: every part a door to its page, in the colour and the word for how it is doing, with the reason when it isn't good. */
function InCheck({ v, cv }) {
  const { levers } = v.levers;
  const [open, setOpen] = React.useState(null);
  return (
    <div className={s.zones}>
      {GROUPS.map((g) => ({ g, rows: levers.filter((l) => l.group === g.id).sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status)) })).filter((x) => x.rows.length).map(({ g, rows }) => (
        <div key={g.id} className={`${s.zone} ${open === g.id ? s.zoneOpen : ''}`} role="group" aria-label={g.name}>
          <span className={s.zoneName}><NavArt name={AREA_ART[g.id]} size={28} />{g.name}</span>
          <button type="button" className={`${s.zoneFold} ${s[`part_${rows.find((l) => l.status !== 'good')?.status ?? 'good'}`] || ''}`} aria-expanded={open === g.id} onClick={() => setOpen(open === g.id ? null : g.id)}><NavArt name={AREA_ART[g.id]} size={28} /><span>{g.name}</span><b>{areaSay(rows)}</b><Icon name={open === g.id ? 'ChevronUp' : 'ChevronDown'} size={16} /></button>
          {rows.map((l) => (
            <button key={l.id} type="button" className={`${s.part} ${s[`part_${l.status}`] || ''}`} onClick={() => cv.go(l.go)}><span>{l.name}</span><b>{STATUS[l.status].label}</b>{l.status !== 'good' && l.bad && <span className={s.partWhy}>{l.bad.text}</span>}</button>
          ))}
        </div>
      ))}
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

const BODY = {
  problems: Problems, profit: Profit, saved: Saved, check: InCheck, possible: Possible, ahead: Ahead, tests: Tests, sales: Sales,
  food: (p) => <Share {...p} k="food" need="Needs food cost for a full week." />,
  staff: (p) => <Share {...p} k="labour" need="Needs staff pay for a full week." />,
};

/* ---------------------------------------------------------------- one widget's frame
 * Reading: the whole card opens its page, and its title is the same door for a keyboard. Customizing: the picture
 * rests and the frame carries the controls, each of which also works without dragging. */
function Widget({ item, first, last, fill, editing, change, drag, setDrag, ...body }) {
  const { cv } = body;
  const w = HOME_WIDGETS[item.id];
  const wide = item.size === 'wide';
  const Body = BODY[item.id];
  const over = drag?.over === item.id && drag.id !== item.id;
  if (!editing) {
    return (
      <section className={`cv-card ${s.card} ${wide ? s.wide : ''} ${fill ? s.fill : ''}`} aria-label={w.title} data-widget={item.id}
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

  const behind = behindFeeds(CV_D).map((f) => f.name);
  const over = [CV_ROOM.name, v.period && `Week of ${v.period}`, real && v.through && `data through ${v.through}`, behind.length > 0 && `${behind.join(' and ')} ${behind.length === 1 ? 'is' : 'are'} behind`].filter(Boolean).join(' · ');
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
  const known = !(v.old && v.profit.kept == null);
  // Beside the money picture, the last wide widget takes a whole row when the row would be left a third empty.
  const span = layout.items.reduce((t, x) => t + (x.size === 'wide' ? 2 : 1), known ? 2 : 0);
  const fills = !editing && span % 3 === 2 ? layout.items.findLast((x) => x.size === 'wide') : null;
  return (
    <div className={`cv-page ${s.page}`} style={COLORS}>
      <PageHead over={over} q={v.headline.split(/(?<=\.) /).map((x, i) => <span key={x} className={s.sentence}>{i ? ' ' : ''}{x}{!i && v.profit.change != null && Math.abs(v.profit.change) >= 1 && v.profit.claim && <> <ClaimDot k={v.profit.claim} /></>}</span>)} right={<Button variant={editing ? 'primary' : 'secondary'} size="sm" aria-pressed={editing} onClick={() => { setEditing(!editing); setFixing(null); setDrag(null); setSaid(''); }}>{editing ? 'Done' : 'Customize'}</Button>} />
      {v.old && <div className={`cv-held ${s.needs}`} role="note"><span><b>These numbers stop at {v.through}</b> ({v.age} days ago). Add newer days to see last week.</span><Button variant="secondary" size="sm" onClick={() => cv.go('inputs')}>Update your data</Button></div>}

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
          <div className={s.hero}>{known && <Worth {...body} />}<First {...body} onFix={setFixing} /></div>
          {fixing && <FixPanel f={fixing} onClose={() => setFixing(null)} />}
          {links.length > 0 && <nav className={s.links} aria-label="Quick links">{links.map((p) => <button key={p.id} type="button" className={s.link} onClick={() => cv.go(p.id)}>{p.title}</button>)}</nav>}
        </>
      )}
      <span className="sr-only" role="status">{said}</span>

      {layout.items.length > 0 || (known && !editing) ? (
        <div className={s.grid}>
          {known && !editing && <MoneyPicture {...body} />}
          {layout.items.map((item, i) => <Widget key={item.id} item={item} first={i === 0} last={i === layout.items.length - 1} editing={editing} fill={item === fills} change={change} drag={drag} setDrag={setDrag} {...body} />)}
        </div>
      ) : !editing && <Empty title="No widgets on your page" action={{ label: 'Choose widgets', onClick: () => setEditing(true) }}>Pick what you want to see first each day.</Empty>}
    </div>
  );
}

export { CvHome };
