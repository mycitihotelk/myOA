import React, { useEffect, useId, useRef, useState } from "react";
import { tx } from "../i18nV33";
import { capturePhotoFile, PHOTO_JPEG_QUALITY, PHOTO_MAX_DIMENSION, type CapturedPhoto } from "../photoCapture";

type Props = {
  title: string;
  hint?: string;
  slot: string;
  kind: string;
  filename?: string;
  onCaptured: (photo: CapturedPhoto) => void;
  onClose: () => void;
  onError: (message: string) => void;
};

function errorName(err: unknown): string {
  if (err && typeof err === "object" && "name" in err && typeof (err as { name?: unknown }).name === "string") {
    return String((err as { name: string }).name);
  }
  return "";
}

function stopTracks(stream: MediaStream | null, slot: string) {
  if (!stream) {
    console.info("Camera track cleanup skipped: no active stream for slot " + slot);
    return;
  }
  stream.getTracks().forEach((track) => track.stop());
}

function cameraErrorMessage(err: unknown): string {
  const name = errorName(err);
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return tx("Camera permission was denied. Tap Allow / Retry Camera, or enable Camera in your browser or phone Settings for this site.") + " (" + name + ")";
  }
  if (name === "NotFoundError") {
    return tx("No camera was found on this device.") + " (" + name + ")";
  }
  if (name) {
    return tx("Camera could not start.") + " (" + name + ")";
  }
  return tx("Camera could not start.");
}

export function CameraCaptureModal({
  title,
  hint,
  slot,
  kind,
  filename,
  onCaptured,
  onClose,
  onError,
}: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const closedRef = useRef(false);
  const startGenRef = useRef(0);
  const startingLockRef = useRef(false);
  const reactId = useId().replace(/:/g, "");
  const cameraInputId = "camera-app-" + reactId;
  const [starting, setStarting] = useState(true);
  const [live, setLive] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const releaseCamera = () => {
    stopTracks(streamRef.current, slot);
    streamRef.current = null;
    const video = videoRef.current;
    if (video) {
      video.srcObject = null;
    } else {
      console.info("Camera video detach skipped: viewfinder is not mounted for slot " + slot);
    }
  };

  const startCamera = async () => {
    if (startingLockRef.current) {
      console.info("Live camera start skipped: a start is already in progress for slot " + slot);
      return;
    }
    startingLockRef.current = true;
    const gen = ++startGenRef.current;
    setStarting(true);
    setLive(false);
    setError("");
    releaseCamera();
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
      console.info("Live camera skipped: getUserMedia is unavailable for slot " + slot);
      if (gen === startGenRef.current && !closedRef.current) {
        setError(cameraErrorMessage(null));
        setStarting(false);
      }
      startingLockRef.current = false;
      return;
    }
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
    } catch (rearErr) {
      console.info("Rear camera request failed for slot " + slot + " · " + (rearErr instanceof Error ? rearErr.message : errorName(rearErr) || "unknown"));
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      } catch (fallbackErr) {
        console.info("Camera fallback request failed for slot " + slot + " · " + (fallbackErr instanceof Error ? fallbackErr.message : errorName(fallbackErr) || "unknown"));
        if (gen === startGenRef.current && !closedRef.current) {
          setError(cameraErrorMessage(fallbackErr));
          setStarting(false);
        }
        startingLockRef.current = false;
        return;
      }
    }
    if (gen !== startGenRef.current || closedRef.current) {
      stopTracks(stream, slot);
      startingLockRef.current = false;
      return;
    }
    streamRef.current = stream;
    const video = videoRef.current;
    if (!video) {
      console.info("Live camera preview skipped: viewfinder is not mounted for slot " + slot);
      stopTracks(stream, slot);
      streamRef.current = null;
      setError(cameraErrorMessage(null));
      setStarting(false);
      startingLockRef.current = false;
      return;
    }
    video.srcObject = stream;
    try {
      await video.play();
    } catch (playErr) {
      console.info("Camera preview play failed for slot " + slot + " · " + (playErr instanceof Error ? playErr.message : "unknown"));
    }
    if (gen === startGenRef.current && !closedRef.current) {
      setLive(true);
      setStarting(false);
    }
    startingLockRef.current = false;
  };

  useEffect(() => {
    closedRef.current = false;
    void startCamera();
    return () => {
      closedRef.current = true;
      startGenRef.current += 1;
      startingLockRef.current = false;
      releaseCamera();
    };
  }, [slot]);

  const finishClose = () => {
    closedRef.current = true;
    releaseCamera();
    onClose();
  };

  const acceptPhoto = async (file: File | null, source: string) => {
    if (busy) {
      console.info("Photo accept skipped: capture already in progress for slot " + slot);
      return;
    }
    if (!file) {
      console.info("Photo capture cancelled for slot " + slot + " via " + source);
      return;
    }
    setBusy(true);
    try {
      const photo = await capturePhotoFile(file, { slot, kind, filename: filename || file.name });
      if (!photo) {
        console.info("Photo capture produced no result for slot " + slot + " via " + source);
        return;
      }
      closedRef.current = true;
      releaseCamera();
      onCaptured(photo);
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : "Could not read that photo.";
      console.info("Photo capture failed for slot " + slot + " via " + source + " · " + message);
      onError(tx(message));
    } finally {
      setBusy(false);
    }
  };

  const captureFrame = async () => {
    if (busy) {
      console.info("Capture Photo skipped: capture already in progress for slot " + slot);
      return;
    }
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      console.info("Capture Photo skipped: live camera frame is not ready for slot " + slot);
      onError(tx("Could not read that photo."));
      return;
    }
    setBusy(true);
    try {
      const width = video.videoWidth;
      const height = video.videoHeight;
      const scale = Math.min(1, PHOTO_MAX_DIMENSION / Math.max(width, height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        throw new Error("Could not compress that photo.");
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob((next) => resolve(next), "image/jpeg", PHOTO_JPEG_QUALITY);
      });
      if (!blob) {
        throw new Error("Could not compress that photo.");
      }
      const file = new File([blob], (filename || slot).replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
      const photo = await capturePhotoFile(file, { slot, kind, filename: filename || file.name });
      if (!photo) {
        console.info("Live capture produced no result for slot " + slot);
        return;
      }
      closedRef.current = true;
      releaseCamera();
      onCaptured(photo);
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : "Could not read that photo.";
      console.info("Live capture failed for slot " + slot + " · " + message);
      onError(tx(message));
    } finally {
      setBusy(false);
    }
  };

  const onFallbackChange = (e: React.ChangeEvent<HTMLInputElement>, source: string) => {
    const file = e.target.files?.[0] || null;
    e.target.value = "";
    void acceptPhoto(file, source);
  };

  const showRetry = Boolean(error) || (!live && !starting);

  return (
    <div className="cam-bg" role="dialog" aria-modal="true" aria-label={title} data-testid="camera-capture-modal">
      <div className="cam">
        <div className="row">
          <div>
            <strong style={{ fontSize: 17 }}>{title}</strong>
            {hint ? <div className="small">{hint}</div> : null}
          </div>
          <button type="button" className="wiz-x" aria-label={tx("Close camera")} onClick={finishClose}>✕</button>
        </div>
        <div className="cam-view">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            style={{ display: live ? "block" : "none", width: "100%", height: "100%", objectFit: "cover", borderRadius: 14 }}
          />
          {!live && starting ? <span>{tx("Starting camera…")}</span> : null}
          {!live && !starting && error ? <span>{error}</span> : null}
        </div>
        {live ? (
          <button type="button" className="btn green full" disabled={busy} onClick={() => { void captureFrame(); }}>
            {busy ? tx("Uploading photo…") : tx("Capture Photo")}
          </button>
        ) : null}
        {showRetry ? (
          <>
            <button type="button" className="btn blue full" disabled={busy} onClick={() => { void startCamera(); }}>
              {tx("Allow / Retry Camera")}
            </button>
            <label htmlFor={cameraInputId} className="btn blue full" style={{ display: "block", textAlign: "center", cursor: "pointer" }}>
              {tx("Use Phone Camera App")}
            </label>
            <input
              id={cameraInputId}
              type="file"
              accept="image/*"
              capture="environment"
              className="sr-file-input"
              aria-label={tx("Use Phone Camera App")}
              data-testid="camera-fallback-input"
              onChange={(e) => { onFallbackChange(e, "phone camera app"); }}
            />
          </>
        ) : null}
        <button type="button" className="btn grey full" disabled={busy} onClick={finishClose}>
          {tx("Cancel")}
        </button>
      </div>
    </div>
  );
}
