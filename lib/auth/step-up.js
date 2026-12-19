// Sensitive actions: the changes that need a recent sign-in, or a fresh
// "confirm it's you", before the server makes them (server/step-up.ts). Pure,
// so the browser's confirm sheet (components/confirm-identity.jsx) and the
// Security page's log read the same words.
//
// A sign-in, a passed second step or a confirm counts for 30 minutes
// (CONFIRM_MS, the same window as changing how you sign in). The sample
// visitor is never asked: there is nothing of theirs to protect and no
// password to type.

export const CONFIRM_MS = 30 * 60e3;

/** What each sensitive action is, in the words the confirm sheet and the security log use. */
export const STEP_UP = {
  'billing.finalize': 'Finalized an invoice',
  'billing.approve': 'Approved the month’s package',
  'billing.attest': 'Opened an outside check of a month’s statement',
  'team.invite': 'Invited someone',
  'team.role': 'Changed someone’s role',
  'team.remove': 'Removed someone from the group',
  'data.export': 'Downloaded the group’s data',
  'data.reset': 'Cleared a room’s entered data',
  'data.forget': 'Removed a staff member’s name from the group’s data',
  'group.delete': 'Deleted the group',
  'toast.connect': 'Connected Toast',
  'toast.disconnect': 'Disconnected Toast',
  'pos.connect': 'Connected a POS feed',
  'pos.disconnect': 'Disconnected a POS feed',
  'policy.change': 'Changed the sign-in rules',
  'sso.change': 'Changed company sign-in',
};

/** Security log lines this adds (server/auth-store.ts SecurityAction), for the Security page's log. */
export const STEP_UP_EVENTS = {
  'identity.confirmed': 'Confirmed it was them',
  'identity.failed': 'Confirm failed',
  ...Object.fromEntries(Object.entries(STEP_UP).map(([k, v]) => [`sensitive.${k}`, v])),
};

/** The reason a refused reply carries, so the browser knows to ask and try again. */
export const CONFIRM_REASON = 'confirm';
