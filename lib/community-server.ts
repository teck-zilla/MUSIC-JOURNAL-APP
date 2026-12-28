import type { Prisma } from '@prisma/client';
import {
  COMMUNITY_GROUP_NAME,
  COMMUNITY_PAGE_SIZE,
  encodeCommunityCursor,
  toCommunityFeedItem,
  type CommunityCursor,
  type CommunityFeedPage,
} from './community';
import { prisma } from './db';
import { ENTRY_SONG_SUMMARY_SELECT } from './entries-server';

// FR-34: Ensure the single Music Story Community group exists and the member belongs to it.
export async function ensureCommunityGroupAndMembership(
  userId: string,
): Promise<{ groupId: string }> {
  const group = await prisma.group.upsert({
    where: { name: COMMUNITY_GROUP_NAME },
    update: {},
    create: { name: COMMUNITY_GROUP_NAME },
    select: { id: true },
  });

  await prisma.groupMember.upsert({
    where: { groupId_userId: { groupId: group.id, userId } },
    update: {},
    create: { groupId: group.id, userId },
  });

  return { groupId: group.id };
}

export async function listCommunityFeed(
  viewerUserId: string,
  cursor: CommunityCursor | null = null,
): Promise<CommunityFeedPage> {
  const { groupId } = await ensureCommunityGroupAndMembership(viewerUserId);

  const andConditions: Prisma.GroupShareWhereInput[] = [
    { groupId },
    { hiddenAt: null },
  ];

  if (cursor) {
    andConditions.push({
      OR: [
        { sharedAt: { lt: cursor.sharedAt } },
        { sharedAt: cursor.sharedAt, id: { gt: cursor.id } },
      ],
    });
  }

  // FR-36: Newest first, 20 per page, hidden shares excluded, only displayName + entry + song selected.
  const rows = await prisma.groupShare.findMany({
    where: { AND: andConditions },
    orderBy: [{ sharedAt: 'desc' }, { id: 'asc' }],
    take: COMMUNITY_PAGE_SIZE + 1,
    select: {
      id: true,
      sharedAt: true,
      userId: true,
      user: {
        select: {
          displayName: true,
        },
      },
      entry: {
        select: {
          rating: true,
          moods: true,
          context: true,
          note: true,
          song: {
            select: ENTRY_SONG_SUMMARY_SELECT,
          },
        },
      },
      reports: {
        where: { reporterId: viewerUserId },
        select: { id: true },
        take: 1,
      },
    },
  });

  const hasMore = rows.length > COMMUNITY_PAGE_SIZE;
  const pageRows = hasMore ? rows.slice(0, COMMUNITY_PAGE_SIZE) : rows;
  const lastRow = pageRows.at(-1);

  return {
    groupName: COMMUNITY_GROUP_NAME,
    items: pageRows.map((row) =>
      toCommunityFeedItem({
        id: row.id,
        sharedAt: row.sharedAt,
        userId: row.userId,
        authorDisplayName: row.user.displayName,
        song: row.entry.song,
        rating: row.entry.rating,
        moods: row.entry.moods,
        context: row.entry.context,
        note: row.entry.note,
        viewerUserId,
        viewerAlreadyReported: row.reports.length > 0,
      }),
    ),
    nextCursor:
      hasMore && lastRow
        ? encodeCommunityCursor({ sharedAt: lastRow.sharedAt, id: lastRow.id })
        : null,
  };
}
