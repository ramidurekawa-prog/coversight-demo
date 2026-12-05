'use client';

import * as React from 'react';
import { CV_D, CV_ROOM, Money, cvMoney, useCv } from '../core';
import { useEngine } from '../../engine';
import { AllGood, Bars, BigFig, Call, Key, LeverPage, Notes, Seg, leverStyles as s, useLevers } from '../lever';
import { PackUse } from '../packaging';

/* ================================================================ Food & drink used
 * What the plates and pours you sold should have used, against what actually
 * left the walk-in and the bar. The figure is the Lever Check card's for the
 * side in view (Food used, or Bar & drinks). Logged waste is explained loss,
 * kept apart and never counted in the gap. */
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
  const side = cat === 'Bar' ? bar : food;
  const fix = food?.fix;
  const sampleCounts = CV_D.room.fromToast && !CV_D.inputs.counts;
  const title = food?.bad?.text || bar?.bad?.text || 'What you used matches what you sold';
  const plain = (r) => r.label.replace(/\s*\(.*\)$/, '').split(',')[0];

  // A count still saving can change the gap: the action waits for it to land (#41).
  const eng = useEngine();
  const countSaving = eng.saving && eng.log?.[0]?.kind === 'counts' ? 'Your latest count is still saving. The gap updates when it lands.' : null;
  return (
    <LeverPage name="Food & drink used" lever={food} title={title}
      call={fix
        ? <Call page="inventory" feeds={['Inventory counts', 'Invoices', 'Toast']} hold={countSaving} fix={fix} title={fix.title} line="More left the shelf than you sold. A count shows if it’s portions or waste." cta="Approve the count" />
        : !U.rows.length
          // No counts yet is not "nothing missing": it is nothing measured (#39).
          ? <Call page="inventory" title="Count your top items once to start" line="Until something is counted, what left the shelf can’t be checked against what you sold." cta="Enter a count" icon="ClipboardList" onAct={() => cv.go('inputs', { kind: 'counts' })} />
        : top
          ? <Call page="inventory" title={`Count ${plain(top).toLowerCase()} this week`} line={`About ${num(top.unexplained)} ${unitWord(top.unit)} more left the shelf than you sold.`} cta="Enter a count" icon="ClipboardList" onAct={() => cv.go('inputs', { kind: 'counts' })} />
          : <AllGood title="Nothing is going missing" line={`Every counted item is right on at ${CV_ROOM.short}.`} />}
      picTitle="Used more than you sold" picSub="Last 4 weeks, what left the shelf against what you sold"
      picture={<>
        {hasBar && <Seg value={cat} onChange={setCat} label="Kitchen or bar" options={[['Kitchen', 'Kitchen', 'ChefHat'], ['Bar', 'Bar', 'Wine']]} />}
        {side?.big && <BigFig value={side.big.value} label={side.big.value === 'All good' ? side.big.label : cat === 'Bar' ? 'of drinks poured, not sold' : 'of food used, not sold'} claim={side.big.claim} tone={side.big.value === 'All good' ? 'good' : 'bad'} />}
        <Bars label={`${cat}: how much more was used than sold`}
          rows={shown.map((r) => ({ key: r.item, label: plain(r), frac: Math.max(0, r.pct) / max, tick: r.tol / max, tickLabel: `Allowance ${(r.tol * 100).toFixed(0)}%`, text: `${(r.pct * 100).toFixed(0)}% over`, tone: r.flag ? 'bad' : 'good' }))} />
        <Key items={[['ok', 'Right on'], ['bad', 'Too much used'], ['tick', `Allowance for counting (${cat === 'Bar' ? '4' : '3'}%)`]]} />
      </>}
      detailHint="Every item, logged waste, how it’s worked out">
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
      <PackUse compact />
      <Notes>
        {top && <li>{top.label}: {num(top.unexplained)} {top.unit} more than what you sold needed ({top.why}), {cvMoney(Math.round(top.dollars))} in 4 weeks at the current invoice price.</li>}
        <li>Past the allowance, kitchen and bar together: <Money id="usage-week">{cvMoney(Math.round(U.week))}</Money> a week, estimated. Inside the allowance a count can’t tell a real gap from counting error.</li>
        {U.wasteWeek > 0 && <li>Logged waste explains {cvMoney(Math.round(U.wasteWeek))} a week. It’s known loss, so it’s kept apart and never counted in the gap.</li>}
        <li>What you should have used comes from {CV_D.room.fromToast ? 'your Toast plates sold' : 'the plates and drinks sold'} and your recipes. If the gap stays inside the allowance for 6 weeks, the low end of the change counts as saved.</li>
        {CV_D.inputs.counts && <li>Counts entered by hand {CV_D.inputs.counts.date}: {CV_D.inputs.counts.n} item{CV_D.inputs.counts.n === 1 ? '' : 's'}{CV_D.inputs.waste ? `, plus ${CV_D.inputs.waste.n} waste entries` : ''}.</li>}
        {sampleCounts && <li>Your POS doesn’t count stock, so these counts are the sample’s. Your plates sold are real, but a gap needs your own count.</li>}
        {flagged.some((r) => /salmon/i.test(r.item)) && CV_D.proofs.some((p) => /salmon/i.test(p.id)) && <li>A salmon gap and a salmon plate-cost test share the same dollars. Whichever is proven first claims them.</li>}
        <li><button type="button" className="cv-link" onClick={() => cv.go('inputs', { kind: 'counts' })}>Enter a count</button> · <button type="button" className="cv-link" onClick={() => cv.go('inputs', { kind: 'waste' })}>Log waste</button></li>
      </Notes>
    </LeverPage>
  );
}

export { CvInventory };
