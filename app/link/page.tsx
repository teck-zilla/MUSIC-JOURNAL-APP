import Link from 'next/link';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getAuth } from '@/lib/auth';
import { LinkDeviceForm } from './link-device-form';

export const dynamic = 'force-dynamic';

export default async function LinkDevicePage() {
  const cookieStore = await cookies();
  const hasSessionCookie =
    cookieStore.has('better-auth.session_token') ||
    cookieStore.has('__Secure-better-auth.session_token');

  if (hasSessionCookie) {
    const requestHeaders = await headers();
    const session = await getAuth().api.getSession({
      headers: requestHeaders,
    });
    if (session?.user?.id) {
      redirect('/');
    }
  }

  return (
    <main className="page-shell">
      <section className="card stack">
        <h1>Link a device</h1>
        <p className="muted">
          Enter the 8-character activation code and 6-digit PIN from your other
          signed-in device. No social sign-in is needed on this phone.
        </p>
        <LinkDeviceForm />
        <p className="muted">
          Prefer social sign-in?{' '}
          <Link href="/signin">Sign in with Google, GitHub, or Discord</Link>
        </p>
      </section>
    </main>
  );
}
