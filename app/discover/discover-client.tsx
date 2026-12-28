'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { wipeClientCaches } from '@/lib/client-cache';
import type { DiscoverResponse, DiscoverSongCard } from '@/lib/discover';
import {
  MOOD_OPTIONS,
  moodLabelFor,
  type MoodValue,
} from '@/lib/entry-constants';
import {
  deleteOutboxRecord,
  memberCacheKey,
  putOutboxRecord,
  readMemberCache,
  saveMemberCache,
} from '@/lib/offline-store';
import {
  notifyOutboxUpdated,
  registerBackgroundSync,
} from '@/lib/offline-sync';
import { isSafeExternalUrl, shouldRecordPreviewPlay } from '@/lib/song-display';
import {
  JournalModal,
  type JournalEntryDraft,
} from '../search/journal-modal';

type DiscoverClientProps = {
  memberId: string;
  initialData: DiscoverResponse;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readError(value: unknown): string | null {
  if (!isRecord(value) || !('error' in value)) return null;
  return typeof value.error === 'string' ? value.error : null;
}

function isDiscoverPayload(value: unknown): value is DiscoverResponse {
  return (
    isRecord(value) &&
    (value.mode === 'PERSONALIZED' || value.mode === 'STARTER_PICKS') &&
    Array.isArray(value.feed) &&
    Array.isArray(value.carousels)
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

export function DiscoverClient({
  memberId,
  initialData,
}: DiscoverClientProps) {
  const router = useRouter();
  const isOnline = useSyncExternalStore(
    subscribeOnlineStatus,
    getClientOnlineSnapshot,
    getServerOnlineSnapshot,
  );

  const [data, setData] = useState<DiscoverResponse>(initialData);
  const [selectedMood, setSelectedMood] = useState<MoodValue | null>(
    initialData.mood,
  );
  const [loadingFeed, setLoadingFeed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playingSongId, setPlayingSongId] = useState<string | null>(null);
  const [whyBySongId, setWhyBySongId] = useState<Record<string, string>>({});
  const [whyLoadingId, setWhyLoadingId] = useState<string | null>(null);
  const [modalSong, setModalSong] = useState<DiscoverSongCard | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playTrackRef = useRef<{ songId: string; recorded: boolean } | null>(
    null,
  );
  const isFirstMoodRender = useRef(true);

  // Cache latest Discover bundle in member-keyed IndexedDB for offline reads (FR-39, FR-40).
  useEffect(() => {
    if (!isOnline) return;
    const key = memberCacheKey('discover', memberId, data.mood ?? 'ALL');
    void saveMemberCache(key, memberId, data);
  }, [data, isOnline, memberId]);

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
    if (isFirstMoodRender.current) {
      isFirstMoodRender.current = false;
      return;
    }

    const controller = new AbortController();
    const key = memberCacheKey('discover', memberId, selectedMood ?? 'ALL');

    async function loadDiscover() {
      if (!navigator.onLine) {
        const cached = await readMemberCache<DiscoverResponse>(key, memberId);
        if (!controller.signal.aborted && cached) {
          setData(cached);
        }
        return;
      }

      setLoadingFeed(true);
      setError(null);
      try {
        const url = selectedMood
          ? `/api/discover?mood=${encodeURIComponent(selectedMood)}`
          : '/api/discover';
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
        if (!response.ok || !isDiscoverPayload(payload)) {
          setError(readError(payload) ?? 'Could not load Discover right now.');
          setLoadingFeed(false);
          return;
        }

        setData(payload);
        setLoadingFeed(false);
      } catch {
        if (controller.signal.aborted) return;
        const cached = await readMemberCache<DiscoverResponse>(key, memberId);
        if (cached) {
          setData(cached);
        } else {
          setError('Could not load Discover right now.');
        }
        setLoadingFeed(false);
      }
    }

    void loadDiscover();
    return () => controller.abort();
  }, [selectedMood, memberId, router]);

  async function recordDiscoverPlay(songId: string, playedMs: number) {
    try {
      const response = await fetch('/api/plays', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          songId,
          origin: 'DISCOVER',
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
      return;
    }
  }

  function maybeRecordPlay(audio: HTMLAudioElement | null) {
    const active = playTrackRef.current;
    if (!active || active.recorded || !audio) return;
    const playedMs = audio.currentTime * 1000;
    if (!shouldRecordPreviewPlay(playedMs)) return;
    active.recorded = true;
    void recordDiscoverPlay(active.songId, playedMs);
  }

  async function togglePreview(song: DiscoverSongCard) {
    setError(null);
    if (!isOnline || !song.previewUrl || !isSafeExternalUrl(song.previewUrl)) {
      return;
    }

    if (playingSongId === song.id) {
      const audio = audioRef.current;
      maybeRecordPlay(audio);
      playTrackRef.current = null;
      if (audio) {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      }
      setPlayingSongId(null);
      return;
    }

    if (!audioRef.current) {
      const element = new Audio();
      element.preload = 'none';
      element.addEventListener('timeupdate', () => maybeRecordPlay(element));
      element.addEventListener('ended', () => {
        maybeRecordPlay(element);
        playTrackRef.current = null;
        setPlayingSongId(null);
      });
      element.addEventListener('error', () => {
        playTrackRef.current = null;
        setPlayingSongId(null);
        setError('Preview could not play. Please try another song.');
      });
      audioRef.current = element;
    }

    const audio = audioRef.current;
    maybeRecordPlay(audio);
    playTrackRef.current = null;
    audio.pause();
    audio.src = song.previewUrl;
    audio.currentTime = 0;

    try {
      await audio.play();
      playTrackRef.current = { songId: song.id, recorded: false };
      setPlayingSongId(song.id);
    } catch {
      playTrackRef.current = null;
      setPlayingSongId(null);
      setError('Preview could not play. Please try again.');
    }
  }

  async function requestWhy(songId: string) {
    if (!isOnline || whyLoadingId === songId) return;
    setWhyLoadingId(songId);
    setError(null);

    try {
      const response = await fetch('/api/discover/why', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ songId }),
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
        typeof payload.sentence !== 'string'
      ) {
        setError(readError(payload) ?? 'Could not explain this suggestion.');
        setWhyLoadingId(null);
        return;
      }

      const sentence = payload.sentence;
      setWhyBySongId((prev) => ({ ...prev, [songId]: sentence }));
      setWhyLoadingId(null);
    } catch {
      setError('Could not explain this suggestion.');
      setWhyLoadingId(null);
    }
  }

  async function handleLogFromDiscover(draft: JournalEntryDraft) {
    setModalSong(null);
    setSaveNotice(
      navigator.onLine
        ? `Saved "${draft.song.title}" to your journal.`
        : `Queued "${draft.song.title}" offline for sync.`,
    );

    const outboxRecord = {
      clientId: draft.clientId,
      memberId,
      status: 'pending' as const,
      error: null,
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
        origin: 'DISCOVER' as const,
        listenedAt: draft.listenedAt,
        saveMs: draft.saveMs,
      },
    };

    await putOutboxRecord(outboxRecord);

    if (!navigator.onLine) {
      await registerBackgroundSync();
      notifyOutboxUpdated();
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
          origin: 'DISCOVER',
          listenedAt: draft.listenedAt,
          ...(draft.saveMs !== undefined ? { saveMs: draft.saveMs } : {}),
        }),
      });

      if (response.status === 401) {
        await wipeClientCaches();
        router.replace('/signin');
        router.refresh();
        return;
      }

      if (response.ok) {
        const createdBody: unknown = await response.json().catch(() => null);
        const createdEntryId =
          isRecord(createdBody) &&
          isRecord(createdBody.entry) &&
          typeof createdBody.entry.id === 'string'
            ? createdBody.entry.id
            : null;
        if (draft.shared && createdEntryId) {
          await fetch('/api/community/shares', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({ entryId: createdEntryId }),
          }).catch(() => null);
        }
        await deleteOutboxRecord(draft.clientId);
        // FR-28: Remove already-journaled song from Discover immediately.
        setData((prev) => ({
          ...prev,
          feed: prev.feed.filter((item) => item.id !== draft.song.id),
          carousels: prev.carousels.map((carousel) => ({
            ...carousel,
            songs: carousel.songs.filter((item) => item.id !== draft.song.id),
          })),
        }));
        notifyOutboxUpdated();
        return;
      }

      const payload: unknown = await response.json();
      const message = readError(payload) ?? 'Entry needs review before saving.';
      if (response.status >= 400 && response.status < 500) {
        await putOutboxRecord({
          ...outboxRecord,
          status: 'needs_fix',
          error: message,
        });
      }
      notifyOutboxUpdated();
      setError(message);
    } catch {
      await registerBackgroundSync();
      notifyOutboxUpdated();
    }
  }

  function renderSongCard(song: DiscoverSongCard) {
    const isPlaying = playingSongId === song.id;
    const hasPreview = isSafeExternalUrl(song.previewUrl);
    const hasArt = isSafeExternalUrl(song.artworkUrl);
    const showAppleBadge =
      song.source !== 'MANUAL' &&
      (hasArt || hasPreview || isSafeExternalUrl(song.trackViewUrl));
    const whySentence = whyBySongId[song.id];

    return (
      <li key={song.id} className="song-list-item song-card">
        {hasArt && song.artworkUrl ? (
          // Load 100 px album art directly and lazily from Apple CDN without rehosting (FR-12, PRD 7.7).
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
            {song.album ? <div className="song-album">{song.album}</div> : null}
          </div>

          {song.moods.length > 0 ? (
            <div className="entry-meta-row">
              {song.moods.map((mood) => (
                <span key={mood} className="meta-pill">
                  {moodLabelFor(mood)}
                </span>
              ))}
              {song.genre ? (
                <span className="meta-pill">{song.genre}</span>
              ) : null}
            </div>
          ) : null}

          {whySentence ? (
            <p className="why-sentence" aria-live="polite">
              {whySentence}
            </p>
          ) : null}

          <div className="song-actions">
            <button
              type="button"
              className="button-primary"
              onClick={() => setModalSong(song)}
            >
              Log entry
            </button>

            {hasPreview ? (
              <button
                type="button"
                className="button-secondary"
                disabled={!isOnline}
                aria-pressed={isPlaying}
                onClick={() => void togglePreview(song)}
              >
                {isPlaying ? 'Pause' : 'Play preview'}
              </button>
            ) : null}

            {showAppleBadge &&
            isSafeExternalUrl(song.trackViewUrl) &&
            song.trackViewUrl ? (
              <a
                href={song.trackViewUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="apple-music-badge"
                aria-label={`Listen to ${song.title} on Apple Music (opens in new tab)`}
              >
                Apple Music
              </a>
            ) : showAppleBadge ? (
              <span className="apple-music-badge">Apple Music</span>
            ) : null}

            <button
              type="button"
              className="button-secondary"
              disabled={!isOnline || whyLoadingId === song.id}
              onClick={() => void requestWhy(song.id)}
            >
              {whyLoadingId === song.id ? 'Checking...' : 'Why this?'}
            </button>
          </div>
        </div>
      </li>
    );
  }

  return (
    <div className="stack">
      <div className="stack">
        <h1>
          {data.mode === 'STARTER_PICKS'
            ? 'Starter Picks'
            : 'Discover For You'}
        </h1>
        <p className="muted">
          {data.mode === 'STARTER_PICKS'
            ? 'Rate 3 or more catalogue songs 4 or 5 stars to unlock personalized recommendations.'
            : 'Songs matched to your recent ratings, moods, and genres.'}
        </p>
      </div>

      {/* Mood filter chips (FR-26) */}
      <div className="chip-group" role="group" aria-label="Filter Discover by mood">
        <button
          type="button"
          className={`chip-toggle${selectedMood === null ? ' is-active' : ''}`}
          aria-pressed={selectedMood === null}
          onClick={() => setSelectedMood(null)}
        >
          All moods
        </button>
        {MOOD_OPTIONS.map((option) => {
          const active = selectedMood === option.value;
          return (
            <button
              key={option.value}
              type="button"
              className={`chip-toggle${active ? ' is-active' : ''}`}
              aria-pressed={active}
              onClick={() => setSelectedMood(active ? null : option.value)}
            >
              {option.label}
            </button>
          );
        })}
      </div>

      {saveNotice ? (
        <p aria-live="polite" className="muted">
          {saveNotice}
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="alert">
          {error}
        </p>
      ) : null}

      {loadingFeed ? (
        <p aria-live="polite" className="muted">
          Updating suggestions...
        </p>
      ) : null}

      {!loadingFeed && data.feed.length === 0 ? (
        <section className="card stack">
          <p className="muted">
            No Discover songs are available for this mood yet. Seed the offline
            catalogue or log more songs with ratings of 4 or 5 stars to populate
            Discover.
          </p>
        </section>
      ) : (
        <ul className="song-list">{data.feed.map(renderSongCard)}</ul>
      )}

      {/* Mood carousels for top 3 moods (FR-26) */}
      {data.carousels.map((carousel) => (
        <section
          key={carousel.mood}
          className="stack"
          aria-labelledby={`carousel-${carousel.mood}`}
        >
          <h2 id={`carousel-${carousel.mood}`} className="section-subheading">
            More {moodLabelFor(carousel.mood)} songs
          </h2>
          <ul className="song-list">{carousel.songs.map(renderSongCard)}</ul>
        </section>
      ))}

      {modalSong ? (
        <JournalModal
          song={modalSong}
          shareDisabled={!isOnline}
          onClose={() => setModalSong(null)}
          onSave={(draft) => void handleLogFromDiscover(draft)}
        />
      ) : null}
    </div>
  );
}
