import { tx } from "../i18nV33";
import { isHkAssignableStaff } from "../allocation";
import React, { useEffect, useMemo, useState } from "react";
import { AppState } from "../data";
import { RoomItem, StaffProfile, displayName, shownStaffName } from "../types";
import {
  attendantFor,
  attendantStatus,
  autoDispatch,
  floorStore,
  isAssignedTo,
  isClaimableRoom,
  isUnassigned,
  isWaitingCheckout,
  occupancyLabel,
  roomNeed,
  stockText,
} from "../allocation";
import { apiAssignRoomTask, isLiveServerMode } from "../apiClient";
import { runHkAction } from "../hkLive";
import { availableClean, dispatchRank, floorStoreName, roomIsStockReady, sumStock } from "../hkWorkflowCore";

type DispatchFilterTab = "floor" | "names" | "next";

const EXPECTED_MINUTES_BY_TYPE: Record<string, number> = {
  Standard: 30,
  Superior: 30,
  Deluxe: 35,
  Triple: 35,
  Family: 40,
  Suite: 45,
};

function defaultExpectedMin(room: RoomItem): number {
  return room.expectedDurationMin || EXPECTED_MINUTES_BY_TYPE[room.type] || 30;
}

function formatTimeMYT(ms: number): string {
  return new Date(ms).toLocaleTimeString("en-MY", {
    timeZone: "Asia/Kuala_Lumpur",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function parseDisplayTimeToday(label?: string): number | null {
  if (!label) return null;
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(label.trim());
  if (!m) return null;
  let hr = Number(m[1]) % 12;
  if (m[3].toUpperCase() === "PM") hr += 12;
  const min = Number(m[2]);
  const d = new Date();
  d.setHours(hr, min, 0, 0);
  return d.getTime();
}

function getCleaningTimerInfo(room: RoomItem, nowMs: number): {
  startedLabel: string;
  expectedFinishLabel: string;
  remainingLabel: string;
  overdue: boolean;
} {
  const durMin = defaultExpectedMin(room);
  const startMs =
    (room.startedAtIso ? Date.parse(room.startedAtIso) : NaN) ||
    parseDisplayTimeToday(room.startedAt) ||
    nowMs - Math.max(0, durMin - (room.remainingMin ?? 15)) * 60_000;
  const validStartMs = Number.isFinite(startMs) ? startMs : nowMs;
  const finishMs =
    (room.expectedFinishAtIso ? Date.parse(room.expectedFinishAtIso) : NaN) ||
    (room.expectedFinishAt ? parseDisplayTimeToday(room.expectedFinishAt) : null) ||
    validStartMs + durMin * 60_000;
  const validFinishMs = Number.isFinite(finishMs as number) ? (finishMs as number) : validStartMs + durMin * 60_000;

  const startedLabel = room.startedAt || formatTimeMYT(validStartMs);
  const expectedFinishLabel = room.expectedFinishAt || formatTimeMYT(validFinishMs);
  const remMin =
    room.expectedFinishAtIso || room.startedAtIso
      ? Math.round((validFinishMs - nowMs) / 60_000)
      : room.remainingMin !== undefined
      ? room.remainingMin
      : Math.round((validFinishMs - nowMs) / 60_000);
  const overdue = remMin < 0;
  const remainingLabel = overdue ? Math.abs(remMin) + "m overdue" : remMin + "m left";
  return { startedLabel, expectedFinishLabel, remainingLabel, overdue };
}

/**
 * Filter 1 rule: Show ONLY rooms that are going to check out (due-out / checkout / checked-out dirty/cleaning/inspected),
 * NOT stayovers, NOT occupied non-checkout rooms, NOT OOO/OOS blocked rooms.
 */
export function isCheckoutDispatchRoom(r: RoomItem): boolean {
  if (r.status === "Blocked") return false;
  if (r.checkoutTarget === true) return true;
  if (r.checkoutTarget === false) return false;
  if (r.waitingCheckout) return true;
  if (r.kind === "Stayover") return false;
  if (r.stayKind === "stayover" || r.stayKind === "arrival_checked_in" || r.stayKind === "blocked_ooo") return false;
  if (r.occupiedEzee && !r.waitingCheckout) return false;
  return r.kind === "Checkout";
}

type RoomStateLabel =
  | "Checkout Pending"
  | "Dirty / Waiting"
  | "Cleaning In Progress"
  | "Ready for Inspection"
  | "Completed";

type RoomStateMetaLabel = RoomStateLabel | "In-House" | "Out of Order";

const STATE_META: Record<RoomStateMetaLabel, { label: RoomStateMetaLabel; bg: string; border: string; text: string; dot: string }> = {
  "Checkout Pending": { label: "Checkout Pending", bg: "#fef3c7", border: "#f59e0b", text: "#92400e", dot: "#d97706" },
  "Dirty / Waiting": { label: "Dirty / Waiting", bg: "#fee2e2", border: "#ef4444", text: "#991b1b", dot: "#dc2626" },
  "Cleaning In Progress": { label: "Cleaning In Progress", bg: "#dbeafe", border: "#3b82f6", text: "#1e40af", dot: "#2563eb" },
  "Ready for Inspection": { label: "Ready for Inspection", bg: "#ede9fe", border: "#8b5cf6", text: "#5b21b6", dot: "#7c3aed" },
  "Completed": { label: "Completed", bg: "#dcfce7", border: "#22c55e", text: "#166534", dot: "#16a34a" },
  "In-House": { label: "In-House", bg: "#f1f5f9", border: "#cbd5e1", text: "#334155", dot: "#64748b" },
  "Out of Order": { label: "Out of Order", bg: "#f1f5f9", border: "#94a3b8", text: "#334155", dot: "#64748b" },
};

function isStayoverRoom(r: RoomItem): boolean {
  if (r.occupancyStatus) return r.occupancyStatus === "stayover" || (r.occupancyStatus === "occupied" && r.stayKind === "arrival_checked_in");
  return r.kind === "Stayover" || r.stayKind === "stayover" || r.stayKind === "arrival_checked_in";
}

/**
 * Checkout Pending: rooms due out today whose guest has NOT checked out yet.
 */
export function isCheckoutPendingRoom(r: RoomItem): boolean {
  if (r.status === "Blocked" || r.status === "Cleaning") return false;
  if (r.occupancyStatus) return r.occupancyStatus === "due_out";
  return !!r.waitingCheckout || r.stayKind === "due_out";
}

/** Guest has checked out: vacant / due-in (arrival after checkout) / checked-out rooms. */
function guestHasCheckedOut(r: RoomItem): boolean {
  if (isStayoverRoom(r)) return false;
  const occ = r.occupancyStatus || "";
  if (occ === "vacant" || occ === "due_in" || occ === "checkout") return r.stayKind !== "blocked_ooo";
  if (r.stayKind === "departed_today" || r.stayKind === "arrival_expected_after_checkout" || r.stayKind === "arrival_expected") return true;
  if (!occ) return r.kind === "Checkout" && r.checkoutTarget !== false;
  return false;
}

/** Dirty / Waiting: ONLY checked-out (VD) rooms, assigned or not, whose cleaning has not started. */
export function isDirtyWaitingRoom(r: RoomItem): boolean {
  if (r.status !== "Dirty" || isCheckoutPendingRoom(r)) return false;
  return guestHasCheckedOut(r);
}

/** Completed: inspected and completed cleaning jobs. */
function isCompletedRoom(r: RoomItem): boolean {
  return r.status === "Released" && (isCheckoutDispatchRoom(r) || !!(r.completedAtIso || r.finishedAt));
}

export function isRoomAssigned(r: RoomItem): boolean {
  return !!r.assignedToUid || (!!r.assignedTo && r.assignedTo !== "Unassigned");
}

function getRoomStateMeta(r: RoomItem): {
  label: RoomStateMetaLabel;
  bg: string;
  border: string;
  text: string;
  dot: string;
} {
  if (r.status === "Blocked") return STATE_META["Out of Order"];
  if (isCheckoutPendingRoom(r)) return STATE_META["Checkout Pending"];
  if (r.status === "Cleaning") return STATE_META["Cleaning In Progress"];
  if (r.status === "Ready for Inspection") return STATE_META["Ready for Inspection"];
  if (isCompletedRoom(r)) return STATE_META["Completed"];
  if (isDirtyWaitingRoom(r)) return STATE_META["Dirty / Waiting"];
  return STATE_META["In-House"];
}

function roomInStatus(r: RoomItem, label: RoomStateLabel): boolean {
  return getRoomStateMeta(r).label === label;
}

/** Minutes from cleaning start to finish, from ISO timestamps or the displayed MYT times. */
export function cleaningDurationMin(r: RoomItem): number | null {
  let start = r.startedAtIso ? Date.parse(r.startedAtIso) : NaN;
  let end = r.completedAtIso ? Date.parse(r.completedAtIso) : NaN;
  if (!Number.isFinite(start)) start = parseDisplayTimeToday(r.startedAt) ?? NaN;
  if (!Number.isFinite(end)) end = parseDisplayTimeToday(r.finishedAt) ?? NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const min = Math.round((end - start) / 60_000);
  return min >= 0 && min < 24 * 60 ? min : null;
}

export function RoomQueuePanel({
  state,
  setState,
  staff,
  onToast,
}: {
  state: AppState;
  setState: React.Dispatch<React.SetStateAction<AppState>>;
  staff: StaffProfile;
  onToast: (msg: string) => void;
}) {
  const liveMode = isLiveServerMode();
  const me = displayName(staff);
  const canDispatch =
    staff.role === "supervisor" ||
    staff.role === "hod" ||
    staff.role === "fo_hod" ||
    staff.role === "hm" ||
    staff.role === "admin" ||
    staff.role === "superuser";
  const isFoView = staff.role === "fo";
  const isAttendant = staff.role === "attendant" || staff.role === "night_hk";

  const [filterTab, setFilterTab] = useState<DispatchFilterTab>("floor");
  const [statusFilter, setStatusFilter] = useState<RoomStateLabel | null>(null);
  const [reassignRoomId, setReassignRoomId] = useState<string | null>(null);
  const [selectedAssignee, setSelectedAssignee] = useState<string>("");
  const [savingReassign, setSavingReassign] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  // Authoritative list of on-shift HK staff (never demo names in live mode)
  const hkStaffList = useMemo(() => {
    if (state.hkShiftInfo && state.hkShiftInfo.staff.length > 0) {
      return state.hkShiftInfo.staff.filter((s) => isHkAssignableStaff(s)).map((s) => ({
        uid: s.uid,
        name: s.name,
        shiftCode: s.shiftCode || "DAY",
        role: s.role,
      }));
    }
    if (liveMode) return [];
    return state.hkAttendants.filter((a) => isHkAssignableStaff(a)).map((a) => ({ uid: a.uid, name: a.name, shiftCode: "DAY", role: "staff" }));
  }, [state.hkShiftInfo, state.hkAttendants, liveMode]);

  const myAttendant = attendantFor(state, staff);
  const myStatus = myAttendant ? attendantStatus(state, myAttendant) : "Not Clocked In";
  const myRooms = state.rooms
    .filter((r) => isAssignedTo(r, staff) && !r.waitingCheckout && (r.status === "Cleaning" || r.status === "Dirty"))
    .sort((a, b) => (a.status === "Cleaning" ? -1 : 0) - (b.status === "Cleaning" ? -1 : 0) || (roomIsStockReady(availableClean(floorStore(state, a.floor)), roomNeed(a, state.settings)) ? 0 : 1) - (roomIsStockReady(availableClean(floorStore(state, b.floor)), roomNeed(b, state.settings)) ? 0 : 1) || dispatchRank(a) - dispatchRank(b) || a.number.localeCompare(b.number));
  const myNext = myRooms.find((r) => r.status === "Dirty" && roomIsStockReady(availableClean(floorStore(state, r.floor)), roomNeed(r, state.settings))) ?? myRooms.find((r) => r.status === "Dirty") ?? myRooms[0];
  const waiting = state.rooms.filter(isWaitingCheckout);
  const queue = state.rooms.filter((r) => isClaimableRoom(r, state.settings));

  // Filter 1 dataset: ONLY checkout rooms (never stayovers, never occupied non-checkout, never OOO)
  const checkoutRooms = useMemo(() => state.rooms.filter(isCheckoutDispatchRoom), [state.rooms]);
  // Status legend filter: a selected pill shows ONLY the rooms strictly in that status (VD rule).
  const visibleFloorRooms = useMemo(
    () =>
      statusFilter
        ? state.rooms.filter((r) => roomInStatus(r, statusFilter))
        : checkoutRooms,
    [statusFilter, state.rooms, checkoutRooms],
  );
  const floors = useMemo(
    () => Array.from(new Set(visibleFloorRooms.map((r) => r.floor))).sort((a, b) => a - b),
    [visibleFloorRooms],
  );

  // 3. Next Assigned Rooms: ONLY pending checkout rooms (VD, not started) that ARE assigned, with their attendant.
  const assignedPendingCheckouts = useMemo(
    () =>
      state.rooms
        .filter((r) => isDirtyWaitingRoom(r) && isRoomAssigned(r))
        .sort((a, b) => dispatchRank(a) - dispatchRank(b) || a.number.localeCompare(b.number)),
    [state.rooms],
  );
  const unassignedPendingCheckoutCount = useMemo(
    () => state.rooms.filter((r) => isDirtyWaitingRoom(r) && !isRoomAssigned(r)).length,
    [state.rooms],
  );

  const applyAssign = async (
    room: RoomItem,
    targetName: string,
    targetUid?: string | null,
    action: "assign" | "start" = "assign",
  ) => {
    const cleanName = targetName && targetName !== "Unassigned" ? targetName : "Unassigned";
    const nowIso = new Date().toISOString();
    const durMin = defaultExpectedMin(room);
    const expIso = new Date(Date.now() + durMin * 60_000).toISOString();

    if (liveMode) {
      try {
        await apiAssignRoomTask(room.number, {
          assigneeUid: cleanName === "Unassigned" ? null : targetUid ?? undefined,
          assigneeName: cleanName === "Unassigned" ? null : cleanName,
          action,
          expectedMinutes: durMin,
        });
      } catch (err) {
        onToast("Failed to save assignment: " + (err instanceof Error ? err.message : "server error"));
        return false;
      }
    }

    setState((prev) => ({
      ...prev,
      rooms: prev.rooms.map((r) => {
        if (r.id !== room.id) return r;
        if (action === "start") {
          return {
            ...r,
            assignedTo: cleanName,
            assignedToUid: targetUid === cleanName ? undefined : targetUid ?? r.assignedToUid,
            status: "Cleaning" as const,
            startedAt: r.startedAt || formatTimeMYT(Date.now()),
            startedAtIso: r.startedAtIso || nowIso,
            expectedFinishAt: r.expectedFinishAt || formatTimeMYT(Date.parse(expIso)),
            expectedFinishAtIso: r.expectedFinishAtIso || expIso,
            remainingMin: durMin,
          };
        }
        return {
          ...r,
          assignedTo: cleanName,
          assignedToUid: cleanName === "Unassigned" || targetUid === cleanName ? undefined : targetUid ?? undefined,
          dispatchReason: "Assigned by " + me,
        };
      }),
    }));
    onToast(
      action === "start"
        ? "Room " + room.number + " cleaning started by " + cleanName + " (Est. " + durMin + "m)"
        : "Room " + room.number + " reassigned to " + cleanName,
    );
    return true;
  };

  const markCheckedOut = (roomId: string) => {
    const room = state.rooms.find((r) => r.id === roomId);
    if (!room) return;
    const apply = (prev: AppState): AppState => autoDispatch({
      ...prev,
      rooms: prev.rooms.map((r) =>
        r.id === roomId
          ? {
              ...r,
              waitingCheckout: false,
              checkoutTarget: true,
              occupancyStatus: "checkout",
              status: "Dirty" as const,
              stockDeducted: false,
              assignedTo: "",
              assignedToUid: undefined,
              queuedAt: new Date().toISOString(),
              cleaningJobId: "job-" + Date.now(),
              stayId: "stay-" + r.number + "-" + Date.now(),
            }
          : r,
      ),
    }, [roomId]);
    const after = apply(state).rooms.find((r) => r.id === roomId);
    setState(apply);
    onToast(after && !isUnassigned(after)
      ? "Room " + room.number + " checked out and auto-assigned to " + after.assignedTo
      : "Room " + room.number + " checked out and waiting for the next available attendant");
  };

  const openReassignModal = (room: RoomItem) => {
    if (!canDispatch) return;
    setReassignRoomId(room.id);
    setSelectedAssignee(room.assignedTo && room.assignedTo !== "Unassigned" ? room.assignedTo : "");
  };

  const autoAssignAllFree = async () => {
    if (liveMode) {
      const res = await runHkAction(setState, (s) => s, { action: "dispatch" }, onToast);
      const n = Array.isArray(res?.assigned) ? res!.assigned.length : 0;
      onToast(n ? "Auto-assigned " + n + " room(s) to available staff." : "No waiting rooms or available staff right now.");
      return;
    }
    const before = state.rooms.filter((r) => isUnassigned(r)).length;
    const after = autoDispatch(state).rooms.filter((r) => isUnassigned(r)).length;
    setState((s) => autoDispatch(s));
    const n = before - after;
    onToast(n ? "Auto-assigned " + n + " room(s) to available staff." : "No waiting rooms or available staff right now.");
  };

  const reassignRoom = reassignRoomId ? state.rooms.find((r) => r.id === reassignRoomId) || null : null;

  return (
    <div>
      {isAttendant && (
        <div className="box soft" data-testid="attendant-dispatch-panel">
          <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
            <strong>{tx("Live Room Queue")}</strong>
            <span className={"pill " + (myStatus === "Available" ? "p-green" : myStatus === "Busy" ? "p-blue" : "p-grey")} data-testid="attendant-dispatch-status">{myStatus}</span>
          </div>
          {myNext ? (
            <div className="box" style={{ marginTop: 8 }} data-testid="attendant-next-room">
              <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
                <strong>{tx("Next Room: Room")} {myNext.number} · {tx(myNext.type)} {tx("(Floor")} {myNext.floor})</strong>
                <span className="pill p-green">{myNext.priority}</span>
              </div>
              <div className="small" style={{ marginTop: 4 }}>{myNext.dispatchReason || tx("Auto-assigned from the live checkout queue")}</div>
              <div className="small" style={{ marginTop: 4, overflowWrap: "anywhere" }}>
                {tx("Take from")} {floorStoreName(myNext.floor)}: {stockText(roomNeed(myNext)) || tx("no items")}
              </div>
              <div className="small">{tx("In store now:")} {sumStock(availableClean(floorStore(state, myNext.floor)))} {tx("item(s)")}</div>
            </div>
          ) : (
            <div className="box" style={{ marginTop: 8 }}>
              <strong>{myStatus === "Not Clocked In" ? tx("Clock in to start receiving rooms") : tx("No room assigned right now")}</strong>
              <div className="small" style={{ marginTop: 4 }}>
                {myStatus === "Not Clocked In" ? tx("Your shift starts from Attendance clock-in.") : tx("The next checkout will be assigned to you automatically.")}
              </div>
            </div>
          )}
          {waiting.length > 0 && (
            <div className="box" style={{ marginTop: 8 }}>
              <strong>{tx("Waiting for Checkout (")}{waiting.length})</strong>
              <div className="small">{tx("Cannot be claimed until the guest checks out.")}</div>
              {waiting.map((w) => (
                <div key={w.id} className="small" style={{ marginTop: 2 }}>
                  {tx("Room")} {w.number} {tx("· Floor")} {w.floor} · {tx(w.type)} {tx("(Still occupied)")}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {(canDispatch || isFoView) && (
        <div className="box" data-testid="manager-dispatch-panel" style={{ overflowX: "hidden" }}>
          <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
            <div>
              <strong>{tx("Manager Dispatch & Checkout Queue")}</strong>
              <div className="small">
                {checkoutRooms.length} {tx("checkout room")}{checkoutRooms.length === 1 ? "" : "s"} · {hkStaffList.length} {tx("on-shift HK staff")}
                {canDispatch ? " " + tx("· Click any room to reassign") + "" : ""}
              </div>
            </div>
            <span className="pill p-blue">
              {queue.length} {tx("ready ·")} {waiting.length} {tx("due-out")}
            </span>
          </div>

          {liveMode && state.hkShiftInfo && !state.hkShiftInfo.rosterPublished && (
            <div
              className="box soft small"
              data-testid="roster-unpublished-banner"
              style={{ marginTop: 8, padding: "6px 10px", borderLeft: "3px solid #d97706" }}
            >
              {tx("No published roster for")} {state.hkShiftInfo.date} {tx("— showing Housekeeping staff scheduled today by their weekly shift pattern.")}
            </div>
          )}

          {/* 3 Filter Tabs */}
          <div
            role="tablist"
            aria-label={tx("Manager Dispatch Filter Views")}
            style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}
          >
            <button
              role="tab"
              aria-selected={filterTab === "floor"}
              data-testid="dispatch-tab-floor"
              className={"btn sm " + (filterTab === "floor" ? "blue" : "outline")}
              onClick={() => setFilterTab("floor")}
            >
              {tx("1. Floor by Floor (")}{checkoutRooms.length})
            </button>
            <button
              role="tab"
              aria-selected={filterTab === "names"}
              data-testid="dispatch-tab-names"
              className={"btn sm " + (filterTab === "names" ? "blue" : "outline")}
              onClick={() => setFilterTab("names")}
            >
              {tx("2. By Names (")}{hkStaffList.length})
            </button>
            <button
              role="tab"
              aria-selected={filterTab === "next"}
              data-testid="dispatch-tab-next"
              className={"btn sm " + (filterTab === "next" ? "blue" : "outline")}
              onClick={() => setFilterTab("next")}
            >
              {tx("3. Next Assigned Rooms")}
            </button>
          </div>

          {/* FILTER 1: FLOOR BY FLOOR (CHECKOUT ROOMS ONLY) */}
          {filterTab === "floor" && (
            <div data-testid="dispatch-view-floor" style={{ marginTop: 10 }}>
              {/* Color Legend — each pill is a clickable status filter (click again to show all) */}
              <div
                data-testid="dispatch-color-legend"
                role="group"
                aria-label={tx("Filter rooms by status")}
                style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10, fontSize: 11.5 }}
              >
                {[
                  { label: tx("Checkout Pending"), dot: "#d97706", bg: "#fef3c7", text: "#92400e" },
                  { label: tx("Dirty / Waiting"), dot: "#dc2626", bg: "#fee2e2", text: "#991b1b" },
                  { label: tx("Cleaning In Progress"), dot: "#2563eb", bg: "#dbeafe", text: "#1e40af" },
                  { label: tx("Ready for Inspection"), dot: "#7c3aed", bg: "#ede9fe", text: "#5b21b6" },
                  { label: tx("Completed"), dot: "#16a34a", bg: "#dcfce7", text: "#166534" },
                ].map((leg) => {
                  const label = leg.label as RoomStateLabel;
                  const active = statusFilter === label;
                  const count = state.rooms.filter(
                    (r) => roomInStatus(r, label),
                  ).length;
                  return (
                    <button
                      key={leg.label}
                      type="button"
                      aria-pressed={active}
                      data-testid={"dispatch-status-filter-" + leg.label.toLowerCase().replace(/[^a-z]+/g, "-")}
                      onClick={() => setStatusFilter((prev) => (prev === label ? null : label))}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        padding: "3px 9px",
                        borderRadius: 999,
                        background: leg.bg,
                        color: leg.text,
                        fontWeight: 600,
                        fontSize: 11.5,
                        fontFamily: "inherit",
                        lineHeight: 1.4,
                        cursor: "pointer",
                        border: active ? "2px solid " + leg.dot : "2px solid transparent",
                        boxShadow: active ? "0 0 0 2px " + leg.dot + "55" : "none",
                        maxWidth: "100%",
                      }}
                    >
                      <span style={{ width: 7, height: 7, borderRadius: "50%", background: leg.dot, display: "inline-block" }} />
                      {leg.label} ({count}){active ? " ✓" : ""}
                    </button>
                  );
                })}
                {statusFilter && (
                  <button
                    type="button"
                    className="btn outline sm"
                    data-testid="dispatch-status-filter-all"
                    onClick={() => setStatusFilter(null)}
                    style={{ fontSize: 11.5, padding: "3px 9px", borderRadius: 999 }}
                  >
                    {tx("All rooms")}
                  </button>
                )}
              </div>

              {statusFilter && (
                <div className="small" data-testid="dispatch-status-filter-summary" style={{ marginBottom: 8 }}>
                  {tx("Showing")} {visibleFloorRooms.length} {tx("room")}{visibleFloorRooms.length === 1 ? "" : "s"} · {statusFilter} {tx("· tap the highlighted status again to show all checkout rooms.")}
                </div>
              )}

              {visibleFloorRooms.length === 0 ? (
                <div className="box soft small">
                  {statusFilter ? "" + tx("No rooms are") + " " + statusFilter + " " + tx("right now.") + "" : tx("No checkout rooms pending or active right now.")}
                </div>
              ) : (
                floors.map((floor) => {
                  const floorRooms = visibleFloorRooms
                    .filter((r) => r.floor === floor)
                    .sort((a, b) => a.number.localeCompare(b.number));
                  return (
                    <div key={floor} data-testid={"dispatch-floor-" + floor} style={{ marginBottom: 12 }}>
                      <div className="row" style={{ marginBottom: 6 }}>
                        <strong style={{ fontSize: 13 }}>{tx("Floor")} {floor}</strong>
                        <span className="small">{floorRooms.length} {statusFilter ? "" : "" + tx("checkout") + " "}{tx("room")}{floorRooms.length === 1 ? "" : "s"}</span>
                      </div>
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "repeat(auto-fill, minmax(165px, 1fr))",
                          gap: 8,
                        }}
                      >
                        {floorRooms.map((r) => {
                          const meta = getRoomStateMeta(r);
                          const timer = r.status === "Cleaning" ? getCleaningTimerInfo(r, nowMs) : null;
                          return (
                            <div
                              key={r.id}
                              data-testid={"dispatch-room-card-" + r.number}
                              role={canDispatch ? "button" : undefined}
                              tabIndex={canDispatch ? 0 : undefined}
                              onClick={() => {
                                if (canDispatch) openReassignModal(r);
                              }}
                              onKeyDown={(e) => {
                                if (canDispatch && (e.key === "Enter" || e.key === " ")) {
                                  e.preventDefault();
                                  openReassignModal(r);
                                }
                              }}
                              style={{
                                background: meta.bg,
                                border: "1.5px solid " + meta.border,
                                borderRadius: 10,
                                padding: "8px 10px",
                                cursor: canDispatch ? "pointer" : "default",
                                minWidth: 0,
                              }}
                            >
                              <div className="row" style={{ gap: 4 }}>
                                <strong style={{ color: meta.text, fontSize: 14 }}>{tx("Rm")} {r.number}</strong>
                                <span
                                  style={{
                                    fontSize: 10.5,
                                    fontWeight: 700,
                                    color: meta.text,
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {meta.label}
                                </span>
                              </div>
                              <div className="small" style={{ color: meta.text, opacity: 0.9, marginTop: 2 }}>
                                {tx(r.type)} · {occupancyLabel(r)} · {r.priority}
                              </div>
                              <div
                                className="small"
                                style={{
                                  marginTop: 4,
                                  fontWeight: 700,
                                  color: "#0f172a",
                                  wordBreak: "break-word",
                                }}
                              >
                                {r.status === "Cleaning" ? "" + tx("Attendant:") + " " : "" + tx("HK:") + " "}{r.assignedTo && r.assignedTo !== "Unassigned" ? shownStaffName(r.assignedTo, r.assignedToUid) : tx("Unassigned")}
                              </div>
                              {timer && (
                                <div
                                  data-testid={"cleaning-timer-" + r.number}
                                  className="small"
                                  style={{
                                    marginTop: 4,
                                    padding: "3px 6px",
                                    borderRadius: 6,
                                    background: "rgba(255,255,255,0.75)",
                                    color: timer.overdue ? "#b91c1c" : "#1e3a8a",
                                    fontSize: 11,
                                    lineHeight: 1.35,
                                  }}
                                >
                                  <div>{tx("Started")} {timer.startedLabel}</div>
                                  <div>
                                    {tx("Est. finish")} {timer.expectedFinishLabel} · <strong>{timer.remainingLabel}</strong>
                                  </div>
                                </div>
                              )}
                              {r.waitingCheckout && !liveMode && (
                                <button
                                  className="btn outline sm"
                                  style={{ marginTop: 6, width: "100%", fontSize: 11 }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    markCheckedOut(r.id);
                                  }}
                                >
                                  {tx("Mark Checked Out")}
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* FILTER 2: BY NAMES (CLEANING, WAITING, COMPLETED PER STAFF) */}
          {filterTab === "names" && (
            <div data-testid="dispatch-view-names" style={{ marginTop: 10 }}>
              {hkStaffList.length === 0 ? (
                <div className="box soft small">{tx("No Housekeeping staff found on shift.")}</div>
              ) : (
                hkStaffList.map((person) => {
                  const mine = state.rooms.filter((r) =>
                    r.status !== "Blocked" && (r.assignedToUid ? r.assignedToUid === person.uid : !!r.assignedTo && r.assignedTo !== "Unassigned" && r.assignedTo === person.name),
                  );
                  const cleaning = mine.filter((r) => r.status === "Cleaning");
                  // Pending (Assigned): rooms assigned to this attendant whose cleaning has not started.
                  const waitingList = mine.filter(
                    (r) => isCheckoutPendingRoom(r) || r.status === "Dirty" || r.status === "DND" || r.status === "Refused",
                  );
                  const completed = mine.filter(
                    (r) => !isCheckoutPendingRoom(r) && (r.status === "Ready for Inspection" || r.status === "Released"),
                  );
                  return (
                    <div
                      key={person.uid}
                      data-testid={"dispatch-staff-card-" + person.uid}
                      className="box soft"
                      style={{ marginBottom: 8 }}
                    >
                      <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
                        <div>
                          <strong style={{ wordBreak: "break-word" }}>{shownStaffName(person.name, person.uid)}</strong>
                          <span className="small" style={{ marginLeft: 6 }}>
                            {tx("Shift:")} {person.shiftCode}
                          </span>
                        </div>
                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                          <span className="pill p-blue">{tx("Cleaning:")} {cleaning.length}</span>
                          <span className="pill p-amber">{tx("Pending:")} {waitingList.length}</span>
                          <span className="pill p-green">{tx("Completed:")} {completed.length}</span>
                        </div>
                      </div>

                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 8, marginTop: 8 }}>
                        {/* Cleaning (In Progress) */}
                        <div style={{ background: "#eff6ff", borderRadius: 8, padding: "6px 8px" }} data-testid={"names-cleaning-" + person.uid}>
                          <div className="small" style={{ fontWeight: 800, color: "#1d4ed8", marginBottom: 4 }}>
                            {tx("Cleaning (In Progress) (")}{cleaning.length})
                          </div>
                          {cleaning.length === 0 ? (
                            <div className="small" style={{ opacity: 0.7 }}>{tx("None")}</div>
                          ) : (
                            cleaning.map((r) => {
                              const t = getCleaningTimerInfo(r, nowMs);
                              return (
                                <button
                                  key={r.id}
                                  data-testid={"names-room-" + r.number}
                                  className="btn outline sm"
                                  style={{
                                    width: "100%",
                                    textAlign: "left",
                                    marginBottom: 4,
                                    display: "block",
                                    background: "#fff",
                                  }}
                                  onClick={() => openReassignModal(r)}
                                >
                                  <div><strong>{tx("Rm")} {r.number}</strong> · {tx(r.type)}</div>
                                  <div style={{ fontSize: 10.5, color: "#1e40af" }}>
                                    {tx("Started")} {t.startedLabel} {tx("· Est. finish")} {t.expectedFinishLabel} ({t.remainingLabel})
                                  </div>
                                </button>
                              );
                            })
                          )}
                        </div>

                        {/* Pending (Assigned) */}
                        <div style={{ background: "#fef2f2", borderRadius: 8, padding: "6px 8px" }} data-testid={"names-pending-" + person.uid}>
                          <div className="small" style={{ fontWeight: 800, color: "#b91c1c", marginBottom: 4 }}>
                            {tx("Pending (Assigned) (")}{waitingList.length})
                          </div>
                          {waitingList.length === 0 ? (
                            <div className="small" style={{ opacity: 0.7 }}>{tx("None")}</div>
                          ) : (
                            waitingList.map((r) => (
                              <button
                                key={r.id}
                                data-testid={"names-room-" + r.number}
                                className="btn outline sm"
                                style={{
                                  width: "100%",
                                  textAlign: "left",
                                  marginBottom: 4,
                                  display: "block",
                                  background: "#fff",
                                }}
                                onClick={() => openReassignModal(r)}
                              >
                                <strong>{tx("Rm")} {r.number}</strong> {tx("· Fl")} {r.floor} · {isCheckoutPendingRoom(r) ? tx("Due-out (not checked out)") : tx("Not started")}
                              </button>
                            ))
                          )}
                        </div>

                        {/* Completed — with time taken per room */}
                        <div style={{ background: "#f0fdf4", borderRadius: 8, padding: "6px 8px" }} data-testid={"names-completed-" + person.uid}>
                          <div className="small" style={{ fontWeight: 800, color: "#15803d", marginBottom: 4 }}>
                            {tx("Completed (")}{completed.length})
                          </div>
                          {completed.length === 0 ? (
                            <div className="small" style={{ opacity: 0.7 }}>{tx("None")}</div>
                          ) : (
                            completed.map((r) => {
                              const mins = cleaningDurationMin(r);
                              return (
                                <button
                                  key={r.id}
                                  data-testid={"names-room-" + r.number}
                                  className="btn outline sm"
                                  style={{
                                    width: "100%",
                                    textAlign: "left",
                                    marginBottom: 4,
                                    display: "block",
                                    background: "#fff",
                                  }}
                                  onClick={() => openReassignModal(r)}
                                >
                                  <strong>{tx("Rm")} {r.number}</strong> ({mins === null ? tx("time not recorded") : mins + " " + tx("min") + ""})
                                  <span style={{ fontSize: 10.5, marginLeft: 4, color: "#15803d" }}>{r.status === "Released" ? tx("Inspected") : tx("Awaiting inspection")}</span>
                                </button>
                              );
                            })
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* FILTER 3: NEXT ASSIGNED ROOMS (DYNAMIC AUTO-ASSIGN + CLICK-TO-REASSIGN) */}
          {filterTab === "next" && (
            <div data-testid="dispatch-view-next" style={{ marginTop: 10 }}>
              {canDispatch && (
                <div className="row" style={{ marginBottom: 8, flexWrap: "wrap", gap: 6 }}>
                  <span className="small">
                    {tx("Pending checkout rooms that are assigned, with the attendant each room is assigned to. Checkouts are auto-assigned to free staff with the lowest workload, then the nearest floor.")}
                  </span>
                  <button
                    data-testid="auto-assign-all-btn"
                    className="btn blue sm"
                    onClick={() => {
                      void autoAssignAllFree();
                    }}
                  >
                    {tx("Run Auto-Assign")}
                  </button>
                </div>
              )}

              <div className="small" data-testid="next-assigned-summary" style={{ marginBottom: 8 }}>
                {assignedPendingCheckouts.length} {tx("assigned pending checkout room")}{assignedPendingCheckouts.length === 1 ? "" : "s"}
                {unassignedPendingCheckoutCount > 0 ? " · " + unassignedPendingCheckoutCount + " " + tx("pending checkout room") + "" + (unassignedPendingCheckoutCount === 1 ? "" : "s") + " " + tx("not yet assigned (use Run Auto-Assign)") + "" : ""}
              </div>

              {assignedPendingCheckouts.length === 0 ? (
                <div className="box soft small" data-testid="next-assigned-empty">{tx("No pending checkout rooms are assigned right now.")}</div>
              ) : (
                assignedPendingCheckouts.map((r) => (
                  <div key={r.id} className="box soft" data-testid={"next-assigned-room-" + r.number} style={{ marginBottom: 8 }}>
                    <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
                      <div>
                        <strong>{tx("Rm")} {r.number}</strong>
                        <span className="small" style={{ marginLeft: 6 }}>
                          {tx("Floor")} {r.floor} · {tx(r.type)} · {occupancyLabel(r)}{r.priority !== "Normal" ? " · " + r.priority : ""}
                        </span>
                      </div>
                      <span className="pill p-green" data-testid={"next-assigned-to-" + r.number}>
                        {tx("Assigned to")} {r.assignedTo && r.assignedTo !== "Unassigned" ? shownStaffName(r.assignedTo, r.assignedToUid) : "attendant"}
                      </span>
                    </div>
                    {canDispatch && (
                      <div className="row-start" style={{ marginTop: 6, flexWrap: "wrap", gap: 6 }}>
                        <button
                          data-testid={"next-room-reassign-" + r.number}
                          className="btn outline sm"
                          onClick={() => openReassignModal(r)}
                        >
                          {tx("Click to Reassign Rm")} {r.number}
                        </button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {/* CLICK-TO-REASSIGN MODAL */}
          {reassignRoom && canDispatch && (
            <div
              data-testid="reassign-modal"
              role="dialog"
              aria-modal="true"
              aria-label={"" + tx("Reassign Room") + " " + reassignRoom.number}
              style={{
                position: "fixed",
                inset: 0,
                background: "rgba(15,23,42,0.55)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 16,
                zIndex: 1200,
              }}
              onClick={() => setReassignRoomId(null)}
            >
              <div
                className="box"
                style={{ width: "100%", maxWidth: 420, background: "#fff", margin: 0, maxHeight: "85vh", overflowY: "auto" }}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="row">
                  <strong>{tx("Reassign Room")} {reassignRoom.number}</strong>
                  <button className="btn grey sm" onClick={() => setReassignRoomId(null)}>
                    {tx("Close")}
                  </button>
                </div>
                <div className="small" style={{ marginTop: 4 }}>
                  {tx("Floor")} {reassignRoom.floor} · {tx(reassignRoom.type)} {tx("· Status:")} <strong>{tx(reassignRoom.status)}</strong> {tx("· Currently:")}{" "}
                  <strong>{reassignRoom.assignedTo ? shownStaffName(reassignRoom.assignedTo) : tx("Unassigned")}</strong>
                </div>

                <label className="small" style={{ display: "block", fontWeight: 700, marginTop: 10 }}>
                  {tx("Assign to On-Shift HK Staff")}
                </label>
                <select
                  data-testid="reassign-select"
                  className="sel"
                  style={{ width: "100%", marginTop: 4 }}
                  value={selectedAssignee}
                  onChange={(e) => setSelectedAssignee(e.target.value)}
                >
                  <option value="">{tx("Unassigned")}</option>
                  {hkStaffList.map((s) => {
                    const activeCount = checkoutRooms.filter(
                      (rm) => rm.assignedTo === s.name && (rm.status === "Cleaning" || rm.status === "Dirty"),
                    ).length;
                    return (
                      <option key={s.uid} value={s.name}>
                        {shownStaffName(s.name, s.uid)} ({activeCount} {tx("active ·")} {s.shiftCode})
                      </option>
                    );
                  })}
                </select>

                <div className="row-start" style={{ marginTop: 12, flexWrap: "wrap", gap: 8 }}>
                  <button
                    data-testid="confirm-reassign-btn"
                    className="btn blue sm"
                    disabled={savingReassign}
                    onClick={async () => {
                      setSavingReassign(true);
                      const matched = hkStaffList.find((s) => s.name === selectedAssignee);
                      const ok = await applyAssign(reassignRoom, selectedAssignee || "Unassigned", matched?.uid ?? null, "assign");
                      setSavingReassign(false);
                      if (ok) setReassignRoomId(null);
                    }}
                  >
                    {savingReassign ? tx("Saving…") : tx("Confirm Reassign")}
                  </button>
                  {reassignRoom.status === "Dirty" && !reassignRoom.waitingCheckout && selectedAssignee && (
                    <button
                      data-testid="start-cleaning-modal-btn"
                      className="btn green sm"
                      disabled={savingReassign}
                      onClick={async () => {
                        setSavingReassign(true);
                        const matched = hkStaffList.find((s) => s.name === selectedAssignee);
                        const ok = await applyAssign(reassignRoom, selectedAssignee, matched?.uid ?? null, "start");
                        setSavingReassign(false);
                        if (ok) setReassignRoomId(null);
                      }}
                    >
                      {tx("Assign & Start Cleaning Timer")}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

