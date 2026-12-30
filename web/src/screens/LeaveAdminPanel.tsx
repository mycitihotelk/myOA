import { tr, tx } from "../i18nV33";
import React, { useEffect, useState } from "react";
import {
  apiConfirmCarryForward, apiDecideLeaveAdmin, apiGetLeaveAdmin, apiGetLeaveBalances, apiListLeave, apiRequestCarryForward, apiRequestLeaveDeletion,
  apiSettleNegativeLeave, isLiveServerMode, leaveTypeToServer, SERVER_LEAVE_TYPES,
} from "../apiClient";
import {
  isPastApprovedLeave, leaveAdminAccess, leaveYear, SETTLEMENT_LABELS, splitFromBalances,
  type CarryForwardRequest, type DeletionRequest, type DemoLeaveAdmin, type LeaveAdminOverview, type SettlementOption,
} from "../leaveAdmin";
import { isNonStaffRole, leaveTypeLabel, nowShortTime, type LeaveReq, type LeaveType, type StaffAppState } from "../staffData";
import { DEFAULT_SALARY_CUTOFF, isPayrollTaggedLeaveType, payrollMonthForLeave } from "../payrollCutoff";
import { displayName, shownStaffName, type StaffProfile } from "../types";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LOG_TYPES: [LeaveType, string][] = [
  ["Annual", "AL"], ["Emergency (EL)", "EL"], ["Medical (MC)", "MC"], ["Unpaid", "UL"],
  ["Hospitalization", "Hospitalisation"], ["Maternity", "Maternity"], ["Paternity", "Paternity"],
  ["Compassionate", "Compassionate"], ["Marriage", "MRL"], ["Replacement", "Replacement"],
];
const EMPTY_DEMO: DemoLeaveAdmin = { carryForward: [], deletions: [], settlements: {} };

interface Props {
  sa: StaffAppState;
  setSa: React.Dispatch<React.SetStateAction<StaffAppState>>;
  staff: StaffProfile;
  meId: string;
  scope: LeaveReq[];
  onToast: (m: string) => void;
  onVoided: (req: LeaveReq) => void;
}

type LogRow = Pick<LeaveReq, "id" | "staffId" | "name" | "dept" | "type" | "from" | "to" | "days" | "reason" | "status" | "halfDay" | "isBackdated">;

export function LeaveAdminPanel({ sa, setSa, staff, meId, scope, onToast, onVoided }: Props) {
  const year = leaveYear();
  const access = leaveAdminAccess(staff.role, sa);
  const isAdminView = access.canRequest || access.canApprove;
  const [month, setMonth] = useState("");
  const [who, setWho] = useState("");
  const [type, setType] = useState<LeaveType | "">("");
  const [liveRows, setLiveRows] = useState<LogRow[] | null>(null);
  const [liveAdmin, setLiveAdmin] = useState<LeaveAdminOverview | null>(null);
  const [closingYear, setClosingYear] = useState(year);
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [cfUid, setCfUid] = useState("");
  const [cfDays, setCfDays] = useState("");
  const [cfNote, setCfNote] = useState("");
  const [delOpen, setDelOpen] = useState<string | null>(null);
  const [delReason, setDelReason] = useState("");
  const [settleOpt, setSettleOpt] = useState<Record<string, SettlementOption | "">>({});
  const [settleNote, setSettleNote] = useState<Record<string, string>>({});

  const nameOf = (uid: string, fallback = "") => {
    const p = sa.people.find((x) => x.id === uid);
    return p ? displayName(p) : shownStaffName(fallback, uid);
  };

  useEffect(() => {
    if (!isLiveServerMode()) return;
    let alive = true;
    apiListLeave(false, { month, uid: who, leaveType: type ? leaveTypeToServer(type) : "", limit: 2000 })
      .then((res) => {
        if (!alive || !Array.isArray(res.leaves)) return;
        setLiveRows(res.leaves.map((l) => {
          const uid = String(l.uid);
          const person = sa.people.find((p) => p.id === uid);
          const status = String(l.status);
          return {
            id: String(l.id), staffId: uid, name: person ? displayName(person) : uid,
            dept: person?.dept ?? staff.dept,
            type: SERVER_LEAVE_TYPES[String(l.leave_type)] ?? "Annual",
            from: String(l.start_date), to: String(l.end_date),
            halfDay: l.half_day === "AM" ? "AM Half-Day" : l.half_day === "PM" ? "PM Half-Day" : "Full Day",
            days: Number(l.days), reason: String(l.reason ?? ""),
            status: status === "approved" ? "Approved" : status === "rejected" ? "Rejected" : status === "cancelled" ? "Cancelled" : status === "pending_hod" ? "Pending HOD" : "Pending HM",
            isBackdated: Number(l.is_backdated || 0) === 1,
          };
        }));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [month, who, type, tick]);

  useEffect(() => {
    if (!isLiveServerMode() || !isAdminView) return;
    let alive = true;
    apiGetLeaveAdmin(closingYear).then((o) => { if (alive && Array.isArray(o.staff)) setLiveAdmin(o); }).catch(() => {});
    return () => { alive = false; };
  }, [closingYear, tick, isAdminView]);

  const demo = sa.leaveAdminDemo ?? EMPTY_DEMO;
  const staffPeople = sa.people.filter((p) => p.active && (p.role === "other" || !isNonStaffRole(p.role)));
  const admin: LeaveAdminOverview | null = isLiveServerMode() ? liveAdmin : isAdminView ? (() => {
    const ents = staffPeople.flatMap((p) => {
      const e = sa.entitlements.find((x) => x.staffId === p.id);
      return e ? [{ p, e }] : [];
    });
    return {
      year, closingYear, ...access,
      staff: ents.map(({ p, e }) => ({ uid: p.id, name: displayName(p), department: p.dept, alEntitlement: e.annualTotal - (e.annualCarryForward ?? 0), carryForward: e.annualCarryForward ?? 0 })),
      carryForward: demo.carryForward,
      deletions: demo.deletions,
      rollover: ents.filter(({ e }) => e.annualTotal - e.annualUsed < 0).map(({ p, e }) => ({
        uid: p.id, staff_name: displayName(p), balance: e.annualTotal - e.annualUsed, settlement: demo.settlements[closingYear + ":" + p.id] ?? null,
      })),
    };
  })() : null;

  const scopedIds = new Set(scope.map((l) => l.id));
  const allScope = isAdminView;
  const base: LogRow[] = liveRows ? liveRows.filter((l) => allScope || scopedIds.has(l.id) || l.dept === staff.dept) : scope;
  const rows = base
    .filter((l) => (!month || (l.from <= month + "-31" && l.to >= month + "-01")) && (!who || l.staffId === who) && (!type || l.type === type))
    .sort((a, b) => b.from.localeCompare(a.from));
  const months = Array.from(new Set([
    ...MONTHS.map((_, i) => year + "-" + String(i + 1).padStart(2, "0")),
    ...scope.map((l) => l.from.slice(0, 7)),
  ])).sort();
  const filterPeople = staffPeople.filter((p) => allScope || p.dept === staff.dept || p.id === meId);

  const refresh = () => setTick((t) => t + 1);
  const runLive = async (fn: () => Promise<unknown>, ok: string) => {
    if (busy) return false;
    setBusy(true);
    try {
      await fn();
      refresh();
      onToast(ok);
      return true;
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Request failed.");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const runDemo = (update: (d: DemoLeaveAdmin, prev: StaffAppState) => { next: Partial<DemoLeaveAdmin>; entitlements?: StaffAppState["entitlements"] }, action: string, detail: string) => {
    setSa((prev) => {
      const d = prev.leaveAdminDemo ?? EMPTY_DEMO;
      const res = update(d, prev);
      return {
        ...prev,
        entitlements: res.entitlements ?? prev.entitlements,
        leaveAdminDemo: { ...d, ...res.next },
        auditLogs: [{ id: "au-la-" + Date.now(), module: "Leave", action, detail, by: displayName(staff), dept: staff.dept, at: nowShortTime() }, ...prev.auditLogs],
      };
    });
    onToast(action);
  };

  const submitCarryForward = async () => {
    const days = Number(cfDays);
    if (!cfUid || !cfDays.trim() || !Number.isFinite(days) || days === 0) return;
    if (isLiveServerMode()) {
      if (!(await runLive(() => apiRequestCarryForward({ uid: cfUid, days, reason: cfNote.trim() }), "Carry-forward sent to the Hotel Manager"))) return;
    } else {
      const req: CarryForwardRequest = { id: "cf-" + Date.now(), uid: cfUid, staff_name: nameOf(cfUid), from_year: year - 1, to_year: year, requested_days: days, reason: cfNote.trim(), status: "pending_hm", requested_by_name: displayName(staff) };
      runDemo((d) => ({ next: { carryForward: [req, ...d.carryForward] } }), "Carry-forward requested", nameOf(cfUid) + " · " + days + "d");
    }
    setCfDays(""); setCfNote("");
  };

  const confirmCarryForward = async () => {
    const days = Number(cfDays);
    if (!cfUid || cfDays.trim() === "" || !Number.isFinite(days)) return;
    if (isLiveServerMode()) {
      if (!(await runLive(async () => {
        await apiConfirmCarryForward({ uid: cfUid, days, reason: cfNote.trim() });
        setSa((p) => ({ ...p, people: p.people.map((x) => (x.id === cfUid ? { ...x, alCarryForward: days, alCarryForwardConfirmed: true } : x)) }));
        if (cfUid === meId) {
          const split = splitFromBalances(meId, await apiGetLeaveBalances());
          setSa((p) => ({ ...p, myLeaveSplit: split }));
        }
      }, "Carry-forward confirmed"))) return;
    } else {
      runDemo((d, prev) => ({
        next: d,
        entitlements: prev.entitlements.map((e) => (e.staffId === cfUid ? { ...e, annualTotal: e.annualTotal - (e.annualCarryForward ?? 0) + days, annualCarryForward: days } : e)),
      }), "Carry-forward confirmed", nameOf(cfUid) + " · " + days + "d");
      setSa((p) => ({ ...p, people: p.people.map((x) => (x.id === cfUid ? { ...x, alCarryForward: days, alCarryForwardConfirmed: true } : x)) }));
    }
    setCfDays(""); setCfNote("");
  };

  const submitDeletion = async (l: LogRow) => {
    const reason = delReason.trim();
    if (!reason) return;
    if (isLiveServerMode()) {
      if (!(await runLive(() => apiRequestLeaveDeletion(l.id, reason), "Deletion request sent to the Hotel Manager"))) return;
    } else {
      const req: DeletionRequest = { id: "del-" + Date.now(), leave_id: l.id, uid: l.staffId, staff_name: nameOf(l.staffId, l.name), reason, status: "pending_hm", requested_by_name: displayName(staff), leave: { leave_type: leaveTypeToServer(l.type), start_date: l.from, end_date: l.to, days: l.days } };
      runDemo((d) => ({ next: { deletions: [req, ...d.deletions] } }), "Leave deletion requested", nameOf(l.staffId, l.name) + " · " + l.from + " · " + reason);
    }
    setDelOpen(null); setDelReason("");
  };

  const decide = async (kind: "carry-forward" | "deletions", req: CarryForwardRequest | DeletionRequest, decision: "approve" | "reject") => {
    const label = (kind === "carry-forward" ? "Carry-forward " : "Leave deletion ") + (decision === "approve" ? "approved" : "rejected");
    const deletion = kind === "deletions" ? (req as DeletionRequest) : null;
    if (isLiveServerMode()) {
      const ok = await runLive(async () => {
        await apiDecideLeaveAdmin(kind, req.id, decision);
        if (kind === "carry-forward" && decision === "approve") {
          const days = (req as CarryForwardRequest).requested_days;
          setSa((p) => ({ ...p, people: p.people.map((x) => (x.id === req.uid ? { ...x, alCarryForward: days } : x)) }));
        }
        if (decision === "approve" && req.uid === meId) {
          const split = splitFromBalances(meId, await apiGetLeaveBalances());
          setSa((p) => ({ ...p, myLeaveSplit: split }));
        }
      }, label);
      if (!ok) return;
    } else {
      const status = decision === "approve" ? "approved" as const : "rejected" as const;
      runDemo((d, prev) => {
        if (kind === "deletions") return { next: { deletions: d.deletions.map((x) => (x.id === req.id ? { ...x, status } : x)) } };
        const days = (req as CarryForwardRequest).requested_days;
        return {
          next: { carryForward: d.carryForward.map((x) => (x.id === req.id ? { ...x, status } : x)) },
          entitlements: decision === "approve"
            ? prev.entitlements.map((e) => (e.staffId === req.uid ? { ...e, annualTotal: e.annualTotal - (e.annualCarryForward ?? 0) + days, annualCarryForward: days } : e))
            : undefined,
        };
      }, label, nameOf(req.uid, req.staff_name));
    }
    if (deletion && decision === "approve") {
      const original = sa.leaves.find((x) => x.id === deletion.leave_id) ?? rows.find((x) => x.id === deletion.leave_id);
      if (original) onVoided(original);
    }
  };

  const settle = async (uid: string, balance: number) => {
    const option = settleOpt[uid];
    if (!option) return;
    const note = (settleNote[uid] ?? "").trim();
    if (isLiveServerMode()) {
      await runLive(() => apiSettleNegativeLeave({ uid, closingYear, option, note }), "Year-end settlement saved");
      return;
    }
    runDemo((d) => ({ next: { settlements: { ...d.settlements, [closingYear + ":" + uid]: { option, days_settled: -balance, note, settled_by_name: displayName(staff) } } } }),
      "Year-end settlement saved", nameOf(uid) + " · " + -balance + "d · " + SETTLEMENT_LABELS[option]);
  };

  const reviewButtons = (kind: "carry-forward" | "deletions", req: CarryForwardRequest | DeletionRequest) => (
    admin?.canApprove && req.uid !== meId ? (
      <div className="row-start" style={{ gap: 6, marginTop: 6, flexWrap: "wrap" }}>
        <button className="btn green sm" disabled={busy} onClick={() => void decide(kind, req, "approve")}>{tx("Approve")}</button>
        <button className="btn red sm" disabled={busy} onClick={() => void decide(kind, req, "reject")}>{tx("Reject")}</button>
      </div>
    ) : <div className="small" style={{ color: "#92400e", marginTop: 4 }}>{tx("Waiting on Hotel Manager")}</div>
  );
  const pendingCf = admin?.carryForward.filter((r) => r.status === "pending_hm") ?? [];
  const pendingDel = admin?.deletions.filter((r) => r.status === "pending_hm") ?? [];

  return (
    <div>
      {admin && pendingDel.length > 0 && (
        <div className="box" data-testid="leave-deletion-requests">
          <h3 className="h3">{tx("Past Leave Deletion Requests (")}{pendingDel.length})</h3>
          {pendingDel.map((r) => (
            <div key={r.id} className="box soft" data-testid={"deletion-request-" + r.leave_id} style={{ marginBottom: 8 }}>
              <strong>{nameOf(r.uid, r.staff_name)}</strong>
              {r.leave && <div className="small">{leaveTypeLabel(SERVER_LEAVE_TYPES[r.leave.leave_type] ?? "Annual")} · {r.leave.start_date}{r.leave.end_date !== r.leave.start_date ? " → " + r.leave.end_date : ""} ({r.leave.days}d)</div>}
              <div className="small" style={{ overflowWrap: "anywhere" }}>{tx("Reason:")} {r.reason}{r.requested_by_name ? " " + tx("· requested by") + " " + r.requested_by_name : ""}</div>
              {reviewButtons("deletions", r)}
            </div>
          ))}
        </div>
      )}

      <div className="box" data-testid="leave-log">
        <h3 className="h3">{tx("Leave Log (")}{rows.length})</h3>
        <div className="grid-3" style={{ gap: 8, marginBottom: 8 }}>
          <div>
            <label className="small" htmlFor="log-month" style={{ fontWeight: 700 }}>{tx("Month")}</label>
            <select id="log-month" className="sel" data-testid="log-month" value={month} onChange={(e) => setMonth(e.target.value)}>
              <option value="">{tx("All")}</option>
              {months.map((m) => <option key={m} value={m}>{MONTHS[Number(m.slice(5, 7)) - 1] + " " + m.slice(0, 4)}</option>)}
            </select>
          </div>
          <div>
            <label className="small" htmlFor="log-staff" style={{ fontWeight: 700 }}>{tx("Staff")}</label>
            <select id="log-staff" className="sel" data-testid="log-staff" value={who} onChange={(e) => setWho(e.target.value)}>
              <option value="">{tx("All")}</option>
              {filterPeople.map((p) => <option key={p.id} value={p.id}>{displayName(p)}</option>)}
            </select>
          </div>
          <div>
            <label className="small" htmlFor="log-type" style={{ fontWeight: 700 }}>{tx("Leave Type")}</label>
            <select id="log-type" className="sel" data-testid="log-type" value={type} onChange={(e) => setType(e.target.value as LeaveType | "")}>
              <option value="">{tx("All")}</option>
              {LOG_TYPES.map(([t, label]) => <option key={t} value={t}>{label}</option>)}
            </select>
          </div>
        </div>
        {rows.length === 0 && <div className="small">{tx("No leave matches these filters.")}</div>}
        {(showAll ? rows : rows.slice(0, 15)).map((l) => {
          const pending = pendingDel.some((d) => d.leave_id === l.id);
          return (
            <div key={l.id} data-testid="leave-log-row" style={{ padding: "8px 0", borderTop: "1px solid #e3ebf6" }}>
              <div className="row" style={{ alignItems: "flex-start", gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <strong>{nameOf(l.staffId, l.name)}</strong> <span className="pill p-blue">{leaveTypeLabel(l.type)}</span>
                  {l.isBackdated ? <span className="pill p-amber" data-testid="backdated-badge" style={{ marginLeft: 4 }}>{tx("Backdated")}</span> : null}
                  {(() => {
                    if (!isPayrollTaggedLeaveType(l.type)) return null;
                    const tag = payrollMonthForLeave(l.from, l.to, sa.salaryCutoff || DEFAULT_SALARY_CUTOFF);
                    if (!tag.showTag) return null;
                    return <span className="pill p-amber" data-testid="leave-payroll-month" style={{ marginLeft: 4 }}>{tag.split ? tr(sa.lang, "Split payroll") : tr(sa.lang, "Next payroll")}: {tag.months.map((m) => m.label).join(" · ")} ({tr(sa.lang, "after cut-off")} {tag.endDay})</span>;
                  })()}
                  <div className="small">{l.from}{l.to !== l.from ? " → " + l.to : ""} ({l.days}d · {tx(l.halfDay)})</div>
                  <div className="small" data-testid="leave-remarks" style={{ overflowWrap: "anywhere" }}>{tx("Remarks:")} {l.reason.trim() || tx("No remarks")}</div>
                </div>
                <span className={"pill " + (l.status === "Approved" ? "p-green" : l.status === "Rejected" || l.status === "Cancelled" ? "p-grey" : "p-amber")}>{tx(l.status)}</span>
              </div>
              {admin?.canRequest && isPastApprovedLeave(l) && (
                pending ? <div className="small" style={{ color: "#92400e", marginTop: 4 }}>{tx("Deletion requested · waiting on Hotel Manager")}</div> : (
                  <div style={{ marginTop: 6 }}>
                    <button className="btn grey sm" data-testid={"request-delete-" + l.id} onClick={() => { setDelOpen(delOpen === l.id ? null : l.id); setDelReason(""); }}>{tx("Request Delete / Refund")}</button>
                    {delOpen === l.id && (
                      <div style={{ marginTop: 6 }}>
                        <input className="inp" placeholder={tx("Required reason for deletion...")} data-testid="delete-reason" value={delReason} onChange={(e) => setDelReason(e.target.value)} />
                        <button className="btn red sm" style={{ marginTop: 6 }} data-testid="delete-submit" disabled={busy || !delReason.trim()} onClick={() => void submitDeletion(l)}>{tx("Send to Hotel Manager")}</button>
                      </div>
                    )}
                  </div>
                )
              )}
            </div>
          );
        })}
        {!showAll && rows.length > 15 && <button className="btn grey sm full" onClick={() => setShowAll(true)}>{tx("Show all")} {rows.length}</button>}
      </div>
      {admin && (
        <div className="box" data-testid="carry-forward-panel">
          <h3 className="h3">{tx("Carried Forward Leave (")}{year - 1} → {year})</h3>
          {admin.canRequest && (
            <div style={{ marginBottom: 10 }}>
              <div className="grid-2" style={{ gap: 8 }}>
                <div>
                  <label className="small" htmlFor="cf-staff" style={{ fontWeight: 700 }}>{tx("Staff")}</label>
                  <select id="cf-staff" className="sel" data-testid="cf-staff" value={cfUid} onChange={(e) => setCfUid(e.target.value)}>
                    <option value="">{tx("Select staff")}</option>
                    {admin.staff.map((s) => <option key={s.uid} value={s.uid}>{nameOf(s.uid, s.name)} (B/F {s.carryForward}d)</option>)}
                  </select>
                </div>
                <div>
                  <label className="small" htmlFor="cf-days" style={{ fontWeight: 700 }}>{tx("Carried Forward days")}</label>
                  <input id="cf-days" className="inp" type="number" step={0.5} data-testid="cf-days" value={cfDays} onChange={(e) => setCfDays(e.target.value)} />
                </div>
              </div>
              <input className="inp" style={{ marginTop: 8 }} placeholder={tx("Note for the Hotel Manager")} data-testid="cf-note" value={cfNote} onChange={(e) => setCfNote(e.target.value)} />
              <button className="btn blue sm" style={{ marginTop: 8 }} data-testid="cf-submit" disabled={busy || !cfUid || !Number(cfDays)} onClick={() => void submitCarryForward()}>{tx("Request Carry Forward")}</button>
              <button className="btn green sm" style={{ marginTop: 8, marginLeft: 8 }} data-testid="cf-confirm" disabled={busy || !cfUid || cfDays.trim() === "" || !Number.isFinite(Number(cfDays))} onClick={() => void confirmCarryForward()}>{tx("Confirm Carry Forward")}</button>
            </div>
          )}
          {pendingCf.length === 0 && <div className="small">{tx("No carry-forward requests waiting for approval.")}</div>}
          {pendingCf.map((r) => (
            <div key={r.id} className="box soft" data-testid={"cf-request-" + r.uid} style={{ marginBottom: 8 }}>
              <strong>{nameOf(r.uid, r.staff_name)}</strong> · {r.requested_days} {tx("days from")} {r.from_year}
              <div className="small" style={{ overflowWrap: "anywhere" }}>{r.reason ? r.reason + " · " : ""}{tx("requested by")} {r.requested_by_name}</div>
              {reviewButtons("carry-forward", r)}
            </div>
          ))}
        </div>
      )}

      {admin && (
        <div className="box" data-testid="year-end-rollover">
          <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
            <h3 className="h3" style={{ marginBottom: 0 }}>{tx("Year-End Negative Leave Rollover")}</h3>
            <select className="sel" style={{ width: "auto" }} aria-label={tx("Closing year")} data-testid="rollover-year" value={closingYear} onChange={(e) => setClosingYear(Number(e.target.value))}>
              <option value={year}>{year}</option>
              <option value={year - 1}>{year - 1}</option>
            </select>
          </div>
          <div className="small" style={{ margin: "6px 0 8px" }}>{tx("HR decides how each overdrawn Annual Leave balance for")} {closingYear} {tx("is settled.")}</div>
          {admin.rollover.length === 0 && <div className="small">{tx("No staff have a negative Annual Leave balance for")} {closingYear}.</div>}
          {admin.rollover.map((r) => (
            <div key={r.uid} className="box soft" data-testid={"rollover-" + r.uid} style={{ marginBottom: 8 }}>
              <strong>{nameOf(r.uid, r.staff_name)}</strong> <span className="pill p-red">{r.balance}d</span>
              {r.settlement ? (
                <div className="small" style={{ marginTop: 4, overflowWrap: "anywhere" }} data-testid={"rollover-settled-" + r.uid}>
                  {tx("Settled:")} {SETTLEMENT_LABELS[r.settlement.option]} ({r.settlement.days_settled}d){r.settlement.settled_by_name ? " " + tx("by") + " " + r.settlement.settled_by_name : ""}{r.settlement.note ? " · " + r.settlement.note : ""}
                </div>
              ) : admin.canRequest ? (
                <div style={{ marginTop: 6 }}>
                  <select className="sel" aria-label={tx("Settlement option")} data-testid={"rollover-option-" + r.uid} value={settleOpt[r.uid] ?? ""} onChange={(e) => setSettleOpt({ ...settleOpt, [r.uid]: e.target.value as SettlementOption })}>
                    <option value="">{tx("Choose settlement")}</option>
                    {(Object.keys(SETTLEMENT_LABELS) as SettlementOption[]).map((o) => <option key={o} value={o}>{SETTLEMENT_LABELS[o]}</option>)}
                  </select>
                  <input className="inp" style={{ marginTop: 6 }} placeholder={tx("Optional note")} data-testid={"rollover-note-" + r.uid} value={settleNote[r.uid] ?? ""} onChange={(e) => setSettleNote({ ...settleNote, [r.uid]: e.target.value })} />
                  <button className="btn blue sm" style={{ marginTop: 6 }} data-testid={"rollover-save-" + r.uid} disabled={busy || !settleOpt[r.uid]} onClick={() => void settle(r.uid, r.balance)}>{tx("Save Settlement")}</button>
                </div>
              ) : <div className="small" style={{ marginTop: 4, color: "#92400e" }}>{tx("Awaiting HR settlement")}</div>}
            </div>
          ))}
        </div>
      )}

    </div>
  );
}
