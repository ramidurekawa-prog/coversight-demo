'use client';

import * as React from 'react';
import { CV_D, CV_ROOM, useCv } from './core';
import { engine, useEngine, useSaved } from '../engine';
import { BigFig, Chip, leverStyles as s } from './lever';
import { creditBook, creditRequest, deliveryDay, dollars } from '../../lib/data/receiving';
import r from './receiving.module.css';
import { Failed, Held, SaveState, feedHold, useHold } from './states';

/* ================================================================ Deliveries, checked
 * What each invoice billed against what came through the door (d.recv, from
 * lib/data/receiving.js). Anything short is owed back to the cent; the credit
 * request is written from the invoice and the person sends it. Where each
 * credit stands (asked, credited, not owed) is saved under `receiving.credits`.
 * Every figure is on record, so it is Observed and never added to savings. */

const qty = (n) => String(Math.round(n * 1000) / 1000);
const now = () => new Date().toISOString();
const many = (n, one, more) => `${n} ${n === 1 ? one : more}`;

function ShortInvoice({ inv, mark, clear, hold }) {
  const cv = useCv();
  const eng = useEngine();
  const [draft, setDraft] = React.useState(null);
  const [crediting, setCrediting] = React.useState(false);
  const [amount, setAmount] = React.useState((inv.owedCents / 100).toFixed(2));
  const [kept, setKept] = React.useState(/** @type {string | null} */ (null));
  const write = async () => {
    const d = creditRequest(inv, { room: CV_ROOM.name, from: CV_ROOM.gm || 'Purchasing' });
    setDraft(d);
    setKept(null);
    // The request is always shown below; a copy that didn't reach the outbox says so, so the follow-up isn't lost (#37).
    if (eng.mode === 'server') await engine.draftEmail({ kind: 'vendor', subject: d.subject, body: d.body }).catch((err) => { setKept(err?.message || 'No connection.'); return null; });
    cv.toast?.('Written from the invoice. Open it below to send from your own email.');
  };
  const saveCredit = (e) => {
    e.preventDefault();
    const cents = Math.round(Number(amount) * 100);
    if (!Number.isFinite(cents) || cents < 0) return;
    mark('received', cents);
    setCrediting(false);
  };
  const tone = inv.state === 'received' ? 'good' : inv.state === 'dropped' ? 'mute' : inv.state === 'asked' ? 'info' : 'bad';
  const word = inv.state === 'received' ? `Credited ${dollars(inv.creditedCents)}` : inv.state === 'dropped' ? 'Not owed' : inv.state === 'asked' ? 'Asked, waiting' : 'Not asked yet';
  return (
    <li className={r.item}>
      <div className={r.itemHead}>
        <span className={r.who}><b>{inv.vendor}</b><span className={s.small}>Invoice {inv.invoice} · {deliveryDay(inv.date)}</span></span>
        <b className={`${r.owed} ${inv.state === 'received' ? r.owedGood : inv.state === 'open' ? r.owedBad : ''}`}>{dollars(inv.owedCents)}</b>
      </div>
      <ul className={r.lines}>
        {inv.shortLines.map((l) => (
          <li key={l.item}>{l.item}: billed {qty(l.billed)} {l.unit}, arrived {qty(l.received)} {l.unit}. Short {qty(l.short)} {l.unit} × {dollars(Math.round(l.price * 100))} = <b>{dollars(l.owedCents)}</b></li>
        ))}
      </ul>
      <div className={`${s.row} ${r.acts}`}>
        <Chip tone={tone}>{word}</Chip>
        {inv.state === 'open' && (
          <>
            <button type="button" className="btn btn-secondary btn-sm" disabled={!!hold} onClick={write}>Write the request</button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={!!hold} onClick={() => mark('asked')}>Mark asked</button>
            <button type="button" className="cv-link" disabled={!!hold} onClick={() => mark('dropped')}>Not owed</button>
          </>
        )}
        {inv.state === 'asked' && !crediting && (
          <>
            <button type="button" className="btn btn-secondary btn-sm" disabled={!!hold} onClick={() => setCrediting(true)}>Mark credited</button>
            <button type="button" className="cv-link" onClick={write}>See the request</button>
          </>
        )}
        {inv.state !== 'open' && !crediting && <button type="button" className="cv-link" onClick={clear}>Undo</button>}
      </div>
      {crediting && (
        <form className={r.credit} onSubmit={saveCredit}>
          <label className={r.field}>
            <span>What {inv.vendor} credited, $</span>
            <input type="number" inputMode="decimal" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
          <button type="submit" className="btn btn-secondary btn-sm">Save</button>
          <button type="button" className="cv-link" onClick={() => setCrediting(false)}>Cancel</button>
        </form>
      )}
      {kept && <Failed what="the request to your outbox" save error={kept} kept="It’s written below: send it from your own email, then mark it asked." onRetry={write} />}
      {draft && (
        <details className={`${s.draft} ${r.tap}`} open>
          <summary>To {draft.vendor}: {draft.subject}</summary>
          <pre>{draft.body}</pre>
          <a className="btn btn-secondary btn-sm" href={`mailto:?subject=${encodeURIComponent(draft.subject)}&body=${encodeURIComponent(draft.body)}`}>Open in your email</a>
        </details>
      )}
    </li>
  );
}

export function DeliveryCheck() {
  const cv = useCv();
  const recv = CV_D.recv;
  const [credits, setCredits] = useSaved('receiving.credits', {});
  // A disputed amount is acted on only from a current invoice and receiving record (#38).
  const hold = useHold(feedHold(['Invoices']));
  if (!recv) return null;
  const add = () => cv.go('inputs', { kind: 'deliveries' });
  if (!recv.lines.length) {
    return (
      <section className={r.box} aria-labelledby="deliveries-h" data-jump="Short deliveries">
        <h3 id="deliveries-h" className={s.picTitle}>Short deliveries</h3>
        <p className={s.body}>Nobody is checking deliveries in yet. Tick each invoice line against what arrived, and anything short becomes a credit to ask for, to the cent.</p>
        <div className={`${s.row} ${r.acts}`}><button type="button" className="btn btn-secondary btn-sm" onClick={add}>Check in a delivery</button></div>
      </section>
    );
  }
  const book = creditBook(recv, credits);
  const set = (key, v, summary) => setCredits((cur) => ({ ...(cur || {}), [key]: v }), summary);
  const unset = (key, summary) => setCredits((cur) => { const next = { ...(cur || {}) }; delete next[key]; return next; }, summary);
  const shortTitle = book.open ? `${dollars(book.openCents)}` : book.items.length ? 'All handled' : 'Nothing short';
  return (
    <section className={r.box} aria-labelledby="deliveries-h" data-jump="Short deliveries">
      <div className={s.picHeadText}>
        <h3 id="deliveries-h" className={s.picTitle}>Short deliveries</h3>
        <span className={s.small}>{many(recv.invoices.length, 'delivery', 'deliveries')} checked at the door, {recv.from === recv.to ? deliveryDay(recv.from) : `${deliveryDay(recv.from)} to ${deliveryDay(recv.to)}`}</span>
      </div>
      <BigFig value={shortTitle} tone={book.open ? 'bad' : 'good'}
        label={book.open ? `owed back on ${book.open === 1 ? 'a short delivery' : `${book.open} short deliveries`}, not asked for yet` : book.items.length ? 'every short delivery is asked for or settled' : 'every delivery matched its invoice'} />
      {(book.askedCents > 0 || book.creditedCents > 0) && (
        <p className={s.small}>
          {book.askedCents > 0 && <>{dollars(book.askedCents)} asked for and waiting. </>}
          {book.creditedCents > 0 && <span className={s.good}>{dollars(book.creditedCents)} credited back.</span>}
        </p>
      )}
      <SaveState k="receiving.credits" what="the credit status" />
      {book.items.some((x) => x.state === 'open' || x.state === 'asked') && <Held reason={hold} />}
      {book.items.length > 0 && (
        <ul className={r.list}>
          {book.items.map((inv) => (
            <ShortInvoice key={inv.key} inv={inv} hold={hold}
              mark={(state, cents) => set(inv.key, { state, at: now(), ...(cents != null ? { cents } : {}) }, `${inv.vendor} invoice ${inv.invoice}: ${state === 'received' ? `credited ${dollars(cents)}` : state === 'asked' ? 'credit asked for' : 'not owed'}`)}
              clear={() => unset(inv.key, `${inv.vendor} invoice ${inv.invoice}: back to not asked`)} />
          ))}
        </ul>
      )}
      {book.dups.map((x) => (
        <div key={x.key} className={r.dup}>
          <Chip tone={x.state === 'open' ? 'warn' : 'mute'}>{x.state === 'open' ? 'Check before paying' : 'Checked'}</Chip>
          <span className={r.dupText}>Invoice {x.invoice} from {x.vendor} is entered for {x.dates.map((d) => deliveryDay(d)).join(' and ')}. If it is one invoice, paying both pays {dollars(x.billedCents)} twice.</span>
          {x.state === 'open'
            ? <button type="button" className="cv-link" onClick={() => set(x.key, { state: 'dropped', at: now() }, `Invoice ${x.invoice} from ${x.vendor}: checked, paid once`)}>Checked, paid once</button>
            : <button type="button" className="cv-link" onClick={() => unset(x.key, `Invoice ${x.invoice} from ${x.vendor}: back to check`)}>Undo</button>}
        </div>
      ))}
      <p className={`${s.small} ${r.tap}`}>
        {recv.matched} of {many(recv.invoices.length, 'delivery', 'deliveries')} matched {recv.invoices.length === 1 ? 'its' : 'their'} invoice exactly. Short is billed minus what arrived, at the invoice’s own price. <button type="button" className="cv-link" onClick={add}>Check in a delivery</button>
      </p>
    </section>
  );
}
