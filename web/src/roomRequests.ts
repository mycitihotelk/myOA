import type React from "react";
import { apiCreatePci, apiCreateRoomBlock, apiListPci, apiListRoomBlocks, apiUpdatePci, isLiveServerMode, type ServerBlockRequest, type ServerPci } from "./apiClient";
import type { AppState } from "./data";
import { fmtMyt } from "./liveAdapter";
import { displayName, type BlockRequest, type PciRequest, type StaffProfile } from "./types";
import { compressImageFile } from "./photoCapture";

type SetState = React.Dispatch<React.SetStateAction<AppState>>;

export function fmtMytDateTime(iso: unknown): string {
  if (!iso || typeof iso !== "string") return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString("en-MY", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true });
}

export function blockedDuration(iso: string | undefined, nowMs = Date.now()): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return "—";
  const totalMin = Math.max(0, Math.floor((nowMs - at) / 60_000));
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  if (days > 0) return days + (days === 1 ? " day " : " days ") + hours + (hours === 1 ? " hr" : " hrs");
  if (hours > 0) return hours + (hours === 1 ? " hr " : " hrs ") + (totalMin % 60) + " min";
  return totalMin + " min";
}

export function mapBlockRequest(r: ServerBlockRequest): BlockRequest {
  return {
    id: r.id,
    room: r.room,
    action: r.action,
    reason: r.reason,
    requestedBy: r.requestedBy,
    requestedById: r.requestedByUid,
    department: r.department,
    requestedAt: fmtMytDateTime(r.createdAt),
    photo: r.photo ?? undefined,
    status: r.status === "Done in PMS" ? "Done in PMS" : "Requested",
  };
}

export async function refreshRoomBlocks(setState: SetState): Promise<void> {
  if (!isLiveServerMode()) return;
  const res = await apiListRoomBlocks().catch(() => undefined);
  if (!res || !Array.isArray(res.requests)) return;
  const blockRequests = res.requests.map(mapBlockRequest);
  setState((prev) => ({ ...prev, blockRequests }));
}

/** Submits a Block or Unblock request. The room itself is only blocked or unblocked in eZee PMS. */
export async function submitBlockRequest(
  setState: SetState,
  staff: StaffProfile,
  input: { room: string; action: "Block" | "Unblock"; reason: string; photo?: string },
): Promise<BlockRequest> {
  let req: BlockRequest;
  if (isLiveServerMode()) {
    req = mapBlockRequest((await apiCreateRoomBlock({ room: input.room, action: input.action, reason: input.reason, photo: input.photo ?? null })).request);
  } else {
    req = {
      id: "bl-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6),
      room: input.room,
      action: input.action,
      reason: input.reason,
      requestedBy: displayName(staff),
      requestedById: staff.id,
      department: staff.dept,
      requestedAt: fmtMytDateTime(new Date().toISOString()),
      photo: input.photo,
      status: "Requested",
    };
  }
  setState((prev) => ({ ...prev, blockRequests: [req, ...prev.blockRequests.filter((b) => b.id !== req.id)] }));
  return req;
}

export async function readPhoto(file: File): Promise<string> {
  return compressImageFile(file);
}

export function isActivePci(p: PciRequest): boolean {
  return p.status === "Pending" || p.status === "In Progress";
}

export function mapPci(p: ServerPci): PciRequest {
  const d = (p.details ?? {}) as Partial<PciRequest>;
  const status = p.status === "waiting" ? "Pending" : p.status === "in_progress" ? "In Progress" : d.closedBy ? "Closed" : p.outcome === "damaged" ? "Damaged" : "All OK";
  return {
    ...d,
    id: p.id,
    room: p.room,
    requestedBy: p.requestedBy,
    requestedAt: fmtMyt(p.createdAt) ?? "",
    waitMin: Math.max(0, Math.round((Date.now() - Date.parse(p.createdAt)) / 60_000)),
    status,
    inspector: p.inspector ?? undefined,
    startedAt: fmtMyt(p.startedAt),
    inspectedBy: p.status === "completed" ? p.inspector ?? undefined : undefined,
    inspectedAt: fmtMyt(p.completedAt),
  };
}

export function mapPciList(res: { active?: ServerPci[]; followUps?: ServerPci[] } | undefined): PciRequest[] | undefined {
  if (!res || !Array.isArray(res.active)) return undefined;
  return [...res.active, ...(Array.isArray(res.followUps) ? res.followUps : [])].map(mapPci);
}

export async function refreshPci(setState: SetState): Promise<void> {
  if (!isLiveServerMode()) return;
  const list = mapPciList(await apiListPci().catch(() => undefined));
  if (list) setState((prev) => ({ ...prev, pciRequests: list }));
}

export async function createLivePci(setState: SetState, room: string): Promise<void> {
  const { pci } = await apiCreatePci(room);
  const mapped = mapPci(pci);
  setState((prev) => ({ ...prev, pciRequests: [mapped, ...prev.pciRequests.filter((p) => p.id !== mapped.id)] }));
}

export function persistPci(setState: SetState, id: string, body: Record<string, unknown>, onError: (msg: string) => void): void {
  if (!isLiveServerMode()) return;
  void apiUpdatePci(id, body).catch((e) => {
    onError(e instanceof Error ? e.message : "Could not save the PCI update.");
    void refreshPci(setState);
  });
}
