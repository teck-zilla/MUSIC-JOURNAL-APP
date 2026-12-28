import { describe, expect, it } from 'vitest';

import {
  ACTIVATION_CODE_LENGTH,
  LOCKOUT_WINDOW_MS,
  MAX_ACTIVE_DEVICES,
  activateDeviceSchema,
  computeNextCodeLockout,
  constantTimeEqualStrings,
  deviceIdParamsSchema,
  generateActivationCode,
  hashActivationCode,
  hashPin,
  isIpBlockedCount,
  issueCodeSchema,
  normalizeActivationCode,
  verifyPin,
} from '../lib/devices';

describe('device linking crypto, validation, and lockout rules (FR-3 to FR-6)', () => {
  it('generates 8-character Crockford base32 codes without I, L, O, or U', () => {
    for (let i = 0; i < 30; i++) {
      const code = generateActivationCode();
      expect(code).toHaveLength(ACTIVATION_CODE_LENGTH);
      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
      expect(code).not.toMatch(/[ILOU]/);
    }
  });

  it('normalizes formatted codes and hashes them with HMAC-SHA-256 without storing plaintext', () => {
    const normalized = normalizeActivationCode('ab12-cd34');
    expect(normalized).toBe('AB12CD34');
    expect(normalizeActivationCode('AB12ILOU')).toBeNull();
    expect(normalizeActivationCode('SHORT')).toBeNull();

    const hash = hashActivationCode('AB12CD34', 'test-pepper');
    expect(hash).toHaveLength(64);
    expect(hash).not.toContain('AB12CD34');
    expect(constantTimeEqualStrings(hash, hash)).toBe(true);
    expect(constantTimeEqualStrings(hash, '0'.repeat(64))).toBe(false);
  });

  it('hashes and verifies 6-digit PINs with argon2id (@node-rs/argon2)', async () => {
    const hashed = await hashPin('482910');
    expect(hashed.startsWith('$argon2id$')).toBe(true);
    expect(hashed).not.toContain('482910');
    await expect(verifyPin(hashed, '482910')).resolves.toBe(true);
    await expect(verifyPin(hashed, '000000')).resolves.toBe(false);
  });

  it('validates issue, activate, and device param schemas strictly', () => {
    expect(issueCodeSchema.safeParse({ pin: '123456' }).success).toBe(true);
    expect(issueCodeSchema.safeParse({ pin: '12345' }).success).toBe(false);
    expect(issueCodeSchema.safeParse({ pin: 'abcdef' }).success).toBe(false);
    expect(
      issueCodeSchema.safeParse({ pin: '123456', userId: 'spoofed' }).success,
    ).toBe(false);

    expect(
      activateDeviceSchema.safeParse({
        code: 'AB12-CD34',
        pin: '123456',
        label: 'Family phone',
      }).success,
    ).toBe(true);
    expect(
      activateDeviceSchema.safeParse({ code: 'AB12CD34', pin: '1234' }).success,
    ).toBe(false);

    expect(deviceIdParamsSchema.safeParse({ id: 'dev_1' }).success).toBe(true);
    expect(deviceIdParamsSchema.safeParse({ id: '   ' }).success).toBe(false);
    expect(MAX_ACTIVE_DEVICES).toBe(5);
  });

  it('enforces 5 wrong PINs per code lockout and 20 IP failures in 15 minutes (FR-6)', () => {
    const now = new Date('2026-12-28T07:00:00.000Z');
    expect(computeNextCodeLockout(3, now)).toEqual({
      nextFailedPins: 4,
      lockedUntil: null,
    });

    const fifth = computeNextCodeLockout(4, now);
    expect(fifth.nextFailedPins).toBe(5);
    expect(fifth.lockedUntil?.getTime()).toBe(now.getTime() + LOCKOUT_WINDOW_MS);

    expect(isIpBlockedCount(19)).toBe(false);
    expect(isIpBlockedCount(20)).toBe(true);
  });
});
