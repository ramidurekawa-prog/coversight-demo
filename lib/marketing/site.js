// The public website's own facts: its address, its pages and what each is called in search and shared links. Pure.
import { PUBLIC_SITE } from '../auth/gate.js';

/** The site's address: SITE_URL once a domain is set, else Vercel's production address, else local. No trailing slash. */
export function siteUrl(env = process.env) {
  const raw = env.SITE_URL || (env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : 'http://localhost:3000');
  return raw.replace(/\/+$/, '');
}

/** The pages search engines may list. The scorecard decides for itself (lib/data/scorecard.js scorecardOpen). */
export const LISTED = PUBLIC_SITE.map((p) => `/${p}/`);

/** A page's title, description and shared-link card. */
export function pageMeta({ path, title, description }) {
  const image = { url: '/og.png', width: 1200, height: 630, alt: 'Coversight: how many servers do you need tonight?' };
  return {
    metadataBase: new URL(siteUrl()),
    title: `${title} · Coversight`,
    description,
    alternates: { canonical: path },
    openGraph: { type: 'website', siteName: 'Coversight', title, description, url: path, images: [image] },
    twitter: { card: 'summary_large_image', title, description, images: [image.url] },
  };
}
