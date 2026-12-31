import { klParts, type SqlDatabase } from "./db.ts";
import { availableClean, type FloorLinenStore, type Stock } from "./hk-workflow-core.ts";

export interface StoreStockView {
  id: string;
  name: string;
  clean: Stock;
  dirty: Stock;
  stained: Stock;
  topUpDuties: Array<{ id: string; floor: number; status: string; assignedTo: string }>;
}

export interface RoomView {
  roomNumber: string;
  floor: number;
  occupancy: string;
  cleanliness: string;
  inspection: string;
  block: string;
}

export interface QueueView {
  taskId: string;
  room: string;
  floor: number;
  kind: string;
  code: string;
}

export interface ClockInView {
  uid: string;
  name: string;
  role: string;
  department: string;
  clockInTime: string;
  workDate: string;
}

export interface NamedStatus {
  id: string;
  label: string;
  status: string;
}

export interface OpsSnapshot {
  capturedAt: string;
  mainStore: StoreStockView;
  floorStores: StoreStockView[];
  rooms: RoomView[];
  cleaningQueue: QueueView[];
  pci: NamedStatus[];
  maintenance: NamedStatus[];
  guestRequests: NamedStatus[];
  staffRequests: NamedStatus[];
  clockIns: ClockInView[];
}

export interface ActiveUserView {
  uid: string;
  name: string;
  nickname: string;
  role: string;
  department: string;
  mobile: string | null;
}

function asStock(value: unknown): Stock {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Stock = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const n = Number(v);
    if (Number.isFinite(n) && n !== 0) out[k] = n;
  }
  return out;
}

function linenCleanFromSettings(raw: unknown): { clean: Stock; stained: Stock } {
  const clean: Stock = {};
  const stained: Stock = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { clean, stained };
  for (const [item, row] of Object.entries(raw as Record<string, unknown>)) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const normal = Number(rec.normal ?? rec.stock ?? 0);
    const stain = Number(rec.stained ?? 0);
    if (Number.isFinite(normal) && normal !== 0) clean[item] = normal;
    if (Number.isFinite(stain) && stain !== 0) stained[item] = stain;
  }
  return { clean, stained };
}

async function readSettingJson(db: SqlDatabase, key: string): Promise<unknown> {
  const row = await db.first<{ value_json: string }>("SELECT value_json FROM settings WHERE key = ?", [key]);
  if (!row) {
    console.error("test_rig.setting_missing", key);
    return null;
  }
  try {
    return JSON.parse(row.value_json);
  } catch (err) {
    console.error("test_rig.setting_json_invalid", key, err instanceof Error ? err.message : String(err));
    return null;
  }
}

function diffStock(label: string, before: Stock, after: Stock): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const lines: string[] = [];
  for (const key of [...keys].sort()) {
    const a = before[key] || 0;
    const b = after[key] || 0;
    if (a !== b) lines.push(label + " " + key + ": " + a + " → " + b);
  }
  return lines;
}

export async function captureOpsSnapshot(db: SqlDatabase, now = new Date()): Promise<OpsSnapshot> {
  const linenRaw = await readSettingJson(db, "linen_inventory");
  const amenRaw = await readSettingJson(db, "amenities_inventory");
  const linen = linenCleanFromSettings(linenRaw);
  const amen = linenCleanFromSettings(amenRaw);
  const mainClean = { ...linen.clean, ...amen.clean };
  const mainStained = { ...linen.stained };

  const workflowRow = await db.first<{ state_json: string }>(
    "SELECT state_json FROM hk_workflow_state WHERE id = ? AND tenant_id = ?",
    ["current", "myciti"],
  );
  let stores: FloorLinenStore[] = [];
  let queue: QueueView[] = [];
  let topUpDuties: StoreStockView["topUpDuties"] = [];
  if (workflowRow) {
    try {
      const doc = JSON.parse(workflowRow.state_json) as {
        stores?: FloorLinenStore[];
        queue?: Array<{ taskId: string; room: string; floor: number; kind: string; code: string }>;
        topUpDuties?: Record<string, { floor?: number; assigneeUid?: string; assigneeName?: string; room?: string }>;
      };
      stores = Array.isArray(doc.stores) ? doc.stores : [];
      queue = Array.isArray(doc.queue)
        ? doc.queue.map((q) => ({
            taskId: String(q.taskId || ""),
            room: String(q.room || ""),
            floor: Number(q.floor || 0),
            kind: String(q.kind || ""),
            code: String(q.code || ""),
          }))
        : [];
      const duties = doc.topUpDuties && typeof doc.topUpDuties === "object" ? Object.entries(doc.topUpDuties) : [];
      topUpDuties = duties.map(([id, d]) => ({
        id,
        floor: Number(d.floor || 0),
        status: d.room ? "room " + d.room : "assigned",
        assignedTo: String(d.assigneeName || d.assigneeUid || ""),
      }));
    } catch (err) {
      console.error("test_rig.workflow_json_invalid", err instanceof Error ? err.message : String(err));
    }
  } else {
    console.error("test_rig.workflow_missing", "hk_workflow_state current row not found");
  }

  const floorStores: StoreStockView[] = stores.map((store) => ({
    id: "floor-" + store.floor,
    name: store.name || "Floor " + store.floor + " Linen Store",
    clean: availableClean(store),
    dirty: asStock(store.dirty),
    stained: asStock(store.stained),
    topUpDuties: topUpDuties.filter((d) => d.floor === store.floor),
  }));

  const rooms = await db.all<{
    room_number: string;
    floor: number;
    occupancy_status: string;
    cleanliness_status: string;
    inspection_status: string;
    block_status: string;
  }>(
    "SELECT room_number, floor, occupancy_status, cleanliness_status, inspection_status, block_status FROM rooms WHERE tenant_id = ? ORDER BY room_number",
    ["myciti"],
  );

  const pci = await db.all<{ id: string; room_number: string; status: string }>(
    "SELECT id, room_number, status FROM pci_requests WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100",
    ["myciti"],
  );
  const maintenance = await db.all<{ id: string; title: string; status: string }>(
    "SELECT id, title, status FROM maintenance_tickets WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100",
    ["myciti"],
  );
  const guestRequests = await db.all<{ id: string; room_number: string; category: string; status: string }>(
    "SELECT id, room_number, category, status FROM guest_requests WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100",
    ["myciti"],
  );
  const staffRequests = await db.all<{ id: string; room_or_area: string; status: string }>(
    "SELECT id, room_or_area, status FROM staff_requests WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100",
    ["myciti"],
  );

  const today = klParts(now).date;
  const clockIns = await db.all<{
    uid: string;
    name: string;
    nickname: string | null;
    role: string;
    department: string;
    clock_in_time: string | null;
    work_date: string;
  }>(
    `SELECT l.uid, u.name, u.nickname, u.role, u.department, l.clock_in_time, l.work_date
     FROM attendance_daily_ledger l
     JOIN users u ON u.uid = l.uid
     WHERE l.tenant_id = ? AND l.work_date = ? AND l.clock_in_at IS NOT NULL AND l.clock_out_at IS NULL
     ORDER BY u.name`,
    ["myciti", today],
  );

  return {
    capturedAt: now.toISOString(),
    mainStore: {
      id: "main",
      name: "Main HK Store",
      clean: mainClean,
      dirty: {},
      stained: mainStained,
      topUpDuties: [],
    },
    floorStores,
    rooms: rooms.map((r) => ({
      roomNumber: r.room_number,
      floor: r.floor,
      occupancy: r.occupancy_status,
      cleanliness: r.cleanliness_status,
      inspection: r.inspection_status,
      block: r.block_status,
    })),
    cleaningQueue: queue,
    pci: pci.map((p) => ({ id: p.id, label: "PCI " + p.room_number, status: p.status })),
    maintenance: maintenance.map((m) => ({ id: m.id, label: m.title, status: m.status })),
    guestRequests: guestRequests.map((g) => ({ id: g.id, label: g.category + " " + g.room_number, status: g.status })),
    staffRequests: staffRequests.map((s) => ({ id: s.id, label: s.room_or_area, status: s.status })),
    clockIns: clockIns.map((c) => ({
      uid: c.uid,
      name: (c.nickname && c.nickname.trim()) || c.name,
      role: c.role,
      department: c.department,
      clockInTime: c.clock_in_time || "",
      workDate: c.work_date,
    })),
  };
}

function namedMap(rows: NamedStatus[]): Map<string, NamedStatus> {
  return new Map(rows.map((r) => [r.id, r]));
}

function diffNamed(kind: string, before: NamedStatus[], after: NamedStatus[]): string[] {
  const lines: string[] = [];
  const prev = namedMap(before);
  const next = namedMap(after);
  for (const [id, row] of next) {
    const old = prev.get(id);
    if (!old) lines.push(kind + " added: " + row.label + " (" + row.status + ")");
    else if (old.status !== row.status) lines.push(kind + " " + row.label + ": " + old.status + " → " + row.status);
  }
  for (const [id, row] of prev) {
    if (!next.has(id)) lines.push(kind + " removed: " + row.label);
  }
  return lines;
}

export function diffOpsSnapshots(before: OpsSnapshot, after: OpsSnapshot): string[] {
  const lines: string[] = [];
  lines.push(...diffStock("Main Store clean", before.mainStore.clean, after.mainStore.clean));
  lines.push(...diffStock("Main Store stained", before.mainStore.stained, after.mainStore.stained));

  const beforeFloors = new Map(before.floorStores.map((s) => [s.id, s]));
  for (const store of after.floorStores) {
    const prev = beforeFloors.get(store.id);
    if (!prev) {
      lines.push(store.name + " appeared");
      continue;
    }
    lines.push(...diffStock(store.name + " clean", prev.clean, store.clean));
    lines.push(...diffStock(store.name + " dirty", prev.dirty, store.dirty));
    lines.push(...diffStock(store.name + " stained", prev.stained, store.stained));
    const prevDuties = prev.topUpDuties.map((d) => d.id + ":" + d.status).join(",");
    const nextDuties = store.topUpDuties.map((d) => d.id + ":" + d.status).join(",");
    if (prevDuties !== nextDuties) {
      lines.push(store.name + " top-up duties: " + (prevDuties || "none") + " → " + (nextDuties || "none"));
    }
  }

  const beforeRooms = new Map(before.rooms.map((r) => [r.roomNumber, r]));
  for (const room of after.rooms) {
    const prev = beforeRooms.get(room.roomNumber);
    if (!prev) {
      lines.push("Room " + room.roomNumber + " added");
      continue;
    }
    if (prev.cleanliness !== room.cleanliness || prev.inspection !== room.inspection || prev.occupancy !== room.occupancy || prev.block !== room.block) {
      lines.push(
        "Room " +
          room.roomNumber +
          ": " +
          prev.cleanliness +
          "/" +
          prev.inspection +
          " → " +
          room.cleanliness +
          "/" +
          room.inspection,
      );
    }
  }

  const beforeQueue = before.cleaningQueue.map((q) => q.room + ":" + q.kind).join(",");
  const afterQueue = after.cleaningQueue.map((q) => q.room + ":" + q.kind).join(",");
  if (beforeQueue !== afterQueue) {
    lines.push("Cleaning queue: " + (beforeQueue || "empty") + " → " + (afterQueue || "empty"));
  }

  lines.push(...diffNamed("PCI", before.pci, after.pci));
  lines.push(...diffNamed("Maintenance", before.maintenance, after.maintenance));
  lines.push(...diffNamed("Guest request", before.guestRequests, after.guestRequests));
  lines.push(...diffNamed("Staff request", before.staffRequests, after.staffRequests));

  const beforeClock = new Map(before.clockIns.map((c) => [c.uid, c]));
  const afterClock = new Map(after.clockIns.map((c) => [c.uid, c]));
  for (const [uid, row] of afterClock) {
    if (!beforeClock.has(uid)) lines.push(row.name + " clocked in (" + row.department + ")");
  }
  for (const [uid, row] of beforeClock) {
    if (!afterClock.has(uid)) lines.push(row.name + " clocked out (" + row.department + ")");
  }

  if (lines.length === 0) {
    lines.push("No inventory or workflow field changed");
  }
  return lines;
}

export async function listActiveUsers(db: SqlDatabase): Promise<ActiveUserView[]> {
  const rows = await db.all<{
    uid: string;
    name: string;
    nickname: string | null;
    role: string;
    department: string;
    mobile: string | null;
  }>("SELECT uid, name, nickname, role, department, mobile FROM users WHERE active = 1 AND pending = 0 ORDER BY role, department, name");
  return rows.map((r) => ({
    uid: r.uid,
    name: r.name,
    nickname: (r.nickname && r.nickname.trim()) || r.name,
    role: r.role,
    department: r.department,
    mobile: r.mobile,
  }));
}
