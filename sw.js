import * as db from './db.js';
import { pushMessages, toStamp } from './logic.js';

// Bei jeder Änderung an einer App-Datei die Version erhöhen, sonst bleibt das iPhone auf dem alten Stand.
const VERSION = 'tagwerk-v5';
const FILES = [
  './', 'index.html', 'styles.css', 'theme.js', 'app.js', 'ui.js', 'logic.js', 'db.js', 'push.js',
  'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(VERSION)
      .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  // Nur eigene Caches löschen: andere Seiten auf derselben github.io-Adresse teilen sich den Speicher.
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('tagwerk-') && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  const wanted = e.request.mode === 'navigate' ? 'index.html' : e.request;
  e.respondWith(
    caches.open(VERSION)
      .then((c) => c.match(wanted, { ignoreSearch: true }))
      .then((hit) => hit || fetch(e.request)),
  );
});

/* ---------- Push ---------- */

// Das Signal ist leer. Was fällig ist, steht in der Datenbank auf dem Gerät.
// iOS verlangt, dass jedes Signal eine sichtbare Mitteilung auslöst.
async function showDue() {
  let messages;
  try {
    const now = Date.now();
    const [reminders, lastPush, testAt] = await Promise.all([db.all('reminders'), db.getMeta('lastPush'), db.getMeta('testAt')]);
    if (testAt && now - testAt < 120000) {
      await db.setMeta('testAt', 0);
      messages = [{ title: 'Test erfolgreich', body: 'So meldet sich Tagwerk bei dir.', tag: 'test' }];
    } else {
      // Eine Minute Toleranz, falls die Uhr des iPhones leicht nachgeht.
      const until = toStamp(new Date(now + 60000));
      messages = pushMessages(reminders, lastPush || '', until);
      await db.setMeta('lastPush', until);
    }
  } catch (err) {
    console.error(err);
    messages = pushMessages([], '', '');
  }
  await Promise.all(messages.map(({ title, ...options }) =>
    self.registration.showNotification(title, { icon: 'icon-192.png', lang: 'de-CH', ...options })));
}

self.addEventListener('push', (e) => e.waitUntil(showDue()));

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: 'window' });
    if (!open) return self.clients.openWindow('./#erinnerungen');
    open.postMessage('erinnerungen');
    return open.focus();
  })());
});
