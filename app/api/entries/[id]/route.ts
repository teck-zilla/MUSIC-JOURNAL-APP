import { SystemEventKind } from '@prisma/client';
import { NextResponse } from 'next/server';
import { getAuth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  entryIdParamsSchema,
  normalizeOptionalText,
  parseListenedAtUtc,
  toJournalEntryDto,
  updateEntrySchema,
} from '@/lib/entries';
import {
  ENTRY_SONG_SUMMARY_SELECT,
  invalidateMemberDerivedCaches,
} from '@/lib/entries-server';

export const runtime = 'nodejs';

type EntryRouteContext = {
  params: Promise<{ id: string }>;
};

function jsonError(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

export async function PATCH(request: Request, context: EntryRouteContext) {
  try {
    const session = await getAuth().api.getSession({
      headers: request.headers,
    });
    if (!session?.user?.id) {
      return jsonError(401, 'Sign in required');
    }
    const userId = session.user.id;

    const parsedParams = entryIdParamsSchema.safeParse(await context.params);
    if (!parsedParams.success) {
      return jsonError(400, 'Invalid entry id');
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonError(400, 'Invalid request body');
    }

    const parsed = updateEntrySchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(400, 'Invalid entry update');
    }

    let parsedListenedAt: Date | undefined;
    if (parsed.data.listenedAt !== undefined) {
      const validatedDate = parseListenedAtUtc(parsed.data.listenedAt);
      if (!validatedDate) {
        return jsonError(
          400,
          'Listened at must be between 1 January 2000 and 5 minutes from now.',
        );
      }
      parsedListenedAt = validatedDate;
    }

    // Confirm ownership before updating so one member can never edit another member's entry (FR-20).
    const existing = await prisma.journalEntry.findFirst({
      where: { id: parsedParams.data.id, userId },
      select: { id: true },
    });
    if (!existing) {
      return jsonError(404, 'Journal entry not found');
    }

    const updated = await prisma.journalEntry.update({
      where: { id: existing.id },
      data: {
        ...(parsed.data.rating !== undefined
          ? { rating: parsed.data.rating }
          : {}),
        ...(parsed.data.moods !== undefined
          ? { moods: parsed.data.moods }
          : {}),
        ...(parsed.data.context !== undefined
          ? { context: normalizeOptionalText(parsed.data.context) }
          : {}),
        ...(parsed.data.note !== undefined
          ? { note: normalizeOptionalText(parsed.data.note) }
          : {}),
        ...(parsedListenedAt !== undefined
          ? { listenedAt: parsedListenedAt }
          : {}),
      },
      include: {
        song: { select: ENTRY_SONG_SUMMARY_SELECT },
        share: { select: { id: true } },
      },
    });

    invalidateMemberDerivedCaches(userId);

    return NextResponse.json(
      { entry: toJournalEntryDto(updated) },
      { headers: { 'Cache-Control': 'private' } },
    );
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'ENTRY_UPDATE_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not update journal entry.');
    }
    return jsonError(500, 'Could not update journal entry.');
  }
}

export async function DELETE(request: Request, context: EntryRouteContext) {
  try {
    const session = await getAuth().api.getSession({
      headers: request.headers,
    });
    if (!session?.user?.id) {
      return jsonError(401, 'Sign in required');
    }
    const userId = session.user.id;

    const parsedParams = entryIdParamsSchema.safeParse(await context.params);
    if (!parsedParams.success) {
      return jsonError(400, 'Invalid entry id');
    }

    // deleteMany scoped by (id, userId) ensures atomic ownership enforcement; cascades GroupShare (FR-20, FR-35).
    const deleted = await prisma.journalEntry.deleteMany({
      where: { id: parsedParams.data.id, userId },
    });
    if (deleted.count === 0) {
      return jsonError(404, 'Journal entry not found');
    }

    invalidateMemberDerivedCaches(userId);

    return NextResponse.json(
      { deletedId: parsedParams.data.id },
      { headers: { 'Cache-Control': 'private' } },
    );
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'ENTRY_DELETE_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not delete journal entry.');
    }
    return jsonError(500, 'Could not delete journal entry.');
  }
}
