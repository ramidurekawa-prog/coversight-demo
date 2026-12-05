'use client';

import * as React from 'react';
import { Icon, Button } from '../../kit';
import { useCv, cvMoney, Pill, Callout, PageHead } from '../core';
import { useEngine, useSaved } from '../../engine';
import { GmBonus } from '../brain-ui';
import { CV_DS } from '../core';
import { samplePackage, sampleInvoices } from '../../../lib/data/sample-close.js';
import { can } from '../../../lib/auth/roles.js';
import { groupFetch } from '../../../lib/client/backend.js';
import { AsOf, Failed, Held, SaveState, Waiting, fetchJson, useHold, useLoad } from '../states';

/* ================================================================ Billing */
const $c = (c) => cvMoney(c / 100, { cents: true });
const monthName = (p) => new Date(`${p}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/* A real group's invoices: this month so far, past months, finalize, pricing. */
function BillingReal() {
  const cv = useCv();
  const eng = useEngine();
  const isOwner = can(eng.viewer?.role, 'group.own');
  const read = useLoad(() => fetchJson('/api/billing'), [eng.org?.id]);
  const [invoices, setInvoices] = React.useState(null); // the server's answer to the last action, newer than the read
  React.useEffect(() => { setInvoices(null); }, [read.data]);
  const b = read.data ? { ...read.data, invoices: invoices ?? read.data.invoices } : null;
  const [fail, setFail] = React.useState(/** @type {{ what: string, error: string, again: () => void } | null} */ (null));
  const [busy, setBusy] = React.useState(null);
  const [price, setPrice] = React.useState(null);
  React.useEffect(() => { if (read.data) setPrice({ room: read.data.pricing.perRoomMonthlyCents / 100, fee: read.data.pricing.feePct }); }, [read.data]);
  const [, savePricing] = useSaved('pricing', null, { group: true });
  // Finalizing bills a month for good: never on figures the page couldn't refresh.
  const hold = useHold(read.failed ? 'The invoices couldn’t be refreshed, so these may be out of date. Try again first.' : read.refreshing ? 'Refreshing the invoices.' : null);
  const post = async (path, period, label, what) => {
    if (busy) return;
    setBusy(period); setFail(null);
    const again = () => post(path, period, label, what);
    try {
      const r = await groupFetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ period }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setFail({ what, error: j.error || `The server answered ${r.status}.`, again }); return; }
      setInvoices(j.invoices);
      cv.toast(label);
    } catch (e) {
      setFail({ what, error: e instanceof Error ? e.message : 'No connection.', again });
    } finally { setBusy(null); }
  };
  if (read.loading) return <Waiting what="invoices" lines={4} />;
  if (!b) return <Failed what="invoices" error={read.error} kept="Nothing is finalized or sent until they load." onRetry={read.retry} />;
  const cur = b.invoices.find((i) => i.period === b.current);
  const past = b.invoices.filter((i) => i.period !== b.current);
  const Lines = ({ inv }) => (
    <div className="cv-diff">
      <div className="r h" style={{ gridTemplateColumns: 'minmax(0, 1fr) 140px' }}><span>Line</span><span style={{ textAlign: 'right' }}>Amount</span></div>
      {inv.lines.map((l) => <div key={l.label} className="r" style={{ gridTemplateColumns: 'minmax(0, 1fr) 140px' }}><span>{l.label}</span><span className="now" style={{ textAlign: 'right' }}>{$c(l.cents)}</span></div>)}
      <div className="r" style={{ gridTemplateColumns: 'minmax(0, 1fr) 140px', background: 'var(--surface-sunken)' }}><span style={{ fontWeight: 700 }}>Total</span><span className="now" style={{ textAlign: 'right' }}>{$c(inv.totalCents)}</span></div>
    </div>
  );
  return (
    <>
      {read.failed && <Failed what="the latest invoices" error={read.error} kept="What’s below is from the last good load." onRetry={read.retry} />}
      {fail && <Failed save what={fail.what} error={fail.error} kept="Nothing changed on the invoice." onRetry={fail.again} busy={!!busy} />}
      <Held reason={past.some((i) => i.status !== 'final') && isOwner ? hold : null} />
      <AsOf at={read.at ?? undefined} label="Invoices as of" />
      <div className="cv-grid g-hero">
        {cur && (
          <section className="cv-card">
            <div className="cv-card-head"><span className="cv-h4">{monthName(cur.period)} so far</span><Pill icon="Hourglass">Draft · recalculated live</Pill></div>
            <Lines inv={cur} />
            <span className="cv-small cv-muted">Reconciled savings so far {$c(cur.reconciledCents)}: only tests that passed their 28 days, at the cautious end of what they proved, for the days they stayed proven.</span>
            {cur.accruals.length > 0 && <ul className="cv-ul">{cur.accruals.map((a) => <li key={a.windowId}><Icon name="BadgeCheck" size={14} />{a.title}: {a.days} days, {$c(a.cents)}</li>)}</ul>}
          </section>
        )}
        <section className="cv-card">
          <span className="cv-h4">Pricing</span>
          {price && (
            <div className="cv-col" style={{ gap: 8 }}>
              <label className="cv-row" style={{ gap: 8 }}><span className="cv-small" style={{ width: 160 }}>Per room, per month</span>$<input className="input" type="number" min="0" step="1" style={{ width: 110 }} value={price.room} disabled={!isOwner} onChange={(e) => setPrice({ ...price, room: e.target.value })} aria-label="Price per room per month" /></label>
              <label className="cv-row" style={{ gap: 8 }}><span className="cv-small" style={{ width: 160 }}>Fee on reconciled savings</span><input className="input" type="number" min="0" max="50" step="0.5" style={{ width: 110 }} value={price.fee} disabled={!isOwner} onChange={(e) => setPrice({ ...price, fee: e.target.value })} aria-label="Fee percent" />%</label>
              {isOwner && <span><Button size="sm" variant="secondary" onClick={() => { /* false: held (the last refresh failed) or refused, and the engine says so; nothing is called saved. */ if (savePricing({ perRoomMonthlyCents: Math.round(Number(price.room) * 100), feePct: Number(price.fee) }, 'Pricing changed') === false) return; setTimeout(read.retry, 700); cv.toast('Pricing saved. Drafts recalculate; finalized invoices never change.'); }}>Save pricing</Button></span>}
              <SaveState k="pricing" what="the pricing" group />
              <span className="cv-xs cv-faint">Set at onboarding. Finalized invoices keep the pricing they were issued with.</span>
            </div>
          )}
          {b.stripe ? <Callout icon="CreditCard">Finalized invoices go to Stripe, which emails a pay link. If Stripe is slow or down, the invoice stays final and sending retries on its own.</Callout> : <Callout icon="Info">Stripe isn&apos;t connected, so invoices live here. Add STRIPE_SECRET_KEY in Vercel to send them with a pay link.</Callout>}
        </section>
      </div>
      <section className="cv-card flush">
        <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Invoices">
          <table className="cv-table">
            <thead><tr><th>Month</th><th className="r">Reconciled savings</th><th className="r">Invoice</th><th className="r">You kept, net</th><th>Status</th><th /></tr></thead>
            <tbody>
              {past.length === 0 && <tr><td colSpan={6} className="cv-small cv-muted">No past months yet. Each month is drafted on the 2nd and finalized once your accountant approves the package.</td></tr>}
              {past.map((i) => (
                <tr key={i.id}>
                  <td style={{ fontWeight: 600 }}>{monthName(i.period)}</td>
                  <td className="r">{$c(i.reconciledCents)}</td>
                  <td className="r">{$c(i.totalCents)}</td>
                  <td className={`r ${i.reconciledCents - i.totalCents >= 0 ? 'cv-up' : 'cv-down'}`}>{cvMoney((i.reconciledCents - i.totalCents) / 100, { cents: true, sign: true })}</td>
                  <td>{i.status !== 'final' ? <Pill icon="Hourglass">Draft</Pill>
                    : i.stripeUrl ? <Pill tone="good" icon="BadgeCheck"><a href={i.stripeUrl} target="_blank" rel="noreferrer">Final · pay link</a></Pill>
                    : i.delivery === 'pending' ? <span title={i.deliveryError ?? 'Sending to Stripe'}><Pill icon="Clock">Final · sending{i.deliveryAttempts ? `, try ${i.deliveryAttempts + 1}` : ''}</Pill></span>
                    : i.delivery === 'failed' ? <span title={i.deliveryError ?? ''}><Pill tone="bad" icon="TriangleAlert">Final · Stripe stopped</Pill></span>
                    : <Pill tone="good" icon="BadgeCheck">Final</Pill>}</td>
                  <td>{i.status === 'final' && i.delivery === 'failed' && isOwner && <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => post('/api/billing/retry', i.period, 'Sent to Stripe again.', `the resend for ${monthName(i.period)}`)}>Retry</Button>}
                  {i.status !== 'final' && isOwner && (
                    <span className="cv-row nowrap" style={{ gap: 6 }}>
                      <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => post('/api/billing/draft', i.period, 'Recalculated.', `the recalculation for ${monthName(i.period)}`)}>Recalculate</Button>
                      <Button size="sm" disabled={!!busy || !!hold} onClick={() => post('/api/billing/finalize', i.period, `${monthName(i.period)} finalized.`, `the finalized ${monthName(i.period)} invoice`)}>{busy === i.period ? 'Working…' : 'Finalize'}</Button>
                    </span>
                  )}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <GmBonus />
      <Callout icon="Info">A month finalizes only after your accountant approves its package on the Accountant screen; an open dispute holds it. If a verified saving is later reversed, the fee on any days billed after the reversal comes back as a credit on the next invoice.</Callout>
    </>
  );
}

function CvBilling() {
  const eng = useEngine();
  /* A real group's invoices are for the roles that read the books (lib/auth/roles.js); anyone else gets the sample's story, as the server would refuse them. */
  if (eng.mode === 'server' && eng.org && !eng.org.sample && can(eng.viewer?.role, 'books.view')) {
    return (
      <div className="cv-page">
        <PageHead over={`Billing · ${eng.org.name}`} q="What did we charge, and on what?"
          sub="The subscription, plus a fee on reconciled savings only: tests that passed, at their cautious lower bound. Never on an estimate." />
        <BillingReal />
      </div>
    );
  }
  return <CvBillingSample />;
}

function CvBillingSample() {
  /* Computed from the sample's packets and its September books (lib/data/sample-close.js), at the standard pricing. */
  const inv = sampleInvoices(CV_DS, ['2026-07', '2026-08', '2026-09']);
  const months = inv.map((m) => [monthName(m.period).split(' ')[0], m.reconciled]);
  const cur = inv[inv.length - 1];
  const fee = cur.feePct / 100;
  const sub = cur.sub;
  const sept = cur.reconciled;
  const total = sub + sept * fee;
  const pk = samplePackage(CV_DS, '2026-09');
  const back = pk.reversed[0];
  const behind = inv.filter((m) => m.kept < 0).map((m) => monthName(m.period).split(' ')[0]);
  return (
    <div className="cv-page">
      <PageHead over="Billing · Rosewood Restaurant Group" q={sept - total >= 0 ? <>September: you came out <span className="cv-up">{cvMoney(sept - total, { cents: true })} ahead</span></> : "What did we charge, and on what?"}
        sub="The fee is charged on reconciled savings: the lesser of our measured lower bound and what your books show. Never on an estimate, never on a point estimate." />
      <Callout tone="warn" icon="FlaskConical">The sample group&apos;s billing story: {cvMoney(cur.perRoom)} per room per month, plus {cur.feePct}% of reconciled savings. Your own group&apos;s invoices are computed from its own verified tests.</Callout>
      <div className="cv-grid g-hero">
        <section className="cv-card">
          <div className="cv-card-head"><span className="cv-h4">September invoice</span>{pk.approvedOn && <Pill tone="good" icon="BadgeCheck">Package approved {new Date(`${pk.approvedOn}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}</Pill>}</div>
          <div className="cv-diff">
            <div className="r h" style={{ gridTemplateColumns: "minmax(0, 1fr) 140px" }}><span>Line</span><span style={{ textAlign: "right" }}>Amount</span></div>
            {[[`Subscription, ${cur.rooms} rooms × ${cvMoney(cur.perRoom)}`, sub], [`Performance fee, ${cur.feePct}% × ${cvMoney(sept)} reconciled`, sept * fee], ["Credits", 0]].map(([k, v]) => (
              <div key={k} className="r" style={{ gridTemplateColumns: "minmax(0, 1fr) 140px" }}><span>{k}</span><span className="now" style={{ textAlign: "right" }}>{cvMoney(v, { cents: true })}</span></div>
            ))}
            <div className="r" style={{ gridTemplateColumns: "minmax(0, 1fr) 140px", background: "var(--surface-sunken)" }}><span style={{ fontWeight: 700 }}>Total</span><span className="now" style={{ textAlign: "right" }}>{cvMoney(total, { cents: true })}</span></div>
          </div>
          <span className="cv-small cv-muted">Reconciled savings ({cvMoney(sept)}) minus everything billed ({cvMoney(total, { cents: true })}) leaves you {cvMoney(sept - total, { cents: true })} ahead this month.</span>
        </section>
        <section className="cv-card">
          <span className="cv-h4">Credits and reversals</span>
          {back && <Callout icon="Undo2">{back.room}&apos;s {back.claim.charAt(0).toLowerCase() + back.claim.slice(1)} was {back.held.replace(/^Reversed/, 'reversed on')}, before that month was invoiced. Its {cvMoney(back.removed)} was removed first, so no fee was ever charged on it.</Callout>}
          <span className="cv-small cv-muted">If a reversal lands after we've invoiced, the fee on it comes back as a credit on the next invoice, with the reason.</span>
        </section>
      </div>
      <section className="cv-card flush">
        <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Scrollable table">
          <table className="cv-table">
            <thead><tr><th>Month</th><th className="r">Reconciled savings</th><th className="r">Subscription</th><th className="r">Performance fee</th><th className="r">You kept, net</th></tr></thead>
            <tbody>
              {months.map(([m, r]) => (
                <tr key={m}><td style={{ fontWeight: 600 }}>{m}</td><td className="r">{cvMoney(r)}</td><td className="r">{cvMoney(sub)}</td><td className="r">{cvMoney(r * fee, { cents: true })}</td><td className={`r ${r - sub - r * fee >= 0 ? "cv-up" : "cv-down"}`}>{cvMoney(r - sub - r * fee, { cents: true, sign: true })}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <GmBonus />
      {behind.length > 0 && <Callout icon="Info">{behind.join(' and ')} cost more than {behind.length === 1 ? 'it' : 'they'} saved: tests take time to close. {cur.kept >= 0 ? `The coverage turned positive in ${monthName(cur.period).split(' ')[0]}, when ${pk.rows.filter((r) => r.rec > 0).length} changes were reconciled.` : ''}</Callout>}
    </div>
  );
}

export { CvBilling };
