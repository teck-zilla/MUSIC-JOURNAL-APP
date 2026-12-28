import { wipeClientCaches } from './client-cache';
import type { JournalEntryDto } from './entry-constants';
import {
  deleteOutboxRecord,
  listAllOutboxRecords,
  partitionOutboxForMember,
  putOutboxRecord,
  type OutboxRecord,
} from './offline-store';

export const OUTBOX_UPDATED_EVENT = 'music-story:outbox-updated';

export type OutboxStorePort = {
  listAll: () => Promise<OutboxRecord[]>;
  put: (record: OutboxRecord) => Promise<boolean>;
  remove: (clientId: string) => Promise<boolean>;
};

export type SyncOutboxResult = {
  synced: JournalEntryDto[];
  remainingOwn: OutboxRecord[];
  heldCount: number;
  unauthorized: boolean;
};

const defaultStore: OutboxStorePort = {
  listAll: listAllOutboxRecords,
  put: putOutboxRecord,
  remove: deleteOutboxRecord,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readError(value: unknown): string | null {
  if (!isRecord(value) || !('error' in value)) return null;
  return typeof value.error === 'string' ? value.error : null;
}

function isSavedEntryPayload(
  value: unknown,
): value is { entry: JournalEntryDto } {
  return (
    isRecord(value) &&
    isRecord(value.entry) &&
    typeof value.entry.id === 'string' &&
    typeof value.entry.clientId === 'string'
  );
}

export function notifyOutboxUpdated() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OUTBOX_UPDATED_EVENT));
  }
}

// Progressive enhancement on Chrome; Safari iOS has no Background Sync and syncs on open + online event (PRD 7.6).
export async function registerBackgroundSync(): Promise<void> {
  if (
    typeof window === 'undefined' ||
    !('serviceWorker' in navigator) ||
    !('SyncManager' in window)
  ) {
    return;
  }

  try {
    const registration = (await navigator.serviceWorker.ready) as ServiceWorkerRegistration & {
      sync?: { register: (tag: string) => Promise<void> };
    };
    await registration.sync?.register('music-story-outbox');
  } catch {
    // Background Sync registration is optional; online event and app open remain primary triggers.
    return;
  }
}

export async function syncMemberOutbox(
  memberId: string,
  options: {
    fetchImpl?: typeof fetch;
    store?: OutboxStorePort;
    wipeCaches?: () => Promise<boolean>;
  } = {},
): Promise<SyncOutboxResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const store = options.store ?? defaultStore;
  const wipeCaches = options.wipeCaches ?? wipeClientCaches;

  const allRecords = await store.listAll();
  const { own, held } = partitionOutboxForMember(allRecords, memberId);
  const synced: JournalEntryDto[] = [];
  const remainingOwn: OutboxRecord[] = [];

  for (const record of own) {
    if (record.status !== 'pending') {
      remainingOwn.push(record);
      continue;
    }

    try {
      // Offline queued saves intentionally omit saveMs per PRD 3.1 ("Offline saves are excluded").
      const response = await fetchImpl('/api/entries', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          clientId: record.clientId,
          songId: record.payload.song.id,
          rating: record.payload.rating,
          moods: record.payload.moods,
          context: record.payload.context,
          note: record.payload.note,
          origin: record.payload.origin,
          listenedAt: record.payload.listenedAt,
        }),
      });

      if (response.status === 401) {
        await wipeCaches();
        return {
          synced,
          remainingOwn: [],
          heldCount: 0,
          unauthorized: true,
        };
      }

      const payload: unknown = await response.json();

      if (response.ok && isSavedEntryPayload(payload)) {
        await store.remove(record.clientId);
        synced.push(payload.entry);
        continue;
      }

      if (response.status >= 400 && response.status < 500) {
        const needsFix: OutboxRecord = {
          ...record,
          status: 'needs_fix',
          error: readError(payload) ?? 'Entry needs review before saving.',
        };
        await store.put(needsFix);
        remainingOwn.push(needsFix);
        continue;
      }

      remainingOwn.push(record);
    } catch {
      remainingOwn.push(record);
    }
  }

  return {
    synced,
    remainingOwn,
    heldCount: held.length,
    unauthorized: false,
  };
}
