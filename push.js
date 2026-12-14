// Verbindung zum eigenen Push-Server (server/worker.js).
// Übertragen werden nur die Push-Adresse dieses Geräts und Zeitpunkte, keine Titel.
import { upcomingTimes } from './logic.js';

export const supported = () =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** «tagwerk-push.name.workers.dev/» → «https://tagwerk-push.name.workers.dev», sonst null */
export function cleanUrl(text) {
  try {
    const url = new URL(/^https?:\/\//i.test(text.trim()) ? text.trim() : `https://${text.trim()}`);
    const local = ['localhost', '127.0.0.1'].includes(url.hostname);
    const real = url.protocol === 'https:' && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(url.hostname);
    return real || local ? url.origin : null;
  } catch {
    return null;
  }
}

async function api(config, method, path, body) {
  let res;
  try {
    res = await fetch(config.url + path, {
      method,
      headers: { Authorization: `Bearer ${encodeURIComponent(config.code)}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error('Der Push-Server ist nicht erreichbar.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(data?.error || `Der Push-Server meldet einen Fehler (Status ${res.status}).`);
  return data;
}

async function subscribe(config) {
  const { key } = await api(config, 'GET', '/key');
  const { pushManager } = await navigator.serviceWorker.ready;
  // Eine alte Anmeldung kann zu einem anderen Serverschlüssel gehören.
  await (await pushManager.getSubscription())?.unsubscribe();
  const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/'));
  return pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)),
  });
}

/** Meldet das Gerät bei Bedarf an und überträgt die nächsten Zeitpunkte. */
export async function sync(config, reminders) {
  if (Notification.permission !== 'granted') {
    throw new Error('Mitteilungen sind für Tagwerk ausgeschaltet. Erlaube sie in den iPhone-Einstellungen unter «Mitteilungen».');
  }
  const { pushManager } = await navigator.serviceWorker.ready;
  let sub = await pushManager.getSubscription() ?? await subscribe(config);
  const send = () => api(config, 'POST', '/sync', { sub: sub.endpoint, times: upcomingTimes(reminders, new Date()) });
  if ((await send()).gone) {
    sub = await subscribe(config);
    await send();
  }
}

/** Muss direkt aus einem Tippen heraus aufgerufen werden, sonst fragt iOS nicht nach. */
export async function enable(config, reminders) {
  if (await Notification.requestPermission() !== 'granted') {
    throw new Error('Ohne deine Erlaubnis kann Tagwerk nichts melden. Du kannst sie in den iPhone-Einstellungen unter «Mitteilungen» erteilen.');
  }
  await subscribe(config);
  await sync(config, reminders);
}

export const test = (config) => api(config, 'POST', '/test');

export async function disable(config) {
  const { pushManager } = await navigator.serviceWorker.ready;
  await (await pushManager.getSubscription())?.unsubscribe();
  await api(config, 'POST', '/off');
}
