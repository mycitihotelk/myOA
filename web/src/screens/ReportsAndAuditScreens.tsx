import { isHkAssignableStaff } from "../allocation";
import { ImportCsvXlsx, ImportTemplateKey, IMPORT_TEMPLATES } from "../components/ImportCsvXlsx";
import React, { useEffect, useRef, useState } from "react";
import { StaffProfile, displayName, shownStaffName, nicknameText } from "../types";
import { AppState } from "../data";
import {
  StaffAppState,
  AuditModule,
  canViewPerformance,
  canViewAuditLog,
  isEffectiveHm,
  isDeptHod,
  nowShortTime,
  staffIdForRole,
  buildPayroll16Rows,
  csvCell,
  getPreLockWarnings,
  filterPeopleForViewer,
  isStaffPublicHoliday,
  klDateOffset,
  applyCutoffSettings,
  cutoffSettingsFromUnknown,
} from "../staffData";
import { tr, tx } from "../i18nV33";
import { apiDownloadOperationalHoursCsv, apiExportBackup, apiGetOperationalHoursReport, apiGetRegisterReport, apiGetSettings, isLiveServerMode } from "../apiClient";
import { downloadXlsx, printHtmlDocument } from "../lib/xlsxExport";
import { payrollMonthForDate } from "../payrollCutoff";
import { cutoffPeriod, DEFAULT_OT_CUTOFF, DEFAULT_SALARY_CUTOFF, isPayrollTaggedLeaveType, payrollMonthForLeave } from "../payrollCutoff";
import { SHOW_PUBLIC_HOLIDAYS_UI, rosterShiftDisplay } from "../uiFlags";

interface Props {
  sa: StaffAppState;
  setSa: React.Dispatch<React.SetStateAction<StaffAppState>>;
  state: AppState;
  staff: StaffProfile;
  onToast: (m: string) => void;
}

function performanceClockHhMm(raw?: string): string {
  const text = String(raw || "").trim();
  if (!text) return "";
  const ampm = text.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  if (ampm) {
    let hour = Number(ampm[1]);
    const suffix = ampm[3].toUpperCase();
    if (suffix === "PM" && hour < 12) hour += 12;
    if (suffix === "AM" && hour === 12) hour = 0;
    return String(hour).padStart(2, "0") + ":" + ampm[2];
  }
  const hhmm = text.match(/(\d{2}):(\d{2})/);
  return hhmm ? hhmm[1] + ":" + hhmm[2] : text;
}

function performanceDayView(
  day: StaffAppState["roster"][string][number],
  me: StaffAppState["people"][number],
  sa: StaffAppState,
  today: string,
): { status: string; statusLabel: string; pillClass: string; clockIn: string; clockOut: string; lateMin: number; punchLabel: string } {
  const rec = (sa.dailyLedger || []).find((r) => r.staffId === me.id && r.date === day.date);
  const clockIn = performanceClockHhMm(day.date === today ? (me.clockIn || rec?.clockIn) : rec?.clockIn);
  const clockOut = performanceClockHhMm(day.date === today ? (me.clockIn ? me.clockOut : rec?.clockOut) : rec?.clockOut);
  const lateMin = day.date === today ? Number(me.lateMin || rec?.lateMin || 0) : Number(rec?.lateMin || 0);
  const earlyOutMin = day.date === today ? Number(me.earlyOutMin || rec?.earlyOutMin || 0) : Number(rec?.earlyOutMin || 0);
  const punchLabel = clockIn
    ? (clockOut ? tx("In") + " " + clockIn + " · " + tx("Out") + " " + clockOut : tx("In") + " " + clockIn + " · " + tx("On shift"))
    : "";
  if (day.date > today) {
    return { status: "Upcoming", statusLabel: tx("Upcoming"), pillClass: "p-grey", clockIn, clockOut, lateMin, punchLabel: "" };
  }
  if ((me.attendanceStartsFrom && day.date < me.attendanceStartsFrom) || day.statusCode === "NS") {
    return { status: "NS", statusLabel: "NS", pillClass: "p-grey", clockIn, clockOut, lateMin, punchLabel };
  }
  if (day.kind === "leave" || rec?.status === "Leave") {
    return { status: "Leave", statusLabel: tx("Leave"), pillClass: "p-blue", clockIn, clockOut, lateMin, punchLabel };
  }
  if (day.kind === "off" || rec?.status === "Off") {
    return { status: "Off", statusLabel: tx("Off"), pillClass: "p-grey", clockIn, clockOut, lateMin, punchLabel };
  }
  if (day.kind === "rest" || rec?.status === "Rest") {
    return { status: "Rest", statusLabel: tx("Rest"), pillClass: "p-grey", clockIn, clockOut, lateMin, punchLabel };
  }
  if (rec?.status === "Absent" || (day.date < today && day.kind === "work" && !clockIn) || (day.date === today && me.status === "Absent")) {
    return { status: "Absent", statusLabel: tx("Absent"), pillClass: "p-red", clockIn, clockOut, lateMin, punchLabel };
  }
  if (lateMin > 0 || rec?.status === "Late" || (day.date === today && me.status === "Late")) {
    return { status: "Late", statusLabel: tx("Late") + (lateMin > 0 ? " +" + lateMin + "m" : ""), pillClass: "p-amber", clockIn, clockOut, lateMin, punchLabel };
  }
  if (earlyOutMin > 0) {
    return { status: "Early-Out", statusLabel: tx("Early-Out"), pillClass: "p-amber", clockIn, clockOut, lateMin, punchLabel };
  }
  if (clockIn) {
    return { status: "On Time", statusLabel: tx("On Time"), pillClass: "p-green", clockIn, clockOut, lateMin, punchLabel };
  }
  return { status: day.kind === "work" ? "On Time" : day.kind, statusLabel: day.kind === "work" ? tx("On Time") : day.kind, pillClass: day.kind === "work" ? "p-green" : "p-grey", clockIn, clockOut, lateMin, punchLabel };
}

export function MyPerformanceCard({ sa, staff, setSa, onToast }: { sa: StaffAppState; staff: StaffProfile; setSa?: React.Dispatch<React.SetStateAction<StaffAppState>>; onToast?: (m: string) => void }) {
  const livePerf = isLiveServerMode();
  const meId = livePerf && staff.id ? staff.id : staffIdForRole(staff.role);
  const todayPerf = livePerf ? klDateOffset(0) : "2026-12-20";
  const [periodKey, setPeriodKey] = useState(() => payrollMonthForDate(todayPerf, sa.salaryCutoff).key);
  useEffect(() => {
    if (!livePerf || !meId) return;
    apiGetRegisterReport(meId, periodKey).then((res) => {
      const entries = Array.isArray(res.ledgers) ? res.ledgers : Array.isArray(res.entries) ? res.entries : [];
      if (!setSa) {
        console.error("performance.register_no_setter", meId);
        return;
      }
      setSa((prev) => ({
        ...prev,
        dailyLedger: [
          ...(prev.dailyLedger || []).filter((x) => x.staffId !== meId),
          ...entries.map((r) => ({
            id: String(r.id || meId + "-" + r.work_date),
            staffId: meId,
            date: String(r.work_date || ""),
            clockIn: r.clock_in_time ? String(r.clock_in_time) : undefined,
            clockOut: r.clock_out_time ? String(r.clock_out_time) : undefined,
            status: (String(r.day_type || "") === "AL" || String(r.day_type || "") === "MC" || String(r.day_type || "") === "EL" || String(r.leave_type || "")
              ? "Leave"
              : String(r.day_type || "") === "R"
                ? "Rest"
                : Number(r.late_minutes || 0) > 0
                  ? "Late"
                  : r.clock_in_time
                    ? "Present"
                    : "Absent") as "Present" | "Late" | "Absent" | "Leave" | "Rest",
            lateMin: Number(r.late_minutes || 0),
            earlyOutMin: Number(r.early_out_minutes || 0),
            leaveType: r.leave_type ? String(r.leave_type) as StaffAppState["dailyLedger"][number]["leaveType"] : undefined,
            workedMin: Math.round(Number(r.normal_shift_hours || 0) * 60),
            autoBreakMin: 60,
          })),
        ],
      }));
    }).catch((err) => {
      console.error("performance.register_failed", err instanceof Error ? err.message : String(err));
      onToast?.(err instanceof Error ? err.message : "Could not load performance history.");
    });
  }, [livePerf, meId, periodKey]);
  const me = sa.people.find((p) => p.id === meId) || (livePerf
    ? ({ id: staff.id || "", name: staff.name, nickname: staff.nickname, status: "Not in yet" } as StaffAppState["people"][number])
    : sa.people[0]);
  const myRoster = sa.roster[me.id] || [];
  const perfToday = livePerf ? klDateOffset(0) : "2026-12-20";
  let onTime = 0, late = 0, earlyOut = 0, absent = 0, leave = 0, holiday = 0, notStarted = 0;
  for (const d of myRoster) {
    if (me.attendanceStartsFrom && d.date < me.attendanceStartsFrom) { notStarted += 1; continue; }
    if (isStaffPublicHoliday(me, d.date, sa).isPh) { holiday += 1; continue; }
    if (d.kind === "leave") { leave += 1; continue; }
    if (d.kind === "off" || d.kind === "rest") continue;
    if (d.date > perfToday) {
      // M074: Future dates are scheduled, never counted as attended/on-time
      continue;
    } else if (d.date === perfToday) {
      if (me.status === "Absent") absent += 1;
      else if (me.lateMin && me.lateMin > 0) late += 1;
      else if (me.earlyOutMin && me.earlyOutMin > 0) earlyOut += 1;
      else if (me.clockIn || !livePerf) onTime += 1;
    } else {
      const rec = (sa.dailyLedger || []).find((r) => r.staffId === me.id && r.date === d.date);
      if (rec) {
        if (rec.status === "Absent") absent += 1;
        else if (rec.status === "Late" || (rec.lateMin && rec.lateMin > 0)) late += 1;
        else if (rec.earlyOutMin && rec.earlyOutMin > 0) earlyOut += 1;
        else onTime += 1;
      } else if (!livePerf) {
        onTime += 1;
      }
    }
  }
  const denom = onTime + late + earlyOut + absent + leave + holiday;
  const onTimePct = denom > 0 ? Math.round((onTime / denom) * 100) : 0;
  return (
    <div className="box">
      <h3 className="h3">{sa.lang === "en" ? tx("My Performance") : tr(sa.lang, "My Performance")} · {displayName(me)}</h3>
      <div className="row-start" data-testid="performance-period-switch" style={{ flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
        <button className="btn grey sm" onClick={() => {
          const [y, m] = periodKey.split("-").map(Number);
          setPeriodKey(m === 1 ? (y - 1) + "-12" : y + "-" + String(m - 1).padStart(2, "0"));
        }}>{tx("Prev")}</button>
        <span className="small">{periodKey}</span>
        <button className="btn grey sm" onClick={() => {
          const [y, m] = periodKey.split("-").map(Number);
          setPeriodKey(m === 12 ? (y + 1) + "-01" : y + "-" + String(m + 1).padStart(2, "0"));
        }}>{tx("Next")}</button>
        <button className="btn outline sm" data-testid="performance-xlsx" onClick={() => {
          const rows = myRoster.map((d) => {
            const view = performanceDayView(d, me, sa, perfToday);
            return [d.date, view.status, view.clockIn, view.clockOut, view.lateMin];
          });
          downloadXlsx("my-performance-" + periodKey + ".xlsx", [{ name: "Performance", rows: [["Date", "Status", "Clock In", "Clock Out", "LateMin"], ...rows] }]);
        }}>{tx("Download Excel (.xlsx)")}</button>
        <button className="btn outline sm" data-testid="performance-pdf" onClick={() => {
          printHtmlDocument(tx("My Performance"), "<h1>" + tx("My Performance") + "</h1><p>" + periodKey + "</p><p>" + onTimePct + "%</p>");
        }}>{tx("Save PDF")}</button>
      </div>
      <div className="row" style={{ gap: 14, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
        <svg width="96" height="96" viewBox="0 0 36 36" aria-label={tx("Attendance performance donut")}>
          <circle cx="18" cy="18" r="15.915" fill="transparent" stroke="#e2e8f0" strokeWidth="3.5" />
          <circle cx="18" cy="18" r="15.915" fill="transparent" stroke="#16a34a" strokeWidth="3.5" strokeDasharray={onTimePct + " " + (100 - onTimePct)} strokeDashoffset="25" />
          <text x="18" y="20" textAnchor="middle" fontSize="7" fontWeight="700" fill="#0f172a">{onTimePct}%</text>
        </svg>
        <div style={{ flex: 1, minWidth: 160 }}>
          <div className="row-start" style={{ flexWrap: "wrap", gap: 6 }}>
            <span className="pill p-green">{tx("On Time:")} {onTime}</span>
            <span className="pill p-amber">{tx("Late:")} {late}</span>
            <span className="pill p-purple">{tx("Early-Out:")} {earlyOut}</span>
            <span className="pill p-red">{tx("Absent:")} {absent}</span>
            <span className="pill p-blue">{tx("Leave:")} {leave}</span>
            {SHOW_PUBLIC_HOLIDAYS_UI && <span className="pill p-purple">{tx("Holiday:")} {holiday}</span>}
            {notStarted > 0 && <span className="pill p-grey">{tx("Not Started (NS):")} {notStarted}</span>}
          </div>
          <div className="small" style={{ marginTop: 6 }}>{tx("Exact period attendance breakdown (")}{myRoster.length} {tx("roster days).")}</div>
        </div>
      </div>
      {myRoster.map((d) => {
        const view = performanceDayView(d, me, sa, perfToday);
        return (
          <div key={d.date} className="row" data-testid={"performance-day-" + d.date} style={{ padding: "5px 0", borderBottom: "1px solid #e2e8f0" }}>
            <span className="small"><strong>{d.label}</strong> ({d.date}) · {rosterShiftDisplay(d.kind, d.shift)}{view.punchLabel ? " · " + view.punchLabel : ""}</span>
            <span className={"pill " + view.pillClass} data-testid={"performance-status-" + d.date}>{view.statusLabel}</span>
          </div>
        );
      })}
    </div>
  );
}


/** NEW MODULE: Daily Owner Reporting Dashboard — Live Operational KPIs across all 135 rooms, HK, Maintenance, Linen Vendor & Operational Hours */
export function OwnerKpiDashboard({ sa, state, staff, from, to }: { sa: StaffAppState; state: AppState; staff: StaffProfile; from: string; to: string }) {
  const totalRooms = state.rooms.length;
  const releasedRooms = state.rooms.filter((r) => r.status === "Released").length;
  const dirtyRooms = state.rooms.filter((r) => r.status === "Dirty").length;
  const cleaningRooms = state.rooms.filter((r) => r.status === "Cleaning").length;
  const inspectRooms = state.rooms.filter((r) => r.status === "Ready for Inspection").length;
  const blockedRooms = state.rooms.filter((r) => r.status === "Blocked").length;
  const dndRooms = state.rooms.filter((r) => r.status === "DND").length;
  const occupiedCount = state.rooms.filter((r) => r.occupiedEzee).length;
  const occPct = totalRooms > 0 ? Math.round((occupiedCount / totalRooms) * 100) : 0;

  // Cleaning turnaround by room type
  const roomTypes = (["Standard", "Superior", "Deluxe", "Triple", "Family", "Suite"] as const).filter((rt) => rt !== "Superior" || state.rooms.some((r) => r.type === "Superior"));
  const turnaroundByType = roomTypes.map((rt) => {
    const list = state.rooms.filter((r) => r.type === rt);
    const done = list.filter((r) => r.status === "Released" || r.status === "Ready for Inspection").length;
    let avgMin: number | null = rt === "Suite" ? 38 : rt === "Family" ? 34 : rt === "Triple" ? 29 : rt === "Deluxe" ? 25 : 21;
    if (isLiveServerMode()) {
      const mins = list
        .map((r) => (r.startedAtIso && r.completedAtIso ? (Date.parse(r.completedAtIso) - Date.parse(r.startedAtIso)) / 60000 : NaN))
        .filter((m) => Number.isFinite(m) && m >= 0);
      avgMin = mins.length > 0 ? Math.round(mins.reduce((a, b) => a + b, 0) / mins.length) : null;
    }
    return { type: rt, total: list.length, ready: done, avgMin };
  });

  // Inspection redo %
  const reopenedCount = state.rooms.filter((r) => Boolean(r.reopenReason)).length;
  const inspectedBase = Math.max(1, releasedRooms + inspectRooms + reopenedCount);
  const redoPct = Math.round((reopenedCount / inspectedBase) * 100);

  // Maintenance faults
  const openMaint = state.maintenance.filter((m) => m.status !== "Done").length;
  const closedMaint = state.maintenance.filter((m) => m.status === "Done").length;

  // Linen Vendor variance & claims
  const vendorMissing = state.externalBatches.reduce((s, b) => s + (Array.isArray(b.items) ? b.items.reduce((x: number, it: any) => x + (it.missing || 0), 0) : 0), 0);
  const openClaims = state.externalBatches.reduce((s, b) => s + (b.claims || []).filter((c: any) => c.status === "Open").length, 0);

  // Attendance exceptions & Operational OT (period-scoped)
  const kpiToday = isLiveServerMode() ? klDateOffset(0) : "2026-12-20";
  const kpiOt = cutoffPeriod(kpiToday, sa.otCutoff || DEFAULT_OT_CUTOFF);
  const kpiSalary = cutoffPeriod(kpiToday, sa.salaryCutoff || DEFAULT_SALARY_CUTOFF);
  const kpiOtRange = from === kpiSalary.start && to === kpiSalary.end ? { start: kpiOt.start, end: kpiOt.end } : undefined;
  const opRows = buildPayroll16Rows(sa, staff.role, staff.dept, from, to, kpiOtRange);
  const totalLateMin = opRows.reduce((s, r) => s + r.lateMinutes, 0);
  const totalAbsent = opRows.reduce((s, r) => s + r.absentDays, 0);
  const otApproved = Number(opRows.reduce((s, r) => s + r.normalOtApproved + r.restOtApproved + r.phOtApproved, 0).toFixed(2));
  const otVerified = Number(opRows.reduce((s, r) => s + r.normalOtClocked + r.restOtClocked + r.phOtClocked, 0).toFixed(2));

  return (
    <div data-testid="owner-kpi-dashboard">
      <div className="box soft" style={{ marginBottom: 12 }}>
        <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
          <div>
            <h3 className="h3" style={{ marginBottom: 2 }}>{tx("Daily Owner Reporting Dashboard")}</h3>
            <div className="small">{tx("Live operational KPIs across all")} <strong>{totalRooms} {tx("hotel rooms")}</strong> {tx("· Period:")} {from} → {to}</div>
          </div>
          <span className="pill p-blue">{tx("Live eZee + Ops Snapshot")}</span>
        </div>
      </div>

      <div className="grid-4" style={{ marginBottom: 12 }}>
        <div className="kpi-card">
          <div className="kpi-label">{tx("Rooms Ready (135 Total)")}</div>
          <div className="kpi-num">{releasedRooms}/{totalRooms}</div>
          <div className="small">{tx("Occ")} {occPct}% · {dirtyRooms + cleaningRooms} {tx("backlog ·")} {inspectRooms} {tx("inspect")}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">{tx("Inspection Redo %")}</div>
          <div className="kpi-num">{redoPct}%</div>
          <div className="small">{reopenedCount} {tx("reopened ·")} {blockedRooms} {tx("Blocked ·")} {dndRooms} {tx("DND")}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">{tx("Maintenance Faults")}</div>
          <div className="kpi-num">{openMaint} {tx("Open")}</div>
          <div className="small">{closedMaint} {tx("closed · Linen vendor:")} {vendorMissing} {tx("short (")}{openClaims} {tx("claims)")}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">{tx("Operational OT (App vs Verified)")}</div>
          <div className="kpi-num">{otApproved}h / {otVerified}h</div>
          <div className="small">{tx("Late")} {totalLateMin}{tx("m · Absent")} {totalAbsent}d · {sa.clockFailures.length} {tx("GPS alerts")}</div>
        </div>
      </div>

      <div className="box">
        <h3 className="h3">{tx("Average Cleaning Turnaround by Room Type (Floors 1–8)")}</h3>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr><th>{tx("Room Type")}</th><th>{tx("Total Rooms")}</th><th>{tx("Ready / Inspected")}</th><th>{tx("Avg Cleaning Time")}</th></tr>
            </thead>
            <tbody>
              {turnaroundByType.map((row) => (
                <tr key={row.type}>
                  <td><strong>{tx(row.type)}</strong></td>
                  <td>{row.total}</td>
                  <td><span className="pill p-green">{row.ready}/{row.total}</span></td>
                  <td>{row.avgMin == null ? "—" : row.avgMin + " " + tx("min") + ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function ReportsHubScreen({ sa, setSa, state, staff, onToast }: Props) {
  const allowed = canViewPerformance(staff.role, sa) || staff.role === "hr";
  const isHm = isEffectiveHm(staff.role, sa);
  const isHod = isDeptHod(staff.role);

  const [tab, setTab] = useState<"owner" | "side" | "excel" | "myperf" | "hours" | "otreport">("side");
  const [mgrDept, setMgrDept] = useState("All");
  const [mgrShift, setMgrShift] = useState("All");
  const [mgrStaff, setMgrStaff] = useState("All");
  const canPayrollExport = staff.role === "hm" || staff.role === "hr" || staff.role === "admin" || staff.role === "superuser" || isEffectiveHm(staff.role, sa);
  const todayKl = isLiveServerMode() ? klDateOffset(0) : "2026-12-20";
  const salaryCutoff = sa.salaryCutoff || DEFAULT_SALARY_CUTOFF;
  const otCutoff = sa.otCutoff || DEFAULT_OT_CUTOFF;
  const salaryPeriod = cutoffPeriod(todayKl, salaryCutoff);
  const otPeriod = cutoffPeriod(todayKl, otCutoff);
  const [from, setFrom] = useState(salaryPeriod.start);
  const [to, setTo] = useState(salaryPeriod.end);
  const [rangeMode, setRangeMode] = useState<"salary" | "custom">("salary");
  const datesEdited = useRef(false);
  useEffect(() => {
    if (datesEdited.current || rangeMode !== "salary") return;
    setFrom(salaryPeriod.start);
    setTo(salaryPeriod.end);
  }, [salaryPeriod.start, salaryPeriod.end, rangeMode]);
  useEffect(() => {
    if (!isLiveServerMode()) return;
    apiGetSettings().then(({ settings }) => {
      if (!settings) {
        console.error("reports.settings_empty");
        onToast("Could not load Salary/OT cut-off settings: empty settings payload");
        return;
      }
      const loaded = cutoffSettingsFromUnknown(settings);
      setSa((prev) => applyCutoffSettings(prev, loaded.salaryCutoff, loaded.otCutoff, todayKl));
    }).catch((err) => {
      console.error("reports.settings_failed", err instanceof Error ? err.message : String(err));
      onToast("Could not load Salary/OT cut-off settings: " + (err instanceof Error ? err.message : String(err)));
    });
  }, [onToast, setSa, todayKl]);
  const usingSalaryCutoff = rangeMode === "salary" && from === salaryPeriod.start && to === salaryPeriod.end;
  const payrollOtRange = usingSalaryCutoff ? { start: otPeriod.start, end: otPeriod.end } : undefined;
  const markCustomRange = () => {
    datesEdited.current = true;
    setRangeMode("custom");
  };

  // Excel Import state (U14, WG-6)
  const [tpl, setTpl] = useState<ImportTemplateKey>("leave_entitlements");

  if (!allowed) {
    return (
      <div className="box red">
        <h3 className="h3">{tx("Reports & Performance Restricted")}</h3>
        <div className="small">
          {tx("Staff Performance Reports & Excel Import are restricted to")} <strong>{tx("HOD")}</strong> {tx("(own department),")} <strong>{tx("Hotel Manager (HM)")}</strong>{tx(", and")} <strong>{tx("HR")}</strong> {tx("(Attendance/Leave). HK Supervisors and regular staff are strictly blocked.")}
        </div>
      </div>
);
  }

  // Live HK stats excluding DND & Blocked from speed scores
  const activeRooms = state.rooms.filter((r) => r.status !== "DND" && r.status !== "Blocked");
  const completedRooms = activeRooms.filter((r) => r.status === "Released" || r.status === "Ready for Inspection");
  const excludedCount = state.rooms.filter((r) => r.status === "DND" || r.status === "Blocked").length;

  const presentCount = sa.people.filter((p) => p.status === "Present").length;
  const lateCount = sa.people.filter((p) => p.status === "Late").length;
  const absentCount = sa.people.filter((p) => p.status === "Absent").length;
  const elCount = sa.people.filter((p) => p.status === "Emergency Leave").length;

  const doExport = (fmt: "CSV" | "PDF" | "Excel (.xlsx)") => {
    const t = nowShortTime();
    const what = fmt + " Report (" + from + " → " + to + ")";
    const periodRows = buildPayroll16Rows(sa, staff.role, staff.dept, from, to, payrollOtRange);
    if (fmt === "CSV") {
      const csv = [
        ["StaffCode", "Name", "Department", "DaysWorked", "NightShifts", "LateMin", "EarlyOutMin", "AbsentDays", "AL_Days", "MC_Days", "PaidLeave", "UnpaidLeave", "NormalOT_App", "NormalOT_Verified", "RestOT_App", "RestOT_Verified", "PH_OT_App", "PH_OT_Verified"].map(csvCell).join(","),
        ...periodRows.map((r) => [r.staffCode, shownStaffName(r.name), r.department, r.daysWorked, r.nightShifts, r.lateMinutes, r.earlyOutMinutes, r.absentDays, r.annualLeaveDays, r.medicalLeaveDays, r.paidLeaveDays, r.unpaidLeaveDays, r.normalOtApproved, r.normalOtClocked, r.restOtApproved, r.restOtClocked, r.phOtApproved, r.phOtClocked].map(csvCell).join(",")),
      ].join("\n");
      try {
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "MyCiti-Unified-Report-" + from + ".csv";
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch (err) {
        console.error("reports.csv_export_failed", err instanceof Error ? err.message : String(err));
      }
    }
    if (fmt === "Excel (.xlsx)") {
      downloadXlsx("MyCiti-Unified-Report-" + from + ".xlsx", [{
        name: "Payroll",
        rows: [
          ["StaffCode", "Name", "Department", "DaysWorked", "NightShifts", "LateMin", "EarlyOutMin", "AbsentDays", "AL_Days", "MC_Days", "PaidLeave", "UnpaidLeave", "NormalOT_App", "NormalOT_Verified", "RestOT_App", "RestOT_Verified", "PH_OT_App", "PH_OT_Verified"],
          ...periodRows.map((r) => [r.staffCode, shownStaffName(r.name), r.department, r.daysWorked, r.nightShifts, r.lateMinutes, r.earlyOutMinutes, r.absentDays, r.annualLeaveDays, r.medicalLeaveDays, r.paidLeaveDays, r.unpaidLeaveDays, r.normalOtApproved, r.normalOtClocked, r.restOtApproved, r.restOtClocked, r.phOtApproved, r.phOtClocked]),
        ],
      }]);
    }
    if (fmt === "PDF") {
      const html = "<h1>" + tx("Unified Reports Hub ·") + "</h1><p>" + from + " → " + to + "</p><table border='1' cellpadding='4'><tr><th>Staff</th><th>Dept</th><th>Days</th><th>Late</th><th>Absent</th></tr>" +
        periodRows.map((r) => "<tr><td>" + shownStaffName(r.name) + "</td><td>" + r.department + "</td><td>" + r.daysWorked + "</td><td>" + r.lateMinutes + "</td><td>" + r.absentDays + "</td></tr>").join("") +
        "</table>";
      printHtmlDocument(tx("Export PDF"), html);
    }
    setSa((prev) => ({
      ...prev,
      auditExports: [{ id: "ex-" + Date.now(), what, by: staff.shortLabel, at: t }, ...prev.auditExports],
      auditLogs: [
        { id: "au-" + Date.now(), module: "Reports", action: "Exported " + fmt, detail: what + " · Standard HK Practice: " + (sa.adminCfg.stayoverSchedule === "daily" ? "Stayovers daily" : "Stayovers on guest request") + " · Excluded DND/Blocked: " + excludedCount, by: displayName(staff), dept: staff.dept, at: t },
        ...prev.auditLogs,
      ],
    }));
    onToast(what + " exported by " + staff.shortLabel + " · logged to Unified Audit Log");
  };

  return (
    <div>
      <div className="seg att-tabs" style={{ marginBottom: 12, flexWrap: "wrap" }}>
        <button className={tab === "owner" ? "active" : ""} onClick={() => setTab("owner")}>{tx("Owner KPIs")}</button>
        <button className={tab === "side" ? "active" : ""} onClick={() => setTab("side")}>{tx("Attendance & HK")}</button>
        <button className={tab === "myperf" ? "active" : ""} onClick={() => setTab("myperf")}>{tx("My Performance")}</button>
        <button className={tab === "hours" ? "active" : ""} onClick={() => setTab("hours")}>{tx("Hours Dashboard")}</button>
        <button className={tab === "otreport" ? "active" : ""} onClick={() => setTab("otreport")}>{tx("OT Hours Report")}</button>
        <button className={tab === "excel" ? "active" : ""} onClick={() => setTab("excel")}>{tx("Excel Export & Import")}</button>
      </div>

      {tab === "owner" && <OwnerKpiDashboard sa={sa} state={state} staff={staff} from={from} to={to} />}
      {tab === "side" && (
        <>
          <div className="box" data-testid="salary-ot-period-box">
            <div className="small" data-testid="reports-salary-period">{tr(sa.lang, "Active Salary cut-off")}: {salaryPeriod.start} → {salaryPeriod.end}</div>
            <div className="small" data-testid="reports-ot-period">{tr(sa.lang, "Active OT cut-off")}: {otPeriod.start} → {otPeriod.end}</div>
            <div className="row-start" style={{ flexWrap: "wrap", gap: 8, marginTop: 8 }}>
              <button className={"btn sm " + (rangeMode === "salary" ? "blue" : "grey")} onClick={() => { datesEdited.current = false; setRangeMode("salary"); setFrom(salaryPeriod.start); setTo(salaryPeriod.end); }}>{tr(sa.lang, "Salary Cut-off")}</button>
              <button className={"btn sm " + (rangeMode === "custom" ? "blue" : "grey")} onClick={() => { markCustomRange(); }}>{tr(sa.lang, "Custom dates")}</button>
            </div>
          </div>

          <div className="box">
            <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
              <div>
                <h3 className="h3" style={{ marginBottom: 2 }}>{tx("Unified Reports Hub ·")} {isHm ? tx("All Departments") : staff.dept}</h3>
                <div className="small">{tx("Live wired to state & Admin Settings (")}{(sa.adminCfg.stayoverSchedule === "daily" ? tx("Stayovers daily") : tx("Stayovers on guest request"))}{tx("). Speed scores automatically exclude")} {excludedCount} {tx("DND/Blocked room(s).")}</div>
              </div>
              <div className="row-start" style={{ flexWrap: "wrap" }}>
                <input className="inp" style={{ maxWidth: 135 }} type="date" value={from} onChange={(e) => { markCustomRange(); setFrom(e.target.value); }} />
                <input className="inp" style={{ maxWidth: 135 }} type="date" value={to} onChange={(e) => { markCustomRange(); setTo(e.target.value); }} />
                <button className="btn blue sm" onClick={ () => doExport("CSV")}>{tx("Export CSV")}</button>
                <button className="btn outline sm" onClick={ () => doExport("PDF")}>{tx("Export PDF")}</button>
                <button className="btn outline sm" onClick={ () => doExport("Excel (.xlsx)")}>{tx("Download Excel (.xlsx)")}</button>
              </div>
            </div>
          </div>

          <div className="grid-2" style={{ gap: 12 }}>
            {/* Attendance Report */}
            <div className="box" style={{ marginBottom: 0 }}>
              <h3 className="h3">{tx("Attendance & Punctuality Report")}</h3>
              <div className="row-start" data-testid="manager-report-filters" style={{ flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
                <select className="sel" value={isHod && !isHm && staff.role !== "hr" ? staff.dept : mgrDept} disabled={isHod && !isHm && staff.role !== "hr"} onChange={(e) => setMgrDept(e.target.value)}>
                  {(isHod && !isHm && staff.role !== "hr" ? [staff.dept] : ["All", "Housekeeping", "Front Office", "Maintenance", "Admin & Finance"]).map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
                <select className="sel" value={mgrShift} onChange={(e) => setMgrShift(e.target.value)}>
                  <option value="All">{tx("All shifts")}</option>
                  {Array.from(new Set(sa.people.map((p) => p.shift).filter(Boolean))).map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
                <select className="sel" value={mgrStaff} onChange={(e) => setMgrStaff(e.target.value)}>
                  <option value="All">{tx("All staff")}</option>
                  {sa.people.map((p) => <option key={p.id} value={p.id}>{displayName(p)}</option>)}
                </select>
              </div>
              {(() => {
                const lockedDept = isHod && !isHm && staff.role !== "hr" ? staff.dept : mgrDept;
                const matched = sa.people.filter((p) => (lockedDept === "All" || p.dept === lockedDept) && (mgrShift === "All" || p.shift === mgrShift) && (mgrStaff === "All" || p.id === mgrStaff) && (isHm || staff.role === "hr" || p.dept === staff.dept));
                const scored = matched.map((p) => {
                  const recs = (sa.dailyLedger || []).filter((r) => r.staffId === p.id && r.date >= from && r.date <= to);
                  const absentDays = recs.filter((r) => r.status === "Absent").length;
                  const lateDays = recs.filter((r) => r.status === "Late" || (r.lateMin || 0) > 0).length;
                  const presentDays = recs.filter((r) => r.status === "Present" || r.status === "Late").length;
                  const otHrs = sa.ots.filter((o) => o.staffId === p.id && o.status === "approved" && !o.registerVoid && o.date >= from && o.date <= to).reduce((a, b) => a + b.hours, 0);
                  return { p, absentDays, lateDays, presentDays, otHrs };
                });
                const byDept = Array.from(new Set(scored.map((s) => s.p.dept))).map((d) => ({ d, n: scored.filter((s) => s.p.dept === d).length, absent: scored.filter((s) => s.p.dept === d).reduce((a, s) => a + s.absentDays, 0) }));
                const mostAbsent = [...scored].sort((a, b) => b.absentDays - a.absentDays)[0];
                const mostLate = [...scored].sort((a, b) => b.lateDays - a.lateDays)[0];
                const topPerformer = [...scored].sort((a, b) => b.presentDays - a.presentDays || a.lateDays - b.lateDays)[0];
                const mostOt = [...scored].sort((a, b) => b.otHrs - a.otHrs)[0];
                return (
                  <>
                    <div className="grid-2" style={{ gap: 8, marginBottom: 10 }}>
                      <div className="kpi-card"><div className="kpi-label">{tx("Present")}</div><div className="kpi-num">{matched.filter((p) => p.status === "Present").length}</div></div>
                      <div className="kpi-card"><div className="kpi-label">{tx("Late / Absent / EL")}</div><div className="kpi-num">{matched.filter((p) => p.status === "Late").length} / {matched.filter((p) => p.status === "Absent").length} / {matched.filter((p) => p.status === "Emergency Leave").length}</div></div>
                    </div>
                    <div className="box soft" data-testid="manager-leaderboards" style={{ marginBottom: 8 }}>
                      <div className="small"><strong>{tx("By department")}:</strong> {byDept.map((x) => x.d + " (" + x.n + ")").join(" · ") || "—"}</div>
                      <div className="small"><strong>{tx("Most absent")}:</strong> {mostAbsent ? displayName(mostAbsent.p) + " · " + mostAbsent.absentDays : "—"}</div>
                      <div className="small"><strong>{tx("Most late")}:</strong> {mostLate ? displayName(mostLate.p) + " · " + mostLate.lateDays : "—"}</div>
                      <div className="small"><strong>{tx("Top performer")}:</strong> {topPerformer ? displayName(topPerformer.p) : "—"}</div>
                      <div className="small"><strong>{tx("Most OT")}:</strong> {mostOt ? displayName(mostOt.p) + " · " + mostOt.otHrs + "h" : "—"}</div>
                    </div>
                    <div className="tbl-wrap">
                      <table className="tbl">
                        <thead><tr><th>{tx("Staff")}</th><th>{tx("Dept")}</th><th>{tx("Status")}</th><th>{tx("OT")}</th></tr></thead>
                        <tbody>
                          {scored.map(({ p, otHrs }) => (
                            <tr key={p.id}>
                              <td><strong>{displayName(p)}</strong></td>
                              <td>{tx(p.dept)}</td>
                              <td><span className={"pill " + (p.status === "Present" ? "p-green" : p.status === "Late" ? "p-amber" : "p-red")}>{tx(p.status)}{p.lateMin ? " +" + p.lateMin + "m" : ""}</span></td>
                              <td>{otHrs}h</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                );
              })()}
            </div>

            {/* HK Performance Report */}
            <div className="box" style={{ marginBottom: 0 }}>
              <h3 className="h3">{tx("HK & Ops Performance Report")}</h3>
              <div className="small" style={{ marginBottom: 8 }}>{tx("Excludes DND & Blocked rooms (")}{excludedCount}{tx(") from average clean time. Completed today:")} <strong>{completedRooms.length}</strong> / {activeRooms.length}.</div>
              <div className="tbl-wrap">
                <table className="tbl">
                  <thead><tr><th>{tx("Staff")}</th><th>{tx("Role")}</th><th>{tx("Done")}</th><th>{tx("Avg Speed")}</th><th>{tx("Reopens")}</th></tr></thead>
                  <tbody>
                    {(() => {
                      const hkList = state.hkShiftInfo ? state.hkShiftInfo.staff.filter((s) => isHkAssignableStaff(s)).map((s) => ({ name: s.name, role: s.role })) : state.hkAttendants.filter((a) => isHkAssignableStaff(a)).map((a) => ({ name: a.name, role: "HK Attendant" }));
                      if (hkList.length === 0) {
                        return <tr><td colSpan={5} className="small">{tx("No staff activity recorded yet.")}</td></tr>;
                      }
                      return hkList.map((st) => {
                        const done = state.rooms.filter((r) => r.assignedTo === st.name && (r.status === "Released" || r.status === "Ready for Inspection")).length;
                        const active = state.rooms.filter((r) => r.assignedTo === st.name && r.status === "Cleaning").length;
                        return (
                          <tr key={st.name}>
                            <td><strong>{shownStaffName(st.name)}</strong></td>
                            <td>{tx(st.role)}</td>
                            <td>{done} {tx("rms")}{active ? " (" + active + " " + tx("active)") + "" : ""}</td>
                            <td>—</td>
                            <td>0</td>
                          </tr>
                        );
                      });
                    })()}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {sa.auditExports.length > 0 && (
            <div className="box soft" style={{ marginTop: 12 }}>
              <strong>{tx("Export Audit Trail")}</strong>
              {sa.auditExports.map((ex) => (
                <div key={ex.id} className="small" style={{ marginTop: 3 }}>• {ex.what} {tx("· by")} {ex.by} {tx("at")} {ex.at}</div>
))}
            </div>
)}
        </>
)}

      {tab === "excel" && (() => {
        const warn = getPreLockWarnings(sa, salaryPeriod.start, salaryPeriod.end);
        const rows16 = buildPayroll16Rows(sa, staff.role, staff.dept, from, to, payrollOtRange);
        const taggedLeaves = sa.leaves.filter((l) => l.status === "Approved" && isPayrollTaggedLeaveType(l.type) && payrollMonthForLeave(l.from, l.to, salaryCutoff).showTag);
        return (
        <div>
          {(warn.pendingOts > 0 || warn.unclosedPunches > 0 || warn.pendingLeaves > 0) && (
            <div className="banner-amber" style={{ marginBottom: 10 }}>
              <strong>{tx("Pre-Lock Warnings before Month Lock:")}</strong> {warn.pendingOts} {tx("pending OT request(s),")} {warn.unclosedPunches} {tx("unclosed shift punch(es),")} {warn.pendingLeaves} {tx("pending leave request(s). Resolve before locking this salary cut-off period.")}
            </div>
          )}
          <div className="box" data-testid="salary-ot-period-box">
            <h3 className="h3">{tr(sa.lang, "Salary/OT")}</h3>
            <div className="small" data-testid="reports-salary-period">{tr(sa.lang, "Active Salary cut-off")}: {salaryPeriod.start} → {salaryPeriod.end}</div>
            <div className="small" data-testid="reports-ot-period">{tr(sa.lang, "Active OT cut-off")}: {otPeriod.start} → {otPeriod.end}</div>
            <div className="row-start" style={{ flexWrap: "wrap", gap: 8, marginTop: 8 }}>
              <button className={"btn sm " + (rangeMode === "salary" ? "blue" : "grey")} onClick={() => { datesEdited.current = false; setRangeMode("salary"); setFrom(salaryPeriod.start); setTo(salaryPeriod.end); }}>{tr(sa.lang, "Salary Cut-off")}</button>
              <button className={"btn sm " + (rangeMode === "custom" ? "blue" : "grey")} onClick={() => { markCustomRange(); }}>{tr(sa.lang, "Custom dates")}</button>
              <button className="btn grey sm" onClick={() => { datesEdited.current = false; setRangeMode("salary"); setFrom(salaryPeriod.start); setTo(salaryPeriod.end); }}>{tr(sa.lang, "Use Salary period")}</button>
              <button className="btn grey sm" onClick={() => { markCustomRange(); setFrom(otPeriod.start); setTo(otPeriod.end); }}>{tr(sa.lang, "Use OT period")}</button>
            </div>
          </div>
          <div className="box" data-testid="payroll-leave-summary">
            <h3 className="h3">{tx("Payroll Leave Summary")}</h3>
            <div className="tbl-wrap">
              <table className="tbl">
                <thead><tr><th>{tx("Staff")}</th><th>{tx("AL Days")}</th><th>{tx("MC Days")}</th><th>{tx("Unpaid Leave")}</th></tr></thead>
                <tbody>
                  {rows16.map((r) => (
                    <tr key={r.staffCode}>
                      <td><strong>{shownStaffName(r.name)}</strong></td>
                      <td>{r.annualLeaveDays}</td>
                      <td>{r.medicalLeaveDays}</td>
                      <td>{r.unpaidLeaveDays}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {taggedLeaves.map((l) => {
              const tag = payrollMonthForLeave(l.from, l.to, salaryCutoff);
              return (
                <div key={l.id} className="small" style={{ marginTop: 6 }}>
                  <strong>{shownStaffName(l.name, l.staffId)}</strong> · {l.from}{l.to !== l.from ? " → " + l.to : ""}{" "}
                  <span className="pill p-amber" data-testid="leave-payroll-month" style={{ marginLeft: 6 }}>{tag.split ? tx("Split payroll") : tx("Next payroll")}: {tag.months.map((m) => m.label).join(" · ")} ({tx("after cut-off")} {tag.endDay})</span>
                </div>
              );
            })}
          </div>
          {canPayrollExport && (
            <div className="box" data-testid="payroll-export">
              <h3 className="h3">{tx("Payroll Export")}</h3>
              <div className="small" style={{ marginBottom: 8 }}>{tx("Select a payroll month or custom date range, review pending items, then download a real Excel workbook.")}</div>
              <div className="row-start" style={{ flexWrap: "wrap", gap: 8 }}>
                <button className="btn grey sm" onClick={() => { datesEdited.current = false; setRangeMode("salary"); setFrom(salaryPeriod.start); setTo(salaryPeriod.end); }}>{tx("This payroll month")}</button>
                <button className="btn grey sm" onClick={() => {
                  const prevDate = salaryPeriod.start;
                  setRangeMode("custom");
                  setFrom(prevDate.slice(0, 8) + "01");
                }}>{tx("Custom dates")}</button>
              </div>
              {(() => {
                const warn = getPreLockWarnings(sa, from, to);
                return (
                  <div className="banner-amber" data-testid="payroll-precheck" style={{ marginTop: 8 }}>
                    <strong>{tx("Pre-export check:")}</strong> {warn.pendingOts} {tx("pending OT request(s),")} {warn.unclosedPunches} {tx("unclosed shift punch(es),")} {warn.pendingLeaves} {tx("pending leave request(s).")}
                  </div>
                );
              })()}
              <button className="btn blue sm" style={{ marginTop: 8 }} onClick={() => doExport("Excel (.xlsx)")}>{tx("Download Payroll Excel (.xlsx)")}</button>
            </div>
          )}
          <div className="box">
            <h3 className="h3">{tx("Operational Hours Export (CSV · Unpaid Leave Flagged)")}</h3>
            <div className="small" style={{ marginBottom: 8 }}>
              {tx("Exports Attendance, OT, Leave & Unpaid Leave operational hours as real downloadable CSV files (no salary data). Accessible to HOD, HR, HM, Admin & Superuser.")}
            </div>
            <div className="row-start" style={{ flexWrap: "wrap", gap: 8 }}>
              <button
                className="btn blue sm"
                onClick={ () => {
                  const rows = [
                    "staffCode,name,dept,status,shift,clockIn,clockOut,approvedOtHours,lateMin,unpaidLeaveDays,otRateBreakdown",
                    ...filterPeopleForViewer(sa.people, staff.role, staff.dept, sa).map((p) => {
                      const ent = sa.entitlements.find((e) => e.staffId === p.id);
                      const appOts = sa.ots.filter((o) => o.staffId === p.id && o.status === "approved" && !o.registerVoid);
                      const otHrs = Number(appOts.reduce((acc, o) => acc + o.hours, 0).toFixed(2));
                      const otBreak = appOts.map((o) => `${o.hours}h@${(o.rateMultiplier ?? 1.5).toFixed(1)}x(${o.otType || "after"})`).join("; ");
                      return [p.staffCode, displayName(p), p.dept, p.status, p.shift, p.clockIn || "", p.clockOut || "", otHrs, p.lateMin || 0, ent?.unpaidUsed ?? 0, otBreak].join(",");
                    }),
                  ];
                  if (isLiveServerMode()) {
                    void apiDownloadOperationalHoursCsv(from || salaryPeriod.start, to || salaryPeriod.end)
                      .then((dl) => {
                        const b = new Blob([dl.csv], { type: "text/csv;charset=utf-8;" });
                        const u = URL.createObjectURL(b);
                        const el = document.createElement("a");
                        el.href = u; el.download = dl.filename; document.body.appendChild(el); el.click(); el.remove(); URL.revokeObjectURL(u);
                        onToast("Downloaded server Operational Hours CSV: " + dl.filename);
                      })
                      .catch(() => onToast("Failed to download server Operational Hours CSV"));
                    return;
                  }
                  const blob = new Blob([rows.join("\n")], { type: "text/csv;charset=utf-8;" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = "myoa-operational-hours-export.csv";
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  URL.revokeObjectURL(url);
                  onToast("Exported Operational Hours + Unpaid Leave CSV");
                }}
              >
                {tx("Export Operational Hours + Unpaid Leave CSV")}
              </button>
              <button
                className="btn green sm"
                onClick={() => {
                  const header = "staffCode,name,department,daysWorked,nightShifts,lateMinutes,earlyOutMinutes,absentDays,AL_Days,MC_Days,paidLeaveDays,unpaidLeaveDays,normalOtApproved,normalOtClocked,restOtApproved,restOtClocked,phOtApproved,phOtClocked";
                  const lines = [
                    header,
                    ...rows16.map((r) => [
                      r.staffCode, r.name, r.department, r.daysWorked, r.nightShifts, r.lateMinutes, r.earlyOutMinutes,
                      r.absentDays, r.annualLeaveDays, r.medicalLeaveDays, r.paidLeaveDays, r.unpaidLeaveDays,
                      r.normalOtApproved, r.normalOtClocked, r.restOtApproved, r.restOtClocked, r.phOtApproved, r.phOtClocked,
                    ].join(",")),
                  ];
                  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = "myoa-operational-hours-16col.csv";
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  URL.revokeObjectURL(url);
                  if (isLiveServerMode()) {
                    void apiGetOperationalHoursReport(from, to).catch((err) => {
                      console.error("reports.operational_hours_failed", err instanceof Error ? err.message : String(err));
                    });
                  }
                  onToast("Exported Full 16-Column Operational Hours CSV (MyOA)");
                }}
              >
                {tx("Export Full 16-Column Operational Hours CSV")}
              </button>
            </div>
          </div>

          <div className="box">
            <h3 className="h3">{tx("Real CSV / Excel Import")}</h3>
            <div className="small" style={{ marginBottom: 8 }}>
              {tx("Select any whitelisted template, download its exact template CSV, upload a real")} <code>.csv</code> / <code>.xlsx</code> {tx("file, review row-level validation, and commit real state mutations + per-row Audit Log.")}
            </div>
            <div style={{ marginBottom: 10 }}>
              <label className="small" style={{ fontWeight: 700 }}>{tx("Whitelisted Template")}</label>
              <select className="sel" value={tpl} onChange={(e) => setTpl(e.target.value as any)}>
                {(Object.keys(IMPORT_TEMPLATES) as ImportTemplateKey[]).map((k) => (
                  <option key={k} value={k}>{IMPORT_TEMPLATES[k].label}</option>
))}
              </select>
            </div>
            <ImportCsvXlsx key={tpl} template={(IMPORT_TEMPLATES[tpl as ImportTemplateKey] ? tpl : "leave_entitlements") as ImportTemplateKey} sa={sa} setSa={setSa} staff={staff} onToast={onToast} />
          </div>
        </div>
        );
      })()}

      {tab === "myperf" && <MyPerformanceCard sa={sa} staff={staff} setSa={setSa} onToast={onToast} />}

      {/* Hours Dashboard (Period Worked Hours + OT Hours by Department & Staff) */}
      {tab === "hours" && (() => {
        const rows16 = buildPayroll16Rows(sa, staff.role, staff.dept, from, to, payrollOtRange);
        const depts = Array.from(new Set(rows16.map((r) => r.department)));
        const verifiedHoursFor = (staffCode: string, fallbackDays: number) => {
          const person = sa.people.find((p) => p.staffCode === staffCode);
          if (!person) return Number((fallbackDays * 8).toFixed(1));
          const mins = (sa.dailyLedger || [])
            .filter((rec) => rec.staffId === person.id && (rec.workedMin || 0) > 0)
            .reduce((sum, rec) => sum + (rec.workedMin || 0), 0);
          if (mins > 0) return Number((mins / 60).toFixed(1));
          return isLiveServerMode() ? 0 : Number((fallbackDays * 8).toFixed(1));
        };
        return (
          <div className="box">
            <h3 className="h3">{tx("Hours Dashboard (Period Worked & OT Hours)")}</h3>
            <button className="btn outline sm" data-testid="hours-xlsx" style={{ marginBottom: 8 }} onClick={() => {
              downloadXlsx("hours-dashboard-" + from + ".xlsx", [{ name: "Hours", rows: [["Staff", "Dept", "WorkedHours", "OtApproved", "LateMin", "EarlyOutMin"], ...rows16.map((r) => [shownStaffName(r.name), r.department, verifiedHoursFor(r.staffCode, r.daysWorked), r.normalOtApproved + r.restOtApproved + r.phOtApproved, r.lateMinutes, r.earlyOutMinutes])] }]);
            }}>{tx("Download Excel (.xlsx)")}</button>
            <div className="grid-2" style={{ marginBottom: 10 }}>
              {depts.map((d) => {
                const sub = rows16.filter((r) => r.department === d);
                const workedH = Number(sub.reduce((a, r) => a + verifiedHoursFor(r.staffCode, r.daysWorked), 0).toFixed(1));
                const otH = Number(sub.reduce((a, r) => a + r.normalOtApproved + r.restOtApproved + r.phOtApproved, 0).toFixed(1));
                return (
                  <div key={d} className="box soft" style={{ marginBottom: 0 }}>
                    <strong>{d}</strong>
                    <div className="small" style={{ marginTop: 3 }}>{tx("Worked:")} <strong>{workedH}h</strong> {tx("· Approved OT:")} <strong>{otH}h</strong> ({sub.length} {tx("staff)")}</div>
                  </div>
                );
              })}
            </div>
            <div className="tbl-wrap">
              <table className="tbl">
                <thead><tr><th>{tx("Staff")}</th><th>{tx("Dept")}</th><th>{tx("Worked (h)")}</th><th>{tx("OT Approved (h)")}</th><th>{tx("Late / Early-Out")}</th></tr></thead>
                <tbody>
                  {rows16.map((r) => (
                    <tr key={r.staffCode}>
                      <td><strong>{shownStaffName(r.name)}</strong></td>
                      <td>{r.department}</td>
                      <td>{verifiedHoursFor(r.staffCode, r.daysWorked)}h</td>
                      <td>{(r.normalOtApproved + r.restOtApproved + r.phOtApproved).toFixed(1)}h</td>
                      <td>{r.lateMinutes}m / {r.earlyOutMinutes}m</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}

      {/* OT Hours Report (Normal 1.5x, Rest 2.0x, Off 1.5x, PH 3.0x — Approved vs Clocked) */}
      {tab === "otreport" && (() => {
        const rows16 = buildPayroll16Rows(sa, staff.role, staff.dept, from, to, payrollOtRange);
        return (
          <div className="box">
            <h3 className="h3">{tx("OT Hours Report (1.5x / 2.0x / 3.0x · Approved vs Clocked)")}</h3>
            <div className="small" style={{ marginBottom: 8 }}>{tx("Voided OT Register rows are automatically excluded from all totals.")}</div>
            <button className="btn outline sm" data-testid="ot-report-xlsx" style={{ marginBottom: 8 }} onClick={() => {
              const reasonRows = sa.ots.filter((o) => o.status === "approved" && !o.registerVoid && o.date >= from && o.date <= to);
              const byReason = new Map<string, number>();
              for (const o of reasonRows) byReason.set(o.reason || tx("No reason"), (byReason.get(o.reason || tx("No reason")) || 0) + o.hours);
              downloadXlsx("ot-hours-" + from + ".xlsx", [
                { name: "OT Hours", rows: [["Staff", "NormalApp", "NormalClk", "RestApp", "RestClk", "PhApp", "PhClk"], ...rows16.map((r) => [shownStaffName(r.name), r.normalOtApproved, r.normalOtClocked, r.restOtApproved, r.restOtClocked, r.phOtApproved, r.phOtClocked])] },
                { name: "OT by reason", rows: [["Reason", "Hours"], ...Array.from(byReason.entries())] },
              ]);
            }}>{tx("Download Excel (.xlsx)")}</button>
            <div className="box soft" data-testid="ot-reason-breakdown" style={{ marginBottom: 8 }}>
              <strong>{tx("OT breakdown by reason")}</strong>
              {(() => {
                const reasonRows = sa.ots.filter((o) => o.status === "approved" && !o.registerVoid && o.date >= from && o.date <= to);
                const byReason = new Map<string, number>();
                for (const o of reasonRows) byReason.set(o.reason || tx("No reason"), (byReason.get(o.reason || tx("No reason")) || 0) + o.hours);
                if (byReason.size === 0) return <div className="small">{tx("No approved OT in this range.")}</div>;
                return Array.from(byReason.entries()).map(([reason, hours]) => <div key={reason} className="small">{reason}: {hours}h</div>);
              })()}
            </div>
            <div className="tbl-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>{tx("Staff")}</th>
                    <th>{tx("Normal/Off 1.5x (App / Clk)")}</th>
                    <th>{tx("Rest 2.0x (App / Clk)")}</th>
                    <th>{tx(SHOW_PUBLIC_HOLIDAYS_UI ? "PH 3.0x (App / Clk)" : "3.0x (App / Clk)")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows16.map((r) => (
                    <tr key={r.staffCode}>
                      <td><strong>{shownStaffName(r.name)}</strong></td>
                      <td>{r.normalOtApproved}h / {r.normalOtClocked}h</td>
                      <td>{r.restOtApproved}h / {r.restOtClocked}h</td>
                      <td>{r.phOtApproved}h / {r.phOtClocked}h</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

export function AuditLogScreen({ sa, staff }: { sa: StaffAppState; staff: StaffProfile }) {
  const [modFilter, setModFilter] = useState<string>("All");
  const allowed = canViewAuditLog(staff.role, sa);
  const fullScope = isEffectiveHm(staff.role, sa) || staff.role === "hr" || (staff.role === "admin" || staff.role === "superuser");
  const isHod = isDeptHod(staff.role);

  if (!allowed) {
    return (
      <div className="box red">
        <h3 className="h3" style={{ color: "#991b1b" }}>{tx("Audit Log Restricted")}</h3>
        <div className="small">
          {tx("The Unified Audit Log is accessible only to Department HODs (own department), HR, Hotel Manager, and Admin. Front Office and regular staff cannot view audit logs or private")} <code>{tx("leave-mc/")}</code> {tx("attachment paths.")}
        </div>
      </div>
    );
  }

  const scopedLogs = fullScope
    ? sa.auditLogs
    : sa.auditLogs
        .filter((c) => !isHod || c.dept === staff.dept)
        .map((c) => ({
          ...c,
          detail: c.dept !== staff.dept ? c.detail.replace(/leave-mc\/\S+/g, "[redacted private MC]") : c.detail,
        }));

  const mods = ["All", "Attendance", "Leave", "OT", "Housekeeping", "Inventory", "Reports", "Admin"];
  const visible = modFilter === "All" ? scopedLogs : scopedLogs.filter((c) => c.module === modFilter);

  return (
    <div>
      <div className="box">
        <h3 className="h3">{tx("Unified Audit Log")}</h3>
        <div className="small" style={{ marginBottom: 8 }}>
          {fullScope
            ? tx("Immutable trail across Attendance, Leave, OT, Housekeeping, Inventory, Reports & Admin Settings.")
            : "" + tx("Department-scoped Audit Log for") + " " + staff.dept + " " + tx("HOD (private leave-mc/ paths from other departments hidden).") + ""}
        </div>
        <button className="btn outline sm" data-testid="audit-xlsx" style={{ marginBottom: 8 }} onClick={() => {
          downloadXlsx("audit-log.xlsx", [{ name: "Audit", rows: [["Module", "Action", "Detail", "By", "Dept", "At"], ...scopedLogs.map((c) => [c.module, c.action, c.detail, c.by, c.dept, c.at])] }]);
        }}>{tx("Download Excel (.xlsx)")}</button>
        <div className="row-start" style={{ flexWrap: "wrap", gap: 6 }}>
          {mods.map((c) => (
            <button key={c} className={"btn sm " + (modFilter === c ? "blue" : "grey")} onClick={() => setModFilter(c)}>
              {c} ({c === "All" ? scopedLogs.length : scopedLogs.filter((v) => v.module === c).length})
            </button>
          ))}
        </div>
      </div>
      <div className="box">
        {visible.length === 0 && <div className="small">{tx("No audit events for this filter yet.")}</div>}
        {visible.map((c) => (
          <div key={c.id} style={{ padding: "8px 0", borderTop: "1px solid #e3ebf6" }}>
            <div className="row">
              <div>
                <span className="pill p-blue" style={{ marginRight: 6 }}>{c.module}</span>
                <strong>{c.action}</strong>
              </div>
              <span className="small">{c.at}</span>
            </div>
            <div className="small" style={{ marginTop: 3 }}>
              {nicknameText(c.detail)} · <strong>{shownStaffName(c.by)}</strong> ({tx(c.dept)})
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
