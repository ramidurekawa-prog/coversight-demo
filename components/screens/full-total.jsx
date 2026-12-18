'use client';

import React from 'react';

import { CV_D, Claim, Money, cvMoney } from './core';
import s from './full-total.module.css';

/* ================================================================ The full weekly total
 * Every change Coversight found for the room in view, added up once (lib/data/potential.js, read as d.potential).
 * Ramidu, 2026-12-18: "we should always highlight the FULL total number that can be saved for week with all the
 * changes". Pages that show what one change could add lead with this, so the whole prize is never hidden behind
 * one lever's slice. It is potential: labelled with its claim, never called saved, never added to proven dollars. */

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The figures, or null when nothing worth anything was found (an empty room, a room on its own data with no finding). */
export function fullTotal(d = CV_D) {
  const p = d?.potential;
  if (!p || !(p.count > 0) || !(p.value > 0.5)) return null;
  return p;
}

/** One line under the figure: how many changes, the likely range, what waits on data. */
export function fullTotalLine(p) {
  const range = p.lo < 0 ? `likely between a small loss and ${cvMoney(Math.round(p.hi))}` : `likely ${cvMoney(Math.round(p.lo))} to ${cvMoney(Math.round(p.hi))}`;
  const parts = [plural(p.count, 'change'), range];
  if (p.held.count) parts.push(`${cvMoney(Math.round(p.held.value))} of it waits on data you can add`);
  return `${parts.join(' · ')}. Potential until each one is tested.`;
}

/** " of your $2,446 a week": a single move said as a piece of the whole, or '' when there is no whole to show. */
export function ofTotal(d = CV_D) {
  const p = fullTotal(d);
  return p && p.count > 1 ? `of your ${cvMoney(Math.round(p.value))} a week` : '';
}

/** The pages where weekly money is shown: Today, the week and its plan, Lever Check and every money lever. */
export const FULL_TOTAL_PAGES = new Set(['today', 'week', 'plan', 'summary', 'throughput', 'channels', 'labour', 'kitchen', 'controls', 'menu', 'purchasing', 'inventory']);

/** The hero strip: "You could keep, with every change Coversight found: $2,446 a week". */
export function FullTotal({ label = 'You could keep, with every change Coversight found' }) {
  const p = fullTotal();
  if (!p) return null;
  return (
    <div className={s.wrap}>
      <section className={s.total} aria-label={label} data-full-total={Math.round(p.value)}>
        <span className={s.label}>{label}</span>
        <Money id="exposure"><span className={s.fig}>{cvMoney(Math.round(p.value))}<small>a week</small></span></Money>
        <Claim k={p.claim} />
        <span className={s.sub}>{fullTotalLine(p)}</span>
      </section>
    </div>
  );
}
