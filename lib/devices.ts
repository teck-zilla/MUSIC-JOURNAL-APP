import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import {
  hash as argon2Hash,
  verify as argon2Verify,
  type Algorithm,
} from '@node-rs/argon2';
import { z } from 'zod';

// Numeric value for Algorithm.Argon2id (ambient const enum cannot be read at runtime under isolatedModules).
const ARGON2ID_ALGORITHM: Algorithm = 2;

// Crockford base32 excludes I, L, O, U to avoid visual confusion on phones (FR-3, A11).
export const CROCKFORD_BASE32_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const ACTIVATION_CODE_LENGTH = 8;
export const MAX_ACTIVE_DEVICES = 5;
export const MAX_WRONG_PINS_PER_CODE = 5;
export const MAX_IP_FAILS_IN_WINDOW = 20;
export const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;

const CROCKFORD_CODE_REGEX = /^[0-9A-HJKMNP-TV-Z]{8}$/;
const PIN_REGEX = /^\d{6}$/;

export const issueCodeSchema = z
  .object({
    pin: z.string().regex(PIN_REGEX, 'PIN must be 6 digits'),
  })
  .strict();

export const activateDeviceSchema = z
  .object({
    code: z.string().trim().min(ACTIVATION_CODE_LENGTH).max(16),
    pin: z.string().regex(PIN_REGEX, 'PIN must be 6 digits'),
    label: z.string().trim().min(1).max(60).optional(),
  })
  .strict();

export const deviceIdParamsSchema = z.object({
  id: z.string().trim().min(1).max(64),
});

export function generateActivationCode(): string {
  let result = '';
  for (let i = 0; i < ACTIVATION_CODE_LENGTH; i++) {
    result += CROCKFORD_BASE32_ALPHABET[randomInt(CROCKFORD_BASE32_ALPHABET.length)];
  }
  return result;
}

export function normalizeActivationCode(raw: string): string | null {
  const cleaned = raw.replace(/[\s-]+/g, '').toUpperCase();
  return CROCKFORD_CODE_REGEX.test(cleaned) ? cleaned : null;
}

export function hashActivationCode(normalizedCode: string, pepper: string): string {
  return createHmac('sha256', pepper).update(normalizedCode).digest('hex');
}

export function constantTimeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export async function hashPin(pin: string): Promise<string> {
  return argon2Hash(pin, {
    algorithm: ARGON2ID_ALGORITHM,
  });
}

export async function verifyPin(pinHash: string, pin: string): Promise<boolean> {
  try {
    return await argon2Verify(pinHash, pin);
  } catch {
    return false;
  }
}

export function isIpBlockedCount(failedAttemptsInWindow: number): boolean {
  return failedAttemptsInWindow >= MAX_IP_FAILS_IN_WINDOW;
}

export function computeNextCodeLockout(
  currentFailedPins: number,
  now: Date = new Date(),
): { nextFailedPins: number; lockedUntil: Date | null } {
  const nextFailedPins = currentFailedPins + 1;
  const shouldLock =
    nextFailedPins >= MAX_WRONG_PINS_PER_CODE &&
    nextFailedPins % MAX_WRONG_PINS_PER_CODE === 0;
  return {
    nextFailedPins,
    lockedUntil: shouldLock ? new Date(now.getTime() + LOCKOUT_WINDOW_MS) : null,
  };
}
