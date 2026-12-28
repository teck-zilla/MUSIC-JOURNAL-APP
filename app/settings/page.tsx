import { cookies } from 'next/headers';
import { DEVICE_COOKIE_NAME } from '@/lib/auth-helpers';
import { prisma } from '@/lib/db';
import { requireServerSession } from '@/lib/session';
import { AppNav } from '../app-nav';
import { DevicesPanel } from './devices-panel';
import { SettingsPanels } from './settings-panels';

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const member = await requireServerSession();
  const [devices, existingCode, userRecord, cookieStore] = await Promise.all([
    prisma.device.findMany({
      where: { userId: member.userId },
      orderBy: [{ revokedAt: 'asc' }, { lastSeenAt: 'desc' }],
      select: {
        id: true,
        label: true,
        createdAt: true,
        lastSeenAt: true,
        revokedAt: true,
      },
    }),
    prisma.activationCode.findFirst({
      where: { userId: member.userId },
      select: { id: true },
    }),
    prisma.user.findUnique({
      where: { id: member.userId },
      select: { timezone: true },
    }),
    cookies(),
  ]);

  const currentDeviceId = cookieStore.get(DEVICE_COOKIE_NAME)?.value ?? null;

  return (
    <>
      <AppNav
        activePath="/settings"
        displayName={member.displayName}
        memberId={member.userId}
      />
      <main id="main-content" className="page-shell stack">
        <h1>Settings</h1>
        <DevicesPanel
          initialDevices={devices.map((device) => ({
            id: device.id,
            label: device.label,
            createdAt: device.createdAt.toISOString(),
            lastSeenAt: device.lastSeenAt.toISOString(),
            revokedAt: device.revokedAt ? device.revokedAt.toISOString() : null,
          }))}
          currentDeviceId={currentDeviceId}
          initialHasPin={existingCode !== null}
          timeZone={userRecord?.timezone ?? 'UTC'}
        />
        <SettingsPanels initialTimezone={userRecord?.timezone ?? 'UTC'} />
      </main>
    </>
  );
}
