import { tx } from "../i18nV33";
import { isHkAssignableStaff } from "../allocation";
import React, { useEffect, useState } from "react";
import { AMENITY_KEYS, AppState, LINEN_KEYS } from "../data";
import { HkAttendant, StaffProfile, displayName, shownStaffName } from "../types";
import { isLiveServerMode } from "../apiClient";
import {
  approveVariance, assignEndShift, attendantFor, attendantStatus, currentRoomOf, floorRemainingRooms,
  prepareFloor, prepPlanFor, reassignEndShift, stockText, submitEndShift,
} from "../allocation";
import { runHkAction } from "../hkLive";
import {
  availableClean, CORE_ITEMS, expectedClean, hasVariance, prepServiceDate, sumStock, varianceOf,
  type FloorLinenStore, type Stock,
} from "../hkWorkflowCore";
import { fmtMyt } from "../liveAdapter";
import { klDateOffset, type StaffAppState } from "../staffData";
import { ClockInGateCard } from "./ClockInGate";
import type { ShiftPunchResult } from "./AttendanceScreens";

interface Props {
  state: AppState;
  setState: React.Dispatch<React.SetStateAction<AppState>>;
  staff: StaffProfile;
  onToast: (msg: string) => void;
}

export function when(at?: string): string {
  if (!at) return "";
  return /^\d{4}-\d{2}-\d{2}T/.test(at) ? fmtMyt(at) || at : at;
}

export function selfAttendant(state: AppState, staff: StaffProfile): HkAttendant {
  return attendantFor(state, staff) ?? { uid: staff.id || displayName(staff), name: displayName(staff), clockedIn: true, status: "Available" };
}

function storeStatus(s: FloorLinenStore): { label: string; tone: string } {
  if (s.reconciliation) {
    if (s.reconciliation.approvedBy) return { label: "Approved", tone: "p-green" };
    return hasVariance(s.reconciliation) ? { label: "Variance " + s.reconciliation.totalVariance, tone: "p-red" } : { label: "Reconciled", tone: "p-green" };
  }
  if (s.endShiftUid) return { label: "End Shift check", tone: "p-amber" };
  if (s.prepared) return { label: "Prepared", tone: "p-blue" };
  return { label: "Not prepared", tone: "p-grey" };
}

export function FloorStoreCard({ store, children }: { store: FloorLinenStore; children?: React.ReactNode }) {
  const st = storeStatus(store);
  const clean = availableClean(store);
  return (
    <div className="box" data-testid={"floor-store-" + store.floor} style={{ marginBottom: 0, minWidth: 0 }}>
      <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
        <strong>{store.name}</strong>
        <span className={"pill " + st.tone}>{st.label}</span>
      </div>
      <div className="small" style={{ marginTop: 4 }}>
        {store.prepared ? "" + tx("Prepared by") + " " + shownStaffName(store.preparedBy) + " " + tx("at") + " " + when(store.preparedAt) + " " + tx("for") + " " + store.prepRooms.length + " " + tx("checkout(s)") + "" : tx("Not prepared by Night Shift yet")}
      </div>
      <div className="small" style={{ marginTop: 4 }}>
        {tx("Clean linen")} <strong>{sumStock(clean, LINEN_KEYS)}</strong> {tx("· Amenities")} <strong>{sumStock(clean, AMENITY_KEYS)}</strong> {tx("· Dirty")} <strong>{store.reconciliation ? 0 : sumStock(store.dirty)}</strong> {tx("· Stained")} <strong>{store.reconciliation ? 0 : sumStock(store.stained)}</strong>
      </div>
      <div className="small" style={{ marginTop: 4 }}>
        {tx("Stocked")} {sumStock(store.stocked)} {tx("+ Top-ups")} {sumStock(store.toppedUp)} {tx("− Taken")} {sumStock(store.taken)} {tx("+ Returned")} {sumStock(store.returned)} = {sumStock(expectedClean(store))}
      </div>
      {store.endShiftName && <div className="small" style={{ marginTop: 4 }}>{tx("End Shift check:")} <strong>{shownStaffName(store.endShiftName, store.endShiftUid)}</strong></div>}
      {store.roomLogs.length > 0 && (
        <details style={{ marginTop: 6 }}>
          <summary className="small" style={{ fontWeight: 700 }}>{tx("Room logs (")}{store.roomLogs.length})</summary>
          {store.roomLogs.map((l) => (
            <div key={l.id} className="small" style={{ marginTop: 4, overflowWrap: "anywhere" }}>
              {tx("Rm")} {l.room} · {shownStaffName(l.by)} {tx("· taken")} {sumStock(l.taken)} {tx("· returned")} {sumStock(l.returned)} {tx("· dirty")} {sumStock(l.dirty)} {tx("· stained")} {sumStock(l.stained)}
            </div>
          ))}
        </details>
      )}
      {children}
    </div>
  );
}

export function StartShiftStatus({ state, staff, clockedIn, onClockIn, sa }: { state: AppState; staff: StaffProfile; clockedIn: boolean; onClockIn?: () => Promise<ShiftPunchResult>; sa?: StaffAppState }) {
  const me = attendantFor(state, staff);
  const status = !clockedIn ? "Not Clocked In" : me ? attendantStatus(state, { ...me, clockedIn: true }) : "Available";
  return (
    <div className="box" data-testid="start-shift-status">
      <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
        <h3 className="h3" style={{ margin: 0 }}>{tx("Start of Shift ·")} {displayName(staff)}</h3>
        <span className={"pill " + (status === "Available" ? "p-green" : status === "Busy" ? "p-blue" : "p-grey")}>{status}</span>
      </div>
      <div className="small" style={{ marginTop: 6 }}>
        {clockedIn
          ? tx("Your shift started with your Attendance clock-in. Rooms are assigned to you automatically as guests check out. Collect linen and amenities from the Linen Store on the room's floor.")
          : tx("Your shift starts when you clock in on Attendance. Once clocked in, you are Available for room assignment.")}
      </div>
      {!clockedIn && onClockIn && <ClockInGateCard compact onClockIn={onClockIn} sa={sa} staff={staff} />}
    </div>
  );
}

type Counts = { clean: Stock; dirty: Stock; stained: Stock };

export function EndShiftCheck({ state, setState, staff, onToast, onDone }: Props & { onDone?: () => void }) {
  const me = selfAttendant(state, staff);
  const isCleaner = staff.role === "attendant" || staff.role === "night_hk";
  const store = isCleaner ? state.floorStores.find((s) => s.endShiftUid === me.uid) : undefined;
  const [counts, setCounts] = useState<Counts | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [ticked, setTicked] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!isCleaner || store || me.status === "Shift Ended") return;
    void runHkAction(setState, (s) => assignEndShift(s, me), { action: "end_shift_assign" }, onToast);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me.uid]);

  if (!isCleaner) {
    return (
      <div className="box small" data-testid="end-shift-check">{tx("End-Shift floor returns are done by Housekeeping cleaning staff only.")}</div>
    );
  }

  if (!store) {
    return (
      <div className="box" data-testid="end-shift-check">
        <strong>{tx("No Floor Linen Store left to check")}</strong>
        <div className="small" style={{ marginTop: 4 }}>{tx("All 8 Floor Linen Stores are already assigned or reconciled.")}</div>
        {me.status !== "Shift Ended" && (
          <button className="btn blue sm" style={{ marginTop: 8 }} onClick={async () => {
            const empty = { clean: {}, dirty: {}, stained: {} };
            const res = await runHkAction(setState, (s) => submitEndShift(s, me, empty, ""), { action: "end_shift_submit", counted: empty }, onToast);
            if (!res) return;
            onToast("End Shift completed");
            onDone?.();
          }}>{tx("Complete End Shift")}</button>
        )}
      </div>
    );
  }

  if (store.reconciliation) {
    const rec = store.reconciliation;
    return (
      <div className="box" data-testid="end-shift-done">
        <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
          <strong>{store.name} {tx("reconciled")}</strong>
          <span className={"pill " + (hasVariance(rec) ? "p-red" : "p-green")}>{hasVariance(rec) ? "" + tx("Variance") + " " + rec.totalVariance : tx("No variance")}</span>
        </div>
        <div className="small" style={{ marginTop: 4 }}>
          {sumStock(rec.counted.clean)} {tx("clean item(s) returned to Main HK Store ·")} {sumStock(rec.counted.dirty)} {tx("dirty and")} {sumStock(rec.counted.stained)} {tx("stained sent to Soiled Holding (Laundry).")}
        </div>
      </div>
    );
  }

  const expected: Counts = { clean: expectedClean(store), dirty: store.dirty, stained: store.stained };
  const base = (s: Stock): Stock => Object.fromEntries(Object.entries(s).filter(([, v]) => v > 0));
  const counted: Counts = counts ?? { clean: base(expected.clean), dirty: base(expected.dirty), stained: base(expected.stained) };
  const variance: Counts = {
    clean: varianceOf(expected.clean, counted.clean),
    dirty: varianceOf(expected.dirty, counted.dirty, LINEN_KEYS),
    stained: varianceOf(expected.stained, counted.stained, LINEN_KEYS),
  };
  const anyVar = [variance.clean, variance.dirty, variance.stained].some((v) => Object.keys(v).length > 0);
  const setCount = (cat: keyof Counts, k: string, v: number) => setCounts({ ...counted, [cat]: { ...counted[cat], [k]: Math.max(0, Math.floor(v || 0)) } });
  const shownKeys = (cat: keyof Counts, keys: readonly string[]) => keys.filter((k) => expected[cat][k] || counted[cat][k] || (cat === "clean" && (store.stocked[k] || store.toppedUp[k] || store.taken[k])));
  const tickKey = (cat: keyof Counts, k: string) => cat + ":" + k;
  const visibleItems = [
    ...shownKeys("clean", CORE_ITEMS).map((k) => ({ cat: "clean" as const, k })),
    ...shownKeys("dirty", LINEN_KEYS).map((k) => ({ cat: "dirty" as const, k })),
    ...shownKeys("stained", LINEN_KEYS).map((k) => ({ cat: "stained" as const, k })),
  ];
  const checkedCount = visibleItems.filter((it) => ticked[tickKey(it.cat, it.k)]).length;
  const allTicked = checkedCount === visibleItems.length;

  const section = (cat: keyof Counts, title: string, keys: readonly string[]) => {
    const shown = shownKeys(cat, keys);
    return (
      <div style={{ marginTop: 10 }} data-testid={"end-shift-" + cat}>
        <div className="row"><strong>{title}</strong><span className="small">{tx("Expected")} {sumStock(expected[cat], keys)} {tx("· Counted")} {sumStock(counted[cat], keys)}</span></div>
        {shown.length === 0 && <div className="small">{tx("Nothing expected.")}</div>}
        {shown.map((k) => {
          const v = variance[cat][k] || 0;
          const qty = counted[cat][k] || 0;
          const key = tickKey(cat, k);
          return (
            <div key={k} className="row" data-testid={"end-shift-row-" + cat + "-" + k} style={{ gap: 6, padding: "4px 0", borderBottom: "1px solid #edf3fb", flexWrap: "wrap" }}>
              <div style={{ minWidth: 0, flex: "1 1 120px" }}>
                <div className="small" style={{ fontWeight: 700 }}>{k}</div>
                <div className="small">
                  {cat === "clean" ? (store.stocked[k] || 0) + " + " + (store.toppedUp[k] || 0) + " − " + (store.taken[k] || 0) + " + " + (store.returned[k] || 0) + " = " : "" + tx("Expected") + " "}
                  <strong>{expected[cat][k] || 0}</strong>
                </div>
              </div>
              <div className="row-start" style={{ gap: 6, flexWrap: "nowrap", marginLeft: "auto" }}>
                <div className="stepper">
                  <button type="button" className="step-btn" data-testid={"end-shift-dec-" + cat + "-" + k} aria-label={tx("Decrease counted") + " " + cat + " " + k} onClick={() => setCount(cat, k, qty - 1)}>−</button>
                  <input className="inp" type="number" min={0} inputMode="numeric" data-testid={"end-shift-qty-" + cat + "-" + k} style={{ width: 56, padding: "4px 6px", textAlign: "center" }} aria-label={"" + tx("Counted") + " " + cat + " " + k}
                    value={qty} onChange={(e) => setCount(cat, k, Number(e.target.value))} />
                  <button type="button" className="step-btn" data-testid={"end-shift-inc-" + cat + "-" + k} aria-label={tx("Increase counted") + " " + cat + " " + k} onClick={() => setCount(cat, k, qty + 1)}>+</button>
                </div>
                <span className={"pill " + (v ? "p-red" : "p-green")} data-testid={"end-shift-var-" + cat + "-" + k} style={{ minWidth: 40, textAlign: "center" }}>{v > 0 ? "+" + v : v}</span>
                <label className="row-start" style={{ minWidth: 44, minHeight: 44, justifyContent: "center", margin: 0 }}>
                  <input type="checkbox" data-testid={"end-shift-tick-" + cat + "-" + k} aria-label={tx("Checked") + " " + cat + " " + k} checked={!!ticked[key]} onChange={(e) => setTicked({ ...ticked, [key]: e.target.checked })} />
                </label>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const submit = async () => {
    setBusy(true);
    await runHkAction(setState, (s) => submitEndShift(s, me, counted, note.trim()), { action: "end_shift_submit", counted, note: note.trim() }, onToast);
    setBusy(false);
    onToast(store.name + " reconciled and returned to Main HK Store");
    onDone?.();
  };

  return (
    <div className="box" data-testid="end-shift-check">
      <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
        <h3 className="h3" style={{ margin: 0 }}>{tx("Floor Linen Store Inventory Check")}</h3>
        <span className="pill p-blue" data-testid="end-shift-floor">{store.name}</span>
      </div>
      <div className="small" style={{ marginTop: 6 }}>
        {tx("Go to")} {store.name} {tx("and count what is there. Expected clean stock = Night Shift stocked + Top-ups − Taken for rooms + Unused returned.")}
      </div>
      <div className="small" style={{ marginTop: 4 }}>{store.roomLogs.length} {tx("room(s) logged on Floor")} {store.floor}{store.roomLogs.length ? ": " + store.roomLogs.map((l) => l.room).join(", ") : ""}</div>
      {section("clean", tx("Clean linen & amenities"), CORE_ITEMS)}
      {section("dirty", tx("Dirty linen"), LINEN_KEYS)}
      {section("stained", tx("Stained linen"), LINEN_KEYS)}
      <div className={"box " + (anyVar ? "red" : "soft")} style={{ marginTop: 10 }} data-testid="end-shift-variance">
        <strong>{anyVar ? tx("Variance found") : tx("No variance")}</strong>
        {anyVar && <div className="small" style={{ overflowWrap: "anywhere" }}>{[stockText(variance.clean), stockText(variance.dirty), stockText(variance.stained)].filter(Boolean).join(" · ")}</div>}
      </div>
      <textarea className="txt" style={{ marginTop: 8 }} placeholder={anyVar ? tx("Reason for variance (required)") : tx("Comment (optional)")} value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="row" style={{ marginTop: 10 }} data-testid="end-shift-progress">
        <span className={"pill " + (allTicked ? "p-green" : "p-amber")}>{checkedCount} / {visibleItems.length} {tx("checked")}</span>
        {!allTicked && <span className="small">{tx("Tick all items to submit")}</span>}
      </div>
      <div className="small" style={{ marginTop: 6 }}>{tx("On submit, bring the extra clean linen and amenities back to Main HK Store and the dirty and stained linen to Soiled Holding (Laundry).")}</div>
      <button className="btn green full" style={{ marginTop: 8 }} data-testid="end-shift-submit" disabled={busy || (anyVar && !note.trim()) || !allTicked} onClick={() => void submit()}>
        {tx("Submit End Shift & Return to Main HK Store")}
      </button>
    </div>
  );
}

export function AttendantFloorStores(props: Props) {
  const { state, staff } = props;
  const me = selfAttendant(state, staff);
  const room = currentRoomOf(state, me);
  const [floor, setFloor] = useState<number>(room?.floor ?? me.currentFloor ?? 1);
  const store = state.floorStores.find((s) => s.floor === floor) ?? state.floorStores[0];
  const clean = availableClean(store);
  return (
    <div>
      <div className="box soft">
        <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
          <strong>{tx("Floor Linen Stores ·")} {displayName(staff)}</strong>
          <select className="sel" style={{ maxWidth: 200 }} aria-label={tx("Floor Linen Store")} value={floor} onChange={(e) => setFloor(Number(e.target.value))}>
            {state.floorStores.map((s) => <option key={s.floor} value={s.floor}>{s.name}</option>)}
          </select>
        </div>
        <div className="small" style={{ marginTop: 4 }}>{floorRemainingRooms(state, floor).length} {tx("room(s) still to clean on Floor")} {floor}.</div>
      </div>
      <FloorStoreCard store={store}>
        <div className="small" style={{ marginTop: 6, overflowWrap: "anywhere" }}>{stockText(clean) || tx("No clean stock in this store.")}</div>
      </FloorStoreCard>
    </div>
  );
}

export function ManagerFloorStores(props: Props) {
  const { state, setState, staff, onToast } = props;
  const [notes, setNotes] = useState<Record<number, string>>({});
  const pending = state.floorStores.filter((s) => s.reconciliation && !s.reconciliation.approvedBy);
  const zero = pending.filter((s) => !hasVariance(s.reconciliation!));
  const approve = (floor: number, note: string) => runHkAction(setState, (s) => approveVariance(s, floor, displayName(staff), note), { action: "approve_variance", floor, note }, onToast);
  return (
    <div data-testid="manager-floor-stores">
      <div className="box soft">
        <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
          <div>
            <strong>{tx("Floor 1–8 Linen Stores")}</strong>
            <div className="small">{state.floorStores.filter((s) => s.prepared).length}{tx("/8 prepared ·")} {state.floorStores.filter((s) => s.reconciliation).length}{tx("/8 reconciled ·")} {pending.length - zero.length} {tx("variance(s) to review")}</div>
          </div>
          <button className="btn green sm" disabled={!zero.length} onClick={async () => {
            for (const s of zero) await approve(s.floor, "");
            onToast("Approved all zero-variance Floor Linen Store checks");
          }}>{tx("Approve All Zero-Variance (")}{zero.length})</button>
        </div>
      </div>
      <div className="grid-2">
        {state.floorStores.map((s) => (
          <FloorStoreCard key={s.floor} store={s}>
            {s.reconciliation && hasVariance(s.reconciliation) && !s.reconciliation.approvedBy && (
              <div style={{ marginTop: 8 }}>
                <div className="small"><strong>{tx("Comment:")}</strong> {s.reconciliation.note}</div>
                <input className="inp" style={{ marginTop: 4 }} placeholder={tx("Supervisor approval note (required)")} value={notes[s.floor] || ""} onChange={(e) => setNotes({ ...notes, [s.floor]: e.target.value })} />
                <button className="btn blue sm" style={{ marginTop: 4 }} disabled={!(notes[s.floor] || "").trim()} onClick={() => void approve(s.floor, notes[s.floor].trim())}>{tx("Approve with Note")}</button>
              </div>
            )}
            {s.reconciliation?.approvedBy && <div className="small" style={{ color: "#15803d", marginTop: 4 }}>{tx("Approved by")} {shownStaffName(s.reconciliation.approvedBy)}{s.reconciliation.approvalNote ? " · " + s.reconciliation.approvalNote : ""}</div>}
            {!s.reconciliation && state.hkAttendants.length > 0 && (
              <select className="sel" style={{ marginTop: 8 }} aria-label={"" + tx("Assign End Shift check for") + " " + s.name} value={s.endShiftUid || ""} onChange={(e) => {
                const a = state.hkAttendants.find((x) => x.uid === e.target.value);
                if (!a) return;
                void runHkAction(setState, (st) => reassignEndShift(st, s.floor, a), { action: "end_shift_reassign", floor: s.floor, uid: a.uid }, onToast);
                onToast(s.name + " End Shift check assigned to " + shownStaffName(a.name, a.uid));
              }}>
                <option value="">{tx("Assign End Shift check…")}</option>
                {state.hkAttendants.filter((a) => isHkAssignableStaff(a)).map((a) => <option key={a.uid} value={a.uid}>{shownStaffName(a.name, a.uid)}</option>)}
              </select>
            )}
          </FloorStoreCard>
        ))}
      </div>
    </div>
  );
}

export function NightFloorPrep({ state, setState, staff, onToast }: Props) {
  const live = isLiveServerMode();
  const klHour = Number(new Date().toLocaleString("en-GB", { timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", hour12: false })) % 24;
  const defaultDate = live ? state.hkWorkflowLive?.serviceDate || prepServiceDate(klDateOffset(0), klHour) : "2026-12-21";
  const [serviceDate, setServiceDate] = useState(defaultDate);
  const plans = prepPlanFor(state, serviceDate, live);
  const total = plans.reduce((t, p) => t + p.rooms.length, 0);
  const dateOptions = live ? [klDateOffset(0), klDateOffset(1)] : [defaultDate];
  return (
    <div data-testid="night-floor-prep">
      <div className="box soft">
        <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
          <div>
            <h3 className="h3" style={{ margin: 0 }}>{tx("Floor Linen Store Preparation")}</h3>
            <div className="small">{tx("Prepare the exact linen and amenities for each floor's scheduled PMS checkouts and stock Floor 1–8 Linen Stores from Main HK Store.")}</div>
          </div>
          <span className="pill p-blue">{total} {tx("scheduled checkout")}{total === 1 ? "" : "s"}</span>
        </div>
        <div className="row-start" style={{ marginTop: 8, gap: 6, flexWrap: "wrap" }}>
          <span className="small">{tx("Checkouts on")}</span>
          {dateOptions.map((d) => (
            <button key={d} className={"btn sm " + (d === serviceDate ? "blue" : "outline")} onClick={() => setServiceDate(d)}>{d}</button>
          ))}
        </div>
        {live && total === 0 && <div className="small" style={{ marginTop: 6 }}>{tx("No scheduled checkouts from PMS for")} {serviceDate} {tx("yet.")}</div>}
      </div>
      <div className="grid-2">
        {plans.map((p) => {
          const store = state.floorStores.find((s) => s.floor === p.floor)!;
          const done = store.prepared && !store.reconciliation && store.serviceDate === serviceDate;
          const beds = p.rooms.filter((n) => state.rooms.find((r) => r.number === n)?.extraBed).length;
          return (
            <div key={p.floor} className="box" data-testid={"night-prep-floor-" + p.floor} style={{ marginBottom: 0, minWidth: 0 }}>
              <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
                <strong>{store.name}</strong>
                <span className={"pill " + (done ? "p-green" : "p-amber")}>{done ? tx("Prepared") : p.rooms.length + " " + tx("checkout") + "" + (p.rooms.length === 1 ? "" : "s")}</span>
              </div>
              <div className="small" style={{ marginTop: 4, overflowWrap: "anywhere" }}>{p.rooms.length ? "" + tx("Rooms") + " " + p.rooms.join(", ") : tx("No scheduled checkouts")}{beds ? " " + tx("· includes") + " " + beds + " " + tx("extra bed") + "" : ""}</div>
              <div className="small" style={{ marginTop: 4, overflowWrap: "anywhere" }}><strong>{tx("Linen (")}{sumStock(p.need, LINEN_KEYS)}):</strong> {stockText(p.need, LINEN_KEYS) || "none"}</div>
              <div className="small" style={{ marginTop: 2, overflowWrap: "anywhere" }}><strong>{tx("Amenities (")}{sumStock(p.need, AMENITY_KEYS)}):</strong> {stockText(p.need, AMENITY_KEYS) || "none"}</div>
              {done ? (
                <div className="small" style={{ color: "#15803d", marginTop: 6 }}>{tx("Prepared by")} {shownStaffName(store.preparedBy)} {tx("at")} {when(store.preparedAt)}</div>
              ) : (
                <button className="btn green sm" style={{ marginTop: 8, whiteSpace: "normal" }} data-testid={"prepare-floor-" + p.floor} onClick={async () => {
                  const res = await runHkAction(setState, (s) => prepareFloor(s, p, displayName(staff), serviceDate), { action: "prepare_floor", floor: p.floor, serviceDate, need: p.need }, onToast);
                  const unfilled = sumStock((res?.unfilled as Stock) || {});
                  onToast(store.name + " stocked from Main HK Store" + (unfilled ? " · Main HK Store was short by " + unfilled + " item(s)" : ""));
                }}>{tx("Stock & Mark Prepared")}</button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
