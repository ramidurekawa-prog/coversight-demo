// Every sidebar page and Settings tab has a finishing agent (docs/PAGE_COMPLETION.md).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

import { CV_FOLDED, CV_NAV, CV_SETTINGS, CV_TABS } from '../lib/pages.js';

const brief = readFileSync('docs/PAGE_COMPLETION.md', 'utf8');
const agents = readdirSync('.claude/agents').filter((f) => f.startsWith('finish-')).map((f) => [f, readFileSync(`.claude/agents/${f}`, 'utf8')]);
/** Every page a person can reach: the sidebar, its tabs, the Settings tabs and pages folded into another. */
const pages = () => {
  const ids = new Set(CV_NAV.flatMap((g) => g.items));
  for (const tabs of Object.values(CV_TABS)) for (const [id] of tabs) ids.add(id);
  ids.add(CV_SETTINGS);
  for (const id of Object.keys(CV_FOLDED)) ids.add(id);
  return [...ids];
};

describe('finishing agents', () => {
  test('every page is owned by a finishing agent', () => {
    for (const p of pages()) {
      const owner = agents.filter(([, md]) => md.includes(`components/screens/pages/${p}.jsx`));
      expect(owner.length, `${p} has no finish-* agent`).toBeGreaterThan(0);
    }
  });

  test('each agent has front matter, reads the brief and is listed in it', () => {
    for (const [file, md] of agents) {
      const name = file.replace(/\.md$/, '');
      const front = md.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '';
      expect(front, file).toMatch(new RegExp(`^name: ${name}$`, 'm'));
      expect(front, file).toMatch(/^description: \S/m);
      expect(md, file).toContain('docs/PAGE_COMPLETION.md');
      expect(brief, file).toContain(`\`${name}\``);
    }
    expect(existsSync('.claude/agents/finish-acceptance.md')).toBe(true);
  });
});
