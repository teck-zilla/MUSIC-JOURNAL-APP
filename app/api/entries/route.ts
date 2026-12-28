import {
  CounterKind,
  Prisma,
  SongSource,
  SystemEventKind,
} from '@prisma/client';
import { after, NextResponse } from 'next/server';
import { getAuth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { ensureSongVectorForItunesSong } from '@/lib/vectors';
import {
  createEntrySchema,
  decodeEntryCursor,
  listEntriesQuerySchema,
  normalizeOptionalText,
  parseListenedAtUtc,
  toJournalEntryDto,
} from '@/lib/entries';
import {
  ENTRY_SONG_SUMMARY_SELECT,
  invalidateMemberDerivedCaches,
  listMemberEntries,
} from '@/lib/entries-server';
import { DAILY_ENTRY_LIMIT } from '@/lib/entry-constants';
import { startOfUtcDay } from '@/lib/song-search';

export const runtime = 'nodejs';

function jsonError(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

function optionalParam(params: URLSearchParams, key: string): string | undefined {
  const value = params.get(key);
  if (value === null || value.trim() === '') return undefined;
  return value;
}

export async function GET(request: Request) {
  try {
    const session = await getAuth().api.getSession({
      headers: request.headers,
    });
    if (!session?.user?.id) {
      return jsonError(401, 'Sign in required');
    }

    const params = new URL(request.url).searchParams;
    const parsedQuery = listEntriesQuerySchema.safeParse({
      cursor: optionalParam(params, 'cursor'),
      mood: optionalParam(params, 'mood'),
      minRating: optionalParam(params, 'minRating'),
      context: optionalParam(params, 'context'),
      q: optionalParam(params, 'q'),
    });
    if (!parsedQuery.success) {
      return jsonError(400, 'Invalid filter parameters');
    }

    const cursor = parsedQuery.data.cursor
      ? decodeEntryCursor(parsedQuery.data.cursor)
      : null;
    if (parsedQuery.data.cursor && !cursor) {
      return jsonError(400, 'Invalid cursor');
    }

    const page = await listMemberEntries(
      session.user.id,
      {
        mood: parsedQuery.data.mood,
        minRating: parsedQuery.data.minRating,
        context: parsedQuery.data.context,
        q: parsedQuery.data.q,
      },
      cursor,
    );

    return NextResponse.json(page, {
      headers: { 'Cache-Control': 'private' },
    });
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'ENTRY_LIST_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not load journal entries.');
    }
    return jsonError(500, 'Could not load journal entries.');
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
        include: {
          song: { select: ENTRY_SONG_SUMMARY_SELECT },
          share: { select: { id: true } },
        },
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
        include: {
          song: { select: ENTRY_SONG_SUMMARY_SELECT },
          share: { select: { id: true } },
        },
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

    // PRD 8.4 step 2: Embed ITUNES songs asynchronously after responding so entry save stays fast (G2).
    if (song.source === SongSource.ITUNES) {
      after(async () => {
        await ensureSongVectorForItunesSong(song.id);
      });
    }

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
