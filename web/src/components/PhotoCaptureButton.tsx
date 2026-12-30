import React, { useState } from "react";
import { tx } from "../i18nV33";
import { type CapturedPhoto } from "../photoCapture";
import { CameraCaptureModal } from "./CameraCaptureModal";

type Props = {
  slot: string;
  kind: string;
  label: string;
  capturedUrl?: string;
  className?: string;
  disabled?: boolean;
  showPreview?: boolean;
  onCaptured: (photo: CapturedPhoto) => void;
  onError: (message: string) => void;
  children: React.ReactNode;
};

export function PhotoCaptureButton({
  slot,
  kind,
  label,
  capturedUrl,
  className,
  disabled,
  showPreview = true,
  onCaptured,
  onError,
  children,
}: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const locked = Boolean(disabled || busy);

  const openCamera = () => {
    if (locked) {
      console.info("Photo picker skipped: control is busy or disabled for slot " + slot);
      return;
    }
    setOpen(true);
  };

  return (
    <>
      <button
        type="button"
        className={className}
        aria-label={label}
        disabled={locked}
        onClick={openCamera}
      >
        {busy ? tx("Uploading photo…") : children}
      </button>
      {open ? (
        <CameraCaptureModal
          title={label}
          slot={slot}
          kind={kind}
          onCaptured={(photo) => {
            setBusy(false);
            setOpen(false);
            onCaptured(photo);
          }}
          onClose={() => {
            console.info("Photo capture cancelled for slot " + slot);
            setOpen(false);
          }}
          onError={(message) => {
            setBusy(false);
            onError(message);
          }}
        />
      ) : null}
      {showPreview && capturedUrl ? (
        <img src={capturedUrl} alt={tx("Captured photo")} style={{ maxWidth: 120, maxHeight: 90, borderRadius: 8, marginTop: 6, display: "block" }} />
      ) : null}
    </>
  );
}
