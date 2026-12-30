import type React from "react";
import {
  apiAssignRoomTask,
  apiGetHkShiftStaff,
  apiGetHkWorkflow,
  apiGetSettings,
  apiHkWorkflow,
  apiListRooms,
  apiUpdateRoomStatus,
  getAuthGeneration,
  isHkAssignableShiftStaff,
  isLiveServerMode,
  type ServerHkWorkflow,
} from "./apiClient";
import type { AppState } from "./data";
import { autoDispatch, isUnassigned, roomNeed } from "./allocation";
import type { CleaningChecklistCode } from "./items";
import type { DutyTask } from "./types";
import { applyLiveWorkflow, mapLiveRooms, type EzeeSnapshot } from "./liveAdapter";

type SetState = React.Dispatch<React.SetStateAction<AppState>>;

// M163: Monotonic refresh sequence so older in-flight polls never overwrite newer state
let hkRefreshSeq = 0;

export async function refreshLiveHousekeeping(setState: SetState): Promise<boolean> {
  if (!isLiveServerMode()) return true;
  const mySeq = ++hkRefreshSeq;
  const myGen = getAuthGeneration();
  const [rooms, shift, settings] = await Promise.allSettled([apiListRooms(), apiGetHkShiftStaff(), apiGetSettings()]);
  // M045 / M163: Discard stale response if auth session changed or a newer refresh started
  if (myGen !== getAuthGeneration() || mySeq < hkRefreshSeq) return false;
  const s = settings.status === "fulfilled" ? settings.value.settings || {} : {};
  const wf = shift.status === "fulfilled" ? shift.value.workflow : (await apiGetHkWorkflow().catch(() => undefined))?.workflow;
  if (myGen !== getAuthGeneration() || mySeq < hkRefreshSeq) return false;
  setState((prev) => {
    let next = applyLiveWorkflow(prev, wf);
    if (rooms.status === "fulfilled" && Array.isArray(rooms.value.rooms)) {
      next = { ...next, rooms: mapLiveRooms(rooms.value.rooms, s["ezee_guest_snapshot"] as EzeeSnapshot | undefined, wf, prev.rooms) };
    }
    // M164: Refresh hkShiftInfo on every poll (strictly filtered to eligible HK staff per M167)
    if (shift.status === "fulfilled" && Array.isArray(shift.value.staff)) {
      next = {
        ...next,
        hkShiftInfo: {
          ...shift.value,
          staff: shift.value.staff.filter((st) => isHkAssignableShiftStaff({ role: st.role, department: st.department })),
        },
      };
    }
    if (s["linen_inventory"]) next = { ...next, linenInventory: { ...next.linenInventory, ...(s["linen_inventory"] as AppState["linenInventory"]) } };
    if (s["amenities_inventory"]) next = { ...next, amenitiesInventory: { ...next.amenitiesInventory, ...(s["amenities_inventory"] as AppState["amenitiesInventory"]) } };
    return next;
  });
  return rooms.status === "fulfilled" || shift.status === "fulfilled";
}

/** M161/M178: Applies change; in live mode, persists to server and rolls back / reconciles on failure. Returns result or undefined on failure. */
export async function runHkAction(
  setState: SetState,
  local: (s: AppState) => AppState,
  body: Record<string, unknown>,
  onError?: (msg: string) => void,
): Promise<Record<string, unknown> | undefined> {
  if (!isLiveServerMode()) {
    setState(local);
    return { ok: true, preview: true };
  }
  const myGen = getAuthGeneration();
  let snapshot: AppState | null = null;
  setState((prev) => {
    snapshot = prev;
    return local(prev);
  });
  try {
    const res = await apiHkWorkflow(body);
    if (myGen !== getAuthGeneration()) return undefined;
    const wf: ServerHkWorkflow | undefined = res.workflow;
    if (wf) setState((prev) => applyLiveWorkflow(prev, wf));
    await refreshLiveHousekeeping(setState);
    return res.result || { ok: true };
  } catch (e) {
    // M161: Roll back optimistic change immediately and reconcile with authoritative server state
    if (myGen === getAuthGeneration()) {
      if (snapshot) {
        const revertTo = snapshot;
        setState(() => revertTo);
      }
      void refreshLiveHousekeeping(setState);
    }
    onError?.(e instanceof Error ? e.message : "Could not save to the server.");
    return undefined;
  }
}

export async function persistRoomTask(setState: SetState, room: string, body: Parameters<typeof apiAssignRoomTask>[1], onError?: (msg: string) => void): Promise<boolean> {
  if (!isLiveServerMode()) return true;
  try {
    await apiAssignRoomTask(room, body);
    await refreshLiveHousekeeping(setState);
    return true;
  } catch (e) {
    onError?.(e instanceof Error ? e.message : "Could not save room update.");
    void refreshLiveHousekeeping(setState);
    return false;
  }
}

export async function persistRoomStatus(setState: SetState, room: string, patch: Record<string, unknown>, onError?: (msg: string) => void): Promise<boolean> {
  if (!isLiveServerMode()) return true;
  try {
    await apiUpdateRoomStatus(room, patch);
    await refreshLiveHousekeeping(setState);
    return true;
  } catch (e) {
    onError?.(e instanceof Error ? e.message : "Could not save room update.");
    void refreshLiveHousekeeping(setState);
    return false;
  }
}

/** Queues a guest-requested stayover clean and dispatches it to the next available attendant. */
export function requestStayoverCleaning(state: AppState, setState: SetState, roomNumber: string, code: CleaningChecklistCode, onError?: (msg: string) => void) {
  const target = state.rooms.find((r) => r.number === roomNumber);
  if (!target || target.kind !== "Stayover" || target.status === "Blocked") return;
  const live = isLiveServerMode();
  if (!live && target.status === "Released") return;
  const queuedAt = new Date().toISOString();
  void runHkAction(
    setState,
    (prev) => {
      const next: AppState = {
        ...prev,
        rooms: prev.rooms.map((r) => r.number === roomNumber
          ? { ...r, cleaningChecklistType: code, guestRequestStayover: true, status: r.status === "Cleaning" ? r.status : "Dirty" as const, stockDeducted: false, queuedAt: r.queuedAt ?? queuedAt }
          : r),
      };
      const room = next.rooms.find((r) => r.number === roomNumber)!;
      return !live && isUnassigned(room) ? autoDispatch(next, [room.id]) : next;
    },
    { action: "stayover_request", room: roomNumber, code, need: roomNeed({ ...target, cleaningChecklistType: code, guestRequestStayover: true }, state.settings) },
    onError,
  );
}

export function saveDuty(setState: SetState, duty: DutyTask, onError?: (msg: string) => void) {
  void runHkAction(
    setState,
    (prev) => ({ ...prev, otherDuties: prev.otherDuties.some((d) => d.id === duty.id) ? prev.otherDuties.map((d) => (d.id === duty.id ? duty : d)) : [...prev.otherDuties, duty] }),
    { action: "duty_save", duty },
    onError,
  );
}

export function removeDuty(setState: SetState, id: string, onError?: (msg: string) => void) {
  void runHkAction(setState, (prev) => ({ ...prev, otherDuties: prev.otherDuties.filter((d) => d.id !== id) }), { action: "duty_remove", dutyId: id }, onError);
}
