import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { portalConfig } from '@/lib/site-config';
import { THEME_BOOT_SCRIPT } from '@/lib/theme';
import { CrashNet } from '@/components/CrashNet';
import { CommitNudge } from '@/components/CommitNudge';
import { appNames } from '@ejo/utils/pwa';
import { ServiceWorkerRegister } from '@/components/install/AppInstall';
import './globals.css';

export const metadata: Metadata = {
  // Browser-tab and home-screen icons: the company logo (public/icons, made from public/images/logo/logo.png).
  icons: {
    icon: [{ url: '/icons/favicon-32.png', sizes: '32x32', type: 'image/png' }, { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
    shortcut: '/icons/favicon-32.png',
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180' }],
  },
  // The tab names the business (NEXT_PUBLIC_ORGANISATION_NAME), like the sign-in
  // page and the installed app; "Powered by EJO 100" stays in the description.
  title: portalConfig.organisationName,
  description: portalConfig.poweredBy,
  // Added to an iPhone's home screen it opens full screen as "D'Phoenix Staff" (Stage 7).
  appleWebApp: { capable: true, title: appNames(portalConfig.organisationName).staff, statusBarStyle: 'default' },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // The site has its own light and dark themes. Saying so in the page head
  // stops phone browsers (Samsung Internet, Chrome's dark theme for web pages)
  // from repainting it themselves, which can leave light text on a light card.
  colorScheme: 'light dark',
  // Lets the app use the whole screen on phones with a notch; the shell pads itself with env(safe-area-inset-*).
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#0a1628' },
    { media: '(prefers-color-scheme: dark)', color: '#0a1628' },
  ],
};

// Every page is rendered per request so it can carry that response's
// Content-Security-Policy nonce (middleware.ts); a page built ahead of time
// could not, and its scripts would be blocked.
export const dynamic = 'force-dynamic';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // The theme attribute is set before paint by the boot script (Light / Dark /
    // System, see lib/theme.ts) — React must not "correct" it on hydration.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body>
        {children}
        {/* Under the error screens: covers Next.js's built-in "Application error" page if the router itself fails. */}
        <CrashNet />
        {/* Shows the answer to a tap as soon as it is in (see the component). */}
        <CommitNudge />
        {/* The installed app's service worker (public/sw.js): static files and the offline page only, and notifications. */}
        <ServiceWorkerRegister home="/dashboard" api="/api/push" />
      </body>
    </html>
  );
}
