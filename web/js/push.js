// Web Push subscription helper. iOS 16.4+ requiere PWA instalada.

// VAPID public key (generada con web-push generate-vapid-keys).
// La privada va como secret en el Worker (VAPID_PRIVATE_KEY).
export const VAPID_PUBLIC_KEY = 'BG_jO9amHK2zOrxXbCsnCdq-DReinCaqK1-wUu6lg0noq0GuIndPrZJCwtOq7IYdbE5wF1F4RIlTQy9Uz0IgeRc';

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; ++i) out[i] = raw.charCodeAt(i);
  return out;
}

export async function registerSW() {
  if (!('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  } catch (e) {
    console.error('SW register failed', e);
    return null;
  }
}

export async function subscribePush(api) {
  const reg = await navigator.serviceWorker.ready;
  if (!('pushManager' in reg)) throw new Error('Push no soportado');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Permiso de notificación denegado');

  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    if (!VAPID_PUBLIC_KEY || VAPID_PUBLIC_KEY === '__SET_ME__') {
      throw new Error('Falta VAPID_PUBLIC_KEY en /js/push.js');
    }
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
    });
  }
  await api.pushSubscribe(sub.toJSON());
  // Periodic Background Sync (Android Chrome). En iOS falla silenciosamente.
  try {
    const status = await navigator.permissions.query({ name: 'periodic-background-sync' });
    if (status.state === 'granted' && 'periodicSync' in reg) {
      await reg.periodicSync.register('coach-sync', { minInterval: 30 * 60 * 1000 });
    }
  } catch {}
  return sub;
}

export async function isPushReady() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false;
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) return false;
  const sub = await reg.pushManager.getSubscription();
  return !!sub && Notification.permission === 'granted';
}
