import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

function resolveNodeModules() {
  const candidates = [
    process.env.MYOA_NODE_MODULES,
    path.resolve(__dirname, "node_modules"),
    path.resolve(__dirname, "..", "node_modules"),
    path.resolve(__dirname, "..", "..", "myciti-combined", "node_modules"),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "esbuild"))) return dir;
  }
  return path.resolve(__dirname, "node_modules");
}

const nmDir = resolveNodeModules();
const { build } = require(path.join(nmDir, "esbuild", "lib", "main.js"));

const distDir = path.resolve(__dirname, "dist");
fs.mkdirSync(distDir, { recursive: true });

const result = await build({
  entryPoints: [path.resolve(__dirname, "src", "App.tsx")],
  bundle: true,
  minify: true,
  format: "iife",
  jsx: "automatic",
  write: false,
  nodePaths: [nmDir],
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.env.VITE_API_BASE": JSON.stringify(process.env.VITE_API_BASE || ""),
  },
});

const jsCode = result.outputFiles[0].text;
fs.writeFileSync(path.join(distDir, "app.js"), jsCode, "utf8");

// ---- PWA icons: durable copies live in web/public; regenerate deterministically if missing ----
const publicDir = path.resolve(__dirname, "public");
const ICON_FILES = ["icon-192.png", "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png", "favicon.png"];
if (!ICON_FILES.every((f) => fs.existsSync(path.join(publicDir, f)))) {
  execFileSync("python3", [path.resolve(__dirname, "generate_icons.py"), publicDir], { stdio: "inherit" });
}
for (const f of ICON_FILES) fs.copyFileSync(path.join(publicDir, f), path.join(distDir, f));

// ---- Web app manifest ----
const manifest = {
  id: "/",
  name: "MyCiti Operations App (MyOA)",
  short_name: "MyOA",
  description: "MyCiti Hotel Kuala Lumpur Staff Operations App",
  start_url: "/",
  scope: "/",
  display: "standalone",
  orientation: "portrait",
  background_color: "#f0f7ff",
  theme_color: "#1e40af",
  icons: [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
};
fs.writeFileSync(path.join(distDir, "manifest.webmanifest"), JSON.stringify(manifest, null, 2) + "\n", "utf8");

// ---- Service worker: strict static shell allowlist, never caches auth/token URLs or /api/* (M055, M279) ----
const swCode = `const CACHE_NAME = "myoa-shell-v3";
const SHELL_ASSETS = ["/", "/index.html", "/app.js", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png", "/icon-maskable-512.png", "/apple-touch-icon.png", "/favicon.png"];
const SHELL_ASSET_SET = new Set(SHELL_ASSETS);

function isAuthOrTokenUrl(url) {
  const p = url.pathname.toLowerCase();
  if (p.startsWith("/invite") || p.startsWith("/reset") || p.startsWith("/auth")) return true;
  if (url.search && /(?:^|[?&])(invite|reset|token|code)=/i.test(url.search)) return true;
  return false;
}

self.addEventListener("install", (event) => {
  // M279: Do NOT swallow precache failures or skipWaiting before precache succeeds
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
        // M055: Purge any non-shell or auth/token-bearing cached entries
        const reqs = await cache.keys();
        await Promise.all(
          reqs.map((r) => {
            try {
              const u = new URL(r.url);
              if (isAuthOrTokenUrl(u) || u.search || !SHELL_ASSET_SET.has(u.pathname)) {
                return cache.delete(r);
              }
            } catch {}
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
  // API calls and auth/token URLs always bypass Cache Storage completely (M055)
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return;
  if (isAuthOrTokenUrl(url)) return;
  const isApprovedShell = !url.search && SHELL_ASSET_SET.has(url.pathname);
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (isApprovedShell && res && res.ok && res.type === "basic") {
          const copy = res.clone();
          event.waitUntil(caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {}));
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
`;
fs.writeFileSync(path.join(distDir, "sw.js"), swCode, "utf8");

// Service worker registration lives in src/App.tsx (live server mode only), so it is not duplicated here.
const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <title>MyCiti Operations App (MyOA)</title>
  <link rel="manifest" href="/manifest.webmanifest" />
  <meta name="theme-color" content="#1e40af" />
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="MyOA" />
  <link rel="icon" type="image/png" sizes="32x32" href="/favicon.png" />
  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />
</head>
<body>
  <div id="root"></div>
  <script src="/app.js"></script>
</body>
</html>`;

fs.writeFileSync(path.join(distDir, "index.html"), html, "utf8");
const bytes = fs.statSync(path.join(distDir, "app.js")).size;
console.log("Built " + path.join(distDir, "index.html") + " + app.js + sw.js + manifest.webmanifest + " + ICON_FILES.length + " icons (" + (bytes / 1024).toFixed(1) + " KB)");
