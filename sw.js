// Keeps the app's own files on the device so it opens fast and installs as an app.
// Channels, the guide and video always come live from the network.
const CACHE = "envision-1.0.1";
const FILES = [
  "./", "index.html", "app.css", "app.js", "config.js", "manifest.webmanifest",
  "icon-192.png", "icon-512.png", "favicon.png", "logo_square.png", "header_logo.png",
  "order_now.png", "discord_join.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  // Network first (so a new version shows straight away), the saved copy when offline.
  e.respondWith(
    fetch(e.request).then((r) => {
      const copy = r.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return r;
    }).catch(() => caches.match(e.request)),
  );
});
