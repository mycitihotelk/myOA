import { ApiError, type SqlDatabase } from "./db.ts";

export interface HotelWifiState {
  ips: string[];
  lastSyncAt: string | null;
  syncedIp: string | null;
}

function parseIpv4(ip: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p <= 255) ? parts : null;
}

function parseIpv6(ip: string): number[] | null {
  if (!ip.includes(":") || !/^[0-9a-f:.]+$/i.test(ip)) return null;
  try {
    const host = new URL("http://[" + ip + "]/").hostname.slice(1, -1);
    const [head, tail] = host.split("::");
    const a = head ? head.split(":") : [];
    const b = tail ? tail.split(":") : [];
    const groups = tail === undefined ? a : [...a, ...Array(8 - a.length - b.length).fill("0"), ...b];
    return groups.length === 8 ? groups.map((g) => parseInt(g, 16)) : null;
  } catch {
    return null;
  }
}

/** Canonical public IP string, or null for invalid, private, loopback, link-local or unspecified addresses. */
export function normalizePublicIp(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const ip = raw.trim().toLowerCase();
  const v4 = parseIpv4(ip);
  if (v4) {
    const [a, b] = v4;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return null;
    if (a === 172 && b >= 16 && b <= 31) return null;
    if (a === 192 && b === 168) return null;
    if (a === 169 && b === 254) return null;
    if (a === 100 && b >= 64 && b <= 127) return null;
    return v4.join(".");
  }
  const g = parseIpv6(ip);
  if (!g) return null;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    return normalizePublicIp([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255].join("."));
  }
  if (g.slice(0, 7).every((x) => x === 0) && g[7] <= 1) return null;
  if ((g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xff00) === 0xff00) return null;
  return new URL("http://[" + ip + "]/").hostname.slice(1, -1);
}

/** IPv4 matches exactly; IPv6 matches on the /64 LAN prefix so per-device privacy addresses still match. */
export function matchesHotelIp(ip: string | null | undefined, hotelIps: string[]): boolean {
  const cur = normalizePublicIp(ip);
  if (!cur) return false;
  const cur6 = parseIpv6(cur);
  return hotelIps.some((h) => {
    if (h === cur) return true;
    const h6 = cur6 ? parseIpv6(h) : null;
    return !!h6 && cur6!.slice(0, 4).every((x, i) => x === h6[i]);
  });
}

export function validateHotelIpList(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 20) {
    throw new ApiError(400, "INVALID_SETTING", "hotel_wifi_ips must be a list of up to 20 public IP addresses.");
  }
  const out: string[] = [];
  for (const raw of value) {
    const ip = normalizePublicIp(raw);
    if (!ip) throw new ApiError(400, "INVALID_PUBLIC_IP", "'" + String(raw) + "' is not a valid public IP address. Private or LAN addresses cannot be used.");
    if (!out.includes(ip)) out.push(ip);
  }
  return out;
}

export async function getHotelWifi(db: SqlDatabase): Promise<HotelWifiState> {
  const rows = await db.all<{ key: string; value_json: string }>(
    "SELECT key, value_json FROM settings WHERE key IN ('hotel_wifi_ips', 'hotel_wifi_last_sync_at', 'hotel_wifi_synced_ip')",
  );
  const map = new Map<string, unknown>();
  for (const r of rows) {
    try { map.set(r.key, JSON.parse(r.value_json)); } catch { /* ignore malformed */ }
  }
  const raw = map.get("hotel_wifi_ips");
  const ips = Array.isArray(raw) ? raw.map(normalizePublicIp).filter((x): x is string => !!x) : [];
  const last = map.get("hotel_wifi_last_sync_at");
  return { ips, lastSyncAt: typeof last === "string" ? last : null, syncedIp: normalizePublicIp(map.get("hotel_wifi_synced_ip")) };
}

/** Replaces the previously synced hotel IP, keeping any extra IPs an Admin added by hand. */
export async function syncHotelIp(db: SqlDatabase, requestIp: string | null, now = new Date()) {
  const ip = normalizePublicIp(requestIp);
  if (!ip) throw new ApiError(400, "INVALID_PUBLIC_IP", "Hotel Wi-Fi sync requires a valid public IP address.");
  const state = await getHotelWifi(db);
  if (state.syncedIp === ip && state.ips.includes(ip)) {
    return { ip, changed: false, hotelWifiIps: state.ips, lastSyncAt: state.lastSyncAt };
  }
  const next = [ip, ...state.ips.filter((x) => x !== ip && x !== state.syncedIp)];
  const nowIso = now.toISOString();
  const upsert = (key: string, value: unknown) => ({
    sql: "INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES (?, ?, NULL, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = NULL, updated_at = excluded.updated_at",
    params: [key, JSON.stringify(value), nowIso],
  });
  await db.batch([upsert("hotel_wifi_ips", next), upsert("hotel_wifi_synced_ip", ip), upsert("hotel_wifi_last_sync_at", nowIso)]);
  return { ip, changed: true, hotelWifiIps: next, lastSyncAt: nowIso };
}
