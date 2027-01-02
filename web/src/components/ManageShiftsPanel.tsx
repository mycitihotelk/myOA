import React, { useState } from "react";
import { tx } from "../i18nV33";
import { shownStaffName, type StaffProfile } from "../types";
import {
  AdminConfig,
  StaffAppState,
  isAdminLikeRole,
  isDeptHod,
  isEffectiveHm,
} from "../staffData";
import {
  apiDeactivateShift,
  apiListShiftsForManage,
  apiSaveShift,
  apiShiftAffectedStaff,
  isLiveServerMode,
  ApiClientError,
  type ServerShift,
  type ShiftAffectedStaff,
} from "../apiClient";

const SHIFT_DEPARTMENTS = ["Housekeeping", "Front Office", "Maintenance", "Management", "HR", "Accounts"] as const;
const SHIFT_COLORS = [
  { value: "#dbeafe", label: "Blue" },
  { value: "#dcfce7", label: "Green" },
  { value: "#fef3c7", label: "Amber" },
  { value: "#fee2e2", label: "Red" },
  { value: "#eef2f7", label: "Grey" },
  { value: "#ede9fe", label: "Violet" },
] as const;

export function paidHoursPreview(start: string, end: string, overnight: boolean, breakMinutes: number): number {
  const [sh, sm] = String(start || "00:00").split(":").map(Number);
  const [eh, em] = String(end || "00:00").split(":").map(Number);
  if (![sh, sm, eh, em].every((n) => Number.isFinite(n))) return 0;
  const startMin = sh * 60 + sm;
  const endMin = eh * 60 + em;
  const overnightFlag = overnight || (end && start && end < start);
  const duration = overnightFlag ? 24 * 60 - startMin + endMin : endMin - startMin;
  const paid = Math.max(0, duration - (Number(breakMinutes) || 0));
  return Math.round((paid / 60) * 100) / 100;
}

interface ShiftManageRow {
  code: string;
  name: string;
  department: string;
  start: string;
  end: string;
  breakMinutes: number;
  overnight: boolean;
  active: boolean;
  halfDay: boolean;
  nightAllowance: boolean;
  color: string;
}

function assignedRoles(sa: StaffAppState): string[] {
  return sa.viewerAssignedRoles ?? [];
}

export function manageShiftsSeesAllDepartments(staff: StaffProfile, sa: StaffAppState): boolean {
  const assigned = assignedRoles(sa);
  return (
    isAdminLikeRole(staff.role) ||
    staff.role === "hm" ||
    staff.role === "hr" ||
    isEffectiveHm(staff.role, sa) ||
    assigned.includes("admin") ||
    assigned.includes("superuser") ||
    assigned.includes("hm") ||
    assigned.includes("hr")
  );
}

export function canOpenManageShifts(staff: StaffProfile, sa: StaffAppState): boolean {
  if (manageShiftsSeesAllDepartments(staff, sa)) return true;
  const assigned = assignedRoles(sa);
  return (
    isDeptHod(staff.role) ||
    assigned.includes("hk_hod") ||
    assigned.includes("fo_hod") ||
    assigned.includes("maint_hod") ||
    assigned.includes("accounts_hod")
  );
}

export function lockedShiftDepartment(staff: StaffProfile): string {
  if (staff.dept === "Admin & Finance") return "Management";
  if (staff.dept === "None") return "";
  return staff.dept;
}

function serverShiftToRow(sh: ServerShift): ShiftManageRow {
  return {
    code: String(sh.code),
    name: String(sh.name || sh.code),
    department: String(sh.department || ""),
    start: String(sh.start_time || ""),
    end: String(sh.end_time || ""),
    breakMinutes: Number(sh.break_minutes ?? 60),
    overnight: Boolean(sh.overnight) || String(sh.end_time || "") < String(sh.start_time || ""),
    active: Number(sh.active ?? 1) === 1,
    halfDay: Boolean(sh.halfDay ?? sh.half_day),
    nightAllowance: Boolean(sh.nightAllowance ?? sh.night_allowance),
    color: String(sh.color || SHIFT_COLORS[0].value),
  };
}

function shiftDefToRow(d: AdminConfig["shiftDefs"][number]): ShiftManageRow {
  return {
    code: d.code,
    name: d.name,
    department: d.dept === "Admin & Finance" ? "Management" : d.dept === "None" ? "" : d.dept,
    start: d.start,
    end: d.end,
    breakMinutes: d.autoBreakMin,
    overnight: d.shiftType === "night",
    active: true,
    halfDay: Boolean(d.halfDay),
    nightAllowance: Boolean(d.nightAllowance),
    color: d.color || SHIFT_COLORS[0].value,
  };
}

function shiftRowToDef(r: ShiftManageRow): AdminConfig["shiftDefs"][number] {
  const dept = (r.department === "Housekeeping" || r.department === "Front Office" || r.department === "Maintenance" || r.department === "Accounts"
    ? r.department
    : "Admin & Finance") as AdminConfig["shiftDefs"][number]["dept"];
  return { code: r.code, name: r.name, dept, start: r.start, end: r.end, shiftType: r.overnight ? "night" : "day", autoBreakMin: r.breakMinutes, halfDay: r.halfDay, nightAllowance: r.nightAllowance, color: r.color };
}

export function ManageShiftsPanel({
  draft,
  setDraft,
  setSa,
  onToast,
  setDirty,
  staff,
  sa,
}: {
  draft?: AdminConfig;
  setDraft?: React.Dispatch<React.SetStateAction<AdminConfig>>;
  setSa: React.Dispatch<React.SetStateAction<StaffAppState>>;
  onToast: (m: string) => void;
  setDirty?: React.Dispatch<React.SetStateAction<boolean>>;
  staff: StaffProfile;
  sa: StaffAppState;
}) {
  const live = isLiveServerMode();
  const seesAll = manageShiftsSeesAllDepartments(staff, sa);
  const lockedDept = seesAll ? "" : lockedShiftDepartment(staff);
  const initialDefs = draft?.shiftDefs ?? sa.adminCfg.shiftDefs;
  const [rows, setRows] = useState<ShiftManageRow[]>(() => initialDefs.map(shiftDefToRow));
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deptFilter, setDeptFilter] = useState(lockedDept || "all");
  const [search, setSearch] = useState("");
  const [showInactive, setShowInactive] = useState(true);
  const [formOpen, setFormOpen] = useState(false);
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [fCode, setFCode] = useState("");
  const [fName, setFName] = useState("");
  const [fDept, setFDept] = useState<string>(lockedDept || "Housekeeping");
  const [fStart, setFStart] = useState("08:00");
  const [fEnd, setFEnd] = useState("17:00");
  const [fBreak, setFBreak] = useState(60);
  const [fOvernight, setFOvernight] = useState(false);
  const [fHalfDay, setFHalfDay] = useState(false);
  const [fNightAllowance, setFNightAllowance] = useState(false);
  const [fColor, setFColor] = useState<string>(SHIFT_COLORS[0].value);
  const [fActive, setFActive] = useState(true);
  const [formError, setFormError] = useState("");
  const [deactRow, setDeactRow] = useState<ShiftManageRow | null>(null);
  const [deactLoading, setDeactLoading] = useState(false);
  const [deactLoadFailed, setDeactLoadFailed] = useState(false);
  const [deactAffected, setDeactAffected] = useState<ShiftAffectedStaff[]>([]);
  const [deactTarget, setDeactTarget] = useState("");
  const [deactError, setDeactError] = useState("");
  const [notice, setNotice] = useState("");

  const scopedRows = (list: ShiftManageRow[]) => (lockedDept ? list.filter((r) => r.department === lockedDept) : list);

  const syncDefs = (next: ShiftManageRow[]) => {
    const defs = next.filter((r) => r.active).map(shiftRowToDef);
    if (setDraft) setDraft((d) => ({ ...d, shiftDefs: defs }));
    setSa((prev) => ({ ...prev, adminCfg: { ...prev.adminCfg, shiftDefs: defs } }));
  };

  const reloadLive = async () => {
    setLoading(true);
    try {
      const res = await apiListShiftsForManage(true);
      if (!res || !Array.isArray(res.shifts)) {
        console.error("shifts.manage_list_invalid", res);
        onToast("Could not load shifts: server error");
        return;
      }
      const next = res.shifts.map(serverShiftToRow);
      setRows(next);
      syncDefs(next);
    } catch (err) {
      console.error("shifts.manage_list_failed", err instanceof Error ? err.message : String(err));
      onToast("Could not load shifts: " + (err instanceof Error ? err.message : "server error"));
    } finally {
      setLoading(false);
    }
  };

  React.useEffect(() => {
    if (live) void reloadLive();
    else setRows(initialDefs.map(shiftDefToRow));
  }, [live]);

  const resetForm = () => {
    setEditingCode(null);
    setFCode("");
    setFName("");
    setFDept(lockedDept || "Housekeeping");
    setFStart("08:00");
    setFEnd("17:00");
    setFBreak(60);
    setFOvernight(false);
    setFHalfDay(false);
    setFNightAllowance(false);
    setFColor(SHIFT_COLORS[0].value);
    setFActive(true);
    setFormError("");
  };

  const openAdd = () => {
    resetForm();
    setFormOpen(true);
  };

  const openEdit = (r: ShiftManageRow) => {
    setEditingCode(r.code);
    setFCode(r.code);
    setFName(r.name);
    setFDept(lockedDept || r.department || "Housekeeping");
    setFStart(r.start);
    setFEnd(r.end);
    setFBreak(r.breakMinutes);
    setFOvernight(r.overnight);
    setFHalfDay(r.halfDay);
    setFNightAllowance(r.nightAllowance);
    setFColor(r.color || SHIFT_COLORS[0].value);
    setFActive(r.active);
    setFormError("");
    setFormOpen(true);
  };

  const applyLocal = (next: ShiftManageRow[]) => {
    setRows(next);
    syncDefs(next);
    if (!live && setDirty) setDirty(true);
  };

  const saveForm = async () => {
    const code = (editingCode ?? fCode).trim().toUpperCase();
    const name = fName.trim();
    const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
    const department = lockedDept || fDept;
    if (!code) return setFormError("Shift code is required.");
    if (!name) return setFormError("Shift name is required.");
    if (!hhmm.test(fStart) || !hhmm.test(fEnd)) return setFormError("Start and end time must be valid times.");
    const brk = Number(fBreak);
    if (!Number.isInteger(brk) || brk < 0 || brk > 240) return setFormError("Break minutes must be between 0 and 240.");
    if (!editingCode && rows.some((r) => r.code.toUpperCase() === code)) return setFormError("Shift code " + code + " already exists. Use Edit instead.");
    setFormError("");
    const row: ShiftManageRow = { code, name, department, start: fStart, end: fEnd, breakMinutes: brk, overnight: fOvernight, active: editingCode ? fActive : true, halfDay: fHalfDay, nightAllowance: fNightAllowance, color: fColor };
    setBusy(true);
    try {
      if (live) {
        await apiSaveShift({
          code,
          name,
          department,
          startTime: fStart,
          endTime: fEnd,
          breakMinutes: brk,
          overnight: fOvernight,
          halfDay: fHalfDay,
          nightAllowance: fNightAllowance,
          color: fColor,
          ...(editingCode ? { active: fActive } : {}),
        });
        await reloadLive();
      } else {
        const next = editingCode ? rows.map((r) => (r.code === editingCode ? row : r)) : [...rows, row];
        applyLocal(next);
      }
      const savedMsg = (editingCode ? "✓ Shift " + code + " updated" : "✓ Shift " + code + " added") + (live ? " and saved to the server." : ".");
      onToast(savedMsg);
      setNotice(savedMsg);
      setFormOpen(false);
      resetForm();
    } catch (err) {
      setFormError("Server error: " + (err instanceof Error ? err.message : "could not save shift"));
    } finally {
      setBusy(false);
    }
  };

  const openDeactivate = async (r: ShiftManageRow) => {
    setFormOpen(false);
    setDeactRow(r);
    setDeactTarget("");
    setDeactError("");
    setDeactAffected([]);
    setDeactLoadFailed(false);
    setNotice("");
    if (!live) return;
    setDeactLoading(true);
    try {
      const res = await apiShiftAffectedStaff(r.code);
      setDeactAffected(res.affectedStaff || []);
    } catch (err) {
      setDeactError("Could not check assigned staff: " + (err instanceof Error ? err.message : "server error"));
      setDeactLoadFailed(true);
    } finally {
      setDeactLoading(false);
    }
  };

  const confirmDeactivate = async () => {
    if (!deactRow) return;
    const needsReassign = deactAffected.length > 0;
    if (needsReassign && !deactTarget) return;
    setBusy(true);
    setDeactError("");
    try {
      let msg = "";
      if (live) {
        const res = await apiDeactivateShift(deactRow.code, needsReassign ? deactTarget : null);
        await reloadLive();
        const n = res.reassignedRosterEntries ?? 0;
        msg = "Shift " + deactRow.code + " deactivated and saved to the server" +
          (needsReassign ? ". Reassigned " + (res.reassignedStaff ?? 0) + " staff default shift(s) and " + n + " upcoming roster entr" + (n === 1 ? "y" : "ies") + " to " + deactTarget : "") + ".";
      } else {
        applyLocal(rows.map((x) => (x.code === deactRow.code ? { ...x, active: false } : x)));
        msg = "Shift " + deactRow.code + " deactivated.";
      }
      onToast(msg);
      setNotice(msg);
      setDeactRow(null);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409) {
        const list = (err.details?.affectedStaff as ShiftAffectedStaff[] | undefined) || [];
        if (list.length) setDeactAffected(list);
        setDeactError("This shift still has staff assigned. Choose a replacement shift to reassign them before deactivating.");
      } else {
        setDeactError("Server error: " + (err instanceof Error ? err.message : "could not deactivate shift"));
      }
    } finally {
      setBusy(false);
    }
  };

  const setActiveState = async (r: ShiftManageRow, active: boolean) => {
    setBusy(true);
    try {
      if (live) {
        if (active) {
          await apiSaveShift({ code: r.code, name: r.name, department: r.department, startTime: r.start, endTime: r.end, breakMinutes: r.breakMinutes, overnight: r.overnight, halfDay: r.halfDay, nightAllowance: r.nightAllowance, color: r.color, active: true });
        } else {
          await apiDeactivateShift(r.code);
        }
        await reloadLive();
      } else {
        applyLocal(rows.map((x) => (x.code === r.code ? { ...x, active } : x)));
      }
      onToast("Shift " + r.code + (active ? " reactivated" : " deactivated") + (live ? " and saved to the server" : ""));
    } catch (err) {
      onToast("Server error: " + (err instanceof Error ? err.message : "could not update shift"));
    } finally {
      setBusy(false);
    }
  };

  const q = search.trim().toLowerCase();
  const visible = scopedRows(rows).filter(
    (r) =>
      (showInactive || r.active) &&
      ((lockedDept || deptFilter === "all") || r.department === deptFilter) &&
      (!q || r.code.toLowerCase().includes(q) || r.name.toLowerCase().includes(q) || r.department.toLowerCase().includes(q)),
  );
  const managedRows = scopedRows(rows);
  const activeCount = managedRows.filter((r) => r.active).length;
  const inactiveCount = managedRows.length - activeCount;
  const deptOptions = lockedDept
    ? [lockedDept]
    : Array.from(new Set<string>([...SHIFT_DEPARTMENTS, ...rows.map((r) => r.department).filter(Boolean)]));

  return (
    <div data-testid="shifts-management" style={{ marginTop: 12, borderTop: "1px solid #e2e8f0", paddingTop: 10 }}>
      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
        <strong className="small" data-testid="shifts-management-count">
          {tx("Shifts Management (")}{managedRows.length} {tx("shifts ·")} {activeCount} {tx("active")}{inactiveCount ? " · " + inactiveCount + " " + tx("inactive") + "" : ""})
        </strong>
        <button className="btn blue sm" data-testid="shift-add-btn" onClick={openAdd} disabled={busy}>{tx("+ Add Shift")}</button>
      </div>
      <div className="small" style={{ color: "#475569", margin: "4px 0 6px" }}>
        {tx("Shift templates imported from Attendance. Changes are")} {live ? tx("saved directly to the live database") : tx("kept in this setup draft until Save")}{tx(". Deactivated shifts stay in history for past rosters.")}
      </div>
      <div className="row-start" style={{ gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
        <input className="inp" data-testid="shift-search" style={{ maxWidth: 200 }} placeholder={tx("Search code or name")} value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="inp" data-testid="shift-dept-filter" style={{ maxWidth: 180 }} value={lockedDept || deptFilter} disabled={Boolean(lockedDept)} onChange={(e) => setDeptFilter(e.target.value)}>
          {!lockedDept && <option value="all">{tx("All departments")}</option>}
          {deptOptions.map((d) => (
            <option key={d} value={d}>{d}</option>
          ))}
        </select>
        {inactiveCount > 0 && (
          <label className="small" style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <input type="checkbox" data-testid="shift-show-inactive" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> {tx("Show inactive")}
          </label>
        )}
      </div>

      {notice && (
        <div className="box green small" data-testid="shift-manage-notice" role="status" style={{ marginBottom: 6 }}>{notice}</div>
      )}

      {formOpen && (
        <div
          className="modal-backdrop"
          data-testid="shift-form-modal"
          role="dialog"
          aria-modal="true"
          aria-label={editingCode ? "" + tx("Edit Shift") + " " + editingCode : tx("Add Shift")}
          style={{ zIndex: 1100 }}
          onClick={(e) => { if (e.target === e.currentTarget && !busy) { setFormOpen(false); resetForm(); } }}
        >
        <div className="modal-card" data-testid="shift-form">
          <strong className="small">{editingCode ? "" + tx("Edit Shift") + " " + editingCode : tx("Add Shift")}</strong>
          <div className="grid-2" style={{ gap: 6, margin: "6px 0" }}>
            <div><label className="small">{tx("Code")}</label><input className="inp" data-testid="shift-form-code" placeholder={tx("Shift code (HK_M1)")} value={fCode} disabled={!!editingCode} onChange={(e) => setFCode(e.target.value)} /></div>
            <div><label className="small">{tx("Name")}</label><input className="inp" data-testid="shift-form-name" placeholder={tx("Shift name")} value={fName} onChange={(e) => setFName(e.target.value)} /></div>
            <div>
              <label className="small">{tx("Department")}</label>
              <select className="inp" data-testid="shift-form-dept" value={lockedDept || fDept} disabled={Boolean(lockedDept)} onChange={(e) => setFDept(e.target.value)}>
                {deptOptions.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>
            <div><label className="small">{tx("Break (minutes)")}</label><input className="inp" data-testid="shift-form-break" type="number" min={0} max={240} value={fBreak} onChange={(e) => setFBreak(Number(e.target.value))} /></div>
            <div><label className="small">{tx("Start Time")}</label><input className="inp" data-testid="shift-form-start" type="time" value={fStart} onChange={(e) => { setFStart(e.target.value); if (fEnd && e.target.value && fEnd < e.target.value) setFOvernight(true); }} /></div>
            <div><label className="small">{tx("End Time")}</label><input className="inp" data-testid="shift-form-end" type="time" value={fEnd} onChange={(e) => { setFEnd(e.target.value); if (fStart && e.target.value && e.target.value < fStart) setFOvernight(true); }} /></div>
          </div>
          <div className="row-start" style={{ gap: 12, flexWrap: "wrap" }}>
            <label className="small" style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <input type="checkbox" data-testid="shift-form-overnight" checked={fOvernight} onChange={(e) => setFOvernight(e.target.checked)} /> {tx("Overnight (ends next day)")}
            </label>
            <label className="small" style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <input type="checkbox" data-testid="shift-form-half-day" checked={fHalfDay} onChange={(e) => setFHalfDay(e.target.checked)} /> {tx("Half day")}
            </label>
            <label className="small" style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <input type="checkbox" data-testid="shift-form-night-allowance" checked={fNightAllowance} onChange={(e) => setFNightAllowance(e.target.checked)} /> {tx("Night allowance")}
            </label>
          </div>
          <div style={{ marginTop: 8 }}>
            <label className="small">{tx("Shift colour")}</label>
            <div className="row-start" data-testid="shift-form-color" style={{ gap: 6, flexWrap: "wrap", marginTop: 4 }}>
              {SHIFT_COLORS.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  className={"btn sm " + (fColor === c.value ? "blue" : "grey")}
                  data-testid={"shift-form-color-" + c.label.toLowerCase()}
                  onClick={() => setFColor(c.value)}
                  style={{ background: c.value }}
                >
                  {tx(c.label)}
                </button>
              ))}
            </div>
          </div>
          <div className="small" data-testid="shift-form-paid-hours" style={{ marginTop: 8 }}>
            {tx("Paid hours preview")}: {paidHoursPreview(fStart, fEnd, fOvernight, Number(fBreak) || 0)}
          </div>
          {editingCode && !rows.find((r) => r.code === editingCode)?.active && (
            <label className="small" style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 4 }}>
              <input type="checkbox" data-testid="shift-form-active" checked={fActive} onChange={(e) => setFActive(e.target.checked)} /> {tx("Active (tick to reactivate)")}
            </label>
          )}
          {formError && <div className="small" data-testid="shift-form-error" style={{ color: "#b91c1c", marginTop: 4 }}>{formError}</div>}
          <div className="row-start" style={{ gap: 6, marginTop: 8 }}>
            <button className="btn green sm" data-testid="shift-form-save" disabled={busy} onClick={() => void saveForm()}>{editingCode ? tx("Save Changes") : tx("Save Shift")}</button>
            <button className="btn grey sm" data-testid="shift-form-cancel" disabled={busy} onClick={() => { setFormOpen(false); resetForm(); }}>{tx("Cancel")}</button>
          </div>
        </div>
        </div>
      )}

      {deactRow && (() => {
        const needsReassign = deactAffected.length > 0;
        const options = rows.filter((x) => x.active && x.code !== deactRow.code && (!lockedDept || x.department === lockedDept));
        return (
          <div className="modal-backdrop" data-testid="shift-deactivate-modal" role="dialog" aria-modal="true" aria-label={"" + tx("Deactivate shift") + " " + deactRow.code} style={{ zIndex: 1100 }}>
            <div className="modal-card">
              <strong>{tx("Deactivate shift")} {deactRow.code}?</strong>
              <div className="small" style={{ color: "#475569", margin: "4px 0 8px" }}>
                {deactRow.name} · {deactRow.department || tx("All")} · {deactRow.start}–{deactRow.end}
              </div>
              {deactLoading ? (
                <div className="small" data-testid="shift-deactivate-loading">{tx("Checking staff assigned to this shift…")}</div>
              ) : needsReassign ? (
                <div>
                  <div className="box red" data-testid="shift-deactivate-warning" style={{ marginBottom: 8 }}>
                    <strong>⚠ {deactAffected.length} {tx("active staff member")}{deactAffected.length === 1 ? " " + tx("is") + "" : tx("s are")} {tx("assigned to")} {deactRow.code}.</strong>
                    <div className="small" style={{ marginTop: 4 }}>{tx("They must be reassigned to another active shift before this shift can be deactivated.")}</div>
                  </div>
                  <div className="tbl-wrap" style={{ maxHeight: 220, overflowY: "auto", marginBottom: 8 }}>
                    <table className="tbl" data-testid="shift-affected-staff" style={{ width: "100%" }}>
                      <thead><tr><th>{tx("Staff")}</th><th>{tx("Code")}</th><th>{tx("Department")}</th><th>{tx("Assignment")}</th></tr></thead>
                      <tbody>
                        {deactAffected.map((a) => (
                          <tr key={a.uid} data-testid={"shift-affected-" + (a.staffCode || a.uid)}>
                            <td>{shownStaffName(a.name, a.uid)}</td>
                            <td>{a.staffCode || "—"}</td>
                            <td>{a.department || "—"}</td>
                            <td className="small">{[a.isDefaultShift ? tx("Default shift") : "", a.upcomingRosterEntries ? a.upcomingRosterEntries + " " + tx("upcoming roster day") + "" + (a.upcomingRosterEntries === 1 ? "" : "s") : ""].filter(Boolean).join(" · ")}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <label className="small"><strong>{tx("Reassign affected staff to")}</strong></label>
                  <select className="inp" data-testid="shift-reassign-select" value={deactTarget} onChange={(e) => setDeactTarget(e.target.value)} disabled={busy}>
                    <option value="">{tx("-- Select a new shift --")}</option>
                    {options.map((o) => (
                      <option key={o.code} value={o.code}>{o.code} · {o.name} · {o.department || tx("All")} · {o.start}–{o.end}</option>
                    ))}
                  </select>
                </div>
              ) : !deactLoadFailed ? (
                <div className="box" data-testid="shift-deactivate-none" style={{ marginBottom: 8 }}>
                  <div className="small">{tx("No active staff or upcoming roster entries are assigned to this shift. Past roster history is kept.")}</div>
                </div>
              ) : null}
              {deactError && <div className="small" data-testid="shift-deactivate-error" style={{ color: "#b91c1c", margin: "6px 0" }}>{deactError}</div>}
              <div className="row-start" style={{ gap: 8, justifyContent: "flex-end", marginTop: 10, flexWrap: "wrap" }}>
                <button type="button" className="btn grey sm" data-testid="shift-deactivate-cancel" disabled={busy} onClick={() => { setDeactRow(null); setDeactLoadFailed(false); }}>{tx("Cancel")}</button>
                {needsReassign ? (
                  <button type="button" className="btn red sm" data-testid="shift-reassign-deactivate" disabled={busy || deactLoading || !deactTarget} onClick={() => void confirmDeactivate()}>{tx("Reassign & Deactivate")}</button>
                ) : (
                  <button type="button" className="btn red sm" data-testid="shift-deactivate-confirm" disabled={busy || deactLoading || deactLoadFailed} onClick={() => void confirmDeactivate()}>{tx("Deactivate Shift")}</button>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      <div className="tbl-wrap admin-card-wrap">
        <table className="tbl admin-card-table shifts-card-table" data-testid="shifts-table" style={{ width: "100%" }}>
          <thead>
            <tr>
              <th>{tx("Code")}</th>
              <th>{tx("Name")}</th>
              <th>{tx("Department")}</th>
              <th>{tx("Start–End")}</th>
              <th>{tx("Break (min)")}</th>
              <th>{tx("Overnight")}</th>
              <th>{tx("Actions")}</th>
            </tr>
          </thead>
          <tbody>
            {loading && rows.length === 0 && (
              <tr><td colSpan={7} className="small">{tx("Loading shifts…")}</td></tr>
            )}
            {!loading && visible.length === 0 && (
              <tr><td colSpan={7} className="small">{tx("No shifts match this filter.")}</td></tr>
            )}
            {visible.map((r) => (
              <tr className="admin-card-row" key={r.code} data-testid={"shift-row-" + r.code} style={r.active ? undefined : { opacity: 0.65 }}>
                <td><strong>{r.code}</strong></td>
                <td>{r.name}{!r.active && <span className="pill p-grey" style={{ marginLeft: 4 }}>{tx("Inactive")}</span>}</td>
                <td>{r.department || tx("All")}</td>
                <td style={{ whiteSpace: "nowrap" }}>{r.start}–{r.end}</td>
                <td>{r.breakMinutes}</td>
                <td>{r.overnight ? <span className="pill p-blue">{tx("Overnight")}</span> : "—"}</td>
                <td>
                  <div className="row-start" style={{ gap: 4, flexWrap: "wrap" }}>
                    <button type="button" className="btn outline sm" data-testid={"shift-edit-" + r.code} disabled={busy} onClick={() => openEdit(r)}>{tx("Edit")}</button>
                    {r.active ? (
                      <button type="button" className="btn red sm" data-testid={"shift-deactivate-" + r.code} disabled={busy} onClick={() => void openDeactivate(r)}>{tx("Deactivate")}</button>
                    ) : (
                      <button type="button" className="btn green sm" data-testid={"shift-reactivate-" + r.code} disabled={busy} onClick={() => void setActiveState(r, true)}>{tx("Reactivate")}</button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
