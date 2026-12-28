import { describe, expect, it } from 'vitest';

import {
  computeCurrentStreakDays,
  computeInsights,
  formatHourRange,
  INSIGHTS_MIN_ENTRIES,
  insightsQuerySchema,
  type InsightsEntryInput,
} from '../lib/insights';

const NOW = new Date('2026-10-15T18:00:00Z');

function daysAgo(days: number, hourUtc = 12): string {
  const dt = new Date(NOW.getTime() - days * 86_400_000);
  dt.setUTCHours(hourUtc, 0, 0, 0);
  return dt.toISOString();
}

describe('Insights query validation (PRD 7.4, FR-31)', () => {
  it('defaults omitted range to 30d and accepts 7d, 30d, 90d, all only', () => {
    expect(insightsQuerySchema.parse({})).toEqual({ range: '30d' });
    expect(insightsQuerySchema.parse({ range: '7d' })).toEqual({ range: '7d' });
    expect(insightsQuerySchema.parse({ range: '90d' })).toEqual({
      range: '90d',
    });
    expect(insightsQuerySchema.parse({ range: 'all' })).toEqual({
      range: 'all',
    });
    expect(insightsQuerySchema.safeParse({ range: '365d' }).success).toBe(
      false,
    );
  });
});

describe('Insights calculations (FR-31, FR-32, FR-33)', () => {
  const sampleEntries: InsightsEntryInput[] = [
    {
      rating: 5,
      moods: ['FOCUSED', 'CHILL'],
      context: 'Late night coding',
      listenedAt: '2026-10-15T17:00:00Z', // Africa/Lagos (UTC+1) = 18:00
      artist: 'Wizkid',
      genre: 'Afrobeats',
    },
    {
      rating: 4,
      moods: ['FOCUSED'],
      context: 'late night coding',
      listenedAt: '2026-10-14T17:30:00Z', // Africa/Lagos = 18:30
      artist: 'Wizkid',
      genre: 'Afrobeats',
    },
    {
      rating: 5,
      moods: ['ENERGETIC', 'HYPE'],
      context: 'Commute',
      listenedAt: '2026-10-13T08:00:00Z', // Africa/Lagos = 09:00
      artist: 'Burna Boy',
      genre: 'Afrobeats',
    },
    {
      rating: 3,
      moods: ['MELANCHOLIC'],
      context: 'Study',
      listenedAt: '2026-10-10T17:15:00Z', // Africa/Lagos = 18:15
      artist: 'Tems',
      genre: 'R&B/Soul',
    },
    {
      rating: 2,
      moods: ['CHILL'],
      context: null,
      listenedAt: '2026-10-09T10:00:00Z',
      artist: 'Sade',
      genre: null,
    },
    {
      rating: 1,
      moods: ['NOSTALGIC'],
      context: 'Commute',
      listenedAt: '2026-08-01T10:00:00Z', // outside 30d, inside 90d
      artist: 'Fela Kuti',
      genre: 'Jazz',
    },
  ];

  it('computes mood breakdown, rating distribution, top artists/genres, and all 5 habit metrics', () => {
    const result = computeInsights({
      range: '30d',
      timezone: 'Africa/Lagos',
      allEntries: sampleEntries,
      previewPlaysThisWeek: 7,
      now: NOW,
    });

    expect(result.hasEnoughEntries).toBe(true);
    expect(result.entryCount).toBe(5);
    expect(result.totalEntryCount).toBe(6);
    expect(result.minEntriesRequired).toBe(INSIGHTS_MIN_ENTRIES);

    // Mood breakdown: FOCUSED (2/5 = 40%), CHILL (2/5 = 40%)
    const focused = result.moodBreakdown.find((m) => m.mood === 'FOCUSED');
    const chill = result.moodBreakdown.find((m) => m.mood === 'CHILL');
    expect(focused).toEqual({ mood: 'FOCUSED', entryCount: 2, sharePercent: 40 });
    expect(chill).toEqual({ mood: 'CHILL', entryCount: 2, sharePercent: 40 });

    // Rating distribution (1..5) and average (5+4+5+3+2 = 19 / 5 = 3.8)
    expect(result.ratingDistribution).toEqual([
      { rating: 1, count: 0 },
      { rating: 2, count: 1 },
      { rating: 3, count: 1 },
      { rating: 4, count: 1 },
      { rating: 5, count: 2 },
    ]);
    expect(result.averageRating).toBe(3.8);

    // Top artists & top genres
    expect(result.topArtists[0]).toEqual({
      name: 'Wizkid',
      entryCount: 2,
      averageRating: 4.5,
    });
    expect(result.topGenres).toEqual([
      { name: 'Afrobeats', entryCount: 3, averageRating: 4.67 },
      { name: 'R&B/Soul', entryCount: 1, averageRating: 3 },
    ]);

    // 5 habit metrics (FR-33)
    expect(result.habits.entriesPerWeek).toBe(1.2); // 5 / (30/7) = 1.166 -> 1.2
    expect(result.habits.currentStreakDays).toBe(3); // Oct 15, 14, 13
    expect(result.habits.busiestHour).toBe(18); // 17:xx UTC = 18:xx Africa/Lagos
    expect(result.habits.mostUsedContext).toBe('Late night coding');
    expect(result.habits.previewPlaysThisWeek).toBe(7);
    expect(formatHourRange(18)).toBe('6:00 PM – 7:00 PM');
  });

  it('enforces the minimum 5 entries guard below threshold (A30)', () => {
    const fourEntries = sampleEntries.slice(0, 4);
    const result = computeInsights({
      range: '7d',
      timezone: 'UTC',
      allEntries: fourEntries,
      previewPlaysThisWeek: 2,
      now: NOW,
    });

    expect(result.entryCount).toBe(4);
    expect(result.hasEnoughEntries).toBe(false);
    expect(result.minEntriesRequired).toBe(5);
  });

  it('caps topArtists and topGenres at 5 and supports range switches', () => {
    const entries: InsightsEntryInput[] = Array.from({ length: 7 }, (_, i) => ({
      rating: 4,
      moods: ['ENERGETIC'],
      context: 'Workout',
      listenedAt: daysAgo(i),
      artist: `Artist ${i + 1}`,
      genre: `Genre ${i + 1}`,
    }));

    const result = computeInsights({
      range: 'all',
      timezone: 'UTC',
      allEntries: entries,
      previewPlaysThisWeek: 0,
      now: NOW,
    });

    expect(result.topArtists).toHaveLength(5);
    expect(result.topGenres).toHaveLength(5);
  });

  it('computes current streak in member timezone including yesterday continuation and breaks', () => {
    // Member in America/New_York (UTC-4 in Oct): 2026-10-15T02:00:00Z is Oct 14 22:00 local.
    const streakFromYesterday = computeCurrentStreakDays(
      [
        new Date('2026-10-15T02:00:00Z'), // Oct 14 NY
        new Date('2026-10-13T16:00:00Z'), // Oct 13 NY
      ],
      'America/New_York',
      new Date('2026-10-15T18:00:00Z'), // Oct 15 14:00 NY
    );
    expect(streakFromYesterday).toBe(2);

    const brokenStreak = computeCurrentStreakDays(
      [new Date('2026-10-12T12:00:00Z')],
      'UTC',
      NOW,
    );
    expect(brokenStreak).toBe(0);
  });
});
