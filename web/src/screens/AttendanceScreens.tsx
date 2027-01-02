import React, { useEffect, useState } from "react";
import { apiClock, apiAdjustAttendance,
  apiChangePassword,
  apiClockOt,
  apiCorrectAttendance,
  apiDeleteOt,
  apiEditOt,
  apiGetRegisterReport,
  apiListOt,
  apiMonthLock,
  apiMonthUnlock, apiListMonthLocks, apiBulkAssignRoster, apiCopyLastWeekRoster, apiCreateOt, apiDecideOt, apiGetEffectiveRoster, apiPublishRoster, apiSaveRosterDraft, apiSubmitEmergencyOtEnd, apiVoidOt, getApiBase, isLiveServerMode, leaveTypeToServer } from "../apiClient";
import { payrollMonthForDate } from "../payrollCutoff";

import { DeptName, StaffProfile, displayName, shownStaffName } from "../types";
import {
  AttPerson,
  OtReq,
  OtType,
  OtDayCode,
  OT_TYPES,
  OT_DAY_RATES,
  OT_GROUPS,
  OT_ELIGIBILITY_LABELS,
  StaffAppState,
  staffIdForRole,
  canCreateOt,
  canEditRegister,
  isEffectiveHm,
  isNonStaffRole,
  isAdminLikeRole,
  isDeptHod,
  hasManagerViewToggle,
  staffCanClaimOt,
  fmtHM,
  nowShortTime,
  isDateInLockedPeriod,
  parseKlMs,
  klDateOffset,
  klMonthDates,
  effectiveRosterToClient,
  countedOtMinutes,
  earlyOutMinutesFor,
  lateMinutesFor,
  normalizePunch24h,
  csvCell,
  isStaffPublicHoliday,
} from "../staffData";
import { CLOCK_LEAD_MS, addIsoDays, fmtClock, fmtKlHhmm, fmtKlMs, otShiftConflict, otWindow, regularShiftOn, shiftClockInGate } from "../clockSchedule";
import { hkEndShiftVisible, isHkAttendantRole } from "../hkShiftWindow";
import { MyPerformanceCard } from "./ReportsAndAuditScreens";
import { ManageShiftsPanel, canOpenManageShifts } from "../components/ManageShiftsPanel";
import { StaffShiftManager, canOpenStaffShiftManager } from "../components/StaffShiftManager";
import { tr, tx } from "../i18nV33";
import { SHOW_PUBLIC_HOLIDAYS_UI, calendarCodeDisplay, publicHolidayDayLabel, publicHolidayGroupLabel } from "../uiFlags";

interface P {
  sa: StaffAppState;
  setSa: React.Dispatch<React.SetStateAction<StaffAppState>>;
  staff: StaffProfile;
  onToast: (m: string) => void;
  online?: boolean;
  go?: (s: string) => void;
}

export function shiftDuration(clockIn?: string, clockOut?: string, breakMin = 0): string {
  if (!clockIn) return "0h 00m";
  const parse12 = (txt: string): Date | null => {
    const m12 = txt.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
    if (m12) {
      let h = Number(m12[1]) % 12;
      if (m12[3].toUpperCase() === "PM") h += 12;
      const d = new Date();
      d.setHours(h, Number(m12[2]), 0, 0);
      return d;
    }
    const m24 = txt.match(/^\s*(\d{1,2}):(\d{2})\s*$/);
    if (m24) {
      const h = Number(m24[1]);
      const mi = Number(m24[2]);
      if (h < 0 || h > 23 || mi < 0 || mi > 59) return null;
      const d = new Date();
      d.setHours(h, mi, 0, 0);
      return d;
    }
    return null;
  };
  const start = parse12(clockIn);
  if (!start) return "—";
  let endMs = Date.now();
  if (clockOut) {
    const endD = parse12(clockOut);
    if (endD) endMs = endD.getTime();
  }
  if (start.getTime() > endMs) {
    start.setDate(start.getDate() - 1);
  }
  let mins = Math.max(0, Math.round((endMs - start.getTime()) / 60000));
  mins = Math.max(0, mins - (mins > 300 ? breakMin : 0));
  const hh = Math.floor(mins / 60);
  const mm = mins % 60;
  return hh + "h " + String(mm).padStart(2, "0") + "m" + (clockOut ? " (done)" : "");
}

export function useTick(ms = 30000) {
  const [, setN] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setN((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}

export function settleOts(ots: OtReq[], now = Date.now()): OtReq[] {
  return ots.map((o) =>
    o.status === "pending_manager" && o.hmAutoApproveAtMs && now >= o.hmAutoApproveAtMs
      ? { ...o, status: "approved", hmAutoApproved: true, hmAck: "pending" }
      : o
);
}

export function otStatusLabel(o: OtReq, now = Date.now()): { text: string; cls: string } {
  if (o.status === "cancelled") return { text: "Cancelled", cls: "p-grey" };
  if (o.status === "rejected") return { text: o.rejectedBy ? "Rejected by " + o.rejectedBy : "Rejected", cls: "p-red" };
  if (o.status === "pending_hod") return { text: "Pending HOD", cls: "p-amber" };
  if (o.status === "pending_manager") {
    if (o.hmAutoApproveAtMs) {
      const left = fmtHM(o.hmAutoApproveAtMs - now);
      return { text: "Pending HM · auto-approves in " + left, cls: "p-amber" };
    }
    return { text: "Pending HM", cls: "p-purple" };
  }
  if (o.hmAutoApproved && o.hmAck === "pending") return { text: "Auto-approved — awaiting HM review", cls: "p-amber" };
  if (o.hmAck === "acknowledged") return { text: "Approved · HM acknowledged", cls: "p-green" };
  return { text: "Approved", cls: "p-green" };
}

export function otStarted(o: OtReq, now = Date.now()) {
  return now >= o.startMs || !!o.otClockIn;
}

export type ShiftPunchDir = "in" | "out";

export type ShiftPunchResult = {
  ok: boolean;
  error?: string;
  skipped?: boolean;
  clockTime?: string;
};

let punchInFlight = false;

function testRigHotelGeo(): { lat: number; lng: number; accuracyM: number } | null {
  if (typeof window === "undefined") return null;
  const injected = (window as unknown as { __MYOA_SLOT_HOTEL_GEO__?: { lat?: number; lng?: number; accuracyM?: number } }).__MYOA_SLOT_HOTEL_GEO__;
  if (!injected || typeof injected.lat !== "number" || typeof injected.lng !== "number") {
    if (getApiBase().startsWith("/slot/")) {
      console.info("Test-rig Hotel GPS skipped: slot page is missing injected hotel coordinates");
    }
    return null;
  }
  return { lat: injected.lat, lng: injected.lng, accuracyM: typeof injected.accuracyM === "number" ? injected.accuracyM : 10 };
}

export function readHotelGeo(): Promise<{ lat?: number; lng?: number; accuracyM?: number }> {
  return new Promise((resolve) => {
    const slotGeo = testRigHotelGeo();
    if (slotGeo) {
      console.info("Hotel GPS used test-rig slot hotel coordinates");
      resolve(slotGeo);
      return;
    }
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      console.info("Hotel GPS skipped: geolocation is unavailable");
      resolve({});
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracyM: pos.coords.accuracy }),
      (err) => {
        console.info("Hotel GPS read failed: " + (err && err.message ? err.message : "permission or timeout"));
        resolve({});
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 }
    );
  });
}

function hotelDistanceM(sa: StaffAppState, geo: { lat?: number; lng?: number }): number | null {
  if (typeof geo.lat !== "number" || typeof geo.lng !== "number") return null;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(sa.adminCfg.hotelLat - geo.lat);
  const dLng = toRad(sa.adminCfg.hotelLng - geo.lng);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(geo.lat)) * Math.cos(toRad(sa.adminCfg.hotelLat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * 6371000 * Math.asin(Math.sqrt(a)));
}

export async function executeShiftPunch(opts: {
  dir: ShiftPunchDir;
  sa: StaffAppState;
  setSa: React.Dispatch<React.SetStateAction<StaffAppState>>;
  staff: StaffProfile;
  onToast: (m: string) => void;
  online: boolean;
  earlyOutReason?: string;
  gpsDistanceM?: number | null;
}): Promise<ShiftPunchResult> {
  const { dir, sa, setSa, staff, onToast, online, earlyOutReason } = opts;
  if (punchInFlight) {
    console.info("Shift punch skipped: another clock-in/out is already in progress");
    return { ok: false, skipped: true, error: "Clock-in already in progress" };
  }
  if (isNonStaffRole(staff.role)) {
    const error = "Blocked: Admin and Superuser accounts cannot clock in.";
    onToast(error);
    return { ok: false, error };
  }
  if (!online) {
    const error = tx("Clock-in failed — no internet connection. What to do: Connect to Staff Wi-Fi or mobile data and try again.");
    onToast(error);
    return { ok: false, error };
  }
  const todayKl = isLiveServerMode() ? klDateOffset(0) : "2026-12-20";
  if (isDateInLockedPeriod(todayKl, todayKl, sa.monthLock)) {
    const error = "Month Lock active (" + sa.monthLock.period + "): shift clock-in/out is locked for " + todayKl + ".";
    onToast(error);
    return { ok: false, error };
  }
  const id = staff.id || staffIdForRole(staff.role);
  const me = sa.people.find((p) => p.id === id) || sa.people.find((p) => p.id === staffIdForRole(staff.role));
  if (!me) {
    console.info("Shift punch skipped: staff attendance record not found for " + id);
    return { ok: false, error: "Staff attendance record not found" };
  }
  const isResigned = Boolean(me.resignDate && todayKl > me.resignDate);
  const fullDayLeaveToday = sa.leaves.find(
    (l) => l.staffId === id && l.status === "Approved" && l.halfDay === "Full Day" && l.from <= todayKl && l.to >= todayKl
  );
  if (dir === "in" && isResigned) {
    const error = "Blocked: Staff resigned on " + me.resignDate + " — clock-in disabled.";
    onToast(error);
    return { ok: false, error };
  }
  if (dir === "in" && me.mustChangePassword) {
    const error = "Blocked: Complete mandatory first-login password change before clocking in.";
    onToast(error);
    return { ok: false, error };
  }
  if (dir === "in" && fullDayLeaveToday) {
    const error = "Blocked: Approved full-day " + fullDayLeaveToday.type + " exists for " + todayKl + ". Cancel Leave before clocking in.";
    onToast(error);
    return { ok: false, error };
  }
  if (dir === "in") {
    const gate = shiftClockInGate(sa, me, todayKl, Date.now());
    if (gate.otActive) {
      const error = "Clock out of your open OT/EOT before clocking in for a regular shift.";
      console.info("Shift clock-in skipped: OT/EOT session is still open");
      onToast(error);
      return { ok: false, error };
    }
    if (!gate.windowOpen) {
      const error = "Clock-in opens at " + (gate.opensAtHhmm || "") + " (2 hours before shift start)";
      console.info("Shift clock-in skipped: 2-hour pre-shift window has not opened");
      onToast(error);
      return { ok: false, error };
    }
  }
  punchInFlight = true;
  let serverClockTime: string | null = null;
  let serverLedgerId: string | null = null;
  let serverWorkDate: string | null = null;
  let serverLateMin: number | null = null;
  let serverWorkedMin: number | null = null;
  let serverGpsFlagged = false;
  let serverFlags: string[] = [];
  let gpsDistanceM = opts.gpsDistanceM ?? null;
  try {
    if (isLiveServerMode()) {
      const geo = await readHotelGeo();
      if (gpsDistanceM == null) gpsDistanceM = hotelDistanceM(sa, geo);
      try {
        const clockRes = await apiClock(dir, geo, earlyOutReason);
        if (!clockRes || !clockRes.ledger) {
          const error = "Clock failed";
          console.info("Shift punch failed: clock API returned no ledger");
          onToast("Clock blocked: " + error);
          return { ok: false, error };
        }
        serverLedgerId = clockRes.ledger.id;
        serverWorkDate = clockRes.ledger.work_date;
        serverFlags = clockRes.flags || [];
        serverClockTime = dir === "in" ? clockRes.ledger.clock_in_time : clockRes.ledger.clock_out_time;
        serverLateMin = clockRes.ledger.late_minutes ?? 0;
        serverWorkedMin = Math.round((clockRes.ledger.normal_shift_hours ?? 0) * 60);
        serverGpsFlagged = Boolean(clockRes.gpsFlagged || clockRes.ledger.gps_flagged);
      } catch (err) {
        const error = err instanceof Error ? err.message : "Clock failed";
        onToast("Clock blocked: " + error);
        return { ok: false, error };
      }
    }
    const t = serverClockTime || nowShortTime();
    const t24 = serverClockTime || normalizePunch24h(t) || "08:00";
    const klPrev = klDateOffset(-1);
    const lateM = serverLateMin !== null ? serverLateMin : (dir === "in" ? lateMinutesFor(t, me.shift, sa.v33Policy.lateGraceMinutes) : (me.lateMin || 0));
    const todayPhInfo = isStaffPublicHoliday(me, todayKl, sa);
    const todayPh = todayPhInfo.isPh ? { date: todayKl, name: todayPhInfo.name || "Public Holiday", phInLieuEligible: true } : undefined;
    const gpsLabel = isLiveServerMode() ? (gpsDistanceM == null ? "GPS pending" : gpsDistanceM + "m") : "12m";
    setSa((p) => {
      const prevLedger = p.dailyLedger || [];
      const effectiveWorkDate = serverWorkDate || todayKl;
      const existingIdx = prevLedger.findIndex((r) => r.staffId === id && r.date === effectiveWorkDate);
      const nextRec = {
        id: serverLedgerId || ("dl-" + id + "-" + effectiveWorkDate),
        staffId: id,
        date: effectiveWorkDate,
        clockIn: dir === "in" ? t24 : (existingIdx >= 0 ? prevLedger[existingIdx].clockIn : normalizePunch24h(me.clockIn) || t24),
        clockOut: dir === "out" ? t24 : undefined,
        status: (lateM > 0 ? "Late" : "Present") as "Late" | "Present",
        lateMin: lateM,
        workedMin: serverWorkedMin !== null ? serverWorkedMin : (dir === "out" ? 480 : (existingIdx >= 0 ? prevLedger[existingIdx].workedMin : 0)),
        autoBreakMin: me.autoBreakMin ?? 60,
        gpsDistanceM: isLiveServerMode() ? (gpsDistanceM ?? undefined) : 12,
        gpsAccuracyM: 14,
        serverTimestampIso: new Date().toISOString(),
      };
      const nextLedger = existingIdx >= 0
        ? prevLedger.map((r, i) => (i === existingIdx ? nextRec : r))
        : [...prevLedger, nextRec];
      return {
        ...p,
        dailyLedger: nextLedger,
        people: p.people.map((x) =>
          x.id !== id
            ? x
            : dir === "in"
            ? {
                ...x,
                clockIn: t,
                clockWorkDate: serverWorkDate || (x.shiftType === "night" ? undefined : todayKl),
                earlyOutReason: undefined,
                clockOut: undefined,
                status: lateM > 0 ? "Late" : "Present",
                lateMin: lateM,
                overnightPunchDate: x.shiftType === "night" && !serverWorkDate ? klPrev : undefined,
              }
            : (serverWorkDate && serverWorkDate < todayKl
              ? { ...x, clockIn: undefined, clockOut: undefined, clockWorkDate: undefined, overnightPunchDate: undefined, earlyOutReason: undefined, status: "Not in yet" as const }
              : { ...x, clockOut: t, earlyOutReason })
        ),
        entitlements: p.entitlements,
        auditLogs: [
          {
            id: "au-" + Date.now(),
            module: "Attendance",
            action: dir === "in" ? "Shift Clock-In" : "Shift Clock-Out",
            detail:
              displayName(staff) +
              " " +
              (dir === "in" ? "clocked in" : "clocked out") +
              " at " +
              t +
              (me.anywhere ? " (Admin Anywhere Exemption)" : " (Hotel GPS " + gpsLabel + (gpsDistanceM != null ? " · GPS verified" : " · GPS pending") + ")") +
              (dir === "in" && todayPh && SHOW_PUBLIC_HOLIDAYS_UI ? " · PH " + todayPh.name + " accrued +1 Replacement Leave" : "") +
              (earlyOutReason ? " · Early clock-out for HOD review: " + earlyOutReason : ""),
            by: displayName(staff),
            dept: staff.dept,
            at: t,
          },
          ...p.auditLogs,
        ],
      };
    });
    if (serverFlags.includes("not_on_hotel_wifi") && serverGpsFlagged) onToast("Clocked " + dir + " outside Hotel Wi-Fi — flagged for HOD review");
    else if (earlyOutReason) onToast(displayName(staff) + " clocked out early at " + t + " · sent to HOD for review");
    else if (serverGpsFlagged && serverFlags.includes("gps_review_required")) onToast("Clocked " + dir + " (GPS flagged for HOD review)");
    else onToast(displayName(staff) + " clocked " + dir + " at " + t + " · server time stamped");
    return { ok: true, clockTime: t };
  } finally {
    punchInFlight = false;
  }
}

export async function executeShiftClockIn(opts: {
  sa: StaffAppState;
  setSa: React.Dispatch<React.SetStateAction<StaffAppState>>;
  staff: StaffProfile;
  onToast: (m: string) => void;
  online: boolean;
}): Promise<ShiftPunchResult> {
  return executeShiftPunch({ ...opts, dir: "in" });
}

function readGeo(): Promise<{ lat?: number; lng?: number; accuracyM?: number }> {
  return readHotelGeo();
}

export function ClockCard({ sa, setSa, staff, onToast, online = true, onEndShift }: P & { onEndShift?: () => void }) {
  useTick(30000);
  React.useEffect(() => {
    const ts = Date.now();
    const hasExpired = sa.ots.some((o) => o.status === "pending_manager" && o.hmAutoApproveAtMs && ts >= o.hmAutoApproveAtMs);
    if (hasExpired) {
      setSa((p) => ({
        ...p,
        ots: p.ots.map((o) =>
          o.status === "pending_manager" && o.hmAutoApproveAtMs && ts >= o.hmAutoApproveAtMs
            ? { ...o, status: "approved", hmAutoApproved: true, hmAck: "pending" }
            : o
        ),
      }));
    }
  }, [sa.ots]);
  const id = staff.id || staffIdForRole(staff.role);
  const me = sa.people.find((p) => p.id === id) || sa.people.find((p) => p.id === staffIdForRole(staff.role));
  const [preview, setPreview] = useState<null | "in" | "out" | "ot_in" | "ot_out">(null);
  const [earlyOpen, setEarlyOpen] = useState(false);
  const [earlyReason, setEarlyReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [gpsDistanceM, setGpsDistanceM] = useState<number | null>(null);
  const measureGps = () => {
    setGpsDistanceM(null);
    if (!isLiveServerMode()) return;
    const slotGeo = testRigHotelGeo();
    if (slotGeo) {
      const toRad = (d: number) => (d * Math.PI) / 180;
      const dLat = toRad(sa.adminCfg.hotelLat - slotGeo.lat);
      const dLng = toRad(sa.adminCfg.hotelLng - slotGeo.lng);
      const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(slotGeo.lat)) * Math.cos(toRad(sa.adminCfg.hotelLat)) * Math.sin(dLng / 2) ** 2;
      setGpsDistanceM(Math.round(2 * 6371000 * Math.asin(Math.sqrt(a))));
      return;
    }
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      console.info("Hotel GPS measure skipped: geolocation is unavailable");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const toRad = (d: number) => (d * Math.PI) / 180;
        const dLat = toRad(sa.adminCfg.hotelLat - pos.coords.latitude);
        const dLng = toRad(sa.adminCfg.hotelLng - pos.coords.longitude);
        const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(pos.coords.latitude)) * Math.cos(toRad(sa.adminCfg.hotelLat)) * Math.sin(dLng / 2) ** 2;
        setGpsDistanceM(Math.round(2 * 6371000 * Math.asin(Math.sqrt(a))));
      },
      () => setGpsDistanceM(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 }
    );
  };
  const [clockErr, setClockErr] = useState<string>("");
  const [newPwd, setNewPwd] = useState("");
  const [eotEndTime, setEotEndTime] = useState("01:00");
  const [eotEndReason, setEotEndReason] = useState("");
  const [eotEndBusy, setEotEndBusy] = useState(false);

  if (isNonStaffRole(staff.role)) {
    return (
      <div className="box soft" data-testid="non-staff-clock-disabled" style={{ marginBottom: 12 }}>
        <div className="row">
          <div>
            <strong>{displayName(staff)} · {tx(staff.title)}</strong>
            <div className="small">{tx("Department:")} {tx(staff.dept)} {tx("· Non-staff account")}</div>
          </div>
          <span className="pill p-grey">{tx("Clock-In Disabled")}</span>
        </div>
        <div className="small" style={{ marginTop: 6 }}>
          {tx("Admin and Superuser accounts cannot clock in and are excluded from staff attendance lists and operational-hours reports.")}
        </div>
      </div>
    );
  }
  if (!me) return null;
  const todayKl = isLiveServerMode() ? klDateOffset(0) : "2026-12-20";
  const isIn = !!me.clockIn && !me.clockOut;
  const isResigned = Boolean(me.resignDate && todayKl > me.resignDate);
  const fullDayLeaveToday = sa.leaves.find(
    (l) => l.staffId === id && l.status === "Approved" && l.halfDay === "Full Day" && l.from <= todayKl && l.to >= todayKl
);

  const now = Date.now();
  const live = isLiveServerMode();
  const shiftDate = me.clockWorkDate || (isIn && me.shiftType === "night" && me.overnightPunchDate) || todayKl;
  const regular = regularShiftOn(sa, me, shiftDate) || (() => {
    // Someone who clocked in on a non-working day still uses their default shift end.
    const m = (me.defaultShift || me.shift || "").match(/(\d{2}:\d{2})\s*[–-]\s*(\d{2}:\d{2})/);
    if (!m || m[1] === m[2]) return null;
    const startMs = parseKlMs(shiftDate, m[1]);
    return { start: m[1], end: m[2], startMs, endMs: parseKlMs(m[2] < m[1] ? addIsoDays(shiftDate, 1) : shiftDate, m[2]) };
  })();
  const clockOutOpensMs = regular ? regular.endMs - CLOCK_LEAD_MS : null;
  const hkAttendant = isHkAttendantRole(staff.role);
  const showHkEndShift = Boolean(hkAttendant && isIn && regular && hkEndShiftVisible(now, regular.endMs) && onEndShift);
  const lang = sa.lang || "en";

  const myOts = settleOts(sa.ots).filter((o) => o.staffId === id && !o.registerVoid && o.status !== "rejected" && o.status !== "cancelled" && !o.otClockOut);
  const openOt = myOts.find((o) => o.otClockIn);
  const overnightEot = sa.ots.find((o) => o.staffId === id && o.otType === "emergency" && o.otClockIn && !o.otClockOut && (o.needsPostMidnightEndTime || o.date < todayKl));
  const candidates = myOts
    .filter((o) => !o.otClockIn && (o.status === "approved" || o.otType === "emergency"))
    .filter((o) => o.date === addIsoDays(todayKl, -1) || o.date === todayKl || o.date === addIsoDays(todayKl, 1))
    .map((o) => ({ o, ...otWindow(o) }))
    .filter((w) => Number.isFinite(w.startMs) && (now < w.endMs || (w.o.otType === "emergency" && w.o.date === todayKl)))
    .filter((w) => !otShiftConflict(sa, me, w.o.date, w.o.start, w.o.end))
    .sort((a, b) => a.startMs - b.startMs);
  const priorShiftEnd = (startMs: number, date: string) =>
    [addIsoDays(date, -1), date].reduce((acc, d) => {
      const s = regularShiftOn(sa, me, d);
      return s && s.startMs < startMs ? Math.max(acc, s.endMs) : acc;
    }, 0);
  const opensOf = (w: { startMs: number; o: OtReq }) => Math.max(w.startMs - CLOCK_LEAD_MS, priorShiftEnd(w.startMs, w.o.date));
  const readyOt = !isIn ? candidates.find((w) => now >= opensOf(w)) : undefined;
  const upcomingOt = !isIn && !readyOt ? candidates.find((w) => now < opensOf(w) && w.o.date <= todayKl) : undefined;
  const activeOt = openOt || readyOt?.o;
  const otKind = activeOt?.otType === "emergency" ? "EOT" : "OT";

  const commitShift = async (dir: "in" | "out", earlyOutReason?: string) => {
    setClockErr("");
    if (busy) {
      console.info("Shift clock skipped: punch already in progress");
      return;
    }
    setBusy(true);
    const result = await executeShiftPunch({
      dir,
      sa,
      setSa,
      staff,
      onToast,
      online,
      earlyOutReason,
      gpsDistanceM,
    });
    setBusy(false);
    if (!result.ok) {
      if (result.error && !result.skipped) setClockErr(result.error);
      setPreview(null);
      return;
    }
    setPreview(null);
    setEarlyOpen(false);
    setEarlyReason("");
  };

  const commitOtClock = async (dir: "in" | "out") => {
    if (!activeOt || busy) return;
    setClockErr("");
    if (isDateInLockedPeriod(activeOt.date, activeOt.date, sa.monthLock)) {
      onToast("Month Lock active (" + sa.monthLock.period + "): OT clock-in/out is locked for " + activeOt.date + ".");
      return;
    }
    if (!online) {
      const error = tx("Clock-in failed — no internet connection. What to do: Connect to Staff Wi-Fi or mobile data and try again.");
      console.info("OT clock skipped: device is offline");
      setClockErr(error);
      onToast(error);
      return;
    }
    let t = nowShortTime();
    let flagged = false;
    if (isLiveServerMode()) {
      setBusy(true);
      const geo = await readGeo();
      try {
        const res = await apiClockOt(activeOt.id, dir === "in" ? "ot_in" : "ot_out", geo);
        const srvOt = res?.ot as Record<string, unknown> | undefined;
        if (dir === "in" && srvOt?.ot_clock_in_time) t = String(srvOt.ot_clock_in_time);
        if (dir === "out" && srvOt?.ot_clock_out_time) t = String(srvOt.ot_clock_out_time);
        flagged = String(srvOt?.ot_flags_json || "").includes("gps_review_required");
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Server rejected OT clock-" + dir + ". Please retry.";
        setClockErr(msg);
        setPreview(null);
        setBusy(false);
        onToast(msg);
        return;
      }
      setBusy(false);
    }
    setSa((p) => ({
      ...p,
      ots: p.ots.map((o) => (o.id === activeOt.id ? { ...o, ...(dir === "in" ? { otClockIn: t, unapprovedOtFlag: o.status !== "approved" || o.unapprovedOtFlag } : { otClockOut: t }) } : o)),
      auditLogs: [
        { id: "au-" + Date.now(), module: "OT", action: dir === "in" ? "OT Clock-In" : "OT Clock-Out", detail: displayName(staff) + " OT " + activeOt.start + "–" + activeOt.end + " at " + t, by: displayName(staff), dept: staff.dept, at: t },
        ...p.auditLogs,
      ],
    }));
    setPreview(null);
    onToast(otKind + " clocked " + dir + " at " + t + (flagged ? " · location flagged for HOD review" : " by " + staff.shortLabel));
  };

  const errorStrip = clockErr && (
    <div className="alert-strip red" data-testid="clock-error" style={{ marginTop: 8 }}>{tx(clockErr)}</div>
  );

  if (isIn && !openOt && clockOutOpensMs !== null && now < clockOutOpensMs) {
    return (
      <div className="clock-quiet" data-testid="clock-quiet">
        <div className="row" style={{ gap: 8 }}>
          <span className="small">{tr(lang, "Clocked in")} {fmtClock(me.clockIn)} · {tr(lang, "Clock-out opens at")} {fmtKlMs(clockOutOpensMs)}</span>
          <button type="button" className="link-btn" data-testid="early-clock-out" onClick={() => { setClockErr(""); setEarlyOpen((v) => !v); }}>{tr(lang, "Early clock-out")}</button>
        </div>
        {showHkEndShift && (
          <button type="button" className="btn blue sm" data-testid="hk-end-shift-btn" style={{ marginTop: 8 }} onClick={() => onEndShift && onEndShift()}>{tr(lang, "End Shift")}</button>
        )}
        {earlyOpen && (
          <div className="box soft" style={{ marginTop: 8, marginBottom: 0 }} data-testid="early-clock-out-form">
            <label className="small" style={{ fontWeight: 700 }} htmlFor="early-out-reason">{tx("Reason for early clock-out (sent to your HOD for review)")}</label>
            <input id="early-out-reason" className="inp" maxLength={300} placeholder={tx("Reason...")} value={earlyReason} onChange={(e) => setEarlyReason(e.target.value)} />
            <div className="row-start" style={{ marginTop: 8, gap: 6 }}>
              <button type="button" className="btn red sm" disabled={!online || busy || !earlyReason.trim()} onClick={() => commitShift("out", earlyReason.trim())}>{tx("Confirm early clock-out")}</button>
              <button type="button" className="btn grey sm" onClick={() => setEarlyOpen(false)}>{tx("Cancel")}</button>
            </div>
          </div>
        )}
        {errorStrip}
      </div>
    );
  }

  const shiftFinished = Boolean(me.clockIn && me.clockOut && (!me.clockWorkDate || me.clockWorkDate === todayKl));
  const mode = openOt ? "ot_out" : isIn ? "out" : activeOt ? "ot_in" : "in";
  const title = activeOt
    ? (openOt ? otKind + " clocked in at " + fmtClock(openOt.otClockIn) : "Clock In for " + otKind)
    : isIn ? tr(lang, "Clocked in") + " " + me.clockIn : (me.clockOut && (!me.clockWorkDate || me.clockWorkDate === todayKl) ? tx("Clocked out at") + " " + me.clockOut : tr(lang, "Not clocked in yet"));
  const pillText = openOt ? "● " + tx("On") + " " + otKind : activeOt ? otKind + " " + tx("Ready") : "● " + tx("Clocked In");
  const clockInGate = shiftClockInGate(sa, me, todayKl, now);
  const showShiftIn = mode === "in" && !clockInGate.otActive && !(shiftFinished && (live || upcomingOt));

  return (
    <div className={"clock-card " + (isIn || openOt ? "in" : "out")} data-testid="clock-card" data-clock-mode={mode}>
      <div className="row" style={{ alignItems: "flex-start" }}>
        <div style={{ minWidth: 0 }}>
          <div className="small" style={{ fontWeight: 800, textTransform: "uppercase", letterSpacing: ".05em", color: "#5b6b88" }}>
            {activeOt ? "" + tx("Attendance v33 ·") + " " + otKind + " " + tx("Clock") + "" : tr(lang, "Attendance v33 · Shift Clock")}
          </div>
          <div style={{ fontSize: 18, fontWeight: 900, marginTop: 2 }}>{title}</div>
          {activeOt ? (
            <div className="small" style={{ marginTop: 2 }}>
              {otKind} {activeOt.date} · {fmtClock(activeOt.start)}–{fmtClock(activeOt.end)} ({activeOt.hours}h{activeOt.end < activeOt.start ? " " + tx("· Overnight") + "" : ""}) ·{" "}
              {openOt ? (otKind === "EOT" ? tx("Clock out when you finish") : "" + tx("Closes automatically at") + " " + fmtClock(activeOt.end)) : tx(otStatusLabel(activeOt, now).text)}
            </div>
          ) : (
            <div className="small" style={{ marginTop: 2 }}>
              {tx("SHIFT")} {me.shift}
            </div>
          )}
          {me.shiftType === "night" && isIn && (
            <div className="small" style={{ marginTop: 4, color: "#0b63d6", fontWeight: 700 }}>
              {tx("🌙 Overnight punch bound to")} {me.overnightPunchDate || (isLiveServerMode() ? klDateOffset(-1) : "2026-12-19")} {tx("across midnight → preparing next day's Floor Linen Stores")}
            </div>
)}
        </div>
        {(isIn || openOt || activeOt) && <span className={"pill " + (isIn || openOt ? "p-green" : "p-blue")}>{pillText}</span>}
      </div>

      {!online && (
        <div className="box red small" style={{ marginTop: 8, marginBottom: 0 }}>
          {tx("Clock-in failed — no internet connection. What to do: Connect to Staff Wi-Fi or mobile data and try again.")}
        </div>
)}
      {isResigned && (
        <div className="box red small" style={{ marginTop: 8, marginBottom: 0 }}>
          <strong>{tx("Resigned Cutoff:")}</strong> {tx("Account resigned on")} {me.resignDate}{tx(". Clock-in is blocked.")}
        </div>
)}
      {me.mustChangePassword && (
        <div className="box amber small" style={{ marginTop: 8, marginBottom: 0 }}>
          <strong>{tx("First-Login Password Change Required:")}</strong>
          <div className="row-start" style={{ marginTop: 6, gap: 6 }}>
            <input className="inp" type="password" placeholder={tx("New password (min 6 chars)...")} value={newPwd} onChange={(e) => setNewPwd(e.target.value)} />
            <button
              className="btn blue sm"
              disabled={newPwd.trim().length < 6}
              onClick={ async () => {
                if (isLiveServerMode()) {
                  const curPw = window.prompt("Enter your current temporary password to confirm:");
                  if (!curPw) return;
                  try {
                    await apiChangePassword(curPw, newPwd.trim());
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : "Failed to update password on server.");
                    return;
                  }
                }
                setSa((p) => ({
                  ...p,
                  people: p.people.map((x) => (x.id === id ? { ...x, mustChangePassword: false } : x)),
                  auditLogs: [{ id: "au-pwd-" + Date.now(), module: "Attendance", action: "Password Updated", detail: displayName(staff) + " completed mandatory first-login password change", by: displayName(staff), dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
                }));
                setNewPwd("");
                onToast("Password updated — clock-in unlocked");
              }}
            >
              {tx("Update Password")}
            </button>
          </div>
        </div>
)}
      {fullDayLeaveToday && !isIn && (
        <div className="box amber small" style={{ marginTop: 8, marginBottom: 0 }}>
          <strong>{tx("Approved Leave Today:")}</strong> {tx("You have Approved full-day")} {tx(fullDayLeaveToday.type)} {tx("on")} {todayKl}{tx(". Clock-in is blocked unless Leave is cancelled.")}
        </div>
)}
      {activeOt?.unapprovedOtFlag && (
        <div className="alert-strip amber" data-testid="unapproved-ot-flag" style={{ marginTop: 8 }}>
          <strong>{tx("Unapproved OT Flag:")}</strong> {tx("Clocked in before manager approval — flagged for HOD/HM review.")}
        </div>
      )}
      {upcomingOt && (
        <div className="box soft small" data-testid="ot-upcoming" style={{ marginTop: 10, marginBottom: 0 }}>
          {tx("Clock In for")} {upcomingOt.o.otType === "emergency" ? tx("EOT") : tx("OT")} ({fmtClock(upcomingOt.o.start)}–{fmtClock(upcomingOt.o.end)}{tx(") opens at")} {fmtKlMs(opensOf(upcomingOt))}.
        </div>
      )}
      {overnightEot && (
        <div className="box amber" data-testid="enter-ot-end" style={{ marginTop: 10 }}>
          <strong>{tx("Enter OT End")}</strong>
          <div className="small" style={{ marginTop: 4 }}>{tx("Emergency OT from")} {overnightEot.date} {tx("is still open after midnight. Enter the actual end time.")}</div>
          <div className="grid-2" style={{ marginTop: 6 }}>
            <input className="inp" type="time" value={eotEndTime} onChange={(e) => setEotEndTime(e.target.value)} />
            <input className="inp" placeholder={tx("Required reason for OT end time...")} value={eotEndReason} onChange={(e) => setEotEndReason(e.target.value)} />
          </div>
          <button
            className="btn blue sm"
            style={{ marginTop: 6 }}
            disabled={eotEndBusy}
            onClick={async () => {
              if (!eotEndReason.trim()) { onToast(tx("A mandatory reason is required for post-midnight emergency OT end time.")); return; }
              setEotEndBusy(true);
              try {
                if (isLiveServerMode()) {
                  const res = await apiSubmitEmergencyOtEnd(overnightEot.id, eotEndTime, eotEndReason.trim());
                  if (!res?.ot) throw new Error("Server did not return the updated OT row.");
                  setSa((p) => ({
                    ...p,
                    ots: p.ots.map((x) => x.id === overnightEot.id ? { ...x, otClockOut: String(res.ot.ot_clock_out_time || eotEndTime), end: String(res.ot.end_time || eotEndTime), needsPostMidnightEndTime: false } : x),
                  }));
                } else {
                  setSa((p) => ({
                    ...p,
                    ots: p.ots.map((x) => x.id === overnightEot.id ? { ...x, otClockOut: eotEndTime, end: eotEndTime, needsPostMidnightEndTime: false } : x),
                  }));
                }
                setEotEndReason("");
                onToast(tx("Saved emergency OT end time."));
              } catch (err) {
                console.error("ot.emergency_end_failed", err instanceof Error ? err.message : String(err));
                onToast(err instanceof Error ? err.message : tx("Could not save emergency OT end time."));
              } finally {
                setEotEndBusy(false);
              }
            }}
          >
            {tx("Save OT End Time")}
          </button>
        </div>
      )}

      {preview ? (
        <div className="clock-preview" style={{ marginTop: 10 }}>
          <div className="row-start">
            <button className="btn green sm" disabled={!online || busy} onClick={() => (preview === "ot_in" ? commitOtClock("in") : preview === "ot_out" ? commitOtClock("out") : commitShift(preview))}>
              {tx("Confirm Clock")} {preview === "ot_in" ? "in" : preview === "ot_out" ? "out" : preview}
            </button>
            <button className="btn grey sm" disabled={busy} onClick={() => setPreview(null)}>{tx("Cancel")}</button>
          </div>
        </div>
      ) : (
        <div className="row-start" style={{ marginTop: 10, flexWrap: "wrap" }}>
          {showShiftIn && clockInGate.windowOpen && <button className="btn green" disabled={!online} onClick={() => { measureGps(); setPreview("in"); }}>{tr(lang, "Clock in")}</button>}
          {showShiftIn && !clockInGate.windowOpen && (
            <>
              <button className="btn green" disabled data-testid="clock-in-disabled">{tr(lang, "Clock in")}</button>
              <span className="small" data-testid="clock-in-opens-at">{tr(lang, "Clock-in opens at")} {clockInGate.opensAtHhmm || fmtKlHhmm(now)}</span>
            </>
          )}
          {mode === "in" && clockInGate.otActive && (
            <div className="box soft small" data-testid="ot-active-clock-in-hidden">{clockInGate.eotActive ? tx("EOT is active") : tx("OT is active")}</div>
          )}
          {mode === "out" && <button className="btn red" disabled={!online} onClick={() => { measureGps(); setPreview("out"); }}>{tr(lang, "Clock out")}</button>}
          {showHkEndShift && <button type="button" className="btn blue" data-testid="hk-end-shift-btn" onClick={() => onEndShift && onEndShift()}>{tr(lang, "End Shift")}</button>}
          {mode === "ot_in" && activeOt && (
            <button className="btn blue" data-testid="ot-clock-in" disabled={!online} onClick={() => { measureGps(); setPreview("ot_in"); }}>
              {activeOt.status === "approved" ? "" + tx("Clock In for") + " " + otKind : tx("Clock In for EOT (Unapproved · Flagged)")}
            </button>
          )}
          {mode === "ot_out" && <button className="btn red" data-testid="ot-clock-out" disabled={!online} onClick={() => { measureGps(); setPreview("ot_out"); }}>{tx("Clock Out of")} {otKind}</button>}
        </div>
      )}

      {errorStrip}
    </div>
  );
}

function parseHmMin(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

function calcSpanHours(start: string, end: string): number {
  if (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end) || start === end) return 0;
  const s = parseHmMin(start);
  let e = parseHmMin(end);
  if (e <= s) e += 1440; // overnight crossing midnight
  return Number(((e - s) / 60).toFixed(2));
}

export function detectDayType(date: string, person: AttPerson | undefined, sa: StaffAppState): OtDayCode {
  if (isStaffPublicHoliday(person, date, sa).isPh) return "P";
  if (person) {
    const r = (sa.roster[person.id] || []).find((d) => d.date === date);
    if (r) {
      // N03: Read published roster only (never unpublished draft) and return "R" (2.0x) for both off & rest days
      const effectiveKind = r.draft ? r.publishedKind : r.kind;
      if (effectiveKind === "off" || effectiveKind === "rest") return "R";
    } else if (person.status === "Off" && date === (isLiveServerMode() ? klDateOffset(0) : "2026-12-20")) {
      return "R";
    }
  }
  return "W";
}

function otTypeShortLabel(t?: OtType): string {
  return OT_TYPES.find((x) => x.id === (t || "after"))?.short || "Standard";
}

function otTypeUiLabel(t?: OtType): string {
  const id = t || "after";
  if (id === "advance") return tx("Planned");
  if (id === "emergency") return tx("Emergency");
  return tx("Standard");
}

export function OtPanel({ sa, setSa, staff, onToast, viewMode = "manager" }: P & { viewMode?: "personal" | "manager" }) {
  useTick(30000);
  const todayKl = isLiveServerMode() ? klDateOffset(0) : "2026-12-20";
  const isPersonal = viewMode === "personal";
  const canCreate = !isPersonal && canCreateOt(staff.role, sa);
  const isHm = isEffectiveHm(staff.role, sa);
  const isHod = isDeptHod(staff.role);
  const isSup = staff.role === "supervisor";
  const canSeeTeamTab = !isPersonal && (canCreate || staff.role === "hr");
  const meId = isLiveServerMode() && staff.id ? staff.id : staffIdForRole(staff.role);
  const mePerson = sa.people.find((p) => p.id === meId);
  const canClaimPersonalOt = staff.role !== "hm" && staffCanClaimOt(mePerson, staff.role);

  const [otTab, setOtTab] = useState<"apply" | "my" | "team" | "register">(() => (canSeeTeamTab ? "team" : "apply"));
  const [editOwnId, setEditOwnId] = useState<string | null>(null);
  const [editOwnStart, setEditOwnStart] = useState("18:00");
  const [editOwnEnd, setEditOwnEnd] = useState("20:00");
  const [editOwnReason, setEditOwnReason] = useState("");
  const [bulkSel, setBulkSel] = useState<Record<string, boolean>>({});
  const [adjustId, setAdjustId] = useState<string | null>(null);
  const [adjustHrs, setAdjustHrs] = useState<number>(2);
  const [adjustReason, setAdjustReason] = useState("");
  const [waPreview, setWaPreview] = useState<string>("");
  const [regEditId, setRegEditId] = useState<string | null>(null);
  const [regIn, setRegIn] = useState("18:00");
  const [regOut, setRegOut] = useState("20:00");
  const [regReason, setRegReason] = useState("");
  const [voidId, setVoidId] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [otPersonFilter, setOtPersonFilter] = useState("All");
  const [otFrom, setOtFrom] = useState("");
  const [otTo, setOtTo] = useState("");
  const [coverComment, setCoverComment] = useState<Record<string, string>>({});
  const canAdminDeleteOt = staff.role === "admin" || staff.role === "superuser";
  const hodAwayUids = sa.hodAwayUids || [];
  const awayHodDepts = new Set(
    sa.people.filter((p) => p.role === "hod" && hodAwayUids.includes(p.id)).map((p) => p.dept),
  );
  useEffect(() => {
    setOtTab(canSeeTeamTab ? "team" : "apply");
  }, [staff.role, isPersonal, canSeeTeamTab]);

  // --- Staff Self-Application State (Attendance v33) ---
  const [appDate, setAppDate] = useState(todayKl);
  const [appType, setAppType] = useState<OtType>("after");
  const [appDayType, setAppDayType] = useState<OtDayCode>(() => detectDayType(todayKl, mePerson, sa));
  const [appOvernight, setAppOvernight] = useState(false);
  const [appStart, setAppStart] = useState("18:00");
  const [appEnd, setAppEnd] = useState("20:00");
  const [appReason, setAppReason] = useState("");
  const [appReplaces, setAppReplaces] = useState("");

  useEffect(() => {
    setAppDayType(detectDayType(appDate, mePerson, sa));
    if (appType !== "emergency") {
      setAppType(appDate > todayKl ? "advance" : "after");
    }
  }, [appDate, meId]);

  const sameDeptColleagues = sa.people.filter((p) => p.dept === (mePerson?.dept || staff.dept) && p.id !== meId && p.active);
  const crossesMidnight = !!appStart && !!appEnd && appEnd < appStart;
  const overnightIssue = appOvernight && !crossesMidnight
    ? "Overnight OT must end after midnight (End Time earlier than Start Time)."
    : !appOvernight && crossesMidnight ? "Tick Overnight if this OT ends after midnight." : "";
  const appHours = overnightIssue ? 0 : calcSpanHours(appStart, appEnd);
  const appDuration = appHours + "h" + (appOvernight ? " (Overnight)" : "");
  const appRate = OT_DAY_RATES[appDayType];
  const appDateLocked = isDateInLockedPeriod(appDate, appDate, sa.monthLock);
  const myEligibility = mePerson?.otEligibility || "wage";
  const myOtGroup = mePerson?.otGroup || "all";
  const isIneligible = myEligibility === "no";

  // --- Manager / HOD / HM Team Assignment & Approval State ---
  const deptPeople = isHm ? sa.people : sa.people.filter((p) => p.dept === staff.dept);
  const [who, setWho] = useState(() => deptPeople[0]?.id || meId);
  const [date, setDate] = useState(todayKl);
  const [startTime, setStartTime] = useState("18:00");
  const [hours, setHours] = useState<number>(2);
  const [mgrOtType, setMgrOtType] = useState<OtType>("after");
  const [mgrDayType, setMgrDayType] = useState<OtDayCode>("W");
  const [reason, setReason] = useState("");
  const [rejectOpen, setRejectOpen] = useState<string | null>(null);
  const [rejectText, setRejectText] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!deptPeople.some((p) => p.id === who)) {
      setWho(deptPeople[0]?.id || meId);
    }
  }, [staff.role, staff.dept, isHm]);

  useEffect(() => {
    const p = deptPeople.find((x) => x.id === who);
    setMgrDayType(detectDayType(date, p, sa));
  }, [date, who]);

  const now = Date.now();
  const ots = settleOts(sa.ots, now);
  const myOtsList = ots.filter((o) => o.staffId === meId);
  const myMonthlyOtHours = myOtsList
    .filter((o) => o.status === "approved" || o.status === "pending_hod" || o.status === "pending_manager")
    .reduce((acc, o) => acc + o.hours, 0);

  const visibleOts = canSeeTeamTab
    ? (isHm || staff.role === "hr" ? ots : ots.filter((o) => o.dept === staff.dept || o.staffId === meId))
    : myOtsList;

  // Pending Staff OT Approval Queue (HOD = own dept pending_hod, never self; HM = all pending_manager + pending_hod)
  const pendingApprovalOts = canCreate
    ? ots.filter((o) => {
        if (o.hmRule) return false; // HOD-assigned team OT uses the 4-hr HM Ack/Reject bar in Unified Records
        if (isHm) return o.status === "pending_manager" || o.status === "pending_hod";
        if (isHod) return o.status === "pending_hod" && o.staffId !== meId && (o.dept === staff.dept || awayHodDepts.has(o.dept));
        return false;
      })
    : [];

  const grouped: { label: string; list: AttPerson[] }[] = [
    { label: "On duty", list: deptPeople.filter((p) => p.status === "Present" || p.status === "Late") },
    { label: "Off duty / Absent", list: deptPeople.filter((p) => p.status === "Off" || p.status === "Not in yet" || p.status === "Absent") },
    { label: "On leave", list: deptPeople.filter((p) => p.status === "Leave" || p.status === "Emergency Leave") },
  ];

  // --- Staff Apply for OT (Attendance v33 rules) ---
  const submitStaffOt = async () => {
    if (!mePerson) return;
    if (staff.role === "hm" || !canClaimPersonalOt) {
      onToast("Blocked: Personal overtime claims are disabled for this account.");
      return;
    }
    if (isIneligible) {
      onToast("Blocked: Your profile is marked Not Eligible for Overtime. Contact HR to update OT eligibility.");
      return;
    }
    if (appDateLocked) {
      onToast("Month Lock active (" + sa.monthLock.period + "): Overtime on " + appDate + " is inside the locked operational-hours period.");
      return;
    }
    if (mePerson.resignDate && appDate > mePerson.resignDate) {
      onToast("Blocked: Cannot apply for OT after resignation cutoff date (" + mePerson.resignDate + ").");
      return;
    }
    if (!appReason.trim()) {
      onToast("Please enter a reason for your overtime request.");
      return;
    }
    if (appType === "emergency" && !appReplaces) {
      onToast("Emergency OT requires selecting the colleague you are replacing.");
      return;
    }
    if (appHours < 0.5 || appHours > 12) {
      onToast("Invalid OT duration: Start and End time must span between 0.5h and 12h.");
      return;
    }
    // Check OT Group eligibility (ph-rest / rest-only)
    if (myOtGroup === "rest-only" && appDayType !== "R") {
      onToast("Blocked: Your OT Group is Rest Day Only — cannot apply for " + publicHolidayDayLabel(OT_DAY_RATES[appDayType].label, OT_DAY_RATES[appDayType].badge) + " OT.");
      return;
    }
    if (myOtGroup === "ph-rest" && appDayType !== "P" && appDayType !== "R") {
      onToast("Blocked: Your OT Group is " + publicHolidayGroupLabel("PH & Rest Day") + " — cannot apply for " + publicHolidayDayLabel(OT_DAY_RATES[appDayType].label, OT_DAY_RATES[appDayType].badge) + " OT.");
      return;
    }
    // Check full-day Approved Leave / Emergency Leave clash
    const leaveClash = sa.leaves.find(
      (l) => l.staffId === meId && l.status === "Approved" && l.halfDay === "Full Day" && l.from <= appDate && l.to >= appDate
    );
    const elClash = sa.emergencyLeave.find((e) => e.staffId === meId && e.date === appDate);
    if (leaveClash || elClash) {
      onToast("Blocked: You have an approved full-day " + (leaveClash ? leaveClash.type : "Emergency Leave") + " on " + appDate + ".");
      return;
    }
    const shiftConflict = otShiftConflict(sa, mePerson, appDate, appStart, appEnd);
    if (shiftConflict) {
      onToast("Blocked: " + shiftConflict + ".");
      return;
    }
    const startMs = parseKlMs(appDate, appStart);
    const endMs = startMs + appHours * 3600000;
    const otOverlap = sa.ots.find((o) => {
      if (o.staffId !== meId || o.status === "rejected" || o.status === "cancelled") return false;
      const w = otWindow(o);
      return startMs < w.endMs && endMs > w.startMs;
    });
    if (otOverlap) {
      onToast("Blocked: Overlaps your existing OT (" + otOverlap.start + "–" + otOverlap.end + ") on " + appDate + ".");
      return;
    }

    // Exact Attendance v33 routing:
    // - HM own request -> approved immediately
    // - HOD / HR / Admin own request -> skips HOD straight to Pending HM (no self-approval!)
    // - Regular staff (Attendant, Night HK, Supervisor, FO Staff, Maintenance) -> Pending HOD
    let initialStatus: OtReq["status"] = "pending_hod";
    const flags: string[] = [];
    if (isHm) {
      initialStatus = "approved";
    } else if (isHod || staff.role === "hr" || isAdminLikeRole(staff.role)) {
      initialStatus = "pending_manager";
      flags.push(isHod ? "HOD own request" : "Manager/HR own request");
    }

    const repPerson = appType === "emergency" ? sameDeptColleagues.find((p) => p.id === appReplaces) : undefined;
    const req: OtReq = {
      id: "ot-" + Date.now(),
      staffId: meId,
      name: displayName(mePerson),
      dept: mePerson.dept,
      date: appDate,
      start: appStart,
      end: appEnd,
      hours: appHours,
      reason: appReason.trim(),
      source: "Staff Apply",
      otType: appType,
      dayType: appDayType,
      rateMultiplier: appRate.rate,
      replacesStaffId: repPerson?.id,
      replacesName: repPerson ? displayName(repPerson) : undefined,
      otGroup: myOtGroup,
      flags,
      hmRule: false,
      createdBy: displayName(mePerson),
      createdByRole: isHm ? "hm" : isHod ? "hod" : staff.role === "hr" ? "hr" : staff.role === "admin" ? "admin" : "staff",
      createdAtMs: now,
      startMs,
      status: initialStatus,
      hmAutoApproveAtMs: null,
      hmAutoApproved: false,
      hmAck: isHm ? "acknowledged" : null,
      hmBy: isHm ? displayName(staff) : undefined,
      hmAt: isHm ? nowShortTime() : undefined,
    };

    if (isLiveServerMode()) {
      try {
        const srv = await apiCreateOt({
          targetUid: req.staffId,
          workDate: req.date,
          startTime: req.start,
          endTime: req.end,
          reason: req.reason,
          isEmergency: appType === "emergency",
          replacesUid: repPerson?.id,
          overnight: appOvernight,
        });
        if (srv?.ot?.id) req.id = String(srv.ot.id);
      } catch (err) {
        onToast(err instanceof Error ? err.message : "Failed to submit OT request to server.");
        return;
      }
    }
    const nextApproverLabel = initialStatus === "approved" ? "Approved immediately" : initialStatus === "pending_manager" ? "Sent to Hotel Manager for approval" : "Sent to " + mePerson.dept + " HOD for Step 1 approval";
    setSa((p) => ({
      ...p,
      ots: [req, ...p.ots],
      auditLogs: [
        {
          id: "aud-" + Date.now(),
          at: nowShortTime(),
          by: staff.shortLabel,
          module: "OT",
          action: "Staff OT Applied (" + otTypeShortLabel(appType) + ")",
          detail: shownStaffName(req.name, req.staffId) + " · " + req.date + " " + req.start + "–" + req.end + " (" + req.hours + "h · " + publicHolidayDayLabel(appRate.label, appRate.badge) + " " + appRate.badge + ")" + (req.replacesName ? " replacing " + req.replacesName : "") + " · " + nextApproverLabel,
        },
        ...p.auditLogs,
      ],
      notifs: [
        {
          id: "n-" + Date.now(),
          at: nowShortTime(),
          title: "OT Request · " + shownStaffName(req.name, req.staffId) + " (" + otTypeShortLabel(appType) + ")",
          sub: req.date + " " + req.start + "–" + req.end + " (" + req.hours + "h · " + appRate.badge + ") — " + nextApproverLabel,
          target: "attendance", attTab: "ot" as const, tone: "blue" as const, dept: req.dept,
          audience: initialStatus === "pending_hod" ? ["hod", "hm"] : ["hm"],
          read: false,
        },
        ...p.notifs,
      ],
    }));
    setAppReason("");
    setAppReplaces("");
    onToast("OT request submitted (" + otTypeShortLabel(appType) + " · " + req.hours + "h @ " + appRate.badge + ") — " + nextApproverLabel);
  };

  // --- Staff Cancel Own Unstarted Pending OT ---
  const cancelMyOt = (id: string) => {
    const o = sa.ots.find((x) => x.id === id);
    if (!o || o.staffId !== meId) return;
    if (isDateInLockedPeriod(o.date, o.date, sa.monthLock)) {
      onToast("Month Lock active (" + sa.monthLock.period + "): cannot cancel OT inside locked operational-hours period.");
      return;
    }
    if (o.otClockIn) {
      onToast("Cannot cancel OT that has already been clocked in.");
      return;
    }
    if (o.status !== "pending_hod" && o.status !== "pending_manager") {
      onToast("Only pending OT requests can be cancelled.");
      return;
    }
    setSa((p) => ({
      ...p,
      ots: p.ots.map((x) => (x.id === id ? { ...x, status: "cancelled", cancelledBy: staff.shortLabel, cancelledAt: nowShortTime() } : x)),
      auditLogs: [
        {
          id: "aud-" + Date.now(),
          at: nowShortTime(),
          by: staff.shortLabel,
          module: "OT",
          action: "Staff OT Cancelled",
          detail: shownStaffName(o.name, o.staffId) + " cancelled own pending OT (" + o.date + " " + o.start + "–" + o.end + ")",
        },
        ...p.auditLogs,
      ],
    }));
    onToast("Your pending OT request for " + o.date + " was cancelled.");
  };

  // --- HOD Step 1 & HM Step 2 Approval Actions for Staff-Applied OT ---
  const blockedByShift = (o: Pick<OtReq, "staffId" | "date" | "start" | "end">) => {
    const conflict = otShiftConflict(sa, sa.people.find((p) => p.id === o.staffId), o.date, o.start, o.end);
    if (conflict) onToast("Blocked: " + conflict.replace("your regular shift", "the regular shift") + ".");
    return !!conflict;
  };

  const reviewStaffOt = async (id: string, decision: "approve" | "reject") => {
    const o = sa.ots.find((x) => x.id === id);
    if (!o) return;
    if (isDateInLockedPeriod(o.date, o.date, sa.monthLock)) {
      onToast("Month Lock active (" + sa.monthLock.period + "): cannot review OT inside locked operational-hours period.");
      return;
    }
    if (o.staffId === meId && !isHm) {
      onToast("Self-approval blocked: You cannot approve your own OT request.");
      return;
    }
    if (decision === "approve" && blockedByShift(o)) return;
    const coveringAway = isHod && o.dept !== staff.dept && awayHodDepts.has(o.dept);
    if (!isHm && o.dept !== staff.dept && !coveringAway) {
      onToast("Blocked: HOD can only approve OT requests for " + staff.dept + ".");
      return;
    }
    const cover = (coverComment[id] || "").trim();
    if (coveringAway && !cover) {
      onToast(tx("A mandatory cover comment is required when the department HOD is away."));
      return;
    }
    const comment = (rejectText[id] || "").trim();
    if (isLiveServerMode()) {
      try {
        await apiDecideOt(id, decision, decision === "reject" ? comment : cover);
      } catch (err) {
        onToast(err instanceof Error ? err.message : "Failed to " + decision + " OT on server.");
        return;
      }
    }
    if (decision === "reject" && !comment) {
      onToast("A rejection reason is required.");
      return;
    }

    if (decision === "reject") {
      setSa((p) => ({
        ...p,
        ots: p.ots.map((x) => (x.id === id ? { ...x, status: "rejected", rejectedBy: staff.shortLabel, rejectComment: comment } : x)),
        auditLogs: [
          {
            id: "aud-" + Date.now(),
            at: nowShortTime(),
            by: staff.shortLabel,
            module: "OT",
            action: "OT Rejected",
            detail: shownStaffName(o.name, o.staffId) + " (" + o.date + " " + o.start + "–" + o.end + ") rejected: " + comment,
          },
          ...p.auditLogs,
        ],
        notifs: [
          {
            id: "n-" + Date.now(),
            at: nowShortTime(),
            title: "OT Rejected · " + shownStaffName(o.name, o.staffId),
            sub: o.date + " " + o.start + "–" + o.end + " rejected by " + staff.shortLabel + ": " + comment,
            target: "attendance", attTab: "ot" as const, tone: "blue" as const, dept: o.dept,
            audience: "all",
            read: false,
          },
          ...p.notifs,
        ],
      }));
      setRejectOpen(null);
      onToast("OT request rejected for " + shownStaffName(o.name, o.staffId));
      return;
    }

    // Approve: HOD moves pending_hod -> pending_manager; HM moves pending_hod / pending_manager -> approved
    if (!isHm && o.status === "pending_hod") {
      setSa((p) => ({
        ...p,
        ots: p.ots.map((x) => (x.id === id ? { ...x, status: "pending_manager", hodBy: staff.shortLabel, hodAt: nowShortTime() } : x)),
        auditLogs: [
          {
            id: "aud-" + Date.now(),
            at: nowShortTime(),
            by: staff.shortLabel,
            module: "OT",
            action: "OT Step 1 Approved (HOD → HM)",
            detail: shownStaffName(o.name, o.staffId) + " · " + o.date + " " + o.start + "–" + o.end + " (" + o.hours + "h) forwarded to HM",
          },
          ...p.auditLogs,
        ],
        notifs: [
          {
            id: "n-" + Date.now(),
            at: nowShortTime(),
            title: "OT Ready for HM Approval · " + shownStaffName(o.name, o.staffId),
            sub: "Step 1 approved by " + staff.shortLabel + " · " + o.date + " " + o.start + "–" + o.end,
            target: "attendance", attTab: "ot" as const, tone: "blue" as const, dept: o.dept,
            roles: ["hm"] as any,
            read: false,
          },
          ...p.notifs,
        ],
      }));
      onToast("Step 1 approved by HOD — forwarded to Hotel Manager.");
      return;
    }

    if (isHm) {
      setSa((p) => ({
        ...p,
        ots: p.ots.map((x) =>
          x.id === id
            ? { ...x, status: "approved", hmBy: staff.shortLabel, hmAt: nowShortTime(), hmAck: "acknowledged" }
            : x
        ),
        auditLogs: [
          {
            id: "aud-" + Date.now(),
            at: nowShortTime(),
            by: staff.shortLabel,
            module: "OT",
            action: "OT Final Approved (HM)",
            detail: shownStaffName(o.name, o.staffId) + " · " + o.date + " " + o.start + "–" + o.end + " (" + o.hours + "h @ " + (o.rateMultiplier ?? 1.5).toFixed(1) + "x) approved — OT Clock unlocked",
          },
          ...p.auditLogs,
        ],
        notifs: [
          {
            id: "n-" + Date.now(),
            at: nowShortTime(),
            title: "OT Approved · " + shownStaffName(o.name, o.staffId),
            sub: o.date + " " + o.start + "–" + o.end + " approved by " + staff.shortLabel + ". OT Clock unlocked.",
            target: "attendance", attTab: "ot" as const, tone: "blue" as const, dept: o.dept,
            audience: "all",
            read: false,
          },
          ...p.notifs,
        ],
      }));
      onToast("OT final approved for " + shownStaffName(o.name, o.staffId) + " — OT Clock unlocked & synced to Operational Hours.");
    }
  };

  // --- Manager / HOD / HM Create & Assign Team OT (Locked 4-hr HM rule preserved 100%) ---
  const dateLocked = isDateInLockedPeriod(date, date, sa.monthLock);
  const createOt = async () => {
    if (!canCreate) return;
    if (dateLocked) {
      onToast("Month Lock active (" + sa.monthLock.period + "): OT on " + date + " is inside the locked operational-hours period. Future open-period dates remain allowed.");
      return;
    }
    const person = deptPeople.find((p) => p.id === who) || deptPeople[0];
    if (!person || !reason.trim()) return;
    if (person.otEligibility === "no") {
      onToast("Blocked: " + displayName(person) + " is marked Not Eligible for Overtime.");
      return;
    }
    if (person.resignDate && date > person.resignDate) {
      onToast("Blocked: " + displayName(person) + " resigned on " + person.resignDate + " — cannot schedule OT on " + date + ".");
      return;
    }
    if (!isHm && person.dept !== staff.dept) {
      onToast("Blocked: HOD can only create OT for staff in " + staff.dept);
      return;
    }
    const startMs = parseKlMs(date, startTime);
    const [sh, sm] = startTime.split(":").map(Number);
    const endMin = (sh * 60 + sm + hours * 60) % 1440;
    const end = String(Math.floor(endMin / 60)).padStart(2, "0") + ":" + String(endMin % 60).padStart(2, "0");

    const fullDayLeaveOnDate = sa.leaves.find(
      (l) => l.staffId === person.id && l.status === "Approved" && l.halfDay === "Full Day" && l.from <= date && l.to >= date
    );
    const elOnDate = sa.emergencyLeave.find((e) => e.staffId === person.id && e.date === date);
    if (fullDayLeaveOnDate || elOnDate) {
      onToast("Blocked: " + displayName(person) + " has approved full-day " + (fullDayLeaveOnDate ? fullDayLeaveOnDate.type : "Emergency Leave") + " on " + date + ".");
      return;
    }
    if (blockedByShift({ staffId: person.id, date, start: startTime, end })) return;
    const endMs = startMs + hours * 3600000;
    const otOverlap = sa.ots.find((o) => {
      if (o.staffId !== person.id || o.status === "rejected" || o.status === "cancelled") return false;
      const w = otWindow(o);
      return startMs < w.endMs && endMs > w.startMs;
    });
    if (otOverlap) {
      onToast("Blocked: Overlaps existing OT for " + displayName(person) + " (" + otOverlap.start + "–" + otOverlap.end + ") on " + date + ".");
      return;
    }

    const leadMs = startMs - now;
    const byHm = isHm;
    const instant = !byHm && leadMs <= 4 * 3600000;
    const mgrRate = OT_DAY_RATES[mgrDayType];
    const req: OtReq = {
      id: "ot-" + Date.now(),
      staffId: person.id,
      name: displayName(person),
      dept: person.dept,
      date,
      start: startTime,
      end,
      hours,
      reason: reason.trim(),
      source: "OT Tab",
      otType: mgrOtType,
      dayType: mgrDayType,
      rateMultiplier: mgrRate.rate,
      hmRule: !byHm,
      flags: byHm ? [] : ["Created by HOD"],
      createdBy: displayName(staff),
      createdByRole: byHm ? "hm" : "hod",
      createdAtMs: now,
      startMs,
      status: byHm || instant ? "approved" : "pending_manager",
      hmAutoApproveAtMs: byHm || instant ? null : now + 4 * 3600000,
      hmAutoApproved: instant,
      hmAck: byHm ? "acknowledged" : instant ? "pending" : null,
      hmBy: byHm ? displayName(staff) : undefined,
      hmAt: byHm ? nowShortTime() : undefined,
    };
    if (isLiveServerMode()) {
      try {
        const srv = await apiCreateOt({ targetUid: req.staffId, workDate: req.date, startTime: req.start, endTime: req.end, reason: req.reason, isEmergency: mgrOtType === "emergency" });
        if (srv?.ot?.id) req.id = String(srv.ot.id);
        const st = String(srv?.ot?.status || "");
        if (st === "approved" || st === "auto_approved" || st === "pending_hm") {
          req.status = st === "pending_hm" ? "pending_manager" : "approved";
          req.hmAutoApproved = st === "auto_approved";
          req.hmAutoApproveAtMs = srv.ot.auto_approve_due_at ? Date.parse(String(srv.ot.auto_approve_due_at)) : null;
        }
      } catch (err) {
        onToast(err instanceof Error ? err.message : "Failed to create OT on server.");
        return;
      }
    }
    setSa((p) => ({
      ...p,
      ots: [req, ...p.ots],
      auditLogs: [
        {
          id: "aud-" + Date.now(),
          at: nowShortTime(),
          by: staff.shortLabel,
          module: "OT",
          action: "OT Created",
          detail: shownStaffName(req.name, req.staffId) + " · " + req.date + " " + req.start + "–" + req.end + " (" + req.hours + "h @ " + mgrRate.badge + ") · " + (byHm ? "HM approved" : instant ? "Auto-approved (<=4h)" : "Pending HM (4h window)"),
        },
        ...p.auditLogs,
      ],
      notifs: [
        {
          id: "n-" + Date.now(),
          at: nowShortTime(),
          title: "OT Created · " + shownStaffName(req.name, req.staffId),
          sub: req.date + " " + req.start + "–" + req.end + " (" + req.hours + "h) — " + (byHm ? "Approved by HM" : instant ? "Auto-approved — awaiting HM review" : "Pending HM (auto-approves in 4h)"),
          target: "attendance", attTab: "ot" as const, tone: "blue" as const, dept: req.dept,
          roles: ["hod", "hm"] as any,
          read: false,
        },
        ...p.notifs,
      ],
    }));
    setReason("");
    onToast(byHm ? "OT approved immediately by HM" : instant ? "OT auto-approved (<=4h away) — HM alerted" : "OT sent to HM — auto-approves in 4h");
  };

  const decideLive = async (otId: string, decision: "approve" | "reject", reason = "") => {
    try {
      await apiDecideOt(otId, decision, reason);
      return true;
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Failed to " + decision + " OT on server.");
      return false;
    }
  };

  const hmAction = async (id: string, action: "ack" | "reject") => {
    const o = ots.find((x) => x.id === id);
    if (!o) return;
    if (action === "ack" && blockedByShift(o)) return;
    if (action === "ack" && isLiveServerMode() && !await decideLive(o.id, "approve")) return;
    if (action === "reject") {
      if (otStarted(o, now)) {
        onToast("OT has started — HM can only Acknowledge");
        return;
      }
      const c = (rejectText[id] || "").trim();
      if (!c) {
        onToast("Comment required to reject OT");
        return;
      }
      if (isLiveServerMode() && !await decideLive(o.id, "reject", c)) return;
      setSa((p) => ({
        ...p,
        ots: p.ots.map((x) => (x.id === id ? { ...x, status: "rejected", hmAck: "rejected", hmBy: displayName(staff), hmAt: nowShortTime(), rejectedBy: staff.shortLabel, rejectComment: c } : x)),
        auditLogs: [{ id: "aud-" + Date.now(), at: nowShortTime(), by: staff.shortLabel, module: "OT", action: "HM Rejected OT", detail: shownStaffName(o.name, o.staffId) + ": " + c }, ...p.auditLogs],
      }));
      setRejectOpen(null);
      onToast("OT rejected with comment");
    } else {
      setSa((p) => ({
        ...p,
        ots: p.ots.map((x) => (x.id === id ? { ...x, status: "approved", hmAck: "acknowledged", hmBy: displayName(staff), hmAt: nowShortTime() } : x)),
        auditLogs: [{ id: "aud-" + Date.now(), at: nowShortTime(), by: staff.shortLabel, module: "OT", action: "HM Acknowledged OT", detail: shownStaffName(o.name, o.staffId) + " · " + o.date }, ...p.auditLogs],
      }));
      onToast("OT acknowledged by HM");
    }
  };


  const saveEditOwnOt = (id: string) => {
    const o = sa.ots.find((x) => x.id === id);
    if (!o || o.staffId !== meId || o.otClockIn) return;
    const hrs = calcSpanHours(editOwnStart, editOwnEnd);
    if (hrs <= 0 || hrs > 12 || !editOwnReason.trim()) {
      onToast("Enter valid Start/End times (0.5h–12h) and reason.");
      return;
    }
    if (blockedByShift({ staffId: o.staffId, date: o.date, start: editOwnStart, end: editOwnEnd })) return;
    const startMs = parseKlMs(o.date, editOwnStart);
    setSa((p) => ({
      ...p,
      ots: p.ots.map((x) =>
        x.id === id
          ? { ...x, start: editOwnStart, end: editOwnEnd, hours: hrs, startMs, reason: editOwnReason.trim(), status: isHm ? "approved" : isHod ? "pending_manager" : "pending_hod" }
          : x
      ),
      auditLogs: [{ id: "aud-" + Date.now(), module: "OT", action: "Staff Edited Own OT", detail: shownStaffName(o.name, o.staffId) + " updated " + o.date + " to " + editOwnStart + "–" + editOwnEnd + " (" + hrs + "h)", by: staff.shortLabel, dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
    }));
    setEditOwnId(null);
    onToast("Updated your OT request (" + editOwnStart + "–" + editOwnEnd + ", " + hrs + "h).");
  };

  const bulkApproveSelected = async () => {
    const selectedRows = pendingApprovalOts.filter((o) => bulkSel[o.id]);
    if (selectedRows.length === 0) return;
    const lockedRow = selectedRows.find((o) => isDateInLockedPeriod(o.date, o.date, sa.monthLock));
    if (lockedRow) {
      onToast("Month Lock active (" + sa.monthLock.period + "): cannot bulk approve OT on locked date " + lockedRow.date + ".");
      return;
    }
    if (selectedRows.some((o) => blockedByShift(o))) return;
    const ids: string[] = [];
    for (const o of selectedRows) {
      if (!isLiveServerMode() || await decideLive(o.id, "approve")) ids.push(o.id);
    }
    if (ids.length === 0) return;
    setSa((p) => ({
      ...p,
      ots: p.ots.map((x) => {
        if (!ids.includes(x.id)) return x;
        if (isHm) return { ...x, status: "approved", hmBy: staff.shortLabel, hmAt: nowShortTime(), hmAck: "acknowledged" };
        if (x.status === "pending_hod" && x.dept === staff.dept && x.staffId !== meId) {
          return { ...x, status: "pending_manager", hodBy: staff.shortLabel, hodAt: nowShortTime() };
        }
        return x;
      }),
      auditLogs: [{ id: "aud-" + Date.now(), module: "OT", action: "Bulk OT Approved", detail: ids.length + " pending OT request(s) bulk-approved by " + staff.shortLabel, by: staff.shortLabel, dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
    }));
    setBulkSel({});
    onToast("Bulk approved " + ids.length + " OT request(s).");
  };

  const saveAdjustHours = (id: string) => {
    const o = sa.ots.find((x) => x.id === id);
    if (!o) return;
    if (isDateInLockedPeriod(o.date, o.date, sa.monthLock)) {
      onToast("Month Lock active (" + sa.monthLock.period + "): cannot adjust or correct OT on locked date " + o.date + ".");
      return;
    }
    if (!adjustReason.trim() || adjustHrs <= 0 || adjustHrs > 12) {
      onToast("Enter valid hours (0.5–12) and an audit reason.");
      return;
    }
    const newMins = Math.round(adjustHrs * 60);
    const sMin = parseHmMin(o.start);
    const eMin = (sMin + newMins) % 1440;
    const newEnd = String(Math.floor(eMin / 60)).padStart(2, "0") + ":" + String(eMin % 60).padStart(2, "0");
    // Strictly NEVER count unclocked OT as clocked minutes!
    const newCounted = o.otClockIn && o.otClockOut
      ? countedOtMinutes(newMins, o.otClockIn, o.otClockOut, { start: o.start, end: newEnd }, sa.v33Policy.roundOtTo10)
      : 0;
    setSa((p) => ({
      ...p,
      ots: p.ots.map((x) =>
        x.id === id
          ? { ...x, hours: adjustHrs, end: newEnd, countedMinutes: newCounted, adjustedBy: staff.shortLabel, adjustedAt: nowShortTime(), adjustReason: adjustReason.trim() }
          : x
      ),
      auditLogs: [{ id: "aud-" + Date.now(), module: "OT", action: "OT Hours Adjusted / Corrected", detail: shownStaffName(o.name, o.staffId) + " (" + o.date + ") adjusted to " + adjustHrs + "h (" + o.start + "–" + newEnd + ", counted " + newCounted + "m): " + adjustReason.trim(), by: staff.shortLabel, dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
    }));
    setAdjustId(null);
    setAdjustReason("");
    onToast("Adjusted OT hours for " + shownStaffName(o.name, o.staffId) + " to " + adjustHrs + "h (counted " + newCounted + "m).");
  };

  const triggerWhatsAppReminder = (o: OtReq) => {
    const msg = "Reminder: OT request for " + shownStaffName(o.name, o.staffId) + " on " + o.date + " (" + o.start + "–" + o.end + ", " + o.hours + "h) is awaiting approval.";
    setWaPreview("https://wa.me/?text=" + encodeURIComponent(msg));
    setSa((p) => ({
      ...p,
      auditLogs: [{ id: "aud-" + Date.now(), module: "OT", action: "WhatsApp Reminder Prepared", detail: msg, by: staff.shortLabel, dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
    }));
    onToast("WhatsApp reminder link prepared for " + shownStaffName(o.name, o.staffId) + "'s pending OT.");
  };

  const reloadOtFromServer = async () => {
    if (!isLiveServerMode()) return;
    const listed = await apiListOt({
      uid: otPersonFilter !== "All" ? otPersonFilter : undefined,
      from: otFrom || undefined,
      to: otTo || undefined,
    });
    if (!Array.isArray(listed.otRequests)) throw new Error("OT list response was empty.");
    setSa((p) => ({
      ...p,
      ots: listed.otRequests.map((o) => {
        const existing = p.ots.find((x) => x.id === String(o.id));
        const flags = (() => { try { const parsed = JSON.parse(String(o.ot_flags_json || "[]")); return Array.isArray(parsed) ? parsed.map(String) : []; } catch { return []; } })();
        return {
          ...(existing || {
            id: String(o.id),
            staffId: String(o.uid),
            name: String(o.staff_name || ""),
            dept: (String(o.department || staff.dept) as OtReq["dept"]),
            date: String(o.work_date || ""),
            start: String(o.start_time || ""),
            end: String(o.end_time || ""),
            hours: Math.round((Number(o.requested_minutes || 0) / 60) * 100) / 100,
            reason: String(o.reason || ""),
            source: "OT Tab" as const,
            createdBy: String(o.created_by || ""),
            createdByRole: "hod" as const,
            createdAtMs: Date.parse(String(o.created_at || "")) || Date.now(),
            startMs: Date.now(),
            hmAutoApproveAtMs: null,
            hmAutoApproved: String(o.status) === "auto_approved",
            hmAck: null,
            status: (String(o.status) === "approved" || String(o.status) === "auto_approved" ? "approved" : String(o.status) === "rejected" ? "rejected" : String(o.status) === "cancelled" ? "cancelled" : String(o.status) === "pending_hod" ? "pending_hod" : "pending_manager") as OtReq["status"],
          }),
          start: String(o.start_time || existing?.start || ""),
          end: String(o.end_time || existing?.end || ""),
          otClockIn: o.ot_clock_in_time ? String(o.ot_clock_in_time) : existing?.otClockIn,
          otClockOut: o.ot_clock_out_time ? String(o.ot_clock_out_time) : existing?.otClockOut,
          registerVoid: flags.includes("register_void"),
          voidReason: o.cancel_reason ? String(o.cancel_reason) : existing?.voidReason,
        };
      }),
    }));
  };

  const saveOtRegisterClock = async (id: string) => {
    const o = sa.ots.find((x) => x.id === id);
    if (!o) return;
    if (isDateInLockedPeriod(o.date, o.date, sa.monthLock)) {
      onToast("Month Lock active: cannot edit OT Register times inside locked period.");
      return;
    }
    if (!regReason.trim()) {
      onToast("An audit reason is required to edit OT clock times.");
      return;
    }
    const cm = countedOtMinutes(Math.round(o.hours * 60), regIn, regOut, { start: o.start, end: o.end }, sa.v33Policy.roundOtTo10);
    try {
      if (isLiveServerMode()) {
        const res = await apiEditOt(id, { startTime: regIn, endTime: regOut, correctionReason: regReason.trim() });
        if (!res?.ot) throw new Error("Server did not return the edited OT row.");
        await reloadOtFromServer();
      } else {
        setSa((p) => ({
          ...p,
          ots: p.ots.map((x) => (x.id === id ? { ...x, otClockIn: regIn, otClockOut: regOut, start: regIn, end: regOut, countedMinutes: cm } : x)),
        }));
      }
    } catch (err) {
      console.error("ot.register_edit_failed", err instanceof Error ? err.message : String(err));
      onToast(err instanceof Error ? err.message : "Could not save OT Register edit.");
      return;
    }
    setSa((p) => ({
      ...p,
      auditLogs: [{ id: "aud-" + Date.now(), module: "OT", action: "OT Register Clock Edited", detail: shownStaffName(o.name, o.staffId) + " (" + o.date + ") clock " + regIn + "–" + regOut + " → counted " + cm + "m (" + regReason.trim() + ")", by: staff.shortLabel, dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
    }));
    setRegEditId(null);
    setRegReason("");
    onToast("Updated OT clock times — counted " + cm + " min (window-capped).");
  };

  const voidOtRegisterRow = async (id: string) => {
    const o = sa.ots.find((x) => x.id === id);
    if (!o) return;
    if (isDateInLockedPeriod(o.date, o.date, sa.monthLock)) {
      onToast("Month Lock active (" + sa.monthLock.period + "): cannot void OT row inside locked period.");
      return;
    }
    if (!voidReason.trim()) {
      onToast("A reason is required to void an OT Register row.");
      return;
    }
    try {
      if (isLiveServerMode()) {
        const res = await apiVoidOt(id, voidReason.trim());
        if (!res?.ot) throw new Error("Server did not return the voided OT row.");
        await reloadOtFromServer();
      } else {
        setSa((p) => ({
          ...p,
          ots: p.ots.map((x) => (x.id === id ? { ...x, registerVoid: true, voidReason: voidReason.trim(), voidBy: staff.shortLabel } : x)),
        }));
      }
    } catch (err) {
      console.error("ot.register_void_failed", err instanceof Error ? err.message : String(err));
      onToast(err instanceof Error ? err.message : "Could not void OT Register row.");
      return;
    }
    setSa((p) => ({
      ...p,
      auditLogs: [{ id: "aud-" + Date.now(), module: "OT", action: "OT Register Row Voided", detail: shownStaffName(o.name, o.staffId) + " (" + o.date + " " + o.hours + "h) voided — excluded from Operational Hours: " + voidReason.trim(), by: staff.shortLabel, dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
    }));
    setVoidId(null);
    setVoidReason("");
    onToast("Voided OT row for " + shownStaffName(o.name, o.staffId) + " (kept for audit, excluded from Operational Hours).");
  };

  const deleteOtRegisterRowUi = async (id: string) => {
    const o = sa.ots.find((x) => x.id === id);
    if (!o) return;
    if (!canAdminDeleteOt) {
      onToast(tx("Only Admin or Superuser can delete an OT Register row."));
      return;
    }
    if (!deleteReason.trim()) {
      onToast(tx("A reason is required to delete an OT Register row."));
      return;
    }
    try {
      if (isLiveServerMode()) {
        const res = await apiDeleteOt(id, deleteReason.trim());
        if (!res?.deleted) throw new Error("Server did not confirm OT deletion.");
        await reloadOtFromServer();
      } else {
        setSa((p) => ({ ...p, ots: p.ots.filter((x) => x.id !== id) }));
      }
    } catch (err) {
      console.error("ot.register_delete_failed", err instanceof Error ? err.message : String(err));
      onToast(err instanceof Error ? err.message : "Could not delete OT Register row.");
      return;
    }
    setDeleteId(null);
    setDeleteReason("");
    onToast(tx("Deleted OT Register row."));
  };

  const renderOtBadges = (o: OtReq) => {
    const dRate = OT_DAY_RATES[o.dayType || "W"];
    return (
      <div className="row-start" style={{ flexWrap: "wrap", gap: 4, marginTop: 4 }}>
        <span className="pill p-grey">{tx(o.dept)}</span>
        <span className="pill p-blue">{otTypeUiLabel(o.otType)}</span>
        {o.start && o.end && o.end < o.start && <span className="pill p-purple">{tx("Overnight")}</span>}
        <span className={"pill " + (o.dayType === "P" ? "p-purple" : o.dayType === "R" ? "p-amber" : "p-grey")}>
          {tx(publicHolidayDayLabel(dRate.label, dRate.badge))} · {o.rateMultiplier ? o.rateMultiplier.toFixed(1) + "x" : dRate.badge}
        </span>
        {o.replacesName && <span className="pill p-red">{tx("Replacing:")} {o.replacesName}</span>}
        <span className="pill p-grey">{o.source}</span>
      </div>
    );
  };

  return (
    <div>
      {canSeeTeamTab && (
        <div className="row-start ot-manager-links" style={{ marginBottom: 10, flexWrap: "wrap", gap: 6 }}>
          <button className="btn blue sm" onClick={() => document.getElementById("ot-team-approvals")?.scrollIntoView({ behavior: "smooth", block: "start" })}>
            {tx("Team & Approvals")}{pendingApprovalOts.length > 0 ? " (" + pendingApprovalOts.length + ")" : ""}
          </button>
          <button className="btn outline sm" onClick={() => document.getElementById("ot-register")?.scrollIntoView({ behavior: "smooth", block: "start" })}>
            {tx("OT Register")}
          </button>
        </div>
      )}

      {/* TAB 1: STAFF APPLY FOR OVERTIME (Attendance v33) */}
      {canClaimPersonalOt && (
        <div>
          <div className="box">
            <div className="row" style={{ marginBottom: 6, flexWrap: "wrap", gap: 6 }}>
              <div>
                <h3 className="h3" style={{ marginBottom: 2 }}>{sa.lang === "en" ? tx("Apply for Overtime") : tr(sa.lang, "Apply OT")}</h3>
                <div className="small">
                  {mePerson ? displayName(mePerson) : displayName(staff)} · {tx(mePerson?.dept || staff.dept)}
                  {mePerson?.shift ? " " + tx("· Shift") + " " + mePerson.shift : ""}
                </div>
              </div>
              <span className={"pill " + (isIneligible ? "p-red" : "p-green")}>
                {tx(OT_ELIGIBILITY_LABELS[myEligibility])}
              </span>
            </div>

            {isIneligible && (
              <div className="banner-red" style={{ marginBottom: 10 }}>
                {tx("Your profile is currently marked")} <strong>{tx("Not eligible")}</strong> {tx("for Overtime. Please contact HR if this needs updating.")}
              </div>
            )}

            {appDateLocked && (
              <div className="banner-amber" style={{ marginBottom: 10 }}>
                {tx("Month Lock (")}{sa.monthLock.period}{tx(") is active for")} <strong>{appDate}</strong>{tx(". Select an open-period date after Day")} {sa.monthLock.cutoffDay} {tx("to apply.")}
              </div>
            )}

            <div className="ot-form-grid" data-testid="ot-apply-grid">
              <div className="ot-form-col">
                <div>
                  <label className="small" htmlFor="ot-type" style={{ fontWeight: 700 }}>{tx("OT Type")}</label>
                  <select id="ot-type" className="sel" value={appType} onChange={(e) => setAppType(e.target.value as OtType)}>
                    {OT_TYPES.map((t) => (
                      <option key={t.id} value={t.id}>{otTypeUiLabel(t.id)}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="small" htmlFor="ot-date" style={{ fontWeight: 700 }}>{tx("OT Date")}</label>
                  <input id="ot-date" className="inp" type="date" value={appDate} onChange={(e) => setAppDate(e.target.value)} />
                  <label className="row-start small" style={{ cursor: "pointer", fontWeight: 600, marginTop: 6, gap: 6 }}>
                    <input type="checkbox" data-testid="ot-overnight" checked={appOvernight} onChange={(e) => setAppOvernight(e.target.checked)} />
                    <span>{tx("Overnight")}</span>
                  </label>
                </div>
              </div>
              <div className="ot-form-col">
                <div>
                  <label className="small" htmlFor="ot-start" style={{ fontWeight: 700 }}>{tx("Start Time (+08:00 KL)")}</label>
                  <input id="ot-start" className="inp" type="time" value={appStart} onChange={(e) => setAppStart(e.target.value)} />
                </div>
                <div>
                  <label className="small" htmlFor="ot-end" style={{ fontWeight: 700 }}>{tx("End Time (+08:00 KL)")}</label>
                  <input id="ot-end" className="inp" type="time" value={appEnd} onChange={(e) => setAppEnd(e.target.value)} />
                </div>
              </div>
            </div>
            {overnightIssue && <div className="small" data-testid="ot-overnight-issue" style={{ marginTop: 6, color: "#b91c1c" }}>{overnightIssue}</div>}

            {appType === "emergency" && (
              <div style={{ marginTop: 8 }}>
                <label className="small" style={{ fontWeight: 700 }}>{tx("Replacing Colleague (required for Emergency OT)")}</label>
                <select className="sel" value={appReplaces} onChange={(e) => setAppReplaces(e.target.value)}>
                  <option value="">{tx("— Select colleague you are covering —")}</option>
                  {sameDeptColleagues.map((p) => (
                    <option key={p.id} value={p.id}>{displayName(p)} · {tx(p.dept)} ({tx(p.status)})</option>
                  ))}
                </select>
              </div>
            )}

            <div className="box soft" style={{ marginTop: 10, marginBottom: 8 }}>
              <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
                <span className="small">
                  <strong>{tx("Claimed Duration:")}</strong> <span data-testid="ot-duration">{appHours > 0 ? appDuration : tx("Invalid")}</span>
                </span>
                <span className="pill p-blue">
                  {isHm ? tx("HM Approved Immediately") : isHod || staff.role === "hr" || isAdminLikeRole(staff.role) ? tx("Routes to Hotel Manager") : tx("Routes: HOD → HM")}
                </span>
              </div>
              <div className="small" style={{ marginTop: 4 }}>
                {tx("OT Group:")} {tx(publicHolidayGroupLabel(OT_GROUPS.find((g) => g.id === myOtGroup)?.label || "All OT"))}
                {sa.v33Policy.warnOver12h && appHours + 8 > 12 ? " " + tx("· EA 1955 Warning: Total workday (shift + OT) exceeds 12 hours.") + "" : ""}
                {sa.v33Policy.warnOver104Ot && myMonthlyOtHours + appHours > 104 ? " " + tx("· EA 1955 Warning: Monthly OT exceeds 104h limit.") + "" : ""}
              </div>
            </div>

            <label className="small" style={{ fontWeight: 700 }}>{tx("Reason / Notes")}</label>
            <input
              className="inp"
              placeholder={tx("Explain why overtime is needed...")}
              value={appReason}
              onChange={(e) => setAppReason(e.target.value)}
            />

            <button
              className="btn blue full"
              style={{ marginTop: 10 }}
              disabled={isIneligible || appDateLocked || !appReason.trim() || appHours <= 0}
              onClick={submitStaffOt}
            >
              {tx("Submit Overtime Request (")}{appHours > 0 ? appDuration : tx("Check times")})
            </button>
          </div>

        </div>
      )}

      {/* Approved OT directly below the apply form, then other own requests */}
      <div className="box" data-ot-approved="1">
        <h3 className="h3">{tx("Approved OT (")}{myOtsList.filter((o) => o.status === "approved").length})</h3>
        {myOtsList.filter((o) => o.status === "approved").length === 0 ? (
          <div className="small">{tx("No approved overtime yet.")}</div>
        ) : (
          myOtsList.filter((o) => o.status === "approved").map((o) => {
            const st = otStatusLabel(o, now);
            return (
              <div key={o.id} className="box soft" style={{ marginBottom: 8 }}>
                <div className="row" style={{ alignItems: "flex-start", gap: 6 }}>
                  <div>
                    <strong>{o.date} · {o.start}–{o.end} ({o.hours}h)</strong>
                    {renderOtBadges(o)}
                    <div className="small" style={{ marginTop: 4 }}>{o.reason}</div>
                    <div className="small">
                      {tx("Submitted by")} {o.createdBy}
                      {o.hodBy ? " " + tx("· HOD:") + " " + o.hodBy + " (" + o.hodAt + ")" : ""}
                      {o.hmBy ? " " + tx("· HM:") + " " + o.hmBy + " (" + o.hmAt + ")" : ""}
                    </div>
                  </div>
                  <span className={"pill " + st.cls}>{tx(st.text)}</span>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="box">
        <h3 className="h3">{tx("My other OT requests (")}{myOtsList.filter((o) => o.status !== "approved").length})</h3>
        {myOtsList.filter((o) => o.status !== "approved").length === 0 ? (
          <div className="small">{tx("You have no pending or other overtime requests.")}</div>
        ) : (
          myOtsList.filter((o) => o.status !== "approved").map((o) => {
            const st = otStatusLabel(o, now);
            const canCancel = (o.status === "pending_hod" || o.status === "pending_manager") && !o.otClockIn;
            return (
              <div key={o.id} className="box soft" style={{ marginBottom: 8 }}>
                <div className="row" style={{ alignItems: "flex-start", gap: 6 }}>
                  <div>
                    <strong>{o.date} · {o.start}–{o.end} ({o.hours}h)</strong>
                    {renderOtBadges(o)}
                    <div className="small" style={{ marginTop: 4 }}>{o.reason}</div>
                    <div className="small">
                      {tx("Submitted by")} {o.createdBy}
                      {o.hodBy ? " " + tx("· HOD:") + " " + o.hodBy + " (" + o.hodAt + ")" : ""}
                      {o.hmBy ? " " + tx("· HM:") + " " + o.hmBy + " (" + o.hmAt + ")" : ""}
                    </div>
                    {o.rejectComment && <div className="small" style={{ color: "#b91c1c" }}>{tx("Rejection reason:")} {o.rejectComment}</div>}
                  </div>
                  <span className={"pill " + st.cls}>{tx(st.text)}</span>
                </div>
                {canCancel && (
                  <div className="row-start" style={{ marginTop: 8, gap: 6, flexWrap: "wrap" }}>
                    <button className="btn outline sm" onClick={() => { setEditOwnId(editOwnId === o.id ? null : o.id); setEditOwnStart(o.start); setEditOwnEnd(o.end); setEditOwnReason(o.reason); }}>{tx("Edit Own OT")}</button>
                    <button className="btn ghost sm" onClick={() => triggerWhatsAppReminder(o)}>{tx("Remind on WhatsApp")}</button>
                    <button className="btn ghost sm" onClick={() => cancelMyOt(o.id)}>{tx("Cancel Request")}</button>
                  </div>
                )}
                {editOwnId === o.id && (
                  <div className="box" style={{ marginTop: 8 }}>
                    <div className="grid-2">
                      <input className="inp" type="time" value={editOwnStart} onChange={(e) => setEditOwnStart(e.target.value)} />
                      <input className="inp" type="time" value={editOwnEnd} onChange={(e) => setEditOwnEnd(e.target.value)} />
                    </div>
                    <input className="inp" style={{ marginTop: 6 }} value={editOwnReason} onChange={(e) => setEditOwnReason(e.target.value)} placeholder={tx("Updated reason...")} />
                    <button className="btn blue sm" style={{ marginTop: 6 }} onClick={() => saveEditOwnOt(o.id)}>{tx("Save OT Changes")}</button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* TAB 3: TEAM & APPROVALS (HOD / HM / HR Read-Only) */}
      {canSeeTeamTab && (
        <div id="ot-team-approvals">
          {/* Pending Staff OT Approvals Queue */}
          {canCreate && (
            <div className="box">
              <div className="row" style={{ marginBottom: 4, flexWrap: "wrap", gap: 6 }}>
                <h3 className="h3" style={{ marginBottom: 0 }}>{tx("Pending Staff OT Approvals (")}{pendingApprovalOts.length})</h3>
                {pendingApprovalOts.length > 0 && (
                  <button
                    className="btn green sm"
                    disabled={pendingApprovalOts.filter((o) => bulkSel[o.id]).length === 0}
                    onClick={bulkApproveSelected}
                  >
                    {tx("Bulk Approve Selected (")}{pendingApprovalOts.filter((o) => bulkSel[o.id]).length})
                  </button>
                )}
              </div>
              {waPreview && (
                <div className="box soft small" style={{ marginBottom: 8 }}>
                  <strong>{tx("WhatsApp Reminder Ready:")}</strong> <code style={{ wordBreak: "break-all" }}>{waPreview}</code>
                </div>
              )}
              <div className="small" style={{ marginBottom: 8 }}>
                {isHm
                  ? tx("Hotel Manager final approval unlocks OT Clock In/Out, Shift Builder eligibility & Operational Hours Export.")
                  : tx("Department HOD Step 1 approval (") + staff.dept + " " + tx("only). Self-approval is blocked.") + ""}
              </div>
              {pendingApprovalOts.length === 0 ? (
                <div className="small">{tx("No pending staff OT requests awaiting your approval.")}</div>
              ) : (
                pendingApprovalOts.map((o) => {
                  const st = otStatusLabel(o, now);
                  return (
                    <div key={o.id} className="box soft" style={{ marginBottom: 8 }}>
                      <div className="row" style={{ alignItems: "flex-start", gap: 6 }}>
                        <div>
                          <strong>{shownStaffName(o.name, o.staffId)}</strong>
                          {renderOtBadges(o)}
                          <div className="small" style={{ marginTop: 4 }}>
                            {o.date} · {o.start}–{o.end} ({o.hours}h) — {o.reason}
                          </div>
                          {o.hodBy && <div className="small">{tx("Step 1 approved by")} {o.hodBy} ({o.hodAt})</div>}
                        </div>
                        <span className={"pill " + st.cls}>{tx(st.text)}</span>
                      </div>
                      <div className="row-start" style={{ marginTop: 8, gap: 6, flexWrap: "wrap" }}>
                        <label className="row-start small" style={{ cursor: "pointer" }}>
                          <input type="checkbox" checked={!!bulkSel[o.id]} onChange={(e) => setBulkSel({ ...bulkSel, [o.id]: e.target.checked })} />
                          <span>{tx("Select")}</span>
                        </label>
                        <button className="btn green sm" onClick={() => reviewStaffOt(o.id, "approve")}>
                          {isHm ? tx("Approve (Final)") : tx("Approve (Step 1 → HM)")}
                        </button>
                        {isHod && o.dept !== staff.dept && awayHodDepts.has(o.dept) && (
                          <input className="inp" data-testid="hod-cover-comment" placeholder={tx("Required cover comment while HOD is away...")} value={coverComment[o.id] || ""} onChange={(e) => setCoverComment({ ...coverComment, [o.id]: e.target.value })} />
                        )}
                        <button className="btn outline sm" onClick={() => { setAdjustId(adjustId === o.id ? null : o.id); setAdjustHrs(o.hours); setAdjustReason(""); }}>
                          {tx("Adjust Hours")}
                        </button>
                        <button className="btn ghost sm" onClick={() => triggerWhatsAppReminder(o)}>
                          {tx("Remind on WhatsApp")}
                        </button>
                        <button className="btn red sm" onClick={() => setRejectOpen(rejectOpen === o.id ? null : o.id)}>
                          {tx("Reject")}
                        </button>
                      </div>
                      {adjustId === o.id && (
                        <div style={{ marginTop: 6 }}>
                          <div className="grid-2">
                            <input className="inp" type="number" step={0.5} min={0.5} max={12} value={adjustHrs} onChange={(e) => setAdjustHrs(Number(e.target.value))} />
                            <input className="inp" placeholder={tx("Audit reason for adjustment...")} value={adjustReason} onChange={(e) => setAdjustReason(e.target.value)} />
                          </div>
                          <button className="btn blue sm" style={{ marginTop: 6 }} onClick={() => saveAdjustHours(o.id)}>{tx("Save Adjusted Hours")}</button>
                        </div>
                      )}
                      {rejectOpen === o.id && (
                        <div style={{ marginTop: 6 }}>
                          <input
                            className="inp"
                            placeholder={tx("Required reason for rejecting this OT request...")}
                            value={rejectText[o.id] || ""}
                            onChange={(e) => setRejectText({ ...rejectText, [o.id]: e.target.value })}
                          />
                          <button
                            className="btn red sm"
                            style={{ marginTop: 6 }}
                            disabled={!(rejectText[o.id] || "").trim()}
                            onClick={() => reviewStaffOt(o.id, "reject")}
                          >
                            {tx("Confirm Reject")}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* Manager / HOD / HM Create & Assign Team OT */}
          {canCreate ? (
            <div className="box">
              <h3 className="h3">{tx("Create OT for Staff (")}{isHm ? tx("All Departments") : staff.dept})</h3>
              <div className="small" style={{ marginBottom: 8 }}>
                {isHm
                  ? tx("Hotel Manager OT approves immediately. Staff receive live alert + OT Clock unlock.")
                  : tx("HOD OT Rule: >4 hrs before OT start → Pending HM (auto-approves after 4 hrs); <=4 hrs away → auto-approves immediately; HM can Acknowledge or Reject (with required comment) before OT starts.")}
              </div>
              {dateLocked && (
                <div className="banner-amber" style={{ marginBottom: 8 }}>
                  {tx("Month Lock (")}{sa.monthLock.period}{tx(") active for")} <strong>{date}</strong>{tx(". Pick an open-period date after Day")} {sa.monthLock.cutoffDay}.
                </div>
              )}
              <div className="grid-2">
                <div>
                  <label className="small" style={{ fontWeight: 700 }}>{tx("Staff Member")}</label>
                  <select className="sel" aria-label={tx("OT staff member")} value={who} onChange={(e) => setWho(e.target.value)}>
                    {grouped.map((g) => (
                      <optgroup key={g.label} label={g.label}>
                        {g.list.map((p) => (
                          <option key={p.id} value={p.id}>{displayName(p)} · {tx(p.dept)} ({tx(p.status)})</option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="small" style={{ fontWeight: 700 }}>{tx("Start Time (+08:00 KL)")}</label>
                  <input className="inp" type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
                </div>
                <div>
                  <label className="small" style={{ fontWeight: 700 }}>{tx("Date")}</label>
                  <input className="inp" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                </div>
                <div>
                  <label className="small" style={{ fontWeight: 700 }}>{tx("Hours")}</label>
                  <input className="inp" type="number" min={1} max={8} value={hours} onChange={(e) => setHours(Number(e.target.value))} />
                </div>
                <div>
                  <label className="small" style={{ fontWeight: 700 }}>{tx("OT Type")}</label>
                  <select className="sel" value={mgrOtType} onChange={(e) => setMgrOtType(e.target.value as OtType)}>
                    {OT_TYPES.map((t) => (
                      <option key={t.id} value={t.id}>{otTypeUiLabel(t.id)}</option>
                    ))}
                  </select>
                </div>
              </div>
              {sa.v33Policy.warnOver12h && hours + 8 > 12 && (
                <div className="banner-amber small" style={{ marginTop: 6 }}>
                  {tx("EA 1955 Warning: Scheduled shift +")} {hours}{tx("h OT exceeds 12-hour daily workday limit.")}
                </div>
              )}
              {sa.v33Policy.warnOver104Ot && (sa.ots.filter((o) => o.staffId === who && o.status === "approved" && !o.registerVoid).reduce((a, b) => a + b.hours, 0) + hours > 104) && (
                <div className="banner-amber small" style={{ marginTop: 6 }}>
                  {tx("EA 1955 Warning: Monthly cumulative OT for selected staff exceeds 104h limit.")}
                </div>
              )}
              <input className="inp" style={{ marginTop: 8 }} placeholder={tx("Reason for OT...")} value={reason} onChange={(e) => setReason(e.target.value)} />
              <button className="btn blue full" style={{ marginTop: 10 }} disabled={!reason.trim() || dateLocked} onClick={createOt}>
                {tx("Create OT (")}{isHm ? tx("HM Approved Immediately") : parseKlMs(date, startTime) - now > 4 * 3600000 ? tx("Pending HM · 4-hr Auto-Approve") : tx("Instant Auto-Approved")})
              </button>
            </div>
          ) : (
            <div className="box soft small">
              <strong>{tx("Team OT Creation Locked:")}</strong> {tx("Only HOD / Manager and Hotel Manager can create OT for staff.")}
              {isSup && " " + tx("HK Supervisor cannot create team OT.") + ""}
              {staff.role === "hr" && " " + tx("HR has read-only visibility on team OT records.") + ""}
            </div>
          )}

          {/* Unified OT Records */}
          <div className="box">
            <h3 className="h3">{tx("Unified OT Records (")}{visibleOts.length})</h3>
            {visibleOts.map((o) => {
              const st = otStatusLabel(o, now);
              const started = otStarted(o, now);
              return (
                <div key={o.id} className="box soft" style={{ marginBottom: 8 }}>
                  <div className="row" style={{ alignItems: "flex-start" }}>
                    <div>
                      <strong>{shownStaffName(o.name, o.staffId)}</strong>
                      {renderOtBadges(o)}
                      <div className="small" style={{ marginTop: 4 }}>
                        {o.date} · {o.start}–{o.end} ({o.hours}h) — {o.reason}
                      </div>
                      <div className="small">
                        {tx("Created by")} {o.createdBy}
                        {o.hodBy ? " " + tx("· HOD:") + " " + o.hodBy + " (" + o.hodAt + ")" : ""}
                        {o.hmBy ? " " + tx("· HM:") + " " + o.hmBy + " (" + o.hmAt + ")" : ""}
                      </div>
                      {o.rejectComment && <div className="small" style={{ color: "#b91c1c" }}>{tx("Reject comment:")} {o.rejectComment}</div>}
                    </div>
                    <span className={"pill " + (o.registerVoid ? "p-red" : st.cls)}>{o.registerVoid ? tx("Voided") : st.text}</span>
                  </div>
                  {canCreate && o.status === "approved" && !o.registerVoid && (
                    <div style={{ marginTop: 6 }}>
                      <button className="btn ghost sm" onClick={() => { setAdjustId(adjustId === o.id ? null : o.id); setAdjustHrs(o.hours); setAdjustReason(""); }}>{tx("Correct Approved OT")}</button>
                      {adjustId === o.id && (
                        <div style={{ marginTop: 6 }}>
                          <div className="grid-2">
                            <input className="inp" type="number" step={0.5} min={0.5} max={12} value={adjustHrs} onChange={(e) => setAdjustHrs(Number(e.target.value))} />
                            <input className="inp" placeholder={tx("Audit reason for post-approval correction...")} value={adjustReason} onChange={(e) => setAdjustReason(e.target.value)} />
                          </div>
                          <button className="btn blue sm" style={{ marginTop: 6 }} onClick={() => saveAdjustHours(o.id)}>{tx("Save Correction")}</button>
                        </div>
                      )}
                    </div>
                  )}
                  {isHm && o.hmRule && o.status !== "rejected" && o.status !== "cancelled" && o.hmAck !== "acknowledged" && (
                    <div style={{ marginTop: 8 }}>
                      <div className="row-start">
                        <button className="btn green sm" onClick={() => hmAction(o.id, "ack")}>{tx("Acknowledge")}</button>
                        {!started ? (
                          <button className="btn red sm" onClick={() => setRejectOpen(rejectOpen === o.id ? null : o.id)}>{tx("Reject")}</button>
                        ) : (
                          <span className="small">{tx("OT has started — you can Acknowledge it.")}</span>
                        )}
                      </div>
                      {rejectOpen === o.id && !started && (
                        <div style={{ marginTop: 6 }}>
                          <input
                            className="inp"
                            placeholder={tx("Required comment to reject before OT starts...")}
                            value={rejectText[o.id] || ""}
                            onChange={(e) => setRejectText({ ...rejectText, [o.id]: e.target.value })}
                          />
                          <button
                            className="btn red sm"
                            style={{ marginTop: 6 }}
                            disabled={!(rejectText[o.id] || "").trim()}
                            onClick={() => hmAction(o.id, "reject")}
                          >
                            {tx("Confirm Reject")}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 4: OT REGISTER (Window-Capped Counted Minutes, Edit Clock-In/Out & Void Row) */}
      {canSeeTeamTab && (
        <div className="box" id="ot-register">
          <h3 className="h3">{tx("OT Register (")}{visibleOts.filter((o) => o.status === "approved").length})</h3>
          <div className="small" style={{ marginBottom: 8 }}>
            {tx("Counted OT minutes are strictly capped inside the approved OT window (clocks outside add 0m).")}
            {sa.v33Policy.roundOtTo10 ? " " + tx("10-minute rounding is ON.") + "" : " " + tx("10-minute rounding is OFF.") + ""} {tx("Voided rows remain visible for audit and are excluded from Operational Hours.")}
          </div>
          <div className="row-start" data-testid="ot-register-filters" style={{ flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
            <select className="sel" value={otPersonFilter} onChange={(e) => setOtPersonFilter(e.target.value)}>
              <option value="All">{tx("All staff")}</option>
              {sa.people.map((p) => <option key={p.id} value={p.id}>{displayName(p)}</option>)}
            </select>
            <input className="inp" type="date" value={otFrom} onChange={(e) => setOtFrom(e.target.value)} />
            <input className="inp" type="date" value={otTo} onChange={(e) => setOtTo(e.target.value)} />
            <button className="btn grey sm" onClick={() => {
              setOtFrom(sa.monthLock.periodStart || "");
              setOtTo(sa.monthLock.periodEnd || "");
            }}>{tx("Payroll period")}</button>
            <button className="btn blue sm" onClick={() => { void reloadOtFromServer().catch((err) => { console.error("ot.register_reload_failed", err instanceof Error ? err.message : String(err)); onToast(err instanceof Error ? err.message : tx("Could not reload OT Register.")); }); }}>{tx("Apply filters")}</button>
          </div>
          {visibleOts.filter((o) => o.status === "approved" && (otPersonFilter === "All" || o.staffId === otPersonFilter) && (!otFrom || o.date >= otFrom) && (!otTo || o.date <= otTo)).map((o) => {
            const cMin = o.countedMinutes != null
              ? o.countedMinutes
              : o.otClockIn && o.otClockOut
                ? countedOtMinutes(Math.round(o.hours * 60), o.otClockIn, o.otClockOut, { start: o.start, end: o.end }, sa.v33Policy.roundOtTo10)
                : 0;
            return (
              <div key={o.id} className="box soft" style={{ marginBottom: 8, opacity: o.registerVoid ? 0.72 : 1 }}>
                <div className="row" style={{ alignItems: "flex-start", gap: 6 }}>
                  <div>
                    <strong>{shownStaffName(o.name, o.staffId)}</strong> <span className="pill p-grey">{tx(o.dept)}</span>
                    {o.registerVoid && <span className="pill p-red" style={{ marginLeft: 4 }}>{tx("Voided")}</span>}
                    <div className="small" style={{ marginTop: 3 }}>
                      {o.date} {tx("· Window")} {o.start}–{o.end} ({o.hours}{tx("h) · Clocked:")} {o.otClockIn || "—"}–{o.otClockOut || "—"} · <strong>{tx("Counted:")} {cMin}m</strong>
                    </div>
                    {o.voidReason && <div className="small" style={{ color: "#b91c1c" }}>{tx("Void reason:")} {o.voidReason} {tx("(by")} {o.voidBy})</div>}
                  </div>
                  {canCreate && !o.registerVoid && (
                    <div className="row-start" style={{ gap: 4, flexWrap: "wrap" }}>
                      <button className="btn outline sm" onClick={() => { setRegEditId(regEditId === o.id ? null : o.id); setRegIn(o.otClockIn || o.start); setRegOut(o.otClockOut || o.end); setRegReason(""); }}>{tx("Edit Clock")}</button>
                      <button className="btn red sm" onClick={() => { setVoidId(voidId === o.id ? null : o.id); setVoidReason(""); }}>{tx("Void Row")}</button>
                      {canAdminDeleteOt && <button className="btn red sm" data-testid="ot-admin-delete" onClick={() => { setDeleteId(deleteId === o.id ? null : o.id); setDeleteReason(""); }}>{tx("Delete")}</button>}
                    </div>
                  )}
                </div>
                {regEditId === o.id && (
                  <div style={{ marginTop: 6 }}>
                    <div className="grid-2">
                      <input className="inp" type="time" value={regIn} onChange={(e) => setRegIn(e.target.value)} />
                      <input className="inp" type="time" value={regOut} onChange={(e) => setRegOut(e.target.value)} />
                    </div>
                    <input className="inp" style={{ marginTop: 6 }} placeholder={tx("Required audit reason...")} value={regReason} onChange={(e) => setRegReason(e.target.value)} />
                    <button className="btn blue sm" style={{ marginTop: 6 }} onClick={() => { void saveOtRegisterClock(o.id); }}>{tx("Save Clock Times")}</button>
                  </div>
                )}
                {voidId === o.id && (
                  <div style={{ marginTop: 6 }}>
                    <input className="inp" placeholder={tx("Required reason to void OT row...")} value={voidReason} onChange={(e) => setVoidReason(e.target.value)} />
                    <button className="btn red sm" style={{ marginTop: 6 }} onClick={() => { void voidOtRegisterRow(o.id); }}>{tx("Confirm Void")}</button>
                  </div>
                )}
                {deleteId === o.id && (
                  <div style={{ marginTop: 6 }}>
                    <input className="inp" placeholder={tx("Required reason to delete OT row...")} value={deleteReason} onChange={(e) => setDeleteReason(e.target.value)} />
                    <button className="btn red sm" style={{ marginTop: 6 }} onClick={() => { void deleteOtRegisterRowUi(o.id); }}>{tx("Confirm Delete")}</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function MonthlyRosterTools({ sa, setSa, staff, onToast, targetId }: { sa: StaffAppState; setSa: React.Dispatch<React.SetStateAction<StaffAppState>>; staff: StaffProfile; onToast: (m: string) => void; targetId: string }) {
  const isHm = isEffectiveHm(staff.role, sa);
  const target = sa.people.find((p) => p.id === targetId);
  const readOnly = Boolean(target && !isHm && staff.role !== "hr" && !isAdminLikeRole(staff.role) && target.dept !== staff.dept);
  const [shiftLbl, setShiftLbl] = useState("HK 08:00–17:00");
  const [kind, setKind] = useState<"work" | "off" | "rest">("work");
  const [pattern, setPattern] = useState("WWWWWRO");
  const [defDept, setDefDept] = useState<DeptName>(staff.dept);
  const [defShift, setDefShift] = useState(sa.deptDefaultShifts[staff.dept] || "08:00–17:00");
  const deptStaff = sa.people.filter((p) => p.active !== false && p.dept === (target?.dept || staff.dept) && p.role !== "admin" && p.role !== "superuser");
  const [selectedStaffIds, setSelectedStaffIds] = useState<string[]>(() => (targetId ? [targetId] : []));
  const [bulkFrom, setBulkFrom] = useState(() => (sa.roster[targetId] || [])[0]?.date || klDateOffset(0));
  const [bulkTo, setBulkTo] = useState(() => {
    const loaded = sa.roster[targetId] || [];
    return loaded[loaded.length - 1]?.date || klDateOffset(0);
  });
  const [weekdays, setWeekdays] = useState<number[]>([1, 2, 3, 4, 5, 6, 7]);
  const [copyScope, setCopyScope] = useState<"person" | "team">("person");
  const [targetWeekStart, setTargetWeekStart] = useState(() => {
    const today = klDateOffset(0);
    const dow = (new Date(today + "T00:00:00+08:00").getDay() + 6) % 7;
    return klDateOffset(-dow);
  });
  const days = sa.roster[targetId] || [];
  const draftCount = Object.values(sa.roster).flat().filter((d) => d.draft).length;
  const liveRoster = isLiveServerMode();
  const rosterMonth = (days[0]?.date || klDateOffset(0)).slice(0, 7);

  const refreshLiveRoster = async () => {
    const eff = await apiGetEffectiveRoster(rosterMonth);
    const next = effectiveRosterToClient(eff.staff);
    setSa((prev) => ({ ...prev, roster: { ...prev.roster, ...next } }));
  };

  const shiftCodeFromLabel = (label: string): string | undefined => {
    const text = label.trim();
    const defs = sa.adminCfg.shiftDefs;
    const byCode = defs.find((d) => d.code.toLowerCase() === text.toLowerCase() || text.toLowerCase().startsWith(d.code.toLowerCase() + " "));
    if (byCode) return byCode.code;
    const tm = text.match(/(\d{2}:\d{2})\s*[–-]\s*(\d{2}:\d{2})/);
    if (tm) {
      const dept = target?.dept;
      const matches = defs.filter((d) => d.start === tm[1] && d.end === tm[2]);
      const sameDept = matches.find((d) => d.dept === dept);
      if (sameDept) return sameDept.code;
      if (matches[0]) return matches[0].code;
    }
    return target?.defaultShiftCode && defs.some((d) => d.code === target.defaultShiftCode) ? target.defaultShiftCode : undefined;
  };

  const dayTypeOf = (k: "work" | "off" | "rest"): "W" | "R" => (k === "work" ? "W" : "R");

  const persistDraft = async (uid: string, entries: Record<string, { dayType: "W" | "R" | "PH"; shiftCode?: string }>, okMsg: string) => {
    try {
      await apiSaveRosterDraft({ uid, yearMonth: rosterMonth, days: entries });
      await refreshLiveRoster();
      onToast(okMsg);
    } catch (err) {
      onToast("Could not save roster draft: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  const canMutate = () => {
    if (readOnly) {
      onToast("Blocked: Cross-department roster is read-only for " + staff.dept + " HOD.");
      return false;
    }
    if (sa.monthLock.locked) {
      onToast("Month Lock active (" + sa.monthLock.period + "): cannot edit locked roster period.");
      return false;
    }
    return true;
  };

  const isoWeekday = (date: string) => {
    const dow = new Date(date + "T00:00:00+08:00").getDay();
    return dow === 0 ? 7 : dow;
  };

  const selectedDates = () => {
    const out: string[] = [];
    if (!bulkFrom || !bulkTo || bulkFrom > bulkTo) return out;
    let cursor = bulkFrom;
    while (cursor <= bulkTo) {
      if (weekdays.includes(isoWeekday(cursor))) out.push(cursor);
      cursor = addIsoDays(cursor, 1);
    }
    return out;
  };

  const bulkAssign = () => {
    if (!canMutate()) return;
    const uids = selectedStaffIds.filter(Boolean);
    const dates = selectedDates();
    if (uids.length === 0) {
      onToast("Select at least one staff member for Bulk Assign.");
      return;
    }
    if (dates.length === 0) {
      onToast("Select a date range and at least one weekday for Bulk Assign.");
      return;
    }
    if (liveRoster) {
      const code = kind === "work" ? shiftCodeFromLabel(shiftLbl) : undefined;
      void (async () => {
        try {
          const byMonth = new Map<string, string[]>();
          for (const date of dates) {
            const ym = date.slice(0, 7);
            const bucket = byMonth.get(ym) ?? [];
            bucket.push(date);
            byMonth.set(ym, bucket);
          }
          let updated = 0;
          for (const [yearMonth, monthDates] of byMonth.entries()) {
            const res = await apiBulkAssignRoster({
              uids,
              yearMonth,
              dates: monthDates,
              dayType: dayTypeOf(kind),
              ...(code ? { shiftCode: code } : {}),
            });
            updated += Number(res.updatedCount || 0);
          }
          await refreshLiveRoster();
          onToast("Bulk assigned roster days as Draft for " + updated + " staff — tap Publish Roster to finalize.");
        } catch (err) {
          onToast("Could not bulk assign roster: " + (err instanceof Error ? err.message : String(err)));
        }
      })();
      return;
    }
    setSa((prev) => {
      const nextRoster = { ...prev.roster };
      for (const uid of uids) {
        nextRoster[uid] = (prev.roster[uid] || []).map((d) =>
          d.kind === "leave" || !dates.includes(d.date)
            ? d
            : {
                ...d,
                publishedKind: d.publishedKind ?? d.kind,
                publishedShift: d.publishedShift ?? d.shift,
                kind,
                shift: kind === "work" ? shiftLbl : kind === "rest" ? "Rest Day" : "Off",
                draft: true,
              }
        );
      }
      return {
        ...prev,
        roster: nextRoster,
        auditLogs: [
          { id: "aud-" + Date.now(), module: "Attendance", action: "Roster Bulk Assign (Draft)", detail: "Bulk assigned " + kind + " (" + shiftLbl + ") as Draft", by: staff.shortLabel, dept: staff.dept, at: nowShortTime() },
          ...prev.auditLogs,
        ],
      };
    });
    onToast("Bulk assigned roster days as Draft — tap Publish Roster to finalize.");
  };

  const copyLastWeek = () => {
    if (!canMutate()) return;
    const uids = copyScope === "team" ? deptStaff.map((p) => p.id) : [targetId];
    if (uids.length === 0) {
      onToast("No staff selected to copy last week.");
      return;
    }
    if (liveRoster) {
      void (async () => {
        try {
          const res = await apiCopyLastWeekRoster({ uids, targetWeekStart });
          await refreshLiveRoster();
          onToast("Copied last week onto " + targetWeekStart + " for " + res.copiedStaff + " staff as Draft.");
        } catch (err) {
          onToast("Could not copy last week: " + (err instanceof Error ? err.message : String(err)));
        }
      })();
      return;
    }
    setSa((prev) => {
      const nextRoster = { ...prev.roster };
      for (const uid of uids) {
        const list = [...(prev.roster[uid] || [])];
        for (let i = 0; i < 7; i += 1) {
          const targetDate = addIsoDays(targetWeekStart, i);
          const sourceDate = addIsoDays(targetDate, -7);
          const src = list.find((d) => d.date === sourceDate);
          const idx = list.findIndex((d) => d.date === targetDate);
          if (!src || idx < 0 || list[idx].kind === "leave") continue;
          list[idx] = {
            ...list[idx],
            publishedKind: list[idx].publishedKind ?? list[idx].kind,
            publishedShift: list[idx].publishedShift ?? list[idx].shift,
            kind: src.kind === "leave" ? "work" : src.kind,
            shift: src.kind === "leave" ? (sa.people.find((p) => p.id === uid)?.defaultShift || "08:00–17:00") : src.shift,
            draft: true,
          };
        }
        nextRoster[uid] = list;
      }
      return {
        ...prev,
        roster: nextRoster,
        auditLogs: [
          { id: "aud-" + Date.now(), module: "Attendance", action: "Roster Copy Last Week (Draft)", detail: "Copied previous week onto " + targetWeekStart + " as Draft", by: staff.shortLabel, dept: staff.dept, at: nowShortTime() },
          ...prev.auditLogs,
        ],
      };
    });
    onToast("Copied last week's shifts onto the selected week as Draft.");
  };

  const applyPattern = () => {
    if (!canMutate()) return;
    if (liveRoster) {
      const clean = pattern.toUpperCase().replace(/[^WRO]/g, "") || "WWWWWRO";
      const code = shiftCodeFromLabel(target?.defaultShiftCode || "") || target?.defaultShiftCode || undefined;
      const entries: Record<string, { dayType: "W" | "R" | "PH"; shiftCode?: string }> = {};
      days.forEach((d) => {
        if (d.kind === "leave" || d.statusCode === "NS") return;
        const dow = (new Date(d.date + "T00:00:00+08:00").getDay() + 6) % 7;
        const ch = clean[dow % clean.length];
        const work = !(ch === "R" || ch === "O");
        entries[d.date] = { dayType: work ? "W" : "R", ...(work && code ? { shiftCode: code } : {}) };
      });
      void persistDraft(targetId, entries, "Applied shift pattern " + clean + " as Draft.");
      return;
    }
    const clean = pattern.toUpperCase().replace(/[^WRO]/g, "") || "WWWWWRO";
    const baseShift = sa.deptDefaultShifts[target?.dept || staff.dept] || "08:00–17:00";
    setSa((prev) => ({
      ...prev,
      roster: {
        ...prev.roster,
        [targetId]: (prev.roster[targetId] || []).map((d, idx) => {
          if (d.kind === "leave") return d;
          const ch = clean[idx % clean.length];
          const k = ch === "R" ? "rest" : ch === "O" ? "off" : "work";
          return {
            ...d,
            publishedKind: d.publishedKind ?? d.kind,
            publishedShift: d.publishedShift ?? d.shift,
            kind: k,
            shift: k === "work" ? baseShift : k === "rest" ? "Rest Day" : "Off",
            draft: true,
          };
        }),
      },
      people: prev.people.map((p) => (p.id === targetId ? { ...p, shiftPattern: clean } : p)),
      auditLogs: [
        { id: "aud-" + Date.now(), module: "Attendance", action: "Shift Pattern Applied", detail: "Applied pattern " + clean + " as Draft", by: staff.shortLabel, dept: staff.dept, at: nowShortTime() },
        ...prev.auditLogs,
      ],
    }));
    onToast("Applied shift pattern " + clean + " as Draft.");
  };

  const publishRoster = () => {
    if (!canMutate()) return;
    if (liveRoster) {
      const uids = Object.entries(sa.roster).filter(([, arr]) => arr.some((d) => d.draft)).map(([uid]) => uid);
      const targets = uids.length > 0 ? uids : [targetId];
      void (async () => {
        try {
          const res = await apiPublishRoster({ uids: targets, yearMonth: rosterMonth });
          await refreshLiveRoster();
          onToast("Published Monthly Roster live to staff (" + res.publishedCount + " staff).");
        } catch (err) {
          onToast("Could not publish roster: " + (err instanceof Error ? err.message : String(err)));
        }
      })();
      return;
    }
    setSa((prev) => ({
      ...prev,
      roster: Object.fromEntries(
        Object.entries(prev.roster).map(([uid, arr]) => [
          uid,
          arr.map((d) => ({ ...d, draft: false, publishedKind: d.kind, publishedShift: d.shift })),
        ])
      ),
      auditLogs: [
        { id: "aud-" + Date.now(), module: "Attendance", action: "Monthly Roster Published", detail: "Published " + draftCount + " draft roster day(s) live to staff", by: staff.shortLabel, dept: staff.dept, at: nowShortTime() },
        ...prev.auditLogs,
      ],
    }));
    onToast("Published Monthly Roster live to all staff.");
  };

  const saveDeptDefault = () => {
    if (readOnly && defDept !== staff.dept) {
      onToast("Blocked: HOD can only update default shift for " + staff.dept + ".");
      return;
    }
    setSa((prev) => ({
      ...prev,
      deptDefaultShifts: { ...prev.deptDefaultShifts, [defDept]: defShift },
      auditLogs: [
        { id: "aud-" + Date.now(), module: "Admin", action: "Department Default Shift Updated", detail: defDept + " → " + defShift, by: staff.shortLabel, dept: staff.dept, at: nowShortTime() },
        ...prev.auditLogs,
      ],
    }));
    onToast("Saved default shift for " + defDept + ": " + defShift);
  };

  return (
    <div className="box soft" style={{ marginTop: 12 }}>
      <div className="row" style={{ marginBottom: 8, flexWrap: "wrap", gap: 6 }}>
        <div>
          <strong>{tx("Monthly Roster Assignment Tools")}</strong>
          <div className="small">
            {days.length} {tx("days loaded ·")} {draftCount > 0 ? draftCount + " " + tx("unpublished Draft day(s)") + "" : tx("All published")}
            {readOnly && " " + tx("· Read-only (other department)") + ""}
          </div>
        </div>
        <button className="btn green sm" disabled={readOnly || sa.monthLock.locked} onClick={publishRoster}>{tx("Publish Roster")}</button>
      </div>
      <div className="grid-2">
        <div>
          <label className="small" style={{ fontWeight: 700 }}>{tx("Bulk Assign Kind")}</label>
          <select className="sel" value={kind} onChange={(e) => setKind(e.target.value as "work" | "off" | "rest")}>
            <option value="work">{tx("Working Shift")}</option>
            <option value="off">{tx("Off Day")}</option>
            <option value="rest">{tx("Rest Day")}</option>
          </select>
        </div>
        <div>
          <label className="small" style={{ fontWeight: 700 }}>{tx("Shift Label")}</label>
          <input className="inp" value={shiftLbl} onChange={(e) => setShiftLbl(e.target.value)} />
        </div>
      </div>
      <div data-testid="bulk-assign-staff" style={{ marginTop: 8 }}>
        <div className="row" style={{ marginBottom: 4 }}>
          <label className="small" style={{ fontWeight: 700 }}>{tx("Select staff")}</label>
          <button type="button" className="btn outline sm" data-testid="bulk-assign-select-all" onClick={() => setSelectedStaffIds(deptStaff.map((p) => p.id))}>{tx("Select All in department")}</button>
        </div>
        <div className="row-start" style={{ flexWrap: "wrap", gap: 6 }}>
          {deptStaff.map((p) => (
            <label key={p.id} className="row-start small">
              <input
                type="checkbox"
                checked={selectedStaffIds.includes(p.id)}
                onChange={(e) => setSelectedStaffIds((prev) => e.target.checked ? [...prev, p.id] : prev.filter((id) => id !== p.id))}
              />
              <span>{displayName(p)}</span>
            </label>
          ))}
        </div>
      </div>
      <div className="grid-2" style={{ marginTop: 8 }}>
        <div>
          <label className="small" style={{ fontWeight: 700 }}>{tx("From date")}</label>
          <input className="inp" type="date" data-testid="bulk-assign-from" value={bulkFrom} onChange={(e) => setBulkFrom(e.target.value)} />
        </div>
        <div>
          <label className="small" style={{ fontWeight: 700 }}>{tx("To date")}</label>
          <input className="inp" type="date" data-testid="bulk-assign-to" value={bulkTo} onChange={(e) => setBulkTo(e.target.value)} />
        </div>
      </div>
      <div data-testid="bulk-assign-weekdays" className="row-start" style={{ marginTop: 8, flexWrap: "wrap", gap: 6 }}>
        {([[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [7, "Sun"]] as const).map(([n, label]) => (
          <label key={n} className="row-start small">
            <input
              type="checkbox"
              checked={weekdays.includes(n)}
              onChange={(e) => setWeekdays((prev) => e.target.checked ? [...prev, n] : prev.filter((d) => d !== n))}
            />
            <span>{tx(label)}</span>
          </label>
        ))}
      </div>
      <div className="grid-2" style={{ marginTop: 8 }}>
        <div>
          <label className="small" style={{ fontWeight: 700 }}>{tx("Copy for")}</label>
          <select className="sel" data-testid="copy-last-week-scope" value={copyScope} onChange={(e) => setCopyScope(e.target.value as "person" | "team")}>
            <option value="person">{tx("Selected person")}</option>
            <option value="team">{tx("Entire department team")}</option>
          </select>
        </div>
        <div>
          <label className="small" style={{ fontWeight: 700 }}>{tx("Target week")}</label>
          <input className="inp" type="date" data-testid="copy-last-week-start" value={targetWeekStart} onChange={(e) => setTargetWeekStart(e.target.value)} />
        </div>
      </div>
      <div className="row-start" style={{ marginTop: 8, gap: 6, flexWrap: "wrap" }}>
        <button className="btn blue sm" data-testid="bulk-assign-submit" onClick={bulkAssign}>{tx("Bulk Assign")}</button>
        <button className="btn outline sm" data-testid="copy-last-week-submit" onClick={copyLastWeek}>{tx("Copy Last Week")}</button>
      </div>
      <div className="grid-2" style={{ marginTop: 10 }}>
        <div>
          <label className="small" style={{ fontWeight: 700 }}>{tx("Per-Staff Shift Pattern (W/R/O)")}</label>
          <input className="inp" value={pattern} onChange={(e) => setPattern(e.target.value)} placeholder={tx("WWWWWRO")} />
        </div>
        <div style={{ display: "flex", alignItems: "flex-end" }}>
          <button className="btn outline full" onClick={applyPattern}>{tx("Apply Pattern")}</button>
        </div>
      </div>
      <div className="grid-2" style={{ marginTop: 10 }}>
        <div>
          <label className="small" style={{ fontWeight: 700 }}>{tx("Department Default Shift")}</label>
          <select
            className="sel"
            value={defDept}
            onChange={(e) => {
              const v = e.target.value as DeptName;
              setDefDept(v);
              setDefShift(sa.deptDefaultShifts[v] || "08:00–17:00");
            }}
          >
            {(["Housekeeping", "Front Office", "Maintenance", "Admin & Finance"] as DeptName[]).map((d) => (
              <option key={d} value={d}>{tx(d)}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="small" style={{ fontWeight: 700 }}>{tx("Default Hours")}</label>
          <div className="row-start" style={{ gap: 4 }}>
            <input className="inp" value={defShift} onChange={(e) => setDefShift(e.target.value)} />
            <button className="btn ghost sm" onClick={saveDeptDefault}>{tx("Save")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function LiveAndRegisterTab({ sa, setSa, staff, onToast, mode }: P & { mode: "live" | "register" }) {
  const isHm = isEffectiveHm(staff.role, sa);
  const isHod = isDeptHod(staff.role);
  const isSup = staff.role === "supervisor";
  const canEdit = canEditRegister(staff.role, sa);
  const lockedToDept = isSup || (isHod && !isHm);
  const ownDept = isSup ? "Housekeeping" : staff.dept;
  const [deptFilter, setDeptFilter] = useState<string>(lockedToDept ? ownDept : "All");
  useEffect(() => {
    if (lockedToDept) setDeptFilter(ownDept);
  }, [lockedToDept, ownDept, staff.role]);
  const activeDept = lockedToDept ? ownDept : deptFilter;
  const deptChoices = lockedToDept ? [ownDept] : ["All", "Housekeeping", "Front Office", "Maintenance", "Admin & Finance"];
  const canSeeFlaggedFilter = isHod || isHm || staff.role === "hr" || isAdminLikeRole(staff.role);
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [lockPeriodKey, setLockPeriodKey] = useState(() => payrollMonthForDate(isLiveServerMode() ? klDateOffset(0) : "2026-12-20", sa.salaryCutoff).key);
  const [unlockReason, setUnlockReason] = useState("");
  const rows = sa.people.filter((p) => (p.role === "admin" && staff.role !== "admin" ? false : activeDept === "All" || p.dept === activeDept)).filter((p) => !flaggedOnly || p.gpsFlagged || p.reviewRequired);
  const overdueMin = sa.v33Policy.overdueMinutes;
  const isOverdue = (p: AttPerson) => {
    if (!p.clockIn || p.clockOut || p.shiftType !== "day") return false;
    const m = p.shift.match(/(\d{2}):(\d{2})\s*[–-]\s*(\d{2}):(\d{2})/);
    return m ? 1080 - (Number(m[3]) * 60 + Number(m[4])) > overdueMin : false;
  };
  const [editId, setEditId] = useState<string | null>(null);
  const [editIn, setEditIn] = useState("08:00");
  const [editOut, setEditOut] = useState("16:30");
  const [editReason, setEditReason] = useState("");
  const [drillId, setDrillId] = useState(() => (isLiveServerMode() ? "" : "att-0008"));
  const todayRegister = isLiveServerMode() ? klDateOffset(0) : "2026-12-20";
  const [registerDate, setRegisterDate] = useState(todayRegister);
  const [registerPeriod, setRegisterPeriod] = useState(() => payrollMonthForDate(todayRegister, sa.salaryCutoff).key);
  const [excuseReason, setExcuseReason] = useState("");
  const [excuseId, setExcuseId] = useState<string | null>(null);

  const mergeLedger = (ledger: Record<string, unknown>) => {
    const uid = String(ledger.uid || "");
    const date = String(ledger.work_date || registerDate);
    const lateMin = Number(ledger.late_minutes || 0);
    const excused = Number(ledger.excused || 0) === 1;
    setSa((prev) => ({
      ...prev,
      people: prev.people.map((x) => (x.id === uid && date === todayRegister ? { ...x, clockIn: ledger.clock_in_time ? String(ledger.clock_in_time) : x.clockIn, clockOut: ledger.clock_out_time ? String(ledger.clock_out_time) : x.clockOut, status: lateMin > 0 && !excused ? "Late" : ledger.clock_in_time ? "Present" : x.status, lateMin: lateMin > 0 && !excused ? lateMin : undefined } : x)),
      dailyLedger: [
        ...(prev.dailyLedger || []).filter((x) => !(x.staffId === uid && x.date === date)),
        {
          id: String(ledger.id || uid + "-" + date),
          staffId: uid,
          date,
          clockIn: ledger.clock_in_time ? String(ledger.clock_in_time) : undefined,
          clockOut: ledger.clock_out_time ? String(ledger.clock_out_time) : undefined,
          status: (lateMin > 0 && !excused ? "Late" : ledger.clock_in_time ? "Present" : "Absent") as "Present" | "Late" | "Absent",
          lateMin,
          workedMin: Math.round(Number(ledger.normal_shift_hours || 0) * 60),
          autoBreakMin: 60,
        },
      ],
    }));
  };

  const persistRegisterCorrection = async (uid: string, patch: { clockIn?: string; clockOut?: string; markPresent?: boolean; excuseLate?: boolean; reason: string }) => {
    if (!patch.reason.trim()) {
      onToast("An audit reason is required.");
      return false;
    }
    if (isLiveServerMode()) {
      try {
        const res = await apiCorrectAttendance({ uid, workDate: registerDate, clockIn: patch.clockIn, clockOut: patch.clockOut, markPresent: patch.markPresent, excuseLate: patch.excuseLate, reason: patch.reason.trim() });
        if (!res?.ledger) throw new Error("Server did not return the corrected attendance row.");
        mergeLedger(res.ledger);
        const refreshed = await apiGetRegisterReport(uid, registerPeriod);
        const entries = Array.isArray(refreshed.ledgers) ? refreshed.ledgers : Array.isArray(refreshed.entries) ? refreshed.entries : [];
        if (entries.length === 0) console.error("register.refresh_empty", uid, registerPeriod);
        setSa((prev) => ({
          ...prev,
          dailyLedger: [
            ...(prev.dailyLedger || []).filter((x) => x.staffId !== uid),
            ...entries.map((r) => ({
              id: String(r.id || uid + "-" + r.work_date),
              staffId: uid,
              date: String(r.work_date || ""),
              clockIn: r.clock_in_time ? String(r.clock_in_time) : undefined,
              clockOut: r.clock_out_time ? String(r.clock_out_time) : undefined,
              status: (Number(r.late_minutes || 0) > 0 && Number(r.excused || 0) !== 1 ? "Late" : r.clock_in_time ? "Present" : "Absent") as "Present" | "Late" | "Absent",
              lateMin: Number(r.late_minutes || 0),
              workedMin: Math.round(Number(r.normal_shift_hours || 0) * 60),
              autoBreakMin: 60,
            })),
          ],
        }));
      } catch (err) {
        console.error("attendance.correct_failed", err instanceof Error ? err.message : String(err));
        onToast(err instanceof Error ? err.message : "Could not save attendance correction.");
        return false;
      }
    }
    return true;
  };

  useEffect(() => {
    if (mode !== "register" || !isLiveServerMode() || !drillId) return;
    let cancelled = false;
    apiGetRegisterReport(drillId, registerPeriod).then((res) => {
      if (cancelled) return;
      const entries = Array.isArray(res.ledgers) ? res.ledgers : Array.isArray(res.entries) ? res.entries : [];
      setSa((prev) => ({
        ...prev,
        dailyLedger: [
          ...(prev.dailyLedger || []).filter((x) => x.staffId !== drillId),
          ...entries.map((r) => ({
            id: String(r.id || drillId + "-" + r.work_date),
            staffId: drillId,
            date: String(r.work_date || ""),
            clockIn: r.clock_in_time ? String(r.clock_in_time) : undefined,
            clockOut: r.clock_out_time ? String(r.clock_out_time) : undefined,
            status: (Number(r.late_minutes || 0) > 0 && Number(r.excused || 0) !== 1 ? "Late" : r.clock_in_time ? "Present" : "Absent") as "Present" | "Late" | "Absent",
            lateMin: Number(r.late_minutes || 0),
            workedMin: Math.round(Number(r.normal_shift_hours || 0) * 60),
            autoBreakMin: 60,
          })),
        ],
      }));
    }).catch((err) => {
      console.error("register.drilldown_failed", err instanceof Error ? err.message : String(err));
      onToast(err instanceof Error ? err.message : "Could not load attendance register history.");
    });
    return () => { cancelled = true; };
  }, [mode, drillId, registerPeriod]);

  const toggleMonthLock = async () => {
    if (!isHm && staff.role !== "hr" && !isAdminLikeRole(staff.role)) return;
    const periodKey = lockPeriodKey || (sa.monthLock.periodEnd || sa.monthLock.periodStart || klDateOffset(0)).slice(0, 7);
    if (sa.monthLock.locked && !unlockReason.trim()) {
      onToast("Unlock reason is required.");
      return;
    }
    if (isLiveServerMode()) {
      try {
        if (sa.monthLock.locked) {
          await apiMonthUnlock(periodKey, unlockReason.trim());
        } else {
          await apiMonthLock(periodKey, sa.monthLock.period);
        }
      } catch (err) {
        onToast(err instanceof Error ? err.message : "Failed to update Month Lock on server.");
        return;
      }
    }
    const ts = nowShortTime();
    setSa((prev) => ({
      ...prev,
      monthLock: { ...prev.monthLock, locked: !prev.monthLock.locked, lockedBy: staff.shortLabel, lockedAt: ts },
      auditLogs: [
        {
          id: "au-" + Date.now(),
          module: "Attendance",
          action: prev.monthLock.locked ? "Month Lock Unlocked" : "Month Lock Enabled (Day " + prev.monthLock.lockDay + ")",
          detail: prev.monthLock.period + " — freezes Attendance/OT/operational hours only; HK logs stay editable",
          by: displayName(staff),
          dept: staff.dept,
          at: ts,
        },
        ...prev.auditLogs,
      ],
    }));
    onToast(sa.monthLock.locked ? "Month Lock unlocked by " + staff.shortLabel : "Month Lock ON (Day " + sa.monthLock.lockDay + ") — Attendance/OT/Operational Hours frozen; HK logs stay editable");
  };

  if (mode === "register" && isSup) {
    return (
      <div className="box red">
        <h3 className="h3">{tx("Attendance Register Restricted")}</h3>
        <div className="small">{tx("HK Supervisor has read-only access to the Live Board for Shift Builder and is strictly blocked from Attendance Register edits.")}</div>
      </div>
    );
  }

  return (
    <div>
      {mode === "register" && (
        <div className={"box " + (sa.monthLock.locked ? "amber" : "soft")}>
          <div className="row">
            <div>
              <strong>{tx("Month Lock (Day")} {sa.monthLock.lockDay}) · {sa.monthLock.period}</strong>
              <div className="small">
                {sa.monthLock.locked
                  ? "" + tx("LOCKED by") + " " + (sa.monthLock.lockedBy || tx("HM")) + " " + tx("— freezes Attendance, OT & Operational Hours only. HK room/linen store logs remain editable.") + ""
                  : tx("Open period — Attendance Register & OT records editable by authorized managers.")}
              </div>
            </div>
            {(isHm || staff.role === "hr" || isAdminLikeRole(staff.role)) && (
              <div className="row-start" style={{ flexWrap: "wrap", gap: 6 }}>
                {(staff.role === "hr" || isAdminLikeRole(staff.role)) && (
                  <input className="inp" type="month" data-testid="month-lock-period" value={lockPeriodKey} onChange={(e) => {
                    const next = e.target.value;
                    setLockPeriodKey(next);
                    if (!isLiveServerMode()) return;
                    void apiListMonthLocks().then((res) => {
                      const hit = (res.locks || []).find((l) => l.periodKey === next);
                      setSa((prev) => ({ ...prev, monthLock: { ...prev.monthLock, locked: Boolean(hit), period: next, lockedBy: hit?.lockedBy, lockedAt: hit?.lockedAt } }));
                    }).catch((err) => {
                      console.error("month_lock.list_failed", err instanceof Error ? err.message : String(err));
                      onToast(err instanceof Error ? err.message : "Could not load month locks.");
                    });
                  }} />
                )}
                {sa.monthLock.locked && (
                  <input className="inp" data-testid="month-unlock-reason" placeholder={tx("Unlock reason")} value={unlockReason} onChange={(e) => setUnlockReason(e.target.value)} />
                )}
                <button
                  className="btn outline sm"
                  disabled={sa.monthLock.locked}
                  onClick={() => {
                    const ts = nowShortTime();
                    let closed = 0;
                    setSa((prev) => ({
                      ...prev,
                      people: prev.people.map((p) => (p.clockIn && !p.clockOut && p.shiftType === "night" ? ((closed += 1), { ...p, clockOut: "08:00 AM (Auto)" }) : p)),
                      auditLogs: [
                        { id: "au-auto-" + Date.now(), module: "Attendance", action: "Auto-Close Forgotten Punches", detail: "Closed stale overnight punch(es) at shift end", by: displayName(staff), dept: staff.dept, at: ts },
                        ...prev.auditLogs,
                      ],
                    }));
                    onToast("Auto-closed " + closed + " forgotten overnight punch(es) by " + staff.shortLabel);
                  }}
                >
                  {tx("Auto-Close Forgotten Punches")}
                </button>
                <button className={"btn sm " + (sa.monthLock.locked ? "grey" : "amber")} onClick={toggleMonthLock}>
                  {sa.monthLock.locked ? tx("Unlock Period") : tx("Lock Month") + " (" + tx("Day") + " " + sa.monthLock.lockDay + ")"}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="box">
        <div className="row" style={{ marginBottom: 8, flexWrap: "wrap", gap: 6 }}>
          <div>
            <h3 className="h3" style={{ marginBottom: 2 }}>{mode === "live" ? tx("Live Attendance Board") : tx("Attendance Register")}</h3>
            {mode === "register" && (
              <div className="row-start" style={{ flexWrap: "wrap", gap: 6, marginTop: 6 }}>
                <input className="inp" type="date" data-testid="register-date" value={registerDate} onChange={(e) => { setRegisterDate(e.target.value); setRegisterPeriod(payrollMonthForDate(e.target.value, sa.salaryCutoff).key); }} />
              </div>
            )}
            <div className="small">
              {isSup
                ? tx("Read-only HK Live Board for Shift Builder.")
                : isHod && !isHm
                  ? "" + tx("HOD can read all departments' Live Board; edits stay scoped to") + " " + staff.dept + "."
                  : tx("All 4 departments synced live with Shift Builder & Operational Hours.")}
            </div>
          </div>
          <div className="row-start" style={{ flexWrap: "wrap" }}>
            {deptChoices.map((d) => (
              <button key={d} className={"btn sm " + (activeDept === d ? "blue" : "grey")} onClick={() => setDeptFilter(d)}>{d}</button>
            ))}
            {mode === "register" && canSeeFlaggedFilter && (
              <button type="button" className={"btn sm " + (flaggedOnly ? "amber" : "grey")} data-testid="flagged-punches-only" onClick={() => setFlaggedOnly((v) => !v)}>{tx("Flagged punches only")}</button>
            )}
          </div>
        </div>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>{tx("Staff")}</th>
                <th>{tx("Dept")}</th>
                <th>{tx("Shift")}</th>
                <th>{tx("In / Out")}</th>
                <th>{tx("Status")}</th>
                {mode === "register" && canEdit && <th>{tx("Action")}</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const canRowEdit = mode === "register" && canEdit && !sa.monthLock.locked && (isHm || staff.role === "hr" || isAdminLikeRole(staff.role) || p.dept === staff.dept);
                return (
                  <tr key={p.id}>
                    <td><strong>{displayName(p)}</strong></td>
                    <td>{tx(p.dept)}</td>
                    <td>{p.shift}</td>
                    <td>{p.clockIn || "—"}{p.clockOut ? " → " + p.clockOut : ""}</td>
                    <td>
                      <span className={"pill " + (p.status === "Present" ? "p-green" : p.status === "Late" ? "p-amber" : p.status === "Off" ? "p-grey" : "p-red")}>
                        {tx(p.status)}{p.lateMin ? " +" + p.lateMin + "m" : ""}
                      </span>
                      {p.earlyOutMin ? <span className="pill p-purple" style={{ marginLeft: 4 }}>{tx("Early-Out")} {p.earlyOutMin}m</span> : null}
                      {mode === "live" && isOverdue(p) ? <span className="pill p-red" style={{ marginLeft: 4 }}>{tx("Overdue (>")}{overdueMin}m)</span> : null}
                      {mode === "live" && (p.gpsFlagged || p.reviewRequired) ? <span className="pill p-amber" data-testid={"check-punch-" + p.id} style={{ marginLeft: 4 }}>{tx("Check punch")}</span> : null}
                    </td>
                    {mode === "register" && canEdit && (
                      <td>
                        {canRowEdit ? (
                          <div className="row-start" style={{ gap: 4, flexWrap: "wrap" }}>
                            <button className="btn ghost sm" onClick={() => { setEditId(editId === p.id ? null : p.id); setEditIn("08:00"); setEditOut("16:25"); setEditReason(""); }}>{tx("Edit Clock")}</button>
                            <button
                              className="btn outline sm"
                              onClick={() => {
                                const day = registerDate;
                                const lv = sa.leaves.find((l) => l.staffId === p.id && l.status === "Approved" && l.from <= day && l.to >= day);
                                if (lv || p.status === "Leave" || p.status === "Emergency Leave") {
                                  onToast("Blocked: " + displayName(p) + " has an Approved " + (lv?.type || p.status) + " record for " + day + ". Cancel or amend the Leave in Leave Application and Status first so entitlements stay accurate.");
                                  return;
                                }
                                if (p.status === "Off" || p.shift === "Off") {
                                  onToast("Blocked: " + displayName(p) + " is scheduled Off today. Assign a shift or OT first before marking Present.");
                                  return;
                                }
                                const reason = window.prompt(tx("Required audit reason for clock edit...")) || "";
                                void persistRegisterCorrection(p.id, { markPresent: true, reason }).then((ok) => {
                                  if (!ok) return;
                                  if (!isLiveServerMode()) {
                                    setSa((prev) => ({
                                      ...prev,
                                      people: prev.people.map((x) => (x.id === p.id ? { ...x, status: "Present", lateMin: undefined } : x)),
                                    }));
                                  }
                                  onToast("Updated Register for " + displayName(p) + " by " + staff.shortLabel);
                                });
                              }}
                            >
                              {tx("Mark Present")}
                            </button>
                            <button className="btn outline sm" onClick={() => { setExcuseId(excuseId === p.id ? null : p.id); setExcuseReason(""); }}>{tx("Excuse Late")}</button>
                          </div>
                        ) : (
                          <span className="small">{sa.monthLock.locked ? tx("Locked") : tx("Read-only")}</span>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {mode === "register" && excuseId && (
          <div className="box soft" style={{ marginTop: 10 }}>
            <strong>{tx("Excuse Late")}</strong>
            <input className="inp" style={{ marginTop: 6 }} placeholder={tx("Required audit reason for clock edit...")} value={excuseReason} onChange={(e) => setExcuseReason(e.target.value)} />
            <button className="btn blue sm" style={{ marginTop: 6 }} onClick={() => {
              void persistRegisterCorrection(excuseId, { excuseLate: true, reason: excuseReason }).then((ok) => {
                if (!ok) return;
                setExcuseId(null);
                onToast(tx("Late arrival excused."));
              });
            }}>{tx("Confirm Excuse Late")}</button>
          </div>
        )}

        {mode === "register" && editId && (() => {
          const target = rows.find((x) => x.id === editId);
          if (!target) return null;
          return (
            <div className="box soft" style={{ marginTop: 10 }}>
              <strong>{tx("Edit Actual Clock-In / Clock-Out ·")} {displayName(target)}</strong>
              <div className="grid-2" style={{ marginTop: 6 }}>
                <input className="inp" type="time" value={editIn} onChange={(e) => setEditIn(e.target.value)} />
                <input className="inp" type="time" value={editOut} onChange={(e) => setEditOut(e.target.value)} />
              </div>
              <input className="inp" style={{ marginTop: 6 }} placeholder={tx("Required audit reason for clock edit...")} value={editReason} onChange={(e) => setEditReason(e.target.value)} />
              <div className="row-start" style={{ marginTop: 6, gap: 6 }}>
                <button
                  className="btn blue sm"
                  onClick={() => {
                    if (sa.monthLock.locked) { onToast("Month Lock active: cannot edit Register clock times."); return; }
                    if (!editReason.trim()) { onToast("An audit reason is required."); return; }
                    const lm = lateMinutesFor(editIn, target.shift, sa.v33Policy.lateGraceMinutes);
                    const em = earlyOutMinutesFor(editOut, target.shift, sa.v33Policy.lateGraceMinutes);
                    void persistRegisterCorrection(target.id, { clockIn: editIn, clockOut: editOut, reason: editReason }).then((ok) => {
                      if (!ok) return;
                      if (!isLiveServerMode()) {
                        setSa((prev) => ({
                          ...prev,
                          people: prev.people.map((x) => (x.id === target.id ? { ...x, clockIn: editIn, clockOut: editOut, status: lm > 0 ? "Late" : "Present", lateMin: lm > 0 ? lm : undefined, earlyOutMin: em > 0 ? em : undefined } : x)),
                          dailyLedger: (prev.dailyLedger || []).map((x) => (x.staffId === target.id && x.date === registerDate ? { ...x, clockIn: editIn, clockOut: editOut, status: lm > 0 ? "Late" : "Present", lateMin: lm, earlyOutMin: em } : x)),
                        }));
                      }
                      setSa((prev) => ({
                        ...prev,
                        auditLogs: [
                          { id: "au-clk-" + Date.now(), module: "Attendance", action: "Register Clock Edited", detail: displayName(target) + " clock set to " + editIn + "–" + editOut + (lm > 0 ? " (Late +" + lm + "m)" : "") + (em > 0 ? " (Early-Out " + em + "m)" : "") + ": " + editReason.trim(), by: displayName(staff), dept: staff.dept, at: nowShortTime() },
                          ...prev.auditLogs,
                        ],
                      }));
                      setEditId(null);
                      onToast("Saved clock times for " + displayName(target) + (lm > 0 ? " · Late +" + lm + "m" : "") + (em > 0 ? " · Early-Out " + em + "m" : ""));
                    });
                  }}
                >
                  {tx("Save Clock Edit")}
                </button>
                <button className="btn ghost sm" onClick={() => setEditId(null)}>{tx("Cancel")}</button>
              </div>
            </div>
          );
        })()}

        {mode === "register" && (
          <div className="box soft" style={{ marginTop: 12 }}>
            <div className="row" style={{ marginBottom: 6, flexWrap: "wrap", gap: 6 }}>
              <strong>{tx(SHOW_PUBLIC_HOLIDAYS_UI ? "Per-Staff Monthly Drill-Down (P / L / E / A / LV / PH / Off / NS)" : "Per-Staff Monthly Drill-Down (P / L / E / A / LV / Off / NS)")}</strong>
              <button className="btn grey sm" onClick={() => {
                const [y, m] = registerPeriod.split("-").map(Number);
                const prev = m === 1 ? (y - 1) + "-12" : y + "-" + String(m - 1).padStart(2, "0");
                setRegisterPeriod(prev);
              }}>{tx("Prev")}</button>
              <span className="small">{registerPeriod}</span>
              <button className="btn grey sm" onClick={() => {
                const [y, m] = registerPeriod.split("-").map(Number);
                const next = m === 12 ? (y + 1) + "-01" : y + "-" + String(m + 1).padStart(2, "0");
                setRegisterPeriod(next);
              }}>{tx("Next")}</button>
              <select className="sel" style={{ maxWidth: 210 }} value={drillId} onChange={(e) => setDrillId(e.target.value)}>
                {rows.map((p) => (
                  <option key={p.id} value={p.id}>{displayName(p)}{p.attendanceStartsFrom ? " " + tx("(Starts") + " " + p.attendanceStartsFrom + ")" : ""}</option>
                ))}
              </select>
            </div>
            {(() => {
              const target = rows.find((x) => x.id === drillId) || rows[0];
              if (!target) return null;
              const drillToday = isLiveServerMode() ? klDateOffset(0) : "2026-12-20";
              const dates = isLiveServerMode() ? klMonthDates() : Array.from({ length: 31 }, (_, i) => "2026-12-" + String(i + 1).padStart(2, "0"));
              const ros = sa.roster[target.id] || [];
              return (
                <div className="row-start" style={{ flexWrap: "wrap", gap: 5 }}>
                  {dates.map((d) => {
                    const rd = ros.find((x) => x.date === d);
                    const ledgerRec = (sa.dailyLedger || []).find((r) => r.staffId === target.id && r.date === d);
                    let code = d > drillToday ? "SCH" : ledgerRec ? (ledgerRec.status === "Late" ? "L" : ledgerRec.status === "Absent" ? "A" : "P") : (isLiveServerMode() ? "—" : "P");
                    if (target.attendanceStartsFrom && d < target.attendanceStartsFrom) code = "NS";
                    else if (isStaffPublicHoliday(target, d, sa).isPh) code = SHOW_PUBLIC_HOLIDAYS_UI ? "PH" : "Off";
                    else if (sa.leaves.some((l) => l.staffId === target.id && l.status === "Approved" && l.from <= d && l.to >= d)) code = "LV";
                    else if (rd && (rd.kind === "off" || rd.kind === "rest")) code = "Off";
                    else if (d === drillToday && target.status === "Absent") code = "A";
                    else if (d === drillToday && target.status === "Late") code = "L";
                    else if (d === drillToday && target.earlyOutMin) code = "E";
                    else if (d === drillToday && target.status === "Off") code = "Off";
                    const cls = code === "P" ? "p-green" : code === "L" || code === "E" ? "p-amber" : code === "A" ? "p-red" : code === "PH" || code === "LV" ? "p-purple" : "p-grey";
                    return (
                      <div key={d} className="box" style={{ padding: "4px 8px", marginBottom: 0 }}>
                        <div className="small">{d.slice(5)}</div>
                        <span className={"pill " + cls}>{code}</span>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        )}
      </div>
    </div>
  );
}

function RosterView({ sa, setSa, staff, onToast, viewMode = "manager", setTab }: P & { viewMode?: "personal" | "manager"; setTab?: (t: string) => void }) {
  const myId = staff.id || staffIdForRole(staff.role);
  const personal = viewMode === "personal";
  const isHod = isDeptHod(staff.role);
  const isHm = isEffectiveHm(staff.role, sa);
  const canPick = !personal && (isHod || isHm || staff.role === "hr" || isAdminLikeRole(staff.role) || staff.role === "supervisor");
  const [selectedId, setSelectedId] = useState(myId);
  const [manageShiftsOpen, setManageShiftsOpen] = useState(false);
  const canManageShifts = canOpenManageShifts(staff, sa);
  const canStaffShiftManager = canOpenStaffShiftManager(staff, sa);
  const targetId = canPick ? selectedId : myId;
  const person = sa.people.find((p) => p.id === targetId) || sa.people.find((p) => p.id === myId);
  const shiftDef = sa.adminCfg.shiftDefs.find((s) => s.code === person?.defaultShiftCode);
  const shiftType = shiftDef?.name || person?.defaultShiftCode || (person?.shiftType === "night" ? "Night Shift" : "Morning Shift");
  const shiftTitle = tx("Your Current shift is") + " " + tx(shiftType);
  const rawShift = person?.defaultShift || person?.shift || "08:00–17:00";
  const m = rawShift.match(/(\d{2}:\d{2})\s*[–-]\s*(\d{2}:\d{2})/);
  const shiftTimes = m ? m[1] + "–" + m[2] : rawShift;
  const calLive = isLiveServerMode();
  const hotelToday = calLive ? klDateOffset(0) : "2026-12-20";
  const curMonth = hotelToday.slice(0, 7);
  const shiftMonth = (ym: string, delta: number) => {
    const [y, mo] = ym.split("-").map(Number);
    const dt = new Date(Date.UTC(y, mo - 1 + delta, 1));
    return dt.getUTCFullYear() + "-" + String(dt.getUTCMonth() + 1).padStart(2, "0");
  };
  const [calMonth, setCalMonth] = useState(curMonth);
  const prevMonth = shiftMonth(calMonth, -1);
  const nextMonth = shiftMonth(calMonth, 1);
  const labelOf = (ym: string) => { const d = new Date(ym + "-01T00:00:00Z"); return tx(d.toLocaleString("en-MY", { month: "long", timeZone: "UTC" })) + " " + d.getUTCFullYear(); };
  const calMonthDates = klMonthDates(calMonth + "-01");
  const calFirst = calMonthDates[0];
  const [calY, calM] = calFirst.split("-").map(Number);
  const monthTitle = labelOf(calMonth);
  const firstDow = (new Date(Date.UTC(calY, calM - 1, 1)).getUTCDay() + 6) % 7;
  const [monthLive, setMonthLive] = useState<{ month: string; roster: StaffAppState["roster"] } | null>(null);
  const [monthErr, setMonthErr] = useState(false);
  useEffect(() => {
    if (!calLive) return;
    let alive = true;
    setMonthErr(false);
    apiGetEffectiveRoster(calMonth).then((eff) => {
      if (!alive) return;
      const staffRows = eff.staff || [];
      const mapped = effectiveRosterToClient(staffRows.map((s) => ({ uid: s.uid, days: s.days, draftDays: canPick ? s.draftDays : undefined })));
      setMonthLive({ month: calMonth, roster: mapped });
      setSa((prev) => ({ ...prev, roster: { ...prev.roster, ...mapped } }));
    }).catch((err) => {
      console.warn("Could not load roster month " + calMonth + ": " + (err instanceof Error ? err.message : String(err)));
      if (alive) setMonthErr(true);
    });
    return () => { alive = false; };
  }, [calLive, calMonth, canPick, setSa]);
  const localRos = sa.roster[targetId] || [];
  const ros = calLive && monthLive?.month === calMonth ? monthLive.roster[targetId] || [] : localRos.filter((d) => d.date.startsWith(calMonth));
  const monthLoading = calLive && monthLive?.month !== calMonth && !monthErr;
  const rosMap = new Map(ros.map((d) => [d.date, d]));
  type CalCell = { day: number | null; onDuty: boolean; kind: string; time: string; title: string };
  const cells: CalCell[] = [];
  for (let i = 0; i < firstDow; i++) cells.push({ day: null, onDuty: false, kind: "", time: "", title: "" });
  for (let d = 1; d <= calMonthDates.length; d++) {
    const key = calMonthDates[d - 1];
    const entry = rosMap.get(key);
    const useDraft = canPick && entry?.draft;
    const kind = entry ? (useDraft ? entry.kind : entry.draft ? entry.publishedKind ?? entry.kind : entry.kind) : "";
    const shiftText = entry ? (useDraft ? entry.shift : entry.draft ? entry.publishedShift ?? entry.shift : entry.shift) : "";
    const leaveHit = sa.leaves.find((l) => l.staffId === targetId && l.status === "Approved" && l.from <= key && l.to >= key);
    const onDuty = kind === "work" && !leaveHit;
    let time = "";
    if (entry?.calendarCode) time = calendarCodeDisplay(entry.calendarCode);
    else if (leaveHit) time = leaveTypeToServer(leaveHit.type);
    else if (!entry) time = "";
    else if (kind === "ph") time = SHOW_PUBLIC_HOLIDAYS_UI ? "PH" : "Off";
    else if (kind === "leave") time = entry.leaveType || "LV";
    else if (entry.statusCode === "NS") time = "NS";
    else if (kind === "work") time = shiftText || person?.defaultShiftCode || "";
    else time = "Off";
    cells.push({ day: d, onDuty, kind: leaveHit ? "leave" : kind, time, title: entry ? key + " · " + time : key });
  }

  return (
    <div className="shift-roster-panel">
      <div className="box shift-details-card">
        <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
          <div>
            <div className="small" style={{ fontWeight: 800, letterSpacing: "0.04em", color: "#1d4ed8" }}>{tx("SHIFT DETAILS")}</div>
            <div style={{ fontWeight: 800, fontSize: 16, marginTop: 4 }}>{shiftTitle}</div>
            <div className="small" style={{ marginTop: 2 }}>{tx("Shift times ·")} {shiftTimes}</div>
          </div>
          {canManageShifts && (
            <button type="button" className="btn blue sm" data-testid="manage-shifts-btn" onClick={() => setManageShiftsOpen(true)}>{tx("Manage Shifts")}</button>
          )}
          {canStaffShiftManager && setTab && (
            <button type="button" className="btn outline sm" data-testid="staff-shift-manager-btn" onClick={() => setTab("staff-shifts")}>{tx("Staff Shift Manager")}</button>
          )}
        </div>
      </div>
      {manageShiftsOpen && canManageShifts && (
        <div className="modal-backdrop" data-testid="manage-shifts-modal" role="dialog" aria-modal="true" aria-label={tx("Manage Shifts")} onClick={(e) => { if (e.target === e.currentTarget) setManageShiftsOpen(false); }}>
          <div className="modal-card" style={{ maxHeight: "90vh", overflowY: "auto", overflowWrap: "anywhere" }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
              <strong>{tx("Manage Shifts")}</strong>
              <button type="button" className="btn grey sm" data-testid="manage-shifts-close" onClick={() => setManageShiftsOpen(false)}>{tx("Close")}</button>
            </div>
            <ManageShiftsPanel sa={sa} setSa={setSa} staff={staff} onToast={onToast} />
          </div>
        </div>
      )}

      <div className="roster-month-pills" role="group" aria-label={tx("Roster month")}>
        {[prevMonth, calMonth, nextMonth].map((ym, i) => (
          <button key={ym} type="button" className={"month-pill" + (ym === calMonth ? " active" : "")} aria-pressed={ym === calMonth} data-testid={"roster-month-" + i} onClick={() => setCalMonth(ym)}>
            {labelOf(ym)}
          </button>
        ))}
      </div>

      <div className="box duty-calendar">
        <div className="row" style={{ marginBottom: 8, flexWrap: "wrap", gap: 6 }}>
          <h3 className="h3" style={{ marginBottom: 0 }}>{monthTitle}</h3>
          {canPick && (
            <select className="sel" style={{ maxWidth: 230 }} value={targetId} onChange={(e) => setSelectedId(e.target.value)} aria-label={tx("Select staff roster")}>
              {sa.people.filter((p) => p.active !== false && (sa.roster[p.id] || !(p.role === "admin" || p.role === "superuser"))).map((p) => (
                <option key={p.id} value={p.id}>{displayName(p)} · {tx(p.dept)}</option>
              ))}
            </select>
          )}
        </div>
        {monthLoading || monthErr ? (
          <div className="box soft small" data-testid="roster-unpublished" style={{ marginBottom: 0 }}>
            {monthErr ? "" + tx("Could not load the") + " " + monthTitle + " " + tx("roster. Please try again.") + "" : "" + tx("Loading") + " " + monthTitle + " " + tx("roster…") + ""}
          </div>
        ) : (<>
        <div className="duty-cal-grid" role="grid" aria-label={monthTitle + " " + tx("duty calendar") + ""}>
          {[tx("Mon"), tx("Tue"), tx("Wed"), tx("Thu"), tx("Fri"), tx("Sat"), tx("Sun")].map((d) => (
            <div key={d} className="duty-cal-dow">{d}</div>
          ))}
          {cells.map((c, idx) => (
            <div key={idx} className={"duty-cal-day" + (c.day == null ? " empty" : c.onDuty ? " on-duty" : " off-day")} data-duty={c.day == null ? "" : c.onDuty ? "on" : "off"} data-duty-kind={c.day == null ? undefined : c.kind || "none"} title={c.title || undefined}>
              {c.day != null && <span>{c.day}</span>}
              {c.day != null && c.time && <small className="duty-cal-time">{c.time}</small>}
            </div>
          ))}
        </div>
        <div className="duty-legend">
          <span><i className="duty-swatch on-duty" /> {tx("On Duty")}</span>
          <span><i className="duty-swatch off-day" /> {tx("Off Day")}</span>
        </div>
        </>)}
      </div>

      {canPick && (isHod || isHm || staff.role === "hr" || isAdminLikeRole(staff.role)) && (
        <MonthlyRosterTools sa={sa} setSa={setSa} staff={staff} onToast={onToast} targetId={targetId} />
      )}
    </div>
  );
}

export function AttendanceHub({ sa, setSa, staff, onToast, online = true, tab, setTab, go }: P & { tab: string; setTab: (t: string) => void }) {
  const hasToggle = hasManagerViewToggle(staff.role, sa);
  const meId = isLiveServerMode() && staff.id ? staff.id : staffIdForRole(staff.role);
  const mePerson = sa.people.find((p) => p.id === meId);
  const canClaimPersonalOt = staffCanClaimOt(mePerson, staff.role);
  const viewMode = hasToggle ? sa.attViewMode : "personal";
  const otViewMode = hasToggle && !canClaimPersonalOt ? "manager" : viewMode;
  const isSup = staff.role === "supervisor";
  const curTab = tab || "clock";
  const isBoard = curTab === "live" || curTab === "register";
  const isRoster = curTab === "clock" || curTab === "roster";
  const isStaffShifts = curTab === "staff-shifts";
  const canStaffShiftManager = canOpenStaffShiftManager(staff, sa);

  return (
    <div>
      {hasToggle && canClaimPersonalOt && curTab === "ot" && (
        <div className="box soft row" style={{ marginBottom: 10, flexWrap: "wrap", gap: 6 }}>
          <div className="small"><strong>{curTab === "ot" ? tx("Overtime view") : tx("Roster view")}</strong> {tx("· Personal or team")}</div>
          <div className="row-start" style={{ flexWrap: "wrap", gap: 6 }}>
            <button className={"btn sm " + (viewMode === "personal" ? "blue" : "grey")} onClick={() => setSa((p) => ({ ...p, attViewMode: "personal" }))}>{tx("Personal View")}</button>
            <button className={"btn sm " + (viewMode === "manager" ? "blue" : "grey")} onClick={() => setSa((p) => ({ ...p, attViewMode: "manager" }))}>{tx("Manager View")}</button>
          </div>
        </div>
      )}
      {(hasToggle || isAdminLikeRole(staff.role)) && isBoard && (
        <div className="box soft row" style={{ marginBottom: 10, flexWrap: "wrap", gap: 6 }}>
          <div className="small"><strong>{tx("Team attendance")}</strong> {tx("· Live Board and Attendance Register")}</div>
          <div className="row-start" style={{ flexWrap: "wrap", gap: 6 }}>
            <button className={"btn sm " + (curTab === "live" ? "blue" : "grey")} onClick={() => setTab("live")}>{tx("Live Board")}</button>
            {!isSup && <button className={"btn sm " + (curTab === "register" ? "blue" : "grey")} onClick={() => setTab("register")}>{tx("Register & Lock")}</button>}
          </div>
        </div>
      )}
      {isRoster && <RosterView sa={sa} setSa={setSa} staff={staff} onToast={onToast} viewMode={viewMode} setTab={setTab} />}
      {isStaffShifts && canStaffShiftManager && <StaffShiftManager sa={sa} setSa={setSa} staff={staff} onToast={onToast} />}
      {curTab === "live" && <LiveAndRegisterTab sa={sa} setSa={setSa} staff={staff} onToast={onToast} mode="live" />}
      {curTab === "ot" && <OtPanel sa={sa} setSa={setSa} staff={staff} onToast={onToast} viewMode={otViewMode} />}
      {curTab === "myperf" && <MyPerformanceCard sa={sa} staff={staff} setSa={setSa} onToast={onToast} />}
      {curTab === "register" && <LiveAndRegisterTab sa={sa} setSa={setSa} staff={staff} onToast={onToast} mode="register" />}
    </div>
  );
}
