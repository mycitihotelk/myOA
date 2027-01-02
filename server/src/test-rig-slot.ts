const SLOT_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

export function isValidSlotId(slotId: string): boolean {
  return SLOT_ID_RE.test(slotId);
}

export function slotCookieName(slotId: string): string {
  return "myoa_session_" + slotId;
}

export type SlotParseResult =
  | { kind: "slot"; slotId: string; rest: string }
  | { kind: "malformed" }
  | { kind: "invalid" }
  | { kind: "none" };

export function parseSlotPath(pathname: string): SlotParseResult {
  if (pathname === "/slot" || pathname === "/slot/") {
    return { kind: "invalid" };
  }
  if (!pathname.startsWith("/slot/")) {
    return { kind: "none" };
  }
  const match = pathname.match(/^\/slot\/([^/]+)(\/.*)?$/);
  if (!match) {
    return { kind: "invalid" };
  }
  let slotId = "";
  try {
    slotId = decodeURIComponent(match[1] || "");
  } catch (err) {
    console.error("test_rig.slot_decode_failed", match[1] || "", err instanceof Error ? err.message : String(err));
    return { kind: "malformed" };
  }
  if (!isValidSlotId(slotId)) {
    return { kind: "invalid" };
  }
  const rest = match[2] && match[2].length > 0 ? match[2] : "/";
  return { kind: "slot", slotId, rest };
}

export function rewriteCookieHeaderForSlot(cookieHeader: string, slotId: string): string {
  const wanted = slotCookieName(slotId);
  const kept: string[] = [];
  let slotToken = "";
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    const key = eq === -1 ? trimmed : trimmed.slice(0, eq);
    const value = eq === -1 ? "" : trimmed.slice(eq + 1);
    if (key === wanted) {
      slotToken = value;
      continue;
    }
    if (key === "myoa_session" || key.startsWith("myoa_session_")) {
      continue;
    }
    kept.push(trimmed);
  }
  if (slotToken) kept.push("myoa_session=" + slotToken);
  return kept.join("; ");
}

export function rewriteSetCookieForSlot(setCookie: string, slotId: string | null): string {
  if (!slotId) return setCookie;
  const slotName = slotCookieName(slotId);
  let out = setCookie.replace(/^myoa_session=/i, slotName + "=");
  if (/;\s*Path=/i.test(out)) {
    out = out.replace(/;\s*Path=\/[^;]*/i, "; Path=/slot/" + slotId);
  } else {
    out += "; Path=/slot/" + slotId;
  }
  return out;
}

export function collectSetCookies(headers: Headers): string[] {
  const getter = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof getter === "function") {
    return getter.call(headers);
  }
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

export function injectSlotHtml(html: string, slotId: string): string {
  const boot = "<script>window.__MYOA_API_BASE__=" + JSON.stringify("/slot/" + slotId) + ";window.__MYOA_SLOT_HOTEL_GEO__={lat:3.151217,lng:101.696186,accuracyM:10};</script>";
  if (html.includes("<script src=\"/app.js\">")) {
    return html.replace("<script src=\"/app.js\">", boot + "<script src=\"/app.js\">");
  }
  if (html.includes("<script src='/app.js'>")) {
    return html.replace("<script src='/app.js'>", boot + "<script src='/app.js'>");
  }
  return boot + html;
}
