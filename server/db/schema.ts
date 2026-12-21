// Coversight demo — the database. Two halves:
//  1. Better Auth's four tables (users, sessions, accounts, verifications).
//  2. Ours: orgs and memberships (who sees what), and the restaurant data
//     itself, stored per room and per kind in the same shape the model reads
//     (lib/data/seed.js), so every figure is still computed by lib/data/model.js.
import { relations, sql } from 'drizzle-orm';
import { boolean, check, customType, date, doublePrecision, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { sealedText } from './sealed';

const at = (name: string) => timestamp(name, { withTimezone: true });
const timestamps = {
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().defaultNow(),
};

// ── Better Auth ──────────────────────────────────────────────────────────────
export const users = pgTable('users', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  /** A "try the sample" visitor: no password, gets a private copy of the sample group. */
  isAnonymous: boolean('is_anonymous').default(false),
  /** Two-step sign-in is on for this account (an authenticator app, with backup codes). */
  twoFactorEnabled: boolean('two_factor_enabled').default(false),
  ...timestamps,
});

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    token: text('token').notNull().unique(),
    expiresAt: at('expires_at').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    /** How this session got in: password, code, google, passkey, sso or sample. */
    authMethod: text('auth_method'),
    /** For a company sign-in, which provider vouched for it. */
    authProvider: text('auth_provider'),
    /** When this session passed the second step (authenticator or backup code). */
    twoStepAt: at('two_step_at'),
    ...timestamps,
  },
  (t) => [index('sessions_user_id_idx').on(t.userId)],
);

export const accounts = pgTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    password: text('password'),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: at('access_token_expires_at'),
    refreshTokenExpiresAt: at('refresh_token_expires_at'),
    scope: text('scope'),
    ...timestamps,
  },
  (t) => [index('accounts_user_id_idx').on(t.userId)],
);

export const verifications = pgTable(
  'verifications',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: at('expires_at').notNull(),
    ...timestamps,
  },
  (t) => [index('verifications_identifier_idx').on(t.identifier)],
);

// Two-step sign-in, passkeys and company sign-in (docs/SIGN_IN.md, "Enterprise").
// Shapes are Better Auth's (twoFactor, @better-auth/passkey, @better-auth/sso).
export const twoFactors = pgTable(
  'two_factors',
  {
    id: text('id').primaryKey(),
    /** The authenticator secret, encrypted with the auth secret. */
    secret: text('secret').notNull(),
    /** Backup codes, encrypted; each works once. */
    backupCodes: text('backup_codes').notNull(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    verified: boolean('verified').default(true),
    failedVerificationCount: integer('failed_verification_count').default(0),
    lockedUntil: at('locked_until'),
  },
  (t) => [index('two_factors_user_id_idx').on(t.userId), index('two_factors_secret_idx').on(t.secret)],
);

export const passkeys = pgTable(
  'passkeys',
  {
    id: text('id').primaryKey(),
    name: text('name'),
    publicKey: text('public_key').notNull(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    credentialID: text('credential_id').notNull(),
    counter: integer('counter').notNull(),
    deviceType: text('device_type').notNull(),
    backedUp: boolean('backed_up').notNull(),
    transports: text('transports'),
    createdAt: at('created_at'),
    aaguid: text('aaguid'),
  },
  (t) => [index('passkeys_user_id_idx').on(t.userId), index('passkeys_credential_id_idx').on(t.credentialID)],
);

/** A group's own identity provider (OIDC or SAML). `organizationId` is our orgs.id. */
export const ssoProviders = pgTable(
  'sso_providers',
  {
    id: text('id').primaryKey(),
    issuer: text('issuer').notNull(),
    /** Holds the provider's client secret or signing key: sealed with CREDENTIALS_KEY. */
    oidcConfig: sealedText('oidc_config'),
    samlConfig: sealedText('saml_config'),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    providerId: text('provider_id').notNull().unique(),
    organizationId: text('organization_id'),
    domain: text('domain').notNull(),
    /** Only a domain the group proved it owns (a DNS record) may sign people in. */
    domainVerified: boolean('domain_verified').default(false),
  },
  (t) => [index('sso_providers_org_idx').on(t.organizationId), index('sso_providers_domain_idx').on(t.domain)],
);

// ── Orgs and who can see them ────────────────────────────────────────────────
export const orgs = pgTable('orgs', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  /** A copy of the sample group (Rosewood). Never presented as a customer. */
  sample: boolean('sample').notNull().default(false),
  /** Group-level dataset parts (now, weeks, vendors, proof…), seed-shaped. */
  meta: jsonb('meta').notNull().default(sql`'{}'::jsonb`),
  ...timestamps,
});

/** owner and admin see every room; gm and floor (a floor or shift manager) only their rooms. */
export const memberRole = pgEnum('member_role', ['owner', 'gm', 'admin', 'floor', 'accountant', 'regional']);

export const memberships = pgTable(
  'memberships',
  {
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    role: memberRole('role').notNull(),
    /** A GM's rooms; null means every room in the org. */
    rooms: jsonb('rooms').$type<string[] | null>(),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] }), index('memberships_user_idx').on(t.userId)],
);

// ── Restaurant data ──────────────────────────────────────────────────────────
export const rooms = pgTable(
  'rooms',
  {
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    /** Slug, e.g. 'oakland'. Stable: data and inputs key on it. */
    id: text('id').notNull(),
    position: integer('position').notNull().default(0),
    /** The location row the group view lists (name, short, tz…). */
    loc: jsonb('loc').notNull(),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.orgId, t.id] })],
);

/** One kind of a room's data (menu, staff, history…), seed-shaped. Written by the
 * sample copy now, and by the Toast sync later. */
export const roomData = pgTable(
  'room_data',
  {
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull(),
    kind: text('kind').notNull(),
    data: jsonb('data').notNull(),
    version: integer('version').notNull().default(1),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.orgId, t.roomId, t.kind] })],
);

/** Hand-entered data (recipes, counts, invoices…). Append-only: the latest
 * non-undone entry per room and kind applies; undo marks one undone. */
export const inputs = pgTable(
  'inputs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull(),
    kind: text('kind').notNull(),
    rows: jsonb('rows').notNull(),
    opts: jsonb('opts'),
    summary: text('summary').notNull().default(''),
    undone: boolean('undone').notNull().default(false),
    /** The room-and-kind version this entry created (input_heads.version), and the entry it replaced. Null on entries from before versions. */
    version: integer('version'),
    replacesId: uuid('replaces_id'),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [index('inputs_org_room_kind_idx').on(t.orgId, t.roomId, t.kind)],
);

/**
 * The entry a room holds now for one kind, and its version. Every save, undo
 * and reset bumps the version under a lock, so a save made against an older
 * version is told so instead of silently replacing a colleague's rows.
 */
export const inputHeads = pgTable(
  'input_heads',
  {
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull(),
    kind: text('kind').notNull(),
    version: integer('version').notNull().default(0),
    inputId: uuid('input_id').references(() => inputs.id, { onDelete: 'set null' }),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.roomId, t.kind] })],
);

/**
 * One row per save attempt a person made (their idempotency key). The same
 * key with the same content returns the stored result; with different
 * content it is a conflict. Kept 30 days (cleanup job).
 */
export const inputRequests = pgTable(
  'input_requests',
  {
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    operation: text('operation').notNull(),
    key: text('key').notNull(),
    fingerprint: text('fingerprint').notNull(),
    roomId: text('room_id').notNull(),
    result: jsonb('result').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId, t.operation, t.key] })],
);

/**
 * The transactional outbox (server/events.ts): work that must follow a
 * committed write, recorded in the same transaction. Claimed with a lease and
 * a token; done, pending again with backoff, or dead after the last try.
 */
export const events = pgTable(
  'events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id'),
    kind: text('kind').notNull(),
    /** Stable identity per group: the same key is recorded once. */
    key: text('key').notNull(),
    payload: jsonb('payload').notNull().default(sql`'{}'::jsonb`),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    claimToken: text('claim_token'),
    leaseUntil: at('lease_until'),
    nextAt: at('next_at'),
    error: text('error'),
    createdAt: at('created_at').notNull().defaultNow(),
    doneAt: at('done_at'),
  },
  (t) => [unique('events_org_key').on(t.orgId, t.key), index('events_status_idx').on(t.status, t.createdAt)],
);

/** Operator decisions: queue cards cleared, approvals, meetings, fences, the
 * plan's hours, the period package. Append-only: the latest entry per room and
 * key is the current value, so every earlier value stays on record. roomId ''
 * is the whole group. */
export const actions = pgTable(
  'actions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull().default(''),
    key: text('key').notNull(),
    value: jsonb('value'),
    summary: text('summary').notNull().default(''),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [index('actions_org_room_key_idx').on(t.orgId, t.roomId, t.key, t.at)],
);

/** Every change anyone makes, for the activity log and the accountant. */
export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    detail: jsonb('detail').notNull().default(sql`'{}'::jsonb`),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [index('audit_org_at_idx').on(t.orgId, t.at)],
);

/** A 28-day test of one lever in one room. Measured in weeks of the room's
 * data (startedAt is a data week-end), booked at the lower bound of the
 * effect (lib/data/pilot.js), reversed if a guardrail breaks afterwards. */
export const windowStatus = pgEnum('window_status', ['running', 'waiting', 'verified', 'rejected', 'reversed', 'stopped']);
export const testWindows = pgTable(
  'test_windows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull(),
    lever: text('lever').notNull(),
    metric: text('metric').notNull(),
    dish: text('dish'),
    title: text('title').notNull(),
    direction: text('direction').notNull(),
    baseline: doublePrecision('baseline').notNull(),
    centsPerUnitWeek: integer('cents_per_unit_week').notNull(),
    startedAt: text('started_at').notNull(),
    guard: jsonb('guard').notNull(),
    status: windowStatus('status').notNull().default('running'),
    bookedCents: integer('booked_cents').notNull().default(0),
    lowCents: integer('low_cents'),
    pointCents: integer('point_cents'),
    method: text('method'),
    /** What a closed window found (verified, inconclusive, no_effect, guardrail_failed), apart from its lifecycle status; and, while it waits, why. */
    verdict: text('verdict'),
    verdictReason: text('verdict_reason'),
    day: integer('day').notNull().default(0),
    /** What a result was built on, so it can be rebuilt exactly: the formula versions and each source day's revision. Null on windows from before. */
    calcVersion: text('calc_version'),
    dataRevisions: jsonb('data_revisions').$type<Record<string, number>>(),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: at('created_at').notNull().defaultNow(),
    closedAt: at('closed_at'),
    reversedAt: at('reversed_at'),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [index('test_windows_org_idx').on(t.orgId, t.status)],
);

/** What the daily proof loop read at each 7-day checkpoint. */
/**
 * Every result a test window reached, as a locked version (Ramidu, 2026-12-10: proof must hold up). A row is
 * written when a window closes (verified or not), when an alternating-day test is booked, when a guardrail
 * reverses a result, and when accrual pauses or resumes. Rows are never changed: a later event is a new
 * version (a database trigger refuses UPDATE), so what an invoice or a packet once showed can always be read
 * back exactly. `evidence` holds what the result was read from: the baseline, the comparison frozen with it,
 * the checkpoints and the gates. Deleted only with the group (data deletion).
 */
export const testResults = pgTable(
  'test_results',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    windowId: uuid('window_id').notNull().references(() => testWindows.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    /** What made this version: closed, booked (an alternating-day test), reversed, paused, resumed. */
    cause: text('cause').notNull(),
    status: text('status').notNull(),
    verdict: text('verdict'),
    reason: text('reason'),
    method: text('method'),
    bookedCents: integer('booked_cents').notNull().default(0),
    lowCents: integer('low_cents'),
    pointCents: integer('point_cents'),
    calcVersion: text('calc_version'),
    dataRevisions: jsonb('data_revisions').$type<Record<string, number>>(),
    evidence: jsonb('evidence').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [unique('test_results_window_version').on(t.windowId, t.version), index('test_results_org_idx').on(t.orgId, t.createdAt)],
);

export const checkpoints = pgTable(
  'checkpoints',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    windowId: uuid('window_id').notNull().references(() => testWindows.id, { onDelete: 'cascade' }),
    day: integer('day').notNull(),
    weekEnd: text('week_end').notNull(),
    observed: doublePrecision('observed').notNull(),
    controlDelta: doublePrecision('control_delta'),
    services: integer('services').notNull(),
    recordedAt: at('recorded_at').notNull().defaultNow(),
  },
  (t) => [unique('checkpoints_window_day').on(t.windowId, t.day)],
);

/** Every scheduled job run, per org: what ran, when, and what it found. */
export const jobRuns = pgTable(
  'job_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    job: text('job').notNull(),
    orgId: uuid('org_id').references(() => orgs.id, { onDelete: 'cascade' }),
    trigger: text('trigger').notNull().default('schedule'),
    startedAt: at('started_at').notNull().defaultNow(),
    finishedAt: at('finished_at'),
    ok: boolean('ok'),
    detail: jsonb('detail'),
  },
  (t) => [index('job_runs_org_idx').on(t.orgId, t.startedAt)],
);

/**
 * The job queue (server/job-queue.ts). The schedule adds one row per job and
 * group; a worker takes a row with a lease, and a run that crashed or timed
 * out is taken again after the lease. `job_runs` stays the log of what each
 * run found; this table is what is waiting, running, retrying or given up.
 * `org_id` is null for a job that is one pass over every group (cleanup, training).
 */
export const jobQueue = pgTable(
  'job_queue',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    job: text('job').notNull(),
    orgId: uuid('org_id').references(() => orgs.id, { onDelete: 'cascade' }),
    /** The same job for the same group and period is one row. */
    key: text('key').notNull(),
    trigger: text('trigger').notNull().default('schedule'),
    /** queued, running, done, failed (waiting for its next try, or a Run now that failed), dead. */
    status: text('status').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(1),
    leaseOwner: text('lease_owner'),
    leaseUntil: at('lease_until'),
    nextAt: at('next_at'),
    /** Plain words, one of a fixed set of sentences: never a provider's message. */
    error: text('error'),
    createdAt: at('created_at').notNull().defaultNow(),
    startedAt: at('started_at'),
    finishedAt: at('finished_at'),
  },
  (t) => [unique('job_queue_key').on(t.key), index('job_queue_due_idx').on(t.status, t.nextAt), index('job_queue_org_idx').on(t.orgId, t.status)],
);

/**
 * What Covercast issued (release record B8.1): one row for a room, the day forecast and the room's local day it
 * was issued on. Written once by the nightly pass (server/forecast-issued.ts), never from a page read and never
 * for a sample group or a room still on the sample's days; the forecast columns are never changed afterwards.
 * Once the day is in the room's data the scorer fills the `actual_*`, `*_error` (forecast less actual) and
 * `*_inside` (the actual fell inside the 80% range) columns. The live record reads scored rows only.
 * `horizon` is the engine's: days past the last day of data the forecast was made from (`data_through`).
 */
export const forecastIssues = pgTable(
  'forecast_issues',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull(),
    targetDay: date('target_day').notNull(),
    issueDay: date('issue_day').notNull(),
    issuedAt: at('issued_at').notNull().defaultNow(),
    dataThrough: date('data_through').notNull(),
    horizon: integer('horizon').notNull(),
    /** Where the room's days came from: 'toast' or 'manual'. Never 'sample'. */
    source: text('source').notNull(),
    /** The engine version, and the model that made the covers forecast (sales always run on v1). */
    engine: text('engine').notNull(),
    model: text('model').notNull(),
    /** A holiday or an event moved (or could have moved) the day: left out of the range's hit rate, as in the backtest. */
    special: boolean('special').notNull().default(false),
    covers: doublePrecision('covers'),
    coversLow: doublePrecision('covers_low'),
    coversHigh: doublePrecision('covers_high'),
    /** The range came from this room's own misses at this horizon (false: too few yet, or widened for an unlearned day). */
    coversCalibrated: boolean('covers_calibrated').notNull().default(false),
    net: doublePrecision('net'),
    netLow: doublePrecision('net_low'),
    netHigh: doublePrecision('net_high'),
    netCalibrated: boolean('net_calibrated').notNull().default(false),
    /** A fingerprint of everything the forecast read (days, hours, signals, model, prior). Not reversible. */
    inputsHash: text('inputs_hash').notNull(),
    actualCovers: doublePrecision('actual_covers'),
    actualNet: doublePrecision('actual_net'),
    coversError: doublePrecision('covers_error'),
    netError: doublePrecision('net_error'),
    coversInside: boolean('covers_inside'),
    netInside: boolean('net_inside'),
    scoredAt: at('scored_at'),
  },
  (t) => [
    unique('forecast_issues_once').on(t.orgId, t.roomId, t.targetDay, t.issueDay),
    index('forecast_issues_room_idx').on(t.orgId, t.roomId, t.horizon, t.targetDay),
  ],
);

/** The nightly detection's latest output per room (levers, findings, the week). */
export const snapshots = pgTable(
  'snapshots',
  {
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull(),
    kind: text('kind').notNull(),
    data: jsonb('data').notNull(),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.roomId, t.kind] })],
);

/** A guided write-back: an approved change the manager makes in another
 * system, ticks off here, and the next data upload confirms where it can. */
export const taskStatus = pgEnum('task_status', ['open', 'done', 'verified', 'mismatch', 'cancelled']);
export const tasks = pgTable(
  'tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull(),
    approvalId: text('approval_id').notNull(),
    title: text('title').notNull(),
    system: text('system').notNull(),
    steps: jsonb('steps').$type<string[]>().notNull(),
    expect: jsonb('expect').notNull(),
    status: taskStatus('status').notNull().default('open'),
    note: text('note'),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    doneBy: text('done_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: at('created_at').notNull().defaultNow(),
    doneAt: at('done_at'),
    checkedAt: at('checked_at'),
    /** What the recommendation rested on when it was approved (forecast, schedule, guardrails, estimate), built on the server. Null for tasks that predate it. */
    evidence: jsonb('evidence'),
    /** What the data later showed (clock-ins, observed difference, guardrail result). Null until there is something to show. */
    outcome: jsonb('outcome'),
    /** Counts every change a person would see (status, owner, due, steps, evidence): a save sent from an older number is refused (server/task-events.ts). A row written before this, or by code that does not count, reads 1. */
    version: integer('version').notNull().default(1),
    /** The account that owns the task, when one does. Null: read from the meeting action it came from (server/task-events.ts `ownerDue`). */
    ownerId: text('owner_id').references(() => users.id, { onDelete: 'set null' }),
    /** The day it is due, when it has one. Null: read from the meeting action it came from. */
    dueOn: date('due_on'),
    /**
     * The finding this task is the work of, when it is one (server/tasks.ts `workOf`), written when the task is made
     * and never after: how a meeting action for the same finding finds its tasks under any approval id, also the ones
     * outside the finding families (`void-reason`, `delivery-markup`, `today:ot`). Null: not a finding's task, or made
     * before the column (migration 0024, no backfill), where the id's family says it (server/task-events.ts `findingOfTask`).
     */
    findingId: text('finding_id'),
  },
  (t) => [index('tasks_org_status_idx').on(t.orgId, t.status)],
);

/** In-app notifications: what changed that someone should know (a test
 * closed, a guardrail reversed a result, a change didn't show up in the data). */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id'),
    kind: text('kind').notNull(),
    severity: text('severity').notNull().default('info'),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    link: text('link'),
    dedupe: text('dedupe'),
    /** For one person only (a card handed to them); null means everyone who can see the room. */
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [index('notifications_org_idx').on(t.orgId, t.createdAt), unique('notifications_dedupe').on(t.orgId, t.dedupe)],
);

export const notificationReads = pgTable(
  'notification_reads',
  {
    notificationId: uuid('notification_id').notNull().references(() => notifications.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.notificationId, t.userId] })],
);

/** Every email or text Coversight would send, and whether it went: queued,
 * sent, held (quiet hours), draft (no address: the operator sends it), skipped
 * (no provider configured) or failed. */
export const outbox = pgTable(
  'outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    notificationId: uuid('notification_id').references(() => notifications.id, { onDelete: 'set null' }),
    channel: text('channel').notNull(),
    kind: text('kind').notNull(),
    toAddress: text('to_address'),
    toUserId: text('to_user_id').references(() => users.id, { onDelete: 'set null' }),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    status: text('status').notNull().default('queued'),
    providerId: text('provider_id'),
    error: text('error'),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: at('created_at').notNull().defaultNow(),
    sentAt: at('sent_at'),
  },
  (t) => [index('outbox_status_idx').on(t.status, t.createdAt), index('outbox_org_idx').on(t.orgId, t.createdAt)],
);

/** An invite link to join an org as owner, GM (with rooms) or admin. Only a
 * hash of the token is stored; the link is shown once. */
export const invites = pgTable(
  'invites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    role: memberRole('role').notNull(),
    rooms: jsonb('rooms').$type<string[] | null>(),
    email: text('email'),
    tokenHash: text('token_hash').notNull().unique(),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: at('created_at').notNull().defaultNow(),
    expiresAt: at('expires_at').notNull(),
    acceptedBy: text('accepted_by').references(() => users.id, { onDelete: 'set null' }),
    acceptedAt: at('accepted_at'),
    revokedAt: at('revoked_at'),
  },
  (t) => [index('invites_org_idx').on(t.orgId)],
);

/** A month's invoice: subscription + fee on reconciled (verified, lower-bound)
 * savings − credits. Drafts recalculate; a final invoice is frozen. */
export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    period: text('period').notNull(),
    status: text('status').notNull().default('draft'),
    lines: jsonb('lines').notNull(),
    accruals: jsonb('accruals').notNull(),
    pricing: jsonb('pricing').notNull(),
    reconciledCents: integer('reconciled_cents').notNull(),
    totalCents: integer('total_cents').notNull(),
    stripeInvoiceId: text('stripe_invoice_id'),
    stripeUrl: text('stripe_url'),
    // Stripe delivery, separate from finalizing: a final invoice is final
    // whether or not Stripe has it. none (no Stripe) | pending | sent | failed.
    delivery: text('delivery').notNull().default('none'),
    deliveryAttempts: integer('delivery_attempts').notNull().default(0),
    deliveryError: text('delivery_error'),
    // When the next attempt may run; also a 10-minute lease while one is running.
    nextDeliveryAt: at('next_delivery_at'),
    // Which Stripe objects exist already, so a retry resumes rather than repeats.
    deliveryProgress: jsonb('delivery_progress').notNull().default({}),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
    finalizedAt: at('finalized_at'),
    finalizedBy: text('finalized_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => [unique('invoices_org_period').on(t.orgId, t.period)],
);

/**
 * The ledger (release record B6.1): one row per line of every final invoice, written in the transaction that
 * finalizes it and never changed afterwards (a trigger refuses UPDATE and DELETE, as on test_results). A credit
 * returns the fee one reversed result was billed in one month, and the partial unique index means it can be
 * applied once only, whichever invoice or run tries again. Balances come from one function
 * (server/ledger.ts ledgerBalance), never from summing invoice JSON by hand.
 */
export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    invoiceId: uuid('invoice_id').notNull().references(() => invoices.id, { onDelete: 'cascade' }),
    /** The month of the invoice the line is on. */
    period: text('period').notNull(),
    /** subscription | fee | credit */
    kind: text('kind').notNull(),
    /** The line's place on its invoice: with invoice_id, one entry per line. */
    line: integer('line').notNull(),
    windowId: uuid('window_id'),
    /** A credit's month: the earlier invoice whose fee it returns. */
    sourcePeriod: text('source_period'),
    cents: integer('cents').notNull(),
    label: text('label').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('ledger_entries_invoice_line').on(t.invoiceId, t.line),
    uniqueIndex('ledger_entries_credit_once').on(t.windowId, t.sourcePeriod).where(sql`${t.kind} = 'credit'`),
    index('ledger_entries_org_idx').on(t.orgId, t.period),
  ],
);

/** A group's Toast API credentials: the secret is sealed with CREDENTIALS_KEY
 * (AES-256-GCM) and never returned or exported. One per group. */
export const toastConnections = pgTable('toast_connections', {
  orgId: uuid('org_id').primaryKey().references(() => orgs.id, { onDelete: 'cascade' }),
  host: text('host').notNull(),
  clientId: text('client_id').notNull(),
  secretSealed: text('secret_sealed').notNull(),
  /** tz and closeoutHour come from Toast's restaurant record (general.timeZone, general.closeoutHour); jsonb, so no migration. */
  restaurants: jsonb('restaurants').$type<{ guid: string; roomId: string; name: string; tz?: string; closeoutHour?: number }[]>().notNull(),
  status: text('status').notNull().default('connected'),
  lastError: text('last_error'),
  checkedAt: at('checked_at').notNull().defaultNow(),
  /** The live sync: 'off' until the first run, then 'backfilling' → 'live', or 'failing'. */
  syncState: text('sync_state').notNull().default('off'),
  syncedAt: at('synced_at'),
  /** Per room: days held, days still to backfill, newest business day, rows last pulled. */
  syncDetail: jsonb('sync_detail').$type<Record<string, { days: number; missing: number; newest: string | null; orders: number; shifts: number }>>(),
  createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: at('created_at').notNull().defaultNow(),
});

/**
 * One business day of a room's POS data, already mapped to Toast export rows
 * (lib/data/toast-api.js). The sync fills missing days and refreshes the last
 * two (late tips, voids and clock-outs land after close); the summary every
 * figure reads is rebuilt from these rows, the same way an upload is.
 */
export const posDays = pgTable(
  'pos_days',
  {
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull(),
    day: text('day').notNull(),
    source: text('source').notNull().default('toast-api'),
    items: jsonb('items').$type<Record<string, string>[]>().notNull(),
    orders: jsonb('orders').$type<Record<string, string>[]>().notNull(),
    time: jsonb('time').$type<Record<string, string>[]>().notNull(),
    payments: jsonb('payments').$type<Record<string, string>[]>().notNull(),
    fetchedAt: at('fetched_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.roomId, t.day] })],
);

/**
 * A Google Sheet or Dropbox file kept linked to a room: re-read every
 * morning, each picked tab validated and committed like a hand upload
 * (server/links.ts).
 */
export const linkedSources = pgTable(
  'linked_sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull(),
    url: text('url').notNull(),
    picks: jsonb('picks').$type<{ source: string; kind: string }[]>().notNull(),
    pulledAt: at('pulled_at'),
    lastError: text('last_error'),
    lastResult: jsonb('last_result'),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [index('linked_sources_org_idx').on(t.orgId)],
);

/* ---------------------------------------------------------------- the crew */
/** One run of the agent crew for a group: what started it and what came of it. */
export const agentCycles = pgTable(
  'agent_cycles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    trigger: text('trigger').notNull(),
    startedAt: at('started_at').notNull().defaultNow(),
    finishedAt: at('finished_at'),
    summary: jsonb('summary'),
  },
  (t) => [index('agent_cycles_org_idx').on(t.orgId, t.startedAt)],
);

/** Each handoff on the crew's bus: who raised it, who it went to. */
export const agentEvents = pgTable(
  'agent_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    cycleId: uuid('cycle_id').notNull().references(() => agentCycles.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    type: text('type').notNull(),
    from: text('from_agent').notNull(),
    to: jsonb('to_agents').$type<string[]>().notNull(),
    roomId: text('room_id'),
    payload: jsonb('payload').notNull(),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [index('agent_events_cycle_idx').on(t.cycleId, t.seq)],
);

/** One agent handling one event: what it applied, what policy refused. */
export const agentRuns = pgTable(
  'agent_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    cycleId: uuid('cycle_id').notNull().references(() => agentCycles.id, { onDelete: 'cascade' }),
    agent: text('agent').notNull(),
    trigger: text('trigger').notNull(),
    roomId: text('room_id'),
    ms: integer('ms').notNull(),
    ok: boolean('ok').notNull(),
    error: text('error'),
    applied: jsonb('applied').notNull(),
    refused: jsonb('refused').notNull(),
    notes: jsonb('notes').$type<string[]>().notNull(),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [index('agent_runs_org_agent_idx').on(t.orgId, t.agent, t.at)],
);

/** What the crew puts in front of a person. One row per key; a decision is final for 14 days. */
export const agentProposals = pgTable(
  'agent_proposals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    agent: text('agent').notNull(),
    kind: text('kind').notNull(),
    roomId: text('room_id'),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    needs: text('needs').notNull().default('human'),
    payload: jsonb('payload').notNull(),
    status: text('status').notNull().default('open'),
    decidedBy: text('decided_by'),
    decidedAt: at('decided_at'),
    note: text('note'),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [unique('agent_proposals_org_key').on(t.orgId, t.key), index('agent_proposals_org_status_idx').on(t.orgId, t.status)],
);

/** Weekly meeting (page: meeting). One row per meeting; a live one holds the
 * in-progress state server-side, editable by one person at a time (editorId
 * holds the lease until lockedUntil). Finalized ones are the room's record. */
export const meetingSessions = pgTable(
  'meeting_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull(),
    week: text('week').notNull(),
    status: text('status').notNull().default('live'),
    agendaVersion: text('agenda_version').notNull(),
    dataThrough: text('data_through'),
    agenda: jsonb('agenda').notNull(),
    state: jsonb('state').notNull(),
    record: jsonb('record'),
    version: integer('version').notNull().default(1),
    editorId: text('editor_id').references(() => users.id, { onDelete: 'set null' }),
    lockedUntil: at('locked_until'),
    startedBy: text('started_by').references(() => users.id, { onDelete: 'set null' }),
    startedAt: at('started_at').notNull().defaultNow(),
    endedAt: at('ended_at'),
    ...timestamps,
  },
  (t) => [
    index('meeting_sessions_org_room_idx').on(t.orgId, t.roomId, t.startedAt),
    uniqueIndex('meeting_sessions_one_live').on(t.orgId, t.roomId).where(sql`status = 'live'`),
  ],
);

/** Weekly meeting actions: what a meeting decided, with an owner, a due date and
 * a definition of done. One live (open or deferred) action per room and source,
 * so restarting a meeting or deciding again updates instead of duplicating. */
export const meetingActions = pgTable(
  'meeting_actions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull(),
    meetingId: uuid('meeting_id').references(() => meetingSessions.id, { onDelete: 'set null' }),
    sourceKey: text('source_key').notNull(),
    findingId: text('finding_id'),
    title: text('title').notNull(),
    owner: text('owner').notNull().default(''),
    due: text('due').notNull(),
    priority: text('priority').notNull().default('normal'),
    doneWhen: text('done_when').notNull().default(''),
    approval: text('approval').notNull().default(''),
    status: text('status').notNull().default('open'),
    reason: text('reason'),
    history: jsonb('history').notNull().default(sql`'[]'::jsonb`),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    closedAt: at('closed_at'),
    ...timestamps,
    /** Counts every change to the action, as `tasks.version` does. */
    version: integer('version').notNull().default(1),
    /** The account behind `owner`, when the typed name is exactly one member of the group who has the room. Null: only the typed name is known. */
    ownerId: text('owner_id').references(() => users.id, { onDelete: 'set null' }),
    /** `due` as a date, written with it. Null (a row from before this): read `due`. */
    dueOn: date('due_on'),
  },
  (t) => [
    index('meeting_actions_org_room_idx').on(t.orgId, t.roomId, t.status),
    uniqueIndex('meeting_actions_one_live').on(t.orgId, t.roomId, t.sourceKey).where(sql`status in ('open', 'deferred')`),
  ],
);

/**
 * The history of a task or a meeting action: one row per thing that changed (created, owner, due, status, steps,
 * evidence), with who changed it, when, from what and to what, and the row's version after the change. Written in
 * the transaction that makes the change (server/task-events.ts), never edited. Exactly one of `taskId` and
 * `meetingActionId` is set. No words of the task are stored here (a title can name a person): only what moved.
 */
export const taskEvents = pgTable(
  'task_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull(),
    taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'cascade' }),
    meetingActionId: uuid('meeting_action_id').references(() => meetingActions.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    event: text('event').notNull(),
    from: jsonb('from'),
    to: jsonb('to'),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    /** 'person', or 'system' for the nightly check, a hand-over and anything else nobody pressed. */
    actor: text('actor').notNull().default('person'),
    /** The change came from a browser that sent no version (a tab from before versions): accepted, and marked. */
    unversioned: boolean('unversioned').notNull().default(false),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [
    index('task_events_task_idx').on(t.taskId, t.at),
    index('task_events_action_idx').on(t.meetingActionId, t.at),
    check('task_events_one_subject', sql`(${t.taskId} is null) <> (${t.meetingActionId} is null)`),
  ],
);

// ── Daily detail page ────────────────────────────────────────────────────────
/**
 * One business day of a room, summarised for the Daily detail page by
 * lib/data/page/daily.js summarizeDays(): sales, covers, hours, dishes. Built
 * from the sync's pos_days ('toast-api', rebuilt when a day is re-pulled) or
 * from Toast exports dropped on the page ('toast-export'). A synced day always
 * wins over an uploaded one. Kept two years, longer than pos_days, so every
 * day has a year-before to compare against.
 */
export const dailyDays = pgTable(
  'daily_days',
  {
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull(),
    day: text('day').notNull(),
    source: text('source').notNull(),
    summary: jsonb('summary').notNull(),
    /** False while the day was still trading (or not fully synced) when it was read. */
    complete: boolean('complete').notNull().default(true),
    /** An uploaded day's checks, for drill-down (a synced day's stay in pos_days). */
    checks: jsonb('checks'),
    /** lib/data/page/daily.js CALC_VERSION the summary was built with. */
    version: text('version').notNull().default(''),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    builtAt: at('built_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.roomId, t.day] })],
);

/** What happened on a day, in a manager's words ("rain", "private event"), one per room and day. */
export const dailyNotes = pgTable(
  'daily_notes',
  {
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull(),
    day: text('day').notNull(),
    text: text('text').notNull(),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    author: text('author').notNull().default(''),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.roomId, t.day] })],
);

export const orgRelations = relations(orgs, ({ many }) => ({ rooms: many(rooms), memberships: many(memberships) }));


/**
 * Tonight, as it happens: one room's covers per 15-minute slot so far today,
 * pulled from Toast during service (server/live.ts), and the comparable
 * night built from the same weekday in pos_days. Kept separate from pos_days
 * so a mid-service pull never overwrites the nightly sync's full day.
 */
export const serviceLive = pgTable(
  'service_live',
  {
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull(),
    day: text('day').notNull(),
    /** Covers per 15-minute slot from 5 pm, pulled from Toast. Empty until a pull succeeds. */
    slots: jsonb('slots').$type<number[]>().notNull().default(sql`'[]'::jsonb`),
    orders: integer('orders').notNull().default(0),
    /** Servers scheduled per slot from 7shifts, when connected. */
    staff: jsonb('staff').$type<number[] | null>(),
    /** What a manager entered by hand when a feed is missing or down: covers so far and servers on, as of a time. */
    manual: jsonb('manual').$type<{ covers?: number; servers?: number; at: string; by?: string } | null>(),
    pulledAt: at('pulled_at'),
    staffAt: at('staff_at'),
    error: text('error'),
    staffError: text('staff_error'),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.roomId, t.day] })],
);

/** 7shifts: a read-only access token, sealed like Toast's secret, and which 7shifts location is which room. */
export const staffConnections = pgTable('staff_connections', {
  orgId: uuid('org_id').primaryKey().references(() => orgs.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull().default('7shifts'),
  companyId: text('company_id').notNull(),
  tokenSealed: text('token_sealed').notNull(),
  locations: jsonb('locations').$type<{ locationId: string; roomId: string; name: string }[]>().notNull(),
  /** Which 7shifts roles count as servers on the floor. Empty means every role. */
  serverRoles: jsonb('server_roles').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  status: text('status').notNull().default('connected'),
  lastError: text('last_error'),
  checkedAt: at('checked_at').notNull().defaultNow(),
  createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: at('created_at').notNull().defaultNow(),
});

// ── Sign-in security ────────────────────────────────────────────────────────
/** A group's sign-in rules, set by an owner. No row means the defaults. */
export const orgSecurity = pgTable('org_security', {
  orgId: uuid('org_id').primaryKey().references(() => orgs.id, { onDelete: 'cascade' }),
  /** Who must use two-step sign-in: nobody, owners and admins, or everyone. */
  twoStep: text('two_step').$type<'off' | 'admins' | 'everyone'>().notNull().default('off'),
  /** Everyone but owners must come in through the group's company sign-in. */
  ssoOnly: boolean('sso_only').notNull().default(false),
  /** A colleague who signs in through the company with no invite: wait for one, or join as this role. */
  ssoJoin: text('sso_join').$type<'invite' | 'floor' | 'gm'>().notNull().default('invite'),
  /** The longest a session here may last, in hours. */
  sessionHours: integer('session_hours').notNull().default(720),
  updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
  ...timestamps,
});

/**
 * The security log: sign-ins, failures, recovery, devices, two-step and policy
 * changes. Never a code, link, password, token or secret. `orgId` is set for
 * group-level events (a policy change); account events carry the person only.
 */
export const securityEvents = pgTable(
  'security_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    orgId: uuid('org_id').references(() => orgs.id, { onDelete: 'cascade' }),
    action: text('action').notNull(),
    method: text('method'),
    /** A short device name ("Chrome on Mac"), never the full user-agent string. */
    device: text('device'),
    ip: text('ip'),
    detail: jsonb('detail').$type<Record<string, string | number | boolean | null>>(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [index('security_events_user_idx').on(t.userId, t.createdAt), index('security_events_org_idx').on(t.orgId, t.createdAt)],
);


// ── Storage for real restaurants (docs/STORAGE.md) ──────────────────────────
// Three layers, truth flowing one way: what a source sent (raw_payloads),
// the standard rows read from it (std_*), and the model's inputs built from
// those through the same readers as before. All additive: nothing above
// reads these tables, so the schema can land before the code that writes them.
// Kept 7 years (lib/data/storage-policy.js KEEP.originalYears).

const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => 'bytea',
  toDriver: (v) => v,
  fromDriver: (v) => Buffer.from(v),
});

/** One pull, upload or link read: which lane, what came in, what was refused. The ingest log. */
export const ingestRuns = pgTable(
  'ingest_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id'),
    /** toast-api, toast-export, pos-file, 7shifts, link, upload, manual, recompute. */
    lane: text('lane').notNull(),
    status: text('status').notNull().default('running'),
    /** Business days this run touched. */
    days: jsonb('days').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** Rows written per table, and how many days were new, revised or unchanged. */
    counts: jsonb('counts').$type<Record<string, number>>().notNull().default(sql`'{}'::jsonb`),
    /** What was refused and why, in plain words (never the rows themselves). */
    rejected: jsonb('rejected').$type<{ day?: string; reason: string }[]>().notNull().default(sql`'[]'::jsonb`),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    startedAt: at('started_at').notNull().defaultNow(),
    finishedAt: at('finished_at'),
  },
  (t) => [index('ingest_runs_org_idx').on(t.orgId, t.startedAt)],
);

/**
 * Exactly what a source sent, gzip-compressed, never edited. The same bytes
 * twice are stored once (sha256). A day's standard rows can always be rebuilt
 * from here, which is what makes a booked result reproducible.
 */
export const rawPayloads = pgTable(
  'raw_payloads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull(),
    /** toast, square, clover, 7shifts, upload, link… */
    source: text('source').notNull(),
    /** What it is from that source: orders, time-entries, shifts, file… */
    kind: text('kind').notNull(),
    /** The business day it covers, when it covers one. */
    day: text('day'),
    sha256: text('sha256').notNull(),
    contentType: text('content_type').notNull().default('application/json'),
    /** Uncompressed size in bytes. */
    bytes: integer('bytes').notNull(),
    body: bytea('body').notNull(),
    runId: uuid('run_id').references(() => ingestRuns.id, { onDelete: 'set null' }),
    receivedAt: at('received_at').notNull().defaultNow(),
    /** The last time a source sent these same bytes again. A payload with no business day (reference lists) is kept 7 years from here, not from its first arrival. */
    lastSeenAt: at('last_seen_at').notNull().defaultNow(),
  },
  // Per business day: two days that happen to send the same bytes (an empty day) each keep their own row, so
  // pruning one day never removes what another day was built from.
  (t) => [unique('raw_payloads_org_sha').on(t.orgId, t.roomId, t.source, t.kind, t.day, t.sha256).nullsNotDistinct(), index('raw_payloads_org_day_idx').on(t.orgId, t.roomId, t.day)],
);

/**
 * One business day of one source, as standard rows, by revision. A re-pull
 * that reads the same is no new revision; one that differs (a late void, a
 * tip adjusted) is revision n+1, and the earlier one stays readable, so a
 * result can say exactly which revision of each day it was built on.
 */
export const stdDays = pgTable(
  'std_days',
  {
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull(),
    source: text('source').notNull(),
    day: text('day').notNull(),
    revision: integer('revision').notNull(),
    /** The standard reader's version (lib/data/standard.js STD_VERSION) and the POS record's (pos-1). */
    version: text('version').notNull(),
    /** Fingerprint of the standard rows: a re-pull with the same one is not a new revision. */
    sha256: text('sha256').notNull(),
    rawIds: jsonb('raw_ids').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** The day's totals in cents, for checks against the POS's own reports. */
    totals: jsonb('totals').notNull(),
    /** What this source could not say (guests, overtime…). */
    gaps: jsonb('gaps').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** The day's name directory (reference → display name). Kept apart from the rows, which hold references only; never pooled or shared. */
    people: jsonb('people').$type<Record<string, string>>(),
    runId: uuid('run_id').references(() => ingestRuns.id, { onDelete: 'set null' }),
    builtAt: at('built_at').notNull().defaultNow(),
    /** When the weekly recompute last rebuilt this day from its original and compared it. Null: never yet. */
    checkedAt: at('checked_at'),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.roomId, t.source, t.day, t.revision] })],
);

const stdKey = {
  orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
  roomId: text('room_id').notNull(),
  source: text('source').notNull(),
  day: text('day').notNull(),
  revision: integer('revision').notNull(),
};

/** A check (order): money in whole cents. People are references only; names live in the room's directory. */
export const stdChecks = pgTable(
  'std_checks',
  {
    ...stdKey,
    checkId: text('check_id').notNull(),
    openedAt: at('opened_at'),
    closedAt: at('closed_at'),
    paidAt: at('paid_at'),
    channel: text('channel').notNull(),
    diningOption: text('dining_option'),
    /** Null when the POS gave no guest count. */
    guests: integer('guests'),
    netCents: integer('net_cents').notNull(),
    taxCents: integer('tax_cents').notNull(),
    tipsCents: integer('tips_cents').notNull(),
    discountCents: integer('discount_cents').notNull(),
    voidCents: integer('void_cents').notNull(),
    compCents: integer('comp_cents').notNull(),
    voided: boolean('voided').notNull().default(false),
    serverRef: text('server_ref'),
    tableRef: text('table_ref'),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.roomId, t.source, t.day, t.revision, t.checkId] })],
);

/** A line on a check: the dish, its quantity and money; modifiers as given. */
export const stdLines = pgTable(
  'std_lines',
  {
    ...stdKey,
    checkId: text('check_id').notNull(),
    lineNo: integer('line_no').notNull(),
    name: text('name').notNull(),
    category: text('category'),
    menuGroup: text('menu_group'),
    qty: doublePrecision('qty').notNull(),
    netCents: integer('net_cents').notNull(),
    grossCents: integer('gross_cents'),
    voided: boolean('voided').notNull().default(false),
    orderedAt: at('ordered_at'),
    sentAt: at('sent_at'),
    modifiers: jsonb('modifiers'),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.roomId, t.source, t.day, t.revision, t.checkId, t.lineNo] }), index('std_lines_name_idx').on(t.orgId, t.roomId, t.name)],
);

/** A payment on a check, with any refund. */
export const stdPayments = pgTable(
  'std_payments',
  {
    ...stdKey,
    checkId: text('check_id').notNull(),
    paymentId: text('payment_id').notNull(),
    paidAt: at('paid_at'),
    refundCents: integer('refund_cents').notNull().default(0),
    refundedAt: at('refunded_at'),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.roomId, t.source, t.day, t.revision, t.checkId, t.paymentId] })],
);

/** A shift: worked (a clock-in from the POS or 7shifts) or scheduled (7shifts or the schedule entered by hand). */
export const stdShifts = pgTable(
  'std_shifts',
  {
    ...stdKey,
    /** worked | scheduled */
    kind: text('kind').notNull(),
    shiftNo: integer('shift_no').notNull(),
    employeeRef: text('employee_ref'),
    role: text('role'),
    startAt: at('start_at'),
    endAt: at('end_at'),
    hours: doublePrecision('hours').notNull().default(0),
    /** Null when the source does not split overtime from regular hours. */
    regularHours: doublePrecision('regular_hours'),
    overtimeHours: doublePrecision('overtime_hours'),
    rateCents: integer('rate_cents'),
    wageCents: integer('wage_cents'),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.roomId, t.source, t.day, t.revision, t.kind, t.shiftNo] })],
);

/**
 * A supplier invoice line, from the deliveries or invoices entered on the Data
 * page (or a supplier feed later). Kept per entry, so "what did we pay for
 * salmon each week" is one query. The same line entered twice is caught by its fingerprint.
 */
export const stdInvoiceLines = pgTable(
  'std_invoice_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull(),
    /** deliveries | invoices (period prices) | a feed name. */
    source: text('source').notNull(),
    /** The entry it came from; null for a feed. */
    inputId: uuid('input_id').references(() => inputs.id, { onDelete: 'set null' }),
    rawId: uuid('raw_id').references(() => rawPayloads.id, { onDelete: 'set null' }),
    day: text('day'),
    invoiceRef: text('invoice_ref'),
    vendor: text('vendor'),
    item: text('item').notNull(),
    unit: text('unit'),
    billedQty: doublePrecision('billed_qty').notNull(),
    receivedQty: doublePrecision('received_qty'),
    unitCents: integer('unit_cents').notNull(),
    totalCents: integer('total_cents').notNull(),
    fingerprint: text('fingerprint').notNull(),
    /** False once a later entry replaced this one (an undo or a newer save). */
    current: boolean('current').notNull().default(true),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [index('std_invoice_lines_org_item_idx').on(t.orgId, t.roomId, t.item), index('std_invoice_lines_fp_idx').on(t.orgId, t.roomId, t.fingerprint)],
);

/** An inventory count line, per entry. */
export const stdCountLines = pgTable(
  'std_count_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    roomId: text('room_id').notNull(),
    inputId: uuid('input_id').references(() => inputs.id, { onDelete: 'set null' }),
    day: text('day'),
    item: text('item').notNull(),
    unit: text('unit'),
    onHand: doublePrecision('on_hand').notNull(),
    opening: doublePrecision('opening'),
    received: doublePrecision('received'),
    expected: doublePrecision('expected'),
    unitCents: integer('unit_cents'),
    current: boolean('current').notNull().default(true),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [index('std_count_lines_org_item_idx').on(t.orgId, t.roomId, t.item)],
);

/**
 * Every time a group's data left Coversight for an outside service (server/egress.ts): who got it, what for,
 * how big, and a fingerprint of what was sent. Never the content. Locked: rows are never changed. Kept two years.
 */
export const dataEgress = pgTable(
  'data_egress',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    /** A key of PROVIDERS (lib/data/governance.js). */
    provider: text('provider').notNull(),
    purpose: text('purpose').notNull(),
    bytes: integer('bytes').notNull().default(0),
    sha256: text('sha256').notNull(),
    ok: boolean('ok').notNull(),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [index('data_egress_org_idx').on(t.orgId, t.at)],
);

/**
 * The nightly seal over a group's history (server/seal.ts): a fingerprint of every history row written up to
 * `upTo`, chained to the seal before it. A row changed, added late or removed afterwards no longer matches its
 * seal. Locked: a seal is never changed, and goes only with the group.
 */
export const auditSeals = pgTable(
  'audit_seals',
  {
    orgId: uuid('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    fromAt: at('from_at').notNull(),
    upTo: at('up_to').notNull(),
    /** Rows sealed, by table. */
    counts: jsonb('counts').$type<Record<string, number>>().notNull(),
    sha256: text('sha256').notNull(),
    prevSha256: text('prev_sha256').notNull(),
    madeAt: at('made_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.seq] })],
);

export const schema = { twoFactors, passkeys, ssoProviders, orgSecurity, securityEvents, users, sessions, accounts, verifications, orgs, memberships, rooms, roomData, inputs, actions, auditLog, memberRole, windowStatus, testWindows, checkpoints, jobRuns, jobQueue, forecastIssues, snapshots, taskStatus, tasks, notifications, notificationReads, outbox, invites, invoices, toastConnections, posDays, linkedSources, agentCycles, agentEvents, agentRuns, agentProposals, meetingSessions, meetingActions, taskEvents, serviceLive, staffConnections, ingestRuns, rawPayloads, stdDays, stdChecks, stdLines, stdPayments, stdShifts, stdInvoiceLines, stdCountLines, dataEgress, auditSeals };
