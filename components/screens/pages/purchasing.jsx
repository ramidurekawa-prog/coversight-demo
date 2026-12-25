'use client';

import { Failed, TaskFailed, useTaskAdd } from '../states';
import * as React from 'react';
import { Icon } from '../../kit';
import { engine, useEngine, useSaved } from '../../engine';
import { useCv, cvMoney, CV_D, Money, cvScale } from '../core';
import { fixTask } from '../../../lib/data/page/summary.js';
import { VENDOR_WIN_BACK } from '../../../lib/data/model';
import { purchasingPage } from '../../../lib/data/page/purchasing.js';
import { AllGood, Bars, BigFig, Call, Key, LeverPage, Notes, leverStyles as s, useLevers } from '../lever';
import { PackPrices } from '../packaging';
import { DeliveryCheck } from '../receiving';
import { creditBook } from '../../../lib/data/receiving';
import { Invoices, InvoicesJump } from '../bills';

/* ================================================================ Supplier prices
 * Every invoice line split into the part the supplier did (the price) and the
 * part you did (how much you bought). The two add up to the total by
 * construction, so this needs no model (lib/data/page/purchasing.js reads it).
 * The headline is the Lever Check card's; the one move is the email asking for
 * the old price back. */

/** Before, the suppliers' part, your part, after: the four bars always add up. */
function Bridge({ before, after, priceLeg, mixLeg }) {
  const W = 620, H = 220, P = { l: 12, r: 12, t: 24, b: 36 };
  const hi = Math.max(before + Math.max(0, priceLeg), after) * 1.1;
  const y = cvScale(0, hi, H - P.b, P.t);
  const steps = [
    { k: 'The 4 weeks before', a: 0, b: before, c: 'var(--fg-3)' },
    { k: 'Supplier prices', a: before, b: before + priceLeg, c: priceLeg > 0 ? 'var(--error-600)' : 'var(--success-600)' },
    { k: 'What you bought', a: before + priceLeg, b: after, c: mixLeg > 0 ? 'var(--error-600)' : 'var(--success-600)' },
    { k: 'The last 4 weeks', a: 0, b: after, c: 'var(--fg-3)' },
  ];
  const bw = (W - P.l - P.r) / steps.length;
  return (
    <svg className="cv-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Spend went from ${cvMoney(Math.round(before))} to ${cvMoney(Math.round(after))}: supplier prices ${cvMoney(Math.round(priceLeg), { sign: true })}, what you bought ${cvMoney(Math.round(mixLeg), { sign: true })}.`}>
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
  const p = purchasingPage(CV_D);
  const { before, after, rows, risers, calls, drafts, sampleLines } = p;
  const fix = lever?.fix;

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

  const { title, items } = p;
  // Money a supplier owes back is something to ask for, like the price emails, so it sits right under them.
  // On a phone it stays below. Once it is all asked for or settled it goes back below the invoices; it never moves while the page is open.
  const [credits] = useSaved('receiving.credits', {});
  const owed = !!CV_D.recv?.lines.length && creditBook(CV_D.recv, credits).open > 0;
  const [owedUp, setOwedUp] = React.useState(owed);
  // Only where the short deliveries fit side by side: on a phone they are three screens, and the camera comes first.
  const [wide, setWide] = React.useState(true);
  React.useEffect(() => {
    const mq = window.matchMedia?.('(min-width: 901px)');
    if (!mq) return undefined;
    const on = () => setWide(mq.matches);
    on(); mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  React.useEffect(() => { setOwedUp(owed); }, [CV_D.id]);
  return (
    <LeverPage name="Supplier prices" lever={lever} title={title} headAction={<InvoicesJump />} after={owedUp && wide ? <><DeliveryCheck /><Invoices /></> : <><Invoices /><DeliveryCheck /></>}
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
      picTitle="What went up" picSub="Because the price rose"
      picture={<>
        {lever?.big && <BigFig value={lever.big.value} label="extra paid to suppliers in 4 weeks" claim={lever.big.claim} tone={p.priceLeg > 0.5 ? 'bad' : 'good'} />}
        {risers.length > 0 && <Bars label="Extra paid because the price went up, by item" rows={p.bars.map((b) => ({ ...b, text: cvMoney(Math.round(b.value), { sign: true }), tone: 'bad' }))} />}
        {risers.length > 0 && <Key items={[['bad', risers.length > p.bars.length ? `Price went up (${p.bars.length} biggest of ${risers.length})` : 'Price went up']]} />}
      </>}
      detailHint={`Where the money went, all ${rows.length} items`}>
      <div>
        <h4 className={s.whyH}>Where the money went</h4>
        <p className={s.small}>Suppliers added <Money id="price-leg"><b>{cvMoney(Math.round(p.priceLeg))}</b></Money>. {p.mixLeg < 0 ? `You bought a little less, which took off ${cvMoney(Math.round(-p.mixLeg))}.` : `You bought a little more, which added ${cvMoney(Math.round(p.mixLeg))}.`}</p>
        <Bridge before={before} after={after} priceLeg={p.priceLeg} mixLeg={p.mixLeg} />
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
        <li>A supplier price can’t be tested like a menu price or a schedule: nothing here counts as saved until a later invoice shows the lower price.</li>
        <li>The supplier’s part is the price change on what you bought. Your part is buying more or less at the old price. The two always add up to the total.</li>
        <li>These are the items you track on invoices, not everything you buy, so their total is smaller than your food cost.</li>
        <li>{sampleLines ? 'Your POS doesn’t carry invoices, so these lines are the sample’s, scaled to your sales. ' : `${rows.length} ${rows.length === 1 ? 'item' : 'items'} from ${p.vendors} ${p.vendors === 1 ? 'supplier' : 'suppliers'}. `}{p.onFile > 0 && `${p.onFile} more ${p.onFile === 1 ? 'has' : 'have'} one price on file so far: add it again with a later date to see if it moved. `}<button className="cv-link" onClick={() => document.getElementById('invoices')?.scrollIntoView({ block: 'start' })}>Add an invoice</button></li>
      </Notes>
    </LeverPage>
  );
}

export { CvPurchasing };
