import { DEFAULT_INSIGHTS_RANGE } from '@/lib/insights';
import { getCachedInsightsForMember } from '@/lib/insights-server';
import { requireServerSession } from '@/lib/session';
import { AppNav } from '../app-nav';
import { InsightsClient } from './insights-client';

export const dynamic = 'force-dynamic';

export default async function InsightsPage() {
  const member = await requireServerSession();
  const initialData = await getCachedInsightsForMember(
    member.userId,
    DEFAULT_INSIGHTS_RANGE,
  );

  return (
    <>
      <AppNav
        activePath="/insights"
        displayName={member.displayName}
        memberId={member.userId}
      />
      <main id="main-content" className="page-shell">
        <InsightsClient memberId={member.userId} initialData={initialData} />
      </main>
    </>
  );
}
