import { SystemEventKind } from '@prisma/client';
import { NextResponse } from 'next/server';
import {
  buildMemberExportPayload,
  isRecentSignIn,
} from '@/lib/account-privacy';
import { getAuth } from '@/lib/auth';
import { prisma } from '@/lib/db';

export const runtime = 'nodejs';

function jsonError(status: number, error: string, code?: string) {
  return NextResponse.json(code ? { error, code } : { error }, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

// FR-43: Export member data as JSON after verifying sign-in within the last 10 minutes.
export async function GET(request: Request) {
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
        'Please sign in again within the last 10 minutes to export your data.',
        'REAUTH_REQUIRED',
      );
    }

    const userId = session.user.id;

    const [entries, plays, connections, devices, shares] = await Promise.all([
      prisma.journalEntry.findMany({
        where: { userId },
        orderBy: { listenedAt: 'desc' },
        select: {
          id: true,
          rating: true,
          moods: true,
          context: true,
          note: true,
          origin: true,
          listenedAt: true,
          createdAt: true,
          updatedAt: true,
          song: {
            select: {
              title: true,
              artist: true,
              album: true,
              source: true,
            },
          },
        },
      }),
      prisma.playEvent.findMany({
        where: { userId },
        orderBy: { playedAt: 'desc' },
        select: {
          id: true,
          origin: true,
          playedAt: true,
          playedMs: true,
          song: {
            select: {
              title: true,
              artist: true,
            },
          },
        },
      }),
      prisma.platformConnection.findMany({
        where: { userId },
        orderBy: { platform: 'asc' },
        select: {
          platform: true,
          status: true,
          handle: true,
          simulated: true,
          connectedAt: true,
          disconnectedAt: true,
        },
      }),
      prisma.device.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          label: true,
          createdAt: true,
          lastSeenAt: true,
          revokedAt: true,
        },
      }),
      prisma.groupShare.findMany({
        where: { userId },
        orderBy: { sharedAt: 'desc' },
        select: {
          id: true,
          entryId: true,
          sharedAt: true,
          hiddenAt: true,
          group: {
            select: { name: true },
          },
        },
      }),
    ]);

    const payload = buildMemberExportPayload({
      entries: entries.map((entry) => ({
        id: entry.id,
        songTitle: entry.song.title,
        songArtist: entry.song.artist,
        songAlbum: entry.song.album,
        songSource: entry.song.source,
        rating: entry.rating,
        moods: entry.moods,
        context: entry.context,
        note: entry.note,
        origin: entry.origin,
        listenedAt: entry.listenedAt.toISOString(),
        createdAt: entry.createdAt.toISOString(),
        updatedAt: entry.updatedAt.toISOString(),
      })),
      plays: plays.map((play) => ({
        id: play.id,
        songTitle: play.song.title,
        songArtist: play.song.artist,
        origin: play.origin,
        playedAt: play.playedAt.toISOString(),
        playedMs: play.playedMs,
      })),
      platformConnections: connections.map((conn) => ({
        platform: conn.platform,
        status: conn.status,
        handle: conn.handle,
        simulated: conn.simulated,
        connectedAt: conn.connectedAt ? conn.connectedAt.toISOString() : null,
        disconnectedAt: conn.disconnectedAt
          ? conn.disconnectedAt.toISOString()
          : null,
      })),
      devices: devices.map((device) => ({
        id: device.id,
        label: device.label,
        createdAt: device.createdAt.toISOString(),
        lastSeenAt: device.lastSeenAt.toISOString(),
        revokedAt: device.revokedAt ? device.revokedAt.toISOString() : null,
      })),
      groupShares: shares.map((share) => ({
        id: share.id,
        entryId: share.entryId,
        groupName: share.group.name,
        sharedAt: share.sharedAt.toISOString(),
        hiddenAt: share.hiddenAt ? share.hiddenAt.toISOString() : null,
      })),
    });

    return new NextResponse(JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': 'attachment; filename="music-story-export.json"',
        'Cache-Control': 'no-store',
      },
    });
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.OTHER, message: 'DATA_EXPORT_FAIL' },
      });
    } catch {
      return jsonError(500, 'Could not export your data right now.');
    }
    return jsonError(500, 'Could not export your data right now.');
  }
}
