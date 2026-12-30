import { AppState, LINEN_KEYS, nowTime, type TopUpDuty, type TopUpReassignmentNotice } from "./data";
import { AmenityKey, HkAttendant, LinenKey, RoomItem, StaffProfile, displayName } from "./types";
import { amenityDefaults, HkPracticeConfig, linenNeedForRoom, resolveChecklistForRoom } from "./items";
import {
  addStock, availableClean, cleanStock, commitCleanNeed, CORE_EXTRA_BED, CORE_ITEMS, dispatchRank, expectedMinutesFor, logRoomStock,
  pickAttendant, pickEndShiftFloor, reconcileFloorStore, roomIsStockReady, shortageOf, stockFloorStore, sumStock, topUpFloorStore,
  type DispatchCandidate, type FloorLinenStore, type RoomStockLog, type Stock,
} from "./hkWorkflowCore";

export function isWaitingCheckout(r: RoomItem): boolean {
  return !!r.waitingCheckout;
}

export function isUnassigned(r: RoomItem): boolean {
  const a = (r.assignedTo || "").trim();
  return !a || a === "Unassigned";
}

export function isAssignedTo(r: RoomItem, staff: StaffProfile): boolean {
  if (r.assignedToUid && staff.id) return r.assignedToUid === staff.id;
  const a = r.assignedTo || "";
  return !!a && (a === displayName(staff) || a === staff.name);
}

export function attendantFor(state: AppState, staff: StaffProfile): HkAttendant | undefined {
  return state.hkAttendants.find((a) => a.uid === staff.id) ?? state.hkAttendants.find((a) => a.name === displayName(staff) || a.name === staff.name);
}

function ownsRoom(r: RoomItem, a: HkAttendant): boolean {
  return r.assignedToUid ? r.assignedToUid === a.uid : r.assignedTo === a.name;
}

export function isClaimableRoom(r: RoomItem, practice?: HkPracticeConfig): boolean {
  if (r.waitingCheckout) return false;
  if (r.status !== "Dirty") return false;
  if (r.kind === "Checkout") return r.checkoutTarget !== false;
  if (practice?.stayoverSchedule === "daily") return true;
  const code = r.cleaningChecklistType;
  return code === "MK" || code === "FMK" || code === "REFILL" || !!r.guestRequestStayover;
}

/** N01: An attendant can only claim a room if it is unassigned or already assigned to them. */
export function canClaimRoom(r: RoomItem, attendant: string, practice?: HkPracticeConfig): boolean {
  if (!isClaimableRoom(r, practice)) return false;
  return isUnassigned(r) || r.assignedTo === attendant;
}

export function isUrgentRoom(r: RoomItem): boolean {
  return r.priority === "Urgent" || r.priority === "Early Check-in" || r.priority === "VIP";
}

export function roomNeed(r: RoomItem, practice?: HkPracticeConfig): Stock {
  const linen = linenNeedForRoom(r, practice);
  const amen = amenityDefaults(r.type);
  return cleanStock({ ...linen, ...amen });
}

export function floorStore(state: AppState, floor: number): FloorLinenStore {
  return state.floorStores.find((s) => s.floor === floor) ?? state.floorStores[0];
}

export function roomStartShortage(state: AppState, room: RoomItem): Stock {
  return shortageOf(availableClean(floorStore(state, room.floor)), roomNeed(room, state.settings));
}

export function roomAlreadyInProgress(room: RoomItem): boolean {
  return room.status === "Cleaning" || !!room.startedAt || !!room.startedAtIso;
}

function remainingCleanByFloor(state: AppState): Record<number, Stock> {
  const remaining: Record<number, Stock> = {};
  for (const store of state.floorStores) remaining[store.floor] = { ...availableClean(store) };
  for (const room of state.rooms) {
    if (room.stockDeducted || isUnassigned(room) || room.waitingCheckout) continue;
    if (room.status !== "Dirty" && room.status !== "Cleaning") continue;
    remaining[room.floor] = commitCleanNeed(remaining[room.floor] || {}, roomNeed(room, state.settings));
  }
  return remaining;
}

function isActiveWork(r: RoomItem): boolean {
  return !isUnassigned(r) && !r.waitingCheckout && (r.status === "Dirty" || r.status === "Cleaning");
}

export function floorRemainingRooms(state: AppState, floor: number): RoomItem[] {
  return state.rooms.filter((r) => r.floor === floor && !r.stockDeducted && (isClaimableRoom(r, state.settings) || (r.status === "Cleaning" && !isUnassigned(r))));
}

export function floorShortage(state: AppState, floor: number, roomTake?: Stock): Stock {
  const live = state.hkWorkflowLive;
  const have = availableClean(floorStore(state, floor));
  let shortage: Stock;
  if (live?.shortages) shortage = { ...(live.shortages[floor] ?? {}) };
  else {
    let need: Stock = {};
    for (const r of floorRemainingRooms(state, floor)) need = addStock(need, roomNeed(r, state.settings));
    shortage = shortageOf(have, need);
  }
  if (roomTake) {
    for (const [k, v] of Object.entries(shortageOf(have, roomTake))) shortage[k] = Math.max(shortage[k] || 0, v);
  }
  return shortage;
}

export function topUpDutiesOf(state: AppState): Record<string, TopUpDuty> {
  return state.hkWorkflowLive?.topUpDuties ?? state.topUpDuties ?? {};
}

export function topUpNoticesOf(state: AppState): TopUpReassignmentNotice[] {
  return state.hkWorkflowLive?.topUpReassignmentNotices ?? state.topUpReassignmentNotices ?? [];
}

export function staffUidOf(state: AppState, staff: StaffProfile): string {
  return staff.id || attendantFor(state, staff)?.uid || displayName(staff);
}

export type FloorTopUpAccess = {
  canOpen: boolean;
  duties: TopUpDuty[];
  notices: TopUpReassignmentNotice[];
  waits: TopUpDuty[];
  signature: string;
  headerFloor: number | null;
};

export function floorTopUpAccessOf(state: AppState, staff: StaffProfile, nowMs = Date.now()): FloorTopUpAccess {
  const uid = staffUidOf(state, staff);
  const duties = Object.values(topUpDutiesOf(state)).filter((d) => d.assigneeUid === uid);
  const notices = topUpNoticesOf(state).filter((n) => n.toUid === uid);
  const me = attendantFor(state, staff);
  const myRooms = state.rooms.filter((r) => (me ? ownsRoom(r, me) : isAssignedTo(r, staff)) && isActiveWork(r));
  const waits = Object.values(topUpDutiesOf(state)).filter((duty) => {
    if (duty.assigneeUid === uid) return false;
    if (!(nowMs < Date.parse(duty.dueAt))) return false;
    const room = myRooms.find((r) => r.floor === duty.floor);
    if (!room) return false;
    const roomShort = shortageOf(availableClean(floorStore(state, duty.floor)), roomNeed(room, state.settings));
    return sumStock(roomShort) > 0;
  });
  const canOpen = duties.length > 0 || notices.length > 0 || waits.length > 0;
  const headerFloor = duties[0]?.floor ?? notices[0]?.floor ?? waits[0]?.floor ?? null;
  const signature = [
    ...duties.map((d) => "d:" + d.floor + ":" + d.assignedAt),
    ...notices.map((n) => "n:" + n.id),
    ...waits.map((d) => "w:" + d.floor + ":" + d.assignedAt),
  ].sort().join("|");
  return { canOpen, duties, notices, waits, signature, headerFloor };
}

export function isFloorTopUpAlert(alert: { title?: string; sub?: string; refType?: string; target?: string }): boolean {
  const refType = String(alert.refType || "").toLowerCase();
  const title = String(alert.title || "");
  const sub = String(alert.sub || "");
  if (refType === "floor" || alert.target === "floor_topup") return true;
  return /linen top-up/i.test(title) || /linen top-up/i.test(sub);
}

function floorNeedPreview(state: AppState, floor: number): Stock {
  let need: Stock = {};
  for (const r of floorRemainingRooms(state, floor)) need = addStock(need, roomNeed(r, state.settings));
  return need;
}

function liveFloorShortagePreview(state: AppState, floor: number): Stock {
  return shortageOf(availableClean(floorStore(state, floor)), floorNeedPreview(state, floor));
}

function refreshPreviewDuties(state: AppState): AppState {
  const duties = { ...(state.topUpDuties ?? {}) };
  for (const [key, duty] of Object.entries(duties)) {
    const items = liveFloorShortagePreview(state, duty.floor);
    if (!sumStock(items)) delete duties[key];
    else duties[key] = { ...duty, items };
  }
  return { ...state, topUpDuties: duties };
}

export function evaluateLocalTopUpDuty(state: AppState, uid: string, name: string, floor: number, room: string, nowMs = Date.now()): AppState {
  let next = refreshPreviewDuties(state);
  const items = liveFloorShortagePreview(next, floor);
  if (!sumStock(items)) {
    const duties = { ...(next.topUpDuties ?? {}) };
    delete duties[String(floor)];
    return { ...next, topUpDuties: duties };
  }
  const roomItem = next.rooms.find((r) => r.number === room);
  const roomShortage = roomItem ? shortageOf(availableClean(floorStore(next, floor)), roomNeed(roomItem, next.settings)) : items;
  const current = next.topUpDuties?.[String(floor)];
  const assignedAt = new Date(nowMs).toISOString();
  const dueAt = new Date(nowMs + 15 * 60_000).toISOString();
  const makeDuty = (): TopUpDuty => ({ floor, assigneeUid: uid, assigneeName: name, room, items, assignedAt, dueAt });
  if (!current) return { ...next, topUpDuties: { ...(next.topUpDuties ?? {}), [String(floor)]: makeDuty() } };
  if (current.assigneeUid === uid) return { ...next, topUpDuties: { ...(next.topUpDuties ?? {}), [String(floor)]: { ...current, items, room: room || current.room } } };
  const holder = next.hkAttendants.find((a) => a.uid === current.assigneeUid);
  const holderClockedIn = !!holder?.clockedIn;
  if (!sumStock(roomShortage) && holderClockedIn) return { ...next, topUpDuties: { ...(next.topUpDuties ?? {}), [String(floor)]: { ...current, items } } };
  if (sumStock(roomShortage) && nowMs < Date.parse(current.dueAt) && holderClockedIn) {
    return { ...next, topUpDuties: { ...(next.topUpDuties ?? {}), [String(floor)]: { ...current, items } } };
  }
  const notice: TopUpReassignmentNotice = { id: "rn-" + nowMs + "-" + floor, floor, toUid: current.assigneeUid, newAssigneeUid: uid, newAssigneeName: name, reassignedAt: assignedAt };
  return {
    ...next,
    topUpDuties: { ...(next.topUpDuties ?? {}), [String(floor)]: makeDuty() },
    topUpReassignmentNotices: [notice, ...(next.topUpReassignmentNotices ?? [])],
  };
}

export function assignLocalTopUpDutiesAfterDispatch(state: AppState): AppState {
  let next = refreshPreviewDuties(state);
  for (const floor of next.floorStores.map((s) => s.floor)) {
    const items = liveFloorShortagePreview(next, floor);
    if (!sumStock(items)) continue;
    if (next.topUpDuties?.[String(floor)]) continue;
    const active = next.rooms.find((r) => r.floor === floor && !isUnassigned(r) && (r.status === "Cleaning" || r.status === "Dirty"));
    if (!active) continue;
    const uid = active.assignedToUid || active.assignedTo;
    const name = active.assignedTo;
    next = evaluateLocalTopUpDuty(next, uid, name, floor, active.number);
  }
  return next;
}

export function releaseLocalTopUpDuties(state: AppState, uid: string): AppState {
  const duties = { ...(state.topUpDuties ?? {}) };
  for (const [key, duty] of Object.entries(duties)) if (duty.assigneeUid === uid) delete duties[key];
  return { ...state, topUpDuties: duties };
}

export function ackLocalTopUpNotice(state: AppState, noticeId: string, uid: string): AppState {
  return { ...state, topUpReassignmentNotices: (state.topUpReassignmentNotices ?? []).filter((n) => !(n.id === noticeId && n.toUid === uid)) };
}

export function dispatchCandidates(state: AppState, nowMs = Date.now()): DispatchCandidate[] {
  return state.hkAttendants.map((a) => {
    const mine = state.rooms.filter((r) => ownsRoom(r, a) && r.status !== "Blocked");
    const active = mine.filter(isActiveWork);
    const current = active.find((r) => r.status === "Cleaning") ?? active[0];
    let freeAtMs = nowMs;
    for (const r of active) {
      const exp = r.expectedFinishAtIso ? Date.parse(r.expectedFinishAtIso) : nowMs + (r.remainingMin ?? expectedMinutesFor(r.type, r.kind)) * 60_000;
      freeAtMs = Math.max(freeAtMs, exp);
    }
    return {
      uid: a.uid,
      name: a.name,
      available: a.clockedIn && (a.status === "Available" || a.status === "Busy"),
      activeRooms: active.length,
      roomsToday: mine.filter((r) => !r.waitingCheckout).length,
      freeAtMs,
      currentFloor: current?.floor ?? a.currentFloor,
    };
  });
}

export function attendantStatus(state: AppState, a: HkAttendant): HkAttendant["status"] {
  if (a.status === "Emergency Leave" || a.status === "Shift Ended" || a.status === "Night Shift") return a.status;
  if (!a.clockedIn) return "Not Clocked In";
  return state.rooms.some((r) => ownsRoom(r, a) && isActiveWork(r)) ? "Busy" : "Available";
}

/** Assigns unassigned queued rooms. When onlyIds is given, only those rooms are dispatched. */
export function autoDispatch(state: AppState, onlyIds?: string[]): AppState {
  const queue = state.rooms
    .filter((r) => isUnassigned(r) && isClaimableRoom(r, state.settings) && (!onlyIds || onlyIds.includes(r.id)));
  if (!queue.length) return state;
  const remaining = remainingCleanByFloor(state);
  const cands = dispatchCandidates(state);
  const picks = new Map<string, { uid: string; name: string; reason: string }>();
  const pending = [...queue];
  while (pending.length) {
    pending.sort((a, b) => {
      const ar = roomIsStockReady(remaining[a.floor] || {}, roomNeed(a, state.settings)) ? 0 : 1;
      const br = roomIsStockReady(remaining[b.floor] || {}, roomNeed(b, state.settings)) ? 0 : 1;
      return ar - br || dispatchRank(a) - dispatchRank(b) || (a.queuedAt || "").localeCompare(b.queuedAt || "") || a.number.localeCompare(b.number);
    });
    const r = pending.shift()!;
    const pick = pickAttendant(cands, r.floor);
    if (!pick) {
      console.info("autoDispatch skipped: no available attendant", { room: r.number, floor: r.floor });
      break;
    }
    picks.set(r.id, pick);
    remaining[r.floor] = commitCleanNeed(remaining[r.floor] || {}, roomNeed(r, state.settings));
    const c = cands.find((x) => x.uid === pick.uid)!;
    c.activeRooms += 1;
    c.roomsToday += 1;
    c.currentFloor = c.currentFloor ?? r.floor;
    c.freeAtMs = Math.max(c.freeAtMs, Date.now() + expectedMinutesFor(r.type, r.kind) * 60_000);
  }
  if (!picks.size) return state;
  const assigned = {
    ...state,
    rooms: state.rooms.map((r) => {
      const p = picks.get(r.id);
      return p ? { ...r, assignedTo: p.name, assignedToUid: p.uid !== p.name ? p.uid : undefined, dispatchReason: p.reason } : r;
    }),
  };
  return assignLocalTopUpDutiesAfterDispatch(assigned);
}

export function currentRoomOf(state: AppState, a: HkAttendant): RoomItem | undefined {
  const active = state.rooms.filter((r) => ownsRoom(r, a) && isActiveWork(r));
  const cleaning = active.find((r) => r.status === "Cleaning");
  if (cleaning) return cleaning;
  return [...active].sort((x, y) => {
    const xr = roomIsStockReady(availableClean(floorStore(state, x.floor)), roomNeed(x, state.settings)) ? 0 : 1;
    const yr = roomIsStockReady(availableClean(floorStore(state, y.floor)), roomNeed(y, state.settings)) ? 0 : 1;
    return xr - yr || dispatchRank(x) - dispatchRank(y);
  })[0];
}

export function moveMainStore(state: AppState, items: Stock, sign: 1 | -1): { state: AppState; moved: Stock; unfilled: Stock } {
  const linenInventory = { ...state.linenInventory };
  const amenitiesInventory = { ...state.amenitiesInventory };
  const moved: Stock = {};
  const unfilled: Stock = {};
  for (const k of CORE_ITEMS) {
    const want = items[k] || 0;
    if (want <= 0) continue;
    if ((LINEN_KEYS as string[]).includes(k)) {
      const key = k as LinenKey;
      const cur = linenInventory[key] ?? { normal: 0, stained: 0, par: 0 };
      const q = sign < 0 ? Math.min(want, Math.max(0, cur.normal)) : want;
      linenInventory[key] = { ...cur, normal: cur.normal + sign * q };
      if (q) moved[k] = q;
      if (q < want) unfilled[k] = want - q;
    } else {
      const key = k as AmenityKey;
      const cur = amenitiesInventory[key] ?? { stock: 0, par: 0 };
      const q = sign < 0 ? Math.min(want, Math.max(0, cur.stock)) : want;
      amenitiesInventory[key] = { ...cur, stock: cur.stock + sign * q };
      if (q) moved[k] = q;
      if (q < want) unfilled[k] = want - q;
    }
  }
  return { state: { ...state, linenInventory, amenitiesInventory }, moved, unfilled };
}

function withStore(state: AppState, floor: number, fn: (s: FloorLinenStore) => FloorLinenStore): AppState {
  return { ...state, floorStores: state.floorStores.map((s) => (s.floor === floor ? fn(s) : s)) };
}

export interface PrepPlan { floor: number; rooms: string[]; need: Stock }

export function prepPlanFor(state: AppState, serviceDate: string, live: boolean): PrepPlan[] {
  const serverPlan = state.hkWorkflowLive?.prep?.[serviceDate];
  return state.floorStores.map((s) => {
    let planned: RoomItem[];
    if (serverPlan) {
      const ids = new Set(serverPlan.find((p) => p.floor === s.floor)?.rooms ?? []);
      planned = state.rooms.filter((r) => ids.has(r.number));
    } else if (live) {
      planned = state.rooms.filter((r) => r.floor === s.floor && r.status !== "Blocked" && r.stayKind !== "departed_today" && ((r.checkOut || "").slice(0, 10) === serviceDate || (r.nextCheckOut || "").slice(0, 10) === serviceDate));
    } else {
      planned = state.rooms.filter((r) => r.floor === s.floor && r.kind === "Checkout" && r.status !== "Blocked");
    }
    let need: Stock = {};
    for (const r of planned) need = addStock(need, roomNeed({ ...r, kind: "Checkout", cleaningChecklistType: "VD" }, state.settings));
    return { floor: s.floor, rooms: planned.map((r) => r.number), need };
  });
}

export function prepareFloor(state: AppState, plan: PrepPlan, by: string, serviceDate: string): AppState {
  const { state: next, moved } = moveMainStore(state, plan.need, -1);
  return withStore(next, plan.floor, (s) => stockFloorStore(s, moved, plan.rooms, by, nowTime(), serviceDate));
}

export function topUpFloor(state: AppState, floor: number, by: string, reason: string, roomTake?: Stock): AppState {
  const shortage = floorShortage(state, floor, roomTake);
  if (!sumStock(shortage)) return state;
  const { state: next, moved } = moveMainStore(state, shortage, -1);
  if (!sumStock(moved)) return state;
  const duties = { ...(next.topUpDuties ?? {}) };
  delete duties[String(floor)];
  return refreshPreviewDuties({ ...withStore(next, floor, (s) => topUpFloorStore(s, { id: "tu-" + Date.now(), by, at: nowTime(), reason, items: moved })), topUpDuties: duties });
}

export function stockExtraBedKit(state: AppState, room: RoomItem, by: string): AppState {
  const { state: next, moved } = moveMainStore(state, CORE_EXTRA_BED, -1);
  if (!sumStock(moved)) return state;
  return withStore(next, room.floor, (s) => topUpFloorStore(s, { id: "xb-" + Date.now(), by, at: nowTime(), reason: "Extra bed Room " + room.number, items: moved }));
}

export function recordRoomStock(state: AppState, floor: number, log: RoomStockLog): AppState {
  return withStore(state, floor, (s) => logRoomStock(s, log));
}

export function assignEndShift(state: AppState, a: HkAttendant): AppState {
  const near = currentRoomOf(state, a)?.floor ?? a.currentFloor;
  const floor = pickEndShiftFloor(state.floorStores, a.uid, near);
  if (floor === null) return state;
  return withStore(state, floor, (s) => (s.endShiftUid ? s : { ...s, endShiftUid: a.uid, endShiftName: displayName(a), endShiftAssignedAt: nowTime() }));
}

export function reassignEndShift(state: AppState, floor: number, a: HkAttendant): AppState {
  return {
    ...state,
    floorStores: state.floorStores.map((s) => {
      if (s.floor === floor) return { ...s, endShiftUid: a.uid, endShiftName: displayName(a), endShiftAssignedAt: nowTime() };
      if (s.endShiftUid === a.uid && !s.reconciliation) return { ...s, endShiftUid: undefined, endShiftName: undefined, endShiftAssignedAt: undefined };
      return s;
    }),
  };
}

function releaseRooms(state: AppState, rooms: RoomItem[]): AppState {
  const ids = new Set(rooms.map((r) => r.id));
  return {
    ...state,
    rooms: state.rooms.map((r) => ids.has(r.id) ? {
      ...r, assignedTo: "", assignedToUid: undefined, status: "Dirty" as const, startedAt: undefined, startedAtIso: undefined,
      expectedFinishAt: undefined, expectedFinishAtIso: undefined, remainingMin: undefined, dispatchReason: undefined,
    } : r),
  };
}

export function submitEndShift(state: AppState, a: HkAttendant, counted: { clean: Stock; dirty: Stock; stained: Stock }, note: string): AppState {
  let next: AppState = { ...state, hkAttendants: state.hkAttendants.map((x) => (x.uid === a.uid ? { ...x, status: "Shift Ended" as const } : x)) };
  const store = state.floorStores.find((s) => s.endShiftUid === a.uid && !s.reconciliation);
  if (store) {
    next = withStore(next, store.floor, (s) => reconcileFloorStore(s, counted, displayName(a), nowTime(), note));
    next = moveMainStore(next, counted.clean, 1).state;
    next = { ...next, soiledHolding: { dirty: addStock(next.soiledHolding.dirty, counted.dirty), stained: addStock(next.soiledHolding.stained, counted.stained) } };
  }
  const pending = next.rooms.filter((r) => ownsRoom(r, a) && r.status === "Dirty" && !r.waitingCheckout);
  return autoDispatch(releaseRooms(releaseLocalTopUpDuties(next, a.uid), pending), pending.map((r) => r.id));
}

export function approveVariance(state: AppState, floor: number, by: string, note: string): AppState {
  return withStore(state, floor, (s) => (s.reconciliation ? { ...s, reconciliation: { ...s.reconciliation, approvedBy: by, approvalNote: note } } : s));
}

export function floorDutiesOf(state: AppState, a: HkAttendant) {
  return state.otherDuties.filter((d) => !d.ended && d.assignedTo === a.name && d.roleGroup !== "Night HK" && (d.roleGroup === "Floor attendant" || /floor|corridor|lift|lobby|stair/i.test(d.name + " " + d.area)));
}

export function applyEmergencyLeave(state: AppState, a: HkAttendant): { state: AppState; room?: string; reassignedTo?: string; duties: Array<{ title: string; to: string }> } {
  const room = currentRoomOf(state, a);
  const active = state.rooms.filter((r) => ownsRoom(r, a) && isActiveWork(r));
  const duties = floorDutiesOf(state, a);
  let next: AppState = {
    ...state,
    hkAttendants: state.hkAttendants.map((x) => (x.uid === a.uid ? { ...x, status: "Emergency Leave" as const } : x)),
    floorStores: state.floorStores.map((s) => (s.endShiftUid === a.uid && !s.reconciliation ? { ...s, endShiftUid: undefined, endShiftName: undefined, endShiftAssignedAt: undefined } : s)),
  };
  next = autoDispatch(releaseRooms(releaseLocalTopUpDuties(next, a.uid), active), active.map((r) => r.id));
  const cands = dispatchCandidates(next).filter((c) => c.available);
  const handed: Array<{ title: string; to: string }> = [];
  const targets = new Map<string, string>();
  for (const d of duties) {
    const m = /floor\s*(\d)/i.exec(d.area || "");
    const floor = m ? Number(m[1]) : room?.floor ?? 1;
    const fallback = [...cands].sort((x, y) => x.roomsToday - y.roomsToday)[0];
    const pick = pickAttendant(cands, floor) ?? (fallback ? { uid: fallback.uid, name: fallback.name } : null);
    if (pick) cands.find((c) => c.uid === pick.uid)!.roomsToday += 1;
    targets.set(d.id, pick?.name ?? "");
    handed.push({ title: d.name + " · " + d.area, to: pick?.name ?? "Unassigned" });
  }
  next = { ...next, otherDuties: next.otherDuties.map((d) => (targets.has(d.id) ? { ...d, assignedTo: targets.get(d.id)! } : d)) };
  const after = room ? next.rooms.find((r) => r.id === room.id) : undefined;
  return { state: next, room: room?.number, reassignedTo: after && !isUnassigned(after) ? after.assignedTo : undefined, duties: handed };
}

export function stockText(s: Stock, keys: readonly string[] = CORE_ITEMS): string {
  return keys.filter((k) => s[k]).map((k) => k + " " + s[k]).join(", ");
}

export function occupancyLabel(r: RoomItem): string {
  if (r.status === "Blocked") return "Out of Order";
  switch (r.occupancyStatus) {
    case "due_in": return "Due-In";
    case "due_out": return "Due-Out";
    case "stayover": return "Stayover";
    case "occupied": return "Occupied";
    case "vacant": return r.checkoutTarget ? "Checkout" : "Vacant";
    case "checkout": return "Checkout";
    default: return r.kind;
  }
}

export function checklistBadge(r: RoomItem, practice?: HkPracticeConfig): string {
  if (!r.occupancyStatus) {
    if (r.kind === "Checkout") return "VD";
    const c = r.cleaningChecklistType;
    return c === "FMK" ? "FMK" : c === "REFILL" ? "REFILL" : "MK";
  }
  if (r.status === "Blocked") return "OOO";
  if (r.occupancyStatus === "due_in") return "Arrival";
  if (r.occupancyStatus === "due_out" || r.waitingCheckout) return "Due-Out";
  if (r.kind === "Stayover" && !r.cleaningChecklistType && !r.guestRequestStayover && practice?.stayoverSchedule !== "daily") return "In-House";
  if (r.kind === "Checkout" && r.checkoutTarget === false) return r.status === "Released" ? "VC" : "Vacant";
  return resolveChecklistForRoom(r, practice).code;
}

/**
 * Housekeeping assignment pool: ONLY active, non-manager Housekeeping cleaning staff.
 * Superusers, Admins, HR, HM, every Manager / HOD / Supervisor, and staff of any other
 * department are never assignable to Housekeeping rooms, duties, extra beds or floor returns.
 * Entries without role/department (offline preview demo attendants) are kept.
 */
export function isHkAssignableStaff(s: { role?: string | null; department?: string | null; dept?: string | null; active?: boolean | number | null; assignedRoles?: readonly string[] | null }): boolean {
  if (s.active === false || s.active === 0) return false;
  const dept = s.department ?? s.dept;
  if (dept !== undefined && dept !== null && dept !== "" && dept !== "Housekeeping") return false;
  if (dept === "") return false;
  const role = s.role ?? undefined;
  if (role !== undefined && role !== null && role !== "") {
    const ok = ["staff", "hk_staff", "attendant", "night_hk", "other"];
    if (!ok.includes(String(role))) return false;
  }
  const assigned = s.assignedRoles ?? [];
  if (assigned.length && !assigned.every((r) => r === "hk_staff")) return false;
  return true;
}

/** People records (sa.people) that may receive Housekeeping work. */
export function isHkAssignablePerson(p: { role?: string | null; dept?: string | null; active?: boolean | null; assignedRoles?: readonly string[] | null; resignDate?: string | null }, today?: string): boolean {
  if (p.dept !== "Housekeeping") return false;
  if (p.resignDate && today && today > p.resignDate) return false;
  return isHkAssignableStaff({ role: p.role, dept: p.dept, active: p.active, assignedRoles: p.assignedRoles });
}
