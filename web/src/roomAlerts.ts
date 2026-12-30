export type RoomAlertLike = {
  title?: string;
  sub?: string;
  refType?: string;
  refId?: string;
  target?: string;
};

export type RoomAlertRoute = {
  screen: "rooms";
  focusRoomNumber: string;
  waitForClockIn: boolean;
  missingRoom: boolean;
};

const ASSIGNED_ROOM_RE = /(?:Room|Rm)\s*#?\s*([A-Za-z]?\d{2,4}[A-Za-z]?)/i;
const ASSIGNED_TO_YOU_RE = /assigned to you/i;

export function extractAssignedRoomNumber(alert: RoomAlertLike): string | null {
  const refType = String(alert.refType || "").toLowerCase();
  const refId = String(alert.refId || "").trim();
  const title = String(alert.title || "");
  const sub = String(alert.sub || "");
  const assigned = ASSIGNED_TO_YOU_RE.test(title) || ASSIGNED_TO_YOU_RE.test(sub);
  const roomMeta = refType === "room" || refType.includes("room");
  if (!assigned && !roomMeta && alert.target !== "rooms") return null;
  if (refId && (roomMeta || assigned)) return refId;
  const fromTitle = title.match(ASSIGNED_ROOM_RE);
  if (fromTitle) return fromTitle[1];
  const fromSub = sub.match(ASSIGNED_ROOM_RE);
  if (fromSub) return fromSub[1];
  if (refId) return refId;
  console.info("Room number extraction skipped: assignment alert has no room number");
  return null;
}

export function isRoomAssignmentAlert(alert: RoomAlertLike): boolean {
  return extractAssignedRoomNumber(alert) != null;
}

export function resolveRoomAlertRoute(opts: {
  clockedIn: boolean;
  roomNumber: string | null;
  assignedRoomNumbers: string[];
}): RoomAlertRoute | null {
  const roomNumber = String(opts.roomNumber || "").trim();
  if (!roomNumber) {
    console.info("Room alert route skipped: no room number on the notification");
    return null;
  }
  const assigned = opts.assignedRoomNumbers.map((n) => String(n));
  const missingRoom = opts.clockedIn && assigned.length > 0 && !assigned.includes(roomNumber);
  return {
    screen: "rooms",
    focusRoomNumber: roomNumber,
    waitForClockIn: !opts.clockedIn,
    missingRoom,
  };
}
