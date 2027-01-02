import type { AssignableRole, DeptName, RoleId } from "./types";


export interface ImpersonationState {
  active: boolean;
  originalUser?: {
    uid: string;
    name: string;
    nickname?: string | null;
    role: ServerUser["role"];
  };
}

export interface ServerUser {
  uid: string;
  staffCode: string | null;
  name: string;
  nickname?: string | null;
  mobile: string | null;
  email: string | null;
  role: "superuser" | "admin" | "hm" | "hr" | "hod" | "supervisor" | "staff";
  roles?: AssignableRole[];
  department: "" | "Housekeeping" | "Front Office" | "Maintenance" | "Management" | "HR" | "Accounts";
  extraViewDepts: string[];
  canActAsHm?: boolean;
  canClaimOt?: boolean;
  active: boolean;
  mustChangePassword: boolean;
  anywhere: boolean;
  alEntitlement?: number;
  alCarryForward?: number | null;
  alCarryForwardYear?: number | null;
  alCarryForwardConfirmed?: boolean;
  gender?: string;
  mcEntitlement?: number;
  hospEntitlement?: number;
  maternityEntitlement?: number;
  paternityEntitlement?: number;
  compassionateEntitlement?: number;
  marriageEntitlement?: number;
  attendanceStartsFrom?: string | null;
  birthdayMmdd?: string | null;
  defaultShiftCode?: string;
}

export interface ServerMaintItem {
  id: string;
  sku: string;
  name: string;
  category: string;
  unit: string;
  quantity: number;
  min_stock: number;
  location: string;
}

export interface ServerLeaveBalances {
  uid?: string;
  year?: number;
  al: { entitlement: number; currentYear?: number; carryForward?: number; used: number; pendingHoldback: number; available: number };
}

export interface ServerClockResponse {
  ledger: {
    id: string;
    uid: string;
    work_date: string;
    clock_in_at: string | null;
    clock_in_time: string | null;
    clock_out_at: string | null;
    clock_out_time: string | null;
    late_minutes: number;
    early_out_minutes: number;
    normal_shift_hours: number;
    verified_ot_hours: number;
    gps_flagged?: number;
    review_required?: number;
  };
  workDate: string;
  overnightClosed: boolean;
  flags: string[];
  gpsFlagged?: boolean;
  reviewRequired?: boolean;
}

// Memory-only token fallback (HttpOnly Secure session cookie is primary; NEVER persisted to localStorage)
let memorySessionToken = "";

export function getApiBase(): string {
  const win = typeof window !== "undefined" ? (window as unknown as { __MYOA_API_BASE__?: string }) : undefined;
  if (win && typeof win.__MYOA_API_BASE__ === "string") return win.__MYOA_API_BASE__.replace(/\/+$/, "");
  return "";
}

export function isLiveServerMode(): boolean {
  if (typeof window === "undefined") return false;
  if (getApiBase()) return true;
  return window.location.protocol === "http:" || window.location.protocol === "https:";
}

export function getStoredToken(): string {
  return memorySessionToken;
}

export function setStoredToken(token: string): void {
  memorySessionToken = token || "";
}

export function clearStoredToken(): void {
  memorySessionToken = "";
}

// M045: Monotonic auth generation counter so stale in-flight requests are discarded after login/logout/impersonation switches
let authGeneration = 1;
export function getAuthGeneration(): number {
  return authGeneration;
}
export function bumpAuthGeneration(): number {
  authGeneration += 1;
  return authGeneration;
}

export class ApiClientError extends Error {
  status: number;
  code: string;
  details: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function apiReq<T>(
  path: string,
  options: { method?: string; body?: unknown; headers?: Record<string, string>; auth?: boolean } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.headers || {}),
  };
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  if (options.auth !== false && memorySessionToken) {
    headers["authorization"] = "Bearer " + memorySessionToken;
  }
  const res = await fetch(getApiBase() + path, {
    method: options.method || "GET",
    headers,
    credentials: "include",
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    parsed = { message: text };
  }
  if (!res.ok) {
    throw new ApiClientError(
      res.status,
      String(parsed.error || "API_ERROR"),
      String(parsed.message || "Request failed (" + res.status + ")"),
      parsed
    );
  }
  return parsed as T;
}

export async function apiLogin(mobile: string, password: string): Promise<{ token: string; user: ServerUser; impersonating?: ImpersonationState }> {
  const res = await apiReq<{ token: string; user: ServerUser; impersonating?: ImpersonationState }>("/api/auth/login", {
    method: "POST",
    body: { mobile, password },
    auth: false,
  });
  setStoredToken(res.token);
  return res;
}

export async function apiMe(): Promise<{ user: ServerUser; impersonating?: ImpersonationState }> {
  return apiReq<{ user: ServerUser; impersonating?: ImpersonationState }>("/api/auth/me");
}

export async function apiImpersonate(uid: string): Promise<{ user: ServerUser; impersonating: ImpersonationState }> {
  return apiReq<{ user: ServerUser; impersonating: ImpersonationState }>("/api/auth/impersonate", {
    method: "POST",
    body: { uid },
  });
}

export async function apiStopImpersonate(): Promise<{ user: ServerUser; impersonating: ImpersonationState }> {
  return apiReq<{ user: ServerUser; impersonating: ImpersonationState }>("/api/auth/stop-impersonate", {
    method: "POST",
    body: {},
  });
}

export async function apiListUsers(opts?: { includeNonStaff?: boolean; forImpersonation?: boolean; department?: string }): Promise<{ users: ServerUser[] }> {
  const qs = new URLSearchParams();
  if (opts?.includeNonStaff) qs.set("includeNonStaff", "true");
  if (opts?.forImpersonation) qs.set("forImpersonation", "true");
  if (opts?.department) qs.set("department", opts.department);
  const q = qs.toString();
  return apiReq<{ users: ServerUser[] }>("/api/users" + (q ? "?" + q : ""));
}

export async function apiCreateUser(input: {
  staffCode?: string | null;
  name: string;
  mobile: string;
  email?: string | null;
  roles: AssignableRole[];
  department?: ServerUser["department"];
  anywhere?: boolean;
  nickname?: string | null;
}): Promise<{ user: ServerUser }> {
  return apiReq<{ user: ServerUser }>("/api/users", {
    method: "POST",
    body: input,
  });
}

export async function apiUpdateUser(
  uid: string,
  patch: {
    roles?: AssignableRole[];
    department?: ServerUser["department"];
    active?: boolean;
    anywhere?: boolean;
    resignDate?: string | null;
    canActAsHm?: boolean;
    canClaimOt?: boolean;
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
    attendanceStartsFrom?: string | null;
    alCarryForward?: number | null;
    birthdayMmdd?: string | null;
    defaultShiftCode?: string;
  }
): Promise<{ user: ServerUser }> {
  return apiReq<{ user: ServerUser }>("/api/users/" + encodeURIComponent(uid), {
    method: "PATCH",
    body: patch,
  });
}

export async function apiSetUserActive(uid: string, active: boolean): Promise<{ user: ServerUser }> {
  return apiUpdateUser(uid, { active });
}

export async function apiDeleteUser(uid: string): Promise<{ ok: boolean; deleted: { uid: string; staffCode: string | null; name: string } }> {
  return apiReq<{ ok: boolean; deleted: { uid: string; staffCode: string | null; name: string } }>("/api/users/" + encodeURIComponent(uid), {
    method: "DELETE",
  });
}

export async function apiGetSettings(): Promise<{ settings: Record<string, unknown> }> {
  return apiReq<{ settings: Record<string, unknown> }>("/api/settings");
}

export async function apiUpdateSetting(key: string, value: unknown): Promise<{ key: string; value: unknown }> {
  return apiReq<{ key: string; value: unknown }>("/api/settings", {
    method: "PUT",
    body: { key, value },
  });
}

export async function apiLogout(): Promise<void> {
  try {
    await apiReq("/api/auth/logout", { method: "POST" });
  } finally {
    clearStoredToken();
  }
}

export async function apiChangePassword(currentPassword: string, newPassword: string): Promise<{ ok: boolean }> {
  return apiReq<{ ok: boolean }>("/api/auth/change-password", {
    method: "POST",
    body: { currentPassword, newPassword },
  });
}

export async function apiAcceptInvite(token: string, password: string): Promise<{ ok: boolean; uid: string }> {
  return apiReq<{ ok: boolean; uid: string }>("/api/invites/accept", {
    method: "POST",
    body: { token, password },
    auth: false,
  });
}

export async function apiCompletePasswordReset(token: string, newPassword: string): Promise<{ ok: boolean; uid: string }> {
  return apiReq<{ ok: boolean; uid: string }>("/api/password-resets/complete", {
    method: "POST",
    body: { token, newPassword },
    auth: false,
  });
}

export async function apiGetTodayAttendance(): Promise<{
  workDate: string;
  serverTime: string;
  ledger: ServerClockResponse["ledger"] | null;
  hotelWifiActive?: boolean;
  regularShifts?: { date: string; start: string; end: string }[];
}> {
  return apiReq("/api/attendance/today");
}

export async function apiClock(
  action: "in" | "out",
  geo: { lat?: number | null; lng?: number | null; accuracyM?: number | null; isMocked?: boolean },
  earlyOutReason?: string
): Promise<ServerClockResponse> {
  return apiReq<ServerClockResponse>("/api/attendance/clock", {
    method: "POST",
    body: { action, geo, earlyOutReason },
  });
}

export async function apiListRooms(): Promise<{ rooms: Record<string, unknown>[] }> {
  return apiReq("/api/rooms");
}

export async function apiUpdateRoomStatus(roomNumber: string, patch: Record<string, unknown>): Promise<{ room: Record<string, unknown> }> {
  return apiReq("/api/rooms/" + encodeURIComponent(roomNumber), { method: "PATCH", body: patch });
}

export async function apiListOt(opts: { status?: string; department?: string; uid?: string; from?: string; to?: string } = {}): Promise<{ otRequests: Record<string, unknown>[] }> {
  const qs = new URLSearchParams();
  if (opts.status) qs.set("status", opts.status);
  if (opts.department) qs.set("department", opts.department);
  if (opts.uid) qs.set("uid", opts.uid);
  if (opts.from) qs.set("from", opts.from);
  if (opts.to) qs.set("to", opts.to);
  const q = qs.toString();
  return apiReq("/api/ot" + (q ? "?" + q : ""));
}

export async function apiCreateOt(input: {
  targetUid?: string;
  workDate: string;
  startTime: string;
  endTime: string;
  isEmergency?: boolean;
  overnight?: boolean;
  replacesUid?: string | null;
  reason?: string;
}): Promise<{ ot: Record<string, unknown> }> {
  return apiReq("/api/ot", { method: "POST", body: input });
}

export async function apiDecideOt(otId: string, decision: "approve" | "reject", reason = ""): Promise<{ ot: Record<string, unknown> }> {
  return apiReq("/api/ot/" + encodeURIComponent(otId) + "/" + decision, { method: "POST", body: { reason } });
}

export async function apiClockOt(
  otId: string,
  action: "ot_in" | "ot_out",
  geo: { lat?: number | null; lng?: number | null; accuracyM?: number | null; isMocked?: boolean }
): Promise<{ ot: Record<string, unknown> }> {
  return apiReq("/api/ot/" + encodeURIComponent(otId) + "/clock", { method: "POST", body: { action, geo } });
}

/** Shared mapping of a server leave request's approval metadata. */
export function serverLeaveApproval(l: Record<string, unknown>) {
  const status = String(l.status || "");
  const since = Date.parse(String(l.waiting_since || l.created_at || ""));
  return {
    status: (status === "approved" ? "Approved" : status === "rejected" ? "Rejected" : status === "cancelled" ? "Cancelled" : status === "pending_hm" || status === "pending_hr" ? "Pending HM" : "Pending HOD") as "Approved" | "Pending HOD" | "Pending HM" | "Rejected" | "Cancelled",
    approverName: l.approver_name ? String(l.approver_name) : undefined,
    approverRole: l.approver_role ? String(l.approver_role) : status === "pending_hr" ? "HR" : undefined,
    waitingSinceMs: Number.isFinite(since) ? since : undefined,
    statutoryCheck: l.statutory_check as import("./staffData").StatutoryCheck | undefined,
  };
}

export async function apiGetLeaveBalances(uid?: string): Promise<ServerLeaveBalances> {
  const qs = uid ? "?uid=" + encodeURIComponent(uid) : "";
  return apiReq<ServerLeaveBalances>("/api/leave/balances" + qs);
}

export async function apiListLeave(pendingOnly = false, filters: { month?: string; uid?: string; leaveType?: string; limit?: number } = {}): Promise<{ leaves: Record<string, unknown>[] }> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v !== undefined && v !== "") qs.set(k, String(v));
  const query = qs.toString();
  return apiReq((pendingOnly ? "/api/leave/pending" : "/api/leave") + (query ? "?" + query : ""));
}

export const SERVER_LEAVE_TYPES: Record<string, import("./staffData").LeaveType> = {
  AL: "Annual", MC: "Medical (MC)", HOSP: "Hospitalization", EL: "Emergency (EL)", UL: "Unpaid",
  ML: "Maternity", PL: "Paternity", CL: "Compassionate", MRL: "Marriage", PH_LIEU: "Replacement",
};

export function leaveTypeToServer(type: import("./staffData").LeaveType): string {
  return Object.keys(SERVER_LEAVE_TYPES).find((k) => SERVER_LEAVE_TYPES[k] === type) ?? "AL";
}

export async function apiCancelLeave(leaveId: string): Promise<{ leave: Record<string, unknown> }> {
  return apiReq("/api/leave/" + encodeURIComponent(leaveId) + "/cancel", { method: "POST", body: {} });
}

export async function apiGetLeaveAdmin(closingYear: number): Promise<import("./leaveAdmin").LeaveAdminOverview> {
  return apiReq("/api/leave-admin?closingYear=" + closingYear);
}

export async function apiRequestCarryForward(input: { uid: string; days: number; reason: string }): Promise<{ request: Record<string, unknown> }> {
  return apiReq("/api/leave-admin/carry-forward", { method: "POST", body: input });
}

export async function apiConfirmCarryForward(input: { uid: string; days: number; reason: string }): Promise<{ confirmation: Record<string, unknown> }> {
  return apiReq("/api/leave-admin/carry-forward/confirm", { method: "POST", body: input });
}

export async function apiRequestLeaveDeletion(leaveId: string, reason: string): Promise<{ request: Record<string, unknown> }> {
  return apiReq("/api/leave/" + encodeURIComponent(leaveId) + "/deletion-request", { method: "POST", body: { reason } });
}

export async function apiDecideLeaveAdmin(kind: "carry-forward" | "deletions", id: string, decision: "approve" | "reject"): Promise<{ request: Record<string, unknown> }> {
  return apiReq("/api/leave-admin/" + kind + "/" + encodeURIComponent(id) + "/" + decision, { method: "POST", body: {} });
}

export async function apiSettleNegativeLeave(input: { uid: string; closingYear: number; option: string; note: string }): Promise<{ settlement: Record<string, unknown> }> {
  return apiReq("/api/leave-admin/settlements", { method: "POST", body: input });
}

export async function apiApplyLeave(input: {
  uid?: string;
  targetUid?: string;
  leaveType: string;
  startDate: string;
  endDate: string;
  halfDay?: "AM" | "PM" | null;
  days?: number;
  mcR2Key?: string | null;
  reason?: string;
}): Promise<{ leave: Record<string, unknown> }> {
  return apiReq("/api/leave", { method: "POST", body: input });
}

export async function apiDecideLeave(leaveId: string, decision: "approve" | "reject"): Promise<{ leave: Record<string, unknown>; cancelledOtIds: string[] }> {
  return apiReq("/api/leave/" + encodeURIComponent(leaveId) + "/" + decision, { method: "POST", body: {} });
}

export async function apiListRosters(yearMonth?: string): Promise<{ rosters: Record<string, unknown>[] }> {
  const qs = yearMonth ? "?yearMonth=" + encodeURIComponent(yearMonth) : "";
  return apiReq("/api/rosters" + qs);
}

export interface EffectiveRosterDay {
  date: string;
  dayType: "W" | "R" | "PH" | "NS";
  shiftCode: string;
  shiftStart: string | null;
  shiftEnd: string | null;
  holidayName: string | null;
  source: "override" | "pattern" | "holiday" | "ns";
  calendarCode?: string;
  leaveType?: string | null;
  locked?: boolean;
}

export interface EffectiveRosterStaff {
  uid: string;
  name: string;
  staffCode: string | null;
  department: string;
  role: string;
  pattern: string;
  defaultShiftCode: string;
  nickname?: string;
  status: "draft" | "published" | null;
  published?: boolean;
  days: EffectiveRosterDay[];
  draftDays?: EffectiveRosterDay[];
}

export async function apiGetEffectiveRoster(yearMonth: string): Promise<{ yearMonth: string; dates: string[]; canEdit: boolean; staff: EffectiveRosterStaff[] }> {
  return apiReq("/api/rosters/effective?yearMonth=" + encodeURIComponent(yearMonth));
}

export async function apiPublishRoster(input: { uids: string[]; yearMonth: string }): Promise<{ publishedCount: number }> {
  return apiReq("/api/rosters/publish", { method: "POST", body: input });
}

export interface ServerHoliday {
  date: string;
  name: string;
  state?: string;
}

export async function apiListHolidays(): Promise<{ holidays: ServerHoliday[] }> {
  return apiReq("/api/holidays");
}

export async function apiSaveHoliday(input: { date: string; name: string; state?: string }): Promise<{ holiday: ServerHoliday }> {
  return apiReq("/api/holidays", { method: "POST", body: input });
}

export async function apiDeleteHoliday(date: string): Promise<{ deleted: boolean; date: string }> {
  return apiReq("/api/holidays/" + encodeURIComponent(date), { method: "DELETE" });
}

/** GR-98: edit an existing holiday (keyed by its current date) in place. */
export async function apiUpdateHoliday(originalDate: string, input: { date: string; name: string; state?: string }): Promise<{ holiday: ServerHoliday & { previousDate?: string } }> {
  return apiReq("/api/holidays/" + encodeURIComponent(originalDate), { method: "PUT", body: input });
}

export async function apiSaveRosterDraft(input: { uid: string; yearMonth: string; days: Record<string, unknown> }): Promise<{ roster: Record<string, unknown> }> {
  return apiReq("/api/rosters/draft", { method: "POST", body: input });
}

export async function apiSaveAndPublishRosterDay(input: {
  uid: string;
  yearMonth: string;
  date: string;
  dayType: "W" | "R" | "PH";
  shiftCode?: string;
}): Promise<{ publishedCount: number }> {
  const day: Record<string, unknown> = { dayType: input.dayType };
  if (input.shiftCode) day.shiftCode = input.shiftCode;
  await apiSaveRosterDraft({
    uid: input.uid,
    yearMonth: input.yearMonth,
    days: { [input.date]: day },
  });
  return apiPublishRoster({ uids: [input.uid], yearMonth: input.yearMonth });
}

export async function apiUpdateStaffDefaultShift(input: {
  uid: string;
  defaultShiftCode: string;
}): Promise<{ uid: string; defaultShiftCode: string; department: string }> {
  return apiReq("/api/rosters/staff-default-shift", { method: "POST", body: input });
}


export async function apiGetHkShiftStaff(): Promise<{
  date: string;
  rosterPublished: boolean;
  staff: Array<{ uid: string; name: string; nickname?: string; role: string; department?: string; shiftCode: string; dayType: string; onShift: boolean }>;
  workflow?: ServerHkWorkflow;
}> {
  const res = await apiReq<{ date: string; rosterPublished: boolean; staff: Array<{ uid: string; name: string; nickname?: string; role: string; department?: string; shiftCode: string; dayType: string; onShift: boolean }>; workflow?: ServerHkWorkflow }>("/api/housekeeping/shift-staff");
  // Only Housekeeping cleaning staff belong in the dispatch pool.
  return Array.isArray(res?.staff) ? { ...res, staff: res.staff.filter((s) => isHkAssignableShiftStaff(s)) } : res;
}

export interface ServerHkWorkflow {
  date: string;
  serviceDate: string;
  extraBeds: Record<string, { by: string; at: string }>;
  queue: Array<{ taskId: string; room: string; floor: number; kind: "checkout" | "stayover"; code: string; priority: string; queuedAt: string; need: Record<string, number>; reason?: string }>;
  stores?: import("./hkWorkflowCore").FloorLinenStore[];
  staff?: Array<{ uid: string; name: string; nickname?: string; clockedIn: boolean; status: string; currentFloor?: number; night?: boolean; role?: string; department?: string }>;
  shortages?: Record<string, Record<string, number>>;
  topUpDuties?: Record<string, { floor: number; assigneeUid: string; assigneeName: string; room: string; items: Record<string, number>; assignedAt: string; dueAt: string }>;
  topUpReassignmentNotices?: Array<{ id: string; floor: number; toUid: string; newAssigneeUid: string; newAssigneeName: string; reassignedAt: string }>;
  soiled?: { dirty: Record<string, number>; stained: Record<string, number> };
  dutyHandovers?: Array<{ dutyId: string; toName: string }>;
  duties?: import("./types").DutyTask[];
  nightChecklist?: Array<{ id: string; title: string; schedule: string; status?: "not_done" | "started" | "done"; done?: boolean; startedBy?: string; startedAt?: string; doneBy?: string; doneAt?: string }>;
  nightShiftDate?: string;
  prep?: Record<string, Array<{ floor: number; rooms: string[]; need: Record<string, number> }>>;
  lastPmsSyncAt?: string | null;
  roomPhotos?: Record<string, { before?: Record<string, { at: string; attachmentKey: string }>; after?: Record<string, { at: string; attachmentKey: string }>; updatedAt?: string }>;
}

export interface ServerBlockRequest {
  id: string;
  room: string;
  action: "Block" | "Unblock";
  reason: string;
  requestedByUid: string;
  requestedBy: string;
  department: string;
  photo: string | null;
  status: string;
  createdAt: string;
}

export interface ServerBlockedRoom {
  room: string;
  floor: number;
  roomType: string;
  blockedBy: string | null;
  blockedAt: string | null;
  reason: string | null;
}

export async function apiListRoomBlocks(): Promise<{ scope?: string; requests?: ServerBlockRequest[]; blockedRooms?: ServerBlockedRoom[] }> {
  return apiReq("/api/room-blocks");
}

export async function apiCreateRoomBlock(body: { room: string; action: "Block" | "Unblock"; reason: string; photo?: string | null }): Promise<{ request: ServerBlockRequest }> {
  return apiReq("/api/room-blocks", { method: "POST", body });
}

export interface ServerPci {
  id: string;
  room: string;
  status: "waiting" | "in_progress" | "completed";
  requestedBy: string;
  createdAt: string;
  inspector: string | null;
  startedAt: string | null;
  completedAt: string | null;
  outcome: "all_ok" | "damaged" | null;
  details: Record<string, unknown>;
}

export async function apiListPci(): Promise<{ active?: ServerPci[]; followUps?: ServerPci[] }> {
  return apiReq("/api/pci");
}

export async function apiCreatePci(room: string): Promise<{ pci: ServerPci }> {
  return apiReq("/api/pci", { method: "POST", body: { room } });
}

export async function apiUpdatePci(id: string, body: Record<string, unknown>): Promise<{ pci: ServerPci }> {
  return apiReq("/api/pci/" + encodeURIComponent(id), { method: "PATCH", body });
}

export async function apiGetHkWorkflow(): Promise<{ workflow?: ServerHkWorkflow }> {
  return apiReq("/api/housekeeping/workflow");
}

export async function apiHkWorkflow(body: Record<string, unknown>): Promise<{ result?: Record<string, unknown>; workflow?: ServerHkWorkflow }> {
  return apiReq("/api/housekeeping/workflow", { method: "POST", body });
}

export interface ServerShift {
  code: string;
  name: string;
  department: string;
  start_time: string;
  end_time: string;
  break_minutes: number;
  overnight: number;
  active: number;
  halfDay?: boolean;
  nightAllowance?: boolean;
  half_day?: number;
  night_allowance?: number;
  color?: string;
  paidHours?: number;
}

export async function apiListShifts(): Promise<{ shifts: ServerShift[] }> {
  return apiReq("/api/shifts");
}

export interface ShiftSaveInput {
  code: string;
  name: string;
  department: string;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  overnight: boolean;
  active?: boolean;
  halfDay?: boolean;
  nightAllowance?: boolean;
  color?: string;
}

/** List shifts. includeInactive=true (roster managers only) also returns deactivated shifts for the Admin Shifts Management table. */
export async function apiListShiftsForManage(includeInactive = true): Promise<{ shifts: ServerShift[] }> {
  return apiReq("/api/shifts" + (includeInactive ? "?includeInactive=1" : ""));
}

/** Create a new shift or update an existing one with the same code. */
export async function apiSaveShift(input: ShiftSaveInput): Promise<{ shift: ServerShift; created?: boolean; updated?: boolean }> {
  return apiReq("/api/shifts", { method: "POST", body: input });
}

/** Soft-deactivate a shift (active = 0); historical roster rows keep the shift code. */
export async function apiDeactivateShift(
  code: string,
  reassignToShiftId?: string | null,
): Promise<{ shift: ServerShift; deactivated: boolean; reassignedTo?: string | null; reassignedStaff?: number; reassignedRosterEntries?: number }> {
  return apiReq("/api/shifts/" + encodeURIComponent(code), {
    method: "DELETE",
    ...(reassignToShiftId ? { body: { reassignToShiftId } } : {}),
  });
}

export interface ShiftAffectedStaff {
  uid: string;
  staffCode: string | null;
  name: string;
  department: string;
  isDefaultShift: boolean;
  upcomingRosterEntries: number;
}

/** Active staff who have this shift as default shift or on today/upcoming roster dates (KL). */
export async function apiShiftAffectedStaff(
  code: string,
): Promise<{ shiftCode: string; today: string; affectedStaff: ShiftAffectedStaff[]; affectedCount: number; upcomingRosterEntries: number }> {
  return apiReq("/api/shifts/" + encodeURIComponent(code) + "/affected-staff");
}

export async function apiAssignRoomTask(
  roomNumber: string,
  body: {
    assigneeUid?: string | null;
    assigneeName?: string | null;
    action?: "assign" | "start" | "complete" | "inspect";
    taskType?: "checkout" | "stayover" | "deep_clean" | "inspection" | "turndown";
    expectedMinutes?: number;
  },
): Promise<{ task: Record<string, unknown> | null; room: Record<string, unknown> | null }> {
  return apiReq("/api/rooms/" + encodeURIComponent(roomNumber) + "/assign", {
    method: "POST",
    body,
  });
}

export async function apiMarkNotificationRead(id: string): Promise<{ ok: boolean }> {
  return apiReq("/api/notifications/" + encodeURIComponent(id) + "/read", { method: "POST" });
}

export async function apiListNotifications(): Promise<{ notifications: Record<string, unknown>[] }> {
  return apiReq("/api/notifications");
}

export async function apiListAnnouncements(): Promise<{ announcements: Record<string, unknown>[] }> {
  return apiReq("/api/announcements");
}

export async function apiExportBackup(): Promise<Record<string, unknown>> {
  return apiReq("/api/backup/export");
}

export async function apiSyncOp(input: {
  clientOpId: string;
  entityType: "room" | "housekeeping_task" | "maintenance_ticket" | "guest_request";
  entityId: string;
  operation: "update_status";
  expectedVersion: number;
  payload: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  return apiReq("/api/sync", { method: "POST", body: input, headers: { "idempotency-key": input.clientOpId } });
}

export async function apiListMaintenanceInventory(): Promise<{ items: ServerMaintItem[] }> {
  return apiReq<{ items: ServerMaintItem[] }>("/api/maintenance/inventory");
}

export async function apiCreateMaintenanceInventory(
  input: { sku: string; name: string; category: string; unit?: string; quantity: number; minStock?: number; location?: string },
  adminMode: boolean
): Promise<{ item: ServerMaintItem }> {
  return apiReq<{ item: ServerMaintItem }>("/api/maintenance/inventory", {
    method: "POST",
    body: input,
    headers: adminMode ? { "x-admin-mode": "true" } : {},
  });
}

export async function apiUpdateMaintenanceInventory(
  itemId: string,
  patch: { quantity?: number; minStock?: number; location?: string; name?: string },
  adminMode: boolean
): Promise<{ item: ServerMaintItem }> {
  return apiReq<{ item: ServerMaintItem }>("/api/maintenance/inventory/" + encodeURIComponent(itemId), {
    method: "PATCH",
    body: patch,
    headers: adminMode ? { "x-admin-mode": "true" } : {},
  });
}

export async function apiGetOperationalHoursReport(from: string, to: string): Promise<{ filename: string; rows: Record<string, unknown>[] }> {
  return apiReq<{ filename: string; rows: Record<string, unknown>[] }>(
    "/api/reports/operational-hours?from=" + encodeURIComponent(from) + "&to=" + encodeURIComponent(to)
  );
}

export async function apiDownloadOperationalHoursCsv(from: string, to: string): Promise<{ filename: string; csv: string }> {
  const headers: Record<string, string> = {};
  if (memorySessionToken) headers["authorization"] = "Bearer " + memorySessionToken;
  const res = await fetch(
    getApiBase() + "/api/reports/operational-hours?from=" + encodeURIComponent(from) + "&to=" + encodeURIComponent(to) + "&format=csv",
    { method: "GET", headers, credentials: "include" }
  );
  if (!res.ok) throw new ApiClientError(res.status, "CSV_ERROR", "Failed to download CSV report");
  const csv = await res.text();
  return { filename: "myoa-operational-hours-" + from + "-to-" + to + ".csv", csv };
}

export async function apiUploadAttachment(input: { kind: string; filename: string; contentType: string; dataBase64: string }): Promise<{ attachment: { key: string } }> {
  return apiReq("/api/attachments", { method: "POST", body: input });
}

export async function apiGetAttachment(key: string): Promise<{ attachment: { key: string; content_type: string; data_base64: string } }> {
  return apiReq("/api/attachments/" + encodeURIComponent(key));
}

export function mapServerUserToRoleId(user: ServerUser): RoleId {
  if (user.role === "superuser") return "superuser";
  if (user.role === "admin") return "admin";
  if (user.role === "hm") return "hm";
  if (user.role === "hr") return "hr";
  if (user.role === "hod") {
    if (user.department === "Maintenance") return "engineering";
    if (user.department === "Front Office") return "fo_hod";
    if (user.department === "Accounts") return "accounts_hod";
    return "hod";
  }
  if (user.role === "supervisor") {
    if (user.department === "Maintenance") return "engineering";
    return "supervisor";
  }
  if (user.department === "Maintenance") return "engineering";
  if (user.department === "Front Office") return "fo";
  if (user.department === "Accounts") return "accounts_staff";
  return "attendant";
}

export function mapServerDeptToDeptName(dept: ServerUser["department"]): DeptName {
  if (dept === "") return "None";
  if (dept === "Housekeeping") return "Housekeeping";
  if (dept === "Front Office") return "Front Office";
  if (dept === "Maintenance") return "Maintenance";
  if (dept === "Accounts") return "Accounts";
  return "Admin & Finance";
}

/** Assigned role implied by the server role + department (used when roles[] is empty), unlike the collapsed UI RoleId. */
/** Only active non-manager Housekeeping cleaning staff (role staff, department Housekeeping) may be assigned HK work. */
export function isHkAssignableShiftStaff(s: { role?: string | null; department?: string | null; active?: boolean | null; status?: string | null }): boolean {
  if (s.active === false) return false;
  if (s.status && s.status !== "active") return false;
  if (s.department !== undefined && s.department !== null && s.department !== "Housekeeping") return false;
  const r = String(s.role || "").toLowerCase();
  return r === "staff" || r === "hk_staff" || r === "attendant" || r === "night_hk";
}

export function defaultAssignableRoleForServerUser(user: Pick<ServerUser, "role" | "department">): AssignableRole {
  const dept = user.department;
  if (user.role === "superuser" || user.role === "admin" || user.role === "hm" || user.role === "hr") return user.role;
  if (user.role === "hod") {
    if (dept === "Front Office") return "fo_hod";
    if (dept === "Maintenance") return "maint_hod";
    if (dept === "Accounts") return "accounts_hod";
    return "hk_hod";
  }
  if (user.role === "supervisor" && dept === "Maintenance") return "maint_supervisor";
  if (user.role === "supervisor" && dept === "Housekeeping") return "hk_supervisor";
  if (dept === "Front Office") return "fo_staff";
  if (dept === "Maintenance") return "maint_staff";
  if (dept === "Accounts") return "accounts_staff";
  return "hk_staff";
}

// ---- Live occupancy & checkout forecast (eZee PMS_NextGen, next 70 days) ----
export interface OccupancyForecastDay {
  date: string;
  totalRooms: number;
  occupiedRooms: number;
  occupancyPct: number;
  checkouts: number | null;
  arrivals: number | null;
  stayovers: number | null;
  load: string;
  tier: string;
  source?: string;
  updatedAt: string;
}
export interface OccupancyForecastBundle {
  forecast: OccupancyForecastDay[];
  version: string;
  updatedAt: string | null;
  revenueDegraded?: boolean;
}

// Client memory cache keyed by the server version hash / ETag: unchanged forecasts are never re-downloaded.
let forecastCache: OccupancyForecastBundle | null = null;

export function cachedOccupancyForecast(): OccupancyForecastBundle | null {
  return forecastCache;
}

export async function apiGetOccupancyForecast(): Promise<OccupancyForecastBundle> {
  const headers: Record<string, string> = {};
  if (memorySessionToken) headers["authorization"] = "Bearer " + memorySessionToken;
  if (forecastCache) headers["if-none-match"] = '"' + forecastCache.version + '"';
  const res = await fetch(getApiBase() + "/api/bootstrap", { method: "GET", headers, credentials: "include" });
  if (res.status === 304 && forecastCache) return forecastCache;
  if (!res.ok) {
    throw new ApiClientError(res.status, "FORECAST_UNAVAILABLE", "Occupancy forecast unavailable (" + res.status + ")");
  }
  const body = (await res.json()) as { occupancyForecast?: OccupancyForecastBundle };
  const fc = body.occupancyForecast;
  if (!fc || !Array.isArray(fc.forecast)) return forecastCache ?? { forecast: [], version: "", updatedAt: null };
  if (forecastCache && forecastCache.version === fc.version) return forecastCache;
  forecastCache = { forecast: fc.forecast, version: String(fc.version || ""), updatedAt: fc.updatedAt ?? null, revenueDegraded: !!fc.revenueDegraded };
  return forecastCache;
}


// ---- Wave 2 Codex Hardening API helpers ----
export async function apiCreateInvite(input: { uid: string }): Promise<{ inviteUrl?: string; token?: string | null; deliveredToOwner?: boolean; expiresAt?: string }> {
  return apiReq("/api/invites", { method: "POST", body: input });
}

export async function apiResendInvite(input: { uid: string }): Promise<{ inviteUrl?: string; token?: string | null; deliveredToOwner?: boolean; expiresAt?: string }> {
  return apiReq("/api/invites/resend", { method: "POST", body: input });
}

export async function apiCreatePasswordReset(input: { uid: string }): Promise<{ resetUrl?: string; token?: string | null; deliveredToOwner?: boolean; message?: string; expiresAt?: string }> {
  return apiReq("/api/password-resets", { method: "POST", body: input });
}

export async function apiRestoreBackup(snapshot: Record<string, unknown>, confirmPassword: string): Promise<{ ok: boolean; restoredTables?: number; restoredRows?: number }> {
  return apiReq("/api/backup/restore", { method: "POST", body: { snapshot, confirmPassword } });
}

export async function apiAdjustAttendance(ledgerId: string, body: { clockIn?: string; clockOut?: string; status?: string; reason: string }): Promise<{ ledger: Record<string, unknown> }> {
  return apiReq("/api/attendance/ledger/" + encodeURIComponent(ledgerId), { method: "PATCH", body });
}

export async function apiCorrectAttendance(body: {
  uid: string;
  workDate: string;
  clockIn?: string;
  clockOut?: string;
  clockInTime?: string;
  clockOutTime?: string;
  markPresent?: boolean;
  excuseLate?: boolean;
  reason: string;
}): Promise<{ ledger: Record<string, unknown> }> {
  return apiReq("/api/attendance/correct", { method: "POST", body });
}

export async function apiEditOt(otId: string, body: { startTime?: string; endTime?: string; reason?: string; status?: string; correctionReason: string }): Promise<{ ot: Record<string, unknown> }> {
  return apiReq("/api/ot/" + encodeURIComponent(otId), { method: "PATCH", body });
}

export async function apiVoidOt(otId: string, reason: string): Promise<{ ot: Record<string, unknown> }> {
  return apiReq("/api/ot/" + encodeURIComponent(otId) + "/void", { method: "POST", body: { reason } });
}

export async function apiDeleteOt(otId: string, reason: string): Promise<{ deleted: boolean; id: string }> {
  return apiReq("/api/ot/" + encodeURIComponent(otId), { method: "DELETE", body: { reason } });
}

export async function apiSubmitEmergencyOtEnd(otId: string, endTime: string, reason: string): Promise<{ ot: Record<string, unknown> }> {
  return apiReq("/api/ot/" + encodeURIComponent(otId) + "/emergency-end-time", { method: "POST", body: { endTime, reason } });
}

export async function apiMonthLock(periodKey: string, note = ""): Promise<{ lock: Record<string, unknown> }> {
  return apiReq("/api/month-locks", { method: "POST", body: { periodKey, note } });
}

export async function apiMonthUnlock(periodKey: string, reason: string): Promise<{ unlocked: boolean; ok?: boolean }> {
  return apiReq("/api/month-locks/" + encodeURIComponent(periodKey), { method: "DELETE", body: { reason } });
}

export async function apiListMonthLocks(): Promise<{ locks: Array<{ periodKey: string; cycleStart: string; cycleEnd: string; lockedBy: string; lockedAt: string }> }> {
  return apiReq("/api/month-locks");
}

export async function apiGetMonthlyReport(period: string): Promise<{ yearMonth: string; rows?: Record<string, unknown>[]; locked?: boolean; periodKey?: string; ledgers?: Record<string, unknown>[]; fromDate?: string; toDate?: string }> {
  return apiReq("/api/reports/monthly?period=" + encodeURIComponent(period));
}

export async function apiGetRegisterReport(uid: string, period: string): Promise<{ uid: string; yearMonth?: string; fromDate?: string; toDate?: string; ledgers?: Record<string, unknown>[]; entries?: Record<string, unknown>[]; rows?: Record<string, unknown>[] }> {
  return apiReq("/api/reports/register/" + encodeURIComponent(uid) + "?period=" + encodeURIComponent(period));
}

export async function apiBulkAssignRoster(input: { uids: string[]; yearMonth: string; dates: string[]; dayType: "W" | "R" | "PH"; shiftCode?: string }): Promise<{ updatedCount: number }> {
  return apiReq("/api/rosters/bulk-assign", { method: "POST", body: input });
}

export async function apiCopyLastWeekRoster(input: { uids: string[]; targetWeekStart: string }): Promise<{ copiedStaff: number }> {
  return apiReq("/api/rosters/copy-last-week", { method: "POST", body: input });
}

export async function apiListClockFailures(department?: string): Promise<{ failures: Record<string, unknown>[] }> {
  const q = department ? "?department=" + encodeURIComponent(department) : "";
  return apiReq("/api/attendance/failures" + q);
}

export async function apiPostAnnouncement(input: { audience?: string; text: string }): Promise<{ announcement: Record<string, unknown> }> {
  return apiReq("/api/announcements", { method: "POST", body: input });
}

export async function apiDeleteAnnouncement(id: string): Promise<{ deleted: boolean; id: string }> {
  return apiReq("/api/announcements/" + encodeURIComponent(id), { method: "DELETE" });
}

export async function apiAckAnnouncement(id: string): Promise<{ acknowledged: boolean }> {
  return apiReq("/api/announcements/" + encodeURIComponent(id) + "/ack", { method: "POST", body: {} });
}

export async function apiClaimHkTask(taskId: string): Promise<{ ok: boolean; task?: Record<string, unknown> }> {
  return apiReq("/api/housekeeping/tasks/" + encodeURIComponent(taskId) + "/claim", { method: "POST", body: {} });
}

export async function apiListLinenBatches(): Promise<{ batches: Record<string, unknown>[] }> {
  return apiReq("/api/linen/batches");
}

export async function apiCreateLinenBatch(input: Record<string, unknown>): Promise<{ batch: Record<string, unknown> }> {
  return apiReq("/api/linen/batches", { method: "POST", body: input });
}

export async function apiReturnLinenBatch(batchId: string, input: Record<string, unknown>): Promise<{ batch: Record<string, unknown> }> {
  return apiReq("/api/linen/batches/" + encodeURIComponent(batchId) + "/return", { method: "POST", body: input });
}

export async function apiListLostFound(): Promise<{ items: Record<string, unknown>[] }> {
  return apiReq("/api/lost-and-found");
}

export async function apiCreateLostFound(input: Record<string, unknown>): Promise<{ item: Record<string, unknown> }> {
  return apiReq("/api/lost-and-found", { method: "POST", body: input });
}

export async function apiClaimLostFound(id: string, input: Record<string, unknown>): Promise<{ item: Record<string, unknown> }> {
  return apiReq("/api/lost-and-found/" + encodeURIComponent(id) + "/claim", { method: "POST", body: input });
}

export async function apiCreateMaintenancePurchase(input: Record<string, unknown>): Promise<{ request: Record<string, unknown> }> {
  return apiReq("/api/maintenance/purchase-requests", { method: "POST", body: input });
}

export interface ServerStaffRequest {
  id: string;
  requesterId: string;
  requesterName: string;
  departmentId: string | null;
  departmentName: string;
  roomOrArea: string;
  details: string;
  urgent: boolean;
  status: "pending" | "approved" | "rejected";
  decidedBy: string | null;
  decidedByName: string;
  decisionComment: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  canDecide: boolean;
}

export interface OnDutyPerson {
  userId: string;
  displayName: string;
  role: string;
  department: string;
  type: "shift" | "ot" | "shift+ot";
  shiftCode: string | null;
  shiftWindow: string | null;
  otWindow: string | null;
  clockStatus: "clocked_in" | "scheduled" | "on_ot";
  isClockedIn: boolean;
}

export interface OnDutyDepartment {
  department: string;
  onDutyCount: number;
  otCount: number;
  staff: OnDutyPerson[];
}

export interface OnDutySnapshot {
  at: string;
  atMytDate: string;
  atMytTime: string;
  live: boolean;
  compareAt: string | null;
  totalOnDuty: number;
  totalOnOt: number;
  departments: OnDutyDepartment[];
  staff: OnDutyPerson[];
  cameOnDuty: OnDutyPerson[];
  wentOffDuty: OnDutyPerson[];
}

export async function apiGetOnDuty(opts: { at?: string; compareAt?: string } = {}): Promise<OnDutySnapshot> {
  const params = new URLSearchParams();
  if (opts.at) params.set("at", opts.at);
  if (opts.compareAt) params.set("compareAt", opts.compareAt);
  const qs = params.toString();
  return apiReq("/api/on-duty" + (qs ? "?" + qs : ""));
}

export async function apiListStaffRequests(): Promise<{ staffRequests: ServerStaffRequest[] }> {
  return apiReq("/api/staff-requests");
}

export async function apiCreateStaffRequest(input: { room_or_area: string; details: string; urgent: boolean }): Promise<{ staffRequest: ServerStaffRequest }> {
  return apiReq("/api/staff-requests", { method: "POST", body: input });
}

export async function apiDecideStaffRequest(id: string, decision: "approved" | "rejected", comment: string): Promise<{ staffRequest: ServerStaffRequest }> {
  return apiReq("/api/staff-requests/" + encodeURIComponent(id) + "/decide", { method: "POST", body: { decision, comment } });
}

export async function apiSetAttendanceStartFromFirstClockIn(input: { uids?: string[]; allMissing?: boolean }): Promise<{ updated: number; skipped: number; results: Array<{ uid: string; status: string; attendanceStartsFrom?: string; reason?: string }> }> {
  return apiReq("/api/attendance/start-from-first-clock-in", { method: "POST", body: input });
}

export async function apiGetPushConfig(): Promise<{ configured: boolean; vapidPublicKey: string | null }> {
  return apiReq("/api/push/config");
}

export async function apiSubscribePush(subscription: { endpoint: string; keys: { p256dh: string; auth: string } }): Promise<{ subscribed: boolean; endpoint: string }> {
  return apiReq("/api/push/subscribe", { method: "POST", body: subscription });
}

export async function apiUnsubscribePush(): Promise<{ deleted: boolean }> {
  return apiReq("/api/push/subscribe", { method: "DELETE" });
}
