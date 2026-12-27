import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';

import '@fontsource/plus-jakarta-sans/400.css';
import '@fontsource/plus-jakarta-sans/500.css';
import '@fontsource/plus-jakarta-sans/600.css';
import '@fontsource/plus-jakarta-sans/700.css';
import '@fontsource/plus-jakarta-sans/800.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-sans/700.css';
import '@fontsource/manrope/400.css';
import '@fontsource/manrope/500.css';
import '@fontsource/manrope/600.css';
import '@fontsource/manrope/700.css';
import '@fontsource/manrope/800.css';
import '@fontsource/dm-sans/400.css';
import '@fontsource/dm-sans/500.css';
import '@fontsource/dm-sans/600.css';
import '@fontsource/dm-sans/700.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import './globals.css';
import './theme.css';
import './page-style.css';
import './system.css';

import { ConfirmIdentity } from '../components/confirm-identity';
import { Shell } from '../components/shell-door';
import { PUBLIC_PAGES } from '../lib/auth/gate.js';
import { siteUrl } from '../lib/marketing/site.js';

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  title: 'Last week · Coversight Demo',
  description: 'Coversight on a sample three-room restaurant group: every figure computed, labelled with how strong the claim is, and clickable.',
  icons: { icon: [{ url: '/favicon-persimmon-32.png', sizes: '32x32' }, { url: '/icon-persimmon.png', sizes: '180x180' }], apple: '/icon-persimmon.png' },
  openGraph: { title: 'Coversight Demo', description: 'Coversight on a sample three-location restaurant group: every figure computed and labelled with how strong the claim is.', images: [{ url: '/og.png', width: 1200, height: 630 }] },
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Hide the screens until the org's data has loaded (no flash of the sample). After 4 s it says it is still loading; it never uncovers the sample. The shell lifts it when the load ends, either way. */}
        {/* Apply the saved light/dark choice before paint (no flash). Auto follows the device. */}
        <script dangerouslySetInnerHTML={{ __html: `try{var t=localStorage.getItem('cv-theme');if(t==='light'||t==='dark')document.documentElement.dataset.theme=t}catch(e){}` }} />
        <script
          dangerouslySetInnerHTML={{
            __html: `if(!${JSON.stringify(PUBLIC_PAGES.map((p) => `/${p}`))}.some(function(p){return location.pathname.indexOf(p)===0})){document.documentElement.classList.add('cv-pending');setTimeout(function(){document.documentElement.classList.add('cv-slow')},4000)}`,
          }}
        />
      </head>
      <body>
        <Shell>{children}</Shell>
        {/* "Confirm it's you" before a sensitive change (server/step-up.ts): asks, then sends the same request again. */}
        <ConfirmIdentity />
      </body>
    </html>
  );
}
