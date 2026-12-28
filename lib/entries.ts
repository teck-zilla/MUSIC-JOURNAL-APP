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

export type CreateEntryInput = z.infer<typeof createEntrySchema>;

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
  song: Pick<Song, 'id' | 'title' | 'artist' | 'album' | 'artworkUrl' | 'source'>;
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
    song: {
      id: entry.song.id,
      title: entry.song.title,
      artist: entry.song.artist,
      album: entry.song.album,
      artworkUrl: entry.song.artworkUrl,
      source: entry.song.source,
    },
  };
}
