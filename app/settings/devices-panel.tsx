'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { wipeClientCaches } from '@/lib/client-cache';
import { formatUtcForTimezone } from '@/lib/entry-constants';

const MAX_ACTIVE_DEVICES = 5;

export type DeviceListItem = {
  id: string;
  label: string;
  createdAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
};

type DevicesPanelProps = {
  initialDevices: DeviceListItem[];
  currentDeviceId: string | null;
  initialHasPin: boolean;
  timeZone: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readError(value: unknown): string | null {
  if (!isRecord(value) || !('error' in value)) return null;
  return typeof value.error === 'string' ? value.error : null;
}

function formatCodeForDisplay(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

export function DevicesPanel({
  initialDevices,
  currentDeviceId,
  initialHasPin,
  timeZone,
}: DevicesPanelProps) {
  const router = useRouter();
  const [devices, setDevices] = useState<DeviceListItem[]>(initialDevices);
  const [hasPin, setHasPin] = useState(initialHasPin);
  const [pin, setPin] = useState('');
  const [issuing, setIssuing] = useState(false);
  const [issuedCode, setIssuedCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const activeCount = devices.filter((device) => device.revokedAt === null).length;

  async function handleIssueCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCodeError(null);
    setCopied(false);

    if (!/^\d{6}$/.test(pin)) {
      setCodeError('Enter a 6-digit PIN.');
      return;
    }

    setIssuing(true);
    try {
      const response = await fetch('/api/device/code', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ pin }),
      });

      if (response.status === 401) {
        await wipeClientCaches();
        router.replace('/signin');
        router.refresh();
        return;
      }

      const payload: unknown = await response.json();
      if (
        !response.ok ||
        !isRecord(payload) ||
        typeof payload.code !== 'string'
      ) {
        setCodeError(
          readError(payload) ?? 'Could not create activation code.',
        );
        setIssuing(false);
        return;
      }

      setIssuedCode(payload.code);
      setHasPin(true);
      setPin('');
      setIssuing(false);
    } catch {
      setCodeError('Could not create activation code. Please try again.');
      setIssuing(false);
    }
  }

  async function handleCopyCode() {
    if (!issuedCode || typeof navigator === 'undefined' || !navigator.clipboard) {
      return;
    }
    try {
      await navigator.clipboard.writeText(issuedCode);
      setCopied(true);
    } catch {
      setCodeError('Copy failed. Please copy the code manually.');
    }
  }

  async function handleRevoke(deviceId: string) {
    setRevokeError(null);
    setRevokingId(deviceId);
    try {
      const response = await fetch(
        `/api/devices/${encodeURIComponent(deviceId)}`,
        {
          method: 'DELETE',
          headers: { Accept: 'application/json' },
        },
      );

      if (response.status === 401) {
        await wipeClientCaches();
        router.replace('/signin');
        router.refresh();
        return;
      }

      const payload: unknown = await response.json();
      if (!response.ok) {
        setRevokeError(readError(payload) ?? 'Could not revoke device.');
        setRevokingId(null);
        return;
      }

      if (deviceId === currentDeviceId) {
        await wipeClientCaches();
        router.replace('/signin');
        router.refresh();
        return;
      }

      const nowIso = new Date().toISOString();
      setDevices((prev) =>
        prev.map((device) =>
          device.id === deviceId ? { ...device, revokedAt: nowIso } : device,
        ),
      );
      setConfirmRevokeId(null);
      setRevokingId(null);
    } catch {
      setRevokeError('Could not revoke device. Please try again.');
      setRevokingId(null);
    }
  }

  return (
    <section className="stack" aria-labelledby="devices-heading">
      <div className="card stack">
        <h2 id="devices-heading" className="section-subheading">
          Link another device
        </h2>
        <p className="muted">
          {hasPin
            ? 'Enter your current 6-digit PIN to issue a new 8-character activation code. Any older unused code stops working at once.'
            : 'Set a 6-digit PIN to generate an 8-character activation code. Use it on /link on another device without signing in with a social account.'}
        </p>

        {activeCount >= MAX_ACTIVE_DEVICES ? (
          <p role="status" className="alert">
            You have {activeCount} of {MAX_ACTIVE_DEVICES} active devices.
            Revoke a device below before linking another.
          </p>
        ) : null}

        <form className="stack" onSubmit={(event) => void handleIssueCode(event)}>
          <div className="stack">
            <label htmlFor="device-code-pin" className="field-label">
              {hasPin ? 'Current 6-digit PIN' : 'Choose a 6-digit PIN'}
            </label>
            <input
              id="device-code-pin"
              type="password"
              inputMode="numeric"
              pattern="\d{6}"
              autoComplete="off"
              className="field-input"
              required
              maxLength={6}
              placeholder="6 digits"
              value={pin}
              onChange={(event) =>
                setPin(event.target.value.replace(/\D/g, '').slice(0, 6))
              }
            />
          </div>

          {codeError ? (
            <p role="alert" className="alert">
              {codeError}
            </p>
          ) : null}

          <div className="row">
            <button type="submit" className="button-primary" disabled={issuing}>
              {issuing
                ? 'Creating code...'
                : hasPin
                  ? 'Issue new activation code'
                  : 'Set PIN and show code'}
            </button>
          </div>
        </form>

        {issuedCode ? (
          <div className="code-reveal stack" aria-live="polite">
            <p className="field-label">Activation code (shown once)</p>
            <div className="row">
              <code className="code-display">
                {formatCodeForDisplay(issuedCode)}
              </code>
              <button
                type="button"
                className="button-secondary"
                onClick={() => void handleCopyCode()}
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="muted">
              Open <strong>/link</strong> on the other device and enter this
              code with your 6-digit PIN. This code links one device and will
              not be shown again after you leave this page.
            </p>
          </div>
        ) : null}
      </div>

      <div className="card stack">
        <div className="song-detail-header">
          <h2 className="section-subheading">Linked devices</h2>
          <span className="muted">
            {activeCount} of {MAX_ACTIVE_DEVICES} active
          </span>
        </div>

        {revokeError ? (
          <p role="alert" className="alert">
            {revokeError}
          </p>
        ) : null}

        <ul className="song-list">
          {devices.map((device) => {
            const isActive = device.revokedAt === null;
            const isCurrent = device.id === currentDeviceId;
            const isConfirming = confirmRevokeId === device.id;
            const isBusy = revokingId === device.id;

            return (
              <li key={device.id} className="song-list-item stack">
                <div className="song-detail-header">
                  <div>
                    <div className="song-title">
                      {device.label}
                      {isCurrent ? ' (This device)' : ''}
                    </div>
                    <div className="entry-timestamp">
                      Last seen:{' '}
                      {formatUtcForTimezone(device.lastSeenAt, timeZone)}
                    </div>
                  </div>
                  <span
                    className={`status-pill ${isActive ? 'status-saved' : 'status-needs_fix'}`}
                  >
                    {isActive ? 'Active' : 'Revoked'}
                  </span>
                </div>

                {isActive ? (
                  <div className="row">
                    {isConfirming ? (
                      <>
                        <button
                          type="button"
                          className="button-danger"
                          disabled={isBusy}
                          onClick={() => void handleRevoke(device.id)}
                        >
                          {isBusy ? 'Revoking...' : 'Confirm revoke'}
                        </button>
                        <button
                          type="button"
                          className="button-secondary"
                          disabled={isBusy}
                          onClick={() => setConfirmRevokeId(null)}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="button-secondary"
                        disabled={isBusy}
                        onClick={() => setConfirmRevokeId(device.id)}
                      >
                        Revoke device
                      </button>
                    )}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
