import { apiUploadAttachment, isLiveServerMode } from "./apiClient";

export const PHOTO_MAX_DIMENSION = 1280;
export const PHOTO_JPEG_QUALITY = 0.78;
export const PHOTO_MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export type CapturedPhoto = {
  dataUrl: string;
  attachmentKey?: string;
  capturedAt: string;
  sizeBytes: number;
};

const inflight = new Map<string, Promise<CapturedPhoto | null>>();

export function isImageFile(file: File | null | undefined): boolean {
  if (!file) return false;
  const type = String(file.type || "").toLowerCase();
  if (type.startsWith("image/")) return true;
  const name = String(file.name || "").toLowerCase();
  return /\.(jpe?g|png|gif|webp|bmp|heic|heif)$/.test(name);
}

export function dataUrlSizeBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  return Math.floor((b64.length * 3) / 4);
}

export function dataUrlToBase64(dataUrl: string): string {
  const comma = dataUrl.indexOf(",");
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    if (typeof document === "undefined" || typeof Image === "undefined") {
      reject(new Error("Could not read that photo."));
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read that photo."));
    };
    img.src = url;
  });
}

export async function compressImageFile(file: File): Promise<string> {
  if (!isImageFile(file)) {
    throw new Error("Please choose a photo image.");
  }
  const img = await loadImageElement(file);
  const width = img.naturalWidth || img.width || 1;
  const height = img.naturalHeight || img.height || 1;
  const scale = Math.min(1, PHOTO_MAX_DIMENSION / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Could not compress that photo.");
  }
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL("image/jpeg", PHOTO_JPEG_QUALITY);
  if (!dataUrl || !dataUrl.startsWith("data:image/")) {
    throw new Error("Could not compress that photo.");
  }
  const sizeBytes = dataUrlSizeBytes(dataUrl);
  if (sizeBytes > PHOTO_MAX_UPLOAD_BYTES) {
    throw new Error("Photo is too large after compression.");
  }
  return dataUrl;
}

export async function capturePhotoFile(
  file: File | null | undefined,
  opts: { slot: string; kind: string; filename?: string },
): Promise<CapturedPhoto | null> {
  const slot = String(opts.slot || "").trim() || "photo";
  if (!file) {
    console.info("Photo capture skipped: no file selected for slot " + slot);
    return null;
  }
  if (!isImageFile(file)) {
    console.info("Photo capture skipped: file is not an image for slot " + slot);
    throw new Error("Please choose a photo image.");
  }
  const pending = inflight.get(slot);
  if (pending) {
    console.info("Photo capture skipped: upload already in progress for slot " + slot);
    return pending;
  }
  const work = (async () => {
    const dataUrl = await compressImageFile(file);
    const sizeBytes = dataUrlSizeBytes(dataUrl);
    const capturedAt = new Date().toISOString();
    let attachmentKey: string | undefined;
    const roomShot = opts.kind === "ROOM_BEFORE" || opts.kind === "ROOM_AFTER";
    if (isLiveServerMode() && roomShot) {
      console.info("Photo capture queued locally: room shot upload deferred for slot " + slot);
    } else if (isLiveServerMode()) {
      const filename = (opts.filename || file.name || slot + ".jpg").replace(/\.[^.]+$/, "") + ".jpg";
      try {
        const uploaded = await apiUploadAttachment({
          kind: opts.kind || "PHOTO",
          filename,
          contentType: "image/jpeg",
          dataBase64: dataUrlToBase64(dataUrl),
        });
        attachmentKey = uploaded?.attachment?.key;
        if (!attachmentKey) {
          throw new Error("Photo upload did not return an attachment key.");
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : "Photo upload failed.";
        console.info("Photo capture failed: live upload error for slot " + slot + " · " + message);
        throw err instanceof Error ? err : new Error("Photo upload failed.");
      }
    } else {
      console.info("Photo capture stored locally: preview mode for slot " + slot);
    }
    return { dataUrl, attachmentKey, capturedAt, sizeBytes };
  })();
  inflight.set(slot, work);
  try {
    return await work;
  } finally {
    inflight.delete(slot);
  }
}

export async function capturePhotoFromInput(
  input: HTMLInputElement | null | undefined,
  opts: { slot: string; kind: string; filename?: string },
): Promise<CapturedPhoto | null> {
  const file = input?.files?.[0] || null;
  if (input) input.value = "";
  return capturePhotoFile(file, opts);
}
