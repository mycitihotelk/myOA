import React, { useEffect, useState } from "react";
import { tx } from "../i18nV33";

const CAMERA_SETUP_DONE_KEY = "myoa_camera_setup_done";
const CAMERA_SETUP_DISMISSED_KEY = "myoa_camera_setup_dismissed";

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch (err) {
    console.info("Camera setup flag read skipped for " + key + " · " + (err instanceof Error ? err.message : "unknown"));
    return false;
  }
}

function writeFlag(key: string) {
  try {
    localStorage.setItem(key, "1");
  } catch (err) {
    console.info("Camera setup flag write skipped for " + key + " · " + (err instanceof Error ? err.message : "unknown"));
  }
}

function cameraSupported(): boolean {
  return Boolean(typeof navigator !== "undefined" && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === "function");
}

export function CameraSetupBanner({ onToast }: { onToast: (message: string) => void }) {
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const decide = async () => {
      if (!cameraSupported()) {
        console.info("Camera setup skipped: getUserMedia is unavailable");
        return;
      }
      if (readFlag(CAMERA_SETUP_DISMISSED_KEY)) {
        console.info("Camera setup skipped: banner was dismissed");
        return;
      }
      if (navigator.permissions?.query) {
        try {
          const status = await navigator.permissions.query({ name: "camera" as PermissionName });
          if (!alive) return;
          if (!status || !status.state) {
            console.info("Camera setup permission query returned no state; falling back to localStorage");
          } else if (status.state === "granted") {
            writeFlag(CAMERA_SETUP_DONE_KEY);
            console.info("Camera setup skipped: camera permission is already granted");
            return;
          } else {
            setVisible(true);
            return;
          }
        } catch (err) {
          console.info("Camera setup permission query failed; falling back to localStorage · " + (err instanceof Error ? err.message : "unknown"));
        }
      } else {
        console.info("Camera setup permission query skipped: Permissions API is unavailable; falling back to localStorage");
      }
      if (!alive) return;
      if (readFlag(CAMERA_SETUP_DONE_KEY)) {
        console.info("Camera setup skipped: local setup flag is already done");
        return;
      }
      setVisible(true);
    };
    void decide();
    return () => {
      alive = false;
    };
  }, []);

  const enableCamera = () => {
    if (busy) {
      console.info("Camera setup skipped: enable already in progress");
      return;
    }
    if (!cameraSupported()) {
      console.info("Camera setup skipped: getUserMedia is unavailable");
      onToast(tx("Camera could not start."));
      return;
    }
    setBusy(true);
    navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false })
      .then((stream) => {
        stream.getTracks().forEach((track) => track.stop());
        writeFlag(CAMERA_SETUP_DONE_KEY);
        setVisible(false);
        onToast(tx("Camera is ready."));
      })
      .catch((err) => {
        const name = err && typeof err === "object" && "name" in err ? String((err as { name?: string }).name || "") : "";
        console.info("Camera setup failed · " + (err instanceof Error ? err.message : name || "unknown"));
        onToast(tx("Camera permission was denied. Enable Camera in your browser or phone site settings.") + (name ? " (" + name + ")" : ""));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const dismiss = () => {
    writeFlag(CAMERA_SETUP_DISMISSED_KEY);
    setVisible(false);
  };

  if (!visible) return null;

  return (
    <div className="camera-setup-banner" data-testid="camera-setup-banner" role="status">
      <div className="camera-setup-copy">
        <strong>{tx("Camera Setup")}</strong>
        <span>{tx("Allow camera access so room photos can be taken in MyOA.")}</span>
      </div>
      <div className="camera-setup-actions">
        <button type="button" className="btn blue sm" data-testid="camera-setup-enable" disabled={busy} onClick={enableCamera}>
          {tx("Enable Camera")}
        </button>
        <button type="button" className="btn grey sm" aria-label={tx("Dismiss camera setup")} onClick={dismiss}>✕</button>
      </div>
    </div>
  );
}
