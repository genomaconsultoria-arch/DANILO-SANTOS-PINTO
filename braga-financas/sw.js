// Braga Financeiro: service worker (instalação e abertura rápida).
// Os dados financeiros (api.php) NUNCA são guardados em cache.
const CACHE = "braga-v5";
const SHELL = ["./", "index.html", "manifest.webmanifest",
  "assets/icons/icon-192.png", "assets/icons/icon-512.png", "assets/icons/favicon.svg",
  "assets/logo-genoma-horizontal.webp"];
self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.endsWith("api.php") || url.pathname.endsWith("dados.json")) return;
  const pagina = req.mode === "navigate" || url.pathname.endsWith("/index.html");
  if (pagina) {
    // Página: sempre a versão mais nova da rede; cache só se estiver sem internet.
    e.respondWith(fetch(req).then(r => { const c = r.clone(); caches.open(CACHE).then(k => k.put(req, c)); return r; })
      .catch(() => caches.match(req).then(r => r || caches.match("index.html"))));
    return;
  }
  // Ícones, logos e bibliotecas: cache primeiro.
  e.respondWith(caches.match(req).then(r => r || fetch(req).then(res => {
    if (res.ok) { const c = res.clone(); caches.open(CACHE).then(k => k.put(req, c)); }
    return res;
  })));
});
