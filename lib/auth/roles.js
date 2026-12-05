// The one list of roles and what each may do. The server checks it
// (server/session.ts `can`), and screens read the same list to hide what the
// server would refuse. Anything not listed here is refused: an unknown role or
// an unknown permission is always "no".
//
// The starting rules (release record, decision D4):
//   owner       everything, and the only one who finalizes an invoice, exports, deletes or sets sign-in rules
//   admin       runs group settings and the team
//   regional    reviews and acts in the locations they are given, like a GM across several
//   gm          manages their locations and approves staffing
//   floor       enters what happened and acknowledges work; sees names on the schedule only,
//               never a person's sales, voids, comps or pay (founder, 2026-12-03)
//   accountant  sees the books for every location, maps accounts and approves a period;
//               never sees people's names or rankings and never manages the team

export const ROLES = ['owner', 'admin', 'regional', 'gm', 'floor', 'accountant'];

export const ROLE_LABEL = { owner: 'Owner', admin: 'Admin', regional: 'Regional manager', gm: 'GM', floor: 'Floor manager', accountant: 'Accountant' };
export const ROLE_WITH_ARTICLE = { owner: 'an owner', admin: 'an admin', regional: 'a regional manager', gm: 'a GM', floor: 'a floor manager', accountant: 'an accountant' };

const MANAGERS = ['owner', 'admin', 'regional', 'gm'];

export const PERMISSIONS = {
  /** Team, jobs, the crew, the outbox, resets, connection re-checks, the group's security settings. */
  'group.manage': ['owner', 'admin'],
  /** Connect or disconnect Toast and 7shifts, finalize or retry an invoice, export or delete the group, change or remove an owner, and set sign-in rules, company sign-in and automatic adding of people. */
  'group.own': ['owner'],
  /** Sees every location without being given a list of them. */
  'rooms.all': ['owner', 'admin', 'accountant'],
  /** Invoices and the period package. */
  'books.view': ['owner', 'admin', 'accountant'],
  /** Map accounts, keep the close calendar, approve a period. */
  'books.write': ['owner', 'admin', 'accountant'],
  /** Enter what happened in a location and act on its work: cards, plans, counts, trials. Not the accountant, who keeps the books only (D4). */
  'room.write': [...MANAGERS, 'floor'],
  /** A room's limits, alerts and how much each agent may do. */
  'policy.write': MANAGERS,
  /** Approve a change to who works when. */
  'staffing.approve': MANAGERS,
  /** People's names, rankings, notes and the coach. */
  'staff.names': MANAGERS,
  /** People's names on the schedule: who is on, and when. Not their sales, voids, comps or pay. The floor manager types and runs the schedule; the accountant does not. */
  'schedule.names': [...MANAGERS, 'floor'],
  /** Set the share of verified savings suggested as a GM's bonus. The owner's money, so the owner's call. */
  'bonus.set': ['owner'],
  /** What a location's stored data shows over time: supplier prices, hours scheduled beside hours worked, a source's late corrections, whether each feed is landing. */
  'data.history': MANAGERS,
  /** Send an email to an outside address. */
  'mail.send': MANAGERS,
};

/** May this role do this? Unknown role or unknown permission: no. */
export function can(role, permission) {
  const list = Object.prototype.hasOwnProperty.call(PERMISSIONS, permission) ? PERMISSIONS[permission] : null;
  return !!list && typeof role === 'string' && list.includes(role);
}

/** The roles that hold a permission, for lists the server keeps per action. */
export const rolesWith = (permission) => (Object.prototype.hasOwnProperty.call(PERMISSIONS, permission) ? [...PERMISSIONS[permission]] : []);

/** A role that is given a list of locations (everyone who does not see them all). */
export const needsRooms = (role) => ROLES.includes(role) && !can(role, 'rooms.all');

/**
 * Which of a page's three ways of speaking (owner, GM, floor manager) a signed-in role is shown, on the pages
 * that have them (Today, Service). The floor manager's is for the role that works a room and does not approve
 * staffing; the GM's for the others who are given a list of rooms (GM, regional manager). `null`: the role
 * does not decide it (nobody signed in, or a role that sees every room), and the page uses its own default.
 */
export const pageVoice = (role) => (can(role, 'room.write') && !can(role, 'staffing.approve') ? 'floor' : needsRooms(role) ? 'gm' : null);
