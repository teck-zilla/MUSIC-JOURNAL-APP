'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import {
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_MAX_ACTIVE_SECONDS,
} from '@/lib/account-privacy';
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
  const lastHeartbeatAtRef = useRef<number | null>(null);

  useEffect(() => {
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    }
  }, []);

  // FR-42: Send active-seconds heartbeat every 60s while visible and on page unload via sendBeacon.
  useEffect(() => {
    if (document.visibilityState === 'visible') {
      lastHeartbeatAtRef.current = Date.now();
    }

    function consumeActiveSeconds(): number {
      const started = lastHeartbeatAtRef.current;
      const now = Date.now();
      if (started === null) {
        lastHeartbeatAtRef.current =
          document.visibilityState === 'visible' ? now : null;
        return 0;
      }
      lastHeartbeatAtRef.current =
        document.visibilityState === 'visible' ? now : null;
      const elapsed = Math.round((now - started) / 1000);
      return Math.max(0, Math.min(elapsed, HEARTBEAT_MAX_ACTIVE_SECONDS));
    }

    async function sendIntervalHeartbeat() {
      if (document.visibilityState !== 'visible' || !navigator.onLine) return;
      const activeSeconds = consumeActiveSeconds();
      if (activeSeconds <= 0) return;
      try {
        await fetch('/api/sessions/heartbeat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ activeSeconds }),
          keepalive: true,
        });
      } catch {
        // Non-fatal: ignore transient offline/network drops on heartbeat.
      }
    }

    function sendClosingBeacon() {
      const activeSeconds = consumeActiveSeconds();
      lastHeartbeatAtRef.current = null;
      if (!navigator.onLine) return;
      const payload = JSON.stringify({ activeSeconds, closing: true });
      if (typeof navigator.sendBeacon === 'function') {
        const blob = new Blob([payload], { type: 'application/json' });
        navigator.sendBeacon('/api/sessions/heartbeat', blob);
      } else {
        void fetch('/api/sessions/heartbeat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
          keepalive: true,
        }).catch(() => undefined);
      }
    }

    function handleVisibilityChange() {
      if (document.visibilityState === 'visible') {
        lastHeartbeatAtRef.current = Date.now();
      } else {
        sendClosingBeacon();
      }
    }

    const intervalId = window.setInterval(() => {
      void sendIntervalHeartbeat();
    }, HEARTBEAT_INTERVAL_MS);

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', sendClosingBeacon);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', sendClosingBeacon);
    };
  }, [memberId]);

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
