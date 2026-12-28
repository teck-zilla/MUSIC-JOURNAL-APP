import { Prisma, SystemEventKind } from '@prisma/client';
import { NextResponse } from 'next/server';
import { getAuth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  generateActivationCode,
  hashActivationCode,
  hashPin,
  issueCodeSchema,
  verifyPin,
} from '@/lib/devices';
import { getEnv } from '@/lib/env';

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

    const parsed = issueCodeSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(400, 'Enter a 6-digit PIN.');
    }

    const env = getEnv();
    const { pin } = parsed.data;

    // Check whether the member already has a PIN from any earlier activation code (FR-3, FR-5, PRD 7.3).
    const latestCode = await prisma.activationCode.findFirst({
      where: { userId },
      orderBy: { issuedAt: 'desc' },
      select: { pinHash: true },
    });

    let pinHashToStore: string;
    if (latestCode) {
      const pinMatches = await verifyPin(latestCode.pinHash, pin);
      if (!pinMatches) {
        return jsonError(403, 'Current PIN does not match.');
      }
      pinHashToStore = latestCode.pinHash;
    } else {
      pinHashToStore = await hashPin(pin);
    }

    const plainCode = generateActivationCode();
    const codeHash = hashActivationCode(plainCode, env.CODE_PEPPER);
    const now = new Date();

    const created = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`member-code:${userId}`}, ${0}::bigint));`,
      );

      // Only one unused activation code may work at a time (FR-5, PRD 7.3).
      await tx.activationCode.updateMany({
        where: { userId, usedAt: null, supersededAt: null },
        data: { supersededAt: now },
      });

      return tx.activationCode.create({
        data: {
          userId,
          codeHash,
          pinHash: pinHashToStore,
        },
        select: { id: true, issuedAt: true },
      });
    });

    // Show the plain code once; never log it or cache this response (FR-3, PRD 7.3).
    return NextResponse.json(
      {
        code: plainCode,
        issuedAt: created.issuedAt.toISOString(),
        isFirstPin: !latestCode,
      },
      { status: 201, headers: { 'Cache-Control': 'no-store' } },
    );
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'DEVICE_CODE_ISSUE_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not create activation code.');
    }
    return jsonError(500, 'Could not create activation code.');
  }
}
