import { tx } from "../i18nV33";
import React, { useState } from "react";
import { AppState, LINEN_KEYS, AMENITY_KEYS } from "../data";
import { RoleId, ScreenId, StaffProfile, displayName } from "../types";
import {
  StaffAppState,
  canViewPerformance,
  canOpenAdminSettings,
  isEffectiveHm,
  isDeptHod,
} from "../staffData";

interface P {
  sa: StaffAppState;
  setSa: React.Dispatch<React.SetStateAction<StaffAppState>>;
  staff: StaffProfile;
  onToast: (m: string) => void;
}

export function HrHome({ sa, go }: P & { go: (s: ScreenId) => void }) {
  const pending = sa.leaves.filter((l) => l.status === "Pending HOD" || l.status === "Pending HM").length;
  const issues = sa.people.filter((p) => p.status === "Late" || p.status === "Absent" || p.status === "Emergency Leave").length;
  const activeOts = sa.ots.filter((o) => o.status === "pending_manager" || o.hmAck === "pending").length;
  return (
    <div>
      <div className="box soft small">
        <strong>{tx("HR Workspace (Clean — No HK Room Clutter):")}</strong> {tx("Attendance, EA 1955 Leave Module, EA 1955 Entitlements, Month Lock & Unified Audit Log.")}
      </div>
      <div className="tile-grid">
        <button className="home-tile" onClick={ () => go("attendance")}>
          <div className="tile-icon"><span>⏱</span></div>
          <div><div className="tile-title">{tx("Live Board & Register")}</div><div className="tile-sub">{issues} {tx("late / absent / EL · Month Lock Day")} {sa.monthLock.lockDay}</div></div>
        </button>
        <button className="home-tile" onClick={ () => go("leave_module")}>
          <div className="tile-icon"><span>✓</span></div>
          <div><div className="tile-title">{tx("Leave Module & Approvals")}</div><div className="tile-sub">{pending} {tx("pending · Private leave-mc/ R2 viewer")}</div></div>
        </button>
        <button className="home-tile" onClick={ () => go("reports_hub")}>
          <div className="tile-icon"><span>📊</span></div>
          <div><div className="tile-title">{tx("Reports Hub & Excel Import")}</div><div className="tile-sub">{tx("Attendance reports, CSV/PDF & whitelisted templates")}</div></div>
        </button>
        <button className="home-tile" onClick={ () => go("audit_log")}>
          <div className="tile-icon"><span>📜</span></div>
          <div><div className="tile-title">{tx("Unified Audit Log")}</div><div className="tile-sub">{sa.auditLogs.length} {tx("entries ·")} {activeOts} {tx("OT records tracked")}</div></div>
        </button>
      </div>
    </div>
);
}

export function FullInventoryScreen({ state, sa }: { state: AppState; staff: StaffProfile; sa?: StaffAppState }) {
  const [tab, setTab] = useState<"all" | "linen" | "amenities" | "fixtures">("all");
  const reorderMap: Record<string, number> = {
    "Bedsheet T": 60, "Bedsheet Q": 120, "Duvet T": 50, "Duvet Q": 80, "P.case": 200, "B.towel": 150, "B.mat": 70, "Extra pillow": 20,
    Coffee: 200, Sugar: 200, Tea: 200, Creamer: 200, Stirrer: 200, Soap: 120, "Bath gel": 120, Shampoo: 120, "Tissue roll": 140,
    "Plastic bag (blue)": 150, "Plastic bag (white)": 150,
    "Drinking mug": 20, "Hot water kettle": 10, "Amenities container": 15, Tray: 15, "Toothbrush glass holder": 15,
  };
  if (sa) {
    for (const it of sa.adminCfg.hkItems) reorderMap[it.name] = it.reorderQty;
  }

  const linen = LINEN_KEYS.map((k) => ({ item: k as string, stock: state.linenInventory[k].normal, group: "Linen" as const }));
  linen.push({ item: "Extra pillow", stock: state.extraPillowStock, group: "Linen" as const });
  const amen = AMENITY_KEYS.map((k) => ({ item: k as string, stock: state.amenitiesInventory[k].stock, group: "Amenities" as const }));
  const fix = Object.entries(state.fixtureInventory).map(([item, stock]) => ({ item, stock, group: "Fixtures" as const }));

  const rows = tab === "all" ? [...linen, ...amen, ...fix] : tab === "linen" ? linen : tab === "amenities" ? amen : fix;
  const lows = rows.filter((r) => r.stock <= (reorderMap[r.item] || 0));

  return (
    <div>
      <div className="box">
        <div className="row" style={{ marginBottom: 8 }}>
          <div>
            <h3 className="h3" style={{ marginBottom: 2 }}>{tx("Full Inventory · Reorder Alerts")}</h3>
            <div className="small">{tx("Unified view across Linen (master ledger), Amenities and Room Fixtures · Extra pillow tracked.")}</div>
          </div>
          {lows.length > 0 && <span className="pill p-red">{lows.length} {tx("low stock")}</span>}
        </div>
        <div className="seg att-tabs" style={{ marginBottom: 10 }}>
          {(["all", "linen", "amenities", "fixtures"] as const).map((t) => (
            <button key={t} className={tab === t ? "active" : ""} onClick={ () => setTab(t)}>
              {t === "all" ? tx("All") : t === "linen" ? tx("Linen") : t === "amenities" ? tx("Amenities") : tx("Room Fixtures")}
            </button>
))}
        </div>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>{tx("Item")}</th><th>{tx("Group")}</th><th>{tx("In Store")}</th><th>{tx("Reorder Trigger")}</th><th>{tx("Status")}</th></tr></thead>
            <tbody>
              {rows.map((r) => {
                const trg = reorderMap[r.item] || 0;
                const low = r.stock <= trg;
                return (
                  <tr key={r.group + r.item}>
                    <td><strong>{r.item}</strong></td>
                    <td>{r.group}</td>
                    <td>{r.stock}</td>
                    <td>≤ {trg}</td>
                    <td><span className={"pill " + (low ? "p-red" : "p-green")}>{low ? tx("Low · Reorder") : tx("OK")}</span></td>
                  </tr>
);
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
);
}

export function AdminHub({ role, staff, sa, go, setAttTab }: { role: RoleId; staff: StaffProfile; sa: StaffAppState; go: (s: ScreenId) => void; setAttTab: (t: string) => void }) {
  const isHm = isEffectiveHm(role, sa);
  const isHod = isDeptHod(role);
  const hkMgr = role === "supervisor" || role === "hod" || isHm || role === "admin";
  const canPerf = canViewPerformance(role, sa) || role === "hr";
  const canAdmin = canOpenAdminSettings(role, sa);

  const items: { id: ScreenId; title: string; sub: string; tab?: string }[] = [
    { id: "attendance", title: "Shift & OT Clock / Roster", sub: "MyOA Attendance · separate clocks, auto break", tab: "clock" },
    { id: "leave_module", title: "Leave Module (EA 1955)", sub: "Balances, MC photo R2, 2-step HOD → HM, EL" },
    { id: "attendance", title: "Overtime (v33 Rule)", sub: isHod || isHm ? "Create OT (4-hr HM rule) & unified log" : "View my OT", tab: "ot" },
  ];
  if (hkMgr && role !== "hr") {
    items.push({ id: "full_inventory", title: "Full Inventory", sub: "Linen, Amenities, Fixtures · reorder triggers" });
    items.push({ id: "linen_inv", title: "Linen Inventory", sub: "Master ledger" });
    items.push({ id: "amenities_inv", title: "Amenities Inventory", sub: "Store stock & par" });
    items.push({ id: "fixtures", title: "Room Fixtures Inventory", sub: "Broken / Missing & stock" });
  }
  if (canPerf) items.push({ id: "reports_hub", title: "Reports Hub & Excel Import", sub: "Attendance + HK Performance, CSV/PDF & Excel Import" });
  items.push({ id: "audit_log", title: "Unified Audit Log", sub: sa.auditLogs.length + " events across all modules" });
  if (canAdmin) items.push({ id: "settings", title: "Unified Admin Settings (9 Wizards)", sub: "Setup Wizard per section + 10-Rule Conflict Blocker" });

  return (
    <div>
      <div className="box soft small">
        {tx("Signed in as")} <strong>{displayName(staff)}</strong> ({tx(staff.title)}{tx(") · Dept:")} <strong>{tx(staff.dept)}</strong> {tx("· Mobile:")} {staff.phone}
        {role === "supervisor" && " " + tx("· HK Supervisor boundary active (no OT creation, Leave approval, Register, Performance, or Admin Settings).") + ""}
      </div>
      <div className="tile-grid">
        {items.map((t, i) => (
          <button key={i} className="home-tile" onClick={ () => { if (t.tab) setAttTab(t.tab); go(t.id); }}>
            <div className="tile-icon"><span>›</span></div>
            <div><div className="tile-title">{t.title}</div><div className="tile-sub">{t.sub}</div></div>
          </button>
))}
      </div>
    </div>
);
}
