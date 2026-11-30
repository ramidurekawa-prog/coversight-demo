'use client';

import * as React from 'react';
import { Button } from '../../kit';
import { CV_D, CV_ROOM, cvMoney, useCv } from '../core';
import { EXCEPTION_TYPES, controlLimits } from '../../../lib/data/model';
import { weeklySeries } from '../../../lib/data/readers';
import { engine, useEngine } from '../../engine';
import { DenseControls } from '../dense-sections';
import { ControlChart } from '../areas';
import { AllGood, Bars, Chip, LeverPage, MoveCard, Notes, Playbook, Seg, SeeWhy, leverStyles as s, plural, useLevers } from '../lever';

/* ================================================================ Giveaways
 * Free food, discounts and orders cancelled after cooking, per person, against
 * a limit set by each person's own volume. The headline is the Lever Check
 * card's. A person over their limit is a reason for a conversation, never an
 * accusation, and nothing here is counted as a saving. */
const PLAIN = { postVoid: ['Cancelled after cooking', 'orders cancelled after cooking'], comps: ['Free food', 'free food'], disc: ['Discounts', 'discounts'] };
const EXC_LABELS = ['Jul 27', 'Aug 3', 'Aug 10', 'Aug 17', 'Aug 24', 'Aug 31', 'Sep 7', 'Sep 14', 'Sep 21', 'Sep 28', 'Oct 5', 'Oct 12', 'Oct 19'];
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
  const lead = EXCEPTION_TYPES.find(({ k }) => S.types[k].signals.length)?.k || null;
  const [type, setType] = React.useState(lead || 'postVoid');
  React.useEffect(() => { setType(lead || 'postVoid'); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [CV_D.id]);
  const [sent, setSent] = React.useState(false);
  const T = S.types[type];
  const meta = EXCEPTION_TYPES.find((t) => t.k === type);
  const people = [...S.people].sort((a, b) => b[`${type}Rate`] / b[`${type}Ucl`] - a[`${type}Rate`] / a[`${type}Ucl`]);
  const top = people.slice(0, 6);
  const scale = Math.max(0.0001, ...top.map((p) => Math.max(p[`${type}Rate`], p[`${type}Ucl`]))) * 1.08;
  const over = T.signals[0];

  /* The move follows the first kind with someone over their limit, whatever the picture is showing. */
  const LT = lead ? S.types[lead] : null;
  const k = LT?.signals[0] || null;
  const times = k ? k[`${lead}Rate`] / LT.base : 0;
  const tp = k && lead !== 'postVoid' ? talkingPoints(k, lead, LT) : null;

  const own = ownExceptionSeries();
  const series = own ? own.series : exceptionSeries();
  const labels = own ? own.labels : EXC_LABELS;
  const lim = controlLimits(series);
  const last = series[series.length - 1];
  const wcComps = CV_D.allProof.find((p) => p.id === 'wc-comps');
  const paused = CV_D.proofs.filter((p) => p.lever === 'Controls' && p.paused);

  const title = S.signalCount ? (lever?.bad?.text ?? 'Someone gives away too much') : 'No one gives away too much';
  return (
    <LeverPage name="Giveaways" lever={lever} title={title}
      chips={<>
        {lever?.good && <Chip icon="Receipt">{lever.good.text}</Chip>}
        {paused.length > 0 && <Chip tone="warn" icon="CirclePause">A fix that was working slipped</Chip>}
      </>}
      move={k && lead === 'postVoid' ? (
        <MoveCard page="controls" fix={lever?.fix || null} title="Ask for a manager code to cancel a cooked order"
          why={`${k.name} cancels cooked orders ${times.toFixed(1)} times as often as the rest of the room. A manager code and a reason takes about 20 seconds and usually settles it inside a month.`}
          cta="Review the rule" icon="ShieldCheck" onAct={() => cv.approve('void-reason')} />
      ) : k ? (
        <MoveCard page="controls" title={`Have a quiet word with ${k.name} about ${PLAIN[lead][1]}`}
          why={`Theirs runs ${times.toFixed(1)} times the rest of the room’s, ${cvMoney(Math.round(LT.excess))} over the last 4 weeks. It could be a regular, a menu problem or training.`}
          cta="Email talking points to the GM" icon="Mail" done={sent}
          onAct={() => { if (eng.mode === 'server') engine.draftEmail({ kind: 'gm-note', subject: tp.subject, body: tp.body }).catch(() => null); setSent(true); window.location.href = `mailto:?subject=${encodeURIComponent(tp.subject)}&body=${encodeURIComponent(tp.body)}`; }}
          note="Opens in your own email. A reason to talk, never an accusation.">
          {sent && <div className={s.row}><Chip tone="good" icon="Mail">Talking points opened in your email</Chip><button type="button" className="cv-link" onClick={() => setSent(false)}>Open again</button></div>}
        </MoveCard>
      ) : (
        <AllGood title="Everyone is inside their limit" body="Nothing to raise this week. We keep watching every cancelled order, free item and discount, and tell you here when someone drifts." />
      )}
      picture={<>
        <div className={s.picHead}>
          <Seg value={type} onChange={setType} label="Kind of giveaway" options={EXCEPTION_TYPES.map((t) => [t.k, `${PLAIN[t.k][0]}${S.types[t.k].signals.length ? ` · ${S.types[t.k].signals.length}` : ''}`])} />
          <span className={s.small}>Last 28 days, share of each person’s sales</span>
        </div>
        <p className={s.picLead}>{over ? <><b className={s.badWord}>{over.name}</b> is over their limit: {pc1(over[`${type}Rate`])} of their sales, against the room’s {pc1(T.base)}.</> : <><b className={s.okWord}>Everyone is inside their limit</b> on {PLAIN[type][1]}.</>}</p>
        <Bars label={`${PLAIN[type][0]} by person, against each person’s limit`}
          rows={top.map((p) => ({ key: p.name, label: p.name, sub: p.role, frac: p[`${type}Rate`] / scale, tick: p[`${type}Ucl`] / scale, tickLabel: `Limit ${pc2(p[`${type}Ucl`])}`, text: pc1(p[`${type}Rate`]), tone: p[`${type}Signal`] ? 'bad' : 'good' }))}
          note={people.length > top.length ? `The ${top.length} closest to their limit, of ${plural(people.length, 'person', 'people')} on the register.` : null} />
        <div className={s.legend}><span><i className={s.lgOk} />Inside their limit</span><span><i className={s.lgBad} />Over it</span><span><i className={s.lgTick} />Their limit, set by how much they sell</span></div>
      </>}>
      <SeeWhy hint="The whole room week by week, every person, how the limits work">
        <div>
          <h4 className={s.whyH}>All giveaways as a share of sales, {series.length} weeks{own ? ' (your Toast data)' : ''}</h4>
          <ControlChart series={series} mean={lim.mean} ucl={lim.ucl} lcl={lim.lcl} labels={labels} />
          <span className={s.small}>{last > lim.ucl ? <>The room is <b>above</b> its usual range at {last.toFixed(1)}% last week.</> : <>The room is inside its usual range: {last.toFixed(1)}% last week, {cvMoney(Math.round(S.weekTotal))} of {cvMoney(Math.round(CV_D.week.net))}.</>}</span>
        </div>
        <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Scrollable table" style={{ maxHeight: 420, overflowY: 'auto' }}>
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
        </div>
        <Playbook
          tell={k ? `${k.name}'s ${PLAIN[lead][1]} are ${times.toFixed(1)} times the rest of the room's, ${cvMoney(Math.round(LT.excess))} this month. It could be training or it could be a pattern. Worth a conversation this week.` : 'Everyone is inside their limits. Nothing to raise this week.'}
          fix={lead === 'comps' ? 'Walk the bar through the free-food policy with the numbers in hand, and ask for a manager code on anything over $25.' : 'Cancelling a cooked order needs a manager code and a reason. Takes about 20 seconds.'}
          check="The same weekly chart keeps running. If the share stays under the old level for 6 weeks, the low end of the difference counts as saved. If it creeps back, counting pauses on its own." />
        {wcComps && (
          <div className={s.whyBox}>
            <span className={s.whyLabel}>The same check, across the group</span>
            <span className={s.whyText}>{wcComps.title}: proven at {cvMoney(wcComps.bookable)} a week{wcComps.paused ? ', then paused itself when it slipped. That pause is the check working.' : '.'}</span>
            <div className={s.row}><Button variant="secondary" size="sm" icon="FileCheck" onClick={() => cv.go('packet', { id: wcComps.id })}>Open the evidence</Button></div>
          </div>
        )}
        <DenseControls />
        <Notes>
          <li>Unmarked numbers come from the restaurant’s own register data ({meta.note}).</li>
          <li>Each person’s limit depends on how much they sell: a busy server has a tighter limit than someone with a few checks. About one false alarm a quarter is expected.</li>
          <li>We don’t count any of this as saved. It’s money seen leaving; only a change that holds, measured against before, is ever counted.</li>
        </Notes>
      </SeeWhy>
    </LeverPage>
  );
}

export { CvControls };
