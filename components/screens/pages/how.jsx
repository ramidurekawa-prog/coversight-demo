'use client';

import * as React from 'react';
import { Icon } from '../../kit';
import { useEngine, useSaved } from '../../engine';
import { Failed, ListState, SaveState, Waiting, fetchJson, useList, useLoad } from '../states';
import { Button } from '../../kit';
import { CV_CLAIM, CV_D, CV_GROUP, CV_NOW, CV_ROOM, Claim, PageHead } from '../core';
import { CONSULTANTS } from '../../../lib/ai/casebook';
import { backtestRecord, dayAheadRecord } from '../covercast';
import { LiveRecord } from '../issued';
import { ISSUED_SAMPLE } from '../../../lib/data/forecast/issued.js';
import { CV_PAGES } from '../../../lib/pages';
import { forgetNetwork, roomBook } from '../../mise';
import { networkSay } from '../../../lib/ai/network';
import { SHARE_TERMS } from '../../../lib/ai/record.js';
import { readinessSay } from '../../../lib/ai/training';
import { can } from '../../../lib/auth/roles.js';
import { SWITCHBACK_BILLABLE } from '../../../lib/data/switchback';
import s from './how.module.css';

/* ================================================================ How We Work
   A plain, careful summary of what Coversight does with a restaurant's data
   and what it never does: Mise, Covercast, Sous, the consultants and Proof.
   It explains outcomes and safeguards, not internals (no models, thresholds
   or formulas), and it never promises a result. The few figures it shows are
   computed from the room in view: each consultant's record (the casebook) and
   Covercast's accuracy on this restaurant's own past days (its backtest). */

/** The marks for Coversight's own systems. Drawn here, in the app's own colours. */
function Mark({ id }) {
  const common = { width: 40, height: 40, viewBox: '0 0 40 40', 'aria-hidden': true, className: s.mark };
  if (id === 'Mise') return (
    <svg {...common}><rect width="40" height="40" rx="10" className={s.markBg} />
      <path d="M20 13 L12 25 M20 13 L28 25 M12 25 L28 25" className={s.markLine} />
      <circle cx="20" cy="13" r="5" className={s.markAccent} /><circle cx="12" cy="26" r="4.5" className={s.markFg} /><circle cx="28" cy="26" r="4.5" className={s.markFg} />
    </svg>
  );
  if (id === 'Covercast') return (
    <svg {...common}><rect width="40" height="40" rx="10" className={s.markBg} />
      <path d="M7 27 C12 19 15 23 20 17 S28 15 33 10 L33 18 C28 22 25 23 20 25 S12 30 7 32 Z" className={s.markBand} />
      <path d="M7 29.5 C12 22 15 25 20 21 S28 18 33 14" className={s.markAccentLine} />
    </svg>
  );
  if (id === 'Sous') return (
    <svg {...common}><rect width="40" height="40" rx="10" className={s.markBg} />
      <path d="M20 8 L22.6 17.4 L32 20 L22.6 22.6 L20 32 L17.4 22.6 L8 20 L17.4 17.4 Z" className={s.markAccent} />
      <circle cx="30" cy="10" r="2.5" className={s.markFg} />
    </svg>
  );
  return null;
}

const FLOW = [
  { icon: 'Database', t: 'Your data comes in', d: 'From your POS, scheduling, invoices and what you add.' },
  { icon: 'Brain', t: 'Mise understands it', d: 'Whenever new data lands, and every night.' },
  { icon: 'Lightbulb', t: 'You get one clear move', d: 'What to do, why, and how.' },
  { icon: 'UserCheck', t: 'You decide', d: 'Nothing changes without a person.' },
  { icon: 'BadgeCheck', t: 'A test proves it', d: 'Only then does it count as saved.' },
];

const SYSTEMS = [
  { icon: 'Brain', mark: true, name: 'Mise', tag: 'The brain built in', does: 'Reads your data on its own, whenever it arrives and every night, and understands your business at every level: the industry rules you work under, your group, each location, its managers and its team. Every suggestion you see carries what it knows: how to do it, how similar changes went, and how the result will be checked.', never: 'Acts on its own.' },
  { icon: 'CalendarClock', mark: true, name: 'Covercast', tag: 'Forecasts', does: 'Forecasts covers and sales by day, service and hour, with a range for how far off it could be, so staffing and prep start from the same number.', never: 'Presents a forecast as a promise.' },
  { icon: 'Sparkles', mark: true, name: 'Sous', tag: 'Your teammate on every page', does: 'Answers your questions and puts one move at the top of each page, in plain words, from your own records.', never: 'Shows a figure that isn’t in your records.' },
  { icon: 'GraduationCap', name: 'Consultants', tag: 'One for each money lever', does: 'Each one learns from how its suggestions turned out, and earns more room to help as its record grows. You choose how much it may do.', never: 'Gives itself more authority.' },
  { icon: 'Scale', name: 'Proof', tag: 'Results you can book', does: 'A change counts as saved only after a test compares it with similar services that didn’t change, and it keeps being checked after that.', never: 'Calls an estimate a saving.' },
];

const PROMISES = [
  'A person approves every change. Nothing is sent, approved or changed without you.',
  'Every number says how sure it is, and you can see where it came from.',
  'Your consultants learn from your own locations. Nothing is pooled with other restaurants unless your owner says yes, and even then never your name, people, dishes, prices or dollars.',
  'When a feed is out of date, advice that depends on it waits, and we tell you.',
];

const CLAIMS = ['obs', 'calc', 'est', 'mod', 'cau', 'book'];

const SHARED = ['The kind of place, a size range and your state', 'Each tested change: its lever, the month, how it ended', 'Each result as a share of your sales', 'Your weekly rhythm as shares of your own average (busy days, busy hours)', 'Labor, comps and drinks as a share of your sales'];
const NEVER_SHARED = ['Your name, address or city', 'Your people, dishes or menu prices', 'Any dollar figure', 'Dish names, prices or check averages', 'Exact dates'];

/** Restaurants like yours: what sharing means, where the network stands, and the owner's yes or no. */
function Network({ sample }) {
  const eng = useEngine();
  const own = eng.mode === 'server' && !!eng.org && !eng.org.sample;
  // The group's sharing and the network's state (GET /api/network), read here with its own loading and failed
  // states: a read that fails says so with Try again, never waits for ever with the owner's choice locked.
  const read = useLoad(own ? () => fetchJson(`/api/network?room=${encodeURIComponent(CV_D.id)}`) : null, [own, CV_D.id]);
  const net = read.data ?? null;
  const [choice, setChoice] = useSaved('network.share', null, { group: true });
  // Before the network read arrives, the group's choice is unknown: never shown as "does not share".
  const known = !own || !!choice || !!net;
  // A yes to older wording no longer counts (the server reads it as not sharing), so it shows as off here too.
  const on = own ? (choice ? !!choice.on && choice.terms === SHARE_TERMS : !!net?.sharing) : false;
  // The one roles list: the same permission the server checks before it saves `network.share`.
  const owner = can(eng.viewer?.role, 'group.own');
  // A yes is saved with the wording shown here (SHARE_TERMS): if that wording changes, the owner is asked again.
  const choose = (yes) => { setChoice({ on: yes, at: new Date().toISOString(), ...(yes ? { terms: SHARE_TERMS } : {}) }, yes ? 'Shared what worked with restaurants like ours' : 'Stopped sharing with restaurants like ours'); forgetNetwork(); read.retry(); };
  return (
    <section className="cv-card" aria-labelledby="how-net" data-jump="Restaurants like yours">
      <h3 id="how-net" className={s.h3}>Restaurants like yours</h3>
      <p className={s.lead}>When owners say yes, every change their consultants test teaches the next restaurant like it. Each one that joins makes the advice better for all of them. It is off until your owner turns it on.</p>
      <div className={s.two}>
        <div><p className={s.p}><b>What is shared</b></p><ul className={s.promises}>{SHARED.map((x) => <li key={x}><Icon name="CircleCheck" size={16} /><span>{x}</span></li>)}</ul></div>
        <div><p className={s.p}><b>Never shared</b></p><ul className={s.promises}>{NEVER_SHARED.map((x) => <li key={x}><Icon name="ShieldCheck" size={16} /><span>{x}</span></li>)}</ul></div>
      </div>
      <p className={s.small}>{own ? (net ? networkSay(net.playbook) : '') : sample ? 'This is sample data, so it never joins.' : 'Sharing starts once you are signed in to your own group.'} Results from other restaurants say what happened there, not what will happen here, and never count as saved. Menu and delivery prices are never pooled. Coversight never tries to work out which restaurant a shared row came from, and never sells it.</p>
      {own && read.failed ? <Failed what={known ? 'how many restaurants share' : 'whether your group shares'} error={read.error} kept="Nothing has changed: sharing stays as your owner last set it." onRetry={read.retry} />
        : own && !known && <Waiting what="whether your group shares" inline />}
      {own && known && (owner ? (
        <p className={s.small}>
          <Button variant="secondary" size="sm" icon={on ? 'CircleX' : 'Network'} onClick={() => choose(!on)}>{on ? 'Stop sharing' : 'Share what worked'}</Button>
          {' '}{on ? 'You are sharing. Stopping takes your restaurants out right away.' : 'You can stop at any time.'}
          {on && net?.counted === false && net?.countWhy ? ` Nothing has left your group yet. ${net.countWhy}` : ''}
        </p>
      ) : <p className={s.small}>{on ? 'Your group shares.' : 'Your group does not share.'} Only an owner can change this.</p>)}
      {own && <SaveState k="network.share" what="the sharing choice" group />}
    </section>
  );
}

/* How Coversight gets better at one restaurant: the brain's five habits, in plain words (docs/BRAIN.md). */
const LEARNS = [
  { icon: 'MousePointerClick', t: 'It learns from every tap', d: 'When you approve a suggestion or set it aside, Sous remembers. The kinds of change you take up come first next time, and the kinds you pass on come up less. Anything urgent always stays first. Your answers stay at your restaurant.' },
  { icon: 'ListChecks', t: 'It checks the change was really made', d: 'Approving a change is not the same as making it. Where your own data can show it, such as a new price ringing up or a shift on the clock, Coversight looks. A change the data does not show never counts as a result.' },
  { icon: 'Repeat', t: 'One restaurant can test on its own days', d: `With a single location there is no second restaurant to compare with, so the change runs on some days and not on matching days, picked ahead of time. The difference between them is what the change did.${SWITCHBACK_BILLABLE ? '' : ' That result is measured, not billed.'}` },
  { icon: 'Store', t: 'It knows what kind of place you are', d: 'A cafe, a bar, a pizza shop, a counter and a full-service dining room are run differently. You tell Coversight which you are, and it looks at the things that matter most there first.' },
];

/** The fifth habit: a model of Coversight's own, only once the measured results exist. Counts for an owner or admin; no promise for anyone. */
function ModelLine({ sample }) {
  const eng = useEngine();
  const admin = eng.mode === 'server' && !sample && can(eng.viewer?.role, 'group.manage');
  const [say, setSay] = React.useState(/** @type {string | null} */ (null));
  React.useEffect(() => {
    if (!admin) return undefined;
    let live = true;
    fetch('/api/brain/training', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).then((b) => { if (live && b?.say) setSay(String(b.say)); }).catch(() => {});
    return () => { live = false; };
  }, [admin]);
  // Without the count (the sample, or a role that may not see it) only the first sentence is shown: what it takes, not where it stands.
  const text = say || readinessSay(null).split('. ')[0].concat('.');
  return <>{text} Until then every suggestion comes from your own records and plain rules. We do not promise a date, and a model would have to do better than those rules on results it had not seen before it was used.</>;
}

function Learns({ sample }) {
  return (
    <section className="cv-card" aria-labelledby="how-learn" data-jump="How it learns">
      <h3 id="how-learn" className={s.h3}>How it gets better at your restaurant</h3>
      <p className={s.lead}>Every suggestion Coversight makes is kept as a record: what was going on, what it suggested, what you did, and what the data showed afterwards. That record is what it learns from.</p>
      <ul className={s.learns}>
        {LEARNS.map((x) => (
          <li key={x.t}><span className={s.memberIcon} aria-hidden="true"><Icon name={x.icon} size={18} /></span><span className={s.memberBody}><b>{x.t}</b><span className={s.learnD}>{x.d}</span></span></li>
        ))}
        <li><span className={s.memberIcon} aria-hidden="true"><Icon name="Brain" size={18} /></span><span className={s.memberBody}><b>A Coversight model comes when the data earns it</b><span className={s.learnD}><ModelLine sample={sample} /></span></span></li>
      </ul>
      <p className={s.small}>What Coversight has learned from you is on the Consultants tab in Settings. Results from other restaurants are never counted as yours, and menu and delivery prices are never pooled.</p>
    </section>
  );
}

function CvHow() {
  const eng = useEngine();
  const sample = eng.mode !== 'server' || !!eng.org?.sample;
  const own = eng.mode === 'server' && !!eng.org && !eng.org.sample;
  const room = CV_ROOM.short || CV_ROOM.name;
  const tests = useList('windows');
  const book = React.useMemo(() => roomBook(CV_D, { own, windows: eng.windows, group: CV_GROUP, today: CV_NOW.iso, levels: eng.actions?.[CV_D.id]?.autonomy }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [own, eng.windows, eng.version, eng.room]);
  // Covercast's record comes from one place. Signed in, the server's forecast for the room in view (its backtest,
  // `forecast.accuracy`, the figure Labor reads, and its live record, `issued`); with no server, the same call worked
  // out here after the page has painted (the slow part, a fraction of a second).
  const served = eng.mode === 'server';
  const live = useLoad(served ? () => fetchJson(`/api/forecast?room=${encodeURIComponent(CV_D.id)}&days=14`).then((b) => ({ issued: b?.issued ?? null, rec: b?.forecast?.ready ? dayAheadRecord(b.forecast.accuracy?.covers?.days) : null })) : null, [CV_D.id, served]);
  const [local, setLocal] = React.useState(/** @type {ReturnType<typeof backtestRecord> | undefined} */ (undefined));
  React.useEffect(() => {
    if (served) return undefined;
    setLocal(undefined);
    const t = setTimeout(() => setLocal(backtestRecord(CV_D.room)), 50);
    return () => clearTimeout(t);
  }, [served, eng.version, eng.room]);
  // undefined while it is being worked out or fetched; null when there are not enough days for a record.
  const cc = served ? (live.loading || live.failed ? undefined : live.data?.rec ?? null) : local;
  const pct = (x) => `${x.toFixed(1)}%`;
  return (
    <div className="cv-page wide">
      <PageHead over="Proof · How We Work" q="How Coversight works, and what it never does."
        sub="A plain summary of the systems inside Coversight: the brain, the forecasts, the teammate on every page and the consultants." />

      <ol className={s.flow} aria-label="How a decision moves through Coversight" data-jump="The steps">
        {FLOW.map((f, i) => (
          <li key={f.t} className={s.step}>
            <span className={s.stepN}>{i + 1}</span>
            <b>{f.t}</b>
            <span>{f.d}</span>
          </li>
        ))}
      </ol>

      <div className={s.grid} data-jump="The systems">
        {SYSTEMS.map((x) => (
          <section key={x.name} className={`cv-card ${s.sys}`} aria-labelledby={`how-${x.name}`}>
            <header className={s.sysHead}>
              {x.mark ? <Mark id={x.name} /> : <span className={s.sysIcon} aria-hidden="true"><Icon name={x.icon} size={20} /></span>}
              <span><b id={`how-${x.name}`} className={s.sysName}>{x.name}</b><span className={s.tag}>{x.tag}</span></span>
            </header>
            <p className={s.p}>{x.does}</p>
            <p className={s.never}><Icon name="ShieldCheck" size={14} /><span><b>It never:</b> {x.never.charAt(0).toLowerCase()}{x.never.slice(1)}</span></p>
          </section>
        ))}
      </div>


      <section className="cv-card" aria-labelledby="how-team" data-jump="Consultants">
        <h3 id="how-team" className={s.h3}>The consultants Mise and Sous work with</h3>
        <p className={s.lead}>One consultant for each money lever. Each one checks what a specialist in that area would check, and learns from how its suggestions turned out at your restaurants.</p>
        {own && <ListState name="windows" what="each consultant’s test record" />}
        {(!own || tests.ready) && <ul className={s.team}>
          {CONSULTANTS.map((c) => {
            const k = book.consultants.find((x) => x.page === c.page);
            const r = k?.record;
            return (
              <li key={c.page} className={s.member}>
                <span className={s.memberIcon} aria-hidden="true"><Icon name={CV_PAGES[c.page]?.icon || 'GraduationCap'} size={18} /></span>
                <span className={s.memberBody}>
                  <b>{c.name}</b>
                  <span className={s.tag}>{c.area.charAt(0).toUpperCase()}{c.area.slice(1)}</span>
                  <span className={s.rec}>{!r?.results ? (r?.open ? `${r.open} test${r.open === 1 ? '' : 's'} running` : 'No tests yet') : !r.reads ? `${r.results} test${r.results === 1 ? '' : 's'}, too small to tell` : <><b className={r.held ? 'cv-up' : ''}>{r.held}</b> of {r.reads} clear result{r.reads === 1 ? '' : 's'} held up</>}</span>
                </span>
              </li>
            );
          })}
        </ul>}
        <p className={s.small}>Records are across your locations, counted from tests, not opinions. A consultant earns more room to help only as its record grows, and you grant it in Settings.</p>
      </section>

      <Learns sample={sample} />

      <Network sample={sample} />

      <section className="cv-card" aria-labelledby="how-cc" data-jump="Covercast">
        <div className={s.ccHead}>
          <Mark id="Covercast" />
          <div><h3 id="how-cc" className={s.h3}>Why we forecast with Covercast</h3>
            <p className={s.lead}>Staffing and prep are only as good as the number they start from. Covercast forecasts each day from your own history, the day of the week, the season, holidays and what you tell it, and gives a range, not just one number.</p></div>
        </div>
        {served && live.failed ? <Failed what={`Covercast’s record at ${room}`} error={live.error} kept="The rest of this page is unaffected." onRetry={live.retry} />
          : cc === undefined ? <Waiting what={`Covercast’s record at ${room}`} inline /> : cc ? (
          <div className={s.acc}>
            <p className={s.accLead}>How accurate it has been at {room}: the day-before covers forecast for each of the last {cc.n} days, made without seeing the answer.</p>
            <div className={s.bars} role="img" aria-label={`Average miss: Covercast ${pct(cc.cc)}, the usual-night method ${pct(cc.usual)}`}>
              <div className={s.barRow}><span>Covercast</span><span className={s.barTrack}><i className={`${s.barCc} ${cc.cc < cc.usual ? s.good : ''}`} style={{ width: `${Math.min(100, (cc.cc / Math.max(cc.cc, cc.usual)) * 100)}%` }} /></span><b className={cc.cc < cc.usual ? s.good : ''}>{pct(cc.cc)}</b></div>
              <div className={s.barRow}><span>Usual night</span><span className={s.barTrack}><i className={s.barUsual} style={{ width: `${Math.min(100, (cc.usual / Math.max(cc.cc, cc.usual)) * 100)}%` }} /></span><b>{pct(cc.usual)}</b></div>
            </div>
            <p className={s.small}>Average miss, as a share of covers. Lower is better. “Usual night” is the average of the last 8 of the same weekday, the way most restaurants plan.{cc.inside != null ? ` The actual count landed inside Covercast’s likely range on ${pct(cc.inside)} of the ordinary days, leaving out holidays and events.` : ''} Past accuracy is not a guarantee of future accuracy.</p>
          </div>
        ) : <p className={s.small}>Covercast shows how accurate it has been here once it has enough days of sales to check itself on.</p>}
        {!served ? <LiveRecord issued={ISSUED_SAMPLE} className={s.small} detail />
          : live.loading ? <p className={s.small}><Waiting what="Covercast’s live record" inline /></p>
            : live.failed ? null
              : <LiveRecord issued={live.data?.issued ?? null} className={s.small} detail />}
      </section>

      <div className={s.two}>
        <section className="cv-card" aria-labelledby="how-sure" data-jump="How sure">
          <h3 id="how-sure" className={s.h3}>How sure each number is</h3>
          <ul className={s.claims}>
            {CLAIMS.map((k) => <li key={k}><Claim k={k} /><span>{CV_CLAIM[k].tip}</span></li>)}
          </ul>
        </section>
        <section className="cv-card" aria-labelledby="how-promise">
          <h3 id="how-promise" className={s.h3}>What we stand by</h3>
          <ul className={s.promises}>
            {PROMISES.map((t) => <li key={t}><Icon name="CircleCheck" size={16} /><span>{t}</span></li>)}
          </ul>
        </section>
      </div>

      <section className={s.fine} aria-labelledby="how-fine" data-jump="Fine print">
        <h3 id="how-fine" className={s.fineH}>The fine print</h3>
        <p>Coversight gives decision support. It is not financial, accounting, tax, legal or employment advice. Pay and labor rules are shown as summaries to confirm with your payroll provider or advisor.</p>
        <p>Forecasts and estimates are not guarantees. Results depend on the quality of your data and on the decisions you make.</p>
        <p>Some features use artificial intelligence from a third-party provider when they are switched on. AI can make mistakes, so check anything important before you act on it.</p>
        {sample && <p>The restaurants, people and figures in this demo are sample data.</p>}
        <p>This page is a plain-language summary. It doesn’t change your agreement with Coversight, which is what governs.</p>
      </section>
    </div>
  );
}

export { CvHow };
