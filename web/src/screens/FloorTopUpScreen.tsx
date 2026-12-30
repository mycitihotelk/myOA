import { tx } from "../i18nV33";
import React, { useEffect, useState } from "react";
import { AppState } from "../data";
import { StaffProfile, displayName } from "../types";
import {
  ackLocalTopUpNotice,
  floorShortage,
  floorTopUpAccessOf,
  staffUidOf,
  stockText,
  topUpFloor,
} from "../allocation";
import { runHkAction } from "../hkLive";
import { CORE_ITEMS, sumStock, type Stock } from "../hkWorkflowCore";

function fmtDueHhMm(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleTimeString("en-GB", { timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", minute: "2-digit", hour12: false });
}

export function FloorTopUpScreen({ state, setState, staff, onToast, onDone }: {
  state: AppState;
  setState: React.Dispatch<React.SetStateAction<AppState>>;
  staff: StaffProfile;
  onToast: (msg: string) => void;
  onDone?: () => void;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busyFloor, setBusyFloor] = useState<number | null>(null);
  const [busyNotice, setBusyNotice] = useState<string | null>(null);
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  const access = floorTopUpAccessOf(state, staff, nowMs);
  const uid = staffUidOf(state, staff);
  if (!access.canOpen) {
    console.info("Floor top-up screen skipped: viewer is not the assigned person", { uid });
    return (
      <div className="box" data-testid="floor-topup-denied">
        <strong>{tx("No Floor Linen Store top-up is assigned to you.")}</strong>
      </div>
    );
  }
  const headerFloor = access.headerFloor;
  return (
    <div data-testid="floor-topup-screen">
      <div className="box soft row">
        <strong>{headerFloor != null ? tx("Floor") + " " + headerFloor + " " + tx("Linen Store Top-Up") : tx("Floor Linen Store Top-Up")}</strong>
      </div>
      {access.notices.map((n) => (
        <div key={n.id} className="box" data-testid={"topup-reassigned-" + n.floor} style={{ marginTop: 8, borderLeft: "3px solid #d97706" }}>
          <strong>{tx("Floor")} {n.floor} {tx("linen top-up has been reassigned to")} {n.newAssigneeName}.</strong>
          <button
            className="btn amber sm"
            style={{ marginTop: 8 }}
            data-testid={"topup-reassigned-ok-" + n.id}
            disabled={busyNotice === n.id}
            onClick={() => {
              if (busyNotice) {
                console.info("hk_topup_reassignment_ack skipped: already in progress", { noticeId: n.id, uid });
                return;
              }
              setBusyNotice(n.id);
              void (async () => {
                const res = await runHkAction(setState, (s) => ackLocalTopUpNotice(s, n.id, uid), { action: "ack_topup_reassignment", noticeId: n.id }, onToast);
                setBusyNotice(null);
                if (!res) {
                  console.info("hk_topup_reassignment_ack failed", { noticeId: n.id, uid });
                  return;
                }
                if (!access.duties.length && access.notices.filter((x) => x.id !== n.id).length === 0 && !access.waits.length) onDone?.();
              })();
            }}
          >
            {tx("OK Noted")}
          </button>
        </div>
      ))}
      {access.duties.map((duty) => {
        const items = duty.items && sumStock(duty.items) ? duty.items : floorShortage(state, duty.floor);
        const due = fmtDueHhMm(duty.dueAt);
        const remainMs = Date.parse(duty.dueAt) - nowMs;
        const remainMin = Math.max(0, Math.ceil(remainMs / 60_000));
        const overdue = remainMs <= 0;
        const rows = CORE_ITEMS.filter((k) => (items[k] || 0) > 0);
        return (
          <div key={"duty-" + duty.floor} className="box" data-testid={"floor-topup-" + duty.floor} style={{ marginTop: 8, borderLeft: "3px solid #d97706" }}>
            <strong>{tx("Urgent, top up Linen Store Floor")} {duty.floor} {tx("with the following")}</strong>
            <div className="small" style={{ marginTop: 4 }}>{tx("Complete within 15 minutes (by")} {due}{")"}{overdue ? " · " + tx("Overdue, complete the top-up now") : " · " + remainMin + " " + tx("min remaining")}</div>
            <div className="tbl-wrap" style={{ marginTop: 8 }}>
              <table className="tbl">
                <thead>
                  <tr>
                    <th>{tx("Item")}</th>
                    <th>{tx("Qty")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((k) => (
                    <tr key={k}>
                      <td>{k}</td>
                      <td>{items[k]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button
              className="btn amber sm"
              style={{ marginTop: 8, whiteSpace: "normal" }}
              data-testid={"floor-topup-btn-" + duty.floor}
              disabled={busyFloor === duty.floor}
              onClick={() => {
                if (busyFloor != null) {
                  console.info("hk_topup_completed skipped: already in progress", { floor: duty.floor, uid });
                  return;
                }
                setBusyFloor(duty.floor);
                void (async () => {
                  const res = await runHkAction(setState, (s) => topUpFloor(s, duty.floor, displayName(staff), duty.room ? "Room " + duty.room : "Floor shortage"), { action: "top_up", floor: duty.floor, room: duty.room }, onToast);
                  setBusyFloor(null);
                  if (!res) {
                    console.info("hk_topup_completed failed", { floor: duty.floor, uid });
                    return;
                  }
                  const moved = (res.moved || {}) as Stock;
                  const unfilled = (res.unfilled || {}) as Stock;
                  const movedText = stockText(moved);
                  const shortText = stockText(unfilled);
                  if (sumStock(unfilled)) onToast(tx("Moved from Main HK Store") + ": " + (movedText || "0") + " · " + tx("Main HK Store still short") + ": " + shortText);
                  else onToast(tx("Moved from Main HK Store") + ": " + (movedText || String(sumStock(items))));
                  onDone?.();
                })();
              }}
            >
              {tx("Taken from Main Store & Top-Up Done")}
            </button>
          </div>
        );
      })}
      {access.waits.map((duty) => {
        const due = fmtDueHhMm(duty.dueAt);
        return (
          <div key={"wait-" + duty.floor} className="box" data-testid={"floor-topup-wait-" + duty.floor} style={{ marginTop: 8, borderLeft: "3px solid #d97706" }}>
            <div className="small">{duty.assigneeName} {tx("has been assigned to collect the Floor")} {duty.floor} {tx("shortfall (due by")} {due}{")."}</div>
          </div>
        );
      })}
    </div>
  );
}
