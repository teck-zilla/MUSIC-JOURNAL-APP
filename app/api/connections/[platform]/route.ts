import { ConnectionStatus, SystemEventKind } from '@prisma/client';
import { NextResponse } from 'next/server';
import { getAuth } from '@/lib/auth';
import { parseMvpPlatformParam, toConnectionDto } from '@/lib/connections';
import { prisma } from '@/lib/db';

export const runtime = 'nodejs';

type PlatformRouteContext = {
  params: Promise<{ platform: string }>;
};

function jsonError(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

export async function DELETE(request: Request, context: PlatformRouteContext) {
  try {
    const session = await getAuth().api.getSession({
      headers: request.headers,
    });
    if (!session?.user?.id) {
      return jsonError(401, 'Sign in required');
    }
    const userId = session.user.id;

    const { platform: rawPlatform } = await context.params;
    const platform = parseMvpPlatformParam(rawPlatform);
    if (!platform) {
      return jsonError(400, 'Unsupported platform');
    }

    const now = new Date();
    // Disconnect removes the badge and sets NOT_CONNECTED while leaving all journal entries untouched (FR-10).
    const connection = await prisma.platformConnection.upsert({
      where: { userId_platform: { userId, platform } },
      update: {
        status: ConnectionStatus.NOT_CONNECTED,
        handle: null,
        simulated: true,
        disconnectedAt: now,
      },
      create: {
        userId,
        platform,
        status: ConnectionStatus.NOT_CONNECTED,
        handle: null,
        simulated: true,
        disconnectedAt: now,
      },
    });

    return NextResponse.json(
      { connection: toConnectionDto(connection) },
      { status: 200, headers: { 'Cache-Control': 'private' } },
    );
  } catch {
    try {
      await prisma.systemEvent.create({
        data: {
          kind: SystemEventKind.OTHER,
          message: 'CONNECTION_DISCONNECT_FAIL',
        },
      });
    } catch {
      return jsonError(500, 'Could not disconnect demo platform.');
    }
    return jsonError(500, 'Could not disconnect demo platform.');
  }
}
