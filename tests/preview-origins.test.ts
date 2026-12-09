// Sign-in on a Vercel preview: its own addresses are trusted there, and nowhere else.
import { describe, expect, it } from 'vitest';

import { previewOrigins } from '../server/auth';

describe('preview origins', () => {
  it('trusts the branch and deploy addresses on a preview only', () => {
    expect(previewOrigins({ VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: 'app-git-x.vercel.app', VERCEL_URL: 'app-abc123.vercel.app' }))
      .toEqual(['https://app-git-x.vercel.app', 'https://app-abc123.vercel.app']);
    expect(previewOrigins({ VERCEL_ENV: 'production', VERCEL_BRANCH_URL: 'app-git-main.vercel.app', VERCEL_URL: 'app-abc.vercel.app' })).toEqual([]);
    expect(previewOrigins({})).toEqual([]);
  });
});
