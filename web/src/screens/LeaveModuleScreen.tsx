import { klDateOffset } from "../staffData";
import React, { useEffect, useState } from "react";
import { apiApplyLeave, apiCancelLeave, apiDecideLeave, apiGetLeaveBalances, apiGetOccupancyForecast, apiUploadAttachment, isLiveServerMode, leaveTypeToServer, serverLeaveApproval, type OccupancyForecastDay, type ServerLeaveBalances } from "../apiClient";
import { formatStatutoryCheck, isPastApprovedLeave, leaveAdminAccess, leaveToday, splitFromBalances, statutoryCheckFor } from "../leaveAdmin";
import { LeaveAdminPanel } from "./LeaveAdminPanel";
import { StaffProfile, displayName, shownStaffName } from "../types";
import { AppState } from "../data";
import { applyEmergencyLeave, currentRoomOf, floorDutiesOf } from "../allocation";
import { runHkAction } from "../hkLive";
import {
  StaffAppState,
  LeaveType,
  SELF_APPLY_LEAVE_TYPES,
  leaveTypeLabel,
  LeaveReq,
  LeaveEntitlement,
  staffIdForRole,
  canApproveLeave,
  canViewMcPhoto,
  canSubmitOrApproveEl,
  canViewStatutoryLeaveEntitlements,
  isDateInLockedPeriod,
  isEffectiveHm,
  isDeptHod,
  nowShortTime,
  isStaffPublicHoliday,
  fmtHM,
} from "../staffData";
import { tr, tx } from "../i18nV33";
import { countLeaveDays } from "../leaveDays";
import { SHOW_PUBLIC_HOLIDAYS_UI } from "../uiFlags";
import { DEFAULT_SALARY_CUTOFF, isPayrollTaggedLeaveType, payrollMonthForLeave } from "../payrollCutoff";
import { PhotoCaptureButton } from "../components/PhotoCaptureButton";
import { dataUrlToBase64, type CapturedPhoto } from "../photoCapture";
import { ImportCsvXlsx } from "../components/ImportCsvXlsx";

interface Props {
  sa: StaffAppState;
  setSa: React.Dispatch<React.SetStateAction<StaffAppState>>;
  state: AppState;
  setState: React.Dispatch<React.SetStateAction<AppState>>;
  staff: StaffProfile;
  onToast: (m: string) => void;
  initialTab?: "apply" | "approvals" | "el" | "entitlements";
  elPreselectStaff?: string;
  managerView?: boolean;
}

const DAY_MS = 86_400_000;
function waitingLabel(sinceMs: number | undefined): string {
  if (sinceMs === undefined) return "";
  const ms = Math.max(0, Date.now() - sinceMs);
  if (ms < 60_000) return "just now";
  if (ms < DAY_MS) return fmtHM(ms);
  const d = Math.floor(ms / DAY_MS);
  const h = Math.floor((ms % DAY_MS) / 3_600_000);
  return d + "d" + (h ? " " + h + "h" : "");
}

function approverOf(sa: StaffAppState, l: LeaveReq): string {
  const stage = l.approverRole || (l.status === "Pending HM" ? "HM" : "HOD");
  let name = l.approverName || "";
  if (!name && !isLiveServerMode()) {
    const p = sa.people.find((x) => x.active && x.id !== l.staffId && (stage === "HM" ? x.role === "hm" : x.role !== "other" && isDeptHod(x.role) && x.dept === l.dept));
    name = p ? displayName(p) : "";
  }
  return name ? name + " (" + stage + ")" : stage;
}

const ADVISOR_70D = [
  { date: (isLiveServerMode() ? klDateOffset(0) : "2026-12-20"), occ: 78, co: 42, st: 18, load: "Moderate" },
  { date: "2026-12-21", occ: 61, co: 29, st: 14, load: "Safe" },
  { date: "2026-12-22", occ: 74, co: 38, st: 16, load: "Moderate" },
  { date: "2026-12-23", occ: 88, co: 54, st: 22, load: "High" },
  { date: "2026-12-24", occ: 94, co: 61, st: 24, load: "Peak" },
  { date: "2026-12-25", occ: 91, co: 58, st: 21, load: "Peak" },
  { date: "2026-12-26", occ: 85, co: 49, st: 19, load: "High" },
  { date: "2027-01-15", occ: 68, co: 34, st: 15, load: "Safe" },
  { date: "2027-02-14", occ: 96, co: 64, st: 25, load: "Peak (CNY/Val)" },
];

// INT-17: Proof required for MC, Hospitalization, Maternity, Paternity
function requiresProof(lt: LeaveType): boolean {
  return lt === "Medical (MC)" || lt === "Hospitalization" || lt === "Maternity" || lt === "Paternity";
}

function remainingFor(ent: LeaveEntitlement | null | undefined, lt: LeaveType): number | null {
  if (!ent) return null;
  if (lt === "Annual") return ent.annualTotal - ent.annualUsed;
  if (lt === "Medical (MC)") return ent.mcTotal - ent.mcUsed;
  if (lt === "Hospitalization") return ent.hospTotal - ent.hospUsed;
  if (lt === "Compassionate") return ent.compTotal - ent.compUsed;
  if (lt === "Maternity") return ent.maternityTotal - ent.maternityUsed;
  if (lt === "Paternity") return ent.paternityTotal - ent.paternityUsed;
  if (lt === "Marriage") return (ent.marriageTotal ?? 3) - (ent.marriageUsed ?? 0);
  if (lt === "Replacement") return ent.replTotal - ent.replUsed;
  return null; // Unpaid has no cap
}

export function LeaveModuleScreen({ sa, setSa, state, setState, staff, onToast, initialTab, elPreselectStaff, managerView = false }: Props) {
  // Bind to the actually signed-in person (attendants share the "attendant" role).
  const phoneDigits = (staff.phone || "").replace(/[^0-9]/g, "");
  const personByPhone = phoneDigits ? sa.people.find((p) => (p.phone || "").replace(/[^0-9]/g, "") === phoneDigits) : undefined;
  const meId = isLiveServerMode() && staff.id ? staff.id : personByPhone ? personByPhone.id : staffIdForRole(staff.role);
  const canApprove = canApproveLeave(staff.role, sa);
  const canViewApprovals = canApprove || staff.role === "hr";
  const isHm = isEffectiveHm(staff.role, sa);
  const isHod = isDeptHod(staff.role);
  const isSup = staff.role === "supervisor";
  const isHrOrAdmin = staff.role === "hr" || (staff.role === "admin" || staff.role === "superuser") || isHm;
  const canSeeStatutory = canViewStatutoryLeaveEntitlements(staff.role, sa);
  const canManageEl = canSubmitOrApproveEl(staff.role, sa, staff.dept, staff.dept);

  const adminAccess = leaveAdminAccess(staff.role, sa);
  const hasLeaveAdmin = adminAccess.canRequest || adminAccess.canApprove;
  const [tab, setTab] = useState<"apply" | "approvals" | "el" | "entitlements" | "log">(
    initialTab && (initialTab !== "approvals" || canViewApprovals) ? initialTab : managerView && canViewApprovals ? "approvals" : managerView && hasLeaveAdmin ? "log" : "apply"
);
  const [leaveType, setLeaveType] = useState<LeaveType>("Annual");
  const isHr = staff.role === "hr" || (sa.viewerAssignedRoles ?? []).includes("hr");
  const [applyStaffId, setApplyStaffId] = useState(meId);
  const applyTargetId = isHr ? applyStaffId : meId;
  const [from, setFrom] = useState(() => (isLiveServerMode() ? klDateOffset(0) : "2026-12-22"));
  const [to, setTo] = useState(() => (isLiveServerMode() ? klDateOffset(0) : "2026-12-22"));
  const [halfDay, setHalfDay] = useState<"Full Day" | "AM Half-Day" | "PM Half-Day">("Full Day");
  const [takenYear, setTakenYear] = useState(() => Number(klDateOffset(0).slice(0, 4)));
  const [reason, setReason] = useState("");
  const [mcUploaded, setMcUploaded] = useState<string | null>(null);
  const [mcPhoto, setMcPhoto] = useState<CapturedPhoto | null>(null);
  const [liveLeaveBal, setLiveLeaveBal] = useState<ServerLeaveBalances | null>(null);
  useEffect(() => {
    if (!isLiveServerMode()) return;
    let alive = true;
    apiGetLeaveBalances().then((b) => { if (alive) applyLiveBalance(b); }).catch(() => {});
    return () => { alive = false; };
  }, [meId]);
  function applyLiveBalance(b: ServerLeaveBalances) {
    setLiveLeaveBal(b);
    const split = splitFromBalances(meId, b);
    if (split) setSa((p) => ({ ...p, myLeaveSplit: split }));
  }
  const refreshLiveBalance = () => { void apiGetLeaveBalances().then(applyLiveBalance).catch(() => {}); };
  const [rejectOpen, setRejectOpen] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState<Record<string, string>>({});

  // Emergency Leave (U7, WG-4)
  const elCandidates = sa.people.filter((p) => (isHm || staff.role === "hr" ? p.active : p.active && p.dept === staff.dept));
  const [elStaffId, setElStaffId] = useState(elPreselectStaff || elCandidates[0]?.id || (isLiveServerMode() ? "" : "att-0009"));
  const [elTiming, setElTiming] = useState<"pre_shift" | "mid_shift">("pre_shift");
  const [elReason, setElReason] = useState("");

  // INT-21: Auto-reset elStaffId when role/dept switches so HOD never holds stale cross-dept selection
  useEffect(() => {
    if (!elCandidates.some((p) => p.id === elStaffId)) {
      setElStaffId(elCandidates[0]?.id || (isLiveServerMode() ? "" : "att-0009"));
    }
  }, [staff.role, staff.dept, isHm]);

  const elPerson = sa.people.find((p) => p.id === elStaffId);
  const elAttendant = elPerson ? state.hkAttendants.find((a) => a.uid === elPerson.id || a.name === displayName(elPerson) || a.name === elPerson.name) : undefined;
  const elRoom = elAttendant ? currentRoomOf(state, elAttendant) : undefined;
  const elDuties = elAttendant ? floorDutiesOf(state, elAttendant) : [];
  const elPreview = elAttendant && elTiming === "mid_shift" ? applyEmergencyLeave(state, elAttendant) : undefined;

  const myEnt = sa.entitlements.find((e) => e.staffId === meId) || null;

  const calcDays = () => {
    const holidays = new Set((sa.adminCfg.publicHolidays || []).map((h) => h.date));
    return countLeaveDays(from, halfDay !== "Full Day" ? from : to, halfDay !== "Full Day", leaveType, holidays);
  };
  const days = calcDays();

  // INT-22: Compute live sameDeptOff dynamically from sa.leaves + sa.roster
  const computeSameDeptOff = (targetDate: string, dept: string) => {
    const ids = new Set<string>();
    sa.leaves.forEach((l) => {
      if (l.dept === dept && (l.status === "Approved" || l.status === "Pending HOD" || l.status === "Pending HM") && l.from <= targetDate && l.to >= targetDate) {
        ids.add(l.staffId);
      }
    });
    sa.people
      .filter((p) => p.dept === dept)
      .forEach((p) => {
        const rd = (sa.roster[p.id] || []).find((d) => d.date === targetDate);
        if (rd && (rd.kind === "leave" || rd.kind === "off")) ids.add(p.id);
      });
    return ids.size;
  };
  const advRow = ADVISOR_70D.find((a) => a.date === from) || ADVISOR_70D[2];
  const liveSameDeptOff = computeSameDeptOff(from, staff.dept);

  // Live eZee occupancy forecast (myoa-db occupancy_forecast). Re-checks the version hash on open; 304 keeps the cached copy.
  useEffect(() => {
    if (!isLiveServerMode()) return;
    let cancelled = false;
    apiGetOccupancyForecast()
      .then((fc) => {
        if (cancelled || fc.version === state.occupancyForecastVersion) return;
        setState((prev) => ({ ...prev, occupancyForecast: fc.forecast, occupancyForecastVersion: fc.version }));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const liveForecast: OccupancyForecastDay[] = Array.isArray(state.occupancyForecast) ? state.occupancyForecast : [];
  const forecastFor = (date: string) => liveForecast.find((f) => f.date === date);
  const liveAdvRows = (() => {
    const out: OccupancyForecastDay[] = [];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return out;
    const rangeEnd = halfDay !== "Full Day" ? from : to;
    const end = rangeEnd >= from ? rangeEnd : from;
    for (let d = new Date(from + "T00:00:00Z"), i = 0; i < 70; i++, d.setUTCDate(d.getUTCDate() + 1)) {
      const iso = d.toISOString().slice(0, 10);
      if (iso > end) break;
      const row = forecastFor(iso);
      if (row) out.push(row);
    }
    return out;
  })();
  const liveAdvisorText = (row: OccupancyForecastDay) =>
    "Live Leave Advisor (" + row.date + "): " + row.occupancyPct + "% occupancy" + (row.checkouts !== null && row.checkouts !== undefined ? " (" + row.checkouts + " CO)" : "") + " · " + computeSameDeptOff(row.date, staff.dept) + " " + staff.dept + " staff already off/on leave · Load: " + row.load;
  const liveAdvisorWaiting = "Waiting for first eZee occupancy forecast sync · " + liveSameDeptOff + " " + staff.dept + " staff already off/on leave";

  // Write approved leave to roster (INT-11, INT-12, INT-13, INT-5, INT-15, CLASH-1)
  const writeRosterLeave = (prev: StaffAppState, req: LeaveReq): StaffAppState => {
    const person = prev.people.find((p) => p.id === req.staffId);
    const existing = prev.roster[req.staffId] || [];
    const nextRoster = existing.map((d) => {
      if (d.date < req.from || d.date > req.to) return d;
      // INT-13: Snapshot true prevKind & prevShift before overwriting
      const prevKind = d.prevKind ?? d.kind;
      const prevShift = d.prevShift ?? (d.kind === "leave" ? person?.defaultShift || "08:00–17:00" : d.shift);
      // INT-12: Half-Day preserves remaining half-shift
      const shiftLabel =
        req.halfDay === "AM Half-Day"
          ? "AM " + req.type + " · PM Work (" + (person?.defaultShift || "13:00–17:00") + ")"
          : req.halfDay === "PM Half-Day"
          ? "AM Work · PM " + req.type
          : req.type === "Emergency (EL)"
          ? "EL"
          : "Leave";
      return {
        ...d,
        kind: "leave" as const,
        shift: shiftLabel,
        leaveType: req.type,
        halfDay: req.halfDay,
        prevKind,
        prevShift,
      };
    });

    // INT-11 & INT-17: Deduct accurate leave balance (EL deducts from Annual, falling back to Unpaid if exhausted)
    let elDeducted: "Annual" | "Unpaid" = "Annual";
    const nextEnt = prev.entitlements.map((e) => {
      if (e.staffId !== req.staffId) return e;
      if (req.type === "Annual") return { ...e, annualUsed: e.annualUsed + req.days };
      if (req.type === "Emergency (EL)") {
        if (e.annualUsed + req.days <= e.annualTotal) {
          elDeducted = "Annual";
          return { ...e, annualUsed: e.annualUsed + req.days };
        }
        elDeducted = "Unpaid";
        return { ...e, unpaidUsed: e.unpaidUsed + req.days };
      }
      if (req.type === "Medical (MC)") return { ...e, mcUsed: e.mcUsed + req.days };
      if (req.type === "Hospitalization") return { ...e, hospUsed: e.hospUsed + req.days };
      if (req.type === "Compassionate") return { ...e, compUsed: e.compUsed + req.days };
      if (req.type === "Maternity") return { ...e, maternityUsed: e.maternityUsed + req.days };
      if (req.type === "Paternity") return { ...e, paternityUsed: e.paternityUsed + req.days };
      if (req.type === "Marriage") return { ...e, marriageUsed: (e.marriageUsed ?? 0) + req.days };
      if (req.type === "Replacement") return { ...e, replUsed: e.replUsed + req.days };
      if (req.type === "Unpaid") return { ...e, unpaidUsed: e.unpaidUsed + req.days };
      return e;
    });

    const nextLeaves = prev.leaves.map((l) => (l.id === req.id && req.type === "Emergency (EL)" ? { ...l, elDeductedFrom: elDeducted } : l));

    const nextPeople = prev.people.map((p) =>
      p.id === req.staffId && req.from <= (isLiveServerMode() ? klDateOffset(0) : "2026-12-20") && req.to >= (isLiveServerMode() ? klDateOffset(0) : "2026-12-20") && (req.halfDay === "Full Day" || req.type === "Emergency (EL)")
        ? { ...p, status: req.type === "Emergency (EL)" ? ("Emergency Leave" as const) : ("Leave" as const) }
        : p
);

    // CLASH-1 + INT-5: Auto-cancel any overlapping unstarted OT for BOTH Full-Day Leave AND Mid-Shift EL!
    let nextOts = prev.ots;
    let extraLogs = prev.auditLogs;
    let extraNotifs = prev.notifs;
    if (req.halfDay === "Full Day" || req.type === "Emergency (EL)") {
      const nowMs = Date.now();
      const cancelledOts: string[] = [];
      nextOts = prev.ots.map((o) => {
        const overlaps = o.staffId === req.staffId && o.date >= req.from && o.date <= req.to;
        const unstarted = (o.status === "pending_hod" || o.status === "pending_manager" || o.status === "approved") && !o.otClockIn && (nowMs < o.startMs || req.type === "Emergency (EL)");
        if (overlaps && unstarted) {
          cancelledOts.push(shownStaffName(o.name, o.staffId) + " " + o.date + " " + o.start + "–" + o.end);
          return {
            ...o,
            status: "rejected" as const,
            hmAck: "rejected" as const,
            rejectComment: "Auto-cancelled due to approved " + req.type + " (" + req.from + ")",
          };
        }
        return o;
      });
      if (cancelledOts.length > 0) {
        const tNow = nowShortTime();
        extraLogs = [
          {
            id: "au-clash1-" + Date.now(),
            module: "OT",
            action: "OT Auto-Cancelled (Leave/EL Clash)",
            detail: "Auto-cancelled unstarted OT (" + cancelledOts.join("; ") + ") due to approved " + req.type,
            by: displayName(staff),
            dept: req.dept,
            at: tNow,
          },
          ...extraLogs,
        ];
        // INT-15: Canonical UnifiedNotif fields (sub, read, target, tone, roles)
        extraNotifs = [
          {
            id: "nf-clash1-" + Date.now(),
            title: "OT Auto-Cancelled due to Approved " + req.type,
            sub: cancelledOts.join("; ") + " cancelled automatically. HOD & HM alerted.",
            dept: req.dept,
            roles: ["hod", "fo_hod", "engineering", "hm"],
            target: "attendance",
            attTab: "ot",
            tone: "amber",
            at: tNow,
            read: false,
          },
          ...extraNotifs,
        ];
      }
    }

    return {
      ...prev,
      leaves: nextLeaves,
      roster: { ...prev.roster, [req.staffId]: nextRoster },
      entitlements: nextEnt,
      people: nextPeople,
      ots: nextOts,
      auditLogs: extraLogs,
      notifs: extraNotifs,
    };
  };

  const submitLeave = async () => {
    if (!reason.trim()) return;
    const effTo = halfDay !== "Full Day" ? from : to;
    // INT-10: Validate to >= from
    if (effTo < from || days <= 0) {
      onToast("Blocked: To Date cannot be earlier than From Date.");
      return;
    }
    if (!isHr && (from < leaveToday() || effTo < leaveToday())) {
      onToast("Blocked: Leave cannot be applied for dates before today.");
      return;
    }
    // INT-10 + CLASH-2: Block locked Month-Lock dates on submit
    if (isDateInLockedPeriod(from, effTo, sa.monthLock)) {
      onToast("Month Lock active (" + sa.monthLock.period + "): cannot apply leave inside locked operational-hours dates (" + from + "–" + effTo + ").");
      return;
    }
    // INT-10: Block overlapping Pending / Approved leaves for same staffId
    const overlap = sa.leaves.find(
      (l) => l.staffId === applyTargetId && (l.status === "Pending HOD" || l.status === "Pending HM" || l.status === "Approved") && l.from <= effTo && l.to >= from
);
    if (overlap) {
      onToast("Blocked: Overlaps your existing " + overlap.status + " " + overlap.type + " (" + overlap.from + "–" + overlap.to + ").");
      return;
    }
    // Enforce remaining balance in background & highlight/flag to Manager when exceeded
    const rem = remainingFor(myEnt, leaveType);
    if (rem !== null && days > rem) {
      const t = nowShortTime();
      const flagDetail = displayName(staff) + " requested " + days + "d " + leaveType + " (" + from + (effTo !== from ? "–" + effTo : "") + "), exceeding remaining entitlement (" + rem + "d left). Request blocked.";
      setSa((p) => ({
        ...p,
        auditLogs: [
          {
            id: "au-lim-" + Date.now(),
            module: "Leave",
            action: "Leave Limit Exceeded (Blocked)",
            detail: flagDetail,
            by: displayName(staff),
            dept: staff.dept,
            at: t,
          },
          ...p.auditLogs,
        ],
        notifs: [
          {
            id: "n-lim-" + Date.now(),
            title: "Leave Limit Exceeded · Blocked",
            sub: flagDetail,
            dept: staff.dept,
            roles: ["hod", "hm", "hr"],
            target: "leave",
            tone: "red",
            at: t,
            read: false,
          },
          ...p.notifs,
        ],
      }));
      onToast("Leave limit exceeded — request blocked and flagged to your Manager. Use Unpaid Leave for excess days.");
      return;
    }
    // INT-17: Proof upload required for MC, Hospitalization, Maternity, Paternity
    if (requiresProof(leaveType) && !mcUploaded) {
      onToast(leaveType + " requires uploading supporting proof/certificate to private R2 leave-mc/");
      return;
    }
    const t = nowShortTime();
    let serverLeaveId = "lv-" + Date.now();
    let serverApproval: ReturnType<typeof serverLeaveApproval> | null = null;
    let r2Path = mcUploaded ? "leave-mc/" + meId + "/" + mcUploaded : undefined;
    if (isLiveServerMode()) {
      try {
        let proofKey: string | undefined;
        if (requiresProof(leaveType) && mcUploaded) {
          if (mcPhoto?.attachmentKey) {
            proofKey = mcPhoto.attachmentKey;
            r2Path = proofKey;
          } else if (mcPhoto?.dataUrl) {
            const uploaded = await apiUploadAttachment({
              kind: "leave_mc",
              filename: mcUploaded,
              contentType: "image/jpeg",
              dataBase64: dataUrlToBase64(mcPhoto.dataUrl),
            });
            proofKey = uploaded.attachment?.key;
            if (!proofKey) {
              onToast(tx("Photo upload did not return an attachment key."));
              return;
            }
            r2Path = proofKey;
          } else {
            onToast(tx("Upload MC / Hospitalisation / Birth certificate photo (never visible to FO staff)."));
            return;
          }
        }
        const srv = await apiApplyLeave({
          targetUid: applyTargetId !== meId ? applyTargetId : undefined,
          leaveType: leaveTypeToServer(leaveType),
          startDate: from,
          endDate: effTo,
          halfDay: halfDay === "AM Half-Day" ? "AM" : halfDay === "PM Half-Day" ? "PM" : null,
          days,
          reason: reason.trim(),
          mcR2Key: proofKey || null,
        });
        if (srv?.leave?.id) serverLeaveId = String(srv.leave.id);
        if (srv?.leave?.status) serverApproval = serverLeaveApproval(srv.leave);
        refreshLiveBalance();
      } catch (err) {
        onToast(err instanceof Error ? err.message : "Failed to submit leave request to server.");
        return;
      }
    }
    const id = serverLeaveId;
    // INT-7: HOD, HR, and Admin route straight to Pending HM
    const initialStatus: LeaveReq["status"] = serverApproval ? serverApproval.status : isHod || staff.role === "hr" || (staff.role === "admin" || staff.role === "superuser") || isHm ? "Pending HM" : "Pending HOD";
    const advisorTo = halfDay !== "Full Day" ? from : to;
    const submittedRows = liveForecast.filter((f) => f.date >= from && f.date <= (advisorTo >= from ? advisorTo : from));
    const applyPerson = sa.people.find((p) => p.id === applyTargetId);
    const req: LeaveReq = {
      id,
      staffId: applyTargetId,
      name: applyPerson ? displayName(applyPerson) : displayName(staff),
      dept: applyPerson?.dept ?? staff.dept,
      type: leaveType,
      from,
      to: effTo,
      halfDay,
      days,
      reason: reason.trim(),
      status: (from < leaveToday() || effTo < leaveToday()) ? "Pending HM" : initialStatus,
      isBackdated: from < leaveToday() || effTo < leaveToday(),
      approverName: serverApproval?.approverName,
      approverRole: serverApproval?.approverRole,
      waitingSinceMs: serverApproval?.waitingSinceMs ?? Date.now(),
      mcPhoto: mcUploaded && r2Path ? { fileName: mcUploaded, r2Path, uploadedAt: t } : undefined,
      advice: isLiveServerMode()
        ? submittedRows.length
          ? submittedRows.map((row) => liveAdvisorText(row)).join(" | ")
          : liveAdvisorWaiting
        : "70-day Advisor: " + advRow.date + " " + advRow.occ + "% occ (" + advRow.co + " CO) · " + liveSameDeptOff + " same-dept off · " + advRow.load,
    };
    setSa((p) => ({
      ...p,
      leaves: [req, ...p.leaves],
      auditLogs: [
        {
          id: "au-" + Date.now(),
          module: "Leave",
          action: "Leave Applied (" + leaveType + ")",
          detail: displayName(staff) + " applied " + days + "d " + halfDay + " (" + from + (effTo !== from ? "–" + effTo : "") + ")" + (r2Path ? " · Proof saved to " + r2Path : ""),
          by: displayName(staff),
          dept: staff.dept,
          at: t,
        },
        ...p.auditLogs,
      ],
    }));
    setReason("");
    setMcUploaded(null);
    onToast(leaveType + " request submitted by " + staff.shortLabel + " → routed to " + (initialStatus === "Pending HM" ? "HM" : "HOD → HM"));
  };

  const approveStep = async (req: LeaveReq) => {
    // INT-7: Block self-approval
    if (req.staffId === meId) {
      onToast("Blocked: You cannot approve your own leave request.");
      return;
    }
    if (isSup) {
      onToast("Blocked: Supervisors cannot approve leave, including Emergency Leave.");
      return;
    }
    if (isDateInLockedPeriod(req.from, req.to, sa.monthLock)) {
      onToast("Month Lock active (" + sa.monthLock.period + "): cannot approve Leave overlapping locked operational-hours dates (" + req.from + "–" + req.to + ").");
      return;
    }
    const t = nowShortTime();
    const isStep1 = req.status === "Pending HOD";
    const isHr = staff.role === "hr";
    if (isStep1 && !isHod && !isHm && !isHr) return;
    // INT-7: Enforce HM-only for Step 2 (Pending HM)
    if (!isStep1 && !isHm) {
      onToast("Blocked: Only Hotel Manager (or Admin+HM) can perform Step 2 final approval.");
      return;
    }
    if (isStep1 && isHod && !isHm && req.dept !== staff.dept) {
      onToast("Department scope: HOD can only approve leave for " + staff.dept);
      return;
    }
    const finalApprove = !isStep1 || isHm;
    if (isLiveServerMode()) {
      try {
        await apiDecideLeave(req.id, "approve");
      } catch (err) {
        onToast(err instanceof Error ? err.message : "Failed to approve leave on server.");
        return;
      }
    }
    setSa((prev) => {
      const updatedReq: LeaveReq = finalApprove
        ? { ...req, status: "Approved", decidedBy: staff.shortLabel, decidedAt: t, hodBy: req.hodBy || staff.shortLabel, hodAt: req.hodAt || t }
        : { ...req, status: "Pending HM", hodBy: staff.shortLabel, hodAt: t, approverName: undefined, approverRole: "HM", waitingSinceMs: Date.now() };
      let next: StaffAppState = {
        ...prev,
        leaves: prev.leaves.map((l) => (l.id === req.id ? updatedReq : l)),
        auditLogs: [
          {
            id: "au-" + Date.now(),
            module: "Leave",
            action: finalApprove ? "Leave Approved + Roster Write-Back" : "Leave HOD Step 1 Approved",
            detail: shownStaffName(req.name, req.staffId) + " (" + req.type + ", " + req.from + "–" + req.to + ") " + (finalApprove ? "written to Attendance roster" : "forwarded to HM"),
            by: displayName(staff),
            dept: staff.dept,
            at: t,
          },
          ...prev.auditLogs,
        ],
      };
      if (finalApprove) next = writeRosterLeave(next, updatedReq);
      return next;
    });
    onToast(finalApprove ? "Approved by " + staff.shortLabel + " · Attendance roster & Shift Builder updated" : "Step 1 HOD approved by " + staff.shortLabel + " → forwarded to HM");
  };

  const rejectStep = async (req: LeaveReq) => {
    // INT-7: Enforce role, dept, self-action, and Month Lock guards
    if (req.staffId === meId) {
      onToast("Blocked: Use Cancel Leave on your own request instead of Reject.");
      return;
    }
    const isStep1 = req.status === "Pending HOD";
    if (isStep1 && !isHm && (!isHod || req.dept !== staff.dept)) return;
    if (!isStep1 && !isHm) {
      onToast("Blocked: Only HM can reject a Pending HM request.");
      return;
    }
    if (isDateInLockedPeriod(req.from, req.to, sa.monthLock)) {
      onToast("Month Lock active: cannot reject leave inside locked period.");
      return;
    }
    const txt = (rejectReason[req.id] || "").trim();
    if (!txt) return;
    if (isLiveServerMode()) {
      try {
        await apiDecideLeave(req.id, "reject");
      } catch (err) {
        onToast(err instanceof Error ? err.message : "Failed to reject leave on server.");
        return;
      }
    }
    const t = nowShortTime();
    setSa((prev) => ({
      ...prev,
      leaves: prev.leaves.map((l) => (l.id === req.id ? { ...l, status: "Rejected", rejectReason: txt, decidedBy: staff.shortLabel, decidedAt: t } : l)),
      auditLogs: [
        { id: "au-" + Date.now(), module: "Leave", action: "Leave Rejected", detail: shownStaffName(req.name, req.staffId) + " (" + req.type + ") rejected: " + txt, by: displayName(staff), dept: staff.dept, at: t },
        ...prev.auditLogs,
      ],
    }));
    setRejectOpen(null);
    onToast("Leave rejected by " + staff.shortLabel + " with reason");
  };

  const cancelLeave = async (req: LeaveReq, personal = false) => {
    // INT-7: Only owner, owning-dept HOD, HR, or HM can cancel
    const canCancel = req.staffId === meId || isHm || staff.role === "hr" || (isHod && req.dept === staff.dept);
    if (!canCancel) {
      onToast("Blocked: Not authorized to cancel this leave record.");
      return;
    }
    if (isDateInLockedPeriod(req.from, req.to, sa.monthLock)) {
      onToast("Month Lock active (" + sa.monthLock.period + "): cannot cancel Leave overlapping locked operational-hours dates (" + req.from + "–" + req.to + ").");
      return;
    }
    if (isPastApprovedLeave(req) && (personal || req.staffId === meId || !adminAccess.canApprove)) {
      onToast("Past approved leave cannot be cancelled. HR must request deletion for Hotel Manager approval.");
      return;
    }
    if (isLiveServerMode()) {
      try {
        await apiCancelLeave(req.id);
      } catch (err) {
        onToast(err instanceof Error ? err.message : "Failed to cancel leave on server.");
        return;
      }
      if (req.staffId === meId) refreshLiveBalance();
    }
    refundCancelledLeave(req);
    onToast("Leave cancelled by " + staff.shortLabel + (req.status === "Approved" ? " · Balance refunded & original shift restored" : " · Attendance roster restored"));
  };

  const refundCancelledLeave = (req: LeaveReq) => {
    const t = nowShortTime();
    const wasApproved = req.status === "Approved";
    setSa((prev) => {
      const person = prev.people.find((p) => p.id === req.staffId);
      // INT-13: Always restore real defaultShift (never "Leave" or hardcoded HK!)
      const fallbackShift = person?.defaultShift || "08:00–17:00";
      const nextEnt = wasApproved
        ? prev.entitlements.map((e) => {
            if (e.staffId !== req.staffId) return e;
            if (req.type === "Annual") return { ...e, annualUsed: Math.max(0, e.annualUsed - req.days) };
            if (req.type === "Emergency (EL)") {
              if (req.elDeductedFrom === "Unpaid") return { ...e, unpaidUsed: Math.max(0, e.unpaidUsed - req.days) };
              return { ...e, annualUsed: Math.max(0, e.annualUsed - req.days) };
            }
            if (req.type === "Medical (MC)") return { ...e, mcUsed: Math.max(0, e.mcUsed - req.days) };
            if (req.type === "Hospitalization") return { ...e, hospUsed: Math.max(0, e.hospUsed - req.days) };
            if (req.type === "Compassionate") return { ...e, compUsed: Math.max(0, e.compUsed - req.days) };
            if (req.type === "Maternity") return { ...e, maternityUsed: Math.max(0, e.maternityUsed - req.days) };
            if (req.type === "Paternity") return { ...e, paternityUsed: Math.max(0, e.paternityUsed - req.days) };
            if (req.type === "Marriage") return { ...e, marriageUsed: Math.max(0, (e.marriageUsed ?? 0) - req.days) };
            if (req.type === "Replacement") return { ...e, replUsed: Math.max(0, e.replUsed - req.days) };
            if (req.type === "Unpaid") return { ...e, unpaidUsed: Math.max(0, e.unpaidUsed - req.days) };
            return e;
          })
        : prev.entitlements;
      const affectsToday = req.from <= (isLiveServerMode() ? klDateOffset(0) : "2026-12-20") && req.to >= (isLiveServerMode() ? klDateOffset(0) : "2026-12-20");
      const nextPeople = affectsToday
        ? prev.people.map((p) =>
            p.id === req.staffId && (p.status === "Leave" || p.status === "Emergency Leave")
              ? { ...p, shift: fallbackShift, status: p.clockIn ? ("Present" as const) : ("Not in yet" as const) }
              : p
)
        : prev.people;
      return {
        ...prev,
        leaves: prev.leaves.map((l) => (l.id === req.id ? { ...l, status: "Cancelled", decidedBy: staff.shortLabel, decidedAt: t } : l)),
        entitlements: nextEnt,
        people: nextPeople,
        roster: {
          ...prev.roster,
          [req.staffId]: (prev.roster[req.staffId] || []).map((d) =>
            d.date >= req.from && d.date <= req.to && d.kind === "leave"
              ? {
                  ...d,
                  kind: d.prevKind && d.prevKind !== "leave" ? d.prevKind : "work",
                  shift: d.prevShift && d.prevShift !== "Leave" ? d.prevShift : fallbackShift,
                  leaveType: undefined,
                  halfDay: undefined,
                }
              : d
),
        },
        auditLogs: [
          {
            id: "au-" + Date.now(),
            module: "Leave",
            action: "Leave Cancelled" + (wasApproved ? " + Balance Refunded" : ""),
            detail: shownStaffName(req.name, req.staffId) + " cancelled " + req.type + " (" + req.from + ") · shift restored to " + fallbackShift + (wasApproved ? " · " + req.days + "d refunded" : ""),
            by: displayName(staff),
            dept: staff.dept,
            at: t,
          },
          ...prev.auditLogs,
        ],
      };
    });
  };

  const submitEmergencyLeave = async () => {
    const person = sa.people.find((p) => p.id === elStaffId);
    if (!person) return;
    if (!canSubmitOrApproveEl(staff.role, sa, person.dept, staff.dept)) {
      onToast("Blocked: Only owning-dept HOD, Hotel Manager, or HR can submit/approve Emergency Leave.");
      return;
    }
    if (isDateInLockedPeriod((isLiveServerMode() ? klDateOffset(0) : "2026-12-20"), (isLiveServerMode() ? klDateOffset(0) : "2026-12-20"), sa.monthLock)) {
      onToast("Month Lock active (" + sa.monthLock.period + "): cannot record EL inside locked operational-hours period.");
      return;
    }
    const t = nowShortTime();
    const pName = displayName(person);
    const elDate = isLiveServerMode() ? klDateOffset(0) : "2026-12-20";
    let elServerId = "lv-el-" + Date.now();
    if (isLiveServerMode()) {
      try {
        const srvEl = await apiApplyLeave({
          uid: person.id,
          targetUid: person.id,
          leaveType: "EL",
          startDate: elDate,
          endDate: elDate,
          halfDay: elTiming === "mid_shift" ? "PM" : null,
          days: elTiming === "mid_shift" ? 0.5 : 1,
          reason: elReason.trim() || "Emergency Leave",
        });
        if (srvEl?.leave?.id) elServerId = String(srvEl.leave.id);
      } catch (err) {
        onToast(err instanceof Error ? err.message : "Failed to record Emergency Leave on server.");
        return;
      }
    }
    const req: LeaveReq = {
      id: elServerId,
      staffId: person.id,
      name: pName,
      dept: person.dept,
      type: "Emergency (EL)",
      from: (isLiveServerMode() ? klDateOffset(0) : "2026-12-20"),
      to: (isLiveServerMode() ? klDateOffset(0) : "2026-12-20"),
      halfDay: elTiming === "mid_shift" ? "PM Half-Day" : "Full Day",
      days: elTiming === "mid_shift" ? 0.5 : 1,
      reason: elReason.trim() || "Emergency Leave",
      status: "Approved",
      decidedBy: staff.shortLabel,
      decidedAt: t,
      elTiming,
      handoverDone: elTiming === "mid_shift",
      advice:
        elTiming === "pre_shift"
          ? "Pre-Shift EL: full-day roster EL, removed from room dispatch"
          : "Mid-Shift EL: partial clock-out + " + (elPreview?.room ? "Room " + elPreview.room + " → " + (elPreview.reassignedTo || "dispatch pool") : "no current room") + " + " + (elPreview?.duties.length || 0) + " floor duty handover(s)",
    };

    setSa((prev) => {
      let next: StaffAppState = {
        ...prev,
        leaves: [req, ...prev.leaves],
        emergencyLeave: [{ staffId: person.id, name: pName, date: (isLiveServerMode() ? klDateOffset(0) : "2026-12-20"), by: staff.shortLabel, at: t, timing: elTiming }, ...prev.emergencyLeave],
        people: prev.people.map((x) =>
          x.id === person.id ? { ...x, status: "Emergency Leave", clockOut: elTiming === "mid_shift" ? t : x.clockOut } : x
),
        auditLogs: [
          {
            id: "au-" + Date.now(),
            module: "Leave",
            action: elTiming === "pre_shift" ? "Pre-Shift Emergency Leave (EL)" : "Mid-Shift Emergency Leave (EL)",
            detail: pName + " · " + req.advice,
            by: displayName(staff),
            dept: staff.dept,
            at: t,
          },
          ...prev.auditLogs,
        ],
      };
      next = writeRosterLeave(next, req);
      return next;
    });

    if (elAttendant) {
      void runHkAction(
        setState,
        (prev) => applyEmergencyLeave(prev, elAttendant).state,
        { action: "emergency_leave", uid: elAttendant.uid, duties: elDuties.map((d) => ({ id: d.id, title: d.name + " · " + d.area })) },
        onToast,
      );
    }
    onToast((elTiming === "pre_shift" ? "Pre-Shift EL" : "Mid-Shift EL") + " recorded for " + pName + " by " + staff.shortLabel + " · deducted from Annual Leave (or Unpaid if exhausted) & evening OT checked");
    setTab("approvals");
  };

  // WIZ-8: Inline Entitlements editor with Audit Log
  const updateEntField = (staffId: string, field: keyof LeaveEntitlement, val: number) => {
    const cleanVal = Math.max(0, isNaN(val) ? 0 : val);
    const t = nowShortTime();
    setSa((prev) => {
      const row = prev.entitlements.find((e) => e.staffId === staffId);
      return {
        ...prev,
        entitlements: prev.entitlements.map((e) => (e.staffId === staffId ? { ...e, [field]: cleanVal } : e)),
        auditLogs: [
          { id: "au-ent-" + Date.now(), module: "Leave", action: "Entitlement Edited", detail: (row ? shownStaffName(row.name, row.staffId) : staffId) + " · " + String(field) + " → " + cleanVal, by: displayName(staff), dept: staff.dept, at: t },
          ...prev.auditLogs,
        ],
      };
    });
  };

  const visibleApprovals = isHm || staff.role === "hr" || (staff.role === "admin" || staff.role === "superuser") ? sa.leaves : isHod ? sa.leaves.filter((l) => l.dept === staff.dept) : [];
  const pendingCount = visibleApprovals.filter((l) => l.status === "Pending HOD" || l.status === "Pending HM").length;
  const canShowElTab = canManageEl || isSup;
  const canSeeLog = canViewApprovals || hasLeaveAdmin;
  const showManagerTabs = managerView && (canViewApprovals || canShowElTab || isHrOrAdmin || hasLeaveAdmin);
  const activeTab = !showManagerTabs
    ? "apply"
    : tab === "approvals" && !canViewApprovals
      ? "apply"
      : tab === "el" && !canShowElTab
      ? "apply"
      : tab === "log" && !canSeeLog
      ? "apply"
      : tab;

  const limitAlerts = sa.auditLogs.filter(
    (a) => a.action === "Leave Limit Exceeded (Blocked)" && (isHm || staff.role === "hr" || a.dept === staff.dept)
);

  return (
    <div>
      {showManagerTabs && <div className="seg att-tabs" style={{ marginBottom: 12 }}>
        <button className={activeTab === "apply" ? "active" : ""} onClick={ () => setTab("apply")}>{tx("Apply Leave")}</button>
        {canViewApprovals && <button className={activeTab === "approvals" ? "active" : ""} onClick={ () => setTab("approvals")}>{tx("Approvals (")}{pendingCount})</button>}
        {canShowElTab && <button className={activeTab === "el" ? "active" : ""} onClick={ () => setTab("el")}>{tx("Emergency Leave (EL)")}</button>}
        {canSeeLog && <button className={activeTab === "log" ? "active" : ""} data-testid="leave-log-tab" onClick={() => setTab("log")}>{tx("Leave Log")}</button>}
        {canSeeStatutory && <button className={activeTab === "entitlements" ? "active" : ""} onClick={ () => setTab("entitlements")}>{tx("Entitlements")}</button>}
      </div>}

      {isSup && showManagerTabs && (
        <div className="box amber small">
          <strong>{tx("HK Supervisor permission boundary:")}</strong> {tx("You can apply for your own leave and review Mid-Shift EL handovers, while Leave & EL approvals belong strictly to HOD & HM.")}
        </div>
)}

      {activeTab === "apply" && (
        <>
          {(() => {
            const pendingMine = sa.leaves.filter((l) => l.staffId === meId && (l.status === "Pending HOD" || l.status === "Pending HM"));
            const held = (types: LeaveType[]) => pendingMine.filter((l) => types.includes(l.type)).reduce((sum, l) => sum + (l.days || 0), 0);
            const usedFromLeaves = sa.leaves.filter((l) => l.staffId === meId && l.status === "Approved" && (l.type === "Annual" || l.type === "Emergency (EL)")).reduce((sum, l) => sum + (Number(l.days) || 0), 0);
            const annualRow = liveLeaveBal?.al
              ? { label: "Annual Leave", total: liveLeaveBal.al.entitlement, used: liveLeaveBal.al.used, pending: liveLeaveBal.al.pendingHoldback, available: liveLeaveBal.al.available }
              : myEnt
              ? { label: "Annual Leave", total: myEnt.annualTotal, used: Math.max(myEnt.annualUsed, usedFromLeaves), pending: held(["Annual", "Emergency (EL)"]) }
              : null;
            const rows: { label: string; total: number; used: number; pending: number; available?: number }[] = annualRow ? [annualRow] : [];
            return (
              <div className="box" data-testid="staff-leave-balances" style={{ marginBottom: 12 }}>
                <div className="row" style={{ flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
                  <h3 className="h3" style={{ marginBottom: 0 }}>{tr(sa.lang, "My Leave Balances")}</h3>
                </div>
                {rows.length === 0 && <div className="small">{tx("No entitlement record found for this staff member.")}</div>}
                {rows.length > 0 && (
                  <div style={{ maxWidth: 280 }}>
                    {rows.map((rw) => {
                      // Never clamp at 0: an overdrawn balance is shown as a negative number.
                      const available = rw.available ?? rw.total - rw.used - rw.pending;
                      return (
                        <div key={rw.label} className="box soft" style={{ marginBottom: 0, padding: 10 }}>
                          <div className="small" style={{ fontWeight: 800 }}>{tr(sa.lang, rw.label)}</div>
                          <div data-testid="leave-balance-available" style={{ fontSize: 22, fontWeight: 800, color: available < 0 ? "#b91c1c" : undefined }}>{available}<span className="small"> / {rw.total}d</span>{available < 0 && <span className="pill p-red" data-testid="leave-balance-overdrawn" style={{ marginLeft: 8, verticalAlign: "middle" }}>{tr(sa.lang, "Overdrawn")}</span>}</div>
                          <div className="small" data-testid="leave-balance-used">{tr(sa.lang, "Used")} {rw.used}{tx("d · Pending holdback")} {rw.pending}d</div>
                          <div className="small">{tx("Includes carried forward leave · shared by AL and EL")}</div>
                        </div>
                      );
                    })}
                  </div>
                )}
                <div className="small" style={{ marginTop: 8 }}>{tx("Available = entitlement − approved/used − pending holdback (requests awaiting HOD/HM approval).")}</div>
              </div>
            );
          })()}
          <div className="box">
            <h3 className="h3">{tx("Apply for Leave (EA 1955 · Self-Service)")}</h3>
            <div className="grid-2" style={{ gap: 8 }}>
              {isHr && (
                <div>
                  <label className="small" htmlFor="leave-staff" style={{ fontWeight: 700 }}>{tx("Staff")}</label>
                  <select id="leave-staff" className="sel" data-testid="leave-staff" value={applyStaffId} onChange={(e) => setApplyStaffId(e.target.value)}>
                    {sa.people.filter((p) => p.active && p.role !== "admin" && p.role !== "superuser").map((p) => (
                      <option key={p.id} value={p.id}>{displayName(p)}</option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="small" htmlFor="leave-type" style={{ fontWeight: 700 }}>{tx("Leave Type")}</label>
                <select id="leave-type" className="sel" value={leaveType} onChange={(e) => setLeaveType(e.target.value as LeaveType)}>
                  {SELF_APPLY_LEAVE_TYPES.filter((lt) => sa.adminCfg.activeLeaveTypes[lt]).map((lt) => (
                    <option key={lt} value={lt}>{leaveTypeLabel(lt)}</option>
))}
                </select>
              </div>
              <div>
                <label className="small" style={{ fontWeight: 700 }}>{tx("Duration Mode")}</label>
                <select className="sel" value={halfDay} onChange={(e) => setHalfDay(e.target.value as typeof halfDay)}>
                  <option>{tx("Full Day")}</option>
                  <option>{tx("AM Half-Day")}</option>
                  <option>{tx("PM Half-Day")}</option>
                </select>
              </div>
              <div>
                <label className="small" style={{ fontWeight: 700 }}>{tx("From Date")}</label>
                <input className="inp" type="date" min={isHr ? undefined : leaveToday()} value={from} onChange={(e) => { setFrom(e.target.value); if (to < e.target.value) setTo(e.target.value); }} />
              </div>
              <div>
                <label className="small" style={{ fontWeight: 700 }}>{tx("To Date")}</label>
                <input className="inp" type="date" min={isHr ? undefined : leaveToday()} value={halfDay !== "Full Day" ? from : to} disabled={halfDay !== "Full Day"} onChange={(e) => setTo(e.target.value)} />
              </div>
            </div>

            {requiresProof(leaveType) && (
              <div className="box soft" style={{ marginTop: 10, marginBottom: 0 }}>
                <div className="row">
                  <div>
                    <strong className="small">{tx("📎 Required Supporting Proof (")}{leaveType}{tx(") → Private R2")} <code>{tx("leave-mc/")}</code></strong>
                    <div className="small">{mcUploaded ? tx("Uploaded: leave-mc/") + meId + "/" + mcUploaded : tx("Upload MC / Hospitalisation / Birth certificate photo (never visible to FO staff).")}</div>
                  </div>
                  <PhotoCaptureButton
                    slot={"leave-mc-" + meId}
                    kind="leave_mc"
                    label={tx("Upload Proof Photo")}
                    capturedUrl={mcPhoto?.dataUrl}
                    className={"btn sm " + (mcUploaded ? "green" : "blue")}
                    onCaptured={(photo) => {
                      setMcPhoto(photo);
                      setMcUploaded(leaveType.replace(/[^A-Z]/gi, "") + "-" + from + ".jpg");
                    }}
                    onError={(message) => onToast(message)}
                  >
                    {mcUploaded ? tx("✓ Proof Attached") : tx("Upload Proof Photo")}
                  </PhotoCaptureButton>
                </div>
              </div>
)}

            <div className="small" data-testid="leave-days-preview" style={{ marginTop: 8 }}>
              {tr(sa.lang, "Working days")}: <strong>{days}</strong>.{SHOW_PUBLIC_HOLIDAYS_UI ? " " + tr(sa.lang, "Sundays and public holidays are excluded.") : ""}
            </div>
            <div className="box soft" style={{ marginTop: 10, marginBottom: 0 }}>
              <div className="small">
                {isLiveServerMode() ? (
                  liveAdvRows.length ? (
                    <div data-testid="live-leave-advisor">
                      {liveAdvRows.map((row) => (
                        <div key={row.date}>
                          <strong>{tx("Live Leave Advisor (")}{row.date}):</strong> {row.occupancyPct}{tx("% occupancy")}{row.checkouts !== null && row.checkouts !== undefined ? " (" + row.checkouts + " " + tx("CO") + ")" : ""} · <strong>{computeSameDeptOff(row.date, staff.dept)}</strong> {tx(staff.dept)} {tx("staff already off/on leave · Load:")} <strong>{row.load}</strong>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <span data-testid="live-leave-advisor"><strong>{tx("Leave Advisor (")}{from}):</strong> {liveAdvisorWaiting}</span>
                  )
                ) : (
                  <><strong>{tx("Live 70-Day Leave Advisor (")}{from}):</strong> {advRow.occ}{tx("% occupancy (")}{advRow.co} {tx("CO) ·")} <strong>{liveSameDeptOff}</strong> {tx(staff.dept)} {tx("staff already off/on leave · Load:")} <strong>{advRow.load}</strong></>
                )}
              </div>
            </div>

            <input className="inp" style={{ marginTop: 8 }} placeholder={tx("Reason for leave...")} value={reason} onChange={(e) => setReason(e.target.value)} />
            <button
              className="btn blue full"
              style={{ marginTop: 10 }}
              disabled={!reason.trim() || days <= 0 || (requiresProof(leaveType) && !mcUploaded)}
              data-testid="submit-leave"
              onClick={submitLeave}
            >
              {tx("Submit")}
            </button>
          </div>

          {(() => {
            const today = leaveToday();
            const mine = sa.leaves.filter((l) => l.staffId === meId);
            const isPending = (l: LeaveReq) => l.status === "Pending HOD" || l.status === "Pending HM";
            const status = mine.filter((l) => isPending(l) || (l.status === "Approved" && today < l.from)).sort((a, b) => a.from.localeCompare(b.from));
            const currentYear = Number(klDateOffset(0).slice(0, 4));
            const lastYear = currentYear - 1;
            const takenWindow = mine.filter((l) => l.status === "Approved" && today >= l.from && (Number(String(l.from).slice(0, 4)) === currentYear || Number(String(l.from).slice(0, 4)) === lastYear));
            const daysForYear = (year: number) => takenWindow.filter((l) => Number(String(l.from).slice(0, 4)) === year).reduce((sum, l) => sum + (Number(l.days) || 0), 0);
            const formatDays = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10));
            const taken = takenWindow.filter((l) => Number(String(l.from).slice(0, 4)) === takenYear).sort((a, b) => b.from.localeCompare(a.from));
            const closed = mine.filter((l) => l.status === "Rejected" || l.status === "Cancelled").sort((a, b) => b.from.localeCompare(a.from));
            const row = (l: LeaveReq, muted = false) => (
              <div key={l.id} className="row" data-testid="my-leave-row" style={{ padding: "8px 0", borderTop: "1px solid #e3ebf6", alignItems: "flex-start", opacity: muted ? 0.65 : 1 }}>
                <div style={{ minWidth: 0 }}>
                  <strong>{leaveTypeLabel(l.type)}</strong> · {l.from}{l.to !== l.from ? " → " + l.to : ""} ({l.days}d · {tx(l.halfDay)})
                  {l.isBackdated ? <span className="pill p-amber" data-testid="backdated-badge" style={{ marginLeft: 4 }}>{tx("Backdated")}</span> : null}
                  {(() => {
                    if (!isPayrollTaggedLeaveType(l.type)) return null;
                    const tag = payrollMonthForLeave(l.from, l.to, sa.salaryCutoff || DEFAULT_SALARY_CUTOFF);
                    if (!tag.showTag) return null;
                    return <span className="pill p-amber" data-testid="leave-payroll-month" style={{ marginLeft: 4 }}>{tag.split ? tr(sa.lang, "Split payroll") : tr(sa.lang, "Next payroll")}: {tag.months.map((m) => m.label).join(" · ")} ({tr(sa.lang, "after cut-off")} {tag.endDay})</span>;
                  })()}
                  <div className="small" data-testid="leave-remarks" style={{ overflowWrap: "anywhere" }}>{tx("Remarks:")} {l.reason.trim() || tx("No remarks")}</div>
                  {isPending(l) && (
                    <div className="small" data-testid="leave-waiting" style={{ marginTop: 2, color: "#92400e" }}>
                      {tx("Waiting on")} {approverOf(sa, l)}{l.waitingSinceMs !== undefined ? " · " + waitingLabel(l.waitingSinceMs) : ""}
                    </div>
                  )}
                  {l.mcPhoto && <div className="small" style={{ color: "#0b63d6", overflowWrap: "anywhere" }}>📎 {l.mcPhoto.r2Path} {tx("(private R2)")}</div>}
                  {l.rejectReason && <div className="small" style={{ color: "#b91c1c" }}>{tx("Rejected:")} {l.rejectReason}</div>}
                </div>
                <div style={{ textAlign: "right" }}>
                  <span className={"pill " + (l.status === "Approved" ? "p-green" : muted ? "p-grey" : "p-amber")}>{tx(l.status)}</span>
                  {!muted && !isPastApprovedLeave(l) && (
                    <div style={{ marginTop: 6 }}>
                      <button className="btn grey sm" onClick={ () => void cancelLeave(l, true)}>{tx("Cancel Leave")}</button>
                    </div>
                  )}
                </div>
              </div>
            );
            return (
              <>
                <div className="box" data-testid="leave-approval-status">
                  <h3 className="h3">{tx("Approval Status (")}{status.length})</h3>
                  {status.length === 0 && <div className="small">{tx("No pending or upcoming leave.")}</div>}
                  {status.map((l) => row(l))}
                </div>
                <div className="box" data-testid="leave-taken">
                  <h3 className="h3">{tx("Leave Taken")}</h3>
                  <div className="row-start" data-testid="leave-taken-years" style={{ gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
                    <button type="button" className={"btn sm " + (takenYear === currentYear ? "blue" : "grey")} data-testid="leave-taken-year-current" onClick={() => setTakenYear(currentYear)}>
                      {currentYear} ({formatDays(daysForYear(currentYear))} {tx("days")})
                    </button>
                    <button type="button" className={"btn sm " + (takenYear === lastYear ? "blue" : "grey")} data-testid="leave-taken-year-last" onClick={() => setTakenYear(lastYear)}>
                      {lastYear} ({formatDays(daysForYear(lastYear))} {tx("days")})
                    </button>
                  </div>
                  {taken.length === 0 && <div className="small">{tx("No leave taken yet.")}</div>}
                  {taken.map((l) => row(l))}
                </div>
                {closed.length > 0 && (
                  <div className="box" data-testid="leave-closed">
                    <h3 className="h3">{tx("Rejected & Cancelled (")}{closed.length})</h3>
                    {closed.map((l) => row(l, true))}
                  </div>
                )}
              </>
            );
          })()}
        </>
)}

      {activeTab === "approvals" && canViewApprovals && (
        <div className="box">
          {limitAlerts.length > 0 && (
            <div className="box red small" style={{ marginBottom: 10 }}>
              <strong>{tx("Manager Alert — Leave Entitlement Exceeded (")}{limitAlerts.length}):</strong>
              {limitAlerts.slice(0, 3).map((a) => (
                <div key={a.id} style={{ marginTop: 4 }}>• {a.detail} ({a.at})</div>
))}
            </div>
)}
          <h3 className="h3">{tx("Unified Leave Approvals Inbox · 2-Step (HOD → HM)")}</h3>
          <div className="small" style={{ marginBottom: 10 }}>
            {tx("Self-approval blocked. Step 2 requires HM or Admin+HM. Final approval writes directly to Attendance Roster and auto-cancels overlapping unstarted OT.")}
          </div>
          {visibleApprovals.map((l) => {
            const notSelf = l.staffId !== meId;
            const canActStep1 = notSelf && l.status === "Pending HOD" && (isHm || (isHod && l.dept === staff.dept));
            const canActStep2 = notSelf && l.status === "Pending HM" && isHm;
            const showMc = l.mcPhoto && canViewMcPhoto(staff.role, sa, l.staffId, l.dept, staff.dept);
            const statutory = statutoryCheckFor(sa, l);
            const pastLocked = isPastApprovedLeave(l) && (!adminAccess.canApprove || !notSelf);
            return (
              <div key={l.id} className="box soft" data-testid={"approval-card-" + l.id} style={{ marginBottom: 10 }}>
                <div className="row" style={{ alignItems: "flex-start" }}>
                  <div>
                    <strong>{shownStaffName(l.name, l.staffId)}</strong> <span className="pill p-grey">{tx(l.dept)}</span> <span className="pill p-blue">{tx(l.type)}</span>
                    {l.isBackdated ? <span className="pill p-amber" data-testid="backdated-badge" style={{ marginLeft: 4 }}>{tx("Backdated")}</span> : null}
                    {(() => {
                      if (!isPayrollTaggedLeaveType(l.type)) return null;
                      const tag = payrollMonthForLeave(l.from, l.to, sa.salaryCutoff || DEFAULT_SALARY_CUTOFF);
                      if (!tag.showTag) return null;
                      return <span className="pill p-amber" data-testid="leave-payroll-month" style={{ marginLeft: 4 }}>{tag.split ? tr(sa.lang, "Split payroll") : tr(sa.lang, "Next payroll")}: {tag.months.map((m) => m.label).join(" · ")} ({tr(sa.lang, "after cut-off")} {tag.endDay})</span>;
                    })()}
                    {l.type === "Unpaid" || l.elDeductedFrom === "Unpaid" ? <span className="pill p-red" style={{ marginLeft: 4 }}>{tx("Unpaid Leave Flag")}</span> : null}
                    <div className="small" style={{ marginTop: 4 }}>
                      {l.from}{l.to !== l.from ? " → " + l.to : ""} ({l.days}d · {tx(l.halfDay)})
                    </div>
                    <div className="small" data-testid="leave-remarks" style={{ overflowWrap: "anywhere" }}>{tx("Remarks:")} {l.reason.trim() || tx("No remarks")}</div>
                    {statutory && (
                      <div className="small" data-testid="statutory-check" style={{ marginTop: 4, fontWeight: 800, color: statutory.used + statutory.applied > statutory.entitled ? "#b91c1c" : "#334155" }}>
                        {formatStatutoryCheck(statutory)}
                      </div>
                    )}
                    {l.advice && <div className="small" style={{ marginTop: 4, color: "#0b63d6", fontWeight: 700 }}>{l.advice}</div>}
                    {l.mcPhoto && (
                      <div className="small" style={{ marginTop: 4 }}>
                        {showMc ? (
                          <span className="pill p-green" style={{ whiteSpace: "normal", wordBreak: "break-word", display: "inline-block" }}>{tx("📎 Proof:")} {l.mcPhoto.r2Path} {tx("(Private R2)")}</span>
) : (
                          <span className="pill p-grey">{tx("🔒 Proof restricted to uploader, owning-dept HOD, HR, HM & Admin")}</span>
)}
                      </div>
)}
                    {l.hodBy && <div className="small" style={{ marginTop: 4 }}>{tx("Step 1 HOD:")} {l.hodBy} ({l.hodAt})</div>}
                    {l.decidedBy && <div className="small">{tx("Final:")} {l.decidedBy} ({l.decidedAt}){l.rejectReason ? " — " + l.rejectReason : ""}</div>}
                  </div>
                  <span className={"pill " + (l.status === "Approved" ? "p-green" : l.status === "Rejected" || l.status === "Cancelled" ? "p-red" : "p-amber")}>{tx(l.status)}</span>
                </div>

                {(canActStep1 || canActStep2) && (
                  <div style={{ marginTop: 8 }}>
                    <div className="row-start">
                      <button className="btn green sm" onClick={ () => approveStep(l)}>
                        {l.status === "Pending HOD" && !isHm ? tx("Approve Step 1 (HOD → HM)") : tx("Approve Final & Write Roster")}
                      </button>
                      <button className="btn red sm" onClick={ () => setRejectOpen(rejectOpen === l.id ? null : l.id)}>{tx("Reject")}</button>
                    </div>
                    {rejectOpen === l.id && (
                      <div style={{ marginTop: 8 }}>
                        <input className="inp" placeholder={tx("Required reject reason...")} value={rejectReason[l.id] || ""} onChange={(e) => setRejectReason({ ...rejectReason, [l.id]: e.target.value })} />
                        <button className="btn red sm" style={{ marginTop: 6 }} disabled={!(rejectReason[l.id] || "").trim()} onClick={ () => rejectStep(l)}>{tx("Confirm Reject")}</button>
                      </div>
)}
                  </div>
)}
                {l.status === "Approved" && !pastLocked && (isHm || staff.role === "hr" || (isHod && l.dept === staff.dept)) && (
                  <div style={{ marginTop: 6 }}>
                    <button className="btn grey sm" onClick={ () => void cancelLeave(l)}>{tx("Cancel Approved Leave & Refund")}</button>
                  </div>
)}
                {pastLocked && adminAccess.canRequest && (
                  <div style={{ marginTop: 6 }}>
                    <button className="btn grey sm" onClick={() => setTab("log")}>{tx("Open Leave Log to request deletion")}</button>
                  </div>
                )}
              </div>
);
          })}
        </div>
)}

      {activeTab === "el" && canShowElTab && (
        <div className="box">
          <h3 className="h3">{tx("Emergency Leave (EL) · Pre-Shift vs Mid-Shift")}</h3>
          {!canManageEl && !isSup ? (
            <div className="box red small" style={{ marginTop: 8 }}>
              <strong>{tx("Emergency Leave Approval Restricted:")}</strong> {tx("Only your Department HOD, Hotel Manager, or HR can submit or approve Emergency Leave.")}
            </div>
) : (
            <>
              <div className="small" style={{ marginBottom: 10 }}>
                {isSup
                  ? tx("HK Supervisor role on EL: review the current room and floor duties that will be handed over. HOD / HM approve EL.")
                  : tx("Emergency Leave removes the staff member from room dispatch. Both Pre-Shift & Mid-Shift EL deduct Annual Leave (or flag Unpaid) and auto-cancel unstarted evening OT.")}
              </div>
              <div className="grid-2" style={{ gap: 8 }}>
                <div>
                  <label className="small" style={{ fontWeight: 700 }}>{tx("Staff Member")}</label>
                  <select className="sel" value={elStaffId} onChange={(e) => setElStaffId(e.target.value)}>
                    {elCandidates.map((p) => (
                      <option key={p.id} value={p.id}>{displayName(p)} ({tx(p.dept)})</option>
))}
                  </select>
                </div>
                <div>
                  <label className="small" style={{ fontWeight: 700 }}>{tx("EL Timing")}</label>
                  <div className="row-start" style={{ marginTop: 2 }}>
                    <button className={"btn sm " + (elTiming === "pre_shift" ? "blue" : "grey")} onClick={ () => setElTiming("pre_shift")}>{tx("Pre-Shift EL")}</button>
                    <button className={"btn sm " + (elTiming === "mid_shift" ? "blue" : "grey")} onClick={ () => setElTiming("mid_shift")}>{tx("Mid-Shift EL")}</button>
                  </div>
                </div>
              </div>

              {elTiming === "pre_shift" ? (
                <div className="box soft" style={{ marginTop: 10 }}>
                  <strong>{tx("Pre-Shift EL Action:")}</strong> {tx("Marks full-day EL on Attendance roster, deducts 1d Annual Leave (or Unpaid), auto-cancels unstarted OT, and keeps the staff member out of today's room dispatch.")}
                </div>
) : (
                <div className="box amber" style={{ marginTop: 10 }} data-testid="mid-shift-el-handover">
                  <strong>{tx("Mid-Shift EL Handover")}</strong>
                  <div className="small" style={{ marginTop: 4 }}>{tx("Records partial shift clock-out, auto-cancels any unstarted evening OT, and removes")} {elPerson ? displayName(elPerson) : tx("this staff member")} {tx("from room dispatch.")}</div>
                  <div className="small" style={{ marginTop: 8 }} data-testid="el-current-room">
                    <strong>{tx("Current room:")}</strong> {elRoom ? "" + tx("Room") + " " + elRoom.number + " " + tx("(Floor") + " " + elRoom.floor + ") → " + (elPreview?.reassignedTo || tx("returned to the dispatch pool")) : tx("None assigned")}
                  </div>
                  <div className="small" style={{ marginTop: 6 }} data-testid="el-floor-duties">
                    <strong>{tx("Floor cleaning duties:")}</strong> {elDuties.length === 0 ? tx("None assigned") : ""}
                    {(elPreview?.duties || []).map((d, i) => <div key={i}>{d.title} → {d.to}</div>)}
                  </div>
                </div>
)}

              {!isSup && (
                <>
                  <input className="inp" style={{ marginTop: 8 }} placeholder={tx("Emergency leave reason...")} value={elReason} onChange={(e) => setElReason(e.target.value)} />
                  <button className="btn red full" style={{ marginTop: 10 }} disabled={!canManageEl} onClick={submitEmergencyLeave}>
                    {tx("Confirm")} {elTiming === "pre_shift" ? tx("Pre-Shift EL") : tx("Mid-Shift EL + Handover")}
                  </button>
                </>
)}
            </>
)}
        </div>
)}

      {activeTab === "log" && canSeeLog && (
        <LeaveAdminPanel sa={sa} setSa={setSa} staff={staff} meId={meId} scope={hasLeaveAdmin ? sa.leaves : visibleApprovals} onToast={onToast} onVoided={refundCancelledLeave} />
      )}

      {activeTab === "entitlements" && canSeeStatutory && (
        <div className="box" data-testid="statutory-leave-entitlements">
          <h3 className="h3">{tx("Staff Leave Entitlements (AL, MC, HL, ML, PL, CL, MRL)")}</h3>
          <div className="small" style={{ marginBottom: 8 }}>{tx("AL 14 days under 5 years / 18 days at 5+ years. MC 14. HL 60. ML 98 consecutive days (Female). PL 7 consecutive days (Male). CL 3 days (parent, spouse, child); 2 days (sibling). MRL 3 working days. Every inline edit writes to the Audit Log.")}</div>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr><th>{tx("Staff")}</th><th>{tx("Dept")}</th><th>{tx("AL")}</th><th>{tx("MC")}</th><th>{tx("HL")}</th><th>{tx("CL")}</th><th>{tx("ML (98d)")}</th><th>{tx("PL (7d)")}</th><th>{tx("MRL (3d)")}</th><th>{tx(SHOW_PUBLIC_HOLIDAYS_UI ? "Repl (PH)" : "Repl")}</th><th>{tx("Unpaid")}</th></tr>
              </thead>
              <tbody>
                {sa.entitlements.map((e) => (
                  <tr key={e.staffId}>
                    <td><strong>{shownStaffName(e.name, e.staffId)}</strong></td>
                    <td>{tx(e.dept)}</td>
                    <td><input className="inp" style={{ width: 52, padding: "3px 5px" }} type="number" min={0} value={e.annualTotal} onChange={(ev) => updateEntField(e.staffId, "annualTotal", Number(ev.target.value))} /></td>
                    <td><input className="inp" style={{ width: 52, padding: "3px 5px" }} type="number" min={0} value={e.mcTotal} onChange={(ev) => updateEntField(e.staffId, "mcTotal", Number(ev.target.value))} /></td>
                    <td><input className="inp" style={{ width: 52, padding: "3px 5px" }} type="number" min={0} value={e.hospTotal} onChange={(ev) => updateEntField(e.staffId, "hospTotal", Number(ev.target.value))} /></td>
                    <td><input className="inp" style={{ width: 46, padding: "3px 5px" }} type="number" min={0} value={e.compTotal} onChange={(ev) => updateEntField(e.staffId, "compTotal", Number(ev.target.value))} /></td>
                    <td><input className="inp" style={{ width: 52, padding: "3px 5px" }} type="number" min={0} value={e.maternityTotal} onChange={(ev) => updateEntField(e.staffId, "maternityTotal", Number(ev.target.value))} /></td>
                    <td><input className="inp" style={{ width: 46, padding: "3px 5px" }} type="number" min={0} value={e.paternityTotal} onChange={(ev) => updateEntField(e.staffId, "paternityTotal", Number(ev.target.value))} /></td>
                    <td><input className="inp" style={{ width: 46, padding: "3px 5px" }} type="number" min={0} value={e.marriageTotal ?? 3} onChange={(ev) => updateEntField(e.staffId, "marriageTotal", Number(ev.target.value))} /></td>
                    <td><input className="inp" style={{ width: 46, padding: "3px 5px" }} type="number" min={0} value={e.replTotal} onChange={(ev) => updateEntField(e.staffId, "replTotal", Number(ev.target.value))} /></td>
                    <td><span className={"pill " + (e.unpaidUsed > 0 ? "p-red" : "p-grey")}>{e.unpaidUsed}d</span></td>
                  </tr>
))}
              </tbody>
            </table>
          </div>
          <ImportCsvXlsx template="leave_entitlements" sa={sa} setSa={setSa} staff={staff} onToast={onToast} compact />
        </div>
)}
    </div>
);
}
