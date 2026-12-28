import { SystemEventKind } from '@prisma/client';
import { NextResponse } from 'next/server';
import { getAuth } from '@/lib/auth';
import {
  communityFeedQuerySchema,
  decodeCommunityCursor,
} from '@/lib/community';
import { listCommunityFeed } from '@/lib/community-server';
import { prisma } from '@/lib/db';

export const runtime = 'nodejs';

function jsonError(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

export async function GET(request: Request) {
  try {
    const session = await getAuth().api.getSession({
      headers: request.headers,
    });
    if (!session?.user?.id) {
      return jsonError(401, 'Sign in required');
    }

    const rawCursor = new URL(request.url).searchParams.get('cursor');
    const parsedQuery = communityFeedQuerySchema.safeParse({
      cursor: rawCursor && rawCursor.trim() ? rawCursor.trim() : undefined,
    });
    if (!parsedQuery.success) {
      return jsonError(400, 'Invalid cursor');
    }

    const cursor = parsedQuery.data.cursor
      ? decodeCommunityCursor(parsedQuery.data.cursor)
      : null;
    if (parsedQuery.data.cursor && !cursor) {
      return jsonError(400, 'Invalid cursor');
    }

    const feed = await listCommunityFeed(session.user.id, cursor);
    return NextResponse.json(feed, {
      status: 200,
      headers: { 'Cache-Control': 'private' },
    });
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'COMMUNITY_FEED_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not load community feed.');
    }
    return jsonError(500, 'Could not load community feed.');
  }
}
