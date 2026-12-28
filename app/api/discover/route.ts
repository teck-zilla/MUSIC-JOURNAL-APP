import { SystemEventKind } from '@prisma/client';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { getCachedDiscoverForMember } from '@/lib/discover-server';
import { MOOD_VALUES } from '@/lib/entry-constants';

export const runtime = 'nodejs';

const discoverQuerySchema = z.object({
  mood: z.enum(MOOD_VALUES).optional(),
});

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

    const rawMood = new URL(request.url).searchParams.get('mood');
    const parsed = discoverQuerySchema.safeParse({
      mood: rawMood && rawMood.trim() ? rawMood.trim().toUpperCase() : undefined,
    });
    if (!parsed.success) {
      return jsonError(400, 'Invalid mood filter');
    }

    const discover = await getCachedDiscoverForMember(
      session.user.id,
      parsed.data.mood ?? null,
    );

    return NextResponse.json(discover, {
      status: 200,
      headers: { 'Cache-Control': 'private' },
    });
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'DISCOVER_LOAD_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not load Discover right now.');
    }
    return jsonError(500, 'Could not load Discover right now.');
  }
}
