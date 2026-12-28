import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';

import {
  filterOfflineCatalogue,
  type OfflineCatalogueSong,
} from '../lib/offline-catalogue';
import {
  memberCacheKey,
  partitionOutboxForMember,
  type OutboxRecord,
} from '../lib/offline-store';
import { syncMemberOutbox, type OutboxStorePort } from '../lib/offline-sync';

function makeOutboxRecord(
  clientId: string,
  memberId: string,
  status: 'pending' | 'needs_fix' = 'pending',
): OutboxRecord {
  return {
    clientId,
    memberId,
    status,
    error: null,
    listenedAt: '2026-12-28T07:00:00.000Z',
    queuedAt: '2026-12-28T07:00:01.000Z',
    payload: {
      song: {
        id: 'song_1',
        title: 'Midnight Horizon',
        artist: 'Lagos Sound Collective',
        album: 'Midnight Sessions',
        artworkUrl: null,
        trackViewUrl: null,
        source: 'OFFLINE_SEED',
      },
      rating: 5,
      moods: ['ENERGETIC'],
      context: 'Commute',
      note: 'Saved offline on the bus.',
      origin: 'SEARCH',
      listenedAt: '2026-12-28T07:00:00.000Z',
    },
  };
}

function makeMemoryStore(initial: OutboxRecord[]): OutboxStorePort {
  const map = new Map<string, OutboxRecord>(
    initial.map((record) => [record.clientId, record]),
  );
  return {
    listAll: async () => Array.from(map.values()),
    put: async (record) => {
      map.set(record.clientId, record);
      return true;
    },
    remove: async (clientId) => {
      map.delete(clientId);
      return true;
    },
  };
}

describe('offline cache isolation and outbox sync (FR-39, FR-40)', () => {
  it('keys member caches by member id so two members never share a cache key (FR-30, FR-40)', () => {
    expect(memberCacheKey('entries', 'member-a')).not.toBe(
      memberCacheKey('entries', 'member-b'),
    );
    expect(memberCacheKey('discover', 'member-a', 'CHILL')).not.toBe(
      memberCacheKey('discover', 'member-b', 'CHILL'),
    );
    expect(memberCacheKey('insights', 'member-a', '30d')).not.toBe(
      memberCacheKey('insights', 'member-b', '30d'),
    );
  });

  it('holds queued entries belonging to another member and never sends them (FR-40)', async () => {
    const ownRecord = makeOutboxRecord(
      '550e8400-e29b-41d4-a716-446655440001',
      'member-a',
    );
    const otherRecord = makeOutboxRecord(
      '550e8400-e29b-41d4-a716-446655440002',
      'member-b',
    );

    const partitioned = partitionOutboxForMember(
      [ownRecord, otherRecord],
      'member-a',
    );
    expect(partitioned.own.map((r) => r.clientId)).toEqual([ownRecord.clientId]);
    expect(partitioned.held.map((r) => r.clientId)).toEqual([
      otherRecord.clientId,
    ]);

    const store = makeMemoryStore([ownRecord, otherRecord]);
    const sentClientIds: string[] = [];

    const mockFetch: typeof fetch = vi.fn(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        clientId: string;
        saveMs?: number;
      };
      sentClientIds.push(body.clientId);
      // Offline queued sync must exclude saveMs per PRD 3.1.
      expect(body.saveMs).toBeUndefined();
      return new Response(
        JSON.stringify({
          entry: {
            id: 'entry_synced_1',
            clientId: body.clientId,
            songId: 'song_1',
            rating: 5,
            moods: ['ENERGETIC'],
            context: 'Commute',
            note: 'Saved offline on the bus.',
            origin: 'SEARCH',
            listenedAt: '2026-12-28T07:00:00.000Z',
            createdAt: '2026-12-28T07:01:00.000Z',
            updatedAt: '2026-12-28T07:01:00.000Z',
            song: ownRecord.payload.song,
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const result = await syncMemberOutbox('member-a', {
      fetchImpl: mockFetch,
      store,
      wipeCaches: async () => true,
    });

    expect(sentClientIds).toEqual([ownRecord.clientId]);
    expect(result.synced).toHaveLength(1);
    expect(result.heldCount).toBe(1);
    expect(result.unauthorized).toBe(false);
    // Other member's record must still remain untouched in outbox.
    const remaining = await store.listAll();
    expect(remaining.map((r) => r.clientId)).toEqual([otherRecord.clientId]);
  });

  it('marks rejected queued entries as needs_fix without dropping them (PRD 7.6)', async () => {
    const record = makeOutboxRecord(
      '550e8400-e29b-41d4-a716-446655440003',
      'member-a',
    );
    const store = makeMemoryStore([record]);

    const mockFetch: typeof fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'Song not found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
    );

    const result = await syncMemberOutbox('member-a', {
      fetchImpl: mockFetch,
      store,
      wipeCaches: async () => true,
    });

    expect(result.synced).toHaveLength(0);
    expect(result.remainingOwn).toHaveLength(1);
    expect(result.remainingOwn[0]?.status).toBe('needs_fix');
    expect(result.remainingOwn[0]?.error).toBe('Song not found');
  });

  it('wipes caches immediately on 401 during outbox sync (FR-40)', async () => {
    const record = makeOutboxRecord(
      '550e8400-e29b-41d4-a716-446655440004',
      'member-a',
    );
    const store = makeMemoryStore([record]);
    const wipeCaches = vi.fn(async () => true);

    const mockFetch: typeof fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'Sign in required' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
    );

    const result = await syncMemberOutbox('member-a', {
      fetchImpl: mockFetch,
      store,
      wipeCaches,
    });

    expect(result.unauthorized).toBe(true);
    expect(wipeCaches).toHaveBeenCalledTimes(1);
  });

  it('ships 300 songs in catalogue-lite.v1.json within the 35 KB gzipped budget (FR-39, PRD 7.5)', () => {
    const filePath = join(process.cwd(), 'public', 'catalogue-lite.v1.json');
    const raw = readFileSync(filePath, 'utf8');
    const gzippedBytes = gzipSync(Buffer.from(raw, 'utf8')).length;
    const songs = JSON.parse(raw) as OfflineCatalogueSong[];

    expect(songs).toHaveLength(300);
    expect(gzippedBytes).toBeLessThanOrEqual(35 * 1024);

    const matches = filterOfflineCatalogue(songs, 'Lagos');
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.length).toBeLessThanOrEqual(20);
    expect(matches[0]?.source).toBe('OFFLINE_SEED');
  });
});
