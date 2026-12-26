// What a test's result is called on every screen that lists them (Proof, Home), and how a real group's test window
// maps to one. Pure.
import { billable } from '../billing.js';

/** Plain words for each result (simulated-user test #37, #93). */
export const SAY = { moved: 'Moved, not proven', verified: 'Proven', limited: 'Proven, with a limit', testing: 'Still testing', data: 'Not enough data', reversed: 'Undone: stopped working', inconclusive: 'Didn’t work', directional: 'Not enough data' };

const WIN_OUTCOME = { running: 'testing', waiting: 'data', verified: 'verified', rejected: 'inconclusive', reversed: 'reversed' };
/** A before/after reading that moved is never proof (lib/data/pilot.js verdict no_comparison): "moved, not proven". */
export const windowOutcome = (w) => (w.verdict === 'no_comparison' || (w.status === 'verified' && !billable(w)) ? 'moved' : WIN_OUTCOME[w.status] || 'testing');
