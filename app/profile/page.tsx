import { isMvpPlatform, toConnectionDto } from '@/lib/connections';
import { prisma } from '@/lib/db';
import { requireServerSession } from '@/lib/session';
import { AppNav } from '../app-nav';
import { ProfileClient } from './profile-client';

export const dynamic = 'force-dynamic';

export default async function ProfilePage() {
  const member = await requireServerSession();
  const rows = await prisma.platformConnection.findMany({
    where: { userId: member.userId },
    orderBy: { platform: 'asc' },
  });

  // Only show the four visible v1 platforms; Audiomack and Bandcamp stay reserved in the schema (PRD 5.2).
  const visibleConnections = rows
    .filter((row) => isMvpPlatform(row.platform))
    .map(toConnectionDto);

  return (
    <>
      <AppNav
        activePath="/profile"
        displayName={member.displayName}
        memberId={member.userId}
      />
      <main id="main-content" className="page-shell stack">
        <h1>Profile</h1>
        <ProfileClient
          initialDisplayName={member.displayName}
          initialConnections={visibleConnections}
        />
      </main>
    </>
  );
}
