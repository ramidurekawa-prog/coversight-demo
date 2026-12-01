// `pnpm db:migrate`: apply server/db/migrations to DATABASE_URL. Vercel runs it
// in the build (package.json "vercel-build") so a deploy never serves code
// ahead of its schema. Only a production deploy migrates: Preview builds share
// production's database, so they are refused here (server/db/migrate-guard.js).
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

import { migrateDecision } from './migrate-guard.js';

const decision = migrateDecision(process.env);
if (!decision.run) {
  console.log(decision.why);
  process.exit(0);
}
console.log(decision.why);
const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
await migrate(drizzle(sql), { migrationsFolder: new URL('./migrations', import.meta.url).pathname });
await sql.end();
console.log('Migrations applied.');
