'use client';

import { Failed, TaskFailed, useTaskAdd } from '../states';
import * as React from 'react';
import { Icon } from '../../kit';
import { engine, useEngine } from '../../engine';
import { useCv, cvMoney, CV_D, CV_ROOM, CV_INVOICES, CV_PRICE_LEG, CV_MIX_LEG, Money, cvScale } from '../core';
import { fixTask } from '../../../lib/data/page/summary.js';
import { VENDOR_WIN_BACK } from '../../../lib/data/model';
import { AllGood, Bars, BigFig, Call, Key, LeverPage, Notes, leverStyles as s, useLevers } from '../lever';
import { PackPrices } from '../packaging';
import { DeliveryCheck } from '../receiving';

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
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => { setOpen(false); }, [CV_D.id]);
  const before = CV_INVOICES.reduce((t, r) => t + r.p0 * r.q0, 0);
  const after = CV_INVOICES.reduce((t, r) => t + r.p1 * r.q1, 0);
  const rows = [...CV_INVOICES].sort((a, b) => b.priceLeg - a.priceLeg);
  const risers = rows.filter((r) => r.priceLeg > 0.5);
  const calls = risers.slice(0, 2);
  const drafts = calls.map(vendorEmail);
  const max = Math.max(1, ...risers.map((r) => r.priceLeg));
  const fix = lever?.fix;
  const names = [...new Set(calls.map((r) => r.vendor))];
  const sampleLines = CV_D.room.fromToast && !CV_D.inputs.invoices;

  const adding = useTaskAdd();
  const [outboxErr, setOutboxErr] = React.useState(/** @type {string | null} */ (null));
  const draft = async () => {
    setOpen(true);
    setOutboxErr(null);
    // Each email is shown below either way; one that didn't reach the outbox, or a follow-up that didn't reach Today, says so (#37).
    if (eng.mode === 'server') {
      const sent = await Promise.all(drafts.map((d) => engine.draftEmail({ kind: 'vendor', subject: d.subject, body: d.body }).then(() => null, (err) => err?.message || 'No connection.')));
      const err = sent.find(Boolean);
      if (err) setOutboxErr(err);
    }
    if (fix) { const t = fixTask(fix); await adding.add(t.approvalId, { title: t.title, system: t.system || 'Coversight', diff: t.diff }); }
    cv.toast(`Written. Open ${drafts.length === 1 ? 'it' : 'each one'} below to send from your own email.`);
  };

  const raised = CV_D.inv.byVendor.filter((v) => v.leg > 0.5);
  const title = !raised.length ? 'Supplier prices held steady these 4 weeks'
    : raised.length === 1 ? `${raised[0].vendor} raised their prices`
    : `${raised.length} suppliers raised their prices`;
  const items = calls.map((r) => r.item.split(',')[0].toLowerCase());
  return (
    <LeverPage name="Supplier prices" lever={lever} title={title} after={<DeliveryCheck />}
      call={calls.length
        ? <Call page="purchasing" feeds={['Invoices']} fix={fix || null} title={`Ask for the old price back on ${items.join(' and ')}`}
            line={`The ${drafts.length === 1 ? 'email is' : 'emails are'} already written from your invoices. You just send ${drafts.length === 1 ? 'it' : 'them'}.`}
            cta={drafts.length === 1 ? 'Write the email' : 'Write both emails'} icon="Mail" onAct={draft}
            after={open && (
              <div className={s.drafts}>
                {outboxErr && <Failed what="the emails to your outbox" save error={outboxErr} kept="They’re written below: send them from your own email." onRetry={draft} />}
                <TaskFailed t={adding} what="the follow-up to Today" />
                {drafts.map((d) => (
                  <details key={d.vendor} className={s.draft}>
                    <summary>To {d.vendor}: {d.subject}</summary>
                    <pre>{d.body}</pre>
                    <a className="btn btn-secondary btn-sm" href={`mailto:?subject=${encodeURIComponent(d.subject)}&body=${encodeURIComponent(d.body)}`}><Icon name="Mail" size={14} /> Open in your email</a>
                  </details>
                ))}
              </div>
            )} />
        : <AllGood title="No supplier raised a price" line="The same check runs on every new invoice." />}
      picTitle="What went up" picSub="Extra paid in the last 4 weeks because the price rose"
      picture={<>
        {lever?.big && <BigFig value={lever.big.value} label="extra paid to suppliers in 4 weeks" claim={lever.big.claim} tone={CV_PRICE_LEG > 0.5 ? 'bad' : 'good'} />}
        {risers.length > 0 && <Bars label="Extra paid because the price went up, by item" rows={risers.slice(0, 5).map((r) => ({ key: r.item, label: r.item.split(',')[0], frac: r.priceLeg / max, text: cvMoney(Math.round(r.priceLeg), { sign: true }), tone: 'bad' }))} />}
        {risers.length > 0 && <Key items={[['bad', `Price went up (${Math.min(5, risers.length)} biggest of ${risers.length})`]]} />}
      </>}
      detailHint={`Where the money went, all ${CV_INVOICES.length} invoice lines`}>
      <div>
        <h4 className={s.whyH}>Where the money went</h4>
        <p className={s.small}>Suppliers added <Money id="price-leg"><b>{cvMoney(Math.round(CV_PRICE_LEG))}</b></Money>. {CV_MIX_LEG < 0 ? `You bought a little less, which took off ${cvMoney(Math.round(-CV_MIX_LEG))}.` : `You bought a little more, which added ${cvMoney(Math.round(CV_MIX_LEG))}.`}</p>
        <Bridge before={before} after={after} />
      </div>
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
      <PackPrices />
      <Notes>
        {calls.map((r) => <li key={r.item}>{r.vendor}: {r.item} went from {cvMoney(r.p0, { cents: true })} to {cvMoney(r.p1, { cents: true })} per {r.unit} (up {r.pct.toFixed(1)}%).</li>)}
        {fix && <li>What it could add assumes about {Math.round(VENDOR_WIN_BACK * 100)}% of an increase comes back. It only counts once the next invoices show the lower price.</li>}
        <li>The supplier’s part is the price change on what you bought. Your part is buying more or less at the old price. The two always add up to the total.</li>
        <li>{sampleLines ? 'Your POS doesn’t carry invoices, so these lines are the sample’s, scaled to your sales. ' : `${CV_INVOICES.length} invoice lines from ${new Set(CV_INVOICES.map((r) => r.vendor)).size} suppliers. `}<button className="cv-link" onClick={() => cv.go('inputs', { kind: 'invoices' })}>Add invoice lines</button></li>
      </Notes>
    </LeverPage>
  );
}

export { CvPurchasing };
