// A link to a finding or a packet opens that one, or says it was not found.
// It never opens a different one, and a real group's own ids are not a 404 (F35).
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

describe('finding and packet links', () => {
  it('ids the sample does not have still reach the screen', () => {
    for (const p of ['app/finding/[id]/page.tsx', 'app/packet/[id]/page.tsx']) {
      expect(read(p), p).toMatch(/export const dynamicParams = true;/);
    }
  });

  it('an unknown id is never answered with the first finding or packet', () => {
    const finding = read('components/screens/pages/finding.jsx');
    expect(finding).not.toMatch(/\|\| cands\[0\]/);
    expect(finding).toMatch(/const c = want \? cands\.find\(\(x\) => x\.id === want\) : cands\[0\];/);
    expect(finding).toMatch(/We couldn’t find that finding/);
    const packet = read('components/screens/pages/packet.jsx');
    expect(packet).not.toMatch(/\|\| CV_PROOF\[0\]/);
    expect(packet).toMatch(/We couldn’t find that verification packet/);
  });
});
