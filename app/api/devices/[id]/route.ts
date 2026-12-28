import { SystemEventKind } from '@prisma/client';
import { NextResponse } from 'next/server';
import { getAuth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { deviceIdParamsSchema } from '@/lib/devices';

export const runtime = 'nodejs';

type DeviceRouteContext = {
  params: Promise<{ id: string }>;
};

function jsonError(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

export async function DELETE(request: Request, context: DeviceRouteContext) {
  try {
    const session = await getAuth().api.getSession({
      headers: request.headers,
    });
    if (!session?.user?.id) {
      return jsonError(401, 'Sign in required');
    }
    const userId = session.user.id;

    const parsedParams = deviceIdParamsSchema.safeParse(await context.params);
    if (!parsedParams.success) {
      return jsonError(400, 'Invalid device id');
    }
    const deviceId = parsedParams.data.id;

    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.device.findFirst({
        where: { id: deviceId, userId },
        select: { id: true, revokedAt: true },
      });
      if (!existing) {
        return { found: false as const };
      }

      if (!existing.revokedAt) {
        await tx.device.update({
          where: { id: existing.id },
          data: { revokedAt: new Date() },
        });
      }

      // Deleting that device's sessions signs it out immediately; its next 401 wipes saved data (FR-5, FR-40).
      await tx.session.deleteMany({
        where: { deviceId: existing.id, userId },
      });

      return { found: true as const };
    });

    if (!result.found) {
      return jsonError(404, 'Device not found');
    }

    return NextResponse.json(
      { revokedDeviceId: deviceId },
      { headers: { 'Cache-Control': 'private' } },
    );
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'DEVICE_REVOKE_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not revoke device.');
    }
    return jsonError(500, 'Could not revoke device.');
  }
}
