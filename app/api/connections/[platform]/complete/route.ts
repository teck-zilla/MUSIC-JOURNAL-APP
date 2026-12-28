import {
  ConnectionIssueType,
  ConnectionStatus,
  SystemEventKind,
} from '@prisma/client';
import { NextResponse } from 'next/server';
import { getAuth } from '@/lib/auth';
import {
  completeConnectionSchema,
  normalizeHandle,
  parseMvpPlatformParam,
  toConnectionDto,
} from '@/lib/connections';
import { prisma } from '@/lib/db';

export const runtime = 'nodejs';

type PlatformRouteContext = {
  params: Promise<{ platform: string }>;
};

const ISSUE_MESSAGES: Record<ConnectionIssueType, string> = {
  CANCELLED: 'Demo connection was cancelled.',
  TIMEOUT: 'Demo connection timed out after 60 seconds.',
  NETWORK: 'Demo connection could not be saved.',
};

function jsonError(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

export async function POST(request: Request, context: PlatformRouteContext) {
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

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonError(400, 'Invalid request body');
    }

    const parsed = completeConnectionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(400, 'Invalid connection outcome');
    }

    const now = new Date();
    const { outcome } = parsed.data;

    if (outcome === 'ALLOW') {
      const handle = normalizeHandle(parsed.data.handle);
      const connection = await prisma.$transaction(async (tx) => {
        const upserted = await tx.platformConnection.upsert({
          where: { userId_platform: { userId, platform } },
          update: {
            status: ConnectionStatus.CONNECTED,
            handle,
            simulated: true,
            connectedAt: now,
            disconnectedAt: null,
          },
          create: {
            userId,
            platform,
            status: ConnectionStatus.CONNECTED,
            handle,
            simulated: true,
            connectedAt: now,
          },
        });

        await tx.connectionIssue.updateMany({
          where: { userId, platform, resolvedAt: null },
          data: { resolvedAt: now },
        });

        return upserted;
      });

      return NextResponse.json(
        { connection: toConnectionDto(connection), issueMessage: null },
        { status: 200, headers: { 'Cache-Control': 'private' } },
      );
    }

    // Cancel -> NOT_CONNECTED + CANCELLED; Timeout / Network -> ERROR + TIMEOUT / NETWORK, always simulated = true (FR-9).
    const issueType: ConnectionIssueType =
      outcome === 'CANCELLED'
        ? ConnectionIssueType.CANCELLED
        : outcome === 'TIMEOUT'
          ? ConnectionIssueType.TIMEOUT
          : ConnectionIssueType.NETWORK;

    const nextStatus =
      outcome === 'CANCELLED'
        ? ConnectionStatus.NOT_CONNECTED
        : ConnectionStatus.ERROR;

    const issueMessage = ISSUE_MESSAGES[issueType];

    const connection = await prisma.$transaction(async (tx) => {
      const upserted = await tx.platformConnection.upsert({
        where: { userId_platform: { userId, platform } },
        update: {
          status: nextStatus,
          simulated: true,
          ...(outcome === 'CANCELLED' ? { disconnectedAt: now } : {}),
        },
        create: {
          userId,
          platform,
          status: nextStatus,
          simulated: true,
          ...(outcome === 'CANCELLED' ? { disconnectedAt: now } : {}),
        },
      });

      await tx.connectionIssue.create({
        data: {
          userId,
          platform,
          type: issueType,
          message: issueMessage,
          simulated: true,
        },
      });

      return upserted;
    });

    return NextResponse.json(
      { connection: toConnectionDto(connection), issueMessage },
      { status: 200, headers: { 'Cache-Control': 'private' } },
    );
  } catch {
    try {
      await prisma.systemEvent.create({
        data: {
          kind: SystemEventKind.OTHER,
          message: 'CONNECTION_COMPLETE_FAIL',
        },
      });
    } catch {
      return jsonError(500, 'Demo connection could not be saved.');
    }
    return jsonError(500, 'Demo connection could not be saved.');
  }
}
