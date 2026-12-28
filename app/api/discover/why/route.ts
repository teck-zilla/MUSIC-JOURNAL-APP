import {
  CounterKind,
  Prisma,
  QuestionKind,
  QuestionStatus,
  SongSource,
  SystemEventKind,
} from '@prisma/client';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { generateWhySentence } from '@/lib/ai/client';
import { DAILY_WHY_THIS_LIMIT, WHY_MODEL } from '@/lib/ai/config';
import {
  buildWhyFacts,
  formatWhyFallbackSentence,
  validateWhySentence,
} from '@/lib/ai/facts';
import { getAuth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { DISCOVER_WINDOW_DAYS, topMoodsFromEntries } from '@/lib/discover';
import { seedMoodsForGenre } from '@/lib/genre-moods';
import { startOfUtcDay } from '@/lib/song-search';

export const runtime = 'nodejs';

const whyBodySchema = z
  .object({
    songId: z.string().trim().min(1).max(64),
  })
  .strict();

function jsonError(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

export async function POST(request: Request) {
  const startedAt = Date.now();
  try {
    const session = await getAuth().api.getSession({
      headers: request.headers,
    });
    if (!session?.user?.id) {
      return jsonError(401, 'Sign in required');
    }
    const userId = session.user.id;

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonError(400, 'Invalid request body');
    }

    const parsed = whyBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(400, 'Invalid song id');
    }

    const song = await prisma.song.findUnique({
      where: { id: parsed.data.songId },
      select: {
        id: true,
        source: true,
        title: true,
        artist: true,
        genre: true,
        seedMoods: true,
        vector: { select: { moods: true } },
      },
    });

    if (!song || song.source === SongSource.MANUAL) {
      return jsonError(404, 'Song not found');
    }

    const windowStart = new Date(
      Date.now() - DISCOVER_WINDOW_DAYS * 24 * 60 * 60 * 1000,
    );

    const recentEntries = await prisma.journalEntry.findMany({
      where: { userId, listenedAt: { gte: windowStart } },
      orderBy: [{ rating: 'desc' }, { listenedAt: 'desc' }],
      select: {
        rating: true,
        moods: true,
        song: {
          select: {
            source: true,
            title: true,
            artist: true,
            genre: true,
          },
        },
      },
    });

    const songMoods =
      song.vector && song.vector.moods.length > 0
        ? song.vector.moods
        : song.seedMoods.length > 0
          ? song.seedMoods
          : seedMoodsForGenre(song.genre);
    const songMoodSet = new Set(songMoods);

    const topMoods = topMoodsFromEntries(recentEntries, 3).map((item) => ({
      mood: item.mood,
      percent: item.percent,
    }));

    const targetGenre = song.genre?.trim().toLocaleLowerCase('en') ?? null;
    let genreRatingSum = 0;
    let genreRatingCount = 0;
    let matchCount = 0;
    let similarLikedSong: {
      source: SongSource;
      title: string;
      artist: string;
    } | null = null;

    for (const entry of recentEntries) {
      const entryGenre =
        entry.song.genre?.trim().toLocaleLowerCase('en') ?? null;
      const sameGenre = Boolean(targetGenre && entryGenre === targetGenre);
      const sharedMood = entry.moods.some((mood) => songMoodSet.has(mood));

      if (sameGenre) {
        genreRatingSum += entry.rating;
        genreRatingCount += 1;
      }
      if (sharedMood || sameGenre) {
        matchCount += 1;
      }
      // AI-5: similar_liked_song must ONLY come from ITUNES or OFFLINE_SEED, never MANUAL.
      if (
        !similarLikedSong &&
        entry.rating >= 4 &&
        entry.song.source !== SongSource.MANUAL &&
        (sharedMood || sameGenre)
      ) {
        similarLikedSong = {
          source: entry.song.source,
          title: entry.song.title,
          artist: entry.song.artist,
        };
      }
    }

    const facts = buildWhyFacts({
      song: {
        source: song.source,
        title: song.title,
        artist: song.artist,
        genre: song.genre,
      },
      songMoods,
      topMoods,
      averageRatingInGenre:
        genreRatingCount > 0 ? genreRatingSum / genreRatingCount : null,
      matchCount,
      similarLikedSong,
    });

    const fallbackSentence = formatWhyFallbackSentence(facts);
    // AI-6: QuestionLog.question holds song id and counts only, never the prompt text.
    const questionSummary = `song:${song.id};matches:${facts.match_count};genreCount:${genreRatingCount}`;

    // FR-29 & PRD 6.10: Enforce 10 'Why this?' requests per member per UTC day.
    const allowed = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`member-why:${userId}`}, ${0}::bigint));`,
      );
      const day = startOfUtcDay(new Date());
      const counter = await tx.usageCounter.findUnique({
        where: { userId_day_kind: { userId, day, kind: CounterKind.WHY_THIS } },
        select: { count: true },
      });
      if (counter && counter.count >= DAILY_WHY_THIS_LIMIT) {
        return false;
      }
      await tx.usageCounter.upsert({
        where: { userId_day_kind: { userId, day, kind: CounterKind.WHY_THIS } },
        update: { count: { increment: 1 } },
        create: { userId, day, kind: CounterKind.WHY_THIS, count: 1 },
      });
      return true;
    });

    if (!allowed) {
      await prisma.questionLog.create({
        data: {
          userId,
          kind: QuestionKind.WHY_THIS,
          songId: song.id,
          question: questionSummary,
          answer: fallbackSentence,
          model: WHY_MODEL,
          status: QuestionStatus.RATE_LIMITED,
          latencyMs: Date.now() - startedAt,
        },
      });
      return NextResponse.json(
        {
          sentence: fallbackSentence,
          source: 'template',
          status: QuestionStatus.RATE_LIMITED,
        },
        { status: 200, headers: { 'Cache-Control': 'private' } },
      );
    }

    try {
      const rawAnswer = await generateWhySentence(facts);
      const validSentence = validateWhySentence(rawAnswer);

      if (!validSentence) {
        await prisma.questionLog.create({
          data: {
            userId,
            kind: QuestionKind.WHY_THIS,
            songId: song.id,
            question: questionSummary,
            answer: fallbackSentence,
            model: WHY_MODEL,
            status: QuestionStatus.INVALID_OUTPUT,
            latencyMs: Date.now() - startedAt,
          },
        });
        return NextResponse.json(
          {
            sentence: fallbackSentence,
            source: 'template',
            status: QuestionStatus.INVALID_OUTPUT,
          },
          { status: 200, headers: { 'Cache-Control': 'private' } },
        );
      }

      await prisma.questionLog.create({
        data: {
          userId,
          kind: QuestionKind.WHY_THIS,
          songId: song.id,
          question: questionSummary,
          answer: validSentence,
          model: WHY_MODEL,
          status: QuestionStatus.OK,
          latencyMs: Date.now() - startedAt,
        },
      });

      return NextResponse.json(
        {
          sentence: validSentence,
          source: 'ai',
          status: QuestionStatus.OK,
        },
        { status: 200, headers: { 'Cache-Control': 'private' } },
      );
    } catch {
      await Promise.all([
        prisma.systemEvent.create({
          data: { kind: SystemEventKind.LLM_FAIL, message: 'WHY_THIS_FAIL' },
        }),
        prisma.questionLog.create({
          data: {
            userId,
            kind: QuestionKind.WHY_THIS,
            songId: song.id,
            question: questionSummary,
            answer: fallbackSentence,
            model: WHY_MODEL,
            status: QuestionStatus.ERROR,
            latencyMs: Date.now() - startedAt,
          },
        }),
      ]);

      return NextResponse.json(
        {
          sentence: fallbackSentence,
          source: 'template',
          status: QuestionStatus.ERROR,
        },
        { status: 200, headers: { 'Cache-Control': 'private' } },
      );
    }
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.LLM_FAIL, message: 'WHY_THIS_ROUTE_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not generate explanation.');
    }
    return jsonError(500, 'Could not generate explanation.');
  }
}
