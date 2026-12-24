// Permet à Plume de fonctionner sans internet. Changer le numéro après chaque mise à jour.
const VERSION = "plume-5";
const FICHIERS = ["./", "index.html", "style.css", "app.js", "outils.js", "manifest.webmanifest", "icone-192.png", "icone-512.png"];
self.addEventListener("install", e => e.waitUntil(
  caches.open(VERSION).then(c => c.addAll(FICHIERS.map(f => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting())
));
self.addEventListener("activate", e => e.waitUntil(
  caches.keys().then(k => Promise.all(k.filter(n => n.startsWith("plume-") && n !== VERSION).map(n => caches.delete(n)))).then(() => self.clients.claim())
));
// Avec internet : la dernière version. Sans internet (ou réseau trop lent) : la copie gardée sur la tablette.
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const gardee = await cache.match(e.request, { ignoreSearch: true });
    try {
      const r = await fetch(e.request, gardee ? { signal: AbortSignal.timeout(3000) } : undefined);
      if (r.ok && !r.redirected) e.waitUntil(cache.put(e.request, r.clone()).catch(() => {}));
      return r.ok ? r : gardee || r;
    } catch { return gardee || Response.error(); }
  })());
});
