import { prisma } from '@/lib/db';
import { listMemberEntries } from '@/lib/entries-server';
import { requireServerSession } from '@/lib/session';
import { AppNav } from './app-nav';
import { JournalList } from './journal-list';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const member = await requireServerSession();
  const [page, userRecord] = await Promise.all([
    listMemberEntries(member.userId),
    prisma.user.findUnique({
      where: { id: member.userId },
      select: { timezone: true },
    }),
  ]);

  return (
    <>
      <AppNav
        activePath="/"
        displayName={member.displayName}
        memberId={member.userId}
      />
      <main id="main-content" className="page-shell">
        <JournalList
          memberId={member.userId}
          initialEntries={page.entries}
          initialNextCursor={page.nextCursor}
          timeZone={userRecord?.timezone ?? 'UTC'}
        />
      </main>
    </>
  );
}
