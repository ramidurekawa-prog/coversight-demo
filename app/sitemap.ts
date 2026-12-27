import type { MetadataRoute } from 'next';

import { LISTED, siteUrl } from '../lib/marketing/site.js';

export default function sitemap(): MetadataRoute.Sitemap {
  return LISTED.map((path) => ({ url: `${siteUrl()}${path}` }));
}
