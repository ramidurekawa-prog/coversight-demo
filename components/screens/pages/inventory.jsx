'use client';

import * as React from 'react';
import { CV_D, CV_ROOM, Money, cvMoney, useCv } from '../core';
import { useEngine } from '../../engine';
import { AllGood, Bars, BigFig, Call, Key, LeverPage, Notes, Seg, leverStyles as s, useLevers } from '../lever';
import { PackUse } from '../packaging';
import { StockNow } from '../ops';
import { Held, useHold, useRole } from '../states';
import { can } from '../../../lib/auth/roles.js';
import { PROOF_NOTE, inventoryView, plainLabel, sideOf } from '../../../lib/data/page/inventory.js';

/* ================================================================ Food & drink used
 * What the plates and pours you sold should have used, against what actually
 * left the walk-in and the bar. The figure is the Lever Check card's for the
 * side in view (Food used, or Bar & drinks). Logged waste is explained loss,
 * kept apart and never counted in the gap. Everything else the page draws is
 * read by lib/data/page/inventory.js. */
const num = (v) => (+v.toFixed(1)).toLocaleString('en-US');
const unitWord = (u) => (u === 'oz' ? 'ounces' : u === 'lb' ? 'pounds' : u === 'each' ? 'items' : `${u}s`);

/** The call for a role that reads the page but does not act on the room (the accountant): what is asked, and who does it. */
function ReadCall({ title, line }) {
  return (
    <div className={s.call}>
      <span className={s.over}>The one thing to do</span>
      <h4 className={s.callTitle}>{title}</h4>
      {line && <p className={s.body}>{line}</p>}
      <p className={s.body}>A manager enters counts and approves this. Your role reads it.</p>
    </div>
  );
}

function CvInventory() {
  const cv = useCv();
  const levers = useLevers();
  const food = levers('inventory');
  const bar = levers('bar');
  const role = useRole();
  /* Counts and approvals are the room's work (POST /api/tasks takes the same roles): the accountant reads. */
  const canWrite = role != null && can(role, 'room.write');
  const [pick, setPick] = React.useState(null);
  React.useEffect(() => { setPick(null); }, [CV_D.id]);
  const v = inventoryView(CV_D, pick);
  const { top, cat } = v;
  const side = cat === 'Bar' ? bar : food;
  const fix = food?.fix || bar?.fix;
  /* A room that counted only its bar has no kitchen side: the page opens on the bar's card, not "add an inventory count". */
  const lever = food?.status === 'nodata' && bar && bar.status !== 'nodata' ? bar : food;
  /* The figures rest on the last refresh: when it failed, say so even where there is no button to hold. */
  const stale = useHold(null);
  /* The answer names the worst item's side first, so the headline and the side the page opens on agree. */
  const lead = top && sideOf(top) === 'Bar' ? [bar, food] : [food, bar];
  const title = lead[0]?.bad?.text || lead[1]?.bad?.text || 'What you used matches what you sold';

  // A count still saving can change the gap: the action waits for it to land (#41).
  const eng = useEngine();
  const countSaving = eng.saving && eng.log?.[0]?.kind === 'counts' ? 'Your latest count is still saving. The gap updates when it lands.' : null;
  const enterCount = () => cv.go('inputs', { kind: 'counts' });
  const ask = fix
    ? { title: fix.title, line: 'More left the shelf than you sold. A count shows if it’s portions or waste.' }
    : !v.rows.length
      ? { title: 'Count your top items once to start', line: 'Until something is counted, what left the shelf can’t be checked against what you sold.' }
      : top ? { title: `Count ${plainLabel(top).toLowerCase()} this week`, line: `About ${num(top.unexplained)} ${unitWord(top.unit)} more left the shelf than you sold.` } : null;
  return (
    <LeverPage name="Food & drink used" page="inventory" lever={lever} title={title}
      call={!ask
        ? <><AllGood title="Nothing is going missing" line={`Every counted item is right on at ${CV_ROOM.short}.`} /><Held reason={stale} /></>
        : !canWrite
          ? <><ReadCall title={ask.title} line={ask.line} /><Held reason={stale} /></>
          : fix
            ? <Call page="inventory" feeds={['Inventory counts', 'Invoices', 'Toast']} hold={countSaving} fix={fix} title={ask.title} line={ask.line} cta="Approve the count" />
            // No counts yet is not "nothing missing": it is nothing measured (#39).
            : <Call page="inventory" title={ask.title} line={ask.line} cta="Enter a count" icon="ClipboardList" onAct={enterCount} />}
      picTitle="Used more than you sold" picSub="Last 4 weeks, what left the shelf against what you sold"
      picture={<>
        {v.both && <Seg value={cat} onChange={setPick} label="Kitchen or bar" options={[['Kitchen', 'Kitchen', 'ChefHat'], ['Bar', 'Bar', 'Wine']]} />}
        {side?.big && <BigFig value={side.big.value} label={side.big.value === 'All good' ? side.big.label : cat === 'Bar' ? 'of drinks poured, not sold' : 'of food used, not sold'} claim={side.big.claim} tone={side.big.value === 'All good' ? 'good' : 'bad'} />}
        <Bars label={`${cat}: how much more was used than sold`}
          rows={v.shown} />
        <Key items={[['ok', 'Right on'], ['bad', 'Too much used'], ['tick', `Allowance for counting (${v.allowance})`]]} />
        {/* No lever test measures usage: unless a test is already shown as handled (the sample's story), say so here. */}
        {!lever?.handled && <p className="cv-small cv-muted">{PROOF_NOTE}</p>}
      </>}
      after={<StockNow />}
      detailHint="Every item, logged waste, how it’s worked out">
      <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Scrollable table">
        <table className="cv-table">
          <thead><tr><th>Item</th><th>Where</th><th>Goes into</th><th className="r">Should have used</th><th className="r">Bought</th><th className="r">Used</th><th className="r">Logged waste</th><th className="r">Not explained</th><th className="r">Over</th><th className="r">Cost each</th><th className="r">4-week cost</th></tr></thead>
          <tbody>
            {v.rows.map((r) => (
              <tr key={r.item}>
                <td style={{ fontWeight: 600 }}>{r.label}{r.counted && <span className="cv-xs cv-faint"> · counted by hand</span>}</td>
                <td className="cv-small cv-muted">{sideOf(r)}</td>
                <td className="cv-small cv-muted">{r.why}</td>
                <td className="r">{num(r.theo)} {r.unit}</td>
                <td className="r">{r.received != null ? `${num(r.received)} ${r.unit}` : '—'}</td>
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
        {/* Bought and used differ by what the shelf gained or lost (teardown P2-17): say it, so the two never look unexplained. */}
        <li>Used is what was on the shelf at the start, plus what was bought, less what was left at the end.{v.rows.filter((r) => r.received > 0 && r.close != null && r.open != null && Math.abs(r.close - r.open) >= 0.1 * r.received).slice(0, 2).map((r) => ` ${r.label}: bought ${num(r.received)} ${r.unit}, and ${num(Math.abs(r.close - r.open))} ${r.unit} ${r.close > r.open ? 'more' : 'less'} on the shelf at the end than at the start.`).join('')}</li>
        {top && <li>{top.label}: {num(top.unexplained)} {top.unit} more than what you sold needed ({top.why}), {cvMoney(Math.round(top.dollars))} in 4 weeks at the current invoice price.</li>}
        <li>Past the allowance, kitchen and bar together: <Money id="usage-week">{cvMoney(Math.round(v.week))}</Money> a week, estimated. Inside the allowance a count can’t tell a real gap from counting error.</li>
        {v.wasteWeek > 0 && <li>Logged waste explains {cvMoney(Math.round(v.wasteWeek))} a week. It’s known loss, so it’s kept apart and never counted in the gap.</li>}
        <li>{v.expectedFrom === 'typed'
          ? 'What you should have used is the expected use you entered with each count.'
          : `What you should have used comes from ${CV_D.room.fromToast ? 'your Toast plates sold' : 'the plates and drinks sold'} and your recipes${v.expectedFrom === 'both' ? ', or the expected use you entered for items you added' : ''}.`}</li>
        {CV_D.inputs.counts && <li>Counts entered by hand {CV_D.inputs.counts.date}: {CV_D.inputs.counts.n} item{CV_D.inputs.counts.n === 1 ? '' : 's'}{CV_D.inputs.waste ? `, plus ${CV_D.inputs.waste.n} waste entries` : ''}.</li>}
        {v.sampleCounts && <li>Your POS doesn’t count stock, so these counts are the sample’s. Your plates sold are real, but a gap needs your own count.</li>}
        {v.flagged.some((r) => /salmon/i.test(r.item)) && CV_D.proofs.some((p) => /salmon/i.test(p.id)) && <li>A salmon gap and a salmon plate-cost test share the same dollars. Whichever is proven first claims them.</li>}
        {canWrite && <li><button type="button" className="cv-link" onClick={enterCount}>Enter a count</button> · <button type="button" className="cv-link" onClick={() => cv.go('inputs', { kind: 'waste' })}>Log waste</button></li>}
      </Notes>
    </LeverPage>
  );
}

export { CvInventory };
