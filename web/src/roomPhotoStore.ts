export type RoomShotRecord = {
  at: string;
  dataUrl?: string;
  attachmentKey?: string;
  pendingUpload?: boolean;
  uploadAttempts?: number;
  nextRetryAt?: number;
};
export type RoomShotMap = Record<string, RoomShotRecord>;
export type RoomShotDraft = { before: RoomShotMap; after: RoomShotMap; roomNumber?: string };

type StoredRoomShots = {
  roomId: string;
  roomNumber?: string;
  before: RoomShotMap;
  after: RoomShotMap;
  savedAt: number;
};

export type PendingRoomPhoto = {
  roomId: string;
  roomNumber: string;
  side: "before" | "after";
  shotId: string;
  record: RoomShotRecord;
};

const DB_NAME = "myoa-room-photos";
const DB_VERSION = 1;
const STORE_NAME = "drafts";
export const ROOM_PHOTO_STALE_MS = 24 * 60 * 60 * 1000;

function indexedDbOrNull(): IDBFactory | null {
  try {
    if (typeof indexedDB === "undefined" || !indexedDB) {
      return null;
    }
    return indexedDB;
  } catch (err) {
    console.warn("Room photo store skipped: indexedDB access failed · " + (err instanceof Error ? err.message : "unknown"));
    return null;
  }
}

function warnUnavailable(op: string): void {
  console.warn("Room photo store skipped: indexedDB is unavailable for " + op);
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("indexedDB request failed"));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("indexedDB transaction failed"));
    tx.onabort = () => reject(tx.error || new Error("indexedDB transaction aborted"));
  });
}

function openDb(): Promise<IDBDatabase> {
  const idb = indexedDbOrNull();
  if (!idb) {
    return Promise.reject(new Error("indexedDB is unavailable"));
  }
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      req = idb.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(err instanceof Error ? err : new Error("indexedDB open threw"));
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "roomId" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("indexedDB open failed"));
  });
}

export function shotHasPayload(rec: RoomShotRecord | undefined): boolean {
  return Boolean(rec && (rec.dataUrl || rec.attachmentKey));
}

function asShotRecord(raw: unknown): RoomShotRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as { at?: unknown; dataUrl?: unknown; attachmentKey?: unknown; pendingUpload?: unknown; uploadAttempts?: unknown; nextRetryAt?: unknown };
  const dataUrl = typeof rec.dataUrl === "string" && rec.dataUrl ? rec.dataUrl : undefined;
  const attachmentKey = typeof rec.attachmentKey === "string" && rec.attachmentKey ? rec.attachmentKey : undefined;
  if (!dataUrl && !attachmentKey) return null;
  const at = typeof rec.at === "string" && rec.at ? rec.at : "";
  const pendingUpload = rec.pendingUpload === true;
  const uploadAttempts = typeof rec.uploadAttempts === "number" && Number.isFinite(rec.uploadAttempts) ? rec.uploadAttempts : undefined;
  const nextRetryAt = typeof rec.nextRetryAt === "number" && Number.isFinite(rec.nextRetryAt) ? rec.nextRetryAt : undefined;
  const out: RoomShotRecord = { at };
  if (dataUrl) out.dataUrl = dataUrl;
  if (attachmentKey) out.attachmentKey = attachmentKey;
  if (pendingUpload) out.pendingUpload = true;
  if (uploadAttempts != null) out.uploadAttempts = uploadAttempts;
  if (nextRetryAt != null) out.nextRetryAt = nextRetryAt;
  return out;
}

export function shotMapFromUnknown(raw: unknown): RoomShotMap {
  const out: RoomShotMap = {};
  if (!raw) return out;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const id = typeof (item as { id?: unknown }).id === "string" ? String((item as { id: string }).id) : "";
      const rec = asShotRecord(item);
      if (id && rec) out[id] = rec;
    }
    return out;
  }
  if (typeof raw !== "object") return out;
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    const rec = asShotRecord(value);
    if (id && rec) out[id] = rec;
  }
  return out;
}

export function mergeShotMap(memory: RoomShotMap | undefined, stored: RoomShotMap | undefined): RoomShotMap {
  const out: RoomShotMap = { ...(stored || {}) };
  for (const [id, rec] of Object.entries(memory || {})) {
    if (shotHasPayload(rec)) out[id] = rec;
  }
  return out;
}

function normalizeDraft(before: unknown, after: unknown, roomNumber?: unknown): RoomShotDraft {
  const draft: RoomShotDraft = { before: shotMapFromUnknown(before), after: shotMapFromUnknown(after) };
  if (typeof roomNumber === "string" && roomNumber) draft.roomNumber = roomNumber;
  return draft;
}

function isStale(savedAt: unknown, now: number, maxAgeMs: number): boolean {
  const ts = typeof savedAt === "number" && Number.isFinite(savedAt) ? savedAt : 0;
  if (!ts) return true;
  return now - ts > maxAgeMs;
}

async function readRow(roomId: string): Promise<StoredRoomShots | null> {
  let db: IDBDatabase | null = null;
  try {
    db = await openDb();
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const row = (await requestToPromise(store.get(roomId))) as StoredRoomShots | undefined;
    await transactionDone(tx);
    return row || null;
  } finally {
    if (db) db.close();
  }
}

async function writeRow(row: StoredRoomShots): Promise<void> {
  let db: IDBDatabase | null = null;
  try {
    db = await openDb();
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(row);
    await transactionDone(tx);
  } finally {
    if (db) db.close();
  }
}

export async function pruneStaleRoomShots(now: number = Date.now(), maxAgeMs: number = ROOM_PHOTO_STALE_MS): Promise<number> {
  if (!indexedDbOrNull()) {
    warnUnavailable("prune");
    return 0;
  }
  let db: IDBDatabase | null = null;
  try {
    db = await openDb();
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const rows = (await requestToPromise(store.getAll())) as StoredRoomShots[];
    let removed = 0;
    for (const row of rows || []) {
      if (!row || !row.roomId) {
        console.warn("Room photo prune skipped a row: missing roomId");
        continue;
      }
      if (isStale(row.savedAt, now, maxAgeMs)) {
        store.delete(row.roomId);
        removed += 1;
      }
    }
    await transactionDone(tx);
    return removed;
  } catch (err) {
    console.warn("Room photo prune failed: " + (err instanceof Error ? err.message : "unknown"));
    return 0;
  } finally {
    if (db) db.close();
  }
}

export async function saveRoomShots(roomId: string, draft: RoomShotDraft): Promise<boolean> {
  const id = String(roomId || "").trim();
  if (!id) {
    console.warn("Room photo save skipped: roomId is empty");
    return false;
  }
  if (!indexedDbOrNull()) {
    warnUnavailable("save");
    return false;
  }
  const pruned = await pruneStaleRoomShots();
  if (pruned < 0) {
    console.warn("Room photo save continued after prune reported failure for " + id);
  }
  try {
    const existing = await readRow(id);
    const keepUploaded = (incoming: RoomShotMap, previous: RoomShotMap): RoomShotMap => {
      const out: RoomShotMap = { ...incoming };
      for (const [shotId, rec] of Object.entries(out)) {
        const prev = previous[shotId];
        if (rec.pendingUpload) continue;
        if (rec.attachmentKey) {
          out[shotId] = { at: rec.at, attachmentKey: rec.attachmentKey };
        } else if (prev && prev.attachmentKey && !prev.pendingUpload) {
          out[shotId] = { at: rec.at || prev.at, attachmentKey: prev.attachmentKey };
        }
      }
      return out;
    };
    const payload: StoredRoomShots = {
      roomId: id,
      roomNumber: draft.roomNumber || existing?.roomNumber,
      before: keepUploaded(shotMapFromUnknown(draft && draft.before), shotMapFromUnknown(existing?.before)),
      after: keepUploaded(shotMapFromUnknown(draft && draft.after), shotMapFromUnknown(existing?.after)),
      savedAt: Date.now(),
    };
    await writeRow(payload);
    return true;
  } catch (err) {
    console.warn("Room photo save failed for " + id + ": " + (err instanceof Error ? err.message : "unknown"));
    return false;
  }
}

export async function loadRoomShots(roomId: string): Promise<RoomShotDraft | null> {
  const id = String(roomId || "").trim();
  if (!id) {
    console.warn("Room photo load skipped: roomId is empty");
    return null;
  }
  if (!indexedDbOrNull()) {
    warnUnavailable("load");
    return null;
  }
  await pruneStaleRoomShots();
  try {
    const row = await readRow(id);
    if (!row) {
      console.info("Room photo load found no draft for " + id);
      return null;
    }
    if (isStale(row.savedAt, Date.now(), ROOM_PHOTO_STALE_MS)) {
      console.info("Room photo load skipped stale draft for " + id);
      return null;
    }
    return normalizeDraft(row.before, row.after, row.roomNumber);
  } catch (err) {
    console.warn("Room photo load failed for " + id + ": " + (err instanceof Error ? err.message : "unknown"));
    return null;
  }
}

export async function loadAllRoomShots(): Promise<Record<string, RoomShotDraft>> {
  const out: Record<string, RoomShotDraft> = {};
  if (!indexedDbOrNull()) {
    warnUnavailable("loadAll");
    return out;
  }
  await pruneStaleRoomShots();
  let db: IDBDatabase | null = null;
  try {
    db = await openDb();
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const rows = (await requestToPromise(store.getAll())) as StoredRoomShots[];
    await transactionDone(tx);
    const now = Date.now();
    for (const row of rows || []) {
      if (!row || !row.roomId) {
        console.warn("Room photo loadAll skipped a row: missing roomId");
        continue;
      }
      if (isStale(row.savedAt, now, ROOM_PHOTO_STALE_MS)) {
        console.info("Room photo loadAll skipped stale draft for " + row.roomId);
        continue;
      }
      out[row.roomId] = normalizeDraft(row.before, row.after, row.roomNumber);
    }
    return out;
  } catch (err) {
    console.warn("Room photo loadAll failed: " + (err instanceof Error ? err.message : "unknown"));
    return out;
  } finally {
    if (db) db.close();
  }
}

export async function clearRoomShots(roomId: string): Promise<boolean> {
  const id = String(roomId || "").trim();
  if (!id) {
    console.warn("Room photo clear skipped: roomId is empty");
    return false;
  }
  if (!indexedDbOrNull()) {
    warnUnavailable("clear");
    return false;
  }
  let db: IDBDatabase | null = null;
  try {
    db = await openDb();
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).delete(id);
    await transactionDone(tx);
    return true;
  } catch (err) {
    console.warn("Room photo clear failed for " + id + ": " + (err instanceof Error ? err.message : "unknown"));
    return false;
  } finally {
    if (db) db.close();
  }
}

export async function listPendingRoomPhotoUploads(now: number = Date.now(), ignoreBackoff: boolean = false): Promise<PendingRoomPhoto[]> {
  const pending: PendingRoomPhoto[] = [];
  if (!indexedDbOrNull()) {
    warnUnavailable("listPending");
    return pending;
  }
  const all = await loadAllRoomShots();
  for (const [roomId, draft] of Object.entries(all)) {
    const roomNumber = draft.roomNumber || roomId.replace(/^rm-/, "");
    for (const side of ["before", "after"] as const) {
      for (const [shotId, record] of Object.entries(draft[side] || {})) {
        if (!record.pendingUpload) continue;
        if (!record.dataUrl && !record.attachmentKey) {
          console.warn("Room photo pending skipped: missing payload for " + roomId + ":" + side + ":" + shotId);
          continue;
        }
        if (!ignoreBackoff && record.nextRetryAt && record.nextRetryAt > now) {
          console.info("Room photo pending delayed: backoff active for " + roomId + ":" + side + ":" + shotId);
          continue;
        }
        pending.push({ roomId, roomNumber, side, shotId, record });
      }
    }
  }
  return pending;
}

export async function markRoomPhotoUploaded(roomId: string, side: "before" | "after", shotId: string, attachmentKey: string): Promise<boolean> {
  const id = String(roomId || "").trim();
  if (!id || !shotId || !attachmentKey) {
    console.warn("Room photo mark uploaded skipped: missing id, shot, or attachment key");
    return false;
  }
  if (!indexedDbOrNull()) {
    warnUnavailable("markUploaded");
    return false;
  }
  try {
    const row = await readRow(id);
    if (!row) {
      console.warn("Room photo mark uploaded skipped: no draft for " + id);
      return false;
    }
    const map = shotMapFromUnknown(row[side]);
    const cur = map[shotId];
    if (!cur) {
      console.warn("Room photo mark uploaded skipped: shot missing for " + id + ":" + side + ":" + shotId);
      return false;
    }
    map[shotId] = { at: cur.at, attachmentKey, pendingUpload: false };
    await writeRow({
      roomId: id,
      roomNumber: row.roomNumber,
      before: side === "before" ? map : shotMapFromUnknown(row.before),
      after: side === "after" ? map : shotMapFromUnknown(row.after),
      savedAt: Date.now(),
    });
    return true;
  } catch (err) {
    console.warn("Room photo mark uploaded failed for " + id + ": " + (err instanceof Error ? err.message : "unknown"));
    return false;
  }
}

export async function markRoomPhotoUploadAttempt(roomId: string, side: "before" | "after", shotId: string, attachmentKey?: string): Promise<boolean> {
  const id = String(roomId || "").trim();
  if (!id || !shotId) {
    console.warn("Room photo retry mark skipped: missing id or shot");
    return false;
  }
  if (!indexedDbOrNull()) {
    warnUnavailable("markAttempt");
    return false;
  }
  try {
    const row = await readRow(id);
    if (!row) {
      console.warn("Room photo retry mark skipped: no draft for " + id);
      return false;
    }
    const map = shotMapFromUnknown(row[side]);
    const cur = map[shotId];
    if (!cur) {
      console.warn("Room photo retry mark skipped: shot missing for " + id + ":" + side + ":" + shotId);
      return false;
    }
    const attempts = (cur.uploadAttempts || 0) + 1;
    const delay = Math.min(30000, 1000 * 2 ** Math.min(attempts - 1, 5));
    map[shotId] = {
      ...cur,
      pendingUpload: true,
      uploadAttempts: attempts,
      nextRetryAt: Date.now() + delay,
      attachmentKey: attachmentKey || cur.attachmentKey,
    };
    await writeRow({
      roomId: id,
      roomNumber: row.roomNumber,
      before: side === "before" ? map : shotMapFromUnknown(row.before),
      after: side === "after" ? map : shotMapFromUnknown(row.after),
      savedAt: Date.now(),
    });
    return true;
  } catch (err) {
    console.warn("Room photo retry mark failed for " + id + ": " + (err instanceof Error ? err.message : "unknown"));
    return false;
  }
}

export async function roomHasPendingUploads(roomId: string): Promise<boolean> {
  const draft = await loadRoomShots(roomId);
  if (!draft) return false;
  return [...Object.values(draft.before), ...Object.values(draft.after)].some((rec) => rec.pendingUpload);
}

export async function stripUploadedRoomPhotoBlobs(roomId: string): Promise<boolean> {
  const id = String(roomId || "").trim();
  if (!id) {
    console.warn("Room photo blob strip skipped: roomId is empty");
    return false;
  }
  if (!indexedDbOrNull()) {
    warnUnavailable("strip");
    return false;
  }
  try {
    const row = await readRow(id);
    if (!row) {
      console.info("Room photo blob strip skipped: no draft for " + id);
      return true;
    }
    const strip = (map: RoomShotMap): RoomShotMap => {
      const out: RoomShotMap = {};
      for (const [shotId, rec] of Object.entries(map)) {
        if (rec.pendingUpload) out[shotId] = rec;
        else if (rec.attachmentKey) out[shotId] = { at: rec.at, attachmentKey: rec.attachmentKey };
        else {
          console.info("Room photo blob strip kept local shot without cloud key for " + id + ":" + shotId);
          out[shotId] = rec;
        }
      }
      return out;
    };
    await writeRow({
      roomId: id,
      roomNumber: row.roomNumber,
      before: strip(shotMapFromUnknown(row.before)),
      after: strip(shotMapFromUnknown(row.after)),
      savedAt: Date.now(),
    });
    return true;
  } catch (err) {
    console.warn("Room photo blob strip failed for " + id + ": " + (err instanceof Error ? err.message : "unknown"));
    return false;
  }
}
