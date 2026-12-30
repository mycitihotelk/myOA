import React, { useEffect, useState } from "react";
import { isLiveServerMode } from "../apiClient";
import { shiftClockInGate } from "../clockSchedule";
import { tx } from "../i18nV33";
import { klDateOffset, staffIdForRole, type StaffAppState } from "../staffData";
import type { StaffProfile } from "../types";
import type { ShiftPunchResult } from "./AttendanceScreens";

export function ClockInGateCard({
  title,
  detail,
  onClockIn,
  compact,
  sa,
  staff,
}: {
  title?: string;
  detail?: React.ReactNode;
  onClockIn?: () => Promise<ShiftPunchResult>;
  compact?: boolean;
  sa?: StaffAppState;
  staff?: StaffProfile;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);
  const todayKl = isLiveServerMode() ? klDateOffset(0) : "2026-12-20";
  const staffId = staff ? staff.id || staffIdForRole(staff.role) : "";
  const me = sa && staffId ? sa.people.find((p) => p.id === staffId) || sa.people.find((p) => p.id === staffIdForRole(staff!.role)) : undefined;
  const gate = sa ? shiftClockInGate(sa, me, todayKl, Date.now()) : { otActive: false, eotActive: false, windowOpen: true, opensAtHhmm: null, shiftStartHhmm: null };
  if (!sa) console.info("Direct clock-in gate skipped window/OT checks: staff attendance state was not provided");
  const run = async () => {
    if (busy) {
      console.info("Direct clock-in skipped: already checking GPS or punching in");
      return;
    }
    if (gate.otActive) {
      console.info("Direct clock-in skipped: OT/EOT session is still open");
      return;
    }
    if (!gate.windowOpen) {
      console.info("Direct clock-in skipped: 2-hour pre-shift window has not opened");
      return;
    }
    if (!onClockIn) {
      console.info("Direct clock-in skipped: no shared clock-in handler");
      return;
    }
    setBusy(true);
    setErr("");
    try {
      const res = await onClockIn();
      if (!res.ok) {
        const msg = res.error || "Clock failed";
        setErr(msg);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Clock failed";
      console.info("Direct clock-in failed: " + msg);
      setErr(msg);
    } finally {
      setBusy(false);
    }
  };
  const otNote = gate.otActive ? (
    <div className="box soft small" data-testid="ot-active-clock-in-hidden" style={{ marginTop: compact ? 8 : 0, marginBottom: 0 }}>
      {gate.eotActive ? tx("EOT is active") : tx("OT is active")}
    </div>
  ) : null;
  const windowNote = !gate.otActive && !gate.windowOpen && gate.opensAtHhmm ? (
    <div className="small" data-testid="clock-in-opens-at" style={{ marginTop: 6 }}>
      {tx("Clock-in opens at")} {gate.opensAtHhmm}
    </div>
  ) : null;
  const button = gate.otActive ? null : (
    <button
      type="button"
      className="btn green sm"
      data-testid="direct-clock-in"
      disabled={busy || !onClockIn || !gate.windowOpen}
      onClick={() => void run()}
      style={compact ? { marginTop: 8 } : undefined}
    >
      {busy ? tx("Clocking in…") : tx("Clock in")}
    </button>
  );
  if (compact) {
    return (
      <div>
        {otNote}
        {button}
        {windowNote}
        {err ? <div className="alert-strip red" data-testid="clock-error" style={{ marginTop: 8 }}>{err}</div> : null}
      </div>
    );
  }
  return (
    <div className="box red" data-testid="clock-in-gate">
      <div className="row" style={{ alignItems: "flex-start" }}>
        <div>
          {title ? <h3 className="h3" style={{ color: "#991b1b" }}>{title}</h3> : null}
          {detail ? <div className="small">{detail}</div> : null}
          {windowNote}
        </div>
        {otNote || button}
      </div>
      {err ? <div className="alert-strip red" data-testid="clock-error" style={{ marginTop: 8 }}>{err}</div> : null}
    </div>
  );
}
