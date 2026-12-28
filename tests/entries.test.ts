import { describe, expect, it } from 'vitest';

import {
  discoverTagForMember,
  insightsTagsForMember,
} from '../lib/cache-tags';
import {
  createEntrySchema,
  decodeEntryCursor,
  encodeEntryCursor,
  entryIdParamsSchema,
  listEntriesQuerySchema,
  normalizeOptionalText,
  parseListenedAtUtc,
  updateEntrySchema,
} from '../lib/entries';
import {
  CONTEXT_CHIPS,
  DAILY_ENTRY_LIMIT,
  JOURNAL_PAGE_SIZE,
  MAX_CONTEXT_LENGTH,
  MAX_NOTE_LENGTH,
  MOOD_OPTIONS,
  formatUtcForTimezone,
} from '../lib/entry-constants';

const validPayload = {
  clientId: '550e8400-e29b-41d4-a716-446655440000',
  songId: 'ck_song_123',
  rating: 5,
  moods: ['ENERGETIC', 'EUPHORIC'],
  context: 'Late night coding',
  note: 'Great chorus and warm synth bass.',
  origin: 'SEARCH',
  listenedAt: '2026-12-28T06:00:00.000Z',
  saveMs: 12400,
};

describe('journal entry validation (FR-15 to FR-19)', () => {
  it('defines the exact 7 moods, 6 context chips, and 30/day limit', () => {
    expect(MOOD_OPTIONS).toHaveLength(7);
    expect(CONTEXT_CHIPS).toEqual([
      'Rainy night',
      'Workout',
      'Late night coding',
      'Commute',
      'Road trip',
      'Studying',
    ]);
    expect(DAILY_ENTRY_LIMIT).toBe(30);
  });

  it('accepts a valid journal entry payload', () => {
    const parsed = createEntrySchema.parse(validPayload);
    expect(parsed.rating).toBe(5);
    expect(parsed.moods).toEqual(['ENERGETIC', 'EUPHORIC']);
    expect(parsed.clientId).toBe(validPayload.clientId);
  });

  it('enforces whole star rating 1 to 5 (FR-16)', () => {
    expect(createEntrySchema.safeParse({ ...validPayload, rating: 0 }).success).toBe(false);
    expect(createEntrySchema.safeParse({ ...validPayload, rating: 6 }).success).toBe(false);
    expect(createEntrySchema.safeParse({ ...validPayload, rating: 3.5 }).success).toBe(false);
  });

  it('enforces 1 to 3 unique moods from the fixed list (FR-17)', () => {
    expect(createEntrySchema.safeParse({ ...validPayload, moods: [] }).success).toBe(false);
    expect(
      createEntrySchema.safeParse({
        ...validPayload,
        moods: ['ENERGETIC', 'CHILL', 'FOCUSED', 'HYPE'],
      }).success,
    ).toBe(false);
    expect(
      createEntrySchema.safeParse({
        ...validPayload,
        moods: ['CHILL', 'CHILL'],
      }).success,
    ).toBe(false);
    expect(
      createEntrySchema.safeParse({
        ...validPayload,
        moods: ['HAPPY'],
      }).success,
    ).toBe(false);
  });

  it('enforces context <= 40 chars, note <= 2000 chars, UUID clientId, and strict fields (FR-18, FR-19)', () => {
    expect(
      createEntrySchema.safeParse({
        ...validPayload,
        context: 'a'.repeat(MAX_CONTEXT_LENGTH + 1),
      }).success,
    ).toBe(false);

    expect(
      createEntrySchema.safeParse({
        ...validPayload,
        note: 'a'.repeat(MAX_NOTE_LENGTH + 1),
      }).success,
    ).toBe(false);

    expect(
      createEntrySchema.safeParse({
        ...validPayload,
        clientId: 'not-a-uuid',
      }).success,
    ).toBe(false);

    expect(
      createEntrySchema.safeParse({
        ...validPayload,
        userId: 'spoofed-member',
      }).success,
    ).toBe(false);

    expect(normalizeOptionalText('   ')).toBeNull();
    expect(normalizeOptionalText('  Workout  ')).toBe('Workout');
  });

  it('bounds listenedAt between 1 January 2000 and now + 5 minutes (FR-15)', () => {
    const now = new Date('2026-12-28T06:30:00.000Z');
    expect(
      parseListenedAtUtc('2000-01-01T00:00:00.000Z', now)?.toISOString(),
    ).toBe('2000-01-01T00:00:00.000Z');
    expect(parseListenedAtUtc('1999-12-31T23:59:59.000Z', now)).toBeNull();
    expect(
      parseListenedAtUtc('2026-12-28T06:35:00.000Z', now)?.toISOString(),
    ).toBe('2026-12-28T06:35:00.000Z');
    expect(parseListenedAtUtc('2026-12-28T06:35:01.000Z', now)).toBeNull();
  });

  it('keys member cache invalidation tags by member id (FR-30)', () => {
    expect(discoverTagForMember('member-1')).not.toBe(
      discoverTagForMember('member-2'),
    );
    const m1 = new Set(insightsTagsForMember('member-1'));
    for (const tag of insightsTagsForMember('member-2')) {
      expect(m1.has(tag)).toBe(false);
    }
  });

  it('encodes and decodes (listenedAt, id) pagination cursors and enforces 20 per page (FR-21)', () => {
    expect(JOURNAL_PAGE_SIZE).toBe(20);
    const listenedAt = new Date('2026-12-28T06:00:00.000Z');
    const token = encodeEntryCursor({ listenedAt, id: 'entry_42' });
    const decoded = decodeEntryCursor(token);
    expect(decoded?.id).toBe('entry_42');
    expect(decoded?.listenedAt.toISOString()).toBe('2026-12-28T06:00:00.000Z');
    expect(decodeEntryCursor('not-valid-base64-json')).toBeNull();
  });

  it('validates entry list filter query params and PATCH update payloads (FR-20, FR-22)', () => {
    expect(entryIdParamsSchema.safeParse({ id: 'entry_1' }).success).toBe(true);
    expect(entryIdParamsSchema.safeParse({ id: '   ' }).success).toBe(false);

    expect(
      listEntriesQuerySchema.parse({
        mood: 'FOCUSED',
        minRating: '4',
        context: 'Late night coding',
        q: 'Burna',
      }),
    ).toEqual({
      mood: 'FOCUSED',
      minRating: 4,
      context: 'Late night coding',
      q: 'Burna',
    });

    expect(
      listEntriesQuerySchema.safeParse({ minRating: '6' }).success,
    ).toBe(false);
    expect(
      listEntriesQuerySchema.safeParse({ mood: 'INVALID' }).success,
    ).toBe(false);

    expect(updateEntrySchema.safeParse({}).success).toBe(false);
    expect(
      updateEntrySchema.safeParse({ rating: 4, note: 'Updated note' }).success,
    ).toBe(true);
    expect(
      updateEntrySchema.safeParse({ rating: 4, userId: 'other' }).success,
    ).toBe(false);
  });

  it('formats UTC timestamps in the member timezone with UTC fallback (FR-41)', () => {
    const formatted = formatUtcForTimezone(
      '2026-12-28T12:00:00.000Z',
      'Africa/Lagos',
    );
    expect(formatted).toContain('13:00');
    const fallback = formatUtcForTimezone(
      '2026-12-28T12:00:00.000Z',
      'Invalid/Zone',
    );
    expect(fallback).toContain('12:00');
  });
});
