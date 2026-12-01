'use client';

import * as React from 'react';
import { Icon } from '../kit';
import { CV_D, CV_ROOM, Claim, cvMoney } from './core';
import { OVER_TOL, matchSupply } from '../../lib/data/packaging';
import { Bars, Key, leverStyles as s } from './lever';

/* ================================================================ Packaging, shared
 * Used by Sales channels, Supplier prices and Food used, so the three pages show
 * the same packaging figures from `d.pack` (lib/data/packaging.js): what was
 * bought against what the orders needed, and which packaging prices rose. */

const LOOKS_PACKAGING = /to.?go|container|packag|napkin|\bcups?\b|\bbags?\b|\blids?\b|clamshell|cutlery/i;
const c2 = (v) => cvMoney(v, { cents: true });
const n = (v) => Math.round(v).toLocaleString('en-US');

/** Packaging bought against packaging the orders needed, last 28 days. */
export function PackUse({ compact = false }) {
  const u = CV_D.pack?.use;
  if (!u || !u.rows.length) {
    return <p className={s.small}>Add your packaging invoice lines and Coversight checks what you bought against what your to-go orders needed.</p>;
  }
  const max = Math.max(1, ...u.rows.map((r) => r.ratio));
  const rows = compact ? u.rows.slice(0, 5) : u.rows;
  return (
    <div className={s.why} style={{ paddingTop: 0 }}>
      <h4 className={s.whyH}>{u.flagged.length ? `${u.flagged.map((r) => r.name.toLowerCase()).join(' and ').replace(/^./, (c) => c.toUpperCase())} ${u.flagged.length === 1 ? 'goes' : 'go'} out faster than orders need` : 'Packaging bought matches what orders need'}</h4>
      {u.flagged.length > 0 && (
        <span className={s.stake}><Icon name="TrendingUp" size={16} />Could keep about <b>{cvMoney(Math.round(u.week))} a week</b><Claim k="est" label="Potential" /></span>
      )}
      <Bars label="Bought for every piece the orders needed, last 28 days" rows={rows.map((r) => ({
        key: r.id, label: r.name, frac: r.ratio / max, tick: 1 / max, tickLabel: 'What the orders needed',
        text: `${r.ratio.toFixed(1)}×`, tone: r.flagged ? 'bad' : r.ratio > 1 + OVER_TOL ? 'mute' : 'good',
      }))} />
      <Key items={[['tick', 'What 28 days of orders needed'], ['ok', 'In line'], ['bad', 'More than a case over']]} />
      {u.rows.some((r) => !r.flagged && r.ratio > 1 + OVER_TOL) && <span className={s.small}>Grey: one case bought this month, more than a month needs. It lasts a while, so it isn’t counted.</span>}
      {u.flagged.map((r) => (
        <p key={r.id} className={s.small}><b>{r.name}:</b> bought {n(r.bought)}, orders needed about {n(r.needed)}. {r.onRequest ? 'Hand these out only when the guest asks, and add a “Need cutlery?” question to the online order.' : 'Pack it to the spec at the pass.'}</p>
      ))}
      <ul className={s.notes}>
        <li>Bought is the invoice cases × pieces in a case. Needed is 4 weeks of orders × each order’s spec. Estimated: what’s left on the shelf isn’t counted, so a big order this month can look high. A spot count makes it exact.</li>
        {u.unbought.length > 0 && <li>No invoice line yet for: {u.unbought.join(', ')}.</li>}
      </ul>
    </div>
  );
}

/** Packaging prices read off the invoices, and the ones that went up. */
export function PackPrices() {
  const p = CV_D.pack;
  if (!p) return null;
  const read = p.supplies.filter((x) => x.line);
  const rises = p.rises || [];
  const sample = read.some((x) => x.line.sample);
  const unplaced = (CV_D.room.invoices || []).filter((r) => LOOKS_PACKAGING.test(r.item) && !matchSupply(r.item)).map((r) => r.item);
  const body = rises.length ? `Hi ${rises[0].vendor} team,\n\nOn our recent invoices for ${CV_ROOM.name}, ${rises.map((r) => `${r.item} went from $${r.p0.toFixed(2)} to $${r.p1.toFixed(2)} a case (up ${r.pct.toFixed(1)}%)`).join(', and ')}.\n\nCan you take us back toward the earlier price, or tell us what volume would get it there?\n\nThanks,\n${CV_ROOM.gm || 'Purchasing'}, ${CV_ROOM.name}` : '';
  return (
    <div className={s.why} style={{ paddingTop: 0 }}>
      <h4 className={s.whyH}>To-go packaging</h4>
      <p className={s.small}>Coversight read {read.length} packaging {read.length === 1 ? 'line' : 'lines'} off {sample ? 'the sample’s' : 'your'} invoices and priced every box, bag and cup from {read.length === 1 ? 'it' : 'them'}. Sales channels costs every order with these prices.</p>
      {rises.length > 0 && (
        <>
          <Bars label="Packaging that went up" rows={rises.map((r) => ({ key: r.id, label: r.name, frac: r.pct / Math.max(...rises.map((x) => x.pct)), text: `+${r.pct.toFixed(1)}%`, tone: 'bad' }))} />
          <details className={s.draft}>
            <summary>To {rises[0].vendor}: packaging price increase</summary>
            <pre>{body}</pre>
            <a className="btn btn-secondary btn-sm" href={`mailto:?subject=${encodeURIComponent('Packaging price increase on our last invoices')}&body=${encodeURIComponent(body)}`}><Icon name="Mail" size={14} /> Open in your email</a>
          </details>
        </>
      )}
      {unplaced.length > 0 && <p className={s.small}>Couldn’t tell which supply {unplaced.length === 1 ? 'this line is' : 'these lines are'}: {unplaced.join(', ')}. Add the size (like 9x9 or 32 oz) to the line and it’s priced too.</p>}
      <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Packaging invoice lines">
        <table className="cv-table">
          <thead><tr><th>On the invoice</th><th>Read as</th><th className="r">A case</th><th className="r">A piece</th></tr></thead>
          <tbody>
            {read.map((x) => (
              <tr key={x.id}>
                <td>{x.line.item}</td>
                <td style={{ fontWeight: 600 }}>{x.name} <span className="cv-xs cv-faint">{x.per} a case{x.piecesAssumed ? ', count assumed' : ''}</span></td>
                <td className="r">{c2(x.casePrice)}</td>
                <td className="r">{x.unitCost < 0.1 ? `${(x.unitCost * 100).toFixed(1)}¢` : c2(x.unitCost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
