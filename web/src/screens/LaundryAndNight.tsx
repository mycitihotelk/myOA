import { tx } from "../i18nV33";
import React, { useState } from "react";
import { AppState, LINEN_KEYS, nowTime } from "../data";
import { LinenKey, NightJdTask, StaffProfile } from "../types";
import { Icon } from "../icons";
import { isLiveServerMode } from "../apiClient";
import { klDateOffset, klDateLabel, type StaffAppState } from "../staffData";
import { availableClean, hasVariance, sumStock, type Stock } from "../hkWorkflowCore";
import { runHkAction } from "../hkLive";
import { NIGHT_CHECKLIST_DEFAULT } from "../liveAdapter";
import { AttendantFloorStores, EndShiftCheck, ManagerFloorStores, NightFloorPrep } from "./FloorStores";
import { ClockInGateCard } from "./ClockInGate";
import type { ShiftPunchResult } from "./AttendanceScreens";

interface Props {
  state: AppState;
  setState: React.Dispatch<React.SetStateAction<AppState>>;
  staff: StaffProfile;
  onToast: (msg: string) => void;
  clockedIn?: boolean;
  onClockIn?: () => Promise<ShiftPunchResult>;
  sa?: StaffAppState;
}

export function LaundryScreen({ state, setState, staff, onToast, clockedIn = true, onClockIn, sa }: Props) {
  const isManager = staff.role === "supervisor" || staff.role === "hod" || staff.role === "admin" || staff.role === "hm";
  const [attTab, setAttTab] = useState<"live" | "end">("live");
  const [mgrTab, setMgrTab] = useState<"attendants" | "flow" | "sendout" | "external" | "inspect">("attendants");

  const [partialRet, setPartialRet] = useState<Record<string, Record<string, number>>>({});
  const [claimBatchId, setClaimBatchId] = useState<string | null>(null);
  const [claimType, setClaimType] = useState<"Missing" | "Damaged" | "Rewash" | "Quality">("Missing");
  const [claimItem, setClaimItem] = useState<string>("Bedsheet Q");
  const [claimQty, setClaimQty] = useState<number>(1);
  const [claimNote, setClaimNote] = useState<string>("");
  const [invDraft, setInvDraft] = useState<Record<string, { ref: string; billed: string }>>({});
  const emptyLinenRec = { "Bedsheet T": 0, "Bedsheet Q": 0, "Duvet T": 0, "Duvet Q": 0, "P.case": 0, "B.towel": 0, "B.mat": 0 };

  // Manager Send Out states
  const liveLaundry = isLiveServerMode();
  const [sendNormal, setSendNormal] = useState<Record<LinenKey, number>>(liveLaundry ? { ...emptyLinenRec } : {
    "Bedsheet T": 14, "Bedsheet Q": 36, "Duvet T": 12, "Duvet Q": 24, "P.case": 64, "B.towel": 52, "B.mat": 22,
  });
  const [sendStain, setSendStain] = useState<Record<LinenKey, number>>(liveLaundry ? { ...emptyLinenRec } : {
    "Bedsheet T": 1, "Bedsheet Q": 4, "Duvet T": 1, "Duvet Q": 2, "P.case": 3, "B.towel": 5, "B.mat": 1,
  });
  const [sendContractor, setSendContractor] = useState(liveLaundry ? "External Laundry" : "KL Fresh Linen Sdn Bhd");
  const [sendExpectedReturn, setSendExpectedReturn] = useState(liveLaundry ? "" : "20 Dec, 2:00 PM");
  const [reduceComment, setReduceComment] = useState("");
  const [showWaPreview, setShowWaPreview] = useState(false);

  if (!clockedIn && (staff.role === "attendant" || staff.role === "night_hk" || staff.role === "supervisor")) {
    return (
      <ClockInGateCard
        title={tx("Clock-In Required Before Laundry & Linen Store Operations")}
        detail={<>{tx("Start-of-Shift hard-block is enforced for")} {staff.shortLabel}{tx(". Clock in with Hotel GPS first.")}</>}
        onClockIn={onClockIn}
        sa={sa}
        staff={staff}
      />
    );
  }

  if (!isManager) {
    return (
      <div>
        <div className="seg">
          <button className={attTab === "live" ? "active" : ""} onClick={ () => setAttTab("live")}>
            {tx("Floor Linen Stores")}
          </button>
          <button className={attTab === "end" ? "active" : ""} onClick={ () => setAttTab("end")}>
            {tx("End of Shift")}
          </button>
        </div>
        {attTab === "live" && <AttendantFloorStores state={state} setState={setState} staff={staff} onToast={onToast} />}
        {attTab === "end" && (staff.role === "night_hk" || state.hkAttendants.some((a) => a.uid === staff.id && (a.night || a.status === "Night Shift"))
          ? <div className="box small">{tx("Night Shift ends with your Attendance clock-out. Floor Linen Store checks are done by day attendants.")}</div>
          : <EndShiftCheck state={state} setState={setState} staff={staff} onToast={onToast} />)}
      </div>
    );
  }

  // Supervisor / HOD / Admin Laundry Hub
  const exceptions = state.floorStores.filter((s) => s.reconciliation && hasVariance(s.reconciliation) && !s.reconciliation.approvedBy);
  const sumRec = (r: Record<LinenKey, number>) => LINEN_KEYS.reduce((s, k) => s + r[k], 0);
  const totalCleanInv = LINEN_KEYS.reduce((s, k) => s + state.linenInventory[k].normal, 0);
  const totalStainedInv = LINEN_KEYS.reduce((s, k) => s + state.linenInventory[k].stained, 0);
  const totalFloorClean = state.floorStores.reduce((t, s) => t + sumStock(availableClean(s), LINEN_KEYS), 0);
  const totalFloorSoiled = state.floorStores.reduce((t, s) => t + (s.reconciliation ? 0 : sumStock(s.dirty) + sumStock(s.stained)), 0);
  const totalSoiledHolding = sumStock(state.soiledHolding.dirty) + sumStock(state.soiledHolding.stained);
  const totalExtOut = state.externalBatches.reduce((s, b) => s + b.items.reduce((x, i) => x + (i.sent - i.returned), 0), 0);
  const totalDiscard = sumRec(state.discardBin);

  const expectedFloorDirty: Record<LinenKey, number> = liveLaundry
    ? (Object.fromEntries(LINEN_KEYS.map((k) => [k, state.soiledHolding.dirty[k] || 0])) as Record<LinenKey, number>)
    : { "Bedsheet T": 14, "Bedsheet Q": 36, "Duvet T": 12, "Duvet Q": 24, "P.case": 64, "B.towel": 52, "B.mat": 22 };
  const returnedPieces = state.externalBatches.reduce((s, b) => s + b.items.reduce((x, i) => x + (i.returned || 0), 0), 0);
  const passedToCleanPieces = state.externalBatches.filter((b) => b.passedToClean).reduce((s, b) => s + b.items.reduce((x, i) => x + (i.returned || 0), 0), 0);
  const pendingInspectionPieces = Math.max(0, returnedPieces - passedToCleanPieces);
  const anyReduced = LINEN_KEYS.some((k) => sendNormal[k] < expectedFloorDirty[k]);
  const takeSoiled = (have: Stock, sent: Record<LinenKey, number>): Stock => Object.fromEntries(LINEN_KEYS.map((k) => [k, Math.max(0, (have[k] || 0) - sent[k])]).filter(([, v]) => (v as number) > 0));

  return (
    <div>
      <div className="seg">
        <button className={mgrTab === "attendants" ? "active" : ""} onClick={ () => setMgrTab("attendants")}>
          {tx("Floor Stores (")}{exceptions.length} {tx("Exc)")}
        </button>
        <button className={mgrTab === "flow" ? "active" : ""} onClick={ () => setMgrTab("flow")}>
          {tx("8-Stage Flow")}
        </button>
        <button className={mgrTab === "sendout" ? "active" : ""} onClick={ () => setMgrTab("sendout")}>
          {tx("Send Out")}
        </button>
        <button className={mgrTab === "external" ? "active" : ""} onClick={ () => setMgrTab("external")}>
          {tx("External Laundry")}
        </button>
        <button className={mgrTab === "inspect" ? "active" : ""} onClick={ () => setMgrTab("inspect")}>
          {tx("Return Inspection")}
        </button>
      </div>

      {mgrTab === "attendants" && <ManagerFloorStores state={state} setState={setState} staff={staff} onToast={onToast} />}

      {mgrTab === "flow" && (
        <div className="grid-4">
          {[
            { stage: tx("1. Clean Inventory"), count: totalCleanInv, note: tx("Main HK Store"), tone: "p-green" },
            { stage: tx("2. Floor Linen Stores"), count: totalFloorClean, note: tx("Clean on Floors 1–8"), tone: "p-blue" },
            { stage: tx("3. Soiled Holding"), count: totalSoiledHolding + totalFloorSoiled, note: tx("Dirty & stained for Laundry"), tone: "p-blue" },
            { stage: tx("4. External Laundry"), count: totalExtOut, note: tx("With contractor"), tone: "p-amber" },
            { stage: tx("5. Return Inspection"), count: liveLaundry ? pendingInspectionPieces : 14, note: tx("Pending QC check"), tone: "p-violet" },
            { stage: tx("6. Clean Return"), count: liveLaundry ? passedToCleanPieces : 148, note: tx("Verified today"), tone: "p-green" },
            { stage: tx("7. Stained Linen"), count: totalStainedInv, note: tx("Separate stain bin"), tone: "p-amber" },
            { stage: tx("8. Discard Bin"), count: totalDiscard, note: tx("Condemned / torn"), tone: "p-red" },
          ].map((s) => (
            <div key={s.stage} className="kpi-card">
              <div className="kpi-label">{s.stage}</div>
              <div className="kpi-num">{s.count}</div>
              <span className={`pill ${s.tone}`} style={{ marginTop: 6 }}>{s.note}</span>
            </div>
))}
        </div>
)}

      {mgrTab === "sendout" && (
        <div className="box">
          <h3 className="h3">{tx("Send Out to External Laundry Contractor")}</h3>
          {liveLaundry && (
            <div className="grid-2" style={{ gap: 6, marginBottom: 10 }}>
              <div>
                <label className="small" style={{ fontWeight: 700 }}>{tx("Contractor")}</label>
                <input className="inp" aria-label={tx("External laundry contractor")} value={sendContractor} onChange={(e) => setSendContractor(e.target.value)} placeholder={tx("External Laundry")} />
              </div>
              <div>
                <label className="small" style={{ fontWeight: 700 }}>{tx("Expected return")}</label>
                <input className="inp" aria-label={tx("Expected return")} value={sendExpectedReturn} onChange={(e) => setSendExpectedReturn(e.target.value)} placeholder={tx("Expected return date & time")} />
              </div>
            </div>
          )}
          <div className="small" style={{ marginBottom: 10 }}>
            {tx("Combines")} <strong>{tx("Dirty Linen from Floor")}</strong> {tx("and")} <strong>{tx("Laundry after Stain Removal")}</strong>.
          </div>
          <div className="row" style={{ flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
            <span className="small">{tx("Soiled Holding from Floor Linen Stores:")} {sumStock(state.soiledHolding.dirty)} {tx("dirty ·")} {sumStock(state.soiledHolding.stained)} {tx("stained")}</span>
            <button className="btn outline sm" disabled={!totalSoiledHolding} onClick={() => {
              setSendNormal(Object.fromEntries(LINEN_KEYS.map((k) => [k, state.soiledHolding.dirty[k] || 0])) as Record<LinenKey, number>);
              setSendStain(Object.fromEntries(LINEN_KEYS.map((k) => [k, state.soiledHolding.stained[k] || 0])) as Record<LinenKey, number>);
            }}>{tx("Load Soiled Holding")}</button>
          </div>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>{tx("Linen Item")}</th>
                  <th>{tx("Dirty Linen from Floor")}</th>
                  <th>{tx("Laundry after Stain Removal")}</th>
                  <th>{tx("Total Sending")}</th>
                </tr>
              </thead>
              <tbody>
                {LINEN_KEYS.map((k) => (
                  <tr key={k}>
                    <td><strong>{k}</strong></td>
                    <td>
                      <div className="stepper">
                        <button className="step-btn" onClick={ () => setSendNormal((p) => ({ ...p, [k]: Math.max(0, p[k] - 1) }))}>−</button>
                        <span className="step-val">{sendNormal[k]}</span>
                        <button className="step-btn" onClick={ () => setSendNormal((p) => ({ ...p, [k]: p[k] + 1 }))}>+</button>
                      </div>
                    </td>
                    <td>
                      <div className="stepper">
                        <button className="step-btn" onClick={ () => setSendStain((p) => ({ ...p, [k]: Math.max(0, p[k] - 1) }))}>−</button>
                        <span className="step-val">{sendStain[k]}</span>
                        <button className="step-btn" onClick={ () => setSendStain((p) => ({ ...p, [k]: p[k] + 1 }))}>+</button>
                      </div>
                    </td>
                    <td><strong>{sendNormal[k] + sendStain[k]}</strong></td>
                  </tr>
))}
              </tbody>
            </table>
          </div>

          {anyReduced && (
            <div className="box amber" style={{ marginTop: 12 }}>
              <strong>{tx("Quantity reduced below floor dirty count:")}</strong> {tx("Please enter a mandatory reason.")}
              <input
                className="inp"
                style={{ marginTop: 6 }}
                placeholder={tx("Reason for holding back items...")}
                value={reduceComment}
                onChange={(e) => setReduceComment(e.target.value)}
              />
            </div>
)}

          <div className="row-start" style={{ marginTop: 12 }}>
            <button
              className="btn blue"
              disabled={anyReduced && !reduceComment.trim()}
              onClick={ () => {
                const newBatch = {
                  id: "eb-" + Date.now() + "-" + Math.floor(Math.random() * 1000),
                  batchNo: liveLaundry ? "EXT-" + klDateOffset(0).slice(0, 4) + "-" + klDateOffset(0).slice(5).replace("-", "") : "EXT-2026-1219N",
                  kind: "Normal" as const,
                  sentAt: nowTime(),
                  sentBy: staff.shortLabel,
                  expectedReturn: liveLaundry ? sendExpectedReturn.trim() : "20 Dec, 2:00 PM",
                  contractor: liveLaundry ? (sendContractor.trim() || "External Laundry") : "KL Fresh Linen Sdn Bhd",
                  status: "Out" as const,
                  items: LINEN_KEYS.map((k) => ({ name: k, sent: sendNormal[k] + sendStain[k], returned: 0, missing: 0 })),
                };
                setState((prev) => ({ ...prev, externalBatches: [newBatch, ...prev.externalBatches] }));
                if (totalSoiledHolding) {
                  void runHkAction(setState, (p) => ({ ...p, soiledHolding: { ...p.soiledHolding, dirty: takeSoiled(p.soiledHolding.dirty, sendNormal) } }), { action: "send_soiled", category: "dirty", items: sendNormal }, onToast)
                    .then(() => runHkAction(setState, (p) => ({ ...p, soiledHolding: { ...p.soiledHolding, stained: takeSoiled(p.soiledHolding.stained, sendStain) } }), { action: "send_soiled", category: "stained", items: sendStain }, onToast));
                }
                onToast(`Laundry batch ${newBatch.batchNo} dispatched by ${staff.shortLabel}`);
                setMgrTab("external");
              }}
            >
              {tx("Confirm Send Out")}
            </button>
            <button className="btn outline" onClick={ () => setShowWaPreview((v) => !v)}>
              {showWaPreview ? tx("Hide Print / WhatsApp Summary") : tx("Print / WhatsApp Summary")}
            </button>
          </div>

          {showWaPreview && (
            <div className="box soft" style={{ marginTop: 12, marginBottom: 0, fontFamily: "monospace", fontSize: 13 }}>
              <div><strong>{tx("MyCiti Hotel — External Laundry Dispatch")}</strong></div>
              <div>{tx("Prepared by:")} {staff.shortLabel} · {liveLaundry ? klDateLabel() : tx("19 Dec 2026")}</div>
              {LINEN_KEYS.map((k) => (
                <div key={k}>• {k}: {sendNormal[k]} {tx("floor +")} {sendStain[k]} {tx("stain =")} {sendNormal[k] + sendStain[k]} {tx("pcs")}</div>
))}
            </div>
)}
        </div>
)}

      {mgrTab === "external" && (
        <div>
          {state.externalBatches.map((b) => (
            <div key={b.id} className={`box ${b.status === "Partial Return" ? "amber" : ""}`}>
              <div className="row" style={{ marginBottom: 8 }}>
                <div>
                  <div className="row-start">
                    <strong>{b.batchNo}</strong>
                    <span className={`pill ${b.kind === "Stain" ? "p-amber" : "p-blue"}`}>{tx(b.kind)} {tx("Batch")}</span>
                    <span className={`pill ${b.status === "Returned" ? "p-green" : b.status === "Partial Return" ? "p-red" : "p-grey"}`}>
                      {tx(b.status)}
                    </span>
                  </div>
                  <div className="small" style={{ marginTop: 4 }}>
                    {b.contractor} {tx("· Sent by")} <strong>{b.sentBy}</strong> ({b.sentAt}{tx(") · Expected return:")} <strong>{b.expectedReturn || "—"}</strong>
                  </div>
                </div>
                {b.status !== "Returned" && (
                  <button
                    className="btn green sm"
                    onClick={ () => {
                      setState((prev) => ({
                        ...prev,
                        externalBatches: prev.externalBatches.map((x) =>
                          x.id === b.id
                            ? {
                                ...x,
                                status: "Returned",
                                items: x.items.map((it) => ({ ...it, returned: it.sent, missing: 0 })),
                                note: `Full balance received by ${staff.shortLabel} at ${nowTime()}`,
                              }
                            : x
),
                      }));
                      onToast(`Batch ${b.batchNo} full return received by ${staff.shortLabel}`);
                    }}
                  >
                    {b.status === "Partial Return" ? tx("Mark Missing Balance Received") : tx("Receive Full Return")}
                  </button>
)}
              </div>
              <div className="tbl-wrap">
                <table className="tbl">
                  <thead>
                    <tr><th>{tx("Item")}</th><th>{tx("Sent")}</th><th>{tx("Returned")}</th><th>{tx("Short / Missing")}</th></tr>
                  </thead>
                  <tbody>
                    {b.items.map((it) => (
                      <tr key={it.name}>
                        <td><strong>{it.name}</strong></td>
                        <td>{it.sent}</td>
                        <td>{it.returned}</td>
                        <td>
                          {it.missing > 0 ? (
                            <span className="pill p-red">{it.missing} {tx("missing")}</span>
                          ) : (
                            <span className="pill p-green">0</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {b.note && <div className="small" style={{ marginTop: 8 }}><strong>{tx("Log:")}</strong> {b.note}</div>}
              {/* Linen Vendor Management: Signed Manifests, Partial Returns, Claims & Invoice Reconciliation */}
              <div className="box soft" style={{ marginTop: 10, marginBottom: 0 }}>
                <div className="row" style={{ marginBottom: 6, flexWrap: "wrap", gap: 6 }}>
                  <strong className="small">{tx("Linen Vendor Management")}</strong>
                  <div className="row-start" style={{ gap: 6, flexWrap: "wrap" }}>
                    {b.manifestSignedBy ? (
                      <span className="pill p-green">{tx("✓ Collection Signed (")}{b.manifestSignedBy})</span>
                    ) : (
                      <button className="btn outline sm" onClick={() => {
                        const t = nowTime();
                        setState((prev) => ({ ...prev, externalBatches: prev.externalBatches.map((x) => x.id === b.id ? { ...x, manifestSignedBy: staff.shortLabel, manifestSignedAt: t } : x) }));
                        onToast("Signed collection manifest for " + b.batchNo);
                      }}>{tx("Sign Collection Manifest")}</button>
                    )}
                    {b.deliverySignedBy ? (
                      <span className="pill p-green">{tx("✓ Delivery Signed (")}{b.deliverySignedBy})</span>
                    ) : (
                      <button className="btn outline sm" onClick={() => {
                        const t = nowTime();
                        setState((prev) => ({ ...prev, externalBatches: prev.externalBatches.map((x) => x.id === b.id ? { ...x, deliverySignedBy: staff.shortLabel, deliverySignedAt: t } : x) }));
                        onToast("Signed delivery manifest for " + b.batchNo);
                      }}>{tx("Sign Delivery Manifest")}</button>
                    )}
                  </div>
                </div>
                {b.status !== "Returned" && (
                  <div style={{ marginTop: 6, paddingTop: 6, borderTop: "1px solid #e2e8f0" }}>
                    <div className="small" style={{ fontWeight: 700, marginBottom: 4 }}>{tx("Record Actual Partial Return Quantities")}</div>
                    <div className="row-start" style={{ gap: 6, flexWrap: "wrap" }}>
                      {b.items.map((it: any) => (
                        <label key={it.name} className="small" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                          {it.name}:
                          <input
                            className="inp"
                            type="number"
                            min={0}
                            max={it.sent}
                            style={{ width: 64, padding: "4px 6px" }}
                            value={partialRet[b.id]?.[it.name] ?? it.returned}
                            onChange={(e) => setPartialRet((p) => ({ ...p, [b.id]: { ...(p[b.id] || {}), [it.name]: Math.max(0, Math.min(it.sent, Number(e.target.value) || 0)) } }))}
                          />
                        </label>
                      ))}
                      <button className="btn blue sm" onClick={() => {
                        const entered = partialRet[b.id] || {};
                        setState((prev) => ({
                          ...prev,
                          externalBatches: prev.externalBatches.map((x) => {
                            if (x.id !== b.id) return x;
                            const nextItems = x.items.map((it: any) => {
                              const ret = entered[it.name] !== undefined ? entered[it.name] : it.returned;
                              return { ...it, returned: ret, missing: Math.max(0, it.sent - ret) };
                            });
                            const totalMissing = nextItems.reduce((s: number, it: any) => s + it.missing, 0);
                            return { ...x, items: nextItems, status: totalMissing === 0 ? "Returned" : "Partial Return", deliverySignedBy: x.deliverySignedBy || staff.shortLabel, deliverySignedAt: x.deliverySignedAt || nowTime(), note: "Partial return recorded by " + staff.shortLabel + " (" + totalMissing + " short)" };
                          }),
                        }));
                        onToast("Updated return quantities & variance for " + b.batchNo);
                      }}>{tx("Save Partial Return")}</button>
                    </div>
                  </div>
                )}
                {/* Vendor Claims */}
                <div style={{ marginTop: 8, paddingTop: 6, borderTop: "1px solid #e2e8f0" }}>
                  <div className="row" style={{ marginBottom: 4 }}>
                    <span className="small" style={{ fontWeight: 700 }}>{tx("Vendor Claims (")}{(b.claims || []).length})</span>
                    <button className="btn outline sm" onClick={() => setClaimBatchId(claimBatchId === b.id ? null : b.id)}>{tx("+ Log Vendor Claim")}</button>
                  </div>
                  {(b.claims || []).map((c: any) => (
                    <div key={c.id} className="row small" style={{ padding: "4px 0" }}>
                      <span><span className={"pill " + (c.status === "Open" ? "p-red" : "p-green")}>{tx(c.type)}</span> {c.qty}× {c.item} — {c.note}</span>
                      {c.status === "Open" && (
                        <button className="btn green sm" onClick={() => {
                          setState((prev) => ({
                            ...prev,
                            externalBatches: prev.externalBatches.map((x) => x.id === b.id ? { ...x, claims: (x.claims || []).map((cl: any) => cl.id === c.id ? { ...cl, status: "Resolved" } : cl) } : x),
                          }));
                          onToast("Vendor claim marked Resolved.");
                        }}>{tx("Resolve")}</button>
                      )}
                    </div>
                  ))}
                  {claimBatchId === b.id && (
                    <div className="row-start" style={{ gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                      <select className="sel" style={{ maxWidth: 110 }} value={claimType} onChange={(e) => setClaimType(e.target.value as any)}>
                        <option value="Missing">{tx("Missing")}</option><option value="Damaged">{tx("Damaged")}</option><option value="Rewash">{tx("Rewash")}</option><option value="Quality">{tx("Quality")}</option>
                      </select>
                      <input className="inp" style={{ maxWidth: 120 }} value={claimItem} onChange={(e) => setClaimItem(e.target.value)} placeholder={tx("Item")} />
                      <input className="inp" type="number" min={1} style={{ width: 60 }} value={claimQty} onChange={(e) => setClaimQty(Math.max(1, Number(e.target.value) || 1))} />
                      <input className="inp" style={{ flex: 1, minWidth: 140 }} value={claimNote} onChange={(e) => setClaimNote(e.target.value)} placeholder={tx("Claim note...")} />
                      <button className="btn red sm" onClick={() => {
                        const cl = { id: "clm-" + Date.now(), type: claimType, item: claimItem.trim() || "Linen", qty: claimQty, note: claimNote.trim() || claimType + " reported", status: "Open" as const, createdAt: nowTime(), by: staff.shortLabel };
                        setState((prev) => ({ ...prev, externalBatches: prev.externalBatches.map((x) => x.id === b.id ? { ...x, claims: [...(x.claims || []), cl] } : x) }));
                        setClaimNote(""); setClaimBatchId(null);
                        onToast("Logged " + claimType + " vendor claim on " + b.batchNo);
                      }}>{tx("Submit Claim")}</button>
                    </div>
                  )}
                </div>
                {/* Invoice Reconciliation */}
                {(() => {
                  const retPieces = b.items.reduce((s: number, it: any) => s + (it.returned || 0), 0);
                  const rate = b.invoiceRatePerPiece || 2.5;
                  const expectedAmt = Number((retPieces * rate).toFixed(2));
                  const curInv = invDraft[b.id] || { ref: b.invoiceRef || "", billed: b.invoiceBilled != null ? String(b.invoiceBilled) : "" };
                  const billedNum = Number(curInv.billed || 0);
                  const diff = Number((billedNum - expectedAmt).toFixed(2));
                  return (
                    <div style={{ marginTop: 8, paddingTop: 6, borderTop: "1px solid #e2e8f0" }}>
                      <div className="small" style={{ fontWeight: 700, marginBottom: 4 }}>
                        {tx("Invoice Reconciliation ·")} {retPieces} {tx("returned pcs × RM")} {rate.toFixed(2)} = <strong>{tx("RM")} {expectedAmt.toFixed(2)}</strong>
                        {b.invoiceMatched && <span className="pill p-green" style={{ marginLeft: 6 }}>{tx("✓ Reconciled")}</span>}
                      </div>
                      <div className="row-start" style={{ gap: 6, flexWrap: "wrap" }}>
                        <input className="inp" style={{ maxWidth: 150 }} placeholder={tx("Invoice Ref")} value={curInv.ref} onChange={(e) => setInvDraft((p) => ({ ...p, [b.id]: { ...curInv, ref: e.target.value } }))} />
                        <input className="inp" type="number" step="0.01" style={{ maxWidth: 110 }} placeholder={tx("Billed RM")} value={curInv.billed} onChange={(e) => setInvDraft((p) => ({ ...p, [b.id]: { ...curInv, billed: e.target.value } }))} />
                        <button className="btn green sm" onClick={() => {
                          setState((prev) => ({
                            ...prev,
                            externalBatches: prev.externalBatches.map((x) => x.id === b.id ? { ...x, invoiceRef: curInv.ref, invoiceBilled: billedNum, invoiceExpected: expectedAmt, invoiceMatched: Math.abs(diff) < 0.01 } : x),
                          }));
                          onToast(Math.abs(diff) < 0.01 ? "Vendor invoice matched (RM " + expectedAmt.toFixed(2) + ")." : "Invoice variance flagged: RM " + diff.toFixed(2) + " difference.");
                        }}>{tx("Reconcile Invoice")}</button>
                        {curInv.billed !== "" && Math.abs(diff) >= 0.01 && (
                          <span className="pill p-amber">{tx("Variance RM")} {diff > 0 ? "+" : ""}{diff.toFixed(2)}</span>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>
          ))}
        </div>
      )}

      {mgrTab === "inspect" && (() => {
        const demoInspectionRows: { item: LinenKey; qty: number; note: string }[] = [
            { item: "Bedsheet Q" as LinenKey, qty: 38, note: "From EXT-2026-1218A" },
            { item: "B.towel" as LinenKey, qty: 50, note: "From EXT-2026-1218A" },
          ];
          const inspectionRows: { item: LinenKey; qty: number; note: string }[] = liveLaundry
            ? state.externalBatches
                .filter((b) => !b.passedToClean)
                .flatMap((b) => b.items.filter((it) => (it.returned || 0) > 0 && (LINEN_KEYS as string[]).includes(it.name)).map((it) => ({ item: it.name as LinenKey, qty: it.returned, note: "From " + b.batchNo })))
            : demoInspectionRows;
          return (
          <div className="box">
          <h3 className="h3">{tx("Return Inspection & Stained Linen Routing")}</h3>
          <div className="small" style={{ marginBottom: 12 }}>
            {tx("Inspect returned pieces from")} {liveLaundry ? tx("the external laundry contractor") : tx("KL Fresh Linen")} {tx("and route clean items back to store, persistent stains to Stained Bin, or torn items to Discard Bin.")}
          </div>
          {inspectionRows.length === 0 && (
            <div className="small" style={{ padding: "8px 0" }}>{tx("No returned external laundry batches awaiting inspection.")}</div>
          )}
          {inspectionRows.map((row) => (
            <div key={row.item + "|" + row.note} className="row" style={{ padding: "10px 0", borderBottom: "1px solid #edf3fb" }}>
              <div>
                <strong>{row.qty}× {row.item}</strong>
                <div className="small">{row.note}</div>
              </div>
              <div className="row-start">
                <button
                  className="btn green sm"
                  onClick={() => onToast(`${row.qty}× ${row.item} passed to Clean Inventory by ${staff.shortLabel}`)}
                >
                  {tx("Pass to Clean")}
                </button>
                <button
                  className="btn amber sm"
                  onClick={() => {
                    setState((prev) => ({
                      ...prev,
                      linenInventory: {
                        ...prev.linenInventory,
                        [row.item]: { ...prev.linenInventory[row.item], stained: prev.linenInventory[row.item].stained + 1 },
                      },
                    }));
                    onToast(`1× ${row.item} routed to Stained Linen by ${staff.shortLabel}`);
                  }}
                >
                  {tx("+1 Stained")}
                </button>
                <button
                  className="btn red sm"
                  onClick={() => {
                    setState((prev) => ({
                      ...prev,
                      discardBin: { ...prev.discardBin, [row.item]: prev.discardBin[row.item] + 1 },
                    }));
                    onToast(`1× ${row.item} moved to Discard Bin by ${staff.shortLabel}`);
                  }}
                >
                  {tx("+1 Discard")}
                </button>
              </div>
            </div>
          ))}
          </div>
          );
      })()}
    </div>
  );
}

export function NightPrepScreen({ state, setState, staff, onToast, clockedIn = true, onClockIn, sa }: Props) {
  const rs = state.settings.rosterStatus;
  if (!clockedIn && (staff.role === "night_hk" || staff.role === "attendant")) {
    return (
      <ClockInGateCard
        title={tx("Clock-In Required Before Night Preparations & D31 Duties")}
        detail={<>{tx("Start-of-Shift hard-block is enforced for")} {staff.shortLabel}{tx(". Clock in with Hotel GPS before accessing Night Preparations or D31 Duties.")}</>}
        onClockIn={onClockIn}
        sa={sa}
        staff={staff}
      />
    );
  }

  return (
    <div>
      {/* Next-Day Roster Escalation Banner */}
      {!isLiveServerMode() && <div className={rs === "confirmed" ? "box green" : rs === "alarm9pm" ? "chime-banner" : "alarm-banner"}>
        <div>
          <div className="row-start" style={{ marginBottom: 4 }}>
            <span className={`pill ${rs === "confirmed" ? "p-green" : rs === "alarm9pm" ? "p-amber" : "p-red"}`}>
              {rs === "confirmed"
                ? tx("Tomorrow's Roster Confirmed (Before 9:00 PM)")
                : rs === "alarm9pm"
                ? tx("9:00 PM Alarm · HK Manager Alerted")
                : tx("10:00 PM Escalation · Hotel Manager (Harvinder) Alerted")}
            </span>
          </div>
          <div className="small">
            {rs === "confirmed"
              ? tx("Assigned shifts carry forward automatically unless changed. Rooms are assigned dynamically as guests check out.")
              : tx("Duty roster must be confirmed so Night HK knows tomorrow's Housekeeping team.")}
          </div>
        </div>
        <div className="row-start">
          {(["confirmed", "alarm9pm", "alarm10pm"] as const).map((st) => (
            <button
              key={st}
              className={`btn sm ${rs === st ? "blue" : "grey"}`}
              onClick={() => setState((prev) => ({ ...prev, settings: { ...prev.settings, rosterStatus: st } }))}
            >
              {st === "confirmed" ? tx("Confirmed") : st === "alarm9pm" ? tx("9 PM Alarm") : tx("10 PM Alarm")}
            </button>
          ))}
        </div>
      </div>}

      <div style={{ marginBottom: 12 }}>
        <NightFloorPrep state={state} setState={setState} staff={staff} onToast={onToast} />
      </div>

      {/* Night Shift JD */}
      {(() => {
        const saved = state.nightJd.filter((x) => x.schedule === "Daily" || x.schedule === "Weekly");
        const checklist = saved.length || !isLiveServerMode() ? saved : NIGHT_CHECKLIST_DEFAULT;
        const doneCount = checklist.filter((x) => x.done || x.status === "done").length;
        const setNightStatus = (task: NightJdTask, status: "not_done" | "started" | "done") => {
          const at = nowTime();
          const who = staff.shortLabel || staff.name;
          void runHkAction(
            setState,
            (prev) => ({
              ...prev,
              nightJd: prev.nightJd.map((x) =>
                x.id === task.id
                  ? {
                      ...x,
                      status,
                      done: status === "done",
                      startedBy: status === "not_done" ? undefined : x.startedBy || who,
                      startedAt: status === "not_done" ? undefined : x.startedAt || at,
                      doneBy: status === "done" ? who : undefined,
                      doneAt: status === "done" ? at : undefined,
                    }
                  : x,
              ),
            }),
            { action: "night_checklist", taskId: task.id, status },
            onToast,
          );
        };
        return (
      <div className="box" data-testid="night-checklist">
        <div className="row" style={{ marginBottom: 10 }}>
          <div>
            <h3 className="h3" style={{ marginBottom: 2 }}>{tx("Night Shift Duties Checklist")}</h3>
            <div className="small">{tx("12 Daily tasks · 1 Weekly task · Configurable Stained Linen & Contractor prep")}</div>
          </div>
          <span className="pill p-blue" data-testid="night-checklist-count">
            {doneCount} / {checklist.length} {tx("done")}
          </span>
        </div>

        {checklist.map((task, idx) => {
          const st: "not_done" | "started" | "done" = task.status ?? (task.done ? "done" : "not_done");
          return (
          <div
            key={task.id}
            data-testid={"night-task-" + task.id}
            className={"check-row " + (st === "done" ? "done" : "")}
            style={{ alignItems: "flex-start", cursor: "default" }}
          >
            <div className="check-box">{st === "done" && <Icon name="check" size={14} />}</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700 }}>
                {idx + 1}. {task.title}
              </div>
              <div className="small" style={{ marginTop: 2 }}>
                <span className={"pill " + (task.schedule === "Daily" ? "p-blue" : "p-violet")} style={{ marginRight: 6 }}>
                  {task.schedule}
                </span>
                <span
                  className={"pill " + (st === "done" ? "p-green" : st === "started" ? "p-amber" : "p-grey")}
                  data-testid={"night-task-status-" + task.id}
                >
                  {st === "done" ? tx("Done") : st === "started" ? tx("Started") : tx("Not Done")}
                </span>
                {st === "started" && task.startedBy ? " " + tx("· Started by") + " " + task.startedBy + (task.startedAt ? " " + tx("at") + " " + task.startedAt : "") : ""}
                {st === "done" && task.doneBy ? " " + tx("· Completed by") + " " + task.doneBy + (task.doneAt ? " " + tx("at") + " " + task.doneAt : "") : ""}
              </div>
              <div className="row-start" style={{ gap: 6, marginTop: 6, flexWrap: "wrap" }}>
                {st === "not_done" && (
                  <button type="button" className="btn blue sm" data-testid={"night-task-start-" + task.id} onClick={() => setNightStatus(task, "started")}>{tx("Start")}</button>
                )}
                {st !== "done" && (
                  <button type="button" className="btn green sm" data-testid={"night-task-done-" + task.id} onClick={() => setNightStatus(task, "done")}>{tx("Done")}</button>
                )}
                {st !== "not_done" && (
                  <button type="button" className="btn outline sm" data-testid={"night-task-reset-" + task.id} onClick={() => setNightStatus(task, "not_done")}>{tx("Not Done")}</button>
                )}
              </div>
            </div>
          </div>
          );
        })}
      </div>
        );
      })()}
    </div>
  );
}
