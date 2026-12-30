import { tx } from "../i18nV33";
import React, { useState } from "react";
import { AppState, nowTime } from "../data";
import { PciCategory, PciRequest, StaffProfile, shownStaffName, displayName } from "../types";
import { Icon } from "../icons";
import { EXTRA_BED_LINEN_TEXT } from "../extraBed";
import { requestStayoverCleaning, runHkAction } from "../hkLive";
import { isLiveServerMode } from "../apiClient";
import { createLivePci, isActivePci, persistPci, refreshPci } from "../roomRequests";
import { StaffAppState } from "../staffData";
import { MYCITI_CLEANING_CHECKLISTS, linenNeedForRoom } from "../items";
import { PhotoCaptureButton } from "../components/PhotoCaptureButton";

interface Props {
  state: AppState;
  setState: React.Dispatch<React.SetStateAction<AppState>>;
  staff: StaffProfile;
  onToast: (msg: string) => void;
}

export function PciScreen({ state, setState, staff, onToast }: Props) {
  const isFo = staff.role === "fo" || staff.role === "fo_hod" || staff.role === "admin" || staff.role === "superuser" || staff.role === "hm";
  const isHk = staff.role === "attendant" || staff.role === "night_hk" || staff.role === "supervisor" || staff.role === "hod" || staff.role === "admin" || staff.role === "superuser" || staff.role === "hm";

  const [newRoom, setNewRoom] = useState("");
  const [damagePciId, setDamagePciId] = useState<string | null>(null);
  const [category, setCategory] = useState<PciCategory>("Fixtures");
  const [comment, setComment] = useState("");
  const [photo, setPhoto] = useState(false);
  const [photoUrl, setPhotoUrl] = useState("");
  const [resolutions, setResolutions] = useState<Record<string, string>>({});
  const [showFollowUp, setShowFollowUp] = useState(false);

  React.useEffect(() => {
    if (!isLiveServerMode()) return;
    void refreshPci(setState);
    const id = setInterval(() => void refreshPci(setState), 30_000);
    return () => clearInterval(id);
  }, [setState]);

  const patchPci = (id: string, patch: Partial<PciRequest>, body: Record<string, unknown>) => {
    setState((prev) => ({ ...prev, pciRequests: prev.pciRequests.map((p) => (p.id === id ? { ...p, ...patch } : p)) }));
    persistPci(setState, id, body, onToast);
  };

  const requestPci = async () => {
    const room = newRoom.trim();
    if (!room) {
      onToast("Please enter a room number.");
      return;
    }
    if (state.pciRequests.some((p) => p.room === room && isActivePci(p))) {
      onToast("An active PCI request already exists for Room " + room + ".");
      return;
    }
    if (isLiveServerMode()) {
      try {
        await createLivePci(setState, room);
      } catch (e) {
        onToast(e instanceof Error ? e.message : "Could not request PCI.");
        return;
      }
    } else {
      const req: PciRequest = { id: "pci-" + Date.now(), room, requestedBy: staff.shortLabel, requestedAt: nowTime(), waitMin: 0, status: "Pending" };
      setState((prev) => ({ ...prev, pciRequests: [req, ...prev.pciRequests] }));
    }
    setNewRoom("");
    onToast(`PCI chime alert sent for Room ${room} by ${staff.shortLabel}`);
  };

  const startPci = (p: PciRequest) => {
    patchPci(p.id, { status: "In Progress", inspector: staff.shortLabel, startedAt: nowTime() }, { action: "start" });
    onToast("PCI started for Room " + p.room);
  };

  const markAllOk = (id: string, room: string) => {
    patchPci(id, { status: "All OK", inspectedBy: staff.shortLabel, inspectedAt: nowTime() }, { action: "complete", outcome: "all_ok" });
    onToast(`Room ${room} PCI cleared (All OK) by ${staff.shortLabel} — Front Office notified`);
  };

  const containsCardDigits = (txt: string) => /(?:\d[ -]?){13,19}/.test(txt || "");

  const sendDamaged = (id: string, room: string) => {
    const note = comment.trim() || `Damaged ${category.toLowerCase()} noted during pre-checkout check.`;
    if (containsCardDigits(note)) {
      onToast("Blocked: Do not enter payment card numbers in PCI notes. Use a reference number only.");
      return;
    }
    if (!photo || !photoUrl) {
      console.info("PCI damage send blocked: damage photo missing for room " + room);
      onToast(tx("Damage photo is required before sending this PCI report."));
      return;
    }
    patchPci(id, { status: "Damaged", inspectedBy: staff.shortLabel, inspectedAt: nowTime(), category, comment: note, photo, photoUrl }, { action: "complete", outcome: "damaged", category, comment: note, photo, photoUrl });
    setDamagePciId(null);
    setComment("");
    setPhoto(false);
    setPhotoUrl("");
    onToast(`Damage report for Room ${room} sent to Front Office by ${staff.shortLabel}`);
  };

  const closePci = (p: PciRequest) => {
    if (p.status === "Damaged" && !isFo) {
      onToast("Blocked: Only Front Office can close a Damaged PCI.");
      return;
    }
    const typed = (resolutions[p.id] || "").trim() || (p.status === "Damaged" ? p.foDecision || "" : "");
    if (p.status !== "All OK" && !typed) {
      onToast("Please enter Front Office resolution / decision before closing a Damaged PCI.");
      return;
    }
    if (containsCardDigits(typed)) {
      onToast("Blocked: Do not enter payment card numbers in PCI resolution notes.");
      return;
    }
    const followUp = { foResolution: typed || "Deposit refunded in full.", closedBy: staff.shortLabel, closedAt: nowTime() };
    patchPci(p.id, { status: "Closed", ...followUp }, { action: "follow_up", followUp });
    onToast(`PCI for Room ${p.room} closed by ${staff.shortLabel}`);
  };

  const activeList = state.pciRequests.filter(isActivePci);
  const followUps = state.pciRequests.filter((p) => p.status === "All OK" || p.status === "Damaged");

  return (
    <div>
      {isFo && (
        <div className="box soft">
          <h3 className="h3">{tx("Request Pre-Checkout Inspection (PCI)")}</h3>
          <div className="small" style={{ marginBottom: 10 }}>
            {tx("Triggers an instant chime alert on Housekeeping's screen before returning the guest's deposit.")}
          </div>
          <div className="row-start">
            <select className="sel" style={{ maxWidth: 180 }} aria-label={tx("PCI room")} value={newRoom} onChange={(e) => setNewRoom(e.target.value)}>
              <option value="">{tx("Select room")}</option>
              {state.rooms.map((r) => r.number).map((rm) => (
                <option key={rm} value={rm}>{tx("Room")} {rm}</option>
              ))}
            </select>
            <button className="btn amber" data-testid="pci-request-btn" onClick={() => void requestPci()}>
              <Icon name="bell" size={16} /> {tx("Request PCI (Chime Alert)")}
            </button>
          </div>
        </div>
      )}

      <div data-testid="pci-active-list">
        <h3 className="h3" style={{ marginTop: 6 }}>{tx("Active PCI Requests (")}{activeList.length})</h3>
        <div className="small" style={{ marginBottom: 8 }}>{tx("Rooms waiting for or currently under Pre-Checkout Inspection. Completed inspections leave this list.")}</div>
        {activeList.length === 0 && (
          <div className="box">{tx("No active Pre-Checkout Inspections right now.")}</div>
        )}

        {activeList.map((p) => (
          <div key={p.id} data-testid={"pci-active-" + p.room} className={`box ${p.status === "Pending" ? "amber" : "soft"}`}>
            <div className="row">
              <div>
                <div className="row-start">
                  <strong style={{ fontSize: 18 }}>{tx("Room")} {p.room}</strong>
                  <span className={`pill ${p.status === "Pending" ? "p-amber" : "p-blue"}`} data-testid={"pci-status-" + p.room}>
                    {p.status === "Pending" ? tx("Waiting") + " · " + (p.waitMin ?? 0) + tx("m") : tx("In Progress")}
                  </span>
                </div>
                <div className="small" style={{ marginTop: 4 }}>
                  {tx("Requested by")} <strong>{p.requestedBy}</strong> {tx("at")} {p.requestedAt}
                  {p.status === "In Progress" && p.inspector ? " · " + tx("Started by") + " " + p.inspector + `${p.startedAt ? " " + tx("at") + " " + p.startedAt : ""}` : ""}
                </div>
              </div>
            </div>

            {p.status === "Pending" && isHk && (
              <div style={{ marginTop: 12 }}>
                <button className="btn blue" data-testid={"pci-start-" + p.room} onClick={() => startPci(p)}>{tx("Start Inspection")}</button>
              </div>
            )}

            {p.status === "In Progress" && isHk && (
              <div style={{ marginTop: 12 }}>
                <div className="row-start">
                  <button className="btn green" data-testid={"pci-ok-" + p.room} onClick={() => markAllOk(p.id, p.room)}>
                    {tx("✓ All OK — Release Deposit")}
                  </button>
                  <button className="btn red" data-testid={"pci-damage-" + p.room} onClick={() => setDamagePciId(damagePciId === p.id ? null : p.id)}>
                    {tx("Report Damage / Missing")}
                  </button>
                </div>

                {damagePciId === p.id && (
                  <div className="box" style={{ marginTop: 12, marginBottom: 0 }}>
                    <div className="small" style={{ fontWeight: 700, marginBottom: 8 }}>{tx("Select category:")}</div>
                    <div className="grid-4" style={{ marginBottom: 10 }}>
                      {(["Furniture", "Fixtures", "Linen", "Others"] as PciCategory[]).map((cat) => (
                        <button key={cat} className={`btn sm ${category === cat ? "blue" : "grey"}`} onClick={() => setCategory(cat)}>
                          {tx(cat)}
                        </button>
                      ))}
                    </div>
                    <textarea className="txt" placeholder={tx("Describe damage or missing item...")} value={comment} onChange={(e) => setComment(e.target.value)} />
                    <div className="row-start" style={{ marginTop: 10 }}>
                      <PhotoCaptureButton
                        slot={"pci-damage-" + p.id}
                        kind="PCI_DAMAGE"
                        label={tx("Take Photo")}
                        capturedUrl={photoUrl}
                        className={`btn sm ${photo ? "green" : "outline"}`}
                        onCaptured={(captured) => { setPhoto(true); setPhotoUrl(captured.dataUrl); }}
                        onError={(message) => onToast(message)}
                      >
                        <Icon name="camera" size={15} /> {photo ? tx("Damage Photo Attached ✓") : tx("Take Photo")}
                      </PhotoCaptureButton>
                      <button className="btn red sm" data-testid={"pci-send-damage-" + p.room} onClick={() => sendDamaged(p.id, p.room)}>
                        {tx("Send as Damaged to Front Office")}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {followUps.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <button type="button" className="btn outline sm" data-testid="pci-followup-toggle" aria-expanded={showFollowUp} onClick={() => setShowFollowUp((v) => !v)}>
            {showFollowUp ? tx("Hide") : tx("Show")} {tx("deposit & repair follow-up (")}{followUps.length})
          </button>
          {showFollowUp && (
            <div data-testid="pci-followup-list" style={{ marginTop: 8 }}>
              {followUps.map((p) => (
                <div key={p.id} className={`box ${p.status === "Damaged" ? "red" : "green"}`}>
                  <div className="row-start">
                    <strong style={{ fontSize: 18 }}>{tx("Room")} {p.room}</strong>
                    <span className={`pill ${p.status === "Damaged" ? "p-red" : "p-green"}`}>{tx(p.status)}</span>
                  </div>
                  <div className="small" style={{ marginTop: 4 }}>
                    {tx("Requested by")} <strong>{p.requestedBy}</strong> {tx("at")} {p.requestedAt}
                    {p.inspectedBy ? " · " + tx("Checked by") + " " + p.inspectedBy + " " + tx("at") + " " + p.inspectedAt : ""}
                  </div>
                  <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid rgba(0,0,0,0.08)" }}>
                    {p.status === "Damaged" && (
                      <div style={{ marginBottom: 10 }}>
                        <div className="row-start" style={{ marginBottom: 4 }}>
                          <span className="pill p-red">{p.category}</span>
                          {p.photo && <span className="photo-pill"><Icon name="camera" size={14} /> {tx("Photo attached")}</span>}
                        </div>
                        <div><strong>{tx("HK Note:")}</strong> {p.comment}</div>
                      </div>
                    )}
                    {p.status === "Damaged" ? (
                      <PciTwoActions p={p} state={state} staff={staff} isFo={isFo} setState={setState} onToast={onToast} onClose={() => closePci(p)} />
                    ) : isFo ? (
                      <div>
                        <input className="inp" placeholder={tx("Deposit refund note")} value={resolutions[p.id] || ""} onChange={(e) => setResolutions((prev) => ({ ...prev, [p.id]: e.target.value }))} />
                        <button className="btn blue sm" style={{ marginTop: 8 }} onClick={() => closePci(p)}>{tx("Save Action & Close PCI")}</button>
                      </div>
                    ) : (
                      <div className="small">{tx("Sent to Front Office — awaiting Front Office deposit action & close.")}</div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function NextReadyRoomScreen({ state, setState, staff, onToast, sa }: Props & { sa?: StaffAppState }) {
  const released = state.rooms.filter((r) => r.status === "Released");
  const cleaning = state.rooms
    .filter((r) => r.status === "Cleaning")
    .sort((a, b) => (a.remainingMin ?? 99) - (b.remainingMin ?? 99));

  const baseTypes: string[] = sa?.adminCfg.roomTypes.length ? sa.adminCfg.roomTypes.map((rt) => rt.name) : ["Standard", "Deluxe", "Family"];
  const typeNames: string[] = state.rooms.some((r) => r.type === "Superior") && !baseTypes.includes("Superior") ? ["Superior", ...baseTypes] : baseTypes;
  const byType: Record<string, typeof released> = Object.fromEntries(typeNames.map((tn) => [tn, released.filter((r) => r.type === tn)]));

  const [filterType, setFilterType] = useState<string>("All");
  const visibleReleased = filterType === "All" ? released : (byType[filterType] || []);

  const canSetStayoverType = staff.role === "fo" || staff.role === "fo_hod" || staff.role === "hod" || staff.role === "hm" || staff.role === "admin";
  const stayoverRooms = state.rooms.filter((r) => r.kind === "Stayover");
  const setStayoverCleaningType = (roomId: string, code: "MK" | "FMK") => {
    const t = nowTime();
    setState((prev) => ({
      ...prev,
      rooms: prev.rooms.map((r) =>
        r.id === roomId
          ? { ...r, cleaningChecklistType: code, guestRequestStayover: true, cleaningTypeSetBy: staff.shortLabel, cleaningTypeSetAt: t }
          : r
      ),
    }));
    const room = state.rooms.find((r) => r.id === roomId);
    if (room) requestStayoverCleaning(state, setState, room.number, code, onToast);
    onToast("Room " + (room?.number || "") + " stayover cleaning set to " + code + " by " + staff.shortLabel + " · Housekeeping checklist and linen need updated");
  };

  const fixtureIssueRooms = state.rooms.filter((r) => r.fixtures.some((f) => f.issue === "Broken" || f.issue === "Missing"));

  return (
    <div>
      {canSetStayoverType && (
        <div className="box" style={{ marginBottom: 12 }}>
          <h3 className="h3">{tx("Stayover Cleaning · Guest Request")}</h3>
          <div className="small" style={{ marginBottom: 8 }}>
            {tx("When a stayover guest requests cleaning, Front Office sets the room to MK (Make-Up) or FMK (Full Make-Up). The Housekeeping checklist and linen need update immediately and the room joins the auto-assign queue.")}
          </div>
          {stayoverRooms.map((r) => {
            const need = linenNeedForRoom(r, state.settings);
            const linenBits = Object.entries(need).filter(([, q]) => q > 0).map(([k, q]) => k + " ×" + q).join(", ") || "No linen change";
            const checklist = r.cleaningChecklistType ? MYCITI_CLEANING_CHECKLISTS[r.cleaningChecklistType].shortLabel : "Awaiting FO choice";
            return (
              <div key={r.id} className="row" style={{ padding: "8px 0", borderBottom: "1px solid #edf3fb", gap: 8, flexWrap: "wrap" }}>
                <div>
                  <strong>{tx("Room")} {r.number}</strong> · <span className="pill p-blue">{tx(r.kind)}</span>{" "}
                  <span className="pill p-grey">{checklist}</span>
                  <div className="small">{tx("Linen need:")} {linenBits}{r.cleaningTypeSetBy ? " " + tx("· set by") + " " + r.cleaningTypeSetBy : ""}</div>
                </div>
                <div className="row-start" style={{ gap: 6 }}>
                  <button className={"btn sm " + (r.cleaningChecklistType === "MK" ? "blue" : "outline")} onClick={() => setStayoverCleaningType(r.id, "MK")}>{tx("Set MK")}</button>
                  <button className={"btn sm " + (r.cleaningChecklistType === "FMK" ? "blue" : "outline")} onClick={() => setStayoverCleaningType(r.id, "FMK")}>{tx("Set FMK")}</button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {fixtureIssueRooms.length > 0 && (
        <div className="box amber" style={{ marginBottom: 12 }}>
          <div className="row">
            <div>
              <strong style={{ color: "#92400e" }}>{tx("⚠ Fixture Issue Alert (")}{fixtureIssueRooms.length} {tx("room")}{fixtureIssueRooms.length > 1 ? "s" : ""})</strong>
              <div className="small" style={{ marginTop: 3 }}>
                {fixtureIssueRooms.map((r) => {
                  const iss = r.fixtures.filter((f) => f.issue).map((f) => `${f.name} (${f.issue})`).join(", ");
                  return `Room ${r.number}: ${iss}`;
                }).join(" · ")}
              </div>
            </div>
            <span className="pill p-amber">{tx("Fixture Issue")}</span>
          </div>
        </div>
      )}
      <div className="grid-3" style={{ marginBottom: 14 }}>
        {typeNames.map((t) => (
          <div
            key={t}
            className="kpi-card"
            style={{
              cursor: "pointer",
              borderColor: filterType === t ? "#1d78f2" : undefined,
              background: filterType === t ? "#eff6ff" : undefined,
            }}
            onClick={ () => setFilterType(filterType === t ? "All" : t)}
          >
            <div className="kpi-label">{t} {tx("Ready")}</div>
            <div className="kpi-num" style={{ color: "#15803d" }}>{byType[t].length}</div>
            <div className="small">
              {byType[t].length > 0 ? tx("Rooms") + " " + byType[t].map((r) => r.number).join(", ") : tx("None released yet")}
            </div>
          </div>
))}
      </div>

      {/* Extra bed requests from Front Office */}
      <div className="box">
        <div className="row" style={{ marginBottom: 8 }}>
          <div>
            <h3 className="h3" style={{ marginBottom: 2 }}>{tx("Extra Bed Requests")}</h3>
            <div className="small">
              {tx("Mark Extra bed on a room. The extra bed linen (")}{EXTRA_BED_LINEN_TEXT}{tx(") is included in that floor's Linen Store need and shown in the room cleaning.")}
            </div>
          </div>
          <span className="pill p-blue">{state.rooms.filter((r) => r.extraBed).length} {tx("extra bed")}</span>
        </div>
        {state.rooms
          .filter((r) => r.status !== "Released")
          .sort((a, b) => a.number.localeCompare(b.number))
          .map((r) => (
            <div key={r.id} className={`row fo-xbed-row ${r.extraBed ? "on" : ""}`} style={{ padding: "8px 10px", borderBottom: "1px solid #edf3fb" }}>
              <div>
                <strong>{tx("Room")} {r.number}</strong> · <span className="pill p-grey">{tx(r.type)}</span>{" "}
                <span className="pill p-blue">{tx(r.kind)}</span>
                <div className="small">
                  {tx("Assigned to")} {shownStaffName(r.assignedTo, r.assignedToUid)} {tx("(HK Attendant) ·")} {tx(r.status)}{r.fixtures.some((f) => f.issue) ? " " + tx("· ⚠ Fixture Issue") + "" : ""}
                  {r.extraBed ? (
                    <>
                      {" · "}
                      <strong style={{ color: "#7c3aed" }}>{tx("Extra bed selected by")} {r.extraBedBy} {tx("at")} {r.extraBedAt}</strong>
                    </>
) : null}
                </div>
              </div>
              <button
                className={`btn sm ${r.extraBed ? "grey" : "outline"}`}
                aria-pressed={!!r.extraBed}
                onClick={ () => {
                  const on = !r.extraBed;
                  void runHkAction(setState, (prev) => ({
                    ...prev,
                    rooms: prev.rooms.map((c) =>
                      c.id === r.id
                        ? on
                          ? { ...c, extraBed: true, extraBedBy: `${displayName(staff)} (Front Office)`, extraBedAt: nowTime() }
                          : { ...c, extraBed: false, extraBedBy: undefined, extraBedAt: undefined }
                        : c
),
                  }), { action: "extra_bed", room: r.number, on }, onToast);
                  onToast(
                    on
                      ? `Extra bed set on Room ${r.number} by ${displayName(staff)} (Front Office) · ${EXTRA_BED_LINEN_TEXT} added to Floor ${r.floor} Linen Store need`
                      : `Extra bed removed from Room ${r.number} by ${displayName(staff)} (Front Office)`
);
                }}
              >
                {r.extraBed ? tx("✓ Extra bed · Remove") : tx("+ Extra bed")}
              </button>
            </div>
))}
      </div>

      {/* Cleaning in Progress countdown timers (shortest to longest) */}
      <div className="box">
        <div className="row" style={{ marginBottom: 8 }}>
          <div>
            <h3 className="h3" style={{ marginBottom: 2 }}>{tx("Cleaning in Progress — Expected Ready")}</h3>
            <div className="small">{tx("Sorted from shortest remaining time to longest based on cleaning start time.")}</div>
          </div>
          <span className="pill p-blue">{cleaning.length} {tx("active")}</span>
        </div>
        {cleaning.length === 0 ? (
          <div className="small">{tx("No rooms currently being cleaned.")}</div>
) : (
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>{tx("Room")}</th>
                  <th>{tx("Type")}</th>
                  <th>{tx("Attendant")}</th>
                  <th>{tx("Started")}</th>
                  <th>{tx("Est. Ready In")}</th>
                </tr>
              </thead>
              <tbody>
                {cleaning.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{tx("Room")} {r.number}</strong></td>
                    <td><span className="pill p-grey">{tx(r.type)}</span></td>
                    <td>{shownStaffName(r.assignedTo, r.assignedToUid)} {tx("(HK Attendant)")}</td>
                    <td>{r.startedAt}</td>
                    <td>
                      <span className={`pill ${(r.remainingMin ?? 20) <= 10 ? "p-green" : "p-amber"}`}>
                        ~{r.remainingMin} {tx("min")}
                      </span>
                    </td>
                  </tr>
))}
              </tbody>
            </table>
          </div>
)}
      </div>

      {/* Released Rooms */}
      <div className="box">
        <div className="row" style={{ marginBottom: 8 }}>
          <h3 className="h3" style={{ marginBottom: 0 }}>
            {tx("Released & Ready for Check-in (")}{visibleReleased.length})
          </h3>
          {filterType !== "All" && (
            <button className="btn grey sm" onClick={ () => setFilterType("All")}>{tx("Show All Types")}</button>
)}
        </div>
        {visibleReleased.map((r) => (
          <div key={r.id} className="row" style={{ padding: "8px 0", borderBottom: "1px solid #edf3fb" }}>
            <div>
              <strong>{tx("Room")} {r.number}</strong> · <span className="pill p-blue">{tx(r.type)}</span>
              <div className="small">{tx("Released by")} <strong>{shownStaffName(r.inspectedBy)}</strong> {tx("at")} {r.inspectedAt}</div>
              {r.unpreparedWarn && (
                <div className="small" style={{ color: "#b45309", fontWeight: 700, marginTop: 2 }}>
                  {tx("⚠ Released after PCI Track 2 before cleaning finished — confirm room readiness before guest check-in")}
                </div>
)}
            </div>
            <button
              className="btn outline sm"
              onClick={ () => onToast(`Room ${r.number} ready for check-in — complete guest allocation in eZee PMS (${staff.shortLabel})`)}
            >
              {tx("Allocate Guest")}
            </button>
          </div>
))}
      </div>
    </div>
);
}

function PciTwoActions({ p, state, staff, isFo, setState, onToast, onClose }: {
  p: PciRequest; state: AppState; staff: StaffProfile; isFo: boolean;
  setState: React.Dispatch<React.SetStateAction<AppState>>; onToast: (m: string) => void; onClose: () => void;
}) {
  const [decision, setDecision] = useState<"Charge guest" | "Deduct from deposit" | "Waived / No charge">((p.foDecision as any) || "Charge guest");
  const [mode, setMode] = useState<"Repair (Maintenance)" | "Replace (HK)">(p.fixMode || "Repair (Maintenance)");
  const [replaceItem, setReplaceItem] = useState("Hot water kettle");
  const isEng = staff.role === "engineering";
  const isHkFix = staff.role === "supervisor" || staff.role === "hod" || staff.role === "hm" || staff.role === "admin";
  const canRelease = isHkFix;
  const liveRoom = state.rooms.find((r) => r.number === p.room);
  const livePrepared = liveRoom ? (liveRoom.status === "Ready for Inspection" || liveRoom.status === "Released") : !!p.roomPrepared;
  const upd = (patch: Partial<PciRequest>) => {
    setState((prev) => ({ ...prev, pciRequests: prev.pciRequests.map((x) => (x.id === p.id ? { ...x, ...patch } : x)) }));
    persistPci(setState, p.id, { action: "follow_up", followUp: patch }, onToast);
  };
  const canFix = mode === "Repair (Maintenance)" ? isEng || staff.role === "admin" || staff.role === "hm" : isHkFix;
  return (
    <div className="grid-2" style={{ gap: 10 }}>
      <div className="box soft" style={{ marginBottom: 0 }}>
        <div className="row-start"><span className="pill p-blue">{tx("Action 1 · Front Office")}</span>{p.foAckBy && <span className="pill p-green">{tx("In FO PCI log")}</span>}</div>
        <div className="small" style={{ margin: "6px 0" }}>{tx("Visible immediately to the FO Manager and all FO staff. They decide independently of the repair.")}</div>
        {p.foAckBy ? (
          <div className="small"><b>{p.foDecision}</b> {tx("· Acknowledged by")} {p.foAckBy} {tx("at")} {p.foAckAt}</div>
) : isFo ? (
          <div>
            <div className="row-start" style={{ flexWrap: "wrap" }}>
              {(["Charge guest", "Deduct from deposit", "Waived / No charge"] as const).map((d) => (
                <button key={d} className={"btn sm " + (decision === d ? "blue" : "grey")} onClick={ () => setDecision(d)}>{tx(d)}</button>
))}
            </div>
            <button className="btn green sm" style={{ marginTop: 8 }} onClick={ () => {
              upd({ foDecision: decision, foAckBy: staff.shortLabel, foAckAt: nowTime() });
              onToast("PCI Room " + p.room + ": " + decision + " confirmed by " + staff.shortLabel + " · added to FO PCI log");
            }}>{tx("Confirm Acknowledge")}</button>
          </div>
) : (
          <div className="small">{tx("Waiting for Front Office decision.")}</div>
)}
      </div>
      <div className="box soft" style={{ marginBottom: 0 }}>
        <div className="row-start"><span className="pill p-amber">{tx("Action 2 · Repair / Replace")}</span>{p.fixBy && <span className="pill p-green">{tx("Completed")}</span>}</div>
        <div className="small" style={{ margin: "6px 0" }}>{tx("Maintenance repairs, or HK Supervisor / Manager replaces. Inventory is deducted only if the item is replaced.")}</div>
        {p.fixBy ? (
          <div className="small"><b>{p.fixMode}</b> {tx("· completed by")} {p.fixBy} {tx("at")} {p.fixAt} · {p.fixMode === "Replace (HK)" ? "" + tx("inventory deducted:") + " " + (p.replacedItem || tx("1 item")) : tx("no inventory deduction (repaired)")}</div>
) : (
          <div>
            <div className="row-start" style={{ flexWrap: "wrap" }}>
              {(["Repair (Maintenance)", "Replace (HK)"] as const).map((m) => (
                <button key={m} className={"btn sm " + (mode === m ? "blue" : "grey")} onClick={ () => setMode(m)}>{tx(m)}</button>
))}
            </div>
            {mode === "Replace (HK)" && (
              <select className="sel" style={{ marginTop: 6 }} value={replaceItem} onChange={(e) => setReplaceItem(e.target.value)}>
                {Object.entries(state.fixtureInventory).map(([k, v]) => (
                  <option key={k} value={k}>{k} {tx("(Store stock:")} {v})</option>
))}
              </select>
)}
            {canFix ? (
              <button className="btn green sm" style={{ marginTop: 8 }} onClick={ () => {
                const t = nowTime();
                if (mode === "Replace (HK)") {
                  const curStock = state.fixtureInventory[replaceItem] ?? 10;
                  const nextStock = Math.max(0, curStock - 1);
                  const reorderHit = nextStock <= 10;
                  setState((prev) => ({ ...prev, fixtureInventory: { ...prev.fixtureInventory, [replaceItem]: nextStock } }));
                  upd({ fixMode: mode, fixBy: staff.shortLabel, fixAt: t, replacedItem: replaceItem + " × 1 (left: " + nextStock + ")" });
                  onToast("PCI Room " + p.room + ": " + replaceItem + " × 1 deducted (remaining: " + nextStock + ")" + (reorderHit ? " · ⚠ Low-stock reorder alert triggered" : ""));
                } else {
                  upd({ fixMode: mode, fixBy: staff.shortLabel, fixAt: t });
                  onToast("PCI Room " + p.room + ": Repaired by " + staff.shortLabel + " · no inventory deduction");
                }
              }}>{tx("Mark")} {mode === "Replace (HK)" ? tx("Replaced") : tx("Repaired")}</button>
) : (
              <div className="small" style={{ marginTop: 6 }}>{mode === "Repair (Maintenance)" ? tx("Maintenance completes the repair.") : tx("HK Supervisor or Manager completes the replacement.")}</div>
)}
          </div>
)}
        {p.fixBy && !p.roomReleased && (
          <div style={{ marginTop: 10, paddingTop: 8, borderTop: "1px solid #dce8f8" }}>
            {!livePrepared && (
              <div className="box amber small" style={{ marginBottom: 6 }}>
                <strong>{tx("⚠ Release Blocked — Room Not Ready:")}</strong> {tx("Live room status is")} <strong>{liveRoom?.status || tx("Unprepared")}</strong>{tx(". A room can only be released to Next Ready when its status is")} <strong>{tx("Ready for Inspection")}</strong> {tx("or")} <strong>{tx("Released")}</strong> {tx("(never Blocked, DND, Refused, Dirty, or Cleaning).")}
              </div>
)}
            {canRelease ? (
              <button
                className="btn blue sm"
                disabled={!liveRoom || (liveRoom.status !== "Ready for Inspection" && liveRoom.status !== "Released")}
                onClick={ () => {
                  const t = nowTime();
                  const isDirtyOrBlocked = !liveRoom || liveRoom.status === "Dirty" || liveRoom.status === "Cleaning" || liveRoom.status === "Blocked" || liveRoom.status === "DND" || liveRoom.status === "Refused";
                  const canActuallyRelease = !isDirtyOrBlocked && (liveRoom.status === "Ready for Inspection" || liveRoom.status === "Released");
                  if (!canActuallyRelease) {
                    onToast("Cannot release Room " + p.room + " while status is " + (liveRoom?.status || "Unknown") + " — complete HK inspection / unblock first.");
                    return;
                  }
                  setState((prev) => ({
                    ...prev,
                    pciRequests: prev.pciRequests.map((x) =>
                      x.id === p.id ? { ...x, roomPrepared: livePrepared, roomReleased: true, roomReleasedBy: staff.shortLabel, roomReleasedAt: t, releasedWithUnpreparedWarn: !livePrepared } : x
                    ),
                    rooms: prev.rooms.map((r) =>
                      r.number === p.room
                        ? { ...r, status: "Released", inspectedBy: staff.shortLabel, inspectedAt: t, unpreparedWarn: !livePrepared }
                        : r
                    ),
                  }));
                  persistPci(setState, p.id, { action: "follow_up", followUp: { roomReleased: true, roomReleasedBy: staff.shortLabel, roomReleasedAt: t } }, onToast);
                  onToast("Room " + p.room + " released to Next Ready by " + staff.shortLabel);
                }}
              >
                {liveRoom && (liveRoom.status === "Ready for Inspection" || liveRoom.status === "Released")
                  ? (tx("Release Room to Next Ready") + (!p.foAckBy ? " " + tx("(Track 1 Pending OK)") + "" : ""))
                  : (tx("Cannot Release (") + (liveRoom?.status || tx("Not Ready")) + ")")}
              </button>
) : (
              <div className="small">{tx("Only HK Supervisor / HOD / HM / Admin can release Room")} {p.room}.</div>
)}
          </div>
)}
        {p.foAckBy && p.fixBy && (
          <div style={{ marginTop: 10, paddingTop: 8, borderTop: "1px solid #dce8f8" }}>
            <button className="btn green sm" onClick={onClose}>
              {tx("✓ Close Damaged PCI (Track 1 & Track 2 Complete)")}
            </button>
          </div>
)}
        {p.roomReleased && (
          <div style={{ marginTop: 8 }}>
            <span className="pill p-green">{tx("Room Released by")} {p.roomReleasedBy} {tx("at")} {p.roomReleasedAt}</span>
            {p.releasedWithUnpreparedWarn && <div className="small" style={{ color: "#b45309", marginTop: 3 }}>{tx("⚠ FO warned: room had not been fully prepared yet.")}</div>}
          </div>
)}
      </div>
    </div>
);
}
