import { describe, expect, it } from 'vitest';

import { PAGE_ACCESS } from '../lib/pages.js';
import { ROLES, can } from '../lib/auth/roles.js';
import { ACTION_KEYS, permissionFor } from '../server/actions';

/* A page a role may open must not be one whose main decision the server refuses it: the page access
   (lib/pages.js PAGE_ACCESS) agrees with who may save that page's key (server/actions.ts). */
const MAIN_KEY: Record<string, string> = { fences: 'fences', system: 'autonomy' };

describe('page access agrees with who the server lets save', () => {
  for (const [page, key] of Object.entries(MAIN_KEY)) {
    it(`${page} and its ${key} key`, () => {
      const spec = ACTION_KEYS[key as keyof typeof ACTION_KEYS] as { writers?: readonly string[] };
      const writers = spec.writers ?? ROLES.filter((r) => can(r, permissionFor(key) ?? ''));
      const openers = ROLES.filter((r) => can(r, PAGE_ACCESS[page as keyof typeof PAGE_ACCESS]));
      expect([...openers].sort()).toEqual([...writers].sort());
    });
  }
});
