import type { PlayEvent, PlayOrigin } from '@prisma/client';
import { z } from 'zod';
import { MIN_PREVIEW_PLAY_MS } from './song-display';

export const MIN_PLAY_MS = MIN_PREVIEW_PLAY_MS;
export const MAX_PREVIEW_PLAY_MS = 60_000;
export const PLAYED_AT_MIN_UTC = new Date('2000-01-01T00:00:00.000Z');
export const PLAYED_AT_MAX_FUTURE_MS = 5 * 60 * 1000;

export const PLAY_ORIGINS = ['SEARCH', 'DISCOVER', 'JOURNAL', 'GROUP'] as const;

export const createPlaySchema = z.object({
  songId: z.string().trim().min(1).max(64),
  origin: z.enum(PLAY_ORIGINS),
  playedMs: z.number().int().min(MIN_PLAY_MS).max(MAX_PREVIEW_PLAY_MS),
  playedAt: z.iso.datetime({ offset: true }).optional(),
});

export type CreatePlayInput = z.infer<typeof createPlaySchema>;

export type PlayEventResponse = {
  id: string;
  songId: string;
  origin: PlayOrigin;
  playedAt: string;
  playedMs: number;
};

// Always store UTC timestamps and guard against bogus client clocks (FR-13, FR-41).
export function resolvePlayedAtUtc(
  rawPlayedAt: string | undefined,
  now: Date = new Date(),
): Date | null {
  if (!rawPlayedAt) return now;
  const parsed = new Date(rawPlayedAt);
  if (Number.isNaN(parsed.getTime())) return null;
  if (parsed < PLAYED_AT_MIN_UTC) return null;
  if (parsed.getTime() > now.getTime() + PLAYED_AT_MAX_FUTURE_MS) return null;
  return parsed;
}

export function toPlayEventResponse(play: PlayEvent): PlayEventResponse {
  return {
    id: play.id,
    songId: play.songId,
    origin: play.origin,
    playedAt: play.playedAt.toISOString(),
    playedMs: play.playedMs,
  };
}
