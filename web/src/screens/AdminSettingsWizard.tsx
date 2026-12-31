import { registerTranslationPack, tx } from "../i18nV33";
import React, { useEffect, useRef, useState } from "react";
import {
  ASSIGNABLE_ROLE_META,
  AssignableRole,
  StaffProfile,
  assignableRoleToRoleId,
  displayName,
  userRoleSubtitle,
  getAssignableRoleMeta,
  roleIdToDefaultAssignableRole, shownStaffName } from "../types";
import { AppState } from "../data";
import {
  StaffAppState,
  AdminConfig,
  EA1955_LEAVE_TYPES,
  DB_SCHEMA_MAP,
  checkAdminConflicts,
  canOpenAdminSettings,
  canViewStatutoryLeaveEntitlements,
  computeAnnualLeaveEntitlement,
  deptToId,
  nowShortTime,
  DEFAULT_LABOR_LAW_LEAVE,
  isNonStaffRole,
  LABOR_LAW_LEAVE,
  staffCanClaimOt,
  klDateOffset,
  applyCutoffSettings,
  type LaborLawEntitlements,
} from "../staffData";
import { alSplitOf, laborLawOf } from "../leaveAdmin";
import { ImportCsvXlsx } from "../components/ImportCsvXlsx";
import { V33AdminOpsPanel, HolidayAdminPanel } from "./V33ParityScreens";
import { apiGetSettings, apiUpdateSetting, apiCreateMaintenanceInventory, apiUpdateMaintenanceInventory, apiUpdateUser, apiCreateUser, apiCreateInvite, apiResendInvite, apiCreatePasswordReset, apiListShiftsForManage, apiSaveShift, apiDeactivateShift, apiShiftAffectedStaff, isLiveServerMode, ApiClientError, type ServerShift, type ShiftAffectedStaff } from "../apiClient";
import { buildStaffInviteMessage, buildWhatsAppInviteUrl, normalizeWhatsAppPhone, pageOrigin, staffSetupUrl } from "../whatsappInvite";
import { cutoffPeriod, DEFAULT_OT_CUTOFF, DEFAULT_SALARY_CUTOFF, parseCutoffDays, type CutoffDays } from "../payrollCutoff";
import { tr } from "../i18nV33";
import { SHOW_PUBLIC_HOLIDAYS_UI } from "../uiFlags";

function SalaryOtCutoffPanel({ sa, setSa, onToast }: { sa: StaffAppState; setSa: React.Dispatch<React.SetStateAction<StaffAppState>>; onToast: (m: string) => void }) {
  const [salary, setSalary] = useState<CutoffDays>({ ...(sa.salaryCutoff || DEFAULT_SALARY_CUTOFF) });
  const [ot, setOt] = useState<CutoffDays>({ ...(sa.otCutoff || DEFAULT_OT_CUTOFF) });
  const [saving, setSaving] = useState(false);
  const today = isLiveServerMode() ? klDateOffset(0) : "2026-12-20";
  useEffect(() => {
    if (!isLiveServerMode()) {
      console.error("admin.cutoff_settings_skipped", "demo mode uses in-memory cut-off defaults until Admin saves");
      return;
    }
    apiGetSettings().then(({ settings }) => {
      if (!settings) {
        console.error("admin.cutoff_settings_empty");
        onToast("Could not load Salary/OT cut-off settings: empty settings payload");
        return;
      }
      const nextSalary = parseCutoffDays(settings.salary_cutoff, DEFAULT_SALARY_CUTOFF);
      const nextOt = parseCutoffDays(settings.ot_cutoff, DEFAULT_OT_CUTOFF);
      setSalary(nextSalary);
      setOt(nextOt);
      setSa((prev) => applyCutoffSettings(prev, nextSalary, nextOt, today));
    }).catch((err) => {
      console.error("admin.cutoff_settings_failed", err instanceof Error ? err.message : String(err));
      onToast("Could not load Salary/OT cut-off settings: " + (err instanceof Error ? err.message : String(err)));
    });
  }, [onToast, setSa, today]);
  const salaryPeriod = cutoffPeriod(today, salary);
  const otPeriod = cutoffPeriod(today, ot);
  const save = async () => {
    setSaving(true);
    try {
      if (isLiveServerMode()) {
        const salaryRes = await apiUpdateSetting("salary_cutoff", salary);
        if (!salaryRes || salaryRes.key !== "salary_cutoff") throw new Error("Salary cut-off was not saved.");
        const otRes = await apiUpdateSetting("ot_cutoff", ot);
        if (!otRes || otRes.key !== "ot_cutoff") throw new Error("OT cut-off was not saved.");
      }
      setSa((prev) => applyCutoffSettings(prev, salary, ot, today));
      onToast("Saved Salary cut-off " + salary.startDay + "–" + salary.endDay + " and OT cut-off " + ot.startDay + "–" + ot.endDay);
    } catch (err) {
      console.error("admin.cutoff_save_failed", err instanceof Error ? err.message : String(err));
      onToast("Could not save Salary/OT cut-off: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div data-testid="admin-salary-ot-section">
      <div className="grid-2" style={{ gap: 8 }}>
        <div>
          <label className="small">{tr(sa.lang, "Salary cut-off")} · {tr(sa.lang, "Start Day")}</label>
          <input className="inp" data-testid="salary-cutoff-start" type="number" min={1} max={28} value={salary.startDay} onChange={(e) => setSalary((p) => ({ ...p, startDay: Number(e.target.value) }))} />
        </div>
        <div>
          <label className="small">{tr(sa.lang, "Salary cut-off")} · {tr(sa.lang, "End Day")}</label>
          <input className="inp" data-testid="salary-cutoff-end" type="number" min={1} max={28} value={salary.endDay} onChange={(e) => setSalary((p) => ({ ...p, endDay: Number(e.target.value) }))} />
        </div>
        <div>
          <label className="small">{tr(sa.lang, "Overtime (OT) cut-off")} · {tr(sa.lang, "Start Day")}</label>
          <input className="inp" data-testid="ot-cutoff-start" type="number" min={1} max={28} value={ot.startDay} onChange={(e) => setOt((p) => ({ ...p, startDay: Number(e.target.value) }))} />
        </div>
        <div>
          <label className="small">{tr(sa.lang, "Overtime (OT) cut-off")} · {tr(sa.lang, "End Day")}</label>
          <input className="inp" data-testid="ot-cutoff-end" type="number" min={1} max={28} value={ot.endDay} onChange={(e) => setOt((p) => ({ ...p, endDay: Number(e.target.value) }))} />
        </div>
      </div>
      <div className="small" style={{ marginTop: 8 }} data-testid="salary-period-label">{tr(sa.lang, "Current Salary period")}: {salaryPeriod.label}</div>
      <div className="small" data-testid="ot-period-label">{tr(sa.lang, "Current OT period")}: {otPeriod.label}</div>
      <button className="btn green sm" data-testid="save-salary-ot-cutoff" style={{ marginTop: 10 }} disabled={saving} onClick={() => { void save(); }}>{tr(sa.lang, "Save cut-off periods")}</button>
    </div>
  );
}

function LaborLawLeavePanel({ sa, setSa, staff, onToast }: { sa: StaffAppState; setSa: React.Dispatch<React.SetStateAction<StaffAppState>>; staff: StaffProfile; onToast: (m: string) => void }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(LABOR_LAW_LEAVE.map((d) => [d.key, String(laborLawOf(sa)[d.key])])));
  const [saving, setSaving] = useState(false);
  const canEdit = canViewStatutoryLeaveEntitlements(staff.role, sa);
  const save = async () => {
    const next: LaborLawEntitlements = { ...DEFAULT_LABOR_LAW_LEAVE };
    for (const d of LABOR_LAW_LEAVE) {
      const n = Number(values[d.key]);
      if (!values[d.key]?.trim() || !Number.isFinite(n) || n < 0 || n > 366 || !Number.isInteger(n * 2)) {
        onToast(d.label + " must be between 0 and 366 days in half-day steps.");
        return;
      }
      next[d.key] = n;
    }
    setSaving(true);
    try {
      if (isLiveServerMode()) await apiUpdateSetting("labor_law_leave_entitlements", next);
      setSa((p) => ({
        ...p,
        laborLawLeave: next,
        auditLogs: [{ id: "au-ll-" + Date.now(), module: "Admin", action: "Labor Law Leave Entitled Updated", detail: LABOR_LAW_LEAVE.map((d) => d.short + " " + next[d.key] + "d").join(", "), by: displayName(staff), dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
      }));
      onToast("Labor Law Leave Entitled saved.");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Could not save Labor Law Leave Entitled.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="box soft" data-testid="labor-law-leave" style={{ marginBottom: 12 }}>
      <h3 className="h3">{tx("Labor Law Leave Entitled")}</h3>
      <div className="small" style={{ marginBottom: 8 }}>{tx("Statutory entitlements in days. Hidden from staff and shown to managers when they review a request.")}</div>
      <div className="grid-3" style={{ gap: 6 }}>
        {LABOR_LAW_LEAVE.map((d) => (
          <div key={d.key}>
            <label className="small" htmlFor={"labor-law-" + d.key}>{d.label}</label>
            <input id={"labor-law-" + d.key} className="inp" type="number" min={0} max={366} step={0.5} data-testid={"labor-law-" + d.key} disabled={!canEdit} value={values[d.key] ?? ""} onChange={(e) => setValues({ ...values, [d.key]: e.target.value })} />
          </div>
        ))}
      </div>
      {canEdit && <button type="button" className="btn blue sm" style={{ marginTop: 8 }} data-testid="labor-law-save" disabled={saving} onClick={() => void save()}>{tx("Save Labor Law Leave")}</button>}
    </div>
  );
}

function AlEntitledField({ person, sa, setSa, staff, onToast }: { person: StaffAppState["people"][number]; sa: StaffAppState; setSa: React.Dispatch<React.SetStateAction<StaffAppState>>; staff: StaffProfile; onToast: (m: string) => void }) {
  const split = alSplitOf(sa, person.id);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const value = draft ?? String(split.currentYear);
  const next = Number(value);
  const valid = value.trim() !== "" && Number.isFinite(next) && next >= 0 && next <= 366 && Number.isInteger(next * 2);
  const save = async () => {
    setSaving(true);
    try {
      if (isLiveServerMode()) await apiUpdateUser(person.uid || person.id, { alEntitlement: next });
      setSa((p) => ({
        ...p,
        people: p.people.map((x) => (x.id === person.id && x.alEntitlement !== undefined ? { ...x, alEntitlement: next } : x)),
        myLeaveSplit: p.myLeaveSplit?.uid === person.id ? { ...p.myLeaveSplit, currentYear: next } : p.myLeaveSplit,
        entitlements: p.entitlements.map((e) => (e.staffId === person.id ? { ...e, annualTotal: next + (e.annualCarryForward ?? 0) } : e)),
        auditLogs: [{ id: "au-al-" + Date.now(), module: "Admin", action: "AL Entitled Updated", detail: displayName(person) + " → " + next + "d", by: displayName(staff), dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
      }));
      setDraft(null);
      onToast("AL Entitled saved for " + displayName(person) + ": " + next + " days");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Could not save AL Entitled.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="row-start" style={{ gap: 4, marginTop: 4, flexWrap: "wrap", alignItems: "center" }}>
      <label className="small" htmlFor={"al-entitled-" + person.id} style={{ fontWeight: 700 }}>{tx("AL Entitled")}</label>
      <input id={"al-entitled-" + person.id} className="inp" type="number" min={0} max={366} step={0.5} style={{ width: 64, padding: "3px 6px", fontSize: 12 }} data-testid={"al-entitled-" + person.id} value={value} onChange={(e) => setDraft(e.target.value)} />
      <button type="button" className="btn blue sm" style={{ padding: "3px 8px", fontSize: 11 }} data-testid={"al-entitled-save-" + person.id} disabled={saving || !valid || next === split.currentYear} onClick={() => void save()}>{tx("Save AL")}</button>
    </div>
  );
}

function Leave2027Fields({ person, sa, setSa, staff, onToast }: { person: StaffAppState["people"][number]; sa: StaffAppState; setSa: React.Dispatch<React.SetStateAction<StaffAppState>>; staff: StaffProfile; onToast: (m: string) => void }) {
  const canSeeStatutory = canViewStatutoryLeaveEntitlements(staff.role, sa);
  const [gender, setGender] = useState(person.gender ?? "");
  const [startDate, setStartDate] = useState(person.attendanceStartsFrom ?? "");
  const [mc, setMc] = useState(String(person.mcEntitlement ?? 14));
  const [hl, setHl] = useState(String(person.hospEntitlement ?? 60));
  const [ml, setMl] = useState(String(person.maternityEntitlement ?? 98));
  const [pl, setPl] = useState(String(person.paternityEntitlement ?? 7));
  const [cl, setCl] = useState(String(person.compassionateEntitlement ?? 3));
  const [mrl, setMrl] = useState(String(person.marriageEntitlement ?? 3));
  const pendingCf = person.alCarryForward == null || person.alCarryForwardConfirmed === false;
  const [cf, setCf] = useState(pendingCf ? "" : String(person.alCarryForward ?? ""));
  const [saving, setSaving] = useState(false);
  const applyGender = (next: string) => {
    setGender(next);
    if (next === "female") { setMl("98"); setPl("0"); }
    if (next === "male") { setMl("0"); setPl("7"); }
  };
  const applyStart = (next: string) => {
    setStartDate(next);
  };
  const save = async () => {
    setSaving(true);
    try {
      const year = 2027;
      const al = startDate ? computeAnnualLeaveEntitlement(startDate, year) : undefined;
      const patch: Parameters<typeof apiUpdateUser>[1] = {
        gender,
        attendanceStartsFrom: startDate || null,
        alCarryForward: cf.trim() === "" ? null : Number(cf),
      };
      if (al !== undefined) patch.alEntitlement = al;
      if (canSeeStatutory) {
        patch.mcEntitlement = Number(mc);
        patch.hospEntitlement = Number(hl);
        patch.maternityEntitlement = Number(ml);
        patch.paternityEntitlement = Number(pl);
        patch.compassionateEntitlement = Number(cl);
        patch.marriageEntitlement = Number(mrl);
      }
      if (isLiveServerMode()) await apiUpdateUser(person.uid || person.id, patch);
      setSa((p) => ({
        ...p,
        people: p.people.map((x) => (x.id === person.id ? {
          ...x,
          gender,
          attendanceStartsFrom: startDate || undefined,
          alEntitlement: al ?? x.alEntitlement,
          alCarryForward: cf.trim() === "" ? null : Number(cf),
          alCarryForwardConfirmed: cf.trim() !== "",
          mcEntitlement: canSeeStatutory ? Number(mc) : x.mcEntitlement,
          hospEntitlement: canSeeStatutory ? Number(hl) : x.hospEntitlement,
          maternityEntitlement: canSeeStatutory ? Number(ml) : x.maternityEntitlement,
          paternityEntitlement: canSeeStatutory ? Number(pl) : x.paternityEntitlement,
          compassionateEntitlement: canSeeStatutory ? Number(cl) : x.compassionateEntitlement,
          marriageEntitlement: canSeeStatutory ? Number(mrl) : x.marriageEntitlement,
        } : x)),
      }));
      onToast("Leave entitlements saved for " + displayName(person));
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Could not save leave entitlements.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div data-testid={"leave-2027-" + person.id} style={{ marginTop: 6 }}>
      <div className="row-start" style={{ gap: 4, flexWrap: "wrap", alignItems: "center" }}>
        <label className="small" htmlFor={"gender-" + person.id}>{tx("Gender")}</label>
        <select id={"gender-" + person.id} className="sel" data-testid={"gender-" + person.id} value={gender} onChange={(e) => applyGender(e.target.value)} style={{ width: 110, padding: "3px 6px", fontSize: 12 }}>
          <option value="">{tx("Unset")}</option>
          <option value="female">{tx("Female")}</option>
          <option value="male">{tx("Male")}</option>
        </select>
        <label className="small" htmlFor={"start-" + person.id}>{tx("Start Date")}</label>
        <input id={"start-" + person.id} className="inp" type="date" data-testid={"start-date-" + person.id} value={startDate} onChange={(e) => applyStart(e.target.value)} style={{ padding: "3px 6px", fontSize: 12 }} />
        <button type="button" className="btn grey sm" data-testid={"al-autocalc-" + person.id} onClick={() => { if (startDate) onToast("AL default " + computeAnnualLeaveEntitlement(startDate, 2027) + " days"); }}>{tx("Auto-calc AL")}</button>
      </div>
      {canSeeStatutory && (
        <div className="row-start" style={{ gap: 4, marginTop: 4, flexWrap: "wrap", alignItems: "center" }} data-testid={"statutory-entitlements-" + person.id}>
          <label className="small">{tx("MC")}</label>
          <input className="inp" type="number" min={0} max={366} step={0.5} style={{ width: 52, padding: "3px 6px", fontSize: 12 }} data-testid={"mc-entitled-" + person.id} value={mc} onChange={(e) => setMc(e.target.value)} />
          <label className="small">{tx("HL")}</label>
          <input className="inp" type="number" min={0} max={366} step={0.5} style={{ width: 52, padding: "3px 6px", fontSize: 12 }} data-testid={"hl-entitled-" + person.id} value={hl} onChange={(e) => setHl(e.target.value)} />
          <label className="small">{tx("ML (98d Female)")}</label>
          <input className="inp" type="number" min={0} max={366} step={0.5} style={{ width: 52, padding: "3px 6px", fontSize: 12 }} data-testid={"ml-entitled-" + person.id} value={ml} onChange={(e) => setMl(e.target.value)} />
          <label className="small">{tx("PL (7d Male)")}</label>
          <input className="inp" type="number" min={0} max={366} step={0.5} style={{ width: 52, padding: "3px 6px", fontSize: 12 }} data-testid={"pl-entitled-" + person.id} value={pl} onChange={(e) => setPl(e.target.value)} />
          <label className="small">{tx("CL (3d parent/spouse/child; 2d sibling)")}</label>
          <input className="inp" type="number" min={0} max={366} step={0.5} style={{ width: 52, padding: "3px 6px", fontSize: 12 }} data-testid={"cl-entitled-" + person.id} value={cl} onChange={(e) => setCl(e.target.value)} />
          <label className="small">{tx("MRL (3 working days)")}</label>
          <input className="inp" type="number" min={0} max={366} step={0.5} style={{ width: 52, padding: "3px 6px", fontSize: 12 }} data-testid={"mrl-entitled-" + person.id} value={mrl} onChange={(e) => setMrl(e.target.value)} />
        </div>
      )}
      <div className="row-start" style={{ gap: 4, marginTop: 4, flexWrap: "wrap", alignItems: "center" }}>
        <label className="small" htmlFor={"cf-" + person.id}>{tx("Carry Forward (2027)")}</label>
        <input id={"cf-" + person.id} className="inp" type="number" step={0.5} placeholder={tx("Pending HR confirmation")} data-testid={"cf-2027-" + person.id} value={cf} onChange={(e) => setCf(e.target.value)} style={{ width: 160, padding: "3px 6px", fontSize: 12 }} />
        <button type="button" className="btn blue sm" data-testid={"leave-2027-save-" + person.id} disabled={saving} onClick={() => void save()}>{tx("Save Leave")}</button>
      </div>
    </div>
  );
}

function HotelWifiPanel({ sa, setSa, onToast }: { sa: StaffAppState; setSa: React.Dispatch<React.SetStateAction<StaffAppState>>; onToast: (m: string) => void }) {
  const current = sa.hotelWifi ?? { active: false, ips: [], lastSyncAt: null };
  const [text, setText] = useState(current.ips.join(", "));
  const [saving, setSaving] = useState(false);
  const apply = (ips: string[], lastSyncAt: string | null) => {
    setSa((p) => ({ ...p, hotelWifi: { active: ips.length > 0, ips, lastSyncAt } }));
    setText(ips.join(", "));
  };
  useEffect(() => {
    if (!isLiveServerMode()) return;
    let alive = true;
    apiGetSettings().then(({ settings }) => {
      if (!alive || !settings) return;
      const raw = settings["hotel_wifi_ips"];
      const last = settings["hotel_wifi_last_sync_at"];
      apply(Array.isArray(raw) ? raw.map(String) : [], typeof last === "string" ? last : null);
    }).catch(() => {});
    return () => { alive = false; };
  }, []);
  const save = async () => {
    const ips = Array.from(new Set(text.split(/[\s,;]+/).filter(Boolean)));
    if (saving) return;
    setSaving(true);
    try {
      const res = isLiveServerMode() ? await apiUpdateSetting("hotel_wifi_ips", ips) : { value: ips };
      apply(Array.isArray(res.value) ? res.value.map(String) : ips, current.lastSyncAt);
      onToast(ips.length ? "Hotel Wi-Fi IPs saved." : "Hotel Wi-Fi IPs cleared. Clock-in uses GPS only.");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Could not save Hotel Wi-Fi IPs.");
    } finally {
      setSaving(false);
    }
  };
  const lastLabel = current.lastSyncAt
    ? new Date(current.lastSyncAt).toLocaleString("en-MY", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) + " (KL)"
    : "Not synced yet";
  return (
    <div className="box soft" data-testid="hotel-wifi-settings" style={{ marginTop: 10, marginBottom: 0 }}>
      <strong className="small">{tx("Hotel Wi-Fi Public IP")}</strong>
      <div className="small" style={{ marginTop: 4 }} data-testid="hotel-wifi-current">
        {tx("Live synced IP:")} <strong>{current.ips.length ? current.ips.join(", ") : tx("None (GPS-only check)")}</strong>
      </div>
      <div className="small" data-testid="hotel-wifi-last-sync">{tx("Last sync:")} {lastLabel}</div>
      <input className="inp" style={{ marginTop: 6 }} aria-label={tx("Hotel Wi-Fi public IPs")} placeholder={tx("Public IPs, separated by commas")} value={text} onChange={(e) => setText(e.target.value)} />
      <button type="button" className="btn blue sm" style={{ marginTop: 6 }} data-testid="hotel-wifi-save" disabled={saving} onClick={save}>{tx("Save Wi-Fi IPs")}</button>
      <div className="small" style={{ marginTop: 6, color: "#475569" }}>{tx("Updated automatically by the hotel Windows sync. When set, punches outside Hotel Wi-Fi are saved and flagged for HOD review.")}</div>
    </div>
  );
}

function dItems(d: AdminConfig, code: "VD" | "FMK" | "MK" | "REFILL"): string[] {
  return d.cleaningTypeItems?.[code] || (code === "MK" ? d.stayoverItems : []);
}


const SHIFT_DEPARTMENTS = ["Housekeeping", "Front Office", "Maintenance", "Management", "HR", "Accounts"] as const;

interface ShiftManageRow {
  code: string;
  name: string;
  department: string;
  start: string;
  end: string;
  breakMinutes: number;
  overnight: boolean;
  active: boolean;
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
  };
}

function shiftRowToDef(r: ShiftManageRow): AdminConfig["shiftDefs"][number] {
  const dept = (r.department === "Housekeeping" || r.department === "Front Office" || r.department === "Maintenance" || r.department === "Accounts"
    ? r.department
    : "Admin & Finance") as AdminConfig["shiftDefs"][number]["dept"];
  return { code: r.code, name: r.name, dept, start: r.start, end: r.end, shiftType: r.overnight ? "night" : "day", autoBreakMin: r.breakMinutes };
}

function ShiftsManagementPanel({
  draft,
  setDraft,
  setSa,
  onToast,
  setDirty,
}: {
  draft: AdminConfig;
  setDraft: React.Dispatch<React.SetStateAction<AdminConfig>>;
  setSa: React.Dispatch<React.SetStateAction<StaffAppState>>;
  onToast: (m: string) => void;
  setDirty: React.Dispatch<React.SetStateAction<boolean>>;
}) {
  const live = isLiveServerMode();
  const [rows, setRows] = useState<ShiftManageRow[]>(() => draft.shiftDefs.map(shiftDefToRow));
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deptFilter, setDeptFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [showInactive, setShowInactive] = useState(true);
  const [formOpen, setFormOpen] = useState(false);
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [fCode, setFCode] = useState("");
  const [fName, setFName] = useState("");
  const [fDept, setFDept] = useState<string>("Housekeeping");
  const [fStart, setFStart] = useState("08:00");
  const [fEnd, setFEnd] = useState("17:00");
  const [fBreak, setFBreak] = useState(60);
  const [fOvernight, setFOvernight] = useState(false);
  const [fActive, setFActive] = useState(true);
  const [formError, setFormError] = useState("");

  // Keep the shared shift definitions (Shift & Roster dropdowns etc.) in sync: active shifts only.
  const syncDefs = (next: ShiftManageRow[]) => {
    const defs = next.filter((r) => r.active).map(shiftRowToDef);
    setDraft((d) => ({ ...d, shiftDefs: defs }));
    setSa((prev) => ({ ...prev, adminCfg: { ...prev.adminCfg, shiftDefs: defs } }));
  };

  const reloadLive = async () => {
    setLoading(true);
    try {
      const res = await apiListShiftsForManage(true);
      const next = (res.shifts || []).map(serverShiftToRow);
      setRows(next);
      syncDefs(next);
    } catch (err) {
      onToast("Could not load shifts: " + (err instanceof Error ? err.message : "server error"));
    } finally {
      setLoading(false);
    }
  };

  React.useEffect(() => {
    if (live) void reloadLive();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);

  const resetForm = () => {
    setEditingCode(null);
    setFCode("");
    setFName("");
    setFDept("Housekeeping");
    setFStart("08:00");
    setFEnd("17:00");
    setFBreak(60);
    setFOvernight(false);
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
    setFDept(r.department || "Housekeeping");
    setFStart(r.start);
    setFEnd(r.end);
    setFBreak(r.breakMinutes);
    setFOvernight(r.overnight);
    setFActive(r.active);
    setFormError("");
    setFormOpen(true);
  };

  const applyLocal = (next: ShiftManageRow[]) => {
    setRows(next);
    syncDefs(next);
    if (!live) setDirty(true);
  };

  const saveForm = async () => {
    const code = (editingCode ?? fCode).trim().toUpperCase();
    const name = fName.trim();
    const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!code) return setFormError("Shift code is required.");
    if (!name) return setFormError("Shift name is required.");
    if (!hhmm.test(fStart) || !hhmm.test(fEnd)) return setFormError("Start and end time must be valid times.");
    const brk = Number(fBreak);
    if (!Number.isInteger(brk) || brk < 0 || brk > 240) return setFormError("Break minutes must be between 0 and 240.");
    if (!editingCode && rows.some((r) => r.code.toUpperCase() === code)) return setFormError("Shift code " + code + " already exists. Use Edit instead.");
    setFormError("");
    const row: ShiftManageRow = { code, name, department: fDept, start: fStart, end: fEnd, breakMinutes: brk, overnight: fOvernight, active: editingCode ? fActive : true };
    setBusy(true);
    try {
      if (live) {
        await apiSaveShift({
          code,
          name,
          department: fDept,
          startTime: fStart,
          endTime: fEnd,
          breakMinutes: brk,
          overnight: fOvernight,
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

  const [deactRow, setDeactRow] = useState<ShiftManageRow | null>(null);
  const [deactLoading, setDeactLoading] = useState(false);
  const [deactLoadFailed, setDeactLoadFailed] = useState(false);
  const [deactAffected, setDeactAffected] = useState<ShiftAffectedStaff[]>([]);
  const [deactTarget, setDeactTarget] = useState("");
  const [deactError, setDeactError] = useState("");
  const [notice, setNotice] = useState("");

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
          await apiSaveShift({ code: r.code, name: r.name, department: r.department, startTime: r.start, endTime: r.end, breakMinutes: r.breakMinutes, overnight: r.overnight, active: true });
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
  const visible = rows.filter(
    (r) =>
      (showInactive || r.active) &&
      (deptFilter === "all" || r.department === deptFilter) &&
      (!q || r.code.toLowerCase().includes(q) || r.name.toLowerCase().includes(q) || r.department.toLowerCase().includes(q)),
  );
  const activeCount = rows.filter((r) => r.active).length;
  const inactiveCount = rows.length - activeCount;
  const deptOptions = Array.from(new Set<string>([...SHIFT_DEPARTMENTS, ...rows.map((r) => r.department).filter(Boolean)]));

  return (
    <div data-testid="shifts-management" style={{ marginTop: 12, borderTop: "1px solid #e2e8f0", paddingTop: 10 }}>
      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
        <strong className="small" data-testid="shifts-management-count">
          {tx("Shifts Management (")}{rows.length} {tx("shifts ·")} {activeCount} {tx("active")}{inactiveCount ? " · " + inactiveCount + " " + tx("inactive") + "" : ""})
        </strong>
        <button className="btn blue sm" data-testid="shift-add-btn" onClick={openAdd} disabled={busy}>{tx("+ Add Shift")}</button>
      </div>
      <div className="small" style={{ color: "#475569", margin: "4px 0 6px" }}>
        {tx("Shift templates imported from Attendance. Changes are")} {live ? tx("saved directly to the live database") : tx("kept in this setup draft until Save")}{tx(". Deactivated shifts stay in history for past rosters.")}
      </div>
      <div className="row-start" style={{ gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
        <input className="inp" data-testid="shift-search" style={{ maxWidth: 200 }} placeholder={tx("Search code or name")} value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="inp" data-testid="shift-dept-filter" style={{ maxWidth: 180 }} value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)}>
          <option value="all">{tx("All departments")}</option>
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
              <select className="inp" data-testid="shift-form-dept" value={fDept} onChange={(e) => setFDept(e.target.value)}>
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
        const options = rows.filter((x) => x.active && x.code !== deactRow.code);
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

interface Props {
  state: AppState;
  setState: React.Dispatch<React.SetStateAction<AppState>>;
  sa: StaffAppState;
  setSa: React.Dispatch<React.SetStateAction<StaffAppState>>;
  staff: StaffProfile;
  onToast: (m: string) => void;
  canImpersonate?: boolean;
  onViewAsUser?: (uid: string) => void;
  canEditMaintInventory?: boolean;
  currentUserId?: string;
  onToggleUserActive?: (uid: string, active: boolean) => Promise<void>;
  onDeleteUser?: (uid: string) => Promise<void>;
}

type SectionKey =
  | "general"
  | "roles"
  | "shifts"
  | "holidays"
  | "leave"
  | "salary_ot"
  | "room_types"
  | "stayover"
  | "foc"
  | "inventory"
  | "alarms"
  | "v33_ops"
  | "maint_inventory";

const SECTIONS: { id: SectionKey; title: string; sub: string }[] = [
  { id: "general", title: "1. General & Languages", sub: "8 Attendance v33 languages + Admin-added languages + translation upload (Rule #10)" },
  { id: "roles", title: "2. Roles, Permissions & Staff Directory", sub: "Admin+HM dual-role, v33 users CRUD, anywhere/resignDate/password gates + CSV import (see Section 11 for Invite Links & Resets)" },
  { id: "shifts", title: "3. Shifts & Clock Rules", sub: "Locked HK Hard-Block, Hotel GPS, Monthly Attendance Cutoff, Shifts Management + CSV import (Rules #4, #7, #8)" },
  { id: "holidays", title: "4. Public Holidays", sub: "Malaysia National Holidays by year (2026 / 2027 / 2028) — Add, Edit & Remove (HR / Admin)" },
  { id: "leave", title: "5. Leave Entitlements & Types", sub: "EA 1955 types (Maternity 98d / Paternity 7d), tenure defaults + CSV import (Rule #9)" },
  { id: "salary_ot", title: "Salary/OT", sub: "Salary and overtime cut-off periods" },
  { id: "room_types", title: "6. Room Types & 135 Rooms Master", sub: "hk_items multi-select pickers + 135 Rooms (Floors 1–8) manual CRUD + CSV import (Rule #1)" },
  { id: "stayover", title: "7. Standard HK Practice", sub: "MyCiti 4 cleaning types (VD, FMK, MK, REFILL), stayover daily vs on guest request, and included items" },
  { id: "foc", title: "8. FOC Guest Allowances", sub: "Per-stay FOC rules + Add/Remove FOC item backed by hk_items (Rule #2)" },
  { id: "inventory", title: "9. Inventory & Reorder Triggers", sub: "Editable reorderQty/low_at, opening_qty, pack_size + Add/Delete + CSV import (Rules #1, #2)" },
  { id: "alarms", title: "10. Roster Alarms, Duties & D1 Schema", sub: "9 PM/10 PM alarms, duties, checklists, maint categories & D1 schema map (Rule #6)" },
  { id: "v33_ops", title: "11. Onboarding, Passwords, Diagnostics & Backup", sub: "Staff Invite Links, Password Reset, Attendance Start Date (NS), Clock Failure Log, v33 Policy & D1 Backup" },
  { id: "maint_inventory", title: "12. Maintenance Inventory (Admin Mode)", sub: "Strictly Maintenance Manager ONLY in Admin mode — edit spare parts & tools stock or add items" },
];

export function AdminSettingsWizard({ state, setState, sa, setSa, staff, onToast, canImpersonate, onViewAsUser, canEditMaintInventory, currentUserId, onToggleUserActive, onDeleteUser }: Props) {
  const allowed = canOpenAdminSettings(staff.role, sa);
  const isMaintManager = canEditMaintInventory ?? staff.role === "engineering";
  const [openSec, setOpenSec] = useState<SectionKey | null>(isMaintManager ? "maint_inventory" : null);
  const [newMaintName, setNewMaintName] = useState("");
  const [newMaintInvCat, setNewMaintInvCat] = useState("Electrical");
  const [newMaintUnit, setNewMaintUnit] = useState("pcs");
  const [newMaintQty, setNewMaintQty] = useState(5);
  const [newMaintReorder, setNewMaintReorder] = useState(2);
  const [wizStep, setWizStep] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [pendingDeleteUid, setPendingDeleteUid] = useState<string | null>(null);
  const [userActionBusyUid, setUserActionBusyUid] = useState<string | null>(null);

  const [draft, setDraft] = useState<AdminConfig>(() => JSON.parse(JSON.stringify(sa.adminCfg)));
  const [itemType, setItemType] = useState<"VD" | "FMK" | "MK" | "REFILL">("MK");
  const [draftCutoff, setDraftCutoff] = useState(sa.monthLock.cutoffDay);
  const [draftMonthLocked, setDraftMonthLocked] = useState(sa.monthLock.locked);

  // Manual entry states across wizards
  const [newLangName, setNewLangName] = useState("");
  const [newLangCode, setNewLangCode] = useState("");
  const [newStaffCode, setNewStaffCode] = useState("");
  const [newStaffName, setNewStaffName] = useState("");
  const [newStaffNickname, setNewStaffNickname] = useState("");
  const [newStaffMobile, setNewStaffMobile] = useState("");
  const [newStaffEmail, setNewStaffEmail] = useState("");
  const [newStaffDept, setNewStaffDept] = useState<"Housekeeping" | "Front Office" | "Maintenance" | "Admin & Finance">("Housekeeping");
  const [newStaffRoles, setNewStaffRoles] = useState<AssignableRole[]>(["hk_staff"]);
  const [newStaffStart, setNewStaffStart] = useState("");
  const [newStaffGender, setNewStaffGender] = useState("");
  const [newStaffAl, setNewStaffAl] = useState("14");
  const [newStaffMl, setNewStaffMl] = useState("98");
  const [newStaffPl, setNewStaffPl] = useState("7");
  const [addUserOpen, setAddUserOpen] = useState(false);
  const [addUserError, setAddUserError] = useState("");
  const addUserBusyRef = useRef(false);
  const [editingStaffUid, setEditingStaffUid] = useState<string | null>(null);
  const [editMobileDraft, setEditMobileDraft] = useState("");
  const [editEmailDraft, setEditEmailDraft] = useState("");
  const [savingContactUid, setSavingContactUid] = useState<string | null>(null);
  const [inviteBusyUid, setInviteBusyUid] = useState<string | null>(null);
  const [invitePanel, setInvitePanel] = useState<{
    uid: string;
    kind: "invite" | "reset";
    url: string;
    token: string;
    waUrl: string;
    missingMobile: boolean;
    deliveredToOwner: boolean;
  } | null>(null);
  const [editingRolesUid, setEditingRolesUid] = useState<string | null>(null);
  const [editingRolesDraft, setEditingRolesDraft] = useState<AssignableRole[]>([]);
  const [nicknameDrafts, setNicknameDrafts] = useState<Record<string, string>>({});
  const [savingNicknameUid, setSavingNicknameUid] = useState<string | null>(null);
  const canEditNickname = ["admin", "superuser", "hr", "hm"].includes(staff.role);
  const saveNickname = async (p: StaffAppState["people"][number]) => {
    const next = (nicknameDrafts[p.id] ?? (p.nickname || "")).replace(/\s+/g, " ").trim().slice(0, 40);
    if (isLiveServerMode()) {
      setSavingNicknameUid(p.id);
      try {
        await apiUpdateUser(p.uid || p.id, { nickname: next });
      } catch (err) {
        onToast("Failed to save nickname: " + (err instanceof Error ? err.message : "Error"));
        setSavingNicknameUid(null);
        return;
      }
      setSavingNicknameUid(null);
    }
    setSa((prev) => ({
      ...prev,
      people: prev.people.map((x) => (x.id === p.id ? { ...x, nickname: next } : x)),
      auditLogs: [
        { id: "au-nick-" + Date.now(), module: "Admin", action: "Nickname Updated", detail: p.name + " → " + (next || "(cleared)"), by: displayName(staff), dept: staff.dept, at: nowShortTime() },
        ...prev.auditLogs,
      ],
    }));
    setNicknameDrafts((d) => { const n = { ...d }; delete n[p.id]; return n; });
    onToast(next ? "Nickname saved: " + next : "Nickname cleared for " + p.name);
  };
  const [editNickDraft, setEditNickDraft] = useState("");
  const [editLegalDraft, setEditLegalDraft] = useState("");
  const [savingRolesUid, setSavingRolesUid] = useState<string | null>(null);
  const availableRoleOptions = ASSIGNABLE_ROLE_META.filter((m) => m.id !== "superuser" || staff.role === "superuser");

  const saveStaffContact = async (p: StaffAppState["people"][number]) => {
    const mobile = editMobileDraft.trim();
    const email = editEmailDraft.trim();
    if (!mobile) {
      console.error("admin.save_contact_skipped", "mobile number is required");
      onToast(tx("Mobile Number") + " is required");
      return;
    }
    if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      console.error("admin.save_contact_skipped", "invalid email");
      onToast(tx("Enter a valid email address."));
      return;
    }
    setSavingContactUid(p.id);
    try {
      if (isLiveServerMode()) {
        const updated = await apiUpdateUser(p.uid || p.id, { mobile, email: email || null });
        if (!updated || !updated.user) throw new Error("User update did not return a profile.");
      }
      setSa((prev) => ({
        ...prev,
        people: prev.people.map((x) => (x.id === p.id ? { ...x, phone: mobile, email } : x)),
      }));
      onToast(tx("Contact details saved"));
    } catch (err) {
      console.error("admin.save_contact_failed", err instanceof Error ? err.message : String(err));
      onToast("Could not save contact: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setSavingContactUid(null);
    }
  };

  const copyStaffLink = async (url: string) => {
    try {
      if (!navigator.clipboard || !navigator.clipboard.writeText) {
        console.error("admin.copy_link_skipped", "clipboard API unavailable");
        onToast(url);
        return;
      }
      await navigator.clipboard.writeText(url);
      onToast(tx("Link copied"));
    } catch (err) {
      console.error("admin.copy_link_failed", err instanceof Error ? err.message : String(err));
      onToast("Could not copy the link");
    }
  };

  const openWhatsAppInvite = (waUrl: string) => {
    if (!waUrl) {
      console.error("admin.whatsapp_open_skipped", "missing WhatsApp URL");
      onToast(tx("Add a mobile number before sending a WhatsApp invite."));
      return;
    }
    const opened = window.open(waUrl, "_blank", "noopener,noreferrer");
    if (!opened) {
      console.error("admin.whatsapp_popup_blocked", waUrl);
      onToast(tx("Popup blocked. Tap Open WhatsApp to send the invite."));
    }
  };

  const issueStaffAccessLink = async (p: StaffAppState["people"][number], preferred: "invite" | "reset") => {
    if (inviteBusyUid) {
      console.error("admin.invite_skipped", "invite already in progress");
      return;
    }
    setInviteBusyUid(p.id);
    try {
      let kind: "invite" | "reset" = preferred;
      let token = "";
      let deliveredToOwner = false;
      if (isLiveServerMode()) {
        if (preferred === "invite") {
          try {
            const invited = await apiCreateInvite({ uid: p.uid || p.id });
            token = String(invited.token || "");
            if (!token) {
              const resent = await apiResendInvite({ uid: p.uid || p.id });
              token = String(resent.token || "");
            }
            kind = "invite";
          } catch (err) {
            const code = err instanceof ApiClientError ? err.code : "";
            if (code !== "ALREADY_ACTIVE") throw err;
            console.error("admin.invite_fallback_reset", p.uid || p.id);
            kind = "reset";
          }
        }
        if (kind === "reset" || preferred === "reset") {
          const reset = await apiCreatePasswordReset({ uid: p.uid || p.id });
          token = String(reset.token || "");
          deliveredToOwner = Boolean(reset.deliveredToOwner) || !token;
          kind = "reset";
        }
      } else {
        token = "demo-" + preferred + "-" + Date.now();
        kind = preferred;
      }
      if (!token && !deliveredToOwner) {
        throw new Error("The server did not return a one-time token.");
      }
      const url = token ? staffSetupUrl(pageOrigin(), kind, token) : "";
      const greeting = (p.nickname || "").trim() || p.name;
      const message = buildStaffInviteMessage(greeting, url, tx("Tap the link to set your password and install MyOA on your phone."));
      const phone = (p.phone || "").trim();
      const waUrl = phone && url ? buildWhatsAppInviteUrl(phone, message) : "";
      setInvitePanel({
        uid: p.id,
        kind,
        url,
        token,
        waUrl,
        missingMobile: !normalizeWhatsAppPhone(phone),
        deliveredToOwner,
      });
      if (waUrl) openWhatsAppInvite(waUrl);
      onToast(kind === "reset" ? tx("Password reset link is ready") : tx("WhatsApp invite is ready"));
    } catch (err) {
      console.error("admin.invite_failed", err instanceof Error ? err.message : String(err));
      onToast((preferred === "reset" ? tx("Could not create the password reset") : tx("Could not create the invite link")) + ": " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setInviteBusyUid(null);
    }
  };
  const [newShiftCode, setNewShiftCode] = useState("");
  const [newShiftName, setNewShiftName] = useState("");
  const [newShiftStart, setNewShiftStart] = useState("10:00");
  const [newShiftEnd, setNewShiftEnd] = useState("19:00");
  const [newRoomTypeName, setNewRoomTypeName] = useState("");
  const [newRoomNum, setNewRoomNum] = useState("");
  const [newRoomFloor, setNewRoomFloor] = useState(8);
  const [newRoomTypeSel, setNewRoomTypeSel] = useState("Standard");
  const [newFocItemId, setNewFocItemId] = useState(sa.adminCfg.hkItems[0]?.id || "it-pil");
  const [newFocQty, setNewFocQty] = useState(1);
  const [newItemCode, setNewItemCode] = useState("");
  const [newItemName, setNewItemName] = useState("");
  const [newItemCat, setNewItemCat] = useState<"Linen" | "Amenities" | "Fixtures">("Amenities");
  const [newItemReorder, setNewItemReorder] = useState(50);
  const [newDutyTitle, setNewDutyTitle] = useState("");
  const [newChecklistTxt, setNewChecklistTxt] = useState("");
  const [newMaintCat, setNewMaintCat] = useState("");
  const [showSchemaMap, setShowSchemaMap] = useState(false);

  const patchDraft = (updater: (d: AdminConfig) => AdminConfig) => {
    setDraft((prev) => updater(prev));
    setDirty(true);
  };

  const closeAddUserModal = () => {
    setAddUserOpen(false);
    setAddUserError("");
  };

  useEffect(() => {
    if (!addUserOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeAddUserModal();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [addUserOpen]);

  useEffect(() => {
    if (!editingStaffUid) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setEditingStaffUid(null);
        setInvitePanel(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editingStaffUid]);

  if (!allowed) {
    return (
      <div className="box red">
        <h3 className="h3" style={{ color: "#991b1b" }}>{tx("Admin Settings Restricted")}</h3>
        <div className="small">{tx("Admin Settings & Guided Setup Wizards are accessible only to Admin and Hotel Manager.")}</div>
      </div>
);
  }

  const simulatedSa: StaffAppState = {
    ...sa,
    monthLock: { ...sa.monthLock, locked: draftMonthLocked, cutoffDay: draftCutoff },
  };
  const conflicts = checkAdminConflicts(draft, simulatedSa, sa.monthLock.cutoffDay);

  const openWizard = (sec: SectionKey) => {
    setDraft(JSON.parse(JSON.stringify(sa.adminCfg)));
    setDraftCutoff(sa.monthLock.cutoffDay);
    setDraftMonthLocked(sa.monthLock.locked);
    setDirty(false);
    setConfirmDiscard(false);
    setWizStep(0);
    setOpenSec(sec);
  };

  const requestCloseWizard = () => {
    if (dirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    setOpenSec(null);
    setDirty(false);
    setConfirmDiscard(false);
  };

  const saveWizard = () => {
    if (conflicts.length > 0) {
      onToast("Save blocked: resolve " + conflicts.length + " cross-setting conflict(s) first");
      return;
    }
    const t = nowShortTime();
    const syncedDraft: AdminConfig = {
      ...draft,
      hkHardBlockEnabled: true, // always locked ON
      geoRadiusMetres: draft.geoRadiusM,
      geoAccuracyMaxMetres: draft.geoAccuracyMaxM,
      hkItems: draft.hkItems.map((it) => ({ ...it, low_at: it.reorderQty })),
    };
    setSa((prev) => ({
      ...prev,
      adminCfg: syncedDraft,
      monthLock: { ...prev.monthLock, locked: draftMonthLocked, cutoffDay: draftCutoff },
      auditLogs: [
        {
          id: "au-adm-" + Date.now(),
          module: "Admin",
          action: "Admin Wizard Saved (" + (SECTIONS.find((s) => s.id === openSec)?.title || "Config") + ")",
          detail: "Saved with 0 cross-setting conflicts by " + staff.shortLabel,
          by: displayName(staff),
          dept: staff.dept,
          at: t,
        },
        ...prev.auditLogs,
      ],
    }));
    setState((prev) => ({
      ...prev,
      settings: {
        ...prev.settings,
        stayoverSchedule: syncedDraft.stayoverSchedule,
        defaultStayoverCleaningType: syncedDraft.defaultStayoverCleaningType,
        cleaningTypeItems: syncedDraft.cleaningTypeItems,
      },
    }));
    setDirty(false);
    setConfirmDiscard(false);
    setOpenSec(null);
    onToast("Admin Settings saved (0 conflicts) & synced live across all screens");
  };

  const activeItems = draft.hkItems.filter((i) => i.active);

  const renderWizardBody = () => {
    if (!openSec) return null;

    if (openSec === "maint_inventory") {
      const adjustStock = async (itemId: string, delta: number) => {
        if (!isMaintManager) {
          onToast("Blocked: Only the Maintenance Manager can edit inventory in Admin mode.");
          return;
        }
        const target = state.maintInventory.find((x) => x.id === itemId);
        if (!target) return;
        const nextQty = Math.max(0, target.stock + delta);
        if (isLiveServerMode()) {
          try {
            await apiUpdateMaintenanceInventory(itemId, { quantity: nextQty }, true);
          } catch (err) {
            onToast("Server error: " + (err instanceof Error ? err.message : "Failed to update inventory"));
            return;
          }
        }
        const t = nowShortTime();
        setState((p) => ({
          ...p,
          maintInventory: p.maintInventory.map((x) => (x.id === itemId ? { ...x, stock: nextQty } : x)),
        }));
        setSa((p) => ({
          ...p,
          auditLogs: [
            { id: "au-minv-" + Date.now(), module: "Admin", action: "Maintenance Inventory Edited (Admin Mode)", detail: target.name + ": " + target.stock + " -> " + nextQty + " " + target.unit, by: displayName(staff), dept: staff.dept, at: t },
            ...p.auditLogs,
          ],
        }));
        onToast("Updated " + target.name + " stock to " + nextQty + " " + target.unit + " (Admin mode)");
      };

      const addMaintItem = async () => {
        if (!isMaintManager || !newMaintName.trim()) return;
        let createdId = "mi-" + Date.now();
        if (isLiveServerMode()) {
          try {
            const res = await apiCreateMaintenanceInventory(
              { sku: "SKU-" + Date.now().toString().slice(-6), name: newMaintName.trim(), category: newMaintInvCat, unit: newMaintUnit, quantity: newMaintQty, minStock: newMaintReorder },
              true
            );
            createdId = res.item.id;
          } catch (err) {
            onToast("Server error: " + (err instanceof Error ? err.message : "Failed to add item"));
            return;
          }
        }
        const t = nowShortTime();
        setState((p) => ({
          ...p,
          maintInventory: [...p.maintInventory, { id: createdId, name: newMaintName.trim(), category: newMaintInvCat, stock: newMaintQty, unit: newMaintUnit, reorderAt: newMaintReorder }],
        }));
        setSa((p) => ({
          ...p,
          auditLogs: [
            { id: "au-minv-add-" + Date.now(), module: "Admin", action: "Maintenance Inventory Item Added (Admin Mode)", detail: newMaintName.trim() + " (" + newMaintQty + " " + newMaintUnit + ")", by: displayName(staff), dept: staff.dept, at: t },
            ...p.auditLogs,
          ],
        }));
        onToast("Added " + newMaintName.trim() + " to Maintenance Inventory (Admin mode)");
        setNewMaintName("");
      };

      return (
        <div data-testid="admin-maint-inventory">
          <div className={"box " + (isMaintManager ? "green" : "amber")} style={{ marginBottom: 10 }}>
            <strong>{isMaintManager ? tx("Maintenance Manager Admin Mode Active") : tx("Read-Only — Maintenance Manager Only")}</strong>
            <div className="small">
              {isMaintManager
                ? tx("You are authorized to edit spare parts & tools stock quantities and add items in Admin mode. Every change is audit-logged.")
                : tx("Restricted: Only the Maintenance Manager can edit spare parts & tools inventory in Admin mode.")}
            </div>
          </div>
          {state.maintInventory.map((it) => {
            const low = it.stock <= it.reorderAt;
            return (
              <div key={it.id} className="box soft row" style={{ marginBottom: 6 }}>
                <div>
                  <strong>{it.name}</strong> <span className="pill p-grey">{it.category}</span>
                  {low && <span className="pill p-red" style={{ marginLeft: 4 }}>{tx("Low Stock")}</span>}
                  <div className="small">{tx("Reorder at")} {it.reorderAt} {it.unit}</div>
                </div>
                {isMaintManager ? (
                  <div className="stepper">
                    <button type="button" className="step-btn" data-testid={"admin-maint-dec-" + it.id} onClick={() => void adjustStock(it.id, -1)}>−</button>
                    <span className="step-val" data-testid={"admin-maint-val-" + it.id}>{it.stock}</span>
                    <button type="button" className="step-btn" data-testid={"admin-maint-inc-" + it.id} onClick={() => void adjustStock(it.id, 1)}>+</button>
                  </div>
                ) : (
                  <span className="pill p-grey">{it.stock} {it.unit}</span>
                )}
              </div>
            );
          })}
          {isMaintManager && (
            <div className="box soft" style={{ marginTop: 10 }}>
              <strong className="small">{tx("Add Spare Part / Tool (Admin Mode)")}</strong>
              <div className="row-start" style={{ gap: 6, marginTop: 6, flexWrap: "wrap" }}>
                <input className="inp" style={{ minWidth: 160 }} placeholder={tx("Item name...")} value={newMaintName} onChange={(e) => setNewMaintName(e.target.value)} />
                <input className="inp" style={{ maxWidth: 110 }} placeholder={tx("Category")} value={newMaintInvCat} onChange={(e) => setNewMaintInvCat(e.target.value)} />
                <input className="inp" style={{ maxWidth: 70 }} type="number" min={0} value={newMaintQty} onChange={(e) => setNewMaintQty(Number(e.target.value))} />
                <input className="inp" style={{ maxWidth: 70 }} placeholder={tx("Unit")} value={newMaintUnit} onChange={(e) => setNewMaintUnit(e.target.value)} />
                <button type="button" className="btn blue sm" disabled={!newMaintName.trim()} onClick={() => void addMaintItem()}>{tx("+ Add Item")}</button>
              </div>
            </div>
          )}
        </div>
      );
    }
    if (openSec === "v33_ops") return <V33AdminOpsPanel sa={sa} setSa={setSa} staff={staff} onToast={onToast} />;
    if (openSec === "general") {
      return wizStep === 0 ? (
        <div>
          <div className="small" style={{ marginBottom: 8 }}>{tx("Exact 8 Attendance v33 languages + Admin-added languages. English (EN) fallback is protected by Rule #10.")}</div>
          {sa.languages.map((l) => (
            <div key={l.id} className="row" style={{ padding: "5px 0", borderBottom: "1px solid #edf3fb" }}>
              <div><strong>{l.label}</strong> <span className="pill p-grey">{l.short}</span></div>
              <button
                className={"btn sm " + (l.active ? "green" : "grey")}
                disabled={l.id === "en"}
                onClick={ () =>
                  setSa((p) => ({
                    ...p,
                    languages: p.languages.map((x) => (x.id === l.id ? { ...x, active: !x.active } : x)),
                  }))
                }
              >
                {l.id === "en" ? tx("🔒 Fallback ON") : l.active ? tx("Active") : tx("Disabled")}
              </button>
            </div>
))}
          <div className="row-start" style={{ marginTop: 8, gap: 6, flexWrap: "wrap" }}>
            <input className="inp" style={{ maxWidth: 160 }} placeholder={tx("New language...")} value={newLangName} onChange={(e) => setNewLangName(e.target.value)} />
            <input className="inp" style={{ maxWidth: 80 }} placeholder={tx("Code")} value={newLangCode} onChange={(e) => setNewLangCode(e.target.value)} />
            <button
              className="btn blue sm"
              disabled={!newLangName.trim() || !newLangCode.trim()}
              onClick={ () => {
                setSa((p) => ({
                  ...p,
                  languages: [...p.languages, { id: newLangCode.trim().toLowerCase(), label: newLangName.trim(), short: newLangCode.trim().toUpperCase(), active: true, addedBy: staff.shortLabel, translations: { home: "Home" } }],
                }));
                setNewLangName("");
                setNewLangCode("");
                onToast("Added new language with English fallback");
              }}
            >
              {tx("+ Add Language")}
            </button>
          </div>
        </div>
) : (
        <div>
          <strong className="small">{tx("Translation Pack Upload (JSON/CSV)")}</strong>
          <div className="small" style={{ margin: "4px 0 8px" }}>{tx("Upload a JSON or CSV translation override file for any active language (falls back to English for missing keys).")}</div>
          <input
            type="file"
            accept=".json,.csv"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              try {
                const raw = await f.text();
                let addedTotal = 0;
                if (f.name.toLowerCase().endsWith(".json")) {
                  const parsed = JSON.parse(raw) as Record<string, unknown>;
                  if (parsed && typeof parsed === "object") {
                    for (const [k, v] of Object.entries(parsed)) {
                      if (v && typeof v === "object" && !Array.isArray(v)) {
                        addedTotal += registerTranslationPack(k, v as Record<string, string>).added;
                      }
                    }
                    if (addedTotal === 0) {
                      addedTotal += registerTranslationPack(sa.lang || "ms", parsed as Record<string, string>).added;
                    }
                  }
                } else {
                  const entries: Record<string, string> = {};
                  for (const line of raw.split(/\r?\n/)) {
                    const [k, v] = line.split(",");
                    if (k && v && k.trim() !== "key") entries[k.trim()] = v.trim();
                  }
                  addedTotal += registerTranslationPack(sa.lang || "ms", entries).added;
                }
                if (addedTotal === 0) {
                  onToast("No valid translation entries found in " + f.name);
                  return;
                }
                onToast("Loaded " + addedTotal + " translation(s) from " + f.name + " into active runtime dictionary");
              } catch (err) {
                onToast("Invalid translation pack " + f.name + ": " + (err instanceof Error ? err.message : "parse error"));
              }
            }}
          />
        </div>
);
    }

    if (openSec === "roles") {
      return wizStep === 0 ? (
        <div>
          <div className="box soft row" style={{ marginBottom: 8 }}>
            <div>
              <strong className="small">{tx("Admin + Hotel Manager Dual-Role")}</strong>
              <div className="small">{tx("Grants Admin HM final approvals for Leave & OT.")}</div>
            </div>
            <button
              className={"btn sm " + (sa.adminDualHm ? "green" : "grey")}
              onClick={ () => {
                setSa((p) => ({
                  ...p,
                  adminDualHm: !p.adminDualHm,
                  auditLogs: [{ id: "au-dual-" + Date.now(), module: "Admin", action: "Admin+HM Dual-Role Toggled", detail: "adminDualHm → " + (!p.adminDualHm ? "ON" : "OFF"), by: displayName(staff), dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
                }));
                onToast("Admin+HM dual-role set to " + (!sa.adminDualHm ? "ON" : "OFF"));
              }}
            >
              {sa.adminDualHm ? tx("ON") : tx("OFF")}
            </button>
          </div>
          <div className="row" style={{ marginBottom: 8 }}>
            <span className="small"><strong>{tx("Allow HK Supervisor to create OT (Rule #5 guard)")}</strong></span>
            <button className={"btn sm " + (draft.supervisorCanCreateOt ? "red" : "grey")} onClick={ () => patchDraft((d) => ({ ...d, supervisorCanCreateOt: !d.supervisorCanCreateOt }))}>
              {draft.supervisorCanCreateOt ? tx("ON (Conflict!)") : tx("OFF (Locked)")}
            </button>
          </div>
          <div className="row" style={{ marginBottom: 8 }}>
            <strong className="small">{tx("Staff / Users Directory (v33")} <code>{tx("users")}</code> {tx("· Assignable Multi-Roles & Per-Staff Flags)")}</strong>
            <button
              type="button"
              className="pill p-blue"
              style={{ border: 0, cursor: "pointer" }}
              data-testid="add-new-user-pill"
              onClick={() => { setAddUserError(""); setAddUserOpen(true); }}
            >
              {tx("Add New User")}
            </button>
          </div>
          {addUserOpen && (
            <div
              className="modal-backdrop"
              role="dialog"
              aria-modal="true"
              aria-label={tx("Add New User")}
              data-testid="add-new-user-modal"
              style={{ zIndex: 1100 }}
              onClick={(e) => { if (e.target === e.currentTarget) closeAddUserModal(); }}
            >
              <div className="modal-card" data-testid="add-new-user-form" onClick={(e) => e.stopPropagation()}>
                <div className="row" style={{ marginBottom: 8 }}>
                  <strong className="small">{tx("Add New User")}</strong>
                  <button type="button" className="btn grey sm" aria-label={tx("Close")} data-testid="add-new-user-close" onClick={closeAddUserModal}>✕</button>
                </div>
          <div className="grid-2" style={{ gap: 6, marginTop: 6, marginBottom: 6 }}>
            <input className="inp" placeholder={isLiveServerMode() ? tx("Staff Code (0001)") : tx("Staff Code (e.g. MC-0025)")} value={newStaffCode} onChange={(e) => setNewStaffCode(e.target.value)} />
            <input className="inp" placeholder={tx("Full Name")} value={newStaffName} onChange={(e) => setNewStaffName(e.target.value)} />
            <input className="inp" placeholder={tx("Nickname (shown in the app)")} aria-label={tx("Nickname")} data-testid="new-staff-nickname" value={newStaffNickname} onChange={(e) => setNewStaffNickname(e.target.value)} />
            <input className="inp" placeholder={tx("Mobile Number")} aria-label={tx("Mobile Number")} data-testid="new-staff-mobile" value={newStaffMobile} onChange={(e) => setNewStaffMobile(e.target.value)} />
            <input className="inp" placeholder={tx("Email")} aria-label={tx("Email")} data-testid="new-staff-email" value={newStaffEmail} onChange={(e) => setNewStaffEmail(e.target.value)} />
            <input className="inp" type="date" aria-label={tx("Start Date")} data-testid="new-staff-start-date" value={newStaffStart} onChange={(e) => { setNewStaffStart(e.target.value); if (e.target.value) setNewStaffAl(String(computeAnnualLeaveEntitlement(e.target.value, 2027))); }} />
            <select className="sel" aria-label={tx("Gender")} data-testid="new-staff-gender" value={newStaffGender} onChange={(e) => { const g = e.target.value; setNewStaffGender(g); if (g === "female") { setNewStaffMl("98"); setNewStaffPl("0"); } if (g === "male") { setNewStaffMl("0"); setNewStaffPl("7"); } }}>
              <option value="">{tx("Gender: Unset")}</option>
              <option value="female">{tx("Female")}</option>
              <option value="male">{tx("Male")}</option>
            </select>
            <input className="inp" type="number" aria-label={tx("AL Entitled")} data-testid="new-staff-al" value={newStaffAl} onChange={(e) => setNewStaffAl(e.target.value)} />
            {canViewStatutoryLeaveEntitlements(staff.role, sa) && (
              <>
                <input className="inp" type="number" aria-label={tx("MC Entitled")} data-testid="new-staff-mc" defaultValue={14} />
                <input className="inp" type="number" aria-label={tx("HL Entitled")} data-testid="new-staff-hl" defaultValue={60} />
                <input className="inp" type="number" aria-label={tx("ML Entitled")} data-testid="new-staff-ml" value={newStaffMl} onChange={(e) => setNewStaffMl(e.target.value)} />
                <input className="inp" type="number" aria-label={tx("PL Entitled")} data-testid="new-staff-pl" value={newStaffPl} onChange={(e) => setNewStaffPl(e.target.value)} />
                <input className="inp" type="number" aria-label={tx("CL Entitled")} data-testid="new-staff-cl" defaultValue={3} />
                <input className="inp" type="number" aria-label={tx("MRL Entitled")} data-testid="new-staff-mrl" defaultValue={3} />
              </>
            )}
            <select className="sel" value={newStaffDept} onChange={(e) => setNewStaffDept(e.target.value as any)}>
              <option>{tx("Housekeeping")}</option><option>{tx("Front Office")}</option><option>{tx("Maintenance")}</option><option>{tx("Accounts")}</option><option>{tx("Admin & Finance")}</option>
            </select>
          </div>
          <div style={{ marginBottom: 8 }}>
            <div className="small" style={{ fontWeight: 700, color: "#334155" }}>{tx("Assign Role(s) (select 1 or more):")}</div>
            <div className="role-chip-group" data-testid="add-user-roles-group">
              {availableRoleOptions.map((meta) => {
                const checked = newStaffRoles.includes(meta.id);
                return (
                  <label key={meta.id} className={"role-chip " + (checked ? "selected" : "")}>
                    <input
                      type="checkbox"
                      data-testid={"add-user-role-" + meta.id}
                      checked={checked}
                      onChange={() => {
                        setNewStaffRoles((prev) => {
                          if (prev.includes(meta.id)) {
                            return prev.length > 1 ? prev.filter((r) => r !== meta.id) : prev;
                          }
                          return [...prev, meta.id];
                        });
                      }}
                    />
                    {meta.label}
                  </label>
                );
              })}
            </div>
          </div>
          {addUserError && <div className="small" data-testid="add-new-user-error" style={{ color: "#b91c1c", marginBottom: 8 }}>{addUserError}</div>}
          <div className="row-start" style={{ gap: 6 }}>
          <button
            className="btn blue sm"
            data-testid="add-new-user-submit"
            disabled={!newStaffCode.trim() || !newStaffName.trim() || !newStaffMobile.trim() || newStaffRoles.length === 0}
            onClick={async () => {
              if (addUserBusyRef.current) {
                console.error("admin.add_user_skipped", "submit already in progress");
                return;
              }
              if (!newStaffCode.trim() || !newStaffName.trim() || !newStaffMobile.trim() || newStaffRoles.length === 0) {
                console.error("admin.add_user_skipped", "missing staff code, name, mobile, or roles");
                setAddUserError("Staff code, full name, mobile number, and at least one role are required");
                return;
              }
              addUserBusyRef.current = true;
              try {
              const nick = newStaffNickname.trim();
              const primaryMeta = getAssignableRoleMeta(newStaffRoles[0]);
              const resolvedDept = primaryMeta.dept !== "None" ? primaryMeta.dept : newStaffDept;
              const mobile = newStaffMobile.trim();
              const email = newStaffEmail.trim();
              let uid = "att-man-" + Date.now();
              if (isLiveServerMode()) {
                const created = await apiCreateUser({
                  staffCode: newStaffCode.trim(),
                  name: newStaffName.trim(),
                  mobile,
                  email: email || null,
                  roles: [...newStaffRoles],
                  department: (resolvedDept === "Admin & Finance" ? "Management" : resolvedDept) as "Housekeeping" | "Front Office" | "Maintenance" | "Management" | "HR" | "Accounts",
                  nickname: nick || null,
                });
                if (!created || !created.user || !created.user.uid) {
                  throw new Error("User create did not return a profile.");
                }
                uid = created.user.uid;
              }
              setSa((p) => ({
                ...p,
                people: [
                  ...p.people,
                  {
                    id: uid, uid, staffCode: newStaffCode.trim(), name: newStaffName.trim(), nickname: nick,
                    phone: mobile, email, role: primaryMeta.roleId, assignedRoles: [...newStaffRoles],
                    dept: resolvedDept, departmentId: deptToId(resolvedDept),
                    shift: "08:00–17:00", defaultShift: "08:00–17:00", defaultShiftCode: "STD", shiftType: "day",
                    active: true, autoBreakMin: 60, status: "Not in yet", mustChangePassword: true,
                    attendanceStartsFrom: newStaffStart || undefined, gender: newStaffGender, alEntitlement: Number(newStaffAl) || 14,
                    alCarryForward: null, alCarryForwardConfirmed: false,
                    maternityEntitlement: Number(newStaffMl), paternityEntitlement: Number(newStaffPl),
                    mcEntitlement: 14, hospEntitlement: 60, compassionateEntitlement: 3, marriageEntitlement: 3,
                  },
                ],
                entitlements: [
                  ...p.entitlements,
                  { staffId: uid, name: nick, dept: resolvedDept, annualTotal: Number(newStaffAl) || 14, annualUsed: 0, mcTotal: 14, mcUsed: 0, hospTotal: 60, hospUsed: 0, compTotal: 3, compUsed: 0, maternityTotal: Number(newStaffMl) || 98, maternityUsed: 0, paternityTotal: Number(newStaffPl) || 7, paternityUsed: 0, marriageTotal: 3, marriageUsed: 0, replTotal: 0, replUsed: 0, unpaidUsed: 0 },
                ],
                auditLogs: [{ id: "au-usr-" + Date.now(), module: "Admin", action: "Staff Added Manually", detail: newStaffCode + " · " + newStaffName + " (" + newStaffRoles.map((r) => getAssignableRoleMeta(r).label).join(" + ") + ")", by: displayName(staff), dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
              }));
              setNewStaffCode("");
              setNewStaffName("");
              setNewStaffNickname("");
              setNewStaffMobile("");
              setNewStaffEmail("");
              setNewStaffRoles(["hk_staff"]);
              onToast("Added staff member with assigned role(s)");
              setAddUserError("");
              setAddUserOpen(false);
              } catch (err) {
                const message = err instanceof Error ? err.message : "Error";
                console.error("admin.add_user_failed", message);
                setAddUserError(message);
              } finally {
                addUserBusyRef.current = false;
              }
            }}
          >
            {tx("+ Add Staff Manually")}
          </button>
            <button type="button" className="btn grey sm" data-testid="add-new-user-cancel" onClick={closeAddUserModal}>{tx("Cancel")}</button>
          </div>
              </div>
            </div>
          )}
          {pendingDeleteUid && (() => {
            const target = sa.people.find((x) => x.id === pendingDeleteUid);
            if (!target) return null;
            return (
              <div
                role="dialog"
                aria-modal="true"
                aria-label={tx("Confirm permanent delete")}
                data-testid="delete-user-confirm"
                style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.45)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16, zIndex: 1000 }}
              >
                <div className="box" style={{ background: "#fff", maxWidth: 360, width: "100%", padding: 16, borderRadius: 12 }}>
                  <strong>{tx("Permanently delete")} {displayName(target)}?</strong>
                  <div className="small" style={{ margin: "8px 0 12px", color: "#475569" }}>
                    {tx("This cannot be undone. Use")} <strong>{tx("Deactivate")}</strong> {tx("instead if you want to keep past records.")}
                  </div>
                  <div className="row-start" style={{ gap: 8, justifyContent: "flex-end" }}>
                    <button type="button" className="btn grey sm" data-testid="cancel-delete-user-btn" onClick={() => setPendingDeleteUid(null)}>
                      {tx("Cancel")}
                    </button>
                    <button
                      type="button"
                      className="btn red sm"
                      data-testid="confirm-delete-user-btn"
                      disabled={userActionBusyUid === target.id}
                      onClick={async () => {
                        setUserActionBusyUid(target.id);
                        try {
                          if (onDeleteUser) await onDeleteUser(target.uid || target.id);
                        } catch (err) {
                          onToast("Failed to delete " + displayName(target) + ": " + (err instanceof Error ? err.message : "Error"));
                          setUserActionBusyUid(null);
                          return;
                        }
                        setUserActionBusyUid(null);
                        setPendingDeleteUid(null);
                        setSa((prev) => ({
                          ...prev,
                          people: prev.people.filter((x) => x.id !== target.id),
                          auditLogs: [
                            { id: "au-del-" + Date.now(), module: "Admin", action: "User Permanently Deleted", detail: target.staffCode + " · " + target.name, by: displayName(staff), dept: staff.dept, at: nowShortTime() },
                            ...prev.auditLogs,
                          ],
                        }));
                        onToast("Permanently deleted " + displayName(target));
                      }}
                    >
                      {tx("Confirm Delete")}
                    </button>
                  </div>
                </div>
              </div>
            );
          })()}
          <div className="tbl-wrap users-dir-wrap" style={{ marginTop: 8 }}>
            <table className="tbl users-dir-table" data-testid="users-table">
              <thead><tr><th>{tx("Code")}</th><th>{tx("Name")}</th><th>{tx("Assigned Roles")}</th><th>{tx("Status")}</th><th>{tx("Actions")}</th></tr></thead>
              <tbody>
                {[...sa.people].sort((a, b) => Number(!a.active) - Number(!b.active)).map((p) => {
                  const pRoles: AssignableRole[] =
                    p.assignedRoles && p.assignedRoles.length > 0
                      ? p.assignedRoles
                      : [roleIdToDefaultAssignableRole(p.role, p.dept)];
                  const isEditing = editingRolesUid === p.id;
                  const isSuperuserRow = p.role === "superuser" || pRoles.includes("superuser");
                  return (
                    <React.Fragment key={p.id}>
                      <tr className="users-dir-row" data-testid={"user-row-" + p.id}>
                        <td className="ud-code" data-label="Code" data-testid={"user-code-" + p.id}>{isSuperuserRow ? tx("Superuser") : p.staffCode}</td>
                        <td className="ud-name" data-label="Name">
                          <strong data-testid={"user-nick-" + p.id}>{(p.nickname || "").trim() || <span style={{ color: "#94a3b8", fontWeight: 600 }}>{tx("No nickname set")}</span>}</strong>
                          <div className="small user-legal-name" data-testid={"user-legal-name-" + p.id} style={{ color: "#334155" }}>{tx("Full name:")} {p.name}</div>
                          <div className="small" data-testid={"user-dept-" + p.id} style={{ color: "#64748b" }}>{p.dept}</div>
                          <div className="small user-contact-line" data-testid={"user-mobile-" + p.id}>{(p.phone || "").trim() || tx("No mobile set")}</div>
                          <div className="small user-contact-line" data-testid={"user-email-" + p.id}>{(p.email || "").trim() || tx("No email set")}</div>
                          <div className="small user-role-subtitle" data-testid={"user-subtitle-" + p.id} style={{ color: "#64748b" }}>{userRoleSubtitle(p)}</div>
                        </td>
                        <td className="ud-roles" data-label="Assigned Roles">
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }} data-testid={"user-roles-" + p.id}>
                            {pRoles.map((r) => (
                              <span key={r} className="role-badge">{getAssignableRoleMeta(r).label}</span>
                            ))}
                          </div>
                        </td>
                        <td className="ud-status" data-label="Status">
                          <div className="row-start" style={{ gap: 4, flexWrap: "wrap" }}>
                          <span
                            className={"pill " + (p.active ? "green" : "grey")}
                            data-testid={"user-status-" + p.id}
                            style={{
                              display: "inline-block", padding: "2px 8px", borderRadius: 999, fontSize: 11, fontWeight: 700, whiteSpace: "nowrap",
                              background: p.active ? "#dcfce7" : "#e2e8f0", color: p.active ? "#166534" : "#475569",
                            }}
                          >
                            {p.active ? tx("Active") : tx("Inactive")}
                          </span>
                          {p.canClaimOt !== false && staffCanClaimOt(p, p.role) && <span className="pill p-amber" data-testid={"user-ot-" + p.id}>{tx("OT")}</span>}
                          <span className="pill p-blue" data-testid={"user-al-" + p.id}>{tx("AL Entitled")} {alSplitOf(sa, p.id).currentYear}</span>
                          </div>
                        </td>
                        <td className="ud-actions" data-label="Actions">
                          {(() => {
                            const selfId = currentUserId ?? staff.id;
                            const isSelf = Boolean(selfId) && (p.id === selfId || p.uid === selfId);
                            const actorIsSuperuser = staff.role === "superuser";
                            const actorCanDelete = staff.role === "superuser" || staff.role === "admin";
                            const targetIsAdmin = p.role === "admin" || pRoles.includes("admin");
                            const activeSuperusers = sa.people.filter((x) => x.active && (x.role === "superuser" || Boolean(x.assignedRoles?.includes("superuser")))).length;
                            const refusal = (verb: "deactivate" | "reactivate" | "delete"): string => {
                              if (isSuperuserRow && !actorIsSuperuser) return "Only a Superuser can " + verb + " a Superuser account.";
                              if (isSuperuserRow && p.active && verb !== "reactivate" && activeSuperusers <= 1) return "The last active Superuser cannot be " + (verb === "delete" ? "deleted." : "deactivated.");
                              if (verb === "delete" && !actorCanDelete) return "Only a Superuser or Admin can permanently delete users.";
                              if (targetIsAdmin && !actorCanDelete) return "Only Admin or Superuser can " + verb + " an Admin account.";
                              if (isSelf) return "You cannot " + verb + " your own account.";
                              return "";
                            };
                            const busy = userActionBusyUid === p.id;
                            return (
                              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                                <button
                                    type="button"
                                    className="btn outline sm"
                                    data-testid={"edit-staff-" + p.id}
                                    onClick={() => {
                                      setEditingStaffUid(p.id);
                                      setEditMobileDraft(p.phone || "");
                                      setEditEmailDraft(p.email || "");
                                      setInvitePanel(null);
                                    }}
                                  >
                                    {tx("Edit")}
                                  </button>
                                <button
                                    type="button"
                                    className="btn outline sm"
                                    data-testid={"invite-reset-" + p.id}
                                    disabled={inviteBusyUid === p.id}
                                    onClick={() => {
                                      setEditingStaffUid(p.id);
                                      setEditMobileDraft(p.phone || "");
                                      setEditEmailDraft(p.email || "");
                                      void issueStaffAccessLink(p, "invite");
                                    }}
                                  >
                                    {tx("Invite / Reset")}
                                  </button>
                                <button
                                    type="button"
                                    className="btn outline sm"
                                    data-testid={"edit-roles-" + p.id}
                                    onClick={() => {
                                      if (isEditing) {
                                        setEditingRolesUid(null);
                                      } else {
                                        setEditingRolesUid(p.id);
                                        setEditingRolesDraft([...pRoles]);
                                        setEditNickDraft(p.nickname || "");
                                        setEditLegalDraft(p.name || "");
                                      }
                                    }}
                                  >
                                    {isEditing ? tx("Close") : tx("Edit Roles")}
                                  </button>
                                <button
                                    type="button"
                                    className={"btn sm " + (p.active ? "grey" : "green")}
                                    disabled={busy}
                                    data-testid={"user-toggle-active-" + p.id}
                                    onClick={async () => {
                                      const nextActive = !p.active;
                                      const blocked = refusal(nextActive ? "reactivate" : "deactivate");
                                      if (blocked) { onToast(blocked); return; }
                                      setUserActionBusyUid(p.id);
                                      try {
                                        if (onToggleUserActive) await onToggleUserActive(p.uid || p.id, nextActive);
                                      } catch (err) {
                                        onToast("Failed to " + (nextActive ? "reactivate" : "deactivate") + " " + displayName(p) + ": " + (err instanceof Error ? err.message : "Error"));
                                        setUserActionBusyUid(null);
                                        return;
                                      }
                                      setUserActionBusyUid(null);
                                      setSa((prev) => ({
                                        ...prev,
                                        people: prev.people.map((x) => (x.id === p.id ? { ...x, active: nextActive } : x)),
                                        auditLogs: [
                                          { id: "au-act-" + Date.now(), module: "Admin", action: nextActive ? "User Reactivated" : "User Deactivated", detail: p.staffCode + " · " + p.name, by: displayName(staff), dept: staff.dept, at: nowShortTime() },
                                          ...prev.auditLogs,
                                        ],
                                      }));
                                      onToast((nextActive ? "Reactivated " : "Deactivated ") + displayName(p));
                                    }}
                                  >
                                    {p.active ? tx("Deactivate") : tx("Activate")}
                                  </button>
                                <button
                                    type="button"
                                    className="btn red sm"
                                    disabled={busy}
                                    data-testid={"user-delete-" + p.id}
                                    onClick={() => {
                                      const blocked = refusal("delete");
                                      if (blocked) { onToast(blocked); return; }
                                      setPendingDeleteUid(p.id);
                                    }}
                                  >
                                    {tx("Delete")}
                                  </button>
                                {canImpersonate && onViewAsUser && p.active && p.role !== "superuser" && (
                                  <button
                                    type="button"
                                    className="btn outline sm"
                                    data-testid={"user-mgmt-view-as-" + p.id}
                                    onClick={() => onViewAsUser(p.id)}
                                  >
                                    {tx("View as")}
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                        </td>
                      </tr>
                      {isEditing && (
                        <tr className="users-dir-edit" data-testid={"edit-roles-row-" + p.id}>
                          <td colSpan={5} style={{ background: "#f8fafc", padding: "8px 10px" }}>
                            <div className="small" style={{ fontWeight: 700, color: "#0f172a" }}>
                              {tx("Assign Role(s) for")} {displayName(p)}:
                            </div>
                            <div className="grid-2" style={{ gap: 6, margin: "6px 0" }}>
                              <input className="inp" aria-label={tx("Nickname")} data-testid={"edit-nickname-" + p.id} placeholder={tx("Nickname (shown in the app)")} value={editNickDraft} onChange={(e) => setEditNickDraft(e.target.value)} />
                              <input className="inp" aria-label={tx("Full legal name")} data-testid={"edit-legal-name-" + p.id} placeholder={tx("Full legal name")} value={editLegalDraft} onChange={(e) => setEditLegalDraft(e.target.value)} />
                            </div>
                            <div className="role-chip-group">
                              {availableRoleOptions.map((meta) => {
                                const checked = editingRolesDraft.includes(meta.id);
                                return (
                                  <label key={meta.id} className={"role-chip " + (checked ? "selected" : "")}>
                                    <input
                                      type="checkbox"
                                      data-testid={"role-toggle-" + p.id + "-" + meta.id}
                                      checked={checked}
                                      onChange={() => {
                                        setEditingRolesDraft((prev) => {
                                          if (prev.includes(meta.id)) {
                                            return prev.length > 1 ? prev.filter((r) => r !== meta.id) : prev;
                                          }
                                          return [...prev, meta.id];
                                        });
                                      }}
                                    />
                                    {meta.label}
                                  </label>
                                );
                              })}
                            </div>
                            <div className="row-start" style={{ gap: 6, marginTop: 8 }}>
                              <button
                                type="button"
                                className="btn blue sm"
                                disabled={editingRolesDraft.length === 0 || savingRolesUid === p.id}
                                data-testid={"save-roles-" + p.id}
                                onClick={async () => {
                                  const nextRoles = [...editingRolesDraft];
                                  const primaryMeta = getAssignableRoleMeta(nextRoles[0]);
                                  const nextDept = primaryMeta.dept !== "None" ? primaryMeta.dept : p.dept;
                                  if (isLiveServerMode()) {
                                    setSavingRolesUid(p.id);
                                    try {
                                      await apiUpdateUser(p.uid || p.id, { roles: nextRoles, nickname: editNickDraft.trim(), ...(editLegalDraft.trim() ? { name: editLegalDraft.trim() } : {}) });
                                    } catch (err) {
                                      onToast("Failed to save roles: " + (err instanceof Error ? err.message : "Error"));
                                      setSavingRolesUid(null);
                                      return;
                                    }
                                    setSavingRolesUid(null);
                                  }
                                  setSa((prev) => ({
                                    ...prev,
                                    people: prev.people.map((x) =>
                                      x.id === p.id
                                        ? {
                                            ...x,
                                            nickname: editNickDraft.trim(),
                                            name: editLegalDraft.trim() || x.name,
                                            role: assignableRoleToRoleId(nextRoles[0]),
                                            assignedRoles: nextRoles,
                                            dept: nextDept,
                                            departmentId: deptToId(nextDept),
                                          }
                                        : x,
                                    ),
                                    auditLogs: [
                                      {
                                        id: "au-role-" + Date.now(),
                                        module: "Admin",
                                        action: "User Roles Updated",
                                        detail: p.name + " → " + nextRoles.map((r) => getAssignableRoleMeta(r).label).join(" + "),
                                        by: displayName(staff),
                                        dept: staff.dept,
                                        at: nowShortTime(),
                                      },
                                      ...prev.auditLogs,
                                    ],
                                  }));
                                  setEditingRolesUid(null);
                                  onToast("Updated roles for " + displayName(p) + ": " + nextRoles.map((r) => getAssignableRoleMeta(r).label).join(" + "));
                                }}
                              >
                                {savingRolesUid === p.id ? tx("Saving...") : tx("Save Roles")}
                              </button>
                              <button
                                type="button"
                                className="btn grey sm"
                                onClick={() => setEditingRolesUid(null)}
                              >
                                {tx("Cancel")}
                              </button>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          {editingStaffUid && (() => {
            const p = sa.people.find((x) => x.id === editingStaffUid);
            if (!p) {
              console.error("admin.edit_staff_missing", editingStaffUid);
              return null;
            }
            const pRoles: AssignableRole[] =
              p.assignedRoles && p.assignedRoles.length > 0
                ? p.assignedRoles
                : [roleIdToDefaultAssignableRole(p.role, p.dept)];
            const isSuperuserRow = p.role === "superuser" || pRoles.includes("superuser");
            return (
              <div
                className="modal-backdrop"
                role="dialog"
                aria-modal="true"
                aria-label={tx("Edit Staff")}
                data-testid="edit-staff-modal"
                style={{ zIndex: 1100 }}
                onClick={(e) => { if (e.target === e.currentTarget) { setEditingStaffUid(null); setInvitePanel(null); } }}
              >
                <div className="modal-card" data-testid="edit-staff-form" onClick={(e) => e.stopPropagation()}>
                  <div className="row" style={{ marginBottom: 8 }}>
                    <strong className="small">{tx("Edit Staff")} · {displayName(p)}</strong>
                    <button type="button" className="btn grey sm" aria-label={tx("Close")} data-testid="edit-staff-close" onClick={() => { setEditingStaffUid(null); setInvitePanel(null); }}>✕</button>
                  </div>
                  <div className="grid-2" style={{ gap: 6, marginBottom: 8 }}>
                    <input className="inp" placeholder={tx("Mobile Number")} aria-label={tx("Mobile Number")} data-testid="edit-staff-mobile" value={editMobileDraft} onChange={(e) => setEditMobileDraft(e.target.value)} />
                    <input className="inp" placeholder={tx("Email")} aria-label={tx("Email")} data-testid="edit-staff-email" value={editEmailDraft} onChange={(e) => setEditEmailDraft(e.target.value)} />
                  </div>
                  <div className="row-start" style={{ gap: 6, marginBottom: 8, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn blue sm"
                      data-testid="edit-staff-save-contact"
                      disabled={savingContactUid === p.id}
                      onClick={() => { void saveStaffContact(p); }}
                    >
                      {savingContactUid === p.id ? tx("Saving...") : tx("Save Contact")}
                    </button>
                    <button
                      type="button"
                      className="btn outline sm"
                      data-testid="edit-staff-invite-whatsapp"
                      disabled={inviteBusyUid === p.id}
                      onClick={() => { void issueStaffAccessLink(p, "invite"); }}
                    >
                      {tx("Invite via WhatsApp")}
                    </button>
                    <button
                      type="button"
                      className="btn outline sm"
                      data-testid="edit-staff-password-reset"
                      disabled={inviteBusyUid === p.id}
                      onClick={() => { void issueStaffAccessLink(p, "reset"); }}
                    >
                      {tx("Set One-Time Password Reset")}
                    </button>
                  </div>
                  {invitePanel && invitePanel.uid === p.id && (
                    <div className="box soft" data-testid="staff-invite-panel" style={{ marginBottom: 8 }}>
                      {invitePanel.deliveredToOwner ? (
                        <div className="small">{tx("This reset was delivered to the account owner.")}</div>
                      ) : (
                        <>
                          <div className="small" style={{ fontWeight: 700 }}>{invitePanel.kind === "reset" ? tx("One-time reset link") : tx("One-time link")}</div>
                          <div className="small" data-testid="staff-invite-url" style={{ margin: "4px 0", overflowWrap: "anywhere" }}>{invitePanel.url}</div>
                          {invitePanel.kind === "reset" && invitePanel.token && (
                            <div className="small" data-testid="staff-reset-token" style={{ marginBottom: 6 }}>{tx("Reset token")}: {invitePanel.token}</div>
                          )}
                          <div className="row-start" style={{ gap: 6, flexWrap: "wrap" }}>
                            <button type="button" className="btn outline sm" data-testid="staff-invite-copy" onClick={() => { void copyStaffLink(invitePanel.url); }}>{tx("Copy Link")}</button>
                            {invitePanel.missingMobile ? (
                              <div className="small" data-testid="staff-invite-missing-mobile">{tx("Add a mobile number before sending a WhatsApp invite.")}</div>
                            ) : (
                              <button type="button" className="btn green sm" data-testid="staff-invite-open-whatsapp" onClick={() => { openWhatsAppInvite(invitePanel.waUrl); }}>{invitePanel.kind === "reset" ? tx("Send via WhatsApp") : tx("Open WhatsApp")}</button>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                  {canEditNickname && (
                    <div className="row" style={{ gap: 4, marginBottom: 8, flexWrap: "wrap" }}>
                      <input
                        className="inp"
                        style={{ flex: "1 1 110px", minWidth: 0, padding: "3px 6px", fontSize: 12 }}
                        aria-label={"" + tx("Nickname for") + " " + p.name}
                        placeholder={tx("Edit Nickname")}
                        data-testid={"nickname-input-" + p.id}
                        value={nicknameDrafts[p.id] ?? (p.nickname || "")}
                        onChange={(e) => setNicknameDrafts((d) => ({ ...d, [p.id]: e.target.value }))}
                      />
                      <button
                        type="button"
                        className="btn blue sm"
                        style={{ padding: "3px 8px", fontSize: 11 }}
                        data-testid={"nickname-save-" + p.id}
                        disabled={savingNicknameUid === p.id || (nicknameDrafts[p.id] ?? (p.nickname || "")).trim() === (p.nickname || "").trim()}
                        onClick={() => { void saveNickname(p); }}
                      >
                        {savingNicknameUid === p.id ? tx("Saving...") : tx("Save Nickname")}
                      </button>
                    </div>
                  )}
                  {canEditNickname && !isSuperuserRow && (p.role === "other" || !isNonStaffRole(p.role)) && (
                    <>
                      <AlEntitledField person={p} sa={sa} setSa={setSa} staff={staff} onToast={onToast} />
                      <Leave2027Fields person={p} sa={sa} setSa={setSa} staff={staff} onToast={onToast} />
                    </>
                  )}
                  <div className="row-start" style={{ gap: 8, marginTop: 8, flexWrap: "wrap" }}>
                    <span className="small">{tx("Anywhere")}</span>
                    <button
                      className={"btn sm " + (p.anywhere ? "green" : "grey")}
                      data-testid={"user-anywhere-" + p.id}
                      onClick={ () => setSa((prev) => ({ ...prev, people: prev.people.map((x) => (x.id === p.id ? { ...x, anywhere: !x.anywhere } : x)) }))}
                    >
                      {p.anywhere ? tx("Yes") : tx("No")}
                    </button>
                  </div>
                  <label className="small" style={{ display: "inline-flex", alignItems: "center", gap: 6, marginTop: 8 }}>
                    <input
                      type="checkbox"
                      data-testid={"can-claim-ot-" + p.id}
                      checked={p.canClaimOt !== false && staffCanClaimOt(p, p.role)}
                      onChange={async (e) => {
                        const next = e.target.checked;
                        try {
                          if (isLiveServerMode()) await apiUpdateUser(p.uid || p.id, { canClaimOt: next });
                        } catch (err) {
                          onToast("Could not update Can claim OT: " + (err instanceof Error ? err.message : String(err)));
                          return;
                        }
                        setSa((prev) => ({ ...prev, people: prev.people.map((x) => (x.id === p.id ? { ...x, canClaimOt: next } : x)) }));
                      }}
                    />
                    {tx("Can claim OT")}
                  </label>
                  <div style={{ marginTop: 8 }}>
                    <label className="small">{tx("Resign Date")}</label>
                    <input
                      className="inp"
                      data-testid={"resign-date-" + p.id}
                      type="date"
                      value={p.resignDate || ""}
                      onChange={(e) => setSa((prev) => ({ ...prev, people: prev.people.map((x) => (x.id === p.id ? { ...x, resignDate: e.target.value || undefined } : x)) }))}
                    />
                  </div>
                  <div className="row-start" style={{ gap: 6, marginTop: 10 }}>
                    <button type="button" className="btn grey sm" data-testid="edit-staff-cancel" onClick={() => { setEditingStaffUid(null); setInvitePanel(null); }}>{tx("Cancel")}</button>
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
) : (
        <ImportCsvXlsx template="staff_directory" sa={sa} setSa={setSa} staff={staff} onToast={onToast} />
);
    }

    if (openSec === "shifts") {
      return (
        <div>
          <div className="row" style={{ marginBottom: 8 }}>
            <span className="small"><strong>{tx("HK Clock-In Hard-Block (— Enforced Policy, no outage bypass)")}</strong></span>
            <span className="pill p-green" title={tx("Locked ON per / ")}>{tx("🔒 Locked ON")}</span>
          </div>
          <div className="row" style={{ marginBottom: 8 }}>
            <span className="small"><strong>{tx("HK Night Shift Active (23:00–08:00 · Rule #4)")}</strong></span>
            <button className={"btn sm " + (draft.hkNightShiftActive ? "green" : "grey")} onClick={ () => patchDraft((d) => ({ ...d, hkNightShiftActive: !d.hkNightShiftActive }))}>
              {draft.hkNightShiftActive ? tx("Active") : tx("Removed")}
            </button>
          </div>
          <div className="grid-2" style={{ gap: 8 }}>
            <div><label className="small">{tx("geoRadiusMetres (20–500m)")}</label><input className="inp" type="number" value={draft.geoRadiusM} onChange={(e) => patchDraft((d) => ({ ...d, geoRadiusM: Number(e.target.value), geoRadiusMetres: Number(e.target.value) }))} /></div>
            <div><label className="small">{tx("geoAccuracyMaxMetres (10–200m)")}</label><input className="inp" type="number" value={draft.geoAccuracyMaxM} onChange={(e) => patchDraft((d) => ({ ...d, geoAccuracyMaxM: Number(e.target.value), geoAccuracyMaxMetres: Number(e.target.value) }))} /></div>
            <div><label className="small">{tx("hotelLat")}</label><input className="inp" type="number" step="0.0001" value={draft.hotelLat} onChange={(e) => patchDraft((d) => ({ ...d, hotelLat: Number(e.target.value) }))} /></div>
            <div><label className="small">{tx("hotelLng")}</label><input className="inp" type="number" step="0.0001" value={draft.hotelLng} onChange={(e) => patchDraft((d) => ({ ...d, hotelLng: Number(e.target.value) }))} /></div>
            <div><label className="small">{tx("Monthly Attendance Cutoff Day (Rule #7)")}</label><input className="inp" type="number" value={draftCutoff} onChange={(e) => { setDraftCutoff(Number(e.target.value)); setDirty(true); }} /></div>
          </div>
          <div className="small" style={{ marginTop: 6, color: "#475569" }}>{tx("Hotel GPS geofence + fake-GPS check + Admin Anywhere exemption.")}</div>
          <HotelWifiPanel sa={sa} setSa={setSa} onToast={onToast} />
          <ShiftsManagementPanel draft={draft} setDraft={setDraft} setSa={setSa} onToast={onToast} setDirty={setDirty} />
          <div style={{ marginTop: 10 }} data-testid="shifts-csv-import">
            <ImportCsvXlsx template="shifts_holidays" sa={sa} setSa={setSa} staff={staff} onToast={onToast} compact />
          </div>
        </div>
);
    }

    if (openSec === "holidays") {
      if (!SHOW_PUBLIC_HOLIDAYS_UI) {
        console.info("Admin public holidays wizard skipped: SHOW_PUBLIC_HOLIDAYS_UI is false");
        return null;
      }
      return (
        <div data-testid="admin-public-holidays-section">
          <HolidayAdminPanel sa={sa} setSa={setSa} staff={staff} onToast={onToast} />
        </div>
);
    }

    if (openSec === "salary_ot") {
      return <SalaryOtCutoffPanel sa={sa} setSa={setSa} onToast={onToast} />;
    }

    if (openSec === "leave") {
      return wizStep === 0 ? (
        <div>
          {canViewStatutoryLeaveEntitlements(staff.role, sa) && <LaborLawLeavePanel sa={sa} setSa={setSa} staff={staff} onToast={onToast} />}
          <strong className="small">{tx("Active EA 1955 Leave Types (Maternity 98d & Paternity 7d Separated · Rule #9)")}</strong>
          <div className="row-start" style={{ flexWrap: "wrap", gap: 6, margin: "6px 0 10px" }}>
            {EA1955_LEAVE_TYPES.map((lt) => (
              <button
                key={lt}
                className={"btn sm " + (draft.activeLeaveTypes[lt] ? "green" : "grey")}
                onClick={ () => patchDraft((d) => ({ ...d, activeLeaveTypes: { ...d.activeLeaveTypes, [lt]: !d.activeLeaveTypes[lt] } }))}
              >
                {draft.activeLeaveTypes[lt] ? "✓ " : ""}{lt}
              </button>
))}
          </div>
          <strong className="small">{tx("EA 1955 Tenure Defaults")}</strong>
          <div className="grid-3" style={{ gap: 6, marginTop: 6 }}>
            <div><label className="small">{tx("AL <2y")}</label><input className="inp" type="number" value={draft.ea1955Defaults.annualUnder2y} onChange={(e) => patchDraft((d) => ({ ...d, ea1955Defaults: { ...d.ea1955Defaults, annualUnder2y: Number(e.target.value) } }))} /></div>
            <div><label className="small">{tx("AL 2–5y")}</label><input className="inp" type="number" value={draft.ea1955Defaults.annual2to5y} onChange={(e) => patchDraft((d) => ({ ...d, ea1955Defaults: { ...d.ea1955Defaults, annual2to5y: Number(e.target.value) } }))} /></div>
            <div><label className="small">{tx("AL 5y+")}</label><input className="inp" type="number" value={draft.ea1955Defaults.annualOver5y} onChange={(e) => patchDraft((d) => ({ ...d, ea1955Defaults: { ...d.ea1955Defaults, annualOver5y: Number(e.target.value) } }))} /></div>
          </div>
        </div>
) : (
        <ImportCsvXlsx template="leave_entitlements" sa={sa} setSa={setSa} staff={staff} onToast={onToast} />
);
    }

    if (openSec === "room_types") {
      return wizStep === 0 ? (
        <div>
          <strong className="small">{tx("Room Types · Multi-Select Backed by Active")} <code>hk_items</code></strong>
          {draft.roomTypes.map((rt, idx) => (
            <div key={rt.id || rt.name} className="box soft" style={{ marginTop: 6, marginBottom: 6 }}>
              <strong>{rt.name}</strong> <span className="small">({rt.beds})</span>
              <div className="row-start" style={{ flexWrap: "wrap", gap: 4, marginTop: 4 }}>
                {activeItems.map((it) => {
                  const on = rt.itemIds.includes(it.id);
                  return (
                    <button
                      key={it.id}
                      className={"btn sm " + (on ? "blue" : "grey")}
                      style={{ padding: "3px 7px", fontSize: 11.5 }}
                      onClick={ () =>
                        patchDraft((d) => ({
                          ...d,
                          roomTypes: d.roomTypes.map((x, i) =>
                            i === idx ? { ...x, itemIds: on ? x.itemIds.filter((k) => k !== it.id) : [...x.itemIds, it.id] } : x
),
                        }))
                      }
                    >
                      {on ? "✓ " : "+ "}{it.name}
                    </button>
);
                })}
              </div>
            </div>
))}
          <div className="row-start" style={{ marginTop: 8, gap: 6 }}>
            <input className="inp" placeholder={isLiveServerMode() ? tx("New room type") : tx("New room type (e.g. Suite)...")} value={newRoomTypeName} onChange={(e) => setNewRoomTypeName(e.target.value)} />
            <button
              className="btn blue sm"
              disabled={!newRoomTypeName.trim()}
              onClick={ () => {
                patchDraft((d) => ({
                  ...d,
                  roomTypes: [...d.roomTypes, { id: "rt-" + Date.now(), name: newRoomTypeName.trim(), linen: "Custom", amenities: "Custom", fixtures: "Custom", beds: "1 King", itemIds: ["it-bsq", "it-bt"] }],
                }));
                setNewRoomTypeName("");
              }}
            >
              {tx("+ Add Room Type")}
            </button>
          </div>
        </div>
) : (
        <div>
          <strong className="small">{tx("135 Rooms Master List (Floors 1–8 · currently")} {draft.roomsMaster.length} {tx("rooms)")}</strong>
          <div className="row-start" style={{ gap: 6, margin: "6px 0", flexWrap: "wrap" }}>
            <input className="inp" style={{ maxWidth: 95 }} placeholder={tx("Room #")} value={newRoomNum} onChange={(e) => setNewRoomNum(e.target.value)} />
            <input className="inp" style={{ maxWidth: 70 }} type="number" min={1} max={8} value={newRoomFloor} onChange={(e) => setNewRoomFloor(Number(e.target.value))} />
            <select className="sel" style={{ maxWidth: 130 }} value={newRoomTypeSel} onChange={(e) => setNewRoomTypeSel(e.target.value)}>
              {draft.roomTypes.map((rt) => <option key={rt.name}>{rt.name}</option>)}
            </select>
            <button
              className="btn blue sm"
              disabled={!newRoomNum.trim()}
              onClick={ () => {
                patchDraft((d) => ({
                  ...d,
                  roomsMaster: [{ roomNumber: newRoomNum.trim(), floor: newRoomFloor, roomType: newRoomTypeSel, bedLayout: "1 Queen" }, ...d.roomsMaster],
                }));
                setNewRoomNum("");
              }}
            >
              {tx("+ Add Room")}
            </button>
          </div>
          <ImportCsvXlsx template="rooms_master" sa={sa} setSa={setSa} staff={staff} onToast={onToast} compact />
        </div>
);
    }

    if (openSec === "stayover") {
      return wizStep === 0 ? (
        <div>
          <div className="small" style={{ marginBottom: 8 }}>
            <strong>{tx("Standard HK Practice")}</strong> {tx("· Check-Out / check-in turnaround uses")} <strong>{tx("VD Room")}</strong> {tx("(full clean). MyCiti stayovers are cleaned")} <strong>{tx("on guest request")}</strong>{tx(". Front Office sets a requested stayover to MK or FMK. REFILL is logged from the Guest Request tile.")}
          </div>
          <div className="grid-2" style={{ marginBottom: 8 }}>
            <div className="box soft" style={{ marginBottom: 0 }}><strong>{tx("Check-Out (VD Room)")}</strong><div className="small">{tx("Full clean: toilet, all bed linen, sweep and mop, mugs, amenities, bedside tables, desk, wardrobe, dustbin.")}</div></div>
            <div className="box soft" style={{ marginBottom: 0 }}><strong>{tx("FMK (Full Make-Up Room)")}</strong><div className="small">{tx("Full stayover clean: toilet, all bed linen, sweep and mop, desk, mugs, amenities, dustbin.")}</div></div>
            <div className="box soft" style={{ marginBottom: 0 }}><strong>{tx("MK (Make-Up Room)")}</strong><div className="small">{tx("Make and tidy the bed, sweep, desk, mugs, refill toiletries and amenities as required, dustbin, towels only on guest request.")}</div></div>
            <div className="box soft" style={{ marginBottom: 0 }}><strong>{tx("REFILL (Amenities Replenishment)")}</strong><div className="small">{tx("Refill toiletries and amenities as required, empty and clean the dustbin.")}</div></div>
          </div>
          <div className="row-start" style={{ gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
            <span className="small"><strong>{tx("Stayover rooms:")}</strong></span>
            <button className={"btn sm " + ((draft.stayoverSchedule || "on_request") === "on_request" ? "blue" : "grey")} onClick={ () => patchDraft((d) => ({ ...d, stayoverSchedule: "on_request" }))}>{tx("On guest request")}</button>
            <button className={"btn sm " + (draft.stayoverSchedule === "daily" ? "blue" : "grey")} onClick={ () => patchDraft((d) => ({ ...d, stayoverSchedule: "daily" }))}>{tx("Daily")}</button>
          </div>
          <div className="row-start" style={{ gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
            <span className="small"><strong>{tx("Default stayover cleaning type:")}</strong></span>
            <button className={"btn sm " + ((draft.defaultStayoverCleaningType || "MK") === "MK" ? "blue" : "grey")} onClick={ () => patchDraft((d) => ({ ...d, defaultStayoverCleaningType: "MK" }))}>{tx("MK")}</button>
            <button className={"btn sm " + (draft.defaultStayoverCleaningType === "FMK" ? "blue" : "grey")} onClick={ () => patchDraft((d) => ({ ...d, defaultStayoverCleaningType: "FMK" }))}>{tx("FMK")}</button>
          </div>
          <div className="row">
            <span className="small"><strong>{tx("Require Daily Full Linen Swap on Stayover (Rule #3)")}</strong></span>
            <button className={"btn sm " + (draft.stayoverDailyFullLinen ? "amber" : "grey")} onClick={ () => patchDraft((d) => ({ ...d, stayoverDailyFullLinen: !d.stayoverDailyFullLinen }))}>
              {draft.stayoverDailyFullLinen ? tx("ON") : tx("OFF")}
            </button>
          </div>
        </div>
) : (
        <div>
          <strong className="small">{tx("Included items per cleaning type (backed by active hk_items)")}</strong>
          <div className="row-start" style={{ flexWrap: "wrap", gap: 6, marginTop: 8 }}>
            {(["VD", "FMK", "MK", "REFILL"] as const).map((code) => (
              <button key={code} className={"btn sm " + (itemType === code ? "blue" : "grey")} onClick={() => setItemType(code)}>{tx(code)}</button>
            ))}
          </div>
          <div className="row-start" style={{ flexWrap: "wrap", gap: 6, marginTop: 8 }}>
            {activeItems.map((it) => {
              const list = (dItems(draft, itemType));
              const on = list.includes(it.name);
              return (
                <button
                  key={it.id}
                  className={"btn sm " + (on ? "green" : "grey")}
                  onClick={ () =>
                    patchDraft((d) => {
                      const cur = dItems(d, itemType);
                      const next = on ? cur.filter((x) => x !== it.name) : [...cur, it.name];
                      return {
                        ...d,
                        stayoverItems: itemType === "MK" ? next : d.stayoverItems,
                        cleaningTypeItems: { ...d.cleaningTypeItems, [itemType]: next },
                      };
                    })
                  }
                >
                  {on ? "✓ " : "+ "}{it.name}
                </button>
);
            })}
          </div>
        </div>
);
    }

    if (openSec === "foc") {
      return (
        <div>
          <strong className="small">{tx("Per-Stay FOC Guest Allowances (Rule #2)")}</strong>
          {draft.focRules.map((f, idx) => (
            <div key={f.itemId + idx} className="row" style={{ padding: "5px 0", borderBottom: "1px solid #edf3fb" }}>
              <strong>{f.item}</strong>
              <div className="row-start" style={{ gap: 6 }}>
                <input
                  className="inp"
                  style={{ width: 64 }}
                  type="number"
                  min={0}
                  value={f.qty}
                  onChange={(e) => patchDraft((d) => ({ ...d, focRules: d.focRules.map((x, i) => (i === idx ? { ...x, qty: Number(e.target.value) } : x)) }))}
                />
                <button className="btn red sm" onClick={ () => patchDraft((d) => ({ ...d, focRules: d.focRules.filter((_, i) => i !== idx) }))}>{tx("Remove")}</button>
              </div>
            </div>
))}
          <div className="row-start" style={{ marginTop: 8, gap: 6, flexWrap: "wrap" }}>
            <select className="sel" style={{ maxWidth: 180 }} value={newFocItemId} onChange={(e) => setNewFocItemId(e.target.value)}>
              {activeItems.map((it) => <option key={it.id} value={it.id}>{it.name}</option>)}
            </select>
            <input className="inp" style={{ maxWidth: 70 }} type="number" min={1} value={newFocQty} onChange={(e) => setNewFocQty(Number(e.target.value))} />
            <button
              className="btn blue sm"
              onClick={ () => {
                const it = activeItems.find((x) => x.id === newFocItemId);
                if (!it) return;
                patchDraft((d) => ({ ...d, focRules: [...d.focRules, { itemId: it.id, item: it.name, qty: newFocQty }] }));
              }}
            >
              {tx("+ Add FOC Item")}
            </button>
          </div>
        </div>
);
    }

    if (openSec === "inventory") {
      return wizStep === 0 ? (
        <div>
          <strong className="small">{tx("Inventory Master")} <code>hk_items</code> {tx("(Editable reorderQty/low_at, opening_qty, pack_size)")}</strong>
          <div className="tbl-wrap admin-card-wrap" style={{ marginTop: 6 }}>
            <table className="tbl admin-card-table inventory-card-table">
              <thead><tr><th>{tx("Code")}</th><th>{tx("Item")}</th><th>{tx("Reorder (low_at)")}</th><th>{tx("Opening")}</th><th>{tx("Pack")}</th><th>{tx("Active")}</th><th>{tx("Del")}</th></tr></thead>
              <tbody>
                {draft.hkItems.map((it, idx) => (
                  <tr className="admin-card-row" key={it.id}>
                    <td><code>{it.code}</code></td>
                    <td><strong>{it.name}</strong></td>
                    <td><input className="inp" style={{ width: 62, padding: "2px 4px" }} type="number" min={0} value={it.reorderQty} onChange={(e) => patchDraft((d) => ({ ...d, hkItems: d.hkItems.map((x, i) => (i === idx ? { ...x, reorderQty: Number(e.target.value), low_at: Number(e.target.value) } : x)) }))} /></td>
                    <td><input className="inp" style={{ width: 62, padding: "2px 4px" }} type="number" min={0} value={it.opening_qty} onChange={(e) => patchDraft((d) => ({ ...d, hkItems: d.hkItems.map((x, i) => (i === idx ? { ...x, opening_qty: Number(e.target.value) } : x)) }))} /></td>
                    <td><input className="inp" style={{ width: 52, padding: "2px 4px" }} type="number" min={1} value={it.pack_size} onChange={(e) => patchDraft((d) => ({ ...d, hkItems: d.hkItems.map((x, i) => (i === idx ? { ...x, pack_size: Number(e.target.value) } : x)) }))} /></td>
                    <td>
                      <button className={"btn sm " + (it.active ? "green" : "grey")} onClick={ () => patchDraft((d) => ({ ...d, hkItems: d.hkItems.map((x, i) => (i === idx ? { ...x, active: !x.active } : x)) }))}>
                        {it.active ? tx("ON") : tx("OFF")}
                      </button>
                    </td>
                    <td>
                      <button className="btn red sm" onClick={ () => patchDraft((d) => ({ ...d, hkItems: d.hkItems.filter((_, i) => i !== idx) }))}>✕</button>
                    </td>
                  </tr>
))}
              </tbody>
            </table>
          </div>
          <div className="row-start" style={{ marginTop: 8, gap: 6, flexWrap: "wrap" }}>
            <input className="inp" style={{ maxWidth: 95 }} placeholder={tx("Code")} value={newItemCode} onChange={(e) => setNewItemCode(e.target.value)} />
            <input className="inp" style={{ maxWidth: 140 }} placeholder={tx("Item name")} value={newItemName} onChange={(e) => setNewItemName(e.target.value)} />
            <select className="sel" style={{ maxWidth: 110 }} value={newItemCat} onChange={(e) => setNewItemCat(e.target.value as any)}>
              <option>{tx("Linen")}</option><option>{tx("Amenities")}</option><option>{tx("Fixtures")}</option>
            </select>
            <input className="inp" style={{ maxWidth: 70 }} type="number" value={newItemReorder} onChange={(e) => setNewItemReorder(Number(e.target.value))} />
            <button
              className="btn blue sm"
              disabled={!newItemCode.trim() || !newItemName.trim()}
              onClick={ () => {
                patchDraft((d) => ({
                  ...d,
                  hkItems: [...d.hkItems, { id: "it-" + Date.now(), code: newItemCode.trim(), name: newItemName.trim(), category: newItemCat, active: true, tracked: true, reorderQty: newItemReorder, low_at: newItemReorder, opening_qty: newItemReorder * 2, pack_size: 10 }],
                }));
                setNewItemCode("");
                setNewItemName("");
              }}
            >
              {tx("+ Add Item")}
            </button>
          </div>
        </div>
) : (
        <ImportCsvXlsx template="inventory_reorder" sa={sa} setSa={setSa} staff={staff} onToast={onToast} />
);
    }

    // Section 9: Alarms, D31 Night Duties, Checklists, Maintenance Categories
    return wizStep === 0 ? (
      <div>
        <div className="grid-3" style={{ gap: 8 }}>
          <div><label className="small">{tx("9 PM Alarm Hr")}</label><input className="inp" type="number" value={draft.rosterAlarm9pmHour} onChange={(e) => patchDraft((d) => ({ ...d, rosterAlarm9pmHour: Number(e.target.value) }))} /></div>
          <div><label className="small">{tx("10 PM Escalation Hr")}</label><input className="inp" type="number" value={draft.rosterAlarm10pmHour} onChange={(e) => patchDraft((d) => ({ ...d, rosterAlarm10pmHour: Number(e.target.value) }))} /></div>
          <div><label className="small">{tx("Night Shift Start Hr")}</label><input className="inp" type="number" value={draft.nightShiftStartHour} onChange={(e) => patchDraft((d) => ({ ...d, nightShiftStartHour: Number(e.target.value) }))} /></div>
        </div>
        <div style={{ marginTop: 10 }}>
          <strong className="small">{tx("Night Duties (")}{draft.d31Duties.length})</strong>
          {draft.d31Duties.map((du) => (
            <div key={du.id} className="row" style={{ padding: "4px 0", borderBottom: "1px solid #edf3fb" }}>
              <span className="small">{du.title} ({du.area})</span>
              <button className="btn red sm" onClick={ () => patchDraft((d) => ({ ...d, d31Duties: d.d31Duties.filter((x) => x.id !== du.id) }))}>✕</button>
            </div>
))}
          <div className="row-start" style={{ marginTop: 6, gap: 6 }}>
            <input className="inp" placeholder={tx("Add Night Duty...")} value={newDutyTitle} onChange={(e) => setNewDutyTitle(e.target.value)} />
            <button className="btn blue sm" disabled={!newDutyTitle.trim()} onClick={ () => { patchDraft((d) => ({ ...d, d31Duties: [...d.d31Duties, { id: "d31-" + Date.now(), title: newDutyTitle.trim(), area: "Hotel", frequency: "Nightly", active: true }] })); setNewDutyTitle(""); }}>{tx("+ Add")}</button>
          </div>
        </div>
      </div>
) : (
      <div>
        <strong className="small">{tx("Cleaning Checklists (")}{draft.cleaningChecklists.length})</strong>
        <div className="row-start" style={{ gap: 6, margin: "6px 0" }}>
          <input className="inp" placeholder={tx("Add cleaning checklist step...")} value={newChecklistTxt} onChange={(e) => setNewChecklistTxt(e.target.value)} />
          <button className="btn blue sm" disabled={!newChecklistTxt.trim()} onClick={ () => { patchDraft((d) => ({ ...d, cleaningChecklists: [...d.cleaningChecklists, newChecklistTxt.trim()] })); setNewChecklistTxt(""); }}>{tx("+ Add")}</button>
        </div>
        <strong className="small" style={{ display: "block", marginTop: 8 }}>{tx("Maintenance Categories (")}{draft.maintCategories.length})</strong>
        <div className="row-start" style={{ flexWrap: "wrap", gap: 4, margin: "6px 0" }}>
          {draft.maintCategories.map((c) => <span key={c} className="pill p-blue">{c}</span>)}
        </div>
        <div className="row-start" style={{ gap: 6 }}>
          <input className="inp" placeholder={tx("Add maintenance category...")} value={newMaintCat} onChange={(e) => setNewMaintCat(e.target.value)} />
          <button className="btn blue sm" disabled={!newMaintCat.trim()} onClick={ () => { patchDraft((d) => ({ ...d, maintCategories: [...d.maintCategories, newMaintCat.trim()] })); setNewMaintCat(""); }}>{tx("+ Add")}</button>
        </div>
      </div>
);
  };

  return (
    <div>
      <div className="box soft row" style={{ flexWrap: "wrap", gap: 8 }}>
        <div>
          <h3 className="h3" style={{ marginBottom: 2 }}>{tx("Admin Settings · 9 Guided Setup Wizards")}</h3>
          <div className="small">{tx("Every master-data section supports Manual Add/Edit/Delete + Real CSV/Excel Import + 10-Rule Cross-Setting Conflict Validator.")}</div>
        </div>
        <button className="btn outline sm" onClick={ () => setShowSchemaMap((v) => !v)}>
          {showSchemaMap ? tx("Hide D1 Schema Map") : tx("View D1 Schema Map")}
        </button>
      </div>

      {showSchemaMap && (
        <div className="box">
          <h3 className="h3">{tx("D1 Relational Schema & Migration Mapping (Attendance v33 + HK v1.8)")}</h3>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>{tx("Target D1 Table")}</th><th>{tx("Source")}</th><th>{tx("Mapped Columns")}</th></tr></thead>
              <tbody>
                {DB_SCHEMA_MAP.filter((m) => SHOW_PUBLIC_HOLIDAYS_UI || m.table !== "public_holidays").map((m) => (
                  <tr key={m.table}>
                    <td><code>{m.table}</code></td>
                    <td><span className="pill p-blue">{m.source}</span></td>
                    <td className="small">{m.keyColumns}</td>
                  </tr>
))}
              </tbody>
            </table>
          </div>
        </div>
)}

      {!openSec ? (
        <div className="tile-grid-clean">
          {(isMaintManager ? SECTIONS.filter((x) => x.id === "maint_inventory") : SECTIONS.filter((x) => SHOW_PUBLIC_HOLIDAYS_UI || x.id !== "holidays")).map((s) => (
            <div key={s.id} className="box" data-testid={"admin-settings-tile-" + s.id} style={{ marginBottom: 0, display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 8 }}>
              <div>
                <strong>{s.title}</strong>
                <div className="small" style={{ marginTop: 3 }}>{s.sub}</div>
              </div>
              <button className="btn blue sm" onClick={ () => openWizard(s.id)}>{tx("Open Wizard →")}</button>
            </div>
))}
        </div>
) : (
        <div className="box">
          <div className="row" style={{ marginBottom: 8, flexWrap: "wrap", gap: 6 }}>
            <div className="row-start" style={{ gap: 6 }}>
              <strong>{SECTIONS.find((s) => s.id === openSec)?.title}</strong>
              {dirty && <span className="pill p-amber">{tx("Unsaved changes")}</span>}
            </div>
            <button className="btn grey sm" onClick={requestCloseWizard}>{tx("Close Wizard")}</button>
          </div>

          {confirmDiscard && (
            <div className="box red row" style={{ marginBottom: 8 }}>
              <span className="small"><strong>{tx("Discard unsaved changes?")}</strong> {tx("Your edits in this wizard have not been saved yet.")}</span>
              <div className="row-start" style={{ gap: 6 }}>
                <button className="btn red sm" onClick={ () => { setOpenSec(null); setDirty(false); setConfirmDiscard(false); }}>{tx("Discard")}</button>
                <button className="btn grey sm" onClick={ () => setConfirmDiscard(false)}>{tx("Keep Editing")}</button>
              </div>
            </div>
)}

          {openSec !== "shifts" && openSec !== "holidays" && openSec !== "salary_ot" && (
            <div className="seg att-tabs" style={{ marginBottom: 10 }}>
              <button className={wizStep === 0 ? "active" : ""} onClick={ () => setWizStep(0)}>{tx("Step 1 · Manual Setup")}</button>
              <button className={wizStep === 1 ? "active" : ""} onClick={ () => setWizStep(1)}>{tx("Step 2 · Import / Extra")}</button>
            </div>
          )}

          {renderWizardBody()}

          {conflicts.length > 0 && (
            <div className="box red" style={{ marginTop: 10 }}>
              <strong>⚠ {conflicts.length} {tx("Cross-Setting Conflict(s) Blocking Save:")}</strong>
              {conflicts.map((c) => (
                <div key={c.rule + c.message} className="small" style={{ marginTop: 4 }}>
                  {tx("Rule #")}{c.rule} ({c.pair}): {c.message}
                </div>
))}
            </div>
)}

          <div className="row" style={{ marginTop: 12 }}>
            {openSec !== "shifts" && openSec !== "holidays" && openSec !== "salary_ot" && (wizStep === 0 ? (
              <button className="btn outline sm" onClick={ () => setWizStep(1)}>{tx("Next Step →")}</button>
) : (
              <button className="btn outline sm" onClick={ () => setWizStep(0)}>{tx("← Step 1")}</button>
))}
            <button className="btn green sm" disabled={conflicts.length > 0} onClick={saveWizard}>
              {tx("Save & Validate (")}{conflicts.length} {tx("conflicts)")}
            </button>
          </div>
        </div>
)}
    </div>
);
}
