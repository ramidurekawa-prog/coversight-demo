import type { NextConfig } from 'next';

const dev = process.env.NODE_ENV !== 'production';

/**
 * What a page may load and who may frame it. Scripts, styles, fonts and API
 * calls come from this site only (fonts are bundled, nothing is fetched from
 * another site by the browser); no plugin objects; no other site may put
 * Coversight in a frame (clickjacking). Next.js writes its page data as inline
 * scripts and the layout sets the theme before paint, so inline scripts stay
 * allowed: a nonce per request would make every page dynamic. Forms may post
 * to https only (a company's SAML sign-out posts to its identity provider).
 * Development adds what the dev server's hot reload needs.
 */
export const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${dev ? ' ws: wss:' : ''}`,
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https:",
  "frame-ancestors 'none'",
  ...(dev ? [] : ['upgrade-insecure-requests']),
].join('; ');

// Server-rendered on Vercel: API routes (app/api) talk to Postgres. Screens
// still compute every figure in the browser from the org's dataset.
const nextConfig: NextConfig = {
  trailingSlash: true,
  // API routes answer with or without the slash (Better Auth's client calls
  // them without); pages keep their trailing-slash URLs.
  skipTrailingSlashRedirect: true,
  images: { unoptimized: true },
  // Toast's nightly export is read over SFTP (server/pos-feeds.ts): ssh2 runs as plain Node, not bundled.
  serverExternalPackages: ['ssh2'],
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
          // Browsers that have reached the site over HTTPS keep using HTTPS for two years. No `preload`: that is hard to undo.
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
          // Device features no screen uses are off for the page and anything it embeds. The camera stays on for the
          // site itself: Data inputs opens it to photograph an invoice (components/screens/bring-in.jsx).
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=(), payment=()' },
          { key: 'Content-Security-Policy', value: CSP },
          // The same "never in a frame" for browsers that predate frame-ancestors.
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
      // Every API reply is one person's view of one group: never stored by a browser, a proxy or the CDN,
      // so a shared computer or a cache in between can never hand it to someone else.
      { source: '/api/:path*', headers: [{ key: 'Cache-Control', value: 'private, no-store' }] },
    ];
  },
};

export default nextConfig;
