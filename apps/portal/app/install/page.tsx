import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { AuthShell } from '@/components/AuthShell';
import { InstallGuidePanel } from '@/components/install/AppInstall';
import { signedInSession } from '@/lib/assist/server';
import { pushPublicKey } from '@/lib/push';
import { portalConfig } from '@/lib/site-config';
import { appNames, detectDevice, opensFrom } from '@ejo/utils/pwa';

export const dynamic = 'force-dynamic';

const appName = appNames(portalConfig.organisationName).staff;

export const metadata: Metadata = { title: `Install the app · ${appName}` };

/**
 * /install: how to put the staff portal on this phone, tablet or computer
 * as an app, the steps for this device first (Android, iPhone and iPad,
 * computer). Open to everyone, signed in or not: the link is in every
 * welcome and invitation email.
 */
export default async function InstallPage() {
  const userAgent = (await headers()).get('user-agent') ?? '';
  const session = await signedInSession().catch(() => null);
  const signedIn = Boolean(session?.user?.id);
  return (
    <AuthShell
      title="Install the app"
      subtitle={`${appName} on your phone, tablet or computer: it opens ${opensFrom(detectDevice(userAgent))} like any other app. Free, nothing to download from an app store.`}
    >
      <InstallGuidePanel
        appName={appName}
        userAgent={userAgent}
        publicKey={signedIn ? pushPublicKey() : null}
        api="/api/push"
        home="/dashboard"
        openHref={signedIn ? '/dashboard' : '/login'}
        openLabel={signedIn ? 'Open the app' : 'Go to sign in'}
      />
    </AuthShell>
  );
}
