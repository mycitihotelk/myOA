import { isLiveServerMode, type ServerLeaveBalances } from "./apiClient";
import { DEFAULT_LABOR_LAW_LEAVE, isEffectiveHm, klDateOffset, LABOR_LAW_LEAVE, type LaborLawEntitlements, type LeaveReq, type StaffAppState, type StatutoryCheck } from "./staffData";
import type { RoleId } from "./types";

export type ReviewStatus = "pending_hm" | "approved" | "rejected";
export type SettlementOption = "work_extra_days" | "salary_deduct" | "deduct_next_year";
export const SETTLEMENT_LABELS: Record<SettlementOption, string> = {
  work_extra_days: "Work additional days",
  salary_deduct: "Salary deduction",
  deduct_next_year: "Deduct from next year's Annual Leave",
};

interface Review {
  id: string;
  uid: string;
  staff_name: string;
  reason: string;
  status: ReviewStatus;
  requested_by_name: string;
}
export interface CarryForwardRequest extends Review { from_year: number; to_year: number; requested_days: number }
export interface DeletionRequest extends Review {
  leave_id: string;
  leave: { leave_type: string; start_date: string; end_date: string; days: number } | null;
}
export interface Settlement { option: SettlementOption; days_settled: number; note: string; settled_by_name: string }
export interface RolloverEntry { uid: string; staff_name: string; balance: number; settlement: Settlement | null }
export interface LeaveAdminOverview {
  year: number;
  closingYear: number;
  canRequest: boolean;
  canApprove: boolean;
  staff: { uid: string; name: string; department: string; alEntitlement: number; carryForward: number }[];
  carryForward: CarryForwardRequest[];
  deletions: DeletionRequest[];
  rollover: RolloverEntry[];
}
export interface DemoLeaveAdmin {
  carryForward: CarryForwardRequest[];
  deletions: DeletionRequest[];
  settlements: Record<string, Settlement>;
}

export function leaveToday(): string {
  return isLiveServerMode() ? klDateOffset(0) : "2026-12-20";
}

export function leaveYear(): number {
  return Number(leaveToday().slice(0, 4));
}

export function isPastApprovedLeave(l: LeaveReq): boolean {
  return l.status === "Approved" && l.from <= leaveToday();
}

export function splitFromBalances(uid: string, b: ServerLeaveBalances | null | undefined): StaffAppState["myLeaveSplit"] {
  if (!b?.al) return undefined;
  const carryForward = b.al.carryForward ?? 0;
  return { uid, year: b.year ?? leaveYear(), currentYear: b.al.currentYear ?? b.al.entitlement - carryForward, carryForward };
}

export function alSplitOf(sa: StaffAppState, uid: string): { year: number; currentYear: number; carryForward: number } {
  if (sa.myLeaveSplit?.uid === uid) return sa.myLeaveSplit;
  const person = sa.people.find((p) => p.id === uid);
  if (person?.alEntitlement !== undefined) return { year: leaveYear(), currentYear: person.alEntitlement, carryForward: person.alCarryForward ?? 0 };
  const ent = sa.entitlements.find((e) => e.staffId === uid);
  const carryForward = ent?.annualCarryForward ?? 0;
  return { year: leaveYear(), currentYear: (ent?.annualTotal ?? 0) - carryForward, carryForward };
}

export function leaveHeaderSubtitle(sa: StaffAppState, uid: string): string {
  const { year, currentYear, carryForward } = alSplitOf(sa, uid);
  return "AL for " + year + " " + currentYear + " days · Carried Forward Leave " + (year - 1) + " " + carryForward + " days";
}

export function laborLawOf(sa: StaffAppState): LaborLawEntitlements {
  return sa.laborLawLeave ?? DEFAULT_LABOR_LAW_LEAVE;
}

export function statutoryCheckFor(sa: StaffAppState, l: LeaveReq): StatutoryCheck | null {
  if (l.status !== "Pending HOD" && l.status !== "Pending HM") return null;
  if (l.statutoryCheck) return l.statutoryCheck;
  if (isLiveServerMode()) return null;
  const def = LABOR_LAW_LEAVE.find((d) => d.type === l.type);
  const ent = sa.entitlements.find((e) => e.staffId === l.staffId);
  if (!def || !ent) return null;
  const used = { MC: ent.mcUsed, HOSP: ent.hospUsed, ML: ent.maternityUsed, PL: ent.paternityUsed, CL: ent.compUsed }[def.key];
  return { label: def.short, used, applied: l.days, entitled: laborLawOf(sa)[def.key] };
}

export function formatStatutoryCheck(c: StatutoryCheck): string {
  return c.label + ": " + c.used + "d used + " + c.applied + "d applied / " + c.entitled + "d entitled";
}

export function leaveAdminAccess(role: RoleId, sa: StaffAppState): { canRequest: boolean; canApprove: boolean } {
  const roles = isLiveServerMode() ? sa.viewerAssignedRoles ?? [] : [];
  const has = (r: string) => role === r || roles.includes(r);
  return {
    canRequest: has("hr") || has("admin") || has("superuser"),
    canApprove: isEffectiveHm(role, sa) || (isLiveServerMode() && (has("hm") || has("superuser") || (has("admin") && Boolean(sa.viewerCanActAsHm)))),
  };
}
