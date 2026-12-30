import { chromium } from "/workspace/wdd/pw/node_modules/playwright-core/index.mjs";
const BASE = "https://myoa-server.mycitihotelkl.workers.dev";
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox"] });
const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36", isMobile: true, hasTouch: true });
const page = await ctx.newPage();
const consoleErrors = [], pageErrors = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
page.on("pageerror", (e) => pageErrors.push(String(e)));
await page.goto(BASE + "/", { waitUntil: "load" });
const res = await page.evaluate(async () => {
  const link = document.querySelector('link[rel="manifest"]');
  const href = link ? link.href : null;
  const r = await fetch(href);
  const ct = r.headers.get("content-type");
  const m = await r.json();
  const icons = [];
  for (const ic of m.icons) {
    const dims = await new Promise((resolve) => { const img = new Image(); img.onload = () => resolve([img.naturalWidth, img.naturalHeight]); img.onerror = () => resolve([0, 0]); img.src = new URL(ic.src, location.href).href; });
    icons.push({ src: ic.src, sizes: ic.sizes, purpose: ic.purpose, naturalWidth: dims[0], naturalHeight: dims[1] });
  }
  const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((_, rej) => setTimeout(() => rej(new Error("sw ready timeout")), 20000))]);
  // wait until active
  for (let i = 0; i < 50 && !(reg.active && reg.active.state === "activated"); i++) await new Promise((r) => setTimeout(r, 200));
  return {
    manifestHref: href, manifestStatus: r.status, manifestContentType: ct,
    name: m.name, short_name: m.short_name, display: m.display, start_url: m.start_url, id: m.id,
    icons,
    themeColor: document.querySelector('meta[name="theme-color"]')?.content,
    swScope: reg.scope, swActiveState: reg.active && reg.active.state, swScript: reg.active && reg.active.scriptURL,
    controlled: !!navigator.serviceWorker.controller,
    isSecure: window.isSecureContext,
  };
});
// reload so the SW controls the page, then confirm /api bypass doesn't break
await page.reload({ waitUntil: "load" });
const controlled2 = await page.evaluate(() => !!navigator.serviceWorker.controller);
const apiCheck = await page.evaluate(async () => { const r = await fetch("/api/health").catch(() => null); return r ? { status: r.status, ct: r.headers.get("content-type") } : "fetch failed"; });
const caches_ = await page.evaluate(async () => { const ks = await caches.keys(); const out = {}; for (const k of ks) { const c = await caches.open(k); out[k] = (await c.keys()).map((q) => new URL(q.url).pathname); } return out; });
console.log(JSON.stringify({ ...res, controlledAfterReload: controlled2, apiCheck, caches: caches_, consoleErrors, pageErrors }, null, 2));
await browser.close();
