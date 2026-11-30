'use client';

import * as React from 'react';
import { Icon } from '../../kit';
import { engine, useEngine } from '../../engine';
import { useCv, cvMoney, CV_D, CV_DS, CV_ROOM, CV_INVOICES, CV_PRICE_LEG, CV_MIX_LEG, Money, cvScale } from '../core';
import { fixTask } from '../../../lib/data/page/summary.js';
import { AllGood, Bars, Chip, LeverPage, MoveCard, Notes, Seg, SeeWhy, leverStyles as s, useLevers } from '../lever';

/* ================================================================ Supplier prices
 * Every invoice line split into the part the supplier did (the price) and the
 * part you did (how much you bought). The two add up to the total by
 * construction, so this needs no model. The headline is the Lever Check
 * card's; the one move is the email asking for the old price back. */

/** The email for one supplier's increase: the numbers from the invoices, ready to send. */
function vendorEmail(r) {
  const room = CV_ROOM.name;
  return {
    vendor: r.vendor,
    subject: `${r.item}: price increase on our last invoices`,
    body: `Hi ${r.vendor} team,\n\nOn our recent invoices for ${room}, ${r.item} went from $${r.p0.toFixed(2)} to $${r.p1.toFixed(2)} per ${r.unit} (up ${r.pct.toFixed(1)}%). We buy about ${Math.round(r.q1)} ${r.unit} a month.\n\nCan you take us back toward the earlier price, or tell us what changed and what volume would get it there? We'd like to keep ordering from you.\n\nThanks,\n${CV_ROOM.gm || 'Purchasing'}, ${room}`,
  };
}

/** Before, the suppliers' part, your part, after: the four bars always add up. */
function Bridge({ before, after }) {
  const W = 620, H = 220, P = { l: 12, r: 12, t: 24, b: 36 };
  const hi = Math.max(before + Math.max(0, CV_PRICE_LEG), after) * 1.1;
  const y = cvScale(0, hi, H - P.b, P.t);
  const steps = [
    { k: 'The 4 weeks before', a: 0, b: before, c: 'var(--fg-3)' },
    { k: 'Supplier prices', a: before, b: before + CV_PRICE_LEG, c: CV_PRICE_LEG > 0 ? 'var(--error-600)' : 'var(--success-600)' },
    { k: 'What you bought', a: before + CV_PRICE_LEG, b: after, c: CV_MIX_LEG > 0 ? 'var(--error-600)' : 'var(--success-600)' },
    { k: 'The last 4 weeks', a: 0, b: after, c: 'var(--fg-3)' },
  ];
  const bw = (W - P.l - P.r) / steps.length;
  return (
    <svg className="cv-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Spend went from ${cvMoney(Math.round(before))} to ${cvMoney(Math.round(after))}: supplier prices ${cvMoney(Math.round(CV_PRICE_LEG), { sign: true })}, what you bought ${cvMoney(Math.round(CV_MIX_LEG), { sign: true })}.`}>
      {steps.map((st, i) => {
        const top = Math.max(st.a, st.b), bot = Math.min(st.a, st.b);
        const x0 = P.l + i * bw + bw * 0.2, w = bw * 0.6;
        const val = i === 0 ? before : i === 3 ? after : st.b - st.a;
        return (
          <g key={st.k}>
            <rect x={x0} y={y(top)} width={w} height={Math.max(2, y(bot) - y(top))} rx="4" fill={st.c} />
            <text x={x0 + w / 2} y={y(top) - 6} textAnchor="middle" style={{ fill: 'var(--fg-1)', fontWeight: 700, fontSize: 15 }}>{i === 0 || i === 3 ? cvMoney(Math.round(val)) : cvMoney(Math.round(val), { sign: true })}</text>
            <text x={x0 + w / 2} y={H - 12} textAnchor="middle" style={{ fill: 'var(--fg-2)', fontWeight: 600, fontSize: 13 }}>{st.k}</text>
          </g>
        );
      })}
    </svg>
  );
}

function CvPurchasing() {
  const cv = useCv();
  const eng = useEngine();
  const lever = useLevers()('purchasing');
  const [view, setView] = React.useState('who');
  const [open, setOpen] = React.useState(false);
  const before = CV_INVOICES.reduce((t, r) => t + r.p0 * r.q0, 0);
  const after = CV_INVOICES.reduce((t, r) => t + r.p1 * r.q1, 0);
  const rows = [...CV_INVOICES].sort((a, b) => b.priceLeg - a.priceLeg);
  const risers = rows.filter((r) => r.priceLeg > 0.5);
  const calls = risers.slice(0, 2);
  const drafts = calls.map(vendorEmail);
  const top = risers[0];
  const max = Math.max(1, ...risers.map((r) => r.priceLeg));
  const fix = lever?.fix;
  const names = [...new Set(calls.map((r) => r.vendor))];
  const rooms = Object.keys(CV_DS.rooms).length;
  const sampleLines = CV_D.room.fromToast && !CV_D.inputs.invoices;

  const draft = async () => {
    setOpen(true);
    if (eng.mode === 'server') await Promise.all(drafts.map((d) => engine.draftEmail({ kind: 'vendor', subject: d.subject, body: d.body }).catch(() => null)));
    if (fix) { const t = fixTask(fix); await engine.createTask(t.approvalId, { title: t.title, system: t.system || 'Coversight', diff: t.diff }); }
    cv.toast(`${drafts.length === 1 ? 'Email' : 'Emails'} ready for ${names.join(' and ')}. Open ${drafts.length === 1 ? 'it' : 'each'} in your email to send. It’s on Today until the next invoices show the price.`);
  };

  const raised = CV_D.inv.byVendor.filter((v) => v.leg > 0.5);
  const title = !raised.length ? 'Supplier prices held steady these 4 weeks'
    : raised.length === 1 ? `${raised[0].vendor} raised their prices`
    : `${raised[0].vendor} and ${raised.length - 1} other supplier${raised.length === 2 ? '' : 's'} raised their prices`;
  return (
    <LeverPage name="Supplier prices" lever={lever} title={title}
      chips={<>
        {lever?.good && <Chip tone="good" icon="CircleCheck">{lever.good.text}</Chip>}
        {sampleLines && <Chip tone="warn" icon="FileSpreadsheet">Sample invoice lines until you add your own</Chip>}
      </>}
      move={calls.length ? (
        <MoveCard page="purchasing" fix={fix || null} title={`Ask ${names.join(' and ')} for the old price back`}
          why={`${calls.map((r) => `${r.item} went up ${r.pct.toFixed(1)}%`).join(' and ')}. The emails are written from your invoices; you only have to send them.`}
          aim="The stake assumes about 60% of an increase comes back. It only counts once the next invoices show the lower price."
          cta={drafts.length === 1 ? 'Write the email' : `Write ${drafts.length === 2 ? 'both' : 'the'} emails`} icon="Mail" onAct={draft}>
          {(done) => (done || open) && (
            <div className={s.drafts}>
              {drafts.map((d) => (
                <details key={d.vendor} className={s.draft}>
                  <summary>{d.vendor}: {d.subject}</summary>
                  <pre>{d.body}</pre>
                  <a className="btn btn-secondary btn-sm" href={`mailto:?subject=${encodeURIComponent(d.subject)}&body=${encodeURIComponent(d.body)}`}><Icon name="Mail" size={14} /> Open in your email</a>
                </details>
              ))}
              <span className={s.small}>These open in your own email, so you choose who they go to.</span>
            </div>
          )}
        </MoveCard>
      ) : (
        <AllGood title="No supplier raised a price" body="Every invoice line is at or under the price from 4 weeks ago. The same check runs on each new invoice." />
      )}
      picture={<>
        <div className={s.picHead}>
          <Seg value={view} onChange={setView} options={[['who', 'What went up', 'Truck'], ['bridge', 'Where the money went', 'ChartColumn']]} />
          <span className={s.small}>Last 4 weeks against the 4 before</span>
        </div>
        {view === 'who' ? (
          <>
            <p className={s.picLead}>{top ? <><b className={s.badWord}>{top.vendor}</b> raised {top.item.toLowerCase()} {top.pct.toFixed(1)}%: {cvMoney(top.p0, { cents: true })} to {cvMoney(top.p1, { cents: true })} per {top.unit}.</> : <><b className={s.okWord}>Nothing went up.</b></>}</p>
            <Bars label="Extra paid because the price went up, by item"
              rows={risers.slice(0, 5).map((r) => ({ key: r.item, label: r.item, sub: `${r.vendor} · up ${r.pct.toFixed(1)}%`, frac: r.priceLeg / max, text: cvMoney(Math.round(r.priceLeg), { sign: true }), tone: 'bad' }))}
              note={risers.length > 5 ? `The 5 biggest of ${risers.length} items that went up. Dollars are the extra paid in 4 weeks at the new price.` : 'Dollars are the extra paid in 4 weeks at the new price.'} />
          </>
        ) : (
          <>
            <p className={s.picLead}>Suppliers added <Money id="price-leg"><b>{cvMoney(Math.round(CV_PRICE_LEG))}</b></Money>. {CV_MIX_LEG < 0 ? `You bought a little less, which took off ${cvMoney(Math.round(-CV_MIX_LEG))}.` : `You bought a little more, which added ${cvMoney(Math.round(CV_MIX_LEG))}.`}</p>
            <Bridge before={before} after={after} />
          </>
        )}
      </>}>
      <SeeWhy hint={`All ${CV_INVOICES.length} invoice lines, the suppliers’ part and yours`}>
        <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Scrollable table" style={{ maxHeight: 460, overflowY: 'auto' }}>
          <table className="cv-table">
            <thead><tr><th>Item</th><th>Supplier</th><th className="r">Price before</th><th className="r">Now</th><th className="r">Change</th><th className="r">Supplier’s part</th><th className="r">Your part</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.item}>
                  <td style={{ fontWeight: 600 }}>{r.item} <span className="cv-xs cv-faint">per {r.unit}</span></td>
                  <td>{r.vendor}</td>
                  <td className="r">{cvMoney(r.p0, { cents: true })}</td>
                  <td className="r">{cvMoney(r.p1, { cents: true })}</td>
                  <td className={`r ${r.pct > 0.05 ? 'cv-down' : r.pct < -0.05 ? 'cv-up' : ''}`}>{Math.abs(r.pct) < 0.05 ? '−' : (r.pct > 0 ? '▲ ' : '▼ ') + Math.abs(r.pct).toFixed(1) + '%'}</td>
                  <td className="r">{cvMoney(Math.round(r.priceLeg), { sign: true })}</td>
                  <td className="r">{cvMoney(Math.round(r.mixLeg), { sign: true })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Notes>
          <li>Unmarked numbers come from your own invoices: {CV_INVOICES.length} lines from {new Set(CV_INVOICES.map((r) => r.vendor)).size} suppliers.</li>
          <li>The supplier’s part is the price change on what you bought. Your part is buying more or less at the old price. The two always add up to the total.</li>
          {rooms > 1 && <li>Supplier prices are usually one contract for the whole group, so the same increases land in your other rooms. Switch rooms at the top to see each one’s share.</li>}
          <li>{sampleLines ? 'Your POS doesn’t carry invoices, so these lines are the sample’s, scaled to your sales. ' : 'New invoices? '}<button className="cv-link" onClick={() => cv.go('inputs', { kind: 'invoices' })}>Add invoice lines</button></li>
        </Notes>
      </SeeWhy>
    </LeverPage>
  );
}

export { CvPurchasing };
