import { describe, expect, it } from 'vitest';

import {
  COMMUNITY_GROUP_NAME,
  createReportSchema,
  decodeCommunityCursor,
  encodeCommunityCursor,
  MAX_REPORT_NOTE_LENGTH,
  shareEntrySchema,
  shouldHideShareForReportCount,
  toCommunityFeedItem,
} from '../lib/community';

describe('Community schemas and cursor helpers (FR-34 to FR-37)', () => {
  it('uses Music Story Community as the single group name (FR-34)', () => {
    expect(COMMUNITY_GROUP_NAME).toBe('Music Story Community');
  });

  it('validates share entry payloads strictly', () => {
    expect(shareEntrySchema.safeParse({ entryId: 'entry_123' }).success).toBe(
      true,
    );
    expect(shareEntrySchema.safeParse({ entryId: '' }).success).toBe(false);
    expect(
      shareEntrySchema.safeParse({ entryId: 'entry_123', extra: true }).success,
    ).toBe(false);
  });

  it('validates report reasons and 300-character note cap (FR-37)', () => {
    expect(
      createReportSchema.safeParse({
        shareId: 'share_1',
        reason: 'PRIVATE_INFO',
        note: 'Contains a phone number',
      }).success,
    ).toBe(true);

    expect(
      createReportSchema.safeParse({
        shareId: 'share_1',
        reason: 'SPAM',
      }).success,
    ).toBe(false);

    expect(
      createReportSchema.safeParse({
        shareId: 'share_1',
        reason: 'OTHER',
        note: 'a'.repeat(MAX_REPORT_NOTE_LENGTH + 1),
      }).success,
    ).toBe(false);
  });

  it('round-trips community feed cursor safely and rejects tampered cursors', () => {
    const sharedAt = new Date('2026-10-15T18:30:00.000Z');
    const encoded = encodeCommunityCursor({ sharedAt, id: 'share_abc' });
    const decoded = decodeCommunityCursor(encoded);
    expect(decoded).toEqual({ sharedAt, id: 'share_abc' });
    expect(decodeCommunityCursor('not-valid-base64')).toBeNull();
  });

  it('hides a share at 2 different member reports (FR-37)', () => {
    expect(shouldHideShareForReportCount(0)).toBe(false);
    expect(shouldHideShareForReportCount(1)).toBe(false);
    expect(shouldHideShareForReportCount(2)).toBe(true);
    expect(shouldHideShareForReportCount(5)).toBe(true);
  });

  it('exposes ONLY displayName, song, rating, moods, context, note, and report state on community feed items (FR-36, member-data.md)', () => {
    const item = toCommunityFeedItem({
      id: 'share_42',
      sharedAt: new Date('2026-10-15T19:00:00Z'),
      userId: 'author_secret_id',
      authorDisplayName: 'Kofi',
      song: {
        id: 'song_1',
        title: 'Essence',
        artist: 'Wizkid',
        album: 'Made in Lagos',
        artworkUrl: null,
        trackViewUrl: null,
        source: 'ITUNES',
      },
      rating: 5,
      moods: ['EUPHORIC', 'CHILL'],
      context: 'Road trip',
      note: 'Still hits every time.',
      viewerUserId: 'viewer_id',
      viewerAlreadyReported: false,
    });

    expect(Object.keys(item).sort()).toEqual([
      'alreadyReported',
      'canReport',
      'context',
      'displayName',
      'moods',
      'note',
      'rating',
      'shareId',
      'sharedAt',
      'song',
    ]);
    expect(JSON.stringify(item)).not.toContain('author_secret_id');
    expect(item.canReport).toBe(true);
  });
});
