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

  it('keeps browsers on HTTPS and turns off device features no screen uses', async () => {
    const all = (await nextConfig.headers!()).find((r) => r.source === '/:path*');
    // No `preload`: that list is hard to leave, so it stays a founder's decision.
    expect(all?.headers).toContainEqual({ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' });
    // The camera stays on for the site itself: Data inputs photographs an invoice with it.
    expect(all?.headers).toContainEqual({ key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=(), payment=()' });
  });

  it('lets pages load only this site’s files and never be framed by another site', async () => {
    const all = (await nextConfig.headers!()).find((r) => r.source === '/:path*');
    const csp = all?.headers.find((h) => h.key === 'Content-Security-Policy')?.value ?? '';
    const rule = (name: string) => csp.split('; ').find((d) => d.startsWith(`${name} `)) ?? '';
    expect(rule('default-src')).toBe("default-src 'self'");
    expect(rule('frame-ancestors')).toBe("frame-ancestors 'none'");
    expect(rule('object-src')).toBe("object-src 'none'");
    expect(rule('base-uri')).toBe("base-uri 'self'");
    // The browser talks to this site only: no other host in what it may call, load scripts or fonts from.
    for (const name of ['script-src', 'connect-src', 'font-src', 'style-src', 'img-src']) expect(rule(name), name).not.toMatch(/https?:\/\/|\*/);
    expect(all?.headers).toContainEqual({ key: 'X-Frame-Options', value: 'DENY' });
  });

  it('no API route asks to be cached', () => {
    const asking = walk(new URL('../app/api', import.meta.url).pathname)
      .filter((f) => /route\.tsx?$/.test(f))
      .filter((f) => /s-maxage|max-age=[1-9]|stale-while-revalidate|export const revalidate|['"]public['"]|public,/.test(readFileSync(f, 'utf8')));
    expect(asking).toEqual([]);
  });
});
