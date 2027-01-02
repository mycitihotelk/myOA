import { apiAckAnnouncement, apiCreatePasswordReset, apiDeleteAnnouncement, apiExportBackup, apiGetSettings, apiListClockFailures, apiPostAnnouncement, apiSetAttendanceStartFromFirstClockIn, apiUpdateSetting } from "../apiClient";
import React, { useEffect, useState } from "react";
import { apiDeleteHoliday, apiListHolidays, apiSaveHoliday, apiUpdateHoliday, isLiveServerMode } from "../apiClient";
import { DeptName, StaffProfile, displayName, shownStaffName, nicknameText } from "../types";
import {
  StaffAppState,
  staffIdForRole,
  isEffectiveHm,
  isDeptHod,
  nowShortTime,
} from "../staffData";
import { tr, tx } from "../i18nV33";
import { SHOW_PUBLIC_HOLIDAYS_UI } from "../uiFlags";

interface P {
  sa: StaffAppState;
  setSa: React.Dispatch<React.SetStateAction<StaffAppState>>;
  staff: StaffProfile;
  onToast: (m: string) => void;
}

type HolidayRow = StaffAppState["adminCfg"]["publicHolidays"][number];

const HOLIDAY_SELECTOR_YEARS = ["2026", "2027", "2028"];

/** Current calendar year in Kuala Lumpur (UTC+8). */
function currentKlYear(): string {
  return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 4);
}

function holidayYearOf(h: { date: string }): string {
  return String(h.date || "").slice(0, 4);
}

/** 2026 / 2027 / 2028 plus any other year that has holidays, ascending. */
function holidayYearsFor(list: HolidayRow[]): string[] {
  const set = new Set<string>(HOLIDAY_SELECTOR_YEARS);
  for (const h of list) {
    const y = holidayYearOf(h);
    if (/^\d{4}$/.test(y)) set.add(y);
  }
  return [...set].sort();
}

function holidaysInYear(list: HolidayRow[], year: string): HolidayRow[] {
  return list.filter((h) => holidayYearOf(h) === year).sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}

function useHolidayYear(list: HolidayRow[]) {
  const years = holidayYearsFor(list);
  const [picked, setPicked] = useState<string | null>(null);
  const now = currentKlYear();
  const year = picked && years.includes(picked) ? picked : years.includes(now) ? now : years[0];
  return { years, year, setYear: (y: string) => setPicked(y) };
}

function HolidayYearSelector({ list, years, year, onPick, scope }: { list: HolidayRow[]; years: string[]; year: string; onPick: (y: string) => void; scope: "staff" | "admin" }) {
  return (
    <div
      className="holiday-year-selector"
      role="tablist"
      aria-label={tx("Holiday year")}
      data-holiday-year-selector={scope}
      style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}
    >
      {years.map((y) => {
        const n = list.filter((h) => holidayYearOf(h) === y).length;
        const on = y === year;
        return (
          <button
            key={y}
            type="button"
            role="tab"
            aria-selected={on}
            data-holiday-year={y}
            className={"fpill" + (on ? " on" : "")}
            onClick={() => onPick(y)}
          >
            {y} ({n})
          </button>
        );
      })}
    </div>
  );
}

/** Module 5A — Staff "Malaysia National Holidays" Screen (read-only, filtered by year) */
export function MyHolidaysScreen({ sa }: P) {
  if (!SHOW_PUBLIC_HOLIDAYS_UI) {
    console.info("MyHolidaysScreen skipped: SHOW_PUBLIC_HOLIDAYS_UI is false");
    return null;
  }
  const list = sa.adminCfg.publicHolidays;
  const { years, year, setYear } = useHolidayYear(list);
  const shown = holidaysInYear(list, year);
  return (
    <div data-national-holidays-screen="1">
      <HolidayYearSelector list={list} years={years} year={year} onPick={setYear} scope="staff" />
      <div className="box" data-national-holidays="1" data-holiday-year-shown={year}>
        <h3 className="h3">{tx("Malaysia National Holidays")}</h3>
        <div className="small" style={{ marginBottom: 8 }}>{tx("Malaysia National Holidays set by HR / Admin. Every staff member sees the same read-only list.")}</div>
        <div className="small" style={{ marginBottom: 8, fontWeight: 700 }} data-holiday-year-heading={year}>{year} · {shown.length} {tx("public holiday")}{shown.length === 1 ? "" : "s"}</div>
        {shown.length === 0 && <div className="small" data-holiday-year-empty={year}>{tx("No public holidays listed for")} {year}.</div>}
        {shown.map((h) => (
          <div key={h.id} className="box soft row" style={{ marginBottom: 6 }}>
            <div>
              <strong>{h.name}</strong>
              <div className="small">{h.date}</div>
            </div>
            <span className="pill p-blue">{h.state || tx("National")}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

async function reloadLiveHolidays(setSa: P["setSa"]) {
  const res = await apiListHolidays();
  setSa((p) => ({
    ...p,
    adminCfg: {
      ...p.adminCfg,
      publicHolidays: (res.holidays || []).map((h) => ({ id: "ph-" + h.date, date: h.date, name: h.name, state: (h.state === "KL" ? "KL" : "National") as "National" | "KL", phInLieuEligible: true })),
    },
  }));
}

export function HolidayAdminPanel({ sa, setSa, staff, onToast }: P) {
  if (!SHOW_PUBLIC_HOLIDAYS_UI) {
    console.info("HolidayAdminPanel skipped: SHOW_PUBLIC_HOLIDAYS_UI is false");
    return null;
  }
  const list = sa.adminCfg.publicHolidays;
  const { years, year, setYear } = useHolidayYear(list);
  const shown = holidaysInYear(list, year);
  const [newName, setNewName] = useState("");
  // Date picker defaults to the selected year; follows the year tab until the user picks a date.
  const [pickedDate, setPickedDate] = useState<string | null>(null);
  const newDate = pickedDate ?? year + "-01-01";
  // GR-98: Edit holiday modal (pre-filled with the row's date, name and scope).
  const [editRow, setEditRow] = useState<HolidayRow | null>(null);
  const [editDate, setEditDate] = useState("");
  const [editName, setEditName] = useState("");
  const [editState, setEditState] = useState<"National" | "KL">("National");
  const [editError, setEditError] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const openEdit = (h: HolidayRow) => {
    setEditRow(h);
    setEditDate(h.date);
    setEditName(h.name);
    setEditState(h.state === "KL" ? "KL" : "National");
    setEditError("");
  };
  const closeEdit = () => {
    if (editBusy) return;
    setEditRow(null);
    setEditError("");
  };
  const saveEdit = () => {
    if (!editRow) return;
    const original = editRow;
    const date = editDate.trim();
    const name = editName.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { setEditError("Please choose a valid holiday date."); return; }
    if (!name) { setEditError("Holiday name is required."); return; }
    if (date !== original.date && list.some((h) => h.date === date && h.id !== original.id)) {
      setEditError("Another public holiday is already listed on " + date + ".");
      return;
    }
    const applyLocal = () => {
      setSa((p) => ({
        ...p,
        adminCfg: {
          ...p.adminCfg,
          publicHolidays: p.adminCfg.publicHolidays.map((h) => (h.id === original.id || h.date === original.date ? { ...h, id: "ph-" + date, date, name, state: editState } : h)),
        },
        auditLogs: [{ id: "aud-" + Date.now(), module: "Admin", action: "Malaysia National Holiday Edited", detail: original.date + " · " + original.name + " → " + date + " · " + name, by: staff.shortLabel, dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
      }));
    };
    const done = () => {
      setEditRow(null);
      setEditError("");
      setPickedDate(null);
      const y = date.slice(0, 4);
      if (/^\d{4}$/.test(y)) setYear(y);
      onToast("Updated " + name + " (" + date + ") in Malaysia National Holidays.");
    };
    if (isLiveServerMode()) {
      setEditBusy(true);
      void apiUpdateHoliday(original.date, { date, name, state: editState })
        .then(() => reloadLiveHolidays(setSa))
        .then(() => { setEditBusy(false); done(); })
        .catch((err) => { setEditBusy(false); setEditError("Could not update holiday: " + (err instanceof Error ? err.message : String(err))); });
      return;
    }
    applyLocal();
    done();
  };
  const showAddedYear = (date: string) => {
    const y = date.slice(0, 4);
    if (/^\d{4}$/.test(y)) setYear(y);
    setPickedDate(null);
  };
  const addHoliday = () => {
    if (!newName.trim() || !newDate) return;
    if (isLiveServerMode()) {
      const name = newName.trim();
      const date = newDate;
      void apiSaveHoliday({ date, name })
        .then(() => reloadLiveHolidays(setSa))
        .then(() => { setNewName(""); showAddedYear(date); onToast("Added " + name + " to Malaysia National Holidays."); })
        .catch((err) => onToast("Could not add holiday: " + (err instanceof Error ? err.message : String(err))));
      return;
    }
    setSa((p) => ({
      ...p,
      adminCfg: { ...p.adminCfg, publicHolidays: [...p.adminCfg.publicHolidays, { id: "ph-" + Date.now(), date: newDate, name: newName.trim(), state: "National", phInLieuEligible: true }] },
      auditLogs: [{ id: "aud-" + Date.now(), module: "Admin", action: "Malaysia National Holiday Added", detail: newDate + " · " + newName.trim(), by: staff.shortLabel, dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
    }));
    setNewName("");
    showAddedYear(newDate);
    onToast("Added " + newName.trim() + " to Malaysia National Holidays.");
  };
  const removeHoliday = (id: string) => {
    if (isLiveServerMode()) {
      const hit = sa.adminCfg.publicHolidays.find((h) => h.id === id);
      if (!hit) return;
      void apiDeleteHoliday(hit.date)
        .then(() => reloadLiveHolidays(setSa))
        .then(() => onToast("Removed " + hit.name + " from Malaysia National Holidays."))
        .catch((err) => onToast("Could not remove holiday: " + (err instanceof Error ? err.message : String(err))));
      return;
    }
    setSa((p) => ({
      ...p,
      adminCfg: { ...p.adminCfg, publicHolidays: p.adminCfg.publicHolidays.filter((h) => h.id !== id) },
    }));
    onToast("Removed holiday from the Malaysia National Holidays list.");
  };
  return (
    <div className="box" data-admin-national-holidays="1" data-holiday-year-shown={year}>
      <h3 className="h3">{tx("Malaysia National Holidays")}</h3>
      <div className="small" style={{ marginBottom: 8 }}>{tx("HR / Admin maintain this list. Every staff member sees the same read-only list.")}</div>
      <HolidayYearSelector list={list} years={years} year={year} onPick={(y) => { setYear(y); setPickedDate(null); }} scope="admin" />
      <div className="small" style={{ marginBottom: 8, fontWeight: 700 }} data-holiday-year-heading={year}>{year} · {shown.length} {tx("public holiday")}{shown.length === 1 ? "" : "s"}</div>
      {shown.length === 0 && <div className="small" data-holiday-year-empty={year}>{tx("No public holidays listed for")} {year}.</div>}
      {shown.map((h) => (
        <div key={h.id} className="box soft row" style={{ marginBottom: 6 }}>
          <div>
            <strong>{h.name}</strong>
            <div className="small">{h.date}</div>
          </div>
          <div className="row-start" style={{ gap: 6, flexWrap: "wrap" }}>
            <button className="btn outline sm" data-testid={"holiday-edit-" + h.date} onClick={() => openEdit(h)}>{tx("Edit")}</button>
            <button className="btn ghost sm" data-testid={"holiday-remove-" + h.date} onClick={() => removeHoliday(h.id)}>{tx("Remove")}</button>
          </div>
        </div>
      ))}
      <div className="row-start" style={{ marginTop: 8, gap: 6, flexWrap: "wrap" }}>
        <input className="inp" style={{ maxWidth: 150 }} type="date" value={newDate} onChange={(e) => setPickedDate(e.target.value)} aria-label={tx("Holiday date")} />
        <input className="inp" style={{ maxWidth: 220 }} placeholder={tx("Holiday name...")} value={newName} onChange={(e) => setNewName(e.target.value)} />
        <button className="btn green sm" disabled={!newName.trim() || !newDate} onClick={addHoliday}>{tx("Add Holiday")}</button>
      </div>
      {editRow && (
        <div
          className="modal-backdrop"
          data-testid="holiday-edit-modal"
          role="dialog"
          aria-modal="true"
          aria-label={"" + tx("Edit holiday") + " " + editRow.name}
          style={{ zIndex: 1100 }}
          onClick={(e) => { if (e.target === e.currentTarget) closeEdit(); }}
        >
          <div className="modal-card" data-testid="holiday-edit-form">
            <strong className="small">{tx("Edit Public Holiday")}</strong>
            <div className="small" style={{ color: "#475569", margin: "2px 0 6px" }}>{tx("Currently")} {editRow.date} · {editRow.name}</div>
            <div className="grid-2" style={{ gap: 6, margin: "6px 0" }}>
              <div><label className="small">{tx("Date")}</label><input className="inp" type="date" data-testid="holiday-edit-date" aria-label={tx("Edit holiday date")} value={editDate} disabled={editBusy} onChange={(e) => setEditDate(e.target.value)} /></div>
              <div><label className="small">{tx("Scope")}</label>
                <select className="inp" data-testid="holiday-edit-state" value={editState} disabled={editBusy} onChange={(e) => setEditState(e.target.value === "KL" ? "KL" : "National")}>
                  <option value="National">{tx("National")}</option>
                  <option value="KL">{tx("Kuala Lumpur (Federal Territory)")}</option>
                </select>
              </div>
            </div>
            <div><label className="small">{tx("Holiday name")}</label><input className="inp" data-testid="holiday-edit-name" placeholder={tx("Holiday name...")} value={editName} disabled={editBusy} onChange={(e) => setEditName(e.target.value)} /></div>
            {editError && <div className="small" data-testid="holiday-edit-error" style={{ color: "#b91c1c", marginTop: 4 }}>{editError}</div>}
            <div className="row-start" style={{ gap: 6, marginTop: 8 }}>
              <button className="btn green sm" data-testid="holiday-edit-save" disabled={editBusy || !editName.trim() || !editDate} onClick={saveEdit}>{editBusy ? tx("Saving…") : tx("Save")}</button>
              <button className="btn grey sm" data-testid="holiday-edit-cancel" disabled={editBusy} onClick={closeEdit}>{tx("Cancel")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Module 7A — Announcements ("Got it" Read Receipts, 9:00 AM Birthday Auto-Post, Scrollable Last 10 + Popup) */
export function AnnouncementsAndBirthdaysScreen({ sa, setSa, staff, onToast }: P) {
  const meId = staffIdForRole(staff.role);
  const isFullAnnScope = isEffectiveHm(staff.role, sa) || staff.role === "admin" || staff.role === "superuser";
  const canPost = isFullAnnScope || isDeptHod(staff.role);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [annDept, setAnnDept] = useState<DeptName | "All">(isFullAnnScope ? "All" : staff.dept);
  const [openAnnId, setOpenAnnId] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(10);

  const visibleAnnouncements = sa.announcements.filter(
    (a) => !a.dept || a.dept === "All" || a.dept === staff.dept || isFullAnnScope
  );
  const shownAnnouncements = visibleAnnouncements.slice(0, visibleCount);
  const openAnn = openAnnId ? visibleAnnouncements.find((x) => x.id === openAnnId) || null : null;

  const postAnn = () => {
    if (!title.trim() || !body.trim()) return;
    const scopedDept: DeptName | "All" = isFullAnnScope ? annDept : staff.dept;
    const text = title.trim() + ": " + body.trim();
    void (async () => {
      let id = "ann-" + Date.now();
      if (isLiveServerMode()) {
        try {
          const audience = scopedDept === "All" ? "all" : scopedDept === "Admin & Finance" ? "Management" : scopedDept;
          const res = await apiPostAnnouncement({ audience, text });
          id = String(res.announcement.id || id);
        } catch (err) {
          onToast(err instanceof Error ? err.message : "Could not post announcement.");
          return;
        }
      }
      const item = { id, title: title.trim(), body: body.trim(), by: staff.shortLabel, dept: scopedDept, at: new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) + " · " + nowShortTime(), ackBy: [meId], senderUid: staff.id };
      setSa((p) => ({
        ...p,
        announcements: [item, ...p.announcements],
        auditLogs: [{ id: "aud-" + Date.now(), module: "Attendance", action: "Announcement Posted", detail: item.title + " (" + scopedDept + ")", by: staff.shortLabel, dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
      }));
      setTitle("");
      setBody("");
      onToast("Announcement posted to " + (scopedDept === "All" ? "all staff." : scopedDept + "."));
    })();
  };

  const ackAnn = (id: string) => {
    void (async () => {
      if (isLiveServerMode()) {
        try {
          await apiAckAnnouncement(id);
        } catch (err) {
          onToast(err instanceof Error ? err.message : "Could not mark announcement as read.");
          return;
        }
      }
      setSa((p) => ({
        ...p,
        announcements: p.announcements.map((a) => (a.id === id && !a.ackBy.includes(meId) ? { ...a, ackBy: [...a.ackBy, meId] } : a)),
      }));
      setOpenAnnId(null); onToast("Marked as read (Got it).");
    })();
  };

  const canDeleteAnn = (a: { senderUid?: string; by: string }) => {
    if (staff.role === "attendant" || staff.role === "supervisor" || staff.role === "fo" || staff.role === "night_hk") return a.senderUid === staff.id;
    return staff.role === "hm" || staff.role === "hr" || staff.role === "admin" || staff.role === "superuser" || a.senderUid === staff.id || a.by === staff.shortLabel;
  };

  const deleteAnn = (id: string) => {
    void (async () => {
      if (isLiveServerMode()) {
        try {
          await apiDeleteAnnouncement(id);
        } catch (err) {
          onToast(err instanceof Error ? err.message : "Could not delete announcement.");
          return;
        }
      }
      setSa((p) => ({ ...p, announcements: p.announcements.filter((a) => a.id !== id) }));
      setOpenAnnId(null);
      onToast("Announcement deleted.");
    })();
  };

  const sentAnnouncements = sa.announcements.filter((a) => a.senderUid === staff.id || a.by === staff.shortLabel);

  return (
    <div>
      <div className="box">
        <div className="row" style={{ marginBottom: 6 }}>
          <h3 className="h3" style={{ marginBottom: 0 }}>{sa.lang === "en" ? tx("Announcements") : tr(sa.lang, "Announcements")} ({visibleAnnouncements.length})</h3>
          <span className="pill p-blue">{tx("Showing")} {shownAnnouncements.length} {tx("of")} {visibleAnnouncements.length}</span>
        </div>
        <div className="small" style={{ marginBottom: 8 }}>{tx("Birthday wishes are auto-posted here only on the staff member's actual birthday at 9:00 AM. Tap any announcement to read the full text.")}</div>
        {canPost && sentAnnouncements.length > 0 && (
          <div className="box soft" data-testid="announcement-sent-list" style={{ marginBottom: 10 }}>
            <div className="small" style={{ fontWeight: 700, marginBottom: 4 }}>{tx("Sent")}</div>
            {sentAnnouncements.map((a) => (
              <div key={"sent-" + a.id} className="row" style={{ marginBottom: 4 }}>
                <span className="small">{nicknameText(a.title)}</span>
                {canDeleteAnn(a) && <button type="button" className="btn grey sm" data-testid={"announcement-delete-" + a.id} onClick={() => deleteAnn(a.id)}>{tx("Delete")}</button>}
              </div>
            ))}
          </div>
        )}
        {canPost && (
          <div className="box soft" style={{ marginBottom: 10 }}>
            <div className="small" style={{ fontWeight: 700, marginBottom: 4 }}>{tx("Post New Announcement")}</div>
            <input className="inp" placeholder={tx("Announcement title...")} value={title} onChange={(e) => setTitle(e.target.value)} />
            <input className="inp" style={{ marginTop: 6 }} placeholder={tx("Announcement message...")} value={body} onChange={(e) => setBody(e.target.value)} />
            <button className="btn blue full" style={{ marginTop: 8 }} disabled={!title.trim() || !body.trim()} onClick={postAnn}>{tx("Post Announcement")}</button>
          </div>
        )}
        <div className="ann-scroll-list" style={{ maxHeight: 460, overflowY: "auto", paddingRight: 2 }}>
          {shownAnnouncements.map((a) => {
            const acked = a.ackBy.includes(meId);
            const summary = a.body.length > 72 ? a.body.slice(0, 72) + "…" : a.body;
            return (
              <button key={a.id} type="button" className="box soft ann-row" style={{ width: "100%", textAlign: "left", marginBottom: 6, cursor: "pointer" }} onClick={() => setOpenAnnId(a.id)}>
                <div className="row" style={{ alignItems: "flex-start", gap: 8 }}>
                  <div>
                    <strong>{nicknameText(a.title)}</strong>
                    <div className="small" style={{ marginTop: 2 }}>{nicknameText(summary)}</div>
                    <div className="small" style={{ marginTop: 3, color: "#64748b" }}>{a.at} · {shownStaffName(a.by)}</div>
                  </div>
                  <span className={"pill " + (acked ? "p-green" : "p-amber")}>{acked ? tx("Read") : tx("Unread")}</span>
                </div>
              </button>
            );
          })}
        </div>
        {visibleCount < visibleAnnouncements.length && (
          <button className="btn outline full" style={{ marginTop: 8 }} onClick={() => setVisibleCount((c) => c + 10)}>
            {tx("Load older announcements (")}{visibleAnnouncements.length - visibleCount} {tx("more)")}
          </button>
        )}
      </div>

      {openAnn && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={openAnn.title} onClick={() => setOpenAnnId(null)}>
          <div className="modal-card ann-full" onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ marginBottom: 8 }}>
              <h3 className="h3" style={{ marginBottom: 0 }}>{nicknameText(openAnn.title)}</h3>
              <button className="btn grey sm" onClick={() => setOpenAnnId(null)}>✕</button>
            </div>
            <div className="small" style={{ color: "#64748b", marginBottom: 10 }}>{tx("Date & time:")} {openAnn.at} {tx("· Posted by")} {openAnn.by} {tx("· Department scope:")} {openAnn.dept || tx("All")}</div>
            <div style={{ lineHeight: 1.55, marginBottom: 14 }}>{nicknameText(openAnn.body)}</div>
            <div className="row">
              <span className="small">{tx("Read by")} {openAnn.ackBy.length} {tx("staff")}</span>
              {openAnn.ackBy.includes(meId) ? (
                <span className="pill p-green">{tx("✓ Got it")}</span>
              ) : (
                <button className="btn green sm" onClick={() => ackAnn(openAnn.id)}>{tx("Got it")}</button>
              )}
              {canDeleteAnn(openAnn) && <button type="button" className="btn grey sm" data-testid="announcement-delete" onClick={() => deleteAnn(openAnn.id)}>{tx("Delete")}</button>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Module 6 & 7D — Onboarding Invites, Password Resets, Attendance Start Date, Clock Failure Log, v33 Policy Settings & D1 Backup Snapshot */
export function V33AdminOpsPanel({ sa, setSa, staff, onToast }: P) {
  const [invName, setInvName] = useState("");
  const [invMobile, setInvMobile] = useState("");
  const [invDept, setInvDept] = useState<DeptName>("Housekeeping");
  const [invRole, setInvRole] = useState("HK Attendant");

  const [pwdStaffId, setPwdStaffId] = useState(sa.people[0]?.id || (isLiveServerMode() ? "" : "att-0007"));
  const [startStaffId, setStartStaffId] = useState(() => (isLiveServerMode() ? "" : "att-0008"));
  const [startDate, setStartDate] = useState("");
  const [bulkStartIds, setBulkStartIds] = useState<string[]>([]);
  const [bulkAllMissing, setBulkAllMissing] = useState(true);
  const [bulkStartBusy, setBulkStartBusy] = useState(false);
  const [bulkStartResult, setBulkStartResult] = useState("");
  const hodResetOnly = isDeptHod(staff.role) && staff.role !== "hm" && staff.role !== "hr" && staff.role !== "admin" && staff.role !== "superuser";
  const resetPeople = sa.people.filter((p) => {
    if (!hodResetOnly) return true;
    if (p.dept !== staff.dept) return false;
    return p.role !== "admin" && p.role !== "superuser" && p.role !== "hm" && p.role !== "hr";
  });

  useEffect(() => {
    if (!isLiveServerMode()) {
      console.error("clock_failures.skip_preview_mode");
      return;
    }
    let cancelled = false;
    apiListClockFailures().then((res) => {
      if (cancelled) return;
      const mapped = (res.failures || []).map((f) => ({
        id: String(f.id || ""),
        staffId: String(f.uid || ""),
        staffName: String(f.staff_nickname || f.staff_name || f.uid || ""),
        dept: (f.department || undefined) as DeptName | undefined,
        at: f.attempted_at ? new Date(String(f.attempted_at)).toLocaleString("en-MY", { timeZone: "Asia/Kuala_Lumpur" }) : "",
        reason: String(f.reason_message || f.reason_code || ""),
        accuracyM: f.accuracy_m == null ? undefined : Number(f.accuracy_m),
        action: String(f.action || ""),
        distanceM: f.distance_m == null ? undefined : Number(f.distance_m),
      }));
      setSa((p) => ({ ...p, clockFailures: mapped }));
    }).catch((err) => {
      console.error("clock_failures.fetch_failed", err instanceof Error ? err.message : String(err));
      onToast(err instanceof Error ? err.message : "Could not load clock failures.");
    });
    apiGetSettings().then(({ settings }) => {
      if (cancelled) return;
      setSa((p) => ({
        ...p,
        v33Policy: {
          lateGraceMinutes: Number.isFinite(Number(settings.late_grace_minutes)) ? Number(settings.late_grace_minutes) : p.v33Policy.lateGraceMinutes,
          overdueMinutes: Number.isFinite(Number(settings.overdue_minutes)) ? Number(settings.overdue_minutes) : p.v33Policy.overdueMinutes,
          roundOtTo10: typeof settings.round_ot_to_10 === "boolean" ? Boolean(settings.round_ot_to_10) : p.v33Policy.roundOtTo10,
          warnOver12h: typeof settings.warn_over_12h === "boolean" ? Boolean(settings.warn_over_12h) : p.v33Policy.warnOver12h,
          warnOver104Ot: typeof settings.warn_over_104_ot === "boolean" ? Boolean(settings.warn_over_104_ot) : p.v33Policy.warnOver104Ot,
        },
      }));
    }).catch((err) => {
      console.error("policy_settings.fetch_failed", err instanceof Error ? err.message : String(err));
    });
    return () => { cancelled = true; };
  }, []);

  const createInvite = () => {
    if (!invName.trim() || !invMobile.trim()) return;
    const token = "INV-" + Math.random().toString(36).slice(2, 8).toUpperCase();
    const item = {
      id: "inv-" + Date.now(),
      name: invName.trim(),
      dept: invDept,
      role: invRole,
      mobile: invMobile.trim(),
      token,
      link: (isLiveServerMode() ? window.location.origin : "https://preview.mycitihotel.local") + "/invite/" + token,
      status: "pending" as const,
      createdBy: staff.shortLabel,
      createdAt: nowShortTime(),
    };
    setSa((p) => ({
      ...p,
      staffInvites: [item, ...p.staffInvites],
      auditLogs: [{ id: "aud-" + Date.now(), module: "Admin", action: "Staff Invite Link Generated", detail: shownStaffName(item.name) + " (" + item.dept + ") · " + item.token, by: staff.shortLabel, dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
    }));
    setInvName("");
    onToast("Invite link created for " + shownStaffName(item.name) + ": " + item.token);
  };

  const acceptInvite = (id: string) => {
    const inv = sa.staffInvites.find((x) => x.id === id);
    if (!inv || inv.status === "accepted") return;
    setSa((p) => ({
      ...p,
      staffInvites: p.staffInvites.map((x) => (x.id === id ? { ...x, status: "accepted" } : x)),
      auditLogs: [{ id: "aud-" + Date.now(), module: "Admin", action: "Staff Invite Accepted", detail: shownStaffName(inv.name) + " completed self-onboarding", by: staff.shortLabel, dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
    }));
    onToast(shownStaffName(inv.name) + " onboarding invite accepted.");
  };

  const generateResetLink = async () => {
    const target = sa.people.find((p) => p.id === pwdStaffId);
    if (!target) return;
    let link = "https://preview.mycitihotel.local/reset/" + Math.random().toString(36).slice(2, 10).toUpperCase();
    let deliveredToOwnerOnly = false;
    if (isLiveServerMode()) {
      try {
        const res = await apiCreatePasswordReset({ uid: target.id });
        if (res.deliveredToOwner && !res.token) {
          deliveredToOwnerOnly = true;
          link = "(Delivered directly to account owner — hidden from requester)";
        } else {
          link = res.resetUrl || (res.token ? window.location.origin + "/?reset=" + encodeURIComponent(res.token) : "");
        }
      } catch (err) {
        onToast(err instanceof Error ? err.message : "Failed to create password reset on server.");
        return;
      }
    }
    setSa((p) => ({
      ...p,
      people: p.people.map((x) => (x.id === pwdStaffId ? { ...x, passwordResetLink: link, mustChangePassword: true } : x)),
      auditLogs: [{ id: "aud-" + Date.now(), module: "Admin", action: "Password Reset & Force Change", detail: displayName(target) + " — reset issued & other active sessions revoked", by: staff.shortLabel, dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
    }));
    onToast(deliveredToOwnerOnly ? "Password reset initiated for " + displayName(target) + " — delivered directly to account owner (link hidden)." : "Password reset link generated for " + displayName(target) + " — forced password change enabled & sessions revoked.");
  };

  const saveStartDate = () => {
    const target = sa.people.find((p) => p.id === startStaffId);
    if (!target) return;
    setSa((p) => ({
      ...p,
      people: p.people.map((x) => (x.id === startStaffId ? { ...x, attendanceStartsFrom: startDate || undefined } : x)),
      auditLogs: [{ id: "aud-" + Date.now(), module: "Admin", action: "Attendance Start Date Updated", detail: displayName(target) + " starts from " + (startDate || "cleared") + " (prior days marked NS)", by: staff.shortLabel, dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
    }));
    onToast("Saved Attendance Start Date (" + startDate + ") for " + displayName(target));
  };

  const applyBulkStartDates = async () => {
    if (bulkStartBusy) {
      console.error("attendance_start.bulk_already_in_progress");
      return;
    }
    setBulkStartBusy(true);
    setBulkStartResult("");
    try {
      if (!isLiveServerMode()) {
        const selected = bulkAllMissing
          ? sa.people.filter((p) => p.active !== false && !p.attendanceStartsFrom)
          : sa.people.filter((p) => bulkStartIds.includes(p.id) && !p.attendanceStartsFrom);
        if (selected.length === 0) {
          console.error("attendance_start.bulk_preview_none_selected");
          setBulkStartResult(tx("Updated") + " 0 · " + tx("skipped") + " 0");
          onToast(tx("Updated") + " 0");
          return;
        }
        console.error("attendance_start.bulk_preview_no_ledger");
        setBulkStartResult(tx("Updated") + " 0 · " + tx("skipped") + " " + selected.length);
        onToast(tx("Updated") + " 0 · " + tx("skipped") + " " + selected.length);
        return;
      }
      const res = await apiSetAttendanceStartFromFirstClockIn(
        bulkAllMissing ? { allMissing: true } : { uids: bulkStartIds },
      );
      if (!res || typeof res.updated !== "number") {
        console.error("attendance_start.bulk_invalid_response", res);
        onToast(tx("Could not set attendance start dates."));
        return;
      }
      const updatedMap = new Map((res.results || []).filter((r) => r.status === "updated" && r.attendanceStartsFrom).map((r) => [r.uid, r.attendanceStartsFrom as string]));
      if (updatedMap.size > 0) {
        setSa((p) => ({
          ...p,
          people: p.people.map((x) => (updatedMap.has(x.id) || (x.uid && updatedMap.has(x.uid)) ? { ...x, attendanceStartsFrom: updatedMap.get(x.id) || updatedMap.get(x.uid || "") } : x)),
        }));
      }
      const msg = tx("Updated") + " " + res.updated + " · " + tx("skipped") + " " + res.skipped;
      setBulkStartResult(msg);
      onToast(msg);
    } catch (err) {
      console.error("attendance_start.bulk_failed", err instanceof Error ? err.message : String(err));
      onToast(err instanceof Error ? err.message : tx("Could not set attendance start dates."));
    } finally {
      setBulkStartBusy(false);
    }
  };

  const triggerD1Backup = async () => {
    if (isLiveServerMode()) {
      if (staff.role !== "admin" && staff.role !== "superuser") {
        onToast("Blocked: Only Admin or Superuser can export a live D1 server backup.");
        return;
      }
      try {
        const srvBackup = await apiExportBackup();
        const blob = new Blob([JSON.stringify(srvBackup, null, 2)], { type: "application/json;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "myoa-d1-backup-" + new Date().toISOString().slice(0, 10) + ".json";
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        setSa((p) => ({
          ...p,
          lastBackupAt: nowShortTime(),
          auditLogs: [{ id: "aud-" + Date.now(), module: "Admin", action: "Live D1 Backup Exported", detail: "Authenticated server backup exported via /api/backup/export", by: staff.shortLabel, dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
        }));
        onToast("Authenticated live D1 Backup JSON exported from server.");
      } catch (err) {
        onToast(err instanceof Error ? err.message : "Failed to export live D1 backup from server.");
      }
      return;
    }
    const stamp = new Date().toISOString();
    const snapshot = JSON.stringify({ exportedAt: stamp, by: staff.shortLabel, version: "myciti-preview-full-state", staffCount: sa.people.length, otCount: sa.ots.length, leaveCount: sa.leaves.length, auditCount: sa.auditLogs.length, state: sa }, null, 2);
    const blob = new Blob([snapshot], { type: "application/json;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "myciti-d1-backup-snapshot.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setSa((p) => ({
      ...p,
      lastBackupAt: nowShortTime(),
      auditLogs: [{ id: "aud-" + Date.now(), module: "Admin", action: "D1 Backup Snapshot Triggered", detail: "Downloaded JSON snapshot (" + p.people.length + " staff, " + p.ots.length + " OTs)", by: staff.shortLabel, dept: staff.dept, at: nowShortTime() }, ...p.auditLogs],
    }));
    onToast("D1 Backup JSON snapshot downloaded & logged.");
  };

  return (
    <div>
      {/* v33 Policy Settings */}
      <div className="box">
        <h3 className="h3">{tx("Attendance v33 Policy Settings")}</h3>
        <div className="grid-2">
          <div>
            <label className="small" style={{ fontWeight: 700 }}>{tx("Late / Early-Out Grace (min)")}</label>
            <input
              className="inp"
              type="number"
              min={0}
              max={60}
              value={sa.v33Policy.lateGraceMinutes}
              onChange={(e) => setSa((p) => ({ ...p, v33Policy: { ...p.v33Policy, lateGraceMinutes: Math.max(0, Number(e.target.value)) } }))}
            />
          </div>
          <div>
            <label className="small" style={{ fontWeight: 700 }}>{tx("Approval Overdue Alert (min)")}</label>
            <input
              className="inp"
              type="number"
              min={5}
              max={240}
              value={sa.v33Policy.overdueMinutes}
              onChange={(e) => setSa((p) => ({ ...p, v33Policy: { ...p.v33Policy, overdueMinutes: Math.max(5, Number(e.target.value)) } }))}
            />
          </div>
        </div>
        <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
          <label className="row-start small">
            <input
              type="checkbox"
              checked={sa.v33Policy.roundOtTo10}
              onChange={(e) => setSa((p) => ({ ...p, v33Policy: { ...p.v33Policy, roundOtTo10: e.target.checked } }))}
            />
            <span>{tx("Round counted OT minutes down to nearest 10 minutes")}</span>
          </label>
          <label className="row-start small">
            <input
              type="checkbox"
              checked={sa.v33Policy.warnOver12h}
              onChange={(e) => setSa((p) => ({ ...p, v33Policy: { ...p.v33Policy, warnOver12h: e.target.checked } }))}
            />
            <span>{tx("Warn when daily worked + OT hours exceed 12h (EA 1955)")}</span>
          </label>
          <label className="row-start small">
            <input
              type="checkbox"
              checked={sa.v33Policy.warnOver104Ot}
              onChange={(e) => setSa((p) => ({ ...p, v33Policy: { ...p.v33Policy, warnOver104Ot: e.target.checked } }))}
            />
            <span>{tx("Warn when monthly OT hours exceed 104h (EA 1955)")}</span>
          </label>
        </div>
        <button className="btn blue sm" data-testid="save-policy-settings" style={{ marginTop: 8 }} onClick={() => {
          void (async () => {
            if (!isLiveServerMode()) {
              onToast("Policy settings saved.");
              return;
            }
            try {
              await apiUpdateSetting("late_grace_minutes", sa.v33Policy.lateGraceMinutes);
              await apiUpdateSetting("overdue_minutes", sa.v33Policy.overdueMinutes);
              await apiUpdateSetting("round_ot_to_10", sa.v33Policy.roundOtTo10);
              await apiUpdateSetting("warn_over_12h", sa.v33Policy.warnOver12h);
              await apiUpdateSetting("warn_over_104_ot", sa.v33Policy.warnOver104Ot);
              onToast("Policy settings saved.");
            } catch (err) {
              onToast(err instanceof Error ? err.message : "Could not save policy settings.");
            }
          })();
        }}>{tx("Save Policy Settings")}</button>
      </div>

      {/* Staff Invite Links */}
      <div className="box">
        <h3 className="h3">{tx("Staff Self-Onboarding Invite Links (")}{sa.staffInvites.length})</h3>
        <div className="grid-2">
          <input className="inp" placeholder={tx("New staff name...")} value={invName} onChange={(e) => setInvName(e.target.value)} />
          <input className="inp" placeholder={tx("+60 mobile...")} value={invMobile} onChange={(e) => setInvMobile(e.target.value)} />
          <select className="sel" value={invDept} onChange={(e) => setInvDept(e.target.value as DeptName)}>
            {(["Housekeeping", "Front Office", "Maintenance", "Admin & Finance"] as DeptName[]).map((d) => <option key={d} value={d}>{tx(d)}</option>)}
          </select>
          <input className="inp" placeholder={tx("Role...")} value={invRole} onChange={(e) => setInvRole(e.target.value)} />
        </div>
        <button className="btn blue full" style={{ marginTop: 8 }} disabled={!invName.trim()} onClick={createInvite}>{tx("Generate Staff Invite Link")}</button>
        <div style={{ marginTop: 8 }}>
          {sa.staffInvites.map((b) => (
            <div key={b.id} className="box soft" style={{ marginBottom: 6 }}>
              <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
                <div>
                  <strong>{shownStaffName(b.name)}</strong> <span className="pill p-grey">{tx(b.dept)}</span>
                  <div className="small">{b.link}</div>
                </div>
                {b.status === "pending" ? (
                  (isLiveServerMode() ? <span className="pill p-amber">{tx("Pending")}</span> : <button className="btn green sm" onClick={() => acceptInvite(b.id)}>{tx("Simulate Accept")}</button>)
                ) : (
                  <span className="pill p-green">{tx("Accepted")}</span>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Admin Password Reset & Force Change */}
      <div className="box">
        <h3 className="h3">{tx("Admin Password Reset & Force Change")}</h3>
        <div className="row-start" style={{ gap: 6, flexWrap: "wrap" }}>
          <select className="sel" value={pwdStaffId} onChange={(e) => setPwdStaffId(e.target.value)}>
            {resetPeople.map((b) => (
              <option key={b.id} value={b.id}>{displayName(b)} ({b.mustChangePassword ? tx("Force Change ON") : tx("Active")})</option>
            ))}
          </select>
          <button className="btn amber sm" onClick={generateResetLink}>{tx("Issue Reset Link & Force Change")}</button>
        </div>
        {sa.people.filter((b) => !!b.passwordResetLink).map((b) => (
          <div key={b.id} className="box soft small" style={{ marginTop: 6 }}>
            <strong>{displayName(b)}</strong>: <code>{b.passwordResetLink}</code> {tx("· Other sessions revoked")}
          </div>
        ))}
      </div>

      {/* Attendance Start Date */}
      <div className="box">
        <h3 className="h3">{tx("Attendance Start Date (Not Started / NS)")}</h3>
        <div className="small" style={{ marginBottom: 6 }}>
          {tx("Days before a staff member's start date show as")} <strong>{tx("NS")}</strong> {tx("in the Attendance Register and are never counted as Absent.")}
        </div>
        <div className="grid-2">
          <select className="sel" value={startStaffId} onChange={(e) => setStartStaffId(e.target.value)}>
            {sa.people.map((b) => (
              <option key={b.id} value={b.id}>{displayName(b)}{b.attendanceStartsFrom ? " (" + b.attendanceStartsFrom + ")" : ""}</option>
            ))}
          </select>
          <input className="inp" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </div>
        <button className="btn outline full" style={{ marginTop: 8 }} onClick={saveStartDate}>{tx("Save Attendance Start Date")}</button>
        <div data-testid="attendance-start-bulk" style={{ marginTop: 10 }}>
          <label className="small" style={{ display: "flex", alignItems: "center", gap: 4, marginBottom: 6 }}>
            <input type="checkbox" data-testid="attendance-start-bulk-all-missing" checked={bulkAllMissing} onChange={(e) => setBulkAllMissing(e.target.checked)} /> {tx("All missing")}
          </label>
          {!bulkAllMissing && (
            <div data-testid="attendance-start-bulk-select" style={{ maxHeight: 140, overflowY: "auto", marginBottom: 6 }}>
              {sa.people.filter((p) => p.active !== false).map((b) => (
                <label key={b.id} className="small" style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  <input
                    type="checkbox"
                    checked={bulkStartIds.includes(b.id)}
                    onChange={(e) => setBulkStartIds((prev) => (e.target.checked ? [...prev, b.id] : prev.filter((id) => id !== b.id)))}
                  />
                  {displayName(b)}{b.attendanceStartsFrom ? " (" + b.attendanceStartsFrom + ")" : ""}
                </label>
              ))}
            </div>
          )}
          <button className="btn blue full" data-testid="attendance-start-bulk-btn" disabled={bulkStartBusy || (!bulkAllMissing && bulkStartIds.length === 0)} onClick={() => void applyBulkStartDates()}>
            {tx("Set from first clock-in (Bulk)")}
          </button>
          {bulkStartResult && <div className="small" data-testid="attendance-start-bulk-result" style={{ marginTop: 6 }}>{bulkStartResult}</div>}
        </div>
      </div>

      <div className="box" data-testid="clock-failure-log">
        <div className="row" style={{ marginBottom: 6 }}>
          <h3 className="h3" style={{ marginBottom: 0 }}>{tx("Clock Failure Log (")}{sa.clockFailures.length})</h3>
        </div>
        {sa.clockFailures.map((b) => (
          <div key={b.id} className="box soft small" style={{ marginBottom: 6 }}>
            <strong>{shownStaffName(b.staffName)}</strong> ({tx(b.dept || "")}) · {b.at} · {b.action || "—"} · {b.distanceM == null ? "—" : b.distanceM + "m"} — {b.reason}
          </div>
        ))}
      </div>

      {/* D1 Database Backup Snapshot */}
      <div className="box">
        <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
          <div>
            <h3 className="h3" style={{ marginBottom: 2 }}>{tx("D1 Database Backup Snapshot")}</h3>
            <div className="small">{sa.lastBackupAt ? "" + tx("Last backup triggered at") + " " + sa.lastBackupAt : tx("Download a full JSON snapshot backup with timestamp & audit trail.")}</div>
          </div>
          <button className="btn blue sm" onClick={triggerD1Backup}>{tx("Trigger D1 Backup")}</button>
        </div>
      </div>
    </div>
  );
}

