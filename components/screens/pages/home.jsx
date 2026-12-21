'use client';

import * as React from 'react';

import { COLORS, SavedArea, KeptLine, TestBars, WeekBars } from './home-charts';
import { roomNow } from '../../../lib/data/room-clock';
import { homeView, TIMELINE_MAX, weekAhead } from '../../../lib/data/page/home';
import { GROUPS, STATUS, STATUS_ORDER } from '../../../lib/data/page/summary';
import { useEngine } from '../../engine';
import { Icon } from '../../kit';
import { CV_D, CV_DS, CV_GROUP, CV_NOW, CV_ROOM, Claim, Money, PageHead, cvMoney, useCv } from '../core';
import { useCovercastState } from '../covercast';
import { FixPanel, HealthRing, StartHere, TONE } from '../lever-parts';
import { AsOf, Empty, Failed, ListState, useList } from '../states';
import s from './home.module.css';

/* ================================================================ Home
 * Where an owner starts: the whole restaurant on one page, above every other.
 *   1. Profit: what was kept after food and staff pay, against a normal week.
 *   2. What Coversight saved: proven dollars over time, and what is still possible, kept apart.
 *   3. Everything in check: every lever's light, and the one thing to do first, fixed here.
 *   4. The week ahead (Covercast) and every change being tested, on one line of time.
 * Each card shows one big number and a picture, and opens the page it comes from. Every figure is read by
 * lib/data/page/home.js from the page that owns it; nothing is worked out here. */

const usd = (n) => cvMoney(Math.round(n));

function Card({ title, sub, to, label, jump, children, className = '' }) {
  const cv = useCv();
  return (
    <section className={`cv-card ${s.card} ${className}`} aria-label={title} data-jump={jump}>
      <div className={s.cardHead}>
        <div className={s.cardTitle}><h3>{title}</h3>{sub && <span>{sub}</span>}</div>
        <button type="button" className={s.go} onClick={() => cv.go(to)}>{label}<Icon name="ChevronRight" size={14} /></button>
      </div>
      {children}
    </section>
  );
}

/* ---------------------------------------------------------------- 1. profit */
function Profit({ v }) {
  const p = v.profit;
  const tone = p.status === 'good' ? s.up : p.status === 'bad' ? s.down : s.flat;
  return (
    <Card title="Profit" sub="After food and staff pay, before rent and other bills" to="week" label="Last week" jump="Profit">
      {p.kept == null ? (
        <>
          <span className={s.big}>—</span>
          <p className={s.say}>{p.missing ?? 'Needs a full week of sales, food cost and staff pay.'}</p>
        </>
      ) : (
        <>
          <div className={s.fig}>
            <Money id="earned-week"><span className={s.big}>{usd(p.kept)}</span></Money>
            {p.claim && <Claim k={p.claim} />}
            {p.change != null && <span className={`${s.delta} ${tone}`}>{Math.abs(p.change) < 1 ? 'Same as' : `${usd(Math.abs(p.change))} ${p.change > 0 ? 'more than' : 'less than'}`} {p.normal}</span>}
          </div>
          <KeptLine p={p} />
        </>
      )}
      {p.cents && (
        <div className={s.dollar}>
          <span className={s.dollarSay}>Where each $1 of sales went</span>
          <div className={s.split} role="img" aria-label={`Of each dollar of sales, ${p.cents.food} cents went to food, ${p.cents.staff} cents to staff pay and ${p.cents.kept} cents was kept`}>
            {[['food', 'Food'], ['staff', 'Staff'], ['kept', 'Kept']].map(([k, l]) => p.cents[k] > 0 && <span key={k} className={s[`split_${k}`]} style={{ flex: p.cents[k] }}>{l} {p.cents[k]}¢</span>)}
          </div>
        </div>
      )}
    </Card>
  );
}

/* ---------------------------------------------------------------- 2. what Coversight saved */
function Saved({ v, real }) {
  const tests = useList('windows');
  const { toDate, week, series, tests: running } = v.saved;
  const pot = v.potential;
  // A real group's savings come from its tests list: until it is in there is no figure, never a $0.
  const unknown = real && (tests.loading || (tests.failed && !tests.at));
  const max = Math.max(week, pot?.value ?? 0, 1);
  return (
    <Card title="Coversight saved you" sub="Proven by a test, counted at the low end" to="proof" label="Proof" jump="Saved">
      {unknown ? <ListState name="windows" what="your proven savings" lines={3} /> : (
        <>
          {real && tests.failed && <Failed what="the latest results" error={tests.error} kept="These are from the last good load." onRetry={tests.retry} />}
          {toDate > 0 ? (
            <>
              <div className={s.fig}><span className={`${s.big} ${s.up}`}>{usd(toDate)}</span><Claim k="book" /><span className={s.delta}>so far</span></div>
              <SavedArea series={series} />
            </>
          ) : (
            <div className={s.none}>
              <span className={s.big}>Nothing yet</span>
              <p className={s.say}>{running ? `${running === 1 ? 'One change is' : `${running} changes are`} being tested now. ` : ''}Savings count here only once a change passes its test.</p>
            </div>
          )}
          <div className={s.bars}>
            <Bar label="Saving now" value={week} max={max} claim={week > 0 ? 'book' : null} kind="now" />
            {pot && <Bar label="Still possible" value={pot.value} max={max} claim={pot.claim} kind="could" />}
          </div>
          {real && tests.at && <AsOf at={tests.at} label="Tests as of" />}
        </>
      )}
    </Card>
  );
}
function Bar({ label, value, max, claim, kind }) {
  return (
    <div className={s.bar}>
      <span className={s.barName}>{label}</span>
      <span className={s.barTrack} aria-hidden="true"><i className={s[`bar_${kind}`]} style={{ width: `${Math.max(value > 0 ? 1.5 : 0, (value / max) * 100)}%` }} /></span>
      <span className={s.barVal}><b>{usd(value)}</b> a week {claim && <Claim k={claim} />}</span>
    </div>
  );
}

/* ---------------------------------------------------------------- 3. everything in check */
function InCheck({ v, onFix }) {
  const cv = useCv();
  const { levers, count } = v.levers;
  const order = (l) => STATUS_ORDER.indexOf(l.status);
  return (
    <Card title="Everything in check" sub="Start with the first one, then tap any light to open it" to="summary" label="Lever Check" jump="In check">
      <StartHere view={v.levers} go={cv.go} onFix={onFix} />
      <div className={s.check}>
        <HealthRing levers={levers} good={count.good} />
        <div className={s.groups}>
          {GROUPS.map((g) => (
            <div key={g.id} className={s.group}>
              <span className={s.groupName}>{g.name}</span>
              {levers.filter((l) => l.group === g.id).sort((a, b) => order(a) - order(b)).map((l) => (
                <button key={l.id} type="button" className={`${s.lever} ${l.status === 'bad' ? s.leverBad : ''}`} onClick={() => cv.go(l.go)}>
                  <i style={{ background: TONE[l.status] }} aria-hidden="true" />
                  <span>{l.name}</span>
                  <em className={s[`st_${l.status}`]}>{STATUS[l.status].label}</em>
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}

/* ---------------------------------------------------------------- 4. the week ahead, and what is being tested */
function Ahead({ server }) {
  const { cc, pending, failed, retry } = useCovercastState(CV_D.room, CV_D.id, server);
  const w = weekAhead(cc, roomNow(CV_D.room).date);
  const diff = w?.total != null && w.usual ? w.total - w.usual : null;
  return (
    <Card title="The week ahead" sub="Sales Coversight expects, next 7 days" to="service" label="Service" jump="Week ahead">
      {pending ? <div className="cv-skel cv-skel-block" role="status"><span className="sr-only">Working out the week ahead…</span></div>
        : failed ? <Failed what="the forecast" onRetry={retry} />
          : !w ? <p className={s.say}>This fills in once there are enough days of sales to forecast from.</p> : (
            <>
              <div className={s.fig}><span className={s.big}>{usd(w.total)}</span><Claim k="mod" />{diff != null && <span className={s.delta}>{Math.abs(diff) < w.usual * 0.01 ? 'About a usual week' : `${usd(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than usual`}</span>}</div>
              <WeekBars w={w} />
            </>
          )}
    </Card>
  );
}

function Tests({ v, real }) {
  const tests = useList('windows');
  const unknown = real && (tests.loading || (tests.failed && !tests.at));
  const rows = v.timeline.slice(0, TIMELINE_MAX);
  const more = v.timeline.length - rows.length;
  return (
    <Card title="What’s been tried" sub="Every change is tested before it counts" to="windows" label="Tests running" jump="Tests">
      {unknown ? <ListState name="windows" what="your tests" lines={4} />
        : rows.length ? <><TestBars rows={rows} today={v.today} />{more > 0 && <span className={s.say}>{more} more on Proof</span>}</>
          : <p className={s.say}>No changes tested yet. Approve a fix above and its test starts the line.</p>}
    </Card>
  );
}

function CvHome() {
  const cv = useCv();
  const eng = useEngine();
  const real = eng.mode === 'server' && !!eng.org && !eng.org.sample;
  const row = CV_GROUP.rows.find((r) => r.id === CV_D.id);
  const v = React.useMemo(
    () => homeView(row, { windows: real ? eng.windows || [] : null, matchedWeeks: CV_DS.matchedWeeks || [], now: real ? Date.now() : Date.parse(`${CV_NOW.iso}T12:00:00Z`) }),
    [row, real, eng.windows],
  );
  const [fixing, setFixing] = React.useState(null);
  const over = [CV_ROOM.name, v.period && `Week of ${v.period}`, real && v.through && `data through ${v.through}`].filter(Boolean).join(' · ');
  if (v.waiting) {
    return (
      <div className={`cv-page ${s.page}`}>
        <PageHead over={CV_ROOM.name} q={v.headline} />
        <Empty title="Your profit, savings and every lever will show here" action={{ label: 'Add your sales', onClick: () => cv.go('inputs') }}>Nothing on this page is filled in from a sample. One week of your own sales starts it.</Empty>
      </div>
    );
  }
  return (
    <div className={`cv-page ${s.page}`} style={COLORS}>
      <PageHead over={over} q={v.headline} />
      {v.old && <p className="cv-held" role="note"><b>These numbers stop at {v.through}</b> ({v.age} days ago). Bring your data up to date on Data to see last week.</p>}
      <div className={s.two}><Profit v={v} /><Saved v={v} real={real} /></div>
      <InCheck v={v} onFix={setFixing} />
      {fixing && <FixPanel f={fixing} onClose={() => setFixing(null)} />}
      <div className={s.two}><Ahead server={eng.mode === 'server'} /><Tests v={v} real={real} /></div>
    </div>
  );
}

export { CvHome };
