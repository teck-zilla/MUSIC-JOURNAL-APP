import { describe, expect, it } from 'vitest';

import {
  MAX_PREVIEW_PLAY_MS,
  MIN_PLAY_MS,
  createPlaySchema,
  resolvePlayedAtUtc,
} from '../lib/plays';
import { shouldRecordPreviewPlay } from '../lib/song-display';

describe('preview play validation (FR-13)', () => {
  it('requires at least 5 seconds of playback to filter accidental taps', () => {
    expect(MIN_PLAY_MS).toBe(5000);
    expect(shouldRecordPreviewPlay(4999)).toBe(false);
    expect(shouldRecordPreviewPlay(5000)).toBe(true);
    expect(shouldRecordPreviewPlay(30000)).toBe(true);

    expect(
      createPlaySchema.safeParse({
        songId: 'song_1',
        origin: 'SEARCH',
        playedMs: 4999,
      }).success,
    ).toBe(false);

    expect(
      createPlaySchema.safeParse({
        songId: 'song_1',
        origin: 'SEARCH',
        playedMs: 5000,
      }).success,
    ).toBe(true);
  });

  it('rejects invalid origins, empty songIds, and out-of-range durations', () => {
    expect(
      createPlaySchema.safeParse({
        songId: '   ',
        origin: 'SEARCH',
        playedMs: 6000,
      }).success,
    ).toBe(false);

    expect(
      createPlaySchema.safeParse({
        songId: 'song_1',
        origin: 'UNKNOWN',
        playedMs: 6000,
      }).success,
    ).toBe(false);

    expect(
      createPlaySchema.safeParse({
        songId: 'song_1',
        origin: 'DISCOVER',
        playedMs: MAX_PREVIEW_PLAY_MS + 1,
      }).success,
    ).toBe(false);
  });

  it('resolves playedAt in UTC and rejects out-of-bounds timestamps', () => {
    const now = new Date('2026-12-28T01:00:00.000Z');
    expect(resolvePlayedAtUtc(undefined, now)?.toISOString()).toBe(
      '2026-12-28T01:00:00.000Z',
    );
    expect(
      resolvePlayedAtUtc('2026-12-28T00:59:30.000Z', now)?.toISOString(),
    ).toBe('2026-12-28T00:59:30.000Z');
    expect(resolvePlayedAtUtc('1999-12-31T23:59:59.000Z', now)).toBeNull();
    expect(resolvePlayedAtUtc('2026-12-28T01:06:00.000Z', now)).toBeNull();
  });
});
