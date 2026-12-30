import { tx } from "../i18nV33";
import { isHkAssignableStaff, isHkAssignablePerson } from "../allocation";
import React, { useEffect, useState } from "react";
import { AppState, nowTime } from "../data";
import { apiGetOccupancyForecast, isLiveServerMode, type OccupancyForecastDay } from "../apiClient";
import { klDateOffset } from "../staffData";
import { DutyTask, StaffProfile, displayName, shownStaffName } from "../types";
import { StaffAppState, OtReq, canCreateOt as canCreateOtRule, isEffectiveHm, isDateInLockedPeriod, nowShortTime, parseKlMs } from "../staffData";
import { Icon } from "../icons";
import { attendantStatus, currentRoomOf } from "../allocation";
import { removeDuty, saveDuty } from "../hkLive";
import { DEFAULT_PUBLIC_DUTIES } from "../liveAdapter";
import { PhotoCaptureButton } from "../components/PhotoCaptureButton";
import { ClockInGateCard } from "./ClockInGate";
import type { ShiftPunchResult } from "./AttendanceScreens";

interface Props {
  state: AppState;
  setState: React.Dispatch<React.SetStateAction<AppState>>;
  staff: StaffProfile;
  onToast: (msg: string) => void;
  onLaunchEl?: (staffName: string) => void;
  sa?: StaffAppState;
  setSa?: React.Dispatch<React.SetStateAction<StaffAppState>>;
  clockedIn?: boolean;
  onClockIn?: () => Promise<ShiftPunchResult>;
}

export function ShiftBuilderScreen({ state, setState, staff, onToast, onLaunchEl, sa, setSa }: Props) {
  const [tab, setTab] = useState<"draft" | "leave">("draft");
  const [confirmed, setConfirmed] = useState(false);
  const [selectedOt, setSelectedOt] = useState<string[]>([]);
  const [elName, setElName] = useState(() => state.hkShiftInfo?.staff[0]?.name || state.hkAttendants[0]?.name || "");
  const [otCreated, setOtCreated] = useState<{ who: string; by: string; status: string }[]>([]);
  const isHm = sa ? isEffectiveHm(staff.role, sa) : staff.role === "hm";
  const canCreateOt = sa ? canCreateOtRule(staff.role, sa) : (staff.role === "hod" || staff.role === "hm");

  // Leave Advisor inputs
  const [leaveStaff, setLeaveStaff] = useState(() => state.hkShiftInfo?.staff[0]?.name || state.hkAttendants[0]?.name || "");
  const [leaveOccupancy, setLeaveOccupancy] = useState<"normal" | "high">("high");
  const [managerOverride, setManagerOverride] = useState(false);
  const [planDate, setPlanDate] = useState(() => (isLiveServerMode() ? klDateOffset(0) : "2026-12-20"));

  // Live eZee occupancy forecast: re-check the version hash when Shift Builder opens (304 keeps the cached copy).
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

  const liveMode = isLiveServerMode();
  const cap = state.settings.maxRoomsPerAttendant;
  const stayoversDaily = state.settings.stayoverSchedule === "daily";

  // Live mode: on-shift HK staff come from myoa-db (shift-staff endpoint); never demo names.
  const dbShiftStaff = (state.hkShiftInfo?.staff || []).filter((s) => s.onShift !== false && isHkAssignableStaff(s)).map((s) => s.name);
  const hkStaffNames = liveMode
    ? dbShiftStaff
    : (state.hkShiftInfo ? state.hkShiftInfo.staff.filter((s) => isHkAssignableStaff(s)).map((s) => s.name) : state.hkAttendants.filter((a) => isHkAssignableStaff(a)).map((a) => a.name));

  // Rooms per floor from eZee (Floor 1 → 8) filtered by Standard HK Practice stayover schedule
  const previewFloorData = [
    { floor: 1, checkouts: 4, stayovers: 3, onRequest: 1 },
    { floor: 2, checkouts: 8, stayovers: 6, onRequest: 2 },
    { floor: 3, checkouts: 9, stayovers: 7, onRequest: 2 },
    { floor: 4, checkouts: 8, stayovers: 6, onRequest: 1 },
    { floor: 5, checkouts: 7, stayovers: 5, onRequest: 2 },
    { floor: 6, checkouts: 6, stayovers: 5, onRequest: 1 },
    { floor: 7, checkouts: 5, stayovers: 4, onRequest: 2 },
    { floor: 8, checkouts: 4, stayovers: 3, onRequest: 1 },
  ];
  const liveFloorNumbers = Array.from(new Set([...[1, 2, 3, 4, 5, 6, 7, 8], ...state.rooms.map((r) => r.floor)])).sort((a, b) => a - b);
  const liveFloorData = liveFloorNumbers.map((floor) => {
    const onFloor = state.rooms.filter((r) => r.floor === floor && r.status !== "Blocked");
    const checkouts = onFloor.filter((r) => r.kind === "Checkout" && r.checkoutTarget !== false).length;
    const stayovers = onFloor.filter((r) => r.kind === "Stayover").length;
    const onRequest = onFloor.filter((r) => r.kind === "Stayover" && r.guestRequestStayover).length;
    return { floor, checkouts, stayovers, onRequest };
  });
  const floorData = (liveMode ? liveFloorData : previewFloorData).map((f) => ({
    ...f,
    toClean: stayoversDaily ? f.checkouts + f.stayovers : f.checkouts + f.onRequest,
  }));

  const totalRooms = floorData.reduce((t, f) => t + f.toClean, 0);
  const today = isLiveServerMode() ? klDateOffset(0) : "2026-12-20";
  // HTML-4: Derive available HK attendants live from sa.roster + sa.people (excluding kind === "leave" | "off" and Leave/EL/Off status)
  const hkPeople = sa
    ? sa.people.filter((p) => isHkAssignablePerson(p))
    : [];
  // INT-2 + INT-20: Strictly day-shift attendants (role === "attendant" || role === "other"), NEVER hod/supervisor/night_hk; include Off-day staff who have Approved OT today!
  const liveAvailableHk = sa
    ? hkPeople
        .filter((p) => {
          if (!p.active || p.shiftType === "night") return false;
          if (p.resignDate && today > p.resignDate) return false;
          if (p.role !== "attendant" && p.role !== "other") return false;
          if (p.status === "Leave" || p.status === "Emergency Leave") return false;
          const todayRow = (sa.roster[p.id] || []).find((d) => d.date === today);
          // Draft isolation: unpublished Draft roster changes NEVER leak into live Shift Builder
          const effKind = todayRow ? (todayRow.draft ? (todayRow.publishedKind || "work") : todayRow.kind) : undefined;
          if (effKind === "leave") return false;
          const hasApprovedOtToday = sa.ots.some((o) => o.staffId === p.id && o.date === today && o.status === "approved" && !o.registerVoid);
          if ((p.status === "Off" || effKind === "off") && !hasApprovedOtToday) return false;
          return true;
        })
        .map((p) => displayName(p))
    : (state.hkShiftInfo ? state.hkShiftInfo.staff.filter((s) => isHkAssignableStaff(s)).map((s) => s.name) : state.hkAttendants.filter((a) => isHkAssignableStaff(a)).map((a) => a.name));
  const names = liveMode ? dbShiftStaff : liveAvailableHk;
  const maxLoad = names.length ? Math.ceil(totalRooms / names.length) : totalRooms;
  const overCapacity = maxLoad > cap;

  const otNeeded = Math.max(1, Math.ceil((totalRooms - names.length * cap) / cap));
  const otGroups = liveMode
    ? [
        { group: "On duty", people: dbShiftStaff.map((n) => shownStaffName(n) + " (On duty)") },
        {
          group: "Off duty",
          people: (sa?.people || [])
            .filter((p) => isHkAssignablePerson(p, today) && p.active && !dbShiftStaff.includes(displayName(p)) && !dbShiftStaff.includes(p.name) && p.status !== "Leave" && p.status !== "Emergency Leave")
            .map((p) => displayName(p) + " (Off duty)"),
        },
        {
          group: "On leave (blocked from OT)",
          people: (sa?.people || [])
            .filter((p) => isHkAssignablePerson(p, today) && (p.status === "Leave" || p.status === "Emergency Leave"))
            .map((p) => displayName(p) + " (" + p.status + ")"),
        },
      ]
    : sa
    ? [
        {
          group: "On duty",
          people: hkPeople.filter((p) => p.status === "Present" || p.status === "Late").map((p) => displayName(p) + " (On duty)"),
        },
        {
          group: "Off duty",
          people: hkPeople.filter((p) => p.status === "Off" || p.status === "Not in yet").map((p) => displayName(p) + " (Off duty)"),
        },
        {
          group: "On leave (blocked from OT)",
          people: hkPeople.filter((p) => p.status === "Leave" || p.status === "Emergency Leave").map((p) => displayName(p) + " (" + p.status + ")"),
        },
      ]
    : [
        { group: "On duty", people: ["Siti (On duty)", "Mina (On duty)", "Rani (On duty)", "Yuva (Night HK — On duty)"] },
        { group: "Off duty", people: ["Aisyah (Off duty)", "Lina (Off duty)"] },
        { group: "On leave (blocked from OT)", people: ["Dewi (On leave)"] },
      ];

  const toggleOt = (person: string) => {
    setSelectedOt((prev) => (prev.includes(person) ? prev.filter((x) => x !== person) : [...prev, person]));
  };

  // Leave advisor math
  const liveForecast: OccupancyForecastDay[] = Array.isArray(state.occupancyForecast) ? state.occupancyForecast : [];
  const planForecast = liveMode ? liveForecast.find((f) => f.date === planDate) : undefined;
  const planIsToday = planDate === today;
  const planHasCheckouts = !!planForecast && planForecast.checkouts !== null && planForecast.checkouts !== undefined;
  const forecastRoomsToClean = planHasCheckouts && planForecast ? (planForecast.checkouts ?? 0) + (stayoversDaily && planForecast.stayovers !== null && planForecast.stayovers !== undefined ? planForecast.stayovers : 0) : 0;
  // M060/M061: Future dates without checkout data show occupancy risk (never today's workload); 0 remaining staff NEVER produces SUGGESTED YES
  const futureDataUnavailable = liveMode && !planIsToday && !planHasCheckouts;
  const leaveTotalRooms = liveMode ? (planHasCheckouts ? forecastRoomsToClean : planIsToday ? totalRooms : (planForecast?.occupiedRooms ?? 0)) : leaveOccupancy === "high" ? 44 : 28;
  const remainingStaff = liveMode ? Math.max(0, dbShiftStaff.filter((n) => n !== leaveStaff).length) : 2;
  const roomsEachIfApproved = remainingStaff > 0 ? Math.ceil(leaveTotalRooms / remainingStaff) : leaveTotalRooms;
  const leaveSuggestedYes = remainingStaff > 0 && !futureDataUnavailable && roomsEachIfApproved <= cap;


  return (
    <div>
      <div className="seg">
        <button className={tab === "draft" ? "active" : ""} onClick={ () => setTab("draft")}>
          {tx("Shift Capacity & Emergency Leave")}
        </button>
        <button className={tab === "leave" ? "active" : ""} onClick={ () => setTab("leave")}>
          {tx("Leave Request Advisor")}
        </button>
      </div>

      {tab === "draft" && (
        <div>
          <div className="box soft row">
            <span className="small"><b>{tx("Next-day roster alarm status")}</b></span>
            <span className={state.settings.rosterStatus === "confirmed" ? "pill p-green" : state.settings.rosterStatus === "alarm9pm" ? "pill p-amber" : "pill p-red"}>
              {state.settings.rosterStatus === "confirmed" ? tx("Roster confirmed before 9:00 PM") : state.settings.rosterStatus === "alarm9pm" ? tx("9:00 PM alarm · HK Manager alerted") : tx("10:00 PM escalation · Hotel Manager alerted")}
            </span>
          </div>
          <div className="box soft">
            <div className="row">
              <div>
                <strong>{tx("eZee Rooms Auto-Loaded ·")} {totalRooms} {tx("rooms to clean (Floor 1 → 8)")}</strong>
                <div className="small">
                  {tx("Standard HK Practice:")} <strong>{stayoversDaily ? tx("Stayovers daily") : tx("Stayovers on guest request")} {tx("· VD Room on check-out")}</strong> {tx("· Settings capacity cap:")} <strong>{cap} {tx("rooms/attendant")}</strong> {tx("· Auto carry-forward enabled.")}
                </div>
              </div>
              <div className="row-start" style={{ flexWrap: "wrap" }}>
                <select className="sel" style={{ maxWidth: 210 }} value={elName} onChange={(e) => setElName(e.target.value)} aria-label={tx("Emergency Leave staff")}>
                  {hkStaffNames.map((n) => <option key={n} value={n}>{shownStaffName(n)} {tx("(HK)")}</option>)}
                </select>
                {onLaunchEl && (
                  <button className="btn blue sm" onClick={ () => onLaunchEl(elName)}>
                    {tx("Open EL Workflow (Pre / Mid-Shift) →")}
                  </button>
)}
              </div>
            </div>
          </div>

          <div className="floor-strip" style={{ marginBottom: 14 }}>
            {floorData.map((f) => (
              <div key={f.floor} className="kpi-card floor-kpi">
                <div className="kpi-label">{tx("Floor")} {f.floor}</div>
                <div className="kpi-num">{f.toClean}</div>
                <div className="small">{f.checkouts} {tx("CO ·")} {stayoversDaily ? f.stayovers + " " + tx("Stay") : f.onRequest + " " + tx("Req")}</div>
              </div>
))}
          </div>

          <div className="box">
            <div className="row" style={{ marginBottom: 6 }}>
              <h3 className="h3" style={{ marginBottom: 0 }}>{tx("Dynamic Room Dispatch")}</h3>
              <span className={`pill ${overCapacity ? "p-red" : "p-green"}`}>
                {tx("Avg")} {maxLoad} / {cap} {tx("cap")}
              </span>
            </div>
            <div className="small" style={{ marginBottom: 8 }}>
              {tx("Rooms are not divided in advance. Each checkout is assigned to the first available attendant, preferring the lowest workload and then the nearest floor.")} {names.length} {tx("attendant(s) on duty.")}
            </div>
            <div data-testid="shift-dispatch-team">
              {names.map((n) => {
                const a = state.hkAttendants.find((x) => x.name === n);
                const status = a ? attendantStatus(state, a) : "Not Clocked In";
                const room = a ? currentRoomOf(state, a) : undefined;
                const today = state.rooms.filter((r) => r.assignedTo === n && r.status !== "Blocked" && !r.waitingCheckout).length;
                return (
                  <div key={n} className="row" style={{ padding: "10px 0", borderBottom: "1px solid #edf3fb", flexWrap: "wrap", gap: 6 }}>
                    <div>
                      <strong>{shownStaffName(n)} {tx("(HK Attendant)")}</strong>
                      <div className="small">{room ? "" + tx("Current room") + " " + room.number + " " + tx("· Floor") + " " + room.floor : tx("No current room")} · {today} {tx("room(s) today")}</div>
                    </div>
                    <span className={"pill " + (status === "Available" ? "p-green" : status === "Busy" ? "p-blue" : "p-grey")}>{status}</span>
                  </div>
                );
              })}
            </div>

            {overCapacity && (
              <div className="box amber" style={{ marginTop: 12 }}>
                <strong>{tx("Over Settings Capacity (")}{maxLoad} {">"} {cap} {tx("rooms/attendant) — Overtime Suggested")}</strong>
                <div className="small" style={{ marginBottom: 10 }}>
                  {tx("Select")} {otNeeded} {tx("staff for Overtime (OT) to cover the excess")} {Math.max(0, totalRooms - names.length * cap)} {tx("room(s):")}
                </div>
                {otGroups.map((g) => (
                  <div key={g.group} style={{ marginBottom: 8 }}>
                    <div className="small" style={{ fontWeight: 800, marginBottom: 4 }}>{g.group}</div>
                    <div className="row-start">
                      {g.people.map((p) => (
                        <button
                          key={p}
                          className={`btn sm ${selectedOt.includes(p) ? "blue" : "grey"}`}
                          onClick={ () => toggleOt(p)}
                        >
                          {selectedOt.includes(p) ? "✓ " : ""}{p}
                        </button>
))}
                    </div>
                  </div>
))}
                <div style={{ marginTop: 8 }}>
                  {canCreateOt ? (
                    <button className="btn blue sm" disabled={selectedOt.length === 0} onClick={ () => {
                      if (sa && isDateInLockedPeriod(today, today, sa.monthLock)) {
                        onToast("Month Lock active (" + sa.monthLock.period + "): cannot create OT on " + today);
                        return;
                      }
                      const byHm = isHm;
                      const created: OtReq[] = [];
                      const blocked: string[] = [];
                      const nowMs = Date.now();
                      const t = nowShortTime();
                      selectedOt.forEach((label, idx) => {
                        const baseName = label.split(" (")[0].trim();
                        const person = sa?.people.find((p) => displayName(p) === baseName);
                        const onLeave = person && sa && (
                          person.status === "Leave" || person.status === "Emergency Leave" ||
                          sa.leaves.some((l) => l.staffId === person.id && l.status === "Approved" && l.from <= today && l.to >= today) ||
                          (sa.roster[person.id] || []).some((d) => d.date === today && (d.draft ? d.publishedKind === "leave" : d.kind === "leave"))
);
                        if (onLeave) {
                          blocked.push(baseName);
                          return;
                        }
                        created.push({
                          id: "ot-sb-" + (nowMs + idx),
                          staffId: person?.id || "att-hk-" + baseName.toLowerCase(),
                          name: baseName,
                          dept: person?.dept || "Housekeeping",
                          date: today,
                          start: "17:00",
                          end: "19:00",
                          hours: 2,
                          reason: "Shift Builder overflow coverage (" + totalRooms + " rooms)",
                          source: "Shift Builder",
                          createdBy: staff.shortLabel,
                          createdByRole: byHm ? "hm" : "hod",
                          createdAtMs: nowMs,
                          startMs: parseKlMs(today, "17:00"),
                          status: byHm ? "approved" : "pending_manager",
                          hmAutoApproveAtMs: byHm ? null : nowMs + 4 * 3600000,
                          hmAutoApproved: false,
                          hmAck: byHm ? "acknowledged" : null,
                          hmBy: byHm ? staff.shortLabel : undefined,
                          hmAt: byHm ? t : undefined,
                        });
                      });
                      if (blocked.length > 0) {
                        onToast("Blocked: " + blocked.join(", ") + " on approved Leave/EL today — excluded from OT.");
                      }
                      if (created.length === 0) return;
                      if (setSa) {
                        setSa((prev) => ({
                          ...prev,
                          ots: [...created, ...prev.ots],
                          auditLogs: [
                            ...created.map((r) => ({
                              id: "au-sb-" + r.id,
                              module: "OT" as const,
                              action: "Shift Builder OT Created (" + r.status + ")",
                              detail: r.name + " " + r.start + "–" + r.end + " (" + r.hours + "h) · synced to Attendance OT Tab",
                              by: displayName(staff),
                              dept: staff.dept,
                              at: t,
                            })),
                            ...prev.auditLogs,
                          ],
                        }));
                      }
                      setOtCreated((prev) => [
                        ...created.map((r) => ({
                          who: r.name,
                          by: staff.shortLabel,
                          status: r.status === "approved" ? "Approved (synced to Attendance OT)" : "Pending HM · auto-approves in 4h (synced to Attendance OT)",
                        })),
                        ...prev,
                      ]);
                      setSelectedOt([]);
                      onToast("Synced " + created.length + " OT record(s) to Attendance OT Tab by " + staff.shortLabel);
                    }}>{tx("Add Overtime (")}{selectedOt.length})</button>
) : (
                    <div className="small">{tx("Only HOD / Manager and Hotel Manager can create Overtime (Attendance v32 rule). You can still assign overflow rooms manually.")}</div>
)}
                  {otCreated.map((o, i) => (
                    <div key={i} className="small" style={{ marginTop: 4 }}>{tx("OT ·")} <b>{o.who}</b> {tx("· created by")} {o.by} · <span className={o.status.startsWith("Approved") ? "pill p-green" : "pill p-amber"}>{tx(o.status)}</span></div>
))}
                </div>
              </div>
)}

            <button
              className={`btn full ${confirmed ? "green" : "blue"}`}
              style={{ marginTop: 12 }}
              onClick={ () => {
                setConfirmed(true);
                setState((prev) => ({ ...prev, settings: { ...prev.settings, rosterStatus: "confirmed" } }));
                onToast(`Shift roster confirmed by ${staff.shortLabel} — synced to Night Preparations`);
              }}
            >
              {confirmed ? "✓ " + tx("Confirmed by") + " " + staff.shortLabel + " " + tx("(Synced to Night HK)") : tx("Confirm Shift & Notify Night HK")}
            </button>
          </div>
        </div>
)}

      {tab === "leave" && (
        <div className="box">
          <h3 className="h3">{tx("Occupancy-Based Leave Request Advisor")}</h3>
          <div className="grid-2" style={{ marginBottom: 12 }}>
            <div>
              <label className="small" style={{ fontWeight: 700 }}>{tx("Staff Requesting Leave")}</label>
              <select className="sel" style={{ marginTop: 4 }} value={leaveStaff} onChange={(e) => setLeaveStaff(e.target.value)}>
                {(liveMode ? hkStaffNames : ["Siti (HK Attendant)", "Mina (HK Attendant)", "Rani (HK Attendant)"]).map((n) => <option key={n} value={n}>{shownStaffName(n)}</option>)}
              </select>
            </div>
            <div>
              <label className="small" style={{ fontWeight: 700 }}>{tx("eZee Forecast Occupancy for Requested Date")}</label>
              {liveMode ? (
                <div style={{ marginTop: 4 }}>
                  <input className="inp" type="date" aria-label={tx("Planning date")} data-testid="shift-plan-date" value={planDate} min={today} onChange={(e) => { if (e.target.value) { setPlanDate(e.target.value); setManagerOverride(false); } }} />
                  <div className="small" style={{ marginTop: 4 }} data-testid="live-room-load">
                    {planForecast ? (
                      <>{tx("Live eZee forecast")} {planDate}: <strong>{planForecast.occupancyPct}{tx("% occupancy")}</strong> · <strong>{planForecast.occupiedRooms}</strong> {tx("occupied")}{planForecast.checkouts !== null && planForecast.checkouts !== undefined ? <> · <strong>{planForecast.checkouts}</strong> {tx("CO")}</> : null}{planForecast.stayovers !== null && planForecast.stayovers !== undefined ? <> · <strong>{planForecast.stayovers}</strong> {tx("stayovers")}</> : null} {tx("· Load:")} <strong>{planForecast.load}</strong> · <strong>{dbShiftStaff.length}</strong> {tx("on-shift HK staff")}{planIsToday ? " " + tx("· Live room load today:") + " " + totalRooms + " " + tx("rooms") + "" : ""}</>
                    ) : (
                      <>{planIsToday ? tx("Live room load today") : "" + tx("Live room load today (no eZee forecast for") + " " + planDate + " " + tx("yet)") + ""}: <strong>{leaveTotalRooms} {tx("rooms")}</strong> · <strong>{dbShiftStaff.length}</strong> {tx("on-shift HK staff")}</>
                    )}
                  </div>
                </div>
              ) : (
              <div className="row-start" style={{ marginTop: 4 }}>
                <button className={`btn sm ${leaveOccupancy === "normal" ? "blue" : "grey"}`} onClick={ () => { setLeaveOccupancy("normal"); setManagerOverride(false); }}>
                  {tx("Normal (28 rooms)")}
                </button>
                <button className={`btn sm ${leaveOccupancy === "high" ? "blue" : "grey"}`} onClick={ () => { setLeaveOccupancy("high"); setManagerOverride(false); }}>
                  {tx("Peak Weekend (44 rooms)")}
                </button>
              </div>
              )}
            </div>
          </div>

          <div className={`box ${leaveSuggestedYes ? "green" : "red"}`}>
            <div className="row">
              <div>
                <strong style={{ fontSize: 17 }}>
                  {tx("Recommendation:")} {leaveSuggestedYes ? tx("SUGGESTED YES") : remainingStaff <= 0 ? tx("SUGGESTED NO (0 Remaining Attendants)") : futureDataUnavailable ? tx("OCCUPANCY RISK ONLY (Checkout Forecast Unavailable)") : tx("SUGGESTED NO (Over Capacity)")}
                </strong>
                <div className="small" style={{ marginTop: 4 }}>
                  {leaveTotalRooms} {liveMode ? (planHasCheckouts && !planIsToday ? "" + tx("forecasted rooms to clean on") + " " + planDate : tx("rooms to clean today")) : tx("forecasted rooms")} ÷ {remainingStaff} {tx("remaining attendants =")} <strong>{remainingStaff > 0 ? roomsEachIfApproved + " " + tx("rooms each") + "" : "—"}</strong> {tx("(Settings cap:")} {cap}{tx("). Rooms are shared dynamically across the remaining attendants.")}
                </div>
              </div>
              {!leaveSuggestedYes && (
                <button className="btn amber sm" onClick={ () => setManagerOverride((v) => !v)}>
                  {managerOverride ? tx("Hide Manager Override") : tx("Approve Anyway (Override)")}
                </button>
)}
            </div>

            {!leaveSuggestedYes && managerOverride && (
              <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid rgba(0,0,0,0.1)" }}>
                <strong>{tx("Required Mitigation if Approved:")}</strong>
                <ul className="small" style={{ margin: "6px 0 10px 18px", color: "#0b1730" }}>
                  <li>{tx("Assign Overtime (OT) to cover")} {Math.max(0, leaveTotalRooms - remainingStaff * cap)} {tx("excess rooms, OR")}</li>
                  <li>{tx("Swap an off-day staff member, OR temporarily switch stayovers to On-request.")}</li>
                </ul>
                {otGroups.map((g) => (
                  <div key={g.group} style={{ marginBottom: 6 }}>
                    <span className="small" style={{ fontWeight: 800, marginRight: 8 }}>{g.group}:</span>
                    {g.people.map((p) => (
                      <button
                        key={p}
                        className={`btn sm ${selectedOt.includes(p) ? "blue" : "grey"}`}
                        style={{ marginRight: 6, marginBottom: 4 }}
                        onClick={ () => toggleOt(p)}
                      >
                        {selectedOt.includes(p) ? "✓ " : ""}{p}
                      </button>
))}
                  </div>
))}
                <button
                  className="btn green sm"
                  style={{ marginTop: 8 }}
                  onClick={ () => onToast(liveMode ? `Advisory note logged (${selectedOt.length ? "suggested OT: " + selectedOt.join(", ") : "no OT selected"}) — finalize Leave in Leave Module and OT in Attendance OT Tab` : `Leave approved with OT (${selectedOt.join(", ")}) by ${staff.shortLabel}`)}
                >
                  {liveMode ? tx("Record Advisory Mitigation Note (Preview/Advisory)") : tx("Confirm Leave + Mitigation Plan")}
                </button>
              </div>
)}
          </div>
        </div>
)}
    </div>
);
}

function FloorDutyAssigner({ state, setState, staff, onToast }: Props) {
  const [name, setName] = useState("");
  const [floor, setFloor] = useState(1);
  const [who, setWho] = useState("");
  const people: Array<{ uid: string; name: string }> = state.hkAttendants.length ? state.hkAttendants.filter((a) => !a.night && isHkAssignableStaff(a)) : (state.hkShiftInfo?.staff ?? []).filter((s) => isHkAssignableStaff(s));
  const assignee = people.some((a) => a.name === who) ? who : people[0]?.name || "";
  return (
    <details className="box" data-testid="floor-duty-assigner">
      <summary style={{ fontWeight: 800, cursor: "pointer" }}>{tx("Assign Floor Cleaning Duties")}</summary>
      <div className="grid-2" style={{ gap: 8, marginTop: 8 }}>
        <input className="inp" aria-label={tx("Floor duty name")} placeholder={tx("Duty, e.g. Corridor vacuum")} value={name} onChange={(e) => setName(e.target.value)} />
        <select className="sel" aria-label={tx("Floor duty floor")} value={floor} onChange={(e) => setFloor(Number(e.target.value))}>
          {state.floorStores.map((s) => <option key={s.floor} value={s.floor}>{tx("Floor")} {s.floor}</option>)}
        </select>
        <select className="sel" aria-label={tx("Floor duty attendant")} value={assignee} onChange={(e) => setWho(e.target.value)}>
          {people.map((a) => <option key={a.uid} value={a.name}>{shownStaffName(a.name, a.uid)}</option>)}
        </select>
        <button className="btn blue sm" disabled={!name.trim() || !assignee} onClick={() => {
          saveDuty(setState, {
            id: "d-" + Date.now(), name: name.trim(), area: "Floor " + floor, assignedTo: assignee, assignedBy: staff.shortLabel,
            schedule: "Daily", roleGroup: "Floor attendant", steps: ["Inspect area before starting", "Complete cleaning / task", "Final quality check"],
            afterLabel: "After photo", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false,
          }, onToast);
          onToast(name.trim() + " on Floor " + floor + " assigned to " + assignee);
          setName("");
        }}>{tx("Assign Duty")}</button>
      </div>
      {state.otherDuties.map((d, i) => (
        <div key={d.id + i} className="row" style={{ gap: 6, marginTop: 8, flexWrap: "wrap" }}>
          <span className="small" style={{ flex: "1 1 140px", minWidth: 0 }}><strong>{d.name}</strong> · {d.area}</span>
          <select className="sel" style={{ maxWidth: 180 }} aria-label={"" + tx("Assignee for") + " " + d.name} value={d.assignedTo} onChange={(e) => saveDuty(setState, { ...d, assignedTo: e.target.value, assignedBy: staff.shortLabel }, onToast)}>
            <option value="">{tx("Unassigned")}</option>
            {d.assignedTo && !people.some((a) => a.name === d.assignedTo) && <option value={d.assignedTo}>{shownStaffName(d.assignedTo)}</option>}
            {people.map((a) => <option key={a.uid} value={a.name}>{shownStaffName(a.name, a.uid)}</option>)}
          </select>
          {!DEFAULT_PUBLIC_DUTIES.some((x) => x.id === d.id) && <button className="btn grey sm" onClick={() => removeDuty(setState, d.id, onToast)}>{tx("Remove")}</button>}
        </div>
      ))}
    </details>
  );
}



/** Full list of Other / Public Area Duties with assignee and Not Done / Started / Done + Start / Done controls. */
function PublicAreaDutiesList({ duties, setState, staff, onToast, canSeeAll, canUpdate }: {
  duties: DutyTask[];
  setState: React.Dispatch<React.SetStateAction<AppState>>;
  staff: StaffProfile;
  onToast: (msg: string) => void;
  canSeeAll: boolean;
  canUpdate: boolean;
}) {
  const me = displayName(staff);
  const setStatus = (d: DutyTask, status: "not_done" | "started" | "done") => {
    const t = nowTime();
    const next: DutyTask = status === "not_done"
      ? { ...d, started: false, startedAt: undefined, ended: false, endedAt: undefined, doneSteps: [] }
      : status === "started"
      ? { ...d, started: true, startedAt: d.startedAt || t, ended: false, endedAt: undefined }
      : { ...d, started: true, startedAt: d.startedAt || t, ended: true, endedAt: t, doneSteps: d.steps.map((_, i) => i) };
    saveDuty(setState, next, onToast);
    onToast(d.name + (status === "done" ? " marked Done" : status === "started" ? " Started" : " set to Not Done") + " by " + staff.shortLabel + " at " + t);
  };
  const done = duties.filter((d) => d.ended).length;
  return (
    <div className="box" data-testid="public-duties-list">
      <div className="row" style={{ marginBottom: 8 }}>
        <div>
          <h3 className="h3" style={{ marginBottom: 2 }}>{tx("Other / Public Area Duties")}</h3>
          <div className="small">{canSeeAll ? tx("All public area & shift duties") : tx("Your assigned duties and all public area duties")} · {duties.length} {tx("duties")}</div>
        </div>
        <span className="pill p-blue" data-testid="public-duties-count">{done} / {duties.length} {tx("done")}</span>
      </div>
      {duties.length === 0 && <div className="small">{tx("No public area duties are configured.")}</div>}
      {duties.map((d, idx) => {
        const st = d.ended ? "done" : d.started ? "started" : "not_done";
        const mine = !!d.assignedTo && (d.assignedTo === me || d.assignedTo === staff.nickname || d.assignedTo === staff.name);
        return (
          <div key={d.id} data-testid={"public-duty-" + d.id} className="check-row" style={{ alignItems: "flex-start", cursor: "default", flexWrap: "wrap" }}>
            <div className="check-box">{st === "done" && <Icon name="check" size={14} />}</div>
            <div style={{ flex: "1 1 200px", minWidth: 0 }}>
              <div style={{ fontWeight: 700 }}>{idx + 1}. {d.name}{mine ? " " + tx("· Assigned to you") + "" : ""}</div>
              <div className="small" style={{ marginTop: 2 }}>
                {d.area} · {d.schedule} · <strong data-testid={"public-duty-assignee-" + d.id}>{d.assignedTo ? shownStaffName(d.assignedTo) : tx("Unassigned")}</strong>
              </div>
              <div className="small" style={{ marginTop: 3 }}>
                <span className={"pill " + (st === "done" ? "p-green" : st === "started" ? "p-amber" : "p-grey")} data-testid={"public-duty-status-" + d.id}>
                  {st === "done" ? tx("Done") : st === "started" ? tx("Started") : tx("Not Done")}
                </span>
                {st === "started" && d.startedAt ? " " + tx("· Started") + " " + d.startedAt : ""}
                {st === "done" && d.endedAt ? " " + tx("· Done") + " " + d.endedAt : ""}
              </div>
              {canUpdate && (canSeeAll || mine || !d.assignedTo) && <div className="row-start" style={{ gap: 6, marginTop: 6, flexWrap: "wrap" }}>
                {st === "not_done" && <button type="button" className="btn blue sm" data-testid={"public-duty-start-" + d.id} onClick={() => setStatus(d, "started")}>{tx("Start")}</button>}
                {st !== "done" && <button type="button" className="btn green sm" data-testid={"public-duty-done-" + d.id} onClick={() => setStatus(d, "done")}>{tx("Done")}</button>}
                {st !== "not_done" && (canSeeAll || mine) && <button type="button" className="btn outline sm" data-testid={"public-duty-reset-" + d.id} onClick={() => setStatus(d, "not_done")}>{tx("Not Done")}</button>}
              </div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function OtherDutiesScreen(props: Props) {
  const { staff, clockedIn = true, onClockIn, sa } = props;
  if (!clockedIn && (staff.role === "attendant" || staff.role === "night_hk" || staff.role === "supervisor")) {
    return (
      <ClockInGateCard
        title={tx("Clock-In Required Before Other Duties")}
        detail={<>{tx("Start-of-Shift hard-block is enforced for")} {staff.shortLabel}{tx(". Clock in with Hotel GPS before logging Public Area / Other Duties.")}</>}
        onClockIn={onClockIn}
        sa={sa}
        staff={staff}
      />
    );
  }
  return <OtherDutiesBody {...props} />;
}

function OtherDutiesBody({ state, setState, staff, onToast, clockedIn = true }: Props) {
  const isAttendant = staff.role === "attendant" || staff.role === "night_hk";
  const me = displayName(staff);
  const live = isLiveServerMode();
  const canManage = staff.role === "supervisor" || staff.role === "hod" || staff.role === "hm" || staff.role === "admin" || staff.role === "superuser";
  // Live mode always lists every public area duty; preview attendants keep their own assigned duties.
  const visibleDuties = live
    ? (state.otherDuties.length ? state.otherDuties : DEFAULT_PUBLIC_DUTIES)
    : isAttendant
    ? state.otherDuties.filter((d) => d.assignedTo && (d.assignedTo === me || d.assignedTo === staff.nickname || d.assignedTo === staff.name))
    : state.otherDuties;
  const dutiesList = <PublicAreaDutiesList duties={visibleDuties} setState={setState} staff={staff} onToast={onToast} canSeeAll={canManage} canUpdate={!live || canManage || isAttendant} />;
  const [selectedId, setSelectedId] = useState<string>(visibleDuties[0]?.id || "");
  const duty = visibleDuties.find((d) => d.id === selectedId) || visibleDuties[0];
  const assigner = canManage && live ? <FloorDutyAssigner state={state} setState={setState} staff={staff} onToast={onToast} /> : null;
  if (!duty || (live && !canManage && !isAttendant)) {
    return (
      <div>
        {assigner}
        {dutiesList}
      </div>
    );
  }

  const updateDuty = (id: string, fn: (d: typeof duty) => typeof duty) => {
    if (isLiveServerMode()) { saveDuty(setState, fn(duty), onToast); return; }
    setState((prev) => ({
      ...prev,
      otherDuties: prev.otherDuties.map((d) => (d.id === id ? fn(d) : d)),
    }));
  };

  const allStepsDone = duty.steps.every((_, i) => duty.doneSteps.includes(i));
  const canEnd = duty.started && duty.beforePhoto && allStepsDone && duty.afterPhoto && !duty.ended;

  return (
    <div>
      {assigner}
      {dutiesList}
      <div className="box soft">
        <div className="row">
          <div>
            <strong>{tx("Duty Details (")}{visibleDuties.length})</strong>
            <div className="small">{tx("Select any duty below — Start, Before photo, checklist, After photo, and End with recorded duration.")}</div>
          </div>
          <span className="pill p-blue">{visibleDuties.filter((d) => d.ended).length} {tx("completed")}</span>
        </div>
      </div>

      {/* Duty Picker Pills */}
      <div className="row-start" style={{ marginBottom: 14 }}>
        {visibleDuties.map((d, idx) => (
          <button
            key={d.id}
            className={`btn sm ${d.id === duty.id ? "blue" : d.ended ? "green" : "grey"}`}
            onClick={ () => setSelectedId(d.id)}
          >
            {d.ended ? "✓ " : ""}{idx + 1}. {d.name}
          </button>
))}
      </div>

      {/* Active Duty Flow */}
      <div className="box">
        <div className="row" style={{ marginBottom: 8 }}>
          <div>
            <h3 className="h3" style={{ fontSize: 19, marginBottom: 2 }}>{duty.name}</h3>
            <div className="small">
              {tx("Area:")} <strong>{duty.area}</strong> {tx("· Schedule:")} <strong>{duty.schedule}</strong> {tx("· Assigned by")} <strong>{duty.assignedBy}</strong>
            </div>
          </div>
          <span className={`pill ${duty.ended ? "p-green" : duty.started ? "p-blue" : "p-grey"}`}>
            {duty.ended ? tx("Ended") + " (" + duty.durationMin + " " + tx("min") + ")" : duty.started ? tx("Started") + " " + duty.startedAt : tx("Not started")}
          </span>
        </div>

        <div className="row-start" style={{ marginTop: 10, marginBottom: 14 }}>
          {!duty.started ? (
            <button
              className="btn blue"
              onClick={ () => {
                const t = nowTime();
                updateDuty(duty.id, (x) => ({ ...x, started: true, startedAt: t }));
                onToast(`${duty.name} started by ${staff.shortLabel} at ${t}`);
              }}
            >
              {tx("Start Duty")}
            </button>
) : (
            <span className="pill p-green">{tx("Started ·")} {duty.startedAt}</span>
)}

          {duty.started && !duty.beforePhoto && (
            <PhotoCaptureButton
              slot={duty.id + ":before"}
              kind="DUTY_BEFORE"
              label={tx("Take Before Photo")}
              className="btn outline"
              onCaptured={(photo) => {
                updateDuty(duty.id, (x) => ({ ...x, beforePhoto: true, beforePhotoUrl: photo.dataUrl, beforePhotoKey: photo.attachmentKey }));
                onToast(`Before photo captured for ${duty.name}`);
              }}
              onError={(message) => onToast(message)}
            >
              <Icon name="camera" size={16} /> {tx("Take Before Photo")}
            </PhotoCaptureButton>
)}
          {duty.beforePhoto && (
            <span className="photo-pill"><Icon name="check" size={15} /> {tx("Before photo taken")}</span>
)}
          {duty.beforePhotoUrl && (
            <img src={duty.beforePhotoUrl} alt={tx("Captured photo")} style={{ maxWidth: 120, maxHeight: 90, borderRadius: 8, display: "block" }} />
)}
        </div>

        {/* Checklist */}
        <h3 className="h3">
          {tx("Checklist (")}{duty.doneSteps.length} / {duty.steps.length})
        </h3>
        {!duty.beforePhoto && (
          <div className="small" style={{ marginBottom: 8 }}>{tx("Start duty and take the Before photo to unlock checklist items.")}</div>
)}
        {duty.steps.map((st, idx) => {
          const checked = duty.doneSteps.includes(idx);
          const locked = !duty.beforePhoto || duty.ended;
          return (
            <div
              key={st}
              className={`check-row ${checked ? "done" : ""}`}
              style={{ opacity: locked && !checked ? 0.65 : 1, cursor: locked ? "default" : "pointer" }}
              onClick={ () => {
                if (locked) return;
                updateDuty(duty.id, (x) => ({
                  ...x,
                  doneSteps: checked ? x.doneSteps.filter((n) => n !== idx) : [...x.doneSteps, idx],
                }));
              }}
            >
              <div className="check-box">{checked && <Icon name="check" size={14} />}</div>
              <div style={{ fontWeight: 600 }}>{idx + 1}. {st}</div>
            </div>
          );
        })}
        {duty.started && !duty.ended && duty.beforePhoto && duty.doneSteps.length >= duty.steps.length && !duty.afterPhoto && (
          <div style={{ marginTop: 10 }}>
            <PhotoCaptureButton
              slot={duty.id + ":after"}
              kind="DUTY_AFTER"
              label={tx("Take After Photo")}
              className="btn outline full"
              onCaptured={(photo) => {
                updateDuty(duty.id, (x) => ({ ...x, afterPhoto: true, afterPhotoUrl: photo.dataUrl, afterPhotoKey: photo.attachmentKey }));
                onToast(`After photo captured for ${duty.name}`);
              }}
              onError={(message) => onToast(message)}
            >
              <Icon name="camera" size={16} /> {tx(duty.afterLabel || "Take After Photo")}
            </PhotoCaptureButton>
            <div className="small" style={{ marginTop: 6 }}>{tx("Take the After photo to complete this duty.")}</div>
          </div>
        )}
        {duty.afterPhoto && (
          <span className="photo-pill"><Icon name="check" size={15} /> {tx("After photo taken")}</span>
        )}
        {duty.afterPhotoUrl && (
          <img src={duty.afterPhotoUrl} alt={tx("Captured photo")} style={{ maxWidth: 120, maxHeight: 90, borderRadius: 8, marginTop: 6, display: "block" }} />
        )}
        {duty.started && !duty.ended && (
          <div style={{ marginTop: 10 }}>
            <button
              className="btn green full"
              disabled={!duty.beforePhoto || duty.doneSteps.length < duty.steps.length || !duty.afterPhoto}
              onClick={() => {
                if (!duty.afterPhoto) {
                  console.info("Complete duty skipped: after photo missing for " + duty.id);
                  onToast(tx("Take the After photo to complete this duty."));
                  return;
                }
                updateDuty(duty.id, (x) => ({ ...x, ended: true, endedAt: nowShortTime() }));
                onToast(`${duty.name} completed by ${staff.shortLabel}`);
              }}
            >
              {tx("Complete Duty")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
