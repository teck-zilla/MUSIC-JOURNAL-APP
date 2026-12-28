import { z } from 'zod';
import {
  INSIGHTS_RANGES,
  type InsightsRange,
} from './cache-tags';
import {
  MOOD_VALUES,
  type MoodValue,
} from './entry-constants';

export const INSIGHTS_CACHE_TTL_SECONDS = 3600;
export const INSIGHTS_MIN_ENTRIES = 5;
export const INSIGHTS_TOP_LIMIT = 5;
export const DEFAULT_INSIGHTS_RANGE: InsightsRange = '30d';

export const INSIGHTS_RANGE_LABELS: Record<InsightsRange, string> = {
  '7d': '7 days',
  '30d': '30 days',
  '90d': '90 days',
  all: 'All',
};

export const insightsQuerySchema = z.object({
  range: z.enum(INSIGHTS_RANGES).default(DEFAULT_INSIGHTS_RANGE),
});

// Member-keyed Data Cache key for Insights per PRD 7.5 and FR-30.
export function insightsCacheKey(userId: string, range: InsightsRange): string {
  return `insights:${userId}:${range}`;
}

export type InsightsEntryInput = {
  rating: number;
  moods: ReadonlyArray<MoodValue>;
  context: string | null;
  listenedAt: Date | string;
  artist: string;
  genre: string | null;
};

export type MoodBreakdownItem = {
  mood: MoodValue;
  entryCount: number;
  sharePercent: number;
};

export type RatingDistributionItem = {
  rating: 1 | 2 | 3 | 4 | 5;
  count: number;
};

export type RankedStatItem = {
  name: string;
  entryCount: number;
  averageRating: number;
};

export type HabitMetrics = {
  entriesPerWeek: number;
  currentStreakDays: number;
  busiestHour: number | null;
  mostUsedContext: string | null;
  previewPlaysThisWeek: number;
};

export type InsightsResponse = {
  range: InsightsRange;
  timezone: string;
  entryCount: number;
  totalEntryCount: number;
  minEntriesRequired: number;
  hasEnoughEntries: boolean;
  moodBreakdown: MoodBreakdownItem[];
  ratingDistribution: RatingDistributionItem[];
  averageRating: number | null;
  topArtists: RankedStatItem[];
  topGenres: RankedStatItem[];
  habits: HabitMetrics;
  generatedAt: string;
};

const MS_PER_DAY = 86_400_000;
const MS_PER_WEEK = 7 * MS_PER_DAY;

export function safeTimezone(timezone: string | null | undefined): string {
  const candidate = timezone?.trim();
  if (!candidate) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(
      new Date(0),
    );
    return candidate;
  } catch {
    return 'UTC';
  }
}

export function rangeCutoffDate(
  range: InsightsRange,
  now: Date,
): Date | null {
  if (range === 'all') return null;
  const days = range === '7d' ? 7 : range === '30d' ? 30 : 90;
  return new Date(now.getTime() - days * MS_PER_DAY);
}

export function localDateKeyInTimezone(date: Date, timezone: string): string {
  const tz = safeTimezone(timezone);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const year = parts.find((part) => part.type === 'year')?.value ?? '1970';
  const month = parts.find((part) => part.type === 'month')?.value ?? '01';
  const day = parts.find((part) => part.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

export function localHourInTimezone(date: Date, timezone: string): number {
  const tz = safeTimezone(timezone);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const raw = Number.parseInt(
    parts.find((part) => part.type === 'hour')?.value ?? '0',
    10,
  );
  if (!Number.isFinite(raw) || raw < 0 || raw >= 24) {
    return 0;
  }
  return raw;
}

function previousDateKey(dateKey: string): string {
  const [yearStr, monthStr, dayStr] = dateKey.split('-');
  const year = Number.parseInt(yearStr ?? '1970', 10);
  const month = Number.parseInt(monthStr ?? '1', 10);
  const day = Number.parseInt(dayStr ?? '1', 10);
  const utc = new Date(Date.UTC(year, month - 1, day) - MS_PER_DAY);
  const y = utc.getUTCFullYear().toString().padStart(4, '0');
  const m = (utc.getUTCMonth() + 1).toString().padStart(2, '0');
  const d = utc.getUTCDate().toString().padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function computeCurrentStreakDays(
  allListenedAt: ReadonlyArray<Date>,
  timezone: string,
  now: Date,
): number {
  if (allListenedAt.length === 0) return 0;

  const tz = safeTimezone(timezone);
  const activeDays = new Set<string>();
  for (const dt of allListenedAt) {
    activeDays.add(localDateKeyInTimezone(dt, tz));
  }

  const todayKey = localDateKeyInTimezone(now, tz);
  const yesterdayKey = previousDateKey(todayKey);

  let cursor = activeDays.has(todayKey)
    ? todayKey
    : activeDays.has(yesterdayKey)
      ? yesterdayKey
      : null;

  if (!cursor) return 0;

  let streak = 0;
  while (cursor && activeDays.has(cursor)) {
    streak += 1;
    cursor = previousDateKey(cursor);
  }
  return streak;
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function rankGroupStats(
  groups: Map<string, { label: string; count: number; ratingSum: number }>,
  limit: number,
): RankedStatItem[] {
  return Array.from(groups.values())
    .map((group) => ({
      name: group.label,
      entryCount: group.count,
      averageRating: roundTo(group.ratingSum / group.count, 2),
    }))
    .sort((a, b) => {
      if (b.entryCount !== a.entryCount) return b.entryCount - a.entryCount;
      if (b.averageRating !== a.averageRating) {
        return b.averageRating - a.averageRating;
      }
      return a.name.localeCompare(b.name);
    })
    .slice(0, limit);
}

export function formatHourRange(hour: number): string {
  const normalized = ((Math.trunc(hour) % 24) + 24) % 24;
  const next = (normalized + 1) % 24;
  const formatSingle = (h: number) => {
    const suffix = h >= 12 ? 'PM' : 'AM';
    const hour12 = h % 12 === 0 ? 12 : h % 12;
    return `${hour12}:00 ${suffix}`;
  };
  return `${formatSingle(normalized)} – ${formatSingle(next)}`;
}

export function computeInsights(params: {
  range: InsightsRange;
  timezone: string;
  allEntries: ReadonlyArray<InsightsEntryInput>;
  previewPlaysThisWeek: number;
  now?: Date;
}): InsightsResponse {
  const now = params.now ?? new Date();
  const timezone = safeTimezone(params.timezone);
  const cutoff = rangeCutoffDate(params.range, now);

  const parsedEntries = params.allEntries
    .map((entry) => ({
      ...entry,
      listenedDate:
        entry.listenedAt instanceof Date
          ? entry.listenedAt
          : new Date(entry.listenedAt),
    }))
    .filter((entry) => !Number.isNaN(entry.listenedDate.getTime()));

  const rangeEntries = cutoff
    ? parsedEntries.filter(
        (entry) => entry.listenedDate.getTime() >= cutoff.getTime(),
      )
    : parsedEntries;

  const entryCount = rangeEntries.length;
  const totalEntryCount = parsedEntries.length;

  // FR-31: Mood breakdown (entry share per mood).
  const moodCounts = new Map<MoodValue, number>();
  for (const mood of MOOD_VALUES) {
    moodCounts.set(mood, 0);
  }
  for (const entry of rangeEntries) {
    const uniqueMoods = new Set(entry.moods);
    for (const mood of uniqueMoods) {
      moodCounts.set(mood, (moodCounts.get(mood) ?? 0) + 1);
    }
  }

  const moodOrder = new Map<MoodValue, number>(
    MOOD_VALUES.map((mood, index) => [mood, index]),
  );

  const moodBreakdown: MoodBreakdownItem[] = MOOD_VALUES.map((mood) => {
    const count = moodCounts.get(mood) ?? 0;
    return {
      mood,
      entryCount: count,
      sharePercent: entryCount > 0 ? Math.round((count / entryCount) * 100) : 0,
    };
  }).sort((a, b) => {
    if (b.entryCount !== a.entryCount) return b.entryCount - a.entryCount;
    return (moodOrder.get(a.mood) ?? 0) - (moodOrder.get(b.mood) ?? 0);
  });

  // FR-32: Rating distribution (1 to 5 stars) and average rating.
  const ratingCounts: Record<1 | 2 | 3 | 4 | 5, number> = {
    1: 0,
    2: 0,
    3: 0,
    4: 0,
    5: 0,
  };
  let ratingSum = 0;

  // FR-32: Top 5 artists and top 5 genres by entry count, each with average rating.
  const artistGroups = new Map<
    string,
    { label: string; count: number; ratingSum: number }
  >();
  const genreGroups = new Map<
    string,
    { label: string; count: number; ratingSum: number }
  >();

  // FR-33: Busiest hour in member timezone and most used listening context.
  const hourCounts = new Array<number>(24).fill(0);
  const contextGroups = new Map<
    string,
    { count: number; variants: Map<string, number> }
  >();

  for (const entry of rangeEntries) {
    if (
      entry.rating === 1 ||
      entry.rating === 2 ||
      entry.rating === 3 ||
      entry.rating === 4 ||
      entry.rating === 5
    ) {
      ratingCounts[entry.rating] += 1;
      ratingSum += entry.rating;
    }

    const artistTrimmed = entry.artist.trim();
    if (artistTrimmed) {
      const artistKey = artistTrimmed.toLowerCase();
      const existing = artistGroups.get(artistKey);
      if (existing) {
        existing.count += 1;
        existing.ratingSum += entry.rating;
      } else {
        artistGroups.set(artistKey, {
          label: artistTrimmed,
          count: 1,
          ratingSum: entry.rating,
        });
      }
    }

    const genreTrimmed = entry.genre?.trim() ?? '';
    if (genreTrimmed) {
      const genreKey = genreTrimmed.toLowerCase();
      const existing = genreGroups.get(genreKey);
      if (existing) {
        existing.count += 1;
        existing.ratingSum += entry.rating;
      } else {
        genreGroups.set(genreKey, {
          label: genreTrimmed,
          count: 1,
          ratingSum: entry.rating,
        });
      }
    }

    const hour = localHourInTimezone(entry.listenedDate, timezone);
    hourCounts[hour] = (hourCounts[hour] ?? 0) + 1;

    const contextTrimmed = entry.context?.trim() ?? '';
    if (contextTrimmed) {
      const ctxKey = contextTrimmed.toLowerCase();
      const existing = contextGroups.get(ctxKey);
      if (existing) {
        existing.count += 1;
        existing.variants.set(
          contextTrimmed,
          (existing.variants.get(contextTrimmed) ?? 0) + 1,
        );
      } else {
        contextGroups.set(ctxKey, {
          count: 1,
          variants: new Map([[contextTrimmed, 1]]),
        });
      }
    }
  }

  const ratingDistribution: RatingDistributionItem[] = [
    { rating: 1, count: ratingCounts[1] },
    { rating: 2, count: ratingCounts[2] },
    { rating: 3, count: ratingCounts[3] },
    { rating: 4, count: ratingCounts[4] },
    { rating: 5, count: ratingCounts[5] },
  ];

  const averageRating =
    entryCount > 0 ? roundTo(ratingSum / entryCount, 2) : null;

  const topArtists = rankGroupStats(artistGroups, INSIGHTS_TOP_LIMIT);
  const topGenres = rankGroupStats(genreGroups, INSIGHTS_TOP_LIMIT);

  // Entries per week over the selected range window.
  let weeksInWindow = 1;
  if (params.range === '7d') {
    weeksInWindow = 1;
  } else if (params.range === '30d') {
    weeksInWindow = 30 / 7;
  } else if (params.range === '90d') {
    weeksInWindow = 90 / 7;
  } else if (rangeEntries.length > 0) {
    let earliestMs = rangeEntries[0]!.listenedDate.getTime();
    for (const entry of rangeEntries) {
      const ms = entry.listenedDate.getTime();
      if (ms < earliestMs) earliestMs = ms;
    }
    weeksInWindow = Math.max(1, (now.getTime() - earliestMs) / MS_PER_WEEK);
  }
  const entriesPerWeek =
    entryCount > 0 ? roundTo(entryCount / weeksInWindow, 1) : 0;

  const currentStreakDays = computeCurrentStreakDays(
    parsedEntries.map((entry) => entry.listenedDate),
    timezone,
    now,
  );

  let busiestHour: number | null = null;
  let busiestHourCount = 0;
  for (let hour = 0; hour < 24; hour += 1) {
    const count = hourCounts[hour] ?? 0;
    if (count > busiestHourCount) {
      busiestHourCount = count;
      busiestHour = hour;
    }
  }

  let mostUsedContext: string | null = null;
  let mostUsedContextCount = 0;
  for (const group of contextGroups.values()) {
    const topVariant = Array.from(group.variants.entries()).sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return 0;
    })[0]?.[0];
    if (!topVariant) continue;
    if (
      group.count > mostUsedContextCount ||
      (group.count === mostUsedContextCount &&
        mostUsedContext !== null &&
        topVariant.localeCompare(mostUsedContext) < 0)
    ) {
      mostUsedContextCount = group.count;
      mostUsedContext = topVariant;
    }
  }

  return {
    range: params.range,
    timezone,
    entryCount,
    totalEntryCount,
    minEntriesRequired: INSIGHTS_MIN_ENTRIES,
    hasEnoughEntries: entryCount >= INSIGHTS_MIN_ENTRIES,
    moodBreakdown,
    ratingDistribution,
    averageRating,
    topArtists,
    topGenres,
    habits: {
      entriesPerWeek,
      currentStreakDays,
      busiestHour,
      mostUsedContext,
      previewPlaysThisWeek: Math.max(0, Math.trunc(params.previewPlaysThisWeek)),
    },
    generatedAt: now.toISOString(),
  };
}
