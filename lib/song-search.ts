import { createHash } from 'node:crypto';
import type { Song, SongSource } from '@prisma/client';
import { z } from 'zod';
import {
  MANUAL_SONG_MAX_LENGTH,
  formatDurationMs,
  isSafeExternalUrl,
  toArtworkUrl600,
  type SongDetail,
  type SongSearchResult,
} from './song-display';

export {
  MANUAL_SONG_MAX_LENGTH,
  formatDurationMs,
  isSafeExternalUrl,
  toArtworkUrl600,
  type SongDetail,
  type SongSearchResult,
};

export const SEARCH_DEBOUNCE_MS = 300;
export const SEARCH_MIN_QUERY_LENGTH = 2;
export const ITUNES_RESULT_LIMIT = 20;
export const ITUNES_TIMEOUT_MS = 3000;
export const ITUNES_CALLS_PER_MINUTE = 15;
export const DAILY_SEARCH_LIMIT = 200;
export const SEARCH_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const ITUNES_CALL_EVENT = 'ITUNES_CALL';

export const searchQuerySchema = z.object({
  q: z.string().trim().min(SEARCH_MIN_QUERY_LENGTH),
});

export const songIdParamsSchema = z.object({
  id: z.string().trim().min(1).max(64),
});

// Strict two-field schema matching FR-14: title and artist only, up to 200 characters each.
export const createManualSongSchema = z
  .object({
    title: z.string().trim().min(1).max(MANUAL_SONG_MAX_LENGTH),
    artist: z.string().trim().min(1).max(MANUAL_SONG_MAX_LENGTH),
  })
  .strict();

const optionalUrlSchema = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.url().optional(),
);

const itunesTrackSchema = z.object({
  // Newer iTunes trackIds exceed 32-bit INT4 (e.g. 6815465323); allow any safe positive JS integer.
  trackId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  trackName: z.string().min(1),
  artistName: z.string().min(1),
  collectionName: z.string().nullish(),
  primaryGenreName: z.string().nullish(),
  releaseDate: z.string().nullish(),
  trackTimeMillis: z.number().int().nonnegative().nullish(),
  artworkUrl100: optionalUrlSchema.nullish(),
  previewUrl: optionalUrlSchema.nullish(),
  trackViewUrl: optionalUrlSchema.nullish(),
});

const itunesEnvelopeSchema = z.object({
  resultCount: z.number().int().nonnegative(),
  results: z.array(z.unknown()),
});

export type SongCandidate = {
  itunesTrackId: number;
  title: string;
  artist: string;
  album: string | null;
  genre: string | null;
  releaseYear: number | null;
  durationMs: number | null;
  artworkUrl: string | null;
  previewUrl: string | null;
  trackViewUrl: string | null;
  source: SongSource;
};

export type SongSearchResponse = {
  songs: SongSearchResult[];
  showingSavedSongs: boolean;
};

function clampText(value: string, maxLength: number): string {
  return value.trim().slice(0, maxLength);
}

function parseReleaseYear(releaseDate: string | null | undefined): number | null {
  if (!releaseDate) return null;
  const match = /^(\d{4})/.exec(releaseDate);
  const year = match?.[1];
  return year ? Number(year) : null;
}

export function normalizeQuery(query: string): string {
  return query.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en');
}

export function queryKeyFor(query: string): string {
  return createHash('sha256').update(normalizeQuery(query)).digest('hex');
}

export function startOfUtcDay(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

export function parseItunesResponse(payload: unknown): SongCandidate[] {
  const envelope = itunesEnvelopeSchema.safeParse(payload);
  if (!envelope.success) {
    throw new Error('Invalid iTunes response');
  }

  const seenTrackIds = new Set<number>();
  const parsed: SongCandidate[] = [];

  for (const rawTrack of envelope.data.results) {
    const trackResult = itunesTrackSchema.safeParse(rawTrack);
    if (!trackResult.success) continue;
    const track = trackResult.data;
    if (seenTrackIds.has(track.trackId)) continue;
    seenTrackIds.add(track.trackId);

    parsed.push({
      itunesTrackId: track.trackId,
      title: clampText(track.trackName, 300),
      artist: clampText(track.artistName, 300),
      album: track.collectionName ? clampText(track.collectionName, 300) : null,
      genre: track.primaryGenreName
        ? clampText(track.primaryGenreName, 60)
        : null,
      releaseYear: parseReleaseYear(track.releaseDate),
      durationMs: track.trackTimeMillis ?? null,
      artworkUrl: track.artworkUrl100 ?? null,
      previewUrl: track.previewUrl ?? null,
      trackViewUrl: track.trackViewUrl ?? null,
      source: 'ITUNES',
    });

    if (parsed.length >= ITUNES_RESULT_LIMIT) break;
  }

  if (envelope.data.results.length > 0 && parsed.length === 0) {
    throw new Error('Invalid iTunes response');
  }

  return parsed;
}

export function toSongResult(song: Song): SongSearchResult {
  return {
    id: song.id,
    title: song.title,
    artist: song.artist,
    album: song.album,
    artworkUrl: song.artworkUrl,
    previewUrl: song.previewUrl,
    trackViewUrl: song.trackViewUrl,
    source: song.source,
  };
}

export function toSongResults(songs: Song[]): SongSearchResult[] {
  return songs.map(toSongResult);
}

export function toSongDetail(song: Song): SongDetail {
  return {
    id: song.id,
    title: song.title,
    artist: song.artist,
    album: song.album,
    artworkUrl: song.artworkUrl,
    previewUrl: song.previewUrl,
    trackViewUrl: song.trackViewUrl,
    source: song.source,
    genre: song.genre,
    releaseYear: song.releaseYear,
    durationMs: song.durationMs,
    artworkUrl600: toArtworkUrl600(song.artworkUrl),
  };
}
