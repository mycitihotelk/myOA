const CACHE_NAME = "myoa-shell-v3";
const SHELL_ASSETS = ["/", "/index.html", "/app.js", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png", "/icon-maskable-512.png", "/apple-touch-icon.png", "/favicon.png"];
const SHELL_ASSET_SET = new Set(SHELL_ASSETS);

function isAuthOrTokenUrl(url) {
  const p = url.pathname.toLowerCase();
  if (p.startsWith("/invite") || p.startsWith("/reset") || p.startsWith("/auth")) return true;
  if (url.search && /(?:^|[?&])(invite|reset|token|code)=/i.test(url.search)) return true;
  return false;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((c) => c.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("myoa-") && k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => caches.open(CACHE_NAME))
      .then(async (cache) => {
        const reqs = await cache.keys();
        await Promise.all(
          reqs.map((r) => {
            try {
              const u = new URL(r.url);
              if (isAuthOrTokenUrl(u) || u.search || !SHELL_ASSET_SET.has(u.pathname)) {
                return cache.delete(r);
              }
            } catch (err) {
              console.error("sw.cache_purge_failed", err instanceof Error ? err.message : String(err));
            }
            return Promise.resolve(false);
          })
        );
      })
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return;
  if (isAuthOrTokenUrl(url)) return;
  const isApprovedShell = !url.search && SHELL_ASSET_SET.has(url.pathname);
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (isApprovedShell && res && res.ok && res.type === "basic") {
          const copy = res.clone();
          event.waitUntil(caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch((err) => {
            console.error("sw.cache_put_failed", err instanceof Error ? err.message : String(err));
          }));
        }
        return res;
      })
      .catch(() =>
        (isApprovedShell ? caches.match(req) : Promise.resolve(undefined)).then((hit) => {
          if (hit) return hit;
          if (req.mode === "navigate") return caches.match("/").then((shell) => shell || Response.error());
          return Response.error();
        })
      )
  );
});

self.addEventListener("push", (event) => {
  let payload = { title: "MyOA", body: "", url: "/" };
  try {
    if (event.data) {
      const parsed = event.data.json();
      payload = {
        title: String(parsed.title || "MyOA"),
        body: String(parsed.body || parsed.message || ""),
        url: String(parsed.url || "/"),
      };
    } else {
      console.error("sw.push_empty_payload");
    }
  } catch (err) {
    console.error("sw.push_payload_parse_failed", err instanceof Error ? err.message : String(err));
    payload.body = event.data ? event.data.text() : "";
  }
  event.waitUntil(self.registration.showNotification(payload.title, { body: payload.body, data: { url: payload.url } }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow(target);
      console.error("sw.notificationclick_no_client");
      return undefined;
    })
  );
});
