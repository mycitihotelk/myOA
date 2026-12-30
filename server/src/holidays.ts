import { appendAuditLog } from "./audit-log.ts";
import { ApiError, isValidIsoDate, type SqlDatabase } from "./db.ts";
import { hasRole, isAdminLike } from "./rbac.ts";
import { MALAYSIA_NATIONAL_HOLIDAYS, type MalaysiaHoliday, type SessionUser } from "./types.ts";

export interface NationalHolidayRow {
  date: string;
  name: string;
  state: string;
  source: string;
}

export type HolidayMap = Map<string, MalaysiaHoliday>;

/**
 * National holidays live in myoa-db (national_holidays). The static list is only a fallback
 * for a database where the table has not been created yet.
 */
export async function loadHolidayMap(db: SqlDatabase): Promise<HolidayMap> {
  const map: HolidayMap = new Map();
  try {
    const rows = await db.all<NationalHolidayRow>("SELECT date, name, state, source FROM national_holidays ORDER BY date ASC");
    for (const r of rows) map.set(r.date, { date: r.date, name: r.name });
    return map;
  } catch (err) {
    if (!/no such table/i.test(String((err as Error)?.message ?? err))) throw err;
    for (const h of MALAYSIA_NATIONAL_HOLIDAYS) map.set(h.date, { ...h });
    return map;
  }
}

export async function listNationalHolidays(db: SqlDatabase): Promise<Array<MalaysiaHoliday & { state: string }>> {
  try {
    const rows = await db.all<NationalHolidayRow>("SELECT date, name, state, source FROM national_holidays ORDER BY date ASC");
    return rows.map((r) => ({ date: r.date, name: r.name, state: r.state || "National" }));
  } catch (err) {
    if (!/no such table/i.test(String((err as Error)?.message ?? err))) throw err;
    return MALAYSIA_NATIONAL_HOLIDAYS.map((h) => ({ ...h, state: "National" }));
  }
}

function assertCanEditHolidays(actor: SessionUser): void {
  if (!isAdminLike(actor) && !hasRole(actor, "hr")) {
    throw new ApiError(403, "FORBIDDEN", "Only HR, Admin, or Superuser can edit Malaysia National Holidays.");
  }
}

export async function upsertNationalHoliday(
  db: SqlDatabase,
  actor: SessionUser,
  input: { date: string; name: string; state?: string },
  now = new Date(),
): Promise<MalaysiaHoliday & { state: string }> {
  assertCanEditHolidays(actor);
  const date = String(input.date ?? "").trim();
  const name = String(input.name ?? "").trim();
  if (!isValidIsoDate(date)) throw new ApiError(400, "INVALID_DATE", "Holiday date must be a valid YYYY-MM-DD.");
  if (!name || name.length > 120) throw new ApiError(400, "INVALID_NAME", "Holiday name is required (max 120 characters).");
  const state = String(input.state ?? "National").trim() || "National";
  const nowIso = now.toISOString();
  await db.run(
    `INSERT INTO national_holidays (date, name, state, source, created_at, updated_at)
     VALUES (?, ?, ?, 'manual', ?, ?)
     ON CONFLICT(date) DO UPDATE SET name = excluded.name, state = excluded.state, updated_at = excluded.updated_at`,
    [date, name, state, nowIso, nowIso],
  );
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "holiday.upsert",
    entityType: "national_holiday",
    entityId: date,
    details: { date, name, state },
    at: nowIso,
  });
  return { date, name, state };
}

export async function deleteNationalHoliday(
  db: SqlDatabase,
  actor: SessionUser,
  date: string,
  now = new Date(),
): Promise<{ deleted: boolean; date: string }> {
  assertCanEditHolidays(actor);
  if (!isValidIsoDate(date)) throw new ApiError(400, "INVALID_DATE", "Holiday date must be a valid YYYY-MM-DD.");
  const res = await db.run("DELETE FROM national_holidays WHERE date = ?", [date]);
  if (!res.changes) throw new ApiError(404, "HOLIDAY_NOT_FOUND", "Holiday not found.");
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "holiday.delete",
    entityType: "national_holiday",
    entityId: date,
    details: { date },
    at: now.toISOString(),
  });
  return { deleted: true, date };
}

/**
 * GR-98: edit an existing national holiday in place. national_holidays is keyed by date,
 * so changing the date updates the primary key of the same row (no duplicate left behind).
 * If another holiday already uses the new date, the edit is rejected (409) instead of overwriting it.
 */
export async function updateNationalHoliday(
  db: SqlDatabase,
  actor: SessionUser,
  originalDate: string,
  input: { date?: string; name?: string; state?: string },
  now = new Date(),
): Promise<MalaysiaHoliday & { state: string; previousDate: string }> {
  assertCanEditHolidays(actor);
  const from = String(originalDate ?? "").trim();
  if (!isValidIsoDate(from)) throw new ApiError(400, "INVALID_DATE", "Holiday date must be a valid YYYY-MM-DD.");
  const existing = await db.first<NationalHolidayRow>("SELECT date, name, state, source FROM national_holidays WHERE date = ?", [from]);
  if (!existing) throw new ApiError(404, "HOLIDAY_NOT_FOUND", "Holiday not found.");
  const date = input.date === undefined ? from : String(input.date ?? "").trim();
  const name = input.name === undefined ? existing.name : String(input.name ?? "").trim();
  if (!isValidIsoDate(date)) throw new ApiError(400, "INVALID_DATE", "Holiday date must be a valid YYYY-MM-DD.");
  if (!name || name.length > 120) throw new ApiError(400, "INVALID_NAME", "Holiday name is required (max 120 characters).");
  const state = input.state === undefined ? (existing.state || "National") : (String(input.state ?? "").trim() || "National");
  if (date !== from) {
    const clash = await db.first<{ date: string }>("SELECT date FROM national_holidays WHERE date = ?", [date]);
    if (clash) throw new ApiError(409, "HOLIDAY_DATE_EXISTS", "Another public holiday is already listed on " + date + ".");
  }
  const nowIso = now.toISOString();
  try {
    const upd = await db.run("UPDATE national_holidays SET date = ?, name = ?, state = ?, updated_at = ? WHERE date = ?", [date, name, state, nowIso, from]);
    if (upd.changes !== 1) throw new ApiError(404, "HOLIDAY_NOT_FOUND", "Holiday was deleted concurrently.");
  } catch (err) {
    if (/UNIQUE|PRIMARY KEY/i.test(String((err as Error)?.message ?? err))) {
      throw new ApiError(409, "HOLIDAY_DATE_EXISTS", "Another public holiday is already listed on " + date + ".");
    }
    throw err;
  }
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "holiday.update",
    entityType: "national_holiday",
    entityId: date,
    details: { previousDate: from, date, name, state },
    at: nowIso,
  });
  return { date, name, state, previousDate: from };
}
