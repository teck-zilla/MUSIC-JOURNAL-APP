import {
  CounterKind,
  Prisma,
  SongSource,
  SystemEventKind,
} from '@prisma/client';
import { revalidateTag } from 'next/cache';
import { NextResponse } from 'next/server';
import { getAuth } from '@/lib/auth';
import {
  discoverTagForMember,
  insightsTagsForMember,
} from '@/lib/cache-tags';
import { prisma } from '@/lib/db';
import {
  createEntrySchema,
  normalizeOptionalText,
  parseListenedAtUtc,
  toJournalEntryDto,
} from '@/lib/entries';
import { DAILY_ENTRY_LIMIT } from '@/lib/entry-constants';
import { startOfUtcDay } from '@/lib/song-search';

export const runtime = 'nodejs';

const SONG_SUMMARY_SELECT = {
  id: true,
  title: true,
  artist: true,
  album: true,
  artworkUrl: true,
  source: true,
} as const;

function jsonError(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

function invalidateMemberDerivedCaches(userId: string) {
  const tags = [discoverTagForMember(userId), ...insightsTagsForMember(userId)];
  for (const tag of tags) {
    revalidateTag(tag, { expire: 0 });
  }
}

export async function POST(request: Request) {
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

    const parsed = createEntrySchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(400, 'Invalid journal entry');
    }

    const listenedAt = parseListenedAtUtc(parsed.data.listenedAt);
    if (!listenedAt) {
      return jsonError(
        400,
        'Listened at must be between 1 January 2000 and 5 minutes from now.',
      );
    }

    const song = await prisma.song.findUnique({
      where: { id: parsed.data.songId },
      select: { id: true, source: true, createdByUserId: true },
    });

    if (
      !song ||
      (song.source === SongSource.MANUAL && song.createdByUserId !== userId)
    ) {
      return jsonError(404, 'Song not found');
    }

    const context = normalizeOptionalText(parsed.data.context);
    const note = normalizeOptionalText(parsed.data.note);
    const { clientId, rating, moods, origin, saveMs } = parsed.data;

    const outcome = await prisma.$transaction(async (tx) => {
      // Serialize per-member saves so duplicate clientId retries and the 30/day limit never race (FR-19, PRD 6.10).
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`member-entry:${userId}`}, ${0}::bigint));`,
      );

      // Idempotency check runs before daily limit so a retried save always returns 200 with the existing entry (FR-19).
      const existing = await tx.journalEntry.findUnique({
        where: { userId_clientId: { userId, clientId } },
        include: { song: { select: SONG_SUMMARY_SELECT } },
      });
      if (existing) {
        return { kind: 'existing' as const, entry: existing };
      }

      const day = startOfUtcDay(new Date());
      const counter = await tx.usageCounter.findUnique({
        where: { userId_day_kind: { userId, day, kind: CounterKind.ENTRY } },
        select: { count: true },
      });
      if (counter && counter.count >= DAILY_ENTRY_LIMIT) {
        return { kind: 'daily_limit' as const };
      }

      const created = await tx.journalEntry.create({
        data: {
          clientId,
          userId,
          songId: song.id,
          rating,
          moods,
          context,
          note,
          origin,
          listenedAt,
        },
        include: { song: { select: SONG_SUMMARY_SELECT } },
      });

      await tx.usageCounter.upsert({
        where: { userId_day_kind: { userId, day, kind: CounterKind.ENTRY } },
        update: { count: { increment: 1 } },
        create: { userId, day, kind: CounterKind.ENTRY, count: 1 },
      });

      if (saveMs !== undefined) {
        await tx.systemEvent.create({
          data: {
            kind: SystemEventKind.SAVE_TIMING,
            message: 'ENTRY_SAVE_MS',
            valueInt: saveMs,
          },
        });
      }

      return { kind: 'created' as const, entry: created };
    });

    if (outcome.kind === 'daily_limit') {
      return jsonError(429, 'Daily entry limit reached (30 entries per day).');
    }

    if (outcome.kind === 'existing') {
      return NextResponse.json(
        { entry: toJournalEntryDto(outcome.entry) },
        { status: 200, headers: { 'Cache-Control': 'private' } },
      );
    }

    invalidateMemberDerivedCaches(userId);

    return NextResponse.json(
      { entry: toJournalEntryDto(outcome.entry) },
      { status: 201, headers: { 'Cache-Control': 'private' } },
    );
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'ENTRY_SAVE_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not save journal entry.');
    }
    return jsonError(500, 'Could not save journal entry.');
  }
}
