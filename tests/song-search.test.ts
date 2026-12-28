import { describe, expect, it } from 'vitest';

import {
  ITUNES_RESULT_LIMIT,
  MANUAL_SONG_MAX_LENGTH,
  createManualSongSchema,
  formatDurationMs,
  isSafeExternalUrl,
  parseItunesResponse,
  queryKeyFor,
  searchQuerySchema,
  songIdParamsSchema,
  startOfUtcDay,
  toArtworkUrl600,
} from '../lib/song-search';

function itunesPayload(count: number) {
  return {
    resultCount: count,
    results: Array.from({ length: count }, (_, index) => ({
      trackId: index + 1,
      trackName: `Song ${index + 1}`,
      artistName: `Artist ${index + 1}`,
      collectionName: `Album ${index + 1}`,
      primaryGenreName: 'Pop',
      releaseDate: '2026-10-13T19:42:00Z',
      trackTimeMillis: 210000,
      artworkUrl100: 'https://example.test/art100.jpg',
      previewUrl: 'https://example.test/preview.m4a',
      trackViewUrl: 'https://example.test/song',
    })),
  };
}

describe('song search helpers', () => {
  it('accepts a trimmed query of at least two characters', () => {
    expect(searchQuerySchema.parse({ q: '  abc  ' })).toEqual({ q: 'abc' });
    expect(searchQuerySchema.safeParse({ q: 'a' }).success).toBe(false);
  });

  it('makes a stable cache key from case and spacing', () => {
    expect(queryKeyFor('  Too  High ')).toBe(queryKeyFor('too high'));
    expect(queryKeyFor('too high')).toHaveLength(64);
  });

  it('caps iTunes results at 20 and maps public song fields', () => {
    const songs = parseItunesResponse(itunesPayload(ITUNES_RESULT_LIMIT + 5));
    expect(songs).toHaveLength(ITUNES_RESULT_LIMIT);
    expect(songs[0]).toMatchObject({
      itunesTrackId: 1,
      title: 'Song 1',
      artist: 'Artist 1',
      album: 'Album 1',
      genre: 'Pop',
      releaseYear: 2026,
      durationMs: 210000,
      source: 'ITUNES',
    });
  });

  it('rejects an invalid iTunes payload', () => {
    expect(() =>
      parseItunesResponse({ resultCount: 1, results: [{}] }),
    ).toThrow('Invalid iTunes response');
  });

  it('deduplicates trackIds and treats empty optional URLs as null', () => {
    const songs = parseItunesResponse({
      resultCount: 3,
      results: [
        {
          trackId: 42,
          trackName: 'Song A',
          artistName: 'Artist A',
          previewUrl: '',
          artworkUrl100: '',
          trackViewUrl: 'https://example.test/song-a',
        },
        {
          trackId: 42,
          trackName: 'Song A Duplicate',
          artistName: 'Artist A',
        },
        {
          trackId: 99,
          trackName: 'Song B',
          artistName: 'Artist B',
          collectionName: null,
        },
      ],
    });
    expect(songs).toHaveLength(2);
    expect(songs[0]).toMatchObject({
      itunesTrackId: 42,
      previewUrl: null,
      artworkUrl: null,
      trackViewUrl: 'https://example.test/song-a',
    });
    expect(songs[1]).toMatchObject({
      itunesTrackId: 99,
      album: null,
    });
  });

  it('returns an empty list when iTunes finds zero matches', () => {
    expect(parseItunesResponse({ resultCount: 0, results: [] })).toEqual([]);
  });

  it('accepts iTunes trackIds larger than 32-bit signed INT4', () => {
    const songs = parseItunesResponse({
      resultCount: 1,
      results: [
        {
          trackId: 6815465323,
          trackName: 'New Release',
          artistName: 'Modern Artist',
        },
      ],
    });
    expect(songs).toHaveLength(1);
    expect(songs[0]?.itunesTrackId).toBe(6815465323);
    expect(BigInt(songs[0]?.itunesTrackId ?? 0)).toBe(BigInt('6815465323'));
  });

  it('starts the daily counter at UTC midnight', () => {
    expect(
      startOfUtcDay(new Date('2026-11-24T23:59:59.000Z')).toISOString(),
    ).toBe('2026-11-24T00:00:00.000Z');
  });

  it('validates song detail route params and builds 600px detail art URLs (FR-12)', () => {
    expect(songIdParamsSchema.safeParse({ id: 'ck_song_123' }).success).toBe(true);
    expect(songIdParamsSchema.safeParse({ id: '   ' }).success).toBe(false);

    expect(
      toArtworkUrl600('https://is1-ssl.mzstatic.com/image/thumb/Music/v4/100x100bb.jpg'),
    ).toBe('https://is1-ssl.mzstatic.com/image/thumb/Music/v4/600x600bb.jpg');
    expect(toArtworkUrl600(null)).toBeNull();
    expect(toArtworkUrl600('javascript:alert(1)')).toBeNull();

    expect(isSafeExternalUrl('https://music.apple.com/us/album/id123')).toBe(true);
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalUrl(null)).toBe(false);

    expect(formatDurationMs(210000)).toBe('3:30');
    expect(formatDurationMs(65000)).toBe('1:05');
    expect(formatDurationMs(null)).toBeNull();
  });

  it('validates manual song title and artist strictly up to 200 characters (FR-14)', () => {
    expect(
      createManualSongSchema.parse({
        title: '  Lagos Nights  ',
        artist: '  Indie Collective  ',
      }),
    ).toEqual({ title: 'Lagos Nights', artist: 'Indie Collective' });

    expect(
      createManualSongSchema.safeParse({ title: '   ', artist: 'Artist' })
        .success,
    ).toBe(false);

    expect(
      createManualSongSchema.safeParse({
        title: 'a'.repeat(MANUAL_SONG_MAX_LENGTH + 1),
        artist: 'Artist',
      }).success,
    ).toBe(false);

    expect(
      createManualSongSchema.safeParse({
        title: 'Song',
        artist: 'a'.repeat(MANUAL_SONG_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);

    expect(
      createManualSongSchema.safeParse({
        title: 'Song',
        artist: 'Artist',
        createdByUserId: 'spoofed',
      }).success,
    ).toBe(false);
  });
});
