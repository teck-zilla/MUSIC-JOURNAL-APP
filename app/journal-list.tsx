'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { wipeClientCaches } from '@/lib/client-cache';
import { SHARE_PRIVACY_LINE } from '@/lib/community';
import {
  CONTEXT_CHIPS,
  JOURNAL_PAGE_SIZE,
  MOOD_OPTIONS,
  formatUtcForTimezone,
  moodLabelFor,
  type JournalEntryDto,
  type MoodValue,
} from '@/lib/entry-constants';
import {
  listAllOutboxRecords,
  memberCacheKey,
  partitionOutboxForMember,
  putOutboxRecord,
  readMemberCache,
  saveMemberCache,
  type OutboxRecord,
} from '@/lib/offline-store';
import {
  OUTBOX_UPDATED_EVENT,
  notifyOutboxUpdated,
  syncMemberOutbox,
} from '@/lib/offline-sync';
import { isSafeExternalUrl } from '@/lib/song-display';
import { JournalModal, type JournalEntryDraft } from './search/journal-modal';

const FILTER_DEBOUNCE_MS = 300;
const RATING_FILTERS = [
  { value: null, label: 'Any rating' },
  { value: 3, label: '3+ ★' },
  { value: 4, label: '4+ ★' },
  { value: 5, label: '5 ★' },
] as const;

type JournalListProps = {
  memberId: string;
  initialEntries: JournalEntryDto[];
  initialNextCursor: string | null;
  timeZone: string;
  showLinkDeviceOffer?: boolean;
};

type EntriesPagePayload = {
  entries: JournalEntryDto[];
  nextCursor: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readError(value: unknown): string | null {
  if (!isRecord(value) || !('error' in value)) return null;
  return typeof value.error === 'string' ? value.error : null;
}

function isEntriesPagePayload(value: unknown): value is EntriesPagePayload {
  return (
    isRecord(value) &&
    Array.isArray(value.entries) &&
    (value.nextCursor === null || typeof value.nextCursor === 'string')
  );
}

function isSingleEntryPayload(
  value: unknown,
): value is { entry: JournalEntryDto } {
  return (
    isRecord(value) &&
    isRecord(value.entry) &&
    typeof value.entry.id === 'string'
  );
}

function entryToDraft(entry: JournalEntryDto): JournalEntryDraft {
  return {
    clientId: entry.clientId,
    song: {
      id: entry.song.id,
      title: entry.song.title,
      artist: entry.song.artist,
      album: entry.song.album,
      artworkUrl: entry.song.artworkUrl,
      previewUrl: null,
      trackViewUrl: entry.song.trackViewUrl,
      source: entry.song.source,
    },
    rating: entry.rating,
    moods: [...entry.moods],
    context: entry.context ?? '',
    note: entry.note ?? '',
    listenedAt: entry.listenedAt,
    shared: entry.shared,
  };
}

function buildEntriesUrl(filters: {
  mood: MoodValue | null;
  minRating: number | null;
  context: string | null;
  q: string;
  cursor?: string | null;
}): string {
  const params = new URLSearchParams();
  if (filters.cursor) params.set('cursor', filters.cursor);
  if (filters.mood) params.set('mood', filters.mood);
  if (filters.minRating !== null) {
    params.set('minRating', String(filters.minRating));
  }
  if (filters.context) params.set('context', filters.context);
  const trimmedQ = filters.q.trim();
  if (trimmedQ) params.set('q', trimmedQ);
  const query = params.toString();
  return query ? `/api/entries?${query}` : '/api/entries';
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

function outboxRecordToDraft(record: OutboxRecord): JournalEntryDraft {
  return {
    clientId: record.clientId,
    song: {
      id: record.payload.song.id,
      title: record.payload.song.title,
      artist: record.payload.song.artist,
      album: record.payload.song.album,
      artworkUrl: record.payload.song.artworkUrl,
      previewUrl: null,
      trackViewUrl: record.payload.song.trackViewUrl,
      source: record.payload.song.source,
    },
    rating: record.payload.rating,
    moods: [...record.payload.moods],
    context: record.payload.context ?? '',
    note: record.payload.note ?? '',
    listenedAt: record.payload.listenedAt,
  };
}

export function JournalList({
  memberId,
  initialEntries,
  initialNextCursor,
  timeZone,
  showLinkDeviceOffer = false,
}: JournalListProps) {
  const router = useRouter();
  const [entries, setEntries] = useState<JournalEntryDto[]>(initialEntries);
  const [dismissedLinkOffer, setDismissedLinkOffer] = useState(false);
  const [queuedEntries, setQueuedEntries] = useState<OutboxRecord[]>([]);
  const [editingOutboxRecord, setEditingOutboxRecord] =
    useState<OutboxRecord | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(
    initialNextCursor,
  );
  const [moodFilter, setMoodFilter] = useState<MoodValue | null>(null);
  const [minRatingFilter, setMinRatingFilter] = useState<number | null>(null);
  const [contextFilter, setContextFilter] = useState<string | null>(null);
  const [queryFilter, setQueryFilter] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingEntry, setEditingEntry] = useState<JournalEntryDto | null>(
    null,
  );
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyEntryId, setBusyEntryId] = useState<string | null>(null);
  const isOnline = useSyncExternalStore(
    subscribeOnlineStatus,
    getClientOnlineSnapshot,
    getServerOnlineSnapshot,
  );

  const isFirstFilterRender = useRef(true);

  const hasActiveFilter =
    moodFilter !== null ||
    minRatingFilter !== null ||
    contextFilter !== null ||
    queryFilter.trim().length > 0;

  // Cache latest 20 unfiltered entries in member-keyed IndexedDB for offline reading (FR-39, FR-40).
  useEffect(() => {
    if (hasActiveFilter || !isOnline) return;
    const cacheKey = memberCacheKey('entries', memberId);
    void saveMemberCache(
      cacheKey,
      memberId,
      entries.slice(0, JOURNAL_PAGE_SIZE),
    );
  }, [entries, hasActiveFilter, isOnline, memberId]);

  // Load own outbox entries and hydrate cached entries when offline.
  useEffect(() => {
    let cancelled = false;

    async function loadOfflineState() {
      const records = await listAllOutboxRecords();
      if (cancelled) return;
      const { own } = partitionOutboxForMember(records, memberId);
      setQueuedEntries(own);

      if (!navigator.onLine && initialEntries.length === 0) {
        const cached = await readMemberCache<JournalEntryDto[]>(
          memberCacheKey('entries', memberId),
          memberId,
        );
        if (!cancelled && cached && cached.length > 0) {
          setEntries(cached);
        }
      }
    }

    async function handleOutboxUpdated() {
      await loadOfflineState();
      if (cancelled || !navigator.onLine || hasActiveFilter) return;
      try {
        const response = await fetch('/api/entries', {
          headers: { Accept: 'application/json' },
        });
        if (response.status === 401) {
          await wipeClientCaches();
          router.replace('/signin');
          router.refresh();
          return;
        }
        const payload: unknown = await response.json();
        if (!cancelled && response.ok && isEntriesPagePayload(payload)) {
          setEntries(payload.entries);
          setNextCursor(payload.nextCursor);
        }
      } catch {
        // Keep current cached entries visible if refresh fails offline.
      }
    }

    void loadOfflineState();
    window.addEventListener(OUTBOX_UPDATED_EVENT, handleOutboxUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener(OUTBOX_UPDATED_EVENT, handleOutboxUpdated);
    };
  }, [memberId, initialEntries.length, hasActiveFilter, router]);

  useEffect(() => {
    if (isFirstFilterRender.current) {
      isFirstFilterRender.current = false;
      return;
    }

    if (!isOnline) {
      return;
    }

    const controller = new AbortController();
    const delay = queryFilter.trim().length > 0 ? FILTER_DEBOUNCE_MS : 0;

    const timer = window.setTimeout(() => {
      setIsLoading(true);
      setError(null);

      const load = async () => {
        try {
          const url = buildEntriesUrl({
            mood: moodFilter,
            minRating: minRatingFilter,
            context: contextFilter,
            q: queryFilter,
          });
          const response = await fetch(url, {
            signal: controller.signal,
            headers: { Accept: 'application/json' },
          });

          if (response.status === 401) {
            await wipeClientCaches();
            router.replace('/signin');
            router.refresh();
            return;
          }

          const payload: unknown = await response.json();
          if (!response.ok || !isEntriesPagePayload(payload)) {
            setError(readError(payload) ?? 'Could not load journal entries.');
            setIsLoading(false);
            return;
          }

          setEntries(payload.entries);
          setNextCursor(payload.nextCursor);
          setIsLoading(false);
        } catch {
          if (controller.signal.aborted) return;
          setError('Could not load journal entries.');
          setIsLoading(false);
        }
      };

      void load();
    }, delay);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [moodFilter, minRatingFilter, contextFilter, queryFilter, isOnline, router]);

  async function handleLoadMore() {
    if (!nextCursor || isLoadingMore || !isOnline) return;
    setIsLoadingMore(true);
    setError(null);

    try {
      const url = buildEntriesUrl({
        mood: moodFilter,
        minRating: minRatingFilter,
        context: contextFilter,
        q: queryFilter,
        cursor: nextCursor,
      });
      const response = await fetch(url, {
        headers: { Accept: 'application/json' },
      });

      if (response.status === 401) {
        await wipeClientCaches();
        router.replace('/signin');
        router.refresh();
        return;
      }

      const payload: unknown = await response.json();
      if (!response.ok || !isEntriesPagePayload(payload)) {
        setError(readError(payload) ?? 'Could not load more entries.');
        setIsLoadingMore(false);
        return;
      }

      setEntries((prev) => {
        const existingIds = new Set(prev.map((item) => item.id));
        const uniqueNext = payload.entries.filter(
          (item) => !existingIds.has(item.id),
        );
        return [...prev, ...uniqueNext];
      });
      setNextCursor(payload.nextCursor);
      setIsLoadingMore(false);
    } catch {
      setError('Could not load more entries.');
      setIsLoadingMore(false);
    }
  }

  async function handleSaveEdit(draft: JournalEntryDraft) {
    if (!editingEntry) return;
    const entryId = editingEntry.id;
    const previousShared = editingEntry.shared;
    const nextShared = Boolean(draft.shared);
    setEditingEntry(null);
    setBusyEntryId(entryId);
    setError(null);

    try {
      const response = await fetch(`/api/entries/${encodeURIComponent(entryId)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          rating: draft.rating,
          moods: draft.moods,
          context: draft.context || null,
          note: draft.note || null,
          listenedAt: draft.listenedAt,
        }),
      });

      if (response.status === 401) {
        await wipeClientCaches();
        router.replace('/signin');
        router.refresh();
        return;
      }

      const payload: unknown = await response.json();
      if (!response.ok || !isSingleEntryPayload(payload)) {
        setError(readError(payload) ?? 'Could not update journal entry.');
        setBusyEntryId(null);
        return;
      }

      let finalEntry = payload.entry;
      if (nextShared !== previousShared) {
        const shareRes = await fetch('/api/community/shares', {
          method: nextShared ? 'POST' : 'DELETE',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({ entryId }),
        });
        if (shareRes.status === 401) {
          await wipeClientCaches();
          router.replace('/signin');
          router.refresh();
          return;
        }
        if (shareRes.ok) {
          finalEntry = { ...finalEntry, shared: nextShared };
        } else {
          setError('Entry updated, but sharing status could not be changed.');
        }
      }

      setEntries((prev) =>
        prev
          .map((item) => (item.id === entryId ? finalEntry : item))
          .sort((a, b) => {
            const diff =
              new Date(b.listenedAt).getTime() -
              new Date(a.listenedAt).getTime();
            return diff !== 0 ? diff : a.id.localeCompare(b.id);
          }),
      );
      setBusyEntryId(null);
    } catch {
      setError('Could not update journal entry.');
      setBusyEntryId(null);
    }
  }

  async function handleToggleShare(entry: JournalEntryDto, nextShared: boolean) {
    if (!isOnline) return;
    setBusyEntryId(entry.id);
    setError(null);

    try {
      const response = await fetch('/api/community/shares', {
        method: nextShared ? 'POST' : 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ entryId: entry.id }),
      });

      if (response.status === 401) {
        await wipeClientCaches();
        router.replace('/signin');
        router.refresh();
        return;
      }

      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setError(readError(payload) ?? 'Could not update sharing status.');
        setBusyEntryId(null);
        return;
      }

      setEntries((prev) =>
        prev.map((item) =>
          item.id === entry.id ? { ...item, shared: nextShared } : item,
        ),
      );
      setBusyEntryId(null);
    } catch {
      setError('Could not update sharing status.');
      setBusyEntryId(null);
    }
  }

  async function handleDelete(entryId: string) {
    setBusyEntryId(entryId);
    setError(null);

    try {
      const response = await fetch(`/api/entries/${encodeURIComponent(entryId)}`, {
        method: 'DELETE',
        headers: { Accept: 'application/json' },
      });

      if (response.status === 401) {
        await wipeClientCaches();
        router.replace('/signin');
        router.refresh();
        return;
      }

      const payload: unknown = await response.json();
      if (!response.ok) {
        setError(readError(payload) ?? 'Could not delete journal entry.');
        setBusyEntryId(null);
        return;
      }

      setEntries((prev) => prev.filter((item) => item.id !== entryId));
      setConfirmDeleteId(null);
      setBusyEntryId(null);
    } catch {
      setError('Could not delete journal entry.');
      setBusyEntryId(null);
    }
  }

  async function handleSaveOutboxEdit(draft: JournalEntryDraft) {
    if (!editingOutboxRecord) return;
    const updatedRecord: OutboxRecord = {
      ...editingOutboxRecord,
      status: 'pending',
      error: null,
      listenedAt: draft.listenedAt,
      payload: {
        song: editingOutboxRecord.payload.song,
        rating: draft.rating,
        moods: draft.moods,
        context: draft.context || null,
        note: draft.note || null,
        origin: editingOutboxRecord.payload.origin,
        listenedAt: draft.listenedAt,
      },
    };
    setEditingOutboxRecord(null);
    await putOutboxRecord(updatedRecord);
    setQueuedEntries((prev) =>
      prev.map((item) =>
        item.clientId === updatedRecord.clientId ? updatedRecord : item,
      ),
    );
    if (navigator.onLine) {
      const result = await syncMemberOutbox(memberId);
      if (result.unauthorized) {
        router.replace('/signin');
        router.refresh();
        return;
      }
    }
    notifyOutboxUpdated();
  }

  function clearFilters() {
    setMoodFilter(null);
    setMinRatingFilter(null);
    setContextFilter(null);
    setQueryFilter('');
  }

  return (
    <div className="stack">
      <div className="journal-top-bar">
        <h1>Journal</h1>
        <Link href="/search" className="button-primary">
          Add entry
        </Link>
      </div>

      {/* Deferred link-device card appears only after the member's first saved entry (FR-3, A11). */}
      {showLinkDeviceOffer && !dismissedLinkOffer ? (
        <section className="card stack" aria-label="Link another device">
          <div className="song-detail-header">
            <div>
              <h2 className="section-subheading">Link another device</h2>
              <p className="muted">
                Use an 8-character code and 6-digit PIN to sign in on another
                phone without using your social account.
              </p>
            </div>
            <button
              type="button"
              className="button-secondary"
              onClick={() => setDismissedLinkOffer(true)}
            >
              Dismiss
            </button>
          </div>
          <div className="row">
            <Link href="/settings" className="button-primary">
              Set up in Settings
            </Link>
          </div>
        </section>
      ) : null}

      {/* Filter & search controls (FR-22) */}
      <section className="card stack" aria-label="Filter journal entries">
        {!isOnline ? (
          <p role="status" className="muted">
            Offline. Filtering, editing, and deleting need an internet
            connection.
          </p>
        ) : null}

        <div className="stack">
          <label htmlFor="journal-filter-q" className="field-label">
            Search your journal
          </label>
          <input
            id="journal-filter-q"
            type="search"
            className="field-input"
            disabled={!isOnline}
            placeholder="Match song title or artist"
            value={queryFilter}
            onChange={(event) => setQueryFilter(event.target.value)}
          />
        </div>

        <div className="stack">
          <span id="filter-mood-label" className="field-label">
            Mood
          </span>
          <div
            role="group"
            aria-labelledby="filter-mood-label"
            className="chip-group"
          >
            <button
              type="button"
              className={`chip-toggle${moodFilter === null ? ' is-active' : ''}`}
              aria-pressed={moodFilter === null}
              disabled={!isOnline}
              onClick={() => setMoodFilter(null)}
            >
              All moods
            </button>
            {MOOD_OPTIONS.map((option) => {
              const selected = moodFilter === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  className={`chip-toggle${selected ? ' is-active' : ''}`}
                  aria-pressed={selected}
                  disabled={!isOnline}
                  onClick={() =>
                    setMoodFilter(selected ? null : option.value)
                  }
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="stack">
          <span id="filter-rating-label" className="field-label">
            Minimum rating
          </span>
          <div
            role="group"
            aria-labelledby="filter-rating-label"
            className="chip-group"
          >
            {RATING_FILTERS.map((option) => {
              const selected = minRatingFilter === option.value;
              return (
                <button
                  key={option.label}
                  type="button"
                  className={`chip-toggle${selected ? ' is-active' : ''}`}
                  aria-pressed={selected}
                  disabled={!isOnline}
                  onClick={() => setMinRatingFilter(option.value)}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="stack">
          <span id="filter-context-label" className="field-label">
            Context
          </span>
          <div
            role="group"
            aria-labelledby="filter-context-label"
            className="chip-group"
          >
            <button
              type="button"
              className={`chip-toggle${contextFilter === null ? ' is-active' : ''}`}
              aria-pressed={contextFilter === null}
              disabled={!isOnline}
              onClick={() => setContextFilter(null)}
            >
              All contexts
            </button>
            {CONTEXT_CHIPS.map((chip) => {
              const selected = contextFilter === chip;
              return (
                <button
                  key={chip}
                  type="button"
                  className={`chip-toggle${selected ? ' is-active' : ''}`}
                  aria-pressed={selected}
                  disabled={!isOnline}
                  onClick={() => setContextFilter(selected ? null : chip)}
                >
                  {chip}
                </button>
              );
            })}
          </div>
        </div>

        {hasActiveFilter ? (
          <div className="row">
            <button
              type="button"
              className="button-secondary"
              disabled={!isOnline}
              onClick={clearFilters}
            >
              Clear filters
            </button>
          </div>
        ) : null}
      </section>

      {error ? (
        <p role="alert" className="alert">
          {error}
        </p>
      ) : null}

      {isLoading ? (
        <p aria-live="polite" className="muted">
          Loading entries...
        </p>
      ) : null}

      {queuedEntries.length > 0 ? (
        <section className="card stack" aria-label="Queued offline entries">
          <h2 className="section-subheading">Pending sync</h2>
          <ul className="song-list">
            {queuedEntries.map((item) => (
              <li key={item.clientId} className="song-list-item stack">
                <div className="song-detail-header">
                  <div>
                    <div className="song-title">{item.payload.song.title}</div>
                    <div className="muted">
                      {item.payload.song.artist} · {item.payload.rating}★ ·{' '}
                      {item.payload.moods.map(moodLabelFor).join(', ')}
                    </div>
                  </div>
                  <span
                    className={`status-pill ${item.status === 'needs_fix' ? 'status-needs_fix' : 'status-saved'}`}
                  >
                    {item.status === 'needs_fix'
                      ? 'Needs fix'
                      : 'Queued offline'}
                  </span>
                </div>
                {item.error ? (
                  <p role="alert" className="alert">
                    {item.error}
                  </p>
                ) : null}
                <div className="row">
                  <button
                    type="button"
                    className="button-secondary"
                    onClick={() => setEditingOutboxRecord(item)}
                  >
                    Edit
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {!isLoading && entries.length === 0 && queuedEntries.length === 0 ? (
        <section className="card stack">
          <p className="muted">
            {hasActiveFilter
              ? 'No journal entries match your filters.'
              : 'You have not logged any songs yet. Search for a song to save your first entry.'}
          </p>
          {!hasActiveFilter ? (
            <div className="row">
              <Link href="/search" className="button-primary">
                Search songs
              </Link>
            </div>
          ) : null}
        </section>
      ) : null}

      <ul className="song-list">
        {entries.map((entry) => {
          const hasArt = isSafeExternalUrl(entry.song.artworkUrl);
          const showAppleBadge =
            entry.song.source !== 'MANUAL' &&
            (hasArt || isSafeExternalUrl(entry.song.trackViewUrl));
          const isBusy = busyEntryId === entry.id;
          const isConfirmingDelete = confirmDeleteId === entry.id;

          return (
            <li key={entry.id} className="song-list-item song-card">
              {hasArt && entry.song.artworkUrl ? (
                // Load 100 px album art directly and lazily from Apple CDN without rehosting (FR-12, PRD 7.7).
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={entry.song.artworkUrl}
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
                    <div className="song-title">{entry.song.title}</div>
                    <div className="muted">{entry.song.artist}</div>
                    {entry.song.album ? (
                      <div className="song-album">{entry.song.album}</div>
                    ) : null}
                  </div>
                  <div className="entry-rating" aria-label={`${entry.rating} of 5 stars`}>
                    {'★'.repeat(entry.rating)}
                    {'☆'.repeat(5 - entry.rating)}
                  </div>
                </div>

                <div className="entry-meta-row">
                  {entry.moods.map((mood) => (
                    <span key={mood} className="meta-pill">
                      {moodLabelFor(mood)}
                    </span>
                  ))}
                  {entry.context ? (
                    <span className="meta-pill meta-pill-context">
                      {entry.context}
                    </span>
                  ) : null}
                  <time
                    dateTime={entry.listenedAt}
                    className="entry-timestamp"
                  >
                    {formatUtcForTimezone(entry.listenedAt, timeZone)}
                  </time>
                </div>

                {entry.note ? <p className="entry-note">{entry.note}</p> : null}

                {/* Per-entry sharing toggle (FR-35) */}
                <div className="share-toggle-box">
                  <label
                    className="row"
                    htmlFor={`share-entry-${entry.id}`}
                  >
                    <input
                      id={`share-entry-${entry.id}`}
                      type="checkbox"
                      checked={entry.shared}
                      disabled={!isOnline || isBusy}
                      onChange={(event) =>
                        void handleToggleShare(entry, event.target.checked)
                      }
                    />
                    <span className="field-label">
                      Share with Music Story Community
                    </span>
                  </label>
                  <p className="muted">{SHARE_PRIVACY_LINE}</p>
                </div>

                <div className="song-actions">
                  {showAppleBadge &&
                  isSafeExternalUrl(entry.song.trackViewUrl) &&
                  entry.song.trackViewUrl ? (
                    <a
                      href={entry.song.trackViewUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="apple-music-badge"
                      aria-label={`Listen to ${entry.song.title} on Apple Music (opens in new tab)`}
                    >
                      Apple Music
                    </a>
                  ) : showAppleBadge ? (
                    <span className="apple-music-badge">Apple Music</span>
                  ) : null}

                  <button
                    type="button"
                    className="button-secondary"
                    disabled={!isOnline || isBusy}
                    onClick={() => {
                      setConfirmDeleteId(null);
                      setEditingEntry(entry);
                    }}
                  >
                    Edit
                  </button>

                  {isConfirmingDelete ? (
                    <>
                      <button
                        type="button"
                        className="button-danger"
                        disabled={!isOnline || isBusy}
                        onClick={() => void handleDelete(entry.id)}
                      >
                        {isBusy ? 'Deleting...' : 'Confirm delete'}
                      </button>
                      <button
                        type="button"
                        className="button-secondary"
                        disabled={isBusy}
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="button-secondary"
                      disabled={!isOnline || isBusy}
                      onClick={() => setConfirmDeleteId(entry.id)}
                    >
                      Delete
                    </button>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      {nextCursor ? (
        <div className="row">
          <button
            type="button"
            className="button-secondary"
            disabled={!isOnline || isLoadingMore}
            onClick={() => void handleLoadMore()}
          >
            {isLoadingMore ? 'Loading more...' : 'Load more'}
          </button>
        </div>
      ) : null}

      {editingEntry ? (
        <JournalModal
          song={entryToDraft(editingEntry).song}
          initialDraft={entryToDraft(editingEntry)}
          mode="edit"
          shareDisabled={!isOnline}
          onClose={() => setEditingEntry(null)}
          onSave={(draft) => void handleSaveEdit(draft)}
        />
      ) : null}

      {editingOutboxRecord ? (
        <JournalModal
          song={outboxRecordToDraft(editingOutboxRecord).song}
          initialDraft={outboxRecordToDraft(editingOutboxRecord)}
          mode="edit"
          shareDisabled
          onClose={() => setEditingOutboxRecord(null)}
          onSave={(draft) => void handleSaveOutboxEdit(draft)}
        />
      ) : null}
    </div>
  );
}
