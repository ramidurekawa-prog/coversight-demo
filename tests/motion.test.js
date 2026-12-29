// The letters and digits that slide when a label or a figure changes (components/motion.jsx).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { amount, pairs } from '../components/motion.jsx';

describe('text that changes in place', () => {
  it('keeps the letters a button already shows', () => {
    const met = pairs('Sign in', 'Signing in…', 'words');
    expect(met.map(([i]) => 'Sign in'[i]).join('')).toBe('Sign in');
    expect(met.every(([i, j]) => 'Sign in'[i] === 'Signing in…'[j])).toBe(true);
    expect(met.map(([, j]) => j)).toEqual([...met.map(([, j]) => j)].sort((x, y) => x - y));
  });
  it('does not send a stray letter across when the words share no start', () => {
    expect(pairs('Approve', 'Checking…', 'words')).toEqual([]);
  });
  it('lines figures up by place value', () => {
    const met = pairs('$980', '$1,020', 'figures');
    expect(met[0]).toEqual([3, 5]);
    expect(met).toHaveLength(4);
  });
  it('knows which way a figure went', () => {
    expect(amount('$1,240/wk')).toBe(1240);
    expect(amount('−$35')).toBe(-35);
    expect(amount('2.5 h')).toBe(2.5);
  });
});

describe('motion stays quiet', () => {
  it('stops for reduced motion everywhere it animates', () => {
    const src = readFileSync('components/motion.jsx', 'utf8');
    expect(src).toMatch(/prefers-reduced-motion: reduce/);
    for (const fn of ['swapText', 'IconSwap', 'putAway', 'useGrowFrom', 'useJobArc']) {
      const at = src.indexOf(`function ${fn}(`);
      const end = src.indexOf('.animate(', at);
      expect(src.slice(at, end), fn).toMatch(/still\(\)/);
    }
  });
});
