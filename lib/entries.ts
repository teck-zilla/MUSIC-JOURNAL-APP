import type { JournalEntry, Song } from '@prisma/client';
import { z } from 'zod';
import {
  MAX_CONTEXT_LENGTH,
  MAX_MOODS,
  MAX_NOTE_LENGTH,
  MAX_RATING,
  MIN_MOODS,
  MIN_RATING,
  MOOD_VALUES,
  isValidListenedAtDate,
  type JournalEntryDto,
} from './entry-constants';
import { PLAY_ORIGINS } from './plays';

export const MAX_SAVE_TIMING_MS = 60 * 60 * 1000;

export const createEntrySchema = z
  .object({
    clientId: z.uuid(),
    songId: z.string().trim().min(1).max(64),
    rating: z.number().int().min(MIN_RATING).max(MAX_RATING),
    moods: z
      .array(z.enum(MOOD_VALUES))
      .min(MIN_MOODS)
      .max(MAX_MOODS)
      .refine((values) => new Set(values).size === values.length, {
        message: 'Moods must be unique',
      }),
    context: z.string().trim().max(MAX_CONTEXT_LENGTH).nullish(),
    note: z.string().trim().max(MAX_NOTE_LENGTH).nullish(),
    origin: z.enum(PLAY_ORIGINS).default('SEARCH'),
    listenedAt: z.iso.datetime({ offset: true }),
    saveMs: z.number().int().min(0).max(MAX_SAVE_TIMING_MS).optional(),
  })
  .strict();

export const entryIdParamsSchema = z.object({
  id: z.string().trim().min(1).max(64),
});

export const updateEntrySchema = z
  .object({
    rating: z.number().int().min(MIN_RATING).max(MAX_RATING).optional(),
    moods: z
      .array(z.enum(MOOD_VALUES))
      .min(MIN_MOODS)
      .max(MAX_MOODS)
      .refine((values) => new Set(values).size === values.length, {
        message: 'Moods must be unique',
      })
      .optional(),
    context: z.string().trim().max(MAX_CONTEXT_LENGTH).nullish(),
    note: z.string().trim().max(MAX_NOTE_LENGTH).nullish(),
    listenedAt: z.iso.datetime({ offset: true }).optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.rating !== undefined ||
      data.moods !== undefined ||
      data.context !== undefined ||
      data.note !== undefined ||
      data.listenedAt !== undefined,
    { message: 'At least one field must be provided' },
  );

export const listEntriesQuerySchema = z.object({
  cursor: z.string().trim().min(1).max(256).optional(),
  mood: z.enum(MOOD_VALUES).optional(),
  minRating: z.coerce.number().int().min(MIN_RATING).max(MAX_RATING).optional(),
  context: z.string().trim().min(1).max(MAX_CONTEXT_LENGTH).optional(),
  q: z.string().trim().min(1).max(120).optional(),
});

const entryCursorPayloadSchema = z
  .object({
    listenedAt: z.iso.datetime({ offset: true }),
    id: z.string().trim().min(1).max(64),
  })
  .strict();

export type EntryCursor = {
  listenedAt: Date;
  id: string;
};

export type CreateEntryInput = z.infer<typeof createEntrySchema>;
export type UpdateEntryInput = z.infer<typeof updateEntrySchema>;
export type ListEntriesQuery = z.infer<typeof listEntriesQuerySchema>;

export function encodeEntryCursor(cursor: EntryCursor): string {
  return Buffer.from(
    JSON.stringify({
      listenedAt: cursor.listenedAt.toISOString(),
      id: cursor.id,
    }),
    'utf8',
  ).toString('base64url');
}

export function decodeEntryCursor(raw: string): EntryCursor | null {
  try {
    const json = Buffer.from(raw, 'base64url').toString('utf8');
    const parsedJson: unknown = JSON.parse(json);
    const result = entryCursorPayloadSchema.safeParse(parsedJson);
    if (!result.success) return null;
    const listenedAt = new Date(result.data.listenedAt);
    if (Number.isNaN(listenedAt.getTime())) return null;
    return { listenedAt, id: result.data.id };
  } catch {
    return null;
  }
}

export function parseListenedAtUtc(
  rawListenedAt: string,
  now: Date = new Date(),
): Date | null {
  const parsed = new Date(rawListenedAt);
  if (!isValidListenedAtDate(parsed, now)) return null;
  return parsed;
}

export function normalizeOptionalText(
  value: string | null | undefined,
): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

type EntryWithSong = JournalEntry & {
  share?: { id: string } | null;
  song: Pick<
    Song,
    'id' | 'title' | 'artist' | 'album' | 'artworkUrl' | 'trackViewUrl' | 'source'
  >;
};

export function toJournalEntryDto(entry: EntryWithSong): JournalEntryDto {
  return {
    id: entry.id,
    clientId: entry.clientId,
    songId: entry.songId,
    rating: entry.rating,
    moods: entry.moods,
    context: entry.context,
    note: entry.note,
    origin: entry.origin,
    listenedAt: entry.listenedAt.toISOString(),
    createdAt: entry.createdAt.toISOString(),
    updatedAt: entry.updatedAt.toISOString(),
    shared: Boolean(entry.share),
    song: {
      id: entry.song.id,
      title: entry.song.title,
      artist: entry.song.artist,
      album: entry.song.album,
      artworkUrl: entry.song.artworkUrl,
      trackViewUrl: entry.song.trackViewUrl,
      source: entry.song.source,
    },
  };
}
