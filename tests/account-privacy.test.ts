import { describe, expect, it } from 'vitest';

import {
  AI_PRIVACY_STATEMENT,
  buildMemberExportPayload,
  HEARTBEAT_MAX_ACTIVE_SECONDS,
  heartbeatSchema,
  isRecentSignIn,
  isValidIanaTimezone,
  NOTES_PRIVACY_STATEMENT,
  resolveInitialTimezoneFromCookie,
  shouldStartNewUsageSession,
  SYSTEM_DATA_DISCLOSURES,
  verifyCronAuthorization,
} from '../lib/account-privacy';

describe('Heartbeat and session rules (FR-42)', () => {
  it('validates heartbeat payload strictly within bounds', () => {
    expect(
      heartbeatSchema.safeParse({ activeSeconds: 60 }).success,
    ).toBe(true);
    expect(
      heartbeatSchema.safeParse({ activeSeconds: 12, closing: true }).success,
    ).toBe(true);
    expect(
      heartbeatSchema.safeParse({ activeSeconds: -1 }).success,
    ).toBe(false);
    expect(
      heartbeatSchema.safeParse({
        activeSeconds: HEARTBEAT_MAX_ACTIVE_SECONDS + 1,
      }).success,
    ).toBe(false);
    expect(
      heartbeatSchema.safeParse({ activeSeconds: 60, extra: true }).success,
    ).toBe(false);
  });

  it('starts a new UsageSession only when gap exceeds 5 minutes', () => {
    const last = new Date('2026-10-15T12:00:00Z');
    expect(
      shouldStartNewUsageSession(last, new Date('2026-10-15T12:05:00Z')),
    ).toBe(false);
    expect(
      shouldStartNewUsageSession(last, new Date('2026-10-15T12:05:01Z')),
    ).toBe(true);
  });
});

describe('Recent sign-in, export payload, and timezone helpers (FR-38, FR-43, AI-9)', () => {
  it('enforces the 10-minute recent sign-in window', () => {
    const now = new Date('2026-10-15T12:10:00Z');
    expect(isRecentSignIn(new Date('2026-10-15T12:00:00Z'), now)).toBe(true);
    expect(isRecentSignIn(new Date('2026-10-15T11:59:59Z'), now)).toBe(false);
  });

  it('builds member export with exact PRD keys and no active seconds or hashes', () => {
    const payload = buildMemberExportPayload({
      entries: [],
      plays: [],
      platformConnections: [],
      devices: [
        {
          id: 'dev_1',
          label: 'Phone',
          createdAt: '2026-10-15T10:00:00.000Z',
          lastSeenAt: '2026-10-15T11:00:00.000Z',
          revokedAt: null,
        },
      ],
      groupShares: [],
      now: new Date('2026-10-15T12:00:00.000Z'),
    });

    expect(Object.keys(payload).sort()).toEqual([
      'devices',
      'entries',
      'exportedAt',
      'groupShares',
      'platformConnections',
      'plays',
    ]);
    expect(JSON.stringify(payload)).not.toContain('activeSeconds');
    expect(JSON.stringify(payload)).not.toContain('Hash');
  });

  it('validates IANA timezones and safely decodes sign-in cookie', () => {
    expect(isValidIanaTimezone('Africa/Lagos')).toBe(true);
    expect(isValidIanaTimezone('Not/A_Zone')).toBe(false);
    expect(resolveInitialTimezoneFromCookie('Europe%2FLondon')).toBe(
      'Europe/London',
    );
    expect(resolveInitialTimezoneFromCookie('Invalid/Zone')).toBe('UTC');
  });

  it('lists all 7 PRD section 4 system data items plus note and AI-9 privacy statements', () => {
    expect(SYSTEM_DATA_DISCLOSURES).toHaveLength(7);
    expect(NOTES_PRIVACY_STATEMENT).toContain('never leave the database');
    expect(AI_PRIVACY_STATEMENT).toContain('public song facts');
    expect(AI_PRIVACY_STATEMENT).toContain('never sent');
  });
});

describe('Cron authorization (PRD 7.4, security-and-secrets.md)', () => {
  it('accepts exact Bearer secret and rejects mismatches or missing prefix', () => {
    const secret = 'cron-secret-test-value-0001';
    expect(verifyCronAuthorization(`Bearer ${secret}`, secret)).toBe(true);
    expect(verifyCronAuthorization(`Bearer ${secret}x`, secret)).toBe(false);
    expect(verifyCronAuthorization(secret, secret)).toBe(false);
    expect(verifyCronAuthorization(null, secret)).toBe(false);
  });
});
