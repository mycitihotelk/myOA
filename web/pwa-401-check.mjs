import { chromium } from "/workspace/wdd/pw/node_modules/playwright-core/index.mjs";
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage();
page.on("response", (r) => { if (r.status() >= 400) console.log("HTTP", r.status(), r.url()); });
page.on("console", (m) => { if (m.type() === "error") console.log("CONSOLE", m.text(), JSON.stringify(m.location())); });
await page.goto("https://myoa-server.mycitihotelkl.workers.dev/", { waitUntil: "networkidle" });
await page.reload({ waitUntil: "networkidle" });
await browser.close();
