// Operator decisions, saved per org. Each key has a schema and a scope: a room
// key belongs to one room (a GM can write only their rooms); a group key
// belongs to the whole group (owner or admin only); a person key belongs to
// the one signed-in person (stored under room 'user:<id>', returned only to them
// as the ME bucket). Entries are append-only:
// the newest per room and key is the current value.
import { and, desc, eq, inArray, notLike, or } from 'drizzle-orm';
import { z } from 'zod';

import type { Db } from './db/client';
import { changeAction, recording, storedAction, writeAction } from './action-lock';
import { kitchenSchemas } from './page/kitchen';
import { throughputSchemas } from './page/throughput';
import { meetingSchemas } from './page/meeting';
import { actions, auditLog, rooms } from './db/schema';
import { ConflictError, InputError } from './org';
import { refuseInShadow, stampApproval, type PackageApproval } from './billing';
import { dataChanged } from './invalidate';
import { withdraw } from './network';
import { rolesWith } from '../lib/auth/roles.js';
import { AuthError, can, ROOM_WRITE_REFUSAL, type Viewer } from './session';
import { CAUSES as TRENDS_CAUSES, NOTE_KEY_RE as TRENDS_NOTE_KEY } from '../lib/data/page/trends.js';
import { CALLS_MAX, casebook, LEVELS } from '../lib/ai/casebook.js';
import { FORMATS, MOVE_KINDS } from '../lib/ai/record.js';
import { EDIT_FIELDS, EDIT_LIMITS, EDIT_REASONS, EDITS_MAX } from '../lib/ai/edits.js';
import { EXPLORE_ACTS, EXPLORE_MAX } from '../lib/ai/explore.js';
import { ASIDE_WHY, SIGNAL_ACTS, SIGNALS_MAX, URGENT_SOURCES } from '../lib/ai/signals.js';
import { addLines, LINE_KEYS, LINES_MAX } from '../lib/ai/lines.js';
import { BONUS_READERS, GM_BONUS } from '../lib/data/gm-bonus.js';
import { THREAD_MAX, TALK_ROOMS } from '../lib/ai/converse.js';
import { QUOTE_KEEP, QUOTE_LIMITS } from '../lib/data/purchasing-scan.js';
import { LEVER_METRIC, dataEnd, servicePace } from '../lib/data/readers.js';
import { MAX_WEEKS, MIN_WEEKS } from '../lib/data/switchback.js';
import { GUEST_CHECKED, guestCentsFor, unitCentsFor } from '../lib/data/switchback-room.js';
import { deriveRoom } from '../lib/data/model.js';
import { MANUAL_MAX, validateEntry } from '../lib/data/industry/manual.js';
import { callAbout, EVENT_SAYS, groupPeople, keepHeld, keepNotes, noteAbout, queueKeep, queueMarks, queueSeen, talkCall, talkSeen, wordsAbout } from '../lib/data/people.js';
import { parseShiftId } from '../lib/data/page/staffing.js';
import { MEETING_LIMITS } from '../lib/data/page/meeting.js';
import { loadDataset } from './dataset';
import { peopleView, type Call } from './people-view';
import { testWindows } from './db/schema';

const id = z.string().min(1).max(120);
const isoDate = z.string().max(40);
const flags = z.record(id, isoDate);

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** A moment as an ISO time, checked to be one. */
const when = isoDate.refine((s) => Number.isFinite(Date.parse(s)), 'not a date');
const forecastSignals = z.object({
  events: z.array(z.object({ date: day, name: z.string().trim().min(1).max(80), lift: z.number().min(-100).max(500).nullable().optional(), by: z.string().max(80).optional() })).max(100).optional(),
  closures: z.array(day).max(120).optional(),
  weather: z.array(z.object({ date: day, rainIn: z.number().min(0).max(20), tempF: z.number().min(-60).max(140).nullable().optional() })).max(250).optional(),
  reservations: z.array(z.object({ date: day, covers: z.number().int().min(0).max(5000), asOf: day })).max(250).optional(),
  days: z.array(z.object({ date: day, covers: z.number().int().min(0).max(20_000).optional(), net: z.number().min(0).max(5_000_000).optional() })).max(250).optional(),
  location: z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }).nullable().optional(),
  /** Sold-out services and guests turned away, so a full house reads as demand, not a quiet night. */
  capacity: z.array(z.object({ date: day, service: z.enum(['lunch', 'dinner']).nullable().optional(), soldOut: z.boolean(), turnedAway: z.number().int().min(0).max(5000).nullable().optional() })).max(250).optional(),
});

const count = z.number().int().min(0).max(5000);
/** Services logged with the host's counts: bookings and plan as they stood at forecast time, counts at each check, the final covers. */
const forecastLive = z.object({
  services: z.array(z.object({
    date: day, service: z.enum(['lunch', 'dinner']),
    booked: count, asOf: z.string().max(40).optional(),
    cuts: z.array(z.object({
      at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), seated: count, walkIns: count,
      bookedSeated: count.nullable().optional(), bookedBefore: count.nullable().optional(), bookedRest: count.nullable().optional(),
      planSoFar: z.number().min(0).max(5000), planRest: z.number().min(0).max(5000),
    })).max(12),
    final: z.object({ covers: count, walkIns: count.nullable().optional(), bookedSeated: count.nullable().optional() }).nullable().optional(),
  })).max(400),
});

const money = z.number().min(0).max(1_000_000);
/** Costs to size by, and the pilot ledger: what was recommended, what was done, what happened. */
const forecastDecisions = z.object({
  costs: z.object({ shortHour: money.nullable().optional(), idleHour: money.nullable().optional() }).optional(),
  entries: z.array(z.object({
    date: day, service: z.enum(['lunch', 'dinner']).optional(), kind: z.enum(['staff', 'prep']),
    recommended: z.number().min(0).max(100_000).nullable().optional(), usual: z.number().min(0).max(100_000).nullable().optional(), did: z.number().min(0).max(100_000).nullable().optional(),
    followed: z.boolean(),
    outcome: z.object({ waste: money.optional(), stockouts: count.optional(), laborCost: money.optional(), covers: count.optional(), ticketMin: z.number().min(0).max(300).optional(), guestIssues: count.optional() }).optional(),
  })).max(500).optional(),
});

/**
 * Who may change a room's policy (its limits and alerts, how much each agent
 * may do). Being in the room is not enough: a floor manager records what
 * happened and never sets the rules. Everyone in the room can still read them.
 */
const POLICY_WRITERS: readonly string[] = rolesWith('policy.write');
const BOOKS_READERS: readonly string[] = rolesWith('books.view');

const layoutRole = z.object({ metrics: z.array(z.string().max(20)).max(6), widgets: z.array(z.string().max(20)).max(6) });

export const ACTION_KEYS = {
  /** Today's layout for one person, per role they view it as: which numbers and extras show. Never changes a figure. */
  'today.layout': { scope: 'person', class: 'preference', schema: z.object({ owner: layoutRole.optional(), gm: layoutRole.optional(), floor: layoutRole.optional() }) },
  /** The order of each page's parts for one person, and which are hidden (lib/data/page/parts.js). Ids only; a part that must stay is drawn whatever is saved. */
  'page.layout': { scope: 'person', class: 'preference', schema: z.record(z.string().max(20).regex(/^[a-z]+$/), z.object({ order: z.array(z.string().max(20)).max(20).optional(), hide: z.array(z.string().max(20)).max(20) })).refine((r) => Object.keys(r).length <= 40, 'too many') },
  /** Home's layout for one person: which widgets show, in what order and how wide, and their quick links (lib/data/page/home-layout.js). Ids only; never changes a figure. */
  'home.layout': { scope: 'person', class: 'preference', schema: z.object({ items: z.array(z.object({ id: z.string().max(20), size: z.enum(['small', 'wide']) })).max(20), links: z.array(z.string().max(20)).max(8) }) },
  /**
   * Today's work queue: cards done or declined (with when, and why declined), snoozed (until which day) and assigned (to which role). Written by /api/page/today.
   * `person`: the server's mark per decided card, true when the card is about one person (lib/data/people.js queueMarks); one sent by a browser is never taken (settleQueue).
   */
  queue: { scope: 'room', class: 'work', schema: z.object({ done: flags, refused: flags, snoozed: flags.optional(), person: z.record(id, z.boolean()).optional(), assigned: z.record(id, z.object({ to: z.union([z.enum(['gm', 'kitchen', 'bar', 'owner']), z.string().regex(/^user:[\w-]{1,80}$/)]), at: isoDate, name: z.string().max(80).optional(), from: z.string().max(80).optional(), ack: z.object({ at: isoDate, by: z.string().max(80).optional() }).optional() })).optional(), meta: z.record(id, z.object({ reason: z.enum(['not_relevant', 'handled', 'disagree', 'not_now']).optional(), worth: z.number().min(0).max(1e7).optional() })).optional() }).refine((q) => Object.keys(q.done).length + Object.keys(q.refused).length + Object.keys(q.snoozed ?? {}).length + Object.keys(q.assigned ?? {}).length <= 300, 'too many cards') },
  /** Tonight's one labour suggestion on the Service screen. */
  service: { scope: 'room', class: 'work', schema: z.enum(['ask', 'yes', 'no']) },
  /** Approvals written back, by approval id. */
  approvals: { scope: 'room', class: 'staffing-approval', schema: z.record(id, z.object({ at: isoDate })) },
  /** The last weekly meeting: what was logged and when it finished. */
  meeting: { scope: 'room', class: 'work', schema: z.object({ log: z.array(z.string().max(200)).max(20), at: isoDate }).nullable() },
  /** Findings dismissed ("Not for us"), with the date they may come back. */
  findings: { scope: 'room', class: 'work', schema: z.record(id, isoDate) },
  /** Fences and alert settings, versioned. */
  fences: {
    scope: 'room', class: 'policy', writers: POLICY_WRITERS,
    schema: z.object({
      version: z.number().int().min(1).max(10_000),
      f: z.object({
        minDinner: z.number().min(0).max(50), minAny: z.number().min(0).max(50), cutBy: z.string().max(20),
        lockHours: z.number().min(0).max(168), maxPrice: z.number().min(0).max(100), maxDelivery: z.number().min(0).max(100).optional(), priceGap: z.number().min(0).max(52), maxPar: z.number().min(0).max(100),
      }),
      al: z.object({ push: z.boolean(), sms: z.boolean(), email: z.boolean(), onePerService: z.boolean(), quiet: z.boolean() }),
    }),
  },
  /**
   * Check the numbers (Getting started, lib/data/tieout.js): the figures the owner read off their POS report for one
   * week, and the verdict when they checked. Typed figures only; Coversight's own are worked out again on every read.
   */
  'start.check': { scope: 'room', class: 'work', schema: z.object({
    week: day,
    entered: z.object({ net: z.number().min(0).max(1e8).nullable().optional(), covers: z.number().int().min(0).max(1e6).nullable().optional(), labour: z.number().min(0).max(1e8).nullable().optional() }),
    state: z.enum(['match', 'close', 'off']),
    at: isoDate,
  }) },
  /** The person's own help reports (server/support.ts): what they sent, when, from which page, and whether it was emailed. Written only by POST /api/support. */
  'support.reports': { scope: 'person', class: 'preference', writers: [] as readonly string[], schema: z.array(z.object({
    ref: z.string().regex(/^CV-[A-Z0-9]{6}$/), at: isoDate, page: z.string().regex(/^[\w-]{1,40}$/), room: z.string().max(60).nullable(),
    urgent: z.boolean(), text: z.string().min(1).max(2000), sent: z.enum(['mailed', 'kept']),
  })).max(20) },
  /** The plan: manager hours available this week. */
  plan: { scope: 'room', class: 'work', schema: z.object({ hours: z.number().min(0.5).max(5) }) },
  /** The accountant's period package. */
  billing: { scope: 'group', class: 'finance', schema: z.object({
    status: z.enum(['open', 'approved', 'disputed']), note: z.string().max(2000).optional(), at: isoDate.optional(), period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
    /** Set by the server when a decision is saved (stampApproval): the month's totals and package as approved, who decided, and which approval of the month it is. Anything the browser sends here is dropped. */
    totalCents: z.number().int().optional(), reconciledCents: z.number().int().optional(),
    by: z.object({ userId: z.string().max(80), name: z.string().max(80) }).optional(), version: z.number().int().min(1).max(10_000).optional(),
    lines: z.array(z.object({ label: z.string().max(300), cents: z.number().int() })).max(200).optional(),
    accruals: z.array(z.object({ windowId: z.string().max(80), title: z.string().max(300), roomId: z.string().max(80), days: z.number().int(), opCents: z.number().int(), booksCents: z.number().int().nullable(), cents: z.number().int() })).max(200).optional(),
  }) },
  /** What the group's books show for each verified saving, by month then test id, in cents: a saving is billed at the lesser of its lower bound and this (B6.2). */
  'billing.books': { scope: 'group', class: 'finance', schema: z.record(z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), z.record(z.string().min(1).max(80), z.number().int().min(0).max(1e9))).refine((m) => Object.keys(m).length <= 36, 'too many months') },
  /** Invoices sent and paid by hand while online payment is off: when each month was marked sent, then paid. Marks only; never changes an invoice. */
  'billing.paid': { scope: 'group', class: 'finance', schema: z.record(z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), z.object({ sentAt: isoDate.optional(), paidAt: isoDate.optional() })).refine((m) => Object.keys(m).length <= 36, 'too many months') },
  /** How the group closes its books: calendar months or a 52-week retail calendar. Only groups weeks into periods; never changes a figure. */
  'accountant.calendar': { scope: 'group', class: 'finance', schema: z.object({ calendar: z.enum(['month', '445', '454', '544']) }) },
  /** Where each lever's savings land in the group's chart of accounts, confirmed by a named person. */
  glmap: { scope: 'group', class: 'finance', schema: z.record(z.string().min(1).max(40), z.object({ account: z.string().trim().min(1).max(80), by: z.string().max(80), at: isoDate })) },
  /** What the room has told Sous about things it noticed: handled (checked again after two weeks) or set aside (until the numbers change). */
  sous: { scope: 'room', class: 'work', anyMember: true, schema: z.record(z.string().min(1).max(80).regex(/^[\w:.-]+$/), z.object({ at: isoDate, how: z.enum(['handled', 'dismissed']), sig: z.string().max(40), title: z.string().max(200).optional() })).refine((r) => Object.keys(r).length <= 100, 'too many') },
  /** The room's notebook: what people told Sous to remember. Read as records in every answer. A note that names someone the room names is held back from a role without 'staff.names', and kept when such a role saves the list (settleNotes). */
  'sous.notes': { scope: 'room', class: 'room-data', anyMember: true, schema: z.array(z.object({ id: z.string().min(1).max(40).regex(/^[\w-]+$/), text: z.string().trim().min(3).max(240), at: isoDate, by: z.string().max(80).optional() })).max(50) },
  /** Suggestions this room acted on, by area, so Sous learns what gets used here. */
  'sous.learn': { scope: 'room', class: 'work', anyMember: true, schema: z.array(z.object({ topic: z.string().min(1).max(40).regex(/^[\w-]+$/), id: z.string().max(120), at: isoDate })).max(100) },
  /** What this person asks Sous about, by area, so their usual questions are offered first. */
  'sous.me': { scope: 'person', class: 'preference', schema: z.object({ asked: z.record(z.string().min(1).max(40).regex(/^[\w-]+$/), z.number().int().min(0).max(999)).refine((r) => Object.keys(r).length <= 40, 'too many') }) },
  /**
   * This person's conversation with Sous in each room (lib/ai/converse.js, docs/CONVERSATIONS.md): the thread
   * (bounded like readThread, THREAD_MAX), the supplier quotes they added in it (kept here only, never in the
   * invoices) and the AI's cached re-wording of the last turn (`reword`, kept here rather than in the group's
   * snapshots, which other members can read). Private to the person. Only the server's conversation path writes
   * it (POST /api/sous/converse), so a thread's words, which feed the figure check, are never taken from a
   * browser: `writers: []` refuses it on /api/actions. One row per person, updated in place (server/ai/sous.ts
   * saveTalk); maxBytes is the real worst case (a full thread, two full quotes and a re-wording per room).
   */
  'sous.thread': {
    scope: 'person', class: 'preference', writers: [] as readonly string[], maxBytes: TALK_ROOMS * (THREAD_MAX + 2 * QUOTE_KEEP * (QUOTE_LIMITS.item + QUOTE_LIMITS.unit + QUOTE_LIMITS.vendor + 60) + 4_000 + 12 * 124),
    schema: z.record(z.string().min(1).max(60).regex(/^[\w-]+$/), z.object({
      thread: z.object({ v: z.literal(1), area: z.string().min(1).max(40) }).passthrough().refine((t) => JSON.stringify(t).length <= THREAD_MAX, 'thread too long').nullable(),
      quotes: z.array(z.object({
        vendor: z.string().max(QUOTE_LIMITS.vendor), at: isoDate,
        rows: z.array(z.object({ item: z.string().min(1).max(QUOTE_LIMITS.item), unit: z.string().max(QUOTE_LIMITS.unit), price: z.number().positive().max(QUOTE_LIMITS.price), vendor: z.string().max(QUOTE_LIMITS.vendor) })).min(1).max(QUOTE_KEEP),
      })).max(2).optional(),
      reword: z.object({ hash: z.string().max(80), reply: z.object({ say: z.string().max(600), detail: z.string().max(2400), ask: z.string().max(400), /** The ids of the records the re-wording cited (server/ai/sous.ts rewordTurn). */ used: z.array(z.string().max(120)).max(12).optional() }) }).optional(),
      /** What the person's role was given of the room's people when this thread was written (lib/data/people.js givenOf): a role given less since does not read it back (talkHeld). */
      given: z.enum(['people', 'schedule', 'none']).optional(),
      at: isoDate,
    })).refine((r) => Object.keys(r).length <= TALK_ROOMS, 'too many rooms'),
  },
  /** What each page's agent last told this person, by "room:page", so it only speaks up when something is new. */
  'sous.seen': { scope: 'person', class: 'preference', schema: z.record(z.string().min(1).max(110), z.string().max(40)).refine((r) => Object.keys(r).length <= 300, 'too many') },
  /** Every call a lever consultant made in this room (the moves it put forward), once each, with what it estimated then. lib/ai/casebook.js recordCalls. */
  'sous.calls': { scope: 'room', class: 'proof', schema: z.array(z.object({ id: z.string().min(1).max(120), topic: z.string().min(1).max(40).regex(/^[\w-]+$/), title: z.string().max(200), value: z.string().max(40).optional(), claim: z.string().max(10).optional(), /** The approval the call opens, when it opens one, so "done or not" can find its task (lib/ai/evidence.js). */ approvalId: z.string().max(120).optional(), at: isoDate,
    /** Is the call about one person? The server's mark, set where a call is logged (lib/data/people.js markCalls); one sent by a browser is never taken (settleCalls). */
    person: z.boolean().optional() })).max(100) },
  /**
   * Every tap on a call Sous made in this room: shown, opened, approved, edited, set aside (lib/ai/signals.js addSignal).
   * Newest first. Counts only: no dollars, no names. Read by the ranking and the "Learning from you" record; never pooled.
   * `day` is the room's own day of the tap and `src` marks a call that came from something urgent. addSignal() keeps the
   * log under SIGNALS_BYTES, so it fits the usual size limit; a tap with no summary (shown, opened) leaves no audit row.
   * The room's work ('room.write'): the log is saved whole and orders the room's moves for everyone, so a role that
   * writes nothing else in a room (the accountant) does not write it, from a screen or by talking (server/ai/sous.ts).
   */
  'brain.signals': {
    scope: 'room', class: 'work',
    schema: z.array(z.object({ id: z.string().min(1).max(120), topic: z.string().min(1).max(40).regex(/^[\w-]+$/), kind: z.string().min(1).max(20).regex(/^[a-z_]+$/), act: z.enum(SIGNAL_ACTS as [string, ...string[]]), at: when, day: day.optional(), src: z.enum(URGENT_SOURCES as [string, ...string[]]).optional(), why: z.enum(ASIDE_WHY as [string, ...string[]]).optional() })).max(SIGNALS_MAX),
  },
  /**
   * A person's changes to a call before taking it (lib/ai/edits.js): the call's id, area, kind of move and field, the number
   * before and after, and a one-tap reason (no typed text: a note is not kept). One entry per call and field a day, newest first. The room's own: it teaches
   * where a call starts from (never a price) and is never pooled or written into a shared record. The room's work.
   */
  'brain.edits': {
    scope: 'room', class: 'work',
    schema: z.array(z.object({
      id: z.string().min(1).max(EDIT_LIMITS.id), topic: z.string().min(1).max(EDIT_LIMITS.topic).regex(/^[\w-]+$/), kind: z.enum(MOVE_KINDS as [string, ...string[]]),
      field: z.enum(EDIT_FIELDS as [string, ...string[]]), from: z.number().finite().nonnegative().max(100000), to: z.number().finite().nonnegative().max(100000),
      reason: z.enum(EDIT_REASONS as [string, ...string[]]), day: day.optional(), at: when,
    })).max(EDITS_MAX),
  },
  /**
   * Second choices offered beside the lead (lib/ai/explore.js) and what the person did: the lead's and the second
   * choice's ids, the room's day and the act. Ids and dates only: no title and no dollars. The offer is logged once a day
   * when the lead is first shown (so an unanswered offer is counted); the answer only with the person's own tap. It changes
   * no order. The room's work. A screen adds its lines (lib/ai/lines.js LINE_KEYS, addLinesTo): never a whole list, so
   * an offer two screens log at once lands once and neither is refused as stale.
   */
  'brain.explore': {
    scope: 'room', class: 'work',
    schema: z.array(z.object({ id: z.string().min(1).max(120), alt: z.string().min(1).max(120), day, act: z.enum(EXPLORE_ACTS as [string, ...string[]]), at: when })).max(EXPLORE_MAX),
  },
  /** The kind of place this room is (lib/ai/record.js FORMATS), set by a person. Changes which levers lead and what the room is compared with; never a figure. */
  'brain.format': { scope: 'room', class: 'policy', writers: POLICY_WRITERS, schema: z.object({ format: z.enum(Object.keys(FORMATS) as [string, ...string[]]), at: when }) },
  /**
   * The share of a month's verified savings the owner suggests as the GM's bonus (lib/data/gm-bonus.js). A suggestion:
   * Coversight never pays it. Only who may set it writes it ('bonus.set'). It is pay about one person, the GM, so it is
   * read back only by a role that reads the books and is given people's pay (BONUS_READERS: owner and admin), never the
   * accountant (founder, 2026-12-03); the share alone would give the dollars, next to the verified record.
   */
  'brain.bonus': { scope: 'group', class: 'pricing', writers: rolesWith('bonus.set') as readonly string[], readers: BONUS_READERS as readonly string[], schema: z.object({ pct: z.number().min(0).max(GM_BONUS.maxPct), at: when }) },
  /**
   * Alternating-day tests a person planned for this room (lib/data/switchback.js): the lever, the first day, how many
   * weeks, which weekdays the room is open (0 = Sunday) and the seed the on and off days are picked from, so the plan
   * is fixed ahead of time. Shown on Proof; once finished, the proof pass books it like a test (server/proof.ts bookSwitchbacks). guardSwitchback() holds the rule that makes the
   * result mean something: a new plan starts after the last day in the data and no earlier than today, the server stamps
   * when it was saved, and a saved plan is never changed or removed afterwards. It can only be stopped.
   */
  'brain.switchback': {
    scope: 'room', class: 'policy', writers: POLICY_WRITERS,
    schema: z.array(z.object({
      id: z.string().min(1).max(40).regex(/^[\w-]+$/), lever: z.enum(Object.keys(LEVER_METRIC) as [string, ...string[]]), title: z.string().trim().max(200).optional(),
      start: day, weeks: z.number().int().min(MIN_WEEKS).max(MAX_WEEKS), openDays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
      seed: z.string().min(1).max(80), at: when, stoppedAt: when.optional(), stoppedDay: day.optional(),
      // Stamped by the server when a plan is saved (guardSwitchback), never taken from a browser: the pace server-hours are read at and the price of one unit.
      pace: z.number().positive().max(1000).optional(), unitCents: z.number().int().positive().max(1_000_000).optional(),
      // A labor test's guest check: the room's average check, in cents, from the four weeks before its first day.
      guestCents: z.number().int().positive().max(1_000_000).optional(),
    })).max(6),
  },
  /** Ideas to test later that can't be valued yet (no data source for them). */
  ideas: { scope: 'room', class: 'room-data', schema: z.array(z.object({ id: id, title: z.string().trim().min(1).max(200), why: z.string().max(400).optional(), at: isoDate })).max(50) },
  /** Autonomy level per lever (0 observes … 4 holds the line), set on System and Consultants. Never above what the lever's consultant has earned (earnedAutonomy). */
  autonomy: { scope: 'room', class: 'policy', writers: POLICY_WRITERS, schema: z.record(z.string().min(1).max(40), z.number().int().min(0).max(4)) },
  /** Pricing on the invoice: per room per month, and the fee on reconciled savings. */
  /** The owner's yes to sharing this group's decision records, with nothing that names it, so restaurants like it learn what works (server/network.ts). Off until set. */
  'network.share': { scope: 'group', class: 'policy', writers: rolesWith('group.own') as readonly string[], schema: z.object({ on: z.boolean(), at: isoDate }) },
  /**
   * Public industry figures typed in by hand (lib/data/industry/manual.js): a price index month, the minimum wage,
   * a local event. The manual path for every industry feed. Kept per group, never pooled. Each entry must pass
   * validateEntry() (known series, the right period form, a value of the right kind, a label on local events only).
   * Written by who runs the group (owner, admin): it is one list for every room, and no screen offers a form yet.
   */
  'industry.entries': {
    // A group key: saveAction lets only who runs the group ('group.manage') write any group setting, so the list says that.
    scope: 'group', class: 'policy', writers: rolesWith('group.manage') as readonly string[],
    schema: z.array(z.object({
      id: z.string().regex(/^[\w-]{1,40}$/), series: z.string().max(80), period: z.string().max(10), value: z.number().nullable(),
      label: z.string().max(60).optional(), asOf: day, at: isoDate,
    }).strict().refine((e) => validateEntry(e).ok, 'Not a valid industry entry.')).max(MANUAL_MAX),
  },
  pricing: { scope: 'group', class: 'pricing', writers: rolesWith('group.own') as readonly string[], schema: z.object({ perRoomMonthlyCents: z.number().int().min(0).max(1_000_000), feePct: z.number().min(0).max(50) }) },
  /** Service: tonight's answer to the one staffing call, per night (the room's local date). */
  'service.night': { scope: 'room', class: 'staffing-approval', schema: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), answer: z.enum(['ask', 'yes', 'no', 'later']), at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(), approvalId: z.string().max(120).optional(), meal: z.enum(['lunch', 'dinner']).optional(), until: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(), to: z.enum(['gm', 'floor']).optional(),
    /** The last decisions, newest first, so the page can show what was decided and what came of it. */
    past: z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), meal: z.enum(['lunch', 'dinner']).optional(), answer: z.enum(['yes', 'no', 'later', 'ask']), at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(), approvalId: z.string().max(120).optional(), to: z.enum(['gm', 'floor']).optional(), when: z.string().max(40) })).max(30).optional() }) },
  /**
   * Covercast's hand-entered signals for a room: events (with the lift the
   * manager expects, if any), closures, rain, reservations on the books, past
   * days typed in where no feed has them, and where the room is (for the
   * weather feed). Feeds add to these; a hand entry is never overwritten.
   */
  'forecast.signals': { scope: 'room', class: 'room-data', schema: forecastSignals },
  /** Credits for short deliveries (lib/data/receiving.js creditBook): per invoice, asked, received (with what the supplier actually credited, in cents) or not owed; a repeated invoice number marked checked is 'dropped'. */
  'receiving.credits': { scope: 'room', class: 'work', schema: z.record(id, z.object({ state: z.enum(['asked', 'received', 'dropped']), at: isoDate, cents: z.number().int().min(0).max(10_000_000).optional() })).refine((m) => Object.keys(m).length <= 1000, 'too many invoices') },
  /** Food & drink used: low items marked ordered by a person (lib/data/stock-now.js), so the order draft stops asking until the next delivery. Coversight never orders. */
  'stock.order': { scope: 'room', class: 'work', schema: z.record(id, z.object({ state: z.enum(['ordered']), at: isoDate })).refine((m) => Object.keys(m).length <= 200, 'too many items') },
  /** Kitchen speed: dishes ticked off on today's prep list (lib/data/page/prep.js), for one day at a time. */
  'prep.done': { scope: 'room', class: 'work', schema: z.object({ date: day.nullable(), done: z.record(z.string().min(1).max(80), z.object({ at: isoDate })).refine((m) => Object.keys(m).length <= 120, 'too many dishes') }) },
  /** Labor: next week's built schedule (lib/data/page/roster.js). Only a person's changes (another name, or an open shift) and the approval are kept; the shifts are rebuilt from the forecast. */
  'labour.roster': { scope: 'room', class: 'staffing-approval', roles: rolesWith('staff.names') as readonly string[], schema: z.object({ week: day.nullable(), edits: z.record(z.string().regex(/^\d{4}-\d{2}-\d{2}:[a-z-]+:\d{1,3}$/), z.object({ name: z.string().trim().min(1).max(60).nullable().optional(), start: z.number().int().min(300).max(1620).multipleOf(15).optional(), end: z.number().int().min(300).max(1620).multipleOf(15).optional(), note: z.string().max(80).optional(), removed: z.literal(true).optional(), role: z.string().trim().min(1).max(30).optional() })).refine((m) => Object.keys(m).length <= 300, 'too many shifts'), approvedAt: isoDate.nullable().optional() }) },
  /** Covercast live: services logged with the host's counts (arrivals, walk-ins, bookings as they stood). */
  'forecast.live': { scope: 'room', class: 'room-data', schema: forecastLive },
  /** Covercast decisions: what a short server-hour costs, and the pilot ledger. */
  'forecast.decisions': { scope: 'room', class: 'proof', schema: forecastDecisions },
  /**
   * Pre-shift staffing: the manager's own changes to the guests expected in
   * an hour of one service (a large party, an event, a closure), each with its
   * reason, who and when. The forecast they change is kept as it was; the
   * staffing call is worked out again on the changed hours (lib/data/page/staffing.js).
   */
  'staffing.adjust': { scope: 'room', class: 'room-data', schema: z.object({ list: z.array(z.object({
    id: z.string().min(1).max(40).regex(/^[\w-]+$/), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), meal: z.enum(['lunch', 'dinner']),
    hour: z.number().int().min(0).max(23), guests: z.number().int().min(-500).max(500).refine((n) => n !== 0, 'a change of 0 guests'),
    reason: z.enum(['party', 'event', 'weather', 'closure', 'other']), note: z.string().trim().max(80).optional(), at: isoDate, by: z.string().max(80).optional(),
  })).max(60) }) },
  /** Pre-shift staffing: the last call each service showed that needed a decision, so one that's covered later is kept as history, not lost. */
  'staffing.seen': { scope: 'room', class: 'work', schema: z.record(z.string().regex(/^staff:\d{4}-\d{2}-\d{2}:(lunch|dinner)$/), z.object({
    title: z.string().max(200), kind: z.enum(['add', 'start', 'end']).optional(), version: z.string().max(20), at: isoDate, approvalId: z.string().max(120).optional(),
  })).refine((r) => Object.keys(r).length <= 30, 'too many') },
  /** Weekly meeting: the room's slot (day of week, 0 = Sunday, local time, length) and who usually attends. */
  'meeting.schedule': { scope: 'room', class: 'room-data', schema: meetingSchemas.schedule },
  /** Labor: days entered by hand (cost and hours), for when no schedule or payroll feed is connected or one is down. One entry per date. */
  'labour.entries': { scope: 'room', class: 'room-data', schema: z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), cost: z.number().min(0).max(200_000).optional(), hours: z.number().min(0).max(5000).optional(), sched: z.number().min(0).max(5000).optional() })).max(120) },
  /** Labor: which view one person opens the page in (GM, owner or operations). Never changes a figure. */
  'labour.view': { scope: 'person', class: 'preference', schema: z.enum(['gm', 'owner', 'ops']) },
  /** Labor: what the operator said about each suggested move (planned or not for us). Advice only: never changes a schedule. */
  'labour.moves': { scope: 'room', class: 'work', schema: z.record(id, z.object({ s: z.enum(['planned', 'skipped']), at: isoDate, t: z.string().max(160).optional() })) },
  /** Labor: cooks on the line by hour for each weekday, entered by hand when no schedule feed carries kitchen roles. Read-only analysis: never changes a schedule. */
  'labour.crew': { scope: 'room', class: 'room-data', schema: z.record(z.string().regex(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/), z.record(z.string().regex(/^([01]?\d|2[0-3])$/), z.number().min(0).max(40))) },
  /** Trends: why a week or a run of weeks was unusual, per "<week start>:<metric>". */
  'trends.notes': { scope: 'room', class: 'room-data', schema: z.record(z.string().regex(TRENDS_NOTE_KEY), z.object({ cause: z.enum(TRENDS_CAUSES.map((c: { value: string }) => c.value) as [string, ...string[]]), text: z.string().trim().max(280), at: isoDate })).refine((r) => Object.keys(r).length <= 300, 'too many notes') },
  /** Service: tonight's count entered by hand when no live feed is on (covers so far, servers on), per night. */
  'service.manual': { scope: 'room', class: 'room-data', schema: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), entries: z.array(z.object({ meal: z.enum(['lunch', 'dinner']), at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), covers: z.number().int().min(0).max(5000), servers: z.number().int().min(0).max(200).nullable(), saved: z.string().max(40) })).max(24) }) },
  /** This week: weeks marked reviewed, keyed by the data week's first day, with an optional note. Who reviewed comes from the row's user. */
  'week.review': { scope: 'room', class: 'work', schema: z.record(z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.object({ at: isoDate, note: z.string().trim().max(1000).optional() })).refine((r) => Object.keys(r).length <= 26, 'keeps at most 26 weeks') },
  /** Kitchen: Line Trials, one change on the line at a time, measured on matched nights. Recording one never changes a kitchen screen. */
  'kitchen.trials': { scope: 'room', class: 'proof', schema: kitchenSchemas.trials },
  /** Tables: the floor (each table and its seats), entered by hand because Toast doesn't carry seat counts. Changes only what Tables reads. */
  'throughput.floor': { scope: 'room', class: 'room-data', schema: throughputSchemas.floor },
  /** Tables: parties who waited or left, counted by hand per night and hour when no waitlist feed is connected. Labelled hand-entered. */
  'throughput.waits': { scope: 'room', class: 'room-data', schema: throughputSchemas.waits },
  /**
   * Staff: a manager's own notes on a person (a note, praise, training done, a
   * talk held, or "I disagree with this read"), newest first, keyed by the
   * person's id on the Staff page. Hand-entered and labelled so; never a
   * statistic. Owners, admins and GMs only: other roles neither read nor write it.
   */
  'staff.notes': { scope: 'room', class: 'room-data', roles: rolesWith('staff.names') as readonly string[], schema: z.record(z.string().regex(/^[\w-]{1,60}$/), z.array(z.object({ at: isoDate, kind: z.enum(['note', 'praise', 'training', 'talk', 'disagree']), text: z.string().trim().max(400), by: z.string().max(80).optional() })).max(40)).refine((r) => Object.keys(r).length <= 200, 'too many people') },
  /** All rooms: attention items acknowledged or snoozed in this room, by item id (`<roomId>:<kind>:<key>`). */
  'portfolio.handled': { scope: 'room', class: 'work', schema: z.record(z.string().regex(/^[^:\s]{1,60}:[a-z]+:\S{1,100}$/).max(120), z.object({ s: z.enum(['ack', 'snooze']), at: isoDate, until: isoDate.optional() })).refine((v) => Object.keys(v).length <= 50, 'at most 50 handled items') },
  /** Daily detail: this room's day parts, whole hours on the service clock (4 = 4 am … 28 = 4 am next day), no overlaps. */
  'daily.dayparts': { scope: 'room', class: 'room-data', schema: z.array(z.object({ name: z.string().trim().min(1).max(30), from: z.number().int().min(4).max(27), to: z.number().int().min(5).max(28) })).min(1).max(8).refine((a) => a.every((p) => p.to > p.from) && [...a].sort((x, y) => x.from - y.from).every((p, i, s) => !i || s[i - 1]!.to <= p.from), 'day parts must run forward and not overlap') },
  /** Menu prices: the Balanced menu's limit, the least share of a dish's orders a price move may keep. */
  /** Pricing decisions set what guests pay: like a room's price limit (fences), only its policy writers save them, never a floor manager (founder decision, 2026-12-08). */
  'menu.lab': { scope: 'room', class: 'pricing', writers: POLICY_WRITERS, schema: z.object({ keepOrders: z.number().min(0.5).max(1) }) },
  /** Menu prices: each approved price change's rollout steps, ticked with the time (toast, apps, print, staff, check). */
  /** Menu prices: specials and deals (draft, live, ended) with the weekly redemption counts entered by hand. */
  'menu.deals': { scope: 'room', class: 'pricing', writers: POLICY_WRITERS, schema: z.array(z.object({
    id: id, kind: z.enum(['bundle', 'threshold', 'comeback']), status: z.enum(['draft', 'live', 'ended']),
    dish: z.string().max(80).optional(), buy: z.number().int().min(1).max(12).optional(), free: z.string().max(80).optional(),
    threshold: z.number().min(1).max(2000).optional(), checks: z.number().min(0).max(100_000).optional(), takeUp: z.number().min(0).max(1).optional(),
    cards: z.number().min(0).max(100_000).optional(), days: z.number().int().min(1).max(365).optional(), at: isoDate, liveAt: isoDate.optional(),
    counts: z.array(z.object({ week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), redeemed: z.number().int().min(0).max(100_000), given: z.number().int().min(0).max(100_000).optional() })).max(104).optional(),
  })).max(40) },
  'menu.rollout': { scope: 'room', class: 'work', schema: z.record(z.string().regex(/^price:[\w-]+:[\d.]+$/).max(120), z.partialRecord(z.enum(['toast', 'apps', 'print', 'staff', 'check']), isoDate)).refine((r) => Object.keys(r).length <= 300, 'too many changes') },
} as const;

/**
 * What kind of thing each key is. Every key must have one (tests/action-classes.test.ts
 * fails for a key without), and the class names the permission a role needs to
 * write it, on top of the key's scope and the rooms the person is given.
 */
export const ACTION_CLASSES = ['preference', 'room-data', 'work', 'policy', 'staffing-approval', 'proof', 'pricing', 'finance'] as const;
export type ActionClass = (typeof ACTION_CLASSES)[number];
const ROOM_SAYS = ROOM_WRITE_REFUSAL;
/**
 * The permission (lib/auth/roles.js) each class needs. `null` = any member,
 * for their own row only. A key marked `anyMember` (what a person tells Sous,
 * which opens on every page) skips the class rule and nothing else.
 */
export const CLASS_RULES: Record<ActionClass, { permission: string | null; says: string }> = {
  preference: { permission: null, says: '' },
  'room-data': { permission: 'room.write', says: ROOM_SAYS },
  work: { permission: 'room.write', says: ROOM_SAYS },
  policy: { permission: 'policy.write', says: 'Only an owner, admin, regional manager or GM can change this.' },
  'staffing-approval': { permission: 'room.write', says: ROOM_SAYS },
  proof: { permission: 'room.write', says: ROOM_SAYS },
  pricing: { permission: 'room.write', says: ROOM_SAYS },
  finance: { permission: 'books.write', says: 'Only an owner, admin or accountant can change this.' },
};
type Spec = { scope: 'room' | 'group' | 'person'; class?: ActionClass; anyMember?: boolean };
/** The permission a role needs to write this key, or null when any member may. An unclassified key is refused. */
export function permissionFor(key: string): string | null {
  const spec = ACTION_KEYS[key as ActionKey] as Spec;
  const rule = spec.class ? CLASS_RULES[spec.class] : undefined;
  if (!rule) throw new InputError(`action '${key}' has no class`);
  return spec.anyMember ? null : rule.permission;
}

/** The group-level keys that are the books: an accountant may write these and no other group setting. */
const BOOKS_KEYS: readonly string[] = Object.entries(ACTION_KEYS).filter(([, spec]) => (spec as Spec).class === 'finance').map(([k]) => k);
/** Group keys that hold the books (package status and totals, prices, GL accounts): read only by roles that may see the books. */
const BOOKS_READ_KEYS: readonly string[] = [...BOOKS_KEYS, 'pricing'];

/** Keys anyone in scope may read but only some roles may change (policy, pricing). */
const writersFor = (key: string): readonly string[] | null => {
  const spec = ACTION_KEYS[key as ActionKey] as { writers?: readonly string[] } | undefined;
  return spec?.writers ?? null;
};
const WRITER_SAYS: Record<string, string> = { 'sous.thread': 'A conversation is saved by Sous as you talk.', 'support.reports': 'A help report is kept when you send it.', 'network.share': 'Only an owner can choose whether to share.', 'industry.entries': 'Only an owner or admin can enter industry figures.', fences: 'Only an owner, admin, regional manager or GM can change limits and alerts.', autonomy: 'Only an owner, admin, regional manager or GM can change what an agent may do.', pricing: 'Only an owner can change pricing.', 'brain.format': 'Only an owner, admin, regional manager or GM can say what kind of place this is.', 'brain.bonus': 'Only an owner can set the suggested bonus.', 'brain.switchback': 'Only an owner, admin, regional manager or GM can plan a test.', 'menu.lab': 'Only an owner, admin, regional manager or GM can change the Balanced menu.', 'menu.deals': 'Only an owner, admin, regional manager or GM can change deals.' };

/** Keys anyone allowed may write but only some roles are sent back (the suggested bonus: a pay setting, for those who read the books). */
const readersFor = (key: string): readonly string[] | null => {
  const spec = ACTION_KEYS[key as ActionKey] as { readers?: readonly string[] } | undefined;
  return spec?.readers ?? null;
};

/** Keys only some roles may read or write (people notes). */
const rolesFor = (key: string): readonly string[] | null => {
  const spec = ACTION_KEYS[key as ActionKey] as { roles?: readonly string[] } | undefined;
  return spec?.roles ?? null;
};

export type ActionKey = keyof typeof ACTION_KEYS;
const MAX_BYTES = 20_000;
/** The notebook's limit, as its schema has it. */
const NOTES_MAX = 50;
export const GROUP = '';
/** The client's bucket for the viewer's own person-scoped keys. */
export const ME = '@me';

/** Is this key's value sent to this role at all? The one rule, for a read and for what a refused save may say. Jobs and agents pass no role and read everything. */
const sentTo = (role: string | null, key: string): boolean => {
  if (!role) return true;
  const only = rolesFor(key) ?? readersFor(key);
  if (only && !only.includes(role)) return false;
  // The books stay with the roles that may see them.
  return !(BOOKS_READ_KEYS.includes(key) && !BOOKS_READERS.includes(role));
};

/** Current values: { [roomId | '']: { [key]: value } }, limited to the viewer's rooms. */
export async function loadActions(db: Db, orgId: string, roomScope: string[] | null = null, userId: string | null = null, role: string | null = null) {
  return (await loadSaved(db, orgId, roomScope, userId, role)).actions;
}

/**
 * The current values, and beside each the version it was read at: the id of the key's newest row, from the same
 * read (`versions`, shaped like `actions`). A browser sends that id back with a whole value it saves, and a save
 * from a version that is no longer the newest is refused (saveAction, founder 2026-12-04). A key the role is not
 * sent has no version either.
 */
export async function loadSaved(db: Db, orgId: string, roomScope: string[] | null = null, userId: string | null = null, role: string | null = null, only: { roomId: string; key: string }[] | null = null) {
  // `only`: just these rooms' keys (what one request wrote, `handing` below); everything else about the read is the same.
  if (only && !only.length) return { actions: {}, versions: {}, at: {} };
  const these = only ? or(...only.map((s) => and(eq(actions.roomId, s.roomId), eq(actions.key, s.key)))) : undefined;
  // Person rows are the viewer's own only; agents and jobs (no userId) never see them.
  const own = userId ? or(notLike(actions.roomId, 'user:%'), eq(actions.roomId, `user:${userId}`)) : notLike(actions.roomId, 'user:%');
  const where = roomScope
    ? and(eq(actions.orgId, orgId), inArray(actions.roomId, [GROUP, ...roomScope, ...(userId ? [`user:${userId}`] : [])]), these)
    : and(eq(actions.orgId, orgId), own, these);
  const rows = await db
    .selectDistinctOn([actions.roomId, actions.key], { id: actions.id, roomId: actions.roomId, key: actions.key, value: actions.value, at: actions.at })
    .from(actions)
    .where(where)
    .orderBy(actions.roomId, actions.key, desc(actions.at), desc(actions.id));
  const out: Record<string, Record<string, unknown>> = {};
  const versions: Record<string, Record<string, string>> = {};
  // When each version was written (the row's own time): a tab that is handed versions out of order keeps the newer one.
  const at: Record<string, Record<string, string>> = {};
  for (const r of rows) {
    if (!(r.key in ACTION_KEYS)) continue;
    if (!sentTo(role, r.key)) continue;
    const bucket = r.roomId.startsWith('user:') ? ME : r.roomId;
    (out[bucket] ??= {})[r.key] = r.value;
    (versions[bucket] ??= {})[r.key] = r.id;
    (at[bucket] ??= {})[r.key] = r.at.toISOString();
  }
  // The consultants' call log holds calls about one person ("Move 4 hours off Ana's week…", with its dollars):
  // a role that may not see people gets the log without them. Each call carries the answer from when it was
  // logged (`person`), so this is a filter: the model is never run to read the log (6.5 s a request on the
  // sample when it was). Only a call with no mark needs the room's names, which is a dataset load and no more.
  if (role && !can(role, 'staff.names')) {
    const logged = Object.entries(out).filter(([roomId, kv]) => roomId !== ME && roomId !== GROUP && Array.isArray(kv['sous.calls']) && (kv['sous.calls'] as unknown[]).length);
    // The room's notebook is people's own words ("Iris never works Sundays"): a note that names someone the room
    // names is held back too. Notes carry no mark, so a room with notes needs its names (the dataset, never a derive).
    const noted = Object.entries(out).filter(([roomId, kv]) => roomId !== ME && roomId !== GROUP && Array.isArray(kv['sous.notes']) && (kv['sous.notes'] as unknown[]).length);
    const names = noted.length || logged.some(([, kv]) => unmarked(kv['sous.calls'] as Call[])) ? await roomPeople(db, orgId) : () => null;
    for (const [roomId, kv] of logged) kv['sous.calls'] = seenValue('sous.calls', kv['sous.calls'], names(roomId));
    for (const [roomId, kv] of noted) kv['sous.notes'] = seenValue('sous.notes', kv['sous.notes'], names(roomId));
    // The person's own conversations: one written when their role was given more of the room's people than it is
    // now is not read back (lib/data/people.js talkHeld). Only one saved before conversations carried `given` needs names.
    // Every other key that carries people (HELD_KEYS): shaped the same way, with the names read once.
    const rest = Object.entries(out).filter(([roomId]) => roomId !== ME && roomId !== GROUP).flatMap(([roomId, kv]) => Object.keys(kv).filter((k) => k in HELD_KEYS).map((k) => ({ roomId, kv, k })));
    if (rest.length) {
      const who = rest.some(({ kv, k }) => wantsNames(k, kv[k], role)) ? await roomPeople(db, orgId) : () => null;
      for (const { roomId, kv, k } of rest) kv[k] = HELD_KEYS[k]!(kv[k], readerFor(role, who(roomId))).seen;
    }
    const talks = out[ME]?.['sous.thread'] as Record<string, TalkEntry> | undefined;
    if (talks && typeof talks === 'object') {
      const who = Object.values(talks).some((e) => e && (e.thread || e.reword) && !e.given) ? await roomPeople(db, orgId) : names;
      out[ME]!['sous.thread'] = Object.fromEntries(Object.entries(talks).map(([roomId, e]) => [roomId, talkSeen(e, role, who(roomId))]));
    }
  }
  return { actions: out, versions, at };
}

export type Handed = { actions: Record<string, Record<string, unknown>>; versions: Record<string, Record<string, string>>; at: Record<string, Record<string, string>> };
/**
 * Run one request's work and hand back, beside its reply, the saved keys it wrote as this person reads them now
 * (`handed`: value, version and the row's time, exactly as /api/state would give them: a key the role is not sent
 * is not there, and a value that holds people is shaped for the role). For every route that writes saved keys as a
 * side effect (a conversation's taps, notes and calls; a meeting's set-aside findings; Today's queue; This Week's
 * plan; an accepted proposal; "Run now"): the tab that asked puts the versions in place (components/engine.js
 * `take`), so its next whole save of one of those keys is not refused as stale because of its own request. What
 * another person or a nightly job wrote reaches no tab this way, and a save from the older version is refused, as
 * the rule says. A reply that is not a plain record is returned as it is.
 */
export async function handing<T>(db: Db, v: Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>, run: () => Promise<T>): Promise<T> {
  const { out, wrote } = await recording(run);
  const mine = wrote.filter((w) => w.orgId === v.orgId);
  if (!mine.length || !out || typeof out !== 'object' || Array.isArray(out)) return out;
  const handed: Handed = await loadSaved(db, v.orgId, v.rooms, v.userId, v.role, mine);
  return Object.keys(handed.versions).length ? { ...out, handed } : out;
}
/** The header a reply carries when it hands versions back, so the browser reads the body for them only then (lib/client/backend.js). */
export const HANDED_HEADER = 'x-cv-handed';
/** `handing`, as the route's JSON reply. */
export async function handingJson<T>(db: Db, v: Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>, run: () => Promise<T>, status: (out: T) => number = () => 200): Promise<Response> {
  const out = await handing(db, v, run);
  const has = !!out && typeof out === 'object' && 'handed' in out;
  return Response.json(out, { status: status(out), ...(has ? { headers: { [HANDED_HEADER]: '1' } } : {}) });
}

type TalkEntry = { thread?: unknown; reword?: unknown; given?: string; [k: string]: unknown };
type Note = { id: string; text: string; at: string; by?: string };
/**
 * A room's call log or notebook as a role that is not given people reads it: without the calls and notes about one
 * person (lib/data/people.js callAbout, noteAbout). The one filter, for a read (loadActions) and for the reply to a
 * save (saveAction), so a save never hands back what a read holds back. Any other key's value is given as it is.
 */
function seenValue(key: string, value: unknown, people: string[] | null): unknown {
  if (!Array.isArray(value)) return value;
  if (key === 'sous.calls') return (value as Call[]).filter((c) => !callAbout(c, people));
  if (key === 'sous.notes') return (value as Note[]).filter((n) => !noteAbout(n, people));
  return value;
}
/** The names a read of this value needs: a notebook always (notes carry no mark), a call log only for a call with no mark. */
const needsNames = (key: string, value: unknown) => Array.isArray(value) && value.length > 0 && (key === 'sous.notes' || (key === 'sous.calls' && unmarked(value as Call[])));
/** Does reading this log need the room's names? Only for a call with no mark that its words decide; a conversation's is held back without them. */
const unmarked = (log: Call[]) => log.some((c) => typeof c?.person !== 'boolean' && !talkCall(c));
/**
 * Who the group names, from the dataset as stored: everyone on any room's team or schedule, including rooms the
 * viewer cannot open (a full read, for the names only). A note or a call written in one room can name someone on
 * another room's team ("Cruz covers Oakland on Fridays"), so the words are read against the whole group whichever
 * room is asked about. No figure is worked out: this never derives a room.
 */
async function roomPeople(db: Db, orgId: string) {
  const full = await loadDataset(db, orgId);
  const everyone = groupPeople(full?.ds) as string[] | null;
  // A room the dataset does not hold answers null: nothing can be told about what was written there, so it is held back.
  return (roomId: string): string[] | null => (full?.ds.rooms[roomId] ? everyone : null);
}

/* ------------------------------------------------------------------ every other saved key, per reader
 * Founder, 2026-12-03: nobody below GM, and no accountant, gets any person's sales, voids, comps or pay; an
 * accountant gets no names. The notebook and the call log are shaped above. These are the other saved keys that
 * carry people: words typed by hand (a week's review note, why a week was unusual, an event's name), titles a
 * screen writes from a one-person move (Labor's "planned" marks), and ids that carry a person (an approval for a
 * private word, a staffing change's id with the name from the schedule). One table (HELD_KEYS) says, per key,
 * what a role without 'staff.names' is given; it is used for a read (loadActions), for the reply to a save, and
 * by the pages that read a key themselves (seenSaved). Words are read against everyone the group names, in any
 * capitals, and held back when the names cannot be read (lib/data/people.js wordsAbout).
 * Each key is saved whole, so the same table says what stays when such a role saves it (`settle`): an entry that
 * was held back from the role, or shown to it without its words, stands as stored, whatever was sent.
 * Names on the schedule stay for a role that runs it ('schedule.names': the floor manager); the accountant gets
 * no staffing change's id that carries one, and none of the staffing calls a browser logged (`staffing.seen`).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Reader = { says: (value: unknown) => boolean; schedule: boolean; shiftNamed: (approvalId: unknown) => boolean };
type Shaped = { seen: unknown; settle: (sent: Any) => Any };
export { EVENT_SAYS };
/** How a line trial whose title names someone is said. */
export const TRIAL_SAYS = 'A line trial';

/** A record keyed by id. `strip` answers the entry itself (kept), another entry (shown instead) or undefined (not shown). */
function heldRecord(value: unknown, strip: (entry: Any, id: string) => unknown): Shaped {
  const held: Record<string, unknown> = {};
  const seen: Record<string, unknown> = {};
  for (const [id, e] of Object.entries((value && typeof value === 'object' ? value : {}) as Record<string, unknown>)) {
    const x = strip(e, id);
    if (x !== e) held[id] = e;
    if (x !== undefined) seen[id] = x;
  }
  return { seen, settle: (sent) => ({ ...(sent ?? {}), ...held }) };
}
/** A list of entries with ids, the same way: a held entry goes back where the person sent it, or at the end, under the list's limit. */
function heldList(value: unknown, strip: (entry: Any) => unknown, max: number): { seen: Any[]; settle: (sent: Any[]) => Any[] } {
  const held = new Map<string, Any>();
  const seen: Any[] = [];
  for (const e of (Array.isArray(value) ? value : []) as Any[]) {
    const x = strip(e);
    if (x !== e) held.set(e.id, e);
    if (x !== undefined) seen.push(x);
  }
  return {
    seen,
    settle: (sent) => {
      const mine = (Array.isArray(sent) ? sent : []) as Any[];
      const rest = [...held.values()].filter((h) => !mine.some((x) => x?.id === h.id));
      // The held entries are counted first, so what was sent can never push one out.
      let room = Math.max(0, max - held.size);
      return [...mine.flatMap((x) => (held.has(x?.id) ? [held.get(x.id)] : room-- > 0 ? [x] : [])), ...rest];
    },
  };
}
const without = (e: Any, field: string) => { const { [field]: _gone, ...rest } = e; void _gone; return rest; };
const STAFF_APPROVAL = /^staff:(?!\d{4}-\d{2}-\d{2}:(lunch|dinner)$)/;

const HELD_KEYS: Record<string, (value: Any, r: Reader) => Shaped> = {
  /** Labor's marks carry the move's title ("Move 4 hours off …’s week"): a mark whose title names someone is not shown. */
  'labour.moves': (v, r) => heldRecord(v, (e) => (e?.t && r.says([e.t]) ? undefined : e)),
  /** An approval for a person (`staff:<person>:…`) is not shown; nor, to a role without schedule names, a staffing change whose id carries one. */
  approvals: (v, r) => heldRecord(v, (e, id) => (STAFF_APPROVAL.test(id) || (!r.schedule && r.shiftNamed(id)) ? undefined : e)),
  /** The staffing calls a browser logged are sentences with the name from the schedule: nothing for a role without schedule names. */
  'staffing.seen': (v, r) => (r.schedule ? { seen: v, settle: (sent) => sent } : heldRecord(v, () => undefined)),
  'service.night': (v, r) => {
    if (r.schedule || !v || typeof v !== 'object') return { seen: v, settle: (sent) => sent };
    const strip = (e: Any) => (e?.approvalId && r.shiftNamed(e.approvalId) ? without(e, 'approvalId') : e);
    const seen = strip(Array.isArray(v.past) ? { ...v, past: v.past.map(strip) } : v);
    // Only a role that runs the schedule answers the night's call, so nothing is merged: what is stored stands.
    return { seen, settle: () => v };
  },
  'week.review': (v, r) => heldRecord(v, (e) => (e?.note && r.says([e.note]) ? without(e, 'note') : e)),
  'trends.notes': (v, r) => heldRecord(v, (e) => (e?.text && r.says([e.text]) ? { ...e, text: '' } : e)),
  sous: (v, r) => heldRecord(v, (e) => (e?.title && r.says([e.title]) ? without(e, 'title') : e)),
  'staffing.adjust': (v, r) => {
    const l = heldList(v?.list, (e) => (e?.note && r.says([e.note]) ? without(e, 'note') : e), 60);
    return { seen: v && typeof v === 'object' ? { ...v, list: l.seen } : v, settle: (sent) => ({ ...sent, list: l.settle(sent?.list) }) };
  },
  'brain.switchback': (v, r) => heldList(v, (e) => (e?.title && r.says([e.title]) ? without(e, 'title') : e), 6),
  /**
   * Today's decisions: an entry under a card about one person (by the server's mark, or with no mark yet) is not shown, nor any mark.
   * A save keeps every such entry as stored (queueKeep). No words are read, so no names are loaded and no model is run.
   */
  queue: (v) => ({ seen: queueSeen(v), settle: (sent) => queueKeep(v, sent) }),
  'kitchen.trials': (v, r) => heldList(v, (e) => (r.says([e?.title, e?.station]) ? { ...e, title: r.says([e.title]) ? TRIAL_SAYS : e.title, station: e.station && r.says([e.station]) ? null : e.station } : e), 30),
  ideas: (v, r) => heldList(v, (e) => (r.says([e?.title, e?.why]) ? undefined : e), 50),
  /**
   * The weekly meeting's usual attendees are typed names ("GM", "Cruz C."): one the group names is not shown. A save by
   * such a role keeps them, first, under the list's limit, whatever list was sent (and when none was).
   */
  'meeting.schedule': (v, r) => {
    const all = (Array.isArray(v?.attendees) ? v.attendees : []) as string[];
    const held = all.filter((a) => r.says([a]));
    if (!held.length) return { seen: v, settle: (sent) => sent };
    return {
      seen: { ...v, attendees: all.filter((a) => !held.includes(a)) },
      settle: (sent) => (sent && typeof sent === 'object' ? { ...sent, attendees: [...held, ...((Array.isArray(sent.attendees) ? sent.attendees : []) as string[]).filter((a) => !held.includes(a))].slice(0, MEETING_LIMITS.attendees) } : sent),
    };
  },
  /** The meeting record kept as a plain log, before meetings were sessions. A clear (null) by such a role is refused while a line is held: saveAction, keepLegacy. */
  meeting: (v, r) => {
    if (!v || !Array.isArray(v.log)) return { seen: v, settle: (sent) => sent };
    const held = (v.log as string[]).filter((line) => r.says([line]));
    return { seen: { ...v, log: (v.log as string[]).filter((line) => !held.includes(line)) }, settle: (sent) => (sent && Array.isArray(sent.log) ? { ...sent, log: [...held, ...(sent.log as string[]).filter((line) => !held.includes(line)).slice(0, Math.max(0, 20 - held.length))] } : sent) };
  },
  /** An event keeps its day and its lift (the forecast is worked out on the stored signals, the same for everyone); a name that names someone reads "An event". */
  'forecast.signals': (v, r) => {
    const events = (Array.isArray(v?.events) ? v.events : []) as Any[];
    const held = events.filter((e) => r.says([e?.name]));
    if (!held.length) return { seen: v, settle: (sent) => sent };
    return {
      seen: { ...v, events: events.map((e) => (held.includes(e) ? { ...e, name: EVENT_SAYS } : e)) },
      settle: (sent) => {
        const mine = [...((Array.isArray(sent?.events) ? sent.events : []) as Any[])];
        const lost: Any[] = [];
        // A held event sent back under its plain name gets its own name again, on its own day.
        const back = (h: Any, i: number) => { if (i >= 0) mine[i] = { ...mine[i], name: h.name }; return i >= 0; };
        const rest = held.filter((h) => !back(h, mine.findIndex((e) => e?.date === h.date && e?.name === EVENT_SAYS)));
        // The plain name on another day is that event moved only when nothing else it could be: one held event not
        // yet matched, one plain name left, and that one is not an event stored under those very words. Otherwise
        // the held events stay as stored, and a plain name that stands for one of them is never stored beside it.
        const own = (e: Any) => events.some((x) => !held.includes(x) && x?.date === e?.date && x?.name === e?.name);
        const loose = mine.map((e, i) => (e?.name === EVENT_SAYS && !own(e) ? i : -1)).filter((i) => i >= 0);
        if (rest.length === 1 && loose.length === 1) back(rest[0], loose[0]!);
        else if (rest.length) { lost.push(...rest); for (const i of loose.reverse()) mine.splice(i, 1); }
        return { ...sent, events: [...lost, ...mine.slice(0, Math.max(0, 100 - lost.length))] };
      },
    };
  },
};

/**
 * Every saved key, and how a role that is not given people ('staff.names') reads it. One line per key, so a new
 * key cannot be added without saying which it is (the type and tests/action-classes.test.ts both fail):
 *  - 'held': in HELD_KEYS above; shaped on a read, in a save's reply, and kept on a save;
 *  - 'own':  held back by a rule of its own, named in the line;
 *  - 'open': handed over as stored, with why nothing in it is about one person.
 */
export const KEY_PEOPLE: Record<ActionKey, readonly ['held' | 'own' | 'open', string]> = {
  'page.layout': ['open', 'The person’s own order of each page’s parts and which they hid: ids of parts, no words.'],
  'home.layout': ['open', 'The person’s own choice of which widgets and links Home shows: ids of widgets and pages, no words.'],
  'today.layout': ['open', 'The person’s own choice of which numbers and extras Today shows: ids of figures, no words.'],
  queue: ['held', 'A decision on a card about one person (done, declined with its dollar worth, handed to someone) is not shown: the card is not built for a role without staff.names, and the server marks each decided card where it is saved. An entry with no mark yet is not shown either. All of them are kept on a save, and a stand-in under a held id is never stored.'],
  service: ['open', 'One of three fixed answers.'],
  approvals: ['held', 'An approval for a person (staff:<person>:…) is not shown; a staffing change whose id carries a name is not shown to a role without schedule names.'],
  meeting: ['held', 'Lines of an old meeting log typed by hand: a line that names someone is not shown, and is kept when the log is saved or cleared.'],
  findings: ['open', 'Finding ids with the date each may come back: no name, no dollars.'],
  fences: ['open', 'Limits and alert switches: numbers and yes/no.'],
  plan: ['open', 'Manager hours this week: one number.'],
  'support.reports': ['open', 'The person’s own help reports, in their own words: a person key, so only they ever read it.'],
  'start.check': ['open', 'Three figures typed from the POS report for one week, its date and a verdict: numbers only, no names.'],
  billing: ['open', 'The period package: a status, totals and the dispute note typed on the Accountant page by those who keep the books. A group key, read only by roles with books.view; its note is not read against names (founder question, release record).'],
  'billing.paid': ['open', 'Dates an invoice was marked sent and paid: dates only, no names.'],
  'billing.books': ['open', 'Amounts from the group’s books by month and test id: numbers only, no names. A group key, read only by roles with books.view.'],
  'accountant.calendar': ['open', 'One of four fixed calendars.'],
  glmap: ['open', 'Account names from the chart of accounts and the signed-in person who confirmed each. A group key, read only by roles with books.view; not read against names (founder question, release record).'],
  sous: ['held', 'A notice’s title is written from the room: one that names someone is shown without its title, and kept on a save.'],
  'sous.notes': ['own', 'The notebook: a note that names someone is held back on a read and in a reply, and kept on a save (seenValue, settleNotes).'],
  'sous.learn': ['open', 'Call ids with their area and a time: ids only, never a title. The feed line a save writes is shaped where it is read (server/activity.ts).'],
  'sous.me': ['open', 'The person’s own counts of what they ask about, by area.'],
  'sous.thread': ['own', 'The person’s own conversation: held back when their role has since been given less of the room’s people (talkSeen).'],
  'sous.seen': ['open', 'The person’s own marks of what each page’s agent last told them: hashes by room and page.'],
  'sous.calls': ['own', 'The call log: a call about one person is held back by its mark on a read and in a reply, and kept on a save (seenValue, settleCalls).'],
  'brain.signals': ['open', 'Taps on calls: ids, areas, acts and times; counts only, no title and no dollars.'],
  'brain.edits': ['open', 'Edits to calls: ids, the number before and after and a one-tap reason, no typed text (a note is dropped on save); this room only, never pooled.'],
  'brain.explore': ['open', 'Which second choice was offered and whether it was taken: ids, a day and an act; counts only.'],
  'brain.format': ['open', 'One of the fixed kinds of place.'],
  'brain.bonus': ['own', 'The GM’s suggested bonus share is pay about one person: read back only by BONUS_READERS (owner, admin), never a floor manager or the accountant.'],
  'brain.switchback': ['held', 'A planned test’s title is typed by hand: one that names someone is shown without it; only policy writers save the list.'],
  ideas: ['held', 'An idea’s title and reason are typed by hand: one that names someone is not shown, and is kept on a save.'],
  autonomy: ['open', 'A level from 0 to 4 per lever.'],
  'network.share': ['open', 'The owner’s yes or no to sharing, and when.'],
  'industry.entries': ['open', 'Public industry figures by series and month; a label is allowed on a local event only and is typed by an owner or admin. A group key; the label is not read against names (founder question, release record).'],
  pricing: ['open', 'Two prices for the invoice; read only by roles with books.view.'],
  'service.night': ['held', 'Tonight’s staffing answer carries the staffing change’s id: shown without an id that carries a name to a role without schedule names, who never saves it.'],
  'forecast.signals': ['held', 'An event’s name is typed by hand: one that names someone reads "An event" with its day and lift, and gets its name back on a save.'],
  'receiving.credits': ['open', 'Invoice ids with a state and cents: suppliers, not people.'],
  'stock.order': ['open', 'Stock items marked ordered, with a time: supplies, not people.'],
  'prep.done': ['open', 'Dishes ticked off on one day’s prep list, with a time: dishes, not people.'],
  'labour.roster': ['own', 'Next week’s schedule carries names: neither read nor written by a role without staff.names (the key’s `roles`).'],
  'forecast.live': ['open', 'The host’s counts by service and time: numbers.'],
  'forecast.decisions': ['open', 'Costs per hour for the whole room and the pilot ledger: numbers by day and service.'],
  'staffing.adjust': ['held', 'A change to the guests expected carries a note typed by hand: one that names someone is shown without its note, and kept on a save.'],
  'staffing.seen': ['held', 'The staffing calls a browser logged are sentences with the name from the schedule: all of them for a role with schedule names, none for the accountant.'],
  'meeting.schedule': ['held', 'The usual attendees are typed names: one the group names is not shown, and is kept, first, on a save.'],
  'labour.entries': ['open', 'A day’s labor cost and hours for the whole room: numbers.'],
  'labour.view': ['open', 'The person’s own choice of view.'],
  'labour.moves': ['held', 'A mark carries the move’s title ("Move 4 hours off …’s week"): one that names someone is not shown, and is kept on a save.'],
  'labour.crew': ['open', 'Cooks on the line by weekday and hour: counts, nobody named.'],
  'trends.notes': ['held', 'Why a week was unusual, typed by hand: a note that names someone is shown with its cause and no text, and kept on a save.'],
  'service.manual': ['open', 'Tonight’s covers and servers on, counted by hand: numbers.'],
  'week.review': ['held', 'A week’s review note is typed by hand: one that names someone is shown without the note, and kept on a save.'],
  'kitchen.trials': ['held', 'A line trial’s title and station are typed by hand: one that names someone reads "A line trial", and the stored trial stands on a save.'],
  'throughput.floor': ['open', 'Tables and seats: table labels and counts.'],
  'throughput.waits': ['open', 'Parties who waited or left, by night and hour: counts.'],
  'staff.notes': ['own', 'A manager’s notes on a person: neither read nor written by a role without staff.names (the key’s `roles`).'],
  'portfolio.handled': ['open', 'Attention items acknowledged or snoozed: ids made of a room, a kind and a key, with dates.'],
  'daily.dayparts': ['open', 'The room’s day parts: a short label ("Brunch") and whole hours.'],
  'menu.lab': ['open', 'One number: the least share of orders a price move may keep.'],
  'menu.deals': ['open', 'Specials: dish names from the menu, thresholds and weekly counts.'],
  'menu.rollout': ['open', 'Price change ids (dish and price) with the time each step was ticked.'],
};
/** The keys in HELD_KEYS, for the test that holds KEY_PEOPLE to it. */
export const HELD_KEY_NAMES: readonly string[] = Object.keys(HELD_KEYS);

const nameSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
/** The reader for a role that is not given people. `people`: everyone the group names, or null when that cannot be read (everything typed is then held back). */
function readerFor(role: string, people: string[] | null): Reader {
  const slugs = people ? [...new Set(people.flatMap((n) => [nameSlug(n), nameSlug(n.trim().split(/\s+/)[0] ?? '')]).filter(Boolean))] : null;
  return {
    says: (value) => wordsAbout(value, people),
    schedule: can(role, 'schedule.names'),
    // A staffing change's id is `shift:<date>:<meal>:<kind>:<job>[-<who>]-<hhmm>:<to>` (lib/data/page/staffing.js shiftKeyOf).
    shiftNamed: (approvalId) => { const id = parseShiftId(approvalId) as { shift: string } | null; return !!id && (!slugs || slugs.some((n) => `-${id.shift}-`.includes(`-${n}-`) && !id.shift.startsWith(`${n}-`))); },
  };
}
/** Does shaping this value need the group's names? Only when it holds words to read, or (without schedule names) a staffing change's id. Asked by a dry run of the key's own rule. */
function wantsNames(key: string, value: unknown, role: string): boolean {
  if (!(key in HELD_KEYS) || value == null) return false;
  let asked = false;
  const text = (x: unknown): boolean => (typeof x === 'string' ? !!x.trim() : Array.isArray(x) ? x.some(text) : !!x && typeof x === 'object' && Object.values(x).some(text));
  HELD_KEYS[key]!(value, { says: (x) => { asked ||= text(x); return false; }, schedule: can(role, 'schedule.names'), shiftNamed: (id) => { asked ||= !!parseShiftId(id); return false; } });
  return asked;
}

/**
 * One saved room key as a role is given it, for the pages that read a key themselves instead of through loadActions
 * (This Week's reviews, pre-shift staffing's changes). A role that is given people, and a key that is not in the
 * table, get the value as stored.
 */
export async function seenSaved(db: Db, orgId: string, role: string | null | undefined, roomId: string, key: string, value: unknown): Promise<unknown> {
  if (!role || can(role, 'staff.names') || !(key in HELD_KEYS)) return value;
  const people = wantsNames(key, value, role) ? (await roomPeople(db, orgId))(roomId) : null;
  return HELD_KEYS[key]!(value, readerFor(role, people)).seen;
}

/**
 * The call log as it will be stored when someone saves it.
 *  - The `person` mark is the server's. A call already in the log keeps the mark it has; a mark sent by a
 *    browser is dropped.
 *  - Someone who is given people (staff.names) logging a new call, or rewording one: this is where that call is
 *    logged, so it is marked now, with any call still unmarked (server/people-view.ts mark, which runs the model).
 *    A save that adds and rewords nothing reads no data.
 *  - A role that is given the log without its one-person calls cannot overwrite the full log with that copy:
 *    the calls held back from it stay, all of them and first, whatever was sent. What the person sent goes in
 *    the room left under the log's limit (an entry under a held-back id is dropped; its newest stay), and the
 *    whole is put newest first. Its new calls are stored as sent, with no mark and never dated ahead of now, and
 *    the nightly job marks them. No model run here either.
 */
async function settleCalls(db: Db, v: Pick<Viewer, 'orgId' | 'role'>, roomId: string, sent: Call[]): Promise<Call[]> {
  const [row] = await db.select({ value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, v.orgId), eq(actions.roomId, roomId), eq(actions.key, 'sous.calls'))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
  const log = (Array.isArray(row?.value) ? row!.value : []) as Call[];
  const had = new Map(log.map((c) => [c.id, c]));
  const mine = sent.map(({ person: _sent, ...c }) => { void _sent; const was = had.get(c.id); return typeof was?.person === 'boolean' ? { ...c, person: was.person } : (c as Call); });
  if (can(v.role, 'staff.names')) {
    const fresh = mine.filter((c) => had.get(c.id)?.title !== c.title);
    if (!fresh.length) return mine;
    const saved = (await loadActions(db, v.orgId, [roomId]))[roomId] ?? {};
    const only = new Set([...fresh, ...mine.filter((c) => typeof c.person !== 'boolean')].map((c) => c.id));
    return (await peopleView(db, v.orgId, '')).mark(roomId, mine, saved, { only });
  }
  // A role that may not see people cannot change a call it was given: the stored call stands, words, date and mark,
  // so a mark never outlives its text. A call it adds cannot be dated ahead of now.
  for (let i = 0; i < mine.length; i++) { const was = had.get(mine[i].id); mine[i] = was ?? notAhead(mine[i]); }
  const names = unmarked(log) ? (await roomPeople(db, v.orgId))(roomId) : null;
  const hidden = log.filter((c) => callAbout(c, names));
  if (!hidden.length) return mine;
  // The held-back calls first, all of them; what was sent is trimmed to the room left (lib/data/people.js keepHeld).
  return keepHeld(mine, hidden, CALLS_MAX) as Call[];
}

/**
 * Today's decisions as they will be stored, and the stored value they are settled against.
 *  - The `person` marks are the server's: one sent with the value is dropped. A decided card keeps the mark the
 *    stored value has for it, or takes the one the Today page just worked out with the room in hand (`marks`,
 *    from server/page/today.ts only; never read from a request's body). A card with neither stays unmarked, which
 *    a read holds back from a role that is not given people until the Today page marks it.
 *    From a role that is not given people, an "about nobody" never replaces a stored "about one person".
 *  - The stored value is read with those marks too (`cur`), so what saveAction then keeps for such a role
 *    (HELD_KEYS.queue, queueKeep) is exactly what that role was not shown. No model run here.
 */
async function settleQueue(db: Db, v: Pick<Viewer, 'orgId' | 'role'>, roomId: string, sent: unknown, given?: Record<string, boolean>) {
  const [row] = await db.select({ value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, v.orgId), eq(actions.roomId, roomId), eq(actions.key, 'queue'))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
  // A stored "about one person" stands against an "about nobody" worked out for a role that is not given people:
  // that role's read of the room cannot tell, and taking it would hand the held entry over to be replaced.
  const was = (row?.value as { person?: Record<string, boolean> } | null | undefined)?.person ?? {};
  const marks = given && !can(v.role, 'staff.names') ? Object.fromEntries(Object.entries(given).filter(([id, m]) => m || was[id] !== true)) : given;
  const cur = row?.value != null ? queueMarks(row.value, row.value, marks ?? null) : null;
  return { cur, data: queueMarks(sent, cur, marks ?? null) };
}

/** An entry a role that is not given people sent, never dated after now: a date ahead would keep it first in the list for good. */
const notAhead = <T extends { at: string }>(x: T, now = Date.now()): T => (Date.parse(x.at) > now ? { ...x, at: new Date(now).toISOString() } : x);
/** What a role that is not given people is told when the notes held back from it leave no room for a new one. */
export const NOTES_FULL = 'The notebook is full, so this was not saved. Ask a manager to clear some notes first.';

/**
 * The notebook as it will be stored when a role that is not given people saves it: the notes held back from
 * that role (loadActions) stay in it, all of them, whatever list was sent; what was sent is trimmed to the room
 * left (lib/data/people.js keepNotes). When the held-back notes alone fill the notebook, a new note is refused in
 * plain words. No model run.
 */
async function settleNotes(db: Db, v: Pick<Viewer, 'orgId' | 'role'>, roomId: string, sent: Note[]): Promise<Note[]> {
  if (can(v.role, 'staff.names')) return sent;
  const [row] = await db.select({ value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, v.orgId), eq(actions.roomId, roomId), eq(actions.key, 'sous.notes'))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
  const stored = (Array.isArray(row?.value) ? row!.value : []) as Note[];
  if (!stored.length) return sent.map((n) => notAhead(n));
  const people = (await roomPeople(db, v.orgId))(roomId);
  // A note already stored keeps its date; a new one cannot be dated ahead of now.
  const had = new Map(stored.map((n) => [n.id, n]));
  const mine = sent.map((n) => (had.has(n.id) ? { ...n, at: had.get(n.id)!.at } : notAhead(n)));
  const kept = keepNotes(mine, stored, people, NOTES_MAX) as Note[];
  // The held-back notes fill the notebook: a note this person just wrote has nowhere to go, and saying it was saved would be untrue.
  if (mine.some((n) => !had.has(n.id) && !kept.some((k) => k.id === n.id)) && stored.filter((n) => noteAbout(n, people)).length >= NOTES_MAX) throw new InputError(NOTES_FULL);
  return kept;
}

/** Said to a role that is not given people when it clears the old meeting log while a line in it is held back from them. */
export const LOG_HELD = 'This log has lines from a manager that your role is not shown, so it was not cleared. Ask a manager to clear it.';

/**
 * The old meeting log (`meeting`) when a role that is not given people clears it. The page's history is every row
 * back to the last clear (server/page/meeting.ts legacyHistory), so a clear wipes them all. When any of them holds a
 * line that was held back from this role, the clear is refused in plain words and nothing is stored (as a day's note
 * is, NOTE_HELD): the history reads the same afterwards for everyone. With nothing held anywhere, the clear is a clear.
 */
async function keepLegacy(db: Db, v: Pick<Viewer, 'orgId' | 'role'>, roomId: string): Promise<void> {
  const rows = await db.select({ value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, v.orgId), eq(actions.roomId, roomId), eq(actions.key, 'meeting'))).orderBy(desc(actions.at), desc(actions.id)).limit(60);
  const lines: string[] = [];
  for (const r of rows) { if (r.value === null) break; const x = r.value as { log?: unknown }; if (Array.isArray(x?.log)) lines.push(...(x.log as string[])); }
  if (!lines.length) return;
  const says = readerFor(v.role, (await roomPeople(db, v.orgId))(roomId)).says;
  if (lines.some((line) => says([line]))) throw new InputError(LOG_HELD);
}

/** The saved keys whose summary carries a call's title ("Sous: chose …", "Sous: approved: …", "Sous: set aside: …"). */
export const TITLED_KEYS: readonly string[] = ['sous.learn', 'brain.signals', 'sous'];
/** Which call a saved decision's line is about, and whether that call is about one person: the server's answer, kept with the line. */
export type About = { call: string; person: boolean };

/** The taps that answer a call (lib/ai/signals.js); 'shown' and 'opened' say only that it was on screen. */
const ANSWER_ACTS: readonly string[] = ['approved', 'edited', 'aside', 'acted'];

/**
 * Which call is a decision's summary about? Decided where the line is written, by the call's id, never by its
 * title (a conversation's call keeps one id, `talk:<area>:<choice>`, while its title changes with whose pattern
 * it is). The ids are the answers this save adds to what was stored: a move acted on, a notice answered, and in
 * the tap log only a tap that is an answer (approved, edited, set aside). A browser saves the tap log whole, so
 * one save can carry an answer together with 'shown' taps of other calls: those are never what the line is about.
 * The room's call log says whether an answered call is about one person (callAbout):
 *  - any answered call in the log that is about one person: the line is tied to it, `person: true`;
 *  - every answered call is in the log and none is about one person: `person: false`;
 *  - otherwise (an answer to a call the log does not hold yet, or no answer at all) nothing is said, and the feed
 *    holds the line's words back from a role that is not given people (server/activity.ts).
 * Two small reads, no model run.
 */
async function aboutCall(db: Db, orgId: string, roomId: string, key: string, next: unknown): Promise<Partial<About>> {
  const latest = async (k: string) => (await db.select({ value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, orgId), eq(actions.roomId, roomId), eq(actions.key, k))).orderBy(desc(actions.at), desc(actions.id)).limit(1))[0]?.value;
  const prev = await latest(key);
  // An entry as one string whatever order its fields come back in (a stored row's do not keep the order sent). Entries are flat.
  const flat = (x: unknown) => (x && typeof x === 'object' ? JSON.stringify(x, Object.keys(x).sort()) : JSON.stringify(x));
  // One answer each: the ids its call may be logged under.
  let answers: string[][];
  if (key === 'sous') {
    const was = (prev && typeof prev === 'object' ? prev : {}) as Record<string, unknown>;
    // A notice's id is its call's id without the "do:" (lib/ai/casebook.js callStates).
    answers = Object.entries((next ?? {}) as Record<string, unknown>).filter(([k, x]) => flat(was[k]) !== flat(x)).map(([k]) => [k, `do:${k}`]);
  } else {
    const was = new Set((Array.isArray(prev) ? prev : []).map(flat));
    const added = (Array.isArray(next) ? (next as { id?: unknown; act?: unknown }[]) : []).filter((x) => !was.has(flat(x)));
    const ids = (key === 'brain.signals' ? added.filter((x) => ANSWER_ACTS.includes(String(x?.act))) : added).map((x) => String(x?.id ?? '')).filter(Boolean);
    answers = [...new Set(ids)].map((id) => [id]);
  }
  if (!answers.length) return {};
  const calls = await latest('sous.calls');
  const log = (Array.isArray(calls) ? calls : []) as Call[];
  const found = answers.map((ids) => log.find((c) => ids.includes(c.id)) ?? null);
  const known = found.filter((c): c is Call => !!c);
  if (!known.length) return {};
  const names = unmarked(known) ? (await roomPeople(db, orgId))(roomId) : null;
  const one = known.find((c) => callAbout(c, names));
  if (one) return { call: one.id, person: true };
  // An answer to a call the log does not hold cannot be told from a one-person one: the line stays untied.
  return known.length === answers.length ? { call: known[0]!.id, person: false } : {};
}

/** What a person is told when the saved value changed after they read it. Nothing of theirs was stored. */
export const STALE_SAYS = 'Someone else changed this since you opened it, so your change was not saved. Reload to see their change, then make yours again.';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** One string for a stored value whatever order its fields come back in. */
const canon = (x: unknown): string => (Array.isArray(x) ? `[${x.map(canon).join(',')}]` : x && typeof x === 'object' ? `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${canon((x as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(x ?? null));
/** Nothing to read in it: no value, or lists and records that hold nothing. What a role is given of a value whose every entry is held back from it. */
const blank = (x: unknown): boolean => x == null || (typeof x === 'object' && Object.values(x as object).every(blank));

/**
 * Refuse a whole-value save made from a version that is no longer the key's newest row. Called under the key's
 * lock, before anything is settled or written.
 *
 * A role that is not given people reads some keys without the entries about one person (HELD_KEYS, the notebook,
 * the call log). A refusal would tell it that such an entry was written: the page it reloads reads exactly as
 * before. So for those keys the question is asked of what the role was shown: when the value it read and the
 * newest one read the same to it, the save is not stale for that person and goes on, and what is held back from
 * them stays stored as on any save of theirs (the settle steps in `save`). When something they are shown did
 * change, the refusal carries the newest value as they read it, never as stored.
 */
async function refuseStale(db: Db, v: Pick<Viewer, 'orgId' | 'role'>, room: string, key: string, expected: string | null): Promise<void> {
  const cur = await storedAction(db, v.orgId, room, key);
  if ((cur?.id ?? null) === expected) return;
  let value: unknown = cur?.value ?? null;
  const spec = ACTION_KEYS[key as ActionKey];
  if (spec.scope === 'room' && !can(v.role, 'staff.names') && (key in HELD_KEYS || key === 'sous.calls' || key === 'sous.notes')) {
    const own = key === 'sous.calls' || key === 'sous.notes';
    // The row the sender read: only a row of this very key, group and room is looked at.
    const [was] = expected && UUID.test(expected)
      ? await db.select({ value: actions.value }).from(actions).where(and(eq(actions.id, expected), eq(actions.orgId, v.orgId), eq(actions.roomId, room), eq(actions.key, key)))
      : [];
    const both = [was?.value ?? null, value];
    const names = both.some((x) => (own ? needsNames(key, x) : wantsNames(key, x, v.role))) ? (await roomPeople(db, v.orgId))(room) : null;
    const seen = (x: unknown) => (x == null ? null : own ? seenValue(key, x, names) : HELD_KEYS[key]!(x, readerFor(v.role, names)).seen);
    value = seen(value);
    if (expected === null ? blank(value) : !!was && canon(seen(was.value)) === canon(value)) return;
  }
  throw new ConflictError(STALE_SAYS, { reason: 'stale_version', key, current: { id: cur?.id ?? null, value } });
}

/**
 * `about`: for the server's own callers only (a conversation, which knows the call it is logging before the log
 * holds it); never read from a request's body.
 * `server.person`: for the Today page only: which decided cards of a `queue` are about one person (settleQueue).
 * `server.browser`: for /api/actions only: the value was sent whole by a browser, so one that carries no version
 * is marked on the record.
 *
 * `body.expected` is the version the sender read (founder, 2026-12-04: when two people save the same list at
 * once, the later save is refused and the person reloads; never merged, never last save wins): the id of the
 * key's newest row as /api/state or the last save's reply gave it, or null when nothing was stored under the key.
 * Under the key's lock, a save whose version is not the newest row is refused (ConflictError, a 409 that says
 * STALE_SAYS and carries the newest row as the sender's role reads it) and nothing is stored. With no `expected`
 * at all the save is taken as before: the server's own callers, which change a value under a lock they already
 * hold, and a browser tab opened before versions were handed out (marked `unversioned` on its audit line).
 */
export async function saveAction(
  outer: Db,
  v: Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>,
  body: { roomId?: unknown; key?: unknown; value?: unknown; summary?: unknown; expected?: unknown },
  about?: About,
  server?: { person?: Record<string, boolean>; browser?: boolean },
) {
  return (await save(outer, v, body, about, server))!;
}

/**
 * Add to a room's saved list from the list as it is stored, under the key's lock: `add` is handed the stored value
 * as the saver's role reads it (what a load would give them, read after the lock is taken) and returns the value
 * they would have sent; from there it is one save, with every rule of saveAction (who may write the key, the schema,
 * what is held back from the role and kept). For a writer that adds one line to a list other people add to in the
 * same moment (a conversation's tap, its "what works here" line, a note): a line added to a list read before the
 * lock writes over whatever was added since. Handing back the value it was given writes nothing and returns null.
 * A whole value sent by a browser goes through saveAction with the version it read, and is refused when stale.
 */
export function addToAction(
  outer: Db,
  v: Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>,
  { roomId, key, summary }: { roomId?: unknown; key?: unknown; summary?: unknown },
  add: (seen: unknown) => unknown,
  about?: About,
) {
  return save(outer, v, { roomId, key, summary }, about, undefined, add);
}

/**
 * Lines a browser adds to one of the room's line lists (lib/ai/lines.js: a tap, a "what works here" line, a
 * note, a second choice offered or answered), for /api/actions `{ roomId, key, add: [...] }`. The same step a conversation's lines take (addToAction):
 * added to the list as it is stored, under the key's lock, as the saver's role reads it, then one save with every
 * rule of saveAction (who may write the key, the schema, what is held back from the role and kept). No version is
 * sent or checked: a line is added to whatever is there, so nothing is written over and nothing can be stale.
 * Answers like a save (`id`, `at`, `value` as the role reads it); when the list already says it (a tap counted
 * today, a note already there) nothing is written and the answer is the stored list, marked `unchanged`.
 */
export async function addLinesTo(outer: Db, v: Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>, { roomId, key, add, summary }: { roomId?: unknown; key?: unknown; add?: unknown; summary?: unknown }) {
  if (typeof key !== 'string' || !(LINE_KEYS as readonly string[]).includes(key)) throw new InputError(`'${String(key)}' is saved whole, not line by line`);
  if (!Array.isArray(add) || !add.length || add.length > LINES_MAX || !add.every((l) => l && typeof l === 'object' && !Array.isArray(l))) throw new InputError(`add must be a list of 1 to ${LINES_MAX} lines`);
  const row = await addToAction(outer, v, { roomId, key, summary }, (seen) => {
    const from = Array.isArray(seen) ? seen : [];
    let next: unknown[];
    try { next = addLines(key, from, add) as unknown[]; } catch { throw new InputError(`invalid ${key}: a line could not be read`); }
    return next === from ? seen : next;
  });
  if (row) return row;
  const now = await loadSaved(outer, v.orgId, v.rooms, v.userId, v.role, [{ roomId: roomId as string, key }]);
  return { id: now.versions[roomId as string]?.[key] ?? null, at: now.at[roomId as string]?.[key] ?? null, value: now.actions[roomId as string]?.[key] ?? [], unchanged: true };
}

async function save(
  outer: Db,
  v: Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>,
  { roomId, key, value, summary, expected }: { roomId?: unknown; key?: unknown; value?: unknown; summary?: unknown; expected?: unknown },
  about?: About,
  server?: { person?: Record<string, boolean>; browser?: boolean },
  add?: (seen: unknown) => unknown,
) {
  if (typeof key !== 'string' || !(key in ACTION_KEYS)) throw new InputError(`unknown action '${String(key)}'`);
  const spec = ACTION_KEYS[key as ActionKey];
  const room = spec.scope === 'group' ? GROUP : spec.scope === 'person' ? `user:${v.userId}` : roomId;
  if (typeof room !== 'string') throw new InputError('roomId is required');
  if (spec.scope === 'group' && !can(v.role, 'group.manage') && !(BOOKS_KEYS.includes(key) && can(v.role, 'books.write'))) throw new AuthError(403, BOOKS_KEYS.includes(key) ? 'Only an owner, admin or accountant can change this.' : WRITER_SAYS[key] ?? 'Only an owner or admin can change this.');
  const only = rolesFor(key);
  if (only && !only.includes(v.role)) throw new AuthError(403, 'Only an owner, admin, regional manager or GM can change this.');
  const writers = writersFor(key);
  if (writers && !writers.includes(v.role)) throw new AuthError(403, WRITER_SAYS[key] ?? 'Your role can’t change this.');
  const needs = permissionFor(key);
  if (needs && !can(v.role, needs)) throw new AuthError(403, CLASS_RULES[(spec as Spec).class!].says);
  if (spec.scope === 'room') {
    if (v.rooms && !v.rooms.includes(room)) throw new AuthError(403, 'That room is not one of yours.');
    const [r] = await outer.select({ id: rooms.id }).from(rooms).where(and(eq(rooms.orgId, v.orgId), eq(rooms.id, room)));
    if (!r) throw new InputError(`no room '${room}' in this org`);
  }
  const checked = (sent: unknown): { data: unknown } => {
    const p = spec.schema.safeParse(sent);
    if (!p.success) throw new InputError(`invalid ${key}: ${p.error.issues[0]?.message ?? 'bad value'}`);
    if (JSON.stringify(p.data ?? null).length > ((spec as { maxBytes?: number }).maxBytes ?? MAX_BYTES)) throw new InputError(`${key} is too large`);
    return { data: p.data };
  };
  // A value worked out from the stored one (addToAction) is checked once it is known, inside the lock. Only for a room's
  // key whose held-back part this function reads itself (the call log, the notebook) or that holds nothing back.
  if (add && (spec.scope !== 'room' || key in HELD_KEYS)) throw new InputError(`'${key}' cannot be added to this way`);
  let parsed = add ? { data: undefined as unknown } : checked(value);
  if (expected !== undefined && expected !== null && typeof expected !== 'string') throw new InputError('expected must be the version you read, or null');
  // A key the saver's role is never sent has no version it could have read: nothing is checked, and nothing about the row is said.
  const versioned = !add && expected !== undefined && sentTo(v.role, key);
  const unversioned = !add && !!server?.browser && !versioned;
  /*
   * A room's key: read, settle and write as one step. A save settles what it was sent against the stored value
   * (the entries held back from the saver's role, the server's marks), so a save that read the value before
   * another save landed would write over that save's part: a manager's idea that names someone, lost to a floor
   * manager saving the same list in the same moment. One lock per room and key, held to the end of the
   * transaction; Today's queue takes the lock /api/page/today already holds (server/page/today.ts), so every
   * writer of the queue takes turns on the same one (server/action-lock.ts, which every other writer of the
   * table goes through too). A group's or a person's key is never settled against what
   * is stored; it takes its lock too, so the version check and the row are one step.
   */
  const write = async (db: Db) => {
    if (versioned) await refuseStale(db, v, room, key, expected as string | null);
    if (add) {
      const cur = (await storedAction(db, v.orgId, room, key))?.value ?? null;
      const seen = (key === 'sous.calls' || key === 'sous.notes') && !can(v.role, 'staff.names') ? seenValue(key, cur, needsNames(key, cur) ? (await roomPeople(db, v.orgId))(room) : null) : cur;
      const next = add(seen);
      if (next === seen) return null;
      parsed = checked(next);
    }
    if (key === 'autonomy') await guardAutonomy(db, v, room, parsed.data as Record<string, number>);
    // The call log: the server's own mark on each call, and the calls a role was not given kept (settleCalls).
    if (key === 'sous.calls') (parsed as { data: unknown }).data = await settleCalls(db, v, room, parsed.data as Call[]);
    // The notebook: the notes a role was not given are kept (settleNotes).
    if (key === 'sous.notes') (parsed as { data: unknown }).data = await settleNotes(db, v, room, parsed.data as Note[]);
    // Today's decisions: the server's own mark on each decided card, whoever saves (settleQueue).
    const queue = key === 'queue' ? await settleQueue(db, v, room, parsed.data, server?.person) : null;
    if (queue) (parsed as { data: unknown }).data = queue.data;
    // Any other key that carries people: what was held back from the saver's role stands as stored (HELD_KEYS).
    let reader: Reader | null = null;
    if (key in HELD_KEYS && spec.scope === 'room' && !can(v.role, 'staff.names')) {
      const [cur] = queue ? [{ value: queue.cur }] : await db.select({ value: actions.value }).from(actions).where(and(eq(actions.orgId, v.orgId), eq(actions.roomId, room), eq(actions.key, key))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
      // The names are read whenever the stored value or the one sent has anything to read: the reply is shaped with them too.
      reader = readerFor(v.role, wantsNames(key, cur?.value, v.role) || wantsNames(key, parsed.data, v.role) ? (await roomPeople(db, v.orgId))(room) : null);
      if (cur?.value != null) (parsed as { data: unknown }).data = HELD_KEYS[key]!(cur.value, reader).settle(parsed.data);
      // Clearing the old meeting log: the lines held back from this role are not theirs to clear (keepLegacy).
      if (key === 'meeting' && parsed.data == null) await keepLegacy(db, v, room);
    }
    if (key === 'brain.switchback') (parsed as { data: unknown }).data = await guardSwitchback(db, v, room, parsed.data as SwitchPlan[]);
    // An approval of the month's package is bound to that month and to the totals the server has for it now.
    if (key === 'billing') (parsed as { data: unknown }).data = await stampApproval(db, v, parsed.data as PackageApproval);
    const note = String(summary ?? '').slice(0, 400);
    // A line whose summary carries a call's title is tied to that call by id, here, before the row is written.
    const tied: Partial<About> = note && spec.scope === 'room' && TITLED_KEYS.includes(key) ? about ?? (await aboutCall(db, v.orgId, room, key, parsed.data)) : {};
    // The row's time is the moment it is written, not the moment its transaction began (the column's default): a save
    // that waited for a lock would otherwise look older than the save it waited for, and "newest row" would name the other.
    const row = await writeAction(db, { orgId: v.orgId, roomId: room, key, value: parsed.data ?? null, summary: note, userId: v.userId });
    // A tap that only says a call was shown or opened is no decision: it is kept in the log and leaves no audit row.
    if (!((key === 'brain.signals' || key === 'brain.explore' || key === 'sous.seen') && !note)) await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: `action.${key}`, detail: { roomId: room, summary: note, ...(tied.call ? { call: tied.call } : {}), ...(typeof tied.person === 'boolean' ? { person: tied.person } : {}), ...(unversioned ? { unversioned: true } : {}) } });
    // A no to sharing takes the group's rooms out of the pool at once; a yes joins on Mise's next pass.
    if (key === 'network.share' && !(parsed.data as { on: boolean }).on) await withdraw(db, v.orgId);
    // The reply is the value as the saver's role reads it (seenValue), never the stored one: what settleCalls and
    // settleNotes kept for a role that is not given people stays in the row and out of the reply, as on a reload.
    let back: unknown = parsed.data ?? null;
    if ((key === 'sous.calls' || key === 'sous.notes') && !can(v.role, 'staff.names')) back = seenValue(key, back, needsNames(key, back) ? (await roomPeople(db, v.orgId))(room) : null);
    if (reader) back = HELD_KEYS[key]!(back, reader).seen;
    return { id: row.id, at: row.at.toISOString(), value: back };
  };
  const saved = await changeAction(outer, v.orgId, room, key, write);
  // A send-home call handed to the GM reaches the people who may approve it (loop audit, stage 3).
  if (key === 'service.night') await (await import('./page/staffing')).askApprovers(outer, v, room, parsed.data as never).catch(() => 0);
  // Once the row is committed, so nothing kept for the room is rebuilt from the value before it.
  // Signals, the host's counts, staffing changes and the kind of place feed what is kept per room: what was kept for the room is dropped.
  if (key.startsWith('forecast.') || key.startsWith('staffing.') || key === 'fences' || key === 'brain.format') dataChanged(v.orgId, spec.scope === 'room' ? room : undefined);
  return saved;
}

/**
 * The level each lever's consultant has earned in one room, from the group's
 * evidence (lib/ai/casebook.js earnedLevel). A real group reads its own test
 * windows; the sample reads its proof history.
 */
export async function earnedAutonomy(db: Db, v: Pick<Viewer, 'orgId' | 'rooms'>, roomId: string): Promise<Record<string, number>> {
  const loaded = await loadDataset(db, v.orgId, v.rooms);
  if (!loaded || !(roomId in loaded.ds.rooms)) throw new InputError(`no room '${roomId}' in this org`);
  const d = deriveRoom(loaded.ds, roomId);
  const wins = loaded.org?.sample ? [] : await db.select().from(testWindows).where(eq(testWindows.orgId, v.orgId));
  const book = casebook(d, loaded.org?.sample ? { today: loaded.ds.now?.iso } : { windows: wins });
  return Object.fromEntries(book.consultants.map((k: { lever: string; earned: { level: number } }) => [k.lever, k.earned.level]));
}

type SwitchPlan = { id: string; lever: string; title?: string; start: string; weeks: number; openDays: number[]; seed: string; at: string; stoppedAt?: string; stoppedDay?: string; pace?: number; unitCents?: number; guestCents?: number };

/**
 * An alternating-day plan means something only because its On and Off days
 * were fixed before any of them happened. So, whatever the client sends:
 *  - a new plan must start after the last day the room's data holds and no
 *    earlier than today, and the server stamps when it was saved (`at`);
 *  - a plan already saved keeps its lever, first day, length, open days, seed
 *    and `at` exactly; the only change allowed is stopping it, once (the server
 *    stamps `stoppedAt`; `stoppedDay` is the room's own day, never after today);
 *  - a saved plan is never removed, so a result cannot be hidden and re-drawn.
 */
async function guardSwitchback(db: Db, v: Pick<Viewer, 'orgId' | 'rooms'>, roomId: string, next: SwitchPlan[], now = new Date()): Promise<SwitchPlan[]> {
  const [prev] = await db.select({ value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, v.orgId), eq(actions.roomId, roomId), eq(actions.key, 'brain.switchback'))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
  const before = new Map((Array.isArray(prev?.value) ? (prev!.value as SwitchPlan[]) : []).map((p) => [p.id, p]));
  if (new Set(next.map((p) => p.id)).size !== next.length) throw new InputError('Two plans cannot share an id.');
  for (const id of before.keys()) if (!next.some((p) => p.id === id)) throw new InputError('A saved test plan cannot be removed. Stop it instead.');
  const today = now.toISOString().slice(0, 10);
  const tomorrow = new Date(now.getTime() + 864e5).toISOString().slice(0, 10);
  let end: string | null | undefined;
  let fresh: { room: object; own: boolean; seedNow?: string } | null = null;
  const out: SwitchPlan[] = [];
  for (const p of next) {
    const old = before.get(p.id);
    if (old) {
      const same = old.lever === p.lever && old.start === p.start && old.weeks === p.weeks && old.seed === p.seed && JSON.stringify(old.openDays) === JSON.stringify(p.openDays);
      if (!same) throw new InputError('A saved test plan cannot be changed: its days were fixed when it was saved. Stop it and plan a new one.');
      if (old.stoppedAt) { out.push(old); continue; }
      if (!p.stoppedAt) { out.push(old); continue; }
      // The room's own day when it was stopped: a day or so either side of the server's date, never in the future beyond that.
      const stoppedDay = p.stoppedDay && p.stoppedDay <= tomorrow ? p.stoppedDay : today;
      out.push({ ...old, stoppedAt: now.toISOString(), stoppedDay });
      continue;
    }
    if (end === undefined) {
      const loaded = await loadDataset(db, v.orgId, v.rooms);
      const room = loaded?.ds.rooms[roomId] as object | undefined;
      if (!loaded || !room) throw new InputError(`no room '${roomId}' in this org`);
      end = dataEnd(room, loaded.ds.now?.iso) as string | null;
      fresh = { room, own: !loaded.org.sample, seedNow: loaded.ds.now?.iso };
    }
    if (p.stoppedAt || p.stoppedDay) throw new InputError('A new test plan cannot already be stopped.');
    // The free shadow month only predicts: no alternating-day test is planned in it.
    await refuseInShadow(db, v.orgId, now);
    if (end && p.start <= end) throw new InputError(`A test is planned ahead: pick a first day after ${end}, the last day already in your data.`);
    if (p.start < today) throw new InputError('A test is planned ahead: its first day cannot be in the past.');
    // The rules the result is read by are frozen now, before its first day, and never taken from the browser:
    // the pace server-hours are read at (as a 28-day test keeps it) and what one unit is worth.
    const { pace: _p, unitCents: _u, guestCents: _g, ...plan } = p;
    const metric = LEVER_METRIC[p.lever as keyof typeof LEVER_METRIC]?.metric;
    const pace = metric === 'idleServerHours' && fresh ? servicePace(fresh.room, { own: fresh.own }) : null;
    const unitCents = fresh && metric ? unitCentsFor(fresh.room, metric, { own: fresh.own }) : null;
    // A labor test's guests are priced now too, at the average check of the weeks before it (lib/data/switchback-room.js guestCheck).
    const guestCents = fresh && GUEST_CHECKED.includes(p.lever) ? guestCentsFor(fresh.room, p.start, { own: fresh.own, seedNow: fresh.seedNow }) : null;
    out.push({ ...plan, at: now.toISOString(), ...(pace ? { pace } : {}), ...(unitCents ? { unitCents } : {}), ...(guestCents ? { guestCents } : {}) });
  }
  return out;
}

/**
 * A person may lower any lever or keep it where it is, but may raise one only
 * as far as its consultant has earned. Agents never call this path at all
 * (lib/agents/policy.js refuses autonomy.raise).
 */
async function guardAutonomy(db: Db, v: Pick<Viewer, 'orgId' | 'rooms'>, roomId: string, next: Record<string, number>) {
  const [prev] = await db.select({ value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, v.orgId), eq(actions.roomId, roomId), eq(actions.key, 'autonomy'))).orderBy(desc(actions.at)).limit(1);
  const loaded = await loadDataset(db, v.orgId, v.rooms);
  const seeded = Object.fromEntries(Object.entries(((loaded?.ds.rooms[roomId] as { autonomy?: Record<string, [number, number]> } | undefined)?.autonomy) ?? {}).map(([k, [now]]) => [k, now]));
  const cur: Record<string, number> = { ...seeded, ...((prev?.value as Record<string, number> | null) ?? {}) };
  const raised = Object.entries(next).filter(([k, n]) => n > (cur[k] ?? 0));
  if (!raised.length) return;
  const earned = await earnedAutonomy(db, v, roomId);
  for (const [k, n] of raised) {
    if (n > (earned[k] ?? 0)) throw new InputError(`${k} has earned ${LEVELS[earned[k] ?? 0]?.name ?? 'Observes'} here, so it can't be set to ${LEVELS[n]?.name ?? n} yet.`);
  }
}
