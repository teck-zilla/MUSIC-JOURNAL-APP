import { Prisma, SongSource } from '@prisma/client';
import { unstable_cache } from 'next/cache';
import { discoverTagForMember } from './cache-tags';
import { prisma } from './db';
import {
  DISCOVER_CACHE_TTL_SECONDS,
  DISCOVER_CANDIDATE_LIMIT,
  DISCOVER_CAROUSEL_COUNT,
  DISCOVER_CAROUSEL_LIMIT,
  DISCOVER_FEED_LIMIT,
  DISCOVER_QUALIFYING_MIN_ENTRIES,
  DISCOVER_WINDOW_DAYS,
  discoverCacheKey,
  scoreDiscoverCandidates,
  topMoodsFromEntries,
  type DiscoverCarousel,
  type DiscoverResponse,
  type DiscoverSongCard,
} from './discover';
import type { MoodValue } from './entry-constants';
import { seedMoodsForGenre } from './genre-moods';

type TasteRow = {
  taste: string | null;
  qualifyingCount: number;
};

type NearestRow = {
  songId: string;
  similarity: number;
  moods: MoodValue[];
  genre: string | null;
};

type StarterRow = {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  genre: string | null;
  artworkUrl: string | null;
  previewUrl: string | null;
  trackViewUrl: string | null;
  source: SongSource;
  seedMoods: MoodValue[];
  vectorMoods: MoodValue[] | null;
};

function supportsIterativeScan(version: string | null | undefined): boolean {
  if (!version) return false;
  const parts = version.split('.').map((part) => Number.parseInt(part, 10));
  const major = parts[0] ?? 0;
  const minor = parts[1] ?? 0;
  return major > 0 || (major === 0 && minor >= 8);
}

async function fetchStarterPicks(
  userId: string,
  mood: MoodValue | null,
  limit: number,
): Promise<DiscoverSongCard[]> {
  const moodArray = mood ? [mood] : null;
  // FR-27: Stable per-member order via md5(userId || songId); excludes already-journaled songs and MANUAL songs.
  const rows = await prisma.$queryRaw<StarterRow[]>(Prisma.sql`
    SELECT
      s.id,
      s.title,
      s.artist,
      s.album,
      s.genre,
      s."artworkUrl",
      s."previewUrl",
      s."trackViewUrl",
      s.source,
      s."seedMoods",
      sv.moods AS "vectorMoods"
    FROM "Song" s
    LEFT JOIN "SongVector" sv ON sv."songId" = s.id AND sv.tier = 'FREE'
    WHERE s."inCatalogue" = true
      AND s.source <> 'MANUAL'
      AND (
        ${moodArray}::text[]::"Mood"[] IS NULL
        OR s."seedMoods" && ${moodArray}::text[]::"Mood"[]
        OR (sv.moods IS NOT NULL AND sv.moods && ${moodArray}::text[]::"Mood"[])
      )
      AND NOT EXISTS (
        SELECT 1 FROM "JournalEntry" e
        WHERE e."userId" = ${userId} AND e."songId" = s.id
      )
    ORDER BY md5(${userId} || ':' || s.id)
    LIMIT ${limit}
  `);

  return rows.map((row) => {
    const moods =
      row.vectorMoods && row.vectorMoods.length > 0
        ? row.vectorMoods
        : row.seedMoods.length > 0
          ? row.seedMoods
          : seedMoodsForGenre(row.genre);
    return {
      id: row.id,
      title: row.title,
      artist: row.artist,
      album: row.album,
      genre: row.genre,
      artworkUrl: row.artworkUrl,
      previewUrl: row.previewUrl,
      trackViewUrl: row.trackViewUrl,
      source: row.source,
      moods,
    };
  });
}

async function fetchNearestCandidates(
  userId: string,
  tasteVectorText: string,
  mood: MoodValue | null,
): Promise<NearestRow[]> {
  const moodArray = mood ? [mood] : null;

  return prisma.$transaction(async (tx) => {
    // Check pgvector version per data-model.md / A55 before setting hnsw.iterative_scan.
    const ext = await tx.$queryRaw<Array<{ extversion: string }>>(Prisma.sql`
      SELECT extversion FROM pg_extension WHERE extname = 'vector' LIMIT 1
    `);
    if (supportsIterativeScan(ext[0]?.extversion)) {
      await tx.$executeRaw`SET LOCAL hnsw.ef_search = 100`;
      await tx.$executeRaw`SET LOCAL hnsw.iterative_scan = relaxed_order`;
    } else {
      await tx.$executeRaw`SET LOCAL hnsw.ef_search = 200`;
    }

    return tx.$queryRaw<NearestRow[]>(Prisma.sql`
      SELECT
        sv."songId",
        (1 - (sv.embedding <=> ${tasteVectorText}::vector))::float8 AS similarity,
        sv.moods,
        sv.genre
      FROM "SongVector" sv
      JOIN "Song" s ON s.id = sv."songId"
      WHERE sv.tier = 'FREE'
        AND sv.embedding IS NOT NULL
        AND s.source <> 'MANUAL'
        AND (${moodArray}::text[]::"Mood"[] IS NULL OR sv.moods && ${moodArray}::text[]::"Mood"[])
        AND NOT EXISTS (
          SELECT 1 FROM "JournalEntry" e
          WHERE e."userId" = ${userId} AND e."songId" = sv."songId"
        )
      ORDER BY sv.embedding <=> ${tasteVectorText}::vector
      LIMIT ${DISCOVER_CANDIDATE_LIMIT}
    `);
  });
}

async function hydrateDiscoverCards(
  orderedSongIds: readonly string[],
  moodsBySongId: ReadonlyMap<string, MoodValue[]>,
): Promise<DiscoverSongCard[]> {
  if (orderedSongIds.length === 0) return [];
  const songs = await prisma.song.findMany({
    where: {
      id: { in: [...orderedSongIds] },
      source: { not: SongSource.MANUAL },
    },
    select: {
      id: true,
      title: true,
      artist: true,
      album: true,
      genre: true,
      artworkUrl: true,
      previewUrl: true,
      trackViewUrl: true,
      source: true,
      seedMoods: true,
    },
  });

  const byId = new Map(songs.map((song) => [song.id, song]));
  const cards: DiscoverSongCard[] = [];

  for (const id of orderedSongIds) {
    const song = byId.get(id);
    if (!song) continue;
    const vectorMoods = moodsBySongId.get(id);
    const moods =
      vectorMoods && vectorMoods.length > 0
        ? vectorMoods
        : song.seedMoods.length > 0
          ? song.seedMoods
          : seedMoodsForGenre(song.genre);
    cards.push({
      id: song.id,
      title: song.title,
      artist: song.artist,
      album: song.album,
      genre: song.genre,
      artworkUrl: song.artworkUrl,
      previewUrl: song.previewUrl,
      trackViewUrl: song.trackViewUrl,
      source: song.source,
      moods,
    });
  }

  return cards;
}

async function computeDiscoverForMember(
  userId: string,
  mood: MoodValue | null,
): Promise<DiscoverResponse> {
  const windowStart = new Date(
    Date.now() - DISCOVER_WINDOW_DAYS * 24 * 60 * 60 * 1000,
  );

  // FR-25 & PRD 9.6: On-demand taste vector from qualifying entries rated 4 or 5 in last 90 days (5 counted twice).
  const [tasteRows, recentEntryRows] = await Promise.all([
    prisma.$queryRaw<TasteRow[]>(Prisma.sql`
      SELECT
        avg(sv.embedding)::text AS taste,
        count(DISTINCT w."entryId")::int AS "qualifyingCount"
      FROM (
        SELECT e.id AS "entryId", e."songId"
        FROM "JournalEntry" e
        JOIN "Song" s ON s.id = e."songId"
        WHERE e."userId" = ${userId}
          AND e.rating >= 4
          AND e."listenedAt" >= ${windowStart}
          AND s.source <> 'MANUAL'
        UNION ALL
        SELECT e.id AS "entryId", e."songId"
        FROM "JournalEntry" e
        JOIN "Song" s ON s.id = e."songId"
        WHERE e."userId" = ${userId}
          AND e.rating = 5
          AND e."listenedAt" >= ${windowStart}
          AND s.source <> 'MANUAL'
      ) w
      JOIN "SongVector" sv ON sv."songId" = w."songId"
      WHERE sv.tier = 'FREE' AND sv.embedding IS NOT NULL
    `),
    prisma.journalEntry.findMany({
      where: { userId, listenedAt: { gte: windowStart } },
      select: {
        rating: true,
        moods: true,
        song: { select: { genre: true } },
      },
    }),
  ]);

  const recentEntries = recentEntryRows.map((row) => ({
    rating: row.rating,
    moods: row.moods,
    genre: row.song.genre,
  }));

  const topMoods = topMoodsFromEntries(recentEntries, DISCOVER_CAROUSEL_COUNT);
  const tasteRow = tasteRows[0];

  if (
    !tasteRow?.taste ||
    tasteRow.qualifyingCount < DISCOVER_QUALIFYING_MIN_ENTRIES
  ) {
    const [feed, ...carouselSongs] = await Promise.all([
      fetchStarterPicks(userId, mood, DISCOVER_FEED_LIMIT),
      ...topMoods.map((item) =>
        fetchStarterPicks(userId, item.mood, DISCOVER_CAROUSEL_LIMIT),
      ),
    ]);

    const carousels: DiscoverCarousel[] = topMoods
      .map((item, idx) => ({
        mood: item.mood,
        songs: carouselSongs[idx] ?? [],
      }))
      .filter((carousel) => carousel.songs.length > 0);

    return {
      mode: 'STARTER_PICKS',
      mood,
      feed,
      carousels,
    };
  }

  const nearFeed = await fetchNearestCandidates(userId, tasteRow.taste, mood);
  const scoredFeed = scoreDiscoverCandidates(nearFeed, recentEntries).slice(
    0,
    DISCOVER_FEED_LIMIT,
  );
  const feedMoodsMap = new Map(nearFeed.map((row) => [row.songId, row.moods]));
  const feed = await hydrateDiscoverCards(
    scoredFeed.map((item) => item.songId),
    feedMoodsMap,
  );

  // FR-26: Up to 3 mood carousels of 10 songs each for the member's top moods in the last 90 days.
  const carouselResults = await Promise.all(
    topMoods.map(async (item) => {
      const nearMood = await fetchNearestCandidates(
        userId,
        tasteRow.taste ?? '',
        item.mood,
      );
      const scoredMood = scoreDiscoverCandidates(nearMood, recentEntries).slice(
        0,
        DISCOVER_CAROUSEL_LIMIT,
      );
      const moodMap = new Map(nearMood.map((row) => [row.songId, row.moods]));
      const songs = await hydrateDiscoverCards(
        scoredMood.map((s) => s.songId),
        moodMap,
      );
      return { mood: item.mood, songs };
    }),
  );

  return {
    mode: 'PERSONALIZED',
    mood,
    feed,
    carousels: carouselResults.filter((c) => c.songs.length > 0),
  };
}

// FR-30 & PRD 7.5: 6-hour per-member Data Cache keyed by member id + mood filter, invalidated by discoverTagForMember(userId).
export async function getCachedDiscoverForMember(
  userId: string,
  mood: MoodValue | null,
): Promise<DiscoverResponse> {
  const key = discoverCacheKey(userId, mood);
  const cachedFn = unstable_cache(
    async () => computeDiscoverForMember(userId, mood),
    [key],
    {
      revalidate: DISCOVER_CACHE_TTL_SECONDS,
      tags: [discoverTagForMember(userId)],
    },
  );
  return cachedFn();
}
