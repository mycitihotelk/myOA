export type ScreenId = string;

export type RoleId =
  | "attendant"
  | "night_hk"
  | "supervisor"
  | "hod"
  | "fo"
  | "fo_hod"
  | "engineering"
  | "accounts_staff"
  | "accounts_hod"
  | "hm"
  | "hr"
  | "admin"
  | "superuser";

export type DeptName = "Housekeeping" | "Front Office" | "Maintenance" | "Accounts" | "Admin & Finance" | "None";

export type AssignableRole =
  | "hk_staff"
  | "hk_supervisor"
  | "hk_hod"
  | "fo_staff"
  | "fo_hod"
  | "maint_staff"
  | "maint_supervisor"
  | "maint_hod"
  | "accounts_staff"
  | "accounts_hod"
  | "hr"
  | "hm"
  | "admin"
  | "superuser";

export interface AssignableRoleMeta {
  id: AssignableRole;
  label: string;
  shortLabel: string;
  dept: DeptName;
  roleId: RoleId;
  isManagerOrSup: boolean;
}

export const ASSIGNABLE_ROLE_META: readonly AssignableRoleMeta[] = [
  { id: "hk_staff", label: "HK Attendant", shortLabel: "HK Attendant", dept: "Housekeeping", roleId: "attendant", isManagerOrSup: false },
  { id: "hk_supervisor", label: "HK Supervisor", shortLabel: "HK Supervisor", dept: "Housekeeping", roleId: "supervisor", isManagerOrSup: true },
  { id: "hk_hod", label: "HK Manager", shortLabel: "HK Manager", dept: "Housekeeping", roleId: "hod", isManagerOrSup: true },
  { id: "fo_staff", label: "FO Staff", shortLabel: "FO Staff", dept: "Front Office", roleId: "fo", isManagerOrSup: false },
  { id: "fo_hod", label: "FO Manager", shortLabel: "FO Manager", dept: "Front Office", roleId: "fo_hod", isManagerOrSup: true },
  { id: "maint_staff", label: "Maintenance Staff", shortLabel: "Maint. Staff", dept: "Maintenance", roleId: "engineering", isManagerOrSup: false },
  { id: "maint_supervisor", label: "Maintenance Supervisor", shortLabel: "Maint. Supervisor", dept: "Maintenance", roleId: "engineering", isManagerOrSup: true },
  { id: "maint_hod", label: "Maintenance Manager", shortLabel: "Maint. Manager", dept: "Maintenance", roleId: "engineering", isManagerOrSup: true },
  { id: "accounts_staff", label: "Accounts Staff", shortLabel: "Accounts Staff", dept: "Accounts", roleId: "accounts_staff", isManagerOrSup: false },
  { id: "accounts_hod", label: "Accounts Manager", shortLabel: "Accounts Manager", dept: "Accounts", roleId: "accounts_hod", isManagerOrSup: true },
  { id: "hr", label: "HR Manager", shortLabel: "HR Manager", dept: "Admin & Finance", roleId: "hr", isManagerOrSup: true },
  { id: "hm", label: "Hotel Manager", shortLabel: "Hotel Manager", dept: "Admin & Finance", roleId: "hm", isManagerOrSup: true },
  { id: "admin", label: "Admin", shortLabel: "Admin", dept: "Admin & Finance", roleId: "admin", isManagerOrSup: true },
  { id: "superuser", label: "Superuser", shortLabel: "Superuser", dept: "None", roleId: "superuser", isManagerOrSup: true },
];

export function getAssignableRoleMeta(ar: AssignableRole): AssignableRoleMeta {
  return ASSIGNABLE_ROLE_META.find((m) => m.id === ar) || ASSIGNABLE_ROLE_META[0];
}

export function assignableRoleToRoleId(ar: AssignableRole): RoleId {
  return getAssignableRoleMeta(ar).roleId;
}

export function roleIdToDefaultAssignableRole(role: RoleId | "other", dept?: DeptName): AssignableRole {
  if (role === "superuser") return "superuser";
  if (role === "admin") return "admin";
  if (role === "hm") return "hm";
  if (role === "hr") return "hr";
  if (role === "hod") return "hk_hod";
  if (role === "supervisor") return "hk_supervisor";
  if (role === "fo_hod") return "fo_hod";
  if (role === "fo") return "fo_staff";
  if (role === "engineering") return "maint_hod";
  if (role === "accounts_hod") return "accounts_hod";
  if (role === "accounts_staff") return "accounts_staff";
  if (dept === "Front Office") return "fo_staff";
  if (dept === "Maintenance") return "maint_staff";
  return "hk_staff";
}


export interface StaffProfile {
  id?: string;
  role: RoleId;
  name: string;
  nickname?: string;
  title: string;
  shortLabel: string;
  phone: string;
  email: string;
  dept: DeptName;
}

export function displayName(p: { nickname?: string | null; name?: string | null }): string {
  const nick = (p.nickname || "").trim();
  return nick ? nick : String(p.name || "").trim();
}

// GR-106: registry so stored staff-name strings (legal names copied into OT/leave/HK records,
// notifications, audit details) render as the staff nickname everywhere.
type StaffNameRef = { id?: string | null; uid?: string | null; name?: string | null; nickname?: string | null };
const staffShownByUid = new Map<string, string>();
const staffShownByName = new Map<string, string>();
let staffLegalNamesLongestFirst: string[] = [];

export function registerStaffNames(list: ReadonlyArray<StaffNameRef> | null | undefined): void {
  if (!list) return;
  let changed = false;
  for (const p of list) {
    if (!p || !p.name) continue;
    const legal = String(p.name).trim();
    if (!legal) continue;
    const shown = displayName({ nickname: p.nickname, name: legal });
    const uid = String(p.uid || p.id || "");
    if (uid && staffShownByUid.get(uid) !== shown) { staffShownByUid.set(uid, shown); changed = true; }
    const key = legal.toLowerCase();
    // Only map a legal name when it belongs to exactly one shown name; never override with a conflicting mapping.
    if (!staffShownByName.has(key)) { staffShownByName.set(key, shown); changed = true; }
    const nk = String(p.nickname || "").trim().toLowerCase();
    if (nk && !staffShownByName.has(nk)) { staffShownByName.set(nk, String(p.nickname).trim()); changed = true; }
  }
  if (changed) {
    staffLegalNamesLongestFirst = [...staffShownByName.keys()]
      .filter((k) => (staffShownByName.get(k) || "").toLowerCase() !== k)
      .sort((a, b) => b.length - a.length);
  }
}

/** Nickname for a stored staff name string (or uid). Returns the input unchanged when unknown. */
export function shownStaffName(stored?: string | null, uid?: string | null): string {
  if (uid && staffShownByUid.has(String(uid))) return staffShownByUid.get(String(uid))!;
  const s = String(stored ?? "").trim();
  if (!s) return stored ?? "";
  const hit = staffShownByName.get(s.toLowerCase());
  return hit ?? s;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Replace any known staff legal full name inside free text (notifications, announcements, audit details) with the nickname. */
export function nicknameText(text?: string | null): string {
  let out = String(text ?? "");
  if (!out || staffLegalNamesLongestFirst.length === 0) return out;
  for (const legal of staffLegalNamesLongestFirst) {
    const shown = staffShownByName.get(legal);
    if (!shown) continue;
    const re = new RegExp("(^|[^A-Za-z])" + escapeRe(legal).replace(/ /g, "\\s+") + "(?=$|[^A-Za-z])", "gi");
    out = out.replace(re, (_m, pre) => pre + shown);
  }
  return out;
}

const MANAGER_ASSIGNABLE_ROLES = new Set(["hk_hod", "fo_hod", "maint_hod", "accounts_hod", "hr", "hm", "admin", "superuser"]);

/** GR-106: subtitle for a user. Managers show assigned role labels joined by " + "; others show department. */
export function userRoleSubtitle(
  p: { role?: string; dept?: string; assignedRoles?: readonly string[] },
  deptFallback?: string,
): string {
  const roles = p.assignedRoles && p.assignedRoles.length > 0
    ? [...p.assignedRoles]
    : [roleIdToDefaultAssignableRole((p.role || "staff") as RoleId | "other", p.dept as DeptName | undefined)];
  const dept = deptFallback ?? p.dept ?? "";
  if (!roles.some((r) => MANAGER_ASSIGNABLE_ROLES.has(r))) return dept;
  const labels = roles.map((r) => getAssignableRoleMeta(r as AssignableRole).label);
  return labels.join(" + ");
}

export type RoomType = "Standard" | "Superior" | "Deluxe" | "Triple" | "Family" | "Suite";
export type RoomKind = "Checkout" | "Stayover";
export type RoomPriority = "Early Check-in" | "VIP" | "Urgent" | "Normal";
export type RoomStatus =
  | "Refused"
  | "Dirty"
  | "Cleaning"
  | "Ready for Inspection"
  | "Released"
  | "DND"
  | "Blocked";

export interface FixtureCheckItem {
  id: string;
  name: string;
  expected: number;
  qty: number;
  issue: null | "Broken" | "Missing";
  note: string;
  photo: boolean;
  photoUrl?: string;
  photoKey?: string;
  replacementStatus?: "pending_hk_approval" | "approved" | "replaced";
  replacementApprovedBy?: string;
  replacementApprovedAt?: string;
  maintTicketId?: string;
}

export type LinenKey = "Bedsheet T" | "Bedsheet Q" | "Duvet T" | "Duvet Q" | "P.case" | "B.towel" | "B.mat";
export type AmenityKey =
  | "Coffee" | "Sugar" | "Tea" | "Creamer" | "Stirrer"
  | "Soap" | "Bath gel" | "Shampoo" | "Tissue roll" | "Plastic bag (blue)" | "Plastic bag (white)";

export interface AdhocItem {
  item: string;
  qty?: number;
  deliveredBy?: string;
  at?: string;
  deliveredAt?: string;
  retrieved?: boolean;
  retrievedBy?: string;
  status?: "pending" | "retrieved" | "missing_damaged";
  missingNote?: string;
  missingBy?: string;
  missingAt?: string;
}

export interface RoomItem {
  id: string;
  number: string;
  floor: number;
  type: RoomType;
  kind: RoomKind;
  priority: RoomPriority;
  guestRequestStayover?: boolean;
  status: RoomStatus;
  assignedTo: string;
  startedAt?: string;
  startedAtIso?: string;
  completedAtIso?: string;
  expectedFinishAt?: string;
  expectedFinishAtIso?: string;
  expectedDurationMin?: number;
  remainingMin?: number;
  assignedToUid?: string;
  taskId?: string;
  occupancyStatus?: string;
  checkoutTarget?: boolean;
  finishedAt?: string;
  finishedBy?: string;
  inspectedAt?: string;
  inspectedBy?: string;
  waitingMin?: number;
  nextArrival?: string;
  reopenReason?: string;
  beforePhoto: boolean;
  afterPhoto: boolean;
  beforePhotos?: Record<string, { at: string; dataUrl?: string; attachmentKey?: string }>;
  afterPhotos?: Record<string, { at: string; dataUrl?: string; attachmentKey?: string }>;
  amenitiesChecked: boolean;
  fixtures: FixtureCheckItem[];
  stained: Record<LinenKey, number>;
  extraBed?: boolean;
  extraBedBy?: string;
  extraBedAt?: string;
  extraBedStatus?: "pending_add" | "in_room" | "pending_remove" | "returned";
  extraBedAssignedAttendant?: string;
  extraBedReturnAt?: string;
  waitingCheckout?: boolean;
  extraRoom?: boolean;
  adhocItems?: AdhocItem[];
  refusedBy?: string;
  refusedAt?: string;
  occupiedEzee?: boolean;
  unpreparedWarn?: boolean;
  stockDeducted?: boolean;
  deductedAt?: string;
  cleaningChecklistType?: "VD" | "FMK" | "MK" | "REFILL";
  cleaningTypeSetBy?: string;
  extraBedTiming?: "pre_checkin" | "post_checkin";
  extraBedSetupPhoto?: boolean;
  extraBedSetupPhotoUrl?: string;
  extraBedSetupPhotoKey?: string;
  cleaningJobId?: string;
  stayId?: string;
  guestName?: string;
  folioNo?: string;
  reservationNo?: string;
  checkIn?: string;
  checkOut?: string;
  adults?: number;
  children?: number;
  guestRemarks?: string;
  departedGuestName?: string;
  pmsRoomType?: string;
  stayKind?: string;
  pmsDirtyReason?: string;
  pmsBlocked?: boolean;
  pmsBlockedBy?: string;
  pmsBlockedAt?: string;
  pmsBlockReason?: string;
  nextCheckOut?: string;
  dispatchReason?: string;
  queuedAt?: string;
  pmsSyncedAt?: string;
}

export interface ServiceRequestTask {
  id: string;
  room: string;
  type: "MK" | "FMK" | "REFILL" | "Stayover";
  requestedBy: string;
  requestedAt: string;
  status: "Pending" | "In Progress" | "Done";
  note?: string;
}

export interface LinenVendorClaim {
  id: string;
  type: "Missing" | "Damaged" | "Rewash" | "Quality";
  item: string;
  qty: number;
  note: string;
  status: "Open" | "Resolved";
  createdAt: string;
  by: string;
}

export interface HkAttendant {
  uid: string;
  name: string;
  nickname?: string;
  clockedIn: boolean;
  status: "Available" | "Busy" | "Not Clocked In" | "Night Shift" | "Shift Ended" | "Emergency Leave";
  currentFloor?: number;
  night?: boolean;
  /** Server role / department, used to keep Superusers and non-HK staff out of HK assignment. */
  role?: string;
  department?: string;
}

export type PciCategory = "Furniture" | "Fixtures" | "Linen" | "Others";

export interface PciRequest {
  id: string;

  room: string;
  requestedBy: string;
  requestedAt: string;
  status: string;
  inspector?: string;
  startedAt?: string;
  inspectedAt?: string;
  waitMin?: number;
  inspectedBy?: string;
  category?: PciCategory;
  comment?: string;
  photo?: boolean;
  photoUrl?: string;
  photoKey?: string;
  roomPrepared?: boolean;
  foResolution?: string;
  foDecision?: string;
  foAckBy?: string;
  foAckAt?: string;
  fixMode?: "Repair (Maintenance)" | "Replace (HK)";
  fixBy?: string;
  fixAt?: string;
  replacedItem?: string;
  roomReleased?: boolean;
  roomReleasedBy?: string;
  roomReleasedAt?: string;
  releasedWithUnpreparedWarn?: boolean;
  closedBy?: string;
  closedAt?: string;
  items?: { category: PciCategory; note: string; amount?: number }[];
  notes?: string;
}

export interface DutyTask {
  id: string;
  name: string;
  title?: string;
  area: string;
  assignedTo: string;
  assignedBy: string;
  schedule: "Daily" | "Weekly" | "Specific days" | string;
  days?: string[];
  roleGroup: string;
  steps: string[];
  afterLabel?: string;
  started: boolean;
  startedAt?: string;
  beforePhoto: boolean;
  beforePhotoUrl?: string;
  beforePhotoKey?: string;
  doneSteps: number[];
  afterPhoto: boolean;
  afterPhotoUrl?: string;
  afterPhotoKey?: string;
  ended: boolean;
  endedAt?: string;
  durationMin?: number;
  note?: string;
}

export interface NightJdTask {
  id: string;
  title: string;
  schedule: string;
  needsCount?: boolean;
  countValue?: number;
  done: boolean;
  doneBy?: string;
  doneAt?: string;
  status?: "not_done" | "started" | "done";
  startedBy?: string;
  startedAt?: string;
}

export interface ExternalBatchItem {
  name: string;
  sent: number;
  returned: number;
  missing: number;
}

export interface ExternalBatchClaim {
  id: string;
  type?: "Missing" | "Damaged" | "Rewash" | "Quality" | string;
  item: string;
  qty: number;
  amount?: number;
  status: string;
  note?: string;
  createdAt?: string;
  by?: string;
}

export interface ExternalBatch {
  id: string;
  batchNo: string;
  kind: "Normal" | "Stain" | string;
  sentAt: string;
  sentBy: string;
  expectedReturn: string;
  contractor: string;
  status: "Out" | "Partial Return" | "Returned" | "Closed" | string;
  items: ExternalBatchItem[];
  note?: string;
  manifestSignedBy?: string;
  manifestSignedAt?: string;
  deliverySignedBy?: string;
  deliverySignedAt?: string;
  invoiceRatePerPiece?: number;
  invoiceRef?: string;
  invoiceBilled?: number;
  invoiceMatched?: boolean;
  claims?: ExternalBatchClaim[];
  passedToClean?: boolean;
  passedToCleanBy?: string;
  passedToCleanAt?: string;
}

export interface FixtureIncident {
  id: string;
  room: string;
  item: string;
  qty: number;
  issue: "Broken" | "Missing" | string;
  reportedBy: string;
  reportedAt: string;
  note: string;
  photo: boolean;
  status: string;
  foDecision?: "Pending" | "Deposit" | "Charge" | "Waived" | string;
  foDecidedBy?: string;
  foDecidedAt?: string;
  supApproved?: boolean;
  supApprovedBy?: string;
  supApprovedAt?: string;
  assignedAttendant?: string;
  damagedPhoto?: boolean;
  damagedPhotoUrl?: string;
  damagedPhotoKey?: string;
  replacementPhoto?: boolean;
  replacementPhotoUrl?: string;
  replacementPhotoKey?: string;
  attendantReplaced?: boolean;
  damagedReturned?: boolean;
  endShiftDisposition?: string;
  endShiftApprovedBy?: string;
  linkedMaintId?: string;
}

export interface RequestTicket {
  id: string;
  kind: "guest" | "staff";
  room: string;
  title: string;
  detail: string;
  urgent: boolean;
  reminder10m: boolean;
  createdBy: string;
  createdAt: string;
  status: "Open" | "In Progress" | "Done" | string;
  handledBy?: string;
  focItem?: string;
  focQty?: number;
  focStatus?: "within" | "fo_pending" | "fo_approved" | "fo_charged" | "fo_denied" | string;
  focUsed?: string;
  focDecidedBy?: string;
  focDecidedAt?: string;
  slaStartedAt?: string;
  foReleased?: boolean;
  foReleasedBy?: string;
  foChargeAmount?: number;
}

export type MaintCategory = "Plumbing" | "Electrical" | "Aircond" | "Furniture" | "Fixtures" | "Other" | string;

export interface MaintenanceTicket {
  id: string;
  room: string;
  category: MaintCategory;
  title: string;
  issue?: string;
  priority?: string;
  reportedBy: string;
  reportedAt: string;
  status: "Open" | "In Progress" | "Done" | "Completed" | string;
  assignedTo?: string;
  assignedAt?: string;
  startedMs?: number;
  completedBy?: string;
  completedAt?: string;
  linkedBlockId?: string;
  linkedFixtureId?: string;
  unblockPrompted?: boolean;
  reportedDate?: string;
  completedDate?: string;
  durationMin?: number;
  waitMin?: number;
  repairMin?: number;
  closePhoto?: boolean;
  closePhotoName?: string;
  closePhotoUrl?: string;
  closePhotoKey?: string;
  occupiedEzee?: boolean;
  isRounds?: boolean;
  photoUrl?: string;
  photoKey?: string;
  vendorHold?: boolean;
  vendorName?: string;
  vendorNote?: string;
  approval?: "Pending" | "Approved" | string;
  approvedBy?: string;
  approvedAt?: string;
  approvedDate?: string;
  redoBy?: string;
  redoAt?: string;
  redoNote?: string;
  redoCount?: number;
}

export interface BlockRequest {
  id: string;
  room: string;
  action: "Block" | "Unblock";
  reason: string;
  requestedBy: string;
  requestedById?: string;
  department?: string;
  requestedAt: string;
  photo?: string;
  status: "Requested" | "Done in PMS";
}

export interface LostFoundItem {
  id: string;
  room: string;
  item: string;
  foundBy: string;
  foundAt: string;
  location: string;
  photo: boolean;
  photoUrl?: string;
  photoKey?: string;
  status: "Stored" | "Claimed by Guest" | string;
  handledBy?: string;
  guestName?: string;
  guestId?: string;
  claimantName?: string;
  claimantIdNo?: string;
  authorizedBy?: string;
  handoverPhoto?: boolean;
  handoverPhotoName?: string;
  handoverPhotoUrl?: string;
  handoverPhotoKey?: string;
  claimedAt?: string;
}

export interface MaintInventoryItem {
  id: string;
  name: string;
  category: string;
  stock: number;
  reorderAt: number;
  unit: string;
}

export interface MaintPurchaseRequest {
  id: string;
  item: string;
  qty: number;
  unit?: string;
  estCost?: number;
  urgency?: string;
  reason?: string;
  note?: string;
  requestedBy: string;
  requestedAt: string;
  status: "Pending" | "Pending Manager" | "Approved" | "Rejected" | "Ordered" | "Received" | string;
  decidedBy?: string;
  decidedAt?: string;
  decisionNote?: string;
  approvedBy?: string;
  approvedAt?: string;
}

export interface PmTask {
  id: string;
  title: string;
  area: string;
  schedule: string;
  frequency?: string;
  nextDue?: string;
  assignedTo?: string;
  checklist: string[];
  doneChecks: number[];
  photoProof?: boolean;
  photoProofUrl?: string;
  photoProofKey?: string;
  status: "Due" | "In Progress" | "Done" | string;
  lastDone?: string;
  lastDoneBy?: string;
  completedBy?: string;
  completedAt?: string;
  note?: string;
}

export interface AppSettings {
  stayoverSchedule: "daily" | "on_request";
  defaultStayoverCleaningType: "MK" | "FMK";
  cleaningTypeItems: Record<string, string[]>;
  maxRoomsPerAttendant: number;
  inspectionSupervisor: string;
  autoCarryForward: boolean;
  rosterAlarm9pm: boolean;
  rosterAlarm10pm: boolean;
  rosterStatus: "confirmed" | "alarm9pm" | "alarm10pm";
  sitiHasOtherDuties: boolean;
}

export interface ShiftHkStaff {
  uid: string;
  name: string;
  role: string;
  department?: string;
  shiftCode: string;
  dayType: string;
  onShift: boolean;
}

export interface HkShiftInfo {
  date: string;
  rosterPublished: boolean;
  staff: ShiftHkStaff[];
}

/** Roles the signed-in person is acting as: the selected workspace role, otherwise every assigned role. */
export function effectiveAssignableRoles(
  assigned: readonly AssignableRole[],
  activeWorkspace: "personal" | AssignableRole,
): AssignableRole[] {
  // M054: Reject any selected workspace missing from the current assigned role list
  if (activeWorkspace !== "personal") return assigned.includes(activeWorkspace) ? [activeWorkspace] : [...assigned];
  return [...assigned];
}

const MAINT_INVENTORY_VIEW_ROLES: readonly AssignableRole[] = [
  "maint_staff", "maint_supervisor", "maint_hod", "accounts_staff", "accounts_hod", "hm", "admin", "superuser",
];
const MAINT_TEAM_VIEW_ROLES: readonly AssignableRole[] = [
  "maint_staff", "maint_supervisor", "maint_hod", "hm", "admin", "superuser",
];
const HK_INVENTORY_VIEW_ROLES: readonly AssignableRole[] = [
  "hk_supervisor", "hk_hod", "accounts_staff", "accounts_hod", "hm", "admin", "superuser",
];

export function canViewMaintenanceInventory(roles: readonly AssignableRole[]): boolean {
  return roles.some((r) => MAINT_INVENTORY_VIEW_ROLES.includes(r));
}
export function canViewMaintenanceTeamTools(roles: readonly AssignableRole[]): boolean {
  return roles.some((r) => MAINT_TEAM_VIEW_ROLES.includes(r));
}
export function canViewHousekeepingInventory(roles: readonly AssignableRole[]): boolean {
  return roles.some((r) => HK_INVENTORY_VIEW_ROLES.includes(r));
}
