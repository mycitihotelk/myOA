import { syncHotelIp } from "./hotel-wifi.ts";
import { verifyAuditChain } from "./audit-log.ts";
import {
  getAttendanceToday,
  listClockFailures,
  correctAttendance,
  manualAdjustAttendance,
  recordClockPunch,
  type GeoPayload,
} from "./attendance-clock.ts";
import {
  acceptInvite,
  authenticateSession,
  authenticateToken,
  cancelInvite,
  changeOwnPassword,
  completePasswordReset,
  createInvite,
  createPasswordReset,
  createUserProfile,
  listUsers,
  loginWithMobile,
  logoutSession,
  resendInvite,
  startImpersonation,
  stopImpersonation,
  updateUserRoleOrStatus,
  deleteUserPermanently,
  verifyPassword,
  type CreateUserInput,
} from "./auth.ts";
import { createBackupSnapshot, restoreBackupSnapshot, type BackupSnapshot } from "./backup-restore.ts";
import { runCronTick } from "./cron.ts";
import { createPci, createRoomBlockRequest, listActivePci, listRoomBlocks, updatePci } from "./room-requests.ts";
import { ApiError, type SqlDatabase } from "./db.ts";
import { etagMatches, getOccupancyForecast, ingestEzeeSnapshot, listEzeeReconciliation, type EzeeSyncPayload } from "./ezee-sync.ts";
import { applyWorkflowAction, assertFloorStockBeforeRoomStart, getWorkflow, releaseTopUpDutiesForUid, runDispatch, trackManualAssignment, type WorkflowAction } from "./hk-workflow.ts";
import { applyLeave, cancelLeave, decideLeave, getLeaveBalances, listLeaveRequests, type LeaveType } from "./leave.ts";
import { confirmCarryForward, decideCarryForward, decideLeaveDeletion, getLeaveAdminOverview, requestCarryForward, requestLeaveDeletion, settleNegativeLeave } from "./leave-admin.ts";
import { LABOR_LAW_LEAVE_KEY } from "./labor-law-leave.ts";
import {
  acknowledgeAnnouncement,
  deleteAnnouncement,
  getSettings,
  listAnnouncements,
  listMyNotifications,
  markNotificationRead,
  postAnnouncement,
  updateSetting,
} from "./notifications.ts";
import { setAttendanceStartFromFirstClockIn } from "./attendance-start.ts";
import {
  deletePushSubscription,
  parsePushSubscription,
  savePushSubscription,
  stripInternalSettings,
} from "./settings.ts";
import {
  assignOrUpdateRoomTask,
  claimHousekeepingTask,
  listHousekeepingShiftStaff,
  claimLostAndFoundItem,
  createLinenVendorBatch,
  createLostAndFoundItem,
  createMaintenanceInventoryItem,
  createPurchaseRequest,
  getAttachment,
  getDailyOwnerKpiDashboard,
  getLostAndFoundDetail,
  listLinenVendorBatches,
  listLostAndFoundMasked,
  listMaintenanceInventory,
  listRooms,
  recordLinenVendorReturn,
  updateMaintenanceInventoryItem,
  updateRoomStatus,
  uploadAttachment,
} from "./operations.ts";
import {
  clockOtPunch,
  nearbyRegularShifts,
  createOtRequest,
  decideOtRequest,
  deleteOtRegisterRow,
  editOtRegisterRow,
  listOtRequests,
  submitEmergencyOtPostMidnightEndTime,
  voidOtRegisterRow,
} from "./ot.ts";
import {
  canAccessPerson,
  canManageRoster,
  canReadAuditLog,
  canViewOwnerKpi,
  canViewHousekeepingInventory,
  canViewMaintenanceInventory,
  canViewMaintenanceTeamTools,
  canViewStatutoryLeaveEntitlements,
  isAdminLike,
} from "./rbac.ts";
import {
  formatOperationalHoursCsv,
  getMonthlyOperationalHours,
  getOperationalHoursReport,
  getOtHoursReport,
  getPersonAttendanceRegister,
  periodKeyFromSearch,
  resolveRegisterDateRange,
} from "./reports.ts";
import {
  bulkAssignRoster,
  copyLastWeekRoster,
  listEffectiveRoster,
  listRosters,
  deactivateShiftWithReassignment,
  listShiftAffectedStaff,
  listShifts,
  listMonthLocks,
  lockMonthPeriod,
  publishRoster,
  saveRosterDraft,
  unlockMonthPeriod,
  updateStaffDefaultShift,
  upsertShift,
  type RosterDayEntry,
} from "./rosters.ts";
import { deleteNationalHoliday, listNationalHolidays, updateNationalHoliday, upsertNationalHoliday } from "./holidays.ts";
import { requestContextFromSessionUser } from "./framework/context.ts";
import { createSqlAdapterFromSqlDatabase } from "./framework/db.ts";
import { createDefaultOpsEventBus } from "./framework/event-bus.ts";
import { opsScopeFromContext } from "./framework/ops-scope.ts";
import { completeGuestRequest, createGuestRequest, listGuestRequests } from "./guest-requests.ts";
import { createMaintenanceTicket, listMaintenanceTickets, resolveMaintenanceTicket } from "./maintenance-tickets.ts";
import { createStaffRequest, decideStaffRequest, listStaffRequests } from "./staff-requests.ts";
import { processSyncOp, type SyncOpInput } from "./sync-queue.ts";
import type { AssignableRole, Department, Role, SessionUser, UserRecord } from "./types.ts";

export interface RouterEnv {
  cronSecret?: string;
  ezeeSyncToken?: string;
  backupSigningSecret?: string;
  revenueDb?: SqlDatabase;
  vapidPublicKey?: string;
  vapidPrivateKey?: string;
}

const ALLOWED_CORS_ORIGINS = new Set([
  "https://myoa-server.mycitihotelkl.workers.dev",
  "https://requests.mycitihotel.com",
]);

function isAllowedOrigin(request: Request, origin: string): boolean {
  if (ALLOWED_CORS_ORIGINS.has(origin)) return true;
  try {
    const reqUrl = new URL(request.url);
    const origUrl = new URL(origin);
    if (origUrl.origin === reqUrl.origin) return true;
    const isLocalServer = reqUrl.hostname === "127.0.0.1" || reqUrl.hostname === "localhost";
    const isLocalOrigin = origUrl.hostname === "127.0.0.1" || origUrl.hostname === "localhost";
    if (isLocalServer && isLocalOrigin) return true;
  } catch {
    return false;
  }
  return false;
}

export function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get("origin");
  const base: Record<string, string> = {
    "access-control-allow-methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
    "access-control-allow-headers": "content-type,authorization,x-admin-mode,x-cron-secret,x-ezee-token,x-sync-key,idempotency-key,if-none-match",
    "access-control-expose-headers": "etag",
    vary: "Origin",
  };
  if (origin && isAllowedOrigin(request, origin)) {
    base["access-control-allow-origin"] = origin;
    base["access-control-allow-credentials"] = "true";
  }
  return base;
}

function json(request: Request, data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...corsHeaders(request), ...extraHeaders },
  });
}

function csv(request: Request, body: string, filename: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
      ...corsHeaders(request),
    },
  });
}

function extractToken(request: Request): string {
  const auth = request.headers.get("authorization") ?? "";
  if (auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  const cookie = request.headers.get("cookie") ?? "";
  for (const part of cookie.split(";")) {
    const [k, v] = part.trim().split("=");
    if (k === "myoa_session" && v) {
      try { return decodeURIComponent(v); } catch { return ""; }
    }
  }
  return "";
}

async function readJson<T = Record<string, unknown>>(request: Request): Promise<T> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new ApiError(400, "INVALID_JSON", "Request body must be valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ApiError(400, "INVALID_JSON", "Request body must be a JSON object.");
  }
  return parsed as T;
}

export async function handleRequest(
  db: SqlDatabase,
  request: Request,
  env: RouterEnv = {},
  now = new Date(),
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();

  try {
    // ------------------------------------------------------------------------
    // Public routes (no session required)
    // ------------------------------------------------------------------------
    if (method === "GET" && path === "/api/health") {
      return json(request, { ok: true, service: "myoa-server", timestamp: now.toISOString() });
    }

    if (method === "POST" && path === "/api/auth/login") {
      const body = await readJson<{ mobile?: string; identifier?: string; password?: string }>(request);
      const res = await loginWithMobile(db, String(body.mobile ?? body.identifier ?? ""), String(body.password ?? ""), now);
      return json(request, { ...res, impersonating: { active: false } }, 200, {
        "set-cookie": `myoa_session=${encodeURIComponent(res.token)}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=1209600`,
      });
    }

    if (method === "POST" && path === "/api/invites/accept") {
      const body = await readJson<{ token?: string; password?: string }>(request);
      const res = await acceptInvite(db, String(body.token ?? ""), String(body.password ?? ""), now);
      return json(request, res, 200, {
        "set-cookie": `myoa_session=${encodeURIComponent(res.sessionToken)}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=1209600`,
      });
    }

    if (method === "POST" && path === "/api/password-resets/complete") {
      const body = await readJson<{ token?: string; newPassword?: string }>(request);
      const res = await completePasswordReset(db, String(body.token ?? ""), String(body.newPassword ?? ""), now);
      return json(request, res);
    }

    // Cron endpoint (protected by x-cron-secret)
    if (method === "POST" && path === "/api/cron/tick") {
      const secret = request.headers.get("x-cron-secret") ?? "";
      if (!env.cronSecret || secret !== env.cronSecret) {
        throw new ApiError(401, "UNAUTHORIZED_CRON", "Invalid or missing x-cron-secret.");
      }
      const result = await runCronTick(db, now);
      return json(request, result);
    }

    // Read-only eZee PMS Sync endpoint (accepts x-ezee-token OR Authorization: Bearer <ezeeToken> OR Admin/HM session)
    if (method === "POST" && (path === "/api/ezee/sync" || path === "/api/pms/sync" || path === "/api/pms/ezee/sync")) {
      const ezeeToken = request.headers.get("x-sync-key") ?? request.headers.get("x-ezee-token") ?? "";
      const bearerToken = extractToken(request);
      let actorId = "ezee-sync";
      if (env.ezeeSyncToken && (ezeeToken === env.ezeeSyncToken || bearerToken === env.ezeeSyncToken)) {
        actorId = "ezee-sync-script";
      } else {
        const user = await authenticateToken(db, bearerToken, now);
        if (!user || (!isAdminLike(user.role) && user.role !== "hm")) {
          throw new ApiError(401, "UNAUTHORIZED", "Valid eZee sync token or Admin/HM session required.");
        }
        actorId = user.uid;
      }
      const body = await readJson<EzeeSyncPayload>(request);
      const res = await ingestEzeeSnapshot(db, body, actorId, now);
      return json(request, res);
    }

    // Hotel public IP report from the on-site Windows sync. Only the sync secret is accepted; the IP always
    // comes from Cloudflare's CF-Connecting-IP header and any request body is ignored.
    if (method === "POST" && path === "/api/sync/hotel-ip") {
      const syncKey = request.headers.get("x-sync-key") ?? request.headers.get("x-ezee-token") ?? extractToken(request);
      if (!env.ezeeSyncToken || syncKey !== env.ezeeSyncToken) {
        throw new ApiError(401, "UNAUTHORIZED", "Valid X-Sync-Key required.");
      }
      return json(request, await syncHotelIp(db, request.headers.get("cf-connecting-ip"), now));
    }

    // ------------------------------------------------------------------------
    // Authenticated routes (strict server-side session verification)
    // ------------------------------------------------------------------------
    const token = extractToken(request);
    const session = await authenticateSession(db, token, now);
    if (!session) {
      throw new ApiError(401, "UNAUTHORIZED", "Authentication required.");
    }
    const actor: SessionUser = session.user;
    const opsScope = opsScopeFromContext(
      requestContextFromSessionUser(actor),
      createDefaultOpsEventBus({ db }),
      createSqlAdapterFromSqlDatabase(db),
    );

    // Auth & Session (allowed even when mustChangePassword is true)
    if (method === "GET" && path === "/api/auth/me") {
      return json(request, { user: actor, impersonating: session.impersonating });
    }
    if (method === "POST" && path === "/api/auth/impersonate") {
      const body = await readJson<{ uid?: string }>(request);
      const res = await startImpersonation(db, token, String(body.uid ?? ""), now);
      return json(request, res);
    }
    if (method === "POST" && path === "/api/auth/stop-impersonate") {
      const res = await stopImpersonation(db, token, now);
      return json(request, res);
    }
    if (method === "POST" && path === "/api/auth/logout") {
      await logoutSession(db, token, actor, now);
      return json(request, { ok: true }, 200, { "set-cookie": "myoa_session=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0" });
    }
    if (method === "POST" && path === "/api/auth/change-password") {
      const body = await readJson<{ currentPassword?: string; newPassword?: string }>(request);
      await changeOwnPassword(db, actor, String(body.currentPassword ?? ""), String(body.newPassword ?? ""), now, token);
      return json(request, { ok: true });
    }

    // Enforce must_change_password server-side for all other routes (M101)
    if (actor.mustChangePassword) {
      throw new ApiError(403, "MUST_CHANGE_PASSWORD", "You must change your password before accessing other endpoints.");
    }

    // Live occupancy & checkout forecast (next 70 days, KL). ETag = content version; 304 when unchanged.
    if (method === "GET" && (path === "/api/forecast/occupancy" || path === "/api/bootstrap")) {
      const fc = await getOccupancyForecast(db, now, env.revenueDb);
      const etag = '"' + fc.version + '"';
      const cacheHeaders = { etag, "cache-control": "private, no-cache" };
      if (etagMatches(request.headers.get("if-none-match"), fc.version)) {
        return new Response(null, { status: 304, headers: { ...corsHeaders(request), ...cacheHeaders } });
      }
      if (path === "/api/bootstrap") return json(request, { occupancyForecast: fc }, 200, cacheHeaders);
      return json(request, fc, 200, cacheHeaders);
    }

    // Users, Invites & Password Resets
    if (method === "GET" && path === "/api/users") {
      const includeNonStaff = url.searchParams.get("includeNonStaff") === "true";
      const forImpersonation = url.searchParams.get("forImpersonation") === "true" && session.realActor.role === "superuser";
      const department = url.searchParams.get("department") ?? undefined;
      const listActor = forImpersonation ? session.realActor : actor;
      return json(request, {
        users: await listUsers(db, listActor, { includeNonStaff: includeNonStaff || forImpersonation, department }),
      });
    }
    if (method === "POST" && path === "/api/users") {
      const body = await readJson<CreateUserInput>(request);
      const created = await createUserProfile(db, actor, body, now);
      return json(request, { user: created }, 201);
    }
    const userPatchMatch = /^\/api\/users\/([^/]+)$/.exec(path);
    if ((method === "PATCH" || method === "PUT") && userPatchMatch) {
      const body = await readJson<{
        role?: Role;
        roles?: AssignableRole[];
        department?: Department;
        canActAsHm?: boolean;
        canClaimOt?: boolean;
        active?: boolean;
        resignDate?: string | null;
        attendanceStartsFrom?: string | null;
        anywhere?: boolean;
        defaultShiftCode?: string;
        birthdayMmdd?: string | null;
        nickname?: string | null;
        name?: string;
        mobile?: string;
        email?: string | null;
        alEntitlement?: number;
        mcEntitlement?: number;
        hospEntitlement?: number;
        maternityEntitlement?: number;
        paternityEntitlement?: number;
        compassionateEntitlement?: number;
        marriageEntitlement?: number;
        gender?: string;
        alCarryForward?: number | null;
      }>(request);
      const updated = await updateUserRoleOrStatus(db, actor, decodeURIComponent(userPatchMatch[1]), body, now);
      return json(request, { user: updated });
    }
    if (method === "DELETE" && userPatchMatch) {
      const deleted = await deleteUserPermanently(db, actor, decodeURIComponent(userPatchMatch[1]), now);
      return json(request, deleted);
    }
    if (method === "POST" && path === "/api/invites") {
      const body = await readJson<{ uid?: string }>(request);
      return json(request, await createInvite(db, actor, String(body.uid ?? ""), now), 201);
    }
    if (method === "POST" && path === "/api/invites/resend") {
      const body = await readJson<{ uid?: string }>(request);
      return json(request, await resendInvite(db, actor, String(body.uid ?? ""), now));
    }
    const inviteCancelMatch = /^\/api\/invites\/([^/]+)$/.exec(path);
    if (method === "DELETE" && inviteCancelMatch) {
      await cancelInvite(db, actor, decodeURIComponent(inviteCancelMatch[1]), now);
      return json(request, { ok: true });
    }
    if (method === "POST" && path === "/api/password-resets") {
      const body = await readJson<{ uid?: string }>(request);
      return json(request, await createPasswordReset(db, actor, String(body.uid ?? ""), now), 201);
    }

    // Attendance Clock, Today Ledger, Failures & Manual Adjust
    if (method === "GET" && path === "/api/attendance/today") {
      const today = await getAttendanceToday(db, actor, now, opsScope);
      return json(request, { ...today, regularShifts: await nearbyRegularShifts(db, actor.uid, today.workDate, opsScope) });
    }
    if (method === "POST" && path === "/api/attendance/clock") {
      const body = await readJson<{ action?: "in" | "out"; geo?: GeoPayload; earlyOutReason?: string }>(request);
      if (body.action !== "in" && body.action !== "out") {
        throw new ApiError(400, "INVALID_ACTION", "action must be 'in' or 'out'.");
      }
      const res = await recordClockPunch(db, actor, { action: body.action, geo: body.geo ?? {}, earlyOutReason: body.earlyOutReason, requestIp: request.headers.get("cf-connecting-ip") }, now, opsScope);
      if (body.action === "out") {
        try {
          await releaseTopUpDutiesForUid(db, actor.uid, now, actor.role, opsScope);
        } catch (err) {
          console.info("hk_topup_duty_released_clockout failed after clock-out", { uid: actor.uid, error: err instanceof Error ? err.message : String(err) });
          throw err;
        }
      }
      if (actor.department === "Housekeeping") {
        try {
          await runDispatch(db, now, opsScope);
        } catch (err) {
          console.info("hk dispatch skipped after clock punch", { uid: actor.uid, error: err instanceof Error ? err.message : String(err) });
        }
      }
      return json(request, res);
    }
    const ledgerAdjustMatch = /^\/api\/attendance\/ledger\/([^/]+)$/.exec(path);
    if (method === "PATCH" && ledgerAdjustMatch) {
      const body = await readJson<{
        clockInTime?: string;
        clockOutTime?: string;
        normalShiftHours?: number;
        verifiedOtHours?: number;
        excused?: boolean;
        reason?: string;
      }>(request);
      const updated = await manualAdjustAttendance(
        db,
        actor,
        decodeURIComponent(ledgerAdjustMatch[1]),
        { ...body, reason: body.reason ?? "" },
        now,
        opsScope,
      );
      return json(request, { ledger: updated });
    }
    if (method === "POST" && path === "/api/attendance/correct") {
      const body = await readJson<{
        uid?: string;
        workDate?: string;
        clockInTime?: string;
        clockOutTime?: string;
        clockIn?: string;
        clockOut?: string;
        markPresent?: boolean;
        excuseLate?: boolean;
        reason?: string;
      }>(request);
      const ledger = await correctAttendance(db, actor, {
        uid: String(body.uid || ""),
        workDate: String(body.workDate || ""),
        clockInTime: body.clockInTime ?? body.clockIn,
        clockOutTime: body.clockOutTime ?? body.clockOut,
        markPresent: Boolean(body.markPresent),
        excuseLate: Boolean(body.excuseLate),
        reason: String(body.reason || ""),
      }, now, opsScope);
      return json(request, { ledger });
    }
    if (method === "GET" && path === "/api/attendance/failures") {
      return json(request, { failures: await listClockFailures(db, actor, url.searchParams.get("department"), opsScope) });
    }
    if (method === "POST" && path === "/api/attendance/start-from-first-clock-in") {
      const body = await readJson<{ uids?: unknown; allMissing?: unknown; all_missing?: unknown }>(request);
      const uids = Array.isArray(body.uids) ? body.uids.map((u) => String(u)) : undefined;
      const allMissing = body.allMissing === true || body.all_missing === true;
      return json(request, await setAttendanceStartFromFirstClockIn(db, actor, { uids, allMissing }, now, opsScope));
    }
    if (method === "GET" && path === "/api/push/config") {
      const vapidPublicKey = String(env.vapidPublicKey || "").trim();
      if (!vapidPublicKey) {
        console.error("push.config_missing_vapid_public_key");
        return json(request, { configured: false, vapidPublicKey: null });
      }
      return json(request, { configured: true, vapidPublicKey });
    }
    if (method === "POST" && path === "/api/push/subscribe") {
      const body = await readJson<Record<string, unknown>>(request);
      const subscription = parsePushSubscription(body);
      const saved = await savePushSubscription(db, actor.uid, subscription, now);
      return json(request, { subscribed: true, endpoint: saved.endpoint });
    }
    if (method === "DELETE" && path === "/api/push/subscribe") {
      return json(request, await deletePushSubscription(db, actor.uid, now));
    }

    // Shifts, Rosters, Holidays & Month Locks
    if (method === "GET" && path === "/api/shifts") {
      const includeInactive = ["1", "true", "all"].includes(String(url.searchParams.get("includeInactive") ?? "").toLowerCase());
      if (includeInactive && !canManageRoster(actor)) {
        throw new ApiError(403, "FORBIDDEN", "Not permitted to manage shifts.");
      }
      return json(request, { shifts: await listShifts(db, includeInactive, opsScope) });
    }
    if (method === "POST" && path === "/api/shifts") {
      const raw = await readJson<Record<string, unknown>>(request);
      const pick = (...keys: string[]) => {
        for (const k of keys) if (raw[k] !== undefined && raw[k] !== null) return raw[k];
        return undefined;
      };
      const toBool = (v: unknown): boolean | undefined => {
        if (v === undefined) return undefined;
        if (typeof v === "string") return !["0", "false", "no", ""].includes(v.trim().toLowerCase());
        return Boolean(v);
      };
      const breakRaw = pick("breakMinutes", "break_minutes");
      const body = {
        code: String(pick("code") ?? ""),
        name: pick("name") as string,
        department: pick("department") as Department,
        startTime: pick("startTime", "start_time") as string,
        endTime: pick("endTime", "end_time") as string,
        breakMinutes: breakRaw === undefined ? undefined : Number(breakRaw),
        overnight: toBool(pick("overnight")),
        active: toBool(pick("active")),
        halfDay: toBool(pick("halfDay", "half_day")),
        nightAllowance: toBool(pick("nightAllowance", "night_allowance")),
        color: pick("color") as string | undefined,
      };
      const code = body.code.trim().toUpperCase();
      const existed = code ? await db.first<{ code: string; active: number }>("SELECT code, active FROM shifts WHERE tenant_id = ? AND code = ?", [opsScope.tenantId, code]) : null;
      if (existed && existed.active === 1 && body.active === false) {
        const reassignRaw = raw.reassignToShiftId ?? raw.reassign_to_shift_id;
        const result = await deactivateShiftWithReassignment(db, actor, code, typeof reassignRaw === "string" ? reassignRaw : null, now, opsScope);
        return json(request, { shift: result.shift, created: false, updated: true, deactivated: true, reassignedTo: result.reassignedTo, reassignedStaff: result.reassignedStaff, reassignedRosterEntries: result.reassignedRosterEntries });
      }
      const shift = await upsertShift(db, actor, body, now, opsScope);
      return json(request, { shift, created: !existed, updated: Boolean(existed) }, existed ? 200 : 201);
    }
    const shiftAffectedMatch = /^\/api\/shifts\/(.+)\/affected-staff$/.exec(path);
    if (method === "GET" && shiftAffectedMatch) {
      if (!canManageRoster(actor)) throw new ApiError(403, "FORBIDDEN", "Not permitted to manage shifts.");
      let code = shiftAffectedMatch[1];
      try {
        code = decodeURIComponent(code);
      } catch {
        /* keep raw */
      }
      const info = await listShiftAffectedStaff(db, code, now, actor, opsScope);
      return json(request, { shiftCode: info.code, today: info.today, affectedStaff: info.affectedStaff, affectedCount: info.affectedStaff.length, upcomingRosterEntries: info.upcomingRosterEntries });
    }
    const shiftDeleteMatch = /^\/api\/shifts\/(.+)$/.exec(path);
    if (
      shiftDeleteMatch &&
      (method === "DELETE" || (method === "POST" && shiftDeleteMatch[1].endsWith("/deactivate")))
    ) {
      const rawCode = method === "POST" ? shiftDeleteMatch[1].replace(/\/deactivate$/, "") : shiftDeleteMatch[1];
      let code = rawCode;
      try {
        code = decodeURIComponent(rawCode);
      } catch {
        /* keep raw */
      }
      let reassignTo: string | null = url.searchParams.get("reassignToShiftId") ?? url.searchParams.get("reassign_to_shift_id");
      if (!reassignTo && request.headers.get("content-type")?.includes("application/json")) {
        const body = await readJson<Record<string, unknown>>(request).catch(() => ({}) as Record<string, unknown>);
        const v = body.reassignToShiftId ?? body.reassign_to_shift_id ?? body.reassignToShiftCode;
        if (typeof v === "string") reassignTo = v;
      }
      const result = await deactivateShiftWithReassignment(db, actor, code, reassignTo, now, opsScope);
      return json(request, { shift: result.shift, deactivated: true, reassignedTo: result.reassignedTo, reassignedStaff: result.reassignedStaff, reassignedRosterEntries: result.reassignedRosterEntries });
    }
    if (method === "GET" && path === "/api/holidays") {
      return json(request, { holidays: await listNationalHolidays(db) });
    }
    if (method === "POST" && path === "/api/holidays") {
      const body = await readJson<{ date: string; name: string; state?: string }>(request);
      return json(request, { holiday: await upsertNationalHoliday(db, actor, body, now) }, 201);
    }
    const holidayDeleteMatch = /^\/api\/holidays\/(\d{4}-\d{2}-\d{2})$/.exec(path);
    if (method === "DELETE" && holidayDeleteMatch) {
      return json(request, await deleteNationalHoliday(db, actor, holidayDeleteMatch[1], now));
    }
    if ((method === "PUT" || method === "PATCH") && holidayDeleteMatch) {
      const body = await readJson<{ date?: string; name?: string; state?: string }>(request);
      return json(request, { holiday: await updateNationalHoliday(db, actor, holidayDeleteMatch[1], body ?? {}, now) });
    }
    if (method === "GET" && path === "/api/rosters/effective") {
      const yearMonth = url.searchParams.get("yearMonth") ?? "";
      return json(request, await listEffectiveRoster(db, actor, yearMonth, now, opsScope));
    }
    if (method === "GET" && path === "/api/rosters") {
      const yearMonth = url.searchParams.get("yearMonth") ?? undefined;
      const uid = url.searchParams.get("uid") ?? undefined;
      const department = url.searchParams.get("department") ?? undefined;
      return json(request, { rosters: await listRosters(db, actor, { yearMonth, uid, department }, opsScope) });
    }
    if (method === "POST" && path === "/api/rosters/draft") {
      const body = await readJson<{ uid: string; yearMonth: string; days: Record<string, RosterDayEntry> }>(request);
      return json(request, { roster: await saveRosterDraft(db, actor, body, now, opsScope) });
    }
    if (method === "POST" && path === "/api/rosters/publish") {
      const body = await readJson<{ uids: string[]; yearMonth: string }>(request);
      return json(request, await publishRoster(db, actor, body, now, opsScope));
    }
    if (method === "POST" && path === "/api/rosters/bulk-assign") {
      const body = await readJson<{
        uids: string[];
        yearMonth: string;
        dates: string[];
        dayType: "W" | "R" | "PH";
        shiftCode?: string;
      }>(request);
      return json(request, await bulkAssignRoster(db, actor, body, now, opsScope));
    }
    if (method === "POST" && path === "/api/rosters/copy-last-week") {
      const body = await readJson<{ uids: string[]; targetWeekStart: string }>(request);
      return json(request, await copyLastWeekRoster(db, actor, body, now, opsScope));
    }
    if (method === "POST" && path === "/api/rosters/staff-default-shift") {
      const body = await readJson<{ uid?: string; defaultShiftCode?: string; default_shift_code?: string }>(request);
      return json(request, await updateStaffDefaultShift(db, actor, {
        uid: String(body.uid ?? ""),
        defaultShiftCode: String(body.defaultShiftCode ?? body.default_shift_code ?? ""),
      }, now, opsScope));
    }
    if (method === "GET" && path === "/api/month-locks") {
      return json(request, { locks: await listMonthLocks(db, actor, opsScope) });
    }
    if (method === "POST" && path === "/api/month-locks") {
      const body = await readJson<{ periodKey: string }>(request);
      return json(request, await lockMonthPeriod(db, actor, body.periodKey, now, opsScope));
    }
    const unlockMatch = /^\/api\/month-locks\/([^/]+)$/.exec(path);
    if (method === "DELETE" && unlockMatch) {
      let reason = url.searchParams.get("reason") ?? "";
      if (request.headers.get("content-type")?.includes("application/json")) {
        try {
          const body = await readJson<{ reason?: string }>(request);
          if (typeof body.reason === "string") reason = body.reason;
        } catch (err) {
          console.error("month_lock.unlock_body_unreadable", err instanceof Error ? err.message : String(err));
        }
      } else {
        console.error("month_lock.unlock_no_json_body", decodeURIComponent(unlockMatch[1]));
      }
      await unlockMonthPeriod(db, actor, decodeURIComponent(unlockMatch[1]), reason, now, opsScope);
      return json(request, { ok: true });
    }

    // Overtime
    if (method === "GET" && path === "/api/ot") {
      const status = url.searchParams.get("status") ?? undefined;
      const department = url.searchParams.get("department") ?? undefined;
      return json(request, { otRequests: await listOtRequests(db, actor, {
        status,
        department,
        uid: url.searchParams.get("uid") ?? undefined,
        from: url.searchParams.get("from") ?? undefined,
        to: url.searchParams.get("to") ?? undefined,
      }, opsScope) });
    }
    if (method === "POST" && path === "/api/ot") {
      const body = await readJson<{
        targetUid?: string;
        workDate: string;
        startTime: string;
        endTime: string;
        isEmergency?: boolean;
        replacesUid?: string | null;
        reason?: string;
        overnight?: boolean;
      }>(request);
      return json(request, { ot: await createOtRequest(db, actor, body, now, opsScope) }, 201);
    }
    const otDecideMatch = /^\/api\/ot\/([^/]+)\/(approve|reject)$/.exec(path);
    if (method === "POST" && otDecideMatch) {
      const body = await readJson<{ reason?: string }>(request).catch(() => ({ reason: "" }));
      const ot = await decideOtRequest(
        db,
        actor,
        decodeURIComponent(otDecideMatch[1]),
        otDecideMatch[2] as "approve" | "reject",
        body.reason ?? "",
        now,
        opsScope,
      );
      return json(request, { ot });
    }
    const otClockMatch = /^\/api\/ot\/([^/]+)\/clock$/.exec(path);
    if (method === "POST" && otClockMatch) {
      const body = await readJson<{ action: "ot_in" | "ot_out"; geo?: GeoPayload }>(request);
      const ot = await clockOtPunch(db, actor, decodeURIComponent(otClockMatch[1]), body.action, body.geo ?? {}, now, request.headers.get("cf-connecting-ip"), opsScope);
      return json(request, { ot });
    }
    const otEmergEndMatch = /^\/api\/ot\/([^/]+)\/emergency-end-time$/.exec(path);
    if (method === "POST" && otEmergEndMatch) {
      const body = await readJson<{ endTime: string; reason: string }>(request);
      const ot = await submitEmergencyOtPostMidnightEndTime(db, actor, decodeURIComponent(otEmergEndMatch[1]), body, now, opsScope);
      return json(request, { ot });
    }
    const otVoidMatch = /^\/api\/ot\/([^/]+)\/void$/.exec(path);
    if (method === "POST" && otVoidMatch) {
      const body = await readJson<{ reason?: string }>(request);
      const ot = await voidOtRegisterRow(db, actor, decodeURIComponent(otVoidMatch[1]), String(body.reason || ""), now, opsScope);
      return json(request, { ot });
    }
    const otIdMatch = /^\/api\/ot\/([^/]+)$/.exec(path);
    if (method === "PATCH" && otIdMatch) {
      const body = await readJson<{ startTime?: string; endTime?: string; reason?: string; status?: string; correctionReason?: string }>(request);
      const ot = await editOtRegisterRow(db, actor, decodeURIComponent(otIdMatch[1]), { ...body, correctionReason: String(body.correctionReason || body.reason || "") }, now, opsScope);
      return json(request, { ot });
    }
    if (method === "DELETE" && otIdMatch) {
      const body = await readJson<{ reason?: string }>(request).catch(() => ({ reason: url.searchParams.get("reason") || "" }));
      return json(request, await deleteOtRegisterRow(db, actor, decodeURIComponent(otIdMatch[1]), String(body.reason || url.searchParams.get("reason") || ""), now, opsScope));
    }

    // EA 1955 Leave
    if (method === "GET" && path === "/api/leave/balances") {
      const targetUid = url.searchParams.get("uid") ?? actor.uid;
      if (targetUid !== actor.uid) {
        const targetUser = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [targetUid]);
        if (!targetUser) throw new ApiError(404, "USER_NOT_FOUND", "User not found.");
        if (!canAccessPerson(actor, targetUid, targetUser.department)) {
          throw new ApiError(403, "FORBIDDEN", "Not permitted to view another staff member's leave balances.");
        }
      }
      const yearParam = url.searchParams.get("year");
      const year = yearParam ? Number(yearParam) : undefined;
      const balances = await getLeaveBalances(db, targetUid, Number.isFinite(year) ? year : undefined, now, opsScope);
      if (!canViewStatutoryLeaveEntitlements(actor)) {
        const { mc: _mc, hosp: _hosp, ml: _ml, pl: _pl, cl: _cl, mrl: _mrl, ...visible } = balances;
        return json(request, visible);
      }
      return json(request, balances);
    }
    if (method === "GET" && (path === "/api/leave" || path === "/api/leave/pending")) {
      const status = url.searchParams.get("status") ?? undefined;
      const department = url.searchParams.get("department") ?? undefined;
      const uid = url.searchParams.get("uid") ?? undefined;
      const pendingOnly = path === "/api/leave/pending" || url.searchParams.get("pending") === "true";
      return json(request, {
        leaves: await listLeaveRequests(db, actor, {
          status, department, uid, pendingOnly,
          month: url.searchParams.get("month") || undefined,
          leaveType: url.searchParams.get("leaveType") || undefined,
          limit: url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : undefined,
        }, opsScope),
      });
    }
    if (method === "POST" && path === "/api/leave") {
      const body = await readJson<{
        leaveType: LeaveType;
        startDate: string;
        endDate: string;
        halfDay?: "AM" | "PM" | null;
        days?: number;
        mcR2Key?: string | null;
        reason?: string;
      }>(request);
      return json(request, { leave: await applyLeave(db, actor, body, now, opsScope) }, 201);
    }
    const leaveCancelMatch = /^\/api\/leave\/([^/]+)\/cancel$/.exec(path);
    if (method === "POST" && leaveCancelMatch) {
      return json(request, { leave: await cancelLeave(db, actor, decodeURIComponent(leaveCancelMatch[1]), now, opsScope) });
    }
    const leaveDeletionMatch = /^\/api\/leave\/([^/]+)\/deletion-request$/.exec(path);
    if (method === "POST" && leaveDeletionMatch) {
      const body = await readJson<{ reason?: unknown }>(request);
      return json(request, { request: await requestLeaveDeletion(db, actor, decodeURIComponent(leaveDeletionMatch[1]), body.reason, now, opsScope) }, 201);
    }
    if (method === "GET" && path === "/api/leave-admin") {
      return json(request, await getLeaveAdminOverview(db, actor, now, url.searchParams.get("closingYear"), opsScope));
    }
    if (method === "POST" && path === "/api/leave-admin/carry-forward") {
      const body = await readJson<{ uid?: unknown; days?: unknown; reason?: unknown }>(request);
      return json(request, { request: await requestCarryForward(db, actor, body, now, opsScope) }, 201);
    }
    if (method === "POST" && path === "/api/leave-admin/carry-forward/confirm") {
      const body = await readJson<{ uid?: unknown; days?: unknown; reason?: unknown }>(request);
      return json(request, { confirmation: await confirmCarryForward(db, actor, body, now) });
    }
    if (method === "POST" && path === "/api/leave-admin/settlements") {
      const body = await readJson<{ uid?: unknown; closingYear?: unknown; option?: unknown; note?: unknown }>(request);
      return json(request, { settlement: await settleNegativeLeave(db, actor, body, now, opsScope) }, 201);
    }
    const adminDecideMatch = /^\/api\/leave-admin\/(carry-forward|deletions)\/([^/]+)\/(approve|reject)$/.exec(path);
    if (method === "POST" && adminDecideMatch) {
      const decide = adminDecideMatch[1] === "carry-forward" ? decideCarryForward : decideLeaveDeletion;
      return json(request, { request: await decide(db, actor, decodeURIComponent(adminDecideMatch[2]), adminDecideMatch[3] as "approve" | "reject", now, opsScope) });
    }
    const leaveDecideMatch = /^\/api\/leave\/([^/]+)\/(approve|reject)$/.exec(path);
    if (method === "POST" && leaveDecideMatch) {
      const res = await decideLeave(
        db,
        actor,
        decodeURIComponent(leaveDecideMatch[1]),
        leaveDecideMatch[2] as "approve" | "reject",
        now,
        opsScope,
      );
      return json(request, res);
    }

    // Operations: Rooms, Task Claim, Maintenance Inventory, Linen, Lost & Found, Attachments, Owner KPI
    if (method === "GET" && path === "/api/rooms") {
      const floorParam = url.searchParams.get("floor");
      return json(request, { rooms: await listRooms(db, floorParam ? Number(floorParam) : undefined, opsScope) });
    }
    const roomPatchMatch = /^\/api\/rooms\/([^/]+)$/.exec(path);
    if (method === "PATCH" && roomPatchMatch) {
      const body = await readJson<{
        occupancyStatus?: string;
        cleanlinessStatus?: string;
        inspectionStatus?: string;
        blockStatus?: string;
        maintenanceStatus?: string;
      }>(request);
      const room = await updateRoomStatus(db, actor, decodeURIComponent(roomPatchMatch[1]), body, now, opsScope);
      if (body.blockStatus === "dnd" || body.blockStatus === "refused") {
        try {
          await runDispatch(db, now, opsScope);
        } catch (err) {
          console.info("hk dispatch skipped after DND/Refused", { room: decodeURIComponent(roomPatchMatch[1]), error: err instanceof Error ? err.message : String(err) });
        }
      }
      return json(request, { room });
    }
    const roomAssignMatch = /^\/api\/rooms\/([^/]+)\/assign$/.exec(path);
    if (method === "POST" && roomAssignMatch) {
      const body = await readJson<{
        assigneeUid?: string | null;
        assigneeName?: string | null;
        action?: "assign" | "start" | "complete" | "inspect";
        taskType?: "checkout" | "stayover" | "deep_clean" | "inspection" | "turndown";
        expectedMinutes?: number;
      }>(request);
      if ((body.action ?? "assign") === "start") {
        await assertFloorStockBeforeRoomStart(db, actor, decodeURIComponent(roomAssignMatch[1]), now, opsScope);
      }
      const res = await assignOrUpdateRoomTask(db, actor, decodeURIComponent(roomAssignMatch[1]), body, now, opsScope);
      if (body.action === "complete") {
        try {
          await runDispatch(db, now, opsScope);
        } catch (err) {
          console.info("hk dispatch skipped after room complete", { room: decodeURIComponent(roomAssignMatch[1]), error: err instanceof Error ? err.message : String(err) });
        }
      } else if (res.task) {
        try {
          await trackManualAssignment(db, String(res.task.id), now, opsScope);
        } catch (err) {
          console.info("trackManualAssignment failed after room assign/start", { taskId: res.task.id, error: err instanceof Error ? err.message : String(err) });
          throw err;
        }
      }
      return json(request, res);
    }
    if (method === "GET" && path === "/api/room-blocks") {
      return json(request, await listRoomBlocks(db, actor, now, opsScope));
    }
    if (method === "POST" && path === "/api/room-blocks") {
      const body = await readJson<{ room?: string; action?: string; reason?: string; photo?: string | null }>(request);
      return json(request, await createRoomBlockRequest(db, actor, body, now, opsScope), 201);
    }
    if (method === "GET" && path === "/api/pci") {
      return json(request, await listActivePci(db, actor, opsScope));
    }
    if (method === "POST" && path === "/api/pci") {
      const body = await readJson<{ room?: string }>(request);
      return json(request, await createPci(db, actor, body, now, opsScope), 201);
    }
    const pciMatch = /^\/api\/pci\/([^/]+)$/.exec(path);
    if (method === "PATCH" && pciMatch) {
      const body = await readJson<Parameters<typeof updatePci>[3]>(request);
      return json(request, await updatePci(db, actor, decodeURIComponent(pciMatch[1]), body, now, opsScope));
    }
    if (method === "GET" && path === "/api/housekeeping/shift-staff") {
      const shift = await listHousekeepingShiftStaff(db, actor, now, opsScope);
      return json(request, { ...shift, workflow: await getWorkflow(db, actor, now, opsScope) });
    }
    if (method === "GET" && path === "/api/housekeeping/workflow") {
      return json(request, { workflow: await getWorkflow(db, actor, now, opsScope) });
    }
    if (method === "POST" && path === "/api/housekeeping/workflow") {
      const body = await readJson<WorkflowAction>(request);
      return json(request, await applyWorkflowAction(db, actor, body, now, opsScope));
    }
    const taskClaimMatch = /^\/api\/(?:housekeeping|operations)\/tasks\/([^/]+)\/claim$/.exec(path);
    if (method === "POST" && taskClaimMatch) {
      const task = await claimHousekeepingTask(db, actor, decodeURIComponent(taskClaimMatch[1]), now, opsScope);
      if (task?.id) {
        try {
          await trackManualAssignment(db, String(task.id), now, opsScope);
        } catch (err) {
          console.info("trackManualAssignment failed after task claim", { taskId: task.id, error: err instanceof Error ? err.message : String(err) });
          throw err;
        }
      } else {
        console.info("task claim skipped duty eval: claim returned no task", { taskId: decodeURIComponent(taskClaimMatch[1]) });
      }
      return json(request, { task });
    }

    // Maintenance Inventory (READ-ONLY list; mutations strictly Maintenance Manager in Admin mode)
    if (method === "GET" && path === "/api/maintenance/inventory") {
      if (!canViewMaintenanceInventory(actor)) {
        throw new ApiError(403, "FORBIDDEN", "Maintenance inventory is visible only to Maintenance, Accounts, HM, Admin, and Superuser.");
      }
      return json(request, { items: await listMaintenanceInventory(db, opsScope) });
    }
    if (method === "POST" && path === "/api/maintenance/inventory") {
      const body = await readJson<{
        adminMode?: boolean;
        sku: string;
        name: string;
        category: string;
        unit?: string;
        quantity: number;
        minStock?: number;
        location?: string;
      }>(request);
      const adminMode = body.adminMode === true || request.headers.get("x-admin-mode") === "true";
      return json(request, { item: await createMaintenanceInventoryItem(db, actor, adminMode, body, now, opsScope) }, 201);
    }
    const invPatchMatch = /^\/api\/maintenance\/inventory\/([^/]+)$/.exec(path);
    if (method === "PATCH" && invPatchMatch) {
      const body = await readJson<{
        adminMode?: boolean;
        quantity?: number;
        minStock?: number;
        location?: string;
        name?: string;
      }>(request);
      const adminMode = body.adminMode === true || request.headers.get("x-admin-mode") === "true";
      return json(request, {
        item: await updateMaintenanceInventoryItem(db, actor, adminMode, decodeURIComponent(invPatchMatch[1]), body, now, opsScope),
      });
    }
    if (method === "POST" && path === "/api/maintenance/purchase-requests") {
      const body = await readJson<{
        inventoryId?: string | null;
        itemName: string;
        quantity: number;
        estimatedCost?: number;
        vendorName?: string;
        reason?: string;
      }>(request);
      if (!canViewMaintenanceTeamTools(actor)) {
        throw new ApiError(403, "FORBIDDEN", "Maintenance item requests are available only to the Maintenance team, HM, Admin, and Superuser.");
      }
      return json(request, { purchaseRequest: await createPurchaseRequest(db, actor, body, now, opsScope) }, 201);
    }

    // Linen Vendor Management
    if (method === "GET" && (path === "/api/linen/batches" || path === "/api/operations/linen/batches")) {
      return json(request, { batches: await listLinenVendorBatches(db, actor, opsScope) });
    }
    if (method === "POST" && (path === "/api/linen/batches" || path === "/api/operations/linen/batches")) {
      const body = await readJson<{
        vendorName: string;
        manifestNo: string;
        sentDate: string;
        sentItems: Record<string, number>;
      }>(request);
      return json(request, { batch: await createLinenVendorBatch(db, actor, body, now, opsScope) }, 201);
    }
    const linenReturnMatch = /^\/api\/(?:operations\/)?linen\/batches\/([^/]+)\/return$/.exec(path);
    if (method === "POST" && linenReturnMatch) {
      const body = await readJson<{
        returnedItems: Record<string, number>;
        claimAmount?: number;
        claimNotes?: string;
        invoiceNo?: string;
        invoiceAmount?: number;
      }>(request);
      return json(request, { batch: await recordLinenVendorReturn(db, actor, decodeURIComponent(linenReturnMatch[1]), body, now, opsScope) });
    }

    // eZee PMS Reconciliation Worklist
    if (method === "GET" && (path === "/api/ezee/reconciliation" || path === "/api/pms/reconciliation")) {
      const status = url.searchParams.get("status") ?? undefined;
      return json(request, { items: await listEzeeReconciliation(db, actor, { status }) });
    }

    if (method === "GET" && path === "/api/maintenance/tickets") {
      return json(request, { tickets: await listMaintenanceTickets(db, actor, opsScope) });
    }
    if (method === "POST" && path === "/api/maintenance/tickets") {
      const body = await readJson<Record<string, unknown>>(request);
      return json(request, { ticket: await createMaintenanceTicket(db, actor, body, now, opsScope) }, 201);
    }
    const ticketResolveMatch = /^\/api\/maintenance\/tickets\/([^/]+)\/resolve$/.exec(path);
    if (method === "POST" && ticketResolveMatch) {
      return json(request, { ticket: await resolveMaintenanceTicket(db, actor, decodeURIComponent(ticketResolveMatch[1]), now, opsScope) });
    }
    if (method === "GET" && path === "/api/guest-requests") {
      return json(request, { guestRequests: await listGuestRequests(db, actor, opsScope) });
    }
    if (method === "POST" && path === "/api/guest-requests") {
      const body = await readJson<Record<string, unknown>>(request);
      return json(request, { guestRequest: await createGuestRequest(db, actor, body, now, opsScope) }, 201);
    }
    const guestCompleteMatch = /^\/api\/guest-requests\/([^/]+)\/complete$/.exec(path);
    if (method === "POST" && guestCompleteMatch) {
      return json(request, { guestRequest: await completeGuestRequest(db, actor, decodeURIComponent(guestCompleteMatch[1]), now, opsScope) });
    }

    // Lost & Found
    if (method === "GET" && (path === "/api/lost-and-found" || path === "/api/operations/lost-found")) {
      return json(request, { items: await listLostAndFoundMasked(db, opsScope) });
    }
    if (method === "POST" && (path === "/api/lost-and-found" || path === "/api/operations/lost-found")) {
      const body = await readJson<{ roomNumber?: string; itemDescription?: string; description?: string }>(request);
      return json(request, { item: await createLostAndFoundItem(db, actor, body, now, opsScope) }, 201);
    }
    const lfClaimMatch = /^\/api\/(?:lost-and-found|operations\/lost-found)\/([^/]+)\/claim$/.exec(path);
    if (method === "POST" && lfClaimMatch) {
      const body = await readJson<{ claimantName: string; claimantIdFull?: string; notes?: string }>(request);
      return json(request, { item: await claimLostAndFoundItem(db, actor, decodeURIComponent(lfClaimMatch[1]), body, now, opsScope) });
    }
    const lfDetailMatch = /^\/api\/(?:lost-and-found|operations\/lost-found)\/([^/]+)$/.exec(path);
    if (method === "GET" && lfDetailMatch) {
      return json(request, { item: await getLostAndFoundDetail(db, actor, decodeURIComponent(lfDetailMatch[1]), opsScope) });
    }

    // Attachments (MC Proof Upload & Authorized Download)
    if (method === "POST" && path === "/api/attachments") {
      const body = await readJson<{ kind?: string; filename?: string; contentType?: string; dataBase64?: string }>(request);
      return json(request, { attachment: await uploadAttachment(db, actor, body, now) }, 201);
    }
    if (method === "GET" && path.startsWith("/api/attachments/")) {
      const key = decodeURIComponent(path.slice("/api/attachments/".length));
      const att = await getAttachment(db, actor, key);
      return json(request, { attachment: att });
    }

    // Daily Owner KPI Dashboard (Q4=A: HM, Admin, Superuser only)
    if (method === "GET" && path === "/api/dashboard/owner-kpi") {
      if (!canViewOwnerKpi(actor)) {
        throw new ApiError(403, "FORBIDDEN", "Only Hotel Manager, Admin, or Superuser may access the Daily Owner KPI Dashboard.");
      }
      const date = url.searchParams.get("date") ?? undefined;
      return json(request, await getDailyOwnerKpiDashboard(db, date, opsScope));
    }

    // Reports & Exports (Operational Hours ONLY — zero payroll)
    if (method === "GET" && path === "/api/reports/operational-hours") {
      const fromDate = url.searchParams.get("from") ?? "";
      const toDate = url.searchParams.get("to") ?? "";
      const department = url.searchParams.get("department") ?? undefined;
      const format = url.searchParams.get("format") ?? "json";
      const report = await getOperationalHoursReport(db, actor, { fromDate, toDate, department }, opsScope);
      if (format === "csv") return csv(request, formatOperationalHoursCsv(report.rows), report.filename);
      return json(request, report);
    }
    if (method === "GET" && path === "/api/reports/monthly") {
      const periodKey = periodKeyFromSearch(url.searchParams);
      const department = url.searchParams.get("department") ?? undefined;
      const format = url.searchParams.get("format") ?? "json";
      const report = await getMonthlyOperationalHours(db, actor, periodKey, department, opsScope);
      if (format === "csv") return csv(request, formatOperationalHoursCsv(report.rows), report.filename);
      return json(request, report);
    }
    const registerMatch = /^\/api\/reports\/register\/([^/]+)$/.exec(path);
    if (method === "GET" && registerMatch) {
      const range = await resolveRegisterDateRange(db, url.searchParams);
      return json(request, await getPersonAttendanceRegister(db, actor, decodeURIComponent(registerMatch[1]), range.fromDate, range.toDate, opsScope));
    }
    if (method === "GET" && path === "/api/reports/ot") {
      const fromDate = url.searchParams.get("from") ?? "";
      const toDate = url.searchParams.get("to") ?? "";
      const department = url.searchParams.get("department") ?? undefined;
      return json(request, { rows: await getOtHoursReport(db, actor, fromDate, toDate, department, opsScope) });
    }

    // Notifications, Announcements & Settings
    if (method === "GET" && path === "/api/notifications") {
      return json(request, { notifications: await listMyNotifications(db, actor) });
    }
    const notifReadMatch = /^\/api\/notifications\/([^/]+)\/read$/.exec(path);
    if (method === "POST" && notifReadMatch) {
      await markNotificationRead(db, actor.uid, decodeURIComponent(notifReadMatch[1]), now);
      return json(request, { ok: true });
    }
    if (method === "GET" && path === "/api/announcements") {
      return json(request, { announcements: await listAnnouncements(db, actor) });
    }
    if (method === "POST" && path === "/api/announcements") {
      const body = await readJson<{ audience?: string; text: string }>(request);
      return json(request, { announcement: await postAnnouncement(db, actor, body, now) }, 201);
    }
    const annAckMatch = /^\/api\/announcements\/([^/]+)\/ack$/.exec(path);
    if (method === "POST" && annAckMatch) {
      return json(request, await acknowledgeAnnouncement(db, actor, decodeURIComponent(annAckMatch[1]), now));
    }
    const annDeleteMatch = /^\/api\/announcements\/([^/]+)$/.exec(path);
    if (method === "DELETE" && annDeleteMatch) {
      return json(request, await deleteAnnouncement(db, actor, decodeURIComponent(annDeleteMatch[1]), now));
    }
    if (method === "GET" && path === "/api/settings") {
      const settings = await getSettings(db);
      if (!canViewHousekeepingInventory(actor)) {
        for (const key of ["linen_inventory", "amenities_inventory", "fixture_inventory"]) delete settings[key];
      }
      if (!isAdminLike(actor.role) && actor.role !== "hm" && actor.role !== "hr") {
        for (const key of ["hotel_wifi_ips", "hotel_wifi_last_sync_at", "hotel_wifi_synced_ip"]) delete settings[key];
      }
      if (!canViewStatutoryLeaveEntitlements(actor)) delete settings[LABOR_LAW_LEAVE_KEY];
      return json(request, { settings: stripInternalSettings(settings) });
    }
    if (method === "PUT" && path === "/api/settings") {
      const body = await readJson<{ key: string; value: unknown }>(request);
      return json(request, await updateSetting(db, actor, body.key, body.value, now));
    }

    if (method === "GET" && path === "/api/staff-requests") {
      const sql = createSqlAdapterFromSqlDatabase(db);
      const ctx = requestContextFromSessionUser(actor);
      return json(request, { staffRequests: await listStaffRequests(sql, ctx, actor) });
    }
    if (method === "POST" && path === "/api/staff-requests") {
      const body = await readJson<{
        room_or_area?: unknown;
        roomOrArea?: unknown;
        details?: unknown;
        urgent?: unknown;
      }>(request);
      const sql = createSqlAdapterFromSqlDatabase(db);
      const ctx = requestContextFromSessionUser(actor);
      const eventBus = createDefaultOpsEventBus({ db });
      return json(request, { staffRequest: await createStaffRequest(sql, ctx, eventBus, actor, body, now) }, 201);
    }
    const staffDecideMatch = /^\/api\/staff-requests\/([^/]+)\/decide$/.exec(path);
    if (method === "POST" && staffDecideMatch) {
      const body = await readJson<{ decision?: unknown; comment?: unknown }>(request);
      const sql = createSqlAdapterFromSqlDatabase(db);
      const ctx = requestContextFromSessionUser(actor);
      const eventBus = createDefaultOpsEventBus({ db });
      return json(request, {
        staffRequest: await decideStaffRequest(sql, ctx, eventBus, actor, decodeURIComponent(staffDecideMatch[1]), body, now),
      });
    }

    // Offline Sync Queue
    if (method === "POST" && path === "/api/sync") {
      const body = await readJson<SyncOpInput>(request);
      const idempotencyKey = request.headers.get("idempotency-key") ?? body.clientOpId;
      const res = await processSyncOp(db, actor, { ...body, clientOpId: idempotencyKey }, now, opsScope);
      return json(request, res, res.status === "conflict" ? 409 : 200);
    }

    // Audit Log Verification & Backup/Restore
    if (method === "GET" && path === "/api/audit/verify") {
      if (!canReadAuditLog(actor)) {
        throw new ApiError(403, "FORBIDDEN", "Not permitted to verify audit log.");
      }
      return json(request, await verifyAuditChain(db));
    }
    if (method === "GET" && path === "/api/backup/export") {
      if (!isAdminLike(actor)) {
        throw new ApiError(403, "FORBIDDEN", "Only Admin or Superuser can export backups.");
      }
      return json(request, await createBackupSnapshot(db, now, { signingSecret: env.backupSigningSecret }));
    }
    if (method === "POST" && path === "/api/backup/restore") {
      if (!isAdminLike(actor)) {
        throw new ApiError(403, "FORBIDDEN", "Only Admin or Superuser can restore backups.");
      }
      const body = await readJson<BackupSnapshot & { confirmPassword?: string }>(request);
      // M002: Require recent re-authentication (confirmPassword OR session created within last 15 minutes)
      const sessionAgeMs = now.getTime() - new Date(session.sessionCreatedAt).getTime();
      if (typeof body.confirmPassword === "string" && body.confirmPassword.length > 0) {
        const actorRow = await db.first<UserRecord>("SELECT password_hash FROM users WHERE uid = ?", [actor.uid]);
        if (!actorRow || !(await verifyPassword(body.confirmPassword, actorRow.password_hash))) {
          throw new ApiError(401, "REAUTH_FAILED", "Password confirmation failed for backup restore.");
        }
      } else if (sessionAgeMs > 15 * 60 * 1000) {
        throw new ApiError(401, "REAUTH_REQUIRED", "Recent re-authentication (confirmPassword or login within 15 minutes) is required to restore a backup.");
      }
      return json(
        request,
        await restoreBackupSnapshot(db, body, {
          actor: { uid: actor.uid, role: actor.role },
          signingSecret: env.backupSigningSecret,
        }),
      );
    }

    return json(request, { error: "NOT_FOUND", message: `No route for ${method} ${path}` }, 404);
  } catch (err) {
    if (err instanceof ApiError) {
      return json(request, { error: err.code, message: err.message, ...(err.details ?? {}) }, err.status);
    }
    return json(request, { error: "INTERNAL_ERROR", message: "Internal server error." }, 500);
  }
}
