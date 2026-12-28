import { SongSource, SystemEventKind } from '@prisma/client';
import { revalidateTag } from 'next/cache';
import { NextResponse } from 'next/server';
import {
  isRecentSignIn,
  isValidIanaTimezone,
} from '@/lib/account-privacy';
import { getAuth } from '@/lib/auth';
import { DEVICE_COOKIE_NAME } from '@/lib/auth-helpers';
import { insightsTagsForMember } from '@/lib/cache-tags';
import { updateMeSchema } from '@/lib/connections';
import { prisma } from '@/lib/db';
import { invalidateMemberDerivedCaches } from '@/lib/entries-server';
import { getEnv } from '@/lib/env';

export const runtime = 'nodejs';

function jsonError(status: number, error: string, code?: string) {
  return NextResponse.json(code ? { error, code } : { error }, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function PATCH(request: Request) {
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

    const parsed = updateMeSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(400, 'Invalid profile update');
    }

    if (
      parsed.data.timezone !== undefined &&
      !isValidIanaTimezone(parsed.data.timezone)
    ) {
      return jsonError(400, 'Invalid time zone');
    }

    const updated = await prisma.user.update({
      where: { id: userId },
      data: {
        ...(parsed.data.displayName !== undefined
          ? { displayName: parsed.data.displayName }
          : {}),
        ...(parsed.data.timezone !== undefined
          ? { timezone: parsed.data.timezone }
          : {}),
      },
      select: {
        id: true,
        displayName: true,
        timezone: true,
      },
    });

    if (parsed.data.timezone !== undefined) {
      for (const tag of insightsTagsForMember(userId)) {
        revalidateTag(tag, { expire: 0 });
      }
    }

    return NextResponse.json(
      { user: updated },
      { status: 200, headers: { 'Cache-Control': 'private' } },
    );
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'PROFILE_UPDATE_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not update profile.');
    }
    return jsonError(500, 'Could not update profile.');
  }
}

// FR-43: Delete every row for the signed-in member at once, requiring sign-in within the last 10 minutes.
export async function DELETE(request: Request) {
  try {
    const session = await getAuth().api.getSession({
      headers: request.headers,
    });
    if (!session?.user?.id || !session.session?.createdAt) {
      return jsonError(401, 'Sign in required');
    }

    if (!isRecentSignIn(session.session.createdAt)) {
      return jsonError(
        403,
        'Please sign in again within the last 10 minutes to delete your account.',
        'REAUTH_REQUIRED',
      );
    }

    const userId = session.user.id;

    await prisma.$transaction(async (tx) => {
      await tx.contentReport.deleteMany({ where: { reporterId: userId } });
      await tx.groupShare.deleteMany({ where: { userId } });
      await tx.groupMember.deleteMany({ where: { userId } });
      await tx.journalEntry.deleteMany({ where: { userId } });
      await tx.playEvent.deleteMany({ where: { userId } });
      await tx.song.deleteMany({
        where: { source: SongSource.MANUAL, createdByUserId: userId },
      });
      await tx.platformConnection.deleteMany({ where: { userId } });
      await tx.connectionIssue.deleteMany({ where: { userId } });
      await tx.usageSession.deleteMany({ where: { userId } });
      await tx.questionLog.deleteMany({ where: { userId } });
      await tx.usageCounter.deleteMany({ where: { userId } });
      await tx.loginAttempt.deleteMany({ where: { userId } });
      await tx.activationCode.deleteMany({ where: { userId } });
      await tx.session.deleteMany({ where: { userId } });
      await tx.device.deleteMany({ where: { userId } });
      await tx.account.deleteMany({ where: { userId } });
      await tx.user.delete({ where: { id: userId } });
    });

    invalidateMemberDerivedCaches(userId);

    const response = NextResponse.json(
      { deleted: true },
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
    );

    const useSecureCookies = getEnv().BETTER_AUTH_URL.startsWith('https://');
    for (const cookieName of [
      'better-auth.session_token',
      '__Secure-better-auth.session_token',
      DEVICE_COOKIE_NAME,
    ]) {
      response.cookies.set(cookieName, '', {
        httpOnly: true,
        secure: useSecureCookies || cookieName.startsWith('__Secure-'),
        sameSite: 'lax',
        path: '/',
        maxAge: 0,
      });
    }

    return response;
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'ACCOUNT_DELETE_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not delete your account right now.');
    }
    return jsonError(500, 'Could not delete your account right now.');
  }
}
