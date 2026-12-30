import { appendAuditLog } from "./audit-log.ts";
import { addDays, ApiError, isValidIsoDate, klParts, sha256Hex, type SqlDatabase, type SqlStatement } from "./db.ts";
import { enqueueRooms, runDispatch } from "./hk-workflow.ts";
import { isAdminLike } from "./rbac.ts";
import type { SessionUser } from "./types.ts";

export interface EzeeStay {
  tranId?: string;
  guestName?: string;
  reservationNo?: string;
  folioNo?: string;
  checkIn?: string;
  checkOut?: string;
  adults?: number;
  children?: number;
  infants?: number;
  earlyCheckinRemark?: string;
  lateCheckoutRemark?: string;
  hkRemark?: string;
  houseUse?: boolean;
}

export interface EzeeRoomSnapshot {
  pmsRoomId?: string;
  roomNo: string;
  roomType: string;
  occupancy?: string;
  reservationState?: string;
  reservationNo?: string;
  guestCount?: number;
  stayKind?: string;
  blockStatus?: string;
  cleanliness?: string;
  cleanEventId?: string;
  dirtySince?: string;
  cleanedAt?: string;
  dirtyReason?: string;
  guest?: EzeeStay | null;
  departedGuest?: EzeeStay | null;
  nextArrival?: EzeeStay | null;
  isBlocked?: boolean;
  blockedBy?: string;
  blockedAt?: string;
  blockReason?: string;
  pms_blocked_by?: string;
  pms_blocked_at?: string;
  pms_block_reason?: string;
}

export interface EzeeBlockedRoom {
  roomNo: string;
  blockedBy?: string;
  blockedAt?: string;
  blockReason?: string;
}

export interface EzeeForecastInput {
  date: string;
  totalRooms?: number;
  occupiedRooms?: number;
  occupancyPct?: number;
  checkouts: number;
  arrivals?: number;
  stayovers?: number;
  tier?: string;
}

export interface EzeeSyncPayload {
  source?: string;
  actorId?: string;
  readOnlyVerified?: boolean;
  businessDate?: string;
  extractedAt?: string;
  syncedAt?: string;
  schemaVersion?: number;
  applyOccupancy?: boolean;
  rooms?: EzeeRoomSnapshot[];
  blockedRooms?: EzeeBlockedRoom[];
  /** When true, rooms/blockedRooms carry only rooms changed since the last successful sync. */
  deltaMode?: boolean;
  forecast?: EzeeForecastInput[];
  payload?: {
    source?: string;
    readOnly?: boolean;
    businessDate?: string;
    items?: EzeeRoomSnapshot[];
  };
}

const KNOWN_TYPES = new Set(["Standard", "Superior", "Deluxe", "Family", "Suite"]);
const IN_HOUSE = new Set(["occupied", "stayover", "due_out"]);

function str(v: unknown, max = 120): string {
  return v === null || v === undefined ? "" : String(v).trim().slice(0, max);
}

function stay(raw: EzeeStay | null | undefined): EzeeStay | null {
  if (!raw || typeof raw !== "object") return null;
  const n = (v: unknown) => Math.max(0, Math.min(50, Math.floor(Number(v) || 0)));
  return {
    tranId: str(raw.tranId, 32),
    guestName: str(raw.guestName),
    reservationNo: str(raw.reservationNo, 64),
    folioNo: str(raw.folioNo, 64),
    checkIn: str(raw.checkIn, 19),
    checkOut: str(raw.checkOut, 19),
    adults: n(raw.adults),
    children: n(raw.children),
    infants: n(raw.infants),
    earlyCheckinRemark: str(raw.earlyCheckinRemark, 200),
    lateCheckoutRemark: str(raw.lateCheckoutRemark, 200),
    hkRemark: str(raw.hkRemark, 200),
    houseUse: !!raw.houseUse,
  };
}

function stayKey(s: EzeeStay | null): string {
  return s ? s.tranId || s.folioNo || s.reservationNo || "" : "";
}

function normalizePmsRoomType(raw: string): string {
  const v = raw.trim();
  if (!v) return "";
  const lower = v.toLowerCase();
  if (lower.startsWith("superior")) return "Superior";
  if (lower.startsWith("deluxe")) return "Deluxe";
  if (lower.startsWith("family")) return "Family";
  if (lower.startsWith("standard")) return "Standard";
  if (lower.startsWith("suite")) return "Suite";
  return v;
}

function normalizePmsOccupancy(raw: string | undefined, fallback: "vacant" | "occupied" | "due_in" | "due_out" | "stayover" = "vacant"): "vacant" | "occupied" | "due_in" | "due_out" | "stayover" {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const v = String(raw).trim().toLowerCase();
  if (v === "arrival" || v === "due_in") return "due_in";
  if (v === "departure" || v === "due_out") return "due_out";
  if (v === "stayover") return "stayover";
  if (v === "occupied" || v === "in_house") return "occupied";
  if (v === "vacant" || v === "empty" || v === "available" || v === "checked_out" || v === "departed") return "vacant";
  return fallback;
}

/** eZee timestamps are Malaysia local time without an offset. */
function pmsTimeToIso(raw: unknown): string | null {
  const v = str(raw, 40);
  if (!v) return null;
  const local = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/.exec(v);
  const iso = local ? local[1] + "T" + local[2] + ":" + (local[3] ?? "00") + "+08:00" : v;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

async function queueDiffIfNotDuplicate(
  db: SqlDatabase,
  diffInserts: SqlStatement[],
  syncBatchId: string,
  nowIso: string,
  roomNo: string,
  roomType: string,
  occupancy: string,
  diffType: string,
  details: Record<string, unknown>,
): Promise<boolean> {
  const dup = await db.first<{ id: string }>(
    `SELECT id FROM ezee_reconciliation_queue
     WHERE status = 'pending' AND pms_room_no = ? AND diff_type = ? AND pms_room_type = ? AND pms_occupancy = ?
     LIMIT 1`,
    [roomNo, diffType, roomType, occupancy],
  );
  if (dup) return false;

  diffInserts.push({
    sql: `INSERT INTO ezee_reconciliation_queue
      (id, sync_batch_id, synced_at, pms_room_no, pms_room_type, pms_occupancy, diff_type, details_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [crypto.randomUUID(), syncBatchId, nowIso, roomNo, roomType, occupancy, diffType, JSON.stringify(details)],
  });
  return true;
}

interface LocalRoom {
  room_number: string;
  room_type: string;
  occupancy_status: string;
  cleanliness_status: string;
  inspection_status: string;
  block_status: string;
  maintenance_status: string;
  ezee_room_id: string | null;
  task_status: string | null;
  is_blocked: number;
  pms_blocked_by: string | null;
  pms_blocked_at: string | null;
  pms_block_reason: string | null;
}

interface PmsState {
  room_number: string;
  occupancy: string;
  stay_kind: string;
  reservation_no: string;
  guest_name: string;
  check_in: string;
  check_out: string;
  departed_key: string;
  cleanliness_key: string;
  pms_block: string;
  details_json: string;
}

/**
 * Applies a read-only eZee snapshot to the live rooms table. Active in-app cleaning and rooms
 * waiting for inspection keep their Housekeeping status. Newly detected checkouts enter dispatch.
 */
export async function ingestEzeeSnapshot(
  db: SqlDatabase,
  payload: EzeeSyncPayload,
  actorId = "ezee-sync",
  now = new Date(),
): Promise<{
  syncBatchId: string;
  received: number;
  processed: number;
  mappedCount: number;
  unknownRoomCount: number;
  unknownRoomTypeCount: number;
  matched: number;
  queuedDiffs: number;
  updatedRooms: number;
  checkoutsDetected: number;
  dispatched: number;
  diffs: Array<{ roomNo: string; diffType: string }>;
  ok: true;
  skippedNoChange: boolean;
  roomsUpdated: number;
  forecastUpdated: number;
}> {
  const deltaMode = payload?.deltaMode === true;
  const forecastRows = normalizeForecast(payload?.forecast);
  const rawRooms = Array.isArray(payload?.rooms)
    ? payload.rooms
    : Array.isArray(payload?.payload?.items)
      ? payload.payload.items
      : deltaMode || forecastRows.length
        ? []
        : null;

  if (!rawRooms || (rawRooms.length === 0 && !deltaMode && forecastRows.length === 0)) {
    throw new ApiError(400, "EMPTY_SNAPSHOT", "eZee snapshot must contain at least one room.");
  }

  const syncBatchId = `ezee-${crypto.randomUUID().slice(0, 8)}`;
  const nowIso = now.toISOString();

  // M040: Enforce monotonic snapshot ordering when source extraction timestamp is supplied
  const incomingExtractedIso = pmsTimeToIso(payload.extractedAt ?? payload.syncedAt);
  if (incomingExtractedIso) {
    const prevMeta = await db.first<{ value: string }>("SELECT value FROM pms_sync_meta WHERE key = 'last_extracted_at'");
    if (prevMeta?.value && incomingExtractedIso < prevMeta.value) {
      throw new ApiError(409, "STALE_SNAPSHOT", `Snapshot extractedAt (${incomingExtractedIso}) is older than last applied (${prevMeta.value}).`);
    }
  }
  const kl = klParts(now);
  const businessDate = /^\d{4}-\d{2}-\d{2}$/.test(String(payload.businessDate ?? payload.payload?.businessDate)) ? String(payload.businessDate ?? payload.payload?.businessDate) : kl.date;
  const existingRooms = await db.all<LocalRoom>(
    `SELECT r.room_number, r.room_type, r.occupancy_status, r.cleanliness_status, r.inspection_status, r.block_status, r.maintenance_status, r.ezee_room_id, r.is_blocked, r.pms_blocked_by, r.pms_blocked_at, r.pms_block_reason,
       (SELECT t.status FROM housekeeping_tasks t WHERE t.room_number = r.room_number AND t.tenant_id = r.tenant_id ORDER BY t.updated_at DESC, t.created_at DESC LIMIT 1) AS task_status
     FROM rooms r WHERE r.tenant_id = 'myciti'`,
  );
  const byRoom = new Map(existingRooms.map((r) => [r.room_number, r]));
  const prevStates = new Map((await db.all<PmsState>("SELECT * FROM pms_room_state WHERE tenant_id = 'myciti'")).map((p) => [p.room_number, p]));

  let matched = 0;
  let mappedCount = 0;
  let unknownRoomCount = 0;
  let unknownRoomTypeCount = 0;
  let updatedRooms = 0;
  const diffs: Array<{ roomNo: string; diffType: string }> = [];
  const roomUpdates: Array<Record<string, unknown>> = [];
  const states: PmsState[] = [];
  const guestRooms: Array<Record<string, unknown>> = [];
  const checkouts: Array<{ room: string; kind: "checkout"; priority: string }> = [];

  const blockedList = new Map((Array.isArray(payload.blockedRooms) ? payload.blockedRooms : []).map((b) => [String(b.roomNo ?? "").trim(), b]));
  const resolvedBlocks: Array<{ n: string; a: string }> = [];
  const diffInserts: SqlStatement[] = [];
  const checkoutEventInserts: SqlStatement[] = [];
  const unblockedRooms: string[] = [];
  const writes: SqlStatement[] = [];

  for (const r of rawRooms) {
    const roomNo = String(r.roomNo ?? "").trim();
    const roomType = normalizePmsRoomType(String(r.roomType ?? ""));
    const local = byRoom.get(roomNo);
    const localOcc = (local?.occupancy_status as "vacant" | "occupied" | "due_in" | "due_out" | "stayover") ?? "vacant";
    const occupancy = normalizePmsOccupancy(r.occupancy ?? r.reservationState, localOcc);

    if (!local) {
      unknownRoomCount += 1;
      const inserted = await queueDiffIfNotDuplicate(db, diffInserts, syncBatchId, nowIso, roomNo, roomType, occupancy, "unknown_room", { pms: { roomNo, roomType, occupancy } });
      if (inserted) diffs.push({ roomNo, diffType: "unknown_room" });
      continue;
    }
    mappedCount += 1;

    let nextType = local.room_type;
    if (roomType && roomType !== local.room_type) {
      if (KNOWN_TYPES.has(roomType)) nextType = roomType;
      else {
        unknownRoomTypeCount += 1;
        const inserted = await queueDiffIfNotDuplicate(db, diffInserts, syncBatchId, nowIso, roomNo, roomType, occupancy, "unknown_room_type", { localRoomType: local.room_type, pmsRoomType: roomType });
        if (inserted) diffs.push({ roomNo, diffType: "unknown_room_type" });
      }
    }

    const prev = prevStates.get(roomNo);
    const rich = typeof r.stayKind === "string" && r.stayKind !== "";
    const guest = rich ? stay(r.guest) : null;
    const departed = rich ? stay(r.departedGuest) : null;
    const nextArrival = rich ? stay(r.nextArrival) : null;
    const stayKind = rich ? str(r.stayKind, 40) : occupancy;
    const reservationNo = str(guest?.reservationNo || r.reservationNo, 64);

    let departedKey = prev?.departed_key ?? "";
    let checkedOut = false;
    if (rich) {
      const left = departed ?? (stayKind === "departed_today" ? guest : null);
      const key = stayKey(left);
      if (key && key !== departedKey) {
        departedKey = key;
        // A room already re-occupied has nothing left to clean.
        checkedOut = !IN_HOUSE.has(occupancy);
      }
    } else if (prev && IN_HOUSE.has(prev.occupancy) && !IN_HOUSE.has(occupancy)) {
      checkedOut = true;
      departedKey = businessDate + ":" + (prev.reservation_no || roomNo);
    }

    const listed = blockedList.get(roomNo);
    const reportsBlock = rich || listed !== undefined || typeof r.isBlocked === "boolean" || r.blockStatus !== undefined;
    const isBlocked = reportsBlock
      ? listed !== undefined || r.isBlocked === true || r.blockStatus === "ooo" || r.blockStatus === "oos" || r.blockStatus === "blocked" || stayKind === "blocked_ooo" || stayKind === "blocked"
      : !!local.is_blocked;
    const pmsBlock = reportsBlock ? (isBlocked ? "ooo" : "none") : (prev?.pms_block ?? "none");
    let block = local.block_status;
    if (reportsBlock) {
      if (isBlocked) block = "ooo";
      else if (block === "ooo" || block === "oos") block = "none";
      if (isBlocked !== !!local.is_blocked) resolvedBlocks.push({ n: roomNo, a: isBlocked ? "block" : "unblock" });
    }
    const blockedBy = isBlocked ? (str(listed?.blockedBy ?? r.blockedBy ?? r.pms_blocked_by) || (reportsBlock ? null : local.pms_blocked_by)) : null;
    const blockedAt = isBlocked ? (pmsTimeToIso(listed?.blockedAt ?? r.blockedAt ?? r.pms_blocked_at) ?? (local.is_blocked ? local.pms_blocked_at : null) ?? nowIso) : null;
    const blockReason = isBlocked ? (str(listed?.blockReason ?? r.blockReason ?? r.pms_block_reason, 300) || (reportsBlock ? null : local.pms_block_reason)) : null;
    if (checkedOut && (block === "dnd" || block === "refused")) block = "none";

    let clean = local.cleanliness_status;
    let inspect = local.inspection_status;
    const inApp = clean === "in_progress" || local.task_status === "in_progress";
    const awaitingInspection = clean === "clean" && inspect === "pending" && local.task_status === "completed";
    const pmsClean = str(r.cleanliness, 16).toLowerCase();
    const cleanKey = rich && r.cleanEventId ? str(r.cleanEventId, 32) + ":" + pmsClean : (prev?.cleanliness_key ?? "");
    const firstCleanSync = rich && !!r.cleanEventId && !prev?.cleanliness_key;
    const pmsIsClean = pmsClean === "clean" || pmsClean === "inspected";
    // M091: If PMS already reports the room clean after departure, do not revert it to dirty
    const cleanedIso = pmsTimeToIso(r.cleanedAt);
    const departedOutIso = pmsTimeToIso(departed?.checkOut);
    const cleanedAfterDeparture = pmsIsClean && (firstCleanSync || (cleanedIso && (!departedOutIso || cleanedIso >= departedOutIso)));
    if (checkedOut && cleanedAfterDeparture) checkedOut = false;
    if (!inApp) {
      if (checkedOut) {
        clean = "dirty";
        inspect = "pending";
      } else if (rich && cleanKey && cleanKey !== prev?.cleanliness_key && !awaitingInspection) {
        if (pmsIsClean) {
          clean = "clean";
          inspect = "inspected";
        } else if (pmsClean === "dirty" && !IN_HOUSE.has(occupancy) && (firstCleanSync || /checked out/i.test(String(r.dirtyReason ?? "")))) {
          clean = "dirty";
          inspect = "pending";
        }
      }
    }

    const nextEzeeId = str(r.pmsRoomId, 32) || local.ezee_room_id;
    const blockChanged = (isBlocked ? 1 : 0) !== (local.is_blocked ? 1 : 0) || blockedBy !== (local.pms_blocked_by ?? null) || blockedAt !== (local.pms_blocked_at ?? null) || blockReason !== (local.pms_block_reason ?? null);
    const changed = blockChanged || nextEzeeId !== local.ezee_room_id || nextType !== local.room_type || occupancy !== local.occupancy_status || clean !== local.cleanliness_status || inspect !== local.inspection_status || block !== local.block_status;
    if ((local.block_status === "ooo" || local.block_status === "oos") && block !== "ooo" && block !== "oos") {
      unblockedRooms.push(roomNo);
    }
    if (changed) updatedRooms += 1;
    else matched += 1;
    roomUpdates.push({ n: roomNo, t: nextType, o: occupancy, c: clean, i: inspect, b: block, e: str(r.pmsRoomId, 32) || local.ezee_room_id, v: changed ? 1 : 0, ib: isBlocked ? 1 : 0, bb: blockedBy, ba: blockedAt, br: blockReason });

    const inRoom = stayKind === "departed_today" ? null : guest;
    const details = rich
      ? { pmsRoomType: str(r.roomType, 64), guest, departedGuest: departed, nextArrival, dirtySince: str(r.dirtySince, 19), dirtyReason: str(r.dirtyReason), cleanliness: pmsClean }
      : { reservationNo, guestCount: Number(r.guestCount) || 0 };
    states.push({
      room_number: roomNo,
      occupancy,
      stay_kind: stayKind,
      reservation_no: reservationNo,
      guest_name: guest?.guestName ?? "",
      check_in: inRoom?.checkIn ?? "",
      check_out: inRoom?.checkOut ?? "",
      departed_key: departedKey,
      cleanliness_key: cleanKey,
      pms_block: pmsBlock,
      details_json: JSON.stringify(details),
    });
    if (rich) {
      guestRooms.push({ roomNo, pmsRoomId: str(r.pmsRoomId, 32), occupancy, stayKind, blockStatus: pmsBlock, ...details });
    }
    if (checkedOut && !inApp) {
      const isTempBlocked = block === "ooo" || block === "oos";
      const priority = guest?.earlyCheckinRemark ? "Early Check-in" : occupancy === "due_in" ? "Urgent" : "";
      // M003 + M090: Persist durable checkout event atomically with pms_room_state
      checkoutEventInserts.push({
        sql: `INSERT OR IGNORE INTO pms_checkout_events (id, room_number, departed_key, status, reason, detected_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`,
        params: [crypto.randomUUID(), roomNo, departedKey || `${businessDate}:${roomNo}`, isTempBlocked ? "deferred" : "pending", priority, nowIso, nowIso],
      });
      if (!isTempBlocked) {
        checkouts.push({ room: roomNo, kind: "checkout", priority });
      }
    }
  }


  const changedRoomUpdates = roomUpdates.filter((u) => u.v === 1);
  if (changedRoomUpdates.length) {
    writes.push({
      sql: `WITH u AS (SELECT value AS j FROM json_each(?))
       UPDATE rooms SET
         room_type = json_extract(u.j, '$.t'),
         occupancy_status = json_extract(u.j, '$.o'),
         cleanliness_status = json_extract(u.j, '$.c'),
         inspection_status = json_extract(u.j, '$.i'),
         block_status = json_extract(u.j, '$.b'),
         ezee_room_id = json_extract(u.j, '$.e'),
         is_blocked = json_extract(u.j, '$.ib'),
         pms_blocked_by = json_extract(u.j, '$.bb'),
         pms_blocked_at = json_extract(u.j, '$.ba'),
         pms_block_reason = json_extract(u.j, '$.br'),
         version = version + 1,
         updated_at = ?
       FROM u WHERE rooms.room_number = json_extract(u.j, '$.n') AND rooms.tenant_id = 'myciti'`,
      params: [JSON.stringify(changedRoomUpdates), nowIso],
    });
  }
  const stateCols = ["occupancy", "stay_kind", "reservation_no", "guest_name", "check_in", "check_out", "departed_key", "cleanliness_key", "pms_block", "details_json"] as const;
  const changedStates = states.filter((st) => {
    const prev = prevStates.get(st.room_number);
    return !prev || stateCols.some((c) => String(prev[c] ?? "") !== String(st[c] ?? ""));
  });
  if (changedStates.length) {
    const cols = ["room_number", ...stateCols];
    writes.push({
      sql: `INSERT OR REPLACE INTO pms_room_state (${cols.join(", ")}, tenant_id, updated_at)
       SELECT ${cols.map((c) => "json_extract(value, '$." + c + "')").join(", ")}, 'myciti', ? FROM json_each(?)`,
      params: [nowIso, JSON.stringify(changedStates)],
    });
  }

  if (resolvedBlocks.length) {
    const pending = await db.first<{ n: number }>(
      `SELECT COUNT(*) AS n FROM room_block_requests
       WHERE tenant_id = 'myciti' AND status = 'requested' AND EXISTS (
         SELECT 1 FROM json_each(?) WHERE json_extract(value, '$.n') = room_block_requests.room_number AND json_extract(value, '$.a') = room_block_requests.action
       )`,
      [JSON.stringify(resolvedBlocks)],
    );
    if (pending?.n) {
      writes.push({
        sql: `UPDATE room_block_requests SET status = 'done_in_pms', resolved_at = ?
       WHERE tenant_id = 'myciti' AND status = 'requested' AND EXISTS (
         SELECT 1 FROM json_each(?) WHERE json_extract(value, '$.n') = room_block_requests.room_number AND json_extract(value, '$.a') = room_block_requests.action
       )`,
        params: [nowIso, JSON.stringify(resolvedBlocks)],
      });
    }
  }

  if (guestRooms.length) {
    const stored = await db.first<{ value_json: string }>("SELECT value_json FROM settings WHERE key = 'ezee_guest_snapshot'");
    let prevSnap: { businessDate?: string; rooms?: Array<Record<string, unknown>> } = {};
    try { prevSnap = JSON.parse(stored?.value_json ?? "{}"); } catch { prevSnap = {}; }
    let merged = guestRooms;
    if (deltaMode && Array.isArray(prevSnap.rooms)) {
      const incoming = new Map(guestRooms.map((g) => [String(g.roomNo), g]));
      merged = prevSnap.rooms.map((g) => incoming.get(String(g.roomNo)) ?? g);
      const known = new Set(prevSnap.rooms.map((g) => String(g.roomNo)));
      for (const g of guestRooms) if (!known.has(String(g.roomNo))) merged.push(g);
    }
    const sameSnapshot = !!stored && prevSnap.businessDate === businessDate && JSON.stringify(prevSnap.rooms ?? []) === JSON.stringify(merged);
    if (!sameSnapshot) {
      const snapshot = { businessDate, source: "PMS_NextGen (read-only)", extractedAt: kl.date + " " + kl.time + " MYT", rooms: merged };
      writes.push({
        sql: "INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES ('ezee_guest_snapshot', ?, NULL, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
        params: [JSON.stringify(snapshot), nowIso],
      });
    }
  }

  const forecastChanged = await diffForecast(db, forecastRows);
  for (const f of forecastChanged) {
    writes.push({
      sql: `INSERT INTO occupancy_forecast (forecast_date, total_rooms, occupied_rooms, occupancy_pct, checkouts, arrivals, stayovers, load_band, tier, source, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PMS_NextGen', ?)
       ON CONFLICT(forecast_date) DO UPDATE SET total_rooms = excluded.total_rooms, occupied_rooms = excluded.occupied_rooms, occupancy_pct = excluded.occupancy_pct,
         checkouts = excluded.checkouts, arrivals = excluded.arrivals, stayovers = excluded.stayovers, load_band = excluded.load_band, tier = excluded.tier, source = excluded.source, updated_at = excluded.updated_at`,
      params: [f.forecast_date, f.total_rooms, f.occupied_rooms, f.occupancy_pct, f.checkouts, f.arrivals, f.stayovers, f.load_band, f.tier, nowIso],
    });
  }
  for (const rn of unblockedRooms) {
    writes.push({
      sql: "UPDATE pms_checkout_events SET status = 'pending', updated_at = ? WHERE room_number = ? AND status = 'deferred'",
      params: [nowIso, rn],
    });
  }
  writes.push(...checkoutEventInserts, ...diffInserts);

  // Check if any previously interrupted pending checkout events need recovery (M003)
  const pendingEventsBefore = await db.all<{ id: string; room_number: string; reason: string }>(
    "SELECT id, room_number, reason FROM pms_checkout_events WHERE status = 'pending'",
  );

  if (writes.length === 0 && checkouts.length === 0 && pendingEventsBefore.length === 0) {
    // M137: Zero-write no-change fast path (still respects idle dispatch without double-running)
    const dispatchedIdle = await runDispatch(db, now);
    if (dispatchedIdle.length === 0) {
      return {
        ok: true,
        skippedNoChange: true,
        syncBatchId,
        received: rawRooms.length,
        processed: rawRooms.length,
        mappedCount,
        unknownRoomCount,
        unknownRoomTypeCount,
        matched,
        queuedDiffs: 0,
        updatedRooms: 0,
        roomsUpdated: 0,
        forecastUpdated: 0,
        checkoutsDetected: 0,
        dispatched: 0,
        diffs,
      };
    }
    return {
      ok: true,
      skippedNoChange: false,
      syncBatchId,
      received: rawRooms.length,
      processed: rawRooms.length,
      mappedCount,
      unknownRoomCount,
      unknownRoomTypeCount,
      matched,
      queuedDiffs: 0,
      updatedRooms: 0,
      roomsUpdated: 0,
      forecastUpdated: 0,
      checkoutsDetected: 0,
      dispatched: dispatchedIdle.length,
      diffs,
    };
  }

  // M040 + M265: Record sync timestamps in pms_sync_meta atomically inside writes batch
  writes.push({
    sql: "INSERT INTO pms_sync_meta (key, value, updated_at) VALUES ('last_sync_at', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    params: [nowIso, nowIso],
  });
  if (incomingExtractedIso) {
    writes.push({
      sql: "INSERT INTO pms_sync_meta (key, value, updated_at) VALUES ('last_extracted_at', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      params: [incomingExtractedIso, nowIso],
    });
  }
  if (writes.length) await db.batch(writes);
  if (forecastChanged.length) invalidateForecastCache(db);

  // M003: Reconcile ALL pending checkout events (both newly detected and any recovered from an earlier interrupted run)
  const recoveredCount = await reconcilePendingCheckoutEvents(db, now, checkouts);
  const dispatched = await runDispatch(db, now);

  // M112: Always use authenticated actorId (never let payload.actorId override audit attribution)
  await appendAuditLog(db, {
    actorId,
    actorRole: "system",
    action: "ezee.ingest_snapshot",
    entityType: "ezee_sync",
    entityId: syncBatchId,
    details: { received: rawRooms.length, matched, queuedDiffs: diffs.length, updatedRooms, checkoutsDetected: checkouts.length, recoveredCheckouts: recoveredCount, dispatched: dispatched.length },
    at: nowIso,
  });

  return {
    ok: true,
    skippedNoChange: false,
    roomsUpdated: updatedRooms,
    forecastUpdated: forecastChanged.length,
    syncBatchId,
    received: rawRooms.length,
    processed: rawRooms.length,
    mappedCount,
    unknownRoomCount,
    unknownRoomTypeCount,
    matched,
    queuedDiffs: diffs.length,
    updatedRooms,
    checkoutsDetected: checkouts.length,
    dispatched: dispatched.length,
    diffs,
  };
}

export async function listEzeeReconciliation(
  db: SqlDatabase,
  actor: SessionUser,
  options: { status?: string } = {},
) {
  const isMgmt = isAdminLike(actor.role) || actor.role === "hm";
  const isFoOrHkHod = actor.role === "hod" && (actor.department === "Front Office" || actor.department === "Housekeeping");
  if (!isMgmt && !isFoOrHkHod) {
    throw new ApiError(403, "FORBIDDEN", "Only FO/HK HOD, HM, Admin, or Superuser may view PMS reconciliation queue.");
  }
  if (options.status) {
    return db.all(
      "SELECT * FROM ezee_reconciliation_queue WHERE status = ? ORDER BY synced_at DESC LIMIT 200",
      [options.status],
    );
  }
  return db.all("SELECT * FROM ezee_reconciliation_queue ORDER BY synced_at DESC LIMIT 200");
}


export type LoadBand = "Low" | "Moderate" | "High" | "Peak";

export interface ForecastRow {
  forecast_date: string;
  total_rooms: number;
  occupied_rooms: number;
  occupancy_pct: number;
  checkouts: number;
  arrivals: number;
  stayovers: number;
  load_band: string;
  tier: string;
  source: string;
  updated_at: string;
}

interface RevenueOtbRow {
  stay_date: string;
  rooms: number;
  arrivals: number | null;
  departures: number | null;
  from_ms: number | null;
}

export function loadBandFor(pct: number): LoadBand {
  if (pct >= 90) return "Peak";
  if (pct >= 80) return "High";
  if (pct >= 60) return "Moderate";
  return "Low";
}

interface NormalizedForecast {
  forecast_date: string;
  total_rooms: number;
  occupied_rooms: number;
  occupancy_pct: number;
  checkouts: number;
  arrivals: number;
  stayovers: number;
  load_band: LoadBand;
  tier: "5min" | "hourly" | "daily";
}

function intOf(v: unknown, max = 10000): number {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(0, Math.min(max, n)) : 0;
}

function normalizeForecast(raw: unknown): NormalizedForecast[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new ApiError(400, "INVALID_FORECAST", "forecast must be an array.");
  if (raw.length > 120) throw new ApiError(400, "INVALID_FORECAST", "forecast may contain at most 120 dates.");
  const out = new Map<string, NormalizedForecast>();
  for (const item of raw as EzeeForecastInput[]) {
    const date = String(item?.date ?? "").trim();
    if (!isValidIsoDate(date)) throw new ApiError(400, "INVALID_FORECAST", "forecast date must be YYYY-MM-DD.");
    const total = intOf(item.totalRooms);
    const occupied = intOf(item.occupiedRooms);
    let pct = item.occupancyPct !== undefined && item.occupancyPct !== null ? Number(item.occupancyPct) : NaN;
    if (!Number.isFinite(pct)) pct = total > 0 ? (occupied / total) * 100 : 0;
    pct = Math.round(Math.max(0, Math.min(100, pct)) * 10) / 10;
    const tier = item.tier === "hourly" || item.tier === "daily" ? item.tier : "5min";
    out.set(date, {
      forecast_date: date,
      total_rooms: total,
      occupied_rooms: occupied,
      occupancy_pct: pct,
      checkouts: intOf(item.checkouts),
      arrivals: intOf(item.arrivals),
      stayovers: intOf(item.stayovers),
      load_band: loadBandFor(pct),
      tier,
    });
  }
  return [...out.values()];
}

async function diffForecast(db: SqlDatabase, rows: NormalizedForecast[]): Promise<NormalizedForecast[]> {
  if (!rows.length) return [];
  const existing = await db.all<ForecastRow>(
    "SELECT * FROM occupancy_forecast WHERE forecast_date IN (SELECT value FROM json_each(?))",
    [JSON.stringify(rows.map((r) => r.forecast_date))],
  );
  const byDate = new Map(existing.map((e) => [e.forecast_date, e]));
  return rows.filter((r) => {
    const e = byDate.get(r.forecast_date);
    if (!e) return true;
    return (
      Number(e.total_rooms) !== r.total_rooms ||
      Number(e.occupied_rooms) !== r.occupied_rooms ||
      Math.round(Number(e.occupancy_pct) * 10) !== Math.round(r.occupancy_pct * 10) ||
      Number(e.checkouts) !== r.checkouts ||
      Number(e.arrivals) !== r.arrivals ||
      Number(e.stayovers) !== r.stayovers ||
      e.load_band !== r.load_band
    );
  });
}

export interface OccupancyForecastDay {
  date: string;
  totalRooms: number;
  occupiedRooms: number;
  occupancyPct: number;
  checkouts: number | null;
  arrivals: number | null;
  stayovers: number | null;
  load: string;
  tier: string;
  source: string;
  updatedAt: string;
}

export interface OccupancyForecastResponse {
  forecast: OccupancyForecastDay[];
  version: string;
  updatedAt: string | null;
  revenueDegraded?: boolean;
}

const FORECAST_CACHE_TTL_MS = 60_000;
const forecastCaches = new WeakMap<SqlDatabase, { day: string; hasRev: boolean; expiresAt: number; version: string; body: OccupancyForecastResponse }>();

export function invalidateForecastCache(db?: SqlDatabase): void {
  if (db) forecastCaches.delete(db);
}

/**
 * Next 70 days (today .. +69) in Asia/Kuala_Lumpur.
 * Primary source for future occupiedRooms & occupancyPct: strictly read-only REVENUE_DB.otb_versions (to_ms IS NULL),
 * overlaid with myoa-db.occupancy_forecast (Day 0 from room sync + future scheduled checkouts/arrivals from the 3-tier eZee sync,
 * or full fallback when REVENUE_DB is unavailable).
 */
export async function getOccupancyForecast(
  db: SqlDatabase,
  now = new Date(),
  revenueDb?: SqlDatabase,
): Promise<OccupancyForecastResponse> {
  const today = klParts(now).date;
  const endDate = addDays(today, 69);
  const hasRev = !!revenueDb;
  const cached = forecastCaches.get(db);
  if (cached && cached.day === today && cached.hasRev === hasRev && now.getTime() < cached.expiresAt) {
    return cached.body;
  }

  const [localRows, roomCountRow] = await Promise.all([
    db.all<ForecastRow>(
      "SELECT * FROM occupancy_forecast WHERE forecast_date >= ? AND forecast_date <= ? ORDER BY forecast_date",
      [today, endDate],
    ),
    db.first<{ n: number }>("SELECT COUNT(*) AS n FROM rooms WHERE tenant_id = 'myciti'"),
  ]);
  const activeRoomsCount = Number(roomCountRow?.n ?? 0);

  let revRows: RevenueOtbRow[] = [];
  let revenueDegraded = false;
  if (revenueDb) {
    try {
      revRows = await revenueDb.all<RevenueOtbRow>(
        "SELECT stay_date, rooms, arrivals, departures, from_ms FROM otb_versions WHERE to_ms IS NULL AND stay_date >= ? AND stay_date <= ? ORDER BY stay_date ASC",
        [today, endDate],
      );
    } catch {
      revRows = [];
      revenueDegraded = true;
    }
  }

  const localByDate = new Map(localRows.map((r) => [r.forecast_date, r]));
  const revByDate = new Map(revRows.map((r) => [r.stay_date, r]));
  const dates = [...new Set([...revByDate.keys(), ...localByDate.keys()])].sort();

  const forecast: OccupancyForecastDay[] = [];
  for (const date of dates) {
    const rev = revByDate.get(date);
    const loc = localByDate.get(date);
    const locHasOcc = !!loc && (Number(loc.total_rooms) > 0 || Number(loc.occupied_rooms) > 0);

    if (date === today && locHasOcc && loc) {
      const todayEventRow = await db.first<{ n: number }>(
        "SELECT COUNT(DISTINCT room_number) AS n FROM pms_checkout_events WHERE SUBSTR(detected_at, 1, 10) = ?",
        [today],
      );
      const todayCheckouts = Math.max(Number(loc.checkouts), Number(todayEventRow?.n ?? 0));
      forecast.push({
        date,
        totalRooms: Number(loc.total_rooms),
        occupiedRooms: Number(loc.occupied_rooms),
        occupancyPct: Math.round(Number(loc.occupancy_pct) * 10) / 10,
        checkouts: todayCheckouts,
        arrivals: Number(loc.arrivals),
        stayovers: Number(loc.stayovers),
        load: loc.load_band,
        tier: loc.tier,
        source: loc.source || "PMS_NextGen",
        updatedAt: loc.updated_at,
      });
      continue;
    }

    if (rev) {
      const totalRooms = activeRoomsCount > 0 ? activeRoomsCount : (loc && Number(loc.total_rooms) > 0 ? Number(loc.total_rooms) : 138);
      const occupiedRooms = Math.max(0, Math.floor(Number(rev.rooms) || 0));
      const occupancyPct = totalRooms > 0 ? Math.round(Math.max(0, Math.min(100, (occupiedRooms / totalRooms) * 100)) * 10) / 10 : 0;
      const checkouts = loc
        ? Number(loc.checkouts)
        : rev.departures !== null && rev.departures !== undefined
          ? Math.max(0, Math.floor(Number(rev.departures)))
          : null;
      const arrivals = loc && (locHasOcc || Number(loc.arrivals) > 0)
        ? Number(loc.arrivals)
        : rev.arrivals !== null && rev.arrivals !== undefined
          ? Math.max(0, Math.floor(Number(rev.arrivals)))
          : loc
            ? Number(loc.arrivals)
            : null;
      const stayovers = locHasOcc && loc
        ? Number(loc.stayovers)
        : arrivals !== null
          ? Math.max(0, occupiedRooms - arrivals)
          : null;
      const revIso = rev.from_ms && Number.isFinite(Number(rev.from_ms)) ? new Date(Number(rev.from_ms)).toISOString() : "";
      const updatedAt = loc && loc.updated_at > revIso ? loc.updated_at : revIso || (loc?.updated_at ?? "");
      forecast.push({
        date,
        totalRooms,
        occupiedRooms,
        occupancyPct,
        checkouts,
        arrivals,
        stayovers,
        load: loadBandFor(occupancyPct),
        tier: loc ? loc.tier : "revenue_otb",
        source: loc ? "myciti-revenue-apac+PMS_NextGen" : "myciti-revenue-apac",
        updatedAt,
      });
      continue;
    }

    if (loc) {
      const fallbackTotal = locHasOcc ? Number(loc.total_rooms) : activeRoomsCount;
      forecast.push({
        date,
        totalRooms: fallbackTotal,
        occupiedRooms: Number(loc.occupied_rooms),
        occupancyPct: Math.round(Number(loc.occupancy_pct) * 10) / 10,
        checkouts: Number(loc.checkouts),
        arrivals: Number(loc.arrivals),
        stayovers: Number(loc.stayovers),
        load: loc.load_band,
        tier: loc.tier,
        source: loc.source || "PMS_NextGen",
        updatedAt: loc.updated_at,
      });
    }
  }

  const version = (await sha256Hex(JSON.stringify(forecast.map(({ updatedAt: _u, ...rest }) => rest)))).slice(0, 32);
  const updatedAt = forecast.reduce<string | null>((m, r) => (r.updatedAt && (!m || r.updatedAt > m) ? r.updatedAt : m), null);
  const body: OccupancyForecastResponse = revenueDegraded ? { forecast, version, updatedAt, revenueDegraded: true } : { forecast, version, updatedAt };
  forecastCaches.set(db, { day: today, hasRev, expiresAt: now.getTime() + FORECAST_CACHE_TTL_MS, version, body });
  return body;
}

export function etagMatches(ifNoneMatch: string | null, version: string): boolean {
  if (!ifNoneMatch) return false;
  return ifNoneMatch.split(",").some((t) => t.trim().replace(/^W\//, "").replace(/^"|"$/g, "") === version);
}


/**
 * M003: Durable checkout-to-cleaning-task reconciler.
 * Enqueues any pending pms_checkout_events (and any dirty checkout rooms missing an active task)
 * and marks processed checkout events as 'dispatched'. Safe to call on every sync and cron tick.
 */
export async function reconcilePendingCheckoutEvents(
  db: SqlDatabase,
  now = new Date(),
  freshCheckouts: Array<{ room: string; kind: "checkout"; priority: string }> = [],
): Promise<number> {
  const pendingEvents = await db.all<{ id: string; room_number: string; reason: string }>(
    `SELECT e.id, e.room_number, e.reason
     FROM pms_checkout_events e
     JOIN rooms r ON r.room_number = e.room_number AND r.tenant_id = 'myciti'
     WHERE e.status = 'pending'
       AND r.block_status NOT IN ('ooo', 'oos')
       AND r.occupancy_status NOT IN ('occupied', 'stayover', 'due_out')`,
  );

  // Also detect any dirty vacant/due_in room that has a departed_key but no active cleaning task
  const orphanedDirty = await db.all<{ room_number: string }>(
    `SELECT r.room_number
     FROM rooms r
     JOIN pms_room_state p ON p.room_number = r.room_number AND p.tenant_id = r.tenant_id
     WHERE r.tenant_id = 'myciti'
       AND r.cleanliness_status = 'dirty'
       AND r.block_status NOT IN ('ooo', 'oos')
       AND r.occupancy_status NOT IN ('occupied', 'stayover', 'due_out')
       AND p.departed_key != ''
       AND NOT EXISTS (
         SELECT 1 FROM housekeeping_tasks t
         WHERE t.room_number = r.room_number AND t.tenant_id = r.tenant_id AND t.status IN ('queued','claimed','in_progress','completed','redo')
       )`,
  );

  const byRoom = new Map<string, { room: string; kind: "checkout"; priority: string }>();
  for (const c of freshCheckouts) byRoom.set(c.room, c);
  for (const ev of pendingEvents) {
    if (!byRoom.has(ev.room_number)) {
      byRoom.set(ev.room_number, { room: ev.room_number, kind: "checkout", priority: ev.reason || "" });
    }
  }
  for (const orph of orphanedDirty) {
    if (!byRoom.has(orph.room_number)) {
      byRoom.set(orph.room_number, { room: orph.room_number, kind: "checkout", priority: "" });
    }
  }

  const toEnqueue = [...byRoom.values()];
  if (toEnqueue.length > 0) {
    await enqueueRooms(db, toEnqueue, now);
  }
  if (pendingEvents.length > 0) {
    const nowIso = now.toISOString();
    await db.batch(
      pendingEvents.map((ev) => ({
        sql: "UPDATE pms_checkout_events SET status = 'dispatched', updated_at = ? WHERE id = ? AND status = 'pending'",
        params: [nowIso, ev.id],
      })),
    );
  }
  return toEnqueue.length;
}
