import type { ServerHkWorkflow } from "./apiClient";
import { isHkAssignableStaff } from "./allocation";
import type { AppState } from "./data";
import type { DutyTask, HkAttendant, NightJdTask, RoomItem, RoomType } from "./types";

type EzeeGuestObj = {
  guestName?: string | null;
  reservationNo?: string | null;
  folioNo?: string | null;
  checkIn?: string | null;
  checkOut?: string | null;
  adults?: number | null;
  children?: number | null;
  earlyCheckinRemark?: string | null;
  lateCheckoutRemark?: string | null;
  hkRemark?: string | null;
};
type EzeeSnapRoom = {
  roomNo?: string;
  pmsRoomType?: string;
  occupancy?: string;
  stayKind?: string;
  blockStatus?: string;
  cleanliness?: string;
  dirtyReason?: string | null;
  guest?: EzeeGuestObj | null;
  departedGuest?: EzeeGuestObj | null;
  nextArrival?: EzeeGuestObj | null;
};
export type EzeeSnapshot = { businessDate?: string; rooms?: EzeeSnapRoom[] };

export function normalizeRoomType(raw: string): RoomType {
  const s = (raw || "").toLowerCase();
  if (s.includes("suite")) return "Suite";
  if (s.includes("family")) return "Family";
  if (s.includes("superior")) return "Superior";
  if (s.includes("triple")) return "Triple";
  if (s.includes("deluxe")) return "Deluxe";
  return "Standard";
}

export function fmtMyt(iso: unknown): string | undefined {
  if (!iso || typeof iso !== "string") return undefined;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms).toLocaleTimeString("en-MY", { timeZone: "Asia/Kuala_Lumpur", hour: "numeric", minute: "2-digit", hour12: true });
}

export function mapRoomStatus(clean: string, insp: string, blk: string): RoomItem["status"] {
  if (blk === "ooo" || blk === "oos") return "Blocked";
  if (blk === "dnd") return "DND";
  if (blk === "refused") return "Refused";
  if (clean === "in_progress") return "Cleaning";
  if (clean === "dirty" || insp === "redo") return "Dirty";
  if (insp === "inspected" || clean === "inspected") return "Released";
  return "Ready for Inspection";
}

const FIXTURES: Array<[string, number]> = [["Drinking mug", 2], ["Hot water kettle", 1], ["Amenities container", 1], ["Tray", 1], ["Toothbrush glass holder", 1]];

/** Malaysia (MYT) calendar date, used to reject stale eZee snapshots from earlier days. */
export function klToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/**
 * Live mode must only use TODAY's eZee snapshot. An older snapshot (e.g. yesterday's) would show
 * previous-day guests, folios and stay kinds, so it is ignored entirely.
 */
export function currentSnapshot(snapshot: EzeeSnapshot | undefined, today: string = klToday()): EzeeSnapshot | undefined {
  if (!snapshot || !Array.isArray(snapshot.rooms)) return undefined;
  if (!snapshot.businessDate || snapshot.businessDate !== today) return undefined;
  return snapshot;
}

export function mapLiveRooms(serverRooms: Record<string, unknown>[], snapshotIn?: EzeeSnapshot, workflow?: ServerHkWorkflow, previous: RoomItem[] = []): RoomItem[] {
  const snapshot = currentSnapshot(snapshotIn);
  const snapDate = snapshot?.businessDate || "";
  const snapByRoom = new Map<string, EzeeSnapRoom>();
  for (const sr of snapshot?.rooms ?? []) if (sr?.roomNo) snapByRoom.set(String(sr.roomNo), sr);
  const queued = new Map((workflow?.queue ?? []).map((q) => [q.room, q]));
  const prevByNum = new Map(previous.map((r) => [r.number, r]));

  return serverRooms.map((r) => {
    const num = String(r.room_number || "");
    const snap = snapByRoom.get(num);
    const occ = String(r.occupancy_status || snap?.occupancy || "vacant");
    const clean = String(r.cleanliness_status || snap?.cleanliness || "clean");
    const insp = String(r.inspection_status || "pending");
    const blk = r.is_blocked ? "ooo" : String(r.block_status || snap?.blockStatus || "none");
    const g = snap?.guest || null;
    const dep = snap?.departedGuest || null;
    const nxt = snap?.nextArrival || null;
    const q = queued.get(num);
    const status = mapRoomStatus(clean, insp, blk);
    const stayKind = String(r.pms_stay_kind || snap?.stayKind || "");
    const checkOut = (r.check_out ? String(r.check_out) : "") || g?.checkOut || undefined;
    const checkIn = (r.check_in ? String(r.check_in) : "") || g?.checkIn || undefined;

    const inHouse = occ === "stayover" || occ === "occupied";
    const isDueOut = occ === "due_out" || stayKind === "due_out" || (occ === "occupied" && !!checkOut && !!snapDate && checkOut === snapDate && stayKind !== "departed_today");
    const departed = stayKind === "departed_today" || stayKind === "arrival_expected_after_checkout" || occ === "checkout";
    const taskCheckout = r.task_type === "checkout" && !!r.assigned_to_uid;
    const isCheckoutTarget = status !== "Blocked" && (
      q?.kind === "checkout" || departed || isDueOut || taskCheckout ||
      ((occ === "vacant" || occ === "due_in") && clean !== "clean" && stayKind !== "blocked_ooo" && (!workflow || !r.pms_synced_at))
    );
    const kind: RoomItem["kind"] = q?.kind === "stayover" ? "Stayover" : q?.kind === "checkout" ? "Checkout" : inHouse && !isDueOut ? "Stayover" : "Checkout";
    const checklistType: RoomItem["cleaningChecklistType"] =
      status === "Blocked" ? undefined
      : q?.kind === "stayover" ? (q.code as RoomItem["cleaningChecklistType"])
      : kind === "Checkout" && isCheckoutTarget ? "VD"
      : undefined;
    const priority: RoomItem["priority"] =
      g?.earlyCheckinRemark || q?.priority === "Early Check-in" ? "Early Check-in"
      : occ === "due_in" || q?.priority === "Urgent" ? "Urgent"
      : "Normal";

    const startedIso = typeof r.task_started_at === "string" ? r.task_started_at : undefined;
    const completedIso = typeof r.task_completed_at === "string" ? r.task_completed_at : undefined;
    const expIso = typeof r.task_expected_finish_at === "string" ? r.task_expected_finish_at : undefined;
    const bed = workflow?.extraBeds?.[num];
    const rawPrev = prevByNum.get(num);
    const nextTaskId = r.task_id ? String(r.task_id) : undefined;
    const nextFolio = (r.pms_folio_no ? String(r.pms_folio_no) : "") || g?.folioNo || undefined;
    const nextResNo = (r.reservation_no ? String(r.reservation_no) : "") || g?.reservationNo || undefined;
    // M165: Only preserve transient local room state when task ID and guest stay identity match
    const sameTaskAndStay = !!rawPrev && rawPrev.taskId === nextTaskId && rawPrev.folioNo === nextFolio && rawPrev.reservationNo === nextResNo;
    const prev = sameTaskAndStay ? rawPrev : undefined;
    const remarks = [g?.earlyCheckinRemark, g?.lateCheckoutRemark, g?.hkRemark].filter(Boolean).join(" · ") || undefined;
    const type = normalizeRoomType(String(r.room_type || snap?.pmsRoomType || "Standard"));

    const room: RoomItem = {
      ...(prev || {}),
      id: "rm-" + num,
      number: num,
      floor: Number(r.floor) || Math.floor(Number(num) / 100) || 1,
      type,
      kind,
      priority,
      status,
      assignedTo: r.assigned_to_name ? String(r.assigned_to_name) : "Unassigned",
      assignedToUid: r.assigned_to_uid ? String(r.assigned_to_uid) : undefined,
      taskId: r.task_id ? String(r.task_id) : undefined,
      startedAt: fmtMyt(startedIso),
      startedAtIso: startedIso,
      completedAtIso: completedIso,
      finishedAt: fmtMyt(completedIso),
      finishedBy: completedIso && r.assigned_to_name ? String(r.assigned_to_name) : undefined,
      inspectedAt: fmtMyt(r.task_inspected_at),
      inspectedBy: r.task_inspected_by_name ? String(r.task_inspected_by_name) : undefined,
      expectedFinishAt: fmtMyt(expIso),
      expectedFinishAtIso: expIso,
      remainingMin: expIso && Number.isFinite(Date.parse(expIso)) ? Math.round((Date.parse(expIso) - Date.now()) / 60_000) : undefined,
      waitingCheckout: isDueOut && !q,
      checkoutTarget: isCheckoutTarget,
      occupancyStatus: isDueOut ? "due_out" : occ,
      beforePhoto: prev?.beforePhoto ?? false,
      afterPhoto: prev?.afterPhoto ?? false,
      beforePhotos: workflow?.roomPhotos?.[num]?.before ?? prev?.beforePhotos,
      afterPhotos: workflow?.roomPhotos?.[num]?.after ?? prev?.afterPhotos,
      amenitiesChecked: status === "Released" || (prev?.amenitiesChecked ?? false),
      fixtures: prev?.fixtures ?? FIXTURES.map(([name, n], i) => ({ id: "fx-" + num + "-" + (i + 1), name, expected: n, qty: n, issue: null, note: "", photo: false })),
      stained: prev?.stained ?? { "Bedsheet T": 0, "Bedsheet Q": 0, "Duvet T": 0, "Duvet Q": 0, "P.case": 0, "B.towel": 0, "B.mat": 0 },
      occupiedEzee: inHouse || isDueOut,
      cleaningChecklistType: checklistType ?? (kind === "Stayover" && prev?.guestRequestStayover ? prev.cleaningChecklistType : undefined),
      guestRequestStayover: q?.kind === "stayover" || (kind === "Stayover" && !!prev?.guestRequestStayover),
      guestName: (r.guest_name ? String(r.guest_name) : "") || g?.guestName || undefined,
      folioNo: (r.pms_folio_no ? String(r.pms_folio_no) : "") || g?.folioNo || undefined,
      reservationNo: (r.reservation_no ? String(r.reservation_no) : "") || g?.reservationNo || undefined,
      checkIn,
      checkOut,
      nextCheckOut: nxt?.checkOut || undefined,
      adults: typeof g?.adults === "number" ? g.adults : undefined,
      children: typeof g?.children === "number" ? g.children : undefined,
      guestRemarks: remarks,
      departedGuestName: dep?.guestName || undefined,
      nextArrival: nxt?.guestName ? nxt.guestName + (nxt.checkIn ? " (" + nxt.checkIn + ")" : "") : (occ === "due_in" && g?.guestName ? g.guestName : undefined),
      pmsRoomType: snap?.pmsRoomType || String(r.room_type || ""),
      stayKind: stayKind || undefined,
      pmsDirtyReason: (r.pms_dirty_reason ? String(r.pms_dirty_reason) : "") || (snap?.dirtyReason ? String(snap.dirtyReason) : undefined),
      pmsBlocked: !!r.is_blocked,
      pmsBlockedBy: r.pms_blocked_by ? String(r.pms_blocked_by) : undefined,
      pmsBlockedAt: r.pms_blocked_at ? String(r.pms_blocked_at) : undefined,
      pmsBlockReason: r.pms_block_reason ? String(r.pms_block_reason) : undefined,
      dispatchReason: q?.reason,
      queuedAt: q?.queuedAt,
      pmsSyncedAt: r.pms_synced_at ? String(r.pms_synced_at) : undefined,
      stockDeducted: status === "Ready for Inspection" || status === "Released" || r.task_status === "redo" || (!!prev?.stockDeducted && prev.taskId === r.task_id),
    };
    if (bed) {
      room.extraBed = true;
      room.extraBedBy = prev?.extraBedBy ?? bed.by + " (Front Office)";
      room.extraBedAt = fmtMyt(bed.at);
      room.extraBedStatus = prev?.extraBedStatus ?? "pending_add";
      room.extraBedTiming = prev?.extraBedTiming ?? "post_checkin";
      room.extraBedAssignedAttendant = prev?.extraBedAssignedAttendant;
      room.extraBedReturnAt = prev?.extraBedReturnAt;
    } else if (workflow?.extraBeds && room.extraBed) {
      room.extraBed = false;
      room.extraBedStatus = room.extraBedStatus ? "returned" : undefined;
    }
    return room;
  });
}


/** MyCiti Night Shift Duties Checklist (12 Daily + 1 Weekly) — real operational JD items, always shown in live mode. */
export const NIGHT_CHECKLIST_DEFAULT: NightJdTask[] = [
  { id: "n1", title: "Cleans lobby restrooms and hand wash area", schedule: "Daily", done: false, status: "not_done" },
  { id: "n2", title: "Clean the front of the hotel free from trash", schedule: "Daily", done: false, status: "not_done" },
  { id: "n3", title: "Clean the glass panels at lobby", schedule: "Daily", done: false, status: "not_done" },
  { id: "n4", title: "Vacuums and polishes elevators (Lift 1 & 2)", schedule: "Daily", done: false, status: "not_done" },
  { id: "n5", title: "Cleans Back Office", schedule: "Daily", done: false, status: "not_done" },
  { id: "n6", title: "Sweep staircase A & B", schedule: "Daily", done: false, status: "not_done" },
  { id: "n7", title: "Mop staircase (A level 1 & lobby)", schedule: "Daily", done: false, status: "not_done" },
  { id: "n8", title: "Wash the front of the hotel (outside area)", schedule: "Daily", done: false, status: "not_done" },
  { id: "n9", title: "Cleans lobby: vacuum carpet, sweep and mop", schedule: "Daily", done: false, status: "not_done" },
  { id: "n10", title: "Assist FO for the room requirement if there is any needed", schedule: "Daily", done: false, status: "not_done" },
  { id: "n11", title: "Cleans cafe", schedule: "Daily", done: false, status: "not_done" },
  { id: "n12", title: "Prepare breakfast buffet", schedule: "Daily", done: false, status: "not_done" },
  { id: "nw1", title: "Mop staircase (alternate)", schedule: "Weekly", done: false, status: "not_done" },
];

/** MyCiti Other / Public Area Duties — real operational duties, always listed in live mode (Unassigned until a manager assigns). */
export const DEFAULT_PUBLIC_DUTIES: DutyTask[] = [
  { id: "d1", name: "Corridor Carpet Vacuum Cleaning", area: "Floor 3 Corridor", assignedTo: "", assignedBy: "MyCiti HK duty list", schedule: "Daily", roleGroup: "Floor attendant", steps: ["Clear debris from the corridor", "Vacuum the full corridor length and edges", "Spot-check stains and skirting"], afterLabel: "After photo", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false },
  { id: "d2", name: "Lobby Cleaning", area: "Main Lobby", assignedTo: "", assignedBy: "MyCiti HK duty list", schedule: "Daily", roleGroup: "Shift", steps: ["Clear trash and wipe tables", "Dust glass doors and counters", "Vacuum / mop floor (put out wet-floor sign)", "Straighten chairs and mats"], afterLabel: "After photo", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false },
  { id: "d3", name: "Stairs Cleaning", area: "Staircase A & B", assignedTo: "", assignedBy: "MyCiti HK duty list", schedule: "Daily", roleGroup: "Shift", steps: ["Sweep top to bottom", "Wipe handrails and ledges", "Mop steps (put out wet-floor sign)", "Check stairwell lights and litter"], afterLabel: "After photo", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false },
  { id: "d4", name: "Clear Garbage", area: "Floor 3 Chute & Refuse Area", assignedTo: "", assignedBy: "MyCiti HK duty list", schedule: "Daily", roleGroup: "Floor attendant", steps: ["Collect bags from floor bins / chutes", "Tie and seal bags", "Move to main refuse area", "Replace bin liners and wipe lids"], afterLabel: "After photo", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false },
  { id: "d5", name: "Basement Cleaning", area: "Basement Car Park & Store", assignedTo: "", assignedBy: "MyCiti HK duty list", schedule: "Weekly", roleGroup: "Shift", steps: ["Sweep floor and corners", "Clear loose trash and boxes", "Mop / clean drain areas", "Check for leaks or odours (report Maintenance if found)"], afterLabel: "After photo", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false },
  { id: "d6", name: "Outside Hotel Cleaning", area: "Main Entrance & Walkway", assignedTo: "", assignedBy: "MyCiti HK duty list", schedule: "Daily", roleGroup: "Night HK", steps: ["Sweep entrance, walkway and frontage", "Empty outdoor ashtrays and bins", "Wipe entrance glass and signage", "Check drainage grates"], afterLabel: "After photo", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false },
  { id: "d7", name: "Hostel Cleaning", area: "Staff / Hostel Wing", assignedTo: "", assignedBy: "MyCiti HK duty list", schedule: "Specific days", roleGroup: "Shift", steps: ["Strip and change used bunks / linens", "Clean lockers, desks and common surfaces", "Clean shared bathroom and top up soap / tissue", "Sweep and mop floor"], afterLabel: "After photo", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false },
  { id: "d8", name: "Kitchen Cleaning", area: "Cafe & Pantry Kitchen", assignedTo: "", assignedBy: "MyCiti HK duty list", schedule: "Daily", roleGroup: "Night HK", steps: ["Clear and sanitise prep counters and sinks", "Degrease stove and hood", "Empty bins and replace liners", "Sweep and mop floor"], afterLabel: "After photo", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false },
  { id: "d9", name: "Linen Counting", area: "Main Linen Store", assignedTo: "", assignedBy: "MyCiti HK duty list", schedule: "Daily", roleGroup: "Shift", steps: ["Count clean normal linen in store by item", "Count stained linen in stained bin by item", "Enter both counts in Linen Inventory", "Flag any shortage against par"], afterLabel: "Photo of store shelves", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false },
  { id: "d10", name: "Back-of-House Store Sweep", area: "Level 1 Service Corridor", assignedTo: "", assignedBy: "MyCiti HK duty list", schedule: "Weekly", roleGroup: "Shift", steps: ["Sweep floor", "Organise empty cartons"], afterLabel: "After photo", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false },
];

function mergeDefaultDuties(duties: DutyTask[] | undefined): DutyTask[] {
  const list = Array.isArray(duties) ? duties : [];
  const have = new Set(list.map((d) => d.id));
  return [...list, ...DEFAULT_PUBLIC_DUTIES.filter((d) => !have.has(d.id)).map((d) => ({ ...d }))];
}

export function applyLiveWorkflow(state: AppState, wf: ServerHkWorkflow | undefined): AppState {
  if (!wf || !Array.isArray(wf.queue)) {
    const base = state.nightJd.some((x) => x.schedule === "Daily") ? state : { ...state, nightJd: NIGHT_CHECKLIST_DEFAULT.map((x) => ({ ...x })) };
    return { ...base, otherDuties: mergeDefaultDuties(base.otherDuties) };
  }
  const handovers = new Map((wf.dutyHandovers ?? []).map((h) => [h.dutyId, h.toName]));
  const duties = mergeDefaultDuties(Array.isArray(wf.duties) ? wf.duties : handovers.size ? state.otherDuties.map((d) => (handovers.has(d.id) ? { ...d, assignedTo: handovers.get(d.id)! } : d)) : state.otherDuties);
  return {
    ...state,
    hkWorkflowLive: { date: wf.date, serviceDate: wf.serviceDate, queue: wf.queue, extraBeds: wf.extraBeds ?? {}, shortages: wf.shortages, topUpDuties: wf.topUpDuties, topUpReassignmentNotices: wf.topUpReassignmentNotices, prep: wf.prep, lastPmsSyncAt: wf.lastPmsSyncAt },
    topUpDuties: wf.topUpDuties ?? state.topUpDuties ?? {},
    topUpReassignmentNotices: wf.topUpReassignmentNotices ?? state.topUpReassignmentNotices ?? [],
    floorStores: Array.isArray(wf.stores) && wf.stores.length ? wf.stores : state.floorStores,
    hkAttendants: Array.isArray(wf.staff)
      ? wf.staff.filter((s) => isHkAssignableStaff(s)).map((s) => ({ uid: s.uid, name: s.name, nickname: s.nickname, clockedIn: s.clockedIn, status: s.status as HkAttendant["status"], currentFloor: s.currentFloor, night: !!s.night, role: s.role, department: s.department }))
      : state.hkAttendants,
    soiledHolding: wf.soiled ?? state.soiledHolding,
    otherDuties: duties,
    nightJd: Array.isArray(wf.nightChecklist) && wf.nightChecklist.length
      ? wf.nightChecklist.map((x) => ({
          id: x.id,
          title: x.title,
          schedule: x.schedule,
          status: x.status ?? (x.done ? "done" : "not_done"),
          done: x.status ? x.status === "done" : !!x.done,
          startedBy: x.startedBy,
          startedAt: fmtMyt(x.startedAt),
          doneBy: x.doneBy,
          doneAt: fmtMyt(x.doneAt),
        }))
      : NIGHT_CHECKLIST_DEFAULT.map((x) => ({ ...x })),
  };
}
