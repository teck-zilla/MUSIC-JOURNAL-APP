import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getAuth } from '@/lib/auth';
import { mapSignInError } from '@/lib/auth-helpers';
import { SignInForm } from './sign-in-form';

type SignInPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function SignInPage({ searchParams }: SignInPageProps) {
  const cookieStore = await cookies();
  const hasSessionCookie =
    cookieStore.has('better-auth.session_token') ||
    cookieStore.has('__Secure-better-auth.session_token');

  if (hasSessionCookie) {
    const session = await getAuth().api.getSession({
      headers: await headers(),
    });
    if (session?.user?.id) {
      redirect('/');
    }
  }

  const params = await searchParams;
  const rawError = Array.isArray(params.error) ? params.error[0] : params.error;
  const initialError = mapSignInError(rawError);

  return (
    <main className="page-shell">
      <section className="card stack">
        <h1>Sign in</h1>
        <p className="muted">Sign in to Music Story.</p>
        <SignInForm initialError={initialError} />
      </section>
    </main>
  );
}
