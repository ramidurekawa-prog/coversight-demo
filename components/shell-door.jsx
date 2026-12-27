'use client';

import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';

import { isPublicPath } from '../lib/auth/gate.js';

/* The app shell brings the whole app with it (every screen's helpers, Sous, the sample's data), so it loads only on
   the app's own pages: a phone opening the public website or the sign-in screen never downloads it. */
const AppShell = dynamic(() => import('./shell').then((m) => m.AppShell));

/** The public pages (lib/auth/gate.js PUBLIC_PAGES) render on their own; everything else inside the app shell. */
export function Shell({ children }) {
  const pathname = usePathname();
  if (isPublicPath(pathname)) return children;
  return <AppShell>{children}</AppShell>;
}
