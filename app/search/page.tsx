import { requireServerSession } from '@/lib/session';
import { AppNav } from '../app-nav';
import { SearchForm } from './search-form';

export const dynamic = 'force-dynamic';

export default async function SearchPage() {
  const member = await requireServerSession();

  return (
    <>
      <AppNav
        activePath="/search"
        displayName={member.displayName}
        memberId={member.userId}
      />
      <main id="main-content" className="page-shell stack">
        <h1>Search</h1>
        <SearchForm memberId={member.userId} />
      </main>
    </>
  );
}
