import { SongSource, SystemEventKind } from '@prisma/client';
import { NextResponse } from 'next/server';
import { getAuth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { createManualSongSchema, toSongResult } from '@/lib/song-search';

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

    const parsed = createManualSongSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(
        400,
        'Enter a song title and artist (up to 200 characters each).',
      );
    }

    // Manual songs stay private to their creator, have no art/preview, and are never embedded or recommended (FR-14).
    const song = await prisma.song.create({
      data: {
        title: parsed.data.title,
        artist: parsed.data.artist,
        source: SongSource.MANUAL,
        createdByUserId: session.user.id,
        inCatalogue: false,
        artworkUrl: null,
        previewUrl: null,
        trackViewUrl: null,
        seedMoods: [],
      },
    });

    return NextResponse.json(
      { song: toSongResult(song) },
      { status: 201, headers: { 'Cache-Control': 'private' } },
    );
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'MANUAL_SONG_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not add song right now.');
    }
    return jsonError(500, 'Could not add song right now.');
  }
}
