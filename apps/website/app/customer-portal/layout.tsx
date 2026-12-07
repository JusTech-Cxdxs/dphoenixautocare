import type { Viewport } from 'next';
import type { ReactNode } from 'react';
import { ServiceWorkerRegister } from '@/components/install/AppInstall';

// Rendered per request so every customer-portal page carries that response's
// Content-Security-Policy nonce (middleware.ts). A page built ahead of time
// could not, and its scripts would be blocked.
export const dynamic = 'force-dynamic';

// The installed customer portal uses the whole screen on phones with a notch;
// PortalShell pads its header, drawer and quick bar with env(safe-area-inset-*).
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // The site has its own light and dark themes. Saying so in the page head
  // stops phone browsers (Samsung Internet, Chrome's dark theme for web pages)
  // from repainting it themselves, which can leave light text on a light card.
  colorScheme: 'light dark',
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#0a1628' },
    { media: '(prefers-color-scheme: dark)', color: '#020617' },
  ],
};

export default function CustomerPortalLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      {/* The installed Client Portal's service worker (public/sw.js), for the Client Portal only: static files, the offline page and notifications. */}
      <ServiceWorkerRegister home="/customer-portal/dashboard" api="/api/customer/push" scope="/customer-portal" />
    </>
  );
}
