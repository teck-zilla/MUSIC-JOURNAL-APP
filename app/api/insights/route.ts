import { SystemEventKind } from '@prisma/client';
import { NextResponse } from 'next/server';
import { getAuth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { insightsQuerySchema } from '@/lib/insights';
import { getCachedInsightsForMember } from '@/lib/insights-server';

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

    const rawRange = new URL(request.url).searchParams.get('range');
    const parsed = insightsQuerySchema.safeParse({
      range:
        rawRange && rawRange.trim() ? rawRange.trim().toLowerCase() : undefined,
    });
    if (!parsed.success) {
      return jsonError(400, 'Invalid range');
    }

    const insights = await getCachedInsightsForMember(
      session.user.id,
      parsed.data.range,
    );

    return NextResponse.json(insights, {
      status: 200,
      headers: { 'Cache-Control': 'private' },
    });
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'INSIGHTS_LOAD_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not load Insights right now.');
    }
    return jsonError(500, 'Could not load Insights right now.');
  }
}
