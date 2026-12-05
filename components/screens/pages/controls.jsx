'use client';

import * as React from 'react';
import { CV_D, CV_ROOM, Claim, cvMoney, useCv } from '../core';
import { EXCEPTION_TYPES, controlLimits } from '../../../lib/data/model';
import { weeklySeries } from '../../../lib/data/readers';
import { engine, useEngine } from '../../engine';
import { DenseControls } from '../dense-sections';
import { Failed } from '../states';
import { ControlChart } from '../areas';
import { AllGood, Bars, BigFig, Call, Chip, Key, LeverPage, Notes, Seg, leverStyles as s, useLevers } from '../lever';

/* ================================================================ Giveaways
 * Free food, discounts and orders cancelled after cooking, per person, against
 * a limit set by each person's own volume. The headline is the Lever Check
 * card's. A person over their limit is a reason for a conversation, never an
 * accusation, and nothing here is counted as a saving. */
const PLAIN = { postVoid: ['Cancelled after cooking', 'orders cancelled after cooking'], comps: ['Free food', 'free food'], disc: ['Discounts', 'discounts'] };
/** Room giveaways as a share of sales, last 13 weeks of the room's history (this week from the register). */
const exceptionSeries = () => CV_D.hist.rows.slice(-13).map((r) => r.excPct);
/** On a room's own Toast data: the same share, from the export's weeks. */
function ownExceptionSeries() {
  const v = CV_D.room.levers?.voidWeeks;
  if (!CV_D.room.fromToast || !v?.length) return null;
  const dollars = weeklySeries(CV_D.room, 'exceptionDollars');
  const weeks = [...new Set(v.map((x) => x.week))].sort((a, b) => a - b);
  const series = weeks.map((w) => { const rows = v.filter((x) => x.week === w); const sales = rows.reduce((t, x) => t + x.sales, 0); return sales ? (rows.reduce((t, x) => t + x.exceptions, 0) / sales) * 100 : 0; });
  const labels = dollars.map((p) => new Date(`${p.weekEnd}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }));
  return { series, labels };
}

const pc2 = (v) => `${(v * 100).toFixed(2)}%`;
const pc1 = (v) => `${(v * 100).toFixed(1)}%`;

function talkingPoints(k, type, T) {
  const what = PLAIN[type][1];
  return {
    subject: `${CV_ROOM.short}: ${what} with ${k.name}`,
    body: `Talking points for a conversation with ${k.name} (a reason to talk, not an accusation):\n\n• The policy: ${what} need a reason and a manager OK.\n• The numbers: over the last 28 days, ${k.name}'s ${what} ran at ${pc2(k[`${type}Rate`])} of their sales, against the room's ${pc2(T.base)}.\n• The limit for their volume: ${pc2(k[`${type}Ucl`])}.\n• Ask what's driving it (a regular, a menu issue, training) before anything else.\n\nFrom Coversight.`,
  };
}

function CvControls() {
  const cv = useCv();
  const eng = useEngine();
  const lever = useLevers()('controls');
  const S = CV_D.staff;
  const lead = EXCEPTION_TYPES.find(({ k }) => S.types[k].over)?.k || null;
  const [type, setType] = React.useState(lead || 'postVoid');
  React.useEffect(() => { setType(lead || 'postVoid'); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [CV_D.id]);
  const [sent, setSent] = React.useState(false);
  const T = S.types[type];
  const meta = EXCEPTION_TYPES.find((t) => t.k === type);
  const people = [...S.people].sort((a, b) => b[`${type}Rate`] / b[`${type}Ucl`] - a[`${type}Rate`] / a[`${type}Ucl`]);
  const top = people.slice(0, 5);
  const scale = Math.max(0.0001, ...top.map((p) => Math.max(p[`${type}Rate`], p[`${type}Ucl`]))) * 1.08;

  /* The call follows the first kind with someone over their limit, whatever the picture is showing. */
  const LT = lead ? S.types[lead] : null;
  const k = LT?.signals[0] || null;
  const times = k ? k[`${lead}Rate`] / LT.base : 0;
  const tp = k && lead !== 'postVoid' ? talkingPoints(k, lead, LT) : null;

  const own = ownExceptionSeries();
  const wcComps = CV_D.allProof.find((p) => p.id === 'wc-comps');
  /* A room on its own typed data has a weekly share only for the weeks that hold both sales and exceptions:
     with fewer than two there is no chart and no limit, and the detail says so (it used to throw). */
  const typed = !own && !!CV_D.room.ownBase;
  const rows13 = CV_D.hist.rows.slice(-13).filter((r) => !typed || Number.isFinite(r.excPct));
  const series = own ? own.series : typed ? rows13.map((r) => r.excPct) : exceptionSeries();
  const labels = own ? own.labels : typed ? rows13.map((r) => r.label) : CV_D.hist.rows.slice(-13).map((r) => r.label);
  const charted = series.length >= 2 && series.every((v) => Number.isFinite(v));
  const lim = charted ? controlLimits(series) : { mean: null, ucl: null, lcl: null };
  const last = charted ? series[series.length - 1] : null;

  const title = S.signalCount ? (lever?.bad?.text ?? 'Someone gives away too much') : 'No one gives away too much';
  // The copy kept in the outbox can fail while the email still opens: say so, so the follow-up isn't lost (#47).
  const [mailErr, setMailErr] = React.useState(/** @type {string | null} */ (null));
  const email = () => { setMailErr(null); if (eng.mode === 'server') engine.draftEmail({ kind: 'gm-note', subject: tp.subject, body: tp.body }).catch((err) => setMailErr(err?.message || 'No connection.')); setSent(true); window.location.href = `mailto:?subject=${encodeURIComponent(tp.subject)}&body=${encodeURIComponent(tp.body)}`; };
  return (
    <LeverPage name="Giveaways" lever={lever} title={title}
      call={k && lead === 'postVoid'
        ? <Call page="controls" feeds={['Toast']} fix={lever?.fix || null} title="Ask for a manager code to cancel a cooked order" line={`${k.name} cancels cooked orders ${times.toFixed(0)} times as often as everyone else.`} cta="Review the rule" icon="ShieldCheck" onAct={() => cv.approve('void-reason')} />
        : k
          ? <Call page="controls" feeds={['Toast']} title={`Have a quiet word with ${k.name}`} line={`Their ${PLAIN[lead][1]} run ${times.toFixed(0)} times everyone else’s. A reason to talk, not an accusation.`} cta="Email talking points to the GM" icon="Mail" done={sent} onAct={email}
              after={<>{sent && <div className={s.row}><Chip tone="good" icon="Mail">Opened in your email</Chip><button type="button" className="cv-link" onClick={() => setSent(false)}>Open again</button></div>}
                {mailErr && <Failed what="a copy to your outbox" save error={mailErr} kept="The email still opened in your own email app." onRetry={email} />}</>} />
          : S.hidden && S.signalCount
            ? <p className={s.small}>{S.overPeople === 1 ? 'One person is' : `${S.overPeople} people are`} past their limit. Names and each person’s numbers are shown to an owner, admin, regional manager or GM.</p>
          : <AllGood title="Everyone is inside their limit" line="We watch every cancelled order, free item and discount, and tell you when someone drifts." />}
      picTitle={S.hidden ? 'What this location gives away' : 'Who gives away the most'} picSub={S.hidden ? 'Last 4 weeks, the whole team together' : 'Last 4 weeks, as a share of each person’s sales'}
      picture={<>
        {lever?.big && <BigFig value={lever.big.value} label={lever.big.label} claim={lever.big.claim} tone={S.signalCount ? 'bad' : 'good'} />}
        <Seg value={type} onChange={setType} label="Kind of giveaway" options={EXCEPTION_TYPES.map((t) => [t.k, `${PLAIN[t.k][0]}${S.types[t.k].over ? ` · ${S.types[t.k].over}` : ''}`])} />
        {S.hidden && <p className={s.small}>You see this location’s totals. Each person’s share is shown to an owner, admin, regional manager or GM.</p>}
        {!S.hidden && <Bars label={`${PLAIN[type][0]} by person, against each person’s limit`}
          rows={top.map((p) => ({ key: p.name, label: p.name, frac: p[`${type}Rate`] / scale, tick: p[`${type}Ucl`] / scale, tickLabel: `Limit ${pc2(p[`${type}Ucl`])}`, text: pc1(p[`${type}Rate`]), tone: p[`${type}Signal`] ? 'bad' : 'good' }))} />}
        {!S.hidden && <Key items={[['ok', 'Inside their limit'], ['bad', 'Over it'], ['tick', 'Their limit']]} />}
      </>}
      detailHint={S.hidden ? 'The whole room week by week, how limits work' : 'The whole room week by week, every person, how limits work'}>
      <div>
        <h4 className={s.whyH}>All giveaways as a share of sales, {series.length} weeks{own ? ' (your Toast data)' : ''}</h4>
        {!charted && <span className={s.small}>The week-by-week share shows once two weeks hold both your sales and your register exceptions. The per-person limits use what you entered.</span>}
        {charted && <ControlChart series={series} mean={lim.mean} ucl={lim.ucl} lcl={lim.lcl} labels={labels} />}
        {charted && <span className={s.small}>{last > lim.ucl ? <>The room is above its usual range at {last.toFixed(1)}% last week.</> : <>The room is inside its usual range: {last.toFixed(1)}% last week, {cvMoney(Math.round(S.weekTotal))} of {cvMoney(Math.round(CV_D.week.net))}.</>}</span>}
      </div>
      {!S.hidden && <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Scrollable table" style={{ maxHeight: 420, overflowY: 'auto' }}>
        <table className="cv-table">
          <thead><tr><th>Person</th><th className="r">Sales, 28 days</th><th className="r">{PLAIN[type][0]}</th><th className="r">Share</th><th className="r">Their limit</th><th>Status</th></tr></thead>
          <tbody>
            {people.map((r) => (
              <tr key={r.name}>
                <td style={{ fontWeight: 600 }}>{r.name} <span className="cv-xs cv-faint">{r.role}{r.added ? ' · added by hand' : ''}</span></td>
                <td className="r">{cvMoney(r.sales)}</td>
                <td className="r">{cvMoney(r[type])}</td>
                <td className={`r ${r[`${type}Signal`] ? 'cv-down' : ''}`}>{pc2(r[`${type}Rate`])}</td>
                <td className="r">{pc2(r[`${type}Ucl`])}</td>
                <td>{r[`${type}Signal`] ? <Chip tone="bad" icon="TriangleAlert">Over</Chip> : <Chip tone="good" icon="CircleCheck">Inside</Chip>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>}
      {/* The sample group's own story (its Walnut Creek test): shown only where that test exists, never to a real group. */}
      {wcComps && <section className={s.handled}>
        <span className={s.handledText}><b>The same check, across the group</b><span className={s.small}>Walnut Creek’s bar comps crossed their limit in September. The policy reset verified at {cvMoney(wcComps.bookable)}/wk <Claim k="book" />, then paused itself when comps crossed the line again. That pause is the loop working.</span></span>
        <button type="button" className="cv-link" onClick={() => cv.go('packet', { id: 'wc-comps' })}>Open the comp-policy packet</button>
      </section>}
      <DenseControls />
      <Notes>
        {k && <li>{k.name}: {pc2(k[`${lead}Rate`])} of their sales went to {PLAIN[lead][1]}, against everyone else’s {pc2(LT.base)}. That’s {cvMoney(Math.round(LT.excess))} over the last 4 weeks.</li>}
        <li>Each person’s limit depends on how much they sell: a busy server has a tighter limit than someone with a few checks. About one false alarm a quarter is expected.</li>
        <li>If the share stays under the old level for 6 weeks, the low end of the difference counts as saved. If it creeps back, counting pauses on its own.</li>
        <li>Unmarked numbers come from the register ({meta.note}). None of this is counted as saved until a change holds.</li>
      </Notes>
    </LeverPage>
  );
}

export { CvControls };
