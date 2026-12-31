import { appendAuditLog } from "./audit-log.ts";
import { addDays, ApiError, klParts, type SqlDatabase } from "./db.ts";
import { defaultOpsScope, opsEventKey, publishOpsEvent, sqlFromScope, workflowDocId, type OpsTenantScope } from "./framework/ops-scope.ts";
import {
  addStock, availableClean, cleanStock, commitCleanNeed, CORE_EXTRA_BED, CORE_ITEMS, CORE_LINEN, defaultRoomNeed,
  dispatchRank, emptyFloorStores, expectedMinutesFor, logRoomStock, pickAttendant,
  pickEndShiftFloor, prepServiceDate, reconcileFloorStore, roomIsStockReady, roomLogOverdraft, shortageOf, stockFloorStore, sumStock,
  topUpFloorStore, type DispatchCandidate, type FloorLinenStore, type FloorReconciliation, type Stock,
} from "./hk-workflow-core.ts";
import { createNotification } from "./notifications.ts";
import { canManageHousekeepingDispatch } from "./operations.ts";
import { canViewHousekeepingInventory, hasAssignableRole, hasRole, isAdminLike, isHkCleaningStaff, isManagerLike, parseUserRoles } from "./rbac.ts";
import { preferredStaffName, type SessionUser, type UserRecord } from "./types.ts";

export interface DispatchEntry {
  taskId: string;
  room: string;
  floor: number;
  roomType: string;
  kind: "checkout" | "stayover";
  code: string;
  priority: string;
  queuedAt: string;
  need: Stock;
  reason?: string;
}

interface StaffFlag {
  date: string;
  status: "ended" | "el";
  at: string;
}

interface DutyHandover {
  dutyId: string;
  title: string;
  fromUid: string;
  toUid: string | null;
  toName: string;
  at: string;
  date: string;
}

interface FloorDuty {
  id: string;
  name: string;
  area: string;
  assignedTo: string;
  assignedBy: string;
  schedule: string;
  roleGroup: string;
  steps: string[];
  afterLabel?: string;
  started: boolean;
  startedAt?: string;
  beforePhoto: boolean;
  doneSteps: number[];
  afterPhoto: boolean;
  ended: boolean;
  endedAt?: string;
  durationMin?: number;
  note?: string;
  day: string;
}

function cleanDuty(raw: Partial<FloorDuty>, day: string): FloorDuty {
  const s = (v: unknown, n = 120) => String(v ?? "").slice(0, n);
  const opt = (v: unknown) => (v ? s(v, 40) : undefined);
  const steps = (Array.isArray(raw.steps) ? raw.steps : []).slice(0, 12).map((x) => s(x, 160));
  return {
    id: s(raw.id, 80), name: s(raw.name), area: s(raw.area), assignedTo: s(raw.assignedTo), assignedBy: s(raw.assignedBy),
    schedule: s(raw.schedule || "Daily", 40), roleGroup: s(raw.roleGroup || "Floor attendant", 40), steps,
    afterLabel: raw.afterLabel ? s(raw.afterLabel) : "After photo",
    started: !!raw.started, startedAt: opt(raw.startedAt), beforePhoto: !!raw.beforePhoto,
    doneSteps: (Array.isArray(raw.doneSteps) ? raw.doneSteps : []).map(Number).filter((i) => Number.isInteger(i) && i >= 0 && i < steps.length),
    afterPhoto: !!raw.afterPhoto, ended: !!raw.ended, endedAt: opt(raw.endedAt),
    durationMin: Number.isFinite(Number(raw.durationMin)) && raw.durationMin !== undefined ? Number(raw.durationMin) : undefined,
    note: raw.note ? s(raw.note, 300) : undefined, day,
  };
}

export interface NightChecklistStatus {
  status: "not_done" | "started" | "done";
  period: string;
  startedBy?: string;
  startedAt?: string;
  doneBy?: string;
  doneAt?: string;
}
export const NIGHT_CHECKLIST: Array<{ id: string; title: string; schedule: "Daily" | "Weekly" }> = [
  { id: "n1", title: "Cleans lobby restrooms and hand wash area", schedule: "Daily" },
  { id: "n2", title: "Clean the front of the hotel free from trash", schedule: "Daily" },
  { id: "n3", title: "Clean the glass panels at lobby", schedule: "Daily" },
  { id: "n4", title: "Vacuums and polishes elevators (Lift 1 & 2)", schedule: "Daily" },
  { id: "n5", title: "Cleans Back Office", schedule: "Daily" },
  { id: "n6", title: "Sweep staircase A & B", schedule: "Daily" },
  { id: "n7", title: "Mop staircase (A level 1 & lobby)", schedule: "Daily" },
  { id: "n8", title: "Wash the front of the hotel (outside area)", schedule: "Daily" },
  { id: "n9", title: "Cleans lobby: vacuum carpet, sweep and mop", schedule: "Daily" },
  { id: "n10", title: "Assist FO for the room requirement if there is any needed", schedule: "Daily" },
  { id: "n11", title: "Cleans cafe", schedule: "Daily" },
  { id: "n12", title: "Prepare breakfast buffet", schedule: "Daily" },
  { id: "nw1", title: "Mop staircase (alternate)", schedule: "Weekly" },
];

function nightShiftDate(kl: { date: string; hour: number }): string {
  return kl.hour < 12 ? addDays(kl.date, -1) : kl.date;
}
function isoWeekKey(date: string): string {
  const d = new Date(date + "T00:00:00Z");
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThu = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d.getTime() - firstThu.getTime()) / 86400000 - 3 + ((firstThu.getUTCDay() + 6) % 7)) / 7);
  return d.getUTCFullYear() + "-W" + String(week).padStart(2, "0");
}
function nightChecklistFor(doc: WorkflowDoc, kl: { date: string; hour: number }) {
  const night = nightShiftDate(kl);
  const saved = doc.nightChecklist ?? {};
  return NIGHT_CHECKLIST.map((t) => {
    const period = t.schedule === "Weekly" ? isoWeekKey(night) : night;
    const s = saved[t.id];
    const cur = s && s.period === period ? s : undefined;
    return {
      id: t.id, title: t.title, schedule: t.schedule,
      status: cur?.status ?? "not_done",
      done: cur?.status === "done",
      startedBy: cur?.startedBy, startedAt: cur?.startedAt, doneBy: cur?.doneBy, doneAt: cur?.doneAt,
    };
  });
}

export const DEFAULT_PUBLIC_DUTIES: Array<Partial<FloorDuty>> = [
  { id: "d1", name: "Corridor Carpet Vacuum Cleaning", area: "Floor 3 Corridor", schedule: "Daily", roleGroup: "Floor attendant", steps: ["Clear debris from the corridor", "Vacuum the full corridor length and edges", "Spot-check stains and skirting"] },
  { id: "d2", name: "Lobby Cleaning", area: "Main Lobby", schedule: "Daily", roleGroup: "Shift", steps: ["Clear trash and wipe tables", "Dust glass doors and counters", "Vacuum / mop floor (put out wet-floor sign)", "Straighten chairs and mats"] },
  { id: "d3", name: "Stairs Cleaning", area: "Staircase A & B", schedule: "Daily", roleGroup: "Shift", steps: ["Sweep top to bottom", "Wipe handrails and ledges", "Mop steps (put out wet-floor sign)", "Check stairwell lights and litter"] },
  { id: "d4", name: "Clear Garbage", area: "Floor 3 Chute & Refuse Area", schedule: "Daily", roleGroup: "Floor attendant", steps: ["Collect bags from floor bins / chutes", "Tie and seal bags", "Move to main refuse area", "Replace bin liners and wipe lids"] },
  { id: "d5", name: "Basement Cleaning", area: "Basement Car Park & Store", schedule: "Weekly", roleGroup: "Shift", steps: ["Sweep floor and corners", "Clear loose trash and boxes", "Mop / clean drain areas", "Check for leaks or odours (report Maintenance if found)"] },
  { id: "d6", name: "Outside Hotel Cleaning", area: "Main Entrance & Walkway", schedule: "Daily", roleGroup: "Night HK", steps: ["Sweep entrance, walkway and frontage", "Empty outdoor ashtrays and bins", "Wipe entrance glass and signage", "Check drainage grates"] },
  { id: "d7", name: "Hostel Cleaning", area: "Staff / Hostel Wing", schedule: "Specific days", roleGroup: "Shift", steps: ["Strip and change used bunks / linens", "Clean lockers, desks and common surfaces", "Clean shared bathroom and top up soap / tissue", "Sweep and mop floor"] },
  { id: "d8", name: "Kitchen Cleaning", area: "Cafe & Pantry Kitchen", schedule: "Daily", roleGroup: "Night HK", steps: ["Clear and sanitise prep counters and sinks", "Degrease stove and hood", "Empty bins and replace liners", "Sweep and mop floor"] },
  { id: "d9", name: "Linen Counting", area: "Main Linen Store", schedule: "Daily", roleGroup: "Shift", steps: ["Count clean normal linen in store by item", "Count stained linen in stained bin by item", "Enter both counts in Linen Inventory", "Flag any shortage against par"], afterLabel: "Photo of store shelves" },
  { id: "d10", name: "Back-of-House Store Sweep", area: "Level 1 Service Corridor", schedule: "Weekly", roleGroup: "Shift", steps: ["Sweep floor", "Organise empty cartons"] },
];

function withDefaultDuties(duties: FloorDuty[], day: string): FloorDuty[] {
  const have = new Set(duties.map((d) => d.id));
  const missing = DEFAULT_PUBLIC_DUTIES.filter((d) => !have.has(String(d.id))).map((d) => cleanDuty({ ...d, assignedTo: "", assignedBy: "MyCiti HK duty list" }, day));
  return [...duties, ...missing];
}

function dutyForDay(d: FloorDuty, day: string): FloorDuty {
  if (d.day === day) return d;
  if (d.schedule === "Daily" || (d.schedule === "Weekly" && (!d.day || isoWeekKey(d.day) !== isoWeekKey(day)))) {
    return { ...d, started: false, startedAt: undefined, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false, endedAt: undefined, durationMin: undefined, day };
  }
  return d;
}

export interface TopUpDuty {
  floor: number;
  assigneeUid: string;
  assigneeName: string;
  room: string;
  items: Stock;
  assignedAt: string;
  dueAt: string;
}

export interface TopUpReassignmentNotice {
  id: string;
  floor: number;
  toUid: string;
  newAssigneeUid: string;
  newAssigneeName: string;
  reassignedAt: string;
}

export type RoomPhotoShotRef = { at: string; attachmentKey: string };
export type RoomPhotoSideMap = Record<string, RoomPhotoShotRef>;
export type RoomPhotoDoc = { before: RoomPhotoSideMap; after: RoomPhotoSideMap; updatedAt: string };

interface WorkflowDoc {
  stores: FloorLinenStore[];
  queue: DispatchEntry[];
  staffFlags: Record<string, StaffFlag>;
  soiled: { dirty: Stock; stained: Stock };
  extraBeds: Record<string, { by: string; at: string }>;
  dutyHandovers: DutyHandover[];
  duties: FloorDuty[];
  nightChecklist?: Record<string, NightChecklistStatus>;
  history: Array<FloorReconciliation & { floor: number; serviceDate: string }>;
  topUpDuties: Record<string, TopUpDuty>;
  topUpReassignmentNotices: TopUpReassignmentNotice[];
  roomPhotos: Record<string, RoomPhotoDoc>;
}

const ROOM_SHOT_IDS = new Set(["doorway", "bed", "bathroom", "toilet", "shower", "vanity", "floor", "desk"]);

export function normalizeStayoverCode(code: string | undefined | null): string {
  const c = String(code ?? "").trim();
  if (c === "FMU" || c === "FMK") return "FMK";
  if (c === "MU" || c === "MK") return "MK";
  return c;
}

const STAYOVER_CODES = new Set(["MK", "FMK", "REFILL"]);
const ACTIVE = new Set(["claimed", "in_progress", "redo"]);

function blankDoc(): WorkflowDoc {
  return { stores: emptyFloorStores(), queue: [], staffFlags: {}, soiled: { dirty: {}, stained: {} }, extraBeds: {}, dutyHandovers: [], duties: [], history: [], topUpDuties: {}, topUpReassignmentNotices: [], roomPhotos: {} };
}

async function loadDoc(db: SqlDatabase, scope: OpsTenantScope): Promise<{ doc: WorkflowDoc; version: number }> {
  const sql = sqlFromScope(db, scope);
  const row = await sql.queryOne<{ state_json: string; version: number }>(
    "SELECT state_json, version FROM hk_workflow_state WHERE id = ? AND tenant_id = ?",
    [workflowDocId(scope.tenantId), scope.tenantId],
  );
  if (!row) return { doc: blankDoc(), version: 0 };
  const doc = { ...blankDoc(), ...(JSON.parse(row.state_json) as Partial<WorkflowDoc>) };
  if (!doc.topUpDuties || typeof doc.topUpDuties !== "object" || Array.isArray(doc.topUpDuties)) doc.topUpDuties = {};
  if (!Array.isArray(doc.topUpReassignmentNotices)) doc.topUpReassignmentNotices = [];
  if (!doc.roomPhotos || typeof doc.roomPhotos !== "object" || Array.isArray(doc.roomPhotos)) doc.roomPhotos = {};
  for (const q of doc.queue) {
    if (q.kind !== "checkout") q.code = normalizeStayoverCode(q.code || "MK");
  }
  return { doc, version: row.version };
}

async function saveDoc(db: SqlDatabase, scope: OpsTenantScope, doc: WorkflowDoc, version: number, nowIso: string): Promise<boolean> {
  const sql = sqlFromScope(db, scope);
  const body = JSON.stringify(doc);
  const docId = workflowDocId(scope.tenantId);
  if (version === 0) {
    const res = await sql.execute(
      "INSERT OR IGNORE INTO hk_workflow_state (id, tenant_id, state_json, version, updated_at) VALUES (?, ?, ?, 1, ?)",
      [docId, scope.tenantId, body, nowIso],
    );
    return res.changes > 0;
  }
  const res = await sql.execute(
    "UPDATE hk_workflow_state SET state_json = ?, version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ? AND version = ?",
    [body, nowIso, docId, scope.tenantId, version],
  );
  return res.changes > 0;
}

async function mutate<T>(db: SqlDatabase, scope: OpsTenantScope, now: Date, fn: (doc: WorkflowDoc) => T): Promise<T> {
  for (let i = 0; i < 5; i++) {
    const { doc, version } = await loadDoc(db, scope);
    doc.duties = withDefaultDuties(doc.duties, klParts(now).date);
    const out = fn(doc);
    if (await saveDoc(db, scope, doc, version, now.toISOString())) return out;
  }
  throw new ApiError(409, "CONFLICT", "Housekeeping state changed at the same time. Please retry.");
}

type Inventory = Record<string, Record<string, number>>;

async function readInventory(db: SqlDatabase, key: string): Promise<Inventory> {
  const row = await db.first<{ value_json: string }>("SELECT value_json FROM settings WHERE key = ?", [key]);
  if (!row) return {};
  try {
    const v = JSON.parse(row.value_json);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Inventory) : {};
  } catch (err) {
    console.error("hk_inventory_json_invalid", key, err instanceof Error ? err.message : String(err));
    return {};
  }
}

async function writeInventory(db: SqlDatabase, key: string, inv: Inventory, by: string, nowIso: string) {
  await db.run(
    "INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
    [key, JSON.stringify(inv), by, nowIso],
  );
}

async function moveMainStore(db: SqlDatabase, items: Stock, sign: 1 | -1, by: string, nowIso: string): Promise<{ moved: Stock; unfilled: Stock }> {
  const linen = await readInventory(db, "linen_inventory");
  const amen = await readInventory(db, "amenities_inventory");
  const moved: Stock = {};
  const unfilled: Stock = {};
  for (const k of CORE_ITEMS) {
    const want = items[k] || 0;
    if (want <= 0) continue;
    const isLinen = (CORE_LINEN as readonly string[]).includes(k);
    const inv = isLinen ? linen : amen;
    const field = isLinen ? "normal" : "stock";
    const cur = inv[k] ?? (isLinen ? { normal: 0, stained: 0, par: 0 } : { stock: 0, par: 0 });
    const have = Number(cur[field] || 0);
    const qty = sign < 0 ? Math.min(want, Math.max(0, have)) : want;
    if (qty > 0) {
      inv[k] = { ...cur, [field]: have + sign * qty };
      moved[k] = qty;
    }
    if (qty < want) unfilled[k] = want - qty;
  }
  if (sumStock(moved) > 0) {
    await writeInventory(db, "linen_inventory", linen, by, nowIso);
    await writeInventory(db, "amenities_inventory", amen, by, nowIso);
  }
  return { moved, unfilled };
}

async function ledger(db: SqlDatabase, items: Stock, type: "issue_room" | "return_store" | "send_vendor", actor: string, note: string, nowIso: string, scope: OpsTenantScope) {
  const rows = Object.entries(items).filter(([, q]) => q > 0).map(([k, q]) => ({ id: crypto.randomUUID(), k, q }));
  if (!rows.length) return;
  await sqlFromScope(db, scope).execute(
    `INSERT INTO linen_ledger (id, tenant_id, item_code, movement_type, room_number, quantity, actor_id, notes, created_at)
     SELECT json_extract(value, '$.id'), ?, json_extract(value, '$.k'), ?, NULL, json_extract(value, '$.q'), ?, ?, ? FROM json_each(?)`,
    [scope.tenantId, type, actor, note, nowIso, JSON.stringify(rows)],
  );
}

function isHkStaff(actor: SessionUser): boolean {
  return actor.department === "Housekeeping" || hasAssignableRole(actor, "hk_staff") || hasAssignableRole(actor, "hk_supervisor") || hasAssignableRole(actor, "hk_hod");
}

function isHkLead(actor: SessionUser): boolean {
  return isAdminLike(actor) || hasRole(actor, "hm") || (isHkStaff(actor) && canManageHousekeepingDispatch(actor));
}

function assertHk(actor: SessionUser) {
  if (!isHkStaff(actor) && !isHkLead(actor)) throw new ApiError(403, "FORBIDDEN", "Only Housekeeping staff can use Floor Linen Stores.");
}

function assertFoOrHk(actor: SessionUser) {
  if (!isHkStaff(actor) && !canManageHousekeepingDispatch(actor) && actor.department !== "Front Office") throw new ApiError(403, "FORBIDDEN", "Not permitted.");
}

function assertSubmittedInventoryCounts(raw: unknown, label: string): void {
  if (raw == null) {
    console.error("end_shift_submit.counted_omitted", label);
    return;
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new ApiError(400, "INVALID_COUNT", label + " counts must be an object of item quantities.");
  }
  for (const [item, value] of Object.entries(raw as Record<string, unknown>)) {
    let n = NaN;
    if (typeof value === "number") n = value;
    else if (typeof value === "string" && value.trim() !== "") n = Number(value);
    if (!Number.isFinite(n) || n < 0) {
      throw new ApiError(400, "INVALID_COUNT", label + " count for " + item + " must be a finite number greater than or equal to 0.");
    }
  }
}

function storeAt(doc: WorkflowDoc, floor: number): number {
  const i = doc.stores.findIndex((s) => s.floor === floor);
  if (i < 0) throw new ApiError(400, "INVALID_FLOOR", "Floor must be between 1 and 8.");
  return i;
}

function clearEndShift(s: FloorLinenStore) {
  delete s.endShiftUid;
  delete s.endShiftName;
  delete s.endShiftAssignedAt;
}

interface TaskRow {
  id: string;
  room_number: string;
  task_type: string;
  status: string;
  claimed_by: string | null;
  claimed_at: string | null;
  started_at: string | null;
  expected_finish_at: string | null;
  completed_at: string | null;
  updated_at: string;
  floor: number;
  room_type: string;
}

async function todayTasks(db: SqlDatabase, now: Date, scope: OpsTenantScope): Promise<TaskRow[]> {
  const start = new Date(klParts(now).date + "T00:00:00+08:00").toISOString();
  return sqlFromScope(db, scope).query<TaskRow>(
    `SELECT t.id, t.room_number, t.task_type, t.status, t.claimed_by, t.claimed_at, t.started_at, t.expected_finish_at, t.completed_at, t.updated_at, r.floor, r.room_type
     FROM housekeeping_tasks t JOIN rooms r ON r.room_number = t.room_number AND r.tenant_id = t.tenant_id
     WHERE t.tenant_id = ? AND t.claimed_by IS NOT NULL AND (t.updated_at >= ? OR t.status IN ('claimed','in_progress'))`,
    [scope.tenantId, start],
  );
}

export type DispatchStaff = DispatchCandidate & { clockedIn: boolean; status: string; currentRoom?: string; night: boolean; role: string; department: string };

async function dispatchCandidates(db: SqlDatabase, doc: WorkflowDoc, now: Date, scope: OpsTenantScope): Promise<DispatchStaff[]> {
  const today = klParts(now).date;
  const users = await db.all<UserRecord>("SELECT * FROM users WHERE active = 1 AND department = 'Housekeeping' ORDER BY name ASC");
  const attendants = users.filter((u) => isHkCleaningStaff(u));
  const punches = await db.all<{ uid: string; shift_code: string | null; work_date: string; clock_in_at: string }>(
    `SELECT uid, shift_code, work_date, clock_in_at FROM attendance_daily_ledger
     WHERE tenant_id = ? AND work_date IN (?, ?) AND clock_in_at IS NOT NULL AND clock_out_at IS NULL`,
    [scope.tenantId, today, addDays(today, -1)],
  );
  const open = new Map(punches.filter((p) => p.work_date === today || now.getTime() - Date.parse(p.clock_in_at) < 16 * 3600_000).map((p) => [p.uid, p]));
  const tasks = await todayTasks(db, now, scope);
  return attendants.map((u) => {
    const punch = open.get(u.uid);
    const night = /^HK_N/i.test(String(punch?.shift_code || u.default_shift_code || ""));
    const flag = doc.staffFlags[u.uid];
    const flagged = flag && flag.date === today ? flag.status : "";
    const mine = tasks.filter((t) => t.claimed_by === u.uid);
    const active = mine.filter((t) => ACTIVE.has(t.status));
    const latest = [...mine].sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
    const current = active.find((t) => t.status === "in_progress") ?? active[0];
    let freeAtMs = now.getTime();
    for (const t of active) {
      const exp = t.expected_finish_at ? Date.parse(t.expected_finish_at) : Date.parse(t.claimed_at || t.updated_at) + expectedMinutesFor(t.room_type, t.task_type) * 60_000;
      freeAtMs = Math.max(freeAtMs, exp);
    }
    const clockedIn = !!punch;
    const status = flagged === "el" ? "Emergency Leave" : flagged === "ended" ? "Shift Ended" : !clockedIn ? "Not Clocked In" : night ? "Night Shift" : active.length ? "Busy" : "Available";
    return {
      uid: u.uid,
      name: u.name,
      nickname: String(u.nickname ?? "").trim(),
      role: u.role,
      department: u.department,
      available: clockedIn && !flagged && !night,
      activeRooms: active.length,
      roomsToday: mine.length,
      freeAtMs,
      currentFloor: (current ?? latest)?.floor,
      clockedIn,
      status,
      currentRoom: current?.room_number,
      night,
    };
  });
}

function floorShortage(doc: WorkflowDoc, floor: number): Stock {
  const store = doc.stores[storeAt(doc, floor)];
  let need: Stock = {};
  for (const q of doc.queue) if (q.floor === floor) need = addStock(need, q.need);
  return shortageOf(availableClean(store), need);
}

const TOPUP_GRACE_MS = 15 * 60_000;

function dutyKey(floor: number): string {
  return String(floor);
}

function liveDutyItems(doc: WorkflowDoc, floor: number): Stock {
  return floorShortage(doc, floor);
}

function refreshDutyItems(doc: WorkflowDoc) {
  for (const [key, duty] of Object.entries(doc.topUpDuties)) {
    const items = liveDutyItems(doc, duty.floor);
    if (!sumStock(items)) {
      delete doc.topUpDuties[key];
      console.info("hk_topup_duty cleared: floor shortage is now zero", { floor: duty.floor, assigneeUid: duty.assigneeUid });
      continue;
    }
    duty.items = items;
  }
}

function liveTopUpDuties(doc: WorkflowDoc): Record<string, TopUpDuty> {
  const out: Record<string, TopUpDuty> = {};
  for (const duty of Object.values(doc.topUpDuties ?? {})) {
    const items = liveDutyItems(doc, duty.floor);
    if (!sumStock(items)) continue;
    out[dutyKey(duty.floor)] = { ...duty, items };
  }
  return out;
}

function roomNeedOnFloor(doc: WorkflowDoc, room: string): Stock {
  const q = doc.queue.find((x) => x.room === room);
  if (q) return q.need;
  console.info("hk_room_need skipped queue lookup: room is not queued", { room });
  return {};
}

async function resolveRoomNeed(db: SqlDatabase, doc: WorkflowDoc, roomNumber: string, scope: OpsTenantScope): Promise<Stock> {
  const queued = roomNeedOnFloor(doc, roomNumber);
  if (sumStock(queued)) return queued;
  const sql = sqlFromScope(db, scope);
  const room = await sql.queryOne<{ room_type: string; occupancy_status: string }>(
    "SELECT room_type, occupancy_status FROM rooms WHERE room_number = ? AND tenant_id = ?",
    [roomNumber, scope.tenantId],
  );
  if (!room) {
    console.info("hk_room_need skipped: room not found", { room: roomNumber });
    return {};
  }
  const task = await sql.queryOne<{ task_type: string }>(
    "SELECT task_type FROM housekeeping_tasks WHERE room_number = ? AND tenant_id = ? ORDER BY updated_at DESC, created_at DESC LIMIT 1",
    [roomNumber, scope.tenantId],
  );
  const stayover = task?.task_type === "stayover" || room.occupancy_status === "stayover";
  return defaultRoomNeed(room.room_type, stayover ? "MK" : "VD", !!doc.extraBeds[roomNumber]);
}

function remainingCleanByFloor(doc: WorkflowDoc, claimed: DispatchEntry[]): Record<number, Stock> {
  const remaining: Record<number, Stock> = {};
  for (const store of doc.stores) remaining[store.floor] = { ...availableClean(store) };
  for (const q of claimed) {
    remaining[q.floor] = commitCleanNeed(remaining[q.floor] || {}, q.need);
  }
  return remaining;
}

async function clockedInUidSet(db: SqlDatabase, now: Date, scope: OpsTenantScope = defaultOpsScope()): Promise<Set<string>> {
  const today = klParts(now).date;
  const punches = await db.all<{ uid: string; work_date: string; clock_in_at: string }>(
    `SELECT uid, work_date, clock_in_at FROM attendance_daily_ledger
     WHERE tenant_id = ? AND work_date IN (?, ?) AND clock_in_at IS NOT NULL AND clock_out_at IS NULL`,
    [scope.tenantId, today, addDays(today, -1)],
  );
  return new Set(punches.filter((p) => p.work_date === today || now.getTime() - Date.parse(p.clock_in_at) < 16 * 3600_000).map((p) => p.uid));
}

async function staffDisplayName(db: SqlDatabase, uid: string, fallback = ""): Promise<string> {
  const row = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [uid]);
  return preferredStaffName(row) || fallback || uid;
}

type DutyEvalResult =
  | { kind: "cleared"; floor: number }
  | { kind: "assigned"; duty: TopUpDuty }
  | { kind: "kept"; duty: TopUpDuty }
  | { kind: "blocked"; duty: TopUpDuty }
  | { kind: "reassigned"; fromUid: string; reason: "timeout_15m" | "clocked_out"; duty: TopUpDuty; notice: TopUpReassignmentNotice }
  | { kind: "skipped"; floor: number; reason: string };

function assignDuty(doc: WorkflowDoc, floor: number, uid: string, name: string, room: string, now: Date): TopUpDuty {
  const assignedAt = now.toISOString();
  const duty: TopUpDuty = {
    floor,
    assigneeUid: uid,
    assigneeName: name,
    room,
    items: liveDutyItems(doc, floor),
    assignedAt,
    dueAt: new Date(now.getTime() + TOPUP_GRACE_MS).toISOString(),
  };
  doc.topUpDuties[dutyKey(floor)] = duty;
  return duty;
}

function evaluateTopUpDutyOnDoc(
  doc: WorkflowDoc,
  actor: { uid: string; name: string },
  floor: number,
  room: string,
  now: Date,
  clockedIn: Set<string>,
): DutyEvalResult {
  refreshDutyItems(doc);
  const shortage = liveDutyItems(doc, floor);
  if (!sumStock(shortage)) {
    if (doc.topUpDuties[dutyKey(floor)]) {
      delete doc.topUpDuties[dutyKey(floor)];
      console.info("hk_topup_duty cleared: no remaining floor shortage", { floor, uid: actor.uid, room });
    } else {
      console.info("hk_topup_duty skipped: no floor shortage", { floor, uid: actor.uid, room });
    }
    return { kind: "cleared", floor };
  }
  const store = doc.stores[storeAt(doc, floor)];
  const roomNeed = roomNeedOnFloor(doc, room);
  const roomShortage = shortageOf(availableClean(store), roomNeed);
  const current = doc.topUpDuties[dutyKey(floor)];
  if (!current) {
    const duty = assignDuty(doc, floor, actor.uid, actor.name, room, now);
    return { kind: "assigned", duty };
  }
  if (current.assigneeUid === actor.uid) {
    current.items = shortage;
    current.room = room || current.room;
    return { kind: "kept", duty: current };
  }
  const holderClockedIn = clockedIn.has(current.assigneeUid);
  if (!sumStock(roomShortage)) {
    if (holderClockedIn) {
      current.items = shortage;
      console.info("hk_topup_duty kept: floor stock covers this room", { floor, holderUid: current.assigneeUid, uid: actor.uid, room });
      return { kind: "kept", duty: current };
    }
    const duty = assignDuty(doc, floor, actor.uid, actor.name, room, now);
    const notice: TopUpReassignmentNotice = {
      id: crypto.randomUUID(),
      floor,
      toUid: current.assigneeUid,
      newAssigneeUid: actor.uid,
      newAssigneeName: actor.name,
      reassignedAt: now.toISOString(),
    };
    doc.topUpReassignmentNotices = [notice, ...doc.topUpReassignmentNotices].slice(0, 80);
    return { kind: "reassigned", fromUid: current.assigneeUid, reason: "clocked_out", duty, notice };
  }
  const timedOut = now.getTime() >= Date.parse(current.dueAt);
  if (!timedOut && holderClockedIn) {
    current.items = shortage;
    return { kind: "blocked", duty: current };
  }
  const reason: "timeout_15m" | "clocked_out" = !holderClockedIn ? "clocked_out" : "timeout_15m";
  const duty = assignDuty(doc, floor, actor.uid, actor.name, room, now);
  const notice: TopUpReassignmentNotice = {
    id: crypto.randomUUID(),
    floor,
    toUid: current.assigneeUid,
    newAssigneeUid: actor.uid,
    newAssigneeName: actor.name,
    reassignedAt: now.toISOString(),
  };
  doc.topUpReassignmentNotices = [notice, ...doc.topUpReassignmentNotices].slice(0, 80);
  return { kind: "reassigned", fromUid: current.assigneeUid, reason, duty, notice };
}

async function publishDutyEval(db: SqlDatabase, actor: SessionUser | { uid: string; role?: string }, result: DutyEvalResult, now: Date) {
  const nowIso = now.toISOString();
  if (result.kind === "assigned") {
    await createNotification(db, {
      uid: result.duty.assigneeUid,
      kind: "housekeeping",
      title: "Floor " + result.duty.floor + " linen top-up assigned to you",
      body: "Collect the Floor " + result.duty.floor + " shortfall from Main HK Store within 15 minutes.",
      refType: "floor",
      refId: String(result.duty.floor),
    }, now);
    await appendAuditLog(db, {
      actorId: actor.uid, actorRole: actor.role || "staff", action: "hk_topup_duty_assigned", entityType: "hk_workflow",
      entityId: "floor-" + result.duty.floor, details: { floor: result.duty.floor, assigneeUid: result.duty.assigneeUid, room: result.duty.room, dueAt: result.duty.dueAt, items: result.duty.items }, at: nowIso,
    });
    return;
  }
  if (result.kind === "reassigned") {
    await createNotification(db, {
      uid: result.duty.assigneeUid,
      kind: "housekeeping",
      title: "Floor " + result.duty.floor + " linen top-up assigned to you",
      body: "Collect the Floor " + result.duty.floor + " shortfall from Main HK Store within 15 minutes.",
      refType: "floor",
      refId: String(result.duty.floor),
    }, now);
    await createNotification(db, {
      uid: result.fromUid,
      kind: "housekeeping",
      title: "Floor " + result.duty.floor + " linen top-up reassigned",
      body: "Floor " + result.duty.floor + " linen top-up has been reassigned to " + result.duty.assigneeName + ".",
      refType: "floor",
      refId: String(result.duty.floor),
    }, now);
    await appendAuditLog(db, {
      actorId: actor.uid, actorRole: actor.role || "staff", action: "hk_topup_duty_reassigned", entityType: "hk_workflow",
      entityId: "floor-" + result.duty.floor, details: { fromUid: result.fromUid, toUid: result.duty.assigneeUid, floor: result.duty.floor, reason: result.reason, dueAt: result.duty.dueAt, items: result.duty.items }, at: nowIso,
    });
    return;
  }
  if (result.kind === "kept" || result.kind === "blocked" || result.kind === "cleared") return;
  console.info("hk_topup_duty skipped", result);
}

export async function assertFloorStockBeforeRoomStart(db: SqlDatabase, actor: SessionUser, roomNumber: string, now = new Date(), scope: OpsTenantScope = defaultOpsScope()) {
  if (canManageHousekeepingDispatch(actor)) {
    console.info("hk_room_start_stock_gate skipped: dispatcher start", { uid: actor.uid, room: roomNumber });
    return;
  }
  const sql = sqlFromScope(db, scope);
  const task = await sql.queryOne<{ id: string; status: string; claimed_by: string | null }>(
    "SELECT id, status, claimed_by FROM housekeeping_tasks WHERE room_number = ? AND tenant_id = ? ORDER BY updated_at DESC, created_at DESC LIMIT 1",
    [roomNumber, scope.tenantId],
  );
  if (task && String(task.status) === "in_progress") {
    console.info("hk_room_start_stock_gate skipped: room already in progress", { uid: actor.uid, room: roomNumber, taskId: task.id });
    return;
  }
  const room = await sql.queryOne<{ floor: number; room_type: string }>("SELECT floor, room_type FROM rooms WHERE room_number = ? AND tenant_id = ?", [roomNumber, scope.tenantId]);
  if (!room) throw new ApiError(404, "ROOM_NOT_FOUND", "Room not found.");
  const { doc } = await loadDoc(db, scope);
  const need = await resolveRoomNeed(db, doc, roomNumber, scope);
  const store = doc.stores[storeAt(doc, room.floor)];
  const shortage = shortageOf(availableClean(store), need);
  if (!sumStock(shortage)) {
    console.info("hk_room_start_stock_gate passed: floor store covers this room", { uid: actor.uid, room: roomNumber, floor: room.floor });
    return;
  }
  if (task && ACTIVE.has(String(task.status))) {
    await trackManualAssignment(db, task.id, now, scope);
  } else {
    console.info("hk_room_start_stock_gate queueing room before duty evaluation", { uid: actor.uid, room: roomNumber, status: task?.status ?? null });
    const stayover = (await sql.queryOne<{ occupancy_status: string }>("SELECT occupancy_status FROM rooms WHERE room_number = ? AND tenant_id = ?", [roomNumber, scope.tenantId]))?.occupancy_status === "stayover";
    await enqueueRooms(db, [{ room: roomNumber, kind: stayover ? "stayover" : "checkout" }], now, scope);
  }
  await evaluateTopUpDutyForAttendant(db, actor.uid, roomNumber, now, scope);
  const detail = Object.entries(shortage).map(([item, qty]) => item + " (short " + qty + ")").join(", ");
  throw new ApiError(409, "INSUFFICIENT_FLOOR_STOCK", store.name + " does not have enough clean stock to start Room " + roomNumber + ": " + detail + ". Top up the Floor Linen Store first.");
}

export async function evaluateTopUpDutyForAttendant(db: SqlDatabase, uid: string, room: string, now = new Date(), scope: OpsTenantScope = defaultOpsScope()) {
  const t = await sqlFromScope(db, scope).queryOne<{ floor: number; room_number: string }>(
    "SELECT r.floor, r.room_number FROM rooms r WHERE r.room_number = ? AND r.tenant_id = ?",
    [room, scope.tenantId],
  );
  if (!t) {
    console.info("hk_topup_duty skipped: room not found", { uid, room });
    return null;
  }
  const name = await staffDisplayName(db, uid);
  const clockedIn = await clockedInUidSet(db, now, scope);
  if (!clockedIn.has(uid)) {
    console.info("hk_topup_duty skipped: attendant is not clocked in", { uid, room, floor: t.floor });
    return null;
  }
  const actor = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [uid]);
  const result = await mutate(db, scope, now, (d) => evaluateTopUpDutyOnDoc(d, { uid, name }, t.floor, room, now, clockedIn));
  await publishDutyEval(db, { uid, role: actor?.role }, result, now);
  return result;
}

export async function releaseTopUpDutiesForUid(db: SqlDatabase, uid: string, now = new Date(), actorRole = "staff", scope: OpsTenantScope = defaultOpsScope()) {
  const released: TopUpDuty[] = [];
  await mutate(db, scope, now, (d) => {
    for (const [key, duty] of Object.entries(d.topUpDuties)) {
      if (duty.assigneeUid !== uid) continue;
      released.push(duty);
      delete d.topUpDuties[key];
    }
  });
  if (!released.length) {
    console.info("hk_topup_duty_released_clockout skipped: attendant held no top-up duty", { uid });
    return released;
  }
  for (const duty of released) {
    await appendAuditLog(db, {
      actorId: uid, actorRole, action: "hk_topup_duty_released_clockout", entityType: "hk_workflow",
      entityId: "floor-" + duty.floor, details: { floor: duty.floor, assigneeUid: uid, room: duty.room }, at: now.toISOString(),
    });
  }
  return released;
}

export async function releaseClockedOutTopUpDuties(db: SqlDatabase, now = new Date(), scope: OpsTenantScope = defaultOpsScope()) {
  const { doc } = await loadDoc(db, scope);
  const holders = [...new Set(Object.values(doc.topUpDuties).map((d) => d.assigneeUid))];
  if (!holders.length) {
    console.info("hk_topup_duty_released_clockout skipped: no active top-up duties");
    return;
  }
  const clockedIn = await clockedInUidSet(db, now, scope);
  for (const uid of holders) {
    if (clockedIn.has(uid)) continue;
    await releaseTopUpDutiesForUid(db, uid, now, "staff", scope);
  }
}

async function notifyHkSupervisors(db: SqlDatabase, title: string, body: string, now: Date) {
  const users = await db.all<UserRecord>("SELECT * FROM users WHERE active = 1 AND department = 'Housekeeping'");
  let sent = 0;
  for (const u of users) {
    const roles = parseUserRoles(u);
    const lead = u.role === "supervisor" || u.role === "hod" || roles.includes("hk_supervisor") || roles.includes("hk_hod");
    if (!lead) continue;
    await createNotification(db, { uid: u.uid, kind: "housekeeping", title, body, refType: "store", refId: "main" }, now);
    sent += 1;
  }
  if (!sent) console.info("hk_topup_main_store_shortfall skipped: no HK supervisor to notify", { title });
}

async function activeAttendantOnFloor(db: SqlDatabase, floor: number, now: Date, scope: OpsTenantScope): Promise<{ uid: string; room: string } | null> {
  const tasks = (await todayTasks(db, now, scope)).filter((t) => t.floor === floor && t.claimed_by && ACTIVE.has(t.status));
  const pick = tasks.find((t) => t.status === "in_progress") ?? tasks[0];
  if (!pick?.claimed_by) return null;
  return { uid: pick.claimed_by, room: pick.room_number };
}

export async function syncTopUpDutiesForFloors(db: SqlDatabase, floors: number[], now = new Date(), scope: OpsTenantScope = defaultOpsScope()) {
  const unique = [...new Set(floors.filter((f) => Number.isFinite(f) && f >= 1 && f <= 8))];
  if (!unique.length) {
    console.info("hk_topup_duty sync skipped: no floors to refresh");
    return;
  }
  await mutate(db, scope, now, (d) => {
    refreshDutyItems(d);
  });
  const { doc } = await loadDoc(db, scope);
  for (const floor of unique) {
    const shortage = floorShortage(doc, floor);
    if (!sumStock(shortage)) {
      console.info("hk_topup_duty sync skipped: floor has no shortage", { floor });
      continue;
    }
    if (doc.topUpDuties[dutyKey(floor)]) {
      console.info("hk_topup_duty items refreshed after floor queue change", { floor, items: doc.topUpDuties[dutyKey(floor)].items });
      continue;
    }
    const active = await activeAttendantOnFloor(db, floor, now, scope);
    if (!active) {
      console.info("hk_topup_duty waiting: no attendant assigned on floor yet", { floor });
      continue;
    }
    await evaluateTopUpDutyForAttendant(db, active.uid, active.room, now, scope);
  }
}

export async function runDispatch(db: SqlDatabase, now = new Date(), scope: OpsTenantScope = defaultOpsScope()) {
  const assigned: Array<{ room: string; uid: string; name: string; reason: string; shortage: Stock }> = [];
  const { doc } = await loadDoc(db, scope);
  if (!doc.queue.length) return assigned;
  const ids = doc.queue.map((q) => q.taskId);
  const sql = sqlFromScope(db, scope);
  const rows = await sql.query<{ id: string; status: string; claimed_by: string | null }>(
    "SELECT id, status, claimed_by FROM housekeeping_tasks WHERE tenant_id = ? AND id IN (SELECT value FROM json_each(?))",
    [scope.tenantId, JSON.stringify(ids)],
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const live = doc.queue.filter((q) => {
    const t = byId.get(q.taskId);
    return !!t && (t.status === "queued" || ACTIVE.has(t.status));
  });
  const waiting = live.filter((q) => !byId.get(q.taskId)?.claimed_by);
  const claimed = live.filter((q) => !!byId.get(q.taskId)?.claimed_by);
  const remaining = remainingCleanByFloor(doc, claimed);
  const reasons = new Map<string, string>();
  if (waiting.length) {
    const cands = await dispatchCandidates(db, doc, now, scope);
    const nowIso = now.toISOString();
    const pending = [...waiting];
    while (pending.length) {
      pending.sort((a, b) => {
        const ar = roomIsStockReady(remaining[a.floor] || {}, a.need) ? 0 : 1;
        const br = roomIsStockReady(remaining[b.floor] || {}, b.need) ? 0 : 1;
        return ar - br || dispatchRank(a) - dispatchRank(b) || a.queuedAt.localeCompare(b.queuedAt);
      });
      const q = pending.shift()!;
      const pick = pickAttendant(cands, q.floor);
      if (!pick) {
        console.info("hk_dispatch skipped: no available attendant", { room: q.room, floor: q.floor });
        break;
      }
      const res = await sql.execute(
        "UPDATE housekeeping_tasks SET claimed_by = ?, claimed_at = ?, status = 'claimed', version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ? AND claimed_by IS NULL",
        [pick.uid, nowIso, nowIso, q.taskId, scope.tenantId],
      );
      if (!res.changes) {
        console.info("hk_dispatch skipped: room was claimed concurrently", { room: q.room, taskId: q.taskId });
        continue;
      }
      await publishOpsEvent(scope, {
        topic: "room.assigned",
        idempotencyKey: opsEventKey("room.assigned", scope.tenantId, q.taskId, pick.uid),
        occurredAt: nowIso,
        actorId: pick.uid,
        payload: { roomNumber: q.room, taskId: q.taskId, assigneeUid: pick.uid, action: "dispatch" },
      });
      remaining[q.floor] = commitCleanNeed(remaining[q.floor] || {}, q.need);
      const c = cands.find((x) => x.uid === pick.uid)!;
      c.activeRooms += 1;
      c.roomsToday += 1;
      c.currentFloor = c.currentFloor ?? q.floor;
      c.freeAtMs = Math.max(c.freeAtMs, now.getTime() + expectedMinutesFor(q.roomType, q.kind) * 60_000);
      reasons.set(q.taskId, pick.reason);
      assigned.push({ room: q.room, uid: pick.uid, name: pick.name, reason: pick.reason, shortage: floorShortage({ ...doc, queue: live }, q.floor) });
    }
  } else {
    console.info("hk_dispatch skipped: no unassigned queued rooms");
  }
  if (assigned.length || live.length !== doc.queue.length) {
    const keep = new Set(live.map((q) => q.taskId));
    const known = new Set(ids);
    await mutate(db, scope, now, (d) => {
      d.queue = d.queue
        .filter((q) => !known.has(q.taskId) || keep.has(q.taskId))
        .map((q) => (reasons.has(q.taskId) ? { ...q, reason: reasons.get(q.taskId) } : q));
    });
  }
  for (const a of assigned) {
    await createNotification(db, {
      uid: a.uid,
      kind: "housekeeping",
      title: "Room " + a.room + " assigned to you",
      body: a.reason,
      refType: "room",
      refId: a.room,
    }, now);
    await evaluateTopUpDutyForAttendant(db, a.uid, a.room, now, scope);
  }
  return assigned;
}

export async function enqueueRooms(
  db: SqlDatabase,
  items: Array<{ room: string; kind: "checkout" | "stayover"; code?: string; priority?: string; need?: Stock }>,
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
) {
  if (!items.length) {
    console.info("enqueueRooms skipped: no rooms to queue");
    return;
  }
  const nowIso = now.toISOString();
  const sql = sqlFromScope(db, scope);
  const rooms = await sql.query<{ room_number: string; floor: number; room_type: string; block_status: string; cleanliness_status: string }>(
    "SELECT room_number, floor, room_type, block_status, cleanliness_status FROM rooms WHERE tenant_id = ? AND room_number IN (SELECT value FROM json_each(?))",
    [scope.tenantId, JSON.stringify(items.map((i) => i.room))],
  );
  const byRoom = new Map(rooms.map((r) => [r.room_number, r]));
  const queued = await mutate(db, scope, now, (doc) => {
    const out: DispatchEntry[] = [];
    const floors = new Set<number>();
    for (const it of items) {
      const r = byRoom.get(it.room);
      if (!r || r.block_status === "ooo" || r.block_status === "oos") {
        console.info("enqueueRooms skipped: room missing or blocked", { room: it.room, block: r?.block_status });
        continue;
      }
      const code = it.kind === "checkout" ? "VD" : normalizeStayoverCode(it.code || "MK");
      const need = it.need && sumStock(it.need) > 0 ? it.need : defaultRoomNeed(r.room_type, code, !!doc.extraBeds[it.room]);
      const existing = doc.queue.find((q) => q.room === it.room);
      if (existing) {
        if (it.kind === "checkout" || existing.kind === "stayover") Object.assign(existing, { kind: it.kind, code, need, priority: it.priority ?? existing.priority });
        floors.add(r.floor);
        continue;
      }
      if (r.cleanliness_status === "in_progress") {
        console.info("enqueueRooms skipped: room already in progress", { room: it.room });
        continue;
      }
      const entry: DispatchEntry = { taskId: crypto.randomUUID(), room: it.room, floor: r.floor, roomType: r.room_type, kind: it.kind, code, priority: it.priority ?? "", queuedAt: nowIso, need };
      doc.queue.push(entry);
      out.push(entry);
      floors.add(r.floor);
    }
    refreshDutyItems(doc);
    return { created: out, floors: [...floors] };
  });
  const created = queued.created;
  if (created.length) {
    await sql.execute(
      `INSERT INTO housekeeping_tasks (id, tenant_id, room_number, task_type, status, version, created_at, updated_at)
       SELECT json_extract(value, '$.taskId'), ?, json_extract(value, '$.room'), json_extract(value, '$.kind'), 'queued', 1, ?, ? FROM json_each(?)`,
      [scope.tenantId, nowIso, nowIso, JSON.stringify(created)],
    );
    await sql.execute(
      `UPDATE rooms SET cleanliness_status = 'dirty', inspection_status = 'pending', version = version + 1, updated_at = ?
       WHERE tenant_id = ? AND cleanliness_status <> 'in_progress' AND room_number IN (SELECT value FROM json_each(?))`,
      [nowIso, scope.tenantId, JSON.stringify(created.map((c) => c.room))],
    );
  }
  if (queued.floors.length) await syncTopUpDutiesForFloors(db, queued.floors, now, scope);
  else console.info("enqueueRooms skipped top-up sync: no floor queue change");
}

type PrepRoom = { room: string; floor: number; roomType: string };

async function scheduledCheckouts(db: SqlDatabase, serviceDate: string, scope: OpsTenantScope): Promise<PrepRoom[]> {
  const rows = await sqlFromScope(db, scope).query<{ room_number: string; floor: number; room_type: string; check_out: string; details_json: string }>(
    `SELECT p.room_number, r.floor, r.room_type, p.check_out, p.details_json FROM pms_room_state p JOIN rooms r ON r.room_number = p.room_number AND r.tenant_id = p.tenant_id
     WHERE p.tenant_id = ? AND p.pms_block = 'none'`,
    [scope.tenantId],
  );
  const out: PrepRoom[] = [];

  const legacy = rows.length > 0 && rows.every((r) => !r.check_out);
  const snap = new Map<string, { out: string; next: string }>();
  if (legacy) {
    const row = await db.first<{ value_json: string }>("SELECT value_json FROM settings WHERE key = 'ezee_guest_snapshot'");
    try {
      const parsed = JSON.parse(row?.value_json ?? "{}") as { rooms?: Array<{ roomNo?: string; stayKind?: string; guest?: { checkOut?: string } | null; nextArrival?: { checkOut?: string } | null }> };
      for (const s of parsed.rooms ?? []) {
        if (!s.roomNo || s.stayKind === "blocked_ooo") continue;
        snap.set(String(s.roomNo), { out: s.stayKind === "departed_today" ? "" : String(s.guest?.checkOut ?? ""), next: String(s.nextArrival?.checkOut ?? "") });
      }
    } catch (err) {
      console.error("hk_ezee_snapshot_parse_failed", err instanceof Error ? err.message : String(err));
    }
  }
  for (const r of rows) {
    let next = "";
    try { next = String((JSON.parse(r.details_json) as { nextArrival?: { checkOut?: string } }).nextArrival?.checkOut ?? ""); } catch (err) {
      console.error("hk_pms_details_parse_failed", r.room_number, err instanceof Error ? err.message : String(err));
      next = "";
    }
    const fb = snap.get(r.room_number);
    const out1 = fb ? fb.out : r.check_out;
    if (fb) next = fb.next;
    if (out1.slice(0, 10) === serviceDate || next.slice(0, 10) === serviceDate) out.push({ room: r.room_number, floor: r.floor, roomType: r.room_type });
  }
  return out;
}

function prepPlan(doc: WorkflowDoc, rooms: PrepRoom[], floor: number) {
  const mine = rooms.filter((r) => r.floor === floor);
  let need: Stock = {};
  for (const r of mine) need = addStock(need, defaultRoomNeed(r.roomType, "VD", !!doc.extraBeds[r.room]));
  return { floor, rooms: mine.map((r) => r.room), need };
}

export async function getWorkflow(db: SqlDatabase, actor: SessionUser, now = new Date(), scope: OpsTenantScope = defaultOpsScope()) {
  const { doc } = await loadDoc(db, scope);
  const kl = klParts(now);
  const serviceDate = prepServiceDate(kl.date, kl.hour);
  const base = { date: kl.date, serviceDate, extraBeds: doc.extraBeds, queue: doc.queue };
  if (!isHkStaff(actor) && !isHkLead(actor) && !hasRole(actor, "hr")) {
    if (hasRole(actor, "hod")) {
      return { ...base, duties: withDefaultDuties(doc.duties, kl.date).map((d) => dutyForDay(d, kl.date)), nightChecklist: nightChecklistFor(doc, kl), nightShiftDate: nightShiftDate(kl) };
    }
    return base;
  }
  const staff = await dispatchCandidates(db, doc, now, scope);
  const altDate = serviceDate === kl.date ? addDays(kl.date, 1) : kl.date;
  const checkouts = await scheduledCheckouts(db, serviceDate, scope);
  const alt = await scheduledCheckouts(db, altDate, scope);
  const shortages: Record<string, Stock> = {};
  for (const s of doc.stores) {
    const sh = floorShortage(doc, s.floor);
    if (sumStock(sh) > 0) shortages[s.floor] = sh;
  }
  const lastSync = await sqlFromScope(db, scope).queryOne<{ at: string | null }>("SELECT MAX(updated_at) AS at FROM pms_room_state WHERE tenant_id = ?", [scope.tenantId]);
  return {
    ...base,
    stores: doc.stores,
    staff,
    shortages,
    topUpDuties: liveTopUpDuties(doc),
    topUpReassignmentNotices: doc.topUpReassignmentNotices.filter((n) => n.toUid === actor.uid),
    soiled: doc.soiled,
    dutyHandovers: doc.dutyHandovers.filter((d) => d.date === kl.date),
    duties: withDefaultDuties(doc.duties, kl.date).map((d) => dutyForDay(d, kl.date)),
    nightChecklist: nightChecklistFor(doc, kl),
    nightShiftDate: nightShiftDate(kl),
    prep: {
      [serviceDate]: doc.stores.map((s) => prepPlan(doc, checkouts, s.floor)),
      [altDate]: doc.stores.map((s) => prepPlan(doc, alt, s.floor)),
    },
    history: canViewHousekeepingInventory(actor) ? doc.history : [],
    lastPmsSyncAt: lastSync?.at ?? null,
    roomPhotos: doc.roomPhotos || {},
  };
}

async function assertDutyAssigneeIsHkCleaningStaff(db: SqlDatabase, assignedTo: string): Promise<UserRecord | null> {
  const target = assignedTo.trim();
  if (!target || /^(unassigned|night hk|hk attendant|shift|floor attendant)$/i.test(target)) return null;
  const matched = await db.first<UserRecord>(
    "SELECT * FROM users WHERE active = 1 AND (lower(name) = lower(?) OR uid = ?) LIMIT 1",
    [target, target],
  );
  if (!matched) {
    throw new ApiError(400, "UNKNOWN_ASSIGNEE", `Duty assignee '${target}' was not found among active staff.`);
  }
  if (!isHkCleaningStaff(matched)) {
    throw new ApiError(400, "NOT_HK_CLEANING_STAFF", "Public area duties can only be assigned to Housekeeping cleaning staff, not managers or other roles.");
  }
  return matched;
}

export interface WorkflowAction {
  action?: string;
  floor?: number;
  serviceDate?: string;
  room?: string;
  code?: string;
  on?: boolean;
  stockKit?: boolean;
  need?: unknown;
  logId?: string;
  taken?: unknown;
  returned?: unknown;
  dirty?: unknown;
  stained?: unknown;
  counted?: { clean?: unknown; dirty?: unknown; stained?: unknown };
  note?: string;
  uid?: string;
  duties?: Array<{ id?: string; title?: string }>;
  duty?: Partial<FloorDuty>;
  dutyId?: string;
  taskId?: string;
  status?: string;
  items?: unknown;
  category?: string;
  noticeId?: string;
  side?: string;
  shotId?: string;
  at?: string;
  attachmentKey?: string;
}

async function releaseTask(db: SqlDatabase, t: TaskRow, nowIso: string, scope: OpsTenantScope) {
  const sql = sqlFromScope(db, scope);
  await sql.execute("UPDATE housekeeping_tasks SET claimed_by = NULL, claimed_at = NULL, started_at = NULL, expected_finish_at = NULL, status = 'queued', version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ?", [nowIso, t.id, scope.tenantId]);
  await sql.execute("UPDATE rooms SET cleanliness_status = 'dirty', version = version + 1, updated_at = ? WHERE room_number = ? AND tenant_id = ? AND cleanliness_status = 'in_progress'", [nowIso, t.room_number, scope.tenantId]);
}

function ensureQueued(d: WorkflowDoc, t: TaskRow, nowIso: string) {
  if (d.queue.some((q) => q.taskId === t.id)) return;
  const kind = t.task_type === "stayover" ? "stayover" : "checkout";
  const code = kind === "checkout" ? "VD" : "MK";
  d.queue.push({ taskId: t.id, room: t.room_number, floor: t.floor, roomType: t.room_type, kind, code, priority: "", queuedAt: nowIso, need: defaultRoomNeed(t.room_type, code, !!d.extraBeds[t.room_number]) });
}

export async function applyWorkflowAction(db: SqlDatabase, actor: SessionUser, input: WorkflowAction, now = new Date(), scope: OpsTenantScope = defaultOpsScope()) {
  const nowIso = now.toISOString();
  const kl = klParts(now);
  const floor = Number(input.floor);
  const room = String(input.room ?? "").trim();
  let result: Record<string, unknown> = {};
  const staffName = preferredStaffName(actor);

  switch (input.action) {
    case "stayover_request": {
      assertFoOrHk(actor);
      if (input.room != null && typeof input.room !== "string") throw new ApiError(400, "INVALID_ROOM", "room must be a string.");
      if (!room) throw new ApiError(400, "INVALID_ROOM", "room is required.");
      const existingRoom = await sqlFromScope(db, scope).queryOne<{ room_number: string }>(
        "SELECT room_number FROM rooms WHERE room_number = ? AND tenant_id = ?",
        [room, scope.tenantId],
      );
      if (!existingRoom) throw new ApiError(404, "ROOM_NOT_FOUND", "Room not found.");
      const code = normalizeStayoverCode(String(input.code ?? "MK"));
      if (!STAYOVER_CODES.has(code)) throw new ApiError(400, "INVALID_CODE", "Unknown stayover cleaning type.");
      await enqueueRooms(db, [{ room, kind: "stayover", code, need: cleanStock(input.need) }], now, scope);
      result = { assigned: await runDispatch(db, now, scope) };
      await publishOpsEvent(scope, {
        topic: "guest_request.created",
        idempotencyKey: opsEventKey("guest_request.created", scope.tenantId, room, nowIso),
        occurredAt: nowIso,
        actorId: actor.uid,
        payload: { roomNumber: room, kind: "stayover", code },
      });
      break;
    }
    case "extra_bed": {
      assertFoOrHk(actor);
      const r = await sqlFromScope(db, scope).queryOne<{ floor: number }>("SELECT floor FROM rooms WHERE room_number = ? AND tenant_id = ?", [room, scope.tenantId]);
      if (!r) throw new ApiError(404, "ROOM_NOT_FOUND", "Room not found.");
      const { doc } = await loadDoc(db, scope);
      let kit: Stock = {};
      if (input.on && input.stockKit && !doc.extraBeds[room] && doc.stores.some((s) => s.floor === r.floor)) {
        const res = await moveMainStore(db, CORE_EXTRA_BED, -1, actor.uid, nowIso);
        kit = res.moved;
        if (sumStock(kit)) await ledger(db, kit, "issue_room", actor.uid, "Extra bed linen Main HK Store -> Floor " + r.floor + " Linen Store", nowIso, scope);
        result = { moved: kit, unfilled: res.unfilled };
      }
      await mutate(db, scope, now, (d) => {
        if (input.on) d.extraBeds[room] = { by: staffName, at: nowIso };
        else delete d.extraBeds[room];
        for (const q of d.queue) if (q.room === room) q.need = defaultRoomNeed(q.roomType, q.code, !!input.on);
        if (sumStock(kit)) {
          const i = storeAt(d, r.floor);
          d.stores[i] = topUpFloorStore(d.stores[i], { id: crypto.randomUUID(), by: staffName, at: nowIso, reason: "Extra bed Room " + room, items: kit });
        }
        refreshDutyItems(d);
      });
      break;
    }
    case "prepare_floor": {
      assertHk(actor);
      const serviceDate = /^\d{4}-\d{2}-\d{2}$/.test(String(input.serviceDate)) ? String(input.serviceDate) : prepServiceDate(kl.date, kl.hour);
      const checkouts = await scheduledCheckouts(db, serviceDate, scope);
      const { doc } = await loadDoc(db, scope);
      const cur = doc.stores[storeAt(doc, floor)];
      if (cur.prepared && !cur.reconciliation && cur.serviceDate === serviceDate) throw new ApiError(409, "ALREADY_PREPARED", cur.name + " is already prepared.");
      const plan = prepPlan(doc, checkouts, floor);
      const need = input.need ? cleanStock(input.need) : plan.need;
      const { moved, unfilled } = await moveMainStore(db, need, -1, actor.uid, nowIso);
      await mutate(db, scope, now, (d) => {
        const i = storeAt(d, floor);
        d.stores[i] = stockFloorStore(d.stores[i], moved, plan.rooms, staffName, nowIso, serviceDate);
        refreshDutyItems(d);
      });
      await ledger(db, moved, "issue_room", actor.uid, "Night prep Main HK Store -> Floor " + floor + " Linen Store", nowIso, scope);
      result = { moved, unfilled };
      break;
    }
    case "top_up": {
      assertHk(actor);
      const claimed = await mutate(db, scope, now, (d) => {
        const duty = d.topUpDuties[dutyKey(floor)];
        if (!duty || duty.assigneeUid !== actor.uid) {
          const who = duty?.assigneeName ? " to " + duty.assigneeName : "";
          throw new ApiError(409, "TOPUP_DUTY_NOT_ASSIGNED", "Top-up duty was already completed or reassigned" + who + ".");
        }
        refreshDutyItems(d);
        const planned = floorShortage(d, floor);
        const extra = shortageOf(availableClean(d.stores[storeAt(d, floor)]), cleanStock(input.need));
        const shortage: Stock = { ...planned };
        for (const [k, v] of Object.entries(extra)) shortage[k] = Math.max(shortage[k] || 0, v);
        if (!sumStock(shortage)) throw new ApiError(400, "NO_SHORTAGE", "Floor " + floor + " Linen Store has no shortage.");
        delete d.topUpDuties[dutyKey(floor)];
        return { shortage, duty };
      });
      let moved: Stock = {};
      let unfilled: Stock = {};
      try {
        const movedRes = await moveMainStore(db, claimed.shortage, -1, actor.uid, nowIso);
        moved = movedRes.moved;
        unfilled = movedRes.unfilled;
      } catch (err) {
        await mutate(db, scope, now, (d) => {
          if (!d.topUpDuties[dutyKey(floor)]) d.topUpDuties[dutyKey(floor)] = claimed.duty;
        });
        throw err;
      }
      if (sumStock(moved)) {
        await mutate(db, scope, now, (d) => {
          const i = storeAt(d, floor);
          d.stores[i] = topUpFloorStore(d.stores[i], { id: crypto.randomUUID(), by: staffName, at: nowIso, reason: room ? "Room " + room : "Floor shortage", items: moved });
          refreshDutyItems(d);
        });
        await ledger(db, moved, "issue_room", actor.uid, "Top-up Main HK Store -> Floor " + floor + " Linen Store by " + staffName + (room ? " · Room " + room : "") + " · " + JSON.stringify(moved), nowIso, scope);
      } else {
        console.info("hk_topup_completed moved zero items from Main HK Store", { floor, uid: actor.uid, unfilled });
      }
      await appendAuditLog(db, {
        actorId: actor.uid, actorRole: actor.role, action: "hk_topup_completed", entityType: "hk_workflow",
        entityId: "floor-" + floor, details: { floor, room: room || claimed.duty.room, moved, unfilled, by: staffName }, at: nowIso,
      });
      if (sumStock(unfilled) > 0) {
        await notifyHkSupervisors(db, "Main HK Store shortfall after Floor " + floor + " top-up", staffName + " topped up Floor " + floor + " but Main HK Store is still short: " + JSON.stringify(unfilled), now);
      }
      result = { moved, unfilled };
      break;
    }
    case "ack_topup_reassignment": {
      assertHk(actor);
      const noticeId = String(input.noticeId ?? "").trim();
      if (!noticeId) throw new ApiError(400, "INVALID_NOTICE", "Reassignment notice id is required.");
      const cleared = await mutate(db, scope, now, (d) => {
        const i = d.topUpReassignmentNotices.findIndex((n) => n.id === noticeId && n.toUid === actor.uid);
        if (i < 0) return null;
        const [notice] = d.topUpReassignmentNotices.splice(i, 1);
        return notice;
      });
      if (!cleared) {
        console.info("hk_topup_reassignment_ack skipped: notice missing or not owned", { uid: actor.uid, noticeId });
        throw new ApiError(409, "NOTICE_NOT_FOUND", "This reassignment notice is already acknowledged.");
      }
      await appendAuditLog(db, {
        actorId: actor.uid, actorRole: actor.role, action: "hk_topup_reassignment_ack", entityType: "hk_workflow",
        entityId: noticeId, details: { floor: cleared.floor, newAssigneeUid: cleared.newAssigneeUid, newAssigneeName: cleared.newAssigneeName }, at: nowIso,
      });
      result = { noticeId };
      break;
    }
    case "evaluate_topup": {
      assertHk(actor);
      if (!room) throw new ApiError(400, "ROOM_REQUIRED", "Room number is required.");
      const evaluated = await evaluateTopUpDutyForAttendant(db, actor.uid, room, now, scope);
      result = { eval: evaluated };
      break;
    }
    case "room_shot": {
      assertHk(actor);
      if (!room) throw new ApiError(400, "ROOM_REQUIRED", "Room number is required.");
      const side = input.side === "after" ? "after" : input.side === "before" ? "before" : "";
      const shotId = String(input.shotId ?? "").trim();
      const attachmentKey = String(input.attachmentKey ?? "").trim();
      const at = String(input.at ?? "").trim().slice(0, 40);
      if (!side) throw new ApiError(400, "INVALID_SIDE", "Photo side must be before or after.");
      if (!ROOM_SHOT_IDS.has(shotId)) throw new ApiError(400, "INVALID_SHOT", "Unknown room photo slot.");
      if (!attachmentKey) throw new ApiError(400, "ATTACHMENT_REQUIRED", "Attachment key is required.");
      const roomRow = await sqlFromScope(db, scope).queryOne<{ room_number: string }>("SELECT room_number FROM rooms WHERE room_number = ? AND tenant_id = ?", [room, scope.tenantId]);
      if (!roomRow) throw new ApiError(404, "ROOM_NOT_FOUND", "Room not found.");
      const att = await db.first<{ key: string; uid: string }>("SELECT key, uid FROM attachments WHERE key = ?", [attachmentKey]);
      if (!att) throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "Attachment not found.");
      if (att.uid !== actor.uid && !isHkLead(actor)) throw new ApiError(403, "FORBIDDEN", "Not permitted to attach this photo.");
      await mutate(db, scope, now, (d) => {
        const cur = d.roomPhotos[room] || { before: {}, after: {}, updatedAt: nowIso };
        const nextSide = { ...(cur[side] || {}) };
        nextSide[shotId] = { at: at || nowIso, attachmentKey };
        d.roomPhotos[room] = { before: side === "before" ? nextSide : { ...(cur.before || {}) }, after: side === "after" ? nextSide : { ...(cur.after || {}) }, updatedAt: nowIso };
      });
      result = { room, side, shotId, attachmentKey };
      break;
    }
    case "room_photos_clear": {
      assertHk(actor);
      if (!room) throw new ApiError(400, "ROOM_REQUIRED", "Room number is required.");
      await mutate(db, scope, now, (d) => {
        if (!d.roomPhotos[room]) return;
        delete d.roomPhotos[room];
      });
      result = { room, cleared: true };
      break;
    }
    case "room_log": {
      assertHk(actor);
      const r = await sqlFromScope(db, scope).queryOne<{ floor: number }>("SELECT floor FROM rooms WHERE room_number = ? AND tenant_id = ?", [room, scope.tenantId]);
      if (!r) throw new ApiError(404, "ROOM_NOT_FOUND", "Room not found.");
      const log = {
        id: String(input.logId || crypto.randomUUID()).slice(0, 80),
        room,
        by: staffName,
        at: nowIso,
        taken: cleanStock(input.taken),
        returned: cleanStock(input.returned),
        dirty: cleanStock(input.dirty, CORE_LINEN),
        stained: cleanStock(input.stained, CORE_LINEN),
      };
      const over = await mutate(db, scope, now, (d) => {
        const i = storeAt(d, r.floor);
        const shortage = roomLogOverdraft(d.stores[i], log);
        d.stores[i] = logRoomStock(d.stores[i], log);
        d.queue = d.queue.filter((q) => q.room !== room);
        refreshDutyItems(d);
        return shortage;
      });
      if (over.length) {
        await appendAuditLog(db, {
          actorId: actor.uid, actorRole: actor.role, action: "hk_floor_stock_variance", entityType: "hk_workflow",
          entityId: "floor-" + r.floor, details: { floor: r.floor, room, logId: log.id, over, by: staffName }, at: nowIso,
        });
      } else {
        console.info("hk_floor_stock_variance skipped: room log stayed within available clean stock", { room, logId: log.id });
      }
      break;
    }
    case "end_shift_assign": {
      assertHk(actor);
      const { doc } = await loadDoc(db, scope);
      const me = (await dispatchCandidates(db, doc, now, scope)).find((c) => c.uid === actor.uid);
      if (!me) throw new ApiError(403, "NOT_HK_CLEANING_STAFF", "End-Shift floor returns are only for Housekeeping cleaning staff.");
      const picked = await mutate(db, scope, now, (d) => {
        const f = pickEndShiftFloor(d.stores, actor.uid, me?.currentFloor);
        if (f === null) return null;
        const s = d.stores[storeAt(d, f)];
        if (!s.endShiftUid) Object.assign(s, { endShiftUid: actor.uid, endShiftName: staffName, endShiftAssignedAt: nowIso });
        return f;
      });
      result = { floor: picked };
      break;
    }
    case "end_shift_reassign": {
      if (!isHkLead(actor)) throw new ApiError(403, "FORBIDDEN", "Only HK Supervisor or Manager can reassign a Floor Linen Store.");
      const target = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ? AND active = 1", [String(input.uid ?? "")]);
      if (!target) throw new ApiError(404, "USER_NOT_FOUND", "Staff member not found.");
      if (!isHkCleaningStaff(target)) throw new ApiError(400, "NOT_HK_CLEANING_STAFF", "End-Shift floor returns can only go to Housekeeping cleaning staff.");
      await mutate(db, scope, now, (d) => {
        const s = d.stores[storeAt(d, floor)];
        if (s.reconciliation) throw new ApiError(409, "ALREADY_RECONCILED", s.name + " is already reconciled.");
        for (const o of d.stores) if (o.endShiftUid === target.uid && !o.reconciliation) clearEndShift(o);
        Object.assign(s, { endShiftUid: target.uid, endShiftName: preferredStaffName(target), endShiftAssignedAt: nowIso });
      });
      break;
    }
    case "end_shift_submit": {
      assertHk(actor);
      assertSubmittedInventoryCounts(input.counted?.clean, "clean");
      assertSubmittedInventoryCounts(input.counted?.dirty, "dirty");
      assertSubmittedInventoryCounts(input.counted?.stained, "stained");
      const counted = {
        clean: cleanStock(input.counted?.clean),
        dirty: cleanStock(input.counted?.dirty, CORE_LINEN),
        stained: cleanStock(input.counted?.stained, CORE_LINEN),
      };
      const note = String(input.note ?? "").slice(0, 500);
      const pending = (await todayTasks(db, now, scope)).filter((t) => t.claimed_by === actor.uid && t.status === "claimed");
      const done = await mutate(db, scope, now, (d) => {
        d.staffFlags[actor.uid] = { date: kl.date, status: "ended", at: nowIso };
        for (const t of pending) ensureQueued(d, t, nowIso);
        const i = d.stores.findIndex((s) => s.endShiftUid === actor.uid && !s.reconciliation);
        if (i < 0) return null;
        d.stores[i] = reconcileFloorStore(d.stores[i], counted, staffName, nowIso, note);
        d.soiled = { dirty: addStock(d.soiled.dirty, counted.dirty), stained: addStock(d.soiled.stained, counted.stained) };
        const r = d.stores[i].reconciliation!;
        d.history = [{ ...r, floor: d.stores[i].floor, serviceDate: d.stores[i].serviceDate }, ...d.history].slice(0, 80);
        return { name: d.stores[i].name, rec: r };
      });
      if (done) {
        await moveMainStore(db, counted.clean, 1, actor.uid, nowIso);
        await ledger(db, counted.clean, "return_store", actor.uid, done.name + " -> Main HK Store", nowIso, scope);
        await ledger(db, addStock(counted.dirty, counted.stained), "return_store", actor.uid, done.name + " -> Soiled Holding (Laundry)", nowIso, scope);
      }
      for (const t of pending) await releaseTask(db, t, nowIso, scope);
      await releaseTopUpDutiesForUid(db, actor.uid, now, actor.role, scope);
      await runDispatch(db, now, scope);
      result = { reconciliation: done?.rec ?? null };
      break;
    }
    case "approve_variance": {
      if (!isHkLead(actor)) throw new ApiError(403, "FORBIDDEN", "Only HK Supervisor or Manager can approve variances.");
      await mutate(db, scope, now, (d) => {
        const s = d.stores[storeAt(d, floor)];
        if (!s.reconciliation) throw new ApiError(400, "NOT_RECONCILED", "No reconciliation to approve.");
        s.reconciliation.approvedBy = staffName;
        s.reconciliation.approvalNote = String(input.note ?? "").slice(0, 300);
      });
      break;
    }
    case "send_soiled": {
      if (!isHkLead(actor)) throw new ApiError(403, "FORBIDDEN", "Only HK Supervisor or Manager can send out laundry.");
      const cat = input.category === "stained" ? "stained" : "dirty";
      const items = cleanStock(input.items, CORE_LINEN);
      const sent = await mutate(db, scope, now, (d) => {
        const out: Stock = {};
        for (const [k, v] of Object.entries(items)) {
          const q = Math.min(v, d.soiled[cat][k] || 0);
          if (q > 0) { out[k] = q; d.soiled[cat][k] -= q; }
        }
        return out;
      });
      await ledger(db, sent, "send_vendor", actor.uid, "Soiled Holding -> Linen Vendor (" + cat + ")", nowIso, scope);
      result = { sent };
      break;
    }
    case "emergency_leave": {
      if (!isManagerLike(actor)) {
        throw new ApiError(403, "EL_MANAGER_ONLY", "Only HOD, HR, HM, Admin, or Superuser may record Emergency Leave.");
      }
      const uid = input.uid && input.uid !== actor.uid ? String(input.uid) : actor.uid;
      const tasks = (await todayTasks(db, now, scope)).filter((t) => t.claimed_by === uid && ACTIVE.has(t.status));
      const current = tasks.find((t) => t.status === "in_progress") ?? tasks[0];
      const duties = (Array.isArray(input.duties) ? input.duties : []).slice(0, 20).map((x) => ({ id: String(x.id ?? "").slice(0, 80), title: String(x.title ?? "").slice(0, 160) })).filter((x) => x.id);
      await mutate(db, scope, now, (d) => {
        d.staffFlags[uid] = { date: kl.date, status: "el", at: nowIso };
        for (const s of d.stores) if (s.endShiftUid === uid && !s.reconciliation) clearEndShift(s);
        for (const t of tasks) ensureQueued(d, t, nowIso);
      });
      for (const t of tasks) await releaseTask(db, t, nowIso, scope);
      await releaseTopUpDutiesForUid(db, uid, now, actor.role, scope);
      const assigned = await runDispatch(db, now, scope);
      const { doc } = await loadDoc(db, scope);
      const cands = await dispatchCandidates(db, doc, now, scope);
      const handovers: DutyHandover[] = duties.map((x) => {
        const m = /floor\s*(\d)/i.exec(x.title);
        const f = m ? Number(m[1]) : current?.floor ?? 1;
        const pool = cands.filter((c) => c.available);
        const fallback = [...pool].sort((a, b) => a.roomsToday - b.roomsToday)[0];
        const pick = pickAttendant(pool, f) ?? (fallback ? { uid: fallback.uid, name: fallback.name } : null);
        if (pick) cands.find((y) => y.uid === pick.uid)!.roomsToday += 1;
        return { dutyId: x.id, title: x.title, fromUid: uid, toUid: pick?.uid ?? null, toName: pick?.name ?? "Unassigned", at: nowIso, date: kl.date };
      });
      if (handovers.length) await mutate(db, scope, now, (d) => {
        d.dutyHandovers = [...handovers, ...d.dutyHandovers].slice(0, 100);
        for (const h of handovers) {
          const duty = d.duties.find((x) => x.id === h.dutyId);
          if (duty) duty.assignedTo = h.toUid ? h.toName : "";
        }
      });
      result = { room: current?.room_number ?? null, reassignedTo: assigned.find((a) => a.room === current?.room_number)?.name ?? null, duties: handovers };
      break;
    }
    case "night_checklist": {
      assertHk(actor);
      const id = String(input.taskId ?? "");
      const status = String(input.status ?? "");
      const task = NIGHT_CHECKLIST.find((x) => x.id === id);
      if (!task) throw new ApiError(400, "INVALID_TASK", "Unknown night shift checklist task.");
      if (status !== "not_done" && status !== "started" && status !== "done") throw new ApiError(400, "INVALID_STATUS", "Status must be not_done, started or done.");
      await mutate(db, scope, now, (d) => {
        const night = nightShiftDate(kl);
        const period = task.schedule === "Weekly" ? isoWeekKey(night) : night;
        const map = { ...(d.nightChecklist ?? {}) };
        const prev = map[id] && map[id].period === period ? map[id] : undefined;
        const next: NightChecklistStatus = { status: status as NightChecklistStatus["status"], period };
        if (status === "started") {
          next.startedBy = staffName; next.startedAt = nowIso;
        } else if (status === "done") {
          next.startedBy = prev?.startedBy ?? staffName; next.startedAt = prev?.startedAt ?? nowIso;
          next.doneBy = staffName; next.doneAt = nowIso;
        }
        map[id] = next;
        d.nightChecklist = map;
      });
      result = { taskId: id, status };
      break;
    }
    case "duty_save": {
      assertHk(actor);
      const duty = cleanDuty(input.duty ?? {}, kl.date);
      if (!duty.id || !duty.name) throw new ApiError(400, "INVALID_DUTY", "Duty name is required.");
      const assigneeRow = await assertDutyAssigneeIsHkCleaningStaff(db, duty.assignedTo);
      const resolvedUid = assigneeRow?.uid ?? "";
      const resolvedName = assigneeRow?.name ?? duty.assignedTo;
      await mutate(db, scope, now, (d) => {
        const i = d.duties.findIndex((x) => x.id === duty.id);
        if (i < 0) {
          if (!isHkLead(actor)) throw new ApiError(403, "FORBIDDEN", "Only HK Supervisor or Manager can add duties.");
          if (d.duties.length >= 100) throw new ApiError(400, "TOO_MANY_DUTIES", "Too many duties.");
          d.duties.push({ ...duty, assignedTo: resolvedName, assignedToUid: resolvedUid, assignedBy: actor.name } as FloorDuty);
          return;
        }
        const cur = d.duties[i] as FloorDuty & { assignedToUid?: string };
        const ownsCur = cur.assignedToUid ? cur.assignedToUid === actor.uid : cur.assignedTo === actor.name;
        if (isHkLead(actor)) {
          d.duties[i] = { ...duty, assignedTo: resolvedName, assignedToUid: resolvedUid, assignedBy: cur.assignedTo === resolvedName ? cur.assignedBy : actor.name } as FloorDuty;
        } else if (ownsCur || !cur.assignedTo) {
          const taker = cur.assignedTo || (duty.started || duty.ended ? actor.name : "");
          const takerUid = cur.assignedToUid || (duty.started || duty.ended ? actor.uid : "");
          d.duties[i] = { ...duty, name: cur.name, area: cur.area, assignedTo: taker, assignedToUid: takerUid, assignedBy: cur.assignedBy, schedule: cur.schedule, roleGroup: cur.roleGroup, steps: cur.steps } as FloorDuty;
        } else {
          throw new ApiError(403, "FORBIDDEN", "This duty is assigned to someone else.");
        }
      });
      break;
    }
    case "duty_remove": {
      if (!isHkLead(actor)) throw new ApiError(403, "FORBIDDEN", "Only HK Supervisor or Manager can remove duties.");
      if (DEFAULT_PUBLIC_DUTIES.some((d) => d.id === String(input.dutyId ?? ""))) throw new ApiError(400, "STANDARD_DUTY", "Standard public area duties cannot be removed.");
      await mutate(db, scope, now, (d) => { d.duties = d.duties.filter((x) => x.id !== String(input.dutyId ?? "")); });
      break;
    }
    case "dispatch": {
      if (!canManageHousekeepingDispatch(actor)) throw new ApiError(403, "FORBIDDEN", "Not permitted.");
      result = { assigned: await runDispatch(db, now, scope) };
      break;
    }
    default:
      throw new ApiError(400, "INVALID_ACTION", "Unknown housekeeping workflow action.");
  }
  await appendAuditLog(db, {
    actorId: actor.uid, actorRole: actor.role, action: "hk_workflow." + input.action, entityType: "hk_workflow",
    entityId: room || (Number.isFinite(floor) ? "floor-" + floor : actor.uid), details: { action: input.action }, at: nowIso,
  });
  return { result, workflow: await getWorkflow(db, actor, now, scope) };
}

export async function trackManualAssignment(db: SqlDatabase, taskId: string, now = new Date(), scope: OpsTenantScope = defaultOpsScope()) {
  const t = await sqlFromScope(db, scope).queryOne<TaskRow>(
    "SELECT t.id, t.room_number, t.task_type, t.status, t.claimed_by, t.claimed_at, t.started_at, t.expected_finish_at, t.completed_at, t.updated_at, r.floor, r.room_type FROM housekeeping_tasks t JOIN rooms r ON r.room_number = t.room_number AND r.tenant_id = t.tenant_id WHERE t.id = ? AND t.tenant_id = ?",
    [taskId, scope.tenantId],
  );
  if (!t || !ACTIVE.has(t.status)) {
    console.info("trackManualAssignment skipped: task missing or not active", { taskId, status: t?.status });
    return;
  }
  await mutate(db, scope, now, (d) => {
    ensureQueued(d, t, now.toISOString());
    refreshDutyItems(d);
  });
  if (!t.claimed_by) {
    console.info("trackManualAssignment skipped duty eval: task has no claimant", { taskId });
    return;
  }
  await evaluateTopUpDutyForAttendant(db, t.claimed_by, t.room_number, now, scope);
}
