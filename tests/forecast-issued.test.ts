// Release record B8.1 (5), finding F19: what Covercast issued is kept (one row a room, a forecast day and an issue
// day, written only by the nightly pass), and scored once the day is in the room's data. The live record comes from
// those scored rows alone and is Observed; the backtest beside it is unchanged.
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import type { Db } from '../server/db/client';
import { freshDb } from './helpers/db';

/** Rows of a raw query, on PGlite ({ rows }) and on postgres-js (the list itself). */
const rowsOf = <T,>(r: unknown): T[] => ((r as { rows?: T[] }).rows ?? (r as T[]));

describe('the table of issued forecasts', () => {
  let db: Db;
  beforeAll(async () => { db = await freshDb(); });

  it('is there after the migrations, with the columns an issue and its score need', async () => {
    const cols = await db.execute(sql`select column_name, is_nullable from information_schema.columns where table_name = 'forecast_issues'`);
    const by = Object.fromEntries(rowsOf<{ column_name: string; is_nullable: string }>(cols).map((c) => [c.column_name, c.is_nullable]));
    for (const c of ['org_id', 'room_id', 'target_day', 'issue_day', 'issued_at', 'data_through', 'horizon', 'source', 'engine', 'model', 'special', 'inputs_hash']) expect(by[c], c).toBe('NO');
    for (const c of ['covers', 'covers_low', 'covers_high', 'net', 'net_low', 'net_high', 'actual_covers', 'actual_net', 'covers_error', 'net_error', 'covers_inside', 'net_inside', 'scored_at']) expect(by[c], c).toBe('YES');
  });

  it('holds one row for a room, a forecast day and an issue day', async () => {
    const { id } = rowsOf<{ id: string }>(await db.execute(sql`insert into orgs (name, sample) values ('Harbor', false) returning id`))[0]!;
    const row = sql`insert into forecast_issues (org_id, room_id, target_day, issue_day, data_through, horizon, source, engine, model, inputs_hash) values (${id}, 'grill', '2026-11-18', '2026-11-18', '2026-11-17', 1, 'toast', 'covercast-1', 'v1', 'h')`;
    await db.execute(row);
    await expect(db.execute(row)).rejects.toThrow();
    // The same day issued the next morning is another row: each night's forecast is kept as it was made.
    await db.execute(sql`insert into forecast_issues (org_id, room_id, target_day, issue_day, data_through, horizon, source, engine, model, inputs_hash) values (${id}, 'grill', '2026-11-19', '2026-11-18', '2026-11-17', 2, 'toast', 'covercast-1', 'v1', 'h')`);
    // The rows go with the group.
    await db.execute(sql`delete from orgs where id = ${id}`);
    expect(rowsOf(await db.execute(sql`select 1 from forecast_issues`))).toHaveLength(0);
  });
});
