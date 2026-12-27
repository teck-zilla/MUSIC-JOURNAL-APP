import Link from 'next/link';
import { requireServerSession } from '@/lib/session';
import { AppNav } from './app-nav';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const member = await requireServerSession();

  return (
    <>
      <AppNav activePath="/" displayName={member.displayName} />
      <main id="main-content" className="page-shell stack">
        <section className="card stack">
          <h1>Journal</h1>
          <p className="muted">
            Welcome back, {member.displayName}. Search for a song to start exploring the catalogue.
          </p>
          <div className="row">
            <Link href="/search" className="button-primary">
              Search songs
            </Link>
          </div>
        </section>
      </main>
    </>
  );
}
