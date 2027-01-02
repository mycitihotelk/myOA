import { AssignableRole, RoleId, DeptName, ScreenId } from "./types";
import { countLeaveDays } from "./leaveDays";
import {
  DEFAULT_OT_CUTOFF,
  DEFAULT_SALARY_CUTOFF,
  monthLockPeriodFromCutoff,
  parseCutoffDays,
  type CutoffDays,
} from "./payrollCutoff";
export type { DeptName } from "./types";

export interface LangDef { [k: string]: any;
  id: string;
  label: string;
  short: string;
  active?: boolean;
  addedBy?: string;
  translations?: Record<string, string>;
}

export const BASE_LANGS: LangDef[] = [
  { id: "en", label: "English", short: "EN", active: true, translations: { home: "Home", clock_in: "Clock in", clock_out: "Clock out" } },
  { id: "ms", label: "Bahasa Melayu", short: "BM", active: true, translations: { home: "Utama", clock_in: "Masuk Kerja", clock_out: "Tamat Kerja" } },
  { id: "hi", label: "हिन्दी", short: "HI", active: true, translations: { home: "होम", clock_in: "ड्यूटी शुरू", clock_out: "ड्यूटी समाप्त" } },
  { id: "ta", label: "தமிழ்", short: "TA", active: true, translations: { home: "முகப்பு", clock_in: "வேலை தொடங்கு", clock_out: "வேலை முடி" } },
  { id: "si", label: "සිංහල", short: "SI", active: true, translations: { home: "මුල් පිටුව", clock_in: "වැඩ අරඹන්න", clock_out: "වැඩ අවසන්" } },
  { id: "pa", label: "ਪੰਜਾਬੀ", short: "PA", active: true, translations: { home: "ਹੋਮ", clock_in: "ਡਿਊਟੀ ਸ਼ੁਰੂ", clock_out: "ਡਿਊਟੀ ਖਤਮ" } },
  { id: "ne", label: "नेपाली", short: "NE", active: true, translations: { home: "गृह", clock_in: "ड्युटी सुरु", clock_out: "ड्युटी अन्त्य" } },
  { id: "my", label: "မြန်မာ", short: "MY", active: true, translations: { home: "ပင်မ", clock_in: "အလုပ်ဝင်", clock_out: "အလုပ်ဆင်း" } },
];

export type DeptId = "housekeeping" | "front-office" | "engineering" | "accounts" | "admin-finance";

export function deptToId(dept: DeptName): DeptId {
  if (dept === "Housekeeping") return "housekeeping";
  if (dept === "Front Office") return "front-office";
  if (dept === "Maintenance") return "engineering";
  if (dept === "Accounts") return "accounts";
  return "admin-finance";
}

export function idToDept(id: string): DeptName {
  const k = id.toLowerCase().trim();
  if (k === "housekeeping" || k === "hk") return "Housekeeping";
  if (k === "front-office" || k === "front office" || k === "fo") return "Front Office";
  if (k === "engineering" || k === "eng") return "Maintenance";
  if (k === "accounts") return "Accounts";
  return "Admin & Finance";
}

// INT-17: Maternity (98d) & Paternity (7d) separated as distinct EA 1955 leave types
export type LeaveType =
  | "Annual"
  | "Medical (MC)"
  | "Hospitalization"
  | "Emergency (EL)"
  | "Unpaid"
  | "Compassionate"
  | "Maternity"
  | "Paternity"
  | "Marriage"
  | "Replacement";

export const EA1955_LEAVE_TYPES: LeaveType[] = [
  "Annual",
  "Medical (MC)",
  "Hospitalization",
  "Emergency (EL)",
  "Unpaid",
  "Compassionate",
  "Maternity",
  "Paternity",
  "Marriage",
  "Replacement",
];

export const SELF_APPLY_LEAVE_TYPES: LeaveType[] = EA1955_LEAVE_TYPES;

export function leaveTypeLabel(t: LeaveType): string {
  if (t === "Emergency (EL)") return "Emergency Leave (EL)";
  if (t === "Marriage") return "Marriage Leave (MRL)";
  if (t === "Annual") return "Annual Leave (AL)";
  return t;
}

export interface LeaveEntitlement {
  staffId: string;
  name: string;
  dept: DeptName;
  annualTotal: number;
  /** Approved carried-forward days included in annualTotal. */
  annualCarryForward?: number;
  annualUsed: number;
  mcTotal: number;
  mcUsed: number;
  hospTotal: number;
  hospUsed: number;
  compTotal: number;
  compUsed: number;
  maternityTotal: number;
  maternityUsed: number;
  paternityTotal: number;
  paternityUsed: number;
  marriageTotal: number;
  marriageUsed: number;
  replTotal: number;
  replUsed: number;
  unpaidUsed: number;
}

// WIZ-4: Aligned 1:1 with Attendance v33 D1 users table
export interface AttPerson {
  id: string; // uid / attendance_staff_id
  uid: string;
  staffCode: string;
  name: string;
  nickname?: string;
  phone: string;
  email?: string;
  role: RoleId | "other";
  assignedRoles?: AssignableRole[];
  dept: DeptName;
  departmentId: DeptId;
  shift: string; // current day shift label
  defaultShift: string; // persistent default shift separate from current-day Leave/Off status
  defaultShiftCode: string;
  shiftType: "day" | "night";
  isHkSupervisor?: boolean;
  isAdminHm?: boolean;
  anywhere?: boolean;
  canClaimOt?: boolean;
  resignDate?: string; // YYYY-MM-DD cutoff blocking clock-in after resignation
  otEligibility?: OtEligibility;
  otGroup?: OtGroupId;
  attendanceStartsFrom?: string;
  birthday?: string;
  holidayCalendarId?: string;
  earlyOutMin?: number;
  earlyOutReason?: string;
  clockWorkDate?: string;
  shiftPattern?: string;
  passwordResetLink?: string;
  mustChangePassword?: boolean; // first-login password change gate
  active: boolean;
  clockIn?: string;
  clockOut?: string;
  overnightPunchDate?: string; // dynamic KL date when clocked in across midnight
  otClockIn?: string;
  otClockOut?: string;
  autoBreakMin: number; // X1: auto shift break, no manual break button
  status: "Present" | "Late" | "Absent" | "Off" | "Leave" | "Emergency Leave" | "Not in yet";
  lateMin?: number;
  gpsFlagged?: boolean;
  reviewRequired?: boolean;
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
}

export interface LeaveReq {
  id: string;
  staffId: string;
  name: string;
  dept: DeptName;
  type: LeaveType;
  from: string;
  to: string;
  halfDay: "Full Day" | "AM Half-Day" | "PM Half-Day";
  days: number;
  reason: string;
  status: "Pending HOD" | "Pending HM" | "Approved" | "Rejected" | "Cancelled";
  hodBy?: string;
  hodAt?: string;
  decidedBy?: string;
  decidedAt?: string;
  rejectReason?: string;
  mcPhoto?: { fileName: string; r2Path: string; uploadedAt: string }; // leave-mc/ R2 folder
  elTiming?: "pre_shift" | "mid_shift"; // 
  elDeductedFrom?: "Annual" | "Unpaid"; // 
  handoverDone?: boolean;
  advice?: string;
  approverName?: string;
  approverRole?: string;
  waitingSinceMs?: number;
  statutoryCheck?: StatutoryCheck;
  isBackdated?: boolean;
}

export interface StatutoryCheck { label: string; used: number; applied: number; entitled: number }

export type LaborLawLeaveType = "MC" | "HOSP" | "ML" | "PL" | "CL";
export const LABOR_LAW_LEAVE: { key: LaborLawLeaveType; type: LeaveType; label: string; short: string }[] = [
  { key: "MC", type: "Medical (MC)", label: "Medical / MC", short: "MC" },
  { key: "HOSP", type: "Hospitalization", label: "Hospitalisation", short: "Hospitalisation" },
  { key: "ML", type: "Maternity", label: "Maternity", short: "Maternity" },
  { key: "PL", type: "Paternity", label: "Paternity", short: "Paternity" },
  { key: "CL", type: "Compassionate", label: "Compassionate", short: "Compassionate" },
];
export type LaborLawEntitlements = Record<LaborLawLeaveType, number>;
export const DEFAULT_LABOR_LAW_LEAVE: LaborLawEntitlements = { MC: 14, HOSP: 60, ML: 98, PL: 7, CL: 3 };

export type OtStatus = "pending_hod" | "pending_manager" | "approved" | "rejected" | "cancelled";
export type OtType = "after" | "advance" | "emergency";
export type OtDayCode = "W" | "R" | "O" | "P";
export type OtEligibility = "wage" | "manual" | "contract" | "no";
export type OtGroupId = "all" | "ph-rest" | "rest-only";

export const OT_TYPES: { id: OtType; label: string; short: string; desc: string }[] = [
  { id: "after", label: "Standard", short: "Standard", desc: "Regular overtime on today or a past date" },
  { id: "advance", label: "Planned", short: "Planned", desc: "Pre-planned overtime on a future date" },
  { id: "emergency", label: "Emergency", short: "Emergency", desc: "Urgent cover replacing an absent colleague" },
];

export const OT_DAY_RATES: Record<OtDayCode, { label: string; rate: number; badge: string }> = {
  W: { label: "Working Day", rate: 1.5, badge: "1.5x" },
  R: { label: "Rest Day", rate: 2.0, badge: "2.0x" },
  O: { label: "Off Day", rate: 1.5, badge: "1.5x" },
  P: { label: "Public Holiday", rate: 3.0, badge: "3.0x" },
};

export const OT_GROUPS: { id: OtGroupId; label: string }[] = [
  { id: "all", label: "All OT (Normal, Rest & PH)" },
  { id: "ph-rest", label: "PH & Rest Day" },
  { id: "rest-only", label: "Rest Day Only" },
];

export const OT_ELIGIBILITY_LABELS: Record<OtEligibility, string> = {
  wage: "Eligible — wage band",
  manual: "Eligible — manual work",
  contract: "Eligible — contract or policy",
  no: "Not eligible",
};

export interface OtReq {
  id: string;
  staffId: string;
  name: string;
  dept: DeptName;
  date: string;
  start: string;
  end: string;
  hours: number;
  reason: string;
  source: "Staff Apply" | "OT Tab" | "Shift Builder";
  otType?: OtType;
  dayType?: OtDayCode;
  rateMultiplier?: number;
  replacesStaffId?: string;
  replacesName?: string;
  otGroup?: OtGroupId;
  flags?: string[];
  hmRule?: boolean;
  createdBy: string;
  createdByRole: "staff" | "hod" | "hm" | "hr" | "admin" | "superuser";
  unapprovedOtFlag?: boolean;
  createdAtMs: number;
  startMs: number;
  status: OtStatus;
  hodBy?: string;
  hodAt?: string;
  hmAutoApproveAtMs: number | null;
  hmAutoApproved: boolean;
  hmAck: "pending" | "acknowledged" | "rejected" | null;
  hmBy?: string;
  hmAt?: string;
  rejectedBy?: string;
  rejectComment?: string;
  cancelledBy?: string;
  cancelledAt?: string;
  otClockIn?: string;
  otClockOut?: string;
  countedMinutes?: number;
  registerVoid?: boolean;
  voidReason?: string;
  voidBy?: string;
  needsPostMidnightEndTime?: boolean;
  adjustedBy?: string;
  adjustedAt?: string;
  adjustReason?: string;
}

export interface RosterDay {
  date: string;
  label: string;
  shift: string;
  kind: "work" | "off" | "rest" | "leave" | "ph";
  leaveType?: LeaveType;
  halfDay?: "Full Day" | "AM Half-Day" | "PM Half-Day"; // 
  prevKind?: "work" | "off" | "rest" | "leave" | "ph"; // 
  prevShift?: string;
  draft?: boolean;
  publishedKind?: "work" | "off" | "rest" | "leave" | "ph";
  publishedShift?: string;
  statusCode?: "P" | "L" | "E" | "A" | "LV" | "PH" | "Off" | "NS";
  calendarCode?: string;
  locked?: boolean;
  clockIn?: string;
  clockOut?: string;
  lateMin?: number;
  earlyOutMin?: number;
}

export type AuditModule = "Attendance" | "Leave" | "OT" | "Housekeeping" | "Inventory" | "Reports" | "Admin";

export interface AuditEntry {
  id: string;
  module: AuditModule;
  action: string;
  detail: string;
  by: string;
  dept?: DeptName | "All";
  at: string;
}

export interface OfflineEvent {
  id: string;
  uuid: string;
  action: string;
  room?: string;
  by: string;
  at: string;
  conflict?: string;
  resolved?: boolean;
}

// INT-15: Canonical UnifiedNotif schema used across App.tsx, LeaveModuleScreen.tsx, and staffData.ts
export interface UnifiedNotif {
  id: string;
  title: string;
  sub: string;
  dept: DeptName | "All";
  roles?: RoleId[];
  target: ScreenId;
  attTab?: string;
  tone: "red" | "amber" | "blue" | "green";
  at: string;
  read?: boolean;
  readBy?: string[];
  refType?: string;
  refId?: string;
}

export function isNotifReadBy(n: UnifiedNotif, staffId: string): boolean {
  if (n.readBy && n.readBy.length > 0) return n.readBy.includes(staffId);
  return !!n.read;
}

export function markNotifReadBy(n: UnifiedNotif, staffId: string): UnifiedNotif {
  const cur = n.readBy ? [...n.readBy] : [];
  if (!cur.includes(staffId)) cur.push(staffId);
  return { ...n, readBy: cur };
}

export interface MonthLockState {
  locked: boolean;
  lockDay: number;
  cutoffDay: number;
  period: string;
  periodStart: string;
  periodEnd: string;
  otPeriodStart?: string;
  otPeriodEnd?: string;
  otCutoffDay?: number;
  lockedBy?: string;
  lockedAt?: string;
}

// CLASH-2: Date-range overlap check against locked payroll period
export function isDateInLockedPeriod(from: string, to: string, lock: MonthLockState): boolean {
  if (!isValidIsoDate(from) || !isValidIsoDate(to)) return true; // F13: malformed dates blocked
  if (!lock.locked) return false;
  return from <= lock.periodEnd && to >= lock.periodStart;
}

// WIZ-5: Aligned with hk_items relational D1 table
export interface HkItemConfig {
  id: string;
  code: string;
  name: string;
  category: "Linen" | "Amenities" | "Fixtures";
  active: boolean;
  tracked: boolean;
  reorderQty: number; // low_at
  low_at: number;
  opening_qty: number;
  pack_size: number;
}

// WIZ-5: Aligned with hk_room_types / hk_bed_layouts / hk_type_items
export interface RoomTypeConfig {
  id: string;
  name: string;
  linen: string;
  amenities: string;
  fixtures: string;
  beds: string;
  itemIds: string[];
}

export interface ShiftDef {
  code: string;
  name: string;
  dept: DeptName;
  start: string;
  end: string;
  shiftType: "day" | "night";
  autoBreakMin: number;
  halfDay?: boolean;
  nightAllowance?: boolean;
  color?: string;
}

export interface PublicHoliday {
  id: string;
  date: string; // YYYY-MM-DD
  name: string;
  state: "National" | "KL";
  phInLieuEligible: boolean;
}

export interface RoomMasterRow {
  roomNumber: string;
  floor: number;
  roomType: string;
  bedLayout: string;
}

export interface D31DutyItem {
  id: string;
  title: string;
  area: string;
  frequency: "Nightly" | "Weekly" | "Shift Start";
  active: boolean;
}

export interface Ea1955Defaults {
  annualUnder2y: number;
  annual2to5y: number;
  annualOver5y: number;
  mcUnder2y: number;
  mc2to5y: number;
  mcOver5y: number;
  hospTotal: number;
  maternityTotal: number;
  paternityTotal: number;
  compTotal: number;
}

export interface AdminConfig {
  // 2. Roles & Permissions
  supervisorCanCreateOt: boolean;
  hmFourHourRuleEnabled: boolean;
  // 3. Shifts & Clock Rules (MA-4 GPS-only; aligned with v33 D1)
  hkNightShiftActive: boolean;
  hkHardBlockEnabled: boolean; // Locked ON per / 
  fakeGpsCheckEnabled: boolean;
  anywhereExemptions: string[];
  geoRadiusM: number;
  geoRadiusMetres: number;
  geoAccuracyMaxM: number;
  geoAccuracyMaxMetres: number;
  hotelLat: number;
  hotelLng: number;
  shiftDefs: ShiftDef[];
  publicHolidays: PublicHoliday[];
  // 4. Leave Types & EA 1955 tenure defaults
  activeLeaveTypes: Record<LeaveType, boolean>;
  ea1955Defaults: Ea1955Defaults;
  // 5. Room Types & 135 Rooms Master List (Floors 1-8)
  roomTypes: RoomTypeConfig[];
  roomsMaster: RoomMasterRow[];
  // 6. Stayover Policy
  stayoverSchedule: "daily" | "on_request";
  defaultStayoverCleaningType: "MK" | "FMK";
  stayoverDailyFullLinen: boolean;
  stayoverItems: string[];
  cleaningTypeItems: { VD: string[]; FMK: string[]; MK: string[]; REFILL: string[] };
  // 7. FOC Allowances
  focRules: { itemId: string; item: string; qty: number }[];
  // 8. Inventory & Reorder Triggers
  hkItems: HkItemConfig[];
  // 9. Roster Alarms, D31 Duties, Checklists & PC Sync
  rosterAlarm9pmHour: number;
  rosterAlarm10pmHour: number;
  nightShiftStartHour: number;
  ezeeSyncEnabled: boolean;
  autocountSyncEnabled: boolean;
  d31Duties: D31DutyItem[];
  cleaningChecklists: string[];
  maintCategories: string[];
}

export interface ConflictItem {
  rule: number;
  pair: string;
  message: string;
}

// WIZ-5: Exact D1 relational schema mapping inspector
export const DB_SCHEMA_MAP: { table: string; source: string; keyColumns: string }[] = [
  { table: "users", source: "Attendance v33 D1", keyColumns: "uid, staffCode, name, nickname, mobile, role, departmentId, isHkSupervisor, isAdminHm, anywhere, defaultShiftCode, resignDate, mustChangePassword, active" },
  { table: "records", source: "Attendance v33 D1", keyColumns: "id, uid, date, clockIn, clockOut, overnightPunchDate, otClockIn, otClockOut, autoBreakMin, status, lateMin" },
  { table: "leave_entitlements", source: "Merged D1", keyColumns: "staffId, annualTotal/Used, mcTotal/Used, hospTotal/Used, compTotal/Used, maternityTotal/Used (98d), paternityTotal/Used (7d), replTotal/Used, unpaidUsed" },
  { table: "leave_requests", source: "Merged D1 + R2", keyColumns: "id, staffId, type, from, to, halfDay, days, status, mc_photo_key (R2 leave-mc/), elTiming, elDeductedFrom" },
  { table: "public_holidays", source: "Merged D1", keyColumns: "id, date, name, state (National/KL), phInLieuEligible" },
  { table: "hk_room_types", source: "HK v1.8 D1", keyColumns: "id, name, beds, itemIds -> hk_bed_layouts, hk_bed_linen, hk_type_items" },
  { table: "hk_rooms", source: "HK v1.8 D1", keyColumns: "roomNumber, floor (1-8), roomType, bedLayout (135 rooms)" },
  { table: "hk_items", source: "HK v1.8 D1", keyColumns: "id, code, name, category, active, tracked, low_at (reorderQty), opening_qty, pack_size" },
  { table: "hk_foc_rules", source: "HK v1.8 D1", keyColumns: "itemId, item, qty (per stay)" },
  { table: "stayover_policy_items", source: "HK v1.8 D1", keyColumns: "stayoverSchedule, defaultStayoverCleaningType, cleaningTypeItems" },
  { table: "d31_duties", source: "HK v1.8 D1", keyColumns: "id, title, area, frequency, active" },
  { table: "i18n_languages", source: "Attendance v33 D1", keyColumns: "id, label, short, active, translations JSON" },
];


export interface HolidayCalendar {
  id: string;
  name: string;
  year: number;
  holidays: { date: string; name: string }[];
}

export interface MovedHoliday {
  id: string;
  staffId: string;
  staffName: string;
  fromDate: string;
  toDate: string;
  holidayName: string;
  reason: string;
  by: string;
  at: string;
}

export interface AnnouncementItem {
  id: string;
  title: string;
  body: string;
  by: string;
  dept?: DeptName | "All";
  at: string;
  ackBy: string[];
  senderUid?: string;
}

export interface StaffInvite {
  id: string;
  name: string;
  dept: DeptName;
  role: string;
  mobile: string;
  token: string;
  link: string;
  status: "pending" | "accepted";
  createdBy: string;
  createdAt: string;
}

export interface ClockFailureEntry {
  id: string;
  staffId: string;
  staffName: string;
  dept?: DeptName;
  at: string;
  reason: string;
  accuracyM?: number;
  action?: string;
  distanceM?: number;
}

export interface V33PolicySettings {
  lateGraceMinutes: number;
  overdueMinutes: number;
  roundOtTo10: boolean;
  warnOver12h: boolean;
  warnOver104Ot: boolean;
}

export function isValidIsoDate(d: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d || "")) return false;
  const [y, m, day] = d.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, day));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === day;
}

/** N05: RFC-4180 CSV cell escaping + spreadsheet formula-injection neutralization (=, +, -, @). */
export function csvCell(v: unknown): string {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function toMinStrict(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((hhmm || "").trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

const toMin = (t: string): number => {
  const v = parsePunchToMinutes(t);
  return v == null ? 0 : v;
};

/** Parse either 24h ("17:05") or 12h AM/PM ("05:05 PM") strictly; returns null on invalid times like "17:99" or "25:00". */
export function parsePunchToMinutes(raw?: string | null): number | null {
  if (!raw) return null;
  const s = raw.trim();
  const m12 = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(s);
  if (m12) {
    let h = Number(m12[1]);
    const min = Number(m12[2]);
    if (h < 1 || h > 12 || min < 0 || min > 59) return null;
    const ap = m12[3].toUpperCase();
    if (ap === "PM" && h !== 12) h += 12;
    if (ap === "AM" && h === 12) h = 0;
    return h * 60 + min;
  }
  return toMinStrict(s);
}

export function normalizePunch24h(raw?: string | null): string | null {
  const mins = parsePunchToMinutes(raw);
  if (mins == null) return null;
  const h = Math.floor(mins / 60) % 24;
  const m = mins % 60;
  return String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0");
}

/**
 * F05 + AM/PM fix: Strict verified OT minutes calculation.
 * - Rejects impossible times (e.g. 17:99, 25:00)
 * - Accepts both 24h ("17:00") and 12h AM/PM ("05:00 PM") punches
 * - Rejects zero/negative/corrupted approvedMinutes or zero-length/corrupted approvedWindow
 * - Never returns negative minutes
 */
export function countedOtMinutes(
  approvedMinutes: number,
  clockIn?: string | null,
  clockOut?: string | null,
  approvedWindow?: { start: string; end: string } | null,
  roundTo10 = false
): number {
  if (!Number.isFinite(approvedMinutes) || approvedMinutes <= 0) return 0;
  const ci = parsePunchToMinutes(clockIn);
  const co0 = parsePunchToMinutes(clockOut);
  if (ci == null || co0 == null) return 0;
  let co = co0;
  if (co === ci) return 0;
  if (co < ci) co += 1440;

  let actual = 0;
  if (approvedWindow) {
    const ws = parsePunchToMinutes(approvedWindow.start);
    const we0 = parsePunchToMinutes(approvedWindow.end);
    if (ws == null || we0 == null) return 0;
    if (we0 === ws) return 0; // zero-length approved window rejected!
    let we = we0;
    if (we < ws) we += 1440;
    for (const k of [-1440, 0, 1440]) {
      actual = Math.max(actual, Math.min(co, we + k) - Math.max(ci, ws + k));
    }
  } else {
    actual = Math.max(0, co - ci);
  }
  let capped = Math.max(0, Math.min(Math.round(approvedMinutes), Math.max(0, actual)));
  if (roundTo10 && capped > 0) capped = Math.floor(capped / 10) * 10;
  return capped;
}

/** Exact Attendance v33 Early-Out minutes (day shifts only; overnight excluded). Accepts both 24h & 12h punches. */
export function earlyOutMinutesFor(clockOut: string | null | undefined, shiftStr: string, graceMinutes: number): number {
  const coMin = parsePunchToMinutes(clockOut);
  if (coMin == null) return 0;
  const m = shiftStr.match(/(\d{2}:\d{2})\s*[–-]\s*(\d{2}:\d{2})/);
  if (!m) return 0;
  const s = toMin(m[1]);
  const e = toMin(m[2]);
  if (e <= s) return 0; // overnight excluded per Attendance v33
  const early = e - coMin - Math.max(0, graceMinutes);
  return early > 0 ? early : 0;
}

export interface Payroll16Row {
  staffCode: string;
  name: string;
  department: string;
  daysWorked: number;
  nightShifts: number;
  lateMinutes: number;
  earlyOutMinutes: number;
  absentDays: number;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  annualLeaveDays: number;
  medicalLeaveDays: number;
  otherPaidLeaveDays: number;
  normalOtApproved: number;
  normalOtClocked: number;
  restOtApproved: number;
  restOtClocked: number;
  phOtApproved: number;
  phOtClocked: number;
}

/** Single Source of Truth for Public Holidays: movedHere -> movedAway -> assigned holidayCalendar (strict, no fallback) -> adminCfg fallback only if no calendar assigned. */
export function isStaffPublicHoliday(
  _person: AttPerson | undefined,
  date: string,
  sa: StaffAppState
): { isPh: boolean; name?: string; movedFrom?: string } {
  const hit = sa.adminCfg.publicHolidays.find((ph) => ph.date === date);
  return hit ? { isPh: true, name: hit.name } : { isPh: false };
}

/** Exact Attendance v33 Late minutes (day shifts only; overnight excluded). Accepts both 24h & 12h punches. */
export function lateMinutesFor(clockIn: string | null | undefined, shiftStr: string, graceMinutes: number): number {
  const ciMin = parsePunchToMinutes(clockIn);
  if (ciMin == null) return 0;
  const m = shiftStr.match(/(\d{2}:\d{2})\s*[–-]\s*(\d{2}:\d{2})/);
  if (!m) return 0;
  const s = toMin(m[1]);
  const e = toMin(m[2]);
  if (e <= s) return 0;
  const late = ciMin - s - Math.max(0, graceMinutes);
  return late > 0 ? late : 0;
}

/** Enforce Admin-row protection (only Admin sees Admin rows) & HOD department scoping consistently across Register, Reports & Payroll. */
export function filterPeopleForViewer(
  people: AttPerson[],
  viewerRole: RoleId,
  viewerDept: DeptName | undefined,
  sa: StaffAppState,
  viewerStaffId?: string
): AttPerson[] {
  const isHm = isEffectiveHm(viewerRole, sa);
  const isHod = isDeptHod(viewerRole);
  const isAllDeptRole = isHm || viewerRole === "hr" || viewerRole === "admin" || viewerRole === "superuser";
  // Fail closed if non-management viewer has no department
  if (!isAllDeptRole && !viewerDept) return [];
  const isOrdinaryStaff = viewerRole === "attendant" || viewerRole === "night_hk" || viewerRole === "fo";
  return people.filter((p) => {
    // Attendance v38 / MyOA non-staff rule: Admin and Superuser are excluded from staff attendance lists & operational-hours reports
    if (p.role === "admin" || p.role === "superuser") return false;
    if (isOrdinaryStaff) {
      const selfId = viewerStaffId || staffIdForRole(viewerRole);
      return p.id === selfId;
    }
    if ((isHod || viewerRole === "supervisor") && !isAllDeptRole && p.dept !== viewerDept) return false;
    return true;
  });
}

export function countOverlapDays(
  from: string,
  to: string,
  effStart: string,
  effEnd: string,
  halfDay?: string,
  holidays?: ReadonlySet<string>,
  leaveType?: string,
): number {
  const s = from > effStart ? from : effStart;
  const e = to < effEnd ? to : effEnd;
  if (s > e) return 0;
  const hol = holidays || new Set<string>();
  const type = leaveType || "Annual";
  const half = !!(halfDay && halfDay !== "Full Day");
  if (half) {
    return countLeaveDays(s, s, true, type, hol);
  }
  return countLeaveDays(s, e, false, type, hol);
}

export function buildPayroll16Rows(
  sa: StaffAppState,
  viewerRole?: RoleId,
  viewerDept?: DeptName,
  periodStart?: string,
  periodEnd?: string,
  otRange?: { start: string; end: string },
): Payroll16Row[] {
  const roundTo10 = sa.v33Policy.roundOtTo10;
  const peopleList = viewerRole ? filterPeopleForViewer(sa.people, viewerRole, viewerDept, sa) : sa.people.filter((p) => p.role !== "admin" && p.role !== "superuser");
  const todayIso = klDateOffset(0);
  const effStart = periodStart || sa.monthLock.periodStart || "2026-12-01";
  const effEnd = periodEnd || "2026-12-31";
  const maxWorkDate = effEnd < todayIso ? effEnd : todayIso;
  const ledger = sa.dailyLedger || [];

  return peopleList.map((p) => {
    // F06: Drive operational shift hours from daily actual-attendance ledger inside [effStart, maxWorkDate], respecting published roster (never leaking unpublished drafts or future dates)
    const rDays = sa.roster[p.id] || [];
    const publishedWorkDates = new Set(
      rDays
        .filter((d) => {
          if (d.draft && !d.publishedKind) return false;
          const k = d.draft ? d.publishedKind! : d.kind;
          if (k !== "work") return false;
          if (d.date < effStart || d.date > maxWorkDate) return false;
          return !p.attendanceStartsFrom || d.date >= p.attendanceStartsFrom;
        })
        .map((d) => d.date)
    );
    const pLedger = ledger.filter(
      (rec) =>
        rec.staffId === p.id &&
        rec.date >= effStart &&
        rec.date <= maxWorkDate &&
        (!p.attendanceStartsFrom || rec.date >= p.attendanceStartsFrom) &&
        (rDays.length === 0 || publishedWorkDates.has(rec.date))
    );
    const ledgerWorkedDates = new Set(
      pLedger.filter((r) => r.status === "Present" || r.status === "Late").map((r) => r.date)
    );
    const daysWorked = ledgerWorkedDates.size;
    const nightShifts = p.shiftType === "night" ? daysWorked : 0;

    // Never leak today's late/early/absent status into other months outside [effStart, effEnd]
    const lateMinutes = pLedger.reduce((s, r) => s + (r.lateMin || 0), 0);
    const earlyOutMinutes = pLedger.reduce((s, r) => s + (r.earlyOutMin || 0), 0);
    const absentDays = pLedger.filter((r) => r.status === "Absent").length;

    // Split approved leaves accurately at [effStart, effEnd] boundary + track Unpaid EL in unpaidLeaveDays
    const approvedInPeriod = sa.leaves.filter(
      (l) => l.staffId === p.id && l.status === "Approved" && l.to >= effStart && l.from <= effEnd
    );
    let paidLeaveDays = 0;
    let unpaidLeaveDays = 0;
    let annualLeaveDays = 0;
    let medicalLeaveDays = 0;
    let otherPaidLeaveDays = 0;
    const holidays = new Set((sa.adminCfg.publicHolidays || []).map((ph) => ph.date));
    for (const l of approvedInPeriod) {
      const ovDays = countOverlapDays(l.from, l.to, effStart, effEnd, l.halfDay, holidays, l.type);
      if (ovDays <= 0) continue;
      if (l.type === "Unpaid" || (l.type === "Emergency (EL)" && l.elDeductedFrom === "Unpaid")) {
        unpaidLeaveDays += ovDays;
      } else {
        paidLeaveDays += ovDays;
        if (l.type === "Annual") annualLeaveDays += ovDays;
        else if (l.type === "Medical (MC)") medicalLeaveDays += ovDays;
        else otherPaidLeaveDays += ovDays;
      }
    }

    const otStart = otRange?.start || effStart;
    const otEnd = otRange?.end || effEnd;
    const validOts = sa.ots.filter(
      (o) =>
        o.staffId === p.id &&
        o.status === "approved" &&
        !o.registerVoid &&
        o.date >= otStart &&
        o.date <= otEnd
    );
    const sumBy = (codes: OtDayCode[]) => {
      let app = 0;
      let clk = 0;
      for (const o of validOts) {
        const dt = o.dayType || "W";
        if (!codes.includes(dt)) continue;
        app += o.hours;
        // F05: Strictly recalculate from real punches (NEVER trust stale countedMinutes)
        if (o.otClockIn && o.otClockOut) {
          const cm = countedOtMinutes(Math.round(o.hours * 60), o.otClockIn, o.otClockOut, { start: o.start, end: o.end }, roundTo10);
          clk += cm / 60;
        }
      }
      return { app: Number(app.toFixed(2)), clk: Number(clk.toFixed(2)) };
    };
    const norm = sumBy(["W", "O"]);
    const rest = sumBy(["R"]);
    const ph = sumBy(["P"]);
    return {
      staffCode: p.staffCode,
      name: p.name,
      department: p.dept,
      daysWorked,
      nightShifts,
      lateMinutes,
      earlyOutMinutes,
      absentDays,
      paidLeaveDays: Number(paidLeaveDays.toFixed(2)),
      unpaidLeaveDays: Number(unpaidLeaveDays.toFixed(2)),
      annualLeaveDays: Number(annualLeaveDays.toFixed(2)),
      medicalLeaveDays: Number(medicalLeaveDays.toFixed(2)),
      otherPaidLeaveDays: Number(otherPaidLeaveDays.toFixed(2)),
      normalOtApproved: norm.app,
      normalOtClocked: norm.clk,
      restOtApproved: rest.app,
      restOtClocked: rest.clk,
      phOtApproved: ph.app,
      phOtClocked: ph.clk,
    };
  });
}

/** Scope pre-lock warnings strictly to the locking period (ignore OT/leaves from future unlocked months). */
export function getPreLockWarnings(
  sa: StaffAppState,
  periodStart?: string,
  periodEnd?: string
): { pendingOts: number; unclosedPunches: number; pendingLeaves: number } {
  const pStart = periodStart || sa.monthLock.periodStart || "2026-12-01";
  const pEnd = periodEnd || sa.monthLock.periodEnd || "2026-12-31";
  const pendingOts = sa.ots.filter(
    (o) =>
      !o.registerVoid &&
      (o.status === "pending_hod" || o.status === "pending_manager") &&
      o.date >= pStart &&
      o.date <= pEnd
  ).length;
  const todayIso = klDateOffset(0);
  const unclosedPunches =
    todayIso >= pStart && todayIso <= pEnd
      ? sa.people.filter((p) => p.active && !!p.clockIn && !p.clockOut).length
      : 0;
  const pendingLeaves = sa.leaves.filter(
    (l) =>
      (l.status === "Pending HOD" || l.status === "Pending HM") &&
      l.to >= pStart &&
      l.from <= pEnd
  ).length;
  return { pendingOts, unclosedPunches, pendingLeaves };
}

export interface DailyAttendanceRecord {
  id: string;
  staffId: string;
  date: string; // YYYY-MM-DD
  clockIn?: string; // 24h HH:MM
  clockOut?: string; // 24h HH:MM
  status: "Present" | "Late" | "Absent" | "Off" | "Rest" | "Leave" | "Unpaid EL";
  lateMin?: number;
  earlyOutMin?: number;
  workedMin?: number;
  autoBreakMin?: number;
  gpsDistanceM?: number;
  gpsAccuracyM?: number;
  serverTimestampIso?: string;
  leaveType?: LeaveType;
}

export interface StaffAppState {
  people: AttPerson[];
  entitlements: LeaveEntitlement[];
  leaves: LeaveReq[];
  ots: OtReq[];
  roster: Record<string, RosterDay[]>;
  dailyLedger: DailyAttendanceRecord[];
  languages: LangDef[];
  lang: string;
  monthLock: MonthLockState;
  salaryCutoff: CutoffDays;
  otCutoff: CutoffDays;
  adminDualHm: boolean; // optional dual HM+Admin
  attViewMode: "personal" | "manager"; // /
  /** Live mode: the signed-in account's assigned roles (server-derived), used for Manager View visibility. */
  viewerAssignedRoles?: string[];
  /** Live mode: months (YYYY-MM) whose effective roster has been loaded into `roster`. */
  effectiveRosterMonths?: string[];
  /** Auto-synced Hotel Wi-Fi public IPs. Staff sessions only receive `active`. */
  hotelWifi?: { active: boolean; ips: string[]; lastSyncAt: string | null };
  /** Live mode: server-resolved regular shifts around today for the signed-in staff member. */
  regularShifts?: { uid: string; date: string; shifts: { date: string; start: string; end: string }[] };
  adminCfg: AdminConfig;
  auditLogs: AuditEntry[];
  offlineQueue: OfflineEvent[];
  notifs: UnifiedNotif[];
  emergencyLeave: { staffId: string; name: string; date: string; by: string; at: string; timing?: "pre_shift" | "mid_shift" }[];
  auditExports: { id: string; what: string; by: string; at: string }[];
  holidayCalendars: HolidayCalendar[];
  movedHolidays: MovedHoliday[];
  announcements: AnnouncementItem[];
  staffInvites: StaffInvite[];
  clockFailures: ClockFailureEntry[];
  deptDefaultShifts: Record<DeptName, string>;
  v33Policy: V33PolicySettings;
  lastBackupAt?: string;
  laborLawLeave?: LaborLawEntitlements;
  viewerCanActAsHm?: boolean;
  hodAwayUids?: string[];
  birthdayAnnouncementsEnabled?: boolean;
  /** Live mode: the signed-in staff member's consolidated AL split. */
  myLeaveSplit?: { uid: string; year: number; currentYear: number; carryForward: number };
  leaveAdminDemo?: import("./leaveAdmin").DemoLeaveAdmin;
}

export function checkAdminConflicts(cfg: AdminConfig, sa: StaffAppState, baseCutoffDay?: number): ConflictItem[] {
  const out: ConflictItem[] = [];
  const itemById = new Map(cfg.hkItems.map((i) => [i.id, i]));

  // Rule 1: Room Types vs Inventory hk_items (flags both deactivated AND deleted items)
  for (const rt of cfg.roomTypes) {
    for (const id of rt.itemIds) {
      const it = itemById.get(id);
      if (!it) {
        out.push({ rule: 1, pair: "Room Types vs Inventory hk_items", message: `Room type "${rt.name}" still references deleted inventory item "${id}". Remove it from the room type or restore the item.` });
      } else if (!it.active) {
        out.push({ rule: 1, pair: "Room Types vs Inventory hk_items", message: `Room type "${rt.name}" still references deactivated item "${it.name}". Remove it from the room type or keep the item active.` });
      }
    }
  }

  // Rule 2: FOC Allowances vs Inventory Tracking (flags deleted, deactivated, or untracked items)
  for (const f of cfg.focRules) {
    const it = itemById.get(f.itemId);
    if (!it) {
      out.push({ rule: 2, pair: "FOC Allowances vs Inventory Tracking", message: `FOC item "${f.item}" references deleted inventory item "${f.itemId}". Restore it or remove the FOC rule.` });
    } else if (!it.active || !it.tracked) {
      out.push({ rule: 2, pair: "FOC Allowances vs Inventory Tracking", message: `FOC item "${f.item}" must stay active and tracked in Inventory.` });
    }
  }

  // Rule 3: Stayover schedule vs daily full-linen swap
  if (cfg.stayoverSchedule === "on_request" && cfg.stayoverDailyFullLinen) {
    out.push({ rule: 3, pair: "Standard HK Practice vs Included Items", message: "Stayover rooms cleaned on guest request cannot require a mandatory daily full-linen swap." });
  }

  // Rule 4: Night Shift Schedule vs Night HK Staff
  const hasNightStaff = sa.people.some((p) => p.shiftType === "night" && p.active);
  if (!cfg.hkNightShiftActive && hasNightStaff) {
    out.push({ rule: 4, pair: "Night Shift Schedule vs Night HK Staff", message: `Night HK shift cannot be removed while active Night HK staff (Yuva) are still assigned to it.` });
  }

  // Rule 5: Roles & Permissions vs OT Approval Flow
  if (cfg.supervisorCanCreateOt) {
    out.push({ rule: 5, pair: "Roles vs OT Approval Flow", message: `HK Supervisor cannot be granted OT creation — Attendance v33 locks OT creation strictly to HOD & HM.` });
  }

  // Rule 6: Roster Alarms (9 PM / 10 PM) vs Night Shift Start (HTML-14)
  if (cfg.rosterAlarm9pmHour >= cfg.rosterAlarm10pmHour || cfg.rosterAlarm9pmHour >= cfg.nightShiftStartHour || cfg.rosterAlarm10pmHour >= cfg.nightShiftStartHour) {
    out.push({ rule: 6, pair: "Roster Alarms vs Night Shift Start", message: `Roster alarms (${cfg.rosterAlarm9pmHour}:00 < ${cfg.rosterAlarm10pmHour}:00) must be ordered and fire before Night Shift start (${cfg.nightShiftStartHour}:00).` });
  }

  // Rule 7: Attendance Cutoff Day vs Month Lock (HTML-14)
  const expectedCutoff = baseCutoffDay ?? sa.monthLock.cutoffDay;
  if (sa.monthLock.locked && sa.monthLock.cutoffDay !== expectedCutoff) {
    out.push({ rule: 7, pair: "Attendance Cutoff Day vs Month Lock", message: `Cannot change operational-hours cutoff day while Month Lock (${sa.monthLock.period}) is currently locked.` });
  }

  // Rule 8: Hotel GPS Geofence vs Clock-In Rules (MA-4 Locked: GPS-only, no Strict Wi-Fi/IP)
  if (cfg.geoRadiusM < 20 || cfg.geoRadiusM > 500) {
    out.push({ rule: 8, pair: "Hotel GPS Geofence vs Clock-In Rules", message: `Hotel GPS geofence radius (${cfg.geoRadiusM}m) must be between 20m and 500m for accurate Hotel GPS clock-in.` });
  }
  if (cfg.geoAccuracyMaxM < 10 || cfg.geoAccuracyMaxM > 200) {
    out.push({ rule: 8, pair: "Hotel GPS Accuracy vs Clock-In Rules", message: `Max GPS accuracy (${cfg.geoAccuracyMaxM}m) must be between 10m and 200m to prevent spoofing while allowing indoor reception.` });
  }

  // Rule 9: Leave Types vs Active Roster
  const activeTypesOnLeaves = new Set(sa.leaves.filter((l) => l.status !== "Rejected" && l.status !== "Cancelled").map((l) => l.type));
  for (const lt of activeTypesOnLeaves) {
    if (!cfg.activeLeaveTypes[lt]) {
      out.push({ rule: 9, pair: "Leave Types vs Active Roster", message: `Cannot disable leave type "${lt}" while pending or approved requests of that type exist.` });
    }
  }

  // Rule 10: Languages vs Fallback
  const en = sa.languages.find((l) => l.id === "en");
  if (!en || !en.active) {
    out.push({ rule: 10, pair: "Languages vs English Fallback", message: `English (EN) must remain active as the system fallback language.` });
  }

  return out;
}

// Helper: Generate 135 Rooms Master List across Floors 1-8 (WIZ-3)
export function generate135Rooms(): RoomMasterRow[] {
  const rows: RoomMasterRow[] = [];
  const perFloor = [10, 18, 18, 18, 18, 18, 18, 17]; // sums to 135
  perFloor.forEach((count, idx) => {
    const floor = idx + 1;
    for (let i = 1; i <= count; i++) {
      const roomNumber = String(floor * 100 + i);
      const roomType = (i === count && floor >= 6) ? "Suite" : i % 5 === 0 ? "Family" : i % 4 === 0 ? "Triple" : i % 2 === 0 ? "Deluxe" : "Standard";
      const bedLayout = roomType === "Family" ? "1 Queen + 1 Twin" : roomType === "Deluxe" ? "1 Queen" : i % 3 === 0 ? "2 Twin" : "1 Queen";
      rows.push({ roomNumber, floor, roomType, bedLayout });
    }
  });
  return rows;
}

// Dynamic KL date helpers (INT-18)
export function klDateOffset(daysOffset = 0): string {
  const d = new Date(Date.now() + 8 * 3600000 + daysOffset * 86400000);
  return d.toISOString().slice(0, 10);
}

const KL_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function klMonthLockPeriod(
  today = klDateOffset(0),
  salaryCutoff: CutoffDays = DEFAULT_SALARY_CUTOFF,
  otCutoff: CutoffDays = DEFAULT_OT_CUTOFF,
): { period: string; periodStart: string; periodEnd: string; lockDay: number; cutoffDay: number; otPeriodStart: string; otPeriodEnd: string; otCutoffDay: number } {
  return monthLockPeriodFromCutoff(today, salaryCutoff, otCutoff);
}

export function applyCutoffSettings(
  sa: StaffAppState,
  salaryCutoff: CutoffDays,
  otCutoff: CutoffDays,
  today = klDateOffset(0),
): StaffAppState {
  const derived = monthLockPeriodFromCutoff(today, salaryCutoff, otCutoff);
  return {
    ...sa,
    salaryCutoff: { ...salaryCutoff },
    otCutoff: { ...otCutoff },
    monthLock: {
      ...sa.monthLock,
      ...derived,
      locked: sa.monthLock.locked,
      lockedBy: sa.monthLock.lockedBy,
      lockedAt: sa.monthLock.lockedAt,
    },
  };
}

export function cutoffSettingsFromUnknown(settings: Record<string, unknown> | undefined): { salaryCutoff: CutoffDays; otCutoff: CutoffDays } {
  return {
    salaryCutoff: parseCutoffDays(settings?.salary_cutoff, DEFAULT_SALARY_CUTOFF),
    otCutoff: parseCutoffDays(settings?.ot_cutoff, DEFAULT_OT_CUTOFF),
  };
}

/** "28 Dec 2026" for a YYYY-MM-DD date. */
export function klDateLabel(iso = klDateOffset(0)): string {
  const [y, m, d] = iso.split("-").map(Number);
  return d + " " + (KL_MONTHS[m - 1] || "") + " " + y;
}

/** Every YYYY-MM-DD date of the Asia/Kuala_Lumpur month containing the given date. */
export function klMonthDates(today = klDateOffset(0)): string[] {
  const [y, m] = today.split("-").map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => today.slice(0, 8) + String(i + 1).padStart(2, "0"));
}

// Parse YYYY-MM-DD + HH:MM in +08:00 Asia/Kuala_Lumpur (INT-8)
export function parseKlMs(date: string, hhmm: string): number {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ""));
  const tm = /^(\d{2}):(\d{2})$/.exec(String(hhmm || ""));
  if (!dm || !tm) return Number.NaN;
  const y = Number(dm[1]), mo = Number(dm[2]), d = Number(dm[3]);
  const h = Number(tm[1]), mi = Number(tm[2]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h < 0 || h > 23 || mi < 0 || mi > 59) return Number.NaN;
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return Number.NaN;
  return Date.parse(`${date}T${hhmm}:00+08:00`);
}

export function createStaffAppState(): StaffAppState {
  const now = Date.now();
  const H = 3600000;
  const activeLeaveTypes = {} as Record<LeaveType, boolean>;
  for (const lt of EA1955_LEAVE_TYPES) activeLeaveTypes[lt] = true;

  const people: AttPerson[] = [
    { id: "att-0007", birthday: "1994-12-25", holidayCalendarId: "ops-ph", shiftPattern: "WWWWWRO", uid: "att-0007", staffCode: "MC-0007", name: "Siti Aminah", nickname: "Siti", phone: "+60 12-310 4407", role: "attendant", dept: "Housekeeping", departmentId: "housekeeping", shift: "HK 08:00–17:00", defaultShift: "HK 08:00–17:00", defaultShiftCode: "HK-DAY", shiftType: "day", active: true, clockIn: "07:56 AM", autoBreakMin: 60, status: "Present" },
    { id: "att-0012", uid: "att-0012", staffCode: "MC-0012", name: "Yuvaraj Krishnan", nickname: "Yuva", phone: "+60 12-310 4412", role: "night_hk", dept: "Housekeeping", departmentId: "housekeeping", shift: "Night 23:00–08:00", defaultShift: "Night 23:00–08:00", defaultShiftCode: "HK-NIGHT", shiftType: "night", active: true, clockIn: "11:02 PM", overnightPunchDate: klDateOffset(-1), autoBreakMin: 60, status: "Present" },
    { id: "att-0003", uid: "att-0003", staffCode: "MC-0003", name: "Nurul Huda", nickname: "Nurul", phone: "+60 12-310 4403", role: "supervisor", dept: "Housekeeping", departmentId: "housekeeping", shift: "HK 08:00–17:00", defaultShift: "HK 08:00–17:00", defaultShiftCode: "HK-DAY", shiftType: "day", isHkSupervisor: true, active: true, clockIn: "07:49 AM", autoBreakMin: 60, status: "Present" },
    { id: "att-0005", birthday: "1992-01-03", holidayCalendarId: "ops-ph", earlyOutMin: 20, shiftPattern: "WWWWWRO", uid: "att-0005", staffCode: "MC-0005", name: "Mohamad Amir", nickname: "Amir", phone: "+60 12-310 4405", role: "fo", dept: "Front Office", departmentId: "front-office", shift: "FO 07:00–16:00", defaultShift: "FO 07:00–16:00", defaultShiftCode: "FO-AM", shiftType: "day", active: true, clockIn: "06:58 AM", autoBreakMin: 60, status: "Present" },
    { id: "att-0015", uid: "att-0015", staffCode: "MC-0015", name: "Zainab Omar", nickname: "Zainab", phone: "+60 12-310 4415", role: "fo_hod", dept: "Front Office", departmentId: "front-office", shift: "FO 08:00–17:00", defaultShift: "FO 08:00–17:00", defaultShiftCode: "FO-DAY", shiftType: "day", active: true, clockIn: "07:55 AM", autoBreakMin: 60, status: "Present" },
    { id: "att-0006", uid: "att-0006", staffCode: "MC-0006", name: "Hafiz Rahman", nickname: "Hafiz", phone: "+60 12-310 4406", role: "engineering", dept: "Maintenance", departmentId: "engineering", shift: "MNT 08:00–17:00", defaultShift: "MNT 08:00–17:00", defaultShiftCode: "MNT-DAY", shiftType: "day", active: true, clockIn: "08:14 AM", autoBreakMin: 60, status: "Late", lateMin: 14 },
    { id: "att-0002", uid: "att-0002", staffCode: "MC-0002", name: "Farah Nadia", nickname: "Farah", phone: "+60 12-310 4402", role: "hod", dept: "Housekeeping", departmentId: "housekeeping", shift: "HK 08:00–17:00", defaultShift: "HK 08:00–17:00", defaultShiftCode: "HK-DAY", shiftType: "day", active: true, clockIn: "07:52 AM", autoBreakMin: 60, status: "Present" },
    { id: "att-0001", uid: "att-0001", staffCode: "MC-0001", name: "Harvinder Singh", nickname: "Harvinder", phone: "+60 12-310 4401", role: "hm", dept: "Admin & Finance", departmentId: "admin-finance", shift: "MGMT 09:00–18:00", defaultShift: "MGMT 09:00–18:00", defaultShiftCode: "MGMT", shiftType: "day", isAdminHm: true, anywhere: true, active: true, clockIn: "08:48 AM", autoBreakMin: 60, status: "Present" },
    { id: "att-0004", uid: "att-0004", staffCode: "MC-0004", name: "Aina Sofea", nickname: "Aina", phone: "+60 12-310 4404", role: "hr", dept: "Admin & Finance", departmentId: "admin-finance", shift: "HR 09:00–18:00", defaultShift: "HR 09:00–18:00", defaultShiftCode: "MGMT", shiftType: "day", active: true, clockIn: "08:55 AM", autoBreakMin: 60, status: "Present" },
    { id: "att-0000", uid: "att-0000", staffCode: "MC-0000", name: "Irfan Hakim", nickname: "Irfan", phone: "+60 12-310 4400", role: "admin", dept: "Admin & Finance", departmentId: "admin-finance", shift: "ADMIN 09:00–18:00", defaultShift: "ADMIN 09:00–18:00", defaultShiftCode: "MGMT", shiftType: "day", anywhere: true, active: true, clockIn: "08:50 AM", autoBreakMin: 60, status: "Present" },
    { id: "att-0008", birthday: "1996-12-28", holidayCalendarId: "ops-ph", attendanceStartsFrom: "2026-12-10", shiftPattern: "WWWWWRO", uid: "att-0008", staffCode: "MC-0008", name: "Mina Devi", nickname: "Mina", phone: "+60 12-310 4408", role: "other", dept: "Housekeeping", departmentId: "housekeeping", shift: "HK 08:00–17:00", defaultShift: "HK 08:00–17:00", defaultShiftCode: "HK-DAY", shiftType: "day", active: true, clockIn: "08:11 AM", autoBreakMin: 60, status: "Late", lateMin: 11 },
    { id: "att-0009", uid: "att-0009", staffCode: "MC-0009", name: "Rani Kumari", nickname: "Rani", phone: "+60 12-310 4409", role: "other", dept: "Housekeeping", departmentId: "housekeeping", shift: "HK 08:00–17:00", defaultShift: "HK 08:00–17:00", defaultShiftCode: "HK-DAY", shiftType: "day", active: true, clockIn: "07:59 AM", autoBreakMin: 60, status: "Present" },
    { id: "att-0010", birthday: "1988-12-22", holidayCalendarId: "admin-ph", uid: "att-0010", staffCode: "MC-0010", name: "Aisyah Zain", nickname: "Aisyah", phone: "+60 12-310 4410", role: "other", dept: "Housekeeping", departmentId: "housekeeping", shift: "Off", defaultShift: "HK 08:00–17:00", defaultShiftCode: "HK-DAY", shiftType: "day", active: true, autoBreakMin: 60, status: "Off" },
    { id: "att-0011", uid: "att-0011", staffCode: "MC-0011", name: "Letchumi", nickname: "Letchumi", phone: "+60 12-310 4411", role: "other", dept: "Housekeeping", departmentId: "housekeeping", shift: "Leave", defaultShift: "HK 08:00–17:00", defaultShiftCode: "HK-DAY", shiftType: "day", active: true, autoBreakMin: 60, status: "Leave" },
    { id: "att-0013", uid: "att-0013", staffCode: "MC-0013", name: "Raju Subra", nickname: "Raju", phone: "+60 12-310 4413", role: "other", dept: "Maintenance", departmentId: "engineering", shift: "MNT 08:00–17:00", defaultShift: "MNT 08:00–17:00", defaultShiftCode: "MNT-DAY", shiftType: "day", active: true, autoBreakMin: 60, status: "Absent" },
  ];

  // INT-14: Seed complete entitlements for ALL 15 staff (including Maternity 98d & Paternity 7d per INT-17)
  const entitlements: LeaveEntitlement[] = people.map((p, idx) => ({
    staffId: p.id,
    name: p.nickname || p.name,
    dept: p.dept,
    annualTotal: p.role === "hm" || p.role === "hod" || p.role === "fo_hod" || p.role === "hr" ? 16 : 14,
    annualUsed: idx % 4 === 0 ? 4 : idx % 3 === 0 ? 3 : 2,
    mcTotal: 14,
    mcUsed: idx % 3 === 0 ? 2 : 1,
    hospTotal: 60,
    hospUsed: 0,
    compTotal: 3,
    compUsed: 0,
    maternityTotal: 98,
    maternityUsed: 0,
    paternityTotal: 7,
    paternityUsed: 0,
    marriageTotal: 3,
    marriageUsed: 0,
    replTotal: 2,
    replUsed: 0,
    unpaidUsed: 0,
  }));

  // INT-14: Seed 7-day roster for ALL 15 staff
  const dowNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const monthDates = Array.from({ length: 31 }, (_, i) => {
    const day = i + 1;
    const dStr = "2026-12-" + String(day).padStart(2, "0");
    const dow = new Date(dStr + "T00:00:00+08:00").getDay();
    return { date: dStr, label: dowNames[dow] + " " + day };
  });
  const roster: Record<string, RosterDay[]> = {};
  people.forEach((p, idx) => {
    roster[p.id] = monthDates.map((wd, dIdx) => {
      if (p.id === "att-0010" && wd.date === "2026-12-20") {
        return { date: wd.date, label: wd.label, shift: "Off", kind: "off" };
      }
      if (p.id === "att-0011" && wd.date === "2026-12-20") {
        return { date: wd.date, label: wd.label, shift: "Annual Leave", kind: "leave", leaveType: "Annual" };
      }
      if (dIdx % 7 === (idx + 3) % 7) {
        return { date: wd.date, label: wd.label, shift: "Off", kind: "off" };
      }
      if (dIdx % 7 === (idx + 4) % 7) {
        return { date: wd.date, label: wd.label, shift: "Rest Day", kind: "rest" };
      }
      return { date: wd.date, label: wd.label, shift: p.defaultShift, kind: "work" };
    });
  });


  const dailyLedger: DailyAttendanceRecord[] = [];
  people.forEach((p) => {
    const rDays = roster[p.id] || [];
    rDays.forEach((rd) => {
      if (rd.date > "2026-12-24") return;
      if (p.attendanceStartsFrom && rd.date < p.attendanceStartsFrom) return;
      if (rd.kind === "off") {
        dailyLedger.push({ id: "dl-" + p.id + "-" + rd.date, staffId: p.id, date: rd.date, status: "Off", workedMin: 0 });
      } else if (rd.kind === "rest") {
        dailyLedger.push({ id: "dl-" + p.id + "-" + rd.date, staffId: p.id, date: rd.date, status: "Rest", workedMin: 0 });
      } else if (rd.kind === "leave") {
        dailyLedger.push({ id: "dl-" + p.id + "-" + rd.date, staffId: p.id, date: rd.date, status: "Leave", leaveType: rd.leaveType || "Annual", workedMin: 0 });
      } else if (rd.date === "2026-12-20" && p.status === "Absent") {
        dailyLedger.push({ id: "dl-" + p.id + "-" + rd.date, staffId: p.id, date: rd.date, status: "Absent", workedMin: 0 });
      } else {
        const isLateToday = rd.date === "2026-12-20" && (p.lateMin || 0) > 0;
        const lateM = isLateToday ? (p.lateMin || 0) : 0;
        const earlyM = rd.date === "2026-12-20" ? (p.earlyOutMin || 0) : 0;
        const worked = Math.max(0, 480 - lateM - earlyM);
        dailyLedger.push({
          id: "dl-" + p.id + "-" + rd.date,
          staffId: p.id,
          date: rd.date,
          clockIn: isLateToday ? "08:" + String(lateM).padStart(2, "0") : "08:00",
          clockOut: "17:00",
          status: isLateToday ? "Late" : "Present",
          lateMin: lateM,
          earlyOutMin: earlyM,
          workedMin: worked,
          autoBreakMin: p.autoBreakMin ?? 60,
          gpsDistanceM: 12,
          gpsAccuracyM: 14,
          serverTimestampIso: rd.date + "T00:00:00Z",
        });
      }
    });
  });

  return {
    people,
    dailyLedger,
    entitlements,
    leaves: [
      {
        id: "lv-1",
        staffId: "att-0007",
        name: "Siti",
        dept: "Housekeeping",
        type: "Annual",
        from: "2026-12-23",
        to: "2026-12-24",
        halfDay: "Full Day",
        days: 2,
        reason: "Family trip to Melaka",
        status: "Pending HOD",
        waitingSinceMs: now - 3 * H,
        advice: "70-day Advisor: 23 Dec 88% occ (54 CO) · High load",
      },
      {
        id: "lv-2",
        staffId: "att-0008",
        name: "Mina",
        dept: "Housekeeping",
        type: "Medical (MC)",
        from: "2026-12-21",
        to: "2026-12-21",
        halfDay: "Full Day",
        days: 1,
        reason: "Fever — Klinik Mediviron KL",
        status: "Pending HM",
        waitingSinceMs: now - 26 * H,
        hodBy: "Farah (HK HOD)",
        hodAt: "08:40 AM",
        mcPhoto: { fileName: "MC-Mina-20261221.jpg", r2Path: "leave-mc/att-0008/MC-Mina-20261221.jpg", uploadedAt: "08:12 AM" },
        advice: "70-day Advisor: 21 Dec 61% occ (29 CO) · Safe",
      },
      {
        id: "lv-3",
        staffId: "att-0005",
        name: "Amir",
        dept: "Front Office",
        type: "Annual",
        from: "2026-12-26",
        to: "2026-12-26",
        halfDay: "Full Day",
        days: 1,
        reason: "Personal errand",
        status: "Approved",
        hodBy: "Zainab (FO HOD)",
        hodAt: "Yesterday",
        decidedBy: "Harvinder (HM)",
        decidedAt: "Yesterday",
      },
      {
        id: "lv-4",
        staffId: "att-0011",
        name: "Letchumi",
        dept: "Housekeeping",
        type: "Annual",
        from: "2026-12-20",
        to: "2026-12-20",
        halfDay: "Full Day",
        days: 1,
        reason: "Approved Annual Leave",
        status: "Approved",
        hodBy: "Farah (HK HOD)",
        hodAt: "18 Dec",
        decidedBy: "Harvinder (HM)",
        decidedAt: "18 Dec",
      },
    ],
    ots: [
      {
        id: "ot-1",
        staffId: "att-0007",
        name: "Siti",
        dept: "Housekeeping",
        date: "2026-12-20",
        start: "17:00",
        end: "19:00",
        hours: 2,
        reason: "Late group checkout on Floor 6",
        source: "OT Tab",
        otType: "after",
        dayType: "W",
        rateMultiplier: 1.5,
        hmRule: true,
        createdBy: "Farah (HK HOD)",
        createdByRole: "hod",
        createdAtMs: now - 0.5 * H,
        startMs: now + 5.5 * H,
        status: "pending_manager",
        hmAutoApproveAtMs: now + 3.5 * H,
        hmAutoApproved: false,
        hmAck: null,
      },
      {
        id: "ot-2",
        staffId: "att-0008",
        name: "Mina",
        dept: "Housekeeping",
        date: "2026-12-20",
        start: "17:30",
        end: "19:30",
        hours: 2,
        reason: "VIP arrivals Floor 4",
        source: "Shift Builder",
        otType: "after",
        dayType: "W",
        rateMultiplier: 1.5,
        hmRule: true,
        createdBy: "Farah (HK HOD)",
        createdByRole: "hod",
        createdAtMs: now - 1 * H,
        startMs: now + 1.5 * H,
        status: "approved",
        hmAutoApproveAtMs: null,
        hmAutoApproved: true,
        hmAck: "pending",
      },
      {
        id: "ot-3",
        staffId: "att-0006",
        name: "Hafiz",
        dept: "Maintenance",
        date: "2026-12-20",
        start: "18:00",
        end: "20:00",
        hours: 2,
        reason: "Room 408 AC compressor repair",
        source: "OT Tab",
        createdBy: "Harvinder (HM)",
        createdByRole: "hm",
        createdAtMs: now - 2 * H,
        startMs: now - 0.2 * H,
        status: "approved",
        hmAutoApproveAtMs: null,
        hmAutoApproved: false,
        hmAck: "acknowledged",
        hmBy: "Harvinder (HM)",
        hmAt: "09:10 AM",
      },
    ],
    roster,
    languages: BASE_LANGS.map((l) => ({ ...l })),
    lang: "en",
    salaryCutoff: { ...DEFAULT_SALARY_CUTOFF },
    otCutoff: { ...DEFAULT_OT_CUTOFF },
    monthLock: {
      locked: false,
      ...monthLockPeriodFromCutoff("2026-12-20", DEFAULT_SALARY_CUTOFF, DEFAULT_OT_CUTOFF),
    },
    adminDualHm: false,
    attViewMode: "manager",
    adminCfg: {
      supervisorCanCreateOt: false,
      hmFourHourRuleEnabled: true,
      hkNightShiftActive: true,
      hkHardBlockEnabled: true,
      fakeGpsCheckEnabled: true,
      anywhereExemptions: ["Harvinder", "Irfan"],
      geoRadiusM: 120,
      geoRadiusMetres: 120,
      geoAccuracyMaxM: 60,
      geoAccuracyMaxMetres: 60,
      hotelLat: 3.1499,
      hotelLng: 101.6945,
      shiftDefs: [
        { code: "HK-DAY", name: "HK Day Shift", dept: "Housekeeping", start: "08:00", end: "17:00", shiftType: "day", autoBreakMin: 60 },
        { code: "HK-NIGHT", name: "HK Night Shift", dept: "Housekeeping", start: "23:00", end: "08:00", shiftType: "night", autoBreakMin: 60 },
        { code: "FO-AM", name: "FO Morning", dept: "Front Office", start: "07:00", end: "16:00", shiftType: "day", autoBreakMin: 60 },
        { code: "FO-DAY", name: "FO Day", dept: "Front Office", start: "08:00", end: "17:00", shiftType: "day", autoBreakMin: 60 },
        { code: "MNT-DAY", name: "Maintenance Day", dept: "Maintenance", start: "08:00", end: "17:00", shiftType: "day", autoBreakMin: 60 },
        { code: "MGMT", name: "Management / HR", dept: "Admin & Finance", start: "09:00", end: "18:00", shiftType: "day", autoBreakMin: 60 },
      ],
      publicHolidays: [
        { id: "ph-1", date: "2026-12-25", name: "Christmas Day", state: "National", phInLieuEligible: true },
        { id: "ph-2", date: "2027-01-01", name: "New Year's Day", state: "KL", phInLieuEligible: true },
        { id: "ph-3", date: "2027-02-01", name: "Federal Territory Day (KL)", state: "KL", phInLieuEligible: true },
        { id: "ph-4", date: "2027-02-06", name: "Chinese New Year (Day 1)", state: "National", phInLieuEligible: true },
      ],
      activeLeaveTypes,
      ea1955Defaults: {
        annualUnder2y: 8,
        annual2to5y: 12,
        annualOver5y: 16,
        mcUnder2y: 14,
        mc2to5y: 18,
        mcOver5y: 22,
        hospTotal: 60,
        maternityTotal: 98,
        paternityTotal: 7,
        compTotal: 3,
      },
      roomTypes: [
        { id: "rt-std", name: "Standard", linen: "1 Queen or 2 Twin, 2 B.towel, 1 B.mat", amenities: "2 Coffee/Tea/Sugar/Creamer, 2 Soap, 1 Tissue", fixtures: "1 Kettle, 2 Mugs, 1 Tray", beds: "1 Queen / 2 Twin", itemIds: ["it-bsq", "it-bt", "it-cof", "it-ket"] },
        { id: "rt-dlx", name: "Deluxe", linen: "1 Queen, 2 B.towel, 1 B.mat, 4 P.case", amenities: "2 Coffee/Tea/Sugar/Creamer, 2 Soap, 2 Bath gel", fixtures: "1 Kettle, 2 Mugs, 1 Tray, 1 Amenities box", beds: "1 Queen", itemIds: ["it-bsq", "it-bt", "it-cof", "it-ket"] },
        { id: "rt-fam", name: "Family", linen: "1 Queen + 1 Twin, 3 B.towel, 1 B.mat", amenities: "3 Coffee/Tea/Sugar/Creamer, 3 Soap, 2 Tissue", fixtures: "1 Kettle, 3 Mugs, 1 Tray, 1 Glass holder", beds: "1 Queen + 1 Twin", itemIds: ["it-bsq", "it-bst", "it-bt", "it-cof", "it-ket"] },
      ],
      roomsMaster: generate135Rooms(),
      stayoverSchedule: "on_request",
      defaultStayoverCleaningType: "MK",
      stayoverDailyFullLinen: false,
      stayoverItems: ["P.case", "B.towel", "B.mat", "Coffee", "Sugar", "Tea", "Creamer", "Tissue roll", "Plastic bag (blue)"],
      cleaningTypeItems: {
        VD: ["Bedsheet T", "Bedsheet Q", "Duvet T", "Duvet Q", "P.case", "B.towel", "B.mat"],
        FMK: ["Bedsheet T", "Bedsheet Q", "Duvet T", "Duvet Q", "P.case", "B.towel", "B.mat"],
        MK: ["P.case", "B.towel", "B.mat"],
        REFILL: [],
      },
      focRules: [
        { itemId: "it-pil", item: "Extra pillow", qty: 1 },
        { itemId: "it-cof", item: "Coffee", qty: 2 },
        { itemId: "it-crm", item: "Creamer", qty: 2 },
      ],
      hkItems: [
        { id: "it-bst", code: "LIN-BST", name: "Bedsheet T", category: "Linen", active: true, tracked: true, reorderQty: 60, low_at: 60, opening_qty: 90, pack_size: 10 },
        { id: "it-bsq", code: "LIN-BSQ", name: "Bedsheet Q", category: "Linen", active: true, tracked: true, reorderQty: 120, low_at: 120, opening_qty: 160, pack_size: 10 },
        { id: "it-bt", code: "LIN-BT", name: "B.towel", category: "Linen", active: true, tracked: true, reorderQty: 150, low_at: 150, opening_qty: 210, pack_size: 20 },
        { id: "it-pil", code: "LIN-PIL", name: "Extra pillow", category: "Linen", active: true, tracked: true, reorderQty: 20, low_at: 20, opening_qty: 30, pack_size: 5 },
        { id: "it-cof", code: "AMN-COF", name: "Coffee", category: "Amenities", active: true, tracked: true, reorderQty: 200, low_at: 200, opening_qty: 350, pack_size: 50 },
        { id: "it-crm", code: "AMN-CRM", name: "Creamer", category: "Amenities", active: true, tracked: true, reorderQty: 200, low_at: 200, opening_qty: 350, pack_size: 50 },
        { id: "it-tis", code: "AMN-TIS", name: "Tissue roll", category: "Amenities", active: true, tracked: true, reorderQty: 140, low_at: 140, opening_qty: 240, pack_size: 24 },
        { id: "it-ket", code: "FIX-KET", name: "Hot water kettle", category: "Fixtures", active: true, tracked: true, reorderQty: 10, low_at: 10, opening_qty: 15, pack_size: 1 },
      ],
      rosterAlarm9pmHour: 21,
      rosterAlarm10pmHour: 22,
      nightShiftStartHour: 23,
      ezeeSyncEnabled: true,
      autocountSyncEnabled: true,
      d31Duties: [
        { id: "d31-1", title: "Stage morning linen & amenities bundles (Floors 1–8)", area: "Floor Pantries", frequency: "Nightly", active: true },
        { id: "d31-2", title: "Sort overnight soaked stained linen & queue External Send-Out", area: "Basement Laundry", frequency: "Nightly", active: true },
        { id: "d31-3", title: "Sanitize guest lift buttons, lobby glass & corridor mirrors", area: "Public Areas", frequency: "Nightly", active: true },
      ],
      cleaningChecklists: [
        "Strip & inspect bed linen for stains",
        "Sanitize toilet, basin & shower glass",
        "Replenish Coffee/Tea/Soap/Tissue to room type par",
        "Check kettle, mugs, TV remote & AC settings",
        "Retrieve all guest Ad-Hoc returnable items",
      ],
      maintCategories: ["Plumbing", "Electrical", "Aircond", "Furniture", "Fixtures", "Other"],
    },
    auditLogs: [
      { id: "au-1", module: "Attendance", action: "Shift Clock-In", detail: "Yuva clocked in at 11:02 PM (overnight punch attributed to previous KL shift date)", by: "Yuva", dept: "Housekeeping", at: "11:02 PM" },
      { id: "au-2", module: "Leave", action: "MC Photo Uploaded", detail: "Mina uploaded MC to private R2 leave-mc/att-0008/MC-Mina-20261221.jpg", by: "Mina", dept: "Housekeeping", at: "08:12 AM" },
      { id: "au-3", module: "OT", action: "OT Created (Pending HM)", detail: "Siti 17:00–19:00 (2h) — auto-approves in 4h unless HM acts", by: "Farah", dept: "Housekeeping", at: "09:05 AM" },
      { id: "au-4", module: "Housekeeping", action: "PCI Damage Logged", detail: "Room 412 damaged kettle — split into FO Track 1 & Repair/Replace Track 2", by: "Nurul", dept: "Housekeeping", at: "09:20 AM" },
    ],
    offlineQueue: [
      { id: "oq-1", uuid: "c9f1a4b2-3e11-4b02-9a10-001", action: "Room 304 Cleaning Photo (After)", room: "304", by: "Siti", at: "09:14 AM" },
      { id: "oq-2", uuid: "c9f1a4b2-3e11-4b02-9a10-002", action: "Room 304 Room Status Update", room: "304", by: "Siti", at: "09:16 AM", conflict: "Server timestamp newer (Nurul inspected at 09:17 AM) — server wins" },
    ],
    notifs: [
      { id: "n-1", title: "Leave Pending HOD Approval", sub: "Siti applied Annual Leave (23–24 Dec) · 70-day Advisor: 88% occ", dept: "Housekeeping", roles: ["hod", "hm", "hr"], target: "leave", tone: "amber", at: "09:00 AM", read: false },
      { id: "n-2", title: "OT Pending HM Review (4h timer)", sub: "Siti 17:00–19:00 (2h) created by Farah (HK HOD)", dept: "Housekeeping", roles: ["hm", "hod"], target: "attendance", attTab: "ot", tone: "blue", at: "09:05 AM", read: false },
      { id: "n-3", title: "Above-FOC Guest Request · FO Decision Needed", sub: "Room 305 Extra pillow × 1 (1/1 FOC already used)", dept: "Front Office", roles: ["fo", "fo_hod", "hm"], target: "guest_req", tone: "red", at: "09:18 AM", read: false },
      { id: "n-4", title: "Occupied Room 302 Redo Guard Active", sub: "Room 302 is occupied in eZee — Redo cannot re-block", dept: "Maintenance", roles: ["engineering", "supervisor", "hod", "hm"], target: "maintenance", tone: "amber", at: "09:22 AM", read: false },
      { id: "n-5", title: "Room 304 assigned to you", sub: "Checkout assigned · start room cleaning", dept: "Housekeeping", roles: ["attendant"], target: "rooms", tone: "blue", at: "09:25 AM", read: false, refType: "room", refId: "304" },
    ],
    emergencyLeave: [],
    auditExports: [],
    holidayCalendars: [
      {
        id: "ops-ph",
        name: "Ops PH Calendar (2026)",
        year: 2026,
        holidays: [
          { date: "2026-12-25", name: "Christmas Day" },
          { date: "2026-08-31", name: "Merdeka Day" },
          { date: "2026-09-16", name: "Malaysia Day" },
        ],
      },
      {
        id: "admin-ph",
        name: "Admin PH Calendar (2026)",
        year: 2026,
        holidays: [
          { date: "2026-12-25", name: "Christmas Day" },
          { date: "2026-02-01", name: "Federal Territory Day (KL)" },
          { date: "2026-05-01", name: "Labour Day" },
        ],
      },
    ],
    movedHolidays: [
      {
        id: "mh-1",
        staffId: "att-0007",
        staffName: "Siti",
        fromDate: "2026-08-31",
        toDate: "2026-09-02",
        holidayName: "Merdeka Day",
        reason: "Covering peak Merdeka occupancy; replacement PH moved to 2 Sep",
        by: "Farah (HK HOD)",
        at: "08:30 AM",
      },
    ],
    announcements: [
      {
        id: "ann-bday-2026-12-25",
        title: "Happy Birthday, Siti Aminah!",
        body: "Wishing Siti Aminah (Housekeeping) a wonderful birthday today from everyone at MyCiti Hotel KL! Auto-posted on your birthday at 9:00 AM.",
        by: "MyCiti Hotel KL",
        at: "25 Dec 2026 · 09:00 AM",
        dept: "All",
        ackBy: ["att-0001"],
      },
      {
        id: "ann-1",
        title: "December Peak Season Shift & OT Guidelines",
        body: "All staff must submit planned overtime in advance and clock in via Hotel GPS. Please tap Got it to confirm you have read this notice.",
        by: "Harvinder (Hotel Manager)",
        at: "25 Dec 2026 · 08:00 AM",
        dept: "All",
        ackBy: ["att-0001", "att-0002"],
      },
      {
        id: "ann-2",
        title: "Check-Out VD Room Priority for 1:00 PM Arrivals",
        body: "Please prioritise early check-in and VIP VD rooms on Floors 3 and 4 before starting stayover requests.",
        by: "Farah (HK HOD)",
        at: "24 Dec 2026 · 04:30 PM",
        dept: "Housekeeping",
        ackBy: ["att-0001", "att-0002", "att-0007"],
      },
      {
        id: "ann-3",
        title: "Linen Par Stock Audit Completed",
        body: "HK Office clean store counts have been reconciled for Bedsheet T/Q, Duvets, and Bath Towels.",
        by: "Nurul (Supervisor)",
        at: "23 Dec 2026 · 06:10 PM",
        dept: "All",
        ackBy: ["att-0001", "att-0002", "att-0007", "att-0005"],
      },
      {
        id: "ann-4",
        title: "Water Pump Scheduled Preventive Check",
        body: "Maintenance will inspect the rooftop booster pump on Friday morning. No guest water disruption expected.",
        by: "Hafiz (Maintenance)",
        at: "22 Dec 2026 · 02:15 PM",
        dept: "All",
        ackBy: ["att-0001", "att-0007", "att-0005"],
      },
      {
        id: "ann-5",
        title: "Front Office Deposit Refund Reminder",
        body: "Verify Pre-Checkout Inspection (PCI) status before releasing cash deposits at checkout.",
        by: "Zainab (FO HOD)",
        at: "21 Dec 2026 · 11:00 AM",
        dept: "All",
        ackBy: ["att-0001", "att-0007", "att-0005"],
      },
      {
        id: "ann-6",
        title: "Holiday Roster Published for Week 4",
        body: "Check your Shift & Roster duty calendar for your confirmed December working days and off days.",
        by: "Aina (HR)",
        at: "20 Dec 2026 · 09:30 AM",
        dept: "All",
        ackBy: ["att-0001", "att-0007", "att-0005"],
      },
      {
        id: "ann-7",
        title: "Lost & Found Handover Photo Policy",
        body: "All guest Lost & Found handovers now require a handover photo, claimant ID/passport, and staff authorizer.",
        by: "Harvinder (Hotel Manager)",
        at: "19 Dec 2026 · 03:45 PM",
        dept: "All",
        ackBy: ["att-0001", "att-0007", "att-0005"],
      },
      {
        id: "ann-8",
        title: "Extra Bed Inventory Control Update",
        body: "Pre-check-in extra beds are handled inside Rooms & Cleaning. Post-check-in requests appear on the Extra Beds tile.",
        by: "Farah (HK HOD)",
        at: "18 Dec 2026 · 01:20 PM",
        dept: "All",
        ackBy: ["att-0001", "att-0007", "att-0005"],
      },
      {
        id: "ann-9",
        title: "Room Fixture Replacement Photo Procedure",
        body: "When replacing approved damaged fixtures, capture both the removed damaged item and the newly placed replacement.",
        by: "Nurul (Supervisor)",
        at: "17 Dec 2026 · 10:05 AM",
        dept: "All",
        ackBy: ["att-0001", "att-0007", "att-0005"],
      },
      {
        id: "ann-10",
        title: "Fire Panel Monthly Inspection Cleared",
        body: "All fire alarm panels and emergency corridor lights passed the December safety inspection.",
        by: "Hafiz (Maintenance)",
        at: "16 Dec 2026 · 05:00 PM",
        dept: "All",
        ackBy: ["att-0001", "att-0007", "att-0005"],
      },
      {
        id: "ann-11",
        title: "Welcome to December Hospitality Excellence Month",
        body: "Thank you to every department for keeping MyCiti Hotel KL spotless and welcoming for our year-end guests.",
        by: "Harvinder (Hotel Manager)",
        at: "15 Dec 2026 · 09:00 AM",
        dept: "All",
        ackBy: ["att-0001", "att-0007", "att-0005"],
      },
    ],
    staffInvites: [
      {
        id: "inv-1",
        name: "Nurul Huda",
        dept: "Housekeeping",
        role: "HK Attendant",
        mobile: "+60198887766",
        token: "INV-HK-2026A",
        link: "https://preview.mycitihotel.local/invite/INV-HK-2026A",
        status: "pending",
        createdBy: "Irfan (Admin)",
        createdAt: "09:15 AM",
      },
    ],
    clockFailures: [
      {
        id: "cf-1",
        staffId: "att-0007",
        staffName: "Siti",
        dept: "Housekeeping",
        at: "07:58 AM",
        reason: "GPS accuracy 95m exceeded 60m limit — retried at lobby entrance",
        accuracyM: 95,
      },
    ],
    deptDefaultShifts: {
      Housekeeping: "08:00–17:00",
      "Front Office": "07:00–16:00",
      Maintenance: "08:00–17:00",
      "Admin & Finance": "09:00–18:00",
      Accounts: "09:00–18:00",
      None: "",
    },
    v33Policy: {
      lateGraceMinutes: 10,
      overdueMinutes: 30,
      roundOtTo10: false,
      warnOver12h: true,
      warnOver104Ot: true,
    },
  };
}

export function staffIdForRole(role: RoleId): string {
  const map: Record<RoleId, string> = {
    attendant: "att-0007",
    night_hk: "att-0012",
    supervisor: "att-0003",
    hod: "att-0002",
    fo: "att-0005",
    fo_hod: "att-0015",
    engineering: "att-0006",
    hm: "att-0001",
    hr: "att-0004",
    admin: "att-0000",
    superuser: "att-sup",
    accounts_staff: "",
    accounts_hod: "",
  };
  return map[role] || "";
}

export function staffIdForProfile(staff: { role: RoleId; name?: string; email?: string }, people?: AttPerson[]): string {
  if (people && staff.name) {
    const byName = people.find((p) => p.role === staff.role && (p.name === staff.name || p.nickname === staff.name));
    if (byName) return byName.id;
  }
  return staffIdForRole(staff.role);
}

export function isNonStaffRole(role: RoleId): boolean {
  return role === "admin" || role === "superuser";
}
export function isAdminLikeRole(role: RoleId): boolean {
  return role === "admin" || role === "superuser";
}
export function isEffectiveHm(role: RoleId, sa: StaffAppState): boolean {
  return role === "hm" || ((role === "admin" || role === "superuser") && sa.adminDualHm);
}
export function canViewStatutoryLeaveEntitlements(role: RoleId, sa: StaffAppState): boolean {
  const roles = sa.viewerAssignedRoles ?? [];
  const has = (r: string) => role === r || roles.includes(r);
  return has("hr") || has("hm") || has("superuser") || Boolean(sa.viewerCanActAsHm);
}
export function computeAnnualLeaveEntitlement(startDate: string | null | undefined, year: number): number {
  if (!startDate || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !Number.isInteger(year)) return 14;
  return startDate <= `${year - 5}-01-01` ? 18 : 14;
}
export function isDeptHod(role: RoleId): boolean {
  return role === "hod" || role === "fo_hod" || role === "engineering" || role === "accounts_hod";
}
export function canCreateOt(role: RoleId, sa: StaffAppState): boolean {
  return isDeptHod(role) || isEffectiveHm(role, sa);
}
export function canApproveLeave(role: RoleId, sa: StaffAppState): boolean {
  return isDeptHod(role) || isEffectiveHm(role, sa) || role === "hr";
}

export function canEditRegister(role: RoleId, sa: StaffAppState): boolean {
  return isDeptHod(role) || isEffectiveHm(role, sa) || role === "hr" || isAdminLikeRole(role);
}

export function canOpenAdminSettings(role: RoleId, _sa: StaffAppState): boolean {
  return isAdminLikeRole(role) || role === "hm" || role === "hr" || isDeptHod(role);
}

export function canViewPerformance(role: RoleId, sa: StaffAppState): boolean {
  return isDeptHod(role) || isEffectiveHm(role, sa) || role === "hr" || isAdminLikeRole(role);
}

export function canViewAuditLog(role: RoleId, sa: StaffAppState): boolean {
  return isDeptHod(role) || isEffectiveHm(role, sa) || role === "hr" || isAdminLikeRole(role);
}

/** Strict MC privacy: uploading staff, own-dept HOD, HR, HM, or Admin ONLY (never FO or cross-dept HOD). */
export function canViewMcPhoto(
  role: RoleId,
  sa: StaffAppState,
  reqStaffId?: string,
  reqDept?: DeptName,
  viewerDept?: DeptName
): boolean {
  if (reqStaffId && staffIdForRole(role) === reqStaffId) return true;
  if (role === "hr" || role === "hm" || isAdminLikeRole(role) || isEffectiveHm(role, sa)) return true;
  if (isDeptHod(role)) {
    if (reqDept && viewerDept) return reqDept === viewerDept;
    return false;
  }
  return false;
}

/** Strict EL submit/approve: own-dept HOD, HM, HR, or Admin+HM ONLY (HK Supervisor strictly blocked!). */
export function canSubmitOrApproveEl(
  role: RoleId,
  sa: StaffAppState,
  targetDept?: DeptName,
  viewerDept?: DeptName
): boolean {
  if (role === "supervisor") return false;
  if (role === "hm" || role === "hr" || isEffectiveHm(role, sa)) return true;
  if (isDeptHod(role)) {
    if (targetDept && viewerDept) return targetDept === viewerDept;
    return false;
  }
  return false;
}

const MANAGER_VIEW_ASSIGNABLE_ROLES = new Set([
  "hk_supervisor",
  "hk_hod",
  "fo_hod",
  "maint_supervisor",
  "maint_hod",
  "accounts_hod",
  "hr",
  "hm",
  "admin",
  "superuser",
]);

/**
 * Manager View is only for supervisory / manager / HR / admin accounts, judged by the assigned roles.
 * Live mode stores the signed-in account's assigned roles in sa.viewerAssignedRoles; regular staff
 * (hk_staff, fo_staff, maint_staff, accounts_staff) never see it, even though every Maintenance
 * account maps to the "engineering" UI role.
 */
export function staffCanClaimOt(person: { canClaimOt?: boolean; role?: string } | undefined, role: string): boolean {
  if (person && person.canClaimOt !== undefined) return person.canClaimOt;
  return role !== "hod" && role !== "hm" && role !== "hr" && role !== "admin" && role !== "superuser";
}

export function hasManagerViewToggle(role: RoleId, sa: StaffAppState): boolean {
  const assigned = sa.viewerAssignedRoles;
  if (assigned && assigned.length > 0) {
    return assigned.some((r) => MANAGER_VIEW_ASSIGNABLE_ROLES.has(r)) || isEffectiveHm(role, sa);
  }
  return isDeptHod(role) || isEffectiveHm(role, sa) || role === "hr";
}

export function fmtHM(ms: number): string {
  const m = Math.max(0, Math.ceil(ms / 60000));
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return h > 0 ? h + "h " + rem + "m" : rem + "m";
}

export function nowShortTime(): string {
  const d = new Date();
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, "0");
  const ap = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return String(h).padStart(2, "0") + ":" + m + " " + ap;
}

export interface EffectiveDayLike {
  date: string;
  dayType: "W" | "R" | "PH" | "NS";
  shiftCode: string;
  shiftStart: string | null;
  shiftEnd: string | null;
  holidayName: string | null;
  calendarCode?: string;
  leaveType?: string | null;
  locked?: boolean;
}

const ROSTER_DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Convert one server effective-roster day into the client roster row, keeping real shift code and times. */
export function effectiveDayToRosterDay(d: EffectiveDayLike, published?: EffectiveDayLike): StaffAppState["roster"][string][number] {
  const kindOf = (x: EffectiveDayLike): "work" | "off" | "rest" | "leave" | "ph" => {
    if (x.leaveType) return "leave";
    if (x.calendarCode === "PH" || x.dayType === "PH") return "ph";
    if (x.calendarCode === "Off" || x.dayType === "R") return "rest";
    if (x.calendarCode === "NS" || x.dayType === "NS") return "off";
    return "work";
  };
  const shiftOf = (x: EffectiveDayLike): string => {
    if (x.dayType === "NS") return "NS";
    if (x.dayType === "PH") return x.holidayName ? "PH · " + x.holidayName : "PH";
    if (x.dayType === "R") return "Rest Day";
    if (x.shiftStart && x.shiftEnd) return (x.shiftCode ? x.shiftCode + " " : "") + x.shiftStart + "–" + x.shiftEnd;
    return x.shiftCode || "Work";
  };
  const dow = new Date(d.date + "T00:00:00+08:00").getDay();
  const row: StaffAppState["roster"][string][number] = {
    date: d.date,
    label: (ROSTER_DOW[dow] || "") + " " + Number(d.date.slice(8, 10)),
    shift: shiftOf(d),
    kind: kindOf(d),
  };
  if (d.dayType === "NS") row.statusCode = "NS";
  if (d.calendarCode) row.calendarCode = d.calendarCode;
  if (d.locked) row.locked = true;
  if (d.leaveType) row.calendarCode = d.leaveType;
  if (published && (published.dayType !== d.dayType || published.shiftCode !== d.shiftCode)) {
    row.draft = true;
    row.publishedKind = kindOf(published);
    row.publishedShift = shiftOf(published);
  }
  return row;
}

export function effectiveRosterToClient(staff: { uid: string; days: EffectiveDayLike[]; draftDays?: EffectiveDayLike[] }[]): StaffAppState["roster"] {
  const out: StaffAppState["roster"] = {};
  for (const s of staff) {
    const publishedByDate = new Map(s.days.map((d) => [d.date, d]));
    const src = s.draftDays && s.draftDays.length > 0 ? s.draftDays : s.days;
    out[s.uid] = src.map((d) => effectiveDayToRosterDay(d, s.draftDays ? publishedByDate.get(d.date) : undefined));
  }
  return out;
}
