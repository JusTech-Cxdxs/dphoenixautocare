import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { requireCustomer } from '@/lib/customer-portal/session';
import { portalShellProps } from '@/lib/customer-portal/shell';
import { PortalShell } from '@/components/customer/PortalShell';
import { InstallBanner } from '@/components/install/AppInstall';
import { pushPublicKey } from '@/lib/push';
import { siteConfig } from '@/lib/site-config';
import { appNames } from '@ejo/utils/pwa';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: { default: 'Client portal', template: '%s · Client portal' },
  robots: { index: false, follow: false },
};

/**
 * Every page under /customer-portal/dashboard runs through here first: the
 * session and the customer's isActive flag are checked on EVERY request
 * (middleware only checks that a cookie exists). Anyone else is sent to
 * sign in.
 */
export default async function CustomerDashboardLayout({ children }: { children: ReactNode }) {
  const me = await requireCustomer();
  const { who, initialUnread } = await portalShellProps(me);
  return (
    <PortalShell
      who={who}
      initialUnread={initialUnread}
      installBanner={<InstallBanner appName={appNames(siteConfig.organisationName).client} installHref="/customer-portal/install" publicKey={pushPublicKey()} api="/api/customer/push" home="/customer-portal/dashboard" />}
    >
      {children}
    </PortalShell>
  );
}
