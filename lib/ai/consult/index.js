/**
 * Every area consultant Sous can talk as. Pure.
 *
 * Adding one is a single import and one entry in CONSULTANTS: write it to the
 * contract in ./contract.js (purchasing.js is the worked example), then add a
 * scripted conversation for it to tests and its owner messages to
 * tests/consult-route.test.js. The order breaks ties when two consultants
 * match a message equally: the specific areas first, cost areas before the
 * ones that share their words (kitchen after labor and inventory), and the
 * whole-restaurant triage last, since it only takes what no area claims.
 */
import { channels } from './channels.js';
import { controls } from './controls.js';
import { general } from './general.js';
import { inventory } from './inventory.js';
import { kitchen } from './kitchen.js';
import { labor } from './labor.js';
import { menu } from './menu.js';
import { purchasing } from './purchasing.js';
import { throughput } from './throughput.js';

export const CONSULTANTS = [purchasing, inventory, labor, menu, controls, channels, throughput, kitchen, general];

/** The consultant for an area id or page id, or null. */
export function consultantFor(area, list = CONSULTANTS) {
  return list.find((c) => c.area === area) || list.find((c) => c.page === area) || null;
}

/** The opener for each area: how an owner would start that conversation, in their words. Each routes back to its area (tests/consult-route.test.js). */
const OPENERS = {
  purchasing: 'How can I save on supplier prices?',
  inventory: 'How do we stop losing product?',
  labor: 'How can I save on labor?',
  menu: 'Should I raise any menu prices?',
  controls: 'Are comps and discounts costing me too much?',
  channels: 'Can I make delivery pay better?',
  throughput: 'How do I turn tables faster?',
  kitchen: 'How do I speed up the kitchen?',
  restaurant: 'Where should I start?',
};

/**
 * The conversational opener for a page's area ("How can I save on supplier
 * prices?"), or null when no consultant owns the page. The page agents offer
 * it so a conversation is one tap away.
 */
export function openerFor(page, list = CONSULTANTS) {
  const c = list.find((x) => x.page === page);
  return c ? OPENERS[c.area] || `How can I save money on ${c.name}?` : null;
}
