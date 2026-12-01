import type { NextConfig } from 'next';

// Server-rendered on Vercel: API routes (app/api) talk to Postgres. Screens
// still compute every figure in the browser from the org's dataset.
const nextConfig: NextConfig = {
  trailingSlash: true,
  // API routes answer with or without the slash (Better Auth's client calls
  // them without); pages keep their trailing-slash URLs.
  skipTrailingSlashRedirect: true,
  images: { unoptimized: true },
  reactStrictMode: true,
  // Vercel's preview toolbar (the floating round button on preview links)
  // isn't part of the product; this header keeps it off every page.
  // The Coverage map became Lever Check (2026-11-18); old links still land.
  async redirects() {
    return [{ source: '/coverage/', destination: '/summary/', permanent: true }, { source: '/coverage', destination: '/summary/', permanent: true }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'x-vercel-skip-toolbar', value: '1' },
          // A reply is never read as a different type than it says, and a link out carries only the site, not the page.
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
      // Every API reply is one person's view of one group: never stored by a browser, a proxy or the CDN,
      // so a shared computer or a cache in between can never hand it to someone else.
      { source: '/api/:path*', headers: [{ key: 'Cache-Control', value: 'private, no-store' }] },
    ];
  },
};

export default nextConfig;
