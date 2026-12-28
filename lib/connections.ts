import type { PlatformConnection } from '@prisma/client';
import { z } from 'zod';
import {
  MAX_DISPLAY_NAME_LENGTH,
  MAX_HANDLE_LENGTH,
  MVP_PLATFORM_VALUES,
  type MvpPlatform,
  type PlatformConnectionDto,
} from './platform-constants';

export const CONNECTION_OUTCOMES = [
  'ALLOW',
  'CANCELLED',
  'TIMEOUT',
  'NETWORK',
] as const;

export type ConnectionOutcome = (typeof CONNECTION_OUTCOMES)[number];

export const startConnectionSchema = z
  .object({
    platform: z.enum(MVP_PLATFORM_VALUES),
  })
  .strict();

export const completeConnectionSchema = z
  .object({
    outcome: z.enum(CONNECTION_OUTCOMES),
    handle: z.string().trim().max(MAX_HANDLE_LENGTH).nullish(),
  })
  .strict();

export function isValidIanaTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const updateMeSchema = z
  .object({
    displayName: z
      .string()
      .trim()
      .min(1)
      .max(MAX_DISPLAY_NAME_LENGTH)
      .optional(),
    timezone: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .refine(isValidIanaTimeZone, { message: 'Invalid time zone' })
      .optional(),
  })
  .strict()
  .refine(
    (data) => data.displayName !== undefined || data.timezone !== undefined,
    { message: 'At least one field must be provided' },
  );

// Accepts enum or lowercase slug for the four visible v1 platforms; rejects reserved AUDIOMACK/BANDCAMP (PRD 5.2).
export function parseMvpPlatformParam(raw: string): MvpPlatform | null {
  const normalized = raw.trim().replace(/-/g, '_').toUpperCase();
  const parsed = z.enum(MVP_PLATFORM_VALUES).safeParse(normalized);
  return parsed.success ? parsed.data : null;
}

export function normalizeHandle(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, MAX_HANDLE_LENGTH) : null;
}

export function isMvpPlatform(value: string): value is MvpPlatform {
  return (MVP_PLATFORM_VALUES as readonly string[]).includes(value);
}

export function toConnectionDto(
  row: PlatformConnection,
): PlatformConnectionDto {
  if (!isMvpPlatform(row.platform)) {
    throw new Error('Unsupported platform for v1 UI');
  }
  return {
    platform: row.platform,
    status: row.status,
    handle: row.handle,
    simulated: row.simulated,
    connectedAt: row.connectedAt ? row.connectedAt.toISOString() : null,
    disconnectedAt: row.disconnectedAt
      ? row.disconnectedAt.toISOString()
      : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}
