import { appendAuditLog } from "./audit-log.ts";
import { getHotelWifi, matchesHotelIp } from "./hotel-wifi.ts";
import { addDays, ApiError, isValidHhMm, klDateTimeToUtc, klParts, type SqlDatabase } from "./db.ts";
import { canAccessDepartment, canEditAttendance, isNonStaff } from "./rbac.ts";
import { assertDateNotLocked, isDateLocked, resolveEffectiveDay, type ShiftRow } from "./rosters.ts";
import type { SessionUser, UserRecord } from "./types.ts";
import { hkClockOutAvailable, isHousekeepingAttendant } from "./hk-shift-window.ts";

/** MyCiti Hotel KL exact coordinates. */
export const HOTEL_LAT = 3.151217;
export const HOTEL_LNG = 101.696186;
export const DEFAULT_GEOFENCE_M = 120;
export const DEFAULT_LATE_GRACE_MINUTES = 10;
export const DEFAULT_MAX_DAILY_HOURS = 12;
export const MAX_ACCURACY_M = 150;
export const WIFI_INDOOR_RADIUS_M = 250;
export const WIFI_MAX_ACCURACY_M = 500;
export const MAX_JUMP_KMH = 120;
export const AUTO_CLOSE_HOURS = 16;
export const SHIFT_CLOCK_IN_LEAD_MS = 2 * 60 * 60 * 1000;

export interface GeoPayload {
  lat?: number | null;
  lng?: number | null;
  accuracyM?: number | null;
  isMocked?: boolean;
}

export interface LedgerRow {
  id: string;
  uid: string;
  work_date: string;
  day_type: string;
  shift_code: string | null;
  shift_start: string | null;
  shift_end: string | null;
  break_minutes: number;
  clock_in_at: string | null;
  clock_in_time: string | null;
  clock_in_lat: number | null;
  clock_in_lng: number | null;
  clock_in_distance_m: number | null;
  clock_in_accuracy_m: number | null;
  clock_in_flags: string;
  clock_out_at: string | null;
  clock_out_time: string | null;
  clock_out_lat: number | null;
  clock_out_lng: number | null;
  clock_out_distance_m: number | null;
  clock_out_accuracy_m: number | null;
  clock_out_flags: string;
  gps_flagged: number;
  review_required: number;
  auto_closed: number;
  late_minutes: number;
  early_out_minutes: number;
  normal_shift_hours: number;
  verified_ot_hours: number;
  ot_multiplier: number;
  excused: number;
  adjusted_by: string | null;
  adjusted_reason: string | null;
  early_out_reason?: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export function haversineMetres(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

export function parseHhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export async function getLateGraceMinutes(db: SqlDatabase): Promise<number> {
  const row = await db.first<{ value_json: string }>(
    "SELECT value_json FROM settings WHERE key = 'late_grace_minutes'",
  );
  if (!row) return DEFAULT_LATE_GRACE_MINUTES;
  const parsed = Number(JSON.parse(row.value_json));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_LATE_GRACE_MINUTES;
}

export async function getGeofenceRadiusM(db: SqlDatabase): Promise<number> {
  const row = await db.first<{ value_json: string }>(
    "SELECT value_json FROM settings WHERE key = 'geofence_radius_m'",
  );
  if (!row) return DEFAULT_GEOFENCE_M;
  const parsed = Number(JSON.parse(row.value_json));
  return Number.isFinite(parsed) && parsed >= 10 ? parsed : DEFAULT_GEOFENCE_M;
}

export async function getMaxDailyHours(db: SqlDatabase): Promise<number> {
  const row = await db.first<{ value_json: string }>(
    "SELECT value_json FROM settings WHERE key = 'max_daily_hours'",
  );
  if (!row) return DEFAULT_MAX_DAILY_HOURS;
  const parsed = Number(JSON.parse(row.value_json));
  return Number.isFinite(parsed) && parsed >= 8 ? parsed : DEFAULT_MAX_DAILY_HOURS;
}

export function otMultiplierForDayType(dayType: string): number {
  if (dayType === "PH") return 3.0;
  if (dayType === "R") return 2.0;
  return 1.5;
}

export interface GeoCheckResult {
  allowed: boolean;
  flagged: boolean;
  distanceM: number | null;
  accuracyM: number | null;
  flags: string[];
  failureCode?: string;
  failureMessage?: string;
}

/**
 * Q6 = B: GPS within configured geofence radius (default 120m);
 * failed, missing, mocked, inaccurate, or outside-radius readings are STILL saved
 * AND explicitly flagged (gps_flagged=1, review_required=1) + logged to clock_failures for HOD review.
 */
export async function verifyLocationForPunch(
  db: SqlDatabase,
  user: UserRecord,
  action: "in" | "out" | "ot_in" | "ot_out",
  geo: GeoPayload,
  now: Date,
  requestIp: string | null = null,
): Promise<GeoCheckResult> {
  const safeGeo = geo ?? {};
  const flags: string[] = [];
  const wifi = await getHotelWifi(db);
  const wifiActive = wifi.ips.length > 0;
  const onWifi = wifiActive && matchesHotelIp(requestIp, wifi.ips);
  if (wifiActive) flags.push(onWifi ? "on_hotel_wifi" : "not_on_hotel_wifi");
  if (user.anywhere === 1) {
    flags.push("anywhere_exempt");
    const distanceM =
      typeof safeGeo.lat === "number" && typeof safeGeo.lng === "number"
        ? haversineMetres(safeGeo.lat, safeGeo.lng, HOTEL_LAT, HOTEL_LNG)
        : null;
    return { allowed: true, flagged: false, distanceM, accuracyM: safeGeo.accuracyM ?? null, flags };
  }

  const configuredRadius = await getGeofenceRadiusM(db);
  const radiusM = onWifi ? Math.max(configuredRadius, WIFI_INDOOR_RADIUS_M) : configuredRadius;
  const maxAccuracy = onWifi ? WIFI_MAX_ACCURACY_M : MAX_ACCURACY_M;
  const logFailure = async (reasonCode: string, reasonMessage: string, distanceM: number | null) => {
    await db.run(
      `INSERT INTO clock_failures
        (id, uid, action, attempted_at, lat, lng, accuracy_m, distance_m, reason_code, reason_message, flags_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        user.uid,
        action,
        now.toISOString(),
        safeGeo.lat ?? null,
        safeGeo.lng ?? null,
        safeGeo.accuracyM ?? null,
        distanceM,
        reasonCode,
        reasonMessage,
        JSON.stringify(flags),
      ],
    );
  };

  const offWifi = wifiActive && !onWifi;
  const wifiMessage = "Punch was not made on the Hotel Wi-Fi network; saved and flagged for HOD review.";
  if (offWifi) {
    const hasFix = typeof safeGeo.lat === "number" && typeof safeGeo.lng === "number" && Number.isFinite(safeGeo.lat) && Number.isFinite(safeGeo.lng);
    await logFailure("NOT_ON_HOTEL_WIFI", wifiMessage, hasFix ? haversineMetres(safeGeo.lat!, safeGeo.lng!, HOTEL_LAT, HOTEL_LNG) : null);
  }

  if (
    typeof safeGeo.lat !== "number" ||
    typeof safeGeo.lng !== "number" ||
    !Number.isFinite(safeGeo.lat) ||
    !Number.isFinite(safeGeo.lng)
  ) {
    flags.push("gps_missing", "gps_review_required");
    await logFailure("GPS_REQUIRED", "GPS coordinates unavailable; saved and flagged for HOD review.", null);
    return {
      allowed: true,
      flagged: true,
      distanceM: null,
      accuracyM: null,
      flags,
      failureCode: "GPS_REQUIRED",
      failureMessage: "GPS coordinates unavailable; saved and flagged for HOD review.",
    };
  }

  const distanceM = haversineMetres(safeGeo.lat, safeGeo.lng, HOTEL_LAT, HOTEL_LNG);
  const accuracyM = typeof safeGeo.accuracyM === "number" && Number.isFinite(safeGeo.accuracyM)
    ? safeGeo.accuracyM
    : null;

  let failureCode: string | undefined;
  let failureMessage: string | undefined;

  if (safeGeo.isMocked === true) {
    flags.push("suspected_fake_gps", "mock_provider");
    failureCode = "FAKE_GPS";
    failureMessage = "Mocked/spoofed GPS location detected; flagged for HOD review.";
  }

  if (accuracyM === null) {
    flags.push("missing_gps_accuracy");
    if (!failureCode) {
      failureCode = "MISSING_GPS_ACCURACY";
      failureMessage = "GPS accuracy reading missing; flagged for HOD review.";
    }
  } else if (accuracyM <= 0 || accuracyM > maxAccuracy) {
    flags.push("suspected_fake_gps", "bad_accuracy");
    if (!failureCode) {
      failureCode = "BAD_GPS_ACCURACY";
      failureMessage = `GPS accuracy (${accuracyM}m) is outside acceptable bounds; flagged for HOD review.`;
    }
  }

  // Check impossible speed jump from previous punch
  const lastPunch = await db.first<{ clock_in_lat: number | null; clock_in_lng: number | null; clock_in_at: string | null }>(
    `SELECT clock_in_lat, clock_in_lng, clock_in_at FROM attendance_daily_ledger
     WHERE uid = ? AND clock_in_at IS NOT NULL ORDER BY clock_in_at DESC LIMIT 1`,
    [user.uid],
  );
  if (lastPunch?.clock_in_lat != null && lastPunch.clock_in_lng != null && lastPunch.clock_in_at) {
    const dtHours = (now.getTime() - new Date(lastPunch.clock_in_at).getTime()) / 3600_000;
    if (dtHours > 0 && dtHours < 2) {
      const jumpM = haversineMetres(lastPunch.clock_in_lat, lastPunch.clock_in_lng, safeGeo.lat, safeGeo.lng);
      const speedKmh = (jumpM / 1000) / dtHours;
      if (speedKmh > MAX_JUMP_KMH && jumpM > 1000) {
        flags.push("suspected_fake_gps", "impossible_jump");
        if (!failureCode) {
          failureCode = "FAKE_GPS_JUMP";
          failureMessage = `Impossible GPS jump detected (${Math.round(speedKmh)} km/h); flagged for HOD review.`;
        }
      }
    }
  }

  // Geofence check using configured Settings radius (default 120m)
  if (distanceM > radiusM) {
    flags.push("outside_geofence");
    if (!failureCode) {
      failureCode = "OUTSIDE_GEOFENCE";
      failureMessage = `Outside ${radiusM}m hotel geofence (${distanceM}m away); flagged for HOD review.`;
    }
  }

  if (offWifi && !failureCode) {
    flags.push("gps_review_required");
    return { allowed: true, flagged: true, distanceM, accuracyM, flags, failureCode: "NOT_ON_HOTEL_WIFI", failureMessage: wifiMessage };
  }

  if (failureCode && failureMessage) {
    if (!flags.includes("gps_review_required")) flags.push("gps_review_required");
    await logFailure(failureCode, failureMessage, distanceM);
    return {
      allowed: true,
      flagged: true,
      distanceM,
      accuracyM,
      flags,
      failureCode,
      failureMessage,
    };
  }

  if (!onWifi && distanceM > Math.round(radiusM * 0.67)) {
    flags.push("near_geofence_edge");
  }
  return { allowed: true, flagged: false, distanceM, accuracyM, flags };
}

/**
 * Record clock-in or clock-out with:
 * - Non-staff rejection (Admin & Superuser cannot clock in/out)
 * - Attendance start-date & approved full-day leave checks
 * - Q6=B: Configured geofence + doubtful/failed GPS saved & flagged for HOD review
 * - Overnight clock-out past midnight (automatically closes yesterday's open punch)
 * - Shift-bounded normal hours & Q9 daily-hours review flag
 */
export async function recordClockPunch(
  db: SqlDatabase,
  actor: SessionUser,
  input: { action: "in" | "out"; geo: GeoPayload; earlyOutReason?: string; requestIp?: string | null },
  now = new Date(),
): Promise<{
  ledger: LedgerRow;
  workDate: string;
  overnightClosed: boolean;
  flags: string[];
  gpsFlagged: boolean;
  reviewRequired: boolean;
}> {
  if (input.action !== "in" && input.action !== "out") {
    throw new ApiError(400, "INVALID_ACTION", "Action must be 'in' or 'out'.");
  }
  if (isNonStaff(actor.role)) {
    throw new ApiError(403, "NON_STAFF_CANNOT_CLOCK", "Admin and Superuser accounts are non-staff and cannot clock in or out.");
  }

  const user = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [actor.uid]);
  if (!user || user.active !== 1) {
    throw new ApiError(403, "ACCOUNT_INACTIVE", "Inactive account cannot clock in/out.");
  }

  const kl = klParts(now);
  const today = kl.date;
  const yesterday = addDays(today, -1);

  if (user.resign_date && today > user.resign_date) {
    throw new ApiError(403, "ACCOUNT_RESIGNED", "Past resignation cutoff date.");
  }
  if (user.attendance_starts_from && today < user.attendance_starts_from) {
    throw new ApiError(403, "BEFORE_ATTENDANCE_START", `Attendance starts on ${user.attendance_starts_from}.`);
  }

  const todayRow = await db.first<LedgerRow>(
    "SELECT * FROM attendance_daily_ledger WHERE uid = ? AND work_date = ?",
    [actor.uid, today],
  );
  const yesterdayRow = await db.first<LedgerRow>(
    "SELECT * FROM attendance_daily_ledger WHERE uid = ? AND work_date = ?",
    [actor.uid, yesterday],
  );

  const openToday = Boolean(todayRow?.clock_in_at && !todayRow.clock_out_at);
  const openYesterday = Boolean(yesterdayRow?.clock_in_at && !yesterdayRow.clock_out_at);

  if (input.action === "in") {
    if (openToday) throw new ApiError(409, "ALREADY_CLOCKED_IN", "You are already clocked in today.");
    if (openYesterday) throw new ApiError(409, "PREVIOUS_SHIFT_OPEN", "You are still clocked in from yesterday. Please clock out first.");
    if (todayRow?.clock_out_at) throw new ApiError(409, "ALREADY_CLOCKED_OUT", "You have already completed your shift today.");

    await assertDateNotLocked(db, today);

    const openOt = await db.first<{ id: string }>(
      "SELECT id FROM ot_requests WHERE uid = ? AND ot_clock_in_at IS NOT NULL AND ot_clock_out_at IS NULL AND status NOT IN ('rejected','cancelled') LIMIT 1",
      [actor.uid],
    );
    if (openOt) throw new ApiError(409, "OT_STILL_OPEN", "Clock out of your open OT/EOT before clocking in for a regular shift.");

    const clockInShift = await scheduledShiftForClockIn(db, user, now);
    if (clockInShift && now.getTime() < clockInShift.startMs - SHIFT_CLOCK_IN_LEAD_MS) {
      const opensAt = klParts(new Date(clockInShift.startMs - SHIFT_CLOCK_IN_LEAD_MS)).time;
      throw new ApiError(409, "CLOCK_IN_NOT_OPEN", `Clock-in opens at ${opensAt} (2 hours before shift start)`);
    } else if (!clockInShift) {
      console.info("attendance.clock_in skipped 2h window: no scheduled shift start", { uid: actor.uid, todayKl: today });
    }

    // Block ordinary clock-in on approved full-day leave
    const fullDayLeave = await db.first<{ id: string; leave_type: string }>(
      `SELECT id, leave_type FROM leave_requests
       WHERE uid = ? AND status = 'approved' AND half_day IS NULL AND start_date <= ? AND end_date >= ?
       LIMIT 1`,
      [actor.uid, today, today],
    );
    if (fullDayLeave) {
      throw new ApiError(
        409,
        "ON_APPROVED_LEAVE",
        `Cannot clock in for a normal shift during approved full-day ${fullDayLeave.leave_type} leave.`,
      );
    }

    const geoCheck = await verifyLocationForPunch(db, user, input.action, input.geo, now, input.requestIp ?? null);

    const resolved = await resolveEffectiveDay(db, user, today, false);
    const shift = resolved.shiftCode
      ? await db.first<ShiftRow>("SELECT * FROM shifts WHERE code = ?", [resolved.shiftCode])
      : null;

    const lateGrace = await getLateGraceMinutes(db);
    let lateMinutes = 0;
    const flags = [...geoCheck.flags];

    if (shift && resolved.dayType === "W") {
      const startMin = parseHhmmToMinutes(shift.start_time);
      const actualMin = parseHhmmToMinutes(kl.time);
      const diff = actualMin - startMin;
      if (diff > lateGrace) {
        lateMinutes = diff;
        flags.push("late_clock_in");
      }
    }

    const gpsFlagged = geoCheck.flagged ? 1 : 0;
    const reviewRequired = geoCheck.flagged ? 1 : 0;
    const id = todayRow?.id ?? crypto.randomUUID();
    const dayType = resolved.dayType === "NS" ? "W" : resolved.dayType;
    const otMult = otMultiplierForDayType(dayType);

    if (todayRow) {
      await db.run(
        `UPDATE attendance_daily_ledger
         SET clock_in_at = ?, clock_in_time = ?, clock_in_lat = ?, clock_in_lng = ?,
             clock_in_distance_m = ?, clock_in_accuracy_m = ?, clock_in_flags = ?,
             gps_flagged = MAX(gps_flagged, ?), review_required = MAX(review_required, ?),
             late_minutes = ?, version = version + 1, updated_at = ?
         WHERE id = ?`,
        [
          kl.iso,
          kl.time,
          input.geo?.lat ?? null,
          input.geo?.lng ?? null,
          geoCheck.distanceM,
          geoCheck.accuracyM,
          JSON.stringify(flags),
          gpsFlagged,
          reviewRequired,
          lateMinutes,
          kl.iso,
          id,
        ],
      );
    } else {
      await db.run(
        `INSERT INTO attendance_daily_ledger
          (id, uid, work_date, day_type, shift_code, shift_start, shift_end, break_minutes,
           clock_in_at, clock_in_time, clock_in_lat, clock_in_lng, clock_in_distance_m, clock_in_accuracy_m, clock_in_flags,
           gps_flagged, review_required, late_minutes, ot_multiplier, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          actor.uid,
          today,
          dayType,
          shift?.code ?? (resolved.shiftCode || null),
          shift?.start_time ?? null,
          shift?.end_time ?? null,
          shift?.break_minutes ?? 60,
          kl.iso,
          kl.time,
          input.geo?.lat ?? null,
          input.geo?.lng ?? null,
          geoCheck.distanceM,
          geoCheck.accuracyM,
          JSON.stringify(flags),
          gpsFlagged,
          reviewRequired,
          lateMinutes,
          otMult,
          kl.iso,
          kl.iso,
        ],
      );
    }

    const saved = await db.first<LedgerRow>("SELECT * FROM attendance_daily_ledger WHERE id = ?", [id]);
    if (!saved) throw new Error("Failed to read saved clock-in");
    await appendAuditLog(db, {
      actorId: actor.uid,
      actorRole: actor.role,
      action: "attendance.clock_in",
      entityType: "attendance_daily_ledger",
      entityId: id,
      details: { workDate: today, time: kl.time, distanceM: geoCheck.distanceM, lateMinutes, flags, gpsFlagged },
      at: kl.iso,
    });
    return {
      ledger: saved,
      workDate: today,
      overnightClosed: false,
      flags,
      gpsFlagged: saved.gps_flagged === 1,
      reviewRequired: saved.review_required === 1,
    };
  }

  // Clock-out: closes open punch today OR yesterday's open overnight punch
  const targetRow = openToday ? todayRow : openYesterday ? yesterdayRow : null;
  if (!targetRow || !targetRow.clock_in_at) {
    throw new ApiError(409, "NOT_CLOCKED_IN", "You are not currently clocked in.");
  }
  const overnightClosed = !openToday && openYesterday;
  await assertDateNotLocked(db, targetRow.work_date);

  const earlyReason = input.earlyOutReason === undefined ? null : String(input.earlyOutReason).trim().slice(0, 300);
  if (earlyReason === "") throw new ApiError(400, "EARLY_OUT_REASON_REQUIRED", "Enter a reason for the early clock-out.");

  const geoCheck = await verifyLocationForPunch(db, user, input.action, input.geo, now, input.requestIp ?? null);

  const workedMs = Math.max(0, now.getTime() - new Date(targetRow.clock_in_at).getTime());
  const rawMinutes = Math.round(workedMs / 60_000);
  const netMinutes = Math.max(0, rawMinutes - (rawMinutes >= 300 ? targetRow.break_minutes : 0));

  const outFlags = [...geoCheck.flags];
  if (overnightClosed) outFlags.push("overnight_clock_out");

  // Cap normal shift hours to scheduled shift duration (early arrival / late stay flagged, not silently counted as normal hours)
  let cappedNetMinutes = netMinutes;
  if (targetRow.shift_start && targetRow.shift_end) {
    const sMin = parseHhmmToMinutes(targetRow.shift_start);
    const eMin = parseHhmmToMinutes(targetRow.shift_end);
    const shiftSpanMin = eMin > sMin ? eMin - sMin : 24 * 60 - sMin + eMin;
    const maxNormalMin = Math.max(0, shiftSpanMin - (shiftSpanMin >= 300 ? targetRow.break_minutes : 0));
    if (cappedNetMinutes > maxNormalMin) {
      cappedNetMinutes = maxNormalMin;
      outFlags.push("exceeded_shift_window");
    }
  }
  const normalShiftHours = Math.round((cappedNetMinutes / 60) * 100) / 100;

  let earlyOutMinutes = 0;
  if (targetRow.shift_end && targetRow.shift_start) {
    const shiftEndDate = targetRow.shift_end < targetRow.shift_start
      ? addDays(targetRow.work_date, 1)
      : targetRow.work_date;
    const expectedEndUtc = klDateTimeToUtc(shiftEndDate, targetRow.shift_end);
    const diffMin = Math.round((expectedEndUtc.getTime() - now.getTime()) / 60_000);
    if (diffMin > 0) {
      earlyOutMinutes = diffMin;
      outFlags.push("early_clock_out");
    }
    if (isHousekeepingAttendant(user) && !hkClockOutAvailable(now.getTime(), expectedEndUtc.getTime()) && !earlyReason) {
      throw new ApiError(400, "CLOCK_OUT_TOO_EARLY", "Clock Out opens 15 minutes before shift end.");
    }
  }

  // Q9 = B: Flag unusually long working day using configurable max_daily_hours (never block)
  const maxDailyHours = await getMaxDailyHours(db);
  const totalDayHours = normalShiftHours + (targetRow.verified_ot_hours || 0);
  let reviewRequired = targetRow.review_required || (geoCheck.flagged ? 1 : 0);
  if (earlyReason) {
    if (!outFlags.includes("early_clock_out")) outFlags.push("early_clock_out");
    reviewRequired = 1;
  }
  if (totalDayHours > maxDailyHours) {
    outFlags.push("exceeds_max_daily_hours");
    reviewRequired = 1;
  }
  const gpsFlagged = targetRow.gps_flagged || (geoCheck.flagged ? 1 : 0);

  await db.run(
    `UPDATE attendance_daily_ledger
     SET clock_out_at = ?, clock_out_time = ?, clock_out_lat = ?, clock_out_lng = ?,
         clock_out_distance_m = ?, clock_out_accuracy_m = ?, clock_out_flags = ?,
         gps_flagged = ?, review_required = ?,
         early_out_minutes = ?, early_out_reason = ?, normal_shift_hours = ?, version = version + 1, updated_at = ?
     WHERE id = ?`,
    [
      kl.iso,
      kl.time,
      input.geo?.lat ?? null,
      input.geo?.lng ?? null,
      geoCheck.distanceM,
      geoCheck.accuracyM,
      JSON.stringify(outFlags),
      gpsFlagged,
      reviewRequired,
      earlyOutMinutes,
      earlyReason,
      normalShiftHours,
      kl.iso,
      targetRow.id,
    ],
  );

  const saved = await db.first<LedgerRow>("SELECT * FROM attendance_daily_ledger WHERE id = ?", [targetRow.id]);
  if (!saved) throw new Error("Failed to read saved clock-out");
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "attendance.clock_out",
    entityType: "attendance_daily_ledger",
    entityId: targetRow.id,
    details: {
      workDate: targetRow.work_date,
      time: kl.time,
      overnightClosed,
      normalShiftHours,
      earlyOutMinutes,
      ...(earlyReason ? { earlyOutReason: earlyReason } : {}),
      flags: outFlags,
      gpsFlagged,
    },
    at: kl.iso,
  });
  return {
    ledger: saved,
    workDate: targetRow.work_date,
    overnightClosed,
    flags: outFlags,
    gpsFlagged: saved.gps_flagged === 1,
    reviewRequired: saved.review_required === 1,
  };
}

/**
 * Manual HOD/HR/HM/Admin edit of an attendance ledger row with mandatory reason & immutable audit log.
 * - Blocks self-adjustment (403)
 * - Rejects impossible hours (<0 or >24)
 * - Recomputes normal_shift_hours from edited times when times are changed without explicit valid override
 */
export async function manualAdjustAttendance(
  db: SqlDatabase,
  actor: SessionUser,
  ledgerId: string,
  patch: {
    clockInTime?: string;
    clockOutTime?: string;
    normalShiftHours?: number;
    verifiedOtHours?: number;
    excused?: boolean;
    reason: string;
  },
  now = new Date(),
): Promise<LedgerRow> {
  if (!canEditAttendance(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Only HOD, HR, HM, Admin, or Superuser can edit attendance.");
  }
  const reason = patch.reason?.trim() ?? "";
  if (!reason) {
    throw new ApiError(400, "REASON_REQUIRED", "A mandatory reason is required to adjust attendance.");
  }
  const row = await db.first<LedgerRow>("SELECT * FROM attendance_daily_ledger WHERE id = ?", [ledgerId]);
  if (!row) throw new ApiError(404, "LEDGER_NOT_FOUND", "Attendance record not found.");

  // Block self-adjustment
  if (row.uid === actor.uid) {
    throw new ApiError(403, "SELF_ADJUST_FORBIDDEN", "You cannot adjust your own attendance record.");
  }

  await assertDateNotLocked(db, row.work_date);

  const targetUser = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [row.uid]);
  if (targetUser && !canAccessDepartment(actor, targetUser.department)) {
    throw new ApiError(403, "FORBIDDEN_DEPT", "Cannot adjust attendance for another department.");
  }

  if (patch.clockInTime !== undefined && !isValidHhMm(patch.clockInTime)) {
    throw new ApiError(400, "INVALID_TIME", "clockInTime must be valid HH:MM.");
  }
  if (patch.clockOutTime !== undefined && !isValidHhMm(patch.clockOutTime)) {
    throw new ApiError(400, "INVALID_TIME", "clockOutTime must be valid HH:MM.");
  }
  if (
    patch.normalShiftHours !== undefined &&
    (!Number.isFinite(patch.normalShiftHours) || patch.normalShiftHours < 0 || patch.normalShiftHours > 24)
  ) {
    throw new ApiError(400, "INVALID_HOURS", "normalShiftHours must be between 0 and 24.");
  }
  if (
    patch.verifiedOtHours !== undefined &&
    (!Number.isFinite(patch.verifiedOtHours) || patch.verifiedOtHours < 0 || patch.verifiedOtHours > 24)
  ) {
    throw new ApiError(400, "INVALID_HOURS", "verifiedOtHours must be between 0 and 24.");
  }

  const nowIso = now.toISOString();
  const nextIn = patch.clockInTime ?? row.clock_in_time;
  const nextOut = patch.clockOutTime ?? row.clock_out_time;

  // M028: Recompute canonical ISO timestamps whenever clockInTime or clockOutTime is adjusted
  const nextInAt = patch.clockInTime !== undefined && nextIn
    ? klDateTimeToUtc(row.work_date, nextIn).toISOString()
    : row.clock_in_at;
  let nextOutAt = row.clock_out_at;
  if (patch.clockOutTime !== undefined && nextOut) {
    const outDate = nextIn && nextOut < nextIn ? addDays(row.work_date, 1) : row.work_date;
    nextOutAt = klDateTimeToUtc(outDate, nextOut).toISOString();
  }

  let nextHours = patch.normalShiftHours ?? row.normal_shift_hours;
  if (patch.normalShiftHours === undefined && (patch.clockInTime !== undefined || patch.clockOutTime !== undefined) && nextIn && nextOut) {
    const sMin = parseHhmmToMinutes(nextIn);
    const eMin = parseHhmmToMinutes(nextOut);
    // M253: Identical times mean 0 duration, not 24 hours
    const rawMin = eMin === sMin ? 0 : (eMin > sMin ? eMin - sMin : 24 * 60 - sMin + eMin);
    const netMin = Math.max(0, rawMin - (rawMin >= 300 ? row.break_minutes : 0));
    nextHours = Math.round((netMin / 60) * 100) / 100;
  }

  const nextOt = patch.verifiedOtHours ?? row.verified_ot_hours;
  const nextExcused = patch.excused !== undefined ? (patch.excused ? 1 : 0) : row.excused;

  await db.run(
    `UPDATE attendance_daily_ledger
     SET clock_in_at = ?, clock_in_time = ?, clock_out_at = ?, clock_out_time = ?, normal_shift_hours = ?, verified_ot_hours = ?,
         excused = ?, review_required = 0, adjusted_by = ?, adjusted_reason = ?, version = version + 1, updated_at = ?
     WHERE id = ?`,
    [nextInAt, nextIn, nextOutAt, nextOut, nextHours, nextOt, nextExcused, actor.uid, reason, nowIso, ledgerId],
  );

  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "attendance.manual_adjust",
    entityType: "attendance_daily_ledger",
    entityId: ledgerId,
    details: { before: { clock_in_time: row.clock_in_time, clock_out_time: row.clock_out_time, normal_shift_hours: row.normal_shift_hours }, after: patch, reason },
    at: nowIso,
  });

  const updated = await db.first<LedgerRow>("SELECT * FROM attendance_daily_ledger WHERE id = ?", [ledgerId]);
  if (!updated) throw new Error("Failed to read updated ledger");
  return updated;
}

function parseFlagList(raw: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(raw || "[]");
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch (err) {
    console.error("attendance.flags_parse_failed", err instanceof Error ? err.message : String(err));
    return [];
  }
}

export function windowCrossesMidnight(startTime: string | null | undefined, endTime: string | null | undefined): boolean {
  return Boolean(startTime && endTime && isValidHhMm(startTime) && isValidHhMm(endTime) && endTime < startTime);
}

async function scheduledShiftOnDate(
  db: SqlDatabase,
  user: UserRecord,
  date: string,
): Promise<{ date: string; start: string; end: string; startMs: number; endMs: number } | null> {
  const resolved = await resolveEffectiveDay(db, user, date, false);
  if (resolved.dayType !== "W" || !resolved.shiftCode) return null;
  const shift = await db.first<ShiftRow>("SELECT * FROM shifts WHERE code = ?", [resolved.shiftCode]);
  if (!shift || !isValidHhMm(shift.start_time) || !isValidHhMm(shift.end_time) || shift.start_time === shift.end_time) return null;
  const startMs = klDateTimeToUtc(date, shift.start_time).getTime();
  const endDate = windowCrossesMidnight(shift.start_time, shift.end_time) ? addDays(date, 1) : date;
  const endMs = klDateTimeToUtc(endDate, shift.end_time).getTime();
  return { date, start: shift.start_time, end: shift.end_time, startMs, endMs };
}

export async function scheduledShiftForClockIn(
  db: SqlDatabase,
  user: UserRecord,
  now = new Date(),
): Promise<{ date: string; start: string; end: string; startMs: number; endMs: number } | null> {
  const today = klParts(now).date;
  const yesterday = addDays(today, -1);
  const prev = await scheduledShiftOnDate(db, user, yesterday);
  if (prev && windowCrossesMidnight(prev.start, prev.end) && now.getTime() < prev.endMs) return prev;
  return scheduledShiftOnDate(db, user, today);
}

function scheduledShiftEndUtc(workDate: string, startTime: string, endTime: string): Date {
  const endDate = windowCrossesMidnight(startTime, endTime) ? addDays(workDate, 1) : workDate;
  return klDateTimeToUtc(endDate, endTime);
}

function netShiftHours(clockInAt: string, clockOutAt: Date, breakMinutes: number, shiftStart: string | null, shiftEnd: string | null): number {
  const rawMinutes = Math.max(0, Math.round((clockOutAt.getTime() - new Date(clockInAt).getTime()) / 60_000));
  let netMinutes = Math.max(0, rawMinutes - (rawMinutes >= 300 ? breakMinutes : 0));
  if (shiftStart && shiftEnd && isValidHhMm(shiftStart) && isValidHhMm(shiftEnd)) {
    const sMin = parseHhmmToMinutes(shiftStart);
    const eMin = parseHhmmToMinutes(shiftEnd);
    const shiftSpanMin = eMin > sMin ? eMin - sMin : 24 * 60 - sMin + eMin;
    const maxNormalMin = Math.max(0, shiftSpanMin - (shiftSpanMin >= 300 ? breakMinutes : 0));
    if (netMinutes > maxNormalMin) netMinutes = maxNormalMin;
  }
  return Math.round((netMinutes / 60) * 100) / 100;
}

async function resolveLedgerShiftTimes(
  db: SqlDatabase,
  row: LedgerRow,
): Promise<{ start: string; end: string } | null> {
  if (row.shift_start && row.shift_end && isValidHhMm(row.shift_start) && isValidHhMm(row.shift_end) && row.shift_start !== row.shift_end) {
    return { start: row.shift_start, end: row.shift_end };
  }
  if (!row.shift_code) return null;
  const shift = await db.first<ShiftRow>("SELECT * FROM shifts WHERE code = ?", [row.shift_code]);
  if (!shift || !isValidHhMm(shift.start_time) || !isValidHhMm(shift.end_time) || shift.start_time === shift.end_time) return null;
  return { start: shift.start_time, end: shift.end_time };
}

export async function autoClockOutForgottenAfterMidnight(
  db: SqlDatabase,
  now = new Date(),
): Promise<{ closedPunches: number }> {
  const kl = klParts(now);
  const openRows = await db.all<LedgerRow>(
    "SELECT * FROM attendance_daily_ledger WHERE clock_in_at IS NOT NULL AND clock_out_at IS NULL AND work_date < ?",
    [kl.date],
  );
  if (openRows.length === 0) {
    console.info("auto_clock_out skipped: no previous-day open shift punches", { todayKl: kl.date });
    return { closedPunches: 0 };
  }

  let closedPunches = 0;
  const nowIso = now.toISOString();

  for (const row of openRows) {
    if (!row.clock_in_at) {
      console.info("auto_clock_out skipped: ledger missing clock_in_at", { ledgerId: row.id, uid: row.uid });
      continue;
    }
    if (await isDateLocked(db, row.work_date)) {
      console.info("auto_clock_out skipped: month locked", { ledgerId: row.id, uid: row.uid, workDate: row.work_date });
      continue;
    }

    const times = await resolveLedgerShiftTimes(db, row);
    if (!times) {
      console.info("auto_clock_out skipped: scheduled shift end unknown", { ledgerId: row.id, uid: row.uid, workDate: row.work_date, shiftCode: row.shift_code });
      continue;
    }

    const overnight = windowCrossesMidnight(times.start, times.end);
    const scheduledEnd = scheduledShiftEndUtc(row.work_date, times.start, times.end);
    if (overnight && now.getTime() < scheduledEnd.getTime()) {
      console.info("auto_clock_out skipped: overnight shift still within scheduled window", {
        ledgerId: row.id,
        uid: row.uid,
        workDate: row.work_date,
        shiftEnd: times.end,
      });
      continue;
    }
    if (now.getTime() < scheduledEnd.getTime()) {
      console.info("auto_clock_out skipped: scheduled shift end has not passed", {
        ledgerId: row.id,
        uid: row.uid,
        workDate: row.work_date,
        shiftEnd: times.end,
      });
      continue;
    }

    const clockInMs = new Date(row.clock_in_at).getTime();
    if (scheduledEnd.getTime() <= clockInMs) {
      console.info("auto_clock_out skipped: scheduled end is not after clock-in", {
        ledgerId: row.id,
        uid: row.uid,
        clockInAt: row.clock_in_at,
        scheduledEnd: scheduledEnd.toISOString(),
      });
      continue;
    }

    const existingAudit = await db.first<{ id: string }>(
      "SELECT id FROM audit_log WHERE action = ? AND entity_id = ? LIMIT 1",
      ["auto_clock_out", row.id],
    );

    const comment = `Auto clock-out after midnight: forgotten shift ${times.start}–${times.end} on ${row.work_date}; closed at scheduled end ${times.end} Asia/Kuala_Lumpur.`;
    const flags = parseFlagList(row.clock_out_flags);
    if (!flags.includes("auto_clock_out")) flags.push("auto_clock_out");
    if (!flags.includes(comment)) flags.push(comment);
    const hours = netShiftHours(row.clock_in_at, scheduledEnd, row.break_minutes, times.start, times.end);

    const closeRes = await db.run(
      `UPDATE attendance_daily_ledger
       SET clock_out_at = ?, clock_out_time = ?, clock_out_flags = ?, auto_closed = 1, review_required = 1,
           normal_shift_hours = ?, adjusted_reason = ?, version = version + 1, updated_at = ?
       WHERE id = ? AND clock_out_at IS NULL AND version = ?`,
      [scheduledEnd.toISOString(), times.end, JSON.stringify(flags), hours, comment, nowIso, row.id, row.version],
    );
    if (closeRes.changes !== 1) {
      console.info("auto_clock_out skipped: concurrent clock-out already closed ledger", { ledgerId: row.id, uid: row.uid });
      continue;
    }
    if (existingAudit) {
      console.info("auto_clock_out closed ledger without duplicating existing audit_log", { ledgerId: row.id, uid: row.uid });
      closedPunches += 1;
      continue;
    }

    await appendAuditLog(db, {
      actorId: "system-cron",
      actorRole: "system",
      action: "auto_clock_out",
      entityType: "attendance_daily_ledger",
      entityId: row.id,
      details: {
        uid: row.uid,
        workDate: row.work_date,
        scheduledEnd: times.end,
        scheduledEndAt: scheduledEnd.toISOString(),
        overnight,
        reason: "forgotten_shift_after_midnight",
        comment,
      },
      at: nowIso,
    });
    closedPunches += 1;
  }
  return { closedPunches };
}

/**
 * Auto-close forgotten attendance punches open for more than AUTO_CLOSE_HOURS (16h).
 * Respects month lock (never modifies frozen periods) and uses actual shift_end when known.
 */
export async function autoCloseForgottenPunches(db: SqlDatabase, now = new Date()): Promise<{ closedPunches: number }> {
  const openRows = await db.all<LedgerRow>(
    "SELECT * FROM attendance_daily_ledger WHERE clock_in_at IS NOT NULL AND clock_out_at IS NULL",
  );
  let closedPunches = 0;
  const nowIso = now.toISOString();

  for (const row of openRows) {
    if (!row.clock_in_at) continue;
    if (await isDateLocked(db, row.work_date)) continue;

    const elapsedHours = (now.getTime() - new Date(row.clock_in_at).getTime()) / 3600_000;
    if (elapsedHours < AUTO_CLOSE_HOURS) continue;

    const flags: string[] = JSON.parse(row.clock_out_flags || "[]");
    if (!flags.includes("auto_closed_forgotten_punch")) flags.push("auto_closed_forgotten_punch");

    let closedAt: Date;
    let closedTime: string;
    if (row.shift_end && row.shift_start && isValidHhMm(row.shift_end) && isValidHhMm(row.shift_start)) {
      const endDate = row.shift_end < row.shift_start ? addDays(row.work_date, 1) : row.work_date;
      closedAt = klDateTimeToUtc(endDate, row.shift_end);
      closedTime = row.shift_end;
    } else {
      closedAt = new Date(new Date(row.clock_in_at).getTime() + 8 * 3600_000);
      closedTime = klParts(closedAt).time;
    }

    // M254: Ensure auto-closed end time is never before clock-in
    const clockInMs = new Date(row.clock_in_at).getTime();
    if (closedAt.getTime() <= clockInMs) {
      closedAt = new Date(clockInMs + 8 * 3600_000);
      closedTime = klParts(closedAt).time;
    }
    // M029: Guard against overwriting a concurrent real clock-out
    const closeRes = await db.run(
      `UPDATE attendance_daily_ledger
       SET clock_out_at = ?, clock_out_time = ?, clock_out_flags = ?, auto_closed = 1, review_required = 1,
           normal_shift_hours = 0, version = version + 1, updated_at = ?
       WHERE id = ? AND clock_out_at IS NULL AND version = ?`,
      [closedAt.toISOString(), closedTime, JSON.stringify(flags), nowIso, row.id, row.version],
    );
    if (closeRes.changes !== 1) continue;

    await appendAuditLog(db, {
      actorId: "system-cron",
      actorRole: "system",
      action: "attendance.auto_close",
      entityType: "attendance_daily_ledger",
      entityId: row.id,
      details: { uid: row.uid, workDate: row.work_date, closedTime, elapsedHours: Math.round(elapsedHours * 10) / 10 },
      at: nowIso,
    });
    closedPunches += 1;
  }
  return { closedPunches };
}
