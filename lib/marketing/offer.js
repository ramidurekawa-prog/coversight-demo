// The public offer: one place for every price and term the website shows (app/welcome, app/pricing, app/visit).
// Change it here and every page, and the price search engines read, moves with it. Pure.
import { DEFAULT_PRICING, SHADOW_DAYS } from '../data/billing.js';

export const OFFER = Object.freeze({
  /** Free days from a group's first data (lib/data/billing.js: the shadow month the bill already honors). */
  freeDays: SHADOW_DAYS,
  /** What a founding restaurant pays, dollars a month per location. */
  founding: 249,
  /** How many restaurants get it. */
  foundingCount: 25,
  /** How long it is held from the first bill, in months. */
  holdMonths: 12,
  /** The regular price: the same one the app bills by default. */
  regular: DEFAULT_PRICING.perRoomMonthlyCents / 100,
});

/** A monthly price as dollars a week: twelve months over 52 weeks. */
export const perWeek = (monthly) => (monthly * 12) / 52;

/**
 * How many paid hours a week equal the price, at what an hour costs the restaurant. Plain arithmetic on the
 * visitor's own number, never a promise of savings. Rounded up to the next half hour; null without a usable rate.
 */
export function hoursToCover(monthly, hourly) {
  if (!Number.isFinite(hourly) || hourly <= 0) return null;
  return Math.ceil((perWeek(monthly) / hourly) * 2) / 2;
}
