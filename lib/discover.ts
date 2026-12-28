import type { MoodValue } from './entry-constants';
import type { SongSearchResult } from './song-display';

export const DISCOVER_CANDIDATE_LIMIT = 60;
export const DISCOVER_FEED_LIMIT = 20;
export const DISCOVER_CAROUSEL_COUNT = 3;
export const DISCOVER_CAROUSEL_LIMIT = 10;
export const DISCOVER_QUALIFYING_MIN_ENTRIES = 3;
export const DISCOVER_WINDOW_DAYS = 90;
export const DISCOVER_CACHE_TTL_SECONDS = 6 * 60 * 60;

export type DiscoverSongCard = SongSearchResult & {
  genre: string | null;
  moods: MoodValue[];
};

export type DiscoverCarousel = {
  mood: MoodValue;
  songs: DiscoverSongCard[];
};

export type DiscoverResponse = {
  mode: 'PERSONALIZED' | 'STARTER_PICKS';
  mood: MoodValue | null;
  feed: DiscoverSongCard[];
  carousels: DiscoverCarousel[];
};

export type DiscoverCandidateInput = {
  songId: string;
  similarity: number;
  moods: ReadonlyArray<MoodValue>;
  genre: string | null;
};

export type MemberTasteSummary = {
  totalEntries90d: number;
  entriesWithMood: ReadonlyMap<MoodValue, number>;
  genreAvgRating: ReadonlyMap<string, number>;
};

export function discoverCacheKey(
  memberId: string,
  mood: MoodValue | null,
): string {
  return `discover-v1:${memberId}:${mood ?? 'ALL'}`;
}

export function minMaxScale(values: readonly number[]): number[] {
  if (values.length === 0) return [];
  let min = values[0] ?? 0;
  let max = values[0] ?? 0;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const span = max - min;
  // FR-24: If all values are equal, every scaled value is 0.5.
  if (span === 0) {
    return values.map(() => 0.5);
  }
  return values.map((value) => (value - min) / span);
}

// FR-24: Score = 0.5 * scaledTaste + 0.3 * scaledMood + 0.2 * scaledGenre.
export function scoreDiscoverCandidates(
  candidates: ReadonlyArray<DiscoverCandidateInput>,
  recentEntries: ReadonlyArray<{
    moods: ReadonlyArray<MoodValue>;
    genre: string | null;
    rating: number;
  }>,
): Array<{ songId: string; score: number }> {
  if (candidates.length === 0) return [];

  const genreStats = new Map<string, { sum: number; count: number }>();
  for (const entry of recentEntries) {
    if (!entry.genre) continue;
    const key = entry.genre.trim().toLocaleLowerCase('en');
    const prev = genreStats.get(key) ?? { sum: 0, count: 0 };
    prev.sum += entry.rating;
    prev.count += 1;
    genreStats.set(key, prev);
  }

  const totalRecent = recentEntries.length;
  const rawTaste: number[] = [];
  const rawMood: number[] = [];
  const rawGenre: number[] = [];

  for (const candidate of candidates) {
    rawTaste.push(candidate.similarity);

    if (totalRecent === 0 || candidate.moods.length === 0) {
      rawMood.push(0);
    } else {
      const candidateMoodSet = new Set(candidate.moods);
      let matchingEntries = 0;
      for (const entry of recentEntries) {
        if (entry.moods.some((mood) => candidateMoodSet.has(mood))) {
          matchingEntries += 1;
        }
      }
      rawMood.push(matchingEntries / totalRecent);
    }

    if (!candidate.genre) {
      rawGenre.push(0.5);
    } else {
      const stats = genreStats.get(
        candidate.genre.trim().toLocaleLowerCase('en'),
      );
      rawGenre.push(stats ? stats.sum / stats.count / 5 : 0.5);
    }
  }

  const scaledTaste = minMaxScale(rawTaste);
  const scaledMood = minMaxScale(rawMood);
  const scaledGenre = minMaxScale(rawGenre);

  return candidates
    .map((candidate, index) => ({
      songId: candidate.songId,
      score:
        0.5 * (scaledTaste[index] ?? 0.5) +
        0.3 * (scaledMood[index] ?? 0.5) +
        0.2 * (scaledGenre[index] ?? 0.5),
    }))
    .sort((a, b) => b.score - a.score);
}

export function topMoodsFromEntries(
  recentEntries: ReadonlyArray<{ moods: ReadonlyArray<MoodValue> }>,
  limit: number = DISCOVER_CAROUSEL_COUNT,
): Array<{ mood: MoodValue; count: number; percent: number }> {
  const counts = new Map<MoodValue, number>();
  let totalTags = 0;

  for (const entry of recentEntries) {
    for (const mood of entry.moods) {
      counts.set(mood, (counts.get(mood) ?? 0) + 1);
      totalTags += 1;
    }
  }

  if (totalTags === 0) return [];

  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([mood, count]) => ({
      mood,
      count,
      percent: Math.round((count / totalTags) * 100),
    }));
}
