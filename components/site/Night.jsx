'use client';

import { useState } from 'react';

import { Claim } from '../claim-chip';
import s from './site.module.css';

/**
 * The hero's answer: a sample dinner, one block per server, hour by hour (lib/marketing/scene.js nights()).
 * @param {{ nights: any[], place: string }} props
 */
export function Night({ nights, place }) {
  const [day, setDay] = useState(nights.at(-1).day);
  const n = nights.find((x) => x.day === day) ?? nights[0];
  return (
    <section className={s.panel} aria-label="Sample dinner service">
      <div className={s.panelhead}>
        <span className={s.small}>{place}, a sample restaurant</span>
        <div className={s.days} role="group" aria-label="Pick a night">
          {nights.map((x) => <button key={x.day} type="button" aria-pressed={x.day === day} aria-label={x.name} onClick={() => setDay(x.day)}>{x.day}</button>)}
        </div>
      </div>
      <div className={s.panelbody}>
        <p className={s.call} aria-live="polite">{n.headline}</p>
        <ul className={s.chart} key={day}>
          {n.hours.map((h, i) => {
            const blocks = [...Array(Math.min(h.on, h.need)).fill('need'), ...Array(h.spare).fill('spare'), ...Array(h.short).fill('short')];
            return (
              <li key={h.hour} className={s.hour}>
                <div className={s.tiles} aria-hidden="true">{blocks.map((k, j) => <span key={j} className={`${s.tile} ${s[k]}`} style={/** @type {any} */ ({ '--i': i * 2 + j })} />)}</div>
                <div className={s.when}><b>{h.label}</b><span aria-hidden="true">{h.on} on</span><span className="sr-only">{h.on} servers on, {h.need} needed, {h.guests} guests</span></div>
              </li>
            );
          })}
        </ul>
        <ul className={s.legend} aria-hidden="true">
          <li><span className={`${s.tile} ${s.need}`} />Server needed</li>
          <li><span className={`${s.tile} ${s.spare}`} />Spare</li>
          <li><span className={`${s.tile} ${s.short}`} />Short</li>
        </ul>
        <div className={s.verdict}>
          <strong>{n.move ?? 'Nobody goes home early'}</strong>
          {n.worth != null && <span className={s.money}>${n.worth}<Claim k="est" /></span>}
        </div>
      </div>
    </section>
  );
}
