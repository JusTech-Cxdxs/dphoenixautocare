import { websiteBaseUrl } from '@/lib/site-urls';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { SiteChrome } from '@/components/SiteChrome';
import { EnyoChat } from '@/components/enyo/EnyoChat';
import { VisitTracker } from '@/components/site/VisitTracker';
import { ThemeProvider } from '@/lib/theme';
import { siteConfig } from '@/lib/site-config';
import { CrashNet } from '@/components/CrashNet';
import { appNames } from '@ejo/utils/pwa';
import { themeInitScript } from '@/lib/theme-init-script';
import './globals.css';

export const metadata: Metadata = {
  title: {
    default: siteConfig.tagline ? `${siteConfig.organisationName} | ${siteConfig.tagline}` : siteConfig.organisationName,
    template: `%s | ${siteConfig.companyShortName}`,
  },
  description: siteConfig.description || undefined,
  metadataBase: websiteBaseUrl() ? new URL(websiteBaseUrl()) : undefined,
  openGraph: {
    title: siteConfig.companyShortName,
    description: siteConfig.description || siteConfig.tagline || undefined,
    siteName: siteConfig.companyShortName,
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: siteConfig.companyShortName,
    description: siteConfig.description || siteConfig.tagline || undefined,
  },
  // Made from public/images/logo/logo.png (public/icons).
  icons: {
    icon: [{ url: '/icons/favicon-32.png', sizes: '32x32', type: 'image/png' }, { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
    shortcut: '/icons/favicon-32.png',
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180' }],
  },
  // Added to an iPhone's home screen, the customer portal opens full screen as "D'Phoenix Client" (Stage 7).
  appleWebApp: { capable: true, title: appNames(siteConfig.organisationName).client, statusBarStyle: 'default' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // The site has its own light and dark themes. Saying so in the page head
  // stops phone browsers (Samsung Internet, Chrome's dark theme for web pages)
  // from repainting it themselves, which can leave light text on a light card.
  colorScheme: 'light dark',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#0a1628' },
    { media: '(prefers-color-scheme: dark)', color: '#020617' },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>
        <ThemeProvider>
          <SiteChrome><Header /></SiteChrome>
          {children}
          <SiteChrome><Footer /></SiteChrome>
          {/* Enyo for visitors on the support and legal pages: answers and a call back (the customer portal has its own, in PortalShell). */}
          <SiteChrome><EnyoChat variant="public" /></SiteChrome>
          {/* Anonymous page views and time on page for IT's website report. */}
          <VisitTracker />
        </ThemeProvider>
        {/* Under the error screens: covers Next.js's built-in "Application error" page if the router itself fails. */}
        <CrashNet />
      </body>
    </html>
  );
}
