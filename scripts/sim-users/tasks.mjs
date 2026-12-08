// What the simulated people come to do, in their own words.
//
// `words` are the words a restaurant person would look for on screen. They are
// written from the operator's side on purpose, NOT copied from the app's labels:
// when the app's words differ from the person's, the simulated person wanders,
// and that is the finding. Keep them honest: everyday words someone would say
// out loud, never a label lifted from the code to make a task pass.
//
// `done`  page ids (lib/pages.js) where the task is answered.
// `see`   optional: the answer must also be visible on the first screen of that
//         page (a regex over the text in view), or the person "arrived but
//         could not see the answer" (a finding of its own).
// `act`   optional: the task ends by pressing the page's main button; success is
//         that something visibly answers the press (a dialog, a toast, new text).
// `roles` who would ever do this task.
// `from`  where the person starts: 'home' (opens the app), or a page id (they
//         came in from a message that deep-linked them there).

export const TASKS = [
  {
    id: 'before-open',
    goal: 'What do I need to do before we open today?',
    words: ['today', 'to do', 'to-do', 'before', 'open', 'tasks', 'now', 'first'],
    done: ['today'],
    see: /to-?do|for you to do|before|first/i,
    roles: ['owner', 'gm'],
    from: 'home',
  },
  {
    id: 'guests-tonight',
    goal: 'How many guests are we expecting tonight?',
    words: ['tonight', 'guests', 'covers', 'expecting', 'expected', 'forecast', 'busy', 'service', 'dinner'],
    done: ['service', 'today'],
    see: /\b\d{2,4}\b[^.]{0,30}(covers|guests)|(covers|guests)[^.]{0,30}\b\d{2,4}\b/i,
    roles: ['owner', 'gm'],
    from: 'home',
  },
  {
    id: 'too-many-staff',
    goal: 'Do I have too many people on the schedule tonight?',
    words: ['schedule', 'staff', 'staffing', 'people', 'shifts', 'servers', 'labor', 'labour', 'team', 'on tonight'],
    done: ['labour', 'service', 'today'],
    see: /schedul|server|staff|on tonight|who.s on/i,
    roles: ['owner', 'gm'],
    from: 'home',
  },
  {
    id: 'enter-sales',
    goal: "Type in last night's sales because the POS did not send them",
    words: ['enter', 'add', 'type', 'sales', 'last night', 'data', 'numbers', 'manual', 'upload'],
    done: ['inputs', 'daily'],
    see: /sales|enter|add/i,
    roles: ['owner', 'gm'],
    from: 'home',
  },
  {
    id: 'food-cost-week',
    goal: 'Is my food cost going up this week?',
    words: ['food cost', 'food', 'cost', 'costs', 'week', 'this week', 'going up'],
    done: ['week', 'inventory', 'purchasing', 'summary'],
    see: /food cost|food/i,
    roles: ['owner', 'gm', 'accountant'],
    from: 'home',
  },
  {
    id: 'menu-prices',
    goal: 'Which dishes should I change the price on?',
    words: ['menu', 'prices', 'price', 'dishes', 'dish', 'items', 'raise'],
    done: ['menu'],
    see: /price/i,
    roles: ['owner', 'gm'],
    from: 'home',
  },
  {
    id: 'proof-saved',
    goal: 'Did this thing actually save us money? Show me proof.',
    words: ['saved', 'savings', 'save', 'money', 'proof', 'proven', 'results', 'worked'],
    done: ['proof', 'ledger', 'windows', 'packet'],
    see: /\$\s?\d/,
    roles: ['owner', 'accountant'],
    from: 'home',
  },
  {
    id: 'supplier-prices',
    goal: 'Are my suppliers charging me more than before?',
    words: ['supplier', 'suppliers', 'vendor', 'vendors', 'invoice', 'invoices', 'charging', 'prices', 'ordering'],
    done: ['purchasing'],
    see: /supplier|vendor|invoice|price/i,
    roles: ['owner', 'gm', 'accountant'],
    from: 'home',
  },
  {
    id: 'coach-staff',
    goal: 'Who on my team needs coaching?',
    words: ['team', 'staff', 'servers', 'employees', 'people', 'coaching', 'performance', 'training'],
    done: ['staff'],
    see: /coach|train|server|sales/i,
    roles: ['owner', 'gm'],
    from: 'home',
  },
  {
    id: 'comps',
    goal: 'Are we giving away too much free food and comps?',
    words: ['comps', 'comp', 'free', 'giveaways', 'voids', 'discounts', 'given away'],
    done: ['controls'],
    see: /comp|void|discount|give/i,
    roles: ['owner', 'gm'],
    from: 'home',
  },
  {
    id: 'month-close',
    goal: 'Get this month ready for the books',
    words: ['month', 'monthly', 'close', 'books', 'accounting', 'accountant', 'invoice', 'package', 'p&l'],
    done: ['accountant', 'billing'],
    see: /month|close|period|package/i,
    roles: ['owner', 'accountant'],
    from: 'home',
  },
  {
    id: 'do-top-thing',
    goal: "Do the first thing Coversight is asking me to do",
    words: ['decide', 'approve', 'do it', 'start', 'check', 'yes', 'review', 'fix'],
    done: ['today'],
    act: true,
    roles: ['owner', 'gm'],
    from: 'today',
  },
  {
    id: 'ask-ai',
    goal: 'Ask the assistant what I should fix first',
    words: ['ask', 'assistant', 'ai', 'help', 'teammate', 'chat', 'sous'],
    done: [],
    act: true,
    opens: /sous|ask|teammate|do now/i,
    roles: ['owner', 'gm', 'accountant'],
    from: 'home',
  },
  {
    id: 'invite-manager',
    goal: 'Give my new manager a login',
    words: ['team', 'invite', 'add person', 'people', 'users', 'settings', 'manager', 'account', 'login'],
    done: ['team'],
    see: /invite|add|team|people/i,
    roles: ['owner'],
    from: 'home',
  },
  {
    id: 'week-vs-last',
    goal: 'How is this week going compared to last week?',
    words: ['week', 'this week', 'last week', 'compared', 'vs', 'trend', 'how are we doing'],
    done: ['week', 'trends', 'portfolio', 'daily'],
    see: /week/i,
    roles: ['owner', 'gm', 'accountant'],
    from: 'today',
  },
  {
    id: 'tables-friday',
    goal: 'Are tables turning fast enough on a Friday night?',
    words: ['tables', 'table', 'turns', 'turn', 'seats', 'seating', 'friday', 'waitlist'],
    done: ['throughput'],
    see: /table|seat|turn/i,
    roles: ['owner', 'gm'],
    from: 'home',
  },
  {
    id: 'delivery-apps',
    goal: 'Are the delivery apps worth it?',
    words: ['delivery', 'doordash', 'uber', 'online', 'takeout', 'to-go', 'orders', 'channels', 'apps'],
    done: ['channels'],
    see: /delivery|takeout|dine/i,
    roles: ['owner', 'gm'],
    from: 'home',
  },
  {
    id: 'kitchen-slow',
    goal: 'Is the kitchen too slow getting food out?',
    words: ['kitchen', 'slow', 'speed', 'tickets', 'ticket times', 'line', 'food out'],
    done: ['kitchen'],
    see: /kitchen|ticket|minute|speed/i,
    roles: ['owner', 'gm'],
    from: 'home',
  },
  {
    id: 'trust-number',
    goal: 'Is this sales number the same as what my POS says?',
    words: ['sales', 'pos', 'toast', 'source', 'where', 'from', 'data', 'connections', 'how we know'],
    done: ['sources', 'inputs', 'data', 'daily', 'how'],
    see: /toast|pos|source|connect|sales/i,
    roles: ['owner', 'accountant'],
    from: 'today',
  },
];

export const taskById = (id) => TASKS.find((t) => t.id === id);
