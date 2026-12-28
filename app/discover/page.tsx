import { getCachedDiscoverForMember } from '@/lib/discover-server';
import { requireServerSession } from '@/lib/session';
import { AppNav } from '../app-nav';
import { DiscoverClient } from './discover-client';

export const dynamic = 'force-dynamic';

export default async function DiscoverPage() {
  const member = await requireServerSession();
  const initialData = await getCachedDiscoverForMember(member.userId, null);

  return (
    <>
      <AppNav
        activePath="/discover"
        displayName={member.displayName}
        memberId={member.userId}
      />
      <main id="main-content" className="page-shell">
        <DiscoverClient memberId={member.userId} initialData={initialData} />
      </main>
    </>
  );
}
