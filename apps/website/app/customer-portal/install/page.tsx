import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { CustomerAuthShell } from '@/components/customer/CustomerAuthShell';
import { PortalShell } from '@/components/customer/PortalShell';
import { PageHero } from '@/components/customer/ui';
import { InstallGuidePanel } from '@/components/install/AppInstall';
import { currentCustomer } from '@/lib/customer-portal/session';
import { portalShellProps } from '@/lib/customer-portal/shell';
import { pushPublicKey } from '@/lib/push';
import { siteConfig } from '@/lib/site-config';
import { appNames, detectDevice, opensFrom } from '@ejo/utils/pwa';

export const dynamic = 'force-dynamic';

const appName = appNames(siteConfig.organisationName).client;

export const metadata: Metadata = { title: `Install the app · ${appName}`, robots: { index: false, follow: false } };

/**
 * /customer-portal/install (and /install, which comes here): how to put the
 * Client Portal on this phone, tablet or computer as an app, the steps for
 * this device first. Open to everyone, signed in or not: the link is in
 * every customer email. Signed in, it shows inside the portal (the account
 * menu, the menu and the bottom bar), like any other portal page.
 */
export default async function CustomerInstallPage() {
  const userAgent = (await headers()).get('user-agent') ?? '';
  const me = await currentCustomer().catch(() => null);
  const panel = (
    <InstallGuidePanel
      appName={appName}
      userAgent={userAgent}
      publicKey={me ? pushPublicKey() : null}
      api="/api/customer/push"
      home="/customer-portal/dashboard"
      openHref={me ? '/customer-portal/dashboard' : '/customer-portal'}
      openLabel={me ? 'Open the app' : 'Go to sign in'}
    />
  );
  if (me) {
    const { who, initialUnread } = await portalShellProps(me);
    return (
      <PortalShell who={who} initialUnread={initialUnread}>
        <div className="space-y-6" data-testid="install-in-portal">
          <PageHero
            eyebrow="Install the app"
            icon="phone"
            title="Install the app"
            subtitle={`${appName} on this phone, tablet or computer: follow your vehicle, approve estimates and keep your receipts. It opens ${opensFrom(detectDevice(userAgent))} like any other app. Free, nothing to download from an app store.`}
          />
          <div className="max-w-2xl">{panel}</div>
        </div>
      </PortalShell>
    );
  }
  return (
    <CustomerAuthShell
      title="Install the app"
      subtitle={`${appName} on your phone, tablet or computer: follow your vehicle, approve estimates and keep your receipts ${opensFrom(detectDevice(userAgent))}. Free, nothing to download from an app store.`}
    >
      {panel}
    </CustomerAuthShell>
  );
}
