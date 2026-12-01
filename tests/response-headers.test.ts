// Every API reply is one person's view of one group, so none may be stored by
// a browser, a proxy or the CDN (release record B2.3). This fails if the rule
// is removed, narrowed, or a route starts asking for caching on its own.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import nextConfig from '../next.config';

const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : [p]; });

describe('response headers', () => {
  it('every API route is private and never stored', async () => {
    const rules = await nextConfig.headers!();
    const api = rules.find((r) => r.source === '/api/:path*');
    expect(api?.headers).toContainEqual({ key: 'Cache-Control', value: 'private, no-store' });
  });

  it('every page says its type is final and sends only the site as referrer', async () => {
    const all = (await nextConfig.headers!()).find((r) => r.source === '/:path*');
    expect(all?.headers).toContainEqual({ key: 'X-Content-Type-Options', value: 'nosniff' });
    expect(all?.headers).toContainEqual({ key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' });
  });

  it('no API route asks to be cached', () => {
    const asking = walk(new URL('../app/api', import.meta.url).pathname)
      .filter((f) => /route\.tsx?$/.test(f))
      .filter((f) => /s-maxage|max-age=[1-9]|stale-while-revalidate|export const revalidate|['"]public['"]|public,/.test(readFileSync(f, 'utf8')));
    expect(asking).toEqual([]);
  });
});
