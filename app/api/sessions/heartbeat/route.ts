import { Prisma, SystemEventKind } from '@prisma/client';
import { NextResponse } from 'next/server';
import {
  heartbeatSchema,
  shouldStartNewUsageSession,
} from '@/lib/account-privacy';
import { getAuth } from '@/lib/auth';
import { DEVICE_COOKIE_NAME, readCookie } from '@/lib/auth-helpers';
import { prisma } from '@/lib/db';

export const runtime = 'nodejs';

function jsonError(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

// FR-42: Add active seconds to open UsageSession; gap > 5 minutes starts a new session.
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
      return jsonError(400, 'Invalid heartbeat payload');
    }

    const parsed = heartbeatSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(400, 'Invalid heartbeat payload');
    }

    const cookieDeviceId = readCookie(
      request.headers.get('cookie'),
      DEVICE_COOKIE_NAME,
    );
    const now = new Date();
    const { activeSeconds, closing } = parsed.data;

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`member-heartbeat:${userId}`}, ${0}::bigint));`,
      );

      let validDeviceId: string | null = null;
      if (cookieDeviceId) {
        const device = await tx.device.findFirst({
          where: { id: cookieDeviceId, userId, revokedAt: null },
          select: { id: true },
        });
        if (device) {
          validDeviceId = device.id;
          await tx.device.update({
            where: { id: device.id },
            data: { lastSeenAt: now },
          });
        }
      }

      const openSession = await tx.usageSession.findFirst({
        where: { userId, endedAt: null },
        orderBy: { lastHeartbeatAt: 'desc' },
        select: { id: true, lastHeartbeatAt: true },
      });

      if (
        openSession &&
        !shouldStartNewUsageSession(openSession.lastHeartbeatAt, now)
      ) {
        await tx.usageSession.update({
          where: { id: openSession.id },
          data: {
            activeSeconds: { increment: activeSeconds },
            lastHeartbeatAt: now,
            ...(closing ? { endedAt: now } : {}),
          },
        });
        return;
      }

      if (openSession) {
        await tx.usageSession.update({
          where: { id: openSession.id },
          data: { endedAt: openSession.lastHeartbeatAt },
        });
      }

      await tx.usageSession.create({
        data: {
          userId,
          deviceId: validDeviceId,
          startedAt: now,
          lastHeartbeatAt: now,
          activeSeconds,
          endedAt: closing ? now : null,
        },
      });
    });

    // member-data.md: Never expose activeSeconds values back to the client.
    return NextResponse.json(
      { ok: true },
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
    );
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'HEARTBEAT_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not record heartbeat.');
    }
    return jsonError(500, 'Could not record heartbeat.');
  }
}
