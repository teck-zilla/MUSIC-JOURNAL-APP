'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import {
  listAllOutboxRecords,
  partitionOutboxForMember,
} from '@/lib/offline-store';
import {
  OUTBOX_UPDATED_EVENT,
  notifyOutboxUpdated,
  syncMemberOutbox,
} from '@/lib/offline-sync';

type OfflineSyncBridgeProps = {
  memberId: string;
};

function subscribeOnlineStatus(callback: () => void): () => void {
  window.addEventListener('online', callback);
  window.addEventListener('offline', callback);
  return () => {
    window.removeEventListener('online', callback);
    window.removeEventListener('offline', callback);
  };
}

function getClientOnlineSnapshot(): boolean {
  return navigator.onLine;
}

function getServerOnlineSnapshot(): boolean {
  return true;
}

export function OfflineSyncBridge({ memberId }: OfflineSyncBridgeProps) {
  const router = useRouter();
  const isOnline = useSyncExternalStore(
    subscribeOnlineStatus,
    getClientOnlineSnapshot,
    getServerOnlineSnapshot,
  );
  const [heldCount, setHeldCount] = useState(0);

  useEffect(() => {
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function inspectHeld() {
      const records = await listAllOutboxRecords();
      if (cancelled) return;
      const { held } = partitionOutboxForMember(records, memberId);
      setHeldCount(held.length);
    }

    async function flushIfOnline() {
      if (!navigator.onLine) {
        await inspectHeld();
        return;
      }
      const result = await syncMemberOutbox(memberId);
      if (cancelled) return;
      if (result.unauthorized) {
        router.replace('/signin');
        router.refresh();
        return;
      }
      setHeldCount(result.heldCount);
      if (result.synced.length > 0 || result.remainingOwn.length > 0) {
        notifyOutboxUpdated();
      }
    }

    void flushIfOnline();

    function handleOnline() {
      void flushIfOnline();
    }

    function handleOutboxUpdated() {
      void inspectHeld();
    }

    function handleSwMessage(event: MessageEvent) {
      const data: unknown = event.data;
      if (
        typeof data === 'object' &&
        data !== null &&
        'type' in data &&
        (data as { type?: unknown }).type === 'SYNC_OUTBOX'
      ) {
        void flushIfOnline();
      }
    }

    window.addEventListener('online', handleOnline);
    window.addEventListener(OUTBOX_UPDATED_EVENT, handleOutboxUpdated);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
    }

    return () => {
      cancelled = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener(OUTBOX_UPDATED_EVENT, handleOutboxUpdated);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      }
    };
  }, [memberId, router]);

  if (isOnline && heldCount === 0) return null;

  return (
    <div className="offline-bar-shell">
      {!isOnline ? (
        <div role="status" className="offline-banner">
          Offline. Showing saved data.
        </div>
      ) : null}
      {heldCount > 0 ? (
        <div role="alert" className="alert">
          {heldCount} queued {heldCount === 1 ? 'entry belongs' : 'entries belong'}{' '}
          to another account and {heldCount === 1 ? 'is' : 'are'} held on this
          device (not sent).
        </div>
      ) : null}
    </div>
  );
}
