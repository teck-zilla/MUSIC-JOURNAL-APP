import {
  CounterKind,
  Prisma,
  ReportReason,
  SystemEventKind,
} from '@prisma/client';
import { NextResponse } from 'next/server';
import { getAuth } from '@/lib/auth';
import {
  createReportSchema,
  DAILY_REPORT_LIMIT,
  normalizeReportNote,
  shouldHideShareForReportCount,
} from '@/lib/community';
import { prisma } from '@/lib/db';
import { startOfUtcDay } from '@/lib/song-search';

export const runtime = 'nodejs';

function jsonError(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

// FR-37 & PRD 6.10: Record a ContentReport (10/day cap) and hide share immediately at 2 unique reporters.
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

    const parsed = createReportSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(400, 'Invalid report');
    }

    const { shareId, reason } = parsed.data;
    const note = normalizeReportNote(parsed.data.note);
    const prismaReason: ReportReason = ReportReason[reason];

    const outcome = await prisma.$transaction(async (tx) => {
      // Lock per-member and per-share to serialize daily cap and 2-reporter auto-hide (FR-37, PRD 6.10).
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`member-report:${userId}`}, ${0}::bigint));`,
      );
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`share-report:${shareId}`}, ${0}::bigint));`,
      );

      const share = await tx.groupShare.findUnique({
        where: { id: shareId },
        select: { id: true, userId: true, hiddenAt: true },
      });
      if (!share || share.hiddenAt !== null) {
        return { kind: 'not_found' as const };
      }

      if (share.userId === userId) {
        return { kind: 'own_share' as const };
      }

      const existing = await tx.contentReport.findUnique({
        where: { shareId_reporterId: { shareId, reporterId: userId } },
        select: { id: true },
      });
      if (existing) {
        return { kind: 'duplicate' as const };
      }

      const day = startOfUtcDay(new Date());
      const counter = await tx.usageCounter.findUnique({
        where: { userId_day_kind: { userId, day, kind: CounterKind.REPORT } },
        select: { count: true },
      });
      if (counter && counter.count >= DAILY_REPORT_LIMIT) {
        return { kind: 'daily_limit' as const };
      }

      await tx.contentReport.create({
        data: {
          shareId,
          reporterId: userId,
          reason: prismaReason,
          note,
        },
      });

      await tx.usageCounter.upsert({
        where: { userId_day_kind: { userId, day, kind: CounterKind.REPORT } },
        update: { count: { increment: 1 } },
        create: { userId, day, kind: CounterKind.REPORT, count: 1 },
      });

      // @@unique([shareId, reporterId]) guarantees each row is from a distinct member.
      const distinctReporterCount = await tx.contentReport.count({
        where: { shareId },
      });

      const hidden = shouldHideShareForReportCount(distinctReporterCount);
      if (hidden) {
        await tx.groupShare.update({
          where: { id: shareId },
          data: { hiddenAt: new Date() },
        });
      }

      return { kind: 'created' as const, hidden };
    });

    if (outcome.kind === 'not_found') {
      return jsonError(404, 'Shared entry not found');
    }
    if (outcome.kind === 'own_share') {
      return jsonError(400, 'You cannot report your own shared entry.');
    }
    if (outcome.kind === 'duplicate') {
      return jsonError(409, 'You have already reported this post.');
    }
    if (outcome.kind === 'daily_limit') {
      return jsonError(
        429,
        'Daily report limit reached (10 reports per day).',
      );
    }

    return NextResponse.json(
      { reported: true, hidden: outcome.hidden },
      { status: 201, headers: { 'Cache-Control': 'private' } },
    );
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'COMMUNITY_REPORT_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not submit report.');
    }
    return jsonError(500, 'Could not submit report.');
  }
}
