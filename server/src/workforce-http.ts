import type { Hono } from "hono";
import { csvResponse, jsonResponse, readJsonObject, requireStaffActor, resolveSql, type OpsAppDeps } from "./ops-app-helpers.ts";
import { ApiError } from "./db.ts";
import { opsScopeFromContext } from "./framework/ops-scope.ts";
import { createDefaultOpsEventBus } from "./framework/event-bus.ts";
import { correctAttendance, getAttendanceToday, listClockFailures, manualAdjustAttendance, recordClockPunch, type GeoPayload } from "./attendance-clock.ts";
import { applyLeave, cancelLeave, decideLeave, getLeaveBalances, listLeaveRequests, type LeaveType } from "./leave.ts";
import { confirmCarryForward, decideCarryForward, decideLeaveDeletion, getLeaveAdminOverview, requestCarryForward, requestLeaveDeletion, settleNegativeLeave } from "./leave-admin.ts";
import { clockOtPunch, createOtRequest, decideOtRequest, deleteOtRegisterRow, editOtRegisterRow, listOtRequests, nearbyRegularShifts, submitEmergencyOtPostMidnightEndTime, voidOtRegisterRow } from "./ot.ts";
import { canAccessPerson, canManageRoster, canViewStatutoryLeaveEntitlements } from "./rbac.ts";
import { getOnDutySnapshot } from "./on-duty.ts";
import { formatOperationalHoursCsv, getMonthlyOperationalHours, getOperationalHoursReport, getOtHoursReport, getPersonAttendanceRegister, periodKeyFromSearch, resolveRegisterDateRange } from "./reports.ts";
import { releaseTopUpDutiesForUid, runDispatch } from "./hk-workflow.ts";
import {
  bulkAssignRoster,
  copyLastWeekRoster,
  deactivateShiftWithReassignment,
  listEffectiveRoster,
  listRosters,
  listShiftAffectedStaff,
  listMonthLocks,
  listShifts,
  lockMonthPeriod,
  publishRoster,
  saveRosterDraft,
  unlockMonthPeriod,
  updateStaffDefaultShift,
  upsertShift,
  type RosterDayEntry,
} from "./rosters.ts";
import type { Department, MyoaEnv, UserRecord } from "./types.ts";
import { setAttendanceStartFromFirstClockIn } from "./attendance-start.ts";
import {
  deletePushSubscription,
  parsePushSubscription,
  savePushSubscription,
} from "./settings.ts";

interface OpsBindings {
  Bindings: MyoaEnv;
}

function pick(raw: Record<string, unknown>, ...keys: string[]) {
  for (const k of keys) if (raw[k] !== undefined && raw[k] !== null) return raw[k];
  return undefined;
}

function toBool(v: unknown): boolean | undefined {
  if (v === undefined) return undefined;
  if (typeof v === "string") return !["0", "false", "no", ""].includes(v.trim().toLowerCase());
  return Boolean(v);
}

export function mountWorkforceRoutes(app: Hono<OpsBindings>, deps: OpsAppDeps): void {
  const withActor = async (c: { req: { raw: Request }; env: MyoaEnv }) => {
    const now = deps.now ?? new Date();
    const { sql, db } = resolveSql(deps, c.env);
    const { ctx, actor } = await requireStaffActor(c.req.raw, deps, sql, db, now);
    const eventBus = deps.eventBus ?? createDefaultOpsEventBus({ db });
    const scope = opsScopeFromContext(ctx, eventBus, sql);
    return { now, sql, db, ctx, actor, scope, request: c.req.raw };
  };

  app.get("/api/on-duty", async (c) => {
    const { sql, ctx, actor, now, request } = await withActor(c);
    const url = new URL(request.url);
    const snapshot = await getOnDutySnapshot(sql, ctx, actor, {
      at: url.searchParams.get("at"),
      compareAt: url.searchParams.get("compareAt"),
    }, now);
    return jsonResponse(request, snapshot);
  });

  app.get("/api/attendance/today", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const today = await getAttendanceToday(db, actor, now, scope);
    return jsonResponse(request, { ...today, regularShifts: await nearbyRegularShifts(db, actor.uid, today.workDate, scope) });
  });

  app.post("/api/attendance/clock", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as { action?: "in" | "out"; geo?: GeoPayload; earlyOutReason?: string };
    if (body.action !== "in" && body.action !== "out") {
      throw new ApiError(400, "INVALID_ACTION", "action must be 'in' or 'out'.");
    }
    const res = await recordClockPunch(db, actor, { action: body.action, geo: body.geo ?? {}, earlyOutReason: body.earlyOutReason, requestIp: request.headers.get("cf-connecting-ip") }, now, scope);
    if (body.action === "out") {
      try {
        await releaseTopUpDutiesForUid(db, actor.uid, now, actor.role, scope);
      } catch (err) {
        console.error("hk_topup_duty_released_clockout failed after clock-out", { uid: actor.uid, error: err instanceof Error ? err.message : String(err) });
        throw err;
      }
    }
    if (actor.department === "Housekeeping") {
      try {
        await runDispatch(db, now, scope);
      } catch (err) {
        console.error("hk_dispatch.skipped_after_clock", actor.uid, err instanceof Error ? err.message : String(err));
      }
    }
    return jsonResponse(request, res);
  });

  app.patch("/api/attendance/ledger/:id", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as {
      clockInTime?: string;
      clockOutTime?: string;
      normalShiftHours?: number;
      verifiedOtHours?: number;
      excused?: boolean;
      reason?: string;
    };
    const updated = await manualAdjustAttendance(db, actor, decodeURIComponent(c.req.param("id")), { ...body, reason: body.reason ?? "" }, now, scope);
    return jsonResponse(request, { ledger: updated });
  });

  app.post("/api/attendance/correct", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as {
      uid?: string;
      workDate?: string;
      clockInTime?: string;
      clockOutTime?: string;
      clockIn?: string;
      clockOut?: string;
      markPresent?: boolean;
      excuseLate?: boolean;
      reason?: string;
    };
    const ledger = await correctAttendance(db, actor, {
      uid: String(body.uid || ""),
      workDate: String(body.workDate || ""),
      clockInTime: body.clockInTime ?? body.clockIn,
      clockOutTime: body.clockOutTime ?? body.clockOut,
      markPresent: Boolean(body.markPresent),
      excuseLate: Boolean(body.excuseLate),
      reason: String(body.reason || ""),
    }, now, scope);
    return jsonResponse(request, { ledger });
  });

  app.get("/api/attendance/failures", async (c) => {
    const { db, actor, scope, request } = await withActor(c);
    const deptFilter = new URL(request.url).searchParams.get("department");
    return jsonResponse(request, { failures: await listClockFailures(db, actor, deptFilter, scope) });
  });

  app.post("/api/attendance/start-from-first-clock-in", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const raw = await readJsonObject(request);
    const uids = Array.isArray(raw.uids) ? raw.uids.map((u) => String(u)) : undefined;
    const allMissing = raw.allMissing === true || raw.all_missing === true;
    return jsonResponse(request, await setAttendanceStartFromFirstClockIn(db, actor, { uids, allMissing }, now, scope));
  });

  app.get("/api/push/config", async (c) => {
    const { request } = await withActor(c);
    const vapidPublicKey = String(c.env?.VAPID_PUBLIC_KEY || deps.routerEnv?.vapidPublicKey || "").trim();
    if (!vapidPublicKey) {
      console.error("push.config_missing_vapid_public_key");
      return jsonResponse(request, { configured: false, vapidPublicKey: null });
    }
    return jsonResponse(request, { configured: true, vapidPublicKey });
  });

  app.post("/api/push/subscribe", async (c) => {
    const { db, actor, now, request } = await withActor(c);
    const raw = await readJsonObject(request);
    const subscription = parsePushSubscription(raw);
    const saved = await savePushSubscription(db, actor.uid, subscription, now);
    return jsonResponse(request, { subscribed: true, endpoint: saved.endpoint });
  });

  app.delete("/api/push/subscribe", async (c) => {
    const { db, actor, now, request } = await withActor(c);
    const result = await deletePushSubscription(db, actor.uid, now);
    return jsonResponse(request, result);
  });

  app.get("/api/shifts", async (c) => {
    const { db, actor, scope, request } = await withActor(c);
    const includeInactive = ["1", "true", "all"].includes(String(new URL(request.url).searchParams.get("includeInactive") ?? "").toLowerCase());
    if (includeInactive && !canManageRoster(actor)) {
      throw new ApiError(403, "FORBIDDEN", "Not permitted to manage shifts.");
    }
    return jsonResponse(request, { shifts: await listShifts(db, includeInactive, scope) });
  });

  app.post("/api/shifts", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const raw = await readJsonObject(request);
    const breakRaw = pick(raw, "breakMinutes", "break_minutes");
    const body = {
      code: String(pick(raw, "code") ?? ""),
      name: pick(raw, "name") as string,
      department: pick(raw, "department") as Department,
      startTime: pick(raw, "startTime", "start_time") as string,
      endTime: pick(raw, "endTime", "end_time") as string,
      breakMinutes: breakRaw === undefined ? undefined : Number(breakRaw),
      overnight: toBool(pick(raw, "overnight")),
      active: toBool(pick(raw, "active")),
      halfDay: toBool(pick(raw, "halfDay", "half_day")),
      nightAllowance: toBool(pick(raw, "nightAllowance", "night_allowance")),
      color: pick(raw, "color") as string | undefined,
    };
    const code = body.code.trim().toUpperCase();
    const existed = code ? await scope.sql?.queryOne<{ code: string; active: number }>("SELECT code, active FROM shifts WHERE tenant_id = ? AND code = ?", [scope.tenantId, code]) ?? null : null;
    if (existed && existed.active === 1 && body.active === false) {
      const reassignRaw = raw.reassignToShiftId ?? raw.reassign_to_shift_id;
      const result = await deactivateShiftWithReassignment(db, actor, code, typeof reassignRaw === "string" ? reassignRaw : null, now, scope);
      return jsonResponse(request, { shift: result.shift, created: false, updated: true, deactivated: true, reassignedTo: result.reassignedTo, reassignedStaff: result.reassignedStaff, reassignedRosterEntries: result.reassignedRosterEntries });
    }
    const shift = await upsertShift(db, actor, body, now, scope);
    return jsonResponse(request, { shift, created: !existed, updated: Boolean(existed) }, existed ? 200 : 201);
  });

  app.get("/api/shifts/:code/affected-staff", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    if (!canManageRoster(actor)) throw new ApiError(403, "FORBIDDEN", "Not permitted to manage shifts.");
    let code = c.req.param("code");
    try { code = decodeURIComponent(code); } catch { console.error("shift.affected_staff_decode_failed", code); }
    const info = await listShiftAffectedStaff(db, code, now, actor, scope);
    return jsonResponse(request, { shiftCode: info.code, today: info.today, affectedStaff: info.affectedStaff, affectedCount: info.affectedStaff.length, upcomingRosterEntries: info.upcomingRosterEntries });
  });

  const deactivateShiftRoute = async (c: { req: { raw: Request; param: (name: string) => string }; env: MyoaEnv }) => {
    const { db, actor, now, scope, request } = await withActor(c);
    let code = c.req.param("code");
    try { code = decodeURIComponent(code); } catch { console.error("shift.deactivate_decode_failed", code); }
    const url = new URL(request.url);
    let reassignTo: string | null = url.searchParams.get("reassignToShiftId") ?? url.searchParams.get("reassign_to_shift_id");
    if (!reassignTo && request.headers.get("content-type")?.includes("application/json")) {
      const body = await readJsonObject(request).catch(() => {
        console.error("shift.deactivate_body_unreadable", code);
        return {} as Record<string, unknown>;
      });
      const v = body.reassignToShiftId ?? body.reassign_to_shift_id ?? body.reassignToShiftCode;
      if (typeof v === "string") reassignTo = v;
    }
    const result = await deactivateShiftWithReassignment(db, actor, code, reassignTo, now, scope);
    return jsonResponse(request, { shift: result.shift, deactivated: true, reassignedTo: result.reassignedTo, reassignedStaff: result.reassignedStaff, reassignedRosterEntries: result.reassignedRosterEntries });
  };
  app.delete("/api/shifts/:code", deactivateShiftRoute);
  app.post("/api/shifts/:code/deactivate", deactivateShiftRoute);

  app.get("/api/rosters/effective", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    return jsonResponse(request, await listEffectiveRoster(db, actor, new URL(request.url).searchParams.get("yearMonth") ?? "", now, scope));
  });
  app.get("/api/rosters", async (c) => {
    const { db, actor, scope, request } = await withActor(c);
    const url = new URL(request.url);
    return jsonResponse(request, { rosters: await listRosters(db, actor, { yearMonth: url.searchParams.get("yearMonth") ?? undefined, uid: url.searchParams.get("uid") ?? undefined, department: url.searchParams.get("department") ?? undefined }, scope) });
  });
  app.post("/api/rosters/draft", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as { uid: string; yearMonth: string; days: Record<string, RosterDayEntry> };
    return jsonResponse(request, { roster: await saveRosterDraft(db, actor, body, now, scope) });
  });
  app.post("/api/rosters/publish", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as { uids: string[]; yearMonth: string };
    return jsonResponse(request, await publishRoster(db, actor, body, now, scope));
  });
  app.post("/api/rosters/bulk-assign", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as { uids: string[]; yearMonth: string; dates: string[]; dayType: "W" | "R" | "PH"; shiftCode?: string };
    return jsonResponse(request, await bulkAssignRoster(db, actor, body, now, scope));
  });
  app.post("/api/rosters/copy-last-week", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as { uids: string[]; targetWeekStart: string };
    return jsonResponse(request, await copyLastWeekRoster(db, actor, body, now, scope));
  });
  app.post("/api/rosters/staff-default-shift", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const raw = await readJsonObject(request);
    const uid = String(pick(raw, "uid") ?? "");
    const defaultShiftCode = String(pick(raw, "defaultShiftCode", "default_shift_code") ?? "");
    return jsonResponse(request, await updateStaffDefaultShift(db, actor, { uid, defaultShiftCode }, now, scope));
  });
  app.get("/api/month-locks", async (c) => {
    const { db, actor, scope, request } = await withActor(c);
    return jsonResponse(request, { locks: await listMonthLocks(db, actor, scope) });
  });
  app.post("/api/month-locks", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as { periodKey: string };
    return jsonResponse(request, await lockMonthPeriod(db, actor, body.periodKey, now, scope));
  });
  app.delete("/api/month-locks/:periodKey", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const url = new URL(request.url);
    let reason = url.searchParams.get("reason") ?? "";
    if (request.headers.get("content-type")?.includes("application/json")) {
      try {
        const body = await readJsonObject(request);
        if (typeof body.reason === "string") reason = body.reason;
      } catch (err) {
        console.error("month_lock.unlock_body_unreadable", err instanceof Error ? err.message : String(err));
      }
    } else {
      console.error("month_lock.unlock_no_json_body", c.req.param("periodKey"));
    }
    await unlockMonthPeriod(db, actor, decodeURIComponent(c.req.param("periodKey")), reason, now, scope);
    return jsonResponse(request, { ok: true });
  });

  app.get("/api/ot", async (c) => {
    const { db, actor, scope, request } = await withActor(c);
    const url = new URL(request.url);
    const rows = await listOtRequests(db, actor, {
      status: url.searchParams.get("status") ?? undefined,
      department: url.searchParams.get("department") ?? undefined,
      uid: url.searchParams.get("uid") ?? undefined,
      from: url.searchParams.get("from") ?? undefined,
      to: url.searchParams.get("to") ?? undefined,
    }, scope);
    return jsonResponse(request, { otRequests: rows });
  });
  app.post("/api/ot", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as { targetUid?: string; workDate: string; startTime: string; endTime: string; isEmergency?: boolean; replacesUid?: string | null; reason?: string; overnight?: boolean };
    return jsonResponse(request, { ot: await createOtRequest(db, actor, body, now, scope) }, 201);
  });
  app.post("/api/ot/:id/approve", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request).catch(() => {
      console.error("ot.decide_body_unreadable", c.req.param("id"));
      return { reason: "" };
    });
    return jsonResponse(request, { ot: await decideOtRequest(db, actor, decodeURIComponent(c.req.param("id")), "approve", String(body.reason ?? ""), now, scope) });
  });
  app.post("/api/ot/:id/reject", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request).catch(() => {
      console.error("ot.decide_body_unreadable", c.req.param("id"));
      return { reason: "" };
    });
    return jsonResponse(request, { ot: await decideOtRequest(db, actor, decodeURIComponent(c.req.param("id")), "reject", String(body.reason ?? ""), now, scope) });
  });
  app.post("/api/ot/:id/clock", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as { action: "ot_in" | "ot_out"; geo?: GeoPayload };
    return jsonResponse(request, { ot: await clockOtPunch(db, actor, decodeURIComponent(c.req.param("id")), body.action, body.geo ?? {}, now, request.headers.get("cf-connecting-ip"), scope) });
  });
  app.post("/api/ot/:id/emergency-end-time", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as { endTime: string; reason: string };
    return jsonResponse(request, { ot: await submitEmergencyOtPostMidnightEndTime(db, actor, decodeURIComponent(c.req.param("id")), body, now, scope) });
  });
  app.patch("/api/ot/:id", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as { startTime?: string; endTime?: string; reason?: string; status?: string; correctionReason?: string };
    return jsonResponse(request, { ot: await editOtRegisterRow(db, actor, decodeURIComponent(c.req.param("id")), { ...body, correctionReason: String(body.correctionReason || body.reason || "") }, now, scope) });
  });
  app.post("/api/ot/:id/void", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as { reason?: string };
    return jsonResponse(request, { ot: await voidOtRegisterRow(db, actor, decodeURIComponent(c.req.param("id")), String(body.reason || ""), now, scope) });
  });
  app.delete("/api/ot/:id", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const url = new URL(request.url);
    let reason = url.searchParams.get("reason") || "";
    if (!reason && request.headers.get("content-type")?.includes("application/json")) {
      const body = await readJsonObject(request).catch(() => {
        console.error("ot.delete_body_unreadable", c.req.param("id"));
        return {} as Record<string, unknown>;
      });
      reason = String(body.reason || "");
    }
    return jsonResponse(request, await deleteOtRegisterRow(db, actor, decodeURIComponent(c.req.param("id")), reason, now, scope));
  });

  app.get("/api/leave/balances", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const url = new URL(request.url);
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
    const balances = await getLeaveBalances(db, targetUid, Number.isFinite(year) ? year : undefined, now, scope);
    if (!canViewStatutoryLeaveEntitlements(actor)) {
      const { mc: _mc, hosp: _hosp, ml: _ml, pl: _pl, cl: _cl, mrl: _mrl, ...visible } = balances;
      return jsonResponse(request, visible);
    }
    return jsonResponse(request, balances);
  });
  const listLeave = async (c: { req: { raw: Request }; env: MyoaEnv }, pendingOnly: boolean) => {
    const { db, actor, scope, request } = await withActor(c);
    const url = new URL(request.url);
    return jsonResponse(request, {
      leaves: await listLeaveRequests(db, actor, {
        status: url.searchParams.get("status") ?? undefined,
        department: url.searchParams.get("department") ?? undefined,
        uid: url.searchParams.get("uid") ?? undefined,
        pendingOnly: pendingOnly || url.searchParams.get("pending") === "true",
        month: url.searchParams.get("month") || undefined,
        leaveType: url.searchParams.get("leaveType") || undefined,
        limit: url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : undefined,
      }, scope),
    });
  };
  app.get("/api/leave", (c) => listLeave(c, false));
  app.get("/api/leave/pending", (c) => listLeave(c, true));
  app.post("/api/leave", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as { leaveType: LeaveType; startDate: string; endDate: string; halfDay?: "AM" | "PM" | null; days?: number; mcR2Key?: string | null; reason?: string };
    return jsonResponse(request, { leave: await applyLeave(db, actor, body, now, scope) }, 201);
  });
  app.post("/api/leave/:id/cancel", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    return jsonResponse(request, { leave: await cancelLeave(db, actor, decodeURIComponent(c.req.param("id")), now, scope) });
  });
  app.post("/api/leave/:id/deletion-request", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request);
    return jsonResponse(request, { request: await requestLeaveDeletion(db, actor, decodeURIComponent(c.req.param("id")), body.reason, now, scope) }, 201);
  });
  app.post("/api/leave/:id/approve", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    return jsonResponse(request, await decideLeave(db, actor, decodeURIComponent(c.req.param("id")), "approve", now, scope));
  });
  app.post("/api/leave/:id/reject", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    return jsonResponse(request, await decideLeave(db, actor, decodeURIComponent(c.req.param("id")), "reject", now, scope));
  });

  app.get("/api/leave-admin", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    return jsonResponse(request, await getLeaveAdminOverview(db, actor, now, new URL(request.url).searchParams.get("closingYear"), scope));
  });
  app.post("/api/leave-admin/carry-forward", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    return jsonResponse(request, { request: await requestCarryForward(db, actor, await readJsonObject(request), now, scope) }, 201);
  });
  app.post("/api/leave-admin/carry-forward/confirm", async (c) => {
    const { db, actor, now, request } = await withActor(c);
    return jsonResponse(request, { confirmation: await confirmCarryForward(db, actor, await readJsonObject(request), now) });
  });
  app.post("/api/leave-admin/settlements", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    return jsonResponse(request, { settlement: await settleNegativeLeave(db, actor, await readJsonObject(request), now, scope) }, 201);
  });
  app.post("/api/leave-admin/carry-forward/:id/approve", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    return jsonResponse(request, { request: await decideCarryForward(db, actor, decodeURIComponent(c.req.param("id")), "approve", now, scope) });
  });
  app.post("/api/leave-admin/carry-forward/:id/reject", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    return jsonResponse(request, { request: await decideCarryForward(db, actor, decodeURIComponent(c.req.param("id")), "reject", now, scope) });
  });
  app.post("/api/leave-admin/deletions/:id/approve", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    return jsonResponse(request, { request: await decideLeaveDeletion(db, actor, decodeURIComponent(c.req.param("id")), "approve", now, scope) });
  });
  app.post("/api/leave-admin/deletions/:id/reject", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    return jsonResponse(request, { request: await decideLeaveDeletion(db, actor, decodeURIComponent(c.req.param("id")), "reject", now, scope) });
  });

  app.get("/api/reports/operational-hours", async (c) => {
    const { db, actor, scope, request } = await withActor(c);
    const url = new URL(request.url);
    const report = await getOperationalHoursReport(db, actor, { fromDate: url.searchParams.get("from") ?? "", toDate: url.searchParams.get("to") ?? "", department: url.searchParams.get("department") ?? undefined }, scope);
    if ((url.searchParams.get("format") ?? "json") === "csv") return csvResponse(request, formatOperationalHoursCsv(report.rows), report.filename);
    return jsonResponse(request, report);
  });
  app.get("/api/reports/monthly", async (c) => {
    const { db, actor, scope, request } = await withActor(c);
    const url = new URL(request.url);
    const report = await getMonthlyOperationalHours(db, actor, periodKeyFromSearch(url.searchParams), url.searchParams.get("department") ?? undefined, scope);
    if ((url.searchParams.get("format") ?? "json") === "csv") return csvResponse(request, formatOperationalHoursCsv(report.rows), report.filename);
    return jsonResponse(request, report);
  });
  app.get("/api/reports/register/:uid", async (c) => {
    const { db, actor, scope, request } = await withActor(c);
    const url = new URL(request.url);
    const range = await resolveRegisterDateRange(db, url.searchParams);
    return jsonResponse(request, await getPersonAttendanceRegister(db, actor, decodeURIComponent(c.req.param("uid")), range.fromDate, range.toDate, scope));
  });
  app.get("/api/reports/ot", async (c) => {
    const { db, actor, scope, request } = await withActor(c);
    const url = new URL(request.url);
    return jsonResponse(request, { rows: await getOtHoursReport(db, actor, url.searchParams.get("from") ?? "", url.searchParams.get("to") ?? "", url.searchParams.get("department") ?? undefined, scope) });
  });
}
