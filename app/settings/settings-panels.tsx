'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { createAuthClient } from 'better-auth/react';
import {
  AI_PRIVACY_STATEMENT,
  NOTES_PRIVACY_STATEMENT,
  SYSTEM_DATA_DISCLOSURES,
} from '@/lib/account-privacy';
import { wipeClientCaches } from '@/lib/client-cache';

const authClient = createAuthClient();

const FALLBACK_TIMEZONES = [
  'UTC',
  'Africa/Lagos',
  'Africa/Accra',
  'Africa/Johannesburg',
  'Africa/Nairobi',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
] as const;

type SettingsPanelsProps = {
  initialTimezone: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readErrorInfo(value: unknown): {
  error: string | null;
  code: string | null;
} {
  if (!isRecord(value)) return { error: null, code: null };
  return {
    error: typeof value.error === 'string' ? value.error : null,
    code: typeof value.code === 'string' ? value.code : null,
  };
}

function getTimezoneOptions(current: string): string[] {
  let list: string[];
  try {
    if (
      typeof Intl !== 'undefined' &&
      typeof Intl.supportedValuesOf === 'function'
    ) {
      list = Intl.supportedValuesOf('timeZone');
    } else {
      list = [...FALLBACK_TIMEZONES];
    }
  } catch {
    list = [...FALLBACK_TIMEZONES];
  }
  if (!list.includes(current)) {
    return [current, ...list];
  }
  return list;
}

export function SettingsPanels({ initialTimezone }: SettingsPanelsProps) {
  const router = useRouter();
  const [timezone, setTimezone] = useState(initialTimezone);
  const [timezoneOptions] = useState<string[]>(() =>
    getTimezoneOptions(initialTimezone),
  );
  const [savingTimezone, setSavingTimezone] = useState(false);
  const [timezoneStatus, setTimezoneStatus] = useState<string | null>(null);
  const [timezoneError, setTimezoneError] = useState<string | null>(null);

  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);
  const [needsReauth, setNeedsReauth] = useState(false);

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);

  async function handleSaveTimezone(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSavingTimezone(true);
    setTimezoneStatus(null);
    setTimezoneError(null);

    try {
      const response = await fetch('/api/me', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ timezone }),
      });

      if (response.status === 401) {
        await wipeClientCaches();
        router.replace('/signin');
        router.refresh();
        return;
      }

      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const info = readErrorInfo(payload);
        setTimezoneError(info.error ?? 'Could not save time zone.');
        setSavingTimezone(false);
        return;
      }

      setTimezoneStatus(`Time zone saved (${timezone}).`);
      setSavingTimezone(false);
      router.refresh();
    } catch {
      setTimezoneError('Could not save time zone.');
      setSavingTimezone(false);
    }
  }

  function handleUseBrowserTimezone() {
    try {
      const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (detected) {
        setTimezone(detected);
        setTimezoneStatus(null);
        setTimezoneError(null);
      }
    } catch {
      setTimezoneError('Could not read browser time zone.');
    }
  }

  async function handleReauthSignIn() {
    try {
      await authClient.signOut();
    } catch {
      // Continue to sign-in even if sign-out fails.
    }
    await wipeClientCaches();
    router.replace('/signin');
    router.refresh();
  }

  async function handleExportData() {
    setExporting(true);
    setExportStatus(null);
    setDataError(null);
    setNeedsReauth(false);

    try {
      const response = await fetch('/api/me/export', {
        method: 'GET',
        cache: 'no-store',
      });

      if (response.status === 401) {
        await wipeClientCaches();
        router.replace('/signin');
        router.refresh();
        return;
      }

      if (!response.ok) {
        const payload: unknown = await response.json().catch(() => null);
        const info = readErrorInfo(payload);
        if (response.status === 403 && info.code === 'REAUTH_REQUIRED') {
          setNeedsReauth(true);
        }
        setDataError(info.error ?? 'Could not export your data right now.');
        setExporting(false);
        return;
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'music-story-export.json';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);

      setExportStatus('Your data export (music-story-export.json) downloaded.');
      setExporting(false);
    } catch {
      setDataError('Could not export your data right now.');
      setExporting(false);
    }
  }

  async function handleDeleteAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (deleteConfirmText.trim().toUpperCase() !== 'DELETE') {
      setDataError('Type DELETE to confirm deleting your account.');
      return;
    }

    setDeleting(true);
    setDataError(null);
    setNeedsReauth(false);

    try {
      const response = await fetch('/api/me', {
        method: 'DELETE',
        headers: { Accept: 'application/json' },
      });

      if (response.status === 401) {
        await wipeClientCaches();
        router.replace('/signin');
        router.refresh();
        return;
      }

      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const info = readErrorInfo(payload);
        if (response.status === 403 && info.code === 'REAUTH_REQUIRED') {
          setNeedsReauth(true);
        }
        setDataError(info.error ?? 'Could not delete your account right now.');
        setDeleting(false);
        return;
      }

      await wipeClientCaches();
      router.replace('/signin');
      router.refresh();
    } catch {
      setDataError('Could not delete your account right now.');
      setDeleting(false);
    }
  }

  return (
    <div className="stack">
      {/* Time zone settings (FR-38, FR-41) */}
      <section className="card stack" aria-labelledby="timezone-heading">
        <div>
          <h2 id="timezone-heading" className="section-subheading">
            Time zone
          </h2>
          <p className="muted">
            Dates and times are stored in UTC and displayed in your chosen time
            zone.
          </p>
        </div>

        <form className="stack" onSubmit={(e) => void handleSaveTimezone(e)}>
          <div className="stack">
            <label htmlFor="settings-timezone" className="field-label">
              Display time zone
            </label>
            <select
              id="settings-timezone"
              className="field-input"
              value={timezone}
              onChange={(event) => setTimezone(event.target.value)}
            >
              {timezoneOptions.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>

          <div className="row">
            <button
              type="submit"
              className="button-primary"
              disabled={savingTimezone}
            >
              {savingTimezone ? 'Saving...' : 'Save time zone'}
            </button>
            <button
              type="button"
              className="button-secondary"
              disabled={savingTimezone}
              onClick={handleUseBrowserTimezone}
            >
              Use browser time zone
            </button>
          </div>

          {timezoneStatus ? (
            <p role="status" aria-live="polite" className="demo-notice">
              {timezoneStatus}
            </p>
          ) : null}
          {timezoneError ? (
            <p role="alert" className="alert">
              {timezoneError}
            </p>
          ) : null}
        </form>
      </section>

      {/* Privacy disclosures (FR-38, AI-9, PRD section 4) */}
      <section className="card stack" aria-labelledby="privacy-heading">
        <div>
          <h2 id="privacy-heading" className="section-subheading">
            Privacy
          </h2>
          <p className="muted">{NOTES_PRIVACY_STATEMENT}</p>
        </div>

        <div className="stack">
          <h3 className="field-label">System data Music Story holds</h3>
          <ul className="privacy-list">
            {SYSTEM_DATA_DISCLOSURES.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>

        <div className="stack">
          <h3 className="field-label">AI explanations on Discover</h3>
          <p className="muted">{AI_PRIVACY_STATEMENT}</p>
        </div>

        <div className="row">
          <Link href="/privacy" className="button-secondary">
            Privacy Policy
          </Link>
          <Link href="/terms" className="button-secondary">
            Terms of Use
          </Link>
        </div>
      </section>

      {/* Export and Delete (FR-43) */}
      <section className="card stack" aria-labelledby="account-data-heading">
        <div>
          <h2 id="account-data-heading" className="section-subheading">
            Your data
          </h2>
          <p className="muted">
            Exporting your data or deleting your account requires a sign-in
            within the last 10 minutes.
          </p>
        </div>

        <div className="row">
          <button
            type="button"
            className="button-secondary"
            disabled={exporting || deleting}
            onClick={() => void handleExportData()}
          >
            {exporting ? 'Preparing export...' : 'Export my data'}
          </button>

          {!confirmDeleteOpen ? (
            <button
              type="button"
              className="button-danger"
              disabled={exporting || deleting}
              onClick={() => {
                setConfirmDeleteOpen(true);
                setDataError(null);
              }}
            >
              Delete my account
            </button>
          ) : null}
        </div>

        {exportStatus ? (
          <p role="status" aria-live="polite" className="demo-notice">
            {exportStatus}
          </p>
        ) : null}

        {confirmDeleteOpen ? (
          <form
            className="share-toggle-box stack"
            onSubmit={(e) => void handleDeleteAccount(e)}
          >
            <p className="field-label">
              This permanently removes your entries, plays, platform
              connections, devices, manual songs, shares, and reports.
            </p>
            <div className="stack">
              <label htmlFor="confirm-delete-input" className="field-label">
                Type DELETE to confirm
              </label>
              <input
                id="confirm-delete-input"
                type="text"
                className="field-input"
                autoComplete="off"
                value={deleteConfirmText}
                onChange={(event) => setDeleteConfirmText(event.target.value)}
              />
            </div>
            <div className="row">
              <button
                type="submit"
                className="button-danger"
                disabled={deleting}
              >
                {deleting ? 'Deleting account...' : 'Confirm delete my account'}
              </button>
              <button
                type="button"
                className="button-secondary"
                disabled={deleting}
                onClick={() => {
                  setConfirmDeleteOpen(false);
                  setDeleteConfirmText('');
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : null}

        {dataError ? (
          <div className="stack">
            <p role="alert" className="alert">
              {dataError}
            </p>
            {needsReauth ? (
              <div>
                <button
                  type="button"
                  className="button-primary"
                  onClick={() => void handleReauthSignIn()}
                >
                  Sign in again
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
