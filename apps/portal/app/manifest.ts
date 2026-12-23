import type { MetadataRoute } from 'next';
import { appNames } from '@ejo/utils/pwa';
import { portalConfig } from '@/lib/site-config';

/**
 * The staff portal as an installable app, "D'Phoenix Staff" (the first word
 * of NEXT_PUBLIC_ORGANISATION_NAME, then "Staff"), with the organisation's
 * crest as its icon. Installed from /install on Android, iPhone and
 * computers. The service worker (public/sw.js) keeps only the build's
 * files, the icons and an offline page: never a page or any data
 * (docs/PRODUCTION_READINESS.md, "Installable app").
 * Served at /manifest.webmanifest, which the middleware lets through
 * without a session so the browser can read it before sign-in.
 */
export default function manifest(): MetadataRoute.Manifest {
  const name = appNames(portalConfig.organisationName).staff;
  return {
    id: '/dashboard',
    name,
    short_name: name,
    description: `${portalConfig.organisationName} staff portal. ${portalConfig.poweredBy}`,
    start_url: '/dashboard',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    theme_color: '#0a1628',
    background_color: '#ffffff',
    categories: ['business', 'productivity'],
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: '/icons/badge-96.png', sizes: '96x96', type: 'image/png', purpose: 'monochrome' },
    ],
  };
}
