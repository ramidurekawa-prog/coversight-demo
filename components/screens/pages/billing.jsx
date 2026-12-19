'use client';

import * as React from 'react';
import { Icon, Button } from '../../kit';
import { useDialogFocus } from '../../dialog';
import { useCv, cvMoney, Pill, Callout, PageHead } from '../core';
import { useEngine, useSaved } from '../../engine';
import { GmBonus } from '../brain-ui';
import { CV_DS } from '../core';
import { samplePackage, sampleInvoices } from '../../../lib/data/sample-close.js';
import { can } from '../../../lib/auth/roles.js';
import { invoiceCsv, invoiceNumber } from '../../../lib/data/billing.js';
import { groupFetch } from '../../../lib/client/backend.js';
import { AsOf, Failed, Held, SaveState, Waiting, fetchJson, useHold, useLoad } from '../states';

/* What the books support on one month's invoice (lib/data/billing.js booksSplit, sent by the server for every
   invoice; a final one's from its frozen lines). A line with no books figure is Awaiting books, never reconciled. */
function BooksState({ inv }) {
  const b = inv.books;
  const $c = (c) => cvMoney(c / 100, { cents: true });
  if (!b) return null;
  return (
    <span className="cv-small cv-muted" data-testid="billing-books" data-pending={b.pendingBooksCents} data-reconciled={b.confirmedReconciledCents}>
      Reconciled with your books: {$c(b.confirmedReconciledCents)}.
      {b.pendingLines > 0 && ` Awaiting books: ${$c(b.pendingBooksCents)} on ${b.pendingLines === 1 ? '1 saving' : `${b.pendingLines} savings`}, provisional until your accountant enters what the books show.`}
      {b.unsupportedByBooksCents > 0 && ` Not supported by your books: ${$c(b.unsupportedByBooksCents)}, never billed.`}
      {' '}Only tests that passed their 28 days count, at the cautious end of what they proved.
    </span>
  );
}

/* ================================================================ Billing */
const $c = (c) => cvMoney(c / 100, { cents: true });
const monthName = (p) => new Date(`${p}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

const shortDay = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** The invoice as a page of its own, for the browser's Print (or Save as PDF). Plain HTML: it carries no app styles. */
function invoicePage(inv, { group, number }) {
  const draft = inv.status !== 'final';
  const rows = inv.lines.map((l) => `<tr><td>${esc(l.label)}</td><td class="r">${esc($c(l.cents))}</td></tr>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(number)} · ${esc(monthName(inv.period))}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;color:#1c2230;max-width:720px;margin:40px auto;padding:0 24px}h1{font-size:28px;margin:0 0 4px}
table{width:100%;border-collapse:collapse;margin:24px 0}td,th{padding:10px 0;border-bottom:1px solid #d9dce3;text-align:left}.r{text-align:right}
tfoot td{font-weight:700;border-bottom:0}.muted{color:#5b6475}.grid{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:24px}.draft{border:2px solid #b45309;color:#b45309;padding:8px 12px;font-weight:700;margin-bottom:16px}</style></head>
<body>${draft ? '<div class="draft">Draft. Not for payment: this month is not final yet.</div>' : ''}
<h1>Invoice</h1><div class="muted">${esc(number)}</div>
<div class="grid"><div><div class="muted">Bill to</div><div>${esc(group)}</div></div>
<div><div class="muted">For</div><div>${esc(monthName(inv.period))}</div>${inv.finalizedAt ? `<div class="muted">Issued ${esc(shortDay(inv.finalizedAt))}, due in 15 days</div>` : ''}</div></div>
<table><thead><tr><th>Line</th><th class="r">Amount (USD)</th></tr></thead><tbody>${rows}</tbody>
<tfoot><tr><td>Total due</td><td class="r">${esc($c(inv.totalCents))}</td></tr></tfoot></table>
<p class="muted">From Coversight. The fee is charged on reconciled savings only: tests that passed, at the cautious end of what they proved, and no more than your books show.</p>
</body></html>`;
}

/** One invoice, to look at, print, download, and (with Stripe off) mark as sent and paid by hand. */
function InvoiceSheet({ inv, group, orgId, stripe, onClose }) {
  const cv = useCv();
  const eng = useEngine();
  const ref = React.useRef(null);
  useDialogFocus(ref, onClose);
  const [paid, setPaid] = useSaved('billing.paid', {}, { group: true });
  const number = invoiceNumber(orgId, inv.period);
  const mine = paid[inv.period] || {};
  const final = inv.status === 'final';
  const canMark = final && !stripe && can(eng.viewer?.role, 'books.write');
  const print = () => {
    const url = URL.createObjectURL(new Blob([invoicePage(inv, { group, number })], { type: 'text/html' }));
    const win = window.open(url, '_blank');
    if (!win) { cv.toast('Your browser blocked the new tab. Allow pop-ups for this site, then try again.'); return; }
    win.addEventListener('load', () => win.print(), { once: true });
  };
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([invoiceCsv(inv, { group, number })], { type: 'text/csv' }));
    a.download = `${number}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const mark = (field, label) => {
    const at = new Date().toISOString();
    if (setPaid((m) => ({ ...m, [inv.period]: { ...(m[inv.period] || {}), [field]: at } }), `${monthName(inv.period)} invoice ${label}`) === false) return;
    cv.toast(`${monthName(inv.period)} marked ${label}.`);
  };
  return (
    <>
      <div className="cv-scrim" style={{ zIndex: 'var(--z-modal)' }} onClick={onClose} />
      <div ref={ref} className="cv-modal" role="dialog" aria-modal="true" aria-labelledby="cv-invoice-title" data-invoice-sheet>
        <div className="hd">
          <div className="cv-col" style={{ gap: 4 }}>
            <span className="cv-h3" id="cv-invoice-title" tabIndex={-1} data-autofocus>{monthName(inv.period)} invoice</span>
            <span className="cv-small cv-muted">{number} · {group}</span>
          </div>
          <button className="iconbtn" onClick={onClose} aria-label="Close"><Icon name="X" size={18} keep /></button>
        </div>
        <div className="bd">
          {!final && <Callout tone="warn">Draft. It can change until the accountant approves the month and you finalize it, so don’t send it yet.</Callout>}
          <div className="cv-diff">
            <div className="r h" style={{ gridTemplateColumns: 'minmax(0, 1fr) 140px' }}><span>Line</span><span style={{ textAlign: 'right' }}>Amount</span></div>
            {inv.lines.map((l) => <div key={l.label} className="r" style={{ gridTemplateColumns: 'minmax(0, 1fr) 140px' }}><span>{l.label}</span><span className="now" style={{ textAlign: 'right' }}>{$c(l.cents)}</span></div>)}
            <div className="r" style={{ gridTemplateColumns: 'minmax(0, 1fr) 140px', background: 'var(--surface-sunken)' }}><span style={{ fontWeight: 700 }}>Total due</span><span className="now" style={{ textAlign: 'right' }}>{$c(inv.totalCents)}</span></div>
          </div>
          {final && !stripe && (
            <div className="cv-col" style={{ gap: 6 }} data-by-hand>
              <span className="cv-small" style={{ fontWeight: 600 }}>Sending it yourself</span>
              <span className="cv-small cv-muted">{mine.paidAt ? `Paid, marked ${shortDay(mine.paidAt)}.` : mine.sentAt ? `Sent ${shortDay(mine.sentAt)}. Mark it paid when the money arrives.` : 'Print it or save it as a PDF, email it to the group, then mark it sent.'}</span>
              <SaveState k="billing.paid" what="what was sent and paid" group />
            </div>
          )}
        </div>
        <div className="ft">
          <Button variant="ghost" onClick={download}>Download CSV</Button>
          <Button variant={canMark && !mine.sentAt ? 'secondary' : 'primary'} onClick={print}>Print or save as PDF</Button>
          {canMark && !mine.sentAt && <Button onClick={() => mark('sentAt', 'sent')}>Mark sent</Button>}
          {canMark && mine.sentAt && !mine.paidAt && <Button onClick={() => mark('paidAt', 'paid')}>Mark paid</Button>}
        </div>
      </div>
    </>
  );
}

/* A real group's invoices: this month so far, past months, finalize, pricing. */
function BillingReal() {
  const cv = useCv();
  const eng = useEngine();
  const isOwner = can(eng.viewer?.role, 'group.own');
  const read = useLoad(() => fetchJson('/api/billing'), [eng.org?.id]);
  const [invoices, setInvoices] = React.useState(null); // the server's answer to the last action, newer than the read
  React.useEffect(() => { setInvoices(null); }, [read.data]);
  // An action's answer lists stored invoices only: this month so far (worked out on the read, stored by none) is kept from the read.
  const b = read.data ? { ...read.data, invoices: invoices ? [...read.data.invoices.filter((i) => i.period === read.data.current && !invoices.some((x) => x.period === i.period)), ...invoices] : read.data.invoices } : null;
  const [fail, setFail] = React.useState(/** @type {{ what: string, error: string, again: () => void } | null} */ (null));
  const [busy, setBusy] = React.useState(null);
  const [price, setPrice] = React.useState(null);
  React.useEffect(() => { if (read.data) setPrice({ room: read.data.pricing.perRoomMonthlyCents / 100, fee: read.data.pricing.feePct }); }, [read.data]);
  const [, savePricing] = useSaved('pricing', null, { group: true });
  const [paid] = useSaved('billing.paid', {}, { group: true });
  const [sheet, setSheet] = React.useState(/** @type {string | null} */ (null));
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
            <div className="cv-card-head"><span className="cv-h4">{monthName(cur.period)} so far</span><span className="cv-row nowrap" style={{ gap: 8 }}><Pill icon="Hourglass">Draft · recalculated live</Pill><Button size="sm" variant="ghost" onClick={() => setSheet(cur.period)}>View</Button></span></div>
            <Lines inv={cur} />
            <BooksState inv={cur} />
            {cur.accruals.length > 0 && <ul className="cv-ul">{cur.accruals.map((a) => <li key={a.windowId}><Icon name="BadgeCheck" size={14} />{a.title}: {a.days} days, {$c(a.cents)}</li>)}</ul>}
            {cur.ledger && (cur.ledger.excludedCents > 0 || cur.ledger.overBooksCents > 0) && <span className="cv-small cv-muted" data-testid="billing-excluded">Verified tests accrued {$c(cur.ledger.operationalCents)} this month. Excluded from the fee: {$c(cur.ledger.excludedCents)} measured before and after only{cur.ledger.overBooksCents ? `, and ${$c(cur.ledger.overBooksCents)} your books don’t support` : ''}.</span>}
          </section>
        )}
        <section className="cv-card">
          <span className="cv-h4">Pricing</span>
          {price && (
            <div className="cv-col" style={{ gap: 8 }}>
              <label className="cv-row" style={{ gap: 8 }}><span className="cv-small" style={{ width: 160 }}>Per location, per month</span>$<input className="input" type="number" min="0" step="1" style={{ width: 110 }} value={price.room} disabled={!isOwner} onChange={(e) => setPrice({ ...price, room: e.target.value })} aria-label="Price per location per month" /></label>
              <label className="cv-row" style={{ gap: 8 }}><span className="cv-small" style={{ width: 160 }}>Fee on reconciled savings</span><input className="input" type="number" min="0" max="50" step="0.5" style={{ width: 110 }} value={price.fee} disabled={!isOwner} onChange={(e) => setPrice({ ...price, fee: e.target.value })} aria-label="Fee percent" />%</label>
              {isOwner && <span><Button size="sm" variant="secondary" onClick={() => { /* false: held (the last refresh failed) or refused, and the engine says so; nothing is called saved. */ if (savePricing({ perRoomMonthlyCents: Math.round(Number(price.room) * 100), feePct: Number(price.fee) }, 'Pricing changed') === false) return; setTimeout(read.retry, 700); cv.toast('Pricing saved. Drafts recalculate; finalized invoices never change.'); }}>Save pricing</Button></span>}
              <SaveState k="pricing" what="the pricing" group />
              <span className="cv-xs cv-faint">Set at onboarding. Finalized invoices keep the pricing they were issued with.</span>
            </div>
          )}
          {b.stripe ? <Callout icon="CreditCard">Finalized invoices go to Stripe, which emails a pay link. If Stripe is slow or down, the invoice stays final and sending retries on its own.</Callout> : <Callout icon="Info">Online payment isn&apos;t switched on yet. Open a final invoice to print it or save it as a PDF, send it yourself, then mark it sent and paid here.</Callout>}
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
                  <td className="r">{i.status !== 'final' && i.books ? <>{$c(i.books.confirmedReconciledCents)}{i.books.pendingLines > 0 && <div className="cv-xs cv-muted">{$c(i.books.pendingBooksCents)} awaiting books</div>}</> : $c(i.reconciledCents)}</td>
                  <td className="r">{$c(i.totalCents)}</td>
                  <td className={`r ${i.reconciledCents - i.totalCents >= 0 ? 'cv-up' : 'cv-down'}`}>{cvMoney((i.reconciledCents - i.totalCents) / 100, { cents: true, sign: true })}</td>
                  <td>{i.status !== 'final' ? <Pill icon="Hourglass">Draft</Pill>
                    : i.stripeUrl ? <Pill tone="good" icon="BadgeCheck"><a href={i.stripeUrl} target="_blank" rel="noreferrer">Final · pay link</a></Pill>
                    : i.deliveryUncertain ? <span title={i.deliveryError ?? ''}><Pill tone="warn" icon="Clock">Final · checking Stripe before sending again</Pill></span>
                    : paid[i.period]?.paidAt ? <Pill tone="good" icon="BadgeCheck">Final · paid {shortDay(paid[i.period].paidAt)}</Pill>
                    : paid[i.period]?.sentAt ? <Pill icon="Clock">Final · sent {shortDay(paid[i.period].sentAt)}, not paid yet</Pill>
                    : i.delivery === 'pending' ? <span title={i.deliveryError ?? 'Sending to Stripe'}><Pill icon="Clock">Final · sending{i.deliveryAttempts ? `, try ${i.deliveryAttempts + 1}` : ''}</Pill></span>
                    : i.delivery === 'failed' ? <span title={i.deliveryError ?? ''}><Pill tone="bad" icon="TriangleAlert">Final · Stripe stopped</Pill></span>
                    : <Pill tone="good" icon="BadgeCheck">Final</Pill>}</td>
                  <td><span className="cv-row nowrap" style={{ gap: 6 }}><Button size="sm" variant="ghost" onClick={() => setSheet(i.period)}>View</Button>
                  {i.status === 'final' && i.delivery === 'failed' && isOwner && <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => post('/api/billing/retry', i.period, 'Sent to Stripe again.', `the resend for ${monthName(i.period)}`)}>Retry</Button>}
                  {i.status !== 'final' && isOwner && (
                    <span className="cv-row nowrap" style={{ gap: 6 }}>
                      <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => post('/api/billing/draft', i.period, 'Recalculated.', `the recalculation for ${monthName(i.period)}`)}>Recalculate</Button>
                      <Button size="sm" disabled={!!busy || !!hold} onClick={() => post('/api/billing/finalize', i.period, `${monthName(i.period)} finalized.`, `the finalized ${monthName(i.period)} invoice`)}>{busy === i.period ? 'Working…' : 'Finalize'}</Button>
                    </span>
                  )}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {sheet && b.invoices.find((i) => i.period === sheet) && <InvoiceSheet inv={b.invoices.find((i) => i.period === sheet)} group={eng.org?.name ?? ''} orgId={eng.org?.id ?? ''} stripe={b.stripe} onClose={() => setSheet(null)} />}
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
      <div className="cv-page" data-touch>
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
  // The same approval the Month-end books page shows and changes (the group's `billing` decision).
  const [pkgState] = useSaved('billing', pk.approvedOn ? { status: 'approved', period: pk.period, at: `${pk.approvedOn}T12:00:00Z` } : { status: 'open' }, { group: true });
  const approvedOn = pkgState.status === 'approved' && pkgState.at ? String(pkgState.at).slice(0, 10) : null;
  const back = pk.reversed[0];
  const behind = inv.filter((m) => m.kept < 0).map((m) => monthName(m.period).split(' ')[0]);
  // What you kept, net, since the first month: the same rows the table below adds up.
  const run = months.reduce((t, [, r]) => t + r - sub - r * fee, 0);
  return (
    <div className="cv-page" data-touch>
      {/* The month and the running total together: a good September never hides that the quarter is still behind (teardown P1-02). */}
      <PageHead over="Billing · Rosewood Restaurant Group" q={sept - total >= 0
        ? <>September: you came out <span className="cv-up">{cvMoney(sept - total, { cents: true })} ahead</span>{run < 0 ? <>. Since July, still <span className="cv-down">{cvMoney(-run, { cents: true })} behind</span></> : <>, <span className="cv-up">{cvMoney(run, { cents: true })} ahead</span> since July</>}</>
        : "What did we charge, and on what?"}
        sub="The fee is charged on reconciled savings: the lesser of our measured lower bound and what your books show. Never on an estimate, never on a point estimate." />
      <Callout tone="warn" icon="FlaskConical">The sample group&apos;s billing story: {cvMoney(cur.perRoom)} per location per month, plus {cur.feePct}% of reconciled savings. Your own group&apos;s invoices are computed from its own verified tests.</Callout>
      <div className="cv-grid g-hero">
        <section className="cv-card">
          <div className="cv-card-head"><span className="cv-h4">September invoice</span>{approvedOn ? <Pill tone="good" icon="BadgeCheck">Package approved {new Date(`${approvedOn}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}</Pill> : <Pill tone="warn" icon="Hourglass">Waiting for the accountant’s approval</Pill>}</div>
          <div className="cv-diff">
            <div className="r h" style={{ gridTemplateColumns: "minmax(0, 1fr) 140px" }}><span>Line</span><span style={{ textAlign: "right" }}>Amount</span></div>
            {[[`Subscription, ${cur.rooms} locations × ${cvMoney(cur.perRoom)}`, sub], [`Performance fee, ${cur.feePct}% × ${cvMoney(sept)} reconciled`, sept * fee], ["Credits", 0]].map(([k, v]) => (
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
              <tr style={{ background: 'var(--surface-sunken)' }}><td style={{ fontWeight: 700 }}>Since July</td><td className="r">{cvMoney(months.reduce((t, [, r]) => t + r, 0))}</td><td className="r">{cvMoney(sub * months.length)}</td><td className="r">{cvMoney(months.reduce((t, [, r]) => t + r * fee, 0), { cents: true })}</td><td className={`r ${run >= 0 ? "cv-up" : "cv-down"}`} style={{ fontWeight: 700 }}>{cvMoney(run, { cents: true, sign: true })}</td></tr>
            </tbody>
          </table>
        </div>
      </section>
      <GmBonus />
      {behind.length > 0 && <Callout icon="Info">{behind.join(' and ')} cost more than {behind.length === 1 ? 'it' : 'they'} saved: the first tests take six weeks to close, so early months pay the subscription before anything is proven. {cur.kept >= 0 ? `It turned positive in ${monthName(cur.period).split(' ')[0]}, when ${pk.rows.filter((r) => r.rec > 0).length} changes were reconciled.` : ''} {run < 0 ? `Since July you are ${cvMoney(-run, { cents: true })} behind; at September’s pace that closes in about ${Math.max(1, Math.ceil(-run / Math.max(1, cur.kept)))} more month${Math.ceil(-run / Math.max(1, cur.kept)) === 1 ? '' : 's'}.` : ''}</Callout>}
    </div>
  );
}

export { CvBilling };
