'use client';

import {
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react';
import { useRouter } from 'next/navigation';
import { wipeClientCaches } from '@/lib/client-cache';
import {
  CONNECTION_TIMEOUT_MS,
  DEMO_CONNECTION_NOTICE,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_HANDLE_LENGTH,
  MVP_PLATFORM_OPTIONS,
  platformLabelFor,
  platformSlugFor,
  type MvpPlatform,
  type PlatformConnectionDto,
} from '@/lib/platform-constants';

type ProfileClientProps = {
  initialDisplayName: string;
  initialConnections: PlatformConnectionDto[];
};

type ModalStep = 'choose' | 'consent' | 'result';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readError(value: unknown): string | null {
  if (!isRecord(value) || !('error' in value)) return null;
  return typeof value.error === 'string' ? value.error : null;
}

function isConnectionPayload(
  value: unknown,
): value is { connection: PlatformConnectionDto; issueMessage?: string | null } {
  return (
    isRecord(value) &&
    isRecord(value.connection) &&
    typeof value.connection.platform === 'string' &&
    typeof value.connection.status === 'string'
  );
}

function subscribeOnlineStatus(callback: () => void): () => void {
  window.addEventListener('online', callback);
  window.addEventListener('offline', callback);
  return () => {
    window.removeEventListener('online', callback);
    window.removeEventListener('offline', callback);
  };
}

function getClientOnlineSnapshot(): boolean {
  return navigator.onLine;
}

function getServerOnlineSnapshot(): boolean {
  return true;
}

function statusLabel(status: PlatformConnectionDto['status']): string {
  if (status === 'CONNECTED') return 'Connected (Demo)';
  if (status === 'ERROR') return 'Error (Demo)';
  return 'Not connected';
}

export function ProfileClient({
  initialDisplayName,
  initialConnections,
}: ProfileClientProps) {
  const router = useRouter();
  const isOnline = useSyncExternalStore(
    subscribeOnlineStatus,
    getClientOnlineSnapshot,
    getServerOnlineSnapshot,
  );

  const [displayName, setDisplayName] = useState(initialDisplayName);
  const [savingName, setSavingName] = useState(false);
  const [nameNotice, setNameNotice] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);

  const [connections, setConnections] =
    useState<PlatformConnectionDto[]>(initialConnections);
  const [disconnecting, setDisconnecting] = useState<MvpPlatform | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [step, setStep] = useState<ModalStep>('choose');
  const [selectedPlatform, setSelectedPlatform] = useState<MvpPlatform | null>(
    null,
  );
  const [handleInput, setHandleInput] = useState('');
  const [modalBusy, setModalBusy] = useState(false);
  const [resultMessage, setResultMessage] = useState<string | null>(null);
  const [resultIsError, setResultIsError] = useState(false);

  const updateConnectionRow = useCallback((next: PlatformConnectionDto) => {
    setConnections((prev) => {
      const exists = prev.some((item) => item.platform === next.platform);
      if (!exists) return [...prev, next];
      return prev.map((item) =>
        item.platform === next.platform ? next : item,
      );
    });
  }, []);

  const finishPlatformOutcome = useCallback(
    async (
      platform: MvpPlatform,
      outcome: 'ALLOW' | 'CANCELLED' | 'TIMEOUT' | 'NETWORK',
      handle?: string,
    ): Promise<{ ok: boolean; message: string }> => {
      const slug = platformSlugFor(platform);
      try {
        const response = await fetch(
          `/api/connections/${encodeURIComponent(slug)}/complete`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify(
              outcome === 'ALLOW'
                ? { outcome, handle: handle?.trim() || null }
                : { outcome },
            ),
          },
        );

        if (response.status === 401) {
          await wipeClientCaches();
          router.replace('/signin');
          router.refresh();
          return { ok: false, message: 'Sign in required.' };
        }

        const payload: unknown = await response.json();
        if (!response.ok || !isConnectionPayload(payload)) {
          return {
            ok: false,
            message:
              readError(payload) ?? 'Demo connection could not be saved.',
          };
        }

        updateConnectionRow(payload.connection);

        if (outcome === 'ALLOW') {
          return {
            ok: true,
            message: `${platformLabelFor(platform)} demo connection is active.`,
          };
        }
        return {
          ok: false,
          message:
            payload.issueMessage ?? 'Demo connection did not finish.',
        };
      } catch {
        return {
          ok: false,
          message: 'Demo connection could not be saved.',
        };
      }
    },
    [router, updateConnectionRow],
  );

  // FR-9: 60 seconds without action on the Consent step sets ERROR and writes TIMEOUT.
  useEffect(() => {
    if (!modalOpen || step !== 'consent' || !selectedPlatform || modalBusy) {
      return;
    }

    const platform = selectedPlatform;
    const timer = window.setTimeout(() => {
      setModalBusy(true);
      void finishPlatformOutcome(platform, 'TIMEOUT').then((outcome) => {
        setResultMessage(outcome.message);
        setResultIsError(true);
        setStep('result');
        setModalBusy(false);
      });
    }, CONNECTION_TIMEOUT_MS);

    return () => window.clearTimeout(timer);
  }, [modalOpen, step, selectedPlatform, modalBusy, finishPlatformOutcome]);

  const closeModal = useCallback(() => {
    // FR-9: Closing the modal from Consent sets NOT_CONNECTED and writes CANCELLED.
    if (step === 'consent' && selectedPlatform && !modalBusy) {
      void finishPlatformOutcome(selectedPlatform, 'CANCELLED');
    }
    setModalOpen(false);
    setStep('choose');
    setSelectedPlatform(null);
    setHandleInput('');
    setResultMessage(null);
    setResultIsError(false);
    setModalBusy(false);
  }, [step, selectedPlatform, modalBusy, finishPlatformOutcome]);

  useEffect(() => {
    if (!modalOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        closeModal();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalOpen, closeModal]);

  async function handleSaveDisplayName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNameError(null);
    setNameNotice(null);

    const trimmed = displayName.trim();
    if (!trimmed) {
      setNameError('Enter a display name.');
      return;
    }

    setSavingName(true);
    try {
      const response = await fetch('/api/me', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ displayName: trimmed }),
      });

      if (response.status === 401) {
        await wipeClientCaches();
        router.replace('/signin');
        router.refresh();
        return;
      }

      const payload: unknown = await response.json();
      if (!response.ok) {
        setNameError(readError(payload) ?? 'Could not save display name.');
        setSavingName(false);
        return;
      }

      setDisplayName(trimmed);
      setNameNotice('Display name updated.');
      setSavingName(false);
      router.refresh();
    } catch {
      setNameError('Could not save display name.');
      setSavingName(false);
    }
  }

  async function startPlatformFlow(platform: MvpPlatform) {
    setModalBusy(true);
    setResultMessage(null);
    setResultIsError(false);
    setSelectedPlatform(platform);

    const existing = connections.find((c) => c.platform === platform);
    setHandleInput(existing?.handle ?? '');

    try {
      const response = await fetch('/api/connections', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ platform }),
      });

      if (response.status === 401) {
        await wipeClientCaches();
        router.replace('/signin');
        router.refresh();
        return;
      }

      const payload: unknown = await response.json();
      if (!response.ok || !isConnectionPayload(payload)) {
        setResultMessage(
          readError(payload) ?? 'Demo connection could not start.',
        );
        setResultIsError(true);
        setStep('result');
        setModalBusy(false);
        return;
      }

      updateConnectionRow(payload.connection);
      setStep('consent');
      setModalBusy(false);
    } catch {
      setResultMessage('Demo connection could not start.');
      setResultIsError(true);
      setStep('result');
      setModalBusy(false);
    }
  }

  async function handleAllow(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedPlatform) return;
    setModalBusy(true);

    const outcome = await finishPlatformOutcome(
      selectedPlatform,
      'ALLOW',
      handleInput,
    );
    if (!outcome.ok) {
      // Best-effort NETWORK issue record if server save failed (FR-9).
      void finishPlatformOutcome(selectedPlatform, 'NETWORK');
    }

    setResultMessage(outcome.message);
    setResultIsError(!outcome.ok);
    setStep('result');
    setModalBusy(false);
  }

  async function handleCancelConsent() {
    if (!selectedPlatform) return;
    setModalBusy(true);
    const outcome = await finishPlatformOutcome(selectedPlatform, 'CANCELLED');
    setResultMessage(outcome.message);
    setResultIsError(true);
    setStep('result');
    setModalBusy(false);
  }

  async function handleDisconnect(platform: MvpPlatform) {
    setPageError(null);
    setDisconnecting(platform);
    const slug = platformSlugFor(platform);

    try {
      const response = await fetch(
        `/api/connections/${encodeURIComponent(slug)}`,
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
      if (!response.ok || !isConnectionPayload(payload)) {
        setPageError(
          readError(payload) ?? 'Could not disconnect demo platform.',
        );
        setDisconnecting(null);
        return;
      }

      updateConnectionRow(payload.connection);
      setDisconnecting(null);
    } catch {
      setPageError('Could not disconnect demo platform.');
      setDisconnecting(null);
    }
  }

  const connectedBadges = connections.filter(
    (item) => item.status === 'CONNECTED',
  );

  return (
    <div className="stack">
      {!isOnline ? (
        <p role="status" className="muted">
          Offline. Profile changes and the Connect modal need an internet
          connection.
        </p>
      ) : null}

      {/* Display name editor (PRD 5.3, PRD 7.3) */}
      <section className="card stack" aria-labelledby="display-name-heading">
        <h2 id="display-name-heading" className="section-subheading">
          Display name
        </h2>
        <form
          className="stack"
          onSubmit={(event) => void handleSaveDisplayName(event)}
        >
          <div className="stack">
            <label htmlFor="profile-display-name" className="field-label">
              Name shown in Music Story (up to {MAX_DISPLAY_NAME_LENGTH}{' '}
              characters)
            </label>
            <input
              id="profile-display-name"
              type="text"
              className="field-input"
              required
              disabled={!isOnline}
              maxLength={MAX_DISPLAY_NAME_LENGTH}
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
            />
          </div>

          <div className="row">
            <button
              type="submit"
              className="button-primary"
              disabled={!isOnline || savingName || !displayName.trim()}
            >
              {savingName ? 'Saving...' : 'Save name'}
            </button>
          </div>

          {nameNotice ? (
            <p aria-live="polite" className="muted">
              {nameNotice}
            </p>
          ) : null}
          {nameError ? (
            <p role="alert" className="alert">
              {nameError}
            </p>
          ) : null}
        </form>
      </section>

      {/* Profile Demo Badges (FR-8) */}
      <section className="card stack" aria-labelledby="badges-heading">
        <div className="song-detail-header">
          <h2 id="badges-heading" className="section-subheading">
            Platform badges (Demo)
          </h2>
          <button
            type="button"
            className="button-primary"
            disabled={!isOnline}
            onClick={() => {
              setStep('choose');
              setSelectedPlatform(null);
              setResultMessage(null);
              setResultIsError(false);
              setModalOpen(true);
            }}
          >
            Connect platform (Demo)
          </button>
        </div>

        <p className="demo-notice">{DEMO_CONNECTION_NOTICE}</p>

        {connectedBadges.length > 0 ? (
          <div className="chip-group" aria-label="Connected demo platforms">
            {connectedBadges.map((item) => (
              <span key={item.platform} className="demo-badge">
                {platformLabelFor(item.platform)} · Demo
                {item.handle ? ` (${item.handle})` : ''}
              </span>
            ))}
          </div>
        ) : (
          <p className="muted">No demo platforms connected yet.</p>
        )}

        {pageError ? (
          <p role="alert" className="alert">
            {pageError}
          </p>
        ) : null}

        <ul className="song-list">
          {MVP_PLATFORM_OPTIONS.map((option) => {
            const current = connections.find((c) => c.platform === option.id);
            const status = current?.status ?? 'NOT_CONNECTED';
            const isConnected = status === 'CONNECTED';
            const isBusy = disconnecting === option.id;

            return (
              <li key={option.id} className="song-list-item stack">
                <div className="song-detail-header">
                  <div>
                    <div className="song-title">{option.label}</div>
                    <div className="muted">
                      {statusLabel(status)}
                      {isConnected && current?.handle
                        ? ` · ${current.handle}`
                        : ''}
                    </div>
                  </div>
                  <span
                    className={`status-pill ${
                      isConnected
                        ? 'status-saved'
                        : status === 'ERROR'
                          ? 'status-needs_fix'
                          : 'meta-pill'
                    }`}
                  >
                    {statusLabel(status)}
                  </span>
                </div>

                <div className="row">
                  <button
                    type="button"
                    className="button-secondary"
                    disabled={!isOnline || isBusy}
                    onClick={() => {
                      setModalOpen(true);
                      void startPlatformFlow(option.id);
                    }}
                  >
                    {isConnected
                      ? 'Reconnect (Demo)'
                      : status === 'ERROR'
                        ? 'Retry (Demo)'
                        : 'Connect (Demo)'}
                  </button>

                  {isConnected ? (
                    <button
                      type="button"
                      className="button-secondary"
                      disabled={!isOnline || isBusy}
                      onClick={() => void handleDisconnect(option.id)}
                    >
                      {isBusy ? 'Disconnecting...' : 'Disconnect'}
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {/* Three-step Connect modal: Choose -> Consent -> Result (FR-7, FR-9) */}
      {modalOpen ? (
        <div
          className="song-detail-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="connect-modal-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              closeModal();
            }
          }}
        >
          <div className="song-detail-dialog stack">
            <div className="song-detail-header">
              <h2 id="connect-modal-title">
                {step === 'choose'
                  ? 'Step 1 of 3: Choose platform (Demo)'
                  : step === 'consent' && selectedPlatform
                    ? `Step 2 of 3: ${platformLabelFor(selectedPlatform)} consent (Demo)`
                    : 'Step 3 of 3: Connection result (Demo)'}
              </h2>
              <button
                type="button"
                className="button-secondary"
                onClick={closeModal}
              >
                Close
              </button>
            </div>

            {/* Mandatory on all three steps per FR-7 */}
            <p className="demo-notice">{DEMO_CONNECTION_NOTICE}</p>

            {step === 'choose' ? (
              <div className="stack">
                <p className="muted">
                  Pick a platform to start the simulated connection flow:
                </p>
                {MVP_PLATFORM_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    className="button-secondary"
                    disabled={modalBusy}
                    onClick={() => void startPlatformFlow(option.id)}
                  >
                    {option.label} (Demo)
                  </button>
                ))}
              </div>
            ) : null}

            {step === 'consent' && selectedPlatform ? (
              <form
                className="stack"
                onSubmit={(event) => void handleAllow(event)}
              >
                <p className="muted">
                  Simulated {platformLabelFor(selectedPlatform)} sign-in screen.
                  Enter an optional handle to display on your Demo badge, then
                  tap Allow.
                </p>

                <div className="stack">
                  <label htmlFor="demo-handle-input" className="field-label">
                    {platformLabelFor(selectedPlatform)} handle (optional, up to{' '}
                    {MAX_HANDLE_LENGTH} characters)
                  </label>
                  <input
                    id="demo-handle-input"
                    type="text"
                    className="field-input"
                    maxLength={MAX_HANDLE_LENGTH}
                    placeholder="@yourhandle"
                    value={handleInput}
                    onChange={(event) => setHandleInput(event.target.value)}
                  />
                </div>

                <div className="row">
                  <button
                    type="submit"
                    className="button-primary"
                    disabled={modalBusy}
                  >
                    {modalBusy ? 'Saving...' : 'Allow'}
                  </button>
                  <button
                    type="button"
                    className="button-secondary"
                    disabled={modalBusy}
                    onClick={() => void handleCancelConsent()}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : null}

            {step === 'result' ? (
              <div className="stack">
                <p
                  role={resultIsError ? 'alert' : 'status'}
                  className={resultIsError ? 'alert' : 'muted'}
                >
                  {resultMessage ?? 'Demo connection finished.'}
                </p>

                <div className="row">
                  {resultIsError && selectedPlatform ? (
                    <button
                      type="button"
                      className="button-primary"
                      disabled={modalBusy}
                      onClick={() => void startPlatformFlow(selectedPlatform)}
                    >
                      Retry
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="button-secondary"
                    onClick={closeModal}
                  >
                    Done
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
