import { ApiError, type SqlDatabase } from "./db.ts";

export const SHIFT_EXTRAS_KEY = "shift_extras";
export const PUSH_SUBSCRIPTIONS_KEY = "push_subscriptions";
export const INTERNAL_SETTING_KEYS = [SHIFT_EXTRAS_KEY, PUSH_SUBSCRIPTIONS_KEY] as const;

export const SHIFT_COLOR_PALETTE = ["#dbeafe", "#dcfce7", "#fef3c7", "#fee2e2", "#eef2f7", "#ede9fe"] as const;

export interface ShiftExtras {
  halfDay: boolean;
  nightAllowance: boolean;
  color: string;
}

export interface PushSubscriptionRecord {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  updatedAt: string;
}

export async function readSettingJson<T>(db: SqlDatabase, key: string, fallback: T): Promise<T> {
  const row = await db.first<{ value_json: string }>("SELECT value_json FROM settings WHERE key = ?", [key]);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value_json) as T;
  } catch (err) {
    console.error("settings.parse_failed", key, err instanceof Error ? err.message : String(err));
    return fallback;
  }
}

export async function writeSettingJson(
  db: SqlDatabase,
  key: string,
  value: unknown,
  actorUid: string,
  now: Date,
): Promise<void> {
  const written = await db.run(
    `INSERT INTO settings (key, value_json, updated_by, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    [key, JSON.stringify(value), actorUid, now.toISOString()],
  );
  if (written.changes < 1) {
    console.error("settings.write_noop", key);
    throw new Error("Failed to write setting " + key);
  }
}

export function isShiftColor(value: unknown): value is string {
  return typeof value === "string" && (SHIFT_COLOR_PALETTE as readonly string[]).includes(value);
}

export function paidHoursFromShift(startTime: string, endTime: string, overnight: boolean, breakMinutes: number): number {
  const [sh, sm] = String(startTime || "00:00").split(":").map(Number);
  const [eh, em] = String(endTime || "00:00").split(":").map(Number);
  if (![sh, sm, eh, em].every((n) => Number.isFinite(n))) return 0;
  const startMin = sh * 60 + sm;
  const endMin = eh * 60 + em;
  const overnightFlag = overnight || endTime < startTime;
  const duration = overnightFlag ? 24 * 60 - startMin + endMin : endMin - startMin;
  const paid = Math.max(0, duration - (Number(breakMinutes) || 0));
  return Math.round((paid / 60) * 100) / 100;
}

export async function shiftsHaveExtraColumns(db: SqlDatabase): Promise<boolean> {
  try {
    const cols = await db.all<{ name: string }>("PRAGMA table_info(shifts)");
    const names = new Set(cols.map((c) => String(c.name)));
    return names.has("half_day") && names.has("night_allowance") && names.has("color");
  } catch (err) {
    console.error("shifts.extra_columns_check_failed", err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function normalizeShiftExtras(raw: Partial<ShiftExtras> | undefined, existing?: ShiftExtras): ShiftExtras {
  const halfDay = raw?.halfDay === undefined ? Boolean(existing?.halfDay) : Boolean(raw.halfDay);
  const nightAllowance = raw?.nightAllowance === undefined ? Boolean(existing?.nightAllowance) : Boolean(raw.nightAllowance);
  const colorRaw = raw?.color === undefined ? existing?.color : raw.color;
  const color = colorRaw && isShiftColor(colorRaw) ? colorRaw : existing?.color && isShiftColor(existing.color) ? existing.color : SHIFT_COLOR_PALETTE[0];
  if (raw?.color !== undefined && raw.color !== "" && !isShiftColor(raw.color)) {
    throw new ApiError(400, "INVALID_SHIFT_COLOR", "Shift colour must be one of the existing MyOA palette colours.");
  }
  return { halfDay, nightAllowance, color };
}

export async function loadShiftExtrasMap(db: SqlDatabase): Promise<Record<string, ShiftExtras>> {
  const stored = await readSettingJson<Record<string, ShiftExtras>>(db, SHIFT_EXTRAS_KEY, {});
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) {
    console.error("shift_extras.invalid_shape");
    return {};
  }
  return stored;
}

export async function saveShiftExtras(
  db: SqlDatabase,
  code: string,
  extras: ShiftExtras,
  actorUid: string,
  now: Date,
): Promise<void> {
  const map = await loadShiftExtrasMap(db);
  map[code] = extras;
  await writeSettingJson(db, SHIFT_EXTRAS_KEY, map, actorUid, now);
  const verify = await loadShiftExtrasMap(db);
  const saved = verify[code];
  if (!saved || saved.halfDay !== extras.halfDay || saved.nightAllowance !== extras.nightAllowance || saved.color !== extras.color) {
    console.error("shift_extras.verify_failed", code);
    throw new Error("Failed to persist shift extras for " + code);
  }
}

export async function loadPushSubscriptions(db: SqlDatabase): Promise<Record<string, PushSubscriptionRecord>> {
  const stored = await readSettingJson<Record<string, PushSubscriptionRecord>>(db, PUSH_SUBSCRIPTIONS_KEY, {});
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) {
    console.error("push_subscriptions.invalid_shape");
    return {};
  }
  return stored;
}

export function parsePushSubscription(raw: Record<string, unknown>): { endpoint: string; keys: { p256dh: string; auth: string } } {
  const endpoint = String(raw.endpoint ?? "").trim();
  const keysRaw = raw.keys && typeof raw.keys === "object" && !Array.isArray(raw.keys) ? (raw.keys as Record<string, unknown>) : {};
  const p256dh = String(keysRaw.p256dh ?? raw.p256dh ?? "").trim();
  const auth = String(keysRaw.auth ?? raw.auth ?? "").trim();
  if (!endpoint || !/^https:\/\//i.test(endpoint)) {
    throw new ApiError(400, "INVALID_PUSH_SUBSCRIPTION", "Push subscription endpoint must be an https URL.");
  }
  if (!p256dh || !auth) {
    throw new ApiError(400, "INVALID_PUSH_SUBSCRIPTION", "Push subscription keys p256dh and auth are required.");
  }
  return { endpoint, keys: { p256dh, auth } };
}

export async function savePushSubscription(
  db: SqlDatabase,
  uid: string,
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  now: Date,
): Promise<PushSubscriptionRecord> {
  const map = await loadPushSubscriptions(db);
  const record: PushSubscriptionRecord = { ...subscription, updatedAt: now.toISOString() };
  map[uid] = record;
  await writeSettingJson(db, PUSH_SUBSCRIPTIONS_KEY, map, uid, now);
  const verify = await loadPushSubscriptions(db);
  if (!verify[uid] || verify[uid].endpoint !== subscription.endpoint) {
    console.error("push_subscriptions.verify_failed", uid);
    throw new Error("Failed to persist push subscription");
  }
  return record;
}

export async function deletePushSubscription(db: SqlDatabase, uid: string, now: Date): Promise<{ deleted: boolean }> {
  const map = await loadPushSubscriptions(db);
  if (!map[uid]) {
    console.error("push_subscriptions.delete_missing", uid);
    return { deleted: false };
  }
  delete map[uid];
  await writeSettingJson(db, PUSH_SUBSCRIPTIONS_KEY, map, uid, now);
  const verify = await loadPushSubscriptions(db);
  if (verify[uid]) {
    console.error("push_subscriptions.delete_verify_failed", uid);
    throw new Error("Failed to delete push subscription");
  }
  return { deleted: true };
}

export function stripInternalSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const out = { ...settings };
  for (const key of INTERNAL_SETTING_KEYS) delete out[key];
  return out;
}
