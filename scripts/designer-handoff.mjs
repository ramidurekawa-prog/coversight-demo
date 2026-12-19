// Writes docs/DESIGNER_HANDOFF.md: the screen map, the token map and the preview scenarios a designer needs,
// worked out from the code (lib/pages.js, docs/release/pages.json, lib/ai/agents.js, app/*.css,
// components/screens/pages/today.layout.js) so it can't drift from what ships. Run it after a page, tab, role
// or token changes: `node scripts/designer-handoff.mjs`. tests/designer-handoff.test.js fails when it is stale.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CV_FOLDED, CV_NAV, CV_PAGES, CV_SETTINGS, CV_TABS, canOpen } from '../lib/pages.js';
import { agentFor } from '../lib/ai/agents.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const ROLES = ['owner', 'admin', 'regional', 'gm', 'floor', 'accountant'];
const ROLE_SHORT = { owner: 'Own', admin: 'Adm', regional: 'Reg', gm: 'GM', floor: 'Flr', accountant: 'Acct' };
// Today's demo scenarios, read from their source (the module pulls in the browser engine, so it is not imported).
const SCENARIOS = [...read('components/screens/pages/today.layout.js').matchAll(/\{ id: '(\w+)', label: '([^']+)'(?:, note: '([^']+)')? \}/g)].map((m) => ({ id: m[1], label: m[2], note: m[3] }));
const esc = (s) => String(s ?? '').replace(/\|/g, '\\|');

/** The screen map: every page by where it sits, its address, file, who may open it and which states it draws. */
function screenMap() {
  const matrix = JSON.parse(read('docs/release/pages.json')).pages;
  const byId = Object.fromEntries(matrix.map((p) => [p.id, p]));
  const seen = new Set();
  const lines = [];
  const row = (id, place) => {
    if (seen.has(id)) return;
    seen.add(id);
    const p = CV_PAGES[id], m = byId[id] || {};
    const who = ROLES.filter((r) => canOpen(r, id)).map((r) => ROLE_SHORT[r]).join(' ') || 'none';
    const st = m.states ? ['loading', 'empty', 'error', 'held'].filter((k) => m.states[k]).join(', ') : '';
    const agent = agentFor(id)?.name || '';
    lines.push(`| ${esc(p.navTitle || p.title)} | ${place} | \`${m.path || `/${id}`}\` | \`${(m.file || '').replace('components/screens/pages/', '')}\` | ${who} | ${st || '–'} | ${esc(agent)} |`);
  };
  for (const g of CV_NAV) {
    for (const id of g.items) {
      row(id, `${g.label}`);
      for (const [tab, label] of CV_TABS[id] || []) if (tab !== id) row(tab, `${g.label} › ${CV_PAGES[id].title} tab “${label}”`);
    }
  }
  for (const [tab, label] of CV_TABS[CV_SETTINGS] || [[CV_SETTINGS, 'Team']]) row(tab, `Settings gear tab “${label}”`);
  for (const [id, into] of Object.entries(CV_FOLDED)) row(id, `Opens from ${CV_PAGES[into].title}`);
  for (const id of Object.keys(CV_PAGES)) row(id, 'Other');
  return [
    '| Screen | Where it sits | Address | File (`components/screens/pages/`) | Who may open it | States it draws | Its Sous agent |',
    '|---|---|---|---|---|---|---|',
    ...lines,
  ].join('\n');
}

/** Every custom property declared on :root (and the dark theme's overrides) in the app's style files. */
function tokens() {
  const files = ['app/theme.css', 'app/system.css', 'app/globals.css'];
  const light = new Map(), dark = new Map();
  for (const f of files) {
    const css = read(f).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const block of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const sel = block[1].trim();
      const target = /dark/.test(sel) ? dark : /^:root$|^html$|^:root,/.test(sel) ? light : null;
      if (!target) continue;
      for (const d of block[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) if (!target.has(d[1])) target.set(d[1], { v: d[2].trim().replace(/\s+/g, ' '), f });
    }
  }
  const groups = [
    ['Colour: action, ink and surfaces', /^--(primary|accent|persimmon|ink|navy|teal|fg|bg|surface|border|focus|ring|overlay|sidebar)/],
    ['Colour: meaning (good, caution, problem, money)', /^--(success|warning|error|danger|info|money|good|bad|amber|green|red)/],
    ['Type', /^--(text|font|leading|weight|tracking)/],
    ['Radius', /^--(r-|radius)/],
    ['Shadow', /^--(shadow|cv-box|soft)/],
    ['Space and layout', /^--(space|gap|page|strip|side|z-)/],
    ['Motion', /^--(dur|ease)/],
  ];
  const used = new Set();
  const out = [];
  for (const [label, re] of groups) {
    const keys = [...light.keys()].filter((k) => re.test(k) && !used.has(k));
    if (!keys.length) continue;
    keys.forEach((k) => used.add(k));
    out.push(`### ${label}\n\n| Token | Light | Dark | Set in |\n|---|---|---|---|`);
    for (const k of keys) out.push(`| \`${k}\` | \`${esc(light.get(k).v)}\` | ${dark.has(k) ? `\`${esc(dark.get(k).v)}\`` : '–'} | \`${light.get(k).f}\` |`);
    out.push('');
  }
  const rest = [...light.keys()].filter((k) => !used.has(k));
  out.push(`### Everything else\n\n${rest.map((k) => `\`${k}\``).join(', ') || 'None.'}\n`);
  return out.join('\n');
}

const scenarios = () => `Each way to see a screen in a given state, with nothing typed by hand. Widths to check every screen at: **1440** (desktop), **820** (tablet) and **390** (phone; touch targets are 44 px there, \`app/system.css\`).

| What you want to see | How |
|---|---|
| The finished product on the sample group (Rosewood: Oakland, Berkeley, Walnut Creek) | \`pnpm dev\` with no \`DATABASE_URL\`: the browser-only demo, every page filled |
| Another role on the sample | The "View as" picker in the account menu: ${['owner', 'gm', 'accountant'].join(', ')} (a floor manager is a real role once signed in) |
| Dev tools on any page | Add \`?tools=1\` to the address |
| Today's demo scenarios (\`?tools=1\`) | ${SCENARIOS.map((s) => `**${s.label}**${s.note ? ` (${s.note.split('.')[0].toLowerCase()})` : ''}`).join('; ')} |
| A real restaurant with nothing in it yet (every empty state, Getting started on Today) | Local PostgreSQL 16, \`OWN_DATA_GROUPS=1 PASSWORD_BREACH_CHECK=off\`, \`pnpm db:migrate\`, sign up, then make a group (\`POST /api/orgs\`) |
| A real restaurant with a few weeks typed in | Same, then save days and recipes on Data (or \`POST /api/inputs\` with \`kind: "days"\`) |
| A real restaurant on Toast export files | Same, then drop the files from \`tests/helpers/toast-fixture.js\` on Data |
| Loading, failed (with Try again), held (last good data with its time) and denied | \`components/screens/states.jsx\`; each is rendered per page by \`tests/page-state-flows.test.jsx\` with \`tests/helpers/page-render.jsx\` |
| Light and dark | The Auto / Light / Dark switch in the account menu |
| What simulated restaurant people do on each screen | \`/mnt/project-files/sim-users/tool/\` (\`node run.mjs --serve\`), report per page and device |

Rules a design change has to keep (from \`DESIGN.md\` and \`CLAUDE.md\`): one filled persimmon button per page; green for anything good or potentially good; every dollar carries its claim mark (Estimated, Modeled, Causal, Bookable, Observed, Calculated) with its icon, never colour alone; no gradients, coloured card stripes, uppercase labels, sparkle or decorative icons; type, radii and shadows only from the tables above; one number per item with the detail behind a tap; fixes happen on the page the problem shows on.`;

const doc = `# Designer handoff

Generated by \`node scripts/designer-handoff.mjs\` from the code; do not edit by hand (\`tests/designer-handoff.test.js\` fails when it is out of date). The written system is \`DESIGN.md\` and \`docs/DESIGN_SYSTEM.md\`; this file is the map of what exists.

## 1. Screen map

The sidebar has four groups (\`CV_NAV\` in \`lib/pages.js\`). Pages that share a sidebar entry are tabs drawn by the shell (\`CV_TABS\`); setup pages sit behind the Settings gear; a page folded into another opens from inside it and gets a back link. Roles: Own(er), Adm(in), Reg(ional), GM, Fl(oo)r manager, Acc(oun)t(ant).

${screenMap()}

## 2. Token map

Every custom property on \`:root\` (light) and its dark-theme value. The scale is \`app/system.css\`: type 13 / 15 / 17 / 20 / 25 / 28 / 36 / 44 px, radii \`--r-ctl\` 8 and \`--r-box\` 12, shadows \`--shadow-box\` and \`--shadow-pop\`.

${tokens()}
## 3. Preview scenarios

${scenarios()}
`;

export const HANDOFF = doc;
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  fs.writeFileSync(path.join(ROOT, 'docs/DESIGNER_HANDOFF.md'), doc);
  console.log(`docs/DESIGNER_HANDOFF.md: ${doc.split('\n').length} lines`);
}
