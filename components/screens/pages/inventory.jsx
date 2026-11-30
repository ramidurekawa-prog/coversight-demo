'use client';

import * as React from 'react';
import { CV_D, CV_ROOM, Money, cvMoney, useCv } from '../core';
import { AllGood, Bars, BigFig, Chip, LeverPage, MoveCard, Notes, Playbook, Seg, SeeWhy, leverStyles as s, useLevers } from '../lever';

/* ================================================================ Food & drink used
 * What the plates and pours you sold should have used, against what actually
 * left the walk-in and the bar. The two headline figures are the Lever Check
 * cards' (Food used, Bar & drinks). Logged waste is explained loss, shown
 * apart and never counted in the gap. */
const num = (v) => (+v.toFixed(1)).toLocaleString('en-US');
const unitWord = (u) => (u === 'oz' ? 'ounces' : u === 'lb' ? 'pounds' : `${u}s`);

function CvInventory() {
  const cv = useCv();
  const levers = useLevers();
  const food = levers('inventory');
  const bar = levers('bar');
  const U = CV_D.usage;
  const flagged = [...U.flagged].sort((a, b) => b.dollars - a.dollars);
  const top = flagged[0];
  const hasBar = U.rows.some((r) => r.cat === 'Bar');
  const [cat, setCat] = React.useState(top?.cat === 'Bar' ? 'Bar' : 'Kitchen');
  React.useEffect(() => { setCat(top?.cat === 'Bar' ? 'Bar' : 'Kitchen'); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [CV_D.id]);
  const rows = U.rows.filter((r) => (cat === 'Bar' ? r.cat === 'Bar' : r.cat !== 'Bar'));
  const max = Math.max(0.12, ...rows.map((r) => r.pct)) * 1.15;
  const shown = [...rows].sort((a, b) => (b.flag ? 1 : 0) - (a.flag ? 1 : 0) || (a.flag ? b.dollars - a.dollars : b.pct / b.tol - a.pct / a.tol)).slice(0, 5);
  const lead = [...rows].filter((r) => r.flag).sort((a, b) => b.dollars - a.dollars)[0];
  const fix = food?.fix;
  const sampleCounts = CV_D.room.fromToast && !CV_D.inputs.counts;
  const title = food?.bad?.text || bar?.bad?.text || 'What you used matches what you sold';
  const entry = (
    <span className={s.small}>
      <button type="button" className="cv-link" onClick={() => cv.go('inputs', { kind: 'counts' })}>Enter a count</button> · <button type="button" className="cv-link" onClick={() => cv.go('inputs', { kind: 'waste' })}>Log waste</button>
    </span>
  );

  return (
    <LeverPage name="Food & drink used" lever={food} title={title}
      figs={<div className={s.figs}><BigFig lever={food} label={food?.big?.value === 'All good' ? 'kitchen: no food going missing' : 'kitchen food used but not sold'} />{hasBar && <BigFig lever={bar} label={bar?.big?.value === 'All good' ? 'bar: pours match what you sold' : 'drinks poured but not sold'} />}</div>}
      chips={<>
        {U.wasteWeek > 0 && <Chip icon="Trash2">{cvMoney(Math.round(U.wasteWeek))} a week is logged waste, already explained</Chip>}
        {sampleCounts && <Chip tone="warn" icon="Package">Sample counts until you add your own</Chip>}
      </>}
      move={fix ? (
        <MoveCard page="inventory" fix={fix} why="More left the shelf than what you sold needed. A count tells heavy portions from waste, and a scale fixes the portions." aim="A count this week tells heavy portions from waste. We check the gap again on the next count.">
          {entry}
        </MoveCard>
      ) : top ? (
        <MoveCard page="inventory" title={`Count ${top.label.toLowerCase()} this week`}
          why={`About ${num(top.unexplained)} ${unitWord(top.unit)} more left the shelf than what you sold needed. A count tells heavy pours or portions from waste.`}
          cta="Enter a count" icon="ClipboardList" onAct={() => cv.go('inputs', { kind: 'counts' })} note="Counts are entered on Data." />
      ) : (
        <AllGood title="Nothing is going missing" body={`Every counted item is inside its allowance at ${CV_ROOM.short}. Keep logging waste so it stays that way.`}>{entry}</AllGood>
      )}
      picture={<>
        <div className={s.picHead}>
          {hasBar ? <Seg value={cat} onChange={setCat} options={[['Kitchen', 'Kitchen', 'ChefHat'], ['Bar', 'Bar', 'Wine']]} /> : <h3 className={s.picTitle}>Used more than sold</h3>}
          <span className={s.small}>Last 4 weeks: how much more was used than sold</span>
        </div>
        <p className={s.picLead}>{lead ? <><b className={s.badWord}>{lead.label}</b>: {num(lead.unexplained)} {lead.unit} more than the {cat === 'Bar' ? 'drinks' : 'plates'} you sold needed, {cvMoney(Math.round(lead.dollars))} in 4 weeks.</> : <><b className={s.okWord}>Right on.</b> Everything counted in the {cat.toLowerCase()} matches what you sold.</>}</p>
        <Bars label={`${cat} items: how much more was used than sold`}
          note={rows.length > shown.length ? `The ${shown.length} closest to their allowance, of ${rows.length} counted in the ${cat.toLowerCase()}.` : null}
          rows={shown.map((r) => ({ key: r.item, label: r.label, sub: r.flag ? `${cvMoney(Math.round(r.dollars))} in 4 weeks` : null, frac: Math.max(0, r.pct) / max, tick: r.tol / max, tickLabel: `Allowance ${(r.tol * 100).toFixed(0)}%`, text: `${(r.pct * 100).toFixed(1)}% over`, tone: r.flag ? 'bad' : 'good' }))} />
        <div className={s.legend}><span><i className={s.lgOk} />Inside the allowance</span><span><i className={s.lgBad} />Past it</span><span><i className={s.lgTick} />Allowance for counting error ({cat === 'Bar' ? '4' : '3'}%)</span></div>
      </>}>
      <SeeWhy hint="Every item, what it should have used, logged waste, how it’s worked out">
        <div className={s.whyGrid}>
          <div className={s.whyBox}><span className={s.whyLabel}>Past the allowance, a week</span><b className={s.whyFig}><Money id="usage-week">{cvMoney(Math.round(U.week))}</Money></b><span className={s.small}>Kitchen and bar together. Estimated at the current invoice price.</span></div>
          <div className={s.whyBox}><span className={s.whyLabel}>Logged waste, a week</span><b className={s.whyFig}>{cvMoney(Math.round(U.wasteWeek))}</b><span className={s.small}>Known loss. Shown apart and never counted in the gap.</span></div>
          <div className={s.whyBox}><span className={s.whyLabel}>Items right on</span><b className={s.whyFig}>{U.rows.length - U.flagged.length} of {U.rows.length}</b><span className={s.small}>Inside the allowance, where a count can’t tell a real gap from counting error.</span></div>
        </div>
        <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Scrollable table">
          <table className="cv-table">
            <thead><tr><th>Item</th><th>Goes into</th><th className="r">Should have used</th><th className="r">Used</th><th className="r">Logged waste</th><th className="r">Not explained</th><th className="r">Over</th><th className="r">Cost each</th><th className="r">4-week cost</th></tr></thead>
            <tbody>
              {U.rows.map((r) => (
                <tr key={r.item}>
                  <td style={{ fontWeight: 600 }}>{r.label}{r.counted && <span className="cv-xs cv-faint"> · counted by hand</span>}</td>
                  <td className="cv-small cv-muted">{r.why}</td>
                  <td className="r">{num(r.theo)} {r.unit}</td>
                  <td className="r">{num(r.actual)} {r.unit}</td>
                  <td className="r">{r.waste ? `${num(r.waste)} ${r.unit}` : '—'}</td>
                  <td className="r">{num(r.unexplained)} {r.unit}</td>
                  <td className={`r ${r.flag ? 'cv-down' : ''}`}>{(r.pct * 100).toFixed(1)}%</td>
                  <td className="r">{cvMoney(r.cost, { cents: true })}</td>
                  <td className="r">{cvMoney(Math.round(r.dollars))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Playbook
          tell={top ? `We're going through about ${Math.round(top.unexplained)} more ${unitWord(top.unit)} of ${top.label.toLowerCase()} a month than what we sold needs. That's heavy portions, trim waste, or items nobody rang in. A count and a waste log this week will tell us which.` : 'What we use matches what we sell, inside the counting error. Keep logging waste so it stays that way.'}
          fix="A count on the flagged items, a waste log on the line, a portion scale where plates run heavy, and measured pour spouts at the bar."
          check="Weekly counts give a starting gap with a known error. If the gap stays inside the allowance for 6 weeks, the low end of the change counts as saved." />
        <Notes>
          <li>What you should have used comes from {CV_D.room.fromToast ? 'your Toast plates sold' : 'the plates and drinks sold'} and your recipes. The gap is estimated, never called saved.</li>
          {CV_D.inputs.counts && <li>Counts entered by hand {CV_D.inputs.counts.date}: {CV_D.inputs.counts.n} item{CV_D.inputs.counts.n === 1 ? '' : 's'}{CV_D.inputs.waste ? `, plus ${CV_D.inputs.waste.n} waste entries` : ''}.</li>}
          {sampleCounts && <li>Your POS doesn’t count stock, so these counts are the sample’s. Your plates sold are real, but a gap needs your own count.</li>}
          {flagged.some((r) => /salmon/i.test(r.item)) && CV_D.proofs.some((p) => /salmon/i.test(p.id)) && <li>A salmon gap and a salmon plate-cost test share the same dollars. Whichever is proven first claims them; the other can’t.</li>}
        </Notes>
      </SeeWhy>
    </LeverPage>
  );
}

export { CvInventory };
