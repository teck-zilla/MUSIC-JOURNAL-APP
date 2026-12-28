import { listCommunityFeed } from '@/lib/community-server';
import { requireServerSession } from '@/lib/session';
import { AppNav } from '../app-nav';
import { CommunityFeed } from './community-feed';

export const dynamic = 'force-dynamic';

export default async function CommunityPage() {
  const member = await requireServerSession();
  const initialFeed = await listCommunityFeed(member.userId, null);

  return (
    <>
      <AppNav
        activePath="/community"
        displayName={member.displayName}
        memberId={member.userId}
      />
      <main id="main-content" className="page-shell">
        <CommunityFeed initialFeed={initialFeed} />
      </main>
    </>
  );
}
