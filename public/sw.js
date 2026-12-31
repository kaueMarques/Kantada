const CACHE = "kantada-v5";
const SHELL = ["/", "/m", "/crab.svg", "/manifest.webmanifest"];
self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || url.pathname === "/search" || url.pathname === "/qr") return;
  if (e.request.mode === "navigate") {                       // HTML: rede primeiro, nunca tela velha
    e.respondWith(fetch(e.request).then(res => { caches.put(e.request, res.clone()); return res; })
      .catch(() => caches.match(e.request)));
    return;
  }
  if (!url.pathname.startsWith("/assets/")) return;          // bundles nome-fixos: sempre da rede
  e.respondWith(
    caches.match(e.request).then(hit => hit ||
      fetch(e.request).then(res => { if (res.ok) caches.put(e.request, res.clone()); return res; })));
});
