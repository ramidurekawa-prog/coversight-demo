/**
 * Which lever pages a 28-day test can prove today (server/proof.ts measures LEVER_METRIC's six levers), and what
 * the others would need before they can. Pure: lever pages say it, and tests hold the list to LEVER_METRIC.
 */
import { LEVER_METRIC } from './readers.js';

/** Lever page id (lib/data/page/summary.js) → the test levers that measure it. */
export const TESTED_BY = {
  labour: ['labour', 'overtime'],
  controls: ['void_comp'],
  menu: ['menu_margin', 'mix'],
  throughput: ['turns'],
};

/** Lever pages no test can prove yet: what the page says, and what a test for it needs (owner words first, then the build). */
export const NOT_TESTABLE = {
  purchasing: { say: 'Supplier savings can’t be proven with a 28-day test yet, so they stay estimates and nothing here is booked or billed.', needs: 'A weekly cost per item read from invoice lines (std_invoice_lines) as a test metric, a baseline from the price history, and the items not renegotiated as the comparison.' },
  inventory: { say: 'Food and drink gaps can’t be proven with a 28-day test yet, so they stay estimates and nothing here is booked or billed. A trial can still measure a change in pounds, never in booked dollars.', needs: 'A count every week (today counts can be weeks apart) to read used-minus-sold as a weekly series, with the categories not worked on as the comparison.' },
  bar: { say: 'Drink gaps can’t be proven with a 28-day test yet, so they stay estimates and nothing here is booked or billed. A trial can still measure a change in pours, never in booked dollars.', needs: 'A bar count every week, read the same way as food used.' },
  channels: { say: 'Sales channel savings can’t be proven with a 28-day test yet, so they stay estimates and nothing here is booked or billed.', needs: 'Each delivery app’s statement every week, read as what an order leaves you, with dine-in as the comparison.' },
  kitchen: { say: 'Kitchen speed changes can’t be proven with a 28-day test yet, so nothing here is booked or billed.', needs: 'The kitchen display connected, ticket times read as a weekly series, guest spend as the guardrail, and the day-parts not changed as the comparison.' },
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
