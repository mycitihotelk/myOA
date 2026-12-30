import { ApiError } from "./db.ts";
import {
  ASSIGNABLE_ROLES,
  DEPARTMENTS,
  ROLES,
  type AssignableRole,
  type Department,
  type Role,
  type SessionUser,
} from "./types.ts";

export function isValidRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export function isValidAssignableRole(value: unknown): value is AssignableRole {
  return typeof value === "string" && (ASSIGNABLE_ROLES as readonly string[]).includes(value);
}

export function isValidDepartment(value: unknown): value is Department {
  if (value === "") return true;
  return typeof value === "string" && (DEPARTMENTS as readonly string[]).includes(value);
}

const ROLE_RANK: Record<Role, number> = {
  staff: 1,
  supervisor: 2,
  hod: 3,
  hr: 4,
  hm: 5,
  admin: 6,
  superuser: 7,
};

export function roleRank(role: Role): number {
  return ROLE_RANK[role] ?? 0;
}

/**
 * M007: Explicit mapping only — unmapped departments (Management, HR, '') never fall back to Housekeeping roles.
 */
export function deriveDefaultAssignableRole(role: Role, department: Department): AssignableRole | null {
  if (role === "superuser") return "superuser";
  if (role === "admin") return "admin";
  if (role === "hm") return "hm";
  if (role === "hr") return "hr";
  if (role === "hod") {
    if (department === "Housekeeping") return "hk_hod";
    if (department === "Front Office") return "fo_hod";
    if (department === "Maintenance") return "maint_hod";
    if (department === "Accounts") return "accounts_hod";
    return null;
  }
  if (role === "supervisor") {
    if (department === "Housekeeping") return "hk_supervisor";
    if (department === "Front Office") return "fo_staff";
    if (department === "Maintenance") return "maint_supervisor";
    if (department === "Accounts") return "accounts_staff";
    return null;
  }
  if (department === "Housekeeping") return "hk_staff";
  if (department === "Front Office") return "fo_staff";
  if (department === "Maintenance") return "maint_staff";
  if (department === "Accounts") return "accounts_staff";
  return null;
}

export function assignableRoleToPrimary(ar: AssignableRole): { role: Role; department: Department } {
  switch (ar) {
    case "superuser": return { role: "superuser", department: "" };
    case "admin": return { role: "admin", department: "Management" };
    case "hm": return { role: "hm", department: "Management" };
    case "hr": return { role: "hr", department: "HR" };
    case "hk_hod": return { role: "hod", department: "Housekeeping" };
    case "fo_hod": return { role: "hod", department: "Front Office" };
    case "maint_hod": return { role: "hod", department: "Maintenance" };
    case "maint_supervisor": return { role: "supervisor", department: "Maintenance" };
    case "accounts_hod": return { role: "hod", department: "Accounts" };
    case "accounts_staff": return { role: "staff", department: "Accounts" };
    case "hk_supervisor": return { role: "supervisor", department: "Housekeeping" };
    case "fo_staff": return { role: "staff", department: "Front Office" };
    case "maint_staff": return { role: "staff", department: "Maintenance" };
    case "hk_staff":
    default:
      return { role: "staff", department: "Housekeeping" };
  }
}

export function parseUserRoles(row: {
  role: Role;
  department: Department;
  roles_json?: string | null;
}): AssignableRole[] {
  const out: AssignableRole[] = [];
  if (typeof row.roles_json === "string" && row.roles_json.trim()) {
    try {
      const parsed = JSON.parse(row.roles_json);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (isValidAssignableRole(item) && !out.includes(item)) {
            out.push(item);
          }
        }
      }
    } catch {
      // fallback below
    }
  }
  if (out.length === 0) {
    const derived = deriveDefaultAssignableRole(row.role, row.department);
    if (derived) out.push(derived);
  }
  return out;
}

/** Only active, non-pending, non-resigned, non-manager Housekeeping attendants clean rooms (M139). */
export function isHkCleaningStaff(user: {
  role: Role;
  department: Department;
  roles?: readonly AssignableRole[];
  roles_json?: string | null;
  active?: number | boolean | null;
  pending?: number | boolean | null;
  resign_date?: string | null;
}, todayDate?: string): boolean {
  if (user.active === 0 || user.active === false) return false;
  if (user.pending === 1 || user.pending === true) return false;
  if (user.resign_date && todayDate && todayDate > user.resign_date) return false;
  if (user.department !== "Housekeeping") return false;
  if (user.role !== "staff") return false;
  const roles = user.roles && user.roles.length ? [...user.roles] : parseUserRoles(user);
  if (!roles.includes("hk_staff")) return false;
  return roles.every((r) => assignableRoleToPrimary(r).role === "staff");
}

type RoleOrUser = Role | Pick<SessionUser, "role" | "roles">;

export function userEffectiveRoles(subject: RoleOrUser): Role[] {
  if (typeof subject === "string") return [subject];
  const out: Role[] = [subject.role];
  const list = Array.isArray(subject.roles) ? subject.roles : [];
  for (const ar of list) {
    const mapped = assignableRoleToPrimary(ar).role;
    if (!out.includes(mapped)) out.push(mapped);
  }
  return out;
}

/** M001: Highest privilege role across primary and additional roles. */
export function highestUserRole(subject: RoleOrUser): Role {
  let best: Role = "staff";
  for (const r of userEffectiveRoles(subject)) {
    if (roleRank(r) > roleRank(best)) best = r;
  }
  return best;
}

export function hasRole(subject: RoleOrUser, target: Role): boolean {
  return userEffectiveRoles(subject).includes(target);
}

/** Managers: HOD, HM, HR, Admin, Superuser (primary or additional role). */
export function isManagerLike(subject: RoleOrUser): boolean {
  return (
    hasRole(subject, "hod") ||
    hasRole(subject, "hm") ||
    hasRole(subject, "hr") ||
    isAdminLike(subject)
  );
}

export function hasAssignableRole(
  user: Pick<SessionUser, "role" | "department" | "roles">,
  target: AssignableRole,
): boolean {
  if (Array.isArray(user.roles) && user.roles.length > 0) {
    return user.roles.includes(target);
  }
  const derived = deriveDefaultAssignableRole(user.role, user.department);
  return derived === target;
}

export function hasDeptHod(
  user: Pick<SessionUser, "role" | "department" | "roles">,
  dept: "Housekeeping" | "Front Office" | "Maintenance" | "Accounts",
): boolean {
  if (user.role === "hod" && user.department === dept) return true;
  if (dept === "Housekeeping" && hasAssignableRole(user, "hk_hod")) return true;
  if (dept === "Front Office" && hasAssignableRole(user, "fo_hod")) return true;
  if (dept === "Maintenance" && hasAssignableRole(user, "maint_hod")) return true;
  if (dept === "Accounts" && hasAssignableRole(user, "accounts_hod")) return true;
  return false;
}

/** M006: Check (role, department) pair explicitly so multi-role users don't leak authority across unrelated departments. */
export function hasRoleInDepartment(
  user: Pick<SessionUser, "role" | "department" | "roles">,
  targetRole: Role,
  targetDept: string,
): boolean {
  if (user.role === targetRole && user.department === targetDept) return true;
  for (const ar of user.roles || []) {
    const mapped = assignableRoleToPrimary(ar);
    if (mapped.role === targetRole && mapped.department === targetDept) return true;
  }
  return false;
}

/** M006: Can manage (HOD/Supervisor) a specific department, or has hotel-wide management role. */
export function canManageDepartment(user: SessionUser, department: string): boolean {
  if (seesAllDepartments(user)) return true;
  if (hasRoleInDepartment(user, "hod", department)) return true;
  if (hasRoleInDepartment(user, "supervisor", department)) return true;
  return false;
}

export function userEffectiveDepartments(user: Pick<SessionUser, "department" | "extraViewDepts" | "roles">): string[] {
  const set = new Set<string>();
  if (user.department) set.add(user.department);
  for (const d of user.extraViewDepts || []) {
    if (d) set.add(d);
  }
  for (const ar of user.roles || []) {
    const d = assignableRoleToPrimary(ar).department;
    if (d) set.add(d);
  }
  return [...set];
}

/** Superuser and Admin are non-staff accounts: cannot clock in, excluded from staff lists & reports (M100). */
export function isNonStaff(subject: RoleOrUser): boolean {
  const roles = userEffectiveRoles(subject);
  return roles.includes("superuser") || roles.includes("admin");
}

export function isAdminLike(subject: RoleOrUser): boolean {
  const roles = userEffectiveRoles(subject);
  return roles.includes("superuser") || roles.includes("admin");
}

export function seesAllDepartments(subject: RoleOrUser): boolean {
  const roles = userEffectiveRoles(subject);
  return roles.includes("superuser") || roles.includes("admin") || roles.includes("hm") || roles.includes("hr");
}

export function canAccessDepartment(user: SessionUser, department: string): boolean {
  if (seesAllDepartments(user)) return true;
  if (user.department === department) return true;
  if (user.extraViewDepts.includes(department)) return true;
  return userEffectiveDepartments(user).includes(department);
}

/** M006: Pair-checked department management authorization. */
export function canAccessPerson(user: SessionUser, targetUid: string, targetDepartment: string): boolean {
  if (user.uid === targetUid) return true;
  if (seesAllDepartments(user)) return true;
  return canManageDepartment(user, targetDepartment);
}

export function canManageUsers(subject: RoleOrUser): boolean {
  return isAdminLike(subject) || hasRole(subject, "hr") || hasRole(subject, "hm");
}

export function canGrantRole(actor: RoleOrUser, targetRole: Role): boolean {
  if (targetRole === "superuser") {
    return hasRole(actor, "superuser");
  }
  if (targetRole === "admin") {
    return isAdminLike(actor);
  }
  return canManageUsers(actor);
}

export function assertCanGrantRole(actor: SessionUser, targetRole: Role): void {
  if (!canGrantRole(actor, targetRole)) {
    throw new ApiError(
      403,
      "FORBIDDEN_ROLE_GRANT",
      `Role '${actor.role}' is not permitted to grant role '${targetRole}'.`,
    );
  }
}

export function assertCanGrantAssignableRole(actor: SessionUser, targetRole: AssignableRole): void {
  const mapped = assignableRoleToPrimary(targetRole).role;
  if (!canGrantRole(actor, mapped)) {
    throw new ApiError(
      403,
      "FORBIDDEN_ROLE_GRANT",
      `Role '${actor.role}' is not permitted to grant role '${targetRole}'.`,
    );
  }
}

export function assertSuperuserDepartmentRule(role: Role, department: Department): void {
  if (role === "superuser" && department !== "") {
    throw new ApiError(
      400,
      "SUPERUSER_DEPT_MUST_BE_NONE",
      "Superuser must have Department set to None ('').",
    );
  }
}

export function canLockMonth(subject: RoleOrUser): boolean {
  return hasRole(subject, "hr") || hasRole(subject, "admin") || hasRole(subject, "superuser") || hasRole(subject, "hm");
}

export function canEditAttendance(subject: RoleOrUser): boolean {
  return hasRole(subject, "hod") || hasRole(subject, "hr") || hasRole(subject, "hm") || isAdminLike(subject);
}

export function canCreateTeamOt(subject: RoleOrUser): boolean {
  return hasRole(subject, "hod") || hasRole(subject, "hm") || isAdminLike(subject);
}

export function canManageRoster(subject: RoleOrUser): boolean {
  return hasRole(subject, "hod") || hasRole(subject, "hm") || hasRole(subject, "hr") || isAdminLike(subject);
}

export function canPostAnnouncement(subject: RoleOrUser): boolean {
  return hasRole(subject, "hod") || hasRole(subject, "hm") || isAdminLike(subject);
}

export function canViewGuestRequests(user: Pick<SessionUser, "role" | "department" | "roles">): boolean {
  if (isAdminLike(user) || hasRole(user, "hm") || hasRole(user, "hod")) return true;
  if (user.department === "Front Office") return true;
  return hasAssignableRole(user, "fo_staff") || hasAssignableRole(user, "fo_hod");
}

export function defaultCanClaimOt(user: {
  role: Role;
  department: Department;
  roles?: readonly AssignableRole[];
  roles_json?: string | null;
}): boolean {
  const roles = user.roles && user.roles.length ? [...user.roles] : parseUserRoles(user);
  if (isManagerLike({ role: user.role, roles })) return false;
  return !roles.some((r) => r.endsWith("_hod") || r === "hm" || r === "hr" || r === "admin" || r === "superuser");
}

export function canClaimOwnOt(user: Pick<SessionUser, "canClaimOt">): boolean {
  return user.canClaimOt !== false;
}

export function canReadAuditLog(subject: RoleOrUser): boolean {
  return isAdminLike(subject) || hasRole(subject, "hr") || hasRole(subject, "hm");
}

/**
 * Harvinder's rule: Maintenance inventory list is read-only for everyone;
 * ONLY the Maintenance Manager (HOD of Maintenance) in Admin mode may mutate inventory.
 */
export function assertCanMutateMaintenanceInventory(user: SessionUser, adminMode: boolean): void {
  if (!hasDeptHod(user, "Maintenance")) {
    throw new ApiError(
      403,
      "MAINTENANCE_MANAGER_ONLY",
      "Inventory is read-only. Only the Maintenance Manager can edit inventory in Admin mode.",
    );
  }
  if (!adminMode) {
    throw new ApiError(
      403,
      "ADMIN_MODE_REQUIRED",
      "Maintenance Manager must enable Admin mode to modify inventory.",
    );
  }
}

/** Q5=B: Only HM, Superuser, or an Admin explicitly granted "Admin + HM" (canActAsHm) may give HM final approvals. */
export function canGiveHmFinalApproval(user: SessionUser): boolean {
  if (hasRole(user, "hm") || hasRole(user, "superuser")) return true;
  if (hasRole(user, "admin") && user.canActAsHm) return true;
  return false;
}

export function canViewStatutoryLeaveEntitlements(user: SessionUser): boolean {
  if (hasRole(user, "hr") || hasRole(user, "hm") || hasRole(user, "superuser")) return true;
  return user.canActAsHm === true;
}

/** Q4=A: Only Hotel Manager, Admin, and Superuser may view the Daily Owner KPI Dashboard. */
export function canViewOwnerKpi(subject: RoleOrUser): boolean {
  return hasRole(subject, "hm") || hasRole(subject, "admin") || hasRole(subject, "superuser");
}

/** Q3=A: Only Front Office HOD, Hotel Manager, Admin, and Superuser may view full guest ID/passport in Lost & Found details. */
export function canViewFullGuestId(user: SessionUser): boolean {
  if (hasRole(user, "hm") || hasRole(user, "admin") || hasRole(user, "superuser")) return true;
  if (hasDeptHod(user, "Front Office")) return true;
  return false;
}

/** Failed/flagged GPS clock review queue: all managers (HOD, HR, HM, Admin, Superuser) per owner rule (M011). */
export function canViewClockFailures(subject: RoleOrUser): boolean {
  return isManagerLike(subject);
}

function effectiveAssignableRoles(user: Pick<SessionUser, "role" | "department" | "roles">): AssignableRole[] {
  if (Array.isArray(user.roles) && user.roles.length > 0) return user.roles;
  const derived = deriveDefaultAssignableRole(user.role, user.department);
  return derived ? [derived] : [];
}

function hasAnyAssignableRole(user: Pick<SessionUser, "role" | "department" | "roles">, allowed: readonly AssignableRole[]): boolean {
  return effectiveAssignableRoles(user).some((r) => allowed.includes(r));
}

export const MAINT_INVENTORY_VIEW_ROLES: readonly AssignableRole[] = [
  "maint_staff", "maint_supervisor", "maint_hod", "accounts_staff", "accounts_hod", "hm", "admin", "superuser",
];

export const MAINT_TEAM_VIEW_ROLES: readonly AssignableRole[] = [
  "maint_staff", "maint_supervisor", "maint_hod", "hm", "admin", "superuser",
];

export const HK_INVENTORY_VIEW_ROLES: readonly AssignableRole[] = [
  "hk_supervisor", "hk_hod", "accounts_staff", "accounts_hod", "hm", "admin", "superuser",
];

export function canViewMaintenanceInventory(user: Pick<SessionUser, "role" | "department" | "roles">): boolean {
  return hasAnyAssignableRole(user, MAINT_INVENTORY_VIEW_ROLES);
}

export function canViewMaintenanceTeamTools(user: Pick<SessionUser, "role" | "department" | "roles">): boolean {
  return hasAnyAssignableRole(user, MAINT_TEAM_VIEW_ROLES);
}

export function canViewHousekeepingInventory(user: Pick<SessionUser, "role" | "department" | "roles">): boolean {
  return hasAnyAssignableRole(user, HK_INVENTORY_VIEW_ROLES);
}
