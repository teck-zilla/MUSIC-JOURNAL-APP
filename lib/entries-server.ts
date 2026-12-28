import type { Prisma } from '@prisma/client';
import { revalidateTag } from 'next/cache';
import {
  discoverTagForMember,
  insightsTagsForMember,
} from '@/lib/cache-tags';
import { prisma } from '@/lib/db';
import {
  encodeEntryCursor,
  toJournalEntryDto,
  type EntryCursor,
  type ListEntriesQuery,
} from '@/lib/entries';
import {
  JOURNAL_PAGE_SIZE,
  type JournalEntryDto,
} from '@/lib/entry-constants';

export const ENTRY_SONG_SUMMARY_SELECT = {
  id: true,
  title: true,
  artist: true,
  album: true,
  artworkUrl: true,
  trackViewUrl: true,
  source: true,
} as const;

export function invalidateMemberDerivedCaches(userId: string) {
  const tags = [discoverTagForMember(userId), ...insightsTagsForMember(userId)];
  for (const tag of tags) {
    revalidateTag(tag, { expire: 0 });
  }
}

export type EntryPageResult = {
  entries: JournalEntryDto[];
  nextCursor: string | null;
};

export async function listMemberEntries(
  userId: string,
  filters: Omit<ListEntriesQuery, 'cursor'> = {},
  cursor: EntryCursor | null = null,
): Promise<EntryPageResult> {
  const andConditions: Prisma.JournalEntryWhereInput[] = [{ userId }];

  if (filters.mood) {
    andConditions.push({ moods: { has: filters.mood } });
  }
  if (filters.minRating !== undefined) {
    andConditions.push({ rating: { gte: filters.minRating } });
  }
  if (filters.context) {
    andConditions.push({
      context: { equals: filters.context, mode: 'insensitive' },
    });
  }
  if (filters.q) {
    andConditions.push({
      song: {
        OR: [
          { title: { contains: filters.q, mode: 'insensitive' } },
          { artist: { contains: filters.q, mode: 'insensitive' } },
        ],
      },
    });
  }
  if (cursor) {
    // Matches @@index([userId, listenedAt(sort: Desc), id]) with orderBy [{ listenedAt: 'desc' }, { id: 'asc' }] (FR-21).
    andConditions.push({
      OR: [
        { listenedAt: { lt: cursor.listenedAt } },
        { listenedAt: cursor.listenedAt, id: { gt: cursor.id } },
      ],
    });
  }

  const rows = await prisma.journalEntry.findMany({
    where: { AND: andConditions },
    orderBy: [{ listenedAt: 'desc' }, { id: 'asc' }],
    take: JOURNAL_PAGE_SIZE + 1,
    include: {
      song: { select: ENTRY_SONG_SUMMARY_SELECT },
      share: { select: { id: true } },
    },
  });

  const hasMore = rows.length > JOURNAL_PAGE_SIZE;
  const pageRows = hasMore ? rows.slice(0, JOURNAL_PAGE_SIZE) : rows;
  const lastRow = pageRows.at(-1);

  return {
    entries: pageRows.map(toJournalEntryDto),
    nextCursor:
      hasMore && lastRow
        ? encodeEntryCursor({ listenedAt: lastRow.listenedAt, id: lastRow.id })
        : null,
  };
}
