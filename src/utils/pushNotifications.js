import api from '../api';

const VAPID_PUBLIC_KEY_URL = '/notifications/vapid-key';
const SUBSCRIBE_URL = '/notifications/subscribe';
const UNSUBSCRIBE_URL = '/notifications/unsubscribe';
const DEFAULT_SW_READY_TIMEOUT_MS = 5000;

async function getReadyRegistration(timeoutMs = DEFAULT_SW_READY_TIMEOUT_MS) {
  if (!('serviceWorker' in navigator)) {
    return null;
  }

  if (typeof navigator.serviceWorker.getRegistration === 'function') {
    const existing = await navigator.serviceWorker.getRegistration();
    if (!existing) {
      return null;
    }
  }

  let timeoutId = null;
  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error('Service worker registration timed out')),
          timeoutMs
        );
      }),
    ]);
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
  }
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding)
    .replace(/-/g, '+')
    .replace(/_/g, '/');

  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);

  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function getVapidKey() {
  const response = await api.get(VAPID_PUBLIC_KEY_URL);
  return response.data.publicKey;
}

export async function checkSubscription() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return false;
  }
  try {
    const registration = await getReadyRegistration();
    if (!registration) {
      return false;
    }
    const subscription = await registration.pushManager.getSubscription();
    return !!subscription;
  } catch (e) {
    console.warn('Unable to check push subscription:', e);
    return false;
  }
}

export async function subscribeToPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    throw new Error('Push notifications are not supported');
  }

  const registration = await getReadyRegistration();
  if (!registration) {
    throw new Error('Service worker is not ready. Please reload and try again.');
  }

  // Get public key from backend
  const publicKey = await getVapidKey();
  const convertedVapidKey = urlBase64ToUint8Array(publicKey);

  // Subscribe
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: convertedVapidKey
  });

  // Send to backend; roll back browser subscription on failure so no orphan remains
  const payload = subscription.toJSON ? subscription.toJSON() : subscription;
  try {
    await api.post(SUBSCRIBE_URL, payload);
  } catch (error) {
    await subscription.unsubscribe().catch(() => {});
    throw error;
  }
  return true;
}

export async function unsubscribeFromPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return false;
  }
  let registration;
  try {
    registration = await getReadyRegistration();
  } catch (e) {
    console.warn('Service worker unavailable during push unsubscribe:', e);
    return false;
  }
  if (!registration) {
    return false;
  }

  const subscription = await registration.pushManager.getSubscription();

  if (subscription) {
    // Unsubscribe from backend first (best effort)
    try {
      const payload = subscription.toJSON ? subscription.toJSON() : subscription;
      await api.post(UNSUBSCRIBE_URL, payload);
    } catch (e) {
      console.warn('Failed to unsubscribe from backend', e);
    }

    // Unsubscribe from browser
    await subscription.unsubscribe();
  }
  return true;
}
