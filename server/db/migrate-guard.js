// Whether `pnpm db:migrate` may change the database it was pointed at.
//
// Vercel runs it in every build (package.json "vercel-build"), and Preview
// builds share production's DATABASE_URL (confirmed by the founder,
// 2026-12-01). Without this, a pull request with a migration changed
// production the moment its preview built, before anyone reviewed or merged
// it. Only the production deploy migrates. A Preview with a database of its
// own opts in with MIGRATE_PREVIEW=1.

/**
 * @param {Record<string, string | undefined>} env
 * @returns {{ run: boolean, why: string }}
 */
export function migrateDecision(env) {
  if (!env.DATABASE_URL) return { run: false, why: 'DATABASE_URL not set: skipping migrations.' };
  const where = env.VERCEL_ENV;
  // Not on Vercel (a laptop, CI, a script): the person running it chose the database.
  if (!where) return { run: true, why: 'Applying migrations.' };
  if (where === 'production') return { run: true, why: 'Production deploy: applying migrations.' };
  if (env.MIGRATE_PREVIEW === '1') return { run: true, why: `Vercel ${where} build with MIGRATE_PREVIEW=1: applying migrations to this environment's own database.` };
  return { run: false, why: `Vercel ${where} build: migrations are NOT applied (only a production deploy changes the database). Set MIGRATE_PREVIEW=1 once this environment has a database of its own.` };
}
