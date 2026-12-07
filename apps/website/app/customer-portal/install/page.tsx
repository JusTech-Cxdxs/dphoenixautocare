import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { CustomerAuthShell } from '@/components/customer/CustomerAuthShell';
import { InstallGuidePanel } from '@/components/install/AppInstall';
import { currentCustomer } from '@/lib/customer-portal/session';
import { pushPublicKey } from '@/lib/push';
import { siteConfig } from '@/lib/site-config';
import { appNames } from '@ejo/utils/pwa';

export const dynamic = 'force-dynamic';

const appName = appNames(siteConfig.organisationName).client;

export const metadata: Metadata = { title: `Install the app · ${appName}`, robots: { index: false, follow: false } };

/**
 * /customer-portal/install (and /install, which comes here): how to put the
 * Client Portal on this phone, tablet or computer as an app, the steps for
 * this device first. Open to everyone, signed in or not: the link is in
 * every customer email.
 */
export default async function CustomerInstallPage() {
  const userAgent = (await headers()).get('user-agent') ?? '';
  const me = await currentCustomer().catch(() => null);
  return (
    <CustomerAuthShell
      title="Install the app"
      subtitle={`${appName} on your phone, tablet or computer: follow your vehicle, approve estimates and keep your receipts from your home screen. Free, nothing to download from an app store.`}
    >
      <InstallGuidePanel
        appName={appName}
        userAgent={userAgent}
        publicKey={me ? pushPublicKey() : null}
        api="/api/customer/push"
        home="/customer-portal/dashboard"
        openHref={me ? '/customer-portal/dashboard' : '/customer-portal'}
        openLabel={me ? 'Open the app' : 'Go to sign in'}
      />
    </CustomerAuthShell>
  );
}
