import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { resetAuth } from '../../server/auth';
import { setDb, type Db } from '../../server/db/client';
import { schema } from '../../server/db/schema';

const migrationsFolder = new URL('../../server/db/migrations', import.meta.url).pathname;

/**
 * A fresh Postgres with every migration applied, installed as the app's database.
 *
 * In memory (PGlite) by default. PGlite is one connection, so a query made
 * outside a transaction still runs inside it there; a real server would not
 * see the uncommitted rows. To check code that mixes the two, point
 * PG_FRESH_URL at a local PostgreSQL that may create databases and each call
 * makes its own:
 *   PG_FRESH_URL=postgres://user:pass@127.0.0.1:5432/postgres pnpm exec vitest run tests/provisioning.test.ts
 */
export async function freshDb(): Promise<Db> {
  const admin = process.env.PG_FRESH_URL;
  if (admin) {
    const { default: postgres } = await import('postgres');
    const pg = await import('drizzle-orm/postgres-js');
    const { migrate: migratePg } = await import('drizzle-orm/postgres-js/migrator');
    const name = `cv_test_${crypto.randomUUID().replace(/-/g, '')}`;
    const root = postgres(admin, { max: 1, onnotice: () => {} });
    await root.unsafe(`create database ${name}`);
    await root.end();
    const url = new URL(admin);
    url.pathname = `/${name}`;
    const db = pg.drizzle(postgres(url.toString(), { max: 3, prepare: false, onnotice: () => {} }), { schema });
    await migratePg(db, { migrationsFolder });
    setDb(db as unknown as Db);
    resetAuth();
    return db as unknown as Db;
  }
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder });
  setDb(db as unknown as Db);
  resetAuth();
  return db as unknown as Db;
}
