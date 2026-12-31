export function normalizeWhatsAppPhone(raw: string): string {
  const digits = String(raw || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("0")) return "60" + digits.slice(1);
  return digits;
}

export function staffSetupUrl(origin: string, kind: "invite" | "reset", token: string): string {
  const base = String(origin || "").replace(/\/$/, "");
  const path = "/?" + kind + "=" + encodeURIComponent(token);
  return base ? base + path : path;
}

export function buildWhatsAppInviteUrl(phone: string, message: string): string {
  const wa = normalizeWhatsAppPhone(phone);
  if (!wa) return "";
  return "https://wa.me/" + wa + "?text=" + encodeURIComponent(message);
}

export function buildStaffInviteMessage(greetingName: string, setupUrl: string, note: string): string {
  const name = String(greetingName || "").trim() || "there";
  return "Hi " + name + ",\nYour one-time MyOA setup/login link: " + setupUrl + "\n" + note;
}

export function pageOrigin(): string {
  if (typeof window === "undefined" || !window.location) return "";
  if (window.location.protocol === "http:" || window.location.protocol === "https:") {
    return window.location.origin;
  }
  return "";
}
