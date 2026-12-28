import { requireServerSession } from '@/lib/session';
import { AppNav } from '../app-nav';
import { SearchForm } from './search-form';

export const dynamic = 'force-dynamic';

export default async function SearchPage() {
  const member = await requireServerSession();

  return (
    <>
      <AppNav activePath="/search" displayName={member.displayName} />
      <main id="main-content" className="page-shell stack">
        <h1>Search</h1>
        <SearchForm />
      </main>
    </>
  );
}
