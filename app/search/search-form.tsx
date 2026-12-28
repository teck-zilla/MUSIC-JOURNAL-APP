'use client';

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react';
import { useRouter } from 'next/navigation';
import { wipeClientCaches } from '@/lib/client-cache';
import {
  moodLabelFor,
  type JournalEntryDto,
} from '@/lib/entry-constants';
import { searchOfflineCatalogue } from '@/lib/offline-catalogue';
import {
  deleteOutboxRecord,
  listAllOutboxRecords,
  partitionOutboxForMember,
  putOutboxRecord,
  type OutboxRecord,
} from '@/lib/offline-store';
import {
  OUTBOX_UPDATED_EVENT,
  notifyOutboxUpdated,
  registerBackgroundSync,
} from '@/lib/offline-sync';
import {
  MANUAL_SONG_MAX_LENGTH,
  formatDurationMs,
  isSafeExternalUrl,
  shouldRecordPreviewPlay,
  type SongDetail,
  type SongSearchResult,
} from '@/lib/song-display';
import { JournalModal, type JournalEntryDraft } from './journal-modal';

const DEBOUNCE_MS = 300;
const MIN_QUERY_LENGTH = 2;
const SEARCH_SOURCES = new Set(['ITUNES', 'OFFLINE_SEED', 'MANUAL']);

type SearchResponse = {
  songs: SongSearchResult[];
  showingSavedSongs: boolean;
};

type SongDetailResponse = {
  song: SongDetail;
};

type ManualSongResponse = {
  song: SongSearchResult;
};

type SaveEntryResponse = {
  entry: JournalEntryDto;
};

type OptimisticSavedEntry = {
  draft: JournalEntryDraft;
  status: 'saved' | 'queued' | 'needs_fix' | 'retry';
  error: string | null;
  entryId: string | null;
};

type SearchFormProps = {
  memberId: string;
};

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

function toOutboxRecord(
  memberId: string,
  draft: JournalEntryDraft,
  status: 'pending' | 'needs_fix',
  error: string | null,
): OutboxRecord {
  return {
    clientId: draft.clientId,
    memberId,
    status,
    error,
    listenedAt: draft.listenedAt,
    queuedAt: new Date().toISOString(),
    payload: {
      song: {
        id: draft.song.id,
        title: draft.song.title,
        artist: draft.song.artist,
        album: draft.song.album,
        artworkUrl: draft.song.artworkUrl,
        trackViewUrl: draft.song.trackViewUrl,
        source: draft.song.source,
      },
      rating: draft.rating,
      moods: draft.moods,
      context: draft.context || null,
      note: draft.note || null,
      origin: 'SEARCH',
      listenedAt: draft.listenedAt,
      saveMs: draft.saveMs,
    },
  };
}

function outboxRecordToSavedItem(record: OutboxRecord): OptimisticSavedEntry {
  return {
    draft: {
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
    },
    status: record.status === 'needs_fix' ? 'needs_fix' : 'queued',
    error: record.error,
    entryId: null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isSong(value: unknown): value is SongSearchResult {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    typeof value.artist === 'string' &&
    (value.album === null || typeof value.album === 'string') &&
    (value.artworkUrl === null || typeof value.artworkUrl === 'string') &&
    (value.previewUrl === null || typeof value.previewUrl === 'string') &&
    (value.trackViewUrl === null || typeof value.trackViewUrl === 'string') &&
    typeof value.source === 'string' &&
    SEARCH_SOURCES.has(value.source)
  );
}

function isSongDetail(value: unknown): value is SongDetail {
  if (!isSong(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    (record.genre === null || typeof record.genre === 'string') &&
    (record.releaseYear === null || typeof record.releaseYear === 'number') &&
    (record.durationMs === null || typeof record.durationMs === 'number') &&
    (record.artworkUrl600 === null || typeof record.artworkUrl600 === 'string')
  );
}

function isSearchResponse(value: unknown): value is SearchResponse {
  return (
    isRecord(value) &&
    Array.isArray(value.songs) &&
    value.songs.every(isSong) &&
    typeof value.showingSavedSongs === 'boolean'
  );
}

function isSongDetailResponse(value: unknown): value is SongDetailResponse {
  return isRecord(value) && isSongDetail(value.song);
}

function isManualSongResponse(value: unknown): value is ManualSongResponse {
  return isRecord(value) && isSong(value.song);
}

function isSaveEntryResponse(value: unknown): value is SaveEntryResponse {
  return (
    isRecord(value) &&
    isRecord(value.entry) &&
    typeof value.entry.id === 'string' &&
    typeof value.entry.clientId === 'string'
  );
}

function readError(value: unknown): string | null {
  if (!isRecord(value) || !('error' in value)) return null;
  const error: unknown = value.error;
  return typeof error === 'string' ? error : null;
}

function AppleMusicBadge({
  trackViewUrl,
  songTitle,
}: {
  trackViewUrl: string | null;
  songTitle: string;
}) {
  if (isSafeExternalUrl(trackViewUrl) && trackViewUrl) {
    return (
      <a
        href={trackViewUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="apple-music-badge"
        aria-label={`Listen to ${songTitle} on Apple Music (opens in new tab)`}
      >
        Apple Music
      </a>
    );
  }
  return <span className="apple-music-badge">Apple Music</span>;
}

export function SearchForm({ memberId }: SearchFormProps) {
  const router = useRouter();
  const isOnline = useSyncExternalStore(
    subscribeOnlineStatus,
    getClientOnlineSnapshot,
    getServerOnlineSnapshot,
  );
  const [query, setQuery] = useState('');
  const [songs, setSongs] = useState<SongSearchResult[]>([]);
  const [showingSavedSongs, setShowingSavedSongs] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [playingSongId, setPlayingSongId] = useState<string | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [detailSong, setDetailSong] = useState<SongDetail | null>(null);
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [manualSongs, setManualSongs] = useState<SongSearchResult[]>([]);
  const [manualTitle, setManualTitle] = useState('');
  const [manualArtist, setManualArtist] = useState('');
  const [manualSubmitting, setManualSubmitting] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [manualNotice, setManualNotice] = useState<string | null>(null);
  const [modalSong, setModalSong] = useState<SongSearchResult | null>(null);
  const [editingDraft, setEditingDraft] = useState<JournalEntryDraft | null>(
    null,
  );
  const [savedEntries, setSavedEntries] = useState<OptimisticSavedEntry[]>([]);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playTrackRef = useRef<{
    songId: string;
    recorded: boolean;
  } | null>(null);

  async function recordPreviewPlay(songId: string, playedMs: number) {
    try {
      const response = await fetch('/api/plays', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          songId,
          origin: 'SEARCH',
          playedMs: Math.min(Math.round(playedMs), 60_000),
          playedAt: new Date().toISOString(),
        }),
      });
      if (response.status === 401) {
        await wipeClientCaches();
        router.replace('/signin');
        router.refresh();
      }
    } catch {
      // Non-fatal: keep audio playback smooth if reporting fails temporarily.
      setAudioError('Could not save preview play right now.');
    }
  }

  function maybeRecordCurrentPreview(audio: HTMLAudioElement | null) {
    const active = playTrackRef.current;
    if (!active || active.recorded || !audio) return;

    const playedMs = audio.currentTime * 1000;
    if (!shouldRecordPreviewPlay(playedMs)) return;

    active.recorded = true;
    void recordPreviewPlay(active.songId, playedMs);
  }

  function stopPreview() {
    const audio = audioRef.current;
    maybeRecordCurrentPreview(audio);
    playTrackRef.current = null;
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    setPlayingSongId(null);
  }

  useEffect(() => {
    return () => {
      const audio = audioRef.current;
      playTrackRef.current = null;
      if (audio) {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      }
    };
  }, []);

  useEffect(() => {
    if (!detailSong) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setDetailSong(null);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [detailSong]);

  useEffect(() => {
    let cancelled = false;

    async function loadPendingOutbox() {
      const records = await listAllOutboxRecords();
      if (cancelled) return;
      const { own } = partitionOutboxForMember(records, memberId);
      setSavedEntries((prev) => {
        const syncedOnly = prev.filter((item) => item.status === 'saved' && item.entryId !== null);
        const queuedItems = own.map(outboxRecordToSavedItem);
        const queuedIds = new Set(queuedItems.map((item) => item.draft.clientId));
        return [
          ...queuedItems,
          ...syncedOnly.filter((item) => !queuedIds.has(item.draft.clientId)),
        ];
      });
    }

    void loadPendingOutbox();
    window.addEventListener(OUTBOX_UPDATED_EVENT, loadPendingOutbox);
    return () => {
      cancelled = true;
      window.removeEventListener(OUTBOX_UPDATED_EVENT, loadPendingOutbox);
    };
  }, [memberId]);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < MIN_QUERY_LENGTH) return;

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setMessage('Searching...');
      const request = async () => {
        if (!navigator.onLine) {
          try {
            const offlineSongs = await searchOfflineCatalogue(trimmed);
            if (controller.signal.aborted) return;
            setSongs(offlineSongs);
            setShowingSavedSongs(true);
            setMessage(
              offlineSongs.length === 0 ? 'No saved songs found.' : null,
            );
          } catch {
            if (controller.signal.aborted) return;
            setSongs([]);
            setShowingSavedSongs(true);
            setMessage('Saved song catalogue could not be loaded.');
          }
          return;
        }

        try {
          const response = await fetch(
            `/api/songs/search?q=${encodeURIComponent(trimmed)}`,
            {
              signal: controller.signal,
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
            setSongs([]);
            setShowingSavedSongs(false);
            setMessage(
              readError(payload) ??
                'Search could not finish. Please try again.',
            );
            return;
          }
          if (!isSearchResponse(payload)) {
            setSongs([]);
            setShowingSavedSongs(false);
            setMessage('Search could not finish. Please try again.');
            return;
          }

          setSongs(payload.songs);
          setShowingSavedSongs(payload.showingSavedSongs);
          setMessage(payload.songs.length === 0 ? 'No songs found.' : null);
        } catch {
          if (controller.signal.aborted) return;
          try {
            const offlineSongs = await searchOfflineCatalogue(trimmed);
            setSongs(offlineSongs);
            setShowingSavedSongs(true);
            setMessage(
              offlineSongs.length === 0 ? 'No saved songs found.' : null,
            );
          } catch {
            setSongs([]);
            setShowingSavedSongs(false);
            setMessage('Search could not finish. Please try again.');
          }
        }
      };

      void request();
    }, DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, isOnline, router]);

  async function togglePreview(song: SongSearchResult) {
    setAudioError(null);
    if (!song.previewUrl || !isSafeExternalUrl(song.previewUrl)) return;

    if (playingSongId === song.id) {
      stopPreview();
      return;
    }

    // Reuse a single audio element so only one 30-second preview can play at a time (FR-12).
    if (!audioRef.current) {
      const element = new Audio();
      element.preload = 'none';
      element.addEventListener('timeupdate', () => {
        maybeRecordCurrentPreview(element);
      });
      element.addEventListener('ended', () => {
        maybeRecordCurrentPreview(element);
        playTrackRef.current = null;
        setPlayingSongId(null);
      });
      element.addEventListener('error', () => {
        playTrackRef.current = null;
        setPlayingSongId(null);
        setAudioError('Preview could not play. Please try another song.');
      });
      audioRef.current = element;
    }

    const audio = audioRef.current;
    maybeRecordCurrentPreview(audio);
    playTrackRef.current = null;
    audio.pause();
    audio.src = song.previewUrl;
    audio.currentTime = 0;

    try {
      await audio.play();
      playTrackRef.current = {
        songId: song.id,
        recorded: false,
      };
      setPlayingSongId(song.id);
    } catch {
      playTrackRef.current = null;
      setPlayingSongId(null);
      setAudioError('Preview could not play. Please try again.');
    }
  }

  async function openDetails(songId: string) {
    setDetailError(null);
    setDetailLoadingId(songId);
    try {
      const response = await fetch(`/api/songs/${encodeURIComponent(songId)}`, {
        headers: { Accept: 'application/json' },
      });

      if (response.status === 401) {
        await wipeClientCaches();
        router.replace('/signin');
        router.refresh();
        return;
      }

      const payload: unknown = await response.json();
      if (!response.ok || !isSongDetailResponse(payload)) {
        setDetailError(readError(payload) ?? 'Could not load song details.');
        setDetailLoadingId(null);
        return;
      }

      setDetailSong(payload.song);
      setDetailLoadingId(null);
    } catch {
      setDetailError('Could not load song details.');
      setDetailLoadingId(null);
    }
  }

  async function handleManualAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = manualTitle.trim();
    const artist = manualArtist.trim();
    setManualError(null);
    setManualNotice(null);

    if (!title || !artist) {
      setManualError('Enter both a song title and an artist.');
      return;
    }

    setManualSubmitting(true);
    try {
      const response = await fetch('/api/songs/manual', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ title, artist }),
      });

      if (response.status === 401) {
        await wipeClientCaches();
        router.replace('/signin');
        router.refresh();
        return;
      }

      const payload: unknown = await response.json();
      if (!response.ok || !isManualSongResponse(payload)) {
        setManualError(readError(payload) ?? 'Could not add song right now.');
        setManualSubmitting(false);
        return;
      }

      setManualSongs((prev) => [payload.song, ...prev]);
      setManualTitle('');
      setManualArtist('');
      setManualNotice('Added to your personal songs.');
      setManualSubmitting(false);
    } catch {
      setManualError('Could not add song right now.');
      setManualSubmitting(false);
    }
  }

  async function submitJournalEntry(
    draft: JournalEntryDraft,
    includeSaveMs: boolean,
  ) {
    if (!navigator.onLine) {
      await putOutboxRecord(toOutboxRecord(memberId, draft, 'pending', null));
      await registerBackgroundSync();
      notifyOutboxUpdated();
      setSavedEntries((prev) =>
        prev.map((item) =>
          item.draft.clientId === draft.clientId
            ? { ...item, status: 'queued', error: null }
            : item,
        ),
      );
      return;
    }

    try {
      const response = await fetch('/api/entries', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          clientId: draft.clientId,
          songId: draft.song.id,
          rating: draft.rating,
          moods: draft.moods,
          context: draft.context || null,
          note: draft.note || null,
          origin: 'SEARCH',
          listenedAt: draft.listenedAt,
          ...(includeSaveMs && draft.saveMs !== undefined
            ? { saveMs: draft.saveMs }
            : {}),
        }),
      });

      if (response.status === 401) {
        await wipeClientCaches();
        router.replace('/signin');
        router.refresh();
        return;
      }

      const payload: unknown = await response.json();

      if (response.ok && isSaveEntryResponse(payload)) {
        if (draft.shared) {
          await fetch('/api/community/shares', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({ entryId: payload.entry.id }),
          }).catch(() => null);
        }
        await deleteOutboxRecord(draft.clientId);
        notifyOutboxUpdated();
        setSavedEntries((prev) =>
          prev.map((item) =>
            item.draft.clientId === draft.clientId
              ? {
                  ...item,
                  status: 'saved',
                  error: null,
                  entryId: payload.entry.id,
                }
              : item,
          ),
        );
        return;
      }

      const errorText =
        readError(payload) ?? 'Entry could not be saved right now.';
      const isClientReject = response.status >= 400 && response.status < 500;
      if (isClientReject) {
        await putOutboxRecord(
          toOutboxRecord(memberId, draft, 'needs_fix', errorText),
        );
      } else {
        await putOutboxRecord(
          toOutboxRecord(memberId, draft, 'pending', null),
        );
        await registerBackgroundSync();
      }
      notifyOutboxUpdated();

      setSavedEntries((prev) =>
        prev.map((item) =>
          item.draft.clientId === draft.clientId
            ? {
                ...item,
                status: isClientReject ? 'needs_fix' : 'retry',
                error: errorText,
              }
            : item,
        ),
      );
    } catch {
      await putOutboxRecord(toOutboxRecord(memberId, draft, 'pending', null));
      await registerBackgroundSync();
      notifyOutboxUpdated();
      setSavedEntries((prev) =>
        prev.map((item) =>
          item.draft.clientId === draft.clientId
            ? {
                ...item,
                status: 'queued',
                error:
                  'Saved on this device. It will sync automatically when you are back online.',
              }
            : item,
        ),
      );
    }
  }

  function handleSaveJournalDraft(draft: JournalEntryDraft) {
    // Persist to IndexedDB outbox first and close the modal at once so an entry is never lost (FR-19, FR-39, G2).
    const initialStatus = navigator.onLine ? 'saved' : 'queued';
    setModalSong(null);
    setEditingDraft(null);
    setSavedEntries((prev) => {
      const exists = prev.some(
        (item) => item.draft.clientId === draft.clientId,
      );
      if (exists) {
        return prev.map((item) =>
          item.draft.clientId === draft.clientId
            ? { ...item, draft, status: initialStatus, error: null }
            : item,
        );
      }
      return [
        { draft, status: initialStatus, error: null, entryId: null },
        ...prev,
      ];
    });
    void putOutboxRecord(toOutboxRecord(memberId, draft, 'pending', null)).then(
      () => submitJournalEntry(draft, navigator.onLine),
    );
  }

  const displayedSongs = [...manualSongs, ...songs];

  return (
    <section className="stack">
      <div className="stack">
        <label htmlFor="song-search">Song search</label>
        {!isOnline ? (
          <p className="muted">
            Live search and audio previews need an internet connection.
            Searching the saved offline catalogue instead.
          </p>
        ) : null}
        <input
          id="song-search"
          type="search"
          className="field-input"
          placeholder={
            isOnline
              ? 'Search by song title or artist'
              : 'Search saved offline catalogue'
          }
          value={query}
          onChange={(event) => {
            const nextQuery = event.target.value;
            setQuery(nextQuery);
            if (nextQuery.trim().length < MIN_QUERY_LENGTH) {
              stopPreview();
              setSongs([]);
              setShowingSavedSongs(false);
              setMessage(null);
            }
          }}
        />
      </div>

      {message ? (
        <p aria-live="polite" className="muted">
          {message}
        </p>
      ) : null}
      {showingSavedSongs ? <p className="muted">Showing saved songs.</p> : null}
      {audioError ? (
        <p role="alert" className="alert">
          {audioError}
        </p>
      ) : null}
      {detailError ? (
        <p role="alert" className="alert">
          {detailError}
        </p>
      ) : null}

      {savedEntries.length > 0 ? (
        <section className="card stack" aria-label="Recently saved entries">
          <h2 className="section-subheading">Recently saved</h2>
          <ul className="song-list">
            {savedEntries.map((item) => (
              <li key={item.draft.clientId} className="song-list-item stack">
                <div className="song-detail-header">
                  <div>
                    <div className="song-title">{item.draft.song.title}</div>
                    <div className="muted">
                      {item.draft.song.artist} · {item.draft.rating}★ ·{' '}
                      {item.draft.moods.map(moodLabelFor).join(', ')}
                    </div>
                  </div>
                  <span
                    className={`status-pill ${item.status === 'saved' || item.status === 'queued' ? 'status-saved' : `status-${item.status}`}`}
                    aria-live="polite"
                  >
                    {item.status === 'saved'
                      ? 'Saved'
                      : item.status === 'queued'
                        ? 'Saved (queued offline)'
                        : item.status === 'needs_fix'
                          ? 'Needs fix'
                          : 'Save failed'}
                  </span>
                </div>

                {item.error ? (
                  <p role="alert" className="alert">
                    {item.error}
                  </p>
                ) : null}

                {item.status !== 'saved' ? (
                  <div className="row">
                    {item.status === 'retry' ||
                    (item.status === 'queued' && isOnline) ? (
                      <button
                        type="button"
                        className="button-primary"
                        onClick={() => {
                          setSavedEntries((prev) =>
                            prev.map((entry) =>
                              entry.draft.clientId === item.draft.clientId
                                ? { ...entry, status: 'saved', error: null }
                                : entry,
                            ),
                          );
                          void submitJournalEntry(item.draft, false);
                        }}
                      >
                        Retry
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="button-secondary"
                      onClick={() => {
                        setModalSong(item.draft.song);
                        setEditingDraft(item.draft);
                      }}
                    >
                      Edit
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <ul className="song-list">
        {displayedSongs.map((song) => {
          const isPlaying = playingSongId === song.id;
          const hasPreview = isSafeExternalUrl(song.previewUrl);
          const hasArt = isSafeExternalUrl(song.artworkUrl);
          const showAppleBadge =
            song.source !== 'MANUAL' &&
            (hasArt || hasPreview || isSafeExternalUrl(song.trackViewUrl));

          return (
            <li
              key={song.id}
              className="song-list-item song-card song-card-clickable"
              onClick={() => {
                setEditingDraft(null);
                setModalSong(song);
              }}
            >
              {hasArt && song.artworkUrl ? (
                // Apple Search API terms prohibit rehosting/proxying artwork; load 100 px art directly and lazily (FR-12, PRD 7.7).
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={song.artworkUrl}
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
                <div>
                  <div className="song-title">{song.title}</div>
                  <div className="muted">{song.artist}</div>
                  {song.album ? (
                    <div className="song-album">{song.album}</div>
                  ) : null}
                </div>

                <div
                  className="song-actions"
                  onClick={(event) => event.stopPropagation()}
                >
                  <button
                    type="button"
                    className="button-primary"
                    onClick={() => {
                      setEditingDraft(null);
                      setModalSong(song);
                    }}
                  >
                    Log entry
                  </button>

                  {hasPreview ? (
                    <button
                      type="button"
                      className="button-secondary"
                      disabled={!isOnline}
                      title={
                        !isOnline
                          ? 'Preview playback needs an internet connection.'
                          : undefined
                      }
                      aria-pressed={isPlaying}
                      aria-label={
                        isPlaying
                          ? `Pause preview of ${song.title} by ${song.artist}`
                          : `Play 30 second preview of ${song.title} by ${song.artist}`
                      }
                      onClick={() => void togglePreview(song)}
                    >
                      {isPlaying ? 'Pause' : 'Play preview'}
                    </button>
                  ) : null}

                  {showAppleBadge ? (
                    <AppleMusicBadge
                      trackViewUrl={song.trackViewUrl}
                      songTitle={song.title}
                    />
                  ) : null}

                  <button
                    type="button"
                    className="button-secondary"
                    disabled={!isOnline || detailLoadingId === song.id}
                    title={
                      !isOnline
                        ? 'Song details need an internet connection.'
                        : undefined
                    }
                    onClick={() => void openDetails(song.id)}
                  >
                    {detailLoadingId === song.id ? 'Loading...' : 'Details'}
                  </button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      <section className="card stack" aria-labelledby="manual-song-heading">
        <h2 id="manual-song-heading">Add it yourself</h2>
        <p className="muted">
          {isOnline
            ? "Can't find a song? Add it by hand. Manual songs are visible only to you and have no preview audio."
            : 'Adding a manual song needs an internet connection.'}
        </p>

        <form className="stack" onSubmit={(event) => void handleManualAdd(event)}>
          <div className="stack">
            <label htmlFor="manual-song-title">Song title</label>
            <input
              id="manual-song-title"
              type="text"
              className="field-input"
              required
              disabled={!isOnline}
              maxLength={MANUAL_SONG_MAX_LENGTH}
              value={manualTitle}
              onChange={(event) => setManualTitle(event.target.value)}
            />
          </div>

          <div className="stack">
            <label htmlFor="manual-song-artist">Artist</label>
            <input
              id="manual-song-artist"
              type="text"
              className="field-input"
              required
              disabled={!isOnline}
              maxLength={MANUAL_SONG_MAX_LENGTH}
              value={manualArtist}
              onChange={(event) => setManualArtist(event.target.value)}
            />
          </div>

          <div className="row">
            <button
              type="submit"
              className="button-primary"
              disabled={
                !isOnline ||
                manualSubmitting ||
                manualTitle.trim().length === 0 ||
                manualArtist.trim().length === 0
              }
            >
              {manualSubmitting ? 'Adding...' : 'Add song'}
            </button>
          </div>

          {manualNotice ? (
            <p aria-live="polite" className="muted">
              {manualNotice}
            </p>
          ) : null}
          {manualError ? (
            <p role="alert" className="alert">
              {manualError}
            </p>
          ) : null}
        </form>
      </section>

      {modalSong ? (
        <JournalModal
          song={modalSong}
          initialDraft={editingDraft}
          shareDisabled={!isOnline}
          onClose={() => {
            setModalSong(null);
            setEditingDraft(null);
          }}
          onSave={handleSaveJournalDraft}
        />
      ) : null}

      {detailSong ? (
        <div
          className="song-detail-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="song-detail-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setDetailSong(null);
            }
          }}
        >
          <div className="song-detail-dialog stack">
            <div className="song-detail-header">
              <h2 id="song-detail-title">{detailSong.title}</h2>
              <button
                type="button"
                className="button-secondary"
                onClick={() => setDetailSong(null)}
              >
                Close
              </button>
            </div>

            {isSafeExternalUrl(detailSong.artworkUrl600) &&
            detailSong.artworkUrl600 ? (
              // Load 600x600 art on the detail view only directly from Apple CDN (FR-12, PRD 7.7).
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={detailSong.artworkUrl600}
                alt={`Album artwork for ${detailSong.title} by ${detailSong.artist}`}
                width={600}
                height={600}
                loading="lazy"
                decoding="async"
                className="song-art-600"
              />
            ) : (
              <div
                className="song-art-placeholder song-art-600-placeholder"
                aria-hidden="true"
              >
                ♪
              </div>
            )}

            <div className="stack">
              <p className="muted">
                <strong>Artist:</strong> {detailSong.artist}
              </p>
              {detailSong.album ? (
                <p className="muted">
                  <strong>Album:</strong> {detailSong.album}
                </p>
              ) : null}
              {detailSong.genre ? (
                <p className="muted">
                  <strong>Genre:</strong> {detailSong.genre}
                </p>
              ) : null}
              {detailSong.releaseYear ? (
                <p className="muted">
                  <strong>Year:</strong> {detailSong.releaseYear}
                </p>
              ) : null}
              {formatDurationMs(detailSong.durationMs) ? (
                <p className="muted">
                  <strong>Duration:</strong>{' '}
                  {formatDurationMs(detailSong.durationMs)}
                </p>
              ) : null}
            </div>

            <div className="song-actions">
              <button
                type="button"
                className="button-primary"
                onClick={() => {
                  const target = detailSong;
                  setDetailSong(null);
                  setEditingDraft(null);
                  setModalSong(target);
                }}
              >
                Log entry
              </button>

              {isSafeExternalUrl(detailSong.previewUrl) ? (
                <button
                  type="button"
                  className="button-secondary"
                  aria-pressed={playingSongId === detailSong.id}
                  onClick={() => void togglePreview(detailSong)}
                >
                  {playingSongId === detailSong.id ? 'Pause' : 'Play preview'}
                </button>
              ) : null}

              {detailSong.source !== 'MANUAL' &&
              (isSafeExternalUrl(detailSong.artworkUrl600) ||
                isSafeExternalUrl(detailSong.previewUrl) ||
                isSafeExternalUrl(detailSong.trackViewUrl)) ? (
                <AppleMusicBadge
                  trackViewUrl={detailSong.trackViewUrl}
                  songTitle={detailSong.title}
                />
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
