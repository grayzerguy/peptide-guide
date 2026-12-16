// Service worker: shows reminder notifications and keeps the app available offline.
const CACHE = 'pg-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// Network first, cache as fallback, same-origin GET only.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});

function kvGet(key) {
  return new Promise((resolve) => {
    const open = indexedDB.open('pg', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => resolve(null);
    open.onsuccess = () => {
      try {
        const req = open.result.transaction('kv').objectStore('kv').get(key);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => resolve(null);
      } catch { resolve(null); }
    };
  });
}

const pad = (n) => String(n).padStart(2, '0');

// Reminders whose time was reached in the last 20 minutes, today.
function dueNow(reminders, now) {
  const ymd = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const mins = now.getHours() * 60 + now.getMinutes();
  return reminders.filter((r) => {
    const [h, m] = r.t.split(':').map(Number);
    const diff = mins - (h * 60 + m);
    return diff >= 0 && diff <= 20 && r.d.includes(now.getDay()) && ymd >= r.s && (!r.e || ymd <= r.e);
  });
}

self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    const [reminders, testAt] = await Promise.all([kvGet('reminders'), kvGet('test')]);
    const due = dueNow(reminders || [], new Date());
    let title = 'מדריך הפפטידים', body = 'תזכורת מהמדריך. פתחו את האפליקציה לפרטים.';
    if (due.length) {
      title = 'הגיע הזמן: ' + [...new Set(due.map((r) => r.n))].join(', ');
      body = 'תזכורת לפי התכנון שקבעתם. לחצו לפתיחת האפליקציה.';
    } else if (testAt && Date.now() - testAt < 90000) {
      body = 'התראת בדיקה: ההתראות עובדות במכשיר הזה.';
    }
    await self.registration.showNotification(title, {
      body, icon: 'icon-192.png', badge: 'icon-192.png', lang: 'he', dir: 'rtl', tag: 'pg-reminder', renotify: true,
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = self.registration.scope + '#reminders';
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) if (c.url.startsWith(self.registration.scope)) { await c.focus(); return c.navigate ? c.navigate(target) : null; }
    return self.clients.openWindow(target);
  })());
});
