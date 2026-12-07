'use client';

import * as React from 'react';

import { Claim } from './core';

/* Covercast's live record (release record B8.1): the forecasts kept each night and scored once the day was in
   the room's data, as GET /api/forecast answers them in `issued`. Drawn beside the backtest wherever accuracy
   is shown (Labor's next-week card, How We Work) and never mixed into it: its figures are Observed and carry
   that mark; below the floor it gives the count and the sentence, and no figure. */

const pct = (x) => `${x.toFixed(1)}%`;

/** One horizon: its figure once enough days are scored, else how many are scored so far and no figure. */
function At({ label, m, block }) {
  if (!m) return null;
  const style = block ? { display: 'block' } : undefined;
  if (!m.enough) return <span style={style} data-live-at={label}>{label}: {m.n} of {m.need} days scored so far. Not enough days yet for a figure.</span>;
  return <span style={style} data-live-at={label}>{label}: missed by <b>{pct(m.wape)}</b> on average. {m.n} days scored so far.{block && m.coverage != null ? ` Inside the likely range on ${pct(m.coverage)} of ${m.rangeN} days.` : ''}</span>;
}

/**
 * @param {{ issued: any, className?: string, detail?: boolean }} p
 * `issued`: the route's `issued`, or ISSUED_SAMPLE where there is no server. `detail` (How We Work): what the
 * record is, a line for each horizon with how often the day landed inside the range, and the count as a bar
 * while there is no figure.
 */
export function LiveRecord({ issued, className = 'cv-small', detail = false }) {
  if (!issued) return null;
  const day = issued.horizons?.[1]?.covers || null, week = issued.horizons?.[7]?.covers || null;
  // A figure is drawn only when the record itself calls it Observed.
  const figures = issued.status === 'ready' && issued.claim === 'Observed' && (day?.enough || week?.enough);
  if (!figures) {
    return (
      <div className={className} data-live-record={issued.status} role="note">
        <b>Live record.</b> <span>{issued.say}</span>
        {detail && issued.status === 'collecting' && day?.need > 0 && (
          <span className="progress" style={{ display: 'block', marginTop: 8, maxWidth: 240 }} role="img" aria-label={`${day.n} of ${day.need} days scored`}><span style={{ width: `${Math.min(100, (day.n / day.need) * 100)}%` }} /></span>
        )}
      </div>
    );
  }
  return (
    <div className={className} data-live-record="ready" role="note">
      <b>Live record</b> <Claim k="obs" />{detail ? <span> {issued.say}</span> : ' '}
      <At label="A day ahead" m={day} block={detail} /> <At label="A week ahead" m={week} block={detail} />
    </div>
  );
}
