import { describe, expect, it } from 'vitest';

import {
  completeConnectionSchema,
  isValidIanaTimeZone,
  normalizeHandle,
  parseMvpPlatformParam,
  startConnectionSchema,
  updateMeSchema,
} from '../lib/connections';
import {
  CONNECTION_TIMEOUT_MS,
  DEMO_CONNECTION_NOTICE,
  MAX_HANDLE_LENGTH,
  MVP_PLATFORM_OPTIONS,
} from '../lib/platform-constants';

describe('demo platform connections (FR-7 to FR-10, PRD 5.2)', () => {
  it('exposes exactly the four v1 platforms and hides Audiomack and Bandcamp', () => {
    expect(MVP_PLATFORM_OPTIONS.map((p) => p.id)).toEqual([
      'SPOTIFY',
      'APPLE_MUSIC',
      'YT_MUSIC',
      'TIDAL',
    ]);
    expect(DEMO_CONNECTION_NOTICE).toBe(
      'Demo connection. Nothing is shared with the platform.',
    );
    expect(CONNECTION_TIMEOUT_MS).toBe(60_000);

    expect(parseMvpPlatformParam('spotify')).toBe('SPOTIFY');
    expect(parseMvpPlatformParam('apple-music')).toBe('APPLE_MUSIC');
    expect(parseMvpPlatformParam('YT_MUSIC')).toBe('YT_MUSIC');
    expect(parseMvpPlatformParam('tidal')).toBe('TIDAL');
    expect(parseMvpPlatformParam('audiomack')).toBeNull();
    expect(parseMvpPlatformParam('bandcamp')).toBeNull();
    expect(parseMvpPlatformParam('soundcloud')).toBeNull();
  });

  it('validates start and complete connection payloads strictly', () => {
    expect(startConnectionSchema.safeParse({ platform: 'SPOTIFY' }).success).toBe(true);
    expect(startConnectionSchema.safeParse({ platform: 'AUDIOMACK' }).success).toBe(false);
    expect(startConnectionSchema.safeParse({ platform: 'BANDCAMP' }).success).toBe(false);

    expect(
      completeConnectionSchema.safeParse({
        outcome: 'ALLOW',
        handle: '@tunde',
      }).success,
    ).toBe(true);
    expect(
      completeConnectionSchema.safeParse({ outcome: 'CANCELLED' }).success,
    ).toBe(true);
    expect(
      completeConnectionSchema.safeParse({ outcome: 'TIMEOUT' }).success,
    ).toBe(true);
    expect(
      completeConnectionSchema.safeParse({ outcome: 'NETWORK' }).success,
    ).toBe(true);
    expect(
      completeConnectionSchema.safeParse({
        outcome: 'ALLOW',
        handle: 'a'.repeat(MAX_HANDLE_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(normalizeHandle('   ')).toBeNull();
    expect(normalizeHandle(' @tunde ')).toBe('@tunde');
  });

  it('validates PATCH /api/me displayName and IANA timezone', () => {
    expect(updateMeSchema.safeParse({}).success).toBe(false);
    expect(
      updateMeSchema.safeParse({ displayName: 'Tunde Bello' }).success,
    ).toBe(true);
    expect(updateMeSchema.safeParse({ displayName: '   ' }).success).toBe(false);
    expect(
      updateMeSchema.safeParse({ timezone: 'Africa/Lagos' }).success,
    ).toBe(true);
    expect(
      updateMeSchema.safeParse({ timezone: 'Not/A_Real_Zone' }).success,
    ).toBe(false);
    expect(isValidIanaTimeZone('UTC')).toBe(true);
  });
});
