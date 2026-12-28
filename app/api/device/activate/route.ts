import {
  LoginMethod,
  LoginOutcome,
  Prisma,
  SystemEventKind,
} from '@prisma/client';
import { makeSignature } from 'better-auth/crypto';
import { NextResponse } from 'next/server';
import { getAuthForTransaction } from '@/lib/auth';
import {
  DEVICE_COOKIE_MAX_AGE_SECONDS,
  DEVICE_COOKIE_NAME,
  hashIpAddress,
} from '@/lib/auth-helpers';
import { prisma } from '@/lib/db';
import {
  LOCKOUT_WINDOW_MS,
  MAX_ACTIVE_DEVICES,
  activateDeviceSchema,
  computeNextCodeLockout,
  hashActivationCode,
  isIpBlockedCount,
  normalizeActivationCode,
  verifyPin,
} from '@/lib/devices';
import { getEnv } from '@/lib/env';

export const runtime = 'nodejs';

function jsonError(status: number, error: string) {
  return NextResponse.json(
    { error },
    { status, headers: { 'Cache-Control': 'no-store' } },
  );
}

function extractClientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  return 'unknown';
}

export async function POST(request: Request) {
  try {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonError(400, 'Invalid request body');
    }

    const parsed = activateDeviceSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(400, 'Enter an 8-character code and 6-digit PIN.');
    }

    const env = getEnv();
    const ipHash = hashIpAddress(extractClientIp(request), env.CODE_PEPPER);
    if (!ipHash) {
      return jsonError(500, 'Could not link device.');
    }

    const now = new Date();
    const windowStart = new Date(now.getTime() - LOCKOUT_WINDOW_MS);

    // Step 1 (FR-6, PRD 7.3): 20+ failed attempts from one IP hash in 15 minutes -> IP_BLOCKED (429).
    const failedIpAttempts = await prisma.loginAttempt.count({
      where: {
        ipHash,
        createdAt: { gte: windowStart },
        outcome: { not: LoginOutcome.SUCCESS },
      },
    });
    if (isIpBlockedCount(failedIpAttempts)) {
      await prisma.loginAttempt.create({
        data: {
          ipHash,
          method: LoginMethod.ACTIVATION_CODE,
          outcome: LoginOutcome.IP_BLOCKED,
        },
      });
      return jsonError(
        429,
        'Too many failed attempts from this network. Please wait 15 minutes and try again.',
      );
    }

    // Step 2 (FR-6, PRD 7.3): Find active code by HMAC-SHA-256 hash with usedAt and supersededAt empty.
    const normalizedCode = normalizeActivationCode(parsed.data.code);
    const activationCode = normalizedCode
      ? await prisma.activationCode.findFirst({
          where: {
            codeHash: hashActivationCode(normalizedCode, env.CODE_PEPPER),
            usedAt: null,
            supersededAt: null,
          },
          select: {
            id: true,
            userId: true,
            pinHash: true,
            failedPins: true,
            lockedUntil: true,
          },
        })
      : null;

    if (!activationCode) {
      await prisma.loginAttempt.create({
        data: {
          ipHash,
          method: LoginMethod.ACTIVATION_CODE,
          outcome: LoginOutcome.WRONG_CODE,
        },
      });
      return jsonError(401, 'Invalid activation code or PIN.');
    }

    // Step 3 (FR-6, PRD 7.3): Locked code -> CODE_LOCKED (429).
    if (activationCode.lockedUntil && activationCode.lockedUntil > now) {
      await prisma.loginAttempt.create({
        data: {
          userId: activationCode.userId,
          activationCodeId: activationCode.id,
          ipHash,
          method: LoginMethod.ACTIVATION_CODE,
          outcome: LoginOutcome.CODE_LOCKED,
        },
      });
      return jsonError(
        429,
        'This activation code is locked for 15 minutes after too many wrong PINs.',
      );
    }

    // Step 4 (FR-6, PRD 7.3): Verify argon2id PIN; 5th mismatch locks the code for 15 minutes.
    const pinValid = await verifyPin(activationCode.pinHash, parsed.data.pin);
    if (!pinValid) {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw(
          Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`code-lock:${activationCode.id}`}, ${0}::bigint));`,
        );
        const fresh = await tx.activationCode.findUnique({
          where: { id: activationCode.id },
          select: { failedPins: true },
        });
        const { nextFailedPins, lockedUntil } = computeNextCodeLockout(
          fresh?.failedPins ?? activationCode.failedPins,
          now,
        );
        await tx.activationCode.update({
          where: { id: activationCode.id },
          data: {
            failedPins: nextFailedPins,
            ...(lockedUntil ? { lockedUntil } : {}),
          },
        });
        await tx.loginAttempt.create({
          data: {
            userId: activationCode.userId,
            activationCodeId: activationCode.id,
            ipHash,
            method: LoginMethod.ACTIVATION_CODE,
            outcome: LoginOutcome.WRONG_PIN,
          },
        });
      });
      return jsonError(401, 'Invalid activation code or PIN.');
    }

    const userAgent = request.headers.get('user-agent')?.slice(0, 300) ?? null;
    const deviceLabel = parsed.data.label ?? 'Linked device';

    // Step 5 (FR-4, PRD 7.3): One transaction sets usedAt, creates Device, creates Session via Better Auth internal adapter, and writes SUCCESS.
    const activationResult = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`member-device:${activationCode.userId}`}, ${0}::bigint));`,
      );

      const activeDevices = await tx.device.count({
        where: { userId: activationCode.userId, revokedAt: null },
      });
      if (activeDevices >= MAX_ACTIVE_DEVICES) {
        return { kind: 'max_devices' as const };
      }

      const claimed = await tx.activationCode.updateMany({
        where: {
          id: activationCode.id,
          usedAt: null,
          supersededAt: null,
        },
        data: { usedAt: now },
      });
      if (claimed.count === 0) {
        await tx.loginAttempt.create({
          data: {
            userId: activationCode.userId,
            activationCodeId: activationCode.id,
            ipHash,
            method: LoginMethod.ACTIVATION_CODE,
            outcome: LoginOutcome.WRONG_CODE,
          },
        });
        return { kind: 'already_used' as const };
      }

      const device = await tx.device.create({
        data: {
          userId: activationCode.userId,
          label: deviceLabel,
          userAgent,
          activationCodeId: activationCode.id,
        },
        select: { id: true, label: true },
      });

      const txAuth = getAuthForTransaction(tx);
      const txAuthCtx = await txAuth.$context;
      const createdSession = await txAuthCtx.internalAdapter.createSession(
        activationCode.userId,
        false,
        {
          deviceId: device.id,
          ipAddress: ipHash,
          userAgent: userAgent ?? '',
        },
      );

      await tx.loginAttempt.create({
        data: {
          userId: activationCode.userId,
          activationCodeId: activationCode.id,
          ipHash,
          method: LoginMethod.ACTIVATION_CODE,
          outcome: LoginOutcome.SUCCESS,
        },
      });

      return {
        kind: 'activated' as const,
        device,
        sessionToken: createdSession.token,
        sessionCookieConfig: txAuthCtx.authCookies.sessionToken,
        sessionMaxAge: txAuthCtx.sessionConfig.expiresIn,
        authSecret: txAuthCtx.secret,
      };
    });

    if (activationResult.kind === 'max_devices') {
      return jsonError(
        409,
        'You already have 5 active devices. Revoke a device in Settings before linking another.',
      );
    }

    if (activationResult.kind === 'already_used') {
      return jsonError(401, 'Invalid activation code or PIN.');
    }

    // Step 6 (PRD 7.3): Set Better Auth signed session cookie and ms_device cookie.
    const signature = await makeSignature(
      activationResult.sessionToken,
      activationResult.authSecret,
    );
    const signedSessionValue = `${activationResult.sessionToken}.${signature}`;
    const cookieAttrs = activationResult.sessionCookieConfig.attributes;
    const useSecureCookies = env.BETTER_AUTH_URL.startsWith('https://');

    const response = NextResponse.json(
      {
        ok: true,
        device: activationResult.device,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
    );

    response.cookies.set(
      activationResult.sessionCookieConfig.name,
      signedSessionValue,
      {
        httpOnly: cookieAttrs.httpOnly ?? true,
        secure: cookieAttrs.secure ?? useSecureCookies,
        sameSite:
          cookieAttrs.sameSite === 'strict' ||
          cookieAttrs.sameSite === 'Strict'
            ? 'strict'
            : cookieAttrs.sameSite === 'none' ||
                cookieAttrs.sameSite === 'None'
              ? 'none'
              : 'lax',
        path: cookieAttrs.path ?? '/',
        maxAge: activationResult.sessionMaxAge,
      },
    );

    response.cookies.set(DEVICE_COOKIE_NAME, activationResult.device.id, {
      httpOnly: true,
      secure: useSecureCookies,
      sameSite: 'lax',
      path: '/',
      maxAge: DEVICE_COOKIE_MAX_AGE_SECONDS,
    });

    return response;
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'DEVICE_ACTIVATE_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not link device.');
    }
    return jsonError(500, 'Could not link device.');
  }
}
