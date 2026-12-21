import { can } from './auth/roles.js';
import { SEED } from './data/seed.js';
import { allFindingIds } from './data/model.js';

/**
 * Every screen in the demo: its title, icon and URL. The single source of
 * truth for the sidebar, the top bar title and routing.
 *
 * `added` marks screens added in a design pass: true = V2, 'V3' = the operating-area
 * screens from the reference sheets, 'V4' = trends and data inputs, 'Pilot' = the live
 * platform as it runs in a pilot today (shown on the build plan).
 * `hidden` screens are reached from other screens (a verification packet from
 * Proof, a finding from The plan) and take an id in the URL.
 */
export const CV_PAGES = {
  // Home: the owner's starting place, above every other page (Ramidu, 2026-12-21). A manager starts on Today instead.
  home: { title: 'Home', icon: 'House', words: 'overview dashboard profit savings start everything' },
  today: { title: 'Today', icon: 'ListChecks' },
  service: { title: 'Service', icon: 'Activity' },
  week: { title: 'Last week', icon: 'CalendarRange' },
  trends: { title: 'Trends', icon: 'ChartLine', isNew: true, added: 'V4' },
  // Scoreboard: one page, two tabs. `portfolio` is Every room, `daily` is Day by day; only portfolio is in the sidebar.
  daily: { title: 'Scoreboard', icon: 'CalendarDays', isNew: true, added: 'V4' },
  portfolio: { title: 'Scoreboard', icon: 'Trophy', added: true },
  meeting: { title: 'Weekly meeting', icon: 'Presentation', added: true },
  plan: { title: 'The plan', icon: 'Route' },
  finding: { title: 'Finding', icon: 'Search', hidden: true, added: true },
  menu: { title: 'Menu prices', icon: 'UtensilsCrossed' },
  labour: { title: 'Labor', icon: 'Users' },
  staff: { title: 'Staff', icon: 'IdCard', isNew: true, added: 'V4' },
  throughput: { title: 'Tables', icon: 'Armchair' },
  summary: { title: 'Lever Check', icon: 'Gauge', isNew: true },
  purchasing: { title: 'Supplier prices', icon: 'Truck', words: 'suppliers vendors invoices costs charging more' },
  inventory: { title: 'Food & drink used', icon: 'Package', isNew: true, added: 'V3' },
  kitchen: { title: 'Kitchen speed', icon: 'ChefHat', isNew: true, added: 'V3', words: 'slow food tickets ticket times line cooks' },
  // `words`: what people type in Search or jump to for this page when its title is not the word they reach for.
  controls: { title: 'Giveaways', icon: 'ShieldCheck', isNew: true, added: 'V3', words: 'comps comp free food voids cancelled orders discounts' },
  channels: { title: 'Sales channels', icon: 'Store', isNew: true, added: 'V3' },
  proof: { title: 'Proof', icon: 'BadgeCheck' },
  windows: { title: 'Test windows', icon: 'Timer', isNew: true, added: 'Pilot' },
  consultants: { title: 'Consultants', icon: 'GraduationCap', isNew: true, added: 'Learning' },
  levers: { title: 'Levers', icon: 'SlidersHorizontal', isNew: true, added: 'Pilot' },
  packet: { title: 'Verification packet', icon: 'FileCheck', hidden: true },
  ledger: { title: 'Savings ledger', icon: 'BookOpenCheck' },
  accountant: { title: 'Month-end books', icon: 'Landmark' },
  how: { title: 'How We Work', icon: 'BookOpen' },
  billing: { title: 'Billing', icon: 'Receipt', added: true },
  start: { title: 'Getting started', icon: 'Sprout', added: true },
  comparison: { title: 'Comparison', icon: 'Columns3' },
  sources: { title: 'Sources', icon: 'Cable', dot: true },
  connect: { title: 'Connect your POS', icon: 'PlugZap', isNew: true, added: 'Pilot' },
  data: { title: 'Your data', icon: 'Database', isNew: true, added: 'Pilot' },
  inputs: { title: 'Data', icon: 'FilePen', isNew: true, added: 'V4' },
  fences: { title: 'Limits & alerts', icon: 'Fence', added: true },
  team: { title: 'Team & groups', icon: 'UserPlus', isNew: true, added: 'Accounts' },
  security: { title: 'Sign-in security', icon: 'ShieldCheck', isNew: true, added: 'Accounts' },
  system: { title: 'System', icon: 'Bot' },
};

/**
 * The sidebar: Home on its own at the top, then four groups by how often a page is used.
 * `solo`: one page that is not in a group, drawn as a plain entry. A group can label
 * stretches of its items with `sections` (first item id of a stretch: label).
 * Pages that are not listed here are tabs of a listed page (CV_TABS) or sit
 * behind the Settings gear (CV_SETTINGS).
 */
export const CV_NAV = [
  { label: 'Home', items: ['home'], solo: true },
  { label: 'Every day', items: ['today', 'service', 'inputs'] },
  { label: 'Every week', items: ['week', 'portfolio', 'meeting'] },
  // Proof sits above the levers, where it is seen without scrolling (teardown P3-09).
  { label: 'Proof', items: ['proof', 'accountant', 'how'] },
  {
    label: 'Levers',
    items: ['summary', 'throughput', 'channels', 'labour', 'staff', 'kitchen', 'controls', 'menu', 'purchasing', 'inventory'],
    sections: { throughput: 'Guests and sales', labour: 'Team and shift', menu: 'Food and drink' },
  },
];

/**
 * Pages that share one sidebar entry, shown as tabs above the page. The key
 * is the sidebar page; each tab is [page id, label]. Every tab keeps its own
 * URL, so old links still land on the right tab.
 */
export const CV_TABS = {
  inputs: [['inputs', 'Add today'], ['sources', 'Connections']],
  portfolio: [['portfolio', 'Locations'], ['daily', 'Day by day'], ['trends', 'Over time']],
  proof: [['proof', 'Proven savings'], ['windows', 'Tests running']],
  accountant: [['accountant', 'Monthly close'], ['billing', 'Billing']],
  team: [['team', 'Team'], ['security', 'Security'], ['fences', 'Limits & alerts'], ['system', 'On its own'], ['consultants', 'Consultants'], ['data', 'Your data']],
};

/** The Settings gear at the foot of the sidebar opens this page; its tabs are CV_TABS.team. */
export const CV_SETTINGS = 'team';

/**
 * Pages folded into another page (Ramidu, 2026-11-30: overlapping pages are
 * combined). Each keeps its URL and opens from inside the page it belongs to,
 * which stays lit: the plan and a finding from This week, Before and after
 * from the Locations table, the savings ledger from Proof, Connect your POS
 * from Connections, Getting started from Today, Lever pilots from Autonomy
 * (demo tools only).
 */
export const CV_FOLDED = { connect: 'sources', plan: 'week', finding: 'week', packet: 'proof', comparison: 'portfolio', ledger: 'proof', start: 'today', levers: 'system' };

/**
 * Pages that take figures, and what can be said on each: the top bar's mic
 * opens Say it there (components/screens/say-here.jsx), with its questions
 * and the review on the same page; holding Alt there talks, like holding the
 * mic. Only pages where something is entered by hand after a shift: Scoreboard
 * and the analysis pages take none. Kinds are lib/data/speak.js SPOKEN_KINDS; the first is picked to start.
 */
export const CV_SAY = { today: ['days', 'waste'], service: ['days'], labour: ['days'], controls: ['days'], purchasing: ['invoices'], inventory: ['counts', 'waste'], inputs: ['days', 'invoices', 'counts', 'waste'] };

/** The sidebar page a page belongs to, the tab that is lit and the tab list (null when the page has no tabs). */
export function familyOf(page) {
  const tab = CV_FOLDED[page] || page;
  for (const [parent, tabs] of Object.entries(CV_TABS)) if (tabs.some(([id]) => id === tab)) return { parent, tab, tabs };
  return { parent: tab, tab, tabs: null };
}

/**
 * `nav`: the sidebar groups a role sees (null = all). `hide`: pages left out
 * of that role's sidebar. `settings`: whether the Settings gear shows.
 */
export const CV_ROLES = {
  owner: { label: 'Owner', person: 'Maria Reyes', sub: 'Owner · 3 locations', initials: 'MR', home: 'home', nav: null, hide: [], settings: true },
  gm: { label: 'GM', person: 'Marcus Rivera', sub: 'GM · Oakland', initials: 'MR', home: 'today', nav: ['Every day', 'Every week', 'Levers'], hide: ['portfolio', 'home'], settings: false },
  accountant: { label: 'Accountant', person: 'Elena Park', sub: 'Group controller', initials: 'EP', home: 'accountant', nav: ['Proof'], hide: [], settings: true },
};

/**
 * Which sidebar a signed-in member gets: their real role in the group, never
 * the demo's "view as" picker. Each real role (lib/auth/roles.js) maps to the
 * demo role whose groups fit its job; what each page then shows is still
 * PAGE_ACCESS and `can()`. An unknown role gets the narrowest sidebar.
 */
export const NAV_ROLE = Object.freeze({ owner: 'owner', admin: 'owner', regional: 'owner', gm: 'gm', floor: 'gm', accountant: 'accountant' });
export function navRoleFor(realRole) {
  return NAV_ROLE[realRole] || 'gm';
}

/**
 * The page this role starts on: Home for an owner, admin or regional, Today for a manager, the monthly close for an
 * accountant. `realRole` null: nobody signed in, the demo's "view as" role decides.
 */
export const startPageFor = (realRole, demoRole = 'owner') => CV_ROLES[realRole ? navRoleFor(realRole) : demoRole]?.home ?? 'today';

/**
 * Who may open a page (audit #1). A page not listed here is open to every
 * signed-in member of the group; what they may *do* on it is still each
 * control's own `can()` check and the server's. A listed page names the one
 * permission (lib/auth/roles.js) its content needs, matching the routes it
 * reads: anyone without it gets a plain denial from the shell instead of the
 * page, and the page is left out of their sidebar, tabs and search.
 */
export const PAGE_ACCESS = Object.freeze({
  // People's sales, voids, comps and the coach: owners, admins, regionals and GMs (staff privacy by role, 2026-12-03).
  staff: 'staff.names',
  // The books: invoices, the period package and the monthly close.
  accountant: 'books.view',
  billing: 'books.view',
  // Export or delete the whole group: the owner's call (GET /api/export is owner-only).
  data: 'group.own',
  // Toast credentials, sync and connection re-checks.
  connect: 'group.manage',
  // How much each agent may do, the jobs and the crew; lever pilots; the setup checklist.
  system: 'policy.write',
  levers: 'policy.write',
  start: 'policy.write',
  // A room's limits and alerts: the same roles the server lets save them (server/actions.ts fences, class policy).
  fences: 'policy.write',
});

/** The permission a page needs, or null when every member may open it. */
export const pageAccess = (page) => (Object.prototype.hasOwnProperty.call(PAGE_ACCESS, page) ? PAGE_ACCESS[page] : null);

/** May this role open this page? Unknown pages: no. A null role (nobody signed in: the browser-only demo) opens every page. */
export function canOpen(role, page) {
  if (!Object.prototype.hasOwnProperty.call(CV_PAGES, page) && page !== 'build') return false;
  const need = pageAccess(page);
  if (!need || role == null) return true;
  return can(role, need);
}

/** Screens that read every room. Choosing "All rooms" elsewhere goes to the portfolio. */
export const GROUP_PAGES = ['portfolio', 'proof', 'ledger', 'comparison', 'billing', 'accountant', 'system', 'fences', 'team', 'security'];

/** Default ids for the hidden screens, so a bare link still lands somewhere real. */
export const DEFAULT_IDS = { packet: 'thu-prep', finding: 'salmon' };

/** Link context a page may carry: which service (date, meal), where to go back to, and Today's card to open. */
const LINK_PARAMS = ['date', 'meal', 'back', 'card'];

/**
 * Page id (+ optional params) → URL. Home is the root. `id` goes in
 * the path of the id screens; `kind` opens a Data editor (#kind); date, meal,
 * back and card ride along as the query so a deep link lands on the right
 * service and knows its way back.
 */
export function pathFor(page, params = {}) {
  const q = new URLSearchParams();
  for (const k of LINK_PARAMS) if (params?.[k] != null && params[k] !== '') q.set(k, String(params[k]));
  const qs = q.toString() ? `?${q}` : '';
  if (page === 'home') return `/${qs}`;
  if (page === 'packet' || page === 'finding') return `/${page}/${params.id ?? DEFAULT_IDS[page]}`;
  if (page === 'inputs' && params.kind) return `/inputs${qs}#${params.kind}`;
  // Day by day keeps its selected day in the address (#2026-10-24); a link can open one day.
  if (page === 'daily' && /^\d{4}-\d{2}-\d{2}$/.test(String(params.date ?? ''))) { q.delete('date'); return `/daily${q.toString() ? `?${q}` : ''}#${params.date}`; }
  return `/${page}${qs}`;
}

/** URL → { page, id }. Unknown paths fall back to Home. */
export function pageFromPath(pathname) {
  const parts = (pathname || '/').replace(/\/+$/, '').split('/').filter(Boolean);
  if (parts.length === 0) return { page: 'home', id: null };
  const [page, id = null] = parts;
  if (page === 'build') return { page: 'build', id: null };
  if (page === 'coverage') return { page: 'summary', id: null }; // the Coverage map became Lever Check
  return CV_PAGES[page] && page !== 'home' ? { page, id } : { page: 'home', id: null };
}

/**
 * Ids the static export pre-renders for the id screens, read straight from
 * the dataset (plain JS, so route files can import it).
 */
export const PACKET_IDS = SEED.proof.map((p) => p.id);
export const FINDING_IDS = allFindingIds(SEED);

/** Top-level screens served at /{page} (Home is /, the id screens have their own routes). */
export const SCREEN_PAGES = Object.keys(CV_PAGES).filter((p) => p !== 'home' && p !== 'packet' && p !== 'finding');
