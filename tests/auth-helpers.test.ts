import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';

import {
  buildTrustedOrigins,
  hashIpAddress,
  mapSignInError,
  normalizeDisplayName,
  readCookie,
} from '../lib/auth-helpers';
import { middleware } from '../middleware';

describe('auth helpers (FR-1, FR-2, PRD 7.3)', () => {
  it('maps known OAuth callback errors and never echoes raw input', () => {
    expect(mapSignInError('access_denied')).toMatch(/cancelled/i);
    expect(mapSignInError('state_mismatch')).toMatch(/expired/i);
    const unknown = mapSignInError('raw-internal-secret-token');
    expect(unknown).toBe('Sign in could not finish. Please try again.');
    expect(unknown).not.toContain('raw-internal-secret-token');
    expect(mapSignInError(undefined)).toBeNull();
  });

  it('normalizes display names to 40 chars with Member fallback', () => {
    expect(normalizeDisplayName('  Tunde Bello  ')).toBe('Tunde Bello');
    expect(normalizeDisplayName('   ')).toBe('Member');
    expect(normalizeDisplayName(null)).toBe('Member');
    expect(normalizeDisplayName('a'.repeat(55))).toHaveLength(40);
  });

  it('hashes IP addresses with HMAC-SHA-256 and never returns the raw IP', () => {
    const ip = '203.0.113.42';
    const hashed = hashIpAddress(ip, 'test-pepper');
    expect(hashed).toHaveLength(64);
    expect(hashed).not.toContain(ip);
    expect(hashIpAddress('', 'test-pepper')).toBeNull();
    expect(hashIpAddress(null, 'test-pepper')).toBeNull();
  });

  it('reads ms_device cookie safely', () => {
    expect(readCookie('a=1; ms_device=dev_123; b=2', 'ms_device')).toBe('dev_123');
    expect(readCookie('other=value', 'ms_device')).toBeUndefined();
    expect(readCookie(null, 'ms_device')).toBeUndefined();
  });

  it('adds loopback alias only outside production', () => {
    expect(buildTrustedOrigins('http://localhost:3000', 'development')).toEqual([
      'http://localhost:3000',
      'http://127.0.0.1:3000',
    ]);
    expect(buildTrustedOrigins('https://musicstory.app', 'production')).toEqual([
      'https://musicstory.app',
    ]);
  });
});

describe('middleware route gating (PRD 7.2, 7.4)', () => {
  it('redirects unauthenticated page requests to /signin', () => {
    const response = middleware(new NextRequest('http://localhost:3000/search'));
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('http://localhost:3000/signin');
  });

  it('returns 401 JSON for unauthenticated protected API requests', async () => {
    const response = middleware(new NextRequest('http://localhost:3000/api/songs/search?q=pop'));
    expect(response.status).toBe(401);
    const body: unknown = await response.json();
    expect(body).toEqual({ error: 'Sign in required' });
  });

  it('allows public auth, device activation, and cron routes without a session cookie', () => {
    for (const path of ['/signin', '/link', '/api/auth/session', '/api/device/activate', '/api/cron/maintenance']) {
      const response = middleware(new NextRequest(`http://localhost:3000${path}`));
      expect(response.status).toBe(200);
    }
  });
});
