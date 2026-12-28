import { Prisma, SongSource, SystemEventKind } from '@prisma/client';
import { NextResponse } from 'next/server';
import {
  CRON_EMBED_BATCH_LIMIT,
  CROWD_MOOD_MIN_ENTRIES,
  LOGIN_ATTEMPT_RETENTION_DAYS,
  SYSTEM_EVENT_RETENTION_DAYS,
  verifyCronAuthorization,
} from '@/lib/account-privacy';
import { embedPublicSongs } from '@/lib/ai/client';
import { prisma } from '@/lib/db';
import type { MoodValue } from '@/lib/entry-constants';
import { getEnv } from '@/lib/env';
import { seedMoodsForGenre } from '@/lib/genre-moods';
import { upsertSongVector } from '@/lib/vectors';

export const runtime = 'nodejs';

const MS_PER_DAY = 86_400_000;

async function recordCronFailure(step: string) {
  try {
    await prisma.systemEvent.create({
      data: {
        kind: SystemEventKind.CRON_FAIL,
        message: `CRON_STEP_FAIL:${step}`.slice(0, 300),
      },
    });
  } catch {
    // Best-effort failure logging.
  }
}

// PRD 7.4 & 7.7: Daily maintenance job guarded by Authorization: Bearer <CRON_SECRET>.
// Performs: (1) embed iTunes songs lacking a vector, (2) prune expired SearchCache,
// (3) prune LoginAttempt > 90d and SystemEvent > 30d, (4) rebuild SongVector crowd moods (FR-26),
// (5) record SystemEvent(CRON_FAIL) for any step that fails.
export async function GET(request: Request) {
  const env = getEnv();
  const authHeader = request.headers.get('authorization');

  if (!verifyCronAuthorization(authHeader, env.CRON_SECRET)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const now = new Date();
  const results = {
    embeddedSongs: 0,
    deletedSearchCache: 0,
    deletedLoginAttempts: 0,
    deletedSystemEvents: 0,
    updatedCrowdMoodVectors: 0,
    failedSteps: [] as string[],
  };

  // Step 1: Embed ITUNES songs lacking a SongVector embedding (never MANUAL).
  try {
    const missingSongs = await prisma.$queryRaw<
      Array<{
        id: string;
        source: SongSource;
        title: string;
        artist: string;
        album: string | null;
        genre: string | null;
        releaseYear: number | null;
        seedMoods: MoodValue[];
      }>
    >(Prisma.sql`
      SELECT
        s.id,
        s.source,
        s.title,
        s.artist,
        s.album,
        s.genre,
        s."releaseYear",
        s."seedMoods"
      FROM "Song" s
      LEFT JOIN "SongVector" sv ON sv."songId" = s.id
      WHERE s.source = 'ITUNES'
        AND (sv."songId" IS NULL OR sv.embedding IS NULL)
      ORDER BY s."createdAt" ASC
      LIMIT ${CRON_EMBED_BATCH_LIMIT}
    `);

    if (missingSongs.length > 0) {
      const vectors = await embedPublicSongs(missingSongs);
      for (let i = 0; i < missingSongs.length; i += 1) {
        const song = missingSongs[i];
        const vector = vectors[i];
        if (!song || !vector) continue;
        const moods =
          song.seedMoods.length > 0
            ? song.seedMoods
            : seedMoodsForGenre(song.genre);
        await upsertSongVector(song.id, moods, song.genre, vector);
        results.embeddedSongs += 1;
      }
    }
  } catch {
    results.failedSteps.push('embed_itunes_songs');
    await recordCronFailure('embed_itunes_songs');
  }

  // Step 2: Delete SearchCache rows past expiresAt.
  try {
    const deleted = await prisma.searchCache.deleteMany({
      where: { expiresAt: { lt: now } },
    });
    results.deletedSearchCache = deleted.count;
  } catch {
    results.failedSteps.push('prune_search_cache');
    await recordCronFailure('prune_search_cache');
  }

  // Step 3: Delete LoginAttempt > 90 days and SystemEvent > 30 days (A46).
  try {
    const loginCutoff = new Date(
      now.getTime() - LOGIN_ATTEMPT_RETENTION_DAYS * MS_PER_DAY,
    );
    const eventCutoff = new Date(
      now.getTime() - SYSTEM_EVENT_RETENTION_DAYS * MS_PER_DAY,
    );
    const [deletedLogins, deletedEvents] = await Promise.all([
      prisma.loginAttempt.deleteMany({
        where: { createdAt: { lt: loginCutoff } },
      }),
      prisma.systemEvent.deleteMany({
        where: { createdAt: { lt: eventCutoff } },
      }),
    ]);
    results.deletedLoginAttempts = deletedLogins.count;
    results.deletedSystemEvents = deletedEvents.count;
  } catch {
    results.failedSteps.push('prune_retention_tables');
    await recordCronFailure('prune_retention_tables');
  }

  // Step 4: Rebuild crowd moods on SongVector (seed moods + moods with >= 3 member entries, FR-26).
  try {
    const crowdRows = await prisma.$queryRaw<
      Array<{ songId: string; mood: MoodValue }>
    >(Prisma.sql`
      SELECT e."songId", m AS mood
      FROM "JournalEntry" e
      CROSS JOIN LATERAL unnest(e.moods) AS m
      INNER JOIN "SongVector" sv ON sv."songId" = e."songId"
      GROUP BY e."songId", m
      HAVING COUNT(*) >= ${CROWD_MOOD_MIN_ENTRIES}
    `);

    const crowdMap = new Map<string, Set<MoodValue>>();
    for (const row of crowdRows) {
      let set = crowdMap.get(row.songId);
      if (!set) {
        set = new Set<MoodValue>();
        crowdMap.set(row.songId, set);
      }
      set.add(row.mood);
    }

    const vectors = await prisma.songVector.findMany({
      select: {
        songId: true,
        moods: true,
        song: {
          select: {
            genre: true,
            seedMoods: true,
          },
        },
      },
    });

    for (const vector of vectors) {
      const baseMoods =
        vector.song.seedMoods.length > 0
          ? vector.song.seedMoods
          : seedMoodsForGenre(vector.song.genre);
      const mergedSet = new Set<MoodValue>(baseMoods);
      const crowd = crowdMap.get(vector.songId);
      if (crowd) {
        for (const mood of crowd) {
          mergedSet.add(mood);
        }
      }
      const nextMoods = Array.from(mergedSet).sort();
      const prevMoods = [...vector.moods].sort();
      if (
        nextMoods.length !== prevMoods.length ||
        nextMoods.some((mood, idx) => mood !== prevMoods[idx])
      ) {
        await prisma.songVector.update({
          where: { songId: vector.songId },
          data: { moods: nextMoods },
        });
        results.updatedCrowdMoodVectors += 1;
      }
    }
  } catch {
    results.failedSteps.push('rebuild_crowd_moods');
    await recordCronFailure('rebuild_crowd_moods');
  }

  return NextResponse.json(
    {
      ok: results.failedSteps.length === 0,
      ranAt: now.toISOString(),
      results,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } },
  );
}
