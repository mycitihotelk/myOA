const SLOT_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

export function isValidSlotId(slotId: string): boolean {
  return SLOT_ID_RE.test(slotId);
}

export function slotCookieName(slotId: string): string {
  return "myoa_session_" + slotId;
}

export function parseSlotPath(pathname: string): { slotId: string; rest: string } | { malformed: true } | null {
  const match = pathname.match(/^\/slot\/([^/]+)(\/.*)?$/);
  if (!match) return null;
  let slotId = "";
  try {
    slotId = decodeURIComponent(match[1] || "");
  } catch (err) {
    console.error("test_rig.slot_decode_failed", match[1] || "", err instanceof Error ? err.message : String(err));
    return { malformed: true };
  }
  if (!isValidSlotId(slotId)) return null;
  const rest = match[2] && match[2].length > 0 ? match[2] : "/";
  return { slotId, rest };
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

export function rewriteSetCookieForLocalHttp(setCookie: string, slotId: string | null): string {
  let out = setCookie.replace(/;\s*Secure/gi, "");
  if (!slotId) return out;
  const slotName = slotCookieName(slotId);
  out = out.replace(/^myoa_session=/i, slotName + "=");
  if (/;\s*Path=/i.test(out)) {
    out = out.replace(/;\s*Path=\/[^;]*/i, "; Path=/slot/" + slotId);
  } else {
    out += "; Path=/slot/" + slotId;
  }
  return out;
}

export function collectSetCookies(headers: Headers): string[] {
  if (typeof headers.getSetCookie === "function") {
    return headers.getSetCookie();
  }
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}
