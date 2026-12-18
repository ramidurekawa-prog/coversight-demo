// Long pages carry an "On this page" bar (components/jump-bar.jsx) instead of folding parts away
// (Ramidu, 2026-12-18). Each long page marks its parts with data-jump; the bar needs three or more.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const PARTS = {
  daily: ['components/screens/pages/daily.jsx'],
  menu: ['components/screens/pages/menu.jsx'],
  how: ['components/screens/pages/how.jsx'],
  consultants: ['components/screens/pages/consultants.jsx', 'components/screens/brain-ui.jsx'],
  trends: ['components/screens/pages/trends.jsx'],
  staff: ['components/screens/pages/staff.jsx'],
  week: ['components/screens/pages/week.jsx'],
  throughput: ['components/screens/pages/throughput.jsx'],
};

describe('On this page', () => {
  it('the shell draws the bar on every page', () => {
    expect(readFileSync('components/shell.jsx', 'utf8')).toMatch(/<JumpBar page=\{page\} \/>/);
  });
  for (const [page, files] of Object.entries(PARTS)) {
    it(`${page} marks three or more parts`, () => {
      const n = files.map((f) => (readFileSync(f, 'utf8').match(/data-jump=|\bjump="/g) || []).length).reduce((a, b) => a + b, 0);
      // Menu's list marks each of its groups from one line (Action needed, Next round, Keep an eye on, Doing fine).
      expect(n).toBeGreaterThanOrEqual(page === 'menu' ? 2 : 3);
    });
  }
});
