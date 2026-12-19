// The designer handoff (docs/DESIGNER_HANDOFF.md) is worked out from the code by scripts/designer-handoff.mjs:
// a page, tab, role rule or token that changes without running it leaves the map wrong, and this fails.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

import { HANDOFF } from '../scripts/designer-handoff.mjs';
import { CV_PAGES } from '../lib/pages.js';

describe('designer handoff', () => {
  it('is up to date: run `node scripts/designer-handoff.mjs`', () => {
    expect(fs.readFileSync('docs/DESIGNER_HANDOFF.md', 'utf8')).toBe(HANDOFF);
  });
  it('maps every screen once, and every token group the scale names', () => {
    const rows = HANDOFF.split('## 2.')[0].split('\n').filter((l) => /^\| .* \| `\//.test(l));
    expect(rows.length).toBe(Object.keys(CV_PAGES).length);
    for (const t of ['--r-ctl', '--r-box', '--shadow-box', '--shadow-pop']) expect(HANDOFF).toContain(`\`${t}\``);
  });
});
