import React, { useEffect, useMemo, useState } from "react";
import { tx } from "../i18nV33";
import { apiGetOnDuty, isLiveServerMode, type OnDutyPerson, type OnDutySnapshot } from "../apiClient";

const STEP_MS = 8 * 60 * 60 * 1000;

function formatMytHeader(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", weekday: "short" }).format(date);
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", day: "numeric" }).format(date);
  const month = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", month: "short" }).format(date);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
  return weekday + " " + day + " " + month + " · " + time + " " + tx("MYT");
}

function stepBadge(offsetMs: number, live: boolean): string {
  if (live && offsetMs === 0) return tx("Live Now");
  const hours = Math.round(offsetMs / STEP_MS) * 8;
  if (hours === 0) return tx("Live Now");
  return (hours > 0 ? "+" : "−") + Math.abs(hours) + "h";
}

function clockLabel(person: OnDutyPerson): string {
  if (person.clockStatus === "clocked_in") return tx("Clocked in");
  if (person.clockStatus === "on_ot") return tx("On OT");
  return tx("Scheduled");
}

function clockTone(person: OnDutyPerson): string {
  if (person.clockStatus === "clocked_in") return "p-green";
  if (person.clockStatus === "on_ot") return "p-amber";
  return "p-blue";
}

export function OnDutyScreen() {
  const liveMode = isLiveServerMode();
  const [offsetMs, setOffsetMs] = useState(0);
  const [snapshot, setSnapshot] = useState<OnDutySnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const viewedAt = useMemo(() => new Date(Date.now() + offsetMs), [offsetMs]);
  const compareAt = offsetMs === 0 ? null : new Date(viewedAt.getTime() - Math.sign(offsetMs) * STEP_MS);

  useEffect(() => {
    if (!liveMode) {
      console.info("on_duty.preview_skipped", "live server connection required");
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    setSnapshot(null);
    const atIso = new Date(Date.now() + offsetMs).toISOString();
    const compareIso = offsetMs === 0 ? undefined : new Date(Date.now() + offsetMs - Math.sign(offsetMs) * STEP_MS).toISOString();
    void apiGetOnDuty({ at: atIso, compareAt: compareIso })
      .then((data) => {
        if (cancelled) {
          console.info("on_duty.load_discarded_stale");
          return;
        }
        setSnapshot(data);
      })
      .catch((err) => {
        if (cancelled) {
          console.info("on_duty.load_error_discarded_stale");
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        console.error("on_duty.load_failed", message);
        setError(message || tx("Could not load On Duty."));
        setSnapshot(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [liveMode, offsetMs]);

  if (!liveMode) {
    return (
      <div className="box" data-testid="on-duty-preview">
        {tx("On Duty needs a live server connection.")}
      </div>
    );
  }

  return (
    <div data-testid="on-duty-screen">
      <div className="box">
        <div className="row">
          <div>
            <h3 className="h3" style={{ marginBottom: 2 }}>{formatMytHeader(viewedAt.toISOString())}</h3>
            <div className="small">{tx("Who is working, including OT")}</div>
          </div>
          <span className={"pill " + (offsetMs === 0 ? "p-green" : "p-blue")} data-testid="on-duty-clock-badge">
            {stepBadge(offsetMs, Boolean(snapshot?.live) || offsetMs === 0)}
          </span>
        </div>
        <div className="row-start" style={{ marginTop: 12, gap: 8 }}>
          <button className="btn grey sm" data-testid="on-duty-back-8h" disabled={loading} onClick={() => setOffsetMs((v) => v - STEP_MS)}>
            {tx("−8h")}
          </button>
          <button className="btn blue" data-testid="on-duty-forward-8h" disabled={loading} onClick={() => setOffsetMs((v) => v + STEP_MS)}>
            {tx("Forward +8h")}
          </button>
          <button className="btn outline sm" data-testid="on-duty-now" disabled={loading || offsetMs === 0} onClick={() => setOffsetMs(0)}>
            {tx("Now")}
          </button>
        </div>
      </div>

      {loading && <div className="box small">{tx("Loading On Duty...")}</div>}
      {error && <div className="box red">{error}</div>}

      {snapshot && !loading && (
        <>
          <div className="box" data-testid="on-duty-summary">
            <div className="row-start" style={{ gap: 8 }}>
              <span className="pill p-blue">{tx("Total on duty")}: {snapshot.totalOnDuty}</span>
              <span className="pill p-amber">{tx("On OT")}: {snapshot.totalOnOt}</span>
              {snapshot.departments.map((dept) => (
                <span key={dept.department} className="pill p-grey">
                  {tx(dept.department)} · {dept.onDutyCount}
                  {dept.otCount ? " · " + tx("OT") + " " + dept.otCount : ""}
                </span>
              ))}
            </div>
          </div>

          {compareAt && (
            <div className="box" data-testid="on-duty-changes">
              <h3 className="h3">{tx("Changes from previous 8h")}</h3>
              <div className="small" style={{ fontWeight: 700, marginBottom: 6 }}>{tx("Came On Duty")}</div>
              {snapshot.cameOnDuty.length === 0 ? (
                <div className="small">{tx("No staff came on duty.")}</div>
              ) : (
                <div className="row-start" style={{ gap: 6, marginBottom: 10 }}>
                  {snapshot.cameOnDuty.map((person) => (
                    <span key={"came-" + person.userId} className="pill p-green">{person.displayName}</span>
                  ))}
                </div>
              )}
              <div className="small" style={{ fontWeight: 700, marginBottom: 6 }}>{tx("Went Off Duty")}</div>
              {snapshot.wentOffDuty.length === 0 ? (
                <div className="small">{tx("No staff went off duty.")}</div>
              ) : (
                <div className="row-start" style={{ gap: 6 }}>
                  {snapshot.wentOffDuty.map((person) => (
                    <span key={"went-" + person.userId} className="pill p-amber">{person.displayName}</span>
                  ))}
                </div>
              )}
            </div>
          )}

          {snapshot.departments.length === 0 && (
            <div className="box">{tx("No staff on duty at this time.")}</div>
          )}

          {snapshot.departments.map((dept) => (
            <section key={dept.department} className="group-section" data-testid={"on-duty-dept-" + dept.department}>
              <div className="group-hdr">
                <div className="group-title">{tx(dept.department)}</div>
                <span className="group-sub">{dept.onDutyCount} · {tx("OT")} {dept.otCount}</span>
              </div>
              {dept.staff.map((person) => (
                <div key={person.userId} className="box" data-testid={"on-duty-person-" + person.userId}>
                  <div className="row">
                    <div>
                      <strong>{person.displayName}</strong>
                      <div className="small">
                        {person.shiftCode ? person.shiftCode : tx("Unscheduled")}
                        {person.shiftWindow ? " · " + person.shiftWindow : ""}
                      </div>
                    </div>
                    <span className={"pill " + clockTone(person)}>{clockLabel(person)}</span>
                  </div>
                  {(person.type === "ot" || person.type === "shift+ot") && (
                    <div className="row-start" style={{ marginTop: 8, gap: 6 }}>
                      <span className="pill p-amber">{tx("OT")}</span>
                      {person.otWindow && <span className="small">{person.otWindow}</span>}
                    </div>
                  )}
                </div>
              ))}
            </section>
          ))}
        </>
      )}
    </div>
  );
}
