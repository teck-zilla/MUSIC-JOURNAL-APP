import { SystemEventKind } from '@prisma/client';
import { NextResponse } from 'next/server';
import { getAuth } from '@/lib/auth';
import { shareEntrySchema } from '@/lib/community';
import { ensureCommunityGroupAndMembership } from '@/lib/community-server';
import { prisma } from '@/lib/db';

export const runtime = 'nodejs';

function jsonError(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

// FR-35: Share an entry owned by the signed-in member with Music Story Community.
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

    const parsed = shareEntrySchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(400, 'Invalid entry id');
    }

    const entry = await prisma.journalEntry.findFirst({
      where: { id: parsed.data.entryId, userId },
      select: { id: true },
    });
    if (!entry) {
      return jsonError(404, 'Journal entry not found');
    }

    const { groupId } = await ensureCommunityGroupAndMembership(userId);

    const share = await prisma.groupShare.upsert({
      where: { entryId: entry.id },
      update: {},
      create: {
        groupId,
        entryId: entry.id,
        userId,
      },
      select: {
        id: true,
        entryId: true,
        sharedAt: true,
      },
    });

    return NextResponse.json(
      {
        share: {
          id: share.id,
          entryId: share.entryId,
          sharedAt: share.sharedAt.toISOString(),
        },
        shared: true,
      },
      { status: 200, headers: { 'Cache-Control': 'private' } },
    );
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'COMMUNITY_SHARE_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not share entry.');
    }
    return jsonError(500, 'Could not share entry.');
  }
}

// FR-35: Turning sharing off removes the entry from the group feed.
export async function DELETE(request: Request) {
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

    const parsed = shareEntrySchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(400, 'Invalid entry id');
    }

    const entry = await prisma.journalEntry.findFirst({
      where: { id: parsed.data.entryId, userId },
      select: { id: true },
    });
    if (!entry) {
      return jsonError(404, 'Journal entry not found');
    }

    await prisma.groupShare.deleteMany({
      where: { entryId: entry.id, userId },
    });

    return NextResponse.json(
      { entryId: entry.id, shared: false },
      { status: 200, headers: { 'Cache-Control': 'private' } },
    );
  } catch {
    try {
      await prisma.systemEvent.create({
        data: {
          kind: SystemEventKind.OTHER,
          message: 'COMMUNITY_UNSHARE_FAIL',
        },
      });
    } catch {
      return jsonError(500, 'Could not unshare entry.');
    }
    return jsonError(500, 'Could not unshare entry.');
  }
}
