import { z } from 'zod';
import type {
  JournalEntrySongSummary,
  MoodValue,
} from './entry-constants';

export const COMMUNITY_GROUP_NAME = 'Music Story Community';
export const COMMUNITY_PAGE_SIZE = 20;
export const REPORT_HIDE_THRESHOLD = 2;
export const DAILY_REPORT_LIMIT = 10;
export const MAX_REPORT_NOTE_LENGTH = 300;
export const SHARE_PRIVACY_LINE = 'Anyone in the group can read this note.';

export const REPORT_REASON_OPTIONS = [
  { value: 'ILLEGAL', label: 'Illegal' },
  { value: 'ABUSE', label: 'Abuse' },
  { value: 'PRIVATE_INFO', label: 'Private information' },
  { value: 'OTHER', label: 'Other' },
] as const;

export type ReportReasonValue = (typeof REPORT_REASON_OPTIONS)[number]['value'];

export const REPORT_REASON_VALUES: readonly [
  ReportReasonValue,
  ...ReportReasonValue[],
] = ['ILLEGAL', 'ABUSE', 'PRIVATE_INFO', 'OTHER'];

export const communityFeedQuerySchema = z.object({
  cursor: z.string().trim().min(1).max(256).optional(),
});

export const shareEntrySchema = z
  .object({
    entryId: z.string().trim().min(1).max(64),
  })
  .strict();

export const createReportSchema = z
  .object({
    shareId: z.string().trim().min(1).max(64),
    reason: z.enum(REPORT_REASON_VALUES),
    note: z.string().trim().max(MAX_REPORT_NOTE_LENGTH).nullish(),
  })
  .strict();

const communityCursorPayloadSchema = z
  .object({
    sharedAt: z.iso.datetime({ offset: true }),
    id: z.string().trim().min(1).max(64),
  })
  .strict();

export type CommunityCursor = {
  sharedAt: Date;
  id: string;
};

// FR-36 & member-data.md: ONLY display name, song, rating, moods, context, note, and viewer report state.
export type CommunityFeedItem = {
  shareId: string;
  sharedAt: string;
  displayName: string;
  song: JournalEntrySongSummary;
  rating: number;
  moods: MoodValue[];
  context: string | null;
  note: string | null;
  alreadyReported: boolean;
  canReport: boolean;
};

export type CommunityFeedPage = {
  groupName: string;
  items: CommunityFeedItem[];
  nextCursor: string | null;
};

export function encodeCommunityCursor(cursor: CommunityCursor): string {
  return Buffer.from(
    JSON.stringify({
      sharedAt: cursor.sharedAt.toISOString(),
      id: cursor.id,
    }),
    'utf8',
  ).toString('base64url');
}

export function decodeCommunityCursor(raw: string): CommunityCursor | null {
  try {
    const json = Buffer.from(raw, 'base64url').toString('utf8');
    const parsedJson: unknown = JSON.parse(json);
    const result = communityCursorPayloadSchema.safeParse(parsedJson);
    if (!result.success) return null;
    const sharedAt = new Date(result.data.sharedAt);
    if (Number.isNaN(sharedAt.getTime())) return null;
    return { sharedAt, id: result.data.id };
  } catch {
    return null;
  }
}

export function shouldHideShareForReportCount(
  distinctReporterCount: number,
): boolean {
  return distinctReporterCount >= REPORT_HIDE_THRESHOLD;
}

export function normalizeReportNote(
  note: string | null | undefined,
): string | null {
  if (!note) return null;
  const trimmed = note.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function toCommunityFeedItem(row: {
  id: string;
  sharedAt: Date;
  userId: string;
  authorDisplayName: string;
  song: JournalEntrySongSummary;
  rating: number;
  moods: MoodValue[];
  context: string | null;
  note: string | null;
  viewerUserId: string;
  viewerAlreadyReported: boolean;
}): CommunityFeedItem {
  const displayName = row.authorDisplayName.trim() || 'Member';
  return {
    shareId: row.id,
    sharedAt: row.sharedAt.toISOString(),
    displayName,
    song: {
      id: row.song.id,
      title: row.song.title,
      artist: row.song.artist,
      album: row.song.album,
      artworkUrl: row.song.artworkUrl,
      trackViewUrl: row.song.trackViewUrl,
      source: row.song.source,
    },
    rating: row.rating,
    moods: [...row.moods],
    context: row.context,
    note: row.note,
    alreadyReported: row.viewerAlreadyReported,
    canReport: row.userId !== row.viewerUserId && !row.viewerAlreadyReported,
  };
}
