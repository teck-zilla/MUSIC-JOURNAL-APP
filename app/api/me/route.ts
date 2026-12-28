import { SystemEventKind } from '@prisma/client';
import { revalidateTag } from 'next/cache';
import { NextResponse } from 'next/server';
import { getAuth } from '@/lib/auth';
import { insightsTagsForMember } from '@/lib/cache-tags';
import { updateMeSchema } from '@/lib/connections';
import { prisma } from '@/lib/db';

export const runtime = 'nodejs';

function jsonError(status: number, error: string) {
  return NextResponse.json({ error }, { status });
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
