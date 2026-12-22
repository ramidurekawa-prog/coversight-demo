'use client';

import * as React from 'react';
import { CV_D, CV_ROOM, Claim, cvMoney, useCv } from '../core';
import { EXCEPTION_TYPES } from '../../../lib/data/model';
import { CANCELS_NOTE, PLAIN, cancelsUnknown, controlsView, talkingPoints } from '../../../lib/data/page/controls';
import { engine, useEngine } from '../../engine';
import { DenseControls } from '../dense-sections';
import { Failed, Held, feedHold } from '../states';
import { ControlChart } from '../areas';
import { AllGood, Bars, BigFig, Call, Chip, Key, LeverPage, Notes, Seg, leverStyles as s, useLevers } from '../lever';

/* ================================================================ Giveaways
 * Free food, discounts and orders cancelled after cooking, per person, against
 * a limit set by each person's own volume. Every figure is read by
 * lib/data/page/controls.js. The headline is the Lever Check card's. A person
 * over their limit is a reason for a conversation, never an accusation, and
 * nothing here is counted as a saving. */
const pc2 = (v) => `${(v * 100).toFixed(2)}%`;
const pc1 = (v) => `${(v * 100).toFixed(1)}%`;

function CvControls() {
  const cv = useCv();
  const eng = useEngine();
  const lever = useLevers()('controls');
  const S = CV_D.staff;
  const first = controlsView(CV_D);
  /* No item file: cancelled orders are unknown, so the page opens on what it can read and never calls them zero. */
  const noCancels = cancelsUnknown(CV_D.room);
  const opens = noCancels && first.kind === 'postVoid' ? 'disc' : first.kind;
  const [type, setType] = React.useState(opens);
  React.useEffect(() => { setType(opens); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [CV_D.id]);
  const [sent, setSent] = React.useState(false);
  const v = controlsView(CV_D, type);
  const { lead, who: k, times, people, top, scale, weeks: W } = v;
  const LT = lead ? S.types[lead] : null;
  const tp = v.call === 'talk' ? talkingPoints(CV_ROOM, k, lead, LT) : null;
  const wcComps = CV_D.allProof.find((p) => p.id === 'wc-comps');
  /* The register's figures stopped coming in: what is on screen is the last good read, and an all-clear on it is not said. */
  const stale = feedHold(['Toast']);
  const hand = people.filter((p) => p.added).length;
  const source = S.hidden ? 'Figures come from the register or from what was entered by hand' : hand && hand === people.length ? 'Figures come from what was entered by hand' : hand ? 'Figures come from the register and from what was entered by hand' : 'Figures come from the register';
  const often = times == null ? 'more often than everyone else' : times > 1 ? `${times} times as often as everyone else` : 'more often than their limit allows';

  const title = S.signalCount ? (lever?.bad?.text ?? 'Someone gives away too much') : noCancels ? 'Discounts and free food look fine' : 'No one gives away too much';
  // The copy kept in the outbox can fail while the email still opens: say so, so the follow-up isn't lost (#47).
  const [mailErr, setMailErr] = React.useState(/** @type {string | null} */ (null));
  const email = () => { setMailErr(null); if (eng.mode === 'server') engine.draftEmail({ kind: 'gm-note', subject: tp.subject, body: tp.body }).catch((err) => setMailErr(err?.message || 'No connection.')); setSent(true); window.location.href = `mailto:?subject=${encodeURIComponent(tp.subject)}&body=${encodeURIComponent(tp.body)}`; };
  return (
    <LeverPage name="Giveaways" lever={lever} title={title}
      call={v.call === 'rule'
        ? <Call page="controls" feeds={['Toast']} fix={lever?.fix || null} title="Ask for a manager code to cancel a cooked order" line={`${k.name} cancels cooked orders ${often}.`} cta="Review the rule" icon="ShieldCheck" onAct={() => cv.approve('void-reason')} />
        : v.call === 'talk'
          ? <Call page="controls" feeds={['Toast']} title={`Have a quiet word with ${k.name}`} line={`Their ${PLAIN[lead][1]} run ${times != null && times > 1 ? `${times} times everyone else’s` : 'above their limit'}. A reason to talk, not an accusation.`} cta="Email talking points to the GM" icon="Mail" done={sent} onAct={email}
              after={<>{sent && <div className={s.row}><Chip tone="good" icon="Mail">Opened in your email</Chip><button type="button" className="cv-link" onClick={() => setSent(false)}>Open again</button></div>}
                {mailErr && <Failed what="a copy to your outbox" save error={mailErr} kept="The email still opened in your own email app." onRetry={email} />}</>} />
          : v.call === 'hidden'
            ? <p className={s.small}>{S.overPeople === 1 ? 'One person is' : `${S.overPeople} people are`} past their limit. Names are shown to an owner, admin, regional manager or GM.</p>
          : stale
            ? <Held reason={`${stale.replace(/ Bring it.*$/, '')} We check everyone’s limit again once it’s current.`} />
          : <AllGood title={noCancels ? 'Everyone is inside their limit for discounts and free food' : 'Everyone is inside their limit'} line={noCancels ? CANCELS_NOTE : 'We tell you when someone drifts.'} />}
      picTitle={S.hidden ? 'What this location gives away' : 'Who gives away the most'} picSub="Last 4 weeks"
      picture={<>
        {lever?.big && <BigFig value={lever.big.value} label={lever.big.label} claim={lever.big.claim} tone={S.signalCount ? 'bad' : 'good'} />}
        <Seg value={type} onChange={setType} label="Kind of giveaway" options={EXCEPTION_TYPES.filter((t) => !(noCancels && t.k === 'postVoid')).map((t) => [t.k, `${PLAIN[t.k][0]}${S.types[t.k].over ? ` · ${S.types[t.k].over}` : ''}`])} />
        {S.hidden && <p className={s.small}>Each person’s share is shown to an owner, admin, regional manager or GM.</p>}
        {!S.hidden && <Bars label={`${PLAIN[type][0]} by person, against each person’s limit`}
          rows={top.map((p) => ({ key: p.name, label: p.name, frac: (p[`${type}Rate`] || 0) / scale, tick: (p[`${type}Ucl`] || 0) / scale, tickLabel: `Limit ${pc2(p[`${type}Ucl`] || 0)}`, text: pc1(p[`${type}Rate`] || 0), tone: p[`${type}Signal`] ? 'bad' : 'good' }))} />}
        {!S.hidden && <Key items={[['ok', 'Inside'], ['bad', 'Over'], ['tick', 'Their limit']]} />}
      </>}
      detailHint="Week by week, everyone, how limits work">
      <div>
        <h4 className={s.whyH}>All giveaways as a share of sales, {W.charted ? `${W.series.length} weeks` : 'week by week'}{W.fromToast ? ' (your Toast data)' : ''}</h4>
        {!W.charted && <span className={s.small}>The week-by-week share shows once two weeks hold both your sales and your giveaways. The per-person limits use what you entered.</span>}
        {W.charted && <ControlChart series={W.series} mean={W.lim.mean} ucl={W.lim.ucl} lcl={W.lim.lcl} labels={W.labels} />}
        {W.charted && <span className={s.small}>{W.above ? <>The room is above its usual range at {W.last.toFixed(1)}% last week.</> : <>The room is inside its usual range: {W.last.toFixed(1)}% last week, {cvMoney(Math.round(S.weekTotal))} of {cvMoney(Math.round(CV_D.week.net))}.</>}</span>}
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
                <td className={`r ${r[`${type}Signal`] ? 'cv-down' : ''}`}>{pc2(r[`${type}Rate`] || 0)}</td>
                <td className="r">{pc2(r[`${type}Ucl`] || 0)}</td>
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
        <li>Each person’s limit is set by everyone else’s rate and by how much they sell: a busy server has a tighter limit than someone with a few checks, and nobody’s own figures widen their limit. About one false alarm a quarter is expected.</li>
        <li>A change is tested for 4 weeks against the weeks before it. Only what holds counts as saved, and if giveaways creep back, counting pauses on its own.</li>
        <li>{source}. None of this is counted as saved until a change holds.</li>
      </Notes>
    </LeverPage>
  );
}

export { CvControls };
