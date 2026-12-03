// Who gets people's rows in a dataset, decided in one place (release record B1.7b).
// A role with `staff.names` gets the dataset as stored. Anyone else gets it with
// every person's rows removed and the room's totals kept (lib/data/people.js);
// a role with `schedule.names` (the floor manager, who types and runs the
// schedule) keeps names on schedule rows only.
import { keepRates, peoplePatch, reducePeople, PEOPLE_KINDS, SCHEDULE_KINDS } from '../lib/data/people.js';
import { can } from './session';

type Rooms = { rooms?: Record<string, Record<string, unknown>> };
type Inputs = Record<string, Record<string, unknown>>;

export const seesPeople = (role: string) => can(role, 'staff.names');

/** The dataset and inputs as this role may hold them. The same objects come back for a role that sees people. */
export function reduceFor<T extends Rooms>(base: T, inputs: Inputs | undefined, role: string): { base: T; inputs: Inputs } {
  if (seesPeople(role)) return { base, inputs: inputs ?? {} };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return reducePeople(base as any, (inputs ?? {}) as any, { schedule: can(role, 'schedule.names') }) as { base: T; inputs: Inputs };
}

/** Input kinds whose rows this role is given without their people, so it may not write or undo them. */
export function hiddenKinds(role: string): string[] {
  return [...(seesPeople(role) ? [] : PEOPLE_KINDS), ...(seesPeople(role) || can(role, 'schedule.names') ? [] : SCHEDULE_KINDS)];
}

export { keepRates, peoplePatch };
