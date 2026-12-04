// Which consultant an owner's message goes to (lib/ai/converse.js route()
// over lib/ai/consult/index.js CONSULTANTS). Real owner wording, every area,
// plus the questions no consultant should take (they get the one-off answer).
// Add an area's messages here when you add its consultant.
import { describe, expect, it } from 'vitest';

import { newThread, route } from '../lib/ai/converse.js';
import { CONSULTANTS, consultantFor, openerFor } from '../lib/ai/consult/index.js';
import { agentRead } from '../lib/ai/agents.js';

const MESSAGES = [
  ['why is my food cost up', 'purchasing'],
  ['How can I save money on purchasing?', 'purchasing'],
  ['My supplier raised prices again', 'purchasing'],
  ['Is Sysco overcharging me?', 'purchasing'],
  ['Can you scan for better options on my suppliers?', 'purchasing'],
  ['I got a quote from another distributor', 'purchasing'],
  ['should I buy a bigger pack size', 'purchasing'],
  ['our invoices look high this month', 'purchasing'],
  ['How can I save on supplier prices?', 'purchasing'],
  ['we keep running out of salmon', 'inventory'],
  ['where is all our product going', 'inventory'],
  ['too much food is getting thrown out', 'inventory'],
  ['bartenders are free pouring', 'inventory'],
  ['How do we stop losing product?', 'inventory'],
  ['our waste is out of control', 'inventory'],
  ['am I overstaffed on Tuesdays', 'labor'],
  ['how do I cut labor', 'labor'],
  ['who is going into overtime', 'labor'],
  ['payroll is way too high', 'labor'],
  ['should I send a server home early', 'labor'],
  ['we are short staffed on weekends', 'labor'],
  ['How can I save on labor?', 'labor'],
  ['should I raise prices', 'menu'],
  ['which dishes make me the most money', 'menu'],
  ['is the ribeye priced right', 'menu'],
  ['Should I raise any menu prices?', 'menu'],
  ['what should I take off the menu', 'menu'],
  ['my margins on entrees are thin', 'menu'],
  ['are comps getting out of hand', 'controls'],
  ['one of my servers voids a lot', 'controls'],
  ['too many discounts at the register', 'controls'],
  ['I think someone is stealing', 'controls'],
  ['Are comps and discounts costing me too much?', 'controls'],
  ['the apps are killing me', 'channels'],
  ['is DoorDash worth it', 'channels'],
  ['should I raise prices on Uber Eats', 'channels'],
  ['to-go packaging costs too much', 'channels'],
  ['Can I make delivery pay better?', 'channels'],
  ['how do I turn tables faster', 'throughput'],
  ['people are waiting at the door on Fridays', 'throughput'],
  ['should we take more reservations', 'throughput'],
  ['guests camp at tables for hours', 'throughput'],
  ['How do I turn tables faster?', 'throughput'],
  ['the kitchen is too slow on Saturday', 'kitchen'],
  ['tickets are taking forever', 'kitchen'],
  ['the grill is backed up', 'kitchen'],
  ['How do I speed up the kitchen?', 'kitchen'],
  ['food comes out late at the rush', 'kitchen'],
  ['where do I start', 'restaurant'],
  ['Where should I start?', 'restaurant'],
  ['how do I make more money', 'restaurant'],
  ['what should I worry about', 'restaurant'],
  ['what is the biggest opportunity', 'restaurant'],
  ['help me improve my restaurant', 'restaurant'],
  ['how much does DoorDash take from us', 'channels'],
  ['my bar cost is too high', 'inventory'],
  ['we over prep every night', 'inventory'],
  ['do I have too many cooks on Monday', 'labor'],
  ['what does fair workweek mean for my schedule', 'labor'],
  ['should we comp less', 'controls'],
  ['is the salmon dish worth keeping on the menu', 'menu'],
  ['are my plate costs right', 'menu'],
  ['can I get a better deal on chicken from another vendor', 'purchasing'],
  ['our walk-ins leave when there is a wait', 'throughput'],
  ['expo is a mess on Saturday', 'kitchen'],
  ['how did last week go', 'general'],
  ['what have we actually saved', 'general'],
  ['what is the weather tomorrow', 'general'],
];

describe('routing an owner\'s message to the right consultant', () => {
  it('has at least forty messages, and every area is covered', () => {
    expect(MESSAGES.length).toBeGreaterThanOrEqual(40);
    for (const c of CONSULTANTS) expect(MESSAGES.some(([, a]) => a === c.area), c.area).toBe(true);
  });

  it.each(MESSAGES)('%s → %s', (message, area) => {
    expect(route(message).area).toBe(area);
  });

  it('registers every consultant once, with the triage last', () => {
    const areas = CONSULTANTS.map((c) => c.area);
    expect(new Set(areas).size).toBe(areas.length);
    expect(areas).toEqual(['purchasing', 'inventory', 'labor', 'menu', 'controls', 'channels', 'throughput', 'kitchen', 'restaurant']);
    expect(consultantFor('labour')?.area).toBe('labor');
    expect(consultantFor('today')?.area).toBe('restaurant');
  });

  it('keeps a short reply in the conversation and moves on a clear change of subject', () => {
    const t = { ...newThread('purchasing', 0), stage: 'ask', open: 'contract' };
    expect(route('yes until june', CONSULTANTS, t)).toMatchObject({ area: 'purchasing', switched: false });
    expect(route('the kitchen is too slow on Saturday', CONSULTANTS, t)).toMatchObject({ area: 'kitchen', switched: true });
    expect(route('how did last week go?', CONSULTANTS, t).area).toBe('general');
  });

  it('gives every consultant\'s page an opener that routes back to it', () => {
    for (const c of CONSULTANTS) {
      const q = openerFor(c.page);
      expect(q, c.area).toBeTruthy();
      expect(route(q).area, q).toBe(c.area);
    }
  });

  it('puts the opener among each lever page agent\'s questions', () => {
    const facts = [
      { id: 'purchasing', topic: 'purchasing', label: 'Purchasing', go: 'purchasing', text: 'Supplier prices went up.' },
    ];
    const r = agentRead('purchasing', facts, [], { role: 'owner' });
    expect(r.ask).toContain(openerFor('purchasing'));
    expect(r.talk).toBe(openerFor('purchasing'));
  });
});
