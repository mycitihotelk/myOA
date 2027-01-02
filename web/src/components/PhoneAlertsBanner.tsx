import React, { useEffect, useState } from "react";
import { tx } from "../i18nV33";
import { apiGetPushConfig, apiSubscribePush, isLiveServerMode } from "../apiClient";

const PUSH_DISMISS_KEY = "myoa_phone_alerts_dismissed";
const PUSH_GRANTED_KEY = "myoa_phone_alerts_granted";

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch (err) {
    console.error("phone_alerts.flag_read_failed", key, err instanceof Error ? err.message : String(err));
    return false;
  }
}

function writeFlag(key: string) {
  try {
    localStorage.setItem(key, "1");
  } catch (err) {
    console.error("phone_alerts.flag_write_failed", key, err instanceof Error ? err.message : String(err));
  }
}

function pushSupported(): boolean {
  return Boolean(
    typeof window !== "undefined" &&
      "Notification" in window &&
      typeof navigator !== "undefined" &&
      "serviceWorker" in navigator &&
      "PushManager" in window,
  );
}

function urlBase64ToUint8Array(base64String: string): BufferSource {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

function subscriptionPayload(sub: PushSubscription): { endpoint: string; keys: { p256dh: string; auth: string } } {
  const json = sub.toJSON();
  return {
    endpoint: String(json.endpoint || sub.endpoint || ""),
    keys: {
      p256dh: String(json.keys?.p256dh || ""),
      auth: String(json.keys?.auth || ""),
    },
  };
}

export function PhoneAlertsBanner({ onToast }: { onToast: (message: string) => void }) {
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!pushSupported()) {
      console.error("phone_alerts.skip_unsupported");
      return;
    }
    if (readFlag(PUSH_DISMISS_KEY)) {
      console.error("phone_alerts.skip_dismissed");
      return;
    }
    if (readFlag(PUSH_GRANTED_KEY) || Notification.permission === "granted") {
      console.error("phone_alerts.skip_already_granted");
      return;
    }
    if (Notification.permission === "denied") {
      console.error("phone_alerts.skip_denied");
      return;
    }
    setVisible(true);
  }, []);

  const dismiss = () => {
    writeFlag(PUSH_DISMISS_KEY);
    setVisible(false);
  };

  const allow = () => {
    if (busy) {
      console.error("phone_alerts.allow_already_in_progress");
      return;
    }
    if (!pushSupported()) {
      console.error("phone_alerts.allow_unsupported");
      onToast(tx("Phone alerts are not supported in this browser."));
      return;
    }
    setBusy(true);
    void (async () => {
      try {
        const permission = await Notification.requestPermission();
        if (permission !== "granted") {
          console.error("phone_alerts.permission_denied", permission);
          onToast(tx("Phone alerts were denied."));
          writeFlag(PUSH_DISMISS_KEY);
          setVisible(false);
          return;
        }
        if (!isLiveServerMode()) {
          console.error("phone_alerts.skip_preview_subscribe");
          writeFlag(PUSH_GRANTED_KEY);
          setVisible(false);
          onToast(tx("Phone alerts enabled."));
          return;
        }
        const config = await apiGetPushConfig();
        if (!config.configured || !config.vapidPublicKey) {
          console.error("phone_alerts.vapid_not_configured");
          onToast(tx("Phone alerts are not configured yet."));
          return;
        }
        const registration = await navigator.serviceWorker.ready;
        const existing = await registration.pushManager.getSubscription();
        const sub =
          existing ||
          (await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(config.vapidPublicKey),
          }));
        const payload = subscriptionPayload(sub);
        if (!payload.endpoint || !payload.keys.p256dh || !payload.keys.auth) {
          console.error("phone_alerts.subscription_incomplete");
          onToast(tx("Could not enable phone alerts."));
          return;
        }
        await apiSubscribePush(payload);
        writeFlag(PUSH_GRANTED_KEY);
        setVisible(false);
        onToast(tx("Phone alerts enabled."));
      } catch (err) {
        console.error("phone_alerts.enable_failed", err instanceof Error ? err.message : String(err));
        onToast(tx("Could not enable phone alerts.") + " " + (err instanceof Error ? err.message : ""));
      } finally {
        setBusy(false);
      }
    })();
  };

  if (!visible) return null;

  return (
    <div className="camera-setup-banner" data-testid="phone-alerts-banner" role="status">
      <div className="camera-setup-copy">
        <strong>{tx("Allow phone alerts?")}</strong>
        <span>{tx("Get MyOA alerts on this phone when you are away from the app.")}</span>
      </div>
      <div className="camera-setup-actions">
        <button type="button" className="btn blue sm" data-testid="phone-alerts-allow" disabled={busy} onClick={allow}>
          {tx("Allow phone alerts")}
        </button>
        <button type="button" className="btn grey sm" data-testid="phone-alerts-dismiss" aria-label={tx("Dismiss phone alerts")} onClick={dismiss}>
          {tx("Dismiss")}
        </button>
      </div>
    </div>
  );
}
