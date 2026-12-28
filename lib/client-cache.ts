const KNOWN_INDEXED_DB_NAMES = ['music-story', 'outbox'] as const;

type IndexedDbWithDatabases = IDBFactory & {
  databases?: () => Promise<Array<{ name?: string | null }>>;
};

function deleteIndexedDb(factory: IDBFactory, name: string): Promise<boolean> {
  return new Promise((resolve) => {
    const request = factory.deleteDatabase(name);
    request.onsuccess = () => resolve(true);
    request.onerror = () => resolve(false);
    request.onblocked = () => resolve(false);
  });
}

// Wipe Cache Storage and IndexedDB on sign out or 401 so a shared phone never shows the previous member's data (FR-40).
export async function wipeClientCaches(): Promise<boolean> {
  let allSucceeded = true;

  if (typeof globalThis.caches !== 'undefined') {
    try {
      const keys = await globalThis.caches.keys();
      const results = await Promise.allSettled(keys.map((key) => globalThis.caches.delete(key)));
      if (results.some((result) => result.status === 'rejected')) {
        allSucceeded = false;
      }
    } catch {
      allSucceeded = false;
    }
  }

  if (typeof globalThis.indexedDB !== 'undefined') {
    const factory = globalThis.indexedDB as IndexedDbWithDatabases;
    const names = new Set<string>(KNOWN_INDEXED_DB_NAMES);

    if (typeof factory.databases === 'function') {
      try {
        const listed = await factory.databases();
        for (const entry of listed) {
          if (entry.name) names.add(entry.name);
        }
      } catch {
        allSucceeded = false;
      }
    }

    const dbResults = await Promise.all(
      Array.from(names).map((name) => deleteIndexedDb(factory, name)),
    );
    if (dbResults.some((ok) => !ok)) {
      allSucceeded = false;
    }
  }

  return allSucceeded;
}
