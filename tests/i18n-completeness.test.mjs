import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import ts from "../web/node_modules/typescript/lib/typescript.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webSrc = path.join(root, "web", "src");
const require = createRequire(path.join(root, "web", "package.json"));
const esbuild = require("esbuild");
const bundle = path.join(root, "tests", ".i18n-bundle.mjs");
await esbuild.build({ entryPoints: [path.join(webSrc, "i18nV33.ts")], bundle: true, format: "esm", outfile: bundle, logLevel: "error" });
const { tr, tx, setUiLang, V33_I18N } = await import(bundle + "?t=" + Date.now());
fs.rmSync(bundle, { force: true });

const LANGS = ["en", "ms", "hi", "ta", "si", "pa", "ne", "my"];
const NON_EN = LANGS.filter((l) => l !== "en");
let pass = 0;
let fail = 0;
const failures = [];
function check(name, ok, detail = "") {
  if (ok) pass++;
  else { fail++; failures.push(name + (detail ? " :: " + detail : "")); }
}

const files = [];
const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f)) files.push(p); } };
walk(webSrc);

const keys = new Set();
const hardcoded = [];
const UI_ATTRS = new Set(["placeholder", "title", "aria-label", "alt"]);
for (const f of files) {
  if (/i18n/.test(path.basename(f))) continue;
  const src = fs.readFileSync(f, "utf8");
  const sf = ts.createSourceFile(f, src, ts.ScriptTarget.Latest, true, f.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const rel = path.relative(webSrc, f);
  const visit = (n) => {
    if (ts.isCallExpression(n) && ["tx", "tr"].includes(n.expression.getText())) {
      const arg = n.expression.getText() === "tx" ? n.arguments[0] : n.arguments[1];
      if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) keys.add(arg.text);
    }
    if (ts.isPropertyAssignment(n) && ["title", "desc", "sub"].includes(n.name.getText()) && ts.isStringLiteral(n.initializer)) keys.add(n.initializer.text);
    if (ts.isJsxText(n)) {
      const t = n.getText().replace(/\s+/g, " ").trim();
      if (/[A-Za-z]{2,}/.test(t) && !/^[.\s]*(csv|xlsx)$/.test(t) && !/^hk_items$/.test(t)) hardcoded.push(rel + ": " + t);
    }
    if (ts.isJsxAttribute(n) && n.initializer && ts.isStringLiteral(n.initializer) && UI_ATTRS.has(n.name.getText()) && /[A-Za-z]{2,}/.test(n.initializer.text)) hardcoded.push(rel + " @" + n.name.getText() + ": " + n.initializer.text);
    ts.forEachChild(n, visit);
  };
  visit(sf);
}

const englishKeys = [...keys].filter((k) => /[A-Za-z]/.test(k));
check("inventory has UI keys", englishKeys.length > 500, "keys=" + englishKeys.length);

for (const l of NON_EN) {
  const missing = englishKeys.filter((k) => {
    const v = tr(l, k);
    return !v || !String(v).trim();
  });
  const untranslated = englishKeys.filter((k) => tr(l, k) === k);
  check(l + ": every English key resolves non-empty", missing.length === 0, missing.slice(0, 5).join(" | "));
  const multiwordSame = englishKeys.filter((k) => /\s/.test(k.trim()) && /[A-Za-z]{3,}/.test(k) && tr(l, k) === k && !/^(Bahasa Melayu|English)$/.test(k));
  check(l + ": no multi-word UI sentence left identical to English", multiwordSame.length === 0, "count=" + multiwordSame.length + " " + multiwordSame.slice(0, 8).join(" | "));
  const dict = V33_I18N[l] || {};
  const emptyDict = Object.entries(dict).filter(([, v]) => !String(v || "").trim());
  check(l + ": dictionary values non-empty", emptyDict.length === 0, emptyDict.slice(0, 5).map(([k]) => k).join(" | "));
  console.log(l, "keys", englishKeys.length, "untranslated(any)", untranslated.length, "multiword identical", multiwordSame.length);
}

const reported = [
  "Return to Superuser",
  "ATTENDANCE V33 · SHIFT CLOCK",
  "Attendance v33 · Shift Clock",
  "Auto shift break",
  "Connect to Staff Wi-Fi",
  "Above-FOC FO release",
  "Shift details and monthly roster",
  "Apply, assign & approve OT",
  "Balances, apply, approvals",
  "Personal attendance donut",
  "Read-only national holiday",
];
const scanFiles = files.filter((f) => !/i18n/.test(path.basename(f)));
for (const phrase of reported) {
  const hits = [];
  for (const f of scanFiles) {
    const src = fs.readFileSync(f, "utf8");
    let idx = 0;
    while ((idx = src.indexOf(phrase, idx)) !== -1) {
      const before = src.slice(Math.max(0, idx - 12), idx);
      const lineStart = src.lastIndexOf("\n", idx) + 1;
      const line = src.slice(lineStart, src.indexOf("\n", idx) === -1 ? src.length : src.indexOf("\n", idx));
      const definition = /\b(title|desc|sub):\s*"/.test(line) || /\?\s*"[^"]*"\s*:\s*"/.test(line);
      const wrapped = /(tx|tr)\(/.test(before) || definition || /(?:tx|tr)\(\s*(?:[^,\n]+,\s*)?"[^"]*$/.test(src.slice(Math.max(0, idx - 240), idx));
      if (!wrapped) hits.push(path.relative(webSrc, f) + " :: " + src.slice(Math.max(0, idx - 40), idx + phrase.length + 10).replace(/\s+/g, " "));
      idx += phrase.length;
    }
  }
  check("not hardcoded outside i18n: " + phrase, hits.length === 0, hits.slice(0, 3).join(" || "));
}

for (const l of NON_EN) {
  for (const k of ["Return to Superuser", "Clocked In", "Not In", "Connect to Staff Wi-Fi (on iPhone, turn off iCloud Private Relay) for verified clock-in.", "Above-FOC FO release & delivery", "Shift details and monthly roster calendar", "Apply, assign & approve OT", "Balances, apply, approvals & EL", "Personal attendance donut & history", "Read-only national holiday list", "· Auto shift break ("]) {
    check(l + " translates " + k, tr(l, k) !== k && tr(l, k).trim().length > 0, tr(l, k));
  }
  setUiLang(l);
  check(l + " tx uses active language", tx("Return to Superuser") === tr(l, "Return to Superuser"));
}
setUiLang("en");
check("English returns source text", tx("Return to Superuser") === "Return to Superuser" && tr("en", "Clocked In") === "Clocked In");
check("English Add New User returns source text", tr("en", "Add New User") === "Add New User" && tx("Add New User") === "Add New User");
for (const l of NON_EN) {
  const translated = tr(l, "Add New User");
  check(l + " translates Add New User", translated !== "Add New User" && String(translated || "").trim().length > 0, translated);
}
check("English Edit Staff returns source text", tr("en", "Edit Staff") === "Edit Staff" && tx("Edit Staff") === "Edit Staff");
for (const l of NON_EN) {
  const translated = tr(l, "Edit Staff");
  check(l + " translates Edit Staff", translated !== "Edit Staff" && String(translated || "").trim().length > 0, translated);
  check(l + " translates Edit", tr(l, "Edit") !== "Edit" && String(tr(l, "Edit") || "").trim().length > 0, tr(l, "Edit"));
  check(l + " translates Invite via WhatsApp", tr(l, "Invite via WhatsApp") !== "Invite via WhatsApp" && String(tr(l, "Invite via WhatsApp") || "").trim().length > 0, tr(l, "Invite via WhatsApp"));
  check(l + " translates Install MyOA App", tr(l, "Install MyOA App") !== "Install MyOA App" && String(tr(l, "Install MyOA App") || "").trim().length > 0, tr(l, "Install MyOA App"));
}
check("no hardcoded JSX text remains outside i18n", hardcoded.length === 0, "count=" + hardcoded.length + " " + hardcoded.slice(0, 10).join(" | "));

const strayAbbrev = [];
for (const f of files) {
  const src = fs.readFileSync(f, "utf8");
  const rel = path.relative(webSrc, f);
  const re = /\b(FMU|MU)\b/g;
  let m;
  while ((m = re.exec(src))) strayAbbrev.push(rel + ":" + src.slice(0, m.index).split("\n").length);
}
check("no stray FMU or standalone housekeeping MU remain in web/src", strayAbbrev.length === 0, strayAbbrev.slice(0, 12).join(" | "));

for (const f of failures) console.log("FAIL", f);
console.log("i18n-completeness: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
