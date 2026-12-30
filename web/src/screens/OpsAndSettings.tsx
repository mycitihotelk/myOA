import { tx } from "../i18nV33";
import { isHkAssignableStaff } from "../allocation";
import { StaffAppState } from "../staffData";
import React, { useState } from "react";
import { AppState, LINEN_KEYS, AMENITY_KEYS, nowTime } from "../data";
import { AmenityKey, BlockRequest, LinenKey, MaintCategory, StaffProfile, displayName, shownStaffName } from "../types";
import { Icon } from "../icons";
import { MYCITI_CLEANING_CHECKLISTS } from "../items";
import { apiCreateStaffRequest, apiDecideStaffRequest, apiListStaffRequests, apiUpdateSetting, isLiveServerMode, type ServerStaffRequest } from "../apiClient";
import { refreshLiveHousekeeping, removeDuty, requestStayoverCleaning, saveDuty } from "../hkLive";
import { DEFAULT_PUBLIC_DUTIES } from "../liveAdapter";
import { blockedDuration, fmtMytDateTime, refreshRoomBlocks, submitBlockRequest } from "../roomRequests";
import { PhotoCaptureButton } from "../components/PhotoCaptureButton";
import { CameraCaptureModal } from "../components/CameraCaptureModal";

interface Props {
  state: AppState;
  setState: React.Dispatch<React.SetStateAction<AppState>>;
  staff: StaffProfile;
  onToast: (msg: string) => void;
}

export function LinenInventoryScreen({ state, setState, staff, onToast, sa }: Props & { sa?: StaffAppState }) {
  return (
    <div className="box">
      <div className="row" style={{ marginBottom: 10 }}>
        <div>
          <h3 className="h3" style={{ marginBottom: 2 }}>{tx("Linen Inventory — Full Store Count")}</h3>
          <div className="small">{tx("Tracks both Normal Clean Linen and Stained Linen separately with par alerts.")}</div>
        </div>
        <span className="pill p-blue">{tx("Updated by")} {staff.shortLabel}</span>
      </div>
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>{tx("Linen Item")}</th>
              <th>{tx("Normal Clean Count")}</th>
              <th>{tx("Stained Linen Count")}</th>
              <th>{tx("Par Level")}</th>
              <th>{tx("Status")}</th>
            </tr>
          </thead>
          <tbody>
            {Array.from(new Set([...LINEN_KEYS, ...Object.keys(state.linenInventory)])).map((k) => {
              const row = (state.linenInventory as Record<string, { normal: number; stained: number; par: number }>)[k];
              if (!row) return null;
              const cfgItem = sa?.adminCfg.hkItems.find((i) => i.name.toLowerCase() === k.toLowerCase());
              const reorderAt = cfgItem?.reorderQty ?? row.par;
              const low = row.normal < reorderAt;
              return (
                <tr key={k}>
                  <td><strong>{k}</strong></td>
                  <td>
                    <div className="stepper">
                      <button className="step-btn" onClick={ () => setState((p) => ({ ...p, linenInventory: { ...p.linenInventory, [k]: { ...row, normal: Math.max(0, row.normal - 1) } } }))}>−</button>
                      <span className="step-val">{row.normal}</span>
                      <button className="step-btn" onClick={ () => setState((p) => ({ ...p, linenInventory: { ...p.linenInventory, [k]: { ...row, normal: row.normal + 1 } } }))}>+</button>
                    </div>
                  </td>
                  <td>
                    <div className="stepper">
                      <button className="step-btn" onClick={ () => setState((p) => ({ ...p, linenInventory: { ...p.linenInventory, [k]: { ...row, stained: Math.max(0, row.stained - 1) } } }))}>−</button>
                      <span className="step-val">{row.stained}</span>
                      <button className="step-btn" onClick={ () => setState((p) => ({ ...p, linenInventory: { ...p.linenInventory, [k]: { ...row, stained: row.stained + 1 } } }))}>+</button>
                    </div>
                  </td>
                  <td>{reorderAt}</td>
                  <td>
                    <span className={`pill ${low ? "p-red" : "p-green"}`}>
                      {low ? tx("Reorder Alert") + " (-" + (reorderAt - row.normal) + ")" : tx("Healthy")}
                    </span>
                  </td>
                </tr>
);
            })}
          </tbody>
        </table>
      </div>
      <button className="btn blue" style={{ marginTop: 12 }} onClick={ () => {
        if (isLiveServerMode()) {
          void apiUpdateSetting("linen_inventory", state.linenInventory)
            .then(() => onToast(`Linen Inventory saved to myoa-db by ${staff.shortLabel}`))
            .catch((e) => onToast("Save failed: " + (e instanceof Error ? e.message : "error")));
        } else {
          onToast(`Linen Inventory count saved by ${staff.shortLabel}`);
        }
      }}>
        {tx("Save Full Linen Count")}
      </button>
    </div>
);
}

export function AmenitiesInventoryScreen({ state, setState, staff, onToast, sa }: Props & { sa?: StaffAppState }) {
  return (
    <div className="box">
      <div className="row" style={{ marginBottom: 10 }}>
        <div>
          <h3 className="h3" style={{ marginBottom: 2 }}>{tx("Amenities Inventory")}</h3>
          <div className="small">{tx("Main store stock levels with low-stock par alerts.")}</div>
        </div>
        <span className="pill p-blue">{tx("Store Control")}</span>
      </div>
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>{tx("Amenity")}</th>
              <th>{tx("In Stock")}</th>
              <th>{tx("Par Level")}</th>
              <th>{tx("Status")}</th>
              <th>{tx("Quick Restock")}</th>
            </tr>
          </thead>
          <tbody>
            {Array.from(new Set([...AMENITY_KEYS, ...Object.keys(state.amenitiesInventory)])).map((k) => {
              const row = (state.amenitiesInventory as Record<string, { stock: number; par: number }>)[k];
              if (!row) return null;
              const cfgItem = sa?.adminCfg.hkItems.find((i) => i.name.toLowerCase() === k.toLowerCase());
              const reorderAt = cfgItem?.reorderQty ?? row.par;
              const low = row.stock < reorderAt;
              return (
                <tr key={k}>
                  <td><strong>{k}</strong></td>
                  <td><strong>{row.stock}</strong></td>
                  <td>{reorderAt}</td>
                  <td>
                    <span className={`pill ${low ? "p-red" : "p-green"}`}>
                      {low ? tx("Low Stock") : tx("OK")}
                    </span>
                  </td>
                  <td>
                    <button
                      className="btn outline sm"
                      onClick={ () => {
                        setState((p) => ({
                          ...p,
                          amenitiesInventory: { ...p.amenitiesInventory, [k]: { ...row, stock: row.stock + 50 } },
                        }));
                        onToast(`+50 ${k} restocked by ${staff.shortLabel}`);
                      }}
                    >
                      {tx("+50 Carton")}
                    </button>
                  </td>
                </tr>
);
            })}
          </tbody>
        </table>
      </div>
    </div>
);
}

export function RoomFixturesScreen({ state, setState, staff, onToast }: Props) {
  const isFo = staff.role === "fo" || staff.role === "fo_hod";
  const isSupOrMgr = staff.role === "supervisor" || staff.role === "hod" || staff.role === "hm" || staff.role === "admin";
  const isAttendant = staff.role === "attendant" || staff.role === "night_hk";
  const me = displayName(staff);

  const visibleIncidents = isAttendant
    ? state.fixtureIncidents.filter((fi) => {
        const assigned = fi.assignedAttendant || "";
        return fi.supApproved && (assigned === me || assigned === staff.nickname || assigned === staff.name || fi.reportedBy.includes(me));
      })
    : state.fixtureIncidents;

  const setFoDecision = (id: string, decision: "Deposit" | "Charge" | "Waived") => {
    setState((p) => ({
      ...p,
      fixtureIncidents: p.fixtureIncidents.map((x) =>
        x.id === id ? { ...x, foDecision: decision, foDecidedBy: staff.shortLabel } : x
      ),
    }));
    onToast("Front Office guest billing decision saved: " + decision);
  };

  const approveReplacement = (fi: (typeof state.fixtureIncidents)[number]) => {
    setState((p) => ({
      ...p,
      fixtureInventory: {
        ...p.fixtureInventory,
        [fi.item]: Math.max(0, (p.fixtureInventory[fi.item] ?? 10) - fi.qty),
      },
      fixtureIncidents: p.fixtureIncidents.map((x) =>
        x.id === fi.id
          ? { ...x, supApproved: true, supApprovedBy: staff.shortLabel, status: "Approved for Replacement" }
          : x
      ),
    }));
    onToast("Replacement approved for Room " + fi.room + " (" + fi.qty + "× " + fi.item + ") — sent to assigned attendant");
  };

  const capturePhoto = (id: string, field: "damagedPhoto" | "replacementPhoto", photo: { dataUrl: string; attachmentKey?: string }, label: string) => {
    setState((p) => ({
      ...p,
      fixtureIncidents: p.fixtureIncidents.map((x) => (x.id === id ? {
        ...x,
        [field]: true,
        [field === "damagedPhoto" ? "damagedPhotoUrl" : "replacementPhotoUrl"]: photo.dataUrl,
        [field === "damagedPhoto" ? "damagedPhotoKey" : "replacementPhotoKey"]: photo.attachmentKey,
      } : x)),
    }));
    onToast(label + " captured.");
  };

  const completeAttendantReplacement = (fi: (typeof state.fixtureIncidents)[number]) => {
    if (!fi.damagedPhoto || !fi.replacementPhoto) {
      onToast("Both removed-damaged photo and new-replacement photo are required.");
      return;
    }
    setState((p) => ({
      ...p,
      fixtureIncidents: p.fixtureIncidents.map((x) =>
        x.id === fi.id
          ? { ...x, attendantReplaced: true, status: "Replaced · Hold Damaged for End Shift", handledBy: staff.shortLabel }
          : x
      ),
    }));
    onToast("Replaced " + fi.qty + "× " + fi.item + " in Room " + fi.room + ". Hold damaged item to return in End Shift checklist.");
  };

  const setEndShiftDisposition = (fi: (typeof state.fixtureIncidents)[number], disp: "Repair" | "Discard") => {
    setState((p) => ({
      ...p,
      fixtureInventory:
        disp === "Repair"
          ? { ...p.fixtureInventory, [fi.item]: (p.fixtureInventory[fi.item] ?? 10) + fi.qty }
          : p.fixtureInventory,
      fixtureIncidents: p.fixtureIncidents.map((x) =>
        x.id === fi.id
          ? { ...x, damagedReturned: true, endShiftDisposition: disp, endShiftApprovedBy: staff.shortLabel, status: "Closed (" + disp + ")" }
          : x
      ),
    }));
    onToast("Damaged " + fi.item + " marked for " + disp + " by " + staff.shortLabel);
  };

  return (
    <div>
      <div className="box soft">
        <strong>{tx("Room Fixtures Workflow")}</strong>
        <div className="small">
          {tx("1) Broken/missing items alert Front Office (Deposit / Charge / Waived) and HK Supervisor / Manager (Approve Replacement). 2) Approved replacements appear on the assigned attendant's Room Fixtures tile with a count badge. 3) Attendant removes damaged item (photo), places replacement (photo), and returns damaged item during End Shift for Repair / Discard approval.")}
        </div>
      </div>

      {visibleIncidents.length === 0 ? (
        <div className="box small">{tx("No room fixture replacements assigned right now.")}</div>
      ) : (
        visibleIncidents.map((fi) => (
          <div key={fi.id} className={"box " + (!fi.attendantReplaced ? "amber" : "")}>
            <div className="row" style={{ alignItems: "flex-start", gap: 8, flexWrap: "wrap" }}>
              <div>
                <div className="row-start" style={{ flexWrap: "wrap", gap: 6 }}>
                  <strong>{tx("Room")} {fi.room} · {fi.qty}× {fi.item}</strong>
                  <span className={"pill " + (fi.issue === "Broken" ? "p-red" : "p-amber")}>{fi.issue}</span>
                  <span className={"pill " + (fi.status.startsWith("Closed") ? "p-green" : "p-blue")}>{tx(fi.status)}</span>
                  <span className="pill p-grey">{tx("FO Billing:")} {fi.foDecision || tx("Pending")}</span>
                </div>
                <div className="small" style={{ marginTop: 4 }}>
                  {tx("Reported by")} <strong>{shownStaffName(fi.reportedBy)}</strong> {tx("at")} {fi.reportedAt} — {fi.note}
                </div>
                {fi.assignedAttendant && (
                  <div className="small">{tx("Assigned attendant:")} <strong>{fi.assignedAttendant}</strong></div>
                )}
                {fi.supApprovedBy && (
                  <div className="small" style={{ color: "#15803d" }}>{tx("Replacement approved by")} {fi.supApprovedBy}</div>
                )}
                {fi.endShiftApprovedBy && (
                  <div className="small" style={{ color: "#15803d" }}>{tx("End-shift disposition:")} <strong>{fi.endShiftDisposition}</strong> {tx("(by")} {fi.endShiftApprovedBy})</div>
                )}
              </div>
            </div>

            {(isFo || staff.role === "hm" || staff.role === "admin") && (!fi.foDecision || fi.foDecision === "Pending") && (
              <div className="row-start" style={{ marginTop: 8, gap: 6, flexWrap: "wrap" }}>
                <span className="small" style={{ fontWeight: 700 }}>{tx("FO Guest Charge Decision:")}</span>
                <button className="btn outline sm" onClick={() => setFoDecision(fi.id, "Deposit")}>{tx("Deduct Deposit")}</button>
                <button className="btn red sm" onClick={() => setFoDecision(fi.id, "Charge")}>{tx("Charge Guest")}</button>
                <button className="btn grey sm" onClick={() => setFoDecision(fi.id, "Waived")}>{tx("Waived")}</button>
              </div>
            )}

            {isSupOrMgr && !fi.supApproved && (
              <div className="row-start" style={{ marginTop: 8, gap: 6, flexWrap: "wrap" }}>
                <button className="btn green sm" onClick={() => approveReplacement(fi)}>
                  {tx("Approve Replacement from Inventory")}
                </button>
              </div>
            )}

            {fi.supApproved && !fi.attendantReplaced && (isAttendant || isSupOrMgr) && (
              <div className="box soft" style={{ marginTop: 8, marginBottom: 0 }}>
                <div className="small" style={{ fontWeight: 700, marginBottom: 6 }}>{tx("Attendant Replacement Procedure (2 Photos Required)")}</div>
                <div className="row-start" style={{ gap: 6, flexWrap: "wrap" }}>
                  <PhotoCaptureButton
                    slot={fi.id + ":damaged"}
                    kind="FIXTURE_DAMAGED"
                    label={tx("1. Remove Damaged Item + Photo")}
                    capturedUrl={fi.damagedPhotoUrl}
                    className={"btn sm " + (fi.damagedPhoto ? "green" : "outline")}
                    onCaptured={(photo) => capturePhoto(fi.id, "damagedPhoto", photo, "Removed damaged item photo")}
                    onError={(message) => onToast(message)}
                  >
                    {fi.damagedPhoto ? tx("✓ Damaged Item Removed (Photo)") : tx("1. Remove Damaged Item + Photo")}
                  </PhotoCaptureButton>
                  <PhotoCaptureButton
                    slot={fi.id + ":replacement"}
                    kind="FIXTURE_REPLACEMENT"
                    label={tx("2. Place Replacement + Photo")}
                    capturedUrl={fi.replacementPhotoUrl}
                    className={"btn sm " + (fi.replacementPhoto ? "green" : "outline")}
                    onCaptured={(photo) => capturePhoto(fi.id, "replacementPhoto", photo, "New replacement item photo")}
                    onError={(message) => onToast(message)}
                  >
                    {fi.replacementPhoto ? tx("✓ New Replacement Placed (Photo)") : tx("2. Place Replacement + Photo")}
                  </PhotoCaptureButton>
                  <button
                    className="btn blue sm"
                    disabled={!fi.damagedPhoto || !fi.replacementPhoto}
                    onClick={() => completeAttendantReplacement(fi)}
                  >
                    {tx("Complete Replacement (Hold Damaged for End Shift)")}
                  </button>
                </div>
              </div>
            )}

            {fi.attendantReplaced && !fi.damagedReturned && isSupOrMgr && (
              <div className="row-start" style={{ marginTop: 8, gap: 6, flexWrap: "wrap" }}>
                <span className="small" style={{ fontWeight: 700 }}>{tx("Damaged Item Return Disposition:")}</span>
                <button className="btn blue sm" onClick={() => setEndShiftDisposition(fi, "Repair")}>{tx("Approve Return · Repair")}</button>
                <button className="btn red sm" onClick={() => setEndShiftDisposition(fi, "Discard")}>{tx("Approve Return · Discard")}</button>
              </div>
            )}
          </div>
        ))
      )}
    </div>
  );
}

export function RequestsScreen({ state, setState, staff, kind, onToast, sa }: Props & { kind: "guest" | "staff"; sa?: StaffAppState }) {
  const [room, setRoom] = useState("");
  React.useEffect(() => { setRoom(""); }, [kind]);
  const [title, setTitle] = useState("");
  const [urgent, setUrgent] = useState(false);
  const liveStaff = kind === "staff" && isLiveServerMode();
  const [staffRequests, setStaffRequests] = useState<ServerStaffRequest[]>([]);
  const [staffLoading, setStaffLoading] = useState(liveStaff);
  const [staffSubmitting, setStaffSubmitting] = useState(false);
  const [staffComments, setStaffComments] = useState<Record<string, string>>({});
  const [staffDecidingId, setStaffDecidingId] = useState<string | null>(null);
  const [svcType, setSvcType] = useState<"" | "FMK" | "MK">("");
  const [activeCat, setActiveCat] = useState<"Linen" | "Amenities" | "Fixtures" | null>("Linen");
  const GUEST_CAT_ITEMS: Record<"Linen" | "Amenities" | "Fixtures", string[]> = {
    Linen: ["Extra pillow", "Bedsheet T", "Bedsheet Q", "Duvet T", "Duvet Q", "P.case", "B.towel", "B.mat"],
    Amenities: ["Coffee", "Tea", "Sugar", "Creamer", "Soap", "Bath gel", "Shampoo", "Tissue roll", "Mineral water"],
    Fixtures: ["Kettle", "Drinking mug", "Hairdryer", "Iron", "TV Remote", "Hangers"],
  };
  const [catItem, setCatItem] = useState("Extra pillow");
  const [catQty, setCatQty] = useState(1);
  const [draftItems, setDraftItems] = useState<{ category: string; item: string; qty: number }[]>([]);
  // HTML-9: Wire FOC limits live to sa.adminCfg.focRules
  const FOC: Record<string, number> = sa?.adminCfg.focRules?.length
    ? Object.fromEntries(sa.adminCfg.focRules.map((r) => [r.item, r.qty]))
    : { "Extra pillow": 1, Coffee: 2, Creamer: 2 };
  const focKeys = Object.keys(FOC);
  const [focItem, setFocItem] = useState(focKeys[0] || "Extra pillow");
  const [focQty, setFocQty] = useState(1);

  const isFoRole = staff.role === "fo" || staff.role === "fo_hod" || staff.role === "hm" || staff.role === "admin";
  const isHkAttendant = staff.role === "attendant" || staff.role === "night_hk";
  const list = state.requests.filter((r) => {
    if (r.kind !== kind) return false;
    // WG-10: Above-FOC requests go to FO first; HK only sees them once FO releases them (Charge or FOC)
    if (!isFoRole && (r.focStatus === "fo_pending" || r.focStatus === "declined_guest")) return false;
    return true;
  });

  const loadStaffRequests = async () => {
    if (!liveStaff) {
      console.error("staff_requests.load_skipped", "not in live staff mode");
      return;
    }
    setStaffLoading(true);
    try {
      const res = await apiListStaffRequests();
      setStaffRequests(Array.isArray(res.staffRequests) ? res.staffRequests : []);
    } catch (err) {
      console.error("staff_requests.load_failed", err instanceof Error ? err.message : String(err));
      onToast(err instanceof Error ? err.message : tx("Could not load staff requests."));
    } finally {
      setStaffLoading(false);
    }
  };

  React.useEffect(() => {
    if (!liveStaff) return;
    void loadStaffRequests();
  }, [liveStaff]);

  const submitStaffLive = async () => {
    if (!room.trim()) {
      onToast(tx("Please enter a room or location."));
      return;
    }
    if (!title.trim()) {
      onToast(tx("Please enter request details."));
      return;
    }
    setStaffSubmitting(true);
    try {
      await apiCreateStaffRequest({ room_or_area: room.trim(), details: title.trim(), urgent });
      onToast(tx("Staff request sent."));
      setRoom("");
      setTitle("");
      setUrgent(false);
      await loadStaffRequests();
    } catch (err) {
      console.error("staff_requests.create_failed", err instanceof Error ? err.message : String(err));
      onToast(err instanceof Error ? err.message : tx("Could not send staff request."));
    } finally {
      setStaffSubmitting(false);
    }
  };

  const decideStaffLive = async (id: string, decision: "approved" | "rejected") => {
    const comment = String(staffComments[id] || "").trim();
    if (!comment) {
      onToast(tx("Please enter a decision comment."));
      return;
    }
    setStaffDecidingId(id);
    try {
      await apiDecideStaffRequest(id, decision, comment);
      onToast(decision === "approved" ? tx("Staff request approved.") : tx("Staff request rejected."));
      setStaffComments((prev) => ({ ...prev, [id]: "" }));
      await loadStaffRequests();
    } catch (err) {
      console.error("staff_requests.decide_failed", id, decision, err instanceof Error ? err.message : String(err));
      onToast(err instanceof Error ? err.message : tx("Could not decide staff request."));
    } finally {
      setStaffDecidingId(null);
    }
  };

  const addReq = () => {
    if (liveStaff) {
      void submitStaffLive();
      return;
    }
    if (!room.trim()) {
      onToast(kind === "guest" ? "Please enter a room number." : "Please enter a room or location.");
      return;
    }
    if (!title.trim()) {
      onToast("Please enter request details.");
      return;
    }
    setState((p) => ({
      ...p,
      requests: [
        {
          id: "req-" + Date.now(),
          kind,
          room: room.trim(),
          title: title.trim(),
          detail: "Logged via MyCiti Housekeeping app.",
          urgent,
          reminder10m: false,
          createdBy: staff.shortLabel,
          createdAt: nowTime(),
          status: "Open",
        },
        ...p.requests,
      ],
    }));
    onToast(`New ${kind} request created by ${staff.shortLabel}`);
    setTitle("");
    setUrgent(false);
  };

  return (
    <div>
      <div className="box soft">
        <h3 className="h3">{tx("New")} {kind === "guest" ? tx("Guest") : tx("Staff")} {tx("Request")}</h3>
        {kind === "guest" ? (
          <div>
            <div className="grid-2" style={{ gap: 8, marginBottom: 10 }}>
              <div>
                <label className="small" style={{ fontWeight: 700 }}>{tx("Room Number")}</label>
                <input className="inp" placeholder={isLiveServerMode() ? tx("Room Number") : tx("Room Number (e.g. 305)")} value={room} onChange={(e) => setRoom(e.target.value)} aria-label={tx("Guest request room number")} />
              </div>
              <div>
                <label className="small" style={{ fontWeight: 700 }}>{tx("Room Service Type (Stayover Guest Request)")}</label>
                <select className="sel" aria-label={tx("Room Service Type")} value={svcType} onChange={(e) => setSvcType(e.target.value as "" | "FMK" | "MK")}>
                  <option value="">{tx("Item Request Only (no cleaning change)")}</option>
                  <option value="FMK">{tx("FMK — Full Make-Up (Stayover)")}</option>
                  <option value="MK">{tx("MK — Make-Up (Stayover)")}</option>
                </select>
              </div>
            </div>
            <div className="small" style={{ marginBottom: 8, color: "#475569" }}>
              {tx("VD is automatic for checkouts. Select FMK or MK here only when a stayover guest requests room cleaning.")}
            </div>
            <div className="row-start" style={{ gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
              {(["Linen", "Amenities", "Fixtures"] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  className={"btn sm " + (activeCat === c ? "blue" : "outline")}
                  onClick={() => {
                    setActiveCat(c);
                    setCatItem(GUEST_CAT_ITEMS[c][0]);
                    setCatQty(1);
                  }}
                >
                  {tx(c)}
                </button>
              ))}
            </div>
            {activeCat && (
              <div className="row-start" style={{ gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
                <select className="sel" style={{ maxWidth: 190 }} aria-label={tx("Category item")} value={catItem} onChange={(e) => setCatItem(e.target.value)}>
                  {GUEST_CAT_ITEMS[activeCat].map((it) => <option key={it} value={it}>{it}</option>)}
                </select>
                <div className="stepper">
                  <button type="button" className="step-btn" onClick={() => setCatQty(Math.max(1, catQty - 1))}>−</button>
                  <span className="step-val">{catQty}</span>
                  <button type="button" className="step-btn" onClick={() => setCatQty(catQty + 1)}>+</button>
                </div>
                <button
                  type="button"
                  className="btn green sm"
                  onClick={() => {
                    setDraftItems((prev) => [...prev, { category: activeCat, item: catItem, qty: catQty }]);
                    setCatQty(1);
                  }}
                >
                  {tx("+ Add")} {activeCat} {tx("Item")}
                </button>
              </div>
            )}
            {draftItems.length > 0 && (
              <div className="box" style={{ marginBottom: 8, padding: 8 }}>
                <div className="small" style={{ fontWeight: 700, marginBottom: 4 }}>{tx("Items in this request (")}{draftItems.length})</div>
                {draftItems.map((di, idx) => (
                  <div key={idx} className="row" style={{ marginBottom: 4 }}>
                    <span className="small"><strong>{di.item}</strong> × {di.qty} <span className="pill p-grey">{di.category}</span></span>
                    <button type="button" className="btn ghost sm" onClick={() => setDraftItems((prev) => prev.filter((_, i) => i !== idx))}>{tx("Remove")}</button>
                  </div>
                ))}
              </div>
            )}
            <div className="grid-2" style={{ gap: 8 }}>
              <input className="inp" placeholder={tx("Optional note or custom request...")} value={title} onChange={(e) => setTitle(e.target.value)} />
              <div className="row-start" style={{ gap: 6, flexWrap: "wrap" }}>
                <button type="button" className={"btn sm " + (urgent ? "red" : "grey")} onClick={() => setUrgent((v) => !v)}>
                  {urgent ? tx("Urgent ✓") : tx("Mark Urgent")}
                </button>
                <button
                  type="button"
                  className="btn blue sm"
                  onClick={() => {
                    const rm = room.trim();
                    if (!rm) {
                      onToast("Please enter a room number.");
                      return;
                    }
                    const parts: string[] = [];
                    if (svcType) parts.push("Room Service: " + svcType);
                    if (draftItems.length > 0) parts.push(draftItems.map((x) => x.item + " ×" + x.qty).join(", "));
                    if (title.trim()) parts.push(title.trim());
                    if (parts.length === 0) return;
                    const reqTitle = parts.join(" · ");
                    setState((p) => ({
                      ...p,
                      rooms: svcType
                        ? p.rooms.map((r) =>
                            r.number === rm
                              ? (r.kind === "Stayover" && r.status !== "Blocked" && r.status !== "Released"
        ? { ...r, cleaningChecklistType: svcType, guestRequestStayover: true, status: "Dirty" as const, stockDeducted: false }
        : r)
                              : r
                          )
                        : p.rooms,
                      requests: [
                        {
                          id: "req-" + Date.now(),
                          kind: "guest",
                          room: rm,
                          title: reqTitle,
                          detail: svcType ? "Stayover cleaning set to " + svcType + " via Guest Request." : "Logged via New Guest Request.",
                          urgent,
                          reminder10m: false,
                          createdBy: staff.shortLabel,
                          createdAt: nowTime(),
                          status: "Open",
                        },
                        ...p.requests,
                      ],
                    }));
                    if (svcType) requestStayoverCleaning(state, setState, rm, svcType, onToast);
                    onToast("Guest request submitted for Room " + rm + (svcType ? " (" + svcType + ")" : ""));
                    setTitle("");
                    setDraftItems([]);
                    setSvcType("");
                    setUrgent(false);
                  }}
                >
                  {tx("Submit Guest Request")}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="grid-3">
            <input className="inp" placeholder={tx("Room / Area")} value={room} onChange={(e) => setRoom(e.target.value)} />
            <input className="inp" placeholder={tx("Request details...")} value={title} onChange={(e) => setTitle(e.target.value)} />
            <div className="row-start">
              <button className={"btn sm " + (urgent ? "red" : "grey")} onClick={ () => setUrgent((v) => !v)}>
                {urgent ? tx("Urgent ✓") : tx("Mark Urgent")}
              </button>
              <button className="btn blue sm" onClick={addReq} disabled={liveStaff && staffSubmitting}>{tx("Send Request")}</button>
            </div>
          </div>
        )}
      </div>

      {kind === "guest" && (
        <div className="box soft">
          <h3 className="h3">{tx("REFILL · Amenities Replenishment")}</h3>
          <div className="small" style={{ marginBottom: 8 }}>
            {tx("Normally logged from this Guest Request tile when a guest asks for toiletries or amenities. Logging REFILL creates a Housekeeping REFILL task and sets the room cleaning type to REFILL.")}
          </div>
          <div className="row-start" style={{ flexWrap: "wrap", gap: 8 }}>
            <input className="inp" style={{ maxWidth: 110 }} placeholder={tx("Room")} value={room} onChange={(e) => setRoom(e.target.value)} aria-label={tx("REFILL room")} />
            <button
              className="btn blue sm"
              onClick={() => {
                const rm = room.trim();
                if (!rm) return;
                const t = nowTime();
                setState((p) => ({
                  ...p,
                  serviceTasks: [{ id: "st-" + Date.now(), room: rm, type: "REFILL" as const, requestedBy: staff.shortLabel, requestedAt: nowTime(), status: "Pending" as const, note: "Guest REFILL request" }, ...(p.serviceTasks || [])],
              rooms: p.rooms.map((r) => (r.number === rm && r.kind === "Stayover" && r.status !== "Blocked" && r.status !== "Released" ? { ...r, cleaningChecklistType: "REFILL" as const, guestRequestStayover: true, status: "Dirty" as const } : r)),
                  requests: [
                    {
                      id: "req-refill-" + Date.now(),
                      kind: "guest",
                      room: rm,
                      title: "REFILL — Amenities Replenishment",
                      detail: "Guest requested amenities / toiletries replenishment. Housekeeping REFILL checklist: " + MYCITI_CLEANING_CHECKLISTS.REFILL.items.join("; ") + ".",
                      urgent: false,
                      reminder10m: false,
                      createdBy: staff.shortLabel,
                      createdAt: t,
                      status: "Open",
                      cleaningType: "REFILL",
                    },
                    ...p.requests,
                  ],
                }));
                requestStayoverCleaning(state, setState, rm, "REFILL", onToast);
                onToast("REFILL logged for Room " + rm + " from Guest Requests by " + staff.shortLabel + " · Housekeeping REFILL task created");
              }}
            >
              {tx("Log REFILL for Housekeeping")}
            </button>
          </div>
        </div>
      )}

      {kind === "guest" && (
        <div className="box soft">
          <h3 className="h3">{tx("Guest Item Request · FOC Check (per stay)")}</h3>
          <div className="small" style={{ marginBottom: 8 }}>{tx("Live FOC allowance per stay (Admin Settings):")} {focKeys.map((k) => FOC[k] + " " + k).join(" · ")}{tx(". Above FOC, request goes to Front Office FIRST; HK only receives it once FO releases it (Charge or FOC), normal 10-min reminder starts then, and attendants NEVER see Paid vs FOC.")}</div>
          <div className="row-start" style={{ flexWrap: "wrap" }}>
            <input className="inp" style={{ maxWidth: 110 }} placeholder={tx("Room")} value={room} onChange={(e) => setRoom(e.target.value)} />
            <select className="sel" style={{ maxWidth: 160 }} value={focItem} onChange={(e) => setFocItem(e.target.value)}>
              {Object.keys(FOC).map((k) => <option key={k}>{k}</option>)}
            </select>
            <div className="stepper">
              <button className="step-btn" onClick={ () => setFocQty(Math.max(1, focQty - 1))}>−</button>
              <span className="step-val">{focQty}</span>
              <button className="step-btn" onClick={ () => setFocQty(focQty + 1)}>+</button>
            </div>
            <button className="btn blue sm" onClick={ () => {
              const prior = state.requests.filter((x) => x.kind === "guest" && x.room === room.trim() && x.focItem === focItem && x.focStatus !== "declined_guest" && x.focStatus !== "fo_pending").reduce((a, x) => a + (x.focQty || 0), 0);
              const over = prior + focQty > FOC[focItem];
              setState((p) => ({ ...p, requests: [{
                id: "req-" + Date.now(), kind: "guest", room: room.trim(), title: focItem + " × " + focQty,
                detail: over ? "Above FOC allowance — sent to Front Office for a Charge / Approve as FOC decision." : "Within FOC allowance — deliver free of charge.",
                urgent: false, reminder10m: false, createdBy: staff.shortLabel, createdAt: nowTime(), status: "Open",
                stayId: state.rooms.find((rmObj) => rmObj.number === room.trim())?.stayId || ("stay-" + room.trim()), focItem, focQty, focStatus: over ? "fo_pending" : "within", foReleased: !over, focUsed: focItem + " " + Math.min(prior + focQty, FOC[focItem]) + " / " + FOC[focItem] + " used this stay",
              }, ...p.requests] }));
              onToast(over ? "Above FOC: Room " + room.trim() + " " + focItem + " × " + focQty + " · instant alert sent to Front Office by " + staff.shortLabel : "Within FOC · deliver to Room " + room.trim() + " · logged by " + staff.shortLabel);
            }}>{tx("Check FOC & Send")}</button>
          </div>
        </div>
)}
      {kind === "guest" && isFoRole && state.requests.some((x) => x.focStatus === "fo_pending") && (
        <div className="box red">
          <b>{tx("🔔 FO alert · guest requests above FOC")}</b>
          {state.requests.filter((x) => x.focStatus === "fo_pending").map((x) => (
            <div key={x.id} className="small" style={{ marginTop: 4 }}>{tx("Room")} <b>{x.room}</b> · {x.title} {tx("· FOC used:")} {x.focUsed}</div>
))}
        </div>
)}

      {liveStaff && staffLoading && (
        <div className="box soft"><div className="small">{tx("Loading staff requests...")}</div></div>
      )}
      {liveStaff && !staffLoading && staffRequests.length === 0 && (
        <div className="box soft"><div className="small">{tx("No staff requests yet.")}</div></div>
      )}
      {liveStaff && staffRequests.map((r) => {
        const comment = staffComments[r.id] || "";
        const deciding = staffDecidingId === r.id;
        const statusLabel = r.status === "approved" ? "Approved" : r.status === "rejected" ? "Rejected" : "Pending";
        const statusPill = r.status === "approved" ? "p-green" : r.status === "rejected" ? "p-red" : "p-grey";
        return (
          <div key={r.id} className={`box ${r.urgent && r.status === "pending" ? "red" : ""}`}>
            <div className="row">
              <div>
                <div className="row-start">
                  <strong>{r.roomOrArea} · {r.details}</strong>
                  {r.urgent && <span className="pill p-red">{tx("Urgent")}</span>}
                  <span className={`pill ${statusPill}`}>{tx(statusLabel)}</span>
                  {r.departmentName ? <span className="pill p-blue">{r.departmentName}</span> : null}
                </div>
                <div className="small" style={{ marginTop: 4 }}>
                  {tx("Created by")} <strong>{r.requesterName}</strong> {tx("at")} {fmtMytDateTime(r.createdAt)}
                </div>
                {(r.status === "approved" || r.status === "rejected") && (
                  <div className="small" style={{ marginTop: 4 }}>
                    {tx("Decided by")} <strong>{r.decidedByName || "—"}</strong> {tx("at")} {fmtMytDateTime(r.decidedAt)}
                    {r.decisionComment ? " · " + r.decisionComment : ""}
                  </div>
                )}
                {r.status === "pending" && r.canDecide && (
                  <div className="row-start" style={{ marginTop: 8, gap: 6, flexWrap: "wrap" }}>
                    <input
                      className="inp"
                      placeholder={tx("Decision comment")}
                      value={comment}
                      onChange={(e) => setStaffComments((prev) => ({ ...prev, [r.id]: e.target.value }))}
                      aria-label={tx("Decision comment")}
                    />
                    <button
                      className="btn green sm"
                      disabled={deciding || !comment.trim()}
                      onClick={() => void decideStaffLive(r.id, "approved")}
                    >
                      {tx("Approve")}
                    </button>
                    <button
                      className="btn red sm"
                      disabled={deciding || !comment.trim()}
                      onClick={() => void decideStaffLive(r.id, "rejected")}
                    >
                      {tx("Reject")}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })}
      {!liveStaff && list.map((r) => (
        <div key={r.id} className={`box ${r.urgent && r.status !== "Done" ? "red" : ""}`}>
          <div className="row">
            <div>
              <div className="row-start">
                <strong>{r.room} · {r.title}</strong>
                {r.urgent && <span className="pill p-red">{tx("Urgent")}</span>}
                {r.reminder10m && r.status === "Open" && <span className="pill p-amber">{tx("10-min Reminder")}</span>}
                <span className={`pill ${r.status === "Done" ? "p-green" : r.status === "In Progress" ? "p-blue" : "p-grey"}`}>
                  {tx(r.status)}
                </span>
                {!isHkAttendant && r.focStatus === "within" && <span className="pill p-green">{tx("Within FOC")}</span>}
                {isFoRole && r.focStatus === "fo_pending" && <span className="pill p-red">{tx("Above FOC · awaiting FO Release (Hidden from HK)")}</span>}
                {isFoRole && r.focStatus === "charged" && <span className="pill p-violet">{tx("Released to HK · Charged")}</span>}
                {isFoRole && r.focStatus === "approved_foc" && <span className="pill p-green">{tx("Released to HK · Approved FOC")}</span>}
                {isFoRole && r.focStatus === "declined_guest" && <span className="pill p-grey">{tx("Declined by Guest")}</span>}
              </div>
              <div className="small" style={{ marginTop: 4 }}>
                {tx("Created by")} <strong>{r.createdBy}</strong> {tx("at")} {r.createdAt}
                {r.handledBy ? " · " + tx("Handled by") + " " + r.handledBy : ""}
                {!isHkAttendant && r.focUsed ? " · " + tx("FOC:") + " " + r.focUsed : ""}
                {!isHkAttendant && r.focDecidedBy ? " · " + tx("FO decision by") + " " + r.focDecidedBy + " " + tx("at") + " " + r.focDecidedAt : ""}
                {r.slaStartedAt ? " · " + tx("10-min HK reminder started at") + " " + r.slaStartedAt : ""}
              </div>
            </div>
            <div className="row-start" style={{ flexWrap: "wrap" }}>
              {r.focStatus === "fo_pending" && isFoRole && (
                <>
                  <button className="btn outline sm" onClick={ () => {
                    const t = nowTime();
                    setState((p) => ({ ...p, requests: p.requests.map((x) => x.id === r.id ? { ...x, focStatus: "charged", foReleased: true, reminder10m: true, slaStartedAt: t, focDecidedBy: staff.shortLabel, focDecidedAt: t } : x) }));
                    onToast("Released to HK (Charge) by " + staff.shortLabel + " · HK 10-min reminder started (attendant sees normal guest request)");
                  }}>{tx("Release (Charge)")}</button>
                  <button className="btn green sm" onClick={ () => {
                    const t = nowTime();
                    setState((p) => ({ ...p, requests: p.requests.map((x) => x.id === r.id ? { ...x, focStatus: "approved_foc", foReleased: true, reminder10m: true, slaStartedAt: t, focDecidedBy: staff.shortLabel, focDecidedAt: t } : x) }));
                    onToast("Released to HK (FOC) by " + staff.shortLabel + " · HK 10-min reminder started (attendant sees normal guest request)");
                  }}>{tx("Release (FOC)")}</button>
                  <button className="btn grey sm" onClick={ () => {
                    const t = nowTime();
                    setState((p) => ({ ...p, requests: p.requests.map((x) => x.id === r.id ? { ...x, focStatus: "declined_guest", status: "Done", focDecidedBy: staff.shortLabel, focDecidedAt: t } : x) }));
                    onToast("Guest declined paid item — closed by " + staff.shortLabel + " (never sent to HK)");
                  }}>{tx("Declined by Guest")}</button>
                </>
)}
              {r.status === "Open" && (
                <button
                  className="btn blue sm"
                  onClick={ () => {
                    setState((p) => ({
                      ...p,
                      requests: p.requests.map((x) => x.id === r.id ? { ...x, status: "In Progress", handledBy: staff.shortLabel } : x),
                    }));
                    onToast(`Request claimed by ${staff.shortLabel}`);
                  }}
                >
                  {tx("Claim")}
                </button>
)}
              {r.status !== "Done" && (
                <button
                  className="btn green sm"
                  onClick={ () => {
                    const isReturnable = r.kind === "guest" && /pillow|towel|iron|adapter|baby cot|blanket|extra bed/i.test((r.focItem || r.title));
                    const returnLabel = (r.focItem || r.title) + (r.focQty && r.focQty > 1 ? " × " + r.focQty : "");
                    setState((p) => ({
                      ...p,
                      requests: p.requests.map((x) => x.id === r.id ? { ...x, status: "Done", handledBy: staff.shortLabel } : x),
                      rooms: isReturnable
                        ? p.rooms.map((rm) =>
                            rm.number === r.room
                              ? {
                                  ...rm,
                                  adhocItems: [
                                    ...(rm.adhocItems || []),
                                    { item: returnLabel, deliveredAt: nowTime(), retrieved: false, status: "pending" as const },
                                  ],
                                }
                              : rm
)
                        : p.rooms,
                    }));
                    onToast(isReturnable
                      ? `Request completed by ${staff.shortLabel} · "${returnLabel}" added to Room ${r.room} Checkout Ad-Hoc Retrieval list`
                      : `Request completed by ${staff.shortLabel}`
);
                  }}
                >
                  {tx("Mark Done")}
                </button>
)}
            </div>
          </div>
        </div>
))}
    </div>
);
}

const MAINT_CATEGORIES: MaintCategory[] = ["Plumbing", "Electrical", "Aircond", "Furniture", "Fixtures", "Other"];

function maintFloor(room: string): number {
  const m = room.match(/\d/);
  return m ? Number(m[0]) : 0;
}
function maintDate(): string {
  return new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }).replace(/^(\d+) /, "$1 ");
}
function maintClock(): string {
  return new Date().toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: true }).replace(/\s?(am|pm)$/i, (s) => " " + s.trim().toUpperCase());
}
function parseClock(time: string, date?: string): number | null {
  const m = time.trim().match(/^(\d{1,2}):(\d{2})\s*([ap])\.?m/i);
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if (m[3].toLowerCase() === "p") h += 12;
  const base = date ? new Date(date + " 00:00:00") : new Date();
  if (isNaN(base.getTime())) return null;
  base.setHours(h, Number(m[2]), 0, 0);
  return base.getTime();
}
function fmtDuration(min: number | undefined): string {
  if (min == null) return "—";
  if (min < 60) return min + " min";
  const h = Math.floor(min / 60), m = min % 60;
  return h + "h" + (m ? " " + String(m).padStart(2, "0") + "m" : "");
}

export type MaintSubView = "my_open" | "all_open" | "completed" | "unassigned" | "inventory" | "request_items" | "pm";

export const MAINT_VIEW_META: Record<MaintSubView, { title: string; sub: string }> = {
  my_open: { title: "My Open Tasks", sub: "Open tasks assigned to you" },
  all_open: { title: "All Open Tasks", sub: "All open tasks with assignees & dates" },
  completed: { title: "Completed Log", sub: "Cleared tasks, timers, photos & Approve/Redo" },
  unassigned: { title: "Unassigned Tasks", sub: "Tasks waiting to be claimed or assigned" },
  inventory: { title: "Inventory List", sub: "Maintenance spare parts & tools stock" },
  request_items: { title: "Request for Items", sub: "Submit parts purchase request to Manager" },
  pm: { title: "Preventive Maintenance (PM)", sub: "Scheduled preventive maintenance tasks" },
};

export function MaintenanceScreen({ state, setState, staff, onToast, initialView = "all_open", canSeeInventory = true, canSeeTeamTools = true }: Props & { initialView?: MaintSubView; canSeeInventory?: boolean; canSeeTeamTools?: boolean }) {
  const viewAllowed = (v: MaintSubView) => (v === "inventory" ? canSeeInventory : v === "request_items" || v === "pm" ? canSeeTeamTools : true);
  const subView: MaintSubView = viewAllowed(initialView) ? initialView : "all_open";
  const [room, setRoom] = useState("");
  const [cat, setCat] = useState<MaintCategory>("Plumbing");
  const [title, setTitle] = useState("");
  const [roundsPhoto, setRoundsPhoto] = useState(false);
  const [roundsPhotoUrl, setRoundsPhotoUrl] = useState("");
  const [view, setView] = useState<"all" | "floor" | "type">("all");
  const [floor, setFloor] = useState<number | null>(null);
  const [type, setType] = useState<MaintCategory | null>(null);
  const [redoId, setRedoId] = useState<string | null>(null);
  const [redoNote, setRedoNote] = useState("");
  const [redoBlock, setRedoBlock] = useState(true);
  const [vendorId, setVendorId] = useState<string | null>(null);
  const [closePhotos, setClosePhotos] = useState<Record<string, string>>({});
  const [vendorName, setVendorName] = useState("");
  const [vendorNote, setVendorNote] = useState("");
  const [reqItem, setReqItem] = useState(state.maintInventory[0]?.name || (isLiveServerMode() ? "" : "LED Downlight Bulb (12W Warm)"));
  const [reqQty, setReqQty] = useState(2);
  const [reqNote, setReqNote] = useState("");

  const canReview = staff.role === "supervisor" || staff.role === "hod" || staff.role === "admin" || staff.role === "hm";
  const canDoRepair = staff.role === "engineering" || staff.role === "hm" || staff.role === "admin";
  const me = displayName(staff);

  const openTickets = state.maintenance.filter((m) => m.status !== "Done");
  const myOpenTickets = openTickets.filter((m) => m.assignedTo && (m.assignedTo.includes(me) || m.assignedTo === staff.shortLabel));
  const unassignedTickets = openTickets.filter((m) => !m.assignedTo);
  const doneTickets = state.maintenance.filter((m) => m.status === "Done");

  const baseList =
    subView === "my_open"
      ? myOpenTickets
      : subView === "unassigned"
      ? unassignedTickets
      : subView === "completed"
      ? doneTickets
      : openTickets;

  const list = baseList.filter((m) => {
    if (view === "floor" && floor != null) return maintFloor(m.room) === floor;
    if (view === "type" && type != null) return m.category === type;
    return true;
  });

  const markDone = (id: string) => {
    const ticket = state.maintenance.find((m) => m.id === id);
    if (!ticket) return;
    if (!canDoRepair) {
      onToast("Blocked: Only Maintenance, Hotel Manager, or Admin can mark repairs done.");
      return;
    }
    if (!closePhotos[id]) {
      console.info("Mark repair done blocked: close photo missing for ticket " + id);
      onToast(tx("Close photo is required before marking this repair done."));
      return;
    }
    const now = Date.now();
    const repStart = parseClock(ticket.reportedAt, ticket.reportedDate);
    const workStart = ticket.startedMs ?? repStart ?? (now - 15 * 60000);
    const waitMin = repStart != null ? Math.max(0, Math.round((workStart - repStart) / 60000)) : (ticket.waitMin ?? 0);
    const repairMin = Math.max(0, Math.round((now - workStart) / 60000));
    setState((p) => ({
      ...p,
      maintenance: p.maintenance.map((x) =>
        x.id === id
          ? {
              ...x,
              status: "Done",
              vendorHold: false,
              completedBy: staff.shortLabel,
              completedAt: maintClock(),
              completedDate: maintDate(),
              waitMin,
              repairMin,
              durationMin: waitMin + repairMin,
              closePhoto: Boolean(closePhotos[id]),
              closePhotoName: closePhotos[id] ? "close.jpg" : undefined,
              closePhotoUrl: closePhotos[id] || undefined,
              approval: "Pending",
              approvedBy: undefined,
              approvedAt: undefined,
              unblockPrompted: Boolean(x.linkedBlockId),
            }
          : x
      ),
    }));
    onToast("Repair in Room " + ticket.room + " cleared by " + staff.shortLabel + " · Wait " + waitMin + "m + Repair " + repairMin + "m" + (closePhotos[id] ? " · close photo: " + closePhotos[id] : " · no close photo"));
  };

  const startRepair = (id: string) => {
    if (!canDoRepair) {
      onToast("Blocked: Only Maintenance, Hotel Manager, or Admin can start repairs.");
      return;
    }
    const t = maintClock();
    const nowMs = Date.now();
    setState((p) => ({
      ...p,
      maintenance: p.maintenance.map((x) =>
        x.id === id ? { ...x, status: "In Progress", vendorHold: false, startedAt: t, startedMs: nowMs, assignedTo: staff.shortLabel, assignedAt: x.assignedAt || (maintDate() + " · " + t) } : x
      ),
    }));
    onToast("Repair started by " + staff.shortLabel + " at " + t + " — repair timer running");
  };

  const claimTask = (id: string) => {
    const t = maintClock();
    setState((p) => ({
      ...p,
      maintenance: p.maintenance.map((x) =>
        x.id === id ? { ...x, assignedTo: staff.shortLabel, assignedAt: maintDate() + " · " + t } : x
      ),
    }));
    onToast("Task claimed by " + staff.shortLabel);
  };

  const saveVendorHold = (id: string) => {
    if (!vendorName.trim() && !vendorNote.trim()) return;
    const t = maintClock();
    setState((p) => ({
      ...p,
      maintenance: p.maintenance.map((x) =>
        x.id === id
          ? {
              ...x,
              status: "Waiting on Vendor / Parts",
              vendorHold: true,
              vendorName: vendorName.trim() || "External Vendor",
              vendorNote: vendorNote.trim() || "Awaiting external parts/contractor",
              vendorHoldAt: t,
            }
          : x
      ),
    }));
    setVendorId(null);
    setVendorName("");
    setVendorNote("");
    onToast("Task placed on Waiting on Vendor / Parts — external wait tracked separately from in-house KPI.");
  };

  const resumeInHouse = (id: string) => {
    setState((p) => ({
      ...p,
      maintenance: p.maintenance.map((x) => (x.id === id ? { ...x, status: "In Progress", vendorHold: false } : x)),
    }));
    onToast("Resumed in-house Maintenance work.");
  };

  const requestRoomBlock = async (m: (typeof state.maintenance)[number], action: "Block" | "Unblock", reason: string) => {
    try {
      const req = await submitBlockRequest(setState, staff, { room: m.room, action, reason });
      if (action === "Block") setState((p) => ({ ...p, maintenance: p.maintenance.map((x) => (x.id === m.id ? { ...x, linkedBlockId: req.id } : x)) }));
      onToast(action + " request for Room " + m.room + " sent. The room is " + (action === "Block" ? "blocked" : "unblocked") + " in eZee PMS.");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not send the request.");
    }
  };

  const toggleRoomBlockFromTask = (m: (typeof state.maintenance)[number]) => {
    const rm = state.rooms.find((r) => r.number === m.room);
    if (rm && rm.status === "Blocked") {
      void requestRoomBlock(m, "Unblock", "Maintenance: " + m.title);
      return;
    }
    if (m.occupiedEzee || rm?.occupiedEzee) {
      onToast("Blocked: Room " + m.room + " is occupied in PMS and cannot be blocked.");
      return;
    }
    void requestRoomBlock(m, "Block", "Maintenance fault: " + m.title);
  };

  const approve = (id: string) => {
    const ticket = state.maintenance.find((m) => m.id === id);
    if (!ticket) return;
    setState((p) => ({
      ...p,
      maintenance: p.maintenance.map((x) =>
        x.id === id ? { ...x, approval: "Approved", approvedBy: staff.shortLabel, approvedAt: maintClock(), approvedDate: maintDate() } : x
      ),
    }));
    onToast("Completed repair in Room " + ticket.room + " approved by " + staff.shortLabel);
  };

  const sendRedo = (id: string) => {
    const ticket = state.maintenance.find((m) => m.id === id);
    if (!ticket || !redoNote.trim()) return;
    const effectiveReblock = redoBlock && !ticket.occupiedEzee;
    setState((p) => ({
      ...p,
      maintenance: p.maintenance.map((x) =>
        x.id === id
          ? {
              ...x,
              status: "Open",
              startedAt: undefined,
              startedMs: undefined,
              redoBy: staff.shortLabel,
              redoAt: maintClock(),
              redoNote: redoNote.trim(),
              redoCount: (x.redoCount || 0) + 1,
              redoReblock: effectiveReblock,
              approval: undefined,
              approvedBy: undefined,
              approvedAt: undefined,
              unblockPrompted: false,
            }
          : x
      ),
    }));
    if (effectiveReblock && state.rooms.some((r) => r.number === ticket.room && r.status !== "Blocked")) {
      void requestRoomBlock(ticket, "Block", "Redo repair: " + redoNote.trim());
    }
    setRedoId(null);
    setRedoNote("");
    onToast(
      "Redo requested for Room " + ticket.room + " by " + staff.shortLabel + " · sent back to Maintenance · " +
      (effectiveReblock ? "block request submitted — awaiting eZee PMS confirmation" : ticket.occupiedEzee ? "no block request (eZee occupied guard)" : "no block request")
    );
  };

  const sendUnblockToFo = (roomNum: string, ticketId: string) => {
    const ticket = state.maintenance.find((m) => m.id === ticketId);
    if (!ticket) return;
    setState((p) => ({ ...p, maintenance: p.maintenance.map((x) => (x.id === ticketId ? { ...x, unblockPrompted: false } : x)) }));
    void requestRoomBlock({ ...ticket, room: roomNum }, "Unblock", "Linked maintenance repair completed by " + staff.shortLabel);
  };

  const isTaskListView = subView === "my_open" || subView === "all_open" || subView === "unassigned" || subView === "completed";

  return (
    <div className="maint" data-testid={"maint-view-" + subView}>
      {subView === "inventory" && (
        <div className="box" data-testid="maint-inventory-readonly">
          <div className="row" style={{ marginBottom: 8 }}>
            <h3 className="h3" style={{ marginBottom: 0 }}>{tx("Maintenance Spare Parts & Tools Inventory")}</h3>
            <span className="pill p-grey">{tx("Read-Only")}</span>
          </div>
          <div className="small" style={{ marginBottom: 10 }}>
            {tx("Inventory list is read-only for all staff. Only the Maintenance Manager can edit quantities or items inside Admin mode.")}
          </div>
          {state.maintInventory.map((it) => {
            const low = it.stock <= it.reorderAt;
            return (
              <div key={it.id} className="box soft row" style={{ marginBottom: 6 }}>
                <div>
                  <strong>{it.name}</strong> <span className="pill p-grey">{it.category}</span>
                  {low && <span className="pill p-red" style={{ marginLeft: 4 }}>{tx("Low Stock")}</span>}
                  <div className="small">{tx("Reorder at")} {it.reorderAt} {it.unit}</div>
                </div>
                <div style={{ textAlign: "right" }}>
                  <span className={"pill " + (low ? "p-red" : "p-blue")} data-testid={"maint-stock-" + it.id}>
                    {it.stock} {it.unit}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {subView === "request_items" && (
        <div>
          <div className="box soft">
            <h3 className="h3">{tx("Request Maintenance Items for Purchasing")}</h3>
            <div className="small" style={{ marginBottom: 8 }}>{tx("Select an item and quantity to submit a purchase request to the Manager.")}</div>
            <div className="grid-2" style={{ gap: 8 }}>
              <select className="sel" aria-label={tx("Purchase request item")} value={reqItem} onChange={(e) => setReqItem(e.target.value)}>
                {state.maintInventory.map((it) => <option key={it.id} value={it.name}>{it.name} {tx("(Stock:")} {it.stock})</option>)}
              </select>
              <div className="row-start" style={{ gap: 6 }}>
                <div className="stepper">
                  <button type="button" className="step-btn" onClick={() => setReqQty(Math.max(1, reqQty - 1))}>−</button>
                  <span className="step-val">{reqQty}</span>
                  <button type="button" className="step-btn" onClick={() => setReqQty(reqQty + 1)}>+</button>
                </div>
                <input className="inp" placeholder={tx("Reason / note...")} value={reqNote} onChange={(e) => setReqNote(e.target.value)} />
              </div>
            </div>
            <button
              className="btn blue sm"
              style={{ marginTop: 8 }}
              onClick={() => {
                setState((p) => ({
                  ...p,
                  maintPurchaseRequests: [
                    {
                      id: "mpr-" + Date.now(),
                      item: reqItem,
                      qty: reqQty,
                      note: reqNote.trim() || "Requested by Maintenance team",
                      requestedBy: staff.shortLabel,
                      requestedAt: maintDate() + " · " + maintClock(),
                      status: "Pending Manager",
                    },
                    ...p.maintPurchaseRequests,
                  ],
                }));
                setReqNote("");
                setReqQty(2);
                onToast("Purchase request submitted to Manager: " + reqQty + "× " + reqItem);
              }}
            >
              {tx("Submit Purchase Request to Manager")}
            </button>
          </div>
          <div className="box">
            <h3 className="h3">{tx("Submitted Purchase Requests (")}{state.maintPurchaseRequests.length})</h3>
            {state.maintPurchaseRequests.map((pr) => (
              <div key={pr.id} className="box soft row" style={{ marginBottom: 6 }}>
                <div>
                  <strong>{pr.qty}× {pr.item}</strong>
                  <div className="small">{pr.note} {tx("· By")} {shownStaffName(pr.requestedBy)} ({pr.requestedAt})</div>
                </div>
                <span className="pill p-amber">{tx(pr.status)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {subView === "pm" && (
        <div>
          <div className="box soft">
            <h3 className="h3">{tx("Preventive Maintenance (PM) Schedules")}</h3>
            <div className="small">{tx("Scheduled recurring hotel checks (AC filters, water pump, genset & fire panel) with checklist & photo proof.")}</div>
          </div>
          {state.pmTasks.map((pm) => {
            const allChecked = pm.checklist.every((_, i) => pm.doneChecks.includes(i));
            return (
              <div key={pm.id} className={"box " + (pm.status === "Completed" ? "soft" : "")}>
                <div className="row" style={{ marginBottom: 6 }}>
                  <div>
                    <strong>{pm.title}</strong>
                    <div className="small">{pm.area} · {pm.schedule}</div>
                  </div>
                  <span className={"pill " + (pm.status === "Completed" ? "p-green" : "p-amber")}>{tx(pm.status)}</span>
                </div>
                {pm.checklist.map((step, idx) => {
                  const checked = pm.doneChecks.includes(idx);
                  return (
                    <label key={step} className="row-start small" style={{ marginBottom: 4, cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={pm.status === "Completed"}
                        onChange={() =>
                          setState((p) => ({
                            ...p,
                            pmTasks: p.pmTasks.map((x) =>
                              x.id === pm.id
                                ? { ...x, doneChecks: checked ? x.doneChecks.filter((i) => i !== idx) : [...x.doneChecks, idx] }
                                : x
                            ),
                          }))
                        }
                      />
                      <span>{step}</span>
                    </label>
                  );
                })}
                {pm.status !== "Completed" && (
                  <div className="row-start" style={{ marginTop: 8, gap: 6, flexWrap: "wrap" }}>
                    <PhotoCaptureButton
                      slot={pm.id + ":pm"}
                      kind="PM_PROOF"
                      label={tx("Attach PM Photo Proof")}
                      capturedUrl={pm.photoProofUrl}
                      className={"btn sm " + (pm.photoProof ? "green" : "outline")}
                      onCaptured={(photo) =>
                        setState((p) => ({
                          ...p,
                          pmTasks: p.pmTasks.map((x) => (x.id === pm.id ? { ...x, photoProof: true, photoProofUrl: photo.dataUrl, photoProofKey: photo.attachmentKey } : x)),
                        }))
                      }
                      onError={(message) => onToast(message)}
                    >
                      {pm.photoProof ? tx("✓ PM Photo Proof Attached") : tx("Attach PM Photo Proof")}
                    </PhotoCaptureButton>
                    <button
                      className="btn blue sm"
                      disabled={!allChecked || !pm.photoProof}
                      onClick={() => {
                        setState((p) => ({
                          ...p,
                          pmTasks: p.pmTasks.map((x) =>
                            x.id === pm.id ? { ...x, status: "Completed", completedBy: staff.shortLabel, completedAt: maintClock() } : x
                          ),
                        }));
                        onToast("PM check completed: " + pm.title);
                      }}
                    >
                      {tx("Complete PM Check")}
                    </button>
                  </div>
                )}
                {pm.completedBy && (
                  <div className="small" style={{ color: "#15803d", marginTop: 4 }}>{tx("Completed by")} {pm.completedBy} {tx("at")} {pm.completedAt} {tx("· Photo ✓")}</div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {isTaskListView && (
        <div>
          <div className="maint-filters">
            <div className="seg maint-view" role="group" aria-label={tx("View mode")}>
              {([["all", tx("All")], ["floor", tx("By Floor")], ["type", tx("By Issue Type")]] as const).map(([k, lbl]) => (
                <button key={k} type="button" className={view === k ? "active" : ""} aria-pressed={view === k} onClick={ () => setView(k)}>
                  {lbl}
                </button>
              ))}
            </div>
            {view === "floor" && (
              <div className="maint-pills" role="group" aria-label={tx("Floor")}>
                <button type="button" className={"fpill" + (floor == null ? " on" : "")} onClick={ () => setFloor(null)}>{tx("All floors")}</button>
                {[1, 2, 3, 4, 5, 6, 7, 8].map((f) => (
                  <button key={f} type="button" className={"fpill" + (floor === f ? " on" : "")} onClick={ () => setFloor(f)}>{tx("Floor")} {f}</button>
                ))}
              </div>
            )}
            {view === "type" && (
              <div className="maint-pills" role="group" aria-label={tx("Issue type")}>
                <button type="button" className={"fpill" + (type == null ? " on" : "")} onClick={ () => setType(null)}>{tx("All types")}</button>
                {MAINT_CATEGORIES.map((c) => (
                  <button key={c} type="button" className={"fpill" + (type === c ? " on" : "")} onClick={ () => setType(c)}>{c}</button>
                ))}
              </div>
            )}
          </div>

          {subView === "all_open" && (
            <div className="box soft">
              <h3 className="h3">{tx("Log New Issue (Rounds / Fault Report)")}</h3>
              <div className="grid-4">
                <input className="inp" placeholder={tx("Room / Public Area")} value={room} onChange={(e) => setRoom(e.target.value)} />
                <select className="sel" value={cat} onChange={(e) => setCat(e.target.value as MaintCategory)}>
                  {MAINT_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
                </select>
                <input className="inp" placeholder={tx("Issue description...")} value={title} onChange={(e) => setTitle(e.target.value)} />
                <button
                  className="btn blue sm"
                  onClick={ () => {
                    if (!room.trim()) {
                      onToast("Please enter a room number or location.");
                      return;
                    }
                    if (!title.trim()) {
                      onToast("Please enter an issue description.");
                      return;
                    }
                    const t = maintClock();
                    setState((p) => ({
                      ...p,
                      maintenance: [
                        {
                          id: "mt-" + Date.now(),
                          room: room.trim(),
                          category: cat,
                          title: title.trim(),
                          reportedBy: staff.shortLabel,
                          reportedAt: t,
                          reportedDate: maintDate(),
                          status: "Open",
                          isRounds: staff.role === "engineering",
                          photo: roundsPhoto,
                          photoUrl: roundsPhotoUrl || undefined,
                        },
                        ...p.maintenance,
                      ],
                    }));
                    setTitle("");
                    setRoundsPhoto(false);
                    setRoundsPhotoUrl("");
                    onToast("Maintenance issue logged" + (roundsPhoto ? " with photo" : "") + " by " + staff.shortLabel);
                  }}
                >
                  {tx("Submit Issue")}
                </button>
              </div>
              <div className="small" style={{ marginTop: 6 }}>
                <PhotoCaptureButton
                  slot="maint-rounds"
                  kind="MAINT_ROUNDS"
                  label={tx("Attach rounds inspection photo")}
                  capturedUrl={roundsPhotoUrl}
                  className={"btn sm " + (roundsPhoto ? "green" : "outline")}
                  onCaptured={(photo) => { setRoundsPhoto(true); setRoundsPhotoUrl(photo.dataUrl); }}
                  onError={(message) => onToast(message)}
                >
                  {roundsPhoto ? tx("Photo ✓") : tx("Attach rounds inspection photo")}
                </PhotoCaptureButton>
              </div>
            </div>
          )}

          <h3 className="h3" style={{ margin: "4px 2px 10px" }}>{MAINT_VIEW_META[subView].title} ({list.length})</h3>

          {list.length === 0 && (
            <div className="box soft small">{tx("No tasks found for this view.")}</div>
          )}

          {list.map((m) => {
            const fl = maintFloor(m.room);
            const linkedRoom = state.rooms.find((r) => r.number === m.room);
            const isBlocked = linkedRoom?.status === "Blocked";
            if (subView !== "completed") {
              return (
                <div key={m.id} className={"box " + (m.linkedBlockId || m.redoBy || m.vendorHold ? "amber" : "")}>
                  <div className="row" style={{ alignItems: "flex-start", gap: 8, flexWrap: "wrap" }}>
                    <div>
                      <div className="row-start" style={{ flexWrap: "wrap", gap: 4 }}>
                        <strong>{/\d/.test(m.room) ? "" + tx("Room") + " " + m.room : m.room}{fl ? " " + tx("· Floor") + " " + fl : ""}</strong>
                        <span className="pill p-blue">{m.category}</span>
                        {m.isRounds && <span className="pill p-grey">{tx("Rounds")}</span>}
                        {isBlocked ? <span className="pill p-red">{tx("Room Blocked")}</span> : m.linkedBlockId && <span className="pill p-amber">{tx("Block Requested")}</span>}
                        {m.vendorHold && <span className="pill p-amber">{tx("Waiting on Vendor / Parts")}</span>}
                        {m.redoBy && <span className="pill p-red">{tx("Redo requested by")} {m.redoBy}</span>}
                        <span className="pill p-amber">{tx(m.status)}</span>
                      </div>
                      <div style={{ marginTop: 4 }}>{m.title}</div>
                      <div className="small" style={{ marginTop: 4 }}>
                        {tx("Reported by")} <strong>{shownStaffName(m.reportedBy)}</strong> · {m.reportedDate ? m.reportedDate + ", " : ""}{m.reportedAt}
                        {m.assignedTo ? " " + tx("· Assigned to") + " " + shownStaffName(m.assignedTo) : " " + tx("· Unassigned") + ""}
                        {m.assignedAt ? " (" + m.assignedAt + ")" : ""}
                      </div>
                      {m.vendorHold && (
                        <div className="small" style={{ color: "#92400e", marginTop: 3 }}>
                          {tx("External hold (")}{m.vendorName}): {m.vendorNote} {tx("— external wait excluded from in-house repair KPI")}
                        </div>
                      )}
                      {m.redoBy && (
                        <div className="small" style={{ marginTop: 4, color: "#b45309" }}>
                          {tx("Redo requested by")} <strong>{m.redoBy}</strong> {tx("at")} {m.redoAt}: “{m.redoNote}”
                          {m.completedBy ? " " + tx("· Previously cleared by") + " " + m.completedBy : ""}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="row-start" style={{ marginTop: 8, gap: 6, flexWrap: "wrap" }}>
                    {!m.assignedTo && canDoRepair && (
                      <button className="btn outline sm" onClick={() => claimTask(m.id)}>{tx("Claim Task")}</button>
                    )}
                    {canDoRepair && m.status === "Open" && (
                      <button className="btn blue sm" onClick={() => startRepair(m.id)}>{tx("Start Repair")}</button>
                    )}
                    {canDoRepair && m.status === "In Progress" && (
                      <>
                        <PhotoCaptureButton
                          slot={m.id + ":close"}
                          kind="MAINT_CLOSE"
                          label={tx("Attach Close Photo")}
                          capturedUrl={closePhotos[m.id]}
                          className={"btn sm " + (closePhotos[m.id] ? "green" : "outline")}
                          onCaptured={(photo) => setClosePhotos((p) => ({ ...p, [m.id]: photo.dataUrl }))}
                          onError={(message) => onToast(message)}
                        >
                          {closePhotos[m.id] ? tx("Close Photo ✓") : tx("Attach Close Photo")}
                        </PhotoCaptureButton>
                        <button className="btn green sm" disabled={!closePhotos[m.id]} onClick={() => markDone(m.id)}>{tx("Mark Repair Done")}</button>
                      </>
                    )}
                    {canDoRepair && !m.vendorHold && (
                      <button className="btn outline sm" onClick={() => { setVendorId(vendorId === m.id ? null : m.id); setVendorName(""); setVendorNote(""); }}>
                        {tx("Waiting on Vendor / Parts")}
                      </button>
                    )}
                    {canDoRepair && m.vendorHold && (
                      <button className="btn blue sm" onClick={() => resumeInHouse(m.id)}>{tx("Resume In-House")}</button>
                    )}
                    {(canDoRepair || canReview) && linkedRoom && (
                      <button className={"btn sm " + (isBlocked ? "green" : "red")} onClick={() => toggleRoomBlockFromTask(m)}>
                        {isBlocked ? tx("Request Unblock") : tx("Request Block")}
                      </button>
                    )}
                  </div>
                  {vendorId === m.id && (
                    <div className="box soft" style={{ marginTop: 8, marginBottom: 0 }}>
                      <div className="small" style={{ fontWeight: 700, marginBottom: 4 }}>{tx("External Contractor / Vendor Hold")}</div>
                      <div className="grid-2" style={{ gap: 6 }}>
                        <input className="inp" placeholder={tx("Vendor / contractor name...")} value={vendorName} onChange={(e) => setVendorName(e.target.value)} />
                        <input className="inp" placeholder={tx("Reason / parts awaited...")} value={vendorNote} onChange={(e) => setVendorNote(e.target.value)} />
                      </div>
                      <button className="btn amber sm" style={{ marginTop: 6 }} onClick={() => saveVendorHold(m.id)}>{tx("Confirm Vendor Hold")}</button>
                    </div>
                  )}
                </div>
              );
            }

            return (
              <div key={m.id} className="box">
                <div className="row" style={{ alignItems: "flex-start", gap: 8, flexWrap: "wrap" }}>
                  <div>
                    <div className="row-start" style={{ flexWrap: "wrap", gap: 4 }}>
                      <strong>{/\d/.test(m.room) ? "" + tx("Room") + " " + m.room : m.room}{fl ? " " + tx("· Floor") + " " + fl : ""}</strong>
                      <span className="pill p-blue">{m.category}</span>
                      <span className="pill p-green">{tx("Done")}</span>
                      {m.closePhoto && <span className="pill p-grey">{tx("Close Photo ✓")}</span>}
                      {m.approval && (
                        <span className={"pill " + (m.approval === "Approved" ? "p-green" : "p-amber")}>{m.approval}</span>
                      )}
                    </div>
                    <div style={{ marginTop: 4 }}>{m.title}</div>
                    <div className="small" style={{ marginTop: 4 }}>
                      {tx("Reported by")} <strong>{shownStaffName(m.reportedBy)}</strong> ({m.reportedDate || ""} {m.reportedAt}{tx(") · Cleared by")} <strong>{m.completedBy ? shownStaffName(m.completedBy) : tx("Maintenance")}</strong> ({m.completedDate || ""} {m.completedAt || ""})
                    </div>
                    <div className="small">
                      {tx("Wait time:")} <strong>{m.waitMin ?? 0}m</strong> {tx("· Repair time:")} <strong>{m.repairMin ?? m.durationMin ?? 0}m</strong>
                      {m.approvedBy ? " " + tx("· Approved by") + " " + m.approvedBy + " " + tx("at") + " " + m.approvedAt : ""}
                    </div>
                  </div>
                </div>
                <div className="row-start" style={{ marginTop: 8, gap: 6, flexWrap: "wrap" }}>
                  {canReview && m.approval !== "Approved" && (
                    <>
                      <button className="btn green sm" onClick={() => approve(m.id)}>{tx("Approve")}</button>
                      <button className="btn red sm" onClick={() => { setRedoId(redoId === m.id ? null : m.id); setRedoNote(""); setRedoBlock(!m.occupiedEzee); }}>{tx("Redo")}</button>
                    </>
                  )}
                  {m.unblockPrompted && (
                    <button className="btn blue sm" onClick={() => sendUnblockToFo(m.room, m.id)}>{tx("Send Unblock Request to FO")}</button>
                  )}
                </div>
                {redoId === m.id && (
                  <div className="box soft" style={{ marginTop: 8, marginBottom: 0 }}>
                    <input className="inp" placeholder={tx("Reason for Redo...")} value={redoNote} onChange={(e) => setRedoNote(e.target.value)} />
                    <label className="small row-start" style={{ marginTop: 6, cursor: "pointer" }}>
                      <input type="checkbox" checked={redoBlock} disabled={Boolean(m.occupiedEzee)} onChange={(e) => setRedoBlock(e.target.checked)} />
                      <span>{m.occupiedEzee ? tx("Room is occupied in eZee PMS (cannot re-block)") : tx("Request room block until repair is redone")}</span>
                    </label>
                    <button className="btn red sm" style={{ marginTop: 6 }} onClick={() => sendRedo(m.id)}>{tx("Confirm Redo")}</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function BlockUnblockScreen({ state, setState, staff, onToast, canSeeAll }: Props & { canSeeAll?: boolean }) {
  const live = isLiveServerMode();
  const [room, setRoom] = useState("");
  const [action, setAction] = useState<"Block" | "Unblock">("Block");
  const [reason, setReason] = useState("");
  const [photo, setPhoto] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [blockCamOpen, setBlockCamOpen] = useState(false);

  React.useEffect(() => {
    if (!live) return;
    void refreshRoomBlocks(setState);
    const id = setInterval(() => { void refreshRoomBlocks(setState); void refreshLiveHousekeeping(setState); }, 60_000);
    return () => clearInterval(id);
  }, [live, setState]);

  const me = displayName(staff);
  const seeAll = canSeeAll ?? ["fo", "fo_hod", "hod", "accounts_hod", "hm", "admin", "superuser", "engineering"].includes(staff.role);
  const requests = live || seeAll ? state.blockRequests : state.blockRequests.filter((b) => (b.requestedById && staff.id ? b.requestedById === staff.id : b.requestedBy === me));
  const blockList = requests.filter((b) => b.action === "Block");
  const unblockList = requests.filter((b) => b.action === "Unblock");
  const blockedRooms = state.rooms.filter((r) => (live ? r.pmsBlocked : r.status === "Blocked"));
  const open = requests.find((b) => b.id === openId);

  const submit = async () => {
    const num = room.trim();
    if (!num) { onToast("Please enter a room number."); return; }
    if (!reason.trim()) { onToast("Please enter a reason."); return; }
    if (!state.rooms.some((r) => r.number === num)) {
      onToast("Invalid room number (" + num + ") — must match one of the hotel rooms.");
      return;
    }
    setBusy(true);
    try {
      await submitBlockRequest(setState, staff, { room: num, action, reason: reason.trim(), photo });
      setRoom("");
      setReason("");
      setPhoto(undefined);
      setBlockCamOpen(false);
      onToast(action + " request for Room " + num + " sent.");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not send the request.");
    } finally {
      setBusy(false);
    }
  };

  const section = (id: string, title: string, list: BlockRequest[]) => (
    <section className="box" data-testid={id}>
      <h3 className="h3">{title} ({list.length})</h3>
      {list.length === 0 && <div className="small">{tx("No requests.")}</div>}
      {list.map((b) => (
        <button
          key={b.id}
          type="button"
          className="box soft"
          data-testid={"block-request-" + b.id}
          onClick={() => setOpenId(b.id)}
          style={{ display: "block", width: "100%", textAlign: "left", cursor: "pointer", fontFamily: "inherit", color: "inherit", marginBottom: 8, overflowWrap: "anywhere" }}
        >
          <span className="row-start" style={{ gap: 6, flexWrap: "wrap" }}>
            <strong>{tx("Room")} {b.room}</strong>
            <span className={"pill " + (b.status === "Done in PMS" ? "p-green" : "p-amber")}>{tx(b.status)}</span>
            {b.photo && <span className="pill p-grey">{tx("Photo")}</span>}
          </span>
          <span style={{ display: "block", marginTop: 4 }}>{b.reason}</span>
          <span className="small" style={{ display: "block", marginTop: 2 }}>{tx("Requested by")} <strong>{shownStaffName(b.requestedBy)}</strong> · {b.requestedAt}</span>
        </button>
      ))}
    </section>
  );

  return (
    <div data-testid="block-unblock-screen">
      <div className="box soft">
        <h3 className="h3">{tx("Block or Unblock room")}</h3>
        <div className="small" style={{ marginBottom: 8 }}>
          {tx("Submit a request. Rooms are blocked and unblocked in eZee PMS, and MyOA shows the live PMS status below.")}
        </div>
        <div className="grid-2" style={{ gap: 8 }}>
          <input className="inp" aria-label={tx("Room number")} placeholder={tx("Room number")} value={room} onChange={(e) => setRoom(e.target.value)} />
          <select className="sel" aria-label={tx("Request type")} value={action} onChange={(e) => setAction(e.target.value as "Block" | "Unblock")}>
            <option value="Block">{tx("Block")}</option>
            <option value="Unblock">{tx("Unblock")}</option>
          </select>
        </div>
        <textarea className="txt" aria-label={tx("Reason")} placeholder={tx("Reason...")} style={{ marginTop: 8, width: "100%" }} value={reason} onChange={(e) => setReason(e.target.value)} />
        <div className="small" style={{ display: "block", marginTop: 8 }}>
          {tx("Photo (optional)")}
          <button
            type="button"
            className="btn outline sm"
            data-testid="block-photo-input"
            style={{ display: "block", marginTop: 4 }}
            onClick={() => {
              if (busy) {
                console.info("Block photo skipped: request submit is in progress");
                return;
              }
              setBlockCamOpen(true);
            }}
          >
            {photo ? tx("Retake") : tx("Capture Photo")}
          </button>
        </div>
        {blockCamOpen ? (
          <CameraCaptureModal
            title={tx("Photo (optional)")}
            slot="block-photo"
            kind="BLOCK"
            filename="block-photo.jpg"
            onCaptured={(captured) => {
              if (!captured || !captured.dataUrl) {
                console.info("Block photo skipped: capture returned empty");
                setPhoto(undefined);
                setBlockCamOpen(false);
                return;
              }
              setPhoto(captured.dataUrl);
              setBlockCamOpen(false);
            }}
            onClose={() => {
              console.info("Block photo skipped: camera picker cancelled");
              setBlockCamOpen(false);
            }}
            onError={(message) => onToast(message)}
          />
        ) : null}
        {photo && <img src={photo} alt={tx("Attached photo")} data-testid="block-photo-preview" style={{ maxWidth: 120, maxHeight: 90, borderRadius: 8, marginTop: 6, display: "block" }} />}
        <button className="btn blue sm" style={{ marginTop: 10 }} data-testid="block-submit" disabled={busy} onClick={() => void submit()}>
          {busy ? tx("Sending…") : "" + tx("Submit") + " " + action + " " + tx("Request") + ""}
        </button>
      </div>

      {!seeAll && <div className="small" style={{ margin: "0 2px 8px" }}>{tx("Showing your own requests.")}</div>}
      {section("requested-block-rooms", tx("Requested Block Rooms"), blockList)}
      {section("requested-unblock-rooms", tx("Requested Unblock Rooms"), unblockList)}

      <section className="box" data-testid="pms-blocked-rooms">
        <h3 className="h3">{tx("Actual Blocked Rooms (from PMS) (")}{blockedRooms.length})</h3>
        {blockedRooms.length === 0 && <div className="small">{tx("No rooms are blocked in eZee PMS right now.")}</div>}
        {blockedRooms.map((r) => (
          <div key={r.number} className="box red" data-testid={"pms-blocked-" + r.number} style={{ marginBottom: 8, overflowWrap: "anywhere" }}>
            <div className="row-start" style={{ gap: 6, flexWrap: "wrap" }}>
              <strong>{tx("Room")} {r.number}</strong>
              <span className="pill p-red">{tx("Blocked")} {blockedDuration(r.pmsBlockedAt)}</span>
            </div>
            <div className="small" style={{ marginTop: 4 }}>{tx("Blocked by")} <strong>{r.pmsBlockedBy || "—"}</strong> · {fmtMytDateTime(r.pmsBlockedAt)}</div>
            {r.pmsBlockReason && <div className="small" style={{ marginTop: 2 }}>{tx("Reason:")} {r.pmsBlockReason}</div>}
          </div>
        ))}
      </section>

      {open && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={open.action + " " + tx("request for Room") + " " + open.room} data-testid="block-request-modal" onClick={() => setOpenId(null)}>
          <div className="modal-card" style={{ maxHeight: "90vh", overflowY: "auto", overflowWrap: "anywhere" }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ marginBottom: 8 }}>
              <h3 className="h3" style={{ marginBottom: 0 }}>{open.action} {tx("request · Room")} {open.room}</h3>
              <button className="btn grey sm" aria-label={tx("Close")} onClick={() => setOpenId(null)}>✕</button>
            </div>
            <div className="small" style={{ lineHeight: 1.7 }}>
              <div><strong>{tx("Status:")}</strong> {tx(open.status)}</div>
              <div><strong>{tx("Reason:")}</strong> {open.reason}</div>
              <div><strong>{tx("Requested by:")}</strong> {shownStaffName(open.requestedBy)}{open.department ? " (" + open.department + ")" : ""}</div>
              <div><strong>{tx("Date / time:")}</strong> {open.requestedAt}</div>
            </div>
            {open.photo
              ? <img src={open.photo} alt={"" + tx("Room") + " " + open.room + " " + tx("request photo") + ""} data-testid="block-request-photo" style={{ width: "100%", height: "auto", borderRadius: 8, marginTop: 10, display: "block" }} />
              : <div className="small" style={{ marginTop: 10 }}>{tx("No photo attached.")}</div>}
          </div>
        </div>
      )}
    </div>
  );
}

function maskIdNo(idNo?: string): string {
  const s = (idNo || "").trim();
  if (!s) return "—";
  if (s.length <= 4) return "••••";
  return "••••" + s.slice(-4);
}

export function LostFoundScreen({ state, setState, staff, onToast }: Props) {
  const [room, setRoom] = useState("");
  const [item, setItem] = useState("");
  const [loc, setLoc] = useState("");
  const [claimId, setClaimId] = useState<string | null>(null);
  const [claimantName, setClaimantName] = useState("");
  const [claimantIdNo, setClaimantIdNo] = useState("");
  const [authorizedBy, setAuthorizedBy] = useState(staff.shortLabel);
  const [handoverPhoto, setHandoverPhoto] = useState(false);
  const [handoverPhotoName, setHandoverPhotoName] = useState("");
  const [handoverPhotoUrl, setHandoverPhotoUrl] = useState("");
  const [handoverPhotoKey, setHandoverPhotoKey] = useState("");
  const [itemPhotoUrl, setItemPhotoUrl] = useState("");
  const [itemPhotoKey, setItemPhotoKey] = useState("");
  const [claimErr, setClaimErr] = useState<string | null>(null);

  const isAttendant = staff.role === "attendant" || staff.role === "night_hk";
  const canMarkClaimed =
    staff.role === "fo" ||
    staff.role === "fo_hod" ||
    staff.role === "supervisor" ||
    staff.role === "hod" ||
    staff.role === "hm" ||
    staff.role === "admin";
  const me = displayName(staff);

  const visibleLostFound = isAttendant
    ? state.lostFound.filter((lf) => lf.foundBy === staff.shortLabel || lf.foundBy.includes(me) || lf.foundBy.includes(staff.name))
    : state.lostFound;

  return (
    <div>
      <div className="box soft">
        <h3 className="h3">{tx("Log Lost & Found Item")}</h3>
        <div className="grid-4">
          <input className="inp" placeholder={tx("Room / Area")} value={room} onChange={(e) => setRoom(e.target.value)} />
          <input className="inp" placeholder={tx("Item description...")} value={item} onChange={(e) => setItem(e.target.value)} />
          <input className="inp" placeholder={tx("Stored location")} value={loc} onChange={(e) => setLoc(e.target.value)} />
          <button
            className="btn blue sm"
            onClick={ () => {
              if (!room.trim()) {
                onToast("Please enter the room number or area where item was found.");
                return;
              }
              if (!item.trim()) {
                onToast("Please enter the item description.");
                return;
              }
              if (!loc.trim()) {
                onToast("Please enter the storage location.");
                return;
              }
              if (!itemPhotoUrl) {
                console.info("Lost and Found log blocked: item photo missing");
                onToast(tx("Item photo is required before logging a Lost & Found item."));
                return;
              }
              setState((p) => ({
                ...p,
                lostFound: [
                  {
                    id: "lf-" + Date.now(),
                    room: room.trim(),
                    item: item.trim(),
                    foundBy: staff.shortLabel,
                    foundAt: nowTime(),
                    location: loc.trim(),
                    photo: true,
                    photoUrl: itemPhotoUrl,
                    photoKey: itemPhotoKey || undefined,
                    status: "Stored",
                  },
                  ...p.lostFound,
                ],
              }));
              setItem("");
              setItemPhotoUrl("");
              setItemPhotoKey("");
              onToast("Lost & Found item logged with photo by " + staff.shortLabel);
            }}
          >
            <Icon name="camera" size={15} /> {tx("Log with Photo")}
          </button>
        </div>
        <div style={{ marginTop: 8 }}>
          <PhotoCaptureButton
            slot="lf-item"
            kind="LOST_FOUND"
            label={tx("Capture Item Photo")}
            capturedUrl={itemPhotoUrl}
            className={"btn sm " + (itemPhotoUrl ? "green" : "outline")}
            onCaptured={(photo) => { setItemPhotoUrl(photo.dataUrl); setItemPhotoKey(photo.attachmentKey || ""); }}
            onError={(message) => onToast(message)}
          >
            {itemPhotoUrl ? tx("Photo ✓") : tx("Capture Item Photo")}
          </PhotoCaptureButton>
        </div>
      </div>

      {visibleLostFound.length === 0 && (
        <div className="box small">{tx("You have not logged any Lost & Found items yet.")}</div>
      )}

      {visibleLostFound.map((lf) => {
        const isClaimed = lf.status === "Claimed by Guest";
        return (
          <div key={lf.id} className="box">
            <div className="row">
              <div>
                <div className="row-start">
                  <strong>{tx("Room")} {lf.room} · {lf.item}</strong>
                  <span className={"pill " + (isClaimed ? "p-green" : "p-amber")}>{isClaimed ? tx("Claimed") : tx("Unclaimed")}</span>
                  {lf.photo && <span className="pill p-grey">{tx("Photo ✓")}</span>}
                </div>
                <div className="small" style={{ marginTop: 4 }}>
                  {tx("Found by")} <strong>{shownStaffName(lf.foundBy)}</strong> {tx("at")} {lf.foundAt} {tx("· Stored at")} {lf.location}
                  {!isAttendant && lf.claimantName ? " " + tx("· Claimant:") + " " + lf.claimantName + " " + tx("(ID/Passport:") + " " + maskIdNo(lf.claimantIdNo) + ")" : ""}
                  {!isAttendant && (lf.authorizedBy ? " " + tx("· Authorized by") + " " + lf.authorizedBy : lf.handledBy ? " " + tx("· Handed over by") + " " + lf.handledBy : "")}
                  {lf.handoverPhoto ? " " + tx("· Handover Photo ✓") + "" : ""}
                </div>
              </div>
              {!isClaimed && canMarkClaimed && (
                <button
                  className="btn green sm"
                  onClick={ () => {
                    setClaimId(claimId === lf.id ? null : lf.id);
                    setClaimantName("");
                    setClaimantIdNo("");
                    setAuthorizedBy(staff.shortLabel);
                    setHandoverPhoto(false);
                    setHandoverPhotoName("");
                    setHandoverPhotoUrl("");
                    setHandoverPhotoKey("");
                    setClaimErr(null);
                  }}
                >
                  {claimId === lf.id ? tx("Cancel") : tx("Mark Claimed")}
                </button>
              )}
            </div>
            {!isClaimed && canMarkClaimed && claimId === lf.id && (
              <div className="box soft" style={{ marginTop: 10, marginBottom: 0 }}>
                <div className="small" style={{ fontWeight: 700, marginBottom: 6 }}>{tx("Guest Handover Verification (All Fields + Handover Photo Required)")}</div>
                <div className="grid-3">
                  <input className="inp" placeholder={tx("Claimant full name *")} value={claimantName} onChange={(e) => { setClaimantName(e.target.value); setClaimErr(null); }} />
                  <input className="inp" placeholder={tx("ID / Passport number *")} value={claimantIdNo} onChange={(e) => { setClaimantIdNo(e.target.value); setClaimErr(null); }} />
                  <input className="inp" placeholder={tx("Staff authorizer *")} value={authorizedBy} onChange={(e) => { setAuthorizedBy(e.target.value); setClaimErr(null); }} />
                </div>
                <div className="row" style={{ marginTop: 8, flexWrap: "wrap", gap: 8 }}>
                  <label className="small" style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", fontWeight: 700 }}>
                    <PhotoCaptureButton
                      slot={"lf-handover-" + lf.id}
                      kind="LOST_FOUND_HANDOVER"
                      label={tx("Handover photo")}
                      capturedUrl={handoverPhotoUrl}
                      className={"btn sm " + (handoverPhoto ? "green" : "outline")}
                      onCaptured={(photo) => {
                        setHandoverPhoto(true);
                        setHandoverPhotoName("handover.jpg");
                        setHandoverPhotoUrl(photo.dataUrl);
                        setHandoverPhotoKey(photo.attachmentKey || "");
                        setClaimErr(null);
                      }}
                      onError={(message) => { setClaimErr(message); onToast(message); }}
                    >
                      {handoverPhoto ? tx("✓ Photo Captured") : tx("Capture Handover Photo")}
                    </PhotoCaptureButton>
                    {tx("Handover photo attached * (mandatory)")}
                  </label>
                  <button
                    className="btn green sm"
                    onClick={ () => {
                      if (!claimantName.trim() || !claimantIdNo.trim() || !authorizedBy.trim()) {
                        setClaimErr("Claimant name, ID/passport number, and staff authorizer are all required.");
                        return;
                      }
                      if (!handoverPhoto || !handoverPhotoUrl) {
                        console.info("Lost and Found claim blocked: handover photo missing");
                        setClaimErr("Handover photo is mandatory before closing a Lost & Found claim.");
                        return;
                      }
                      setState((p) => ({
                        ...p,
                        lostFound: p.lostFound.map((x) =>
                          x.id === lf.id
                            ? {
                                ...x,
                                status: "Claimed by Guest",
                                handledBy: authorizedBy.trim(),
                                authorizedBy: authorizedBy.trim(),
                                claimantName: claimantName.trim(),
                                claimantIdNo: claimantIdNo.trim(),
                                claimedBy: claimantName.trim(),
                                claimedAt: nowTime(),
                                handoverPhoto: handoverPhoto,
                                handoverPhotoName: handoverPhotoName || undefined,
                                handoverPhotoUrl: handoverPhotoUrl || undefined,
                                handoverPhotoKey: handoverPhotoKey || undefined,
                              }
                            : x
                        ),
                      }));
                      setClaimId(null);
                      setClaimErr(null);
                      onToast("Item handed over with photo to " + claimantName.trim() + " (authorized by " + authorizedBy.trim() + ")");
                    }}
                  >
                    {tx("Confirm Guest Handover")}
                  </button>
                </div>
                {claimErr && <div className="small" style={{ color: "#b91c1c", marginTop: 6, fontWeight: 600 }}>{claimErr}</div>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function SettingsScreen({ state, setState, staff, onToast, sa, setSa }: Props & { sa?: StaffAppState; setSa?: React.Dispatch<React.SetStateAction<StaffAppState>> }) {
  const s = state.settings;
  const [newDutyName, setNewDutyName] = useState("");
  const [newDutySched, setNewDutySched] = useState<"Daily" | "Weekly" | "Monthly" | "Specific days">("Daily");
  const [newDutyRole, setNewDutyRole] = useState<"Floor attendant" | "Shift" | "Night HK">("Shift");

  const updateSettings = (patch: Partial<typeof s>) => {
    setState((p) => ({ ...p, settings: { ...p.settings, ...patch } }));
  };

  return (
    <div>
      {/* Standard HK Practice */}
      <div className="box">
        <h3 className="h3">{tx("Standard HK Practice")}</h3>
        <div className="small" style={{ marginBottom: 10 }}>
          {tx("MyCiti standard: Check-Out / check-in turnaround is a VD Room full clean. Stayover rooms are cleaned on guest request. Front Office sets a requested stayover to MK or FMK. REFILL is logged from the Guest Request tile.")}
        </div>
        <div className="grid-2">
          {([
            ["VD", tx("Check-Out (VD Room)"), tx("Full clean: toilet, all bed linen, sweep and mop, mugs, amenities, bedside tables, desk, wardrobe, dustbin.")],
            ["FMK", tx("FMK (Full Make-Up Room)"), tx("Full stayover clean: toilet, all bed linen, sweep and mop, desk, mugs, amenities, dustbin.")],
            ["MK", tx("MK (Make-Up Room)"), tx("Make and tidy the bed, sweep, desk, mugs, refill toiletries and amenities as required, dustbin, towels only on guest request.")],
            ["REFILL", tx("REFILL (Amenities Replenishment)"), tx("Refill toiletries and amenities as required, empty and clean the dustbin.")],
          ] as const).map(([code, title, desc]) => (
            <div key={code} className="box soft" style={{ marginBottom: 0 }}>
              <strong>{title}</strong>
              <div className="small" style={{ marginTop: 4 }}>{desc}</div>
            </div>
          ))}
        </div>
        <div className="row-start" style={{ marginTop: 10, flexWrap: "wrap", gap: 8 }}>
          <span className="small"><strong>{tx("Stayover rooms:")}</strong></span>
          <button className={"btn sm " + ((s.stayoverSchedule || "on_request") === "on_request" ? "blue" : "grey")} onClick={() => { updateSettings({ stayoverSchedule: "on_request" }); onToast("Standard HK Practice: stayover rooms cleaned on guest request by " + staff.shortLabel); }}>{tx("On guest request")}</button>
          <button className={"btn sm " + (s.stayoverSchedule === "daily" ? "blue" : "grey")} onClick={() => { updateSettings({ stayoverSchedule: "daily" }); onToast("Standard HK Practice: stayover rooms cleaned daily by " + staff.shortLabel); }}>{tx("Daily")}</button>
        </div>
      </div>

      {/* Capacity, Supervisor & Roster Alarms */}
      <div className="grid-2">
        <div className="box" style={{ marginBottom: 14 }}>
          <h3 className="h3">{tx("Shift Capacity & Inspection Supervisor")}</h3>
          <div className="row" style={{ marginBottom: 12 }}>
            <div>
              <strong>{tx("Max Rooms per Attendant")}</strong>
              <div className="small">{tx("Used by Auto Shift Builder, Leave Advisor & Overtime suggestions.")}</div>
            </div>
            <div className="stepper">
              <button className="step-btn" onClick={ () => updateSettings({ maxRoomsPerAttendant: Math.max(8, s.maxRoomsPerAttendant - 1) })}>−</button>
              <span className="step-val">{s.maxRoomsPerAttendant}</span>
              <button className="step-btn" onClick={ () => updateSettings({ maxRoomsPerAttendant: Math.min(24, s.maxRoomsPerAttendant + 1) })}>+</button>
            </div>
          </div>
          <div>
            <label className="small" style={{ fontWeight: 700 }}>{tx("Daily Inspection Supervisor")}</label>
            <select
              className="sel"
              style={{ marginTop: 4 }}
              value={s.inspectionSupervisor}
              onChange={(e) => {
                updateSettings({ inspectionSupervisor: e.target.value });
                onToast(`Daily Inspection Supervisor updated to ${e.target.value}`);
              }}
            >
              <option value="HK Supervisor">{tx("HK Supervisor")}</option>
              <option value="HK Manager">{tx("HK Manager")}</option>
              <option value="Hotel Manager">{tx("Hotel Manager")}</option>
            </select>
          </div>
        </div>

        <div className="box" style={{ marginBottom: 14 }}>
          <h3 className="h3">{tx("Shift Carry-Forward & Roster Alarms")}</h3>
          <div className="row" style={{ marginBottom: 10 }}>
            <div>
              <strong>{tx("Automatic Shift Carry-Forward")}</strong>
              <div className="small">{tx("Once assigned, attendants continue their shift & allocated rooms unless changed.")}</div>
            </div>
            <button
              className={`btn sm ${s.autoCarryForward ? "green" : "grey"}`}
              onClick={ () => updateSettings({ autoCarryForward: !s.autoCarryForward })}
            >
              {s.autoCarryForward ? tx("Enabled") : tx("Off")}
            </button>
          </div>
          <div className="row" style={{ marginBottom: 8 }}>
            <span className="small"><strong>{tx("9:00 PM Alarm → HK Manager")}</strong> {tx("if next-day roster unassigned")}</span>
            <span className="pill p-green">{tx("Active")}</span>
          </div>
          <div className="row" style={{ marginBottom: 10 }}>
            <span className="small"><strong>{tx("10:00 PM Escalation → Hotel Manager")}</strong> {tx("if still unassigned")}</span>
            <span className="pill p-green">{tx("Active")}</span>
          </div>
          <div className="row">
            <span className="small"><strong>{tx("Attendant Other Duties Assigned")}</strong> {tx("(shows conditional Home tile)")}</span>
            <button
              className={`btn sm ${s.sitiHasOtherDuties ? "blue" : "grey"}`}
              onClick={ () => updateSettings({ sitiHasOtherDuties: !s.sitiHasOtherDuties })}
            >
              {s.sitiHasOtherDuties ? tx("Assigned") : tx("None")}
            </button>
          </div>
        </div>
      </div>

      {/* Standard Duties Matrix */}
      <div className="box">
        <h3 className="h3">{tx("Standard Duties Matrix")}</h3>
        <div className="small" style={{ marginBottom: 10 }}>
          {tx("Configure Daily, Weekly, Monthly, or Specific Days (Mon–Sun) duties by Floor attendant, Shift, or Night HK (includes Stained Linen prep, Linen Counting, and Night Shift JD).")}
        </div>

        <div className="grid-4" style={{ marginBottom: 12 }}>
          <input className="inp" placeholder={tx("Add new duty...")} value={newDutyName} onChange={(e) => setNewDutyName(e.target.value)} />
          <select className="sel" value={newDutySched} onChange={(e) => setNewDutySched(e.target.value as typeof newDutySched)}>
            <option>{tx("Daily")}</option>
            <option>{tx("Weekly")}</option>
            <option>{tx("Monthly")}</option>
            <option>{tx("Specific days")}</option>
          </select>
          <select className="sel" value={newDutyRole} onChange={(e) => setNewDutyRole(e.target.value as typeof newDutyRole)}>
            <option>{tx("Floor attendant")}</option>
            <option>{tx("Shift")}</option>
            <option>{tx("Night HK")}</option>
          </select>
          <button
            className="btn blue sm"
            onClick={ () => {
              if (!newDutyName.trim()) return;
              saveDuty(setState, {
                    id: "d-" + Date.now(),
                    name: newDutyName.trim(),
                    area: "Hotel Area",
                    assignedTo: newDutyRole === "Night HK" ? "Night HK" : (state.hkShiftInfo?.staff.filter((s) => isHkAssignableStaff(s))[0]?.name || state.hkAttendants.filter((a) => isHkAssignableStaff(a))[0]?.name || "HK Attendant"),
                    assignedBy: staff.shortLabel,
                    schedule: newDutySched,
                    roleGroup: newDutyRole,
                    steps: ["Inspect area before starting", "Complete cleaning / task", "Final quality check"],
                    afterLabel: "After photo",
                    started: false,
                    beforePhoto: false,
                    doneSteps: [],
                    afterPhoto: false,
                    ended: false,
                  }, onToast);
              setNewDutyName("");
              onToast(`Added duty to Standard Duties Matrix by ${staff.shortLabel}`);
            }}
          >
            {tx("+ Add Duty")}
          </button>
        </div>

        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>{tx("Duty")}</th>
                <th>{tx("Schedule")}</th>
                <th>{tx("Assigned Group")}</th>
                <th>{tx("Steps")}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {state.otherDuties.map((d) => (
                <tr key={d.id}>
                  <td><strong>{d.name}</strong></td>
                  <td><span className="pill p-blue">{d.schedule}{d.days ? ` (${d.days.join(",")})` : ""}</span></td>
                  <td>{d.roleGroup}</td>
                  <td>{d.steps.length} {tx("steps")}</td>
                  <td>
                    <button
                      className="btn grey sm"
                      disabled={isLiveServerMode() && DEFAULT_PUBLIC_DUTIES.some((x) => x.id === d.id)}
                      onClick={ () => {
                        removeDuty(setState, d.id, onToast);
                        onToast(`Removed ${d.name} from Standard Duties Matrix`);
                      }}
                    >
                      {tx("Remove")}
                    </button>
                  </td>
                </tr>
))}
            </tbody>
          </table>
        </div>
      </div>
      <AdminV7Panel staff={staff} sa={sa} setSa={setSa} onToast={onToast} />
    </div>
);
}


function AdminV7Panel({ staff, sa, setSa, onToast }: { staff: StaffProfile; sa?: StaffAppState; setSa?: React.Dispatch<React.SetStateAction<StaffAppState>>; onToast: (m: string) => void }) {
  const [types, setTypes] = useState([
    { name: "Standard", linen: "Bedsheet Q, Duvet Q, P.case ×2, B.towel ×2, B.mat", amenities: "Coffee ×2, Tea ×2, Sugar ×2, Creamer ×2", fixtures: "Kettle, Hair dryer, Safe", beds: "1 Queen" },
    { name: "Deluxe", linen: "Bedsheet Q, Duvet Q, P.case ×4, B.towel ×2, B.mat", amenities: "Coffee ×2, Tea ×2, Sugar ×2, Creamer ×2, Bath gel", fixtures: "Kettle, Hair dryer, Safe, Iron", beds: "1 King" },
    { name: "Family", linen: "Bedsheet Q + Bedsheet T, Duvet Q, P.case ×4", amenities: "Coffee ×4, Tea ×4, Sugar ×4, Creamer ×4", fixtures: "Kettle, Hair dryer, Safe", beds: "1 Queen + 1 Twin" },
  ]);
  const [wiz, setWiz] = useState(0);
  const [draft, setDraft] = useState({ name: "", linen: "", amenities: "", fixtures: "", beds: "" });
  const [editIdx, setEditIdx] = useState<number | null>(null);
  const [stayItems, setStayItems] = useState(["P.case", "B.towel", "B.mat", "Tissue roll", "Coffee", "Tea", "Sugar", "Creamer"]);
  const [newStay, setNewStay] = useState("");
  const [foc, setFoc] = useState([{ id: "AM-PILLOW", item: "Extra pillow", qty: 1 }, { id: "AM-COFFEE", item: "Coffee", qty: 2 }, { id: "AM-CREAMER", item: "Creamer", qty: 2 }]);
  const [reorder, setReorder] = useState([{ item: "B.towel", qty: 120 }, { item: "Bedsheet Q", qty: 80 }, { item: "P.case", qty: 150 }, { item: "Extra pillow", qty: 10 }, { item: "Coffee", qty: 200 }, { item: "Tissue roll", qty: 60 }]);
  const [langCode, setLangCode] = useState("");
  const [langName, setLangName] = useState("");
  const steps = ["Name", "Linen", "Amenities", "Fixtures", "Bed layout"];
  const keys = ["name", "linen", "amenities", "fixtures", "beds"] as const;
  const canAdmin = staff.role === "admin";
  return (
    <>
      <div className="box">
        <h3 className="h3">{tx("Room Types Setup Wizard")}</h3>
        <div className="small" style={{ marginBottom: 8 }}>{tx("Only room types defined here appear in the app. The wizard asks for linen, amenities, fixtures and bed layout.")}</div>
        {types.map((t, i) => (
          <div key={t.name} className="row" style={{ padding: "6px 0", borderTop: "1px solid #e3ebf6" }}>
            <div><b>{t.name}</b><div className="small">{t.beds} · {t.linen}</div></div>
            <button className="btn outline sm" onClick={() => { setEditIdx(i); setDraft({ ...t }); setWiz(1); }}>{tx("Edit")}</button>
          </div>
        ))}
        {wiz === 0 ? (
          <button className="btn blue sm" style={{ marginTop: 8 }} onClick={() => { setEditIdx(null); setDraft({ name: "", linen: "", amenities: "", fixtures: "", beds: "" }); setWiz(1); }}>{tx("+ Add Room Type")}</button>
        ) : (
          <div className="box soft" style={{ marginTop: 8 }}>
            <div className="row-start" style={{ flexWrap: "wrap", marginBottom: 6 }}>
              {steps.map((st, i) => <span key={st} className={"pill " + (wiz === i + 1 ? "p-blue" : "p-grey")}>{i + 1}. {st}</span>)}
            </div>
            <label className="small" style={{ fontWeight: 700 }}>{steps[wiz - 1]}</label>
            <input className="inp" value={draft[keys[wiz - 1]]} placeholder={wiz === 1 ? (isLiveServerMode() ? tx("Room type name") : tx("e.g. Suite")) : tx("List items for this room type")} onChange={(e) => setDraft({ ...draft, [keys[wiz - 1]]: e.target.value })} />
            <div className="row-start" style={{ marginTop: 8 }}>
              <button className="btn grey sm" onClick={() => setWiz(wiz - 1)}>{wiz === 1 ? tx("Cancel") : tx("Back")}</button>
              {wiz < 5 ? (
                <button className="btn blue sm" disabled={!draft[keys[wiz - 1]].trim()} onClick={() => setWiz(wiz + 1)}>{tx("Next")}</button>
              ) : (
                <button className="btn green sm" disabled={!draft.beds.trim()} onClick={() => {
                  setTypes((prev) => editIdx == null ? [...prev, { ...draft }] : prev.map((t, i) => (i === editIdx ? { ...draft } : t)));
                  onToast("Room type " + draft.name + " " + (editIdx == null ? "added" : "updated") + " by " + staff.shortLabel);
                  setWiz(0);
                }}>{tx("Save Room Type")}</button>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="box">
        <h3 className="h3">{tx("Stayover Policy & Included Items")}</h3>
        <div className="small" style={{ marginBottom: 6 }}>{tx("Default linen and amenity items included for stayover cleaning. Standard HK Practice is set above.")}</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
          {stayItems.map((it) => <button key={it} className="pill p-blue" style={{ border: 0, cursor: "pointer" }} onClick={() => setStayItems(stayItems.filter((x) => x !== it))}>{it} ×</button>)}
        </div>
        <div className="row-start" style={{ marginTop: 8 }}>
          <input className="inp" style={{ maxWidth: 200 }} placeholder={tx("Add stayover item")} value={newStay} onChange={(e) => setNewStay(e.target.value)} />
          <button className="btn blue sm" disabled={!newStay.trim()} onClick={() => { if (!stayItems.includes(newStay.trim())) setStayItems([...stayItems, newStay.trim()]); onToast("Stayover item " + newStay.trim() + " added by " + staff.shortLabel); setNewStay(""); }}>{tx("Add")}</button>
        </div>
      </div>

      <div className="grid-2">
        <div className="box">
          <h3 className="h3">{tx("FOC Guest Allowance (per stay)")}</h3>
          <div className="small" style={{ marginBottom: 6 }}>{tx("Linked to Guest Requests by item ID.")}</div>
          {foc.map((f) => (
            <div key={f.id} className="row" style={{ padding: "4px 0" }}>
              <span className="small"><b>{f.item}</b> · {f.id}</span>
              <div className="stepper">
                <button className="step-btn" onClick={() => setFoc(foc.map((x) => x.id === f.id ? { ...x, qty: Math.max(0, x.qty - 1) } : x))}>−</button>
                <span className="step-val">{f.qty}</span>
                <button className="step-btn" onClick={() => setFoc(foc.map((x) => x.id === f.id ? { ...x, qty: x.qty + 1 } : x))}>+</button>
              </div>
            </div>
          ))}
        </div>
        <div className="box">
          <h3 className="h3">{tx("Reorder Trigger Qty")}</h3>
          <div className="small" style={{ marginBottom: 6 }}>{tx("Low-stock badges appear in Full Inventory at or below this quantity.")}</div>
          {reorder.map((f) => (
            <div key={f.item} className="row" style={{ padding: "4px 0" }}>
              <span className="small"><b>{f.item}</b></span>
              <div className="stepper">
                <button className="step-btn" onClick={() => setReorder(reorder.map((x) => x.item === f.item ? { ...x, qty: Math.max(0, x.qty - 5) } : x))}>−</button>
                <span className="step-val">{f.qty}</span>
                <button className="step-btn" onClick={() => setReorder(reorder.map((x) => x.item === f.item ? { ...x, qty: x.qty + 5 } : x))}>+</button>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="box">
        <h3 className="h3">{tx("Languages")}</h3>
        <div className="small" style={{ marginBottom: 6 }}>{tx("Attendance v32 languages. Admin can add new languages.")}</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
          {(sa?.languages || []).map((l) => <span key={l.id} className="pill p-blue">{l.label} ({l.short}){l.addedBy ? " " + tx("· added by") + " " + l.addedBy : ""}</span>)}
        </div>
        {canAdmin && sa && setSa ? (
          <div className="row-start" style={{ marginTop: 8, flexWrap: "wrap" }}>
            <input className="inp" style={{ maxWidth: 90 }} placeholder={tx("Code")} value={langCode} onChange={(e) => setLangCode(e.target.value)} />
            <input className="inp" style={{ maxWidth: 200 }} placeholder={tx("Language name")} value={langName} onChange={(e) => setLangName(e.target.value)} />
            <button className="btn blue sm" disabled={!langCode.trim() || !langName.trim()} onClick={() => {
              const id = langCode.trim().toLowerCase();
              if (sa.languages.some((l) => l.id === id)) { onToast("Language " + id + " already exists"); return; }
              setSa((prev) => ({ ...prev, languages: [...prev.languages, { id, label: langName.trim(), short: id.toUpperCase(), addedBy: staff.shortLabel }] }));
              onToast("Language " + langName.trim() + " added by " + staff.shortLabel);
              setLangCode(""); setLangName("");
            }}>{tx("Add Language")}</button>
          </div>
        ) : (
          <div className="small" style={{ marginTop: 6 }}>{tx("Only Admin can add languages.")}</div>
        )}
      </div>
    </>
  );
}
