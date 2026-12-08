// A room with nothing in it yet: the shape every reader expects, and no
// numbers. A real group's room starts here (docs/release/RELEASE_RECORD.md,
// B3.1): what it shows is then only ever its own data, never the sample's.
// `blank` stays true until the room holds data of its own; `ownBase` stays
// true for good, and tells the engine no figure in this room is the sample's.

/** @param profile { id, name, short, seats, ... } the room's own configuration */
export function emptyRoom(profile) {
  return {
    id: profile.id,
    blank: true,
    /* Built on nothing: lib/data/apply.js only ever adds this room's own rows to it, and never scales or borrows. */
    ownBase: true,
    profile: { addr: '', city: '', state: '', gm: '', ...profile, awaitingData: true },
    anchor: { net: 0, food: 0, labour: 0, covers: 0, growth: 0, foodRate: null, labourRate: null, matchedEarned: 0 },
    menu: [], invoices: [], deliveries: [], staff: [], history: [], counts: [], channels: [], waste: [],
    queue: [], alarms: [], candidates: [],
    tickets: { target: null, fri: [], sat: [], stations: [], friLunch: [], bottleneck: null, manager: '', fix: '' },
    labour: { kpis: [], note: '' },
    service: null,
    areas: {},
    feeds: {},
    autonomy: {},
    /* A starting budget of manager time for the weekly plan, not a figure about the restaurant: with 0 the plan
       could pick nothing until someone found the hours slider. The same start the sample uses; This week and
       The plan let a person change it (saved as `plan.hours`). */
    managerHours: 2,
    bankedPerHour: 0,
    pilot: null,
    levers: {},
    staffShifts: { weeks: [], slots: [], names: [], cols: [], rows: [] },
  };
}

/** True while a room holds no data of its own. */
export const isBlank = (room) => !!room?.blank;
