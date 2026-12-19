'use client';

import { Icon } from './kit';

/**
 * How strong each claim is, and its chip: one list for the app (components/screens/core.jsx re-exports both)
 * and for the pages outside it (the public scorecard, an outside accountant's statement), which must not load
 * the app's data to draw a chip.
 */
export const CV_CLAIM = {
  est: { label: "Estimated", icon: "CircleDashed", tip: "A detector's view of money being lost. Never invoiced." },
  mod: { label: "Modeled", icon: "Sigma", tip: "Computed from your own history, before anything changed." },
  cau: { label: "Causal", icon: "GitCompareArrows", tip: "Measured against matched controls after the change." },
  book: { label: "Bookable", icon: "BadgeCheck", tip: "The lower bound of a measured interval. The only figure a fee can touch." },
  obs: { label: "Observed", icon: "Eye", tip: "Read directly from your systems. No model involved." },
  calc: { label: "Calculated", icon: "Calculator", tip: "Plain arithmetic on your own records, such as a total or an average. No model or guess involved." },
  sim: { label: "Simulated", icon: "History", tip: "Worked out on your past days. Nothing was changed, saved or billed." },
  none: { label: "No claim", icon: "Ban", tip: "Nothing is claimed for this." },
};

/**
 * A claim chip. `label` can say more precisely what was observed or estimated ("Refunds observed"); the icon and meaning stay the claim's.
 * @param {{ k: string, label?: string, bare?: boolean }} props
 */
export function Claim({ k, label, bare = false }) {
  // The forecast code spells its backtest claim 'Simulated' (lib/data/forecast/decisions.js); the chip's key is `sim`.
  if (k === 'Simulated') k = 'sim';
  const c = CV_CLAIM[k] || CV_CLAIM.none;
  // bare: the icon alone (the word stays for screen readers), for tight rows that carry a key nearby.
  if (bare) return <span className={`cv-claim ${k}`} title={`${label || c.label}: ${c.tip}`}><Icon name={c.icon} size={12} keep /><span className="sr-only">{label || c.label}</span></span>;
  return <span className={`cv-claim ${k}`} title={c.tip}><Icon name={c.icon} size={12} keep />{label || c.label}</span>;
}
