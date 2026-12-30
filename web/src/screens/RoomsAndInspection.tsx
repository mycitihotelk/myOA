import { tx } from "../i18nV33";
import { isHkAssignableStaff } from "../allocation";
import React, { useEffect, useRef, useState } from "react";
import { apiAssignRoomTask, apiHkWorkflow, isLiveServerMode } from "../apiClient";
import { autoDispatch, checklistBadge, evaluateLocalTopUpDuty, isAssignedTo, occupancyLabel, recordRoomStock, roomAlreadyInProgress, roomNeed, roomStartShortage } from "../allocation";
import { persistRoomStatus, persistRoomTask, runHkAction } from "../hkLive";
import { cleanStock, expectedMinutesFor, floorStoreName, sumStock, type RoomStockLog, type Stock } from "../hkWorkflowCore";
import { klDateLabel, type StaffAppState } from "../staffData";
import { AppState, LINEN_KEYS, nowTime } from "../data";
import { RoomItem, StaffProfile, LinenKey, displayName, shownStaffName } from "../types";
import { Icon } from "../icons";
import { GUIDE_IMG } from "../guideImages";
import { type CapturedPhoto } from "../photoCapture";
import { clearRoomShots, loadAllRoomShots, loadRoomShots, mergeShotMap, roomHasPendingUploads, saveRoomShots, shotMapFromUnknown, type RoomShotMap } from "../roomPhotoStore";
import { bindRoomPhotoSyncOnlineListener, flushRoomPhotoUploads, flushRoomPhotoUploadsForComplete, hydrateShotMapFromCloud } from "../roomPhotoSync";
import { PhotoCaptureButton } from "../components/PhotoCaptureButton";
import { CameraCaptureModal } from "../components/CameraCaptureModal";
import { extraBedNotice, EXTRA_BED_LINEN_TEXT } from "../extraBed";
import { amenityDefaults, linenNeedForRoom, resolveChecklistForRoom } from "../items";
import { RoomQueuePanel } from "./RoomQueuePanel";
import { ClockInGateCard } from "./ClockInGate";
import type { ShiftPunchResult } from "./AttendanceScreens";

interface Props {
  state: AppState;
  setState: React.Dispatch<React.SetStateAction<AppState>>;
  staff: StaffProfile;
  mode: "rooms" | "inspection";
  onToast: (msg: string) => void;
  clockedIn?: boolean;
  onClockIn?: () => Promise<ShiftPunchResult>;
  sa?: StaffAppState;
  onAdhocMissing?: (room: string, item: string, qty: number) => void;
  focusRoomNumber?: string | null;
  onFocusRoomHandled?: () => void;
  onNeedFloorTopUp?: () => void;
}

function priorityScore(r: RoomItem): number {
  let p = 50;
  if (r.priority === "Early Check-in") p = 10;
  else if (r.priority === "VIP") p = 15;
  else if (r.priority === "Urgent") p = 20;
  else if (r.kind === "Checkout") p = 30;
  else p = 40;
  if (r.status === "Cleaning") p -= 5;
  if (r.status === "Ready for Inspection" || r.status === "Released" || r.status === "DND") p += 100;
  return p * 1000 + r.floor * 100 + parseInt(r.number, 10);
}

function fmtDuration(sec: number): string {
  const m = Math.max(1, Math.round(sec / 60));
  return m + " min";
}

type FlowStep = "before" | "stock" | "fixtures" | "proceed" | "clean" | "after";
type ShotRecord = { at: string; dataUrl?: string; attachmentKey?: string; pendingUpload?: boolean };
type ShotMap = RoomShotMap;
type StainedPhotos = Partial<Record<LinenKey, number>>;
type StainedPhotoUrls = Partial<Record<LinenKey, string[]>>;

function shotTaken(shot: ShotRecord | undefined): boolean {
  return Boolean(shot && (shot.dataUrl || shot.attachmentKey));
}

function shotSrc(shot: ShotRecord | undefined, fallback: string): string {
  return shot && shot.dataUrl ? shot.dataUrl : fallback;
}
type QtyMap = Record<string, number | null>;

const SHOTS = [
  { id: "doorway", short: "Doorway", label: "Doorway wide shot", stand: "At the entrance, camera at chest height.", show: "The whole room — bed, floor and windows." },
  { id: "bed", short: "Bed", label: "Bed from the foot", stand: "At the foot of the bed, slightly to one corner.", show: "Pillows, runner, tucked corners and smooth sheets." },
  { id: "bathroom", short: "Bathroom", label: "Bathroom from the door", stand: "At the bathroom doorway, at chest height.", show: "Vanity, mirror, toilet and shower in one frame." },
  { id: "toilet", short: "Toilet", label: "Toilet close-up", stand: "Directly in front, camera slightly lower.", show: "Seat down, the rim, and the floor around the base." },
  { id: "shower", short: "Shower", label: "Shower / bathtub", stand: "Straight in front of the shower.", show: "Glass, drain, tiles and fittings, no soap marks." },
  { id: "vanity", short: "Vanity", label: "Vanity & amenities", stand: "Directly in front of the vanity.", show: "Basin, tap, mirror and amenities neatly set out." },
  { id: "floor", short: "Floor", label: "Floor / under the bed", stand: "Crouch at knee height beside the bed.", show: "Clean floor and the space under the bed, no dust or rubbish." },
  { id: "desk", short: "Desk", label: "Desk & coffee station", stand: "Directly in front of the desk, at chest height.", show: "Desk, kettle, cups and minibar, set in order." },
];
const PHOTO_TIPS = [
  "Turn all the lights on and open the curtains fully.",
  "Keep the phone level and do not use zoom.",
  "Take shots from the same spots in every room.",
  "The app stamps the room no., date, time and staff name on every photo.",
  "Never photograph guests or their personal belongings.",
];
const FLOW_STEPS = ["Before", "Stock", "Fixtures", "Clean", "After"];

// v1.10 room-type defaults (engine.js defaultRoomTypeItems)
const LINEN_ORDER = ["Bedsheet T", "Bedsheet Q", "Duvet T", "Duvet Q", "P.case", "B.towel", "B.mat"];
const AMEN_ORDER = ["Coffee", "Sugar", "Tea", "Creamer", "Stirrer", "Soap", "Bath gel", "Shampoo", "Tissue roll", "Plastic bag (blue)", "Plastic bag (white)"];
function roomDefaults(r: RoomItem) {
  return { code: r.pmsRoomType || r.type, amen: amenityDefaults(r.type) as Record<string, number> };
}

function stepIndexOf(s: FlowStep): number {
  return s === "before" ? 0 : s === "stock" ? 1 : s === "fixtures" ? 2 : s === "proceed" || s === "clean" ? 3 : 4;
}

function TimerRing({ remSec, limitSec }: { remSec: number; limitSec: number }) {
  const over = remSec < 0;
  const tot = Math.max(0, Math.round(Math.abs(remSec)));
  const m = Math.floor(tot / 60), s = tot % 60;
  const display = (over ? "+" : "") + String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
  const C = 2 * Math.PI * 34;
  const pct = over ? 1 : Math.max(0, Math.min(1, remSec / Math.max(1, limitSec)));
  const off = C * (1 - pct);
  return (
    <div className="timer-hero" aria-live="polite">
      <div className={`tring ${over ? "over" : "ok"}`} role="timer" aria-label={display + (over ? " " + tx("over") + "" : " " + tx("left") + "")}>
        <svg viewBox="0 0 80 80" aria-hidden="true">
          <circle className="track" cx="40" cy="40" r="34" />
          <circle className="prog" cx="40" cy="40" r="34" strokeDasharray={C.toFixed(2)} strokeDashoffset={off.toFixed(2)} />
        </svg>
        <div className="t-read"><div className="t-time">{display}</div><div className="t-lab">{over ? "over" : "left"}</div></div>
      </div>
    </div>
);
}

export function RoomsAndInspectionScreen(props: Props) {
  const { staff, clockedIn = true, onClockIn, onToast, sa } = props;
  if (!clockedIn && (staff.role === "attendant" || staff.role === "night_hk" || staff.role === "supervisor")) {
    return (
      <ClockInGateCard
        title={tx("Clock-In Required Before Room & Inspection Operations")}
        detail={<>{tx("Start-of-Shift hard-block is enforced for")} {staff.shortLabel}{tx(". Clock in with Hotel GPS before cleaning, inspecting, or releasing rooms.")}</>}
        onClockIn={onClockIn}
        sa={sa}
        staff={staff}
      />
    );
  }
  return <RoomsAndInspectionBody {...props} onToast={onToast} />;
}

function hideGuestForHkAttendant(staff: StaffProfile): boolean {
  return staff.dept === "Housekeeping" && (staff.role === "attendant" || staff.role === "night_hk");
}

function RoomsAndInspectionBody({ state, setState, staff, mode, onToast, clockedIn = true, onAdhocMissing, focusRoomNumber, onFocusRoomHandled, onNeedFloorTopUp }: Props) {
  const isSupervisorView = staff.role === "supervisor" || staff.role === "hod" || staff.role === "admin" || staff.role === "hm";
  const hideGuestInfo = hideGuestForHkAttendant(staff);
  const [tab, setTab] = useState<"rooms" | "inspection">(mode);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [step, setStep] = useState<FlowStep>("before");
  const [maxStep, setMaxStep] = useState<Record<string, number>>({});
  const [showStained, setShowStained] = useState(false);
  const [reopenId, setReopenId] = useState<string | null>(null);
  const [reopenNote, setReopenNote] = useState("");

  const [beforeShots, setBeforeShots] = useState<Record<string, ShotMap>>({});
  const [afterShots, setAfterShots] = useState<Record<string, ShotMap>>({});
  const beforeShotsRef = useRef(beforeShots);
  const afterShotsRef = useRef(afterShots);
  useEffect(() => {
    beforeShotsRef.current = beforeShots;
    afterShotsRef.current = afterShots;
  }, [beforeShots, afterShots]);
  const [shotInfo, setShotInfo] = useState<string>("");
  const [retakeId, setRetakeId] = useState<string>("");
  const [shotCam, setShotCam] = useState<{ id: string; retake: boolean } | null>(null);
  const [tipsOpen, setTipsOpen] = useState(false);

  const [dirtyCol, setDirtyCol] = useState<Record<string, QtyMap>>({});
  const [amenExtra, setAmenExtra] = useState<Record<string, QtyMap>>({});
  const [linenBack, setLinenBack] = useState<Record<string, QtyMap>>({});
  const [extraBed, setExtraBed] = useState<Record<string, boolean>>({});
  const [extraLinenOpen, setExtraLinenOpen] = useState(false);
  const [extraLinen, setExtraLinen] = useState<Record<string, Record<string, number>>>({});

  const [stainedPhotos, setStainedPhotos] = useState<Record<string, StainedPhotos>>({});
  const [stainedPhotoUrls, setStainedPhotoUrls] = useState<Record<string, StainedPhotoUrls>>({});
  const [cameraFor, setCameraFor] = useState<{ roomId: string; key: LinenKey; shots: CapturedPhoto[]; saved: number; savedUrls: string[] } | null>(null);
  const [shotBusy, setShotBusy] = useState("");
  const shotLock = useRef("");
  const startGateLock = useRef(false);
  const [startMs, setStartMs] = useState<Record<string, number>>({});
  const [extraMin, setExtraMin] = useState<Record<string, number>>({});
  const [timeReqOpen, setTimeReqOpen] = useState(false);
  const [timeReqMin, setTimeReqMin] = useState(15);
  const [timeReqReason, setTimeReqReason] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!selectedId) return;
    setNowMs(Date.now());
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, [selectedId, step]);

  const myRooms = isSupervisorView
    ? [...state.rooms].sort((a, b) => priorityScore(a) - priorityScore(b))
    : state.rooms
        .filter((r) => isAssignedTo(r, staff))
        .sort((a, b) => priorityScore(a) - priorityScore(b));

  const readyRooms = [...state.rooms]
    .filter((r) => r.status === "Ready for Inspection")
    .sort((a, b) => (b.waitingMin || 0) - (a.waitingMin || 0));

  const activeRoom = state.rooms.find((r) => r.id === selectedId) || null;

  const updateRoom = (id: string, fn: (r: RoomItem) => RoomItem) => {
    setState((prev) => ({
      ...prev,
      rooms: prev.rooms.map((r) => (r.id === id ? fn(r) : r)),
    }));
  };

  const bump = (id: string, n: number) => setMaxStep((p) => ({ ...p, [id]: Math.max(p[id] || 0, n) }));

  const reconcileUploadedShots = (roomId: string, stored: { before: ShotMap; after: ShotMap } | null) => {
    if (!stored) {
      console.info("Room photo reconcile skipped: no stored draft for " + roomId);
      return;
    }
    const mergeUploaded = (memory: ShotMap | undefined, saved: ShotMap): ShotMap => {
      const out: ShotMap = { ...(memory || {}) };
      for (const [shotId, rec] of Object.entries(saved)) {
        if (rec.pendingUpload) continue;
        if (!rec.attachmentKey) continue;
        const cur = out[shotId];
        out[shotId] = { at: rec.at || cur?.at || "", dataUrl: cur?.dataUrl, attachmentKey: rec.attachmentKey, pendingUpload: false };
      }
      return out;
    };
    const nextBefore = mergeUploaded(beforeShotsRef.current[roomId], stored.before);
    const nextAfter = mergeUploaded(afterShotsRef.current[roomId], stored.after);
    beforeShotsRef.current = { ...beforeShotsRef.current, [roomId]: nextBefore };
    afterShotsRef.current = { ...afterShotsRef.current, [roomId]: nextAfter };
    setBeforeShots((p) => ({ ...p, [roomId]: nextBefore }));
    setAfterShots((p) => ({ ...p, [roomId]: nextAfter }));
  };

  const persistRoomDraft = (roomId: string, before: ShotMap, after: ShotMap, roomNumber?: string) => {
    void saveRoomShots(roomId, { before, after, roomNumber }).then(async (ok) => {
      if (!ok) {
        console.warn("Room photo persist failed for " + roomId);
        return;
      }
      await flushRoomPhotoUploads();
      const stored = await loadRoomShots(roomId);
      reconcileUploadedShots(roomId, stored);
    });
  };

  const applyHydratedShots = (roomId: string, before: ShotMap, after: ShotMap) => {
    if (Object.keys(before).length) {
      setBeforeShots((p) => ({ ...p, [roomId]: mergeShotMap(p[roomId], before) }));
      beforeShotsRef.current = { ...beforeShotsRef.current, [roomId]: mergeShotMap(beforeShotsRef.current[roomId], before) };
    } else {
      console.info("Room before-shot hydrate skipped: no stored before photos for " + roomId);
    }
    if (Object.keys(after).length) {
      setAfterShots((p) => ({ ...p, [roomId]: mergeShotMap(p[roomId], after) }));
      afterShotsRef.current = { ...afterShotsRef.current, [roomId]: mergeShotMap(afterShotsRef.current[roomId], after) };
    } else {
      console.info("Room after-shot hydrate skipped: no stored after photos for " + roomId);
    }
  };

  const hydrateRoomDraft = async (r: RoomItem) => {
    const stored = await loadRoomShots(r.id);
    if (stored == null) console.info("Room photo IndexedDB hydrate found no draft for " + r.id);
    const roomBefore = shotMapFromUnknown(r.beforePhotos);
    const roomAfter = shotMapFromUnknown(r.afterPhotos);
    const before = await hydrateShotMapFromCloud(mergeShotMap(beforeShotsRef.current[r.id], mergeShotMap(stored?.before, roomBefore)));
    const after = await hydrateShotMapFromCloud(mergeShotMap(afterShotsRef.current[r.id], mergeShotMap(stored?.after, roomAfter)));
    applyHydratedShots(r.id, before, after);
    return { before, after };
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const stored = await loadAllRoomShots();
      if (cancelled) {
        console.info("Room photo mount hydrate skipped: screen unmounted");
        return;
      }
      for (const [roomId, draft] of Object.entries(stored)) {
        const before = await hydrateShotMapFromCloud(draft.before);
        const after = await hydrateShotMapFromCloud(draft.after);
        if (cancelled) {
          console.info("Room photo mount hydrate skipped: screen unmounted");
          return;
        }
        applyHydratedShots(roomId, before, after);
      }
      let skippedRoomRecords = 0;
      for (const room of state.rooms) {
        const roomBefore = shotMapFromUnknown(room.beforePhotos);
        const roomAfter = shotMapFromUnknown(room.afterPhotos);
        if (!Object.keys(roomBefore).length && !Object.keys(roomAfter).length) {
          skippedRoomRecords += 1;
          continue;
        }
        const before = await hydrateShotMapFromCloud(mergeShotMap(beforeShotsRef.current[room.id], roomBefore));
        const after = await hydrateShotMapFromCloud(mergeShotMap(afterShotsRef.current[room.id], roomAfter));
        if (cancelled) {
          console.info("Room photo mount hydrate skipped: screen unmounted");
          return;
        }
        applyHydratedShots(room.id, before, after);
      }
      if (skippedRoomRecords) console.info("Room record photo hydrate skipped: " + skippedRoomRecords + " rooms have no beforePhotos or afterPhotos");
      bindRoomPhotoSyncOnlineListener();
      void flushRoomPhotoUploads();
    })();
    return () => {
      cancelled = true;
    };
  }, [state.rooms]);

  const ensureFloorStockBeforeStart = async (r: RoomItem): Promise<boolean> => {
    if (isSupervisorView) {
      console.info("Floor stock start gate skipped: supervisor view", { room: r.number });
      return true;
    }
    if (roomAlreadyInProgress(r) || beforeShotsRef.current[r.id]) {
      console.info("Floor stock start gate skipped: room already in progress", { room: r.number });
      return true;
    }
    const short = roomStartShortage(state, r);
    if (!sumStock(short)) return true;
    if (startGateLock.current) {
      console.info("Floor stock start gate skipped: already in progress", { room: r.number });
      return false;
    }
    startGateLock.current = true;
    try {
      const uid = staff.id || displayName(staff);
      const name = displayName(staff);
      if (isLiveServerMode()) {
        const res = await runHkAction(setState, (s) => evaluateLocalTopUpDuty(s, uid, name, r.floor, r.number), { action: "evaluate_topup", room: r.number }, onToast);
        if (!res) {
          console.info("Floor stock start gate failed: top-up duty evaluation failed", { room: r.number, uid });
          return false;
        }
      } else {
        setState((prev) => evaluateLocalTopUpDuty(prev, uid, name, r.floor, r.number));
      }
      if (onNeedFloorTopUp) onNeedFloorTopUp();
      else console.info("Floor stock start gate blocked: Floor Top-Up navigation is unavailable", { room: r.number });
      return false;
    } finally {
      startGateLock.current = false;
    }
  };

  const openRoom = (r: RoomItem) => {
    if (!clockedIn && !isSupervisorView) {
      onToast("🔒 Start of Shift Hard-Blocked: Clock In online via Attendance before opening rooms");
      console.info("Open room skipped: staff is not clocked in");
      return;
    }
    void (async () => {
      await hydrateRoomDraft(r);
      const allowed = await ensureFloorStockBeforeStart(r);
      if (!allowed) return;
      setSelectedId(r.id);
      setShowStained(false);
      setShotInfo("");
      setRetakeId("");
      if (r.status === "Cleaning") {
      setStep("clean");
      setMaxStep((p) => ({ ...p, [r.id]: Math.max(p[r.id] || 0, 3) }));
      setStartMs((p) => (p[r.id] ? p : { ...p, [r.id]: Date.now() - (r.remainingMin != null ? Math.max(1, 25 - r.remainingMin) * 60000 : 5 * 60000) }));
      setBeforeShots((p) => {
        if (p[r.id] || beforeShotsRef.current[r.id]) return p[r.id] ? p : { ...p, [r.id]: beforeShotsRef.current[r.id] };
        if (isLiveServerMode()) {
          console.info("Before-shot autofill skipped: live production mode requires captured photos for room " + r.number);
          return p;
        }
        const all: ShotMap = {};
        const at = r.startedAt || "10:12 AM";
        SHOTS.forEach((s) => (all[s.id] = { at, dataUrl: GUIDE_IMG[s.id] }));
        persistRoomDraft(r.id, all, afterShotsRef.current[r.id] || {}, r.number);
        beforeShotsRef.current = { ...beforeShotsRef.current, [r.id]: all };
        return { ...p, [r.id]: all };
      });
      } else {
        setStep("before");
      }
    })();
  };

  useEffect(() => {
    if (!focusRoomNumber) return;
    if (!state.rooms.length) {
      console.info("Room alert focus waiting: rooms list is empty");
      return;
    }
    const wanted = String(focusRoomNumber);
    const match = state.rooms.find((r) => String(r.number) === wanted);
    const assigned = Boolean(match && (isSupervisorView || isAssignedTo(match, staff)));
    if (!match || !assigned) {
      onToast(tx("That room is no longer assigned to you."));
      if (onFocusRoomHandled) onFocusRoomHandled();
      return;
    }
    openRoom(match);
    if (onFocusRoomHandled) onFocusRoomHandled();
  }, [focusRoomNumber, state.rooms, staff, isSupervisorView, clockedIn]);

  const closeFlow = () => {
    setSelectedId(null);
    setShowStained(false);
    setCameraFor(null);
    setShotInfo("");
    setRetakeId("");
    shotLock.current = "";
    setShotCam(null);
    setShotBusy("");
    setTimeReqOpen(false);
  };

  const goStep = (r: RoomItem, i: number) => {
    if (i > (maxStep[r.id] || 0)) return;
    setShotInfo("");
    setRetakeId("");
    shotLock.current = "";
    setShotCam(null);
    setShotBusy("");
    if (i === 0) setStep("before");
    else if (i === 1) setStep("stock");
    else if (i === 2) setStep("fixtures");
    else if (i === 3) setStep(startMs[r.id] || r.status === "Cleaning" ? "clean" : "proceed");
    else setStep("after");
  };

  const startCleaning = (r: RoomItem) => {
    void (async () => {
      if (!roomAlreadyInProgress(r)) {
        const allowed = await ensureFloorStockBeforeStart(r);
        if (!allowed) return;
      } else {
        console.info("Floor stock start gate skipped: proceeding on an in-progress room", { room: r.number });
      }
      const t = nowTime();
      const saved = await persistRoomTask(setState, r.number, { action: "start", expectedMinutes: expectedMinutesFor(r.type, r.kind) }, onToast);
      if (!saved) {
        console.info("Room start skipped: server rejected the start", { room: r.number });
        return;
      }
      updateRoom(r.id, (cur) => ({
        ...cur,
        status: "Cleaning",
        startedAt: t,
        remainingMin: cur.kind === "Checkout" ? 25 : 15,
        reopenReason: undefined,
      }));
      if (!isLiveServerMode()) setState((prev) => evaluateLocalTopUpDuty(prev, staff.id || displayName(staff), displayName(staff), r.floor, r.number));
      setStartMs((p) => ({ ...p, [r.id]: Date.now() }));
      setStep("clean");
      onToast(`Room ${r.number} cleaning started by ${staff.shortLabel} at ${t} — Front Office Next Ready Room timer updated`);
    })();
  };

  const markDnd = (r: RoomItem) => {
    updateRoom(r.id, (cur) => ({
      ...cur,
      status: "DND",
      finishedAt: nowTime(),
      finishedBy: staff.shortLabel,
    }));
    void persistRoomStatus(setState, r.number, { blockStatus: "dnd" }, onToast);
    onToast(`Room ${r.number} marked DND by ${staff.shortLabel} — unused clean linen kept in ${floorStoreName(r.floor)}`);
    closeFlow();
  };

  const markRefused = (r: RoomItem) => {
    updateRoom(r.id, (cur) => ({
      ...cur,
      status: "Refused",
      refusedBy: staff.shortLabel,
      refusedAt: nowTime(),
      finishedAt: nowTime(),
      finishedBy: staff.shortLabel,
    }));
    void persistRoomStatus(setState, r.number, { blockStatus: "refused" }, onToast);
    onToast("Room " + r.number + " — guest refused service · logged by " + staff.shortLabel + " · closed for today");
    closeFlow();
  };

  const completeRoom = async (r: RoomItem) => {
    const t = nowTime();
    const started = startMs[r.id] ?? Date.now();
    const durSec = (Date.now() - started) / 1000;
    const roomForNeed = { ...r, extraBed: extraBed[r.id] ?? !!r.extraBed };
    const need = linenNeedForRoom(roomForNeed, state.settings);
    const taken = roomNeed(roomForNeed, state.settings);
    const dirty: Stock = {};
    const stained: Stock = {};
    for (const k of LINEN_KEYS) {
      const collected = dirtyCol[r.id]?.[k];
      const removed = collected != null ? collected : need[k];
      const stainedCount = r.stained[k] || 0;
      if (removed - stainedCount > 0) dirty[k] = removed - stainedCount;
      if (stainedCount > 0) stained[k] = stainedCount;
    }
    const returned = cleanStock({ ...(amenExtra[r.id] || {}), ...(linenBack[r.id] || {}) });
    const log: RoomStockLog = { id: (r.taskId || r.cleaningJobId || r.id) + "-" + r.number, room: r.number, by: displayName(staff), at: t, taken, returned, dirty, stained };
    const wasDeducted = !!r.stockDeducted;
    if (!wasDeducted) {
      if (isLiveServerMode()) {
        const res = await runHkAction(setState, (s) => s, { action: "room_log", room: r.number, logId: log.id, taken, returned, dirty, stained }, onToast);
        if (!res) {
          console.info("Room complete skipped: room_log failed", { room: r.number });
          return;
        }
      }
    } else {
      console.info("Room stock deduction skipped: already deducted", { room: r.number });
    }
    setState((prev) => {
      const live = prev.rooms.find((x) => x.id === r.id);
      const alreadyDeducted = !!live?.stockDeducted;
      const updatedRooms = prev.rooms.map((cur) =>
        cur.id === r.id
          ? {
              ...cur,
              status: "Ready for Inspection" as const,
              finishedAt: t,
              finishedBy: staff.shortLabel,
              afterPhoto: true,
              waitingMin: 1,
              stockDeducted: true,
              deductedAt: cur.deductedAt || t,
              adhocItems: cur.adhocItems ? cur.adhocItems.map((a) => (a.status === "missing_damaged" ? a : { ...a, retrieved: true, retrievedBy: staff.shortLabel })) : cur.adhocItems,
              remainingMin: undefined,
            }
          : cur
);
      // Guard against duplicate stock deduction when a room is reopened and re-completed
      const done = alreadyDeducted ? { ...prev, rooms: updatedRooms } : recordRoomStock({ ...prev, rooms: updatedRooms }, r.floor, log);
      return isLiveServerMode() ? done : autoDispatch(done, done.rooms.filter((x) => x.queuedAt).map((x) => x.id));
    });
    if (isLiveServerMode()) void persistRoomTask(setState, r.number, { action: "complete" }, onToast);
    const flushed = await flushRoomPhotoUploadsForComplete(r.id);
    if (!flushed) console.warn("Room complete continuing while photo uploads remain queued for " + r.id);
    const pending = await roomHasPendingUploads(r.id);
    if (pending) {
      console.warn("Room photo draft kept after complete: uploads still pending for " + r.id);
    } else {
      const cleared = await clearRoomShots(r.id);
      if (!cleared) console.warn("Room photo draft clear failed after complete for " + r.id);
      if (isLiveServerMode()) {
        try {
          await apiHkWorkflow({ action: "room_photos_clear", room: r.number });
        } catch (err) {
          console.warn("Room photo cloud clear failed after complete for " + r.number + ": " + (err instanceof Error ? err.message : "unknown"));
        }
      } else {
        console.info("Room photo cloud clear skipped: preview mode for room " + r.number);
      }
    }
    onToast(`Room ${r.number} job completed by ${staff.shortLabel} at ${t} · Duration ${fmtDuration(durSec)} — Ready for Inspection`);
    closeFlow();
  };

  // Fixture: fx.qty = how many are actually present (starts at expected)
  const setPresent = (r: RoomItem, fid: string, present: number) => {
    updateRoom(r.id, (cur) => ({
      ...cur,
      fixtures: cur.fixtures.map((x) => {
        if (x.id !== fid) return x;
        const p = Math.max(0, Math.min(x.expected, present));
        return { ...x, qty: p, issue: p >= x.expected ? null : x.issue };
      }),
    }));
  };

  const canApproveFixtureReplace = staff.role === "supervisor" || staff.role === "hod" || staff.role === "hm" || staff.role === "admin";

  const approveFixtureReplacement = (r: RoomItem, fid: string) => {
    if (!canApproveFixtureReplace) {
      onToast("Only HK Manager or HK Supervisor can approve fixture replacement.");
      return;
    }
    const f = r.fixtures.find((x) => x.id === fid);
    if (!f) return;
    const t = nowTime();
    setState((prev) => {
      const curStock = prev.fixtureInventory[f.name] ?? 10;
      const nextStock = Math.max(0, curStock - Math.max(1, f.expected - f.qty));
      return {
        ...prev,
        fixtureInventory: { ...prev.fixtureInventory, [f.name]: nextStock },
        rooms: prev.rooms.map((cur) =>
          cur.id === r.id
            ? {
                ...cur,
                fixtures: cur.fixtures.map((x) =>
                  x.id === fid
                    ? { ...x, replacementStatus: "approved" as const, replacementApprovedBy: staff.shortLabel, replacementApprovedAt: t }
                    : x
                ),
              }
            : cur
        ),
      };
    });
    onToast(`Fixture replacement for ${f.name} in Room ${r.number} approved by ${staff.shortLabel}`);
  };

  const reportFixture = (r: RoomItem, fid: string, issue: "Broken" | "Missing") => {
    const f = r.fixtures.find((x) => x.id === fid);
    if (!f) return;
    const short = Math.max(1, f.expected - f.qty);
    const same = f.issue === issue;
    const maintId = "mt-fx-" + Date.now();
    const t = nowTime();
    const todayStr = new Date().toLocaleDateString("en-MY", { day: "2-digit", month: "short" });
    setState((prev) => {
      const others = prev.fixtureIncidents.filter((x) => !(x.room === r.number && x.item === f.name && x.status === "Open"));
      const existingMaint = prev.maintenance.filter((m) => !(m.room === r.number && m.linkedFixtureId === fid && m.status !== "Completed"));
      const nextMaintTickets = same
        ? existingMaint
        : [
            {
              id: maintId,
              room: r.number,
              category: "Fixtures" as any,
              title: `${issue} fixture: ${short}× ${f.name} (awaiting HK Mgr/Supervisor replacement approval)`,
              issue: `${issue} fixture: ${short}× ${f.name}`,
              priority: "Medium",
              status: "Open",
              reportedBy: staff.shortLabel,
              reportedAt: t,
              reportedDate: todayStr,
              linkedFixtureId: fid,
              approval: "Pending",
            },
            ...existingMaint,
          ];
      return {
        ...prev,
        maintenance: nextMaintTickets,
        rooms: prev.rooms.map((cur) =>
          cur.id === r.id
            ? {
                ...cur,
                fixtures: cur.fixtures.map((x) =>
                  x.id === fid
                    ? {
                        ...x,
                        issue: same ? null : issue,
                        replacementStatus: same ? undefined : ("pending_hk_approval" as const),
                        maintTicketId: same ? undefined : maintId,
                      }
                    : x
                ),
              }
            : cur
        ),
        fixtureIncidents: same
          ? others
          : [
              {
                id: "fi-" + Date.now(),
                room: r.number,
                item: f.name,
                qty: short,
                issue,
                reportedBy: staff.shortLabel,
                reportedAt: t,
                note: `${short}× ${f.name} ${issue.toLowerCase()} (${f.qty} of ${f.expected} present) during room check. Maintenance ticket ${maintId} created; HK Manager/Supervisor approval required to replace.`,
                photo: f.photo,
                status: "Open",
                foDecision: "Pending",
                supApproved: false,
                assignedAttendant: r.assignedTo,
                damagedPhoto: false,
                replacementPhoto: false,
                attendantReplaced: false,
                damagedReturned: false,
                endShiftDisposition: "Pending",
              },
              ...others,
            ],
      };
    });
    onToast(same ? `${f.name} report cleared for Room ${r.number}` : `${short}× ${f.name} (${issue}) in Room ${r.number}: Maintenance ticket created · HK Mgr/Supervisor approval required to replace · FO alerted`);
  };

  const approveRoom = (r: RoomItem) => {
    if (r.status === "Blocked") {
      onToast("Room " + r.number + " is Blocked — unblock before releasing.");
      return;
    }
    const openMaint = state.maintenance.find((m) => m.room === r.number && m.status !== "Done");
    if (openMaint) {
      onToast("Room " + r.number + " has an open Maintenance hold (" + openMaint.category + ") — resolve before releasing.");
      return;
    }
    const t = nowTime();
    updateRoom(r.id, (cur) => ({
      ...cur,
      status: "Released",
      inspectedAt: t,
      inspectedBy: staff.shortLabel,
      waitingMin: undefined,
    }));
    void persistRoomTask(setState, r.number, { action: "inspect" }, onToast);
    onToast(`Room ${r.number} Released by ${staff.shortLabel} — live on Front Office Next Ready Room`);
  };

  const confirmReopen = (r: RoomItem) => {
    if (!reopenNote.trim()) return;
    updateRoom(r.id, (cur) => ({
      ...cur,
      status: "Dirty",
      reopenReason: `${reopenNote.trim()} — reopened by ${staff.shortLabel}`,
      waitingMin: undefined,
    }));
    void persistRoomStatus(setState, r.number, { cleanlinessStatus: "dirty", inspectionStatus: "redo" }, onToast);
    const zerosL: QtyMap = {};
    LINEN_ORDER.forEach((n) => (zerosL[n] = 0));
    const zerosA: QtyMap = {};
    AMEN_ORDER.forEach((n) => (zerosA[n] = 0));
    setDirtyCol((p) => ({ ...p, [r.id]: { ...zerosL } }));
    setAmenExtra((p) => ({ ...p, [r.id]: { ...zerosA } }));
    setExtraLinen((p) => ({ ...p, [r.id]: { Pillow: 0, "Pillow case": 0 } }));
    onToast("Room " + r.number + " reopened and returned to " + shownStaffName(r.assignedTo, r.assignedToUid) + " · Step 2 reset to 0");
    setReopenId(null);
    setReopenNote("");
  };

  const changeStained = (r: RoomItem, k: LinenKey, delta: number) => {
    const cur = r.stained[k] || 0;
    const next = Math.max(0, cur + delta);
    updateRoom(r.id, (c) => ({ ...c, stained: { ...c.stained, [k]: next } }));
    if (delta > 0 && next > 0) {
      const saved = stainedPhotos[r.id]?.[k] || 0;
      const savedUrls = stainedPhotoUrls[r.id]?.[k] || [];
      setCameraFor({ roomId: r.id, key: k, shots: [], saved, savedUrls });
    }
  };

  const saveCamera = () => {
    if (!cameraFor) {
      console.info("Stain photo save skipped: camera is not open");
      return;
    }
    if (cameraFor.shots.length === 0) {
      console.info("Stain photo save skipped: no captured stain photo");
      onToast(tx("Capture a photo to continue"));
      return;
    }
    const total = cameraFor.saved + cameraFor.shots.length;
    const urls = [...cameraFor.savedUrls, ...cameraFor.shots.map((s) => s.dataUrl)];
    setStainedPhotos((p) => ({ ...p, [cameraFor.roomId]: { ...(p[cameraFor.roomId] || {}), [cameraFor.key]: total } }));
    setStainedPhotoUrls((p) => ({ ...p, [cameraFor.roomId]: { ...(p[cameraFor.roomId] || {}), [cameraFor.key]: urls } }));
    const roomNo = state.rooms.find((x) => x.id === cameraFor.roomId)?.number;
    onToast(`${cameraFor.shots.length} stain photo(s) saved for ${cameraFor.key} · Room ${roomNo} by ${staff.shortLabel}`);
    setCameraFor(null);
  };

  // ---------- 5-step room cleaning flow (live v1.10 + Fixtures) ----------
  const renderFlow = (r: RoomItem) => {
    const cur = stepIndexOf(step);
    const max = maxStep[r.id] || 0;
    const side: "before" | "after" = step === "after" ? "after" : "before";
    const shots = (side === "before" ? beforeShots : afterShots)[r.id] || {};
    const nTaken = SHOTS.filter((s) => shotTaken(shots[s.id])).length;
    const beforeTaken = SHOTS.filter((s) => shotTaken((beforeShots[r.id] || {})[s.id])).length;
    const beforeDone = SHOTS.every((s) => shotTaken((beforeShots[r.id] || {})[s.id]));
    const afterDone = SHOTS.every((s) => shotTaken((afterShots[r.id] || {})[s.id]));
    const defs = roomDefaults(r);
    const roomLinen = linenNeedForRoom({ ...r, extraBed: extraBed[r.id] ?? !!r.extraBed }, state.settings);
    const linenNames = LINEN_KEYS.filter((n) => roomLinen[n] > 0);
    const amenNames = AMEN_ORDER.filter((n) => defs.amen[n]);
    const stainedTotal = LINEN_KEYS.reduce((s, k) => s + (r.stained[k] || 0), 0);

    const applyShot = (id: string, photo: CapturedPhoto) => {
      const rec = { at: nowTime(), dataUrl: photo.dataUrl, attachmentKey: photo.attachmentKey, pendingUpload: isLiveServerMode() };
      if (side === "before") {
        const nextBefore = { ...(beforeShotsRef.current[r.id] || {}), [id]: rec };
        beforeShotsRef.current = { ...beforeShotsRef.current, [r.id]: nextBefore };
        setBeforeShots((p) => ({ ...p, [r.id]: nextBefore }));
        persistRoomDraft(r.id, nextBefore, afterShotsRef.current[r.id] || {}, r.number);
      } else {
        const nextAfter = { ...(afterShotsRef.current[r.id] || {}), [id]: rec };
        afterShotsRef.current = { ...afterShotsRef.current, [r.id]: nextAfter };
        setAfterShots((p) => ({ ...p, [r.id]: nextAfter }));
        persistRoomDraft(r.id, beforeShotsRef.current[r.id] || {}, nextAfter, r.number);
      }
      setRetakeId("");
      shotLock.current = "";
      setShotCam(null);
      setShotBusy("");
    };
    const openShotCamera = (id: string, retake: boolean) => {
      const slot = r.id + ":" + side + ":" + id;
      if (shotLock.current) {
        console.info("Room shot skipped: another capture is in progress for " + shotLock.current);
        return;
      }
      if (shotCam) {
        console.info("Room camera skipped: camera modal is already open for " + shotCam.id);
        return;
      }
      shotLock.current = slot;
      setShotInfo("");
      setRetakeId("");
      setShotBusy(slot);
      setShotCam({ id, retake });
    };
    const closeShotCamera = () => {
      const slot = shotCam ? r.id + ":" + side + ":" + shotCam.id : r.id + ":" + side;
      console.info("Room shot skipped: camera picker cancelled for " + slot);
      shotLock.current = "";
      setShotCam(null);
      setShotBusy("");
    };
    const takeAll = () => {
      if (isLiveServerMode()) {
        console.info("Take all 8 skipped: live production mode requires captured photos");
        return;
      }
      const all: ShotMap = { ...(shots || {}) };
      const t = nowTime();
      SHOTS.forEach((s) => { if (!shotTaken(all[s.id])) all[s.id] = { at: t, dataUrl: GUIDE_IMG[s.id] }; });
      if (side === "before") {
        beforeShotsRef.current = { ...beforeShotsRef.current, [r.id]: all };
        setBeforeShots((p) => ({ ...p, [r.id]: all }));
        persistRoomDraft(r.id, all, afterShotsRef.current[r.id] || {}, r.number);
      } else {
        afterShotsRef.current = { ...afterShotsRef.current, [r.id]: all };
        setAfterShots((p) => ({ ...p, [r.id]: all }));
        persistRoomDraft(r.id, beforeShotsRef.current[r.id] || {}, all, r.number);
      }
      setRetakeId("");
    };

    const qtyCell = (map: Record<string, QtyMap>, setMap: React.Dispatch<React.SetStateAction<Record<string, QtyMap>>>, name: string, label?: string) => {
      const v = map[r.id]?.[name];
      const val = v == null ? null : v;
      const chg = (d: number) =>
        setMap((p) => {
          const curMap = { ...(p[r.id] || {}) };
          const base = curMap[name] == null ? 0 : (curMap[name] as number);
          const nv = base + d;
          curMap[name] = nv <= 0 && d < 0 ? null : Math.max(0, nv);
          if (curMap[name] === 0 && d > 0) curMap[name] = 0;
          return { ...p, [r.id]: curMap };
        });
      return (
        <div key={name} className="stockcell">
          <div className="ln">{label || name}</div>
          <span className="qty">
            <button className="qbtn" disabled={val == null} aria-label={tx("less") + " " + (label || name)} onClick={ () => chg(-1)}>−</button>
            <b>{val == null ? "—" : val}</b>
            <button className="qbtn" aria-label={tx("more") + " " + (label || name)} onClick={ () => chg(1)}>+</button>
          </span>
        </div>
);
    };
    const entered =
      LINEN_ORDER.reduce((a, n) => a + (dirtyCol[r.id]?.[n] || 0), 0) +
      Object.values(extraLinen[r.id] || {}).reduce((a, v) => a + (v || 0), 0) +
      amenNames.reduce((a, n) => a + (amenExtra[r.id]?.[n] || 0), 0);

    const extraBedOn = extraBed[r.id] ?? !!r.extraBed;

    const limitSec = (r.kind === "Checkout" ? 30 : 30) * 60 + (extraMin[r.id] || 0) * 60;
    const elapsedSec = startMs[r.id] ? (nowMs - startMs[r.id]) / 1000 : 0;
    const remSec = limitSec - elapsedSec;

    const photoGrid = (
      <>
        <div className="tipsfold">
          <button type="button" onClick={ () => setTipsOpen((v) => !v)} aria-expanded={tipsOpen}>
            {tx("Photo tips")} <span>{tipsOpen ? tx("Hide") : tx("Show")}</span>
          </button>
          {tipsOpen && (
            <div className="tipsbody">
              <div className="tips">
                {PHOTO_TIPS.map((t, i) => (
                  <div key={t} className="tip"><span className="num">{i + 1}</span><p>{t}</p></div>
))}
              </div>
              <p className="small" style={{ margin: "8px 0 0" }}>{tx("Camera only. Each photo is stamped with room, date, time and your name.")}</p>
            </div>
)}
        </div>
        <div className="photogrid">
          {SHOTS.map((sh, i) => {
            const shot = shots[sh.id];
            const taken = shotTaken(shot);
            const infoOn = shotInfo === sh.id;
            const asking = taken && retakeId === sh.id;
            const shotLabel = tx("Take") + " " + tx(side) + " " + tx("photo:") + " " + sh.label;
            return (
              <div
                key={sh.id}
                className={`phototile${taken ? " taken" : ""}${asking ? " asking" : ""}`}
                data-shot={sh.id}
                role={taken ? "button" : undefined}
                aria-label={taken ? tx("Show retake for") + " " + sh.label : undefined}
                onClick={ () => { if (taken) { setShotInfo(""); setRetakeId(sh.id); } else { openShotCamera(sh.id, false); } }}
              >
                <img src={(taken ? shot.dataUrl : GUIDE_IMG[sh.id]) || GUIDE_IMG[sh.id]} alt={(taken ? (side === "before" ? "" + tx("Before") + " " : "" + tx("After") + " ") : "" + tx("Guide:") + " ") + sh.label} />
                {!taken && (
                  <button
                    type="button"
                    className="tilecam"
                    aria-label={shotLabel}
                    onClick={(e) => { e.stopPropagation(); setShotInfo(""); openShotCamera(sh.id, false); }}
                  />
)}
                {taken && <div className="stamp">{r.number} · {isLiveServerMode() ? klDateLabel() : tx("19 Dec 2026")} {shot.at} · {displayName(staff)}</div>}
                {taken ? (
                  <span className="tick" aria-hidden="true">✓</span>
) : (
                  <button
                    type="button"
                    className="cam"
                    aria-label={shotLabel}
                    onClick={(e) => { e.stopPropagation(); setShotInfo(""); openShotCamera(sh.id, false); }}
                  >
                    <Icon name="camera" size={20} />
                  </button>
)}
                <div className="tile-cap">
                  <span>{i + 1}. {sh.short}</span>
                  <button
                    type="button"
                    className="info"
                    aria-label={tx("Stand and show for") + " " + sh.label}
                    onClick={(e) => { e.stopPropagation(); setShotInfo(infoOn ? "" : sh.id); }}
                  >
                    ⓘ
                  </button>
                </div>
                {infoOn && (
                  <div
                    className="standshow"
                    role="button"
                    aria-label={tx("Close")}
                    onClick={(e) => { e.stopPropagation(); setShotInfo(""); }}
                  >
                    <b>{tx("STAND")}</b> {sh.stand}<br /><b>{tx("SHOW")}</b> {sh.show}
                  </div>
)}
              </div>
);
          })}
        </div>
        {nTaken < 8 && !isLiveServerMode() && (
          <button type="button" className="quickdemo" onClick={takeAll}>{tx("Take all 8 (Quick Demo)")}</button>
)}
        {retakeId && (() => {
          const sh = SHOTS.find((s) => s.id === retakeId);
          const shot = shots[retakeId];
          if (!sh || !shotTaken(shot)) {
            console.info("Retake popup skipped: no taken photo for " + retakeId);
            return null;
          }
          return (
            <div className="cam-bg" role="dialog" aria-modal="true" aria-label={tx("Retake") + " " + sh.label}>
              <div className="cam">
                <div className="row">
                  <strong style={{ fontSize: 17 }}>{sh.label}</strong>
                </div>
                <img src={shotSrc(shot, GUIDE_IMG[sh.id])} alt={tx("Captured photo")} style={{ maxWidth: "100%", maxHeight: 180, borderRadius: 8, display: "block", margin: "12px 0" }} />
                <button type="button" className="btn blue full" aria-label={tx("Retake") + " " + sh.label} onClick={() => { openShotCamera(sh.id, true); }}>{tx("Retake")}</button>
                <button type="button" className="btn grey full" onClick={() => { setRetakeId(""); }}>{tx("Cancel")}</button>
              </div>
            </div>
          );
        })()}
        {shotCam && (() => {
          const sh = SHOTS.find((s) => s.id === shotCam.id);
          const shotIndex = SHOTS.findIndex((s) => s.id === shotCam.id);
          if (!sh || shotIndex < 0) {
            console.info("Room camera skipped: unknown shot " + shotCam.id);
            return null;
          }
          const title = (shotCam.retake ? tx("Retake") + " " : "") + (shotIndex + 1) + ". " + sh.short;
          const hint = tx("STAND") + " " + sh.stand + " · " + tx("SHOW") + " " + sh.show;
          return (
            <CameraCaptureModal
              title={title}
              hint={hint}
              slot={r.id + ":" + side + ":" + sh.id + (shotCam.retake ? ":retake" : "")}
              kind={"ROOM_" + side.toUpperCase()}
              filename={r.number + "-" + side + "-" + sh.id + ".jpg"}
              onCaptured={(photo) => {
                if (!photo || !photo.dataUrl) {
                  console.info("Room shot not marked taken: capture returned empty for " + r.id + ":" + side + ":" + sh.id);
                  shotLock.current = "";
                  setShotCam(null);
                  setShotBusy("");
                  return;
                }
                applyShot(sh.id, photo);
              }}
              onClose={closeShotCamera}
              onError={(message) => {
                console.info("Room shot not marked taken: capture failed for " + r.id + ":" + side + ":" + sh.id + " · " + message);
                onToast(message);
                setShotInfo("");
              }}
            />
          );
        })()}
      </>
);

    return (
      <div className="roomflow">
        <div className="roomchrome">
          <div className="roomhead">
            <div className="rtitle">
              {tx("Room")} {r.number} · {defs.code}{" "}
              <span className="pill p-blue">{occupancyLabel(r)}</span>{" "}
              {r.priority !== "Normal" && <span className="pill p-red">{r.priority}</span>}
            </div>
            <div className="assigned">{tx("Assigned to:")} {shownStaffName(r.assignedTo, r.assignedToUid)}</div>
            {!hideGuestInfo && r.guestName && (
              <div className="small" style={{ marginTop: 3, color: "#1e3a8a", fontWeight: 600 }}>
                {tx("Guest:")} {r.guestName}{r.folioNo || r.reservationNo ? " (" + (r.folioNo || r.reservationNo) + ")" : ""}{r.checkIn || r.checkOut ? " · " + (r.checkIn || "") + " → " + (r.checkOut || "") : ""}{typeof r.adults === "number" ? " · " + r.adults + "A" + (r.children ? " " + r.children + "C" : "") : ""}
                {r.guestRemarks ? " · " + r.guestRemarks : ""}
              </div>
            )}
            {step === "clean" && startMs[r.id] && (
              <div className={`timerchip ${remSec < 0 ? "over" : "ok"}`}>
                {remSec < 0 ? tx("Over time") : tx("Clean timer")} · {Math.abs(Math.round(remSec / 60))} {tx("min")} {remSec < 0 ? "over" : "left"} · {Math.round(limitSec / 60)} {tx("min normal")}
              </div>
)}
          </div>
          <div className="stepnav">
            <div className="backrow">
              {cur === 0 ? (
                <button className="backlink" onClick={closeFlow}><Icon name="back" size={16} /> {tx("My rooms")}</button>
) : (
                <>
                  <button className="backlink" onClick={ () => goStep(r, cur - 1)}><Icon name="back" size={16} /> {tx("Back")}</button>
                  <button className="linkb" onClick={closeFlow}>{tx("My rooms")}</button>
                </>
)}
            </div>
            <div className="stepper5" role="navigation" aria-label={tx("Job steps")}>
              {FLOW_STEPS.map((lbl, i) => {
                const on = i === cur;
                const seen = i <= max;
                const cls = on ? "on" : i < cur || (seen && !on) ? "done" : "";
                return (
                  <button key={lbl} type="button" className={cls} disabled={!seen && !on} aria-current={on ? "step" : "false"} onClick={ () => goStep(r, i)}>
                    <span className="n">{i === 0 ? (beforeDone && i < cur ? "✓" : i + 1) : i < cur ? "✓" : i + 1}</span>{lbl}
                  </button>
);
              })}
            </div>
          </div>
        </div>

        {r.reopenReason && (
          <div className="box red" style={{ marginTop: 10 }}>
            <strong>{tx("Sent back by supervisor:")}</strong> {r.reopenReason}
          </div>
)}

        {step === "before" && (
          <>
            {r.status !== "Cleaning" && (
              <div className="dnd-bar" style={{ marginTop: 10 }}>
                <span className="small">{tx("DND: revisit later (excluded from shortfall). Refused Service: closed for today with guest-refused log.")}</span>
                <span className="row-start">
                  <button className="btn grey sm" onClick={ () => markDnd(r)}>{tx("Mark DND")}</button>
                  <button className="btn outline sm" onClick={ () => markRefused(r)}>{tx("Refused Service")}</button>
                </span>
              </div>
)}
            {photoGrid}
            <div className="photofoot">
              <div className="cnt">{nTaken} {tx("of 8 taken")}</div>
              <button
                className="btn green full"
                disabled={!beforeDone}
                onClick={ () => {
                  updateRoom(r.id, (c) => ({ ...c, beforePhoto: true }));
                  bump(r.id, 1);
                  setShotInfo("");
                  setStep("stock");
                }}
              >
                {tx("Continue")}
              </button>
            </div>
          </>
)}

        {step === "stock" && (
          <>
            <div className="box" style={{ marginTop: 10 }}>
              <div className="flabel">{tx("Dirty linen collected")}</div>
              <div className="stockgrid">{LINEN_ORDER.map((n) => qtyCell(dirtyCol, setDirtyCol, n))}</div>

              {/* 2. Stained linen */}
              <div className="divider" />
              <div className="row">
                <div>
                  <div className="flabel" style={{ margin: 0 }}>{tx("Stained linen")}</div>
                  <div className="small">{stainedTotal > 0 ? stainedTotal + " " + tx("stained item(s) logged") : tx("Any stained linen from this room?")}</div>
                </div>
                <button className={`btn sm ${showStained ? "blue" : "grey"}`} onClick={ () => setShowStained((v) => !v)}>
                  {showStained ? tx("Hide Stained") : tx("Stained")}
                </button>
              </div>
              {showStained && (
                <div className="stained-list">
                  <div className="stained-head">{tx("Stained")}</div>
                  <div className="small" style={{ marginBottom: 6 }}>{tx("Place stained pieces in a separate stained linen bag. Adding any item opens the camera for stain photo(s).")}</div>
                  {LINEN_KEYS.map((lk: LinenKey) => {
                    const pics = stainedPhotos[r.id]?.[lk] || 0;
                    return (
                      <div key={lk} className="stained-row">
                        <div>
                          <strong>{lk}</strong>
                          {pics > 0 && <div className="small" style={{ color: "#15803d", fontWeight: 700 }}>📷 {pics} {tx("stain photo(s)")}</div>}
                        </div>
                        <div className="stepper">
                          <button className="step-btn" aria-label={tx("Decrease stained") + " " + lk} onClick={ () => changeStained(r, lk, -1)}>−</button>
                          <span className="step-val">{r.stained[lk] || 0}</span>
                          <button className="step-btn" aria-label={tx("Add stained") + " " + lk} onClick={ () => changeStained(r, lk, 1)}>+</button>
                        </div>
                      </div>
);
                  })}
                </div>
)}

              {/* 3. Extra bed & Additional item */}
              {r.extraBed && (
                <div className="fo-xbed" style={{ marginTop: 12 }}>
                  <b>{extraBedNotice(r)}</b>
                  <div className="small" style={{ marginTop: 2 }}>
                    {tx("Extra bed linen")} {EXTRA_BED_LINEN_TEXT} {tx("is included in")} {floorStoreName(r.floor)} {tx("· set by")} {r.extraBedBy} {tx("at")} {r.extraBedAt}.
                  </div>
                </div>
)}
              <div className="twoact" style={{ marginTop: 10 }}>
                <button
                  type="button"
                  className={`minibtn ${extraBedOn ? "on" : ""} ${r.extraBed ? "fo" : ""}`}
                  onClick={ () => {
                    setExtraBed((p) => ({ ...p, [r.id]: !extraBedOn }));
                    if (!extraBedOn) onToast(`Extra bed logged for Room ${r.number} by ${staff.shortLabel}`);
                  }}
                >
                  {extraBedOn ? (r.extraBed ? tx("✓ Extra bed (set by FO)") : tx("✓ Extra bed logged")) : tx("Extra bed")}
                </button>
                <button type="button" className={`minibtn ${extraLinenOpen ? "on" : ""}`} onClick={ () => setExtraLinenOpen((v) => !v)}>{tx("Additional item")}</button>
              </div>
              {extraLinenOpen && (
                <div className="box soft" style={{ marginTop: 10, marginBottom: 0 }}>
                  <b>{tx("Additional item")}</b>
                  <div className="stockgrid">
                    {["Pillow", "Pillow case"].map((n) => {
                      const q = extraLinen[r.id]?.[n] || 0;
                      const chg = (d: number) => setExtraLinen((p) => ({ ...p, [r.id]: { ...(p[r.id] || {}), [n]: Math.max(0, q + d) } }));
                      return (
                        <div key={n} className="stockcell">
                          <div className="ln">{tx(n)}</div>
                          <span className="qty">
                            <button className="qbtn" aria-label={tx("less") + " " + tx(n)} onClick={ () => chg(-1)}>−</button>
                            <b>{q || "—"}</b>
                            <button className="qbtn" aria-label={tx("more") + " " + tx(n)} onClick={ () => chg(1)}>+</button>
                          </span>
                        </div>
);
                    })}
                  </div>
                  <button
                    type="button"
                    className="btn green"
                    onClick={ () => {
                      setExtraLinenOpen(false);
                      onToast(`Additional item saved for Room ${r.number} by ${staff.shortLabel}`);
                    }}
                  >
                    {tx("Save")}
                  </button>
                </div>
)}

              <div className="flabel">{tx("Unused amenities")}</div>
              <p className="small" style={{ margin: "0 0 6px" }}>{tx("Tap only amenities the guest did not use (returned unused to")} {floorStoreName(r.floor)}).</p>
              <div className="stockgrid">{amenNames.map((n) => qtyCell(amenExtra, setAmenExtra, n))}</div>
              {linenNames.length > 0 && (
                <details style={{ marginTop: 10 }}>
                  <summary className="small" style={{ fontWeight: 700 }}>{tx("Unused clean linen returned")}</summary>
                  <div className="stockgrid" style={{ marginTop: 6 }}>{linenNames.map((n) => qtyCell(linenBack, setLinenBack, n, "" + tx("Back") + " " + n))}</div>
                </details>
              )}
            </div>
            <div className="stockfoot">
              <button className="btn green full" onClick={ () => { bump(r.id, 2); setStep("fixtures"); }}>{tx("Continue")}</button>
              <p className="small" style={{ margin: "6px 2px 0" }}>{tx("Stock used is counted from these entries")}{entered ? " · " + entered + " " + tx("entered") : ""}.</p>
            </div>
          </>
)}


        {step === "fixtures" && (
          <>
            <div className="box" style={{ marginTop: 10 }}>
              <p style={{ margin: 0, fontWeight: 800 }}>{tx("Room fixtures")}</p>
              <p className="small" style={{ margin: "4px 0 8px" }}>{tx("Each item shows how many should be in the room. Tap − to reduce to what is actually there.")}</p>
              <div className="fx-list">
                {r.fixtures.map((fx) => {
                  const reduced = fx.qty < fx.expected;
                  const short = fx.expected - fx.qty;
                  return (
                    <div key={fx.id} className={`fx-item ${reduced ? "reduced" : ""}`}>
                      <div className="fx-line">
                        <div className="fx-name">
                          {fx.name}
                          {reduced && <span className="fx-short"> · {short} {fx.issue ? fx.issue.toLowerCase() : "short"}</span>}
                        </div>
                        <div className="fx-ctl">
                          {reduced ? (
                            <button className="fx-mini" aria-label={tx("Reset") + " " + fx.name} title={tx("Undo")} onClick={ () => setPresent(r, fx.id, fx.expected)}>↺</button>
) : (
                            <span className="fx-ok">{tx("✓ OK")}</span>
)}
                          <span className={`fx-count ${reduced ? "short" : ""}`}>{fx.qty}</span>
                          <button className="fx-minus" aria-label={tx("Reduce") + " " + fx.name} disabled={fx.qty <= 0} onClick={ () => setPresent(r, fx.id, fx.qty - 1)}>−</button>
                        </div>
                      </div>
                      {reduced && (
                        <div className="fx-actions">
                          <button className={`btn sm ${fx.issue === "Broken" ? "red" : "grey"}`} onClick={ () => reportFixture(r, fx.id, "Broken")}>{tx("Broken")}</button>
                          <button className={`btn sm ${fx.issue === "Missing" ? "amber" : "grey"}`} onClick={ () => reportFixture(r, fx.id, "Missing")}>{tx("Missing")}</button>
                          {fx.issue && fx.replacementStatus === "pending_hk_approval" && (
                            canApproveFixtureReplace ? (
                              <button className="btn green sm" onClick={ () => approveFixtureReplacement(r, fx.id)}>{tx("Approve Replacement")}</button>
                            ) : (
                              <span className="pill p-amber">{tx("HK Mgr/Sup approval required")}</span>
                            )
                          )}
                          {fx.replacementStatus === "approved" && (
                            <span className="pill p-green">{tx("Replacement Approved (")}{fx.replacementApprovedBy})</span>
                          )}
                          <PhotoCaptureButton
                            slot={r.id + ":fixture:" + fx.id}
                            kind="FIXTURE"
                            label={tx("Photo") + " " + fx.name}
                            capturedUrl={fx.photoUrl}
                            className={`btn sm ${fx.photo ? "green" : "outline"}`}
                            onCaptured={(photo) => {
                              updateRoom(r.id, (c) => ({ ...c, fixtures: c.fixtures.map((x) => (x.id === fx.id ? { ...x, photo: true, photoUrl: photo.dataUrl, photoKey: photo.attachmentKey } : x)) }));
                              onToast(`Photo attached for ${fx.name} · Room ${r.number}`);
                            }}
                            onError={(message) => onToast(message)}
                          >
                            <Icon name="camera" size={14} /> {fx.photo ? tx("Photo ✓") : tx("Photo")}
                          </PhotoCaptureButton>
                        </div>
)}
                    </div>
);
                })}
              </div>
            </div>
            <div className="stockfoot">
              <button className="btn green full" onClick={ () => {
                const missing = r.fixtures.filter((fx) => fx.qty < fx.expected && !fx.photo);
                if (missing.length) {
                  console.info("Fixture continue blocked: missing photos for " + missing.map((fx) => fx.name).join(", "));
                  onToast(tx("Fixture photo is required for reported items."));
                  return;
                }
                bump(r.id, 3);
                setStep(startMs[r.id] || r.status === "Cleaning" ? "clean" : "proceed");
              }}>{tx("Continue")}</button>
            </div>
          </>
)}

        {step === "proceed" && (
          <>
            <div className="box" style={{ marginTop: 10 }}><p style={{ margin: 0, fontWeight: 800 }}>{tx("Start cleaning when you are ready.")}</p></div>
            <div className="stockfoot"><button className="btn green full" onClick={ () => startCleaning(r)}>{tx("Proceed cleaning")}</button></div>
          </>
)}

        {step === "clean" && (
          <>
            <div className="box timerbox" style={{ marginTop: 10 }}>
              <p style={{ margin: 0, fontWeight: 800 }}>{tx("Clean the room, then tap when you have finished.")}</p>
              {r.startedAt && <p className="small" style={{ margin: "8px 0 0" }}>{tx("Started")} {r.startedAt} {tx("by")} {staff.shortLabel}.</p>}
              <TimerRing remSec={remSec} limitSec={limitSec} />
            </div>
            {(() => {
              const activeCl = resolveChecklistForRoom(r, state.settings);
              return (
                <div className="box soft" style={{ marginTop: 10 }}>
                  <div className="row" style={{ marginBottom: 6 }}>
                    <strong style={{ fontSize: 13 }}>{tx("MyCiti Cleaning Checklist ·")} {activeCl.label}</strong>
                  </div>
                  <div className="small" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "3px 10px", marginTop: 4, lineHeight: 1.35 }}>
                    {activeCl.items.map((item, idx) => <div key={idx}>• {item}</div>)}
                  </div>
                </div>
              );
            })()}
            <button className="btn grey full" style={{ marginTop: 10 }} onClick={ () => setTimeReqOpen((v) => !v)}>{tx("Request extra time")}</button>
            {timeReqOpen && (
              <div className="box soft" style={{ marginTop: 8 }}>
                <div className="row">
                  <strong>{tx("Extra time (minutes)")}</strong>
                  <div className="stepper">
                    <button className="step-btn" onClick={ () => setTimeReqMin(Math.max(5, timeReqMin - 5))}>−</button>
                    <span className="step-val">{timeReqMin}</span>
                    <button className="step-btn" onClick={ () => setTimeReqMin(timeReqMin + 5)}>+</button>
                  </div>
                </div>
                <input className="inp" style={{ marginTop: 8 }} placeholder={tx("Reason (required)")} value={timeReqReason} onChange={(e) => setTimeReqReason(e.target.value)} />
                <button
                  className="btn blue sm"
                  style={{ marginTop: 8 }}
                  disabled={!timeReqReason.trim()}
                  onClick={ () => {
                    setExtraMin((p) => ({ ...p, [r.id]: (p[r.id] || 0) + timeReqMin }));
                    setTimeReqOpen(false);
                    onToast(`Extra time (+${timeReqMin} min) requested for Room ${r.number} by ${staff.shortLabel} — sent to ${state.settings.inspectionSupervisor || "HK Supervisor"}`);
                    setTimeReqReason("");
                  }}
                >
                  {tx("Send request")}
                </button>
              </div>
)}
            <div className="stockfoot">
              <button className="btn green full" onClick={ () => { bump(r.id, 4); setShotInfo(""); setRetakeId(""); setStep("after"); }}>{tx("Cleaning finished")}</button>
            </div>
          </>
)}

        {step === "after" && (
          <>
            {photoGrid}
            <div className="photofoot">
              <div className="cnt">{nTaken} {tx("of 8 taken")}</div>
              {!afterDone && <p className="small" style={{ textAlign: "center", margin: "0 0 6px" }}>{tx("All after photos are required before this is enabled.")}</p>}
              {!beforeDone && (
                <>
                  <p className="small" style={{ textAlign: "center", margin: "0 0 6px" }}>{tx("Before photos are incomplete")} ({beforeTaken} {tx("of 8")}). {tx("Tap Step 1 Before to finish them.")}</p>
                  <button type="button" className="btn grey full" style={{ marginBottom: 8 }} onClick={() => { setShotInfo(""); setRetakeId(""); setStep("before"); }}>{tx("Go to Step 1 Before")}</button>
                </>
              )}
              <button className="btn green full" disabled={!(beforeDone && afterDone)} onClick={ () => completeRoom(r)}>{tx("Job completed")}</button>
            </div>
          </>
)}

        {/* Stain camera modal */}
        {cameraFor && cameraFor.roomId === r.id && (
          <div className="cam-bg" role="dialog" aria-modal="true" aria-label={tx("Stain camera")}>
            <div className="cam">
              <div className="row">
                <div>
                  <strong style={{ fontSize: 17 }}>{tx("Stain Photo ·")} {cameraFor.key}</strong>
                  <div className="small">{tx("Room")} {r.number} · {r.stained[cameraFor.key] || 0} {tx("stained")}</div>
                </div>
                <button className="wiz-x" aria-label={tx("Close camera")} onClick={ () => setCameraFor(null)}>✕</button>
              </div>
              <div className="cam-view">
                {cameraFor.shots.length ? (
                  <img src={cameraFor.shots[cameraFor.shots.length - 1].dataUrl} alt={tx("Captured photo")} style={{ maxWidth: "100%", maxHeight: 180, borderRadius: 8, display: "block" }} />
                ) : (
                  <>
                    <Icon name="camera" size={40} />
                    <span>{tx("Camera")}</span>
                  </>
                )}
              </div>
              {cameraFor.shots.length + cameraFor.saved > 0 && (
                <div className="thumb-row">
                  {[...cameraFor.savedUrls, ...cameraFor.shots.map((s) => s.dataUrl)].map((url, i) => (
                    <div key={i} className="thumb">
                      {url ? <img src={url} alt={tx("Stain") + " " + (i + 1)} style={{ width: "100%", height: "100%", objectFit: "cover", borderRadius: 8 }} /> : <><Icon name="camera" size={16} /><span>{tx("Stain")} {i + 1}</span></>}
                    </div>
                  ))}
                </div>
              )}
              <PhotoCaptureButton
                slot={cameraFor.roomId + ":stain:" + cameraFor.key + ":" + cameraFor.shots.length}
                kind="STAIN"
                label={tx("Capture Stain Photo")}
                className="btn blue full"
                showPreview={false}
                onCaptured={(photo) => setCameraFor((c) => (c ? { ...c, shots: [...c.shots, photo] } : c))}
                onError={(message) => onToast(message)}
              >
                <Icon name="camera" size={16} /> {tx("Capture Stain Photo")}
              </PhotoCaptureButton>
              <button className="btn green full" disabled={cameraFor.shots.length === 0} onClick={saveCamera}>
                {cameraFor.shots.length === 0 ? tx("Capture a photo to continue") : tx("Done") + " (" + cameraFor.shots.length + " " + (cameraFor.shots.length > 1 ? tx("photos") : tx("photo")) + ")"}
              </button>
            </div>
          </div>
)}
      </div>
);
  };

  if (activeRoom && !isSupervisorView) {
    return renderFlow(activeRoom);
  }

  return (
    <div>
      <RoomQueuePanel state={state} setState={setState} staff={staff} onToast={onToast} />
      {isSupervisorView && (
        <div className="seg">
          <button className={tab === "inspection" ? "active" : ""} onClick={ () => setTab("inspection")}>
            {tx("Ready for Inspection (")}{readyRooms.length})
          </button>
          <button className={tab === "rooms" ? "active" : ""} onClick={ () => setTab("rooms")}>
            {tx("All Today's Rooms (")}{myRooms.length})
          </button>
        </div>
)}

      {tab === "inspection" && isSupervisorView ? (
        <div>
          <div className="box soft">
            <div className="row">
              <div>
                <strong>{tx("Sorted by longest waiting & next arrival")}</strong>
                <div className="small">{tx("Approved rooms immediately appear as Released on Front Office Next Ready Room.")}</div>
              </div>
              <span className="pill p-blue">{readyRooms.length} {tx("waiting")}</span>
            </div>
          </div>

          {readyRooms.length === 0 ? (
            <div className="box">
              <strong>{tx("All caught up!")}</strong> {tx("No rooms currently waiting for inspection.")}
            </div>
) : (
            readyRooms.map((r) => {
              const stainedCount = LINEN_KEYS.reduce((s, k) => s + (r.stained[k] || 0), 0);
              return (
                <div key={r.id} className="box">
                  <div className="row">
                    <div>
                      <div className="row-start">
                        <strong style={{ fontSize: 18 }}>{tx("Room")} {r.number}</strong>
                        <span className="pill p-blue">{tx(r.type)}</span>
                        <span className="pill p-grey">{tx(r.kind)}</span>
                        {r.priority !== "Normal" && <span className="pill p-red">{r.priority}</span>}
                      </div>
                      <div className="small" style={{ marginTop: 4 }}>
                        {tx("Finished by")} <strong>{shownStaffName(r.finishedBy || r.assignedTo)}</strong> {tx("at")} {r.finishedAt} {tx("· Waiting")} <strong>{r.waitingMin} {tx("min")}</strong>
                        {r.nextArrival ? " · " + tx("Next arrival:") + " " + r.nextArrival : ""}
                      </div>
                      {!hideGuestInfo && r.guestName && (
              <div className="small" style={{ marginTop: 3, color: "#1e3a8a", fontWeight: 600 }}>
                {tx("Guest:")} {r.guestName}{r.folioNo || r.reservationNo ? " (" + (r.folioNo || r.reservationNo) + ")" : ""}{r.checkIn || r.checkOut ? " · " + (r.checkIn || "") + " → " + (r.checkOut || "") : ""}{typeof r.adults === "number" ? " · " + r.adults + "A" + (r.children ? " " + r.children + "C" : "") : ""}
                {r.guestRemarks ? " · " + r.guestRemarks : ""}
              </div>
            )}
                      {stainedCount > 0 && (
                        <div className="small" style={{ color: "#b45309", fontWeight: 700, marginTop: 2 }}>
                          {tx("Stained linen logged:")} {stainedCount} {tx("piece(s)")}
                        </div>
)}
                    </div>
                    <div className="row-start">
                      <button className="btn green sm" onClick={ () => approveRoom(r)}>
                        {tx("Approve & Release")}
                      </button>
                      <button className="btn grey sm" onClick={ () => setReopenId(reopenId === r.id ? null : r.id)}>
                        {tx("Reopen")}
                      </button>
                    </div>
                  </div>
                  {reopenId === r.id && (
                    <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid #e2ecf8" }}>
                      <input
                        className="inp"
                        placeholder={tx("Reason for reopening")}
                        value={reopenNote}
                        onChange={(e) => setReopenNote(e.target.value)}
                      />
                      <div className="row-start" style={{ marginTop: 8 }}>
                        <button className="btn red sm" disabled={!reopenNote.trim()} onClick={ () => confirmReopen(r)}>
                          {tx("Confirm Reopen")}
                        </button>
                        <button className="btn grey sm" onClick={ () => { setReopenId(null); setReopenNote(""); }}>
                          {tx("Cancel")}
                        </button>
                      </div>
                    </div>
)}
                </div>
);
            })
)}
        </div>
) : (
        <div>
          <div className="box soft">
            <div className="row">
              <div>
                <strong>{tx("Smart Priority Order")}</strong>
                <div className="small">
                  {tx("Auto-sorted: Early Check-in / VIP / Urgent → Checkouts → Stayovers (")}{state.settings.stayoverSchedule === "daily" ? tx("Stayovers daily") : tx("Stayovers on guest request")} {tx("· VD Room on check-out).")}
                </div>
              </div>
              <span className="pill p-blue">{myRooms.length} {tx("rooms")}</span>
            </div>
          </div>

          <div className="grid-2">
            {myRooms.map((r) => (
              <div key={r.id} data-room={r.number} className={`box ${r.status === "Cleaning" ? "soft" : r.status === "Blocked" ? "red" : ""}`} style={{ marginBottom: 0 }}>
                <div className="row">
                  <div className="row-start">
                    <strong style={{ fontSize: 18 }}>{tx("Room")} {r.number}</strong>
                    <span className="pill p-blue room-svc-badge">{checklistBadge(r, state.settings)}</span>
                    <span className="pill p-grey">{tx(r.type)}</span>
                    <span className="pill p-grey room-occ-badge">{occupancyLabel(r)}</span>
                    {r.priority !== "Normal" && <span className="pill p-red">{r.priority}</span>}
                  </div>
                  <span
                    className={`pill ${
                      r.status === "Released"
                        ? "p-green"
                        : r.status === "Ready for Inspection"
                        ? "p-amber"
                        : r.status === "Cleaning"
                        ? "p-blue"
                        : r.status === "Blocked"
                        ? "p-red"
                        : "p-grey"
                    }`}
                  >
                    {tx(r.status)}
                  </span>
                </div>
                {!hideGuestInfo && r.guestName && (
              <div className="small" style={{ marginTop: 3, color: "#1e3a8a", fontWeight: 600 }}>
                {tx("Guest:")} {r.guestName}{r.folioNo || r.reservationNo ? " (" + (r.folioNo || r.reservationNo) + ")" : ""}{r.checkIn || r.checkOut ? " · " + (r.checkIn || "") + " → " + (r.checkOut || "") : ""}{typeof r.adults === "number" ? " · " + r.adults + "A" + (r.children ? " " + r.children + "C" : "") : ""}
                {r.guestRemarks ? " · " + r.guestRemarks : ""}
              </div>
            )}
                {!r.guestName && r.departedGuestName && (
                  <div className="small" style={{ marginTop: 3, color: "#64748b" }}>
                    {tx("Departed today:")} {r.departedGuestName}
                  </div>
                )}
                <div className="small" style={{ marginTop: 6 }}>
                  {tx("Floor")} {r.floor} {tx("· Assigned to")} <strong>{shownStaffName(r.assignedTo, r.assignedToUid)}</strong>
                  {r.nextArrival ? " · " + tx("Next arrival") + " " + r.nextArrival : ""}
                  {r.startedAt && r.status === "Cleaning" ? " · " + tx("Started") + " " + r.startedAt + " (~" + r.remainingMin + tx("m left") + ")" : ""}
                  {r.inspectedBy ? " · " + tx("Released by") + " " + shownStaffName(r.inspectedBy) : ""}
                </div>
                {r.reopenReason && (
                  <div className="small" style={{ color: "#b91c1c", fontWeight: 700, marginTop: 4 }}>
                    {r.reopenReason}
                  </div>
)}
                {r.extraBed && (
                  <div className="fo-xbed compact" style={{ marginTop: 8 }}>
                    <b>{extraBedNotice(r)}</b>
                    <div className="small">{tx("Extra bed linen")} {EXTRA_BED_LINEN_TEXT} {tx("from")} {floorStoreName(r.floor)}</div>
                </div>
)}
              {(r.extraRoom || (r.adhocItems && r.adhocItems.length > 0) || r.status === "Refused" || r.status === "DND") && (
                <div className="v7-badges" style={{ marginTop: 6 }}>
                {r.extraRoom && <div><span className="pill p-amber">{tx("Extra · impromptu room accepted")}</span></div>}
                {r.adhocItems && r.adhocItems.length > 0 && (
                  <div className="adhoc-badge" style={{ marginTop: 6 }}>
                    <b>{tx("Ad-hoc extra items")}{r.kind === "Checkout" ? " " + tx("— mandatory retrieval at checkout") + "" : ""}</b>
                    {r.adhocItems.map((a, idx) => (
                      <div key={idx} className="row" style={{ marginTop: 4, gap: 6, flexWrap: "wrap" }}>
                        <span className="small">{a.item} ×{a.qty} {tx("(by")} {a.deliveredBy})</span>
                        {a.status === "missing_damaged" ? (
                          <span className="pill p-red">{tx("Missing / Damaged · FO alerted by")} {a.missingBy}</span>
) : a.retrieved || a.status === "retrieved" ? (
                          <span className="pill p-green">{tx("Retrieved by")} {a.retrievedBy || displayName(staff)}</span>
) : !isSupervisorView ? (
                          <div className="row-start">
                            <button
                              className="btn green sm"
                              onClick={ () => {
                                updateRoom(r.id, (c) => ({
                                  ...c,
                                  adhocItems: (c.adhocItems || []).map((x, j) => (j === idx ? { ...x, retrieved: true, status: "retrieved", retrievedBy: staff.shortLabel } : x)),
                                }));
                                onToast(a.item + " ×" + a.qty + " retrieved from Room " + r.number + " by " + staff.shortLabel);
                              }}
                            >
                              {tx("✓ Retrieved")}
                            </button>
                            <button
                              className="btn red sm"
                              onClick={ () => {
                                updateRoom(r.id, (c) => ({
                                  ...c,
                                  adhocItems: (c.adhocItems || []).map((x, j) => (j === idx ? { ...x, status: "missing_damaged", missingBy: staff.shortLabel, missingAt: nowTime() } : x)),
                                }));
                                if (onAdhocMissing) onAdhocMissing(r.number, a.item, a.qty);
                                onToast("⚠ Missing / Damaged " + a.item + " in Room " + r.number + " — Front Office alerted by " + staff.shortLabel);
                              }}
                            >
                              {tx("Missing / Damaged (Alert FO)")}
                            </button>
                          </div>
) : (
                          <span className="pill p-amber">{tx("Pending retrieval")}</span>
)}
                      </div>
))}
                  </div>
)}
                {r.adhocItems && r.adhocItems.some((a) => a.retrieved) && r.status !== "Dirty" && r.status !== "Cleaning" && (
                  <div style={{ marginTop: 6 }}><span className="pill p-green">{tx("Ad-hoc extra items retrieved by")} {r.adhocItems.find((a) => a.retrieved)?.retrievedBy}</span></div>
)}
                {r.status === "Refused" && <div><span className="pill p-red">{tx("Refused Service · logged by")} {r.refusedBy} {tx("at")} {r.refusedAt}</span></div>}
                {r.status === "DND" && !isSupervisorView && (
                  <div>
                    <span className="pill p-grey">{tx("DND · revisit later")}</span>{" "}
                    <button className="btn outline sm" onClick={ () => updateRoom(r.id, (c) => ({ ...c, status: "Dirty" }))}>{tx("Revisit now")}</button>
                  </div>
)}
                </div>
)}
                <div className="row-start" style={{ marginTop: 10 }}>
                  {!isSupervisorView && (r.status === "Dirty" || r.status === "Cleaning") && (
                    <button className="btn blue sm" onClick={ () => openRoom(r)}>
                      {r.status === "Cleaning" ? tx("Continue Cleaning") : tx("Open Room")}
                    </button>
)}
                  {r.status === "Dirty" && (
                    <button className="btn grey sm" onClick={ () => markDnd(r)}>
                      {tx("Mark DND")}
                    </button>
)}
                  {r.status === "Dirty" && !isSupervisorView && (
                    <button className="btn outline sm" onClick={ () => markRefused(r)}>
                      {tx("Refused Service")}
                    </button>
)}
                  {r.status === "Ready for Inspection" && isSupervisorView && (
                    <button className="btn green sm" onClick={ () => approveRoom(r)}>
                      {tx("Approve & Release")}
                    </button>
)}
                  {isSupervisorView && r.status !== "Ready for Inspection" && (
                    <select className="sel" style={{ maxWidth: 190 }} value="" aria-label={"" + tx("Hand over room") + " " + r.number} onChange={(e) => {
                      const to = e.target.value;
                      if (!to) return;
                      const uid = state.hkShiftInfo?.staff.find((s) => s.name === to)?.uid;
                      updateRoom(r.id, (c) => ({ ...c, assignedTo: to, assignedToUid: uid }));
                      if (isLiveServerMode()) void apiAssignRoomTask(r.number, { assigneeUid: uid, assigneeName: to, action: "assign" }).catch((err) => onToast(err instanceof Error ? err.message : "Could not hand over room."));
                      onToast("Room " + r.number + " handed over to " + shownStaffName(to) + " by " + staff.shortLabel + " · only the room moved, status unchanged");
                    }}>
                      <option value="">{tx("Hand over room to…")}</option>
                      {(state.hkShiftInfo ? state.hkShiftInfo.staff.filter((s) => isHkAssignableStaff(s)).map((s) => s.name) : state.hkAttendants.filter((a) => isHkAssignableStaff(a)).map((a) => a.name)).filter((n) => n !== r.assignedTo).map((n) => <option key={n} value={n}>{shownStaffName(n)}</option>)}
                    </select>
)}
                </div>
              </div>
))}
          </div>
        </div>
)}
    </div>
);
}

