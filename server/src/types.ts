export const ROLES = [
  "superuser",
  "admin",
  "hm",
  "hr",
  "hod",
  "supervisor",
  "staff",
] as const;

export type Role = (typeof ROLES)[number];

export const ASSIGNABLE_ROLES = [
  "hk_staff",
  "hk_supervisor",
  "hk_hod",
  "fo_staff",
  "fo_hod",
  "maint_staff",
  "maint_supervisor",
  "maint_hod",
  "accounts_staff",
  "accounts_hod",
  "hr",
  "hm",
  "admin",
  "superuser",
] as const;

export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

export const DEPARTMENTS = [
  "Housekeeping",
  "Front Office",
  "Maintenance",
  "Management",
  "HR",
  "Accounts",
] as const;

export type Department = "" | (typeof DEPARTMENTS)[number];

export interface UserRecord {
  uid: string;
  staff_code: string | null;
  name: string;
  nickname?: string | null;
  mobile: string | null;
  email: string | null;
  role: Role;
  department: Department;
  extra_view_depts_json: string;
  roles_json?: string;
  can_act_as_hm: number;
  can_claim_ot?: number;
  active: number;
  pending: number;
  account_ready: number;
  must_change_password: number;
  anywhere: number;
  foreigner: number;
  default_shift_code: string;
  pattern: string;
  attendance_starts_from: string | null;
  resign_date: string | null;
  birthday_mmdd: string | null;
  ph_in_lieu_eligible: number;
  al_entitlement: number;
  al_carry_forward?: number;
  al_carry_forward_year?: number | null;
  al_carry_forward_confirmed?: number;
  mc_entitlement: number;
  hosp_entitlement: number;
  el_entitlement: number;
  gender?: string;
  maternity_entitlement?: number;
  paternity_entitlement?: number;
  compassionate_entitlement?: number;
  marriage_entitlement?: number;
  password_hash: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface SessionUser {
  uid: string;
  staffCode: string | null;
  name: string;
  nickname?: string;
  mobile: string | null;
  email: string | null;
  role: Role;
  roles?: AssignableRole[];
  department: Department;
  extraViewDepts: string[];
  canActAsHm: boolean;
  canClaimOt: boolean;
  active: boolean;
  mustChangePassword: boolean;
  anywhere: boolean;
  birthdayMmdd?: string | null;
  defaultShiftCode?: string;
  impersonatorUid?: string | null;
  alEntitlement?: number;
  alCarryForward?: number | null;
  alCarryForwardYear?: number | null;
  alCarryForwardConfirmed?: boolean;
  gender?: string;
  mcEntitlement?: number;
  hospEntitlement?: number;
  maternityEntitlement?: number;
  paternityEntitlement?: number;
  compassionateEntitlement?: number;
  marriageEntitlement?: number;
}

export interface MalaysiaHoliday {
  date: string;
  name: string;
}

/** Static Malaysia National Holidays (Federal & KL). No personal moved-holiday overrides in MyOA. */
export const MALAYSIA_NATIONAL_HOLIDAYS: readonly MalaysiaHoliday[] = [
  { date: "2026-01-01", name: "New Year's Day" },
  { date: "2026-02-01", name: "Federal Territory Day" },
  { date: "2026-02-17", name: "Chinese New Year" },
  { date: "2026-02-18", name: "Chinese New Year (Day 2)" },
  { date: "2026-03-20", name: "Hari Raya Aidilfitri" },
  { date: "2026-03-21", name: "Hari Raya Aidilfitri (Day 2)" },
  { date: "2026-05-01", name: "Labour Day" },
  { date: "2026-05-27", name: "Hari Raya Haji" },
  { date: "2026-05-31", name: "Wesak Day" },
  { date: "2026-06-01", name: "Yang di-Pertuan Agong's Birthday" },
  { date: "2026-06-17", name: "Awal Muharram" },
  { date: "2026-08-25", name: "Prophet Muhammad's Birthday (Maulidur Rasul)" },
  { date: "2026-08-31", name: "National Day (Merdeka)" },
  { date: "2026-09-16", name: "Malaysia Day" },
  { date: "2026-11-08", name: "Deepavali" },
  { date: "2026-12-25", name: "Christmas Day" },
  { date: "2027-01-01", name: "New Year's Day" },
  { date: "2027-02-01", name: "Federal Territory Day" },
  { date: "2027-05-01", name: "Labour Day" },
  { date: "2027-08-31", name: "National Day (Merdeka)" },
  { date: "2027-09-16", name: "Malaysia Day" },
  { date: "2027-12-25", name: "Christmas Day" },
];

export function isMalaysiaNationalHoliday(date: string): MalaysiaHoliday | null {
  return MALAYSIA_NATIONAL_HOLIDAYS.find((h) => h.date === date) ?? null;
}

export interface MyoaEnv {
  DB?: D1Database;
  /** Strictly read-only binding to myciti-revenue-apac (otb_versions). Never write/migrate. */
  REVENUE_DB?: D1Database;
  ASSETS?: Fetcher;
  ATTACHMENTS?: R2Bucket;
  SESSION_SECRET?: string;
  CRON_SECRET?: string;
  MYOA_BACKUP_SECRET?: string;
  MYOA_CRON_SECRET?: string;
  EZEE_SYNC_TOKEN?: string;
  TEST_RIG_ENABLED?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
}

/** GR-106: MyOA shows staff nicknames. Falls back to the legal/full name only when no nickname is set. */
export function preferredStaffName(u: { nickname?: string | null; name?: string | null } | null | undefined): string {
  if (!u) return "";
  const nick = String(u.nickname ?? "").trim();
  return nick || String(u.name ?? "").trim();
}
