'use client';

import { useState, useSyncExternalStore, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { wipeClientCaches } from '@/lib/client-cache';
import {
  MAX_REPORT_NOTE_LENGTH,
  REPORT_REASON_OPTIONS,
  type CommunityFeedItem,
  type CommunityFeedPage,
  type ReportReasonValue,
} from '@/lib/community';
import { moodLabelFor } from '@/lib/entry-constants';
import { isSafeExternalUrl } from '@/lib/song-display';

type CommunityFeedProps = {
  initialFeed: CommunityFeedPage;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readError(value: unknown): string | null {
  if (!isRecord(value) || !('error' in value)) return null;
  return typeof value.error === 'string' ? value.error : null;
}

function isCommunityFeedPage(value: unknown): value is CommunityFeedPage {
  return (
    isRecord(value) &&
    typeof value.groupName === 'string' &&
    Array.isArray(value.items) &&
    (value.nextCursor === null || typeof value.nextCursor === 'string')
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

export function CommunityFeed({ initialFeed }: CommunityFeedProps) {
  const router = useRouter();
  const isOnline = useSyncExternalStore(
    subscribeOnlineStatus,
    getClientOnlineSnapshot,
    getServerOnlineSnapshot,
  );

  const [items, setItems] = useState<CommunityFeedItem[]>(initialFeed.items);
  const [nextCursor, setNextCursor] = useState<string | null>(
    initialFeed.nextCursor,
  );
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [reportingItem, setReportingItem] = useState<CommunityFeedItem | null>(
    null,
  );
  const [reportReason, setReportReason] = useState<ReportReasonValue>('ABUSE');
  const [reportNote, setReportNote] = useState('');
  const [reportSubmitting, setReportSubmitting] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);

  async function handleLoadMore() {
    if (!nextCursor || loadingMore || !isOnline) return;
    setLoadingMore(true);
    setError(null);

    try {
      const response = await fetch(
        `/api/community/feed?cursor=${encodeURIComponent(nextCursor)}`,
        { headers: { Accept: 'application/json' } },
      );

      if (response.status === 401) {
        await wipeClientCaches();
        router.replace('/signin');
        router.refresh();
        return;
      }

      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok || !isCommunityFeedPage(payload)) {
        setError(readError(payload) ?? 'Could not load more posts.');
        setLoadingMore(false);
        return;
      }

      setItems((prev) => {
        const seen = new Set(prev.map((item) => item.shareId));
        const nextUnique = payload.items.filter(
          (item) => !seen.has(item.shareId),
        );
        return [...prev, ...nextUnique];
      });
      setNextCursor(payload.nextCursor);
      setLoadingMore(false);
    } catch {
      setError('Could not load more posts.');
      setLoadingMore(false);
    }
  }

  function openReportModal(item: CommunityFeedItem) {
    setReportingItem(item);
    setReportReason('ABUSE');
    setReportNote('');
    setReportError(null);
  }

  async function handleSubmitReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reportingItem || reportSubmitting) return;

    const trimmedNote = reportNote.trim();
    if (trimmedNote.length > MAX_REPORT_NOTE_LENGTH) {
      setReportError(
        `Note must be ${MAX_REPORT_NOTE_LENGTH} characters or fewer.`,
      );
      return;
    }

    setReportSubmitting(true);
    setReportError(null);
    setStatusMessage(null);

    try {
      const response = await fetch('/api/community/reports', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          shareId: reportingItem.shareId,
          reason: reportReason,
          note: trimmedNote || null,
        }),
      });

      if (response.status === 401) {
        await wipeClientCaches();
        router.replace('/signin');
        router.refresh();
        return;
      }

      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setReportError(readError(payload) ?? 'Could not submit report.');
        setReportSubmitting(false);
        return;
      }

      const hidden = isRecord(payload) && payload.hidden === true;
      const reportedShareId = reportingItem.shareId;

      if (hidden) {
        setItems((prev) =>
          prev.filter((item) => item.shareId !== reportedShareId),
        );
        setStatusMessage(
          'Report submitted. This post has been hidden from the feed.',
        );
      } else {
        setItems((prev) =>
          prev.map((item) =>
            item.shareId === reportedShareId
              ? { ...item, alreadyReported: true, canReport: false }
              : item,
          ),
        );
        setStatusMessage('Report submitted. Thank you for letting us know.');
      }

      setReportingItem(null);
      setReportSubmitting(false);
    } catch {
      setReportError('Could not submit report.');
      setReportSubmitting(false);
    }
  }

  return (
    <div className="stack">
      <div className="stack">
        <h1>{initialFeed.groupName}</h1>
        <p className="muted">
          Entries members chose to share with the group, newest first.
        </p>
      </div>

      {!isOnline ? (
        <div role="status" className="offline-banner">
          Offline. Connect to the internet to load new community posts or send a
          report.
        </div>
      ) : null}

      {statusMessage ? (
        <p role="status" aria-live="polite" className="demo-notice">
          {statusMessage}
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="alert">
          {error}
        </p>
      ) : null}

      {items.length === 0 ? (
        <section className="card stack">
          <p className="muted">
            No entries have been shared yet. Turn on sharing on any of your
            journal entries to share it here.
          </p>
        </section>
      ) : (
        <ul className="song-list">
          {items.map((item) => {
            const hasArt = isSafeExternalUrl(item.song.artworkUrl);
            const showAppleBadge =
              item.song.source !== 'MANUAL' &&
              (hasArt || isSafeExternalUrl(item.song.trackViewUrl));

            return (
              <li key={item.shareId} className="song-list-item song-card">
                {hasArt && item.song.artworkUrl ? (
                  // Load 100 px album art lazily from Apple CDN without rehosting (FR-12).
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={item.song.artworkUrl}
                    alt=""
                    width={100}
                    height={100}
                    loading="lazy"
                    decoding="async"
                    className="song-art-100"
                  />
                ) : (
                  <div className="song-art-placeholder" aria-hidden="true">
                    ♪
                  </div>
                )}

                <div className="song-card-body">
                  <div className="song-detail-header">
                    <div>
                      <div className="community-author">{item.displayName}</div>
                      <div className="song-title">{item.song.title}</div>
                      <div className="muted">{item.song.artist}</div>
                      {item.song.album ? (
                        <div className="song-album">{item.song.album}</div>
                      ) : null}
                    </div>
                    <div
                      className="entry-rating"
                      aria-label={`${item.rating} of 5 stars`}
                    >
                      {'★'.repeat(item.rating)}
                      {'☆'.repeat(5 - item.rating)}
                    </div>
                  </div>

                  <div className="entry-meta-row">
                    {item.moods.map((mood) => (
                      <span key={mood} className="meta-pill">
                        {moodLabelFor(mood)}
                      </span>
                    ))}
                    {item.context ? (
                      <span className="meta-pill meta-pill-context">
                        {item.context}
                      </span>
                    ) : null}
                  </div>

                  {item.note ? (
                    <p className="entry-note">{item.note}</p>
                  ) : null}

                  <div className="song-actions">
                    {showAppleBadge &&
                    isSafeExternalUrl(item.song.trackViewUrl) &&
                    item.song.trackViewUrl ? (
                      <a
                        href={item.song.trackViewUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="apple-music-badge"
                        aria-label={`Listen to ${item.song.title} on Apple Music (opens in new tab)`}
                      >
                        Apple Music
                      </a>
                    ) : showAppleBadge ? (
                      <span className="apple-music-badge">Apple Music</span>
                    ) : null}

                    {item.canReport ? (
                      <button
                        type="button"
                        className="button-secondary"
                        disabled={!isOnline}
                        onClick={() => openReportModal(item)}
                      >
                        Report
                      </button>
                    ) : item.alreadyReported ? (
                      <span className="muted">Reported</span>
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {nextCursor ? (
        <div className="row">
          <button
            type="button"
            className="button-secondary"
            disabled={!isOnline || loadingMore}
            onClick={() => void handleLoadMore()}
          >
            {loadingMore ? 'Loading more...' : 'Load more'}
          </button>
        </div>
      ) : null}

      {reportingItem ? (
        <div
          className="song-detail-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="report-modal-title"
          onClick={(event) => {
            if (event.target === event.currentTarget && !reportSubmitting) {
              setReportingItem(null);
            }
          }}
        >
          <div className="song-detail-dialog stack">
            <div className="song-detail-header">
              <div>
                <h2 id="report-modal-title">Report shared entry</h2>
                <p className="muted">
                  <strong>{reportingItem.song.title}</strong> by{' '}
                  {reportingItem.song.artist}
                </p>
              </div>
              <button
                type="button"
                className="button-secondary"
                disabled={reportSubmitting}
                onClick={() => setReportingItem(null)}
              >
                Close
              </button>
            </div>

            <form className="stack" onSubmit={(e) => void handleSubmitReport(e)}>
              <fieldset className="rating-fieldset">
                <legend>Reason</legend>
                <div className="stack">
                  {REPORT_REASON_OPTIONS.map((option) => (
                    <label key={option.value} className="row">
                      <input
                        type="radio"
                        name="report-reason"
                        value={option.value}
                        checked={reportReason === option.value}
                        onChange={() => setReportReason(option.value)}
                      />
                      <span>{option.label}</span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <div className="stack">
                <label htmlFor="report-note" className="field-label">
                  Optional note ({reportNote.trim().length}/
                  {MAX_REPORT_NOTE_LENGTH})
                </label>
                <textarea
                  id="report-note"
                  className="field-textarea"
                  rows={3}
                  maxLength={MAX_REPORT_NOTE_LENGTH}
                  placeholder="Add any helpful detail (optional)"
                  value={reportNote}
                  onChange={(event) => setReportNote(event.target.value)}
                />
              </div>

              {reportError ? (
                <p role="alert" className="alert">
                  {reportError}
                </p>
              ) : null}

              <div className="row">
                <button
                  type="submit"
                  className="button-danger"
                  disabled={reportSubmitting}
                >
                  {reportSubmitting ? 'Submitting...' : 'Submit report'}
                </button>
                <button
                  type="button"
                  className="button-secondary"
                  disabled={reportSubmitting}
                  onClick={() => setReportingItem(null)}
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
