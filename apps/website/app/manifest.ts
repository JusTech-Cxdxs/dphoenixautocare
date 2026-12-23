import type { MetadataRoute } from 'next';
import { appNames } from '@ejo/utils/pwa';
import { siteConfig } from '@/lib/site-config';

/**
 * The Client Portal as an installable app, "D'Phoenix Client" (the first
 * word of NEXT_PUBLIC_ORGANISATION_NAME, then "Client"), with the
 * organisation's crest as its icon. It opens on the customer's dashboard
 * (the sign-in page when signed out) and stays inside /customer-portal;
 * links to the public site open in the browser. Installed from
 * /customer-portal/install. The service worker (public/sw.js) keeps only
 * the build's files, the icons and an offline page: nothing personal is
 * kept on the phone.
 */
export default function manifest(): MetadataRoute.Manifest {
  const name = appNames(siteConfig.organisationName).client;
  return {
    id: '/customer-portal/dashboard',
    name,
    short_name: name,
    description: siteConfig.description || `Your vehicles, job cards, estimates and payments with ${siteConfig.organisationName}.`,
    start_url: '/customer-portal/dashboard',
    scope: '/customer-portal',
    display: 'standalone',
    orientation: 'any',
    theme_color: '#0a1628',
    background_color: '#ffffff',
    categories: ['business', 'lifestyle'],
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: '/icons/badge-96.png', sizes: '96x96', type: 'image/png', purpose: 'monochrome' },
    ],
  };
}
