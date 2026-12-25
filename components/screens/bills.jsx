'use client';

/* Supplier invoices, the easy way (docs/SUPPLIER_INVOICES.md). Three parts,
 * in the order they are used: add one (photo, file, email, voice, typing),
 * check what was filled in, and the book of every invoice with every line on
 * it. Shown on Supplier prices and, in a side panel, on the Data page. What
 * is worth a look on a draft is decided in lib/data/bills.js, not here. */

import * as React from 'react';
import { createPortal } from 'react-dom';

import { Icon } from '../kit';
import { useEngine } from '../engine';
import { can } from '../../lib/auth/roles';
import { NO_NUMBER } from '../../lib/data/bill-rows';
import { SHEET, sheetBills } from '../../lib/data/bill-files';
import { billBook, billContext, billToDraft, checkBill, dayWord, sampleBills, toDraft, tryDraft } from '../../lib/data/bills';
import { dataEnd } from '../../lib/data/readers';
import { roomNow } from '../../lib/data/room-clock';
import { dollars } from '../../lib/data/receiving';
import { docUrl, useBills } from './bills-data';
import { CV_D, CV_ROOM, cvMoney, useCv } from './core';
import { BigFig, Chip, leverStyles as s } from './lever';
import { Part } from './handled';
import { StockNow } from './ops';
import { SidePanel } from './pages/inputs-panels';
import { addsToStock } from '../../lib/data/stock-now.js';
import { SayIt } from './say-it';
import { Failed, Waiting, useRole } from './states';
import b from './bills.module.css';

const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const qty = (n) => (n == null ? '' : String(Math.round(n * 1000) / 1000));
const num = (t) => { const n = Number(String(t).replace(/[$,\s]/g, '')); return String(t).trim() === '' || !Number.isFinite(n) ? null : n; };
/** Said once an invoice is in: and what it put on the shelf, when it did. */
const savedSay = (d) => { const n = d.editing ? 0 : addsToStock(CV_D.stock, d); return `${d.vendor} saved.${n ? ` ${many(n, 'item')} added to your stock.` : ''}`; };
const FROM = { photo: 'From a photo', email: 'From an email', file: 'From a file', typed: 'Typed in' };

/** The room's saved invoices, or the sample's own while the room has no data of its own. */
function useBook() {
  const room = CV_D.room;
  const sample = !room.ownBase && !room.fromToast;
  const today = sample ? dataEnd(room) : roomNow(room).date;
  const ctx = React.useMemo(() => billContext(room, today), [room, today]);
  const book = React.useMemo(() => billBook([...(sample ? sampleBills(room, today) : []), ...(room.bills || [])]), [room, sample, today]);
  return { sample, today, ctx, book };
}

/* ------------------------------------------------------------------ one figure being typed */
function Num({ value, onChange, label, money = false, bad = false }) {
  const [text, setText] = React.useState(value == null ? '' : money ? value.toFixed(Math.abs(value * 100 - Math.round(value * 100)) < 1e-6 ? 2 : 3) : qty(value));
  return (
    <span className={b.num}>{money && <i aria-hidden="true">$</i>}
      <input inputMode="decimal" className={`${b.in} ${money ? b.inMoney : ''} ${bad ? b.inBad : ''}`} aria-label={label} aria-invalid={bad || undefined} value={text}
        onChange={(e) => { setText(e.target.value); onChange(num(e.target.value)); }} />
    </span>
  );
}

/* ------------------------------------------------------------------ the check */
const BLANK = { printed: '', item: '', unit: '', qty: null, price: null, amount: null, settled: true };

/** One line, open for changes. */
function LineFields({ l, stop, onChange, onRemove, onDone }) {
  // Someone who has retyped a figure has answered the question about it.
  const typed = { unsure: undefined };
  return (
    <div className={b.line}>
      <label className={b.fItem}><span>Item</span><input className={`${b.in} ${stop && !l.item ? b.inBad : ''}`} list="bill-items" maxLength={60} value={l.item} onChange={(e) => onChange({ item: e.target.value, settled: true })} /></label>
      <label className={b.fQty}><span>How many</span><Num label={`How many ${l.item}`} value={l.qty} bad={stop && !(l.qty > 0)} onChange={(v) => onChange({ qty: v, ...typed })} /></label>
      <label className={b.fUnit}><span>Unit</span><input className={b.in} maxLength={20} placeholder="lb, case" value={l.unit} onChange={(e) => onChange({ unit: e.target.value, ...typed })} /></label>
      <label className={b.fPrice}><span>Price each</span><Num money label={`Price of one ${l.unit || 'unit'} of ${l.item}`} value={l.price} bad={stop && !(l.price > 0)} onChange={(v) => onChange({ price: v, ...typed })} /></label>
      <div className={`${s.row} ${b.fActs}`}>
        <button type="button" className="btn btn-secondary btn-sm" disabled={stop} onClick={onDone}>Done</button>
        <button type="button" className="cv-link" aria-label={`Remove ${l.item || 'this item'}`} onClick={onRemove}>Remove</button>
      </div>
    </div>
  );
}

const lineCost = (l) => (l.qty > 0 && l.price > 0 ? dollars(Math.round(l.qty * l.price * 100)) : '—');
const lineSum = (l) => (l.qty > 0 && l.price > 0 ? `${qty(l.qty)} ${l.unit || ''} × ${l.price < 0.995 || Math.abs(l.price * 100 - Math.round(l.price * 100)) > 1e-6 ? `$${l.price}` : dollars(Math.round(l.price * 100))}`.replace(/\s+/g, ' ') : 'Not filled in yet');

/**
 * One invoice, filled in, beside its picture. It reads like an invoice, not a
 * form: what needs an answer comes first, one question at a time, and the rest
 * is plain rows. Tapping a row, or Change, opens the boxes for that part only.
 */
function BillCheck({ start, item, ctx, bills, reads, onClose, onSaved }) {
  const [d, setD] = React.useState(() => ({ ...start, lines: (start.lines.length ? start.lines : [BLANK]).map((l, i) => ({ ...l, id: i })) }));
  const next = React.useRef(d.lines.length);
  const attempt = React.useRef(`bill-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState(/** @type {string | null} */ (null));
  const more = React.useRef(/** @type {HTMLInputElement | null} */ (null));
  const top = React.useRef(/** @type {HTMLDivElement | null} */ (null));
  const c = checkBill(d, ctx);
  // Which lines are open for changes, and where they sit: a row being typed in never jumps to another part of the screen.
  const [open, setOpen] = React.useState(/** @returns {Record<number, 'ask' | 'list' | undefined>} */ () => start.lines.length ? Object.fromEntries(c.flags.filter((f) => f.line != null && f.level === 'stop').map((f) => [f.line, 'ask'])) : { 0: 'list' });
  const [facts, setFacts] = React.useState(() => !start.lines.length || c.flags.some((f) => f.level === 'stop' && ['vendor', 'date'].includes(f.field)));
  const [sums, setSums] = React.useState(() => !start.lines.length || start.total == null);
  // Questions a person has answered with "that’s fine". Only ever a look, never something missing.
  const [fine, setFine] = React.useState(/** @type {string[]} */ ([]));
  const fineKey = (f) => `${f.line != null ? d.lines[f.line]?.id : f.field}|${f.say}`;
  const left = c.flags.filter((f) => f.level === 'stop' || (f.level === 'look' && !fine.includes(fineKey(f))));
  const looks = left.filter((f) => f.level === 'look').length;

  const set = (patch) => setD((x) => ({ ...x, ...patch }));
  const line = (id, patch) => setD((x) => ({ ...x, lines: x.lines.map((l) => (l.id === id ? { ...l, ...patch } : l)) }));
  const at = (field) => c.flags.filter((f) => f.field === field && (f.level === 'note' || left.includes(f)));
  const docs = item?.docs ?? [];
  const pics = docs.filter((x) => x.type.startsWith('image/')), files = docs.filter((x) => !x.type.startsWith('image/'));

  const run = async (what) => { setBusy(true); setErr(null); try { await what(); return true; } catch (e) { setErr(e.message || 'No connection.'); return false; } finally { setBusy(false); } };
  const save = async () => { const draft = { ...d, lines: d.lines.map(({ id: _id, ...l }) => l) }; if (await run(() => bills.save(draft, item?.id, attempt.current))) onSaved(draft); };
  const drop = async () => { if (!item || await run(() => bills.discard(item.id))) onClose(); };
  const addPages = async (e) => { const f = [...e.target.files]; e.target.value = ''; if (f.length && await run(() => bills.addFiles(f, item.id))) onClose(); };
  // The button just pressed is gone: keep a keyboard or screen reader at the count, which says what is left.
  const answered = (what) => { what(); top.current?.focus(); };
  const okay = (list) => answered(() => setFine((x) => [...x, ...list.map(fineKey)]));
  const shut = (id) => answered(() => setOpen((x) => ({ ...x, [id]: undefined })));
  const remove = (id) => answered(() => set({ lines: d.lines.filter((x) => x.id !== id) }));

  const rows = d.lines.map((l, i) => {
    const flags = c.flags.filter((f) => f.line === i);
    const todo = flags.filter((f) => left.includes(f));
    return { l, flags, todo, stop: flags.some((f) => f.level === 'stop'), ask: open[l.id] ? open[l.id] === 'ask' : todo.length > 0 };
  });
  const asks = rows.filter((r) => r.ask), plain = rows.filter((r) => !r.ask);
  const fields = (r) => <LineFields l={r.l} stop={r.stop} onChange={(patch) => line(r.l.id, patch)} onRemove={() => remove(r.l.id)} onDone={() => shut(r.l.id)} />;
  const renamed = (l) => l.printed && l.printed.toLowerCase() !== l.item.toLowerCase();

  const Said = ({ list }) => list.map((f) => (
    <div key={f.say} className={`${b.say} ${b[`say_${f.level}`]} ${b.ask}`}>{f.say}
      {f.level === 'look' && <button type="button" className="btn btn-secondary btn-sm" onClick={() => okay([f])}>That’s fine</button>}</div>
  ));
  const heads = [...at('vendor'), ...at('date'), ...at('invoice')];
  const short = c.flags.some((f) => f.field === 'total' && c.apartCents > 0);
  const totalCents = d.total != null ? Math.round(d.total * 100) : c.sumCents;
  return (
    <SidePanel workspace over={[CV_ROOM.short, item && FROM[item.via], item?.from && `sent by ${item.from}`].filter(Boolean).join(' · ')} title={d.editing ? 'Fix this invoice' : 'Check this invoice'} onClose={onClose}
      foot={<>
        {err && <Failed what="this invoice" save error={err} kept="What you typed is still here." onRetry={save} />}
        <div className={b.foot}>
          <button type="button" className="btn btn-primary" disabled={busy || c.stops > 0} onClick={save}>{busy ? 'Saving…' : c.stops ? 'Fill in what’s missing' : `Save ${dollars(totalCents)} invoice`}</button>
          {item && <button type="button" className="cv-link" disabled={busy} onClick={drop}>Don’t keep it</button>}
        </div>
      </>}>
      <div className={`${b.check} ${pics.length ? b.checkTwo : ''}`}>
        {pics.length > 0 && (
          <div className={b.pics}>
            {pics.map((p, i) => <a key={p.id} href={docUrl(p)} target="_blank" rel="noreferrer" title="Open it full size"><img src={docUrl(p)} alt={`Page ${i + 1} of the invoice. Opens full size.`} /></a>)}
          </div>
        )}
        <div className={b.form}>
          <div ref={top} tabIndex={-1} className={`${b.verdict} ${c.stops ? b.vStop : looks ? b.vLook : b.vGood}`} role="status">
            <b>{c.stops ? `${many(c.stops, 'thing')} to fill in` : looks ? `${many(looks, 'quick question')}` : c.addsUp ? 'Everything adds up' : 'Ready to save'}</b>
            {c.moreCents > 0 && <span className={b.up}>Prices went up: {dollars(c.moreCents)} more than last time.</span>}
            {item?.unproved && <span>We couldn’t confirm this email really came from {item.from}. Check it is one of your suppliers.</span>}
            {d.notes && <span>{d.notes}</span>}
          </div>
          {d.credit && <Said list={c.flags.filter((f) => f.level === 'stop' && !f.field && f.line == null)} />}

          {facts ? (
            <div className={b.fields}>
              <label className={b.wide}><span>Supplier</span>
                <input className={`${b.in} ${at('vendor').length ? b.inBad : ''}`} list="bill-vendors" maxLength={40} value={d.vendor} onChange={(e) => set({ vendor: e.target.value })} />
                <datalist id="bill-vendors">{ctx.vendors.map((v) => <option key={v} value={v} />)}</datalist></label>
              <label><span>Invoice number</span><input className={b.in} maxLength={30} value={d.invoice} onChange={(e) => set({ invoice: e.target.value })} /></label>
              <label><span>Date on it</span><input type="date" className={`${b.in} ${at('date').length ? b.inBad : ''}`} value={d.date} onChange={(e) => set({ date: e.target.value })} /></label>
              {heads.length > 0 && <div className={b.wide}><Said list={heads} /></div>}
            </div>
          ) : (
            <div className={b.part}><div className={b.partHead}>
              <span className={b.who}><b className={b.from}>{d.vendor}</b><span className={s.small}>{[d.invoice ? `Invoice ${d.invoice}` : NO_NUMBER, d.date && dayWord(d.date)].filter(Boolean).join(' · ')}</span></span>
              <button type="button" className="cv-link" aria-label="Change the supplier, number or date" onClick={() => setFacts(true)}>Change</button>
            </div><Said list={heads.filter((f) => f.level !== 'note')} /></div>
          )}

          {asks.length > 0 && (
            <ul className={b.lines} aria-label="Needs an answer">
              {asks.map((r) => (
                <li key={r.l.id} className={`${b.card} ${r.stop ? b.lineStop : b.lineLook}`}>
                  {r.todo.map((f) => (
                    <div key={f.say} className={b.question}><b>{f.say}</b>
                      {f.like && <div className={s.row}>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => answered(() => line(r.l.id, { item: f.like, settled: true }))}>Yes</button>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => answered(() => line(r.l.id, { settled: true }))}>No, it’s a new item</button></div>}</div>
                  ))}
                  {open[r.l.id] ? fields(r) : (
                    <>
                      <div className={b.itemHead}><span className={b.who}><span>{r.l.item || r.l.printed || 'No name'}</span><span className={s.small}>{lineSum(r.l)}</span></span><b className={b.sum}>{lineCost(r.l)}</b></div>
                      <div className={`${s.row} ${b.acts}`}>
                        {!r.stop && r.todo.some((f) => !f.like) && <button type="button" className="btn btn-secondary btn-sm" onClick={() => okay(r.todo.filter((f) => !f.like))}>It’s right</button>}
                        <button type="button" className={r.todo.some((f) => f.like) ? 'cv-link' : 'btn btn-secondary btn-sm'} aria-label={`Change ${r.l.item || 'this item'}`} onClick={() => setOpen((x) => ({ ...x, [r.l.id]: 'ask' }))}>Change it</button>
                      </div>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}

          <div>
            {plain.length > 0 && <h3 className={b.h}>{asks.length ? `${many(plain.length, 'item')} read clearly` : many(plain.length, 'item')}</h3>}
            {plain.length > 0 && <ul className={b.rows}>
              {plain.map((r) => {
                const move = r.flags.find((f) => f.pct != null);
                return (
                  <li key={r.l.id}>
                    {open[r.l.id] ? (
                      <div className={b.card}>
                        {fields(r)}
                        {renamed(r.l) && <p className={b.say}>On the invoice: {r.l.printed}</p>}
                        {r.flags.map((f) => <p key={f.say} className={`${b.say} ${b[`say_${f.level}`]}`}>{f.say}</p>)}
                      </div>
                    ) : (
                      <button type="button" className={b.rowBtn} onClick={() => setOpen((x) => ({ ...x, [r.l.id]: 'list' }))}>
                        <span className={b.who}><span>{r.l.item}</span><span className={s.small}>{lineSum(r.l)}{move && <span className={move.pct > 0 ? b.up : b.down}> · {move.pct > 0 ? 'up' : 'down'} {Math.abs(move.pct).toFixed(1)}%</span>}</span></span>
                        <b className={b.sum}>{lineCost(r.l)}</b><span className={b.srOnly}>Change it</span>
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>}
            <datalist id="bill-items">{ctx.items.map((v) => <option key={v} value={v} />)}</datalist>
            <Said list={at('lines')} />
            <button type="button" className={`btn btn-secondary btn-sm ${b.addLine}`} onClick={() => { const id = next.current++; setOpen((x) => ({ ...x, [id]: 'list' })); set({ lines: [...d.lines, { ...BLANK, id }] }); }}>Add an item</button>
          </div>

          {sums ? (
            <div className={b.fields}>
              {d.extras.map((x, i) => (
                <label key={i}><span>{x.name || 'Fee'}</span><Num money label={x.name || 'Fee'} value={x.amount} onChange={(v) => set({ extras: d.extras.map((y, j) => (j === i ? { ...y, amount: v ?? 0 } : y)) })} /></label>
              ))}
              {!d.extras.length && <label><span>Tax and fees, if any</span><Num money label="Tax and fees" value={null} onChange={(v) => set({ extras: v ? [{ name: 'Tax and fees', amount: v }] : [] })} key="fee" /></label>}
              <label><span>Total printed on it</span><Num money label="Total printed on the invoice" value={d.total} onChange={(v) => set({ total: v })} /></label>
              {at('total').length > 0 && <div className={b.wide}><Said list={at('total')} /></div>}
            </div>
          ) : (
            <div className={b.sums}>
              <dl>
                {d.extras.map((x, i) => <div key={i}><dt>{x.name || 'Fee'}</dt><dd>{dollars(Math.round(x.amount * 100))}</dd></div>)}
                <div className={b.grand}><dt>Total</dt><dd>{dollars(totalCents)}</dd></div>
              </dl>
              <Said list={at('total')} />
              <div className={b.partHead}><span className={c.addsUp ? b.down : ''}>{c.addsUp ? 'Matches the total printed on it' : `The items and fees come to ${dollars(c.sumCents)}`}</span>
                <button type="button" className="cv-link" aria-label="Change the fees or total" onClick={() => setSums(true)}>Change</button></div>
            </div>
          )}
          {item && pics.length > 0 && reads && (short || !d.lines.some((l) => l.item)) && (
            <div className={s.row}><button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => more.current?.click()}>Add the missing page</button>
              <input ref={more} type="file" accept="image/*" capture="environment" hidden onChange={addPages} /></div>
          )}
          {files.length > 0 && <div className={`${s.row} ${b.acts}`}>{files.map((p) => <a key={p.id} className="btn btn-secondary btn-sm" href={docUrl(p)} target="_blank" rel="noreferrer">Open the original{files.length > 1 ? `, ${p.name}` : ''}</a>)}</div>}
        </div>
      </div>
    </SidePanel>
  );
}

/* ------------------------------------------------------------------ forwarding an email */
function MailPanel({ bills, onClose }) {
  const cv = useCv();
  const m = bills.view?.mail;
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState(/** @type {string | null} */ (null));
  const [sure, setSure] = React.useState(false);
  const make = async (fresh) => { setBusy(true); setErr(null); try { await bills.address(fresh); setSure(false); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  const copy = async () => { try { await navigator.clipboard.writeText(m.address); cv.toast('Copied.'); } catch { cv.toast('Press and hold the address to copy it.'); } };
  return (
    <SidePanel over={CV_ROOM.short} title="Forward an email" onClose={onClose} wide>
      {!m?.ready || m.sample ? (
        <>
          <Chip tone="info">{m?.ready ? 'For your own restaurant' : 'Coming soon'}</Chip>
          <p className={s.body}>{m?.ready ? 'The sample restaurant has no address. Your own restaurant gets one: forward a supplier’s email to it and the invoice is filled in, ready to check.' : 'You’ll get an address of your own. Forward a supplier’s email to it and the invoice is filled in, ready to check.'}</p>
          <p className={s.body}>Today: save the file from the email and add it here, or take a photo of the screen.</p>
        </>
      ) : !m.address ? (
        <>
          <p className={s.body}>Get an address just for {CV_ROOM.short}. Anything a supplier emails there is filled in and waits for your check. Nothing is saved without you.</p>
          {m.mayChange ? <div className={s.row}><button type="button" className="btn btn-primary" disabled={busy} onClick={() => make(false)}>{busy ? 'Making it…' : 'Get my address'}</button></div> : <p className={s.small}>Ask an owner, admin or GM to set it up.</p>}
        </>
      ) : (
        <>
          <div className={b.address}><code>{m.address}</code><button type="button" className="btn btn-primary" onClick={copy}>Copy</button></div>
          {m.code && <p className={`${b.verdict} ${b.vGood}`} role="status"><b>Gmail’s code is {m.code}</b><span>Type it into Gmail to finish turning on forwarding.</span></p>}
          <ol className={b.steps}>
            <li><b>Try it now.</b> Forward any supplier’s invoice email to this address. It shows up here in about a minute.</li>
            <li><b>Make it automatic.</b> Ask each supplier to email invoices to this address too.</li>
            <li><b>Or let your email do it.</b> In Gmail: Settings, then Forwarding, then Add a forwarding address. Gmail sends a code, and it appears right here. Then make a filter for each supplier that forwards to this address.</li>
          </ol>
          <p className={s.small}>{m.lastAt ? `Last email ${dayWord(m.lastAt.slice(0, 10))}. ` : 'Nothing has arrived yet. '}Share the address only with suppliers. An email can only ever add an invoice for you to check.</p>
          {m.mayChange && (sure
            ? <div className={s.row}><span className={s.small}>The old address stops working.</span><button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => make(true)}>Change it</button><button type="button" className="cv-link" onClick={() => setSure(false)}>Keep it</button></div>
            : <div className={s.row}><button type="button" className="cv-link" onClick={() => setSure(true)}>Change the address</button></div>)}
        </>
      )}
      {err && <Failed what="the address" save error={err} />}
    </SidePanel>
  );
}

/* ------------------------------------------------------------------ one waiting invoice */
function WaitingBill({ i, ctx, bills, onOpen, act, busy, twice = false }) {
  const c = i.draft ? checkBill(i.draft, ctx) : null;
  const d = i.draft;
  const who = d?.vendor || (i.via === 'email' ? i.subject || i.from : i.docs[0]?.name) || 'Invoice';
  const sub = i.status === 'reading' ? `${FROM[i.via]}. Filling it in, about 20 seconds. You can carry on.`
    : i.status === 'failed' ? i.error
      : i.status === 'typing' ? 'Type what’s on it, with the picture beside you.'
        : [d.invoice && `Invoice ${d.invoice}`, d.date && dayWord(d.date), many(d.lines.length, 'item'), FROM[i.via].toLowerCase()].filter(Boolean).join(' · ');
  const things = c ? c.stops + c.looks : 0;
  return (
    <li className={b.item}>
      <div className={b.itemHead}>
        <span className={b.who}><b>{who}</b><span className={s.small}>{sub}</span></span>
        {i.status === 'check' && <b className={b.sum}>{dollars(d.total != null ? Math.round(d.total * 100) : c.sumCents)}</b>}
      </div>
      <div className={`${s.row} ${b.acts}`}>
        {i.status === 'reading' && <Chip tone="info">Reading</Chip>}
        {i.status === 'failed' && <><Chip tone="warn">Couldn’t read it</Chip>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => act(() => bills.again(i.id))}>Try again</button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onOpen({ item: i, draft: toDraft({ lines: [] }) })}>Type it in</button>
          <button type="button" className="cv-link" disabled={busy} onClick={() => act(() => bills.discard(i.id))}>Remove</button></>}
        {i.status === 'typing' && <button type="button" className="btn btn-secondary btn-sm" onClick={() => onOpen({ item: i, draft: d })}>Type it in</button>}
        {i.status === 'check' && twice
          ? <><Chip tone="warn">Same invoice as one above</Chip>
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => act(() => bills.discard(i.id))}>Remove this copy</button>
              <button type="button" className="cv-link" onClick={() => onOpen({ item: i, draft: d })}>See it first</button></>
          : i.status === 'check' && (c.clean
          ? <><Chip tone="good">Adds up</Chip>
              {c.moreCents > 0 && <Chip tone="bad">{dollars(c.moreCents)} more than last time</Chip>}
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => act(() => bills.save(d, i.id, `bill-${i.id}`), savedSay(d))}>Looks right, save</button>
              <button type="button" className="cv-link" onClick={() => onOpen({ item: i, draft: d })}>See it first</button></>
          : <><Chip tone="warn">{many(things, 'thing')} to check</Chip>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => onOpen({ item: i, draft: d })}>Check it</button></>)}
      </div>
    </li>
  );
}

/* ------------------------------------------------------------------ one saved invoice */
function SavedBill({ x, doc, may, bills, onFix, act, busy }) {
  const [sure, setSure] = React.useState(false);
  const extras = doc?.extras ?? [];
  return (
    <li>
      <details className={b.saved}>
        <summary>
          <span className={b.who}><b>{x.vendor}</b><span className={s.small}>{dayWord(x.date)} · {many(x.lines.length, 'item')}</span>{x.ups > 0 && <span className={`${s.small} ${b.up}`}>{many(x.ups, 'price')} went up</span>}</span>
          <b className={b.sum}>{dollars(x.totalCents)}</b>
          <Icon name="ChevronDown" size={18} />
        </summary>
        <div className={b.detail}>
          <span className={s.small}>{x.invoice === NO_NUMBER ? NO_NUMBER : `Invoice ${x.invoice}`}</span>
          <table className={b.table}>
            <thead><tr><th>Item</th><th>Bought</th><th>Price</th><th>Cost</th></tr></thead>
            <tbody>
              {x.lines.map((l, i) => (
                <tr key={i}>
                  <td data-label="Item">{l.item}</td>
                  <td data-label="Bought">{qty(l.qty)} {l.unit}</td>
                  <td data-label="Price">{dollars(Math.round(l.price * 100))}{l.pct != null && Math.abs(l.pct) >= 0.05 && <span className={l.pct > 0 ? b.up : b.down}> {l.pct > 0 ? 'up' : 'down'} {Math.abs(l.pct).toFixed(1)}% from {dollars(Math.round(l.was * 100))}</span>}</td>
                  <td data-label="Cost"><b>{dollars(l.cents)}</b></td>
                </tr>
              ))}
              {extras.length > 0 ? extras.map((e, i) => <tr key={`x${i}`}><td data-label="Item">{e.name}</td><td /><td /><td data-label="Cost"><b>{dollars(Math.round(e.amount * 100))}</b></td></tr>)
                : x.feesCents > 0 && <tr><td data-label="Item">Tax and fees</td><td /><td /><td data-label="Cost"><b>{dollars(x.feesCents)}</b></td></tr>}
              <tr className={b.total}><td data-label="Item">Total</td><td /><td /><td data-label="Cost"><b>{dollars(x.totalCents)}</b></td></tr>
            </tbody>
          </table>
          {Math.abs(x.apartCents) > Math.max(2, x.lines.length) && <p className={`${b.say} ${b.say_look}`}>The printed total is {dollars(Math.abs(x.apartCents))} {x.apartCents > 0 ? 'more' : 'less'} than the items and fees.</p>}
          <div className={`${s.row} ${b.acts}`}>
            {x.sample ? <span className={s.small}>A sample invoice.</span> : <>
              {(doc?.docs ?? []).map((p, i) => <a key={p.id} className="btn btn-secondary btn-sm" href={docUrl(p)} target="_blank" rel="noreferrer">{doc.docs.length > 1 ? `Original, page ${i + 1}` : 'See the original'}</a>)}
              {may && <button type="button" className="btn btn-secondary btn-sm" onClick={() => onFix(billToDraft(x, doc?.extras))}>Fix it</button>}
              {may && (sure
                ? <><span className={s.small}>Remove it for good?</span><button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => act(() => bills.remove(x.key), 'Removed.')}>Yes, remove</button><button type="button" className="cv-link" onClick={() => setSure(false)}>Keep it</button></>
                : <button type="button" className="cv-link" onClick={() => setSure(true)}>Remove</button>)}
            </>}
          </div>
        </div>
      </details>
    </li>
  );
}

/* ------------------------------------------------------------------ the whole thing */
const PAGE = 6;
/** Invoices waiting for a check that show before "Show more": the list never pushes the saved ones off the screen. */
const WAIT = 3;

/** At the top of the page, before the "On this page" bar shows: straight to adding one. */
export function InvoicesJump() {
  const role = useRole();
  if (role == null || !can(role, 'room.write')) return null;
  const go = () => { const el = document.getElementById('invoices'); el?.scrollIntoView({ block: 'start' }); el?.querySelector('button')?.focus({ preventScroll: true }); };
  return <div className={s.row}><button type="button" className="btn btn-secondary" onClick={go}>Add an invoice</button></div>;
}

/** @param {{ panel?: { onClose: () => void, onList?: () => void } }} p `panel`: drawn inside a side panel (the Data page), with a way to the plain price list. */
export function Invoices({ panel = null }) {
  const cv = useCv();
  const eng = useEngine();
  const role = useRole();
  const may = role != null && can(role, 'room.write');
  const { sample, today, ctx, book } = useBook();
  const bills = useBills(CV_D.id, ctx);
  const [open, setOpen] = React.useState(/** @type {any} */ (null)); // { type: 'check', item?, draft } | { type: 'mail' } | { type: 'say' }
  const [busy, setBusy] = React.useState(/** @type {string | null} */ (null));
  const [err, setErr] = React.useState(/** @type {string | null} */ (null));
  const [who, setWho] = React.useState(/** @type {string | null} */ (null));
  const [find, setFind] = React.useState('');
  const [shown, setShown] = React.useState(PAGE);
  const [over, setOver] = React.useState(false);
  const [more, setMore] = React.useState(false);
  const cam = React.useRef(/** @type {HTMLInputElement | null} */ (null)), file = React.useRef(/** @type {HTMLInputElement | null} */ (null));

  const act = async (what, said, word = 'Working') => { setBusy(word); setErr(null); try { const r = await what(); if (said) cv.toast(said); return r; } catch (e) { setErr(e.message || 'No connection.'); return null; } finally { setBusy(null); } };
  const take = (list) => act(async () => {
    const files = [...list];
    const sheets = files.filter((f) => SHEET.test(f.name)), rest = files.filter((f) => !SHEET.test(f.name));
    if (sheets.length) {
      const r = sheetBills(await Promise.all(sheets.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }))));
      if (r.bills.length) await bills.addBills(r.bills.slice(0, 40));
      else throw new Error(r.loose ? 'That file has items and prices but no invoice numbers or suppliers. Add it on the Data page as a price list.' : 'No invoices were found in that file. A photo or PDF of the invoice works too.');
    }
    if (rest.length) await bills.addFiles(rest);
  }, null, 'Adding');
  const picked = (e) => { const f = [...e.target.files]; e.target.value = ''; if (f.length) void take(f); };
  const check = (x) => setOpen({ type: 'check', ...x });
  const said = (seed) => {
    const vendor = seed.rows.find((r) => r.vendor)?.vendor ?? '';
    check({ draft: bills.read({ vendor, date: seed.rows.find((r) => r.date)?.date ?? today, lines: seed.rows.map((r) => ({ item: r.item, unit: r.unit, qty: r.qty, price: r.unit_price })) }) });
  };

  const items = bills.view?.items ?? [];
  // The same invoice photographed twice waits twice: the later copy says so, so it is removed, not checked again.
  const twins = new Set(); { const seen = new Set(); for (const i of items) { const k = i.draft?.invoice && `${i.draft.vendor}|${i.draft.invoice}`.toLowerCase(); if (k && seen.has(k)) twins.add(i.id); else if (k) seen.add(k); } }
  const clean = items.filter((i) => i.status === 'check' && checkBill(i.draft, ctx).clean);
  const q = find.trim().toLowerCase();
  const list = book.list.filter((x) => (!who || x.vendor === who) && (!q || `${x.vendor} ${x.invoice} ${x.lines.map((l) => l.item).join(' ')}`.toLowerCase().includes(q)));
  const top = Math.max(1, ...book.vendors.map((v) => v.cents));

  const closed = () => setOpen(null);
  const overlay = open?.type === 'check' ? <BillCheck key={open.item?.id ?? 'new'} start={open.draft} item={open.item} ctx={ctx} bills={bills} reads={!!bills.view?.reads} onClose={closed} onSaved={(d) => { closed(); cv.toast(savedSay(d)); }} />
    : open?.type === 'mail' ? <MailPanel bills={bills} onClose={closed} />
      : open?.type === 'say' ? <SidePanel over={CV_ROOM.short} title="Say it" onClose={closed} wide><SayIt server={eng.mode === 'server'} kinds={['invoices']} onReview={said} /></SidePanel> : null;

  // Two jobs, kept apart: putting an invoice in, and looking after the ones already in.
  const adding = (
    <>
      {may && (
        <div className={`${b.add} ${over ? b.addOver : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); if (e.dataTransfer.files.length) void take(e.dataTransfer.files); }}>
          <button type="button" className={`${b.way} ${b.wayTouch}`} disabled={!!busy} onClick={() => cam.current?.click()}><b>Take a photo</b><span>We fill in the rest</span></button>
          <button type="button" className={`${b.way} ${b.wayDesk}`} disabled={!!busy} onClick={() => file.current?.click()}><b>Add files</b><span>Photos, PDFs or spreadsheets</span></button>
          <button type="button" className={b.way} onClick={() => setOpen({ type: 'mail' })}><b>Forward an email</b><span className={bills.view?.mail.ready ? '' : b.keep}>{bills.view?.mail.ready ? 'From any supplier' : 'Coming soon'}</span></button>
          <button type="button" className={b.way} onClick={() => setOpen({ type: 'say' })}><b>Say it</b><span>Read it out loud</span></button>
          <button type="button" className={b.way} onClick={() => check({ draft: toDraft({ date: today, lines: [] }) })}><b>Type it</b><span>A few lines</span></button>
          <input ref={cam} type="file" accept="image/*" capture="environment" hidden onChange={picked} />
          <input ref={file} type="file" multiple accept="image/*,application/pdf,.csv,.tsv,.xlsx,.zip" hidden onChange={picked} />
        </div>
      )}
      {busy === 'Adding' && <p className={s.small} role="status">Adding it…</p>}
      {err && <Failed what="that" error={err} save kept="Nothing was changed." />}
      {bills.error && !bills.view && <Failed what="invoices waiting to be checked" error={bills.error} onRetry={bills.load} />}
      {eng.mode === 'server' && !bills.view && !bills.error && <Waiting what="invoices waiting to be checked" lines={1} />}

      {may && items.length > 0 && (
        <section className={b.part} aria-label="To check">
          <div className={b.partHead}><h4 className={b.h}>{many(items.length, 'invoice')} to check</h4>
            {clean.length > 1 && <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => act(async () => { const n = await bills.saveAll(clean.map((i) => i.id)); cv.toast(`${many(n, 'invoice')} saved.`); })}>Save the {clean.length} that add up</button>}</div>
          <ul className={b.list}>{items.slice(0, more ? items.length : WAIT).map((i) => <WaitingBill key={i.id} i={i} ctx={ctx} bills={bills} act={act} busy={!!busy} onOpen={check} twice={twins.has(i.id)} />)}</ul>
          {items.length > WAIT && <div className={s.row}><button type="button" className="btn btn-secondary btn-sm" aria-expanded={more} onClick={() => setMore(!more)}>{more ? 'Show fewer' : `Show ${items.length - WAIT} more`}</button></div>}
        </section>
      )}

      {may && sample && !items.length && !(CV_D.room.bills || []).length && (
        <p className={s.small}>See how it works: <button type="button" className="cv-link" onClick={() => check({ draft: bills.read(tryDraft(CV_D.room, today)) })}>check a sample invoice</button></p>
      )}
    </>
  );
  const managing = (
    <>
      {book.list.length > 0 ? (
        <section className={b.part} aria-label="Every invoice">
          <BigFig value={cvMoney(Math.round(book.cents / 100))} label={`on ${many(book.recent, 'invoice')}, ${dayWord(book.from)} to ${dayWord(book.to)}`} />
          {book.vendors.length > 1 && <div className={b.vendors} role="group" aria-label="Spend by supplier. Tap one to see only its invoices.">
            {book.vendors.map((v) => (
              <button key={v.vendor} type="button" className={`${b.vendor} ${who === v.vendor ? b.vendorOn : ''}`} aria-pressed={who === v.vendor} onClick={() => { setWho(who === v.vendor ? null : v.vendor); setShown(PAGE); }}>
                <span>{v.vendor}</span><span className={b.track}><i style={{ width: `${Math.max(2, (v.cents / top) * 100)}%` }} /></span><b>{cvMoney(Math.round(v.cents / 100))}</b>
              </button>
            ))}
          </div>}
          <div className={b.partHead}>
            <h4 className={b.h}>{who ? `${who} invoices` : 'Every invoice'}{sample && !(CV_D.room.bills || []).length && <span className={s.small}> · sample</span>}</h4>
            {book.list.length > PAGE && <input type="search" className={`${b.in} ${b.find}`} placeholder="Find a supplier, item or number" aria-label="Find an invoice" value={find} onChange={(e) => { setFind(e.target.value); setShown(PAGE); }} />}
          </div>
          <ul className={b.list}>{list.slice(0, shown).map((x) => <SavedBill key={x.key} x={x} doc={bills.view?.docs[x.key]} may={may} bills={bills} act={act} busy={!!busy} onFix={(draft) => check({ draft })} />)}</ul>
          {!list.length && <p className={s.small}>Nothing matches. {(who || find) && <button type="button" className="cv-link" onClick={() => { setWho(null); setFind(''); }}>Show them all</button>}</p>}
          {list.length > shown && <div className={s.row}><button type="button" className="btn btn-secondary btn-sm" onClick={() => setShown(shown + 20)}>Show {Math.min(20, list.length - shown)} more of {list.length - shown}</button></div>}
        </section>
      ) : <p className={s.body}>No invoices yet. Add one and you’ll see what it cost, who it came from and every price on it.</p>}
    </>
  );
  const list0 = panel?.onList && <p className={s.small}>Only have a list of prices? <button type="button" className="cv-link" onClick={panel.onList}>Type or upload a price list</button></p>;

  // One dialog at a time: on the Data page the check takes the panel's place and gives it back.
  if (panel) return overlay ?? <SidePanel over={CV_ROOM.short} title="Supplier invoices" onClose={panel.onClose} wide>
    {may && <section className={b.part} aria-label="Add an invoice"><h3 className={b.from}>Add an invoice</h3>{adding}{list0}</section>}
    <section className={b.part} aria-label="Your invoices"><h3 className={b.from}>Your invoices</h3>{managing}</section>
  </SidePanel>;
  return (
    <div className={b.two} id="invoices">
      {may && <div data-jump="Add an invoice"><Part n={1} title="Add an invoice" count={items.length || null} sub="Snap it. We fill it in. You give it a look."><div className={b.box}>{adding}</div></Part></div>}
      <div data-jump="Your invoices"><Part n={may ? 2 : 1} title="Your invoices and stock" sub="What you bought, who from, and what is left of it.">
        <div className={`${b.pair} ${CV_D.stock?.ready && CV_D.stock.low?.length ? b.shelfFirst : ''}`}><div className={b.box}>{managing}</div><div data-jump="On the shelf"><StockNow /></div></div>
      </Part></div>
      {overlay && createPortal(overlay, document.body)}
    </div>
  );
}

/* ------------------------------------------------------------------ from Today */
/** One tap to the camera from the page people open first. The rest happens in a panel right there, never on another page. */
export function SnapInvoice() {
  const role = useRole();
  // Drawn afresh when the panel closes, so its count is what the panel left behind.
  const [round, setRound] = React.useState(0);
  if (role == null || !can(role, 'room.write')) return null;
  return <SnapRow key={`${CV_D.id}-${round}`} onClosed={() => setRound((n) => n + 1)} />;
}

function SnapRow({ onClosed }) {
  const { ctx } = useBook();
  const bills = useBills(CV_D.id, ctx);
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState(/** @type {string | null} */ (null));
  const cam = React.useRef(/** @type {HTMLInputElement | null} */ (null));
  const waiting = bills.view?.items.length ?? 0;
  const snap = async (e) => {
    const f = [...e.target.files]; e.target.value = '';
    if (!f.length) return;
    setBusy(true); setErr(null);
    try { await bills.addFiles(f); setOpen(true); } catch (x) { setErr(x.message || 'No connection.'); } finally { setBusy(false); }
  };
  return (
    <div className={b.snap}>
      <span className={b.who}><b>Got a delivery?</b><span className={s.small}>Take a photo of the invoice. We fill it in.</span></span>
      <div className={`${s.row} ${b.acts}`}>
        {waiting > 0 && <button type="button" className="btn btn-secondary" onClick={() => setOpen(true)}>{many(waiting, 'invoice')} to check</button>}
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => cam.current?.click()}>{busy ? 'Adding it…' : 'Snap an invoice'}</button>
        <input ref={cam} type="file" accept="image/*" capture="environment" aria-label="Photo of an invoice" hidden onChange={snap} />
      </div>
      {err && <Failed what="that photo" save error={err} kept="Nothing was changed." />}
      {open && createPortal(<Invoices panel={{ onClose: () => { setOpen(false); onClosed(); } }} />, document.body)}
    </div>
  );
}
