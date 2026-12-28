import { unstable_cache } from 'next/cache';
import {
  insightsTagsForMember,
  type InsightsRange,
} from './cache-tags';
import { prisma } from './db';
import {
  computeInsights,
  INSIGHTS_CACHE_TTL_SECONDS,
  insightsCacheKey,
  type InsightsResponse,
} from './insights';

const SEVEN_DAYS_MS = 7 * 86_400_000;

export async function getInsightsForMember(
  userId: string,
  range: InsightsRange,
): Promise<InsightsResponse> {
  const now = new Date();
  const sevenDaysAgo = new Date(now.getTime() - SEVEN_DAYS_MS);

  const [user, entries, previewPlaysThisWeek] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { timezone: true },
    }),
    prisma.journalEntry.findMany({
      where: { userId },
      select: {
        rating: true,
        moods: true,
        context: true,
        listenedAt: true,
        song: {
          select: {
            artist: true,
            genre: true,
          },
        },
      },
    }),
    prisma.playEvent.count({
      where: {
        userId,
        playedAt: { gte: sevenDaysAgo },
      },
    }),
  ]);

  return computeInsights({
    range,
    timezone: user?.timezone ?? 'UTC',
    allEntries: entries.map((entry) => ({
      rating: entry.rating,
      moods: entry.moods,
      context: entry.context,
      listenedAt: entry.listenedAt,
      artist: entry.song.artist,
      genre: entry.song.genre,
    })),
    previewPlaysThisWeek,
    now,
  });
}

// PRD 7.5: Data Cache keyed by member id + range for 1 hour; invalidated by revalidateTag on entry changes.
export async function getCachedInsightsForMember(
  userId: string,
  range: InsightsRange,
): Promise<InsightsResponse> {
  const cached = unstable_cache(
    async () => getInsightsForMember(userId, range),
    [insightsCacheKey(userId, range)],
    {
      revalidate: INSIGHTS_CACHE_TTL_SECONDS,
      tags: insightsTagsForMember(userId),
    },
  );
  return cached();
}
