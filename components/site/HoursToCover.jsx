'use client';

import { useState } from 'react';

import { hoursToCover } from '../../lib/marketing/offer.js';
import s from './site.module.css';

/** What the price is in server hours, at the visitor's own cost of an hour. Arithmetic, not a savings claim. @param {{ monthly: number }} props */
export function HoursToCover({ monthly }) {
  const [rate, setRate] = useState('25');
  const hours = hoursToCover(monthly, Number(rate));
  return (
    <div className={`${s.panel} ${s.calc}`}>
      <label className={s.field}>What an hour of a server costs you
        <span className={s.dollar}><span aria-hidden="true">$</span><input className="input" inputMode="decimal" maxLength={6} value={rate} onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, ''))} /></span>
        <small>Pay plus payroll taxes. $25 is only an example.</small>
      </label>
      <p className={s.answer} aria-live="polite">{hours == null ? 'Type your hourly cost to see the hours.' : `$${monthly} a month equals ${hours} server hour${hours === 1 ? '' : 's'} a week.`}</p>
    </div>
  );
}
