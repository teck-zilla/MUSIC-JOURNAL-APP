import { ConnectionStatus, SystemEventKind } from '@prisma/client';
import { NextResponse } from 'next/server';
import { getAuth } from '@/lib/auth';
import { startConnectionSchema, toConnectionDto } from '@/lib/connections';
import { prisma } from '@/lib/db';
import { DEMO_CONNECTION_NOTICE } from '@/lib/platform-constants';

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
    const userId = session.user.id;

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonError(400, 'Invalid request body');
    }

    const parsed = startConnectionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(400, 'Choose Spotify, Apple Music, YT Music, or Tidal.');
    }

    // Ensure a simulated PlatformConnection row exists without contacting any outside service (FR-7, A6).
    const connection = await prisma.platformConnection.upsert({
      where: {
        userId_platform: { userId, platform: parsed.data.platform },
      },
      update: { simulated: true },
      create: {
        userId,
        platform: parsed.data.platform,
        status: ConnectionStatus.NOT_CONNECTED,
        simulated: true,
      },
    });

    return NextResponse.json(
      {
        connection: toConnectionDto(connection),
        startedAt: new Date().toISOString(),
        notice: DEMO_CONNECTION_NOTICE,
      },
      { status: 200, headers: { 'Cache-Control': 'private' } },
    );
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'CONNECTION_START_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not start demo connection.');
    }
    return jsonError(500, 'Could not start demo connection.');
  }
}
