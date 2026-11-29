/**
 * Replay for the offline mutation queue, and the state the offline indicator shows.
 *
 * `src/api.js` queues a mutation while the device is offline and tells the user it will
 * sync when they are back online. That promise is kept here: the 'online' event drives
 * `flushSyncQueue()` through the real `api` instance, so the queued request goes out on
 * the same interceptors, credentials and base URL it was queued with. Only the entry's
 * bookkeeping is new - attempts, backoff, and a terminal state - because an entry that
 * can never succeed must stop being retried forever and be shown to the user instead.
 *
 * `addToSyncQueue()` still runs before a request is sent, and `clearOfflineStorage()`
 * still wipes the queue on logout: the queue is a device-local copy of a mutation,
 * and a replay runs under the session that is current when it goes out. Each entry is
 * stamped with the session that queued it (`src/utils/sessionIdentity.js`), and a
 * replay that would carry a different session's cookie is refused here rather than
 * sent - so a logout is not the only thing standing between one user's queued body
 * and another user's session.
 */
import api from '../api';
import { extractApiErrorMessage } from './errorFormat';
import { isQueuedUnderCurrentSession } from './sessionIdentity';
import {
  MAX_SYNC_ATTEMPTS,
  RETRY_BACKOFF_BASE_MS,
  RETRY_BACKOFF_MAX_MS,
  fromQueueablePayload,
  getFailedSyncQueueItems,
  getPendingSyncQueueCount,
  getSyncQueue,
  removeSyncQueueItem,
  updateSyncQueueItem,
} from './offlineStorage';

const NON_RETRYABLE_STATUSES = new Set([400, 403, 404, 422]);
const SYNC_LOCK_NAME = 'gold-road-sync-queue';
const SKIPPED_LOCKED = {
  sent: 0,
  deferred: 0,
  dropped: 0,
  failures: [],
  skipped: 'locked',
  nextRetryDelayMs: null,
};

const normalizeResourceKey = (url) => {
  const raw = String(url || '').split('?')[0].replace(/\/+$/, '').toLowerCase();
  return raw || '/';
};

const sharesResourcePrefix = (blockedKeys, key) => {
  for (const blocked of blockedKeys) {
    if (key === blocked || key.startsWith(`${blocked}/`) || blocked.startsWith(`${key}/`)) {
      return true;
    }
  }
  return false;
};

const isOnline = () => Boolean(navigator.onLine);

/** How long to leave an entry alone after its latest attempt. */
export const syncRetryDelay = (attempts) =>
  Math.min(RETRY_BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1), RETRY_BACKOFF_MAX_MS);

/** "POST /upload", the way the queue is shown back to the user. */
export const describeQueuedRequest = (entry) => `${String(entry.method ?? 'GET').toUpperCase()} ${entry.url}`;

/**
 * What the user reads when an entry has spent its attempts. A silent entry in the queue
 * is the other half of the original defect: it looked pending forever while nothing was
 * going to send it.
 */
export const syncFailureNotice = (failures) => {
  if (failures.length === 0) {
    return '';
  }

  const detail = failures
    .map((entry) => `${describeQueuedRequest(entry)} after ${entry.attempts} attempts`)
    .join('; ');
  const saved = 'It is still saved on this device and has not reached the server.';

  return failures.length === 1
    ? `1 change could not be sent (${detail}). ${saved}`
    : `${failures.length} changes could not be sent (${detail}). ${saved}`;
};

/** What a queue entry is waiting on: ready to send, out of time, or spent for good. */
export const retryDecision = (entry, now = Date.now()) => {
  const attempts = entry.attempts ?? 0;

  if (entry.failed === true || attempts >= MAX_SYNC_ATTEMPTS) {
    return 'exhausted';
  }
  const lastAttemptAt = entry.lastAttemptAt;
  if (Number.isFinite(lastAttemptAt) && now - lastAttemptAt < syncRetryDelay(attempts)) {
    return 'waiting';
  }
  return 'ready';
};

const describeRequestError = (error) =>
  extractApiErrorMessage(error, 'the server could not be reached');

/** The request an entry replays as, with its FormData body rebuilt from what was stored. */
const sendQueuedRequest = (entry) =>
  api.request({
    method: entry.method,
    url: entry.url,
    data: fromQueueablePayload(entry.data),
    params: entry.params,
    headers: entry.headers,
    // Bypasses the offline interceptor: a queue entry is replayed on purpose.
    _isSyncRequest: true,
  });

/**
 * Walks the queue once and sends whatever is due.
 *
 * An entry that succeeds is removed; one that fails is left in place with a later retry
 * time; one that has now had MAX_SYNC_ATTEMPTS is marked spent and reported back rather
 * than attempted again. A device that is offline is not an attempt: nothing was sent, so
 * burning an attempt on it would exhaust a queue entry the moment it is created.
 *
 * An entry stamped with another session's identity is dropped rather than sent: a
 * replay carries the current session's cookie, so it would deliver that user's
 * writes as whoever is signed in now.
 */
export const flushSyncQueue = (options = {}) => exclusively(() => flushOnce(options));

async function flushOnce({ online = isOnline, now = Date.now, send = sendQueuedRequest } = {}) {
  if (!online()) {
    return { sent: 0, deferred: 0, dropped: 0, failures: [], skipped: 'offline', nextRetryDelayMs: null };
  }

  const sent = [];
  const failures = [];
  const dropped = [];
  const blockedResources = new Set();
  let deferred = 0;
  let minRemainingDelayMs = Infinity;

  const recordNextDelay = (entryForDelay, currentNow) => {
    const delay = syncRetryDelay(entryForDelay.attempts ?? 1);
    const elapsed = Number.isFinite(entryForDelay.lastAttemptAt)
      ? Math.max(0, currentNow - entryForDelay.lastAttemptAt)
      : 0;
    const remaining = Math.max(100, delay - elapsed);
    if (remaining < minRemainingDelayMs) {
      minRemainingDelayMs = remaining;
    }
  };

  try {
    publish({ isSyncing: true });
    const queue = await getSyncQueue();

    for (const entry of queue) {
      // Before anything else: an entry stamped with another session's identity is
      // not this session's to send. The replay would carry the current cookie, so
      // it would post the previous user's body as whoever is signed in now - the
      // cross-user replay the queue exists to prevent. Dropped, not left looking
      // pending: nothing on this device will ever send it again, and the indicator
      // must not advertise a sync that cannot happen.
      if (!isQueuedUnderCurrentSession(entry)) {
        await removeSyncQueueItem(entry.id);
        dropped.push(entry);
        continue;
      }

      const currentNow = now();
      const resourceKey = normalizeResourceKey(entry.url);
      const decision = retryDecision(entry, currentNow);

      if (decision === 'exhausted') {
        const exhaustedEntry = { ...entry, failed: true };
        if (entry.failed !== true) {
          await updateSyncQueueItem(exhaustedEntry);
        }
        failures.push(exhaustedEntry);
        continue;
      }

      if (decision === 'waiting') {
        deferred += 1;
        blockedResources.add(resourceKey);
        recordNextDelay(entry, currentNow);
        continue;
      }

      // Preserve FIFO order for mutations targeting the same resource prefix so a
      // newer write cannot leapfrog an earlier retry that would overwrite it later.
      if (sharesResourcePrefix(blockedResources, resourceKey)) {
        deferred += 1;
        continue;
      }

      const attempt = { ...entry, attempts: (entry.attempts ?? 0) + 1, lastAttemptAt: currentNow };
      await updateSyncQueueItem(attempt);

      try {
        await send(attempt);
        sent.push(entry.id);
        await removeSyncQueueItem(entry.id);
      } catch (error) {
        const status = error?.status ?? error?.response?.status;
        const lastError = describeRequestError(error);

        // On mid-flush 401, stop immediately without letting subsequent loop
        // iterations delete remaining queued items after user_data is cleared.
        if (status === 401) {
          await updateSyncQueueItem({
            ...entry,
            lastAttemptAt: currentNow,
            lastError,
            failed: false,
          });
          break;
        }

        const isTerminal =
          NON_RETRYABLE_STATUSES.has(status) || attempt.attempts >= MAX_SYNC_ATTEMPTS;
        const updated = {
          ...attempt,
          lastError,
          failed: isTerminal,
        };
        await updateSyncQueueItem(updated);

        if (isTerminal) {
          failures.push(updated);
        } else {
          deferred += 1;
          blockedResources.add(resourceKey);
          recordNextDelay(updated, currentNow);
        }
      }
    }
  } finally {
    publish({ isSyncing: false });
  }

  await refreshSyncState();
  return {
    sent: sent.length,
    deferred,
    dropped: dropped.length,
    failures,
    skipped: null,
    nextRetryDelayMs: Number.isFinite(minRemainingDelayMs) ? minRemainingDelayMs : null,
  };
}

/**
 * One pass at a time, both within this tab and across browser tabs (via Web Locks
 * when supported).
 */
let passInFlight = null;

const runWithCrossTabLock = async (start) => {
  if (typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function') {
    return navigator.locks.request(SYNC_LOCK_NAME, { ifAvailable: true }, async (lock) => {
      if (!lock) {
        return SKIPPED_LOCKED;
      }
      return start();
    });
  }
  return start();
};

const exclusively = async (start) => {
  if (passInFlight) {
    return passInFlight;
  }

  const pass = runWithCrossTabLock(start);
  passInFlight = pass;

  try {
    return await pass;
  } finally {
    passInFlight = null;
  }
};

/** Puts every spent entry back into play, for the indicator's "retry" button. */
export const retryFailedSyncQueue = (options = {}) =>
  exclusively(async () => {
    for (const entry of await getFailedSyncQueueItems()) {
      await updateSyncQueueItem({ ...entry, failed: false, attempts: 0, lastAttemptAt: null, lastError: null });
    }
    return flushOnce(options);
  });

// ---------------------------------------------------------------------------
// What the indicator shows
//
// The counts and the failure list live here rather than in the component so that a
// reconnect, a queued mutation and a completed flush all reach the user through one
// published state, and so a test can read that state without a DOM.
// ---------------------------------------------------------------------------

let syncState = { online: isOnline(), pending: 0, failures: [], isSyncing: false };
const listeners = new Set();

const publish = (patch) => {
  syncState = { ...syncState, ...patch };
  for (const listener of [...listeners]) {
    listener();
  }
};

export const getSyncState = () => syncState;

export const subscribeSyncState = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const refreshSyncState = async () => {
  const pending = await getPendingSyncQueueCount();
  const failures = await getFailedSyncQueueItems();
  publish({ pending, failures });
  return syncState;
};

/**
 * Wires the queue to the browser: reconnect flushes it, the queue-updated event keeps
 * the counts honest, and a periodic read catches a queue another tab wrote. Returns the
 * teardown the component's effect hands back to React.
 */
export const attachSyncEngine = ({ flush = flushSyncQueue, refresh = refreshSyncState, intervalMs = 5000 } = {}) => {
  const swallow = (promise) => promise.catch((error) => console.error('Offline sync error:', error));
  let disposed = false;
  let retryTimer = null;

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const scheduleDeferredFlush = (result) => {
    clearRetryTimer();
    if (disposed || !result || result.deferred <= 0 || !isOnline()) {
      return;
    }
    const delay =
      Number.isFinite(result.nextRetryDelayMs) && result.nextRetryDelayMs > 0
        ? result.nextRetryDelayMs
        : RETRY_BACKOFF_BASE_MS;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!disposed && isOnline()) {
        swallow(runFlush());
      }
    }, delay);
  };

  const runFlush = async () => {
    if (disposed) return null;
    const result = await flush();
    if (!disposed) {
      scheduleDeferredFlush(result);
    }
    return result;
  };

  const refreshAndFlushReady = async () => {
    if (disposed) return syncState;
    const state = await refresh();
    if (disposed || !isOnline() || passInFlight) {
      return state;
    }
    const queue = await getSyncQueue();
    if (disposed) {
      return state;
    }
    const hasReady = queue.some(
      (entry) => isQueuedUnderCurrentSession(entry) && retryDecision(entry, Date.now()) === 'ready'
    );
    if (hasReady && !disposed) {
      await runFlush();
    }
    return state;
  };

  const handleOnline = async () => {
    if (disposed) return;
    publish({ online: true });
    // The reason the "will sync when you are back online" message can be made true.
    await swallow(runFlush());
  };
  const handleOffline = () => {
    clearRetryTimer();
    if (!disposed) {
      publish({ online: false });
    }
  };
  const handleQueueUpdated = () => {
    if (!disposed) {
      swallow(refreshAndFlushReady());
    }
  };

  const handleVisibilityChange = () => {
    if (!disposed && typeof document !== 'undefined' && document.visibilityState === 'visible') {
      swallow(refreshAndFlushReady());
    }
  };

  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);
  window.addEventListener('sync-queue-updated', handleQueueUpdated);
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }

  swallow(refreshAndFlushReady());
  const interval = setInterval(() => {
    if (
      !disposed &&
      (typeof document === 'undefined' || document.visibilityState !== 'hidden')
    ) {
      swallow(refreshAndFlushReady());
    }
  }, intervalMs);

  return () => {
    disposed = true;
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('offline', handleOffline);
    window.removeEventListener('sync-queue-updated', handleQueueUpdated);
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    clearInterval(interval);
    clearRetryTimer();
  };
};
