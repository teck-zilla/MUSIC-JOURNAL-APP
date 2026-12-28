import { SongSource, SystemEventKind } from '@prisma/client';
import { NextResponse } from 'next/server';
import { getAuth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { songIdParamsSchema, toSongDetail } from '@/lib/song-search';

export const runtime = 'nodejs';

type SongRouteContext = {
  params: Promise<{ id: string }>;
};

function jsonError(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

export async function GET(request: Request, context: SongRouteContext) {
  try {
    const session = await getAuth().api.getSession({
      headers: request.headers,
    });
    if (!session?.user?.id) {
      return jsonError(401, 'Sign in required');
    }

    const parsedParams = songIdParamsSchema.safeParse(await context.params);
    if (!parsedParams.success) {
      return jsonError(400, 'Invalid song id');
    }

    const song = await prisma.song.findUnique({
      where: { id: parsedParams.data.id },
    });

    // Manual songs are visible only to their creator (FR-14).
    if (
      !song ||
      (song.source === SongSource.MANUAL &&
        song.createdByUserId !== session.user.id)
    ) {
      return jsonError(404, 'Song not found');
    }

    return NextResponse.json(
      { song: toSongDetail(song) },
      { headers: { 'Cache-Control': 'private' } },
    );
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'SONG_DETAIL_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not load song details.');
    }
    return jsonError(500, 'Could not load song details.');
  }
}
