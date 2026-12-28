'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

function readError(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || !('error' in value)) {
    return null;
  }
  const error: unknown = (value as Record<string, unknown>).error;
  return typeof error === 'string' ? error : null;
}

export function LinkDeviceForm() {
  const router = useRouter();
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  const [label, setLabel] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const cleanedCode = code.replace(/[\s-]+/g, '').toUpperCase();
    const cleanedPin = pin.trim();
    if (cleanedCode.length !== 8) {
      setError('Enter the 8-character activation code.');
      return;
    }
    if (!/^\d{6}$/.test(cleanedPin)) {
      setError('Enter your 6-digit PIN.');
      return;
    }

    setSubmitting(true);
    try {
      const trimmedLabel = label.trim();
      const response = await fetch('/api/device/activate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          code: cleanedCode,
          pin: cleanedPin,
          ...(trimmedLabel ? { label: trimmedLabel } : {}),
        }),
      });

      const payload: unknown = await response.json();
      if (!response.ok) {
        setError(readError(payload) ?? 'Could not link this device.');
        setSubmitting(false);
        return;
      }

      router.replace('/');
      router.refresh();
    } catch {
      setError('Could not link this device. Please try again.');
      setSubmitting(false);
    }
  }

  return (
    <form className="stack" onSubmit={(event) => void handleSubmit(event)}>
      <div className="stack">
        <label htmlFor="link-code" className="field-label">
          Activation code (8 characters)
        </label>
        <input
          id="link-code"
          type="text"
          className="field-input"
          autoComplete="one-time-code"
          autoCapitalize="characters"
          required
          maxLength={12}
          placeholder="ABCD-EFGH"
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
      </div>

      <div className="stack">
        <label htmlFor="link-pin" className="field-label">
          6-digit PIN
        </label>
        <input
          id="link-pin"
          type="password"
          inputMode="numeric"
          pattern="\d{6}"
          className="field-input"
          autoComplete="off"
          required
          maxLength={6}
          placeholder="123456"
          value={pin}
          onChange={(event) =>
            setPin(event.target.value.replace(/\D/g, '').slice(0, 6))
          }
        />
      </div>

      <div className="stack">
        <label htmlFor="link-label" className="field-label">
          Device name (optional)
        </label>
        <input
          id="link-label"
          type="text"
          className="field-input"
          maxLength={60}
          placeholder="e.g. Family phone"
          value={label}
          onChange={(event) => setLabel(event.target.value)}
        />
      </div>

      {error ? (
        <p role="alert" className="alert">
          {error}
        </p>
      ) : null}

      <div className="row">
        <button type="submit" className="button-primary" disabled={submitting}>
          {submitting ? 'Linking device...' : 'Link this device'}
        </button>
      </div>
    </form>
  );
}
