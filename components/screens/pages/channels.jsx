'use client';

import * as React from 'react';
import { Button, Icon, RowMark } from '../../kit';
import { engine, useEngine } from '../../engine';
import { CV_D, CV_DS, CV_ROOM, Claim, cvMoney, useCv } from '../core';
import { DenseChannels } from '../dense-sections';
import { PackPrices, PackUse } from '../packaging';
import { AllGood, BigFig, Call, Chip, LeverPage, Notes, Seg, plural, useLevers } from '../lever';
import { bridgeOf, channelsNeeds, channelsView, feeInputRows, keptOf, specInputRows, supplyInvoiceRows } from '../../../lib/data/page/channels';
import { ORDER_LINES } from '../../../lib/data/packaging';
import { analyze, checkRows } from '../../../lib/data/page/inputs';
import { saveList } from './inputs-data';
import s from './channels.module.css';
import hs from '../handled.module.css';

/* ================================================================ Sales channels
 * What every dine-in, takeout and delivery order leaves you, down to the cent:
 * food, the app's or the card's fee, every box, bag, napkin and sauce cup, and
 * refunds. The big number is the Lever Check card's. The call is the delivery
 * markup. Packaging specs per dish are the standard the line packs to; costs
 * come from the restaurant's invoices, or a typical case price until then. */

const c2 = (v) => cvMoney(v, { cents: true });
/** Under a dollar, in cents (7.6¢, 20¢): packaging reads in one unit. */
const c3 = (v) => (v < 1 ? `${v < 0.1 ? (v * 100).toFixed(1) : Math.round(v * 100)}¢` : c2(v));
const qtyText = (q) => (Math.abs(q - Math.round(q)) < 0.05 ? String(Math.round(q)) : q.toFixed(1));

/** Save rows of one input kind for this room, the way the Data page does (same checks on browser and server). */
function useSaveInput() {
  const eng = useEngine();
  const cv = useCv();
  return React.useCallback(async (kind, rows, summary, confirmed = false) => {
    const room = CV_DS.rooms[CV_D.id];
    const res = checkRows(kind, rows, room, undefined);
    if (!res.ok) return { error: res.error };
    const a = analyze({ base: eng.base, inputs: eng.inputs, roomId: CV_D.id, kind, rows: res.rows, windows: eng.windows, issues: res.issues });
    if (a.confirm.length && !confirmed) return { confirm: a.confirm };
    if (eng.mode === 'server') {
      /* With the version of the list on screen, as the Data editor and Menu save: a colleague's save in between is
         refused (409), never overwritten, and their rows are read in. */
      const r = await saveList({ roomId: CV_D.id, kind, rows: res.rows, summary, confirm: confirmed });
      if (!r.ok) return { error: `${r.error} Their change is on screen now.` };
    } else {
      engine.commit(kind, CV_D.id, a.rows, summary);
    }
    cv.toast?.(`${summary}. Saved for ${CV_ROOM.short || CV_ROOM.name}; every order here is recomputed.`);
    return { ok: true };
  }, [eng, cv]);
}

/* ---------------------------------------------------------------- the picture: how much of each dollar you keep */
/** One bar per way of selling on one 0 to $1 scale: the cents of every dollar it keeps. A tap picks the bridge below. */
function KeepBars({ v, sel, onSel }) {
  const total = v.groups.reduce((t, g) => t + g.sales, 0) || 1;
  const leak = (g) => v.dine && g.k !== 'dine' && g.per100 < v.dine.per100 - 20;
  return (
    <div className={s.keep} role="group" aria-label="Cents kept of every dollar, by way of selling. Pick one to see where its money goes.">
      {v.groups.map((g) => (
        /* One number per row (the cents kept); its share of sales and its orders are in the detail's table, and said to screen readers. */
        <button key={g.k} type="button" className={`${s.keepRow} ${sel === g.k ? s.keepOn : ''}`} aria-pressed={sel === g.k} onClick={() => onSel(g.k)}
          aria-label={`${g.name}: keeps ${keptOf(g)} of every dollar. ${Math.round((g.sales / total) * 100)}% of sales, ${Math.round(g.orders).toLocaleString('en-US')} orders this week.`}>
          <span className={s.keepName}><span className={s.keepLabel}><Icon name={g.icon} size={17} />{g.name}</span></span>
          <span className={s.keepTrack} aria-hidden="true"><i className={leak(g) ? s.keepBad : s.keepGood} style={{ width: `${Math.max(2, Math.min(100, g.per100))}%` }} /></span>
          <span className={s.keepVal}><b className={leak(g) ? s.bad : s.good}>{keptOf(g)}</b></span>
        </button>
      ))}
    </div>
  );
}

/** The bridge from one average order down to what's left: the order, each cost as a step down, then what's left. */
function Bridge({ g }) {
  const b = bridgeOf(g);
  const pct = (x) => `${Math.max(0, Math.min(100, (x / b.check) * 100))}%`;
  let level = b.check;
  const rows = b.steps.map((st) => { const r = { ...st, from: level - st.v }; level -= st.v; return r; });
  return (
    <div className={s.bridge} role="group" aria-label={`A ${g.name.toLowerCase()} order: ${c2(b.check)}, ${b.steps.map((x) => `${x.label.toLowerCase()} ${c2(x.v)}`).join(', ')}, ${c2(b.left)} left`}>
      <span className={s.bridgeHead}>A {g.name === 'Delivery apps' ? 'delivery' : g.name.toLowerCase()} order, {c2(b.check)} down to <b className={s.good}>{c2(b.left)}</b> left</span>
      <div className={s.bRow}><span className={s.bName}>The order</span><span className={s.bTrack}><i className={s.bOrder} style={{ left: 0, width: '100%' }} /></span><span className={s.bVal}>{c2(b.check)}</span></div>
      {rows.map((r) => (
        <div key={r.k} className={`${s.bRow} ${r.leak ? s.bLeak : ''}`}>
          <span className={s.bName}>{r.label}</span>
          <span className={s.bTrack}><i className={r.leak ? s.bBad : s.bCost} style={{ left: pct(r.from), width: pct(r.v) }} /></span>
          <span className={s.bVal}>−{c3(r.v)}</span>
        </div>
      ))}
      <div className={`${s.bRow} ${s.bTotal}`}><span className={s.bName}>Left for you</span><span className={s.bTrack}><i className={s.bLeft} style={{ left: 0, width: pct(b.left) }} /></span><span className={s.bVal}><b className={s.good}>{c2(b.left)}</b></span></div>
    </div>
  );
}

/** Under the call: what one delivery order leaves now against with the markup, as two bars. */
function CallCompare({ v }) {
  const d = v.del;
  if (!d || d.call == null) return null;
  const top = Math.max(d.left, d.call);
  const rows = [['Now', d.left, null], ['With the markup', d.call, 'est']];
  return (
    <div className={s.compare} role="group" aria-label="Left from each delivery order">
      <span className={s.faint}>Left from each delivery order</span>
      {rows.map(([label, val, claim]) => (
        <div key={label} className={s.cmpRow}>
          <span className={s.cmpName}>{label}{claim && <Claim k={claim} />}</span>
          <b className={s.cmpVal}>{c2(val)}</b>
          <span className={s.cmpTrack}><i className={claim ? s.cmpCall : s.cmpNow} style={{ width: `${(val / top) * 100}%` }} /></span>
        </div>
      ))}
      <span className={s.faint}>A delivery price can’t be tested here yet, so this stays an estimate.</span>
    </div>
  );
}

/* ---------------------------------------------------------------- detail 1: every cent of one order */
function Receipt({ c, onEdit }) {
  const p = c.parts;
  const app = c.k === 'dd' || c.k === 'ue';
  const lines = [
    ['Food', p.food, 'mod', 'This week’s food cost rate × the order'],
    [`${app ? 'App fee' : 'Card fee'} ${+(c.fee * 100).toFixed(1)}%`, c.per.rateFee, c.feeEntered ? 'obs' : 'est', c.feeEntered ? 'Your rate, from your statement' : 'A standard rate until you enter yours'],
    c.perOrderFee ? ['Flat fee', c.per.flatFee, 'obs', 'Your flat fee per order'] : null,
    c.box ? ['Packaging', p.packaging, c.box.claim, `${c.box.lines.length} supplies, packed to spec`] : null,
    ['Refunds', p.refunds, 'obs', 'This week’s refunds ÷ orders'],
  ].filter((l) => l && (l[1] > 0.004 || l[0] === 'Food'));
  return (
    <div className={s.receipt}>
      <div className={s.receiptHead}><b>{c.name}</b><span className={s.small}>{Math.round(c.orders)} orders this week</span></div>
      <div className={s.rLine}><span>Average order</span><b>{c2(c.per.check)}</b></div>
      {lines.map(([label, val, claim, how]) => (
        <div key={label} className={s.rLine} title={how}><span>{label}</span><span className={s.rVal}>{claim !== 'obs' && <Claim k={claim} bare />}−{c2(val)}</span></div>
      ))}
      <div className={`${s.rLine} ${s.rTotal}`}><span>Left for you</span><b className={c.per.left / c.per.check < 0.5 ? s.bad : s.good}>{c2(c.per.left)}</b></div>
      <button type="button" className="cv-link" onClick={onEdit}>{c.feeEntered ? 'Change' : 'Enter'} your {app ? 'app' : 'card'} fees</button>
    </div>
  );
}

function FeeForm({ c, raw, onDone }) {
  const eng = useEngine();
  const save = useSaveInput();
  const [rate, setRate] = React.useState(c.fee == null ? '' : String(+(c.fee * 100).toFixed(2)));
  const [flat, setFlat] = React.useState(String(c.perOrderFee || 0));
  const [msg, setMsg] = React.useState(null);
  const [ask, setAsk] = React.useState(null);
  const go = async (confirmed) => {
    setMsg(null);
    if (rate.trim() === '' || !Number.isFinite(Number(rate))) { setMsg('Enter the rate from your statement.'); return; }
    const prior = eng.inputs?.[CV_D.id]?.channels?.rows;
    const rows = feeInputRows(prior, raw, { feePct: Number(rate), perOrderFee: Number(flat) });
    try {
      const r = await save('channels', rows, `${c.name} fees: ${Number(rate)}% + ${c2(Number(flat))} per order`, confirmed);
      if (r.error) setMsg(r.error); else if (r.confirm) setAsk(r.confirm); else onDone();
    } catch (e) { setMsg(`Not saved: ${e.message}. What you typed is still here.`); }
  };
  return (
    <div className={s.form}>
      <b>{c.name} fees, from your statement</b>
      <label className={s.field}><span>{c.k === 'dd' || c.k === 'ue' ? 'Commission' : 'Card rate'}, % of sales</span><input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} /></label>
      <label className={s.field}><span>Flat fee per order, $</span><input inputMode="decimal" value={flat} onChange={(e) => setFlat(e.target.value)} /></label>
      {msg && <span className={s.err} role="alert">{msg}</span>}
      {ask && <span className={s.small}>{ask.map((a) => a.text || a).join(' ')}</span>}
      <div className={s.formRow}>
        <Button variant="secondary" size="sm" icon="Check" onClick={() => go(!!ask)}>{ask ? 'Save anyway' : 'Save'}</Button>
        <button type="button" className="cv-link" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

function EveryCent({ v }) {
  const [edit, setEdit] = React.useState(null);
  const chans = v.groups.flatMap((g) => g.channels).filter((c) => c.per);
  const raw = (k) => CV_D.chan.channels.find((x) => x.k === k);
  return (
    <>
      <div className={s.receipts}>
        {chans.map((c) => (edit === c.k
          ? <FeeForm key={c.k} c={c} raw={raw(c.k)} onDone={() => setEdit(null)} />
          : <Receipt key={c.k} c={c} onEdit={() => setEdit(c.k)} />))}
      </div>
      <span className={s.claimKey}><Claim k="mod" /><Claim k="est" />Unmarked lines are your own data.</span>
      <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="This week by channel">
        <table className="cv-table">
          <thead><tr><th>This week</th><th className="r">Sales</th><th className="r">Orders</th><th className="r">Food</th><th className="r">Fees</th><th className="r">Packaging</th><th className="r">Refunds</th><th className="r">Left over</th></tr></thead>
          <tbody>
            {CV_D.chan.channels.map((c) => {
              const m = (v) => (v == null ? '—' : cvMoney(Math.round(v)));
              return (
                <tr key={c.k}>
                  <td style={{ fontWeight: 600 }}>{c.name}</td>
                  <td className="r">{m(c.sales)}</td>
                  <td className="r">{Math.round(c.orders || 0)}</td>
                  <td className="r">{m(c.food)}</td>
                  <td className="r">{m(c.fees)}</td>
                  <td className="r">{m(c.packaging)}</td>
                  <td className="r">{m(c.refunds)}</td>
                  <td className="r" style={{ fontWeight: 600 }}>{c.contrib == null ? <span className="cv-xs cv-faint">Add its fees</span> : m(c.contrib)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- detail 2: packaging, supply by supply */
function PriceForm({ supply, onDone }) {
  const eng = useEngine();
  const save = useSaveInput();
  const [price, setPrice] = React.useState('');
  const [per, setPer] = React.useState(String(supply.per));
  const [cases, setCases] = React.useState('1');
  const [vendor, setVendor] = React.useState(supply.vendor || '');
  const [msg, setMsg] = React.useState(null);
  const [ask, setAsk] = React.useState(null);
  const unit = Number(price) / Math.max(1, Number(per) || 1);
  const go = async (confirmed) => {
    setMsg(null);
    if (!(Number(price) > 0)) { setMsg('Enter what one case costs.'); return; }
    const rows = supplyInvoiceRows(eng.inputs?.[CV_D.id]?.invoices?.rows, { name: supply.name, vendor: vendor.trim(), casePrice: Number(price), per: Math.round(Number(per)) || 1, cases: Number(cases) });
    try {
      const r = await save('invoices', rows, `${supply.name}: ${c2(Number(price))} a case of ${per}`, confirmed);
      if (r.error) setMsg(r.error); else if (r.confirm) setAsk(r.confirm); else onDone();
    } catch (e) { setMsg(`Not saved: ${e.message}. What you typed is still here.`); }
  };
  return (
    <div className={s.form}>
      <b>What you pay for {supply.name.toLowerCase()}</b>
      <div className={s.formGrid}>
        <label className={s.field}><span>Case price, $</span><input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder={String(supply.casePrice)} /></label>
        <label className={s.field}><span>Pieces in a case</span><input inputMode="numeric" value={per} onChange={(e) => setPer(e.target.value)} /></label>
        <label className={s.field}><span>Cases bought, last 28 days</span><input inputMode="numeric" value={cases} onChange={(e) => setCases(e.target.value)} /></label>
        <label className={s.field}><span>Supplier</span><input value={vendor} onChange={(e) => setVendor(e.target.value)} placeholder="Optional" /></label>
      </div>
      {Number(price) > 0 && <span className={s.small}>That is {c3(unit)} a piece.</span>}
      {msg && <span className={s.err} role="alert">{msg}</span>}
      {ask && <span className={s.small}>{ask.map((a) => a.text || a).join(' ')}</span>}
      <div className={s.formRow}>
        <Button variant="secondary" size="sm" icon="Check" onClick={() => go(!!ask)}>{ask ? 'Save anyway' : 'Save as an invoice line'}</Button>
        <button type="button" className="cv-link" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

function Packaging({ v }) {
  const [kind, setKind] = React.useState(v.delBox ? 'delivery' : 'take');
  const [edit, setEdit] = React.useState(null);
  const box = kind === 'delivery' ? v.delBox : v.takeBox;
  const supplies = CV_D.pack.supplies;
  const topCost = Math.max(0.0001, ...(box?.lines || []).map((l) => l.cost));
  if (!box) return <p className={s.small}>No takeout or delivery orders this week, so there is no packaging to cost.</p>;
  return (
    <>
      <div className={s.packHead}>
        <Seg value={kind} onChange={setKind} label="Which order" options={[v.takeBox && ['take', 'A takeout order', 'ShoppingBag'], v.delBox && ['delivery', 'A delivery order', 'Bike']].filter(Boolean)} />
        <span className={s.packTotal}><b>{c2(box.total)}</b> packaging per order<Claim k={box.claim} /></span>
      </div>
      <span className={s.small} title="The average order ÷ the average to-go dish, each packed to its spec, plus the bag, napkins, cutlery and label every order gets">About {box.dishesPer.toFixed(1)} dishes in a {kind === 'delivery' ? 'delivery' : 'takeout'} order. Prices are from your invoices unless marked.</span>
      <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Packaging for one order">
        <table className="cv-table">
          <thead><tr><th>Supply</th><th className="r">Per order</th><th className="r">A piece</th><th className="r">Cost</th><th><span className="sr-only">Share of the order’s packaging</span></th></tr></thead>
          <tbody>
            {box.lines.map((l) => {
              const sup = supplies.find((x) => x.id === l.id);
              return (
                <React.Fragment key={l.id}>
                  <tr>
                    <td><b>{l.name}</b> <span className={s.faint}>{l.size}</span></td>
                    <td className="r">{qtyText(l.qty)}</td>
                    <td className="r">{c3(l.unitCost)}</td>
                    <td className="r" style={{ fontWeight: 600 }}>{c3(l.cost)}</td>
                    <td className={s.shareCell}>{l.src === 'invoice'
                      ? <span className={s.share} aria-hidden="true" title={`From your invoice: ${sup?.line?.item || ''}${sup?.piecesAssumed ? ' (count per case assumed)' : ''}`}><i style={{ width: `${Math.max(3, (l.cost / topCost) * 100)}%` }} /></span>
                      : <span className={s.srcRow}><Claim k="est" label="Typical price" /><button type="button" className="cv-link" onClick={() => setEdit(l.id)}>Enter yours</button></span>}</td>
                  </tr>
                  {edit === l.id && sup && <tr><td colSpan={5}><PriceForm supply={sup} onDone={() => setEdit(null)} /></td></tr>}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- detail 3: the packing spec, dish by dish */
function SpecEditor({ forLabel, items, onDone }) {
  const eng = useEngine();
  const save = useSaveInput();
  const supplies = CV_D.pack.supplies;
  const [rows, setRows] = React.useState(items.map(([id, q]) => [supplies.find((x) => x.id === id)?.name || id, q]));
  const [msg, setMsg] = React.useState(null);
  const set = (i, j, val) => setRows((r) => r.map((x, k) => (k === i ? (j === 0 ? [val, x[1]] : [x[0], val]) : x)));
  const go = async () => {
    setMsg(null);
    const next = specInputRows(eng.inputs?.[CV_D.id]?.packaging?.rows, forLabel, rows.map(([n, q]) => [n, Number(q) || 0]));
    try {
      const r = await save('packaging', next, `Packing spec for ${forLabel.toLowerCase()} updated`, true);
      if (r.error) setMsg(r.error); else onDone();
    } catch (e) { setMsg(`Not saved: ${e.message}. What you typed is still here.`); }
  };
  return (
    <div className={s.form}>
      <b>{forLabel}: what goes in</b>
      {rows.map(([n, q], i) => (
        <div key={i} className={s.specEdit}>
          <select aria-label="Supply" value={n} onChange={(e) => set(i, 0, e.target.value)}>
            {supplies.map((x) => <option key={x.id} value={x.name}>{x.name}</option>)}
          </select>
          <input aria-label="How many" inputMode="numeric" value={q} onChange={(e) => set(i, 1, e.target.value)} />
          <button type="button" className="cv-link" onClick={() => setRows((r) => r.filter((_, k) => k !== i))}>Remove</button>
        </div>
      ))}
      <button type="button" className="cv-link" onClick={() => setRows((r) => [...r, [supplies[0].name, 1]])}>Add a supply</button>
      {msg && <span className={s.err} role="alert">{msg}</span>}
      <div className={s.formRow}>
        <Button variant="secondary" size="sm" icon="Check" onClick={go}>Save the spec</Button>
        <button type="button" className="cv-link" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

function SpecCard({ title, sub, items, cost, src, onEdit }) {
  const supplies = CV_D.pack.supplies;
  return (
    <div className={s.spec}>
      <div className={s.specTop}><b>{title}</b><span className={s.specCost}>{c2(cost)}</span></div>
      {sub && <span className={s.faint}>{sub}</span>}
      <ul className={s.specList}>
        {items.length ? items.map(([id, q]) => <li key={id}><b>{q}×</b> {supplies.find((x) => x.id === id)?.name || id}</li>) : <li className={s.faint}>Not sold to go</li>}
      </ul>
      <div className={s.specFoot}>
        {src === 'yours' ? <Chip tone="good" icon="CircleCheck">Your spec</Chip> : <span />}
        <button type="button" className="cv-link" onClick={onEdit}>Edit</button>
      </div>
    </div>
  );
}

function Specs() {
  const [edit, setEdit] = React.useState(null);
  const [all, setAll] = React.useState(false);
  const p = CV_D.pack;
  const cost = (items) => items.reduce((t, [id, q]) => t + q * (p.supplies.find((x) => x.id === id)?.unitCost || 0), 0);
  const dishes = p.dishes.filter((d) => d.units > 0 && (d.out || d.src === 'yours')).sort((a, b) => b.units - a.units);
  const shown = all ? dishes : dishes.slice(0, 8);
  const kits = [['take', ORDER_LINES[0], 'The bag and extras on top of the dishes'], ['delivery', ORDER_LINES[1], 'Sealed, so nothing is opened on the way']];
  return (
    <>
      <p className={s.small}>Pack every to-go order the same way: it costs the same each time and nothing is forgotten.</p>
      <div className={s.specs}>
        {kits.map(([k, label, sub]) => (edit === label
          ? <SpecEditor key={k} forLabel={label} items={p.kits[k].items} onDone={() => setEdit(null)} />
          : <SpecCard key={k} title={label} sub={sub} items={p.kits[k].items} cost={cost(p.kits[k].items)} src={p.kits[k].src} onEdit={() => setEdit(label)} />))}
        {shown.map((d) => (edit === d.name
          ? <SpecEditor key={d.key} forLabel={d.name} items={d.items} onDone={() => setEdit(null)} />
          : <SpecCard key={d.key} title={d.name} sub={`${d.units} sold a week, all channels`} items={d.items} cost={d.cost} src={d.src} onEdit={() => setEdit(d.name)} />))}
      </div>
      {dishes.length > 8 && <button type="button" className="cv-link" onClick={() => setAll((a) => !a)}>{all ? 'Show fewer dishes' : `Show all ${dishes.length} dishes`}</button>}
    </>
  );
}

/* ---------------------------------------------------------------- part 3: what Coversight is doing on its own */
/** The page's standing work as a checklist, one line each, the way Today lists what it's handling: a green check
 * because Coversight is doing it, a plain status, money only where there is some. Each opens its proof in place. */
function Handling({ v, onOpen }) {
  const p = CV_D.pack;
  const chans = v.groups.flatMap((g) => g.channels).filter((c) => c.per);
  const ownFees = chans.filter((c) => c.feeEntered).length;
  const priced = v.priced.invoice + v.priced.standard; // supplies with a price, from invoices or typical
  const rises = p?.rises || [];
  const u = p?.use;
  const ownSpecs = p?.ownSpecs || 0;
  const specDishes = (p?.dishes || []).filter((d) => d.units > 0 && (d.out || d.src === 'yours')).length;
  const rows = [
    { tab: 'cents', title: 'Costing every order to the cent', sub: ownFees === chans.length ? 'With your own fee rates' : 'Standard fees until you enter yours', chip: ownFees === chans.length ? ['good', 'Your fees'] : ['warn', 'Standard fees'] },
    p && { tab: 'pack', title: 'Reading packaging prices off your invoices', sub: !v.priced.invoice ? 'Typical prices until your invoices come in' : v.priced.invoice === priced ? 'Every supply from your invoices' : 'Some from your invoices, the rest typical', chip: rises.length ? ['warn', `${rises.length} rose, email drafted`] : ['good', 'No rises'] },
    u?.rows?.length && { tab: 'use', title: 'Checking what you buy against what orders use', sub: u.flagged.length ? `${u.flagged.map((r) => r.name.toLowerCase()).join(' and ').replace(/^./, (c) => c.toUpperCase())}: more than orders need` : 'Everything in line', chip: u.flagged.length ? ['warn', `${u.flagged.length} over`] : ['good', 'In line'], money: u.flagged.length ? Math.round(u.week) : null },
    p && { tab: 'spec', title: 'Packing every to-go order the same way', sub: specDishes ? 'Dish by dish, plus the bag and extras' : 'Nothing sold to go yet', chip: ownSpecs ? ['good', `${ownSpecs} yours`] : ['mute', 'Standard specs'] },
  ].filter(Boolean);
  return (
    <ul className={`${hs.list} ${s.handling}`} aria-label="What Coversight is doing on this page">
      {rows.map((r) => (
        <li key={r.tab} className={hs.line}>
          <button type="button" className={`${hs.lineBtn} ${s.handlingBtn}`} onClick={() => onOpen(r.tab)}>
            <RowMark name="CircleCheck" size={18} className={s.handledTick} />
            <span className={hs.text}><span className={hs.title}>{r.title}</span><span className={hs.sub}>{r.sub}</span></span>
            <Chip tone={r.chip[0]}>{r.chip[1]}</Chip>
            <span className={hs.money}>{r.money != null && <><b>{cvMoney(r.money)}</b><span className={s.faint}>/wk</span><Claim k="est" label="Potential" /></>}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/* ---------------------------------------------------------------- a room on its own data: what is still missing */
/** Until every channel's order can be split, the page lists what it still needs (channelsNeeds, the same list as
 * Lever Check's) and takes the fee rates and a packaging price right here; plate costs come from the menu on Data. */
function SetupSteps() {
  const cv = useCv();
  const [edit, setEdit] = React.useState(null);
  const [supplyId, setSupplyId] = React.useState(null);
  const steps = channelsNeeds(CV_D);
  if (!steps.some((x) => x.done)) return null; // no sales by channel yet: the headline already says so
  const chans = CV_D.chan.channels;
  const supplies = CV_D.pack?.supplies || [];
  const kit = CV_D.pack?.kits?.delivery?.items?.[0]?.[0] || CV_D.pack?.kits?.take?.items?.[0]?.[0];
  const supply = supplies.find((x) => x.id === (supplyId || kit)) || supplies[0];
  const say = {
    fees: (st) => (st.done ? 'Fee rates entered' : `Fee rate for ${st.channels.join(', ')}: from your app or card statement`),
    packaging: (st) => (st.done ? 'Packaging priced' : 'What you pay for one packaging supply (the rest use typical prices until you enter them)'),
    food: (st) => (st.done ? 'Food cost known' : 'Plate costs for your menu, so each order’s food is known'),
    sales: () => 'Sales by channel entered',
  };
  return (
    <section className={s.setup} aria-label="What this page still needs">
      <h3 className={s.setupTitle}>{plural(steps.filter((x) => !x.done).length, 'thing')} left before every order is split to the cent</h3>
      <ol className={s.setupList}>
        {steps.map((st) => (
          <li key={st.k} className={s.setupRow}>
            <span className={s.setupLine}>
              <RowMark name={st.done ? 'CircleCheck' : 'Circle'} size={16} className={st.done ? s.good : undefined} />
              <span className={st.done ? s.faint : undefined}>{say[st.k](st)}</span>
            </span>
            {!st.done && st.k === 'fees' && (
              <span className={s.setupDo}>{st.channels.map((name) => {
                const c = chans.find((x) => x.name === name);
                return edit === `fee:${c.k}`
                  ? <FeeForm key={c.k} c={{ ...c, feeEntered: false }} raw={c} onDone={() => setEdit(null)} />
                  : <button key={c.k} type="button" className="cv-link" onClick={() => setEdit(`fee:${c.k}`)}>Enter {c.name}’s fee</button>;
              })}</span>
            )}
            {!st.done && st.k === 'packaging' && supply && (
              <span className={s.setupDo}>{edit === 'pack'
                ? <>
                    <label className={s.field}><span>Supply</span>
                      <select value={supply.id} onChange={(e) => setSupplyId(e.target.value)}>{supplies.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
                    </label>
                    <PriceForm key={supply.id} supply={supply} onDone={() => setEdit(null)} />
                  </>
                : <button type="button" className="cv-link" onClick={() => setEdit('pack')}>Enter a packaging price</button>}</span>
            )}
            {!st.done && st.k === 'food' && <span className={s.setupDo}><button type="button" className="cv-link" onClick={() => cv.go('inputs')}>Add plate costs on Data</button></span>}
          </li>
        ))}
      </ol>
    </section>
  );
}

/* ---------------------------------------------------------------- the page */
function CvChannels() {
  const cv = useCv();
  const lever = useLevers()('channels');
  const v = channelsView(CV_D);
  const C = CV_D.chan;
  const [tab, setTab] = React.useState('cents');
  const [detail, setDetail] = React.useState(false);
  const [sel, setSel] = React.useState(null);
  const worst = [...v.groups].sort((a, b) => a.per100 - b.per100)[0];
  const selG = v.groups.find((g) => g.k === sel) || v.del || worst || null;
  const openTab = (k) => { setTab(k); setDetail(true); requestAnimationFrame(() => {
    const el = document.getElementById('lever-detail');
    el?.scrollIntoView({ behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    el?.focus({ preventScroll: true }); // keyboard and screen-reader users land on what they opened
  }); };
  const offBy = C.total - CV_D.week.net;
  const fix = lever?.fix;
  /* A real room with some sales by channel: the first step still open. Fees and a packaging price are entered right
     here (SetupSteps), so the page's button doesn't send the person to Data for them. */
  const setup = lever?.status === 'nodata' && CV_D.room.ownBase ? channelsNeeds(CV_D).find((x) => !x.done)?.k || null : null;

  return (
    <LeverPage name="Sales channels" lever={setup && ['fees', 'packaging'].includes(setup) ? { ...lever, next: false } : lever} title={v.title} todo={fix ? 1 : 0}
      after={setup ? <SetupSteps /> : null}
      handling={<Handling v={v} onOpen={openTab} />} detailOpen={detail} onDetail={setDetail}
      call={fix
        ? <Call page="channels" feeds={['Toast', 'Delivery statements']} fix={fix} title="Charge 10% more on the delivery apps" line={`The apps take ${c2(v.appCut)} of every delivery order, but your delivery menu charges dining-room prices.`} cta="Review the 10% markup" icon="Tag" onAct={() => cv.approve('delivery-markup')} after={<CallCompare v={v} />} />
        : <AllGood title={v.del ? 'Every way you sell is paying its way' : 'Nothing to do here yet'} line={v.del ? 'We’ll tell you if the apps’ cut, packaging or refunds start to climb.' : 'When delivery orders show up, this page shows what each one leaves you.'} />}
      picTitle="Cents you keep of every dollar" picSub="This week, after food, fees, packaging and refunds, before staff pay"
      picture={<>
        {/* The delivery bar carries the Lever Check card's number; the big figure shows only when it can't (costs not entered yet). */}
        {lever?.big && !v.del && <BigFig value={lever.big.value} label={lever.big.label} claim={lever.big.claim} />}
        {v.groups.length > 0 && <>
          <span className={s.faint}>Tap one to see where its money goes <Claim k="mod" label="Worked out" /></span>
          <KeepBars v={v} sel={selG?.k} onSel={setSel} />
          {selG && <Bridge g={selG} />}
        </>}
      </>}
      detailHint="Every cent of an order, packaging supply by supply, the packing spec per dish">
      <Seg value={tab} onChange={setTab} label="Detail" options={[['cents', 'Every cent', 'Receipt'], ['pack', 'Packaging', 'Package'], ['use', 'Used vs bought', 'Scale'], ['spec', 'Packing specs', 'ClipboardList']]} />
      {tab === 'cents' && <EveryCent v={v} />}
      {tab === 'pack' && <Packaging v={v} />}
      {tab === 'use' && <PackUse />}
      {tab === 'spec' && <Specs />}
      {tab === 'pack' && <PackPrices />}
      {tab === 'cents' && <details className={s.more}><summary>Sales by channel, month by month</summary><DenseChannels /></details>}
      <details className={s.more}><summary>How these numbers are worked out</summary><Notes>
        {v.del && <li>Delivery is {(C.deliveryShare * 100).toFixed(0)}% of sales. Refunds for missing or wrong items cost {cvMoney(Math.round(C.deliveryRefunds))} this week; a bag check against the packing spec catches most of them.</li>}
        {fix && <li>The markup is a range because no delivery price here has ever moved. Coversight can’t run a test on a delivery price yet, so nothing from a markup is ever counted as saved: it stays Estimated.</li>}
        <li>Unmarked numbers come from the restaurant’s own data. An average order is the week’s sales ÷ orders; food is this week’s food cost rate. What’s left is before staff pay.</li>
        <li>Packaging prices: {v.priced.invoice ? `${v.priced.invoice} from your invoices, ` : ''}{v.priced.standard ? `${v.priced.standard} typical case prices until your invoice or entry replaces them` : 'all from your invoices'}. Dine-in has no packaging counted; boxes for leftovers aren’t tracked yet.</li>
        {CV_D.room.fromToast && <li>Sales, orders and refunds are from your Toast data through {CV_D.room.fromToast.end}. App and card fees are standard rates until you enter your statements.</li>}
        <li>DoorDash, Uber Eats and card-processor statements connect later; until then, enter the fees on any order above.</li>
        {C.channels.some((c) => c.none) && <li>No sales in your data on: {C.channels.filter((c) => c.none).map((c) => c.name).join(', ')}.</li>}
        {Math.abs(offBy) > CV_D.week.net * 0.03 && <li>Channel sales add up to {cvMoney(Math.round(C.total))}, {cvMoney(Math.round(Math.abs(offBy)))} {offBy > 0 ? 'more' : 'less'} than the register’s sales this week. Hand-entered figures are shown as entered.</li>}
      </Notes></details>
    </LeverPage>
  );
}

export { CvChannels };
