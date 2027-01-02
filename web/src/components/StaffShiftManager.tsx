import React, { useEffect, useMemo, useState } from "react";
import { tx } from "../i18nV33";
import { displayName, type StaffProfile } from "../types";
import {
  type AttPerson,
  type RosterDay,
  type StaffAppState,
  isNonStaffRole,
  klDateOffset,
} from "../staffData";
import {
  ApiClientError,
  apiGetEffectiveRoster,
  apiSaveAndPublishRosterDay,
  apiUpdateStaffDefaultShift,
  isLiveServerMode,
  leaveTypeToServer,
  type EffectiveRosterStaff,
} from "../apiClient";
import { calendarCodeDisplay } from "../uiFlags";
import { ManageShiftsPanel, canOpenManageShifts, lockedShiftDepartment, manageShiftsSeesAllDepartments } from "./ManageShiftsPanel";

interface P {
  sa: StaffAppState;
  setSa: React.Dispatch<React.SetStateAction<StaffAppState>>;
  staff: StaffProfile;
  onToast: (m: string) => void;
}

type ApplyMode = "day" | "permanent";

interface CellTarget {
  person: AttPerson;
  date: string;
  current: string;
}

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DEPTS = ["Housekeeping", "Front Office", "Maintenance", "Management", "HR", "Accounts", "Admin & Finance"] as const;

export function canOpenStaffShiftManager(staff: StaffProfile, sa: StaffAppState): boolean {
  return canOpenManageShifts(staff, sa);
}

function monthDates(yearMonth: string): string[] {
  const [y, m] = yearMonth.split("-").map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => yearMonth + "-" + String(i + 1).padStart(2, "0"));
}

function shiftMonth(yearMonth: string, delta: number): string {
  const [y, mo] = yearMonth.split("-").map(Number);
  const dt = new Date(Date.UTC(y, mo - 1 + delta, 1));
  return dt.getUTCFullYear() + "-" + String(dt.getUTCMonth() + 1).padStart(2, "0");
}

function weekdayLabel(date: string): string {
  const dow = new Date(date + "T00:00:00+08:00").getDay();
  return DOW[dow] || "";
}

function monthLabel(yearMonth: string): string {
  const d = new Date(yearMonth + "-01T00:00:00Z");
  return tx(d.toLocaleString("en-MY", { month: "long", timeZone: "UTC" })) + " " + d.getUTCFullYear();
}

function extractShiftCode(shift: string, fallback: string): string {
  const raw = String(shift || "").trim();
  if (!raw) return fallback;
  const token = raw.split(/\s+/)[0] || "";
  if (/^[A-Z0-9][A-Z0-9_-]*$/i.test(token) && token.toUpperCase() !== "REST" && token.toUpperCase() !== "OFF") return token;
  return fallback;
}

function cellCode(person: AttPerson, day: RosterDay | undefined, shiftDefs: StaffAppState["adminCfg"]["shiftDefs"]): string {
  if (!day) return person.defaultShiftCode || "";
  if (day.calendarCode) return calendarCodeDisplay(day.calendarCode);
  if (day.kind === "leave") return day.leaveType ? leaveTypeToServer(day.leaveType) : "LV";
  if (day.kind === "rest" || day.kind === "off") return "Off";
  if (day.kind === "ph") return calendarCodeDisplay("PH");
  if (day.statusCode === "NS") return "NS";
  const matched = shiftDefs.find((s) => day.shift.includes(s.code) || (day.shift.includes(s.start) && day.shift.includes(s.end) && s.dept === person.dept));
  if (matched) return matched.code;
  return extractShiftCode(day.shift, person.defaultShiftCode || "");
}

function isOffCode(code: string): boolean {
  return code === "Off" || code === "R" || code === "NS" || code === "AL" || code === "MC" || code === "LV" || code === "EL" || code === "PH";
}

function rosterLabel(date: string): string {
  return weekdayLabel(date) + " " + Number(date.slice(8, 10));
}

function applyLocalDay(prev: StaffAppState, uid: string, date: string, code: string, off: boolean): StaffAppState {
  const existing = prev.roster[uid] || [];
  const nextDay: RosterDay = off
    ? { date, label: rosterLabel(date), shift: "Off", kind: "rest", calendarCode: "Off" }
    : { date, label: rosterLabel(date), shift: code, kind: "work", calendarCode: code };
  const has = existing.some((d) => d.date === date);
  const days = has ? existing.map((d) => (d.date === date ? { ...d, ...nextDay } : d)) : [...existing, nextDay].sort((a, b) => a.date.localeCompare(b.date));
  return { ...prev, roster: { ...prev.roster, [uid]: days } };
}

function applyLocalPermanent(prev: StaffAppState, uid: string, fromDate: string, code: string, shiftLabel: string): StaffAppState {
  const person = prev.people.find((p) => p.id === uid || p.uid === uid);
  const oldCode = person?.defaultShiftCode || "";
  const people = prev.people.map((p) => (p.id === uid || p.uid === uid ? { ...p, defaultShiftCode: code, defaultShift: shiftLabel, shift: shiftLabel } : p));
  const existing = prev.roster[uid] || prev.roster[person?.id || ""] || [];
  const days = existing.map((d) => {
    if (d.date < fromDate) return d;
    if (d.kind !== "work") return d;
    const current = d.calendarCode || extractShiftCode(d.shift, oldCode);
    if (current && oldCode && current !== oldCode) return d;
    return { ...d, shift: code, kind: "work" as const, calendarCode: code };
  });
  const key = prev.roster[uid] ? uid : person?.id || uid;
  return { ...prev, people, roster: { ...prev.roster, [key]: days } };
}

function liveStaffToPeople(staffRows: EffectiveRosterStaff[], existing: AttPerson[]): AttPerson[] {
  return existing.map((p) => {
    const hit = staffRows.find((s) => s.uid === p.id || s.uid === p.uid);
    if (!hit) return p;
    return { ...p, defaultShiftCode: hit.defaultShiftCode || p.defaultShiftCode, nickname: hit.nickname || p.nickname };
  });
}

export function StaffShiftManager({ sa, setSa, staff, onToast }: P) {
  const live = isLiveServerMode();
  const hotelToday = live ? klDateOffset(0) : "2026-12-20";
  const seesAll = manageShiftsSeesAllDepartments(staff, sa);
  const lockedDept = lockedShiftDepartment(staff);
  const [yearMonth, setYearMonth] = useState(hotelToday.slice(0, 7));
  const [deptFilter, setDeptFilter] = useState(seesAll ? "All" : lockedDept || staff.dept);
  const [selectedId, setSelectedId] = useState("");
  const [manageShiftsOpen, setManageShiftsOpen] = useState(false);
  const [target, setTarget] = useState<CellTarget | null>(null);
  const [picked, setPicked] = useState("");
  const [mode, setMode] = useState<ApplyMode>("day");
  const [saving, setSaving] = useState(false);
  const [loadErr, setLoadErr] = useState("");
  const dates = useMemo(() => monthDates(yearMonth), [yearMonth]);
  const canManageShifts = canOpenManageShifts(staff, sa);
  const prevMonth = shiftMonth(yearMonth, -1);
  const nextMonth = shiftMonth(yearMonth, 1);

  useEffect(() => {
    if (!live) return;
    let alive = true;
    setLoadErr("");
    apiGetEffectiveRoster(yearMonth).then((res) => {
      if (!alive) return;
      const mapped: Record<string, RosterDay[]> = {};
      for (const row of res.staff) {
        mapped[row.uid] = row.days.map((d) => ({
          date: d.date,
          label: rosterLabel(d.date),
          shift: d.shiftCode || d.calendarCode || "",
          kind: d.leaveType ? "leave" : d.dayType === "R" ? "rest" : d.dayType === "NS" ? "off" : d.dayType === "PH" ? "ph" : "work",
          calendarCode: d.calendarCode,
          leaveType: undefined,
          locked: d.locked,
        }));
      }
      setSa((prev) => ({
        ...prev,
        people: liveStaffToPeople(res.staff, prev.people),
        roster: { ...prev.roster, ...mapped },
      }));
    }).catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      console.error("staff_shift_manager.load_failed", yearMonth, message);
      if (alive) setLoadErr(message);
      onToast(tx("Could not load the") + " " + yearMonth + " " + tx("roster. Please try again."));
    });
    return () => { alive = false; };
  }, [live, yearMonth, setSa, onToast]);

  const people = sa.people.filter((p) => {
    if (p.active === false) return false;
    if (p.role === "admin" || p.role === "superuser" || (p.role !== "other" && isNonStaffRole(p.role))) return false;
    if (!seesAll) return p.dept === (lockedDept === "Management" ? "Admin & Finance" : lockedDept || staff.dept);
    if (deptFilter === "All") return true;
    if (deptFilter === "Management" || deptFilter === "Admin & Finance") return p.dept === "Admin & Finance";
    return p.dept === deptFilter;
  });

  const selected = people.find((p) => p.id === selectedId) || people[0] || null;

  useEffect(() => {
    if (selected && selected.id !== selectedId) setSelectedId(selected.id);
    if (!selected && selectedId) setSelectedId("");
  }, [selected, selectedId]);

  const shiftsFor = (person: AttPerson) => sa.adminCfg.shiftDefs.filter((s) => s.dept === person.dept);

  const openCell = (person: AttPerson, date: string) => {
    const day = (sa.roster[person.id] || sa.roster[person.uid || ""] || []).find((d) => d.date === date);
    const current = cellCode(person, day, sa.adminCfg.shiftDefs);
    setTarget({ person, date, current });
    setPicked(current === "Off" || current === "R" ? "Off" : current);
    setMode("day");
  };

  const save = async () => {
    if (!target || saving) return;
    if (!picked) {
      onToast(tx("Select a shift"));
      return;
    }
    setSaving(true);
    const uid = target.person.uid || target.person.id;
    const off = picked === "Off";
    const def = sa.adminCfg.shiftDefs.find((s) => s.code === picked);
    const shiftLabel = def ? def.name : picked;
    try {
      if (mode === "day") {
        if (live) {
          const published = await apiSaveAndPublishRosterDay({
            uid,
            yearMonth: target.date.slice(0, 7),
            date: target.date,
            dayType: off ? "R" : "W",
            shiftCode: off ? undefined : picked,
          });
          if (!published || published.publishedCount < 1) {
            throw new Error("Roster day was not published.");
          }
        }
        setSa((prev) => applyLocalDay(prev, target.person.id, target.date, picked, off));
        onToast(tx("Shift updated for this day"));
      } else {
        if (off) {
          onToast(tx("Select a shift"));
          setSaving(false);
          return;
        }
        if (live) {
          const updated = await apiUpdateStaffDefaultShift({ uid, defaultShiftCode: picked });
          if (!updated || updated.defaultShiftCode !== picked) {
            throw new Error("Default shift was not updated.");
          }
        }
        setSa((prev) => applyLocalPermanent(prev, target.person.id, target.date, picked, shiftLabel));
        onToast(tx("Default shift updated"));
      }
      setTarget(null);
    } catch (err) {
      const message = err instanceof ApiClientError ? err.message : err instanceof Error ? err.message : String(err);
      console.error("staff_shift_manager.save_failed", uid, target.date, mode, message);
      onToast(tx("Could not save the shift change") + ": " + message);
    } finally {
      setSaving(false);
    }
  };

  const firstDow = dates[0] ? (new Date(dates[0] + "T00:00:00+08:00").getDay() + 6) % 7 : 0;
  const selectedDays = selected ? (sa.roster[selected.id] || sa.roster[selected.uid || ""] || []) : [];
  const byDate = new Map(selectedDays.map((d) => [d.date, d]));

  return (
    <div className="staff-shift-manager" data-testid="staff-shift-manager">
      <div className="box soft row" style={{ flexWrap: "wrap", gap: 8 }}>
        <div>
          <h3 className="h3" style={{ marginBottom: 2 }}>{tx("Staff Shift Manager")}</h3>
          <div className="small">{tx("Assign monthly staff shifts")}</div>
        </div>
        {canManageShifts && (
          <button type="button" className="btn blue sm" data-testid="manage-shifts-btn" onClick={() => setManageShiftsOpen(true)}>{tx("Manage Shifts")}</button>
        )}
      </div>

      <div className="row" style={{ flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
        {seesAll ? (
          <select className="sel" data-testid="staff-shift-dept" value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)} aria-label={tx("Department")}>
            <option value="All">{tx("All")}</option>
            {DEPTS.map((d) => <option key={d} value={d}>{tx(d)}</option>)}
          </select>
        ) : (
          <span className="pill p-blue" data-testid="staff-shift-dept-locked">{tx(lockedDept || staff.dept)}</span>
        )}
        <select
          className="sel"
          data-testid="staff-shift-person"
          value={selected?.id || ""}
          onChange={(e) => setSelectedId(e.target.value)}
          aria-label={tx("Select staff")}
          style={{ minWidth: 160, maxWidth: "100%" }}
        >
          {people.map((p) => (
            <option key={p.id} value={p.id}>{displayName(p)}</option>
          ))}
        </select>
      </div>

      <div className="row-start" data-testid="staff-shift-pills" style={{ flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
        {people.map((p) => (
          <button
            key={p.id}
            type="button"
            className={"btn sm " + (selected?.id === p.id ? "blue" : "grey")}
            data-testid={"staff-shift-pill-" + p.id}
            onClick={() => setSelectedId(p.id)}
            style={{ whiteSpace: "nowrap" }}
          >
            {displayName(p)}
          </button>
        ))}
      </div>

      <div className="roster-month-pills" role="group" aria-label={tx("Roster month")}>
        <button type="button" className="btn grey sm" data-testid="staff-shift-prev" onClick={() => setYearMonth((ym) => shiftMonth(ym, -1))}>{tx("Prev")}</button>
        {[prevMonth, yearMonth, nextMonth].map((ym, i) => (
          <button key={ym} type="button" className={"month-pill" + (ym === yearMonth ? " active" : "")} aria-pressed={ym === yearMonth} data-testid={"staff-shift-month-" + i} onClick={() => setYearMonth(ym)}>
            {monthLabel(ym)}
          </button>
        ))}
        <button type="button" className="btn grey sm" data-testid="staff-shift-next" onClick={() => setYearMonth((ym) => shiftMonth(ym, 1))}>{tx("Next")}</button>
        <strong data-testid="staff-shift-month">{yearMonth}</strong>
      </div>

      {loadErr ? (
        <div className="box red small">{loadErr}</div>
      ) : !selected ? (
        <div className="box soft small">{tx("Select staff")}</div>
      ) : (
        <div className="box duty-calendar" data-testid="staff-shift-grid">
          <div className="duty-cal-grid" role="grid" aria-label={monthLabel(yearMonth) + " " + tx("duty calendar")}>
            {[tx("Mon"), tx("Tue"), tx("Wed"), tx("Thu"), tx("Fri"), tx("Sat"), tx("Sun")].map((d) => (
              <div key={d} className="duty-cal-dow">{d}</div>
            ))}
            {Array.from({ length: firstDow }, (_, i) => (
              <div key={"empty-" + i} className="duty-cal-day empty" />
            ))}
            {dates.map((date) => {
              const code = cellCode(selected, byDate.get(date), sa.adminCfg.shiftDefs);
              const onDuty = !isOffCode(code);
              const shiftColor = onDuty ? sa.adminCfg.shiftDefs.find((s) => s.code === code)?.color : undefined;
              return (
                <button
                  key={date}
                  type="button"
                  className={"duty-cal-day " + (onDuty ? "on-duty" : "off-day")}
                  data-duty={onDuty ? "on" : "off"}
                  data-shift-color={shiftColor || ""}
                  data-testid={"staff-shift-cell-" + selected.id + "-" + date}
                  onClick={() => openCell(selected, date)}
                  style={shiftColor ? { background: shiftColor } : undefined}
                >
                  <span>{Number(date.slice(8, 10))}</span>
                  <small className="duty-cal-time">{code || "—"}</small>
                </button>
              );
            })}
          </div>
          <div className="duty-legend">
            <span><i className="duty-swatch on-duty" /> {tx("On Duty")}</span>
            <span><i className="duty-swatch off-day" /> {tx("Off Day")}</span>
          </div>
        </div>
      )}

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

      {target && (
        <div className="modal-backdrop" data-testid="staff-shift-modal" role="dialog" aria-modal="true" aria-label={tx("Change shift")} onClick={(e) => { if (e.target === e.currentTarget && !saving) setTarget(null); }}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ marginBottom: 8 }}>
              <strong>{tx("Change shift")}</strong>
              <button type="button" className="btn grey sm" data-testid="staff-shift-cancel" disabled={saving} onClick={() => setTarget(null)}>{tx("Cancel")}</button>
            </div>
            <div className="small" style={{ marginBottom: 8 }}>{displayName(target.person)} · {target.date}</div>
            <div className="small" style={{ marginBottom: 8 }}>{tx("Current shift")}: {target.current}</div>
            <label className="small" htmlFor="staff-shift-picker">{tx("Select a shift")}</label>
            <select
              id="staff-shift-picker"
              className="sel"
              data-testid="staff-shift-picker"
              value={picked}
              onChange={(e) => setPicked(e.target.value)}
              style={{ width: "100%", marginBottom: 10 }}
            >
              {shiftsFor(target.person).map((s) => (
                <option key={s.code} value={s.code}>{s.code} · {s.name}</option>
              ))}
              <option value="Off">{tx("Off")} / {tx("Rest Day")}</option>
            </select>
            <div className="small" style={{ marginBottom: 6 }}>{tx("Apply to")}</div>
            <div className="row-start" style={{ flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
              <button type="button" className={"btn sm " + (mode === "day" ? "blue" : "grey")} data-testid="staff-shift-mode-day" onClick={() => setMode("day")}>{tx("This day only")}</button>
              <button type="button" className={"btn sm " + (mode === "permanent" ? "blue" : "grey")} data-testid="staff-shift-mode-permanent" onClick={() => setMode("permanent")}>{tx("Permanently")}</button>
            </div>
            <div className="row-start" style={{ gap: 6 }}>
              <button type="button" className="btn blue" data-testid="staff-shift-save" disabled={saving} onClick={() => { void save(); }}>{saving ? tx("Saving") : tx("Save")}</button>
              <button type="button" className="btn grey" disabled={saving} onClick={() => setTarget(null)}>{tx("Cancel")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
