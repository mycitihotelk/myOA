import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webSrc = path.join(root, "web", "src");
const require = createRequire(path.join(root, "web", "package.json"));
const esbuild = require("esbuild");

let pass = 0;
let fail = 0;
const failures = [];
function check(name, ok, detail = "") {
  if (ok) pass++;
  else {
    fail++;
    failures.push(name + (detail ? " :: " + detail : ""));
  }
  console.log((ok ? "PASS" : "FAIL") + " " + name + (detail && !ok ? " :: " + detail : ""));
}

function read(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

function installMemoryIndexedDB() {
  const databases = new Map();

  function makeStore(data) {
    return {
      put(value) {
        const req = { result: undefined, error: null, onsuccess: null, onerror: null };
        queueMicrotask(() => {
          data.set(value.roomId, structuredClone(value));
          req.result = value.roomId;
          if (req.onsuccess) req.onsuccess({ target: req });
        });
        return req;
      },
      get(key) {
        const req = { result: undefined, error: null, onsuccess: null, onerror: null };
        queueMicrotask(() => {
          req.result = data.has(key) ? structuredClone(data.get(key)) : undefined;
          if (req.onsuccess) req.onsuccess({ target: req });
        });
        return req;
      },
      getAll() {
        const req = { result: undefined, error: null, onsuccess: null, onerror: null };
        queueMicrotask(() => {
          req.result = [...data.values()].map((row) => structuredClone(row));
          if (req.onsuccess) req.onsuccess({ target: req });
        });
        return req;
      },
      delete(key) {
        const req = { result: undefined, error: null, onsuccess: null, onerror: null };
        queueMicrotask(() => {
          data.delete(key);
          req.result = undefined;
          if (req.onsuccess) req.onsuccess({ target: req });
        });
        return req;
      },
    };
  }

  function makeDb(name) {
    const stores = new Map();
    return {
      name,
      objectStoreNames: {
        contains(storeName) {
          return stores.has(storeName);
        },
      },
      createObjectStore(storeName) {
        if (!stores.has(storeName)) stores.set(storeName, new Map());
        return makeStore(stores.get(storeName));
      },
      transaction(storeName) {
        if (!stores.has(storeName)) stores.set(storeName, new Map());
        const tx = {
          error: null,
          oncomplete: null,
          onerror: null,
          onabort: null,
          objectStore() {
            return makeStore(stores.get(storeName));
          },
        };
        setTimeout(() => {
          if (tx.oncomplete) tx.oncomplete({ target: tx });
        }, 0);
        return tx;
      },
      close() {},
    };
  }

  globalThis.indexedDB = {
    open(name) {
      const req = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      queueMicrotask(() => {
        const existed = databases.has(name);
        if (!existed) databases.set(name, makeDb(name));
        req.result = databases.get(name);
        if (!existed && req.onupgradeneeded) req.onupgradeneeded({ target: req });
        if (req.onsuccess) req.onsuccess({ target: req });
      });
      return req;
    },
  };

  return {
    forceSavedAt(roomId, savedAt) {
      const db = databases.get("myoa-room-photos");
      if (!db) return Promise.resolve(false);
      const tx = db.transaction("drafts", "readwrite");
      const store = tx.objectStore("drafts");
      return new Promise((resolve) => {
        const req = store.get(roomId);
        req.onsuccess = () => {
          const row = req.result;
          if (!row) {
            resolve(false);
            return;
          }
          row.savedAt = savedAt;
          const put = store.put(row);
          put.onsuccess = () => resolve(true);
          put.onerror = () => resolve(false);
        };
        req.onerror = () => resolve(false);
      });
    },
  };
}

const rooms = read("web/src/screens/RoomsAndInspection.tsx");
const storeSrc = read("web/src/roomPhotoStore.ts");
const syncSrc = read("web/src/roomPhotoSync.ts");
const helper = read("web/src/photoCapture.ts");
const workflow = read("server/src/hk-workflow.ts");
const adapter = read("web/src/liveAdapter.ts");
const api = read("web/src/apiClient.ts");

check("roomPhotoStore helper exists", storeSrc.includes("export async function saveRoomShots") && storeSrc.includes("export async function loadRoomShots") && storeSrc.includes("export async function clearRoomShots"));
check("roomPhotoStore prunes drafts older than 24h", storeSrc.includes("ROOM_PHOTO_STALE_MS = 24 * 60 * 60 * 1000") && storeSrc.includes("pruneStaleRoomShots"));
check("roomPhotoStore warns and no-ops when indexedDB is unavailable", storeSrc.includes("indexedDB is unavailable") && storeSrc.includes("console.warn"));
check("roomPhotoStore queues pending uploads", storeSrc.includes("pendingUpload") && storeSrc.includes("listPendingRoomPhotoUploads"));
check("rooms persist shots after capture", rooms.includes("persistRoomDraft") && rooms.includes("saveRoomShots") && rooms.includes("applyShot"));
check("rooms persist demo takeAll shots", rooms.includes("Take all 8 (Quick Demo)") && rooms.includes("persistRoomDraft(r.id, all"));
check("rooms hydrate shots from IndexedDB on mount and open", rooms.includes("loadAllRoomShots") && rooms.includes("hydrateRoomDraft") && rooms.includes("loadRoomShots"));
check("rooms hydrate from room beforePhotos and afterPhotos when present", rooms.includes("r.beforePhotos") && rooms.includes("r.afterPhotos") && rooms.includes("shotMapFromUnknown"));
check("rooms clear draft shots after completeRoom", rooms.includes("clearRoomShots(r.id)"));
check("Step 5 After shows missing before photos message", rooms.includes('tx("Before photos are incomplete")') && rooms.includes("beforeTaken") && rooms.includes('tx("of 8")') && rooms.includes('tx("Tap Step 1 Before to finish them.")'));
check("Step 5 After shows Go to Step 1 Before jump button", rooms.includes('tx("Go to Step 1 Before")') && rooms.includes('setStep("before")'));
check("missing before photos message is shown when beforeDone is false", /\{!beforeDone && \(/.test(rooms) && rooms.includes("Before photos are incomplete"));
check("Step 1 Before checkmark is honest", rooms.includes('i === 0 ? (beforeDone && i < cur ? "✓" : i + 1)'));
check("Job completed stays gated on before and after photos", rooms.includes("disabled={!(beforeDone && afterDone)}") && rooms.includes('tx("Job completed")'));
check("room capture defers live upload so the UI is not blocked", helper.includes("room shot upload deferred") && helper.includes('opts.kind === "ROOM_BEFORE"'));
check("background sync uploads attachments and saves room_shot metadata", syncSrc.includes("apiUploadAttachment") && syncSrc.includes('action: "room_shot"') && syncSrc.includes("markRoomPhotoUploaded"));
check("background sync retries on online and backoff", syncSrc.includes('addEventListener("online"') && syncSrc.includes("scheduleRetry"));
check("server stores room photo refs in workflow JSON", workflow.includes('case "room_shot"') && workflow.includes("roomPhotos") && workflow.includes('case "room_photos_clear"'));
check("live bootstrap maps workflow room photos onto rooms", adapter.includes("workflow?.roomPhotos?.[num]?.before") && adapter.includes("workflow?.roomPhotos?.[num]?.after"));
check("client can download attachment bytes for cloud hydrate", api.includes("export async function apiGetAttachment"));

async function bundle(entry, outfile) {
  await esbuild.build({
    entryPoints: [path.join(webSrc, entry)],
    bundle: true,
    format: "esm",
    outfile,
    logLevel: "error",
    platform: "neutral",
  });
}

const storeBundle = path.join(root, "tests", ".room-photo-store-bundle.mjs");
const syncBundle = path.join(root, "tests", ".room-photo-sync-bundle.mjs");
await bundle("roomPhotoStore.ts", storeBundle);

const warns = [];
const origWarn = console.warn;
const origInfo = console.info;
console.warn = (...args) => {
  warns.push(args.map(String).join(" "));
};
console.info = () => {};

const absent = await import(pathToFileURL(storeBundle).href + "?absent=" + Date.now());
const savedAbsent = await absent.saveRoomShots("rm-absent", { before: { doorway: { at: "10:00 AM", dataUrl: "data:image/jpeg;base64,aa" } }, after: {} });
const loadedAbsent = await absent.loadRoomShots("rm-absent");
const clearedAbsent = await absent.clearRoomShots("rm-absent");
const prunedAbsent = await absent.pruneStaleRoomShots();
check("save falls back when indexedDB is absent", savedAbsent === false);
check("load falls back when indexedDB is absent", loadedAbsent === null);
check("clear falls back when indexedDB is absent", clearedAbsent === false);
check("prune falls back when indexedDB is absent", prunedAbsent === 0);
check("absent indexedDB logs a warning", warns.some((w) => /indexedDB is unavailable/.test(w)));

const memory = installMemoryIndexedDB();
const store = await import(pathToFileURL(storeBundle).href + "?idb=" + Date.now());
await bundle("roomPhotoSync.ts", syncBundle);
const sync = await import(pathToFileURL(syncBundle).href + "?sync=" + Date.now());

const before = {
  doorway: { at: "10:01 AM", dataUrl: "data:image/jpeg;base64,before-door" },
  bed: { at: "10:02 AM", dataUrl: "data:image/jpeg;base64,before-bed" },
};
const after = {
  doorway: { at: "10:40 AM", dataUrl: "data:image/jpeg;base64,after-door", attachmentKey: "att-1" },
};
const saved = await store.saveRoomShots("rm-101", { before, after, roomNumber: "101" });
check("saveRoomShots writes a draft", saved === true);
const loaded = await store.loadRoomShots("rm-101");
check("loadRoomShots restores before shots", Boolean(loaded && loaded.before.doorway && loaded.before.doorway.dataUrl === before.doorway.dataUrl && loaded.before.bed.dataUrl === before.bed.dataUrl));
check("loadRoomShots restores after shots", Boolean(loaded && loaded.after.doorway && loaded.after.doorway.attachmentKey === "att-1"));

const merged = store.mergeShotMap(
  { doorway: { at: "11:00 AM", dataUrl: "data:image/jpeg;base64,fresh" } },
  { doorway: { at: "10:01 AM", dataUrl: "data:image/jpeg;base64,stale" }, bed: { at: "10:02 AM", dataUrl: "data:image/jpeg;base64,before-bed" } },
);
check("merge keeps freshly taken in-memory shots", merged.doorway.dataUrl === "data:image/jpeg;base64,fresh" && merged.bed.dataUrl === "data:image/jpeg;base64,before-bed");

const fromRoom = store.shotMapFromUnknown({
  vanity: { at: "10:03 AM", attachmentKey: "att-room-vanity" },
});
check("shotMapFromUnknown reads cloud room photo refs", fromRoom.vanity && fromRoom.vanity.attachmentKey === "att-room-vanity");

const savedSecond = await store.saveRoomShots("rm-202", { before: { desk: { at: "9:00 AM", dataUrl: "data:image/jpeg;base64,desk" } }, after: {}, roomNumber: "202" });
check("saveRoomShots writes a second room", savedSecond === true);
const forced = await memory.forceSavedAt("rm-202", Date.now() - 25 * 60 * 60 * 1000);
check("stale fixture timestamp written", forced === true);
const pruned = await store.pruneStaleRoomShots();
check("prune removes drafts older than 24h", pruned >= 1);
const staleLoaded = await store.loadRoomShots("rm-202");
check("stale room draft is gone after prune", staleLoaded === null);
const freshLoaded = await store.loadRoomShots("rm-101");
check("fresh room draft survives prune", Boolean(freshLoaded && freshLoaded.before.doorway));

const queued = await store.saveRoomShots("rm-303", {
  roomNumber: "303",
  before: { doorway: { at: "10:01 AM", dataUrl: "data:image/jpeg;base64,YmFzZTY0cGhvdG8=", pendingUpload: true } },
  after: {},
});
check("capture queues the photo locally with pendingUpload", queued === true);
const queuedLoad = await store.loadRoomShots("rm-303");
check("queued photo stays on the phone before cloud confirm", Boolean(queuedLoad && queuedLoad.before.doorway && queuedLoad.before.doorway.dataUrl && queuedLoad.before.doorway.pendingUpload));

let uploadCalls = 0;
let saveCalls = 0;
const cloud = { before: {}, after: {} };
const onlineDeps = {
  isLive: () => true,
  isOnline: () => true,
  upload: async () => {
    uploadCalls += 1;
    return { attachment: { key: "att-cloud-1" } };
  },
  saveShot: async (input) => {
    saveCalls += 1;
    cloud[input.side][input.shotId] = { at: input.at, attachmentKey: input.attachmentKey };
    return true;
  },
  fetchAttachment: async (key) => ({ contentType: "image/jpeg", dataBase64: key === "att-cloud-1" ? "YmFzZTY0cGhvdG8=" : "" }),
};
const flushed = await sync.flushRoomPhotoUploads(onlineDeps, "rm-303", true);
check("background upload succeeds", flushed === true && uploadCalls === 1 && saveCalls === 1);
const afterFlush = await store.loadRoomShots("rm-303");
check("local IndexedDB blob is deleted after cloud confirm", Boolean(afterFlush && afterFlush.before.doorway && afterFlush.before.doorway.attachmentKey === "att-cloud-1" && !afterFlush.before.doorway.dataUrl && !afterFlush.before.doorway.pendingUpload));
const hydrated = await sync.hydrateShotMapFromCloud(cloud.before, onlineDeps);
check("reload hydrates from cloud attachment refs", Boolean(hydrated.doorway && hydrated.doorway.dataUrl === "data:image/jpeg;base64,YmFzZTY0cGhvdG8="));

const offlineQueued = await store.saveRoomShots("rm-404", {
  roomNumber: "404",
  before: { bed: { at: "10:05 AM", dataUrl: "data:image/jpeg;base64,b2ZmbGluZQ==", pendingUpload: true } },
  after: {},
});
check("offline capture still queues locally", offlineQueued === true);
let offlineUploads = 0;
const offlineDeps = {
  ...onlineDeps,
  isOnline: () => false,
  upload: async () => {
    offlineUploads += 1;
    throw new Error("network down");
  },
};
const offlineFlush = await sync.flushRoomPhotoUploads(offlineDeps, "rm-404", true);
check("offline flush does not block and leaves the photo queued", offlineFlush === false && offlineUploads === 0);
const stillQueued = await store.loadRoomShots("rm-404");
check("offline photo remains in IndexedDB", Boolean(stillQueued && stillQueued.before.bed && stillQueued.before.bed.dataUrl && stillQueued.before.bed.pendingUpload));

let retryUploads = 0;
const retryDeps = {
  isLive: () => true,
  isOnline: () => true,
  upload: async () => {
    retryUploads += 1;
    if (retryUploads === 1) throw new Error("temporary 503");
    return { attachment: { key: "att-retry-1" } };
  },
  saveShot: async () => true,
  fetchAttachment: async () => ({ contentType: "image/jpeg", dataBase64: "b2ZmbGluZQ==" }),
};
const firstRetry = await sync.flushRoomPhotoUploads(retryDeps, "rm-404", true);
check("failed upload stays queued without throwing", firstRetry === false);
const afterFail = await store.loadRoomShots("rm-404");
check("failed upload keeps local blob", Boolean(afterFail && afterFail.before.bed && afterFail.before.bed.dataUrl && afterFail.before.bed.pendingUpload));
const secondRetry = await sync.flushRoomPhotoUploads(retryDeps, "rm-404", true);
check("reconnect retry succeeds", secondRetry === true && retryUploads === 2);
const afterRetry = await store.loadRoomShots("rm-404");
check("retry success deletes the local blob", Boolean(afterRetry && afterRetry.before.bed && afterRetry.before.bed.attachmentKey === "att-retry-1" && !afterRetry.before.bed.dataUrl));

const cleared = await store.clearRoomShots("rm-101");
check("clearRoomShots deletes the completed room draft", cleared === true);
const afterClear = await store.loadRoomShots("rm-101");
check("cleared room draft no longer loads", afterClear === null);

console.warn = origWarn;
console.info = origInfo;
fs.rmSync(storeBundle, { force: true });
fs.rmSync(syncBundle, { force: true });

console.log("TOTAL", pass + fail, "PASS", pass, "FAIL", fail);
if (fail) {
  console.log(failures.join("\n"));
  process.exitCode = 1;
}
