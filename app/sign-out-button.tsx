'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { wipeClientCaches } from '@/lib/client-cache';

export function SignOutButton() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSignOut() {
    setError(null);
    setPending(true);
    try {
      const response = await fetch('/api/auth/sign-out', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (!response.ok && response.status !== 401) {
        setError('Sign out could not finish. Please try again.');
        setPending(false);
        return;
      }
      await wipeClientCaches();
      router.replace('/signin');
      router.refresh();
    } catch {
      setError('Sign out could not finish. Please try again.');
      setPending(false);
    }
  }

  return (
    <div className="row">
      <button
        type="button"
        className="button-secondary"
        disabled={pending}
        onClick={() => void handleSignOut()}
      >
        {pending ? 'Signing out...' : 'Sign out'}
      </button>
      {error ? (
        <span role="alert" className="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}
