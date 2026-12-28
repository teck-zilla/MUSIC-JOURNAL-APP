import { SongSource, SystemEventKind } from '@prisma/client';
import { NextResponse } from 'next/server';
import { getAuth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  createPlaySchema,
  resolvePlayedAtUtc,
  toPlayEventResponse,
} from '@/lib/plays';

export const runtime = 'nodejs';

function jsonError(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

export async function POST(request: Request) {
  try {
    const session = await getAuth().api.getSession({
      headers: request.headers,
    });
    if (!session?.user?.id) {
      return jsonError(401, 'Sign in required');
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonError(400, 'Invalid request body');
    }

    const parsed = createPlaySchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(400, 'Invalid play event');
    }

    const playedAt = resolvePlayedAtUtc(parsed.data.playedAt);
    if (!playedAt) {
      return jsonError(400, 'Invalid playedAt timestamp');
    }

    const song = await prisma.song.findUnique({
      where: { id: parsed.data.songId },
      select: { id: true, source: true, createdByUserId: true },
    });

    if (
      !song ||
      (song.source === SongSource.MANUAL &&
        song.createdByUserId !== session.user.id)
    ) {
      return jsonError(404, 'Song not found');
    }

    if (song.source === SongSource.MANUAL) {
      return jsonError(400, 'Manual songs do not have audio previews');
    }

    const play = await prisma.playEvent.create({
      data: {
        userId: session.user.id,
        songId: song.id,
        origin: parsed.data.origin,
        playedAt,
        playedMs: parsed.data.playedMs,
      },
    });

    return NextResponse.json(
      { play: toPlayEventResponse(play) },
      { status: 201, headers: { 'Cache-Control': 'private' } },
    );
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'PLAY_RECORD_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not record preview play.');
    }
    return jsonError(500, 'Could not record preview play.');
  }
}
