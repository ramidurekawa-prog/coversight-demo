// Preview builds share production's database, so a build must never migrate
// it unless it is the production deploy (release record F27). This fails if
// the guard is removed or the migrate script stops asking it.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { migrateDecision } from '../server/db/migrate-guard.js';

const url = 'postgres://example';

describe('who may migrate the database', () => {
  it('a production deploy does', () => {
    expect(migrateDecision({ DATABASE_URL: url, VERCEL_ENV: 'production' }).run).toBe(true);
  });

  it('a preview or development build on Vercel does not, even with the database URL set', () => {
    for (const VERCEL_ENV of ['preview', 'development', 'staging', 'anything-else']) {
      const d = migrateDecision({ DATABASE_URL: url, VERCEL_ENV });
      expect(d.run, VERCEL_ENV).toBe(false);
      expect(d.why).toMatch(/NOT applied/);
    }
  });

  it('a preview with a database of its own opts in, and only with exactly MIGRATE_PREVIEW=1', () => {
    expect(migrateDecision({ DATABASE_URL: url, VERCEL_ENV: 'preview', MIGRATE_PREVIEW: '1' }).run).toBe(true);
    expect(migrateDecision({ DATABASE_URL: url, VERCEL_ENV: 'preview', MIGRATE_PREVIEW: 'true' }).run).toBe(false);
    expect(migrateDecision({ DATABASE_URL: url, VERCEL_ENV: 'preview', MIGRATE_PREVIEW: '0' }).run).toBe(false);
  });

  it('off Vercel the person running it chose the database; with no database nothing runs', () => {
    expect(migrateDecision({ DATABASE_URL: url }).run).toBe(true);
    expect(migrateDecision({}).run).toBe(false);
    expect(migrateDecision({ VERCEL_ENV: 'production' }).run).toBe(false);
  });

  it('the migrate script asks the guard before it connects', () => {
    const src = readFileSync(new URL('../server/db/migrate.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/migrateDecision\(process\.env\)/);
    expect(src.indexOf('migrateDecision(process.env)')).toBeLessThan(src.indexOf('postgres('));
    expect(src).toMatch(/if \(!decision\.run\)[^\n]*\n[^\n]*\n\s*process\.exit\(0\)/);
  });
});
