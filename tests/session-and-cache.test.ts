import { afterEach, describe, expect, it, vi } from 'vitest';

import { wipeClientCaches } from '../lib/client-cache';
import { extractAuthenticatedMember } from '../lib/session-helpers';

describe('server session helper (PRD 7.2)', () => {
  it('prefers displayName, falls back to provider name, then Member', () => {
    expect(
      extractAuthenticatedMember({
        user: { id: 'u1', displayName: 'Tunde', name: 'Tunde Bello' },
      }),
    ).toEqual({ userId: 'u1', displayName: 'Tunde' });

    expect(
      extractAuthenticatedMember({
        user: { id: 'u2', displayName: '   ', name: 'Amina' },
      }),
    ).toEqual({ userId: 'u2', displayName: 'Amina' });

    expect(
      extractAuthenticatedMember({
        user: { id: 'u3', displayName: '', name: '' },
      }),
    ).toEqual({ userId: 'u3', displayName: 'Member' });
  });

  it('returns null when session or user id is missing', () => {
    expect(extractAuthenticatedMember(null)).toBeNull();
    expect(extractAuthenticatedMember({})).toBeNull();
    expect(extractAuthenticatedMember({ user: { id: '' } })).toBeNull();
  });
});

describe('client cache wipe (FR-40)', () => {
  const originalCaches = globalThis.caches;
  const originalIndexedDB = globalThis.indexedDB;

  afterEach(() => {
    Object.defineProperty(globalThis, 'caches', {
      value: originalCaches,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'indexedDB', {
      value: originalIndexedDB,
      configurable: true,
      writable: true,
    });
  });

  it('wipes Cache Storage and IndexedDB databases', async () => {
    const deletedCaches: string[] = [];
    const deletedDbs: string[] = [];

    const mockCaches = {
      keys: vi.fn(async () => ['shell-v1', 'member-data-v1']),
      delete: vi.fn(async (key: string) => {
        deletedCaches.push(key);
        return true;
      }),
    };

    const mockIndexedDB = {
      databases: vi.fn(async () => [{ name: 'custom-cache' }]),
      deleteDatabase: vi.fn((name: string) => {
        deletedDbs.push(name);
        const request: {
          onsuccess: (() => void) | null;
          onerror: (() => void) | null;
          onblocked: (() => void) | null;
        } = {
          onsuccess: null,
          onerror: null,
          onblocked: null,
        };
        queueMicrotask(() => request.onsuccess?.());
        return request;
      }),
    };

    Object.defineProperty(globalThis, 'caches', {
      value: mockCaches,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'indexedDB', {
      value: mockIndexedDB,
      configurable: true,
      writable: true,
    });

    const ok = await wipeClientCaches();
    expect(ok).toBe(true);
    expect(deletedCaches).toEqual(['shell-v1', 'member-data-v1']);
    expect(deletedDbs).toContain('music-story');
    expect(deletedDbs).toContain('outbox');
    expect(deletedDbs).toContain('custom-cache');
  });

  it('succeeds cleanly when browser storage APIs are absent', async () => {
    Object.defineProperty(globalThis, 'caches', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'indexedDB', {
      value: undefined,
      configurable: true,
      writable: true,
    });

    await expect(wipeClientCaches()).resolves.toBe(true);
  });
});
