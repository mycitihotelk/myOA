export const CORE_LINEN = ["Bedsheet T", "Bedsheet Q", "Duvet T", "Duvet Q", "P.case", "B.towel", "B.mat"] as const;
export const CORE_AMENITIES = ["Coffee", "Sugar", "Tea", "Creamer", "Stirrer", "Soap", "Bath gel", "Shampoo", "Tissue roll", "Plastic bag (blue)", "Plastic bag (white)"] as const;
export const CORE_ITEMS: readonly string[] = [...CORE_LINEN, ...CORE_AMENITIES];
export const FLOORS = [1, 2, 3, 4, 5, 6, 7, 8] as const;

export type Stock = Record<string, number>;

export interface RoomStockLog {
  id: string;
  room: string;
  by: string;
  at: string;
  taken: Stock;
  returned: Stock;
  dirty: Stock;
  stained: Stock;
}

export interface FloorTopUp {
  id: string;
  by: string;
  at: string;
  reason: string;
  items: Stock;
}

export interface FloorReconciliation {
  by: string;
  at: string;
  expected: { clean: Stock; dirty: Stock; stained: Stock };
  counted: { clean: Stock; dirty: Stock; stained: Stock };
  variance: { clean: Stock; dirty: Stock; stained: Stock };
  totalVariance: number;
  note: string;
  approvedBy?: string;
  approvalNote?: string;
}

export interface FloorLinenStore {
  floor: number;
  name: string;
  serviceDate: string;
  prepared: boolean;
  preparedBy: string;
  preparedAt: string;
  prepRooms: string[];
  stocked: Stock;
  toppedUp: Stock;
  taken: Stock;
  returned: Stock;
  dirty: Stock;
  stained: Stock;
  topUps: FloorTopUp[];
  roomLogs: RoomStockLog[];
  endShiftUid?: string;
  endShiftName?: string;
  endShiftAssignedAt?: string;
  reconciliation?: FloorReconciliation;
}

export function floorStoreName(floor: number): string {
  return "Floor " + floor + " Linen Store";
}

export function emptyFloorStore(floor: number, serviceDate = ""): FloorLinenStore {
  return {
    floor,
    name: floorStoreName(floor),
    serviceDate,
    prepared: false,
    preparedBy: "",
    preparedAt: "",
    prepRooms: [],
    stocked: {},
    toppedUp: {},
    taken: {},
    returned: {},
    dirty: {},
    stained: {},
    topUps: [],
    roomLogs: [],
  };
}

export function emptyFloorStores(serviceDate = ""): FloorLinenStore[] {
  return FLOORS.map((f) => emptyFloorStore(f, serviceDate));
}

export function cleanStock(raw: unknown, allowed: readonly string[] = CORE_ITEMS): Stock {
  const out: Stock = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const k of allowed) {
    const v = Number((raw as Record<string, unknown>)[k]);
    if (Number.isFinite(v) && v > 0) out[k] = Math.min(10000, Math.floor(v));
  }
  return out;
}

export function addStock(a: Stock, b: Stock): Stock {
  const out: Stock = { ...a };
  for (const [k, v] of Object.entries(b)) {
    if (v) out[k] = (out[k] || 0) + v;
  }
  return out;
}

export function sumStock(s: Stock, keys: readonly string[] = CORE_ITEMS): number {
  return keys.reduce((t, k) => t + (s[k] || 0), 0);
}

/** Expected clean stock = Night Shift Stocked + Dynamic Top-Ups - Taken + Unused Returned. */
export function expectedClean(store: FloorLinenStore): Stock {
  const out: Stock = {};
  for (const k of CORE_ITEMS) {
    const v = (store.stocked[k] || 0) + (store.toppedUp[k] || 0) - (store.taken[k] || 0) + (store.returned[k] || 0);
    if (v !== 0) out[k] = v;
  }
  return out;
}

export function availableClean(store: FloorLinenStore): Stock {
  const out: Stock = {};
  if (store.reconciliation) return out;
  for (const [k, v] of Object.entries(expectedClean(store))) if (v > 0) out[k] = v;
  return out;
}

export function shortageOf(have: Stock, need: Stock): Stock {
  const out: Stock = {};
  for (const k of CORE_ITEMS) {
    const gap = (need[k] || 0) - Math.max(0, have[k] || 0);
    if (gap > 0) out[k] = gap;
  }
  return out;
}

export function roomIsStockReady(have: Stock, need: Stock): boolean {
  return sumStock(shortageOf(have, need)) === 0;
}

export function commitCleanNeed(have: Stock, need: Stock): Stock {
  const out: Stock = { ...have };
  for (const k of CORE_ITEMS) {
    const left = Math.max(0, (out[k] || 0) - (need[k] || 0));
    if (left > 0) out[k] = left;
    else delete out[k];
  }
  return out;
}

export function stockFloorStore(store: FloorLinenStore, items: Stock, rooms: string[], by: string, at: string, serviceDate: string): FloorLinenStore {
  const base = store.reconciliation ? emptyFloorStore(store.floor, serviceDate) : store;
  return {
    ...base,
    serviceDate,
    prepared: true,
    preparedBy: by,
    preparedAt: at,
    prepRooms: rooms,
    stocked: addStock(base.stocked, items),
  };
}

export function topUpFloorStore(store: FloorLinenStore, topUp: FloorTopUp): FloorLinenStore {
  const base = store.reconciliation ? emptyFloorStore(store.floor, store.serviceDate) : store;
  return { ...base, toppedUp: addStock(base.toppedUp, topUp.items), topUps: [topUp, ...base.topUps] };
}

/** Items a room log would take beyond the floor store's available clean stock (empty for an already-recorded log). */
export function roomLogOverdraft(store: FloorLinenStore, log: Pick<RoomStockLog, "id" | "taken">): { item: string; wanted: number; available: number }[] {
  if (store.roomLogs.some((l) => l.id === log.id)) return [];
  const have = availableClean(store);
  return CORE_ITEMS.filter((k) => (log.taken[k] || 0) > (have[k] || 0)).map((k) => ({ item: k, wanted: log.taken[k], available: have[k] || 0 }));
}

export function logRoomStock(store: FloorLinenStore, log: RoomStockLog): FloorLinenStore {
  if (store.roomLogs.some((l) => l.id === log.id)) return store;
  const base = store.reconciliation ? emptyFloorStore(store.floor, store.serviceDate) : store;
  const returned: Stock = {};
  for (const [k, v] of Object.entries(log.returned)) {
    const capped = Math.min(v, log.taken[k] || 0);
    if (capped > 0) returned[k] = capped;
  }
  const entry = { ...log, returned };
  return {
    ...base,
    taken: addStock(base.taken, entry.taken),
    returned: addStock(base.returned, entry.returned),
    dirty: addStock(base.dirty, entry.dirty),
    stained: addStock(base.stained, entry.stained),
    roomLogs: [entry, ...base.roomLogs],
  };
}

export function varianceOf(expected: Stock, counted: Stock, keys: readonly string[] = CORE_ITEMS): Stock {
  const out: Stock = {};
  for (const k of keys) {
    const d = (counted[k] || 0) - (expected[k] || 0);
    if (d !== 0) out[k] = d;
  }
  return out;
}

export function reconcileFloorStore(
  store: FloorLinenStore,
  counted: { clean: Stock; dirty: Stock; stained: Stock },
  by: string,
  at: string,
  note: string,
): FloorLinenStore {
  const expected = { clean: expectedClean(store), dirty: { ...store.dirty }, stained: { ...store.stained } };
  const variance = {
    clean: varianceOf(expected.clean, counted.clean),
    dirty: varianceOf(expected.dirty, counted.dirty, CORE_LINEN),
    stained: varianceOf(expected.stained, counted.stained, CORE_LINEN),
  };
  const totalVariance = [variance.clean, variance.dirty, variance.stained].reduce(
    (t, s) => t + Object.values(s).reduce((a, b) => a + b, 0),
    0,
  );
  return { ...store, reconciliation: { by, at, expected, counted, variance, totalVariance, note } };
}

export function hasVariance(rec: FloorReconciliation): boolean {
  return [rec.variance.clean, rec.variance.dirty, rec.variance.stained].some((s) => Object.keys(s).length > 0);
}

function storeActivity(s: FloorLinenStore): number {
  return sumStock(s.stocked) + sumStock(s.toppedUp) + sumStock(s.taken) + sumStock(s.dirty) + sumStock(s.stained);
}

/** One unreconciled floor store per staff member; keeps an existing assignment. */
export function pickEndShiftFloor(stores: FloorLinenStore[], uid: string, nearFloor?: number): number | null {
  const mine = stores.find((s) => s.endShiftUid === uid);
  if (mine) return mine.floor;
  const open = stores.filter((s) => !s.endShiftUid && !s.reconciliation);
  if (!open.length) return null;
  const ref = nearFloor && nearFloor > 0 ? nearFloor : 1;
  const sorted = [...open].sort((a, b) => {
    const aa = storeActivity(a) > 0 || a.prepared ? 0 : 1;
    const bb = storeActivity(b) > 0 || b.prepared ? 0 : 1;
    if (aa !== bb) return aa - bb;
    const da = Math.abs(a.floor - ref);
    const db = Math.abs(b.floor - ref);
    return da - db || a.floor - b.floor;
  });
  return sorted[0].floor;
}

export interface DispatchCandidate {
  uid: string;
  name: string;
  available: boolean;
  /** Rooms currently assigned and not finished. */
  activeRooms: number;
  /** Rooms handled today, including active ones. */
  roomsToday: number;
  /** Epoch ms when the attendant is expected to be free. */
  freeAtMs: number;
  currentFloor?: number;
}

export interface DispatchPick {
  uid: string;
  name: string;
  reason: string;
}

export function pickAttendant(candidates: DispatchCandidate[], floor: number): DispatchPick | null {
  const pool = candidates.filter((c) => c.available);
  if (!pool.length) return null;
  const dist = (c: DispatchCandidate) => (c.currentFloor ? Math.abs(c.currentFloor - floor) : 99);
  const balance = (a: DispatchCandidate, b: DispatchCandidate) =>
    a.roomsToday - b.roomsToday || dist(a) - dist(b) || a.name.localeCompare(b.name);

  const free = pool.filter((c) => c.activeRooms === 0);
  if (free.length) {
    const best = [...free].sort(balance)[0];
    const where = best.currentFloor === floor ? " · already on Floor " + floor : best.currentFloor ? " · nearest from Floor " + best.currentFloor : "";
    return { uid: best.uid, name: best.name, reason: "Free now · " + best.roomsToday + " room(s) today" + where };
  }
  const next = pool.filter((c) => c.activeRooms === 1);
  if (!next.length) return null;
  const best = [...next].sort((a, b) => a.freeAtMs - b.freeAtMs || balance(a, b))[0];
  return { uid: best.uid, name: best.name, reason: "Next to finish · " + best.roomsToday + " room(s) today" };
}

export function dispatchRank(r: { priority?: string; kind?: string }): number {
  if (r.priority === "Early Check-in") return 0;
  if (r.priority === "Urgent") return 1;
  if (r.priority === "VIP") return 2;
  return r.kind === "Stayover" || r.kind === "stayover" ? 4 : 3;
}

export function expectedMinutesFor(roomType: string, kind: string): number {
  if (kind === "Stayover" || kind === "stayover") return 20;
  if (roomType === "Suite") return 45;
  if (roomType === "Family") return 40;
  if (roomType === "Deluxe" || roomType === "Triple") return 35;
  return 30;
}

/** Night shift prepares for the coming morning: before noon that is today, otherwise tomorrow. */
export function prepServiceDate(todayYmd: string, hour: number): string {
  if (hour < 12) return todayYmd;
  const d = new Date(todayYmd + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

const LINEN_TABLE: Record<string, number[]> = {
  Family: [2, 1, 2, 1, 4, 4, 2],
  Suite: [0, 2, 0, 2, 4, 4, 2],
  Triple: [1, 1, 1, 1, 3, 3, 1],
  Deluxe: [0, 2, 0, 1, 2, 3, 1],
  Superior: [0, 2, 0, 1, 2, 2, 1],
  Standard: [0, 2, 0, 1, 2, 2, 1],
};
export const CORE_EXTRA_BED: Stock = { "Bedsheet T": 1, "Duvet T": 1, "P.case": 1, "B.towel": 1 };

/** Exact linen and amenities for one room. No buffer. */
export function defaultRoomNeed(roomType: string, code = "VD", extraBed = false): Stock {
  const row = LINEN_TABLE[roomType] || LINEN_TABLE.Standard;
  const out: Stock = {};
  const full = code === "VD" || code === "FMK";
  const mk = code === "MK";
  CORE_LINEN.forEach((k, i) => {
    const mkItem = k === "P.case" || k === "B.towel" || k === "B.mat";
    if ((full || (mk && mkItem)) && row[i] > 0) out[k] = row[i];
  });
  if (extraBed && full) {
    for (const [k, v] of Object.entries(CORE_EXTRA_BED)) out[k] = (out[k] || 0) + v;
  }
  const coffee = roomType === "Family" || roomType === "Suite" ? 4 : roomType === "Triple" ? 3 : 2;
  CORE_AMENITIES.forEach((k, i) => {
    out[k] = i < 5 ? coffee : 1;
  });
  return out;
}
