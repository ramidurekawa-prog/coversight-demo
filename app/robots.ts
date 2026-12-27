import type { MetadataRoute } from 'next';

import { siteUrl } from '../lib/marketing/site.js';

/** Search engines may read the public website. The app's pages all go to sign-in, and the API is not for them. */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: '*', allow: '/', disallow: ['/api/', '/login/', '/join/', '/reset-password/', '/attest/'] }, sitemap: `${siteUrl()}/sitemap.xml` };
}
