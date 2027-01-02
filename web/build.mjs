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

const publicSw = path.join(publicDir, "sw.js");
if (fs.existsSync(publicSw)) {
  fs.copyFileSync(publicSw, path.join(distDir, "sw.js"));
} else {
  console.error("build.sw_public_missing");
  throw new Error("Missing web/public/sw.js");
}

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
