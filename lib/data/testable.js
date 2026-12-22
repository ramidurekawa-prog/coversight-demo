/**
 * Which lever pages a 28-day test can prove today (server/proof.ts measures LEVER_METRIC's levers), and what
 * the others would need before they can. Pure: lever pages say it, and tests hold the list to LEVER_METRIC.
 */
import { findingTest } from './findings.js';
import { channelGap } from './channel-test.js';
import { BASKET_METRICS, LEVER_METRIC, baselineOf, weeklySeries } from './readers.js';

/** Lever page id (lib/data/page/summary.js) → the test levers that measure it. */
export const TESTED_BY = {
  labour: ['labour', 'overtime'],
  controls: ['void_comp'],
  menu: ['menu_margin', 'mix'],
  throughput: ['turns', 'hours'],
  purchasing: ['supplier'],
  channels: ['delivery'],
};

/** Lever pages no test can prove yet: what the page says, and what a test for it needs (owner words first, then the build). */
export const NOT_TESTABLE = {
  inventory: { say: 'Food and drink gaps aren’t billed. The gap is worked out from your own count and the use you type in, so your next count shows whether it closed, and no test books it as savings. What you pay for the same food is proven from your invoices.', needs: 'A count every week (today counts can be weeks apart) to read used-minus-sold as a weekly series, with the categories not worked on as the comparison.' },
  bar: { say: 'Drink gaps aren’t billed. The gap is worked out from your own count and the use you type in, so your next count shows whether it closed, and no test books it as savings.', needs: 'A bar count every week, read the same way as food used.' },
  kitchen: { say: 'Faster tickets are proven in minutes here, and minutes aren’t billed. If they seat more guests, the money shows in the sales of those hours, which a Table sales test can prove.', needs: 'The kitchen display connected, ticket times read as a weekly series, guest spend as the guardrail, and the day-parts not changed as the comparison.' },
};

/** Every test lever named above exists in the proof loop. */
export const testedLevers = () => Object.values(TESTED_BY).flat().filter((k) => k in LEVER_METRIC);

/** A finding's or test record's lever name ('Labour', 'Purchasing', …) → its lever page id. */
const LEVER_PAGE_OF = { labour: 'labour', labor: 'labour', menu: 'menu', purchasing: 'purchasing', inventory: 'inventory', bar: 'bar', controls: 'controls', throughput: 'throughput', kitchen: 'kitchen', channels: 'channels' };

/**
 * The one "can a test prove it" flag (teardown P0-09): true when a 28-day test can book this lever's money.
 * Copy, odds ("chance it verifies") and the test picker all read it, so a page never says a lever can't be
 * proven while another gives it a chance of verifying.
 * @param {string | null | undefined} lever  a lever name ('Purchasing') or page id ('purchasing')
 */
export function isTestable(lever) {
  const page = LEVER_PAGE_OF[String(lever || '').toLowerCase()];
  return !!page && !NOT_TESTABLE[page];
}

/** The same for one finding: its lever has a test, and that test reads what this finding changes. */
export const provable = (c) => isTestable(c?.lever) && !!findingTest(c);

/** What each lever's own weeks need, in owner words, when a real room has fewer than two of them. */
const NEEDS_WEEKS = {
  otMinutes: 'overtime for two weeks or more: load your clock-ins, or type overtime minutes by the day',
  exceptionDollars: 'cancelled orders, comps and discounts for two weeks or more',
  idleServerHours: 'guests and servers by the hour for two weeks or more',
  turnMinutes: 'table times for two weeks or more',
  dishMargin: 'this dish\u2019s price and plates sold week by week, from your register, and what it costs to make',
  menuMargin: 'each dish\u2019s price and plates sold week by week, from your register, and what they cost to make',
};

/**
 * What a test still needs from this room before it can start, in one sentence; null when it can start. The same
 * two refusals server/proof.ts startWindow makes (under two weeks of the room's own readings, or a lever that
 * reads zero), so a page never gives a change odds of verifying in a test that would be refused.
 * @param {{ lever: string, dish?: string } | null} test findingTest(c) @param {any} room @param {{ own?: boolean }} [opts]
 */
export function testGap(test, room, { own = false } = {}) {
  const metric = LEVER_METRIC[test?.lever]?.metric;
  if (!room || !metric) return null;
  const basket = BASKET_METRICS.includes(metric);
  if (!basket && !own) return null; // the sample's own weeks are whole
  const series = weeklySeries(room, metric, { dish: test.dish, own });
  if (series.length >= 2) {
    if (basket || baselineOf(series, series.at(-1).weekEnd) !== 0) return null;
    return 'This reads zero on your last four weeks, so there is nothing for a test to measure against.';
  }
  if (!basket) return `To prove this one, add ${NEEDS_WEEKS[metric] ?? 'two weeks of your own figures for it'}.`;
  if (metric === 'supplierCost') return 'To prove this one, check in two weeks of deliveries (or enter invoices with their dates): the price on each is what the test reads.';
  if (metric === 'deliveryKept') return channelGap(room, { own }) ?? 'To prove this one, delivery needs at least 10 orders a week, two weeks running.';
  return 'To prove this one, load Toast\u2019s order export with table names and guest counts, and food costs for most of the menu.';
}
