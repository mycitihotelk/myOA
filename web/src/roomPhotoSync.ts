import { apiGetAttachment, apiHkWorkflow, apiUploadAttachment, isLiveServerMode } from "./apiClient";
import { dataUrlToBase64 } from "./photoCapture";
import {
  listPendingRoomPhotoUploads,
  loadAllRoomShots,
  markRoomPhotoUploaded,
  markRoomPhotoUploadAttempt,
  roomHasPendingUploads,
  type RoomShotMap,
  type RoomShotRecord,
} from "./roomPhotoStore";

export type RoomPhotoSyncDeps = {
  isLive: () => boolean;
  isOnline: () => boolean;
  upload: (input: { kind: string; filename: string; contentType: string; dataBase64: string }) => Promise<{ attachment: { key: string } }>;
  saveShot: (input: { room: string; side: "before" | "after"; shotId: string; at: string; attachmentKey: string }) => Promise<boolean>;
  fetchAttachment: (key: string) => Promise<{ contentType: string; dataBase64: string } | null>;
};

const defaultDeps: RoomPhotoSyncDeps = {
  isLive: () => isLiveServerMode(),
  isOnline: () => (typeof navigator === "undefined" ? true : navigator.onLine !== false),
  upload: (input) => apiUploadAttachment(input),
  saveShot: async (input) => {
    const res = await apiHkWorkflow({
      action: "room_shot",
      room: input.room,
      side: input.side,
      shotId: input.shotId,
      at: input.at,
      attachmentKey: input.attachmentKey,
    });
    return Boolean(res && (res.result || res.workflow));
  },
  fetchAttachment: async (key) => {
    const res = await apiGetAttachment(key);
    const att = res?.attachment;
    if (!att || !att.data_base64) return null;
    return { contentType: att.content_type || "image/jpeg", dataBase64: att.data_base64 };
  },
};

let flushLock = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let onlineBound = false;
let activeDeps: RoomPhotoSyncDeps = defaultDeps;

function scheduleRetry(delayMs: number): void {
  if (typeof setTimeout !== "function") {
    console.info("Room photo retry timer skipped: timers unavailable");
    return;
  }
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void flushRoomPhotoUploads();
  }, delayMs);
}

export function bindRoomPhotoSyncOnlineListener(deps: RoomPhotoSyncDeps = defaultDeps): void {
  activeDeps = deps;
  if (typeof window === "undefined") {
    console.info("Room photo online listener skipped: window is unavailable");
    return;
  }
  if (onlineBound) {
    console.info("Room photo online listener skipped: already bound");
    return;
  }
  onlineBound = true;
  window.addEventListener("online", () => {
    void flushRoomPhotoUploads(activeDeps);
  });
}

export async function flushRoomPhotoUploads(deps: RoomPhotoSyncDeps = defaultDeps, roomId?: string, ignoreBackoff: boolean = false): Promise<boolean> {
  if (!deps.isLive()) {
    console.info("Room photo cloud flush skipped: preview mode");
    return true;
  }
  if (!deps.isOnline()) {
    console.info("Room photo cloud flush skipped: device is offline");
    scheduleRetry(4000);
    return false;
  }
  if (flushLock) {
    console.info("Room photo cloud flush skipped: another flush is in progress");
    return false;
  }
  flushLock = true;
  let allOk = true;
  try {
    const pending = await listPendingRoomPhotoUploads(Date.now(), ignoreBackoff);
    const queue = roomId ? pending.filter((p) => p.roomId === roomId) : pending;
    if (!queue.length) {
      console.info("Room photo cloud flush skipped: no pending uploads");
      return true;
    }
    for (const item of queue) {
      let attachmentKey = item.record.attachmentKey || "";
      try {
        if (!attachmentKey) {
          if (!item.record.dataUrl) {
            console.warn("Room photo upload skipped: pending shot has no local photo for " + item.roomId + ":" + item.side + ":" + item.shotId);
            allOk = false;
            continue;
          }
          const uploaded = await deps.upload({
            kind: item.side === "before" ? "ROOM_BEFORE" : "ROOM_AFTER",
            filename: item.roomNumber + "-" + item.side + "-" + item.shotId + ".jpg",
            contentType: "image/jpeg",
            dataBase64: dataUrlToBase64(item.record.dataUrl),
          });
          attachmentKey = uploaded?.attachment?.key || "";
          if (!attachmentKey) throw new Error("Photo upload did not return an attachment key.");
        } else {
          console.info("Room photo binary upload skipped: attachment key already stored for " + item.roomId + ":" + item.side + ":" + item.shotId);
        }
        const saved = await deps.saveShot({
          room: item.roomNumber,
          side: item.side,
          shotId: item.shotId,
          at: item.record.at,
          attachmentKey,
        });
        if (!saved) throw new Error("Room shot metadata save failed.");
        const marked = await markRoomPhotoUploaded(item.roomId, item.side, item.shotId, attachmentKey);
        if (!marked) throw new Error("Local photo blob delete failed after cloud confirm.");
      } catch (err) {
        allOk = false;
        const message = err instanceof Error ? err.message : "unknown";
        console.warn("Room photo cloud flush failed for " + item.roomId + ":" + item.side + ":" + item.shotId + " · " + message);
        const marked = await markRoomPhotoUploadAttempt(item.roomId, item.side, item.shotId, attachmentKey || undefined);
        if (!marked) console.warn("Room photo retry metadata was not stored for " + item.roomId + ":" + item.side + ":" + item.shotId);
      }
    }
    if (!allOk) scheduleRetry(4000);
    return allOk;
  } finally {
    flushLock = false;
  }
}

export async function flushRoomPhotoUploadsForComplete(roomId: string, deps: RoomPhotoSyncDeps = defaultDeps): Promise<boolean> {
  const first = await flushRoomPhotoUploads(deps, roomId, true);
  if (first) return true;
  const stillPending = await roomHasPendingUploads(roomId);
  if (!stillPending) return true;
  console.warn("Room complete continuing with pending photo uploads for " + roomId);
  scheduleRetry(2000);
  return false;
}

export async function hydrateShotMapFromCloud(map: RoomShotMap, deps: RoomPhotoSyncDeps = defaultDeps): Promise<RoomShotMap> {
  const out: RoomShotMap = { ...map };
  if (!deps.isLive()) {
    console.info("Room photo cloud hydrate skipped: preview mode");
    return out;
  }
  for (const [shotId, rec] of Object.entries(out)) {
    if (rec.dataUrl) continue;
    if (!rec.attachmentKey) {
      console.info("Room photo cloud hydrate skipped: no attachment key for " + shotId);
      continue;
    }
    try {
      const att = await deps.fetchAttachment(rec.attachmentKey);
      if (!att) {
        console.warn("Room photo cloud hydrate failed: empty attachment for " + rec.attachmentKey);
        continue;
      }
      out[shotId] = { ...rec, dataUrl: "data:" + att.contentType + ";base64," + att.dataBase64 };
    } catch (err) {
      console.warn("Room photo cloud hydrate failed for " + rec.attachmentKey + ": " + (err instanceof Error ? err.message : "unknown"));
    }
  }
  return out;
}

export async function pendingRoomPhotoCount(): Promise<number> {
  const all = await loadAllRoomShots();
  let n = 0;
  for (const draft of Object.values(all)) {
    n += [...Object.values(draft.before), ...Object.values(draft.after)].filter((rec: RoomShotRecord) => rec.pendingUpload).length;
  }
  return n;
}
