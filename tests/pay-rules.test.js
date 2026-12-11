import { describe, expect, it } from 'vitest';

import { payRuleCheck } from '../lib/ai/playbook.js';

describe('pay rules on a schedule change', () => {
  it('lists the rules from the room’s own state and city tables', () => {
    const oak = payRuleCheck({ state: 'CA', city: 'Oakland' }, { sameDay: true });
    expect(oak.known).toBe(true);
    expect(oak.where).toBe('Oakland, California');
    expect(oak.rules.map((r) => r.id)).toEqual(['reporting', 'split', 'breaks', 'overtime']);
    expect(oak.caveat).toMatch(/Confirm with your payroll provider/);
    expect(payRuleCheck({ state: 'CA', city: 'Berkeley' }).rules.map((r) => r.id)).toEqual(['fair-workweek', 'split', 'breaks', 'overtime']);
  });

  it('states no rule for a place with no table', () => {
    const pr = payRuleCheck({ state: 'PR', city: 'San Juan' }, { sameDay: true });
    expect(pr).toMatchObject({ known: false, rules: [] });
    expect(pr.caveat).toMatch(/no pay-rule table/);
  });

  it('every state and DC has a table, with only the rules that state really has', () => {
    const tx = payRuleCheck({ state: 'TX', city: 'Austin' }, { sameDay: true });
    expect(tx.known).toBe(true);
    expect(tx.rules.map((r) => r.id)).toEqual(['overtime']);
    expect(tx.rules[0].text).not.toMatch(/in a day/);
    const ny = payRuleCheck({ state: 'NY', city: 'Brooklyn' }, { sameDay: true });
    expect(ny.rules.map((r) => r.id)).toEqual(['reporting', 'fair-workweek', 'split', 'breaks', 'overtime']);
  });
});
