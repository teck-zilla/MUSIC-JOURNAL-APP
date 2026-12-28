import type {
  JournalEntrySongSummary,
  MoodValue,
  PlayOriginValue,
} from './entry-constants';

export const OFFLINE_DB_NAME = 'music-story';
export const OFFLINE_DB_VERSION = 1;
export const OUTBOX_STORE_NAME = 'outbox';
export const MEMBER_CACHE_STORE_NAME = 'member_cache';

export type OutboxEntryPayload = {
  song: JournalEntrySongSummary;
  rating: number;
  moods: MoodValue[];
  context: string | null;
  note: string | null;
  origin: PlayOriginValue;
  listenedAt: string;
  saveMs?: number;
};

export type OutboxRecord = {
  clientId: string;
  memberId: string;
  status: 'pending' | 'needs_fix';
  error: string | null;
  listenedAt: string;
  queuedAt: string;
  payload: OutboxEntryPayload;
};

export type MemberCacheRecord<T = unknown> = {
  key: string;
  memberId: string;
  updatedAt: string;
  data: T;
};

export type MemberCacheScope = 'entries' | 'discover' | 'insights';

// Every cached bundle carrying member data is keyed with the member id (FR-30, FR-40).
export function memberCacheKey(
  scope: MemberCacheScope,
  memberId: string,
  qualifier?: string,
): string {
  return qualifier ? `${scope}:${memberId}:${qualifier}` : `${scope}:${memberId}`;
}

// Separate queued entries for the signed-in member from entries held for another member (FR-40).
export function partitionOutboxForMember(
  records: ReadonlyArray<OutboxRecord>,
  currentMemberId: string,
): { own: OutboxRecord[]; held: OutboxRecord[] } {
  const own: OutboxRecord[] = [];
  const held: OutboxRecord[] = [];

  for (const record of records) {
    if (record.memberId === currentMemberId) {
      own.push(record);
    } else {
      held.push(record);
    }
  }

  own.sort(
    (a, b) =>
      new Date(b.listenedAt).getTime() - new Date(a.listenedAt).getTime(),
  );

  return { own, held };
}

function openOfflineDb(): Promise<IDBDatabase | null> {
  if (typeof globalThis.indexedDB === 'undefined') {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    const request = globalThis.indexedDB.open(
      OFFLINE_DB_NAME,
      OFFLINE_DB_VERSION,
    );

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(OUTBOX_STORE_NAME)) {
        db.createObjectStore(OUTBOX_STORE_NAME, { keyPath: 'clientId' });
      }
      if (!db.objectStoreNames.contains(MEMBER_CACHE_STORE_NAME)) {
        db.createObjectStore(MEMBER_CACHE_STORE_NAME, { keyPath: 'key' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
}

export async function putOutboxRecord(record: OutboxRecord): Promise<boolean> {
  const db = await openOfflineDb();
  if (!db) return false;

  return new Promise((resolve) => {
    const tx = db.transaction(OUTBOX_STORE_NAME, 'readwrite');
    tx.objectStore(OUTBOX_STORE_NAME).put(record);
    tx.oncomplete = () => {
      db.close();
      resolve(true);
    };
    tx.onerror = () => {
      db.close();
      resolve(false);
    };
    tx.onabort = () => {
      db.close();
      resolve(false);
    };
  });
}

export async function listAllOutboxRecords(): Promise<OutboxRecord[]> {
  const db = await openOfflineDb();
  if (!db) return [];

  return new Promise((resolve) => {
    const tx = db.transaction(OUTBOX_STORE_NAME, 'readonly');
    const request = tx.objectStore(OUTBOX_STORE_NAME).getAll();
    request.onsuccess = () => {
      const result: unknown = request.result;
      db.close();
      resolve(Array.isArray(result) ? (result as OutboxRecord[]) : []);
    };
    request.onerror = () => {
      db.close();
      resolve([]);
    };
  });
}

export async function deleteOutboxRecord(clientId: string): Promise<boolean> {
  const db = await openOfflineDb();
  if (!db) return false;

  return new Promise((resolve) => {
    const tx = db.transaction(OUTBOX_STORE_NAME, 'readwrite');
    tx.objectStore(OUTBOX_STORE_NAME).delete(clientId);
    tx.oncomplete = () => {
      db.close();
      resolve(true);
    };
    tx.onerror = () => {
      db.close();
      resolve(false);
    };
    tx.onabort = () => {
      db.close();
      resolve(false);
    };
  });
}

export async function saveMemberCache<T>(
  key: string,
  memberId: string,
  data: T,
): Promise<boolean> {
  const db = await openOfflineDb();
  if (!db) return false;

  const record: MemberCacheRecord<T> = {
    key,
    memberId,
    updatedAt: new Date().toISOString(),
    data,
  };

  return new Promise((resolve) => {
    const tx = db.transaction(MEMBER_CACHE_STORE_NAME, 'readwrite');
    tx.objectStore(MEMBER_CACHE_STORE_NAME).put(record);
    tx.oncomplete = () => {
      db.close();
      resolve(true);
    };
    tx.onerror = () => {
      db.close();
      resolve(false);
    };
    tx.onabort = () => {
      db.close();
      resolve(false);
    };
  });
}

export async function readMemberCache<T>(
  key: string,
  memberId: string,
): Promise<T | null> {
  const db = await openOfflineDb();
  if (!db) return null;

  return new Promise((resolve) => {
    const tx = db.transaction(MEMBER_CACHE_STORE_NAME, 'readonly');
    const request = tx.objectStore(MEMBER_CACHE_STORE_NAME).get(key);
    request.onsuccess = () => {
      const raw: unknown = request.result;
      db.close();
      if (
        typeof raw === 'object' &&
        raw !== null &&
        'memberId' in raw &&
        'data' in raw &&
        (raw as MemberCacheRecord<T>).memberId === memberId
      ) {
        resolve((raw as MemberCacheRecord<T>).data);
        return;
      }
      resolve(null);
    };
    request.onerror = () => {
      db.close();
      resolve(null);
    };
  });
}
