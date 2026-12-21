// The parts of each page a person can move or hide by telling Sous (lib/ai/commands.js), and what they made of them.
// Pure: ids only, never a figure, saved per person (`page.layout`), so it changes nobody else's page.
//
// A page marks each part with <PagePart id> inside one <PageParts page> (components/screens/page-parts.jsx), in the
// order listed here; tests/page-parts.test.js holds the two together. `keep`: the page's own call or decision,
// or a part that a button elsewhere on the page opens. It can be moved but never hidden, so nobody loses sight of what
// needs them and no button leads nowhere. Headlines, warnings and held notices are not parts at all: they always show,
// in place. Home and Today have layouts of their own; Settings pages have none.

/** @typedef {{ id: string, title: string, words?: string[], keep?: boolean }} PagePartDef */

/** @type {Readonly<Record<string, PagePartDef[]>>} */
export const PAGE_PARTS = Object.freeze({
  service: [
    { id: 'call', title: 'The call', words: ['the decision', 'who to send home'], keep: true },
    { id: 'vitals', title: 'Shift numbers', words: ['vitals', 'the numbers', 'tiles'] },
    { id: 'chart', title: 'Guest chart', words: ['pace chart', 'chart', 'graph', 'pace', 'forecast'] },
    { id: 'detail', title: 'Details', words: ['the details', 'the detail', 'detail'] },
  ],
  labour: [
    { id: 'days', title: 'Day by day', words: ['the days', 'the week', 'servers day by day'] },
    { id: 'call', title: 'The call', words: ['what matters most', 'the decision'], keep: true },
    { id: 'detail', title: 'The detail', words: ['details', 'detail'], keep: true },
  ],
  staff: [
    { id: 'tonight', title: 'Tonight', words: ["who's on", 'who is on'] },
    { id: 'first', title: 'Do this first', keep: true },
    { id: 'sales', title: 'Sales per hour', words: ['sales chart', 'sales'] },
    { id: 'misses', title: 'Missing or over-correcting', words: ['missing', 'over correcting'] },
    { id: 'coach', title: 'Team coach', words: ['coach', 'coaching'] },
    { id: 'matrix', title: 'Full matrix', words: ['matrix', 'everyone'], keep: true },
  ],
  kitchen: [
    { id: 'call', title: 'The call', words: ['slowest hour', 'the decision'], keep: true },
    { id: 'prep', title: 'Prep list', words: ['prep'] },
    { id: 'trials', title: 'Line trials', words: ['trials', 'tests'] },
    { id: 'why', title: 'Details', words: ['the details', 'the detail', 'detail'] },
  ],
  controls: [
    { id: 'call', title: 'The call', words: ['who gives away the most', 'the decision'], keep: true },
    { id: 'handled', title: 'Being handled', words: ['handled'] },
    { id: 'detail', title: 'The detail', words: ['details', 'detail'] },
  ],
  purchasing: [
    { id: 'call', title: 'The call', words: ['what went up', 'the decision'], keep: true },
    { id: 'handled', title: 'Being handled', words: ['handled'] },
    { id: 'more', title: 'Short deliveries', words: ['deliveries', 'delivery check'] },
    { id: 'detail', title: 'The detail', words: ['details', 'detail'] },
  ],
  inventory: [
    { id: 'call', title: 'The call', words: ['used more than you sold', 'the decision'], keep: true },
    { id: 'handled', title: 'Being handled', words: ['handled'] },
    { id: 'more', title: 'On the shelf now', words: ['the shelf', 'shelf', 'stock now', 'stock'] },
    { id: 'detail', title: 'The detail', words: ['details', 'detail'] },
  ],
  channels: [
    { id: 'call', title: 'Your to-do', words: ['the call', 'to-do', "how it's going"], keep: true },
    { id: 'handled', title: 'Being handled', words: ['handled', 'coversight is handling the rest'] },
    { id: 'more', title: 'Setup', keep: true },
    { id: 'detail', title: 'The detail', words: ['details', 'detail'], keep: true },
  ],
  throughput: [
    { id: 'call', title: 'The call', words: ['how full', 'the one thing', 'the decision'], keep: true },
    { id: 'demand', title: 'When guests come', words: ['shape when guests come', 'rush hours', 'quiet hours'] },
    { id: 'numbers', title: 'Numbers', words: ['the numbers', 'tiles'] },
    { id: 'tables', title: 'Each table', words: ['table list', 'every table'] },
    { id: 'why', title: 'Details', words: ['the details', 'the detail', 'detail'] },
    { id: 'data', title: 'Your data', words: ['data'] },
  ],
  menu: [
    { id: 'numbers', title: 'Menu numbers', words: ['the numbers', 'numbers', 'tiles'] },
    { id: 'call', title: 'Your next step', words: ['next step', 'the call'], keep: true },
    { id: 'dishes', title: 'Your dishes', words: ['dishes', 'dish list', 'matrix'], keep: true },
  ],
  summary: [
    { id: 'call', title: 'Start here', words: ['fix this first'], keep: true },
    { id: 'levers', title: 'Every lever', words: ['all levers', 'levers'], keep: true },
    { id: 'week', title: 'The week', words: ['week'] },
  ],
  week: [
    { id: 'how', title: 'How it went', words: ['how the week went', 'scorecard'] },
    { id: 'plan', title: 'The plan', words: ['plan'], keep: true },
    { id: 'results', title: 'Results', words: ['are your changes working'] },
    { id: 'needs', title: 'Needs you', keep: true },
    { id: 'close', title: 'Close the week', words: ['close out'] },
    { id: 'days', title: 'Day by day', words: ['the days'] },
  ],
  portfolio: [
    { id: 'rooms', title: 'Location by location', words: ['locations', 'every restaurant', 'restaurants'], keep: true },
    { id: 'numbers', title: 'Big numbers', words: ['the numbers', 'numbers', 'tiles'] },
    { id: 'charts', title: 'Charts', words: ['graphs'] },
    { id: 'detail', title: 'Details', words: ['the details', 'the detail', 'detail'] },
  ],
  daily: [
    { id: 'recent', title: 'Last 14 days', words: ['last two weeks'] },
    { id: 'day', title: 'The day', words: ['day numbers', 'tiles'] },
    { id: 'changed', title: 'What changed', keep: true },
    { id: 'hours', title: 'Hour by hour', words: ['hours'] },
    { id: 'money', title: 'Money', words: ['where the money went'] },
    { id: 'history', title: 'Over time', words: ['history', 'trend'], keep: true },
    { id: 'months', title: 'Months', words: ['month by month'] },
    { id: 'dishes', title: 'Dishes', words: ['menu items'] },
  ],
  trends: [
    { id: 'numbers', title: 'Top numbers', words: ['the numbers', 'numbers', 'tiles'] },
    { id: 'added', title: 'What Coversight added', words: ['added', 'results'] },
    { id: 'weeks', title: 'Week by week', words: ['weekly chart', 'chart'], keep: true },
    { id: 'why', title: 'Why it moved', words: ["what's driving it", 'drivers'] },
    { id: 'next', title: 'Next 4 weeks', words: ["what's coming next", 'outlook', 'forecast'] },
    { id: 'weekdays', title: 'By weekday', words: ['weekdays', 'which days are changing'] },
    { id: 'moved', title: 'Unusual moves', words: ['what moved more than normal'], keep: true },
  ],
  meeting: [
    { id: 'glance', title: 'At a glance', words: ['glance', 'tiles', 'numbers'] },
    { id: 'call', title: 'Last week and the agenda', words: ['agenda', 'the agenda', 'last week', 'start the meeting'], keep: true },
    { id: 'decisions', title: 'Decisions', keep: true },
    { id: 'actions', title: 'Actions and past meetings', words: ['actions', 'follow through', 'past meetings', 'meeting history'], keep: true },
  ],
  proof: [
    { id: 'glance', title: 'At a glance', words: ['glance', 'results at a glance'] },
    { id: 'list', title: 'Every result', words: ['results', 'result list'], keep: true },
    { id: 'days', title: 'Alternating days', words: ['alternating day test'] },
  ],
  accountant: [
    { id: 'check', title: 'How one saving is checked', words: ['the check'] },
    { id: 'lines', title: 'Savings and accounts', words: ['savings table', 'savings', 'accounts'], keep: true },
    { id: 'confirm', title: 'One account to confirm', words: ['account to confirm'], keep: true },
    { id: 'review', title: 'Independent review', words: ['outside review', 'review'] },
    { id: 'record', title: 'Verified record', words: ['record'] },
    { id: 'pnl', title: 'Profit and loss', words: ['p&l', 'pnl'] },
  ],
  how: [
    { id: 'steps', title: 'The steps', words: ['steps'] },
    { id: 'systems', title: 'The systems', words: ['systems'] },
    { id: 'team', title: 'Consultants', words: ['the consultants'] },
    { id: 'learns', title: 'How it learns', words: ['learning'] },
    { id: 'network', title: 'Restaurants like yours', words: ['network'] },
    { id: 'covercast', title: 'Covercast', words: ['forecasting'] },
  ],
  inputs: [
    { id: 'today', title: 'Enter today', words: ["today's numbers", 'today entry'], keep: true },
    { id: 'staffing', title: 'Staffing check', words: ['staffing'], keep: true },
    { id: 'ways', title: 'Ways to add data', words: ['add ways', 'ways to add'] },
    { id: 'rows', title: 'All your data', words: ['data list'], keep: true },
  ],
});

export const canArrange = (page) => typeof page === 'string' && Object.hasOwn(PAGE_PARTS, page);

const own = (page, saved) => (saved && typeof saved === 'object' && Object.hasOwn(saved, page) ? saved[page] : null);

/**
 * What a person's saved layout means on a page, safe to draw: unknown ids are dropped, a part added to the page since
 * they saved takes its usual place, and a part that must stay is never hidden.
 * @returns {{ order: string[], hidden: string[], moved: boolean }} `moved` false: the page's own order, as written.
 */
export function partsOn(page, saved) {
  if (!canArrange(page)) return { order: [], hidden: [], moved: false };
  const defs = PAGE_PARTS[page], ids = defs.map((p) => p.id), mine = own(page, saved);
  const moved = Array.isArray(mine?.order) && mine.order.some((id) => ids.includes(id));
  const order = moved ? [...new Set(mine.order)].filter((id) => ids.includes(id)) : [...ids];
  ids.forEach((id, i) => {
    if (order.includes(id)) return;
    const before = ids.slice(0, i).reverse().find((x) => order.includes(x));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, id);
  });
  const hide = Array.isArray(mine?.hide) ? mine.hide : [];
  return { order, hidden: defs.filter((p) => !p.keep && hide.includes(p.id)).map((p) => p.id), moved };
}

/** Every page's saved layout, with this page's parts in `order` and `hidden` left out. Nothing changed: nothing is kept. */
export function arrange(page, saved, { order, hidden }) {
  const { [page]: _was, ...rest } = saved && typeof saved === 'object' ? saved : {};
  const moved = PAGE_PARTS[page].some((p, i) => order[i] !== p.id);
  if (!moved && !hidden.length) return rest;
  return { ...rest, [page]: { ...(moved ? { order } : {}), hide: hidden } };
}
export const partTitle = (page, id) => PAGE_PARTS[page].find((p) => p.id === id)?.title || id;
