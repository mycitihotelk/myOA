import { tx } from "../i18nV33";
import { isHkAssignableStaff } from "../allocation";
import React, { useState } from "react";
import { isLiveServerMode } from "../apiClient";
import { klDateOffset } from "../staffData";
import { AppState, nowTime } from "../data";
import { StaffProfile, displayName, shownStaffName } from "../types";
import { EXTRA_BED_LINEN, EXTRA_BED_LINEN_TEXT } from "../extraBed";
import { dispatchCandidates, isUnassigned, stockExtraBedKit } from "../allocation";
import { pickAttendant } from "../hkWorkflowCore";
import { runHkAction } from "../hkLive";
import { PhotoCaptureButton } from "../components/PhotoCaptureButton";

type BedStatus = "pending_add" | "in_room" | "pending_remove" | "returned";

function bedStatus(r: { extraBed?: boolean; extraBedStatus?: BedStatus }): BedStatus | null {
  if (r.extraBedStatus) return r.extraBedStatus;
  if (r.extraBed) return "pending_add";
  return null;
}

function statusLabel(s: BedStatus): string {
  if (s === "pending_add") return "Pending Add";
  if (s === "in_room") return "In Room";
  if (s === "pending_remove") return "Pending Remove";
  return "Returned";
}

function attendantOf(r: { extraBedAssignedAttendant?: string; assignedTo: string }): string {
  return r.extraBedAssignedAttendant || r.assignedTo;
}

export function ExtraBedsScreen({ state, setState, staff, onToast }: {
  state: AppState;
  setState: React.Dispatch<React.SetStateAction<AppState>>;
  staff: StaffProfile;
  onToast: (msg: string) => void;
}) {
  const role = staff.role;
  const isAttendant = role === "attendant" || role === "night_hk";
  const isFo = role === "fo" || role === "fo_hod";
  const isManager = role === "supervisor" || role === "hod" || role === "hm" || role === "admin";
  const me = displayName(staff);
  const total = state.extraBedTotal ?? 12;

  const tracked = state.rooms.filter((r) => {
    const s = bedStatus(r);
    return !!s && s !== "returned";
  });
  const pendingDelivery = tracked.filter((r) => bedStatus(r) === "pending_add").length;
  const inRooms = tracked.filter((r) => bedStatus(r) === "in_room").length;
  const pendingRetrieval = tracked.filter((r) => bedStatus(r) === "pending_remove").length;
  const available = Math.max(0, total - pendingDelivery - inRooms - pendingRetrieval);

  const attendants = Array.from(new Set(state.hkAttendants.filter((a) => isHkAssignableStaff(a)).map((a) => a.name).filter(Boolean)));

  const [roomId, setRoomId] = useState(state.rooms[0]?.id || "");
  const [returnAt, setReturnAt] = useState(() => (isLiveServerMode() ? klDateOffset(0) : "2026-12-27"));

  const [setupPhotos, setSetupPhotos] = useState<Record<string, string>>({});
  const myTasks = state.rooms.filter((r) => {
    const s = bedStatus(r);
    if (s !== "pending_add" && s !== "pending_remove") return false;
    if (s === "pending_add" && r.extraBedTiming === "pre_checkin") return false;
    const who = attendantOf(r);
    return who === me || who === staff.nickname || who === staff.name || (!!staff.id && state.hkAttendants.some((a) => a.uid === staff.id && a.name === who));
  });

  const assignBed = () => {
    const room = state.rooms.find((r) => r.id === roomId);
    if (!room) return;
    if (room.extraBed && bedStatus(room) !== "returned") {
      onToast("Room " + room.number + " already has an extra bed assigned.");
      return;
    }
    if (available <= 0) {
      onToast("No extra beds available now.");
      return;
    }
    const who = !isUnassigned(room) && attendants.includes(room.assignedTo) ? room.assignedTo : (pickAttendant(dispatchCandidates(state).filter((c) => attendants.includes(c.name)), room.floor)?.name ?? attendants[0] ?? "");
    if (!who) {
      onToast("Cannot assign extra bed: no Housekeeping attendant is available for Room " + room.number + ".");
      return;
    }
    for (const x of isLiveServerMode() ? [] : EXTRA_BED_LINEN) {
      const k = x.label as keyof typeof state.linenInventory;
      const avail = state.linenInventory[k]?.normal ?? 0;
      if (avail < x.qty) {
        onToast("Cannot assign extra bed: incomplete linen kit (short on " + x.label + ").");
        return;
      }
    }
    void runHkAction(setState, (prev) => {
      return {
        ...stockExtraBedKit(prev, room, displayName(staff) + " (Front Office)"),
        rooms: prev.rooms.map((r) => r.id === room.id ? {
          ...r,
          extraBed: true,
          extraBedBy: displayName(staff) + " (Front Office)",
          extraBedAt: nowTime(),
          extraBedStatus: "pending_add" as const,
          extraBedTiming: "post_checkin" as const,
          extraBedAssignedAttendant: who,
          extraBedReturnAt: returnAt.trim() || r.extraBedReturnAt,
        } : r),
      };
    }, { action: "extra_bed", room: room.number, on: true, stockKit: true }, onToast);
    onToast("Extra bed assigned to Room " + room.number + " · " + EXTRA_BED_LINEN_TEXT + " moved to Floor " + room.floor + " Linen Store");
  };

  const requestRemoval = (id: string) => {
    const target = state.rooms.find((r) => r.id === id);
    if (!target || bedStatus(target) !== "in_room") {
      onToast("Extra bed can only be requested for removal once it has been delivered to the room.");
      return;
    }
    setState((prev) => ({
      ...prev,
      rooms: prev.rooms.map((r) => r.id === id ? { ...r, extraBedStatus: "pending_remove" as const, extraBed: true } : r),
    }));
    onToast("Extra bed removal requested");
  };

  const markAdded = (id: string) => {
    setState((prev) => ({
      ...prev,
      rooms: prev.rooms.map((r) => r.id === id ? { ...r, extraBedStatus: "in_room" as const, extraBed: true, extraBedSetupPhoto: true } : r),
    }));
    onToast("Extra bed marked added to room");
  };

  const markReturned = (id: string) => {
    const room = state.rooms.find((r) => r.id === id)?.number;
    void runHkAction(setState, (prev) => ({
      ...prev,
      rooms: prev.rooms.map((r) => r.id === id ? { ...r, extraBedStatus: "returned" as const, extraBed: false } : r),
    }), { action: "extra_bed", room, on: false }, onToast);
    onToast("Extra bed removed and returned to available inventory");
  };

  const reassign = (id: string, attendant: string) => {
    setState((prev) => ({
      ...prev,
      rooms: prev.rooms.map((r) => r.id === id ? { ...r, extraBedAssignedAttendant: attendant } : r),
    }));
    onToast("Extra bed task assigned to " + shownStaffName(attendant));
  };

  if (isAttendant) {
    return (
      <div>
        <div className="box soft small">
          {tx("Pre-check-in extra beds are set up inside")} <strong>{tx("Rooms & Cleaning")}</strong>{tx(". Post-check-in extra bed requests entered by Front Office appear here.")}
        </div>
        {myTasks.length === 0 && <div className="box small">{tx("No post-check-in extra bed tasks for you right now.")}</div>}
        {myTasks.map((r) => {
          const s = bedStatus(r);
          const add = s === "pending_add";
          const hasPhoto = !!setupPhotos[r.id];
          return (
            <div key={r.id} className="box extra-bed-task">
              <div className="row">
                <strong>{tx("Room")} {r.number}</strong>
                <span className={"pill " + (add ? "p-amber" : "p-purple")}>{add ? tx("Add Extra Bed (Post-Check-In)") : tx("Remove Extra Bed")}</span>
              </div>
              <div className="small" style={{ marginTop: 4 }}>{tx("Requested by")} {r.extraBedBy || tx("Front Office")}{r.extraBedAt ? " · " + r.extraBedAt : ""}</div>
              {add && (
                <div className="row-start" style={{ marginTop: 8, gap: 6, flexWrap: "wrap" }}>
                  <PhotoCaptureButton
                    slot={r.id + ":extra-bed"}
                    kind="EXTRA_BED"
                    label={tx("Take Extra Bed Photo")}
                    capturedUrl={setupPhotos[r.id]}
                    className={"btn sm " + (hasPhoto ? "green" : "outline")}
                    onCaptured={(photo) => {
                      setSetupPhotos((p) => ({ ...p, [r.id]: photo.dataUrl }));
                      setState((prev) => ({
                        ...prev,
                        rooms: prev.rooms.map((x) => x.id === r.id ? { ...x, extraBedSetupPhoto: true, extraBedSetupPhotoUrl: photo.dataUrl, extraBedSetupPhotoKey: photo.attachmentKey } : x),
                      }));
                      onToast("Extra bed setup photo captured for Room " + r.number);
                    }}
                    onError={(message) => onToast(message)}
                  >
                    {hasPhoto ? tx("✓ Setup Photo Attached") : tx("Take Extra Bed Photo")}
                  </PhotoCaptureButton>
                </div>
              )}
              <button
                className="btn blue full"
                style={{ marginTop: 8 }}
                disabled={add && !hasPhoto}
                onClick={() => add ? markAdded(r.id) : markReturned(r.id)}
              >
                {add ? tx("Mark 1 Extra Bed Setup Complete") : tx("Mark Removed & Returned")}
              </button>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div>
      {(isManager || isFo) && (
        <div className="box">
          <h3 className="h3">{tx("Extra Bed Inventory Summary")}</h3>
          <div className="grid-2">
            <div className="small">{tx("Total Extra Beds owned:")} <strong>{total}</strong></div>
            <div className="small">{tx("Currently in Rooms:")} <strong>{inRooms}</strong></div>
            <div className="small">{tx("Pending Delivery:")} <strong>{pendingDelivery}</strong></div>
            <div className="small">{tx("Pending Retrieval:")} <strong>{pendingRetrieval}</strong></div>
            <div className="small">{tx("Available Now:")} <strong>{available}</strong></div>
          </div>
        </div>
      )}

      {isFo && (
        <div className="box">
          <h3 className="h3">{tx("Assign Extra Bed to a Room")}</h3>
          <div className="small" style={{ marginBottom: 6 }}>{tx("Available Extra Beds:")} <strong>{available}</strong>{tx(". Linen")} {EXTRA_BED_LINEN_TEXT} {tx("is moved from Main HK Store to that floor's Linen Store.")}</div>
          <label className="small">{tx("Room")}</label>
          <select className="sel" aria-label={tx("Extra bed room")} value={roomId} onChange={(e) => setRoomId(e.target.value)}>
            {state.rooms.map((r) => <option key={r.id} value={r.id}>{tx("Room")} {r.number} · {shownStaffName(r.assignedTo, r.assignedToUid)}</option>)}
          </select>
          <label className="small" style={{ display: "block", marginTop: 6 }}>{tx("Expected checkout / return date")}</label>
          <input className="inp" aria-label={tx("Expected checkout or return date")} value={returnAt} onChange={(e) => setReturnAt(e.target.value)} />
          <button className="btn blue full" style={{ marginTop: 8 }} onClick={assignBed}>{tx("Assign Extra Bed")}</button>
        </div>
      )}

      <div className="box">
        <h3 className="h3">{tx("Room-by-Room Extra Bed Tracker")}</h3>
        {tracked.length === 0 && <div className="small">{tx("No extra beds are currently assigned to rooms.")}</div>}
        {tracked.map((r) => {
          const s = bedStatus(r)!;
          return (
            <div key={r.id} className="box soft" style={{ marginBottom: 8 }}>
              <div className="row">
                <strong>{tx("Room")} {r.number}</strong>
                <span className="pill p-blue">{statusLabel(s)}</span>
              </div>
              <div className="small">{tx("Requested by")} {r.extraBedBy || tx("Front Office")}{r.extraBedAt ? " · " + r.extraBedAt : ""}</div>
              <div className="small">{tx("Assigned attendant:")} <strong>{attendantOf(r) ? shownStaffName(attendantOf(r)) : tx("Unassigned")}</strong></div>
              <div className="small">{tx("When Available Again:")} <strong>{r.extraBedReturnAt || tx("Not set")}</strong></div>
              {isManager && (
                <select className="sel" aria-label={"" + tx("Assign attendant for room") + " " + r.number} value={attendantOf(r)} onChange={(e) => reassign(r.id, e.target.value)} style={{ marginTop: 6 }}>
                  {attendants.map((a) => <option key={a} value={a}>{shownStaffName(a)}</option>)}
                </select>
              )}
              {(isFo || isManager) && s !== "pending_remove" && (
                <button className="btn outline sm" style={{ marginTop: 6 }} onClick={() => requestRemoval(r.id)}>{tx("Request Removal / Retrieval")}</button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
