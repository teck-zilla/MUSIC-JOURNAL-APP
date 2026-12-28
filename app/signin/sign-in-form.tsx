'use client';

import { useEffect, useState } from 'react';
import { createAuthClient } from 'better-auth/react';
import { TIMEZONE_COOKIE_NAME } from '@/lib/account-privacy';

const authClient = createAuthClient();

function writeBrowserTimezoneCookie() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && tz.length <= 64) {
      const secure = window.location.protocol === 'https:' ? '; Secure' : '';
      document.cookie = `${TIMEZONE_COOKIE_NAME}=${encodeURIComponent(tz)}; Path=/; Max-Age=600; SameSite=Lax${secure}`;
    }
  } catch {
    // Fallback to UTC on server when timezone cannot be read.
  }
}

const providers = [
  { id: 'google', label: 'Continue with Google' },
  { id: 'github', label: 'Continue with GitHub' },
  { id: 'discord', label: 'Continue with Discord' },
] as const;

type SignInFormProps = {
  initialError?: string | null;
};

export function SignInForm({ initialError = null }: SignInFormProps) {
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [pendingProvider, setPendingProvider] = useState<string | null>(null);

  useEffect(() => {
    // FR-38: Record browser time zone via short-lived cookie so initial sign-up captures it.
    writeBrowserTimezoneCookie();
  }, []);

  async function signIn(provider: 'google' | 'github' | 'discord') {
    if (!ageConfirmed) return;
    setError(null);
    setPendingProvider(provider);
    try {
      const result = await authClient.signIn.social({
        provider,
        callbackURL: '/',
        errorCallbackURL: '/signin',
      });
      if (result.error || !result.data?.url) {
        setError('Sign in could not start. Please try again.');
        setPendingProvider(null);
      }
    } catch {
      setError('Sign in could not start. Please try again.');
      setPendingProvider(null);
    }
  }

  return (
    <div className="stack">
      <label className="row">
        <input
          type="checkbox"
          checked={ageConfirmed}
          onChange={(event) => setAgeConfirmed(event.target.checked)}
        />
        <span>I am 13 or older</span>
      </label>

      <div className="row">
        {providers.map((provider) => (
          <button
            key={provider.id}
            type="button"
            className="button-primary"
            disabled={!ageConfirmed || pendingProvider !== null}
            onClick={() => void signIn(provider.id)}
          >
            {pendingProvider === provider.id ? 'Redirecting...' : provider.label}
          </button>
        ))}
      </div>

      {error ? (
        <p role="alert" className="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
