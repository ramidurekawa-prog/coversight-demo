// An org's dataset as the screens see it: base data plus every live input.
// Jobs and server routes use this so the server never computes a figure
// differently from the browser.
import { applyInputs } from '../lib/data/apply.js';
import type { Db } from './db/client';
import { loadBase, loadInputs } from './org';
import { reduceFor } from './people';

/**
 * `role`: pass the viewer's role whenever what is built from the dataset goes back to that viewer.
 * A role that may not see people then gets the dataset without anyone's rows, room totals kept
 * (server/people.ts). Jobs, checks and writes pass no role and read everything.
 */
export async function loadDataset(db: Db, orgId: string, roomScope: string[] | null = null, role: string | null = null) {
  const loaded = await loadBase(db, orgId, roomScope);
  if (!loaded) return null;
  // A scoped reader loads only its own rooms' entries.
  const { inputs } = await loadInputs(db, orgId, roomScope);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const seen = role == null ? { base: loaded.base, inputs } : reduceFor(loaded.base as any, inputs as any, role);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ds = applyInputs(seen.base as any, seen.inputs as any) as any;
  return { org: loaded.org, ds };
}
