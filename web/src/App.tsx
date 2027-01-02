import { floorTopUpAccessOf, isAssignedTo, isFloorTopUpAlert, isHkAssignableStaff } from "./allocation";
import { createRoot } from "react-dom/client";
import { APP_CSS } from "./styles";
import React, { useEffect, useRef, useState } from "react";
import { AppState, LINEN_KEYS, AMENITY_KEYS, ROLE_ORDER, STAFF_PROFILES, createInitialState } from "./data";
import {
  AssignableRole,
  RoleId,
  ScreenId,
  StaffProfile,
  assignableRoleToRoleId,
  displayName,
  registerStaffNames,
  shownStaffName,
  nicknameText,
  userRoleSubtitle,
  getAssignableRoleMeta,
  roleIdToDefaultAssignableRole,
  effectiveAssignableRoles,
  canViewMaintenanceInventory,
  canViewMaintenanceTeamTools,
  canViewHousekeepingInventory,
} from "./types";
import { Icon } from "./icons";
import { RoomsAndInspectionScreen } from "./screens/RoomsAndInspection";
import { LaundryScreen, NightPrepScreen } from "./screens/LaundryAndNight";
import { PciScreen, NextReadyRoomScreen } from "./screens/PciAndFo";
import { ExtraBedsScreen } from "./screens/ExtraBedsScreen";
import {
  LinenInventoryScreen,
  AmenitiesInventoryScreen,
  RoomFixturesScreen,
  RequestsScreen,
  MaintenanceScreen,
  MaintSubView,
  MAINT_VIEW_META,
  BlockUnblockScreen,
  LostFoundScreen,
} from "./screens/OpsAndSettings";
import { ShiftBuilderScreen, OtherDutiesScreen } from "./screens/ShiftAndDuties";
import {
  StaffAppState,
  BASE_LANGS,
  createStaffAppState,
  staffIdForRole,
  isNotifReadBy,
  markNotifReadBy,
  isEffectiveHm,
  isDeptHod,
  canViewAuditLog,
  hasManagerViewToggle,
  nowShortTime,
  klMonthLockPeriod,
  klDateOffset,
  effectiveRosterToClient,
  applyCutoffSettings,
  cutoffSettingsFromUnknown,
} from "./staffData";
import { DEFAULT_OT_CUTOFF, DEFAULT_SALARY_CUTOFF, payrollMonthForDate } from "./payrollCutoff";
import { AttendanceHub, ClockCard, executeShiftClockIn } from "./screens/AttendanceScreens";
import { LeaveModuleScreen } from "./screens/LeaveModuleScreen";
import { splitFromBalances } from "./leaveAdmin";
import { AdminSettingsWizard } from "./screens/AdminSettingsWizard";
import {
  apiAcceptInvite,
  apiChangePassword,
  apiGetMonthlyReport,
  apiGetRegisterReport,
  apiListLinenBatches,
  apiListLostFound,
  bumpAuthGeneration,
  getAuthGeneration,
  apiCompletePasswordReset,
  apiCreateOt,
  apiDecideLeave,
  serverLeaveApproval,
  SERVER_LEAVE_TYPES,
  apiDecideOt,
  apiExportBackup,
  apiGetHkShiftStaff,
  apiListRoomBlocks,
  apiListPci,
  apiGetOccupancyForecast,
  apiGetHkWorkflow,
  apiGetEffectiveRoster,
  apiListHolidays,
  apiListShifts,
  type EffectiveRosterDay,
  type ServerShift,
  apiGetLeaveBalances,
  apiMarkNotificationRead,
  apiGetOperationalHoursReport,
  apiGetTodayAttendance,
  apiListAnnouncements,
  apiListLeave,
  apiDeleteUser,
  apiGetSettings,
  apiImpersonate,
  apiListMaintenanceInventory,
  apiListNotifications,
  apiListOt,
  apiListRooms,
  apiListUsers,
  apiLogin,
  apiLogout,
  apiMe,
  apiStopImpersonate,
  apiSetUserActive,
  apiSyncOp,
  clearStoredToken,
  defaultAssignableRoleForServerUser,
  isLiveServerMode,
  mapServerDeptToDeptName,
  mapServerUserToRoleId,
  type ImpersonationState,
  type ServerUser,
} from "./apiClient";
import { ReportsHubScreen, AuditLogScreen } from "./screens/ReportsAndAuditScreens";
import { FullInventoryScreen } from "./screens/IntegratedScreens";
import { MyHolidaysScreen, AnnouncementsAndBirthdaysScreen } from "./screens/V33ParityScreens";
import { SHOW_PUBLIC_HOLIDAYS_UI } from "./uiFlags";
import { tr, tx, setUiLang } from "./i18nV33";
import { applyLiveWorkflow, mapLiveRooms, NIGHT_CHECKLIST_DEFAULT, DEFAULT_PUBLIC_DUTIES, type EzeeSnapshot } from "./liveAdapter";
import { isActivePci, mapBlockRequest, mapPciList } from "./roomRequests";
import { emptyFloorStores, topUpFloorStore } from "./hkWorkflowCore";
import { refreshLiveHousekeeping } from "./hkLive";
import { autoDispatch, moveMainStore } from "./allocation";
import { EndShiftCheck, selfAttendant } from "./screens/FloorStores";
import { extractAssignedRoomNumber, resolveRoomAlertRoute } from "./roomAlerts";
import { CameraSetupBanner } from "./components/CameraSetupBanner";
import { PhoneAlertsBanner } from "./components/PhoneAlertsBanner";
import { FloorTopUpScreen } from "./screens/FloorTopUpScreen";
import { OnDutyScreen } from "./screens/OnDutyScreen";
import {
  isIosInstallTarget,
  isStandaloneDisplay,
  markAfterPasswordSetup,
  readAfterPasswordSetup,
  readInstallDismissed,
  shouldShowInstallBanner,
  writeInstallDismissed,
  type BeforeInstallPromptEventLike,
} from "./pwaInstall";

interface TileDef {
  id: string;
  screen: ScreenId;
  title: string;
  desc: string;
  icon: Parameters<typeof Icon>[0]["name"];
  tone: "blue" | "green" | "amber" | "red" | "purple" | "slate";
  badge?: number;
  badgeTone?: "blue" | "amber";
  featured?: boolean;
  onOpen?: () => void;
}

const SCREEN_META: Record<ScreenId, { title: string; sub: string }> = {
  home: { title: "Home", sub: "MyCiti Hotel KL" },
  attendance: { title: "Attendance & Time", sub: "Shift details, duty calendar, overtime and performance" },
  leave: { title: "Leave Application and Status", sub: "" },
  rooms: { title: "Rooms & Cleaning", sub: "Assigned rooms, Ad-Hoc Checkout Retrieval & Photos" },
  inspection: { title: "Supervisor Inspection", sub: "Inspect rooms & release to Front Office" },
  laundry: { title: "Laundry & Amenities", sub: "Floor Linen Stores, Linen Flow & Shift Checks" },
  night_prep: { title: "Night Preparations", sub: "Floor 1–8 Linen Store preparation & Night HK duties" },
  pci: { title: "Pre-Checkout Inspection (PCI)", sub: "Rooms waiting for or under inspection" },
  next_ready: { title: "Next Ready Rooms", sub: "Released rooms ready for guest allocation" },
  linen_inv: { title: "Linen Inventory", sub: "Normal clean, stained & reorder alerts" },
  amenities_inv: { title: "Amenities Inventory", sub: "Store stock & reorder alerts" },
  full_inventory: { title: "Full Inventory", sub: "Linen, Amenities, Room Fixtures & Reorder Alerts" },
  fixtures: { title: "Room Fixtures", sub: "Kettle, mug & fixture checks" },
  guest_req: { title: "Guest Requests", sub: "FOC allowance check, FO release & completion" },
  staff_req: { title: "Staff Requests", sub: "Internal hotel requests" },
  maintenance: { title: "Maintenance", sub: "Wait & Repair timers, Close Photo, Approve / Redo" },
  block: { title: "Room Block / Unblock", sub: "Block and unblock requests & live PMS blocked rooms" },
  lost_found: { title: "Lost & Found", sub: "Guest items log & claim verification" },
  shift_builder: { title: "Shift Builder & Leave Advisor", sub: "Shift capacity, dynamic room dispatch & OT" },
  reports: { title: "Reports Hub", sub: "Attendance, HK Performance, CSV/PDF & Excel" },
  audit_log: { title: "Audit Log", sub: "Role & department-scoped immutable audit trail" },
  settings: { title: "Admin Settings", sub: "Admin Settings · Guided Setup" },
  other_duties: { title: "Other / Public Area Duties", sub: "Lobby, corridors & shift duties (clock-in required)" },
  alerts: { title: "Notifications & Alerts", sub: "Unified role & department-filtered inbox" },
  holidays: { title: "Malaysia National Holidays", sub: "Set by HR / Admin · same for every staff member" },
  extra_beds: { title: "Extra Beds", sub: "Post-check-in extra bed setup, inventory & retrieval" },
  floor_topup: { title: "Floor Linen Store Top-Up", sub: "Assigned linen store top-up" },
  announcements: { title: "Staff Announcement", sub: "" },
  on_duty: { title: "On Duty", sub: "Who is working, including OT" },
  more: { title: "More & Settings", sub: "Inventory, Reports, Audit, Language & Profile" },
  hr_home: { title: "HR Workspace", sub: "Leave, Entitlements & Reports" },
  admin_hub: { title: "Admin Settings", sub: "Admin Settings · Guided Setup" },
};

// Strip stale invite/reset auth params from the address bar so a refresh lands on Sign In.
function clearAuthUrlParams(): void {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    const isAuthPath = /\/(invite|reset)(\/|$)/i.test(url.pathname);
    const authKeys = ["invite", "reset", "token"];
    const hasAuthQuery = authKeys.some((k) => url.searchParams.has(k));
    if (!isAuthPath && !hasAuthQuery) return;
    for (const k of authKeys) url.searchParams.delete(k);
    const nextPath = isAuthPath && url.protocol !== "file:" ? "/" : url.pathname;
    const qs = url.searchParams.toString();
    window.history.replaceState(window.history.state, "", nextPath + (qs ? "?" + qs : "") + url.hash);
  } catch {
    // Ignore environments where the History API is unavailable.
  }
}

const zeroLinenRecord = (): AppState["discardBin"] =>
  Object.fromEntries(LINEN_KEYS.map((k) => [k, 0])) as AppState["discardBin"];
const zeroLinenInventory = (): AppState["linenInventory"] =>
  Object.fromEntries(LINEN_KEYS.map((k) => [k, { normal: 0, stained: 0, par: 0 }])) as AppState["linenInventory"];
const zeroAmenitiesInventory = (): AppState["amenitiesInventory"] =>
  Object.fromEntries(AMENITY_KEYS.map((k) => [k, { stock: 0, par: 0 }])) as AppState["amenitiesInventory"];


function mapShiftDepartment(dept: string): StaffAppState["adminCfg"]["shiftDefs"][number]["dept"] {
  if (dept === "Housekeeping" || dept === "Front Office" || dept === "Maintenance" || dept === "Accounts") return dept;
  return "Admin & Finance";
}

export function App(){
  const [role, setRole] = useState<RoleId>("attendant");
  const [activeWorkspace, setActiveWorkspace] = useState<"personal" | AssignableRole>("personal");
  const [screen, setScreen] = useState<ScreenId>("home");
  const [hub, setHub] = useState<"personal" | "housekeeping" | "maintenance" | "frontoffice">("personal");
  const [attTab, setAttTab] = useState<string>("clock");
  const [leaveInitTab, setLeaveInitTab] = useState<"apply" | "approvals" | "el" | "entitlements" | undefined>(undefined);
  const [elTarget, setElTarget] = useState<string | undefined>(undefined);
  const [maintView, setMaintView] = useState<MaintSubView>("all_open");
  const [endWizardOpen, setEndWizardOpen] = useState(false);
  const [focusRoomNumber, setFocusRoomNumber] = useState<string | null>(null);
  const seenTopUpSig = useRef<string>("");

  const [state, setState] = useState<AppState>(() => {
    const base = createInitialState();
    return isLiveServerMode()
      ? {
          ...base,
          rooms: [],
          hkAttendants: [],
          floorStores: emptyFloorStores(),
          soiledHolding: { dirty: {}, stained: {} },
          hkWorkflowLive: undefined,
          pciRequests: [],
          otherDuties: DEFAULT_PUBLIC_DUTIES.map((d) => ({ ...d })),
          nightJd: NIGHT_CHECKLIST_DEFAULT.map((x) => ({ ...x })),
          externalBatches: [],
          fixtureIncidents: [],
          requests: [],
          discardBin: zeroLinenRecord(),
          extraPillowStock: 0,
          extraBedTotal: 0,
          linenInventory: zeroLinenInventory(),
          amenitiesInventory: zeroAmenitiesInventory(),
          fixtureInventory: {},
          blockRequests: [],
          maintenance: [],
          lostFound: [],
          maintInventory: [],
          maintPurchaseRequests: [],
          pmTasks: [],
          serviceTasks: [],
          settings: { ...base.settings, inspectionSupervisor: "", sitiHasOtherDuties: false },
          hkShiftInfo: undefined,
        }
      : base;
  });
  const [sa, setSa] = useState<StaffAppState>(() => {
    const base = createStaffAppState();
    return isLiveServerMode()
      ? {
          ...base,
          people: [],
          entitlements: [],
          dailyLedger: [],
          leaves: [],
          ots: [],
          roster: {},
          auditLogs: [],
          offlineQueue: [],
          notifs: [],
          emergencyLeave: [],
          auditExports: [],
          announcements: [],
          staffInvites: [],
          clockFailures: [],
          movedHolidays: [],
          holidayCalendars: [],
          salaryCutoff: { ...DEFAULT_SALARY_CUTOFF },
          otCutoff: { ...DEFAULT_OT_CUTOFF },
          monthLock: { ...base.monthLock, ...klMonthLockPeriod(klDateOffset(0), DEFAULT_SALARY_CUTOFF, DEFAULT_OT_CUTOFF) },
          adminCfg: {
            ...base.adminCfg,
            anywhereExemptions: [],
            shiftDefs: [],
            publicHolidays: [],
            roomTypes: [],
            hkItems: [],
            d31Duties: [],
            focRules: [],
          },
        }
      : base;
  });
  const [lang, setLang] = useState<string>("en");
  setUiLang(lang);
  const [online, setOnline] = useState(() => (!isLiveServerMode() ? true : typeof navigator !== "undefined" ? navigator.onLine : true));
  useEffect(() => {
    if (!isLiveServerMode() || typeof window === "undefined") return;
    const onUp = () => setOnline(true);
    const onDown = () => setOnline(false);
    window.addEventListener("online", onUp);
    window.addEventListener("offline", onDown);
    return () => {
      window.removeEventListener("online", onUp);
      window.removeEventListener("offline", onDown);
    };
  }, []);
  const [phoneFrame, setPhoneFrame] = useState(false);
  const liveMode = isLiveServerMode();
  const initialAuthView = (() => {
    if (typeof window === "undefined") return "login" as const;
    const p = window.location.pathname || "";
    const qs = new URLSearchParams(window.location.search || "");
    if (p.includes("/invite") || qs.get("invite")) return "invite" as const;
    if (p.includes("/reset") || qs.get("reset")) return "reset" as const;
    return "login" as const;
  })();
  const initialUrlToken = (() => {
    if (typeof window === "undefined") return "";
    const qs = new URLSearchParams(window.location.search || "");
    return qs.get("token") || qs.get("invite") || qs.get("reset") || "";
  })();

  const [signedOut, setSignedOut] = useState<boolean>(() => liveMode || initialAuthView !== "login");
  const [authView, setAuthView] = useState<"login" | "invite" | "reset">(initialAuthView);
  const [loginMobile, setLoginMobile] = useState("");
  const [loginPin, setLoginPin] = useState("");
  const [loginError, setLoginError] = useState("");
  const [authSuccess, setAuthSuccess] = useState("");
  const [firstLoginCurPw, setFirstLoginCurPw] = useState("");
  const [firstLoginNewPw, setFirstLoginNewPw] = useState("");
  const [firstLoginConfirmPw, setFirstLoginConfirmPw] = useState("");
  const [firstLoginErr, setFirstLoginErr] = useState("");
  const [firstLoginBusy, setFirstLoginBusy] = useState(false);
  const [inviteToken, setInviteToken] = useState(initialAuthView === "invite" ? initialUrlToken : "");
  const [resetToken, setResetToken] = useState(initialAuthView === "reset" ? initialUrlToken : "");
  const [newPassword, setNewPassword] = useState("");
  const deferredInstallPromptRef = useRef<BeforeInstallPromptEventLike | null>(null);
  const [installPromptReady, setInstallPromptReady] = useState(false);
  const [installDismissed, setInstallDismissed] = useState(() => readInstallDismissed());
  const [installStandalone, setInstallStandalone] = useState(() => isStandaloneDisplay());
  const [afterPasswordSetup, setAfterPasswordSetup] = useState(() => readAfterPasswordSetup());
  const fromInviteOrReset = initialAuthView === "invite" || initialAuthView === "reset" || authView === "invite" || authView === "reset";
  const [loggedInStaffId, setLoggedInStaffId] = useState<string | null>(null);
  const [liveUser, setLiveUser] = useState<ServerUser | null>(null);
  const [impersonating, setImpersonating] = useState<ImpersonationState>({ active: false });
  const [impersonationUsers, setImpersonationUsers] = useState<ServerUser[]>([]);
  // GR-106: keep the nickname registry current before any child screen renders.
  registerStaffNames(sa.people);
  registerStaffNames(impersonationUsers);
  registerStaffNames(state.hkAttendants);
  registerStaffNames(state.hkShiftInfo?.staff);
  const [previewOriginalRole, setPreviewOriginalRole] = useState<RoleId | null>(null);
  const [viewAsOpen, setViewAsOpen] = useState(false);

  const hydrateLiveWorkspace = async (user: ServerUser, impState?: ImpersonationState) => {
    if (!isLiveServerMode()) return;
    if (user.mustChangePassword) return; // M047: Wait until mandatory password change completes
    const myGen = getAuthGeneration();
    const mappedRole = mapServerUserToRoleId(user);
    const canListNonStaff = user.role === "superuser" || user.role === "admin";
    const isRealSu = user.role === "superuser" || (Boolean(impState?.active) && impState?.originalUser?.role === "superuser");

    const [invRes, attRes, roomsRes, settingsRes, usersRes, impUsersRes, otRes, lvRes, rosterRes, notifRes, annRes, balRes, hkShiftRes, shiftsRes, holidaysRes, blocksRes, pciRes, forecastRes] = await Promise.allSettled([
      apiListMaintenanceInventory(),
      apiGetTodayAttendance(),
      apiListRooms(),
      apiGetSettings(),
      apiListUsers({ includeNonStaff: canListNonStaff }),
      isRealSu ? apiListUsers({ forImpersonation: true }) : Promise.resolve({ users: [] as ServerUser[] }),
      apiListOt(),
      apiListLeave(),
      apiGetEffectiveRoster(klDateOffset(0).slice(0, 7)),
      apiListNotifications(),
      apiListAnnouncements(),
      apiGetLeaveBalances(),
      apiGetHkShiftStaff(),
      apiListShifts(),
      apiListHolidays(),
      apiListRoomBlocks(),
      apiListPci(),
      apiGetOccupancyForecast(),
    ]);

    // M045: Discard stale hydration if user logged out, logged in, or switched impersonation while requests were in flight
    if (myGen !== getAuthGeneration()) return;
    const loadedCutoffsEarly = cutoffSettingsFromUnknown(settingsRes.status === "fulfilled" ? (settingsRes.value.settings || {}) : {});
    const payrollPeriodKey = payrollMonthForDate(klDateOffset(0), loadedCutoffsEarly.salaryCutoff).key;
    const [monthlyRes, registerRes] = await Promise.allSettled([
      apiGetMonthlyReport(payrollPeriodKey),
      apiGetRegisterReport(user.uid, payrollPeriodKey),
    ]);
    if (myGen !== getAuthGeneration()) return;
    if (monthlyRes.status !== "fulfilled") {
      console.error("hydrate.monthly_report_failed", monthlyRes.reason instanceof Error ? monthlyRes.reason.message : String(monthlyRes.reason));
    }
    if (registerRes.status !== "fulfilled") {
      console.error("hydrate.register_report_failed", registerRes.reason instanceof Error ? registerRes.reason.message : String(registerRes.reason));
    }
    if (impUsersRes.status === "fulfilled" && Array.isArray(impUsersRes.value.users)) {
      setImpersonationUsers(impUsersRes.value.users.filter((u) => u.active));
    }

    if (settingsRes.status !== "fulfilled") {
      console.error("hydrate.settings_failed", settingsRes.reason instanceof Error ? settingsRes.reason.message : String(settingsRes.reason));
    }
    const settingsObj = settingsRes.status === "fulfilled" ? (settingsRes.value.settings || {}) : {};
    const loadedCutoffs = cutoffSettingsFromUnknown(settingsObj);

    const ezeeSnap = settingsObj["ezee_guest_snapshot"] as EzeeSnapshot | undefined;
    const serverRooms = roomsRes.status === "fulfilled" && Array.isArray(roomsRes.value.rooms) ? roomsRes.value.rooms : null;
    const workflow = hkShiftRes.status === "fulfilled"
      ? hkShiftRes.value?.workflow
      : (await apiGetHkWorkflow().catch(() => undefined))?.workflow;
    const hydratedRooms = serverRooms ? mapLiveRooms(serverRooms, ezeeSnap, workflow) : null;

    const dbLinen = settingsObj["linen_inventory"] as Record<string, { normal: number; stained: number; par: number }> | undefined;
    const dbAmen = settingsObj["amenities_inventory"] as Record<string, { stock: number; par: number }> | undefined;
    const dbFix = settingsObj["fixture_inventory"] as Record<string, number> | undefined;

    const hkShiftInfo =
      hkShiftRes.status === "fulfilled" && hkShiftRes.value && Array.isArray(hkShiftRes.value.staff)
        ? hkShiftRes.value
        : undefined;
    const fallbackAttendants: AppState["hkAttendants"] = (hkShiftInfo?.staff ?? []).filter((st) => isHkAssignableStaff(st)).map((st) => ({ uid: st.uid, name: st.name, nickname: st.nickname, clockedIn: false, status: "Not Clocked In" as const, role: st.role, department: st.department }));

    const livePci = pciRes.status === "fulfilled" ? mapPciList(pciRes.value) : undefined;
    setState((prev) => ({
      ...applyLiveWorkflow({ ...prev, hkAttendants: fallbackAttendants, hkWorkflowLive: undefined }, workflow),
      ...(hydratedRooms ? { rooms: hydratedRooms } : {}),
      hkShiftInfo,
      ...(blocksRes.status === "fulfilled" && Array.isArray(blocksRes.value?.requests) ? { blockRequests: blocksRes.value.requests.map(mapBlockRequest) } : {}),
      ...(livePci ? { pciRequests: livePci } : {}),
      ...(forecastRes.status === "fulfilled" ? { occupancyForecast: forecastRes.value.forecast, occupancyForecastVersion: forecastRes.value.version } : {}),
      ...(invRes.status === "fulfilled" && Array.isArray(invRes.value.items)
        ? {
            maintInventory: invRes.value.items.map((it) => ({
              id: it.id,
              name: it.name,
              category: it.category,
              stock: it.quantity,
              unit: it.unit,
              reorderAt: it.min_stock,
            })),
          }
        : {}),
      linenInventory: { ...zeroLinenInventory(), ...(dbLinen && typeof dbLinen === "object" ? dbLinen : {}) } as AppState["linenInventory"],
      amenitiesInventory: { ...zeroAmenitiesInventory(), ...(dbAmen && typeof dbAmen === "object" ? dbAmen : {}) } as AppState["amenitiesInventory"],
      fixtureInventory: dbFix && typeof dbFix === "object" ? { ...dbFix } : {},
      extraPillowStock: dbFix && typeof dbFix["Extra pillow"] === "number" ? dbFix["Extra pillow"] : 0,
      extraBedTotal: dbFix && typeof dbFix["Extra bed (rollaway)"] === "number" ? dbFix["Extra bed (rollaway)"] : 0,
    }));

    const ledgerRaw = attRes.status === "fulfilled" ? attRes.value.ledger : null;
    const todayWorkDate = attRes.status === "fulfilled" && attRes.value?.workDate ? attRes.value.workDate : klDateOffset(0);
    const ledgerOpen = Boolean(ledgerRaw?.clock_in_time && !ledgerRaw?.clock_out_time);
    const ledger = ledgerRaw && (ledgerRaw.work_date === todayWorkDate || ledgerOpen) ? ledgerRaw : null;
    const mySplit = balRes.status === "fulfilled" ? splitFromBalances(user.uid, balRes.value) : undefined;
    const listedSelf = usersRes.status === "fulfilled" && Array.isArray(usersRes.value.users) ? usersRes.value.users.find((u) => u.uid === user.uid) : undefined;

    const mapServerUserToPerson = (su: ServerUser, isSelf: boolean) => {
      const rId = mapServerUserToRoleId(su);
      const dName = mapServerDeptToDeptName(su.department);
      const deptId = (
        dName === "Housekeeping"
          ? "housekeeping"
          : dName === "Front Office"
          ? "front-office"
          : dName === "Maintenance"
          ? "engineering"
          : dName === "Accounts"
          ? "accounts"
          : "admin-finance"
      ) as "housekeeping" | "front-office" | "engineering" | "accounts" | "admin-finance";
      return {
        id: su.uid,
        uid: su.uid,
        staffCode: su.staffCode || su.uid,
        name: su.name,
        nickname: (su.nickname || "").trim(),
        phone: su.mobile || "",
        email: su.email || "",
        role: rId,
        assignedRoles: su.roles && su.roles.length > 0 ? su.roles : undefined,
        dept: dName,
        departmentId: deptId,
        shift: "DAY 09:00–18:00",
        defaultShift: "DAY 09:00–18:00",
        defaultShiftCode: su.defaultShiftCode || "DAY",
        shiftType: "day" as const,
        anywhere: su.anywhere,
        canClaimOt: su.canClaimOt !== false,
        active: su.active,
        mustChangePassword: su.mustChangePassword,
        clockIn: isSelf ? (ledger?.clock_in_time || undefined) : undefined,
        clockOut: isSelf ? (ledger?.clock_out_time || undefined) : undefined,
        clockWorkDate: isSelf && ledger?.clock_in_time ? ledger.work_date : undefined,
        lateMin: isSelf ? (ledger?.late_minutes || 0) : 0,
        autoBreakMin: 60,
        status: (isSelf && ledger?.clock_in_time ? ((ledger?.late_minutes || 0) > 0 ? "Late" : "Present") : "Not in yet") as "Present" | "Late" | "Not in yet",
        alEntitlement: isSelf ? mySplit?.currentYear ?? listedSelf?.alEntitlement : su.alEntitlement,
        alCarryForward: isSelf ? mySplit?.carryForward ?? listedSelf?.alCarryForward : su.alCarryForward,
        alCarryForwardYear: su.alCarryForwardYear,
        alCarryForwardConfirmed: su.alCarryForwardConfirmed,
        gender: su.gender,
        attendanceStartsFrom: su.attendanceStartsFrom || undefined,
        birthday: su.birthdayMmdd || undefined,
        gpsFlagged: false,
        reviewRequired: false,
        mcEntitlement: su.mcEntitlement,
        hospEntitlement: su.hospEntitlement,
        maternityEntitlement: su.maternityEntitlement,
        paternityEntitlement: su.paternityEntitlement,
        compassionateEntitlement: su.compassionateEntitlement,
        marriageEntitlement: su.marriageEntitlement,
      };
    };

    const selfPerson = mapServerUserToPerson(user, true);
    const serverUsersList = usersRes.status === "fulfilled" && Array.isArray(usersRes.value.users) ? usersRes.value.users : [];
    const hydratedPeople = serverUsersList.length > 0
      ? serverUsersList.map((su) => (su.uid === user.uid ? selfPerson : mapServerUserToPerson(su, false)))
      : [selfPerson];
    if (!hydratedPeople.some((p) => p.id === user.uid)) {
      hydratedPeople.unshift(selfPerson);
    }

    const serverOts = otRes.status === "fulfilled" ? otRes.value.otRequests : [];
    const serverLeaves = lvRes.status === "fulfilled" ? lvRes.value.leaves : [];
    const serverNotifs = notifRes.status === "fulfilled" ? notifRes.value.notifications : [];
    const serverAnns = annRes.status === "fulfilled" ? annRes.value.announcements : [];
    const effective = rosterRes.status === "fulfilled" && rosterRes.value && Array.isArray(rosterRes.value.staff) ? rosterRes.value : null;
    const hydratedRoster: StaffAppState["roster"] = effective ? effectiveRosterToClient(effective.staff) : {};
    const effectiveByUid = new Map((effective?.staff || []).map((st) => [st.uid, st]));
    for (const person of hydratedPeople) {
      const st = effectiveByUid.get(person.id);
      if (!st) continue;
      (person as { shiftPattern?: string }).shiftPattern = st.pattern;
      if (st.defaultShiftCode) {
        person.defaultShiftCode = st.defaultShiftCode;
        const today = st.days.find((d) => d.date === klDateOffset(0));
        const code = today && today.shiftCode ? today.shiftCode : st.defaultShiftCode;
        const day = st.days.find((d) => d.shiftCode === code && d.shiftStart && d.shiftEnd);
        if (day) {
          person.defaultShift = code + " " + day.shiftStart + "–" + day.shiftEnd;
          person.shift = person.defaultShift;
          (person as { shiftType?: "day" | "night" }).shiftType = day.shiftEnd! < day.shiftStart! ? "night" : "day";
        }
      }
    }
    const monthlyLedgers = monthlyRes.status === "fulfilled" && Array.isArray(monthlyRes.value.ledgers) ? monthlyRes.value.ledgers : [];
    for (const person of hydratedPeople) {
      const todayLedger = monthlyLedgers.find((r) => String(r.uid || "") === person.id && String(r.work_date || "") === todayWorkDate)
        || (person.id === user.uid && ledger ? ledger as unknown as Record<string, unknown> : null);
      if (!todayLedger) {
        person.gpsFlagged = false;
        person.reviewRequired = false;
        continue;
      }
      person.gpsFlagged = Number(todayLedger.gps_flagged || 0) === 1 || todayLedger.gpsFlagged === true;
      person.reviewRequired = Number(todayLedger.review_required || 0) === 1 || todayLedger.reviewRequired === true;
      if (todayLedger.clock_in_time) {
        person.clockIn = String(todayLedger.clock_in_time);
        person.clockOut = todayLedger.clock_out_time ? String(todayLedger.clock_out_time) : person.clockOut;
        person.lateMin = Number(todayLedger.late_minutes || 0);
        person.status = person.lateMin > 0 ? "Late" : "Present";
      }
    }
    const liveHolidays = holidaysRes.status === "fulfilled" && Array.isArray(holidaysRes.value.holidays) ? holidaysRes.value.holidays : null;
    for (const uid of Object.keys(hydratedRoster)) {
      hydratedRoster[uid].sort((a, b) => a.date.localeCompare(b.date));
    }

    setSa((prev) => {
      const next = {
      ...prev,
      people: hydratedPeople,
      entitlements: hydratedPeople.map((p) => ({
        staffId: p.id,
        name: p.nickname || p.name,
        dept: p.dept,
        annualTotal: (p.alEntitlement ?? 14) + (p.alCarryForward ?? 0),
        annualCarryForward: p.alCarryForward ?? 0,
        annualUsed: p.id === user.uid && balRes.status === "fulfilled" ? balRes.value.al.used : 0,
        mcTotal: p.mcEntitlement ?? 14,
        mcUsed: 0,
        hospTotal: p.hospEntitlement ?? 60,
        hospUsed: 0,
        compTotal: p.compassionateEntitlement ?? 3,
        compUsed: 0,
        maternityTotal: p.maternityEntitlement ?? 98,
        maternityUsed: 0,
        paternityTotal: p.paternityEntitlement ?? 7,
        paternityUsed: 0,
        marriageTotal: p.marriageEntitlement ?? 3,
        marriageUsed: 0,
        replTotal: 0,
        replUsed: 0,
        unpaidUsed: 0,
      })),
      roster: effective ? hydratedRoster : prev.roster,
      effectiveRosterMonths: effective ? [effective.yearMonth] : prev.effectiveRosterMonths,
      regularShifts: attRes.status === "fulfilled" && attRes.value && Array.isArray(attRes.value.regularShifts)
        ? { uid: user.uid, date: attRes.value.workDate, shifts: attRes.value.regularShifts }
        : undefined,
      hotelWifi: (() => {
        const raw = settingsObj["hotel_wifi_ips"];
        const ips = Array.isArray(raw) ? raw.map(String) : [];
        const last = settingsObj["hotel_wifi_last_sync_at"];
        return {
          active: ips.length > 0 || (attRes.status === "fulfilled" && attRes.value?.hotelWifiActive === true),
          ips,
          lastSyncAt: typeof last === "string" ? last : null,
        };
      })(),
      viewerAssignedRoles: (user.roles && user.roles.length > 0 ? user.roles : [defaultAssignableRoleForServerUser(user)]) as string[],
      viewerCanActAsHm: Boolean(user.canActAsHm),
      myLeaveSplit: mySplit,
      laborLawLeave: settingsObj["labor_law_leave_entitlements"] as StaffAppState["laborLawLeave"] | undefined,
      hodAwayUids: Array.isArray(settingsObj["hod_away_uids"]) ? (settingsObj["hod_away_uids"] as unknown[]).map(String) : [],
      birthdayAnnouncementsEnabled: settingsObj["birthday_announcements_enabled"] !== false,
      v33Policy: {
        lateGraceMinutes: Number.isFinite(Number(settingsObj["late_grace_minutes"])) ? Number(settingsObj["late_grace_minutes"]) : prev.v33Policy.lateGraceMinutes,
        overdueMinutes: Number.isFinite(Number(settingsObj["overdue_minutes"])) ? Number(settingsObj["overdue_minutes"]) : prev.v33Policy.overdueMinutes,
        roundOtTo10: typeof settingsObj["round_ot_to_10"] === "boolean" ? Boolean(settingsObj["round_ot_to_10"]) : prev.v33Policy.roundOtTo10,
        warnOver12h: typeof settingsObj["warn_over_12h"] === "boolean" ? Boolean(settingsObj["warn_over_12h"]) : prev.v33Policy.warnOver12h,
        warnOver104Ot: typeof settingsObj["warn_over_104_ot"] === "boolean" ? Boolean(settingsObj["warn_over_104_ot"]) : prev.v33Policy.warnOver104Ot,
      },
      dailyLedger: (() => {
        const out: StaffAppState["dailyLedger"] = [];
        const monthlyObj = monthlyRes.status === "fulfilled" ? monthlyRes.value : null;
        const registerObj = registerRes.status === "fulfilled" ? registerRes.value : null;
        const mLedgers = [
          ...(monthlyObj && Array.isArray(monthlyObj.ledgers) ? monthlyObj.ledgers : []),
          ...(registerObj && Array.isArray(registerObj.ledgers) ? registerObj.ledgers : []),
          ...(registerObj && Array.isArray(registerObj.entries) ? registerObj.entries : []),
        ];
        const seenLedger = new Set<string>();
        for (const r of mLedgers) {
          const key = String(r.uid || "") + "|" + String(r.work_date || "");
          if (seenLedger.has(key)) continue;
          seenLedger.add(key);
          out.push({
            id: String(r.id || r.uid + "-" + r.work_date),
            staffId: String(r.uid || ""),
            date: String(r.work_date || ""),
            clockIn: r.clock_in_time ? String(r.clock_in_time) : undefined,
            clockOut: r.clock_out_time ? String(r.clock_out_time) : undefined,
            status: (Number(r.late_minutes || 0) > 0 ? "Late" : r.clock_in_time ? "Present" : "Absent") as "Present" | "Late" | "Absent",
            lateMin: Number(r.late_minutes || 0),
            workedMin: Math.round(Number(r.normal_shift_hours || 0) * 60),
            autoBreakMin: 60,
          });
        }
        if (ledger && !out.some((x) => x.staffId === user.uid && x.date === ledger.work_date)) {
          out.push({
            id: ledger.id,
            staffId: user.uid,
            date: ledger.work_date,
            clockIn: ledger.clock_in_time || undefined,
            clockOut: ledger.clock_out_time || undefined,
            status: (ledger.late_minutes > 0 ? "Late" : "Present") as "Present" | "Late",
            lateMin: ledger.late_minutes || 0,
            workedMin: Math.round((ledger.normal_shift_hours || 0) * 60),
            autoBreakMin: 60,
          });
        }
        return out;
      })(),
      ots: serverOts.map((o) => {
        const rawStatus = String(o.status || "pending_hod");
        const mappedStatus: StaffAppState["ots"][number]["status"] =
          rawStatus === "approved" || rawStatus === "auto_approved"
            ? "approved"
            : rawStatus === "rejected"
            ? "rejected"
            : rawStatus === "cancelled"
            ? "cancelled"
            : rawStatus === "pending_hod"
            ? "pending_hod"
            : "pending_manager";
        const workDate = String(o.work_date || "");
        const startTime = String(o.start_time || "00:00");
        const parsedStartMs = workDate && /^\d{4}-\d{2}-\d{2}$/.test(workDate) && /^\d{2}:\d{2}/.test(startTime)
          ? Date.parse(workDate + "T" + startTime.slice(0, 5) + ":00+08:00")
          : NaN;
        const rawCreatorRole = String(o.created_by_role || o.creator_role || (o.created_by && o.created_by !== o.uid ? "hod" : "staff"));
        const creatorRole = (["staff", "hod", "hm", "hr", "admin", "superuser"].includes(rawCreatorRole) ? rawCreatorRole : "staff") as "staff" | "hod" | "hm" | "hr" | "admin" | "superuser";
        const otSource: StaffAppState["ots"][number]["source"] = o.created_by && String(o.created_by) !== String(o.uid) ? "OT Tab" : "Staff Apply";
        return {
          id: String(o.id),
          staffId: String(o.uid),
          name: String(o.staff_name || user.name),
          dept: mapServerDeptToDeptName((o.department as ServerUser["department"]) || user.department),
          date: workDate,
          start: startTime,
          end: String(o.end_time || ""),
          hours: Math.round((Number(o.requested_minutes || 0) / 60) * 100) / 100,
          reason: String(o.reason || ""),
          source: otSource,
          otType: o.is_emergency ? "emergency" as const : "after" as const,
          replacesStaffId: o.replaces_uid ? String(o.replaces_uid) : undefined,
          replacesName: (() => { const rp = o.replaces_uid ? hydratedPeople.find((p) => p.id === String(o.replaces_uid)) : undefined; return rp ? displayName(rp) : undefined; })(),
          dayType: (String(o.day_type || "W") === "PH" ? "P" : String(o.day_type || "W") === "R" ? "R" : "W") as "W" | "R" | "P",
          rateMultiplier: Number(o.multiplier || 1.5),
          createdBy: String(o.created_by || o.staff_name || user.name),
          createdByRole: creatorRole,
          createdAtMs: Date.parse(String(o.created_at || "")) || Date.now(),
          startMs: Number.isFinite(parsedStartMs) ? parsedStartMs : Date.now(),
          hmAutoApproveAtMs: o.auto_approve_due_at ? Date.parse(String(o.auto_approve_due_at)) : null,
          hmAutoApproved: rawStatus === "auto_approved",
          hmAck: (rawStatus === "approved" ? "acknowledged" : rawStatus === "rejected" ? "rejected" : "pending") as "pending" | "acknowledged" | "rejected" | null,
          status: mappedStatus,
          otClockIn: o.ot_clock_in_time ? String(o.ot_clock_in_time) : undefined,
          otClockOut: o.ot_clock_out_time ? String(o.ot_clock_out_time) : undefined,
          registerVoid: (() => {
            try {
              const flags = JSON.parse(String(o.ot_flags_json || "[]"));
              return Array.isArray(flags) && flags.map(String).includes("register_void");
            } catch (err) {
              console.error("hydrate.ot_flags_parse_failed", err instanceof Error ? err.message : String(err));
              return false;
            }
          })(),
          voidReason: o.cancel_reason ? String(o.cancel_reason) : undefined,
          needsPostMidnightEndTime: Number(o.needs_post_midnight_end_time || 0) === 1,
        };
      }),
      leaves: serverLeaves.map((l) => {
        const matchedPerson = hydratedPeople.find((p) => p.id === String(l.uid));
        return {
          id: String(l.id),
          staffId: String(l.uid),
          name: String(l.staff_name || matchedPerson?.name || user.name),
          dept: mapServerDeptToDeptName((l.department as ServerUser["department"]) || user.department),
          type: SERVER_LEAVE_TYPES[String(l.leave_type)] || "Annual",
          from: String(l.start_date),
          to: String(l.end_date),
          halfDay: (l.half_day === "AM" ? "AM Half-Day" : l.half_day === "PM" ? "PM Half-Day" : "Full Day") as "Full Day" | "AM Half-Day" | "PM Half-Day",
          days: Number(l.days || 1),
          reason: String(l.reason || ""),
          isBackdated: Number(l.is_backdated || 0) === 1,
          ...serverLeaveApproval(l),
        };
      }),
      notifs: serverNotifs.map((n) => {
        const refType = String(n.ref_type || n.kind || "");
        const target: ScreenId =
          refType.includes("leave")
            ? "leave"
            : refType.includes("ot")
            ? "attendance"
            : refType.includes("guest")
            ? "guest_req"
            : refType.includes("maint")
            ? "maintenance"
            : refType.includes("ann") || refType.includes("birthday")
            ? "announcements"
            : refType.includes("floor") || /linen top-up/i.test(String(n.title || "") + " " + String(n.body || ""))
            ? "floor_topup"
            : refType.includes("room") || /^Room\s+\S+\s+assigned to you$/i.test(String(n.title || ""))
            ? "rooms"
            : "alerts";
        const tone: "red" | "amber" | "blue" | "green" =
          refType.includes("maint") || refType.includes("guest")
            ? "red"
            : refType.includes("leave") || refType.includes("ot")
            ? "amber"
            : "blue";
        const rawDept = String(n.department || "");
        const dept: StaffAppState["notifs"][number]["dept"] =
          rawDept === "Housekeeping" || rawDept === "Front Office" || rawDept === "Maintenance"
            ? rawDept
            : rawDept === "HR" || rawDept === "Management"
            ? "Admin & Finance"
            : "All";
        const createdMs = Date.parse(String(n.created_at || ""));
        const atLabel = Number.isFinite(createdMs)
          ? new Date(createdMs).toLocaleTimeString("en-MY", { timeZone: "Asia/Kuala_Lumpur", hour: "numeric", minute: "2-digit", hour12: true })
          : String(n.created_at || "");
        return {
          id: String(n.id),
          title: String(n.title || ""),
          sub: String(n.body || ""),
          dept,
          target,
          attTab: refType.includes("ot") ? "ot" : undefined,
          tone,
          at: atLabel,
          read: Boolean(n.read_at),
          readBy: n.read_at ? [user.uid] : [],
          refType: n.ref_type ? String(n.ref_type) : undefined,
          refId: n.ref_id ? String(n.ref_id) : undefined,
        };
      }),
      announcements: serverAnns.map((a) => ({
        id: String(a.id),
        title: String(a.kind === "birthday" ? "Birthday" : "Announcement"),
        body: String(a.text || ""),
        by: String(a.sender_name || "Management"),
        dept: (a.audience === "all" ? "All" : mapServerDeptToDeptName(a.audience as ServerUser["department"])) as StaffAppState["announcements"][number]["dept"],
        at: String(a.created_at || ""),
        ackBy: [],
        senderUid: a.sender_uid ? String(a.sender_uid) : undefined,
      })),
      adminCfg: {
        ...prev.adminCfg,
        ...(liveHolidays
          ? {
              publicHolidays: liveHolidays.map((h) => ({
                id: "ph-" + h.date,
                date: h.date,
                name: h.name,
                state: (h.state === "KL" ? "KL" : "National") as "National" | "KL",
                phInLieuEligible: true,
              })),
            }
          : {}),
        anywhereExemptions: hydratedPeople.filter((p) => p.anywhere && p.active !== false).map((p) => p.name),
        ...(shiftsRes.status === "fulfilled" && Array.isArray(shiftsRes.value.shifts)
          ? {
              shiftDefs: shiftsRes.value.shifts.map((sh: ServerShift) => ({
                code: String(sh.code),
                name: String(sh.name || sh.code),
                dept: mapShiftDepartment(String(sh.department || "")),
                start: String(sh.start_time || ""),
                end: String(sh.end_time || ""),
                shiftType: (sh.overnight || String(sh.end_time || "") < String(sh.start_time || "") ? "night" : "day") as "day" | "night",
                autoBreakMin: Number(sh.break_minutes ?? 60),
                halfDay: Boolean(sh.halfDay ?? sh.half_day),
                nightAllowance: Boolean(sh.nightAllowance ?? sh.night_allowance),
                color: sh.color,
              })),
            }
          : { shiftDefs: [] }),
      },
      };
      if (settingsRes.status !== "fulfilled") {
        console.error("hydrate.cutoff_settings_skipped", "settings request failed");
        return next;
      }
      return applyCutoffSettings(next, loadedCutoffs.salaryCutoff, loadedCutoffs.otCutoff, klDateOffset(0));
    });
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPrompt = (event: Event) => {
      event.preventDefault();
      deferredInstallPromptRef.current = event as BeforeInstallPromptEventLike;
      setInstallPromptReady(true);
    };
    const onInstalled = () => {
      deferredInstallPromptRef.current = null;
      setInstallPromptReady(false);
      setInstallStandalone(true);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    setInstallStandalone(isStandaloneDisplay());
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  useEffect(() => {
    if (!liveMode) return;
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch((err) => {
        console.error("pwa.sw_register_failed", err instanceof Error ? err.message : String(err));
      });
    } else {
      console.error("pwa.sw_register_skipped", "service worker API unavailable");
    }
    let alive = true;
    apiMe()
      .then((res) => {
        if (!alive) return;
        const mapped = mapServerUserToRoleId(res.user);
        const imp = res.impersonating || { active: false };
        setLiveUser(res.user);
        setImpersonating(imp);
        setRole(mapped);
        const restoredRoles = res.user.roles && res.user.roles.length > 0 ? res.user.roles : [roleIdToDefaultAssignableRole(mapped, mapServerDeptToDeptName(res.user.department))];
        const isPureNonStaff = restoredRoles.every((r) => r === "superuser" || r === "admin");
        setActiveWorkspace(isPureNonStaff ? restoredRoles[0] : "personal");
        setHub("personal");
        if (!isPureNonStaff) setSa((p) => ({ ...p, attViewMode: "personal" }));
        setSignedOut(false);
        setAuthView("login");
        clearAuthUrlParams();
        void hydrateLiveWorkspace(res.user, imp);
      })
      .catch(() => {
        if (!alive) return;
        clearStoredToken();
        setSignedOut(true);
      });
    return () => { alive = false; };
  }, []);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [showWelcome, setShowWelcome] = useState(true);

  const baseStaff: StaffProfile = STAFF_PROFILES[role];
  const matchedLoginPerson = loggedInStaffId ? sa.people.find((p) => p.id === loggedInStaffId) : undefined;
  const staff: StaffProfile = liveUser
    ? {
        ...baseStaff,
        id: liveUser.uid,
        role,
        name: liveUser.name,
        nickname: (liveUser.nickname || "").trim() || (matchedLoginPerson?.nickname || ""),
        phone: liveUser.mobile || "",
        email: liveUser.email || "",
        dept: mapServerDeptToDeptName(liveUser.department),
        shortLabel: displayName({ nickname: liveUser.nickname, name: liveUser.name }) + " (" + baseStaff.title.split(" ")[0] + ")",
      }
    : matchedLoginPerson
    ? {
        ...baseStaff,
        name: matchedLoginPerson.name,
        nickname: (matchedLoginPerson.nickname || "").trim(),
        phone: matchedLoginPerson.phone,
        dept: matchedLoginPerson.dept,
        shortLabel: displayName(matchedLoginPerson) + " (" + baseStaff.title.split(" ")[0] + ")",
      }
    : baseStaff;
  const meId = liveUser ? liveUser.uid : (matchedLoginPerson ? matchedLoginPerson.id : staffIdForRole(role));
  const mePerson = sa.people.find((p) => p.id === meId);
  const clockedIn = Boolean(mePerson?.clockIn && !mePerson?.clockOut);
  useEffect(() => {
    if (liveMode) return;
    setState((prev) => {
      let changed = false;
      const hkAttendants = prev.hkAttendants.map((a) => {
        const p = sa.people.find((x) => x.id === a.uid || displayName(x) === a.name || x.name === a.name);
        if (!p) return a;
        const on = Boolean(p.clockIn && !p.clockOut);
        if (on === a.clockedIn) return a;
        changed = true;
        return { ...a, clockedIn: on };
      });
      if (!changed) return prev;
      const next = { ...prev, hkAttendants };
      return autoDispatch(next, next.rooms.filter((r) => r.queuedAt).map((r) => r.id));
    });
  }, [liveMode, sa.people]);
  const liveUid = liveUser?.uid;
  const clockSeen = useRef<boolean | null>(null);
  useEffect(() => {
    if (!liveMode || !liveUid) { clockSeen.current = null; return; }
    if (clockSeen.current !== null && clockSeen.current !== clockedIn) void refreshLiveHousekeeping(setState);
    clockSeen.current = clockedIn;
  }, [liveMode, liveUid, clockedIn]);
  useEffect(() => {
    if (!liveMode || !liveUid) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshLiveHousekeeping(setState);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [liveMode, liveUid]);
  const isNightHkCode = liveMode && (/^HK_N/i.test(mePerson?.shift || mePerson?.defaultShiftCode || "") || state.hkAttendants.some((a) => a.uid === meId && (a.night || a.status === "Night Shift")));
  const isHm = isEffectiveHm(role, sa);
  const isHod = isDeptHod(role);
  const isHkRole = role === "attendant" || role === "night_hk" || role === "supervisor" || role === "hod";
  const isFoRole = role === "fo" || role === "fo_hod";
  const isEngRole = role === "engineering";
  const isHrRole = role === "hr";
  const isAdminRole = role === "admin" || role === "superuser";
  const canSeeOnDuty = liveMode
    ? Boolean(
        liveUser &&
          (liveUser.role === "hod" ||
            liveUser.role === "hm" ||
            liveUser.role === "admin" ||
            liveUser.role === "superuser" ||
            (liveUser.roles || []).some((r) => ["hk_hod", "fo_hod", "maint_hod", "accounts_hod", "hm", "admin", "superuser"].includes(r))),
      )
    : role === "hod" || role === "fo_hod" || role === "accounts_hod" || role === "engineering" || isHm || isAdminRole;
  const showAudit = canViewAuditLog(role, sa);
  const showAdminSettings = isHm || isAdminRole || isHrRole || isHod;
  const showViewToggle = hasManagerViewToggle(role, sa);

  const assignedRolesForMe: AssignableRole[] = (() => {
    if (liveUser && liveUser.roles && liveUser.roles.length > 0) return liveUser.roles;
    if (loggedInStaffId && mePerson?.assignedRoles && mePerson.assignedRoles.length > 0) return mePerson.assignedRoles;
    if (liveUser) return [roleIdToDefaultAssignableRole(mapServerUserToRoleId(liveUser), mapServerDeptToDeptName(liveUser.department))];
    if (mePerson) return [roleIdToDefaultAssignableRole(mePerson.role, mePerson.dept)];
    return [roleIdToDefaultAssignableRole(role, staff.dept)];
  })();
  const isPureNonStaffAccount = assignedRolesForMe.every((r) => r === "superuser" || r === "admin");
  const showWorkspaceSwitcher = !isPureNonStaffAccount && assignedRolesForMe.length > 1;
  // GR-100: the "View:" role switcher is never shown on the Personal tab or any Personal sub-screen
  // (Shift & Roster, Clock In/Out, OT, Leave Application and Status, My Performance, Public Holidays, Announcements).
  // It stays available on the department tabs (Housekeeping / Maintenance / Front Office), Alerts and More,
  // so multi-role staff can still switch operational roles there.
  const personalSubScreens: readonly string[] = ["attendance", "leave", "holidays", "announcements", "guest_req"];
  const onPersonalHubScreen = screen === "home" && hub === "personal";
  const onPersonalSubScreen = hub === "personal" && personalSubScreens.includes(screen);
  const hideWorkspaceSwitcherOnPersonal = onPersonalHubScreen || onPersonalSubScreen;
  const actingRoles = effectiveAssignableRoles(assignedRolesForMe, activeWorkspace);
  const canSeeMaintInventory = canViewMaintenanceInventory(actingRoles);
  const canSeeMaintTeamTools = canViewMaintenanceTeamTools(actingRoles);
  const canSeeHkInventory = canViewHousekeepingInventory(actingRoles);
  const canEditMaintInventory = actingRoles.includes("maint_hod");
  const serverRoles: AssignableRole[] = liveUser && !(liveUser.roles && liveUser.roles.length > 0) && activeWorkspace === "personal"
    ? [defaultAssignableRoleForServerUser(liveUser)]
    : actingRoles;
  const isMaintStaffOnly = serverRoles.includes("maint_staff") && serverRoles.every((r) => r === "maint_staff" || r === "accounts_staff");
  const canSeeGuestRequests = serverRoles.some((r) => ["fo_staff", "fo_hod", "hk_hod", "maint_hod", "accounts_hod", "hm", "admin", "superuser"].includes(r)) || isFoRole || isHod || isHm || isAdminRole;
  const canSeeAllBlockRequests = serverRoles.some((r) => ["fo_staff", "fo_hod", "hk_hod", "maint_hod", "accounts_hod", "hm", "admin", "superuser"].includes(r));

  const getWorkspacePendingCount = (ar: AssignableRole): number => {
    if (ar === "hk_hod" || ar === "hk_supervisor") {
      const inspectCnt = state.rooms.filter((r) => r.status === "Ready for Inspection").length;
      const lvCnt = sa.leaves.filter((l) => l.dept === "Housekeeping" && l.status === "Pending HOD").length;
      return inspectCnt + lvCnt;
    }
    if (ar === "hr") {
      return sa.leaves.filter((l) => l.status === "Pending HM").length;
    }
    if (ar === "fo_hod") {
      const grCnt = state.requests.filter((g) => g.status !== "Delivered").length;
      const lvCnt = sa.leaves.filter((l) => l.dept === "Front Office" && l.status === "Pending HOD").length;
      return grCnt + lvCnt;
    }
    if (ar === "maint_hod") {
      return state.maintenance.filter((m) => m.status !== "Done").length;
    }
    if (ar === "hm") {
      const lvCnt = sa.leaves.filter((l) => l.status === "Pending HM").length;
      const otCnt = sa.ots.filter((o) => o.status === "pending_manager" || o.status === "pending_hod").length;
      return lvCnt + otCnt;
    }
    return 0;
  };

  const selectWorkspace = (ws: "personal" | AssignableRole) => {
    setActiveWorkspace(ws);
    clearNavHistory();
    setScreen("home");
    if (ws === "personal") {
      setHub("personal");
      setSa((p) => ({ ...p, attViewMode: "personal" }));
      return;
    }
    const meta = getAssignableRoleMeta(ws);
    setRole(meta.roleId);
    setSa((p) => ({ ...p, attViewMode: meta.isManagerOrSup ? "manager" : "personal" }));
    if (ws === "hk_hod" || ws === "hk_supervisor" || ws === "hk_staff") {
      setHub("housekeeping");
    } else if (ws === "fo_hod" || ws === "fo_staff") {
      setHub("frontoffice");
    } else if (ws === "maint_hod" || ws === "maint_supervisor" || ws === "maint_staff") {
      setHub("maintenance");
    } else {
      setHub("personal");
    }
  };

  const flushLiveSyncOp = (op: Parameters<typeof apiSyncOp>[0]) => {
    if (liveMode) void apiSyncOp(op).catch(() => {});
  };
  void flushLiveSyncOp; void apiCreateOt; void apiDecideOt; void apiDecideLeave; void apiGetOperationalHoursReport; void apiExportBackup;

  const pushToast = (msg: string) => {
    setToast(msg);
  };

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3800);
    return () => clearTimeout(t);
  }, [toast]);

  // Welcome banner auto-hides after 3 seconds
  useEffect(() => {
    setShowWelcome(true);
    const t = setTimeout(() => setShowWelcome(false), 3000);
    return () => clearTimeout(t);
  }, [role]);

  // Live counts for badges
  const openMaint = state.maintenance.filter((m) => m.status !== "Done").length;
  const pendingPci = state.pciRequests.filter(isActivePci).length;
  const openGuestReq = state.requests.filter((r) => {
    if (r.kind !== "guest" || r.status === "Done") return false;
    if (!(isFoRole || isHm || isAdminRole) && (r.focStatus === "fo_pending" || r.focStatus === "declined_guest")) return false;
    return true;
  }).length;
  const dirtyRooms = state.rooms.filter((r) => r.status === "Dirty" || r.status === "Cleaning").length;
  const pendingLeaveCount = sa.leaves.filter((l) => {
    if (l.status !== "Pending HOD" && l.status !== "Pending HM") return false;
    if (isHm || isHrRole || isAdminRole) return true;
    if (isHod) return l.dept === staff.dept;
    return false;
  }).length;

  // INT-15 + ROLE-2: Canonical UnifiedNotif filtering (roles + dept + !read; HR never receives HK room/guest-req/maint alerts)

  const [simRan, setSimRan] = useState(false);
  const runLiveDaySim = () => {
    if (isLiveServerMode()) {
      console.info("Live Day Movement Simulation skipped: live production mode");
      return;
    }
    const t = nowShortTime();
    // 1. Double-entry floor store top-up (debit Main HK Store, credit Floor 3 Linen Store) + VD/FMK/MK/REFILL room movement + Broken fixture -> Maintenance ticket + FO Fixture Issue alert + Lost & Found verified handover
    setState((prev) => {
      const sim = moveMainStore(prev, { "B.towel": 4 }, -1);
      const nextStores = prev.floorStores.map((s) => s.floor === 3
        ? topUpFloorStore(s, { id: "tu-sim-" + Date.now(), by: (prev.hkAttendants[0]?.name || "HK") + " (HK Attendant)", at: t, reason: "Floor shortage", items: sim.moved })
        : s);
      const maintId = "mt-sim-" + Date.now();
      const nextRooms = prev.rooms.map((r) => {
        if (r.number === "301") return { ...r, status: "Released" as const, finishedAt: t, finishedBy: (prev.hkAttendants[0]?.name || "HK") + " (HK Attendant)", inspectedAt: t, inspectedBy: "Nurul (HK Supervisor)", stockDeducted: true, deductedAt: t, cleaningChecklistType: "VD" as const };
        if (r.number === "308") return { ...r, status: "Ready for Inspection" as const, finishedAt: t, finishedBy: (prev.hkAttendants[0]?.name || "HK") + " (HK Attendant)", stockDeducted: true, deductedAt: t, cleaningChecklistType: "FMK" as const };
        if (r.number === "309") return { ...r, status: "Released" as const, finishedAt: t, finishedBy: (prev.hkAttendants[0]?.name || "HK") + " (HK Attendant)", inspectedAt: t, inspectedBy: "Nurul (HK Supervisor)", stockDeducted: true, deductedAt: t, cleaningChecklistType: "REFILL" as const };
        if (r.number === "304") {
          return {
            ...r,
            status: "Released" as const,
            inspectedAt: t,
            inspectedBy: "Nurul (HK Supervisor)",
            stockDeducted: true,
            deductedAt: t,
            fixtures: r.fixtures.map((fx) =>
              fx.id === "kettle"
                ? { ...fx, qty: 0, issue: "Broken" as const, replacementStatus: "pending_hk_approval" as const, maintTicketId: maintId }
                : fx
            ),
          };
        }
        return r;
      });
      const nextMaint = [
        {
          id: maintId,
          room: "304",
          category: "Fixtures" as any,
          title: "Broken fixture: 1× Hot water kettle (awaiting HK Mgr/Supervisor replacement approval)",
          issue: "Broken fixture: 1× Hot water kettle",
          priority: "Medium",
          status: "Open",
          reportedBy: (prev.hkAttendants[0]?.name || "HK") + " (HK Attendant)",
          reportedAt: t,
          reportedDate: "24 Dec",
          linkedFixtureId: "kettle",
          approval: "Pending",
        },
        ...prev.maintenance,
      ];
      const nextLf = prev.lostFound.map((lf, idx) =>
        idx === 0 && lf.status === "Stored"
          ? { ...lf, status: "Claimed by Guest", claimantName: "Tan Wei Ming", claimantIdNo: "A54218890", authorizedBy: "Amir (Front Office)", handledBy: "Amir (Front Office)", claimedBy: "Tan Wei Ming", claimedAt: t, handoverPhoto: true }
          : lf
      );
      return { ...sim.state, floorStores: nextStores, rooms: nextRooms, maintenance: nextMaint, lostFound: nextLf };
    });
    setSa((prev) => ({
      ...prev,
      people: prev.people.map((p) => (p.id === "att-0007" ? { ...p, clockIn: "08:00", status: "Present" as const, lateMin: 0 } : p)),
      auditLogs: [
        { id: "au-sim-" + Date.now(), module: "Housekeeping", action: "Live Day Movement Simulation", detail: "Simulated demo attendant 08:00 clock-in, +4 B.towel double-entry top-up, VD/FMK/REFILL room cleans, Rm 304 Broken kettle -> Maintenance ticket + FO alert, and verified Lost & Found handover.", by: staff.shortLabel, dept: staff.dept, at: t },
        ...prev.auditLogs,
      ],
    }));
    setSimRan(true);
    setToast("Live Day Movement Simulation complete: Clock-In, Floor Store Top-Up, VD/FMK/REFILL Cleans, Broken Kettle -> Maintenance Ticket + FO Alert & Lost & Found Handover!");
  };

  const visibleNotifs = sa.notifs.filter((n) => {
    if (isHm || isAdminRole) return true;
    if (isHrRole) {
      if (n.roles && n.roles.length > 0 && !n.roles.includes("hr")) return false;
      return n.target === "leave" || n.target === "attendance" || n.target === "reports" || n.target === "audit_log" || n.dept === "Admin & Finance";
    }
    if (n.roles && n.roles.length > 0 && !n.roles.includes(role)) return false;
    return n.dept === "All" || n.dept === staff.dept;
  });
  const viewerStaffId = staffIdForRole(staff.role);
  const unreadNotifs = visibleNotifs.filter((n) => !isNotifReadBy(n, viewerStaffId)).length;

  // ---- Navigation history stack (one-step "< Back") ----
  // Each entry is a full snapshot of the app-level navigation state so "< Back"
  // restores exactly the previous tab / hub / sub-screen (incl. attendance tab,
  // leave tab and maintenance sub-view) instead of jumping to Personal home.
  type HubId = "personal" | "housekeeping" | "maintenance" | "frontoffice";
  type LeaveTabId = "apply" | "approvals" | "el" | "entitlements";
  type NavLoc = {
    screen: ScreenId;
    hub: HubId;
    attTab: string;
    leaveInitTab: LeaveTabId | undefined;
    elTarget: string | undefined;
    maintView: MaintSubView;
  };
  const navStackRef = useRef<NavLoc[]>([]);
  const currentLoc = (): NavLoc => ({ screen, hub, attTab, leaveInitTab, elTarget, maintView });
  const sameLoc = (a: NavLoc, b: NavLoc) =>
    a.screen === b.screen &&
    a.hub === b.hub &&
    (a.screen !== "attendance" || a.attTab === b.attTab) &&
    (a.screen !== "leave" || (a.leaveInitTab === b.leaveInitTab && a.elTarget === b.elTarget)) &&
    (a.screen !== "maintenance" || a.maintView === b.maintView);
  const applyLoc = (loc: NavLoc) => {
    setScreen(loc.screen);
    setHub(loc.hub);
    setAttTab(loc.attTab);
    setLeaveInitTab(loc.leaveInitTab);
    setElTarget(loc.elTarget);
    setMaintView(loc.maintView);
  };
  const clearNavHistory = () => {
    navStackRef.current = [];
  };
  // Navigate to a new location, recording the current one on the history stack.
  const navigateTo = (patch: Partial<NavLoc>) => {
    const cur = currentLoc();
    const next: NavLoc = { ...cur, ...patch };
    if (!sameLoc(cur, next)) {
      navStackRef.current.push(cur);
      if (navStackRef.current.length > 60) navStackRef.current.shift();
    }
    applyLoc(next);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const go = (next: ScreenId | string) => {
    navigateTo(next === "maintenance" ? { screen: "maintenance", maintView: "all_open" } : { screen: next as ScreenId });
  };

  // "< Back": pop the previous location; with an empty stack (e.g. direct entry)
  // fall back to the root menu of the tab the sub-screen belongs to.
  const goBack = () => {
    const cur = currentLoc();
    let prev = navStackRef.current.pop();
    while (prev && sameLoc(prev, cur)) prev = navStackRef.current.pop();
    if (prev) {
      applyLoc(prev);
    } else {
      // Empty history: return to the root menu of the hub this sub-screen was opened from.
      setScreen("home");
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  // Brand logo = explicit "Home": go to Personal home and reset history.
  const goLanding = () => {
    clearNavHistory();
    setHub("personal");
    setScreen("home");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const openHub = (next: HubId) => {
    navigateTo({ screen: "home", hub: next });
  };

  const openAttendanceTab = (tabId: string) => {
    navigateTo({ screen: "attendance", attTab: tabId });
  };

  const runDirectClockIn = () => executeShiftClockIn({ sa, setSa, staff, onToast: pushToast, online });

  const openAssignedRoomFromAlert = (roomNumber: string) => {
    const assignedRoomNumbers = state.rooms.filter((r) => isAssignedTo(r, staff) || staff.role === "supervisor" || staff.role === "hod" || staff.role === "admin" || staff.role === "hm").map((r) => r.number);
    const route = resolveRoomAlertRoute({ clockedIn, roomNumber, assignedRoomNumbers });
    if (!route) {
      console.info("Room alert navigation skipped: route could not be resolved for room " + roomNumber);
      go("rooms");
      return;
    }
    setFocusRoomNumber(route.focusRoomNumber);
    navigateTo({ screen: route.screen });
  };

  const topUpAccess = floorTopUpAccessOf(state, staff);
  const openFloorTopUp = () => {
    if (!topUpAccess.canOpen) {
      console.info("Floor top-up navigation skipped: viewer is not the assigned person");
      return;
    }
    navigateTo({ screen: "floor_topup", hub: "housekeeping" });
  };
  useEffect(() => {
    const sig = topUpAccess.signature;
    if (!sig) {
      seenTopUpSig.current = "";
      return;
    }
    if (seenTopUpSig.current === sig) return;
    seenTopUpSig.current = sig;
    if (screen !== "floor_topup") openFloorTopUp();
  }, [topUpAccess.signature, screen]);

  const openLeaveTab = (tabId?: LeaveTabId, elStaff?: string) => {
    navigateTo({ screen: "leave", leaveInitTab: tabId, elTarget: elStaff });
  };

  const switchRole = (nextRole: RoleId) => {
    setLoggedInStaffId(null);
    setRole(nextRole);
    setActiveWorkspace(roleIdToDefaultAssignableRole(nextRole, STAFF_PROFILES[nextRole].dept));
    clearNavHistory();
    setScreen("home");
    setHub("personal");
    setDrawerOpen(false);
    pushToast("Switched active role to " + STAFF_PROFILES[nextRole].shortLabel);
  };

  const resetAll = () => {
    clearNavHistory();
    setState(createInitialState());
    setSa(createStaffAppState());
    setScreen("home");
    setOnline(true);
    setDrawerOpen(false);
    pushToast("Demo state reset to initial preview data");
  };

  // Primary "Operations" destination for bottom nav based on active role
  const opsScreen: ScreenId = isEngRole
    ? "maintenance"
    : isFoRole
    ? "guest_req"
    : isHrRole
    ? "leave"
    : isHm || isAdminRole
    ? "maintenance"
    : "rooms";

  const opsLabel = isEngRole
    ? "Maint."
    : isFoRole
    ? "Requests"
    : isHrRole
    ? "Approvals"
    : isHkRole
    ? "Rooms"
    : "Ops";

  // Build Home Screen Tile Groups (strictly role-scoped)
  const group1Attendance: TileDef[] = [
    {
      id: "roster",
      screen: "attendance",
      title: "Shift & Roster",
      desc: "Shift details and monthly roster calendar",
      icon: "calendar",
      tone: "blue",
      onOpen: () => openAttendanceTab("clock"),
    },
    ...(isHod || isHrRole || isHm || isAdminRole
      ? [
          {
            id: "staff_shifts",
            screen: "attendance" as ScreenId,
            title: "Staff Shift Manager",
            desc: "Assign monthly staff shifts",
            icon: "calendar" as const,
            tone: "blue" as const,
            onOpen: () => openAttendanceTab("staff-shifts"),
          },
        ]
      : []),
    {
      id: "ot",
      screen: "attendance",
      title: "Overtime (OT)",
      desc: isHod || isHm ? "Apply, assign & approve OT" : "Apply for OT, status & clock",
      icon: "clock",
      tone: "amber",
      badge:
        (isHm
          ? sa.ots.filter((o) => o.status === "pending_manager" || o.status === "pending_hod").length
          : isHod
            ? sa.ots.filter((o) => (o.status === "pending_hod" || o.status === "pending_manager") && o.dept === staff.dept).length
            : sa.ots.filter((o) => o.staffId === meId && (o.status === "pending_hod" || o.status === "pending_manager")).length) || undefined,
      badgeTone: "amber",
      onOpen: () => openAttendanceTab("ot"),
    },
    {
      id: "leave",
      screen: "leave",
      title: "Leave Application and Status",
      desc: "Balances, apply, approvals & EL",
      icon: "clipboard",
      tone: "green",
      badge: pendingLeaveCount || undefined,
      onOpen: () => openLeaveTab(undefined),
    },
    {
      id: "myperf",
      screen: "attendance",
      title: "My Performance",
      desc: "Personal attendance donut & history",
      icon: "check",
      tone: "blue",
      onOpen: () => openAttendanceTab("myperf"),
    },
    ...(SHOW_PUBLIC_HOLIDAYS_UI
      ? [
          {
            id: "holidays",
            screen: "holidays" as ScreenId,
            title: "Malaysia National Holidays",
            desc: "Read-only national holiday list",
            icon: "calendar" as const,
            tone: "green" as const,
          },
        ]
      : []),
    ...(canSeeOnDuty
      ? [
          {
            id: "on_duty",
            screen: "on_duty" as ScreenId,
            title: "On Duty",
            desc: "Who is working, including OT",
            icon: "users" as const,
            tone: "green" as const,
          },
        ]
      : []),
  ];

  const liveBoardTiles: TileDef[] = [
    ...(isHod || isHm || isHrRole || isAdminRole || role === "supervisor"
      ? [
          {
            id: "live",
            screen: "attendance" as ScreenId,
            title: "Live Board & Register",
            desc: role === "supervisor" ? "Read-only HK Live Board" : "Team status & Month Lock",
            icon: "users" as const,
            tone: "purple" as const,
            onOpen: () => openAttendanceTab("live"),
          },
        ]
      : []),
  ];

  const group2Housekeeping: TileDef[] = [
    ...(isHkRole || isHm || isAdminRole
      ? [
          {
            id: "rooms",
            screen: "rooms" as ScreenId,
            title: "Rooms & Cleaning",
            desc: "Assigned rooms & ad-hoc retrieval",
            icon: "bed" as const,
            tone: "blue" as const,
            badge: dirtyRooms || undefined,
            badgeTone: "blue" as const,
          },
          {
            id: "laundry",
            screen: "laundry" as ScreenId,
            title: "Laundry & Amenities",
            desc: "Floor Linen Stores, linen & shift checks",
            icon: "trolley" as const,
            tone: "green" as const,
          },
          ...(role === "night_hk" || mePerson?.shiftType === "night" || isNightHkCode || role === "supervisor" || role === "hod" || isHm || isAdminRole
            ? [
                {
                  id: "night_prep",
                  screen: "night_prep" as ScreenId,
                  title: "Night Preparations",
                  desc: "Floor Linen Store prep & Night HK duties",
                  icon: "moon" as const,
                  tone: "purple" as const,
                },
              ]
            : []),
          {
            id: "other_duties",
            screen: "other_duties" as ScreenId,
            title: "Other / Public Duties",
            desc: "Public areas & shift checklist",
            icon: "clipboard" as const,
            tone: "slate" as const,
          },
        ]
      : []),
    ...(role === "supervisor" || role === "hod" || isHm || isAdminRole
      ? [
          {
            id: "inspection",
            screen: "inspection" as ScreenId,
            title: "Supervisor Inspection",
            desc: "Inspect & release cleaned rooms",
            icon: "check" as const,
            tone: "green" as const,
          },
        ]
      : []),
    ...(role === "supervisor" || role === "hod" || isFoRole || isEngRole || isHm || isAdminRole
      ? [
          {
            id: "pci",
            screen: "pci" as ScreenId,
            title: "Pre-Checkout Inspection (PCI)",
            desc: "Pre-checkout deposit & repair/replace",
            icon: "sparkles" as const,
            tone: "amber" as const,
            badge: pendingPci || undefined,
            badgeTone: "amber" as const,
          },
        ]
      : []),
    ...(role === "supervisor" || role === "hod" || isHm || isAdminRole
      ? [
          {
            id: "shift_builder",
            screen: "shift_builder" as ScreenId,
            title: "Shift Builder & Leave Advisor",
            desc: "Shift capacity, dispatch, EL & OT",
            icon: "layers" as const,
            tone: "blue" as const,
          },
        ]
      : []),
  ];

  const group3GuestAndEng: TileDef[] = [
    ...(canSeeGuestRequests
      ? [
          {
            id: "guest_req",
            screen: "guest_req" as ScreenId,
            title: "Guest Requests",
            desc: "Above-FOC FO release & delivery",
            icon: "bell" as const,
            tone: "amber" as const,
            badge: openGuestReq || undefined,
          },
        ]
      : []),
    ...(!isHrRole
      ? [
          {
            id: "maintenance",
            screen: "maintenance" as ScreenId,
            title: "Maintenance",
            desc: "Open tickets, timers, Start/Close & Redo",
            icon: "wrench" as const,
            tone: "red" as const,
            badge: openMaint || undefined,
            featured: true,
          },
        ]
      : []),
    {
      id: "block",
      screen: "block" as ScreenId,
      title: "Room Block / Unblock",
      desc: "Requests & live PMS blocked rooms",
      icon: "lock" as const,
      tone: "slate" as const,
    },
    ...(isFoRole || role === "supervisor" || role === "hod" || isHm || isAdminRole
      ? [
          {
            id: "next_ready",
            screen: "next_ready" as ScreenId,
            title: "Next Ready Rooms",
            desc: "Allocate released rooms to guests",
            icon: "check" as const,
            tone: "green" as const,
          },
        ]
      : []),
    ...(isHkRole || isFoRole || isHm || isAdminRole
      ? [
          {
            id: "extra_beds",
            screen: "extra_beds" as ScreenId,
            title: "Extra Beds",
            desc: "FO requests, linen & retrieval",
            icon: "bed" as const,
            tone: "blue" as const,
          },
        ]
      : []),
  ];

  const group4InvReportsAdmin: TileDef[] = [
    ...(canSeeHkInventory
      ? [
          {
            id: "full_inventory",
            screen: "full_inventory" as ScreenId,
            title: "Full Inventory",
            desc: "Linen, Amenities, Fixtures & Reorder",
            icon: "box" as const,
            tone: "blue" as const,
          },
        ]
      : []),
    ...(isHod || isHrRole || isHm || isAdminRole
      ? [
          {
            id: "reports",
            screen: "reports" as ScreenId,
            title: "Reports Hub",
            desc: "Attendance, HK, CSV/PDF & Excel",
            icon: "clipboard" as const,
            tone: "green" as const,
          },
        ]
      : []),
    ...(showAudit
      ? [
          {
            id: "audit_log",
            screen: "audit_log" as ScreenId,
            title: "Audit Log",
            desc: isHod && !isHm && !isAdminRole && !isHrRole ? tx(staff.dept) + " " + tx("dept trail") : "All-module immutable trail",
            icon: "search" as const,
            tone: "slate" as const,
          },
        ]
      : []),
    ...(showAdminSettings
      ? [
          {
            id: "settings",
            screen: "settings" as ScreenId,
            title: "Admin Settings",
            desc: isHod && !isHm && !isAdminRole && !isHrRole ? "Staff Shift Manager & Shifts Management" : "Guided Setup & Validator",
            icon: "settings" as const,
            tone: "purple" as const,
          },
        ]
      : []),
  ];

  const handleMobileLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError("");
    setAuthSuccess("");
    if (liveMode) {
      try {
        bumpAuthGeneration();
        const res = await apiLogin(loginMobile.trim(), loginPin);
        const mapped = mapServerUserToRoleId(res.user);
        const imp = res.impersonating || { active: false };
        setLiveUser(res.user);
        setImpersonating(imp);
        setLoggedInStaffId(null);
        setRole(mapped);
        const loginRoles = res.user.roles && res.user.roles.length > 0 ? res.user.roles : [roleIdToDefaultAssignableRole(mapped, mapServerDeptToDeptName(res.user.department))];
        const loginNonStaff = loginRoles.every((r) => r === "superuser" || r === "admin");
        setActiveWorkspace(loginNonStaff ? loginRoles[0] : "personal");
        setHub("personal");
        if (!loginNonStaff) setSa((p) => ({ ...p, attViewMode: "personal" }));
        setSignedOut(false);
        clearNavHistory();
        setScreen("home");
        setLoginPin("");
        clearAuthUrlParams();
        await hydrateLiveWorkspace(res.user, imp);
        pushToast("Signed in as " + displayName(res.user));
      } catch (err) {
        setLoginError(err instanceof Error ? err.message : "Sign-in failed.");
      }
      return;
    }
    const digits = loginMobile.replace(/[^0-9]/g, "");
    const norm = digits.startsWith("60") ? digits : digits.startsWith("0") ? "60" + digits.slice(1) : digits;
    const matched = sa.people.find((p) => {
      const pDigits = (p.phone || "").replace(/[^0-9]/g, "");
      const pNorm = pDigits.startsWith("60") ? pDigits : pDigits.startsWith("0") ? "60" + pDigits.slice(1) : pDigits;
      return pNorm && pNorm === norm;
    });
    if (!matched) {
      setLoginError("Invalid mobile number — no registered MyCiti staff account matches " + (loginMobile.trim() || "(empty)"));
      return;
    }
    if (loginPin.trim() !== "1234") {
      setLoginError("Incorrect PIN — please enter your credentials (preview PIN: 1234).");
      return;
    }
    const targetRole: RoleId = ROLE_ORDER.includes(matched.role as RoleId)
      ? (matched.role as RoleId)
      : matched.dept === "Maintenance"
      ? "engineering"
      : matched.dept === "Front Office"
      ? "fo"
      : "attendant";
    setLoginError("");
    setLoggedInStaffId(matched.id);
    setRole(targetRole);
    const matchedRoles = matched.assignedRoles && matched.assignedRoles.length > 0 ? matched.assignedRoles : [roleIdToDefaultAssignableRole(targetRole, matched.dept)];
    const matchedNonStaff = matchedRoles.every((r) => r === "superuser" || r === "admin");
    setActiveWorkspace(matchedNonStaff ? matchedRoles[0] : "personal");
    setHub("personal");
    if (!matchedNonStaff) setSa((p) => ({ ...p, attViewMode: "personal" }));
    setSignedOut(false);
    clearNavHistory();
    setScreen("home");
    clearAuthUrlParams();
    pushToast("Signed in as " + displayName(matched) + " (" + matched.dept + ")");
  };

  const handleAcceptInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError("");
    setAuthSuccess("");
    if (!inviteToken.trim() || newPassword.length < 8) {
      setLoginError("Invite token and password (min 8 chars) are required.");
      return;
    }
    try {
      if (liveMode) {
        await apiAcceptInvite(inviteToken.trim(), newPassword);
      }
      setAuthSuccess("Invite accepted! Your password is set — sign in with your mobile number and new password.");
      setNewPassword("");
      setInviteToken("");
      setAuthView("login");
      markAfterPasswordSetup();
      setAfterPasswordSetup(true);
      clearAuthUrlParams();
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : "Failed to accept invite.");
    }
  };

  const handleCompleteReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError("");
    setAuthSuccess("");
    if (!resetToken.trim() || newPassword.length < 8) {
      setLoginError("Reset token and new password (min 8 chars) are required.");
      return;
    }
    try {
      if (liveMode) {
        await apiCompletePasswordReset(resetToken.trim(), newPassword);
      }
      setAuthSuccess("Password reset complete! Sign in with your new password.");
      setNewPassword("");
      setResetToken("");
      setAuthView("login");
      markAfterPasswordSetup();
      setAfterPasswordSetup(true);
      clearAuthUrlParams();
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : "Failed to reset password.");
    }
  };

  const isRealSuperuser = liveMode
    ? Boolean(liveUser && (liveUser.role === "superuser" || (impersonating.active && impersonating.originalUser?.role === "superuser")))
    : role === "superuser" || previewOriginalRole === "superuser";

  const isViewingAsOther = liveMode
    ? Boolean(impersonating.active)
    : Boolean(previewOriginalRole === "superuser" && (role !== "superuser" || loggedInStaffId));

  const viewAsTargets = liveMode
    ? impersonationUsers
        .filter((u) => u.active && u.uid !== (impersonating.originalUser?.uid || liveUser?.uid))
        .map((u) => ({
          uid: u.uid,
          name: displayName(u),
          roleLabel: u.role.toUpperCase(),
          dept: mapServerDeptToDeptName(u.department),
          subtitle: userRoleSubtitle({ role: u.role, dept: mapServerDeptToDeptName(u.department), assignedRoles: u.roles && u.roles.length > 0 ? u.roles : undefined }, u.role.toUpperCase() + " · " + mapServerDeptToDeptName(u.department)),
        }))
    : sa.people
        .filter((p) => p.active && p.role !== "superuser")
        .map((p) => ({
          uid: p.id,
          name: displayName(p),
          subtitle: userRoleSubtitle(p, (STAFF_PROFILES[(p.role as RoleId)]?.title || p.role) + " · " + p.dept),
          roleLabel: (STAFF_PROFILES[(p.role as RoleId)]?.title || p.role),
          dept: p.dept,
        }));

  const handleViewAsUser = async (targetUid: string) => {
    if (!isRealSuperuser || !targetUid) return;
    if (liveMode) {
      try {
        bumpAuthGeneration();
        const res = await apiImpersonate(targetUid);
        const mapped = mapServerUserToRoleId(res.user);
        setLiveUser(res.user);
        setImpersonating(res.impersonating);
        setRole(mapped);
        const impRoles = res.user.roles && res.user.roles.length > 0 ? res.user.roles : [roleIdToDefaultAssignableRole(mapped, mapServerDeptToDeptName(res.user.department))];
        const impNonStaff = impRoles.every((r) => r === "superuser" || r === "admin");
        setActiveWorkspace(impNonStaff ? impRoles[0] : "personal");
        setHub("personal");
        if (!impNonStaff) setSa((p) => ({ ...p, attViewMode: "personal" }));
        clearNavHistory();
        setScreen("home");
        await hydrateLiveWorkspace(res.user, res.impersonating);
        pushToast("Now viewing as " + displayName(res.user) + " (" + res.user.role + ")");
      } catch (err) {
        pushToast(err instanceof Error ? err.message : "Failed to switch user view.");
      }
      return;
    }
    const target = sa.people.find((p) => p.id === targetUid);
    if (!target) return;
    if (!previewOriginalRole) setPreviewOriginalRole("superuser");
    const targetRole: RoleId = ROLE_ORDER.includes(target.role as RoleId)
      ? (target.role as RoleId)
      : target.dept === "Maintenance"
      ? "engineering"
      : target.dept === "Front Office"
      ? "fo"
      : "attendant";
    setLoggedInStaffId(target.id);
    setRole(targetRole);
    const targetRoles = target.assignedRoles && target.assignedRoles.length > 0 ? target.assignedRoles : [roleIdToDefaultAssignableRole(targetRole, target.dept)];
    const targetNonStaff = targetRoles.every((r) => r === "superuser" || r === "admin");
    setActiveWorkspace(targetNonStaff ? targetRoles[0] : "personal");
    setHub("personal");
    if (!targetNonStaff) setSa((p) => ({ ...p, attViewMode: "personal" }));
    clearNavHistory();
    setScreen("home");
    pushToast("Now viewing as " + displayName(target) + " (" + target.dept + ")");
  };

  const handleStopImpersonate = async () => {
    if (!isViewingAsOther) return;
    if (liveMode) {
      try {
        bumpAuthGeneration();
        const res = await apiStopImpersonate();
        const mapped = mapServerUserToRoleId(res.user);
        const restoredRoles = res.user.roles && res.user.roles.length > 0 ? res.user.roles : [roleIdToDefaultAssignableRole(mapped, mapServerDeptToDeptName(res.user.department))];
        const isPureNonStaff = restoredRoles.every((r) => r === "superuser" || r === "admin");
        setLiveUser(res.user);
        setImpersonating({ active: false });
        setRole(mapped);
        setActiveWorkspace(isPureNonStaff ? restoredRoles[0] : "personal");
        if (!isPureNonStaff) setSa((p) => ({ ...p, attViewMode: "personal" }));
        setHub("personal");
        clearNavHistory();
        setScreen("home");
        await hydrateLiveWorkspace(res.user, { active: false });
        pushToast("Returned to Superuser (" + displayName(res.user) + ")");
      } catch (err) {
        pushToast(err instanceof Error ? err.message : "Failed to return to Superuser.");
      }
      return;
    }
    setPreviewOriginalRole(null);
    setLoggedInStaffId(null);
    setRole("superuser");
    setActiveWorkspace("superuser");
    setHub("personal");
    clearNavHistory();
    setScreen("home");
    pushToast("Returned to Superuser");
  };

  const handleSignOut = async () => {
    bumpAuthGeneration();
    if (liveMode) {
      await apiLogout();
      setLiveUser(null);
      setImpersonating({ active: false });
      setImpersonationUsers([]);
    }
    setPreviewOriginalRole(null);
    setLoggedInStaffId(null);
    setDrawerOpen(false);
    setAuthView("login");
    setSignedOut(true);
  };

  // M047: Mandatory first-login password change gate (live mode) — calls real POST /api/auth/change-password before workspace hydration
  if (liveMode && liveUser?.mustChangePassword) {
    const submitFirstLoginPw = async (ev: React.FormEvent) => {
      ev.preventDefault();
      setFirstLoginErr("");
      if (!firstLoginCurPw.trim()) {
        setFirstLoginErr("Please enter your current temporary password.");
        return;
      }
      if (firstLoginNewPw.length < 8) {
        setFirstLoginErr("New password must be at least 8 characters.");
        return;
      }
      if (firstLoginNewPw !== firstLoginConfirmPw) {
        setFirstLoginErr("New passwords do not match.");
        return;
      }
      setFirstLoginBusy(true);
      try {
        await apiChangePassword(firstLoginCurPw, firstLoginNewPw);
        const me = await apiMe();
        setLiveUser(me.user);
        setFirstLoginCurPw("");
        setFirstLoginNewPw("");
        setFirstLoginConfirmPw("");
        pushToast("Password updated successfully.");
        await hydrateLiveWorkspace(me.user, me.impersonating || { active: false });
      } catch (err) {
        setFirstLoginErr(err instanceof Error ? err.message : "Failed to update password.");
      } finally {
        setFirstLoginBusy(false);
      }
    };
    return (
      <div className="app-shell">
        <div className="app-main" style={{ maxWidth: 440, margin: "28px auto", padding: 16 }}>
          <div className="box" style={{ padding: 22 }} data-testid="first-login-password-gate">
            <h2 className="h2" style={{ marginBottom: 6 }}>{tx("Change Temporary Password")}</h2>
            <p className="small" style={{ marginBottom: 14 }}>
              {tx("Welcome,")} <strong>{displayName(liveUser)}</strong>{tx(". For security, you must set a new password before opening MyOA.")}
            </p>
            <form onSubmit={submitFirstLoginPw}>
              <div style={{ marginBottom: 10 }}>
                <label className="small" style={{ display: "block", fontWeight: 700, marginBottom: 4 }}>{tx("Current Password")}</label>
                <input className="inp" type="password" value={firstLoginCurPw} onChange={(e) => setFirstLoginCurPw(e.target.value)} data-testid="first-login-current-pw" required />
              </div>
              <div style={{ marginBottom: 10 }}>
                <label className="small" style={{ display: "block", fontWeight: 700, marginBottom: 4 }}>{tx("New Password (min 8 chars)")}</label>
                <input className="inp" type="password" value={firstLoginNewPw} onChange={(e) => setFirstLoginNewPw(e.target.value)} data-testid="first-login-new-pw" required />
              </div>
              <div style={{ marginBottom: 12 }}>
                <label className="small" style={{ display: "block", fontWeight: 700, marginBottom: 4 }}>{tx("Confirm New Password")}</label>
                <input className="inp" type="password" value={firstLoginConfirmPw} onChange={(e) => setFirstLoginConfirmPw(e.target.value)} data-testid="first-login-confirm-pw" required />
              </div>
              {firstLoginErr && <div className="alert-strip red" style={{ marginBottom: 10 }}>{firstLoginErr}</div>}
              <button className="btn blue full" type="submit" disabled={firstLoginBusy} data-testid="first-login-submit-pw">
                {firstLoginBusy ? tx("Updating…") : tx("Update Password & Continue")}
              </button>
            </form>
            <button className="btn grey full" style={{ marginTop: 10 }} onClick={handleSignOut}>{tx("Sign Out")}</button>
          </div>
        </div>
      </div>
    );
  }

  const showInstallBanner = shouldShowInstallBanner({
    standalone: installStandalone,
    dismissed: installDismissed,
    fromInviteOrReset,
    afterPasswordSetup,
  });
  const iosInstall = isIosInstallTarget();
  const installBanner = showInstallBanner ? (
    <div className="box" data-testid="install-myoa-banner" style={{ marginBottom: 12, padding: 12 }}>
      <strong className="small">{tx("Install MyOA App")}</strong>
      {iosInstall ? (
        <div className="small" data-testid="install-myoa-ios" style={{ margin: "6px 0 8px" }}>{tx("Tap Share → Add to Home Screen")}</div>
      ) : (
        <div className="small" style={{ margin: "6px 0 8px" }}>{tx("Install MyOA on this phone for one-tap access.")}</div>
      )}
      <div className="row-start" style={{ gap: 6, flexWrap: "wrap" }}>
        {!iosInstall && (
          <button
            type="button"
            className="btn blue sm"
            data-testid="install-myoa-button"
            disabled={!installPromptReady}
            onClick={async () => {
              const promptEvent = deferredInstallPromptRef.current;
              if (!promptEvent) {
                console.error("pwa.install_prompt_skipped", "beforeinstallprompt is not available");
                return;
              }
              try {
                await promptEvent.prompt();
                const choice = await promptEvent.userChoice;
                if (choice.outcome === "accepted") {
                  setInstallStandalone(true);
                } else {
                  console.error("pwa.install_prompt_dismissed", choice.outcome);
                }
              } catch (err) {
                console.error("pwa.install_prompt_failed", err instanceof Error ? err.message : String(err));
              }
              deferredInstallPromptRef.current = null;
              setInstallPromptReady(false);
            }}
          >
            {tx("Install App")}
          </button>
        )}
        <button
          type="button"
          className="btn grey sm"
          data-testid="install-myoa-dismiss"
          onClick={() => {
            writeInstallDismissed();
            setInstallDismissed(true);
          }}
        >
          {tx("Dismiss")}
        </button>
      </div>
    </div>
  ) : null;

  if (signedOut) {
    return (
      <div className="app-shell">
        <div className="app-main" style={{ maxWidth: 440, margin: "28px auto", padding: 16 }}>
          {installBanner}
          <div className="box" style={{ padding: 22 }}>
            <div style={{ textAlign: "center", marginBottom: 14 }}>
              <div style={{ fontSize: 30, marginBottom: 6 }}>🏨</div>
              <h2 className="h2" style={{ marginBottom: 4 }}>{tx("MyCiti Hotel KL")}</h2>
              <div className="small">{tx("MyCiti Operations App · MyOA")}</div>
            </div>

            {authSuccess && (
              <div className="alert-strip green" data-testid="auth-success" style={{ marginBottom: 10 }}>
                {authSuccess}
              </div>
            )}

            {authView === "login" && (
              <form onSubmit={handleMobileLogin} style={{ marginBottom: 14 }} data-testid="login-form">
                <div style={{ marginBottom: 10 }}>
                  <label className="small" style={{ display: "block", fontWeight: 700, marginBottom: 4 }}>{tx("Mobile Number (+60)")}</label>
                  <input
                    className="inp"
                    type="tel"
                    placeholder={tx("Mobile number")}
                    value={loginMobile}
                    onChange={(e) => { setLoginMobile(e.target.value); setLoginError(""); }}
                  />
                </div>
                <div style={{ marginBottom: 10 }}>
                  <label className="small" style={{ display: "block", fontWeight: 700, marginBottom: 4 }}>
                    {liveMode ? tx("Password") : tx("Password / Staff PIN (Preview PIN: 1234)")}
                  </label>
                  <input
                    className="inp"
                    type="password"
                    placeholder={liveMode ? tx("Enter password") : tx("Enter password or PIN")}
                    value={loginPin}
                    onChange={(e) => { setLoginPin(e.target.value); setLoginError(""); }}
                  />
                </div>
                {loginError && (
                  <div className="alert-strip red" data-testid="login-error" style={{ marginBottom: 10 }}>
                    {loginError}
                  </div>
                )}
                <button type="submit" className="btn blue full" data-testid="login-submit">
                  {liveMode ? tx("Sign In") : tx("Sign In with Mobile & PIN")}
                </button>
              </form>
            )}

            {authView === "invite" && (
              <form onSubmit={handleAcceptInvite} style={{ marginBottom: 14 }} data-testid="invite-accept-form">
                <h3 className="h3">{tx("Accept Staff Invite")}</h3>
                <div style={{ marginBottom: 10 }}>
                  <label className="small" style={{ display: "block", fontWeight: 700, marginBottom: 4 }}>{tx("Invite Token")}</label>
                  <input className="inp" placeholder={tx("Paste invite token")} value={inviteToken} onChange={(e) => { setInviteToken(e.target.value); setLoginError(""); }} />
                </div>
                <div style={{ marginBottom: 10 }}>
                  <label className="small" style={{ display: "block", fontWeight: 700, marginBottom: 4 }}>{tx("Set Password (min 8 chars)")}</label>
                  <input className="inp" type="password" placeholder={tx("Create password")} value={newPassword} onChange={(e) => { setNewPassword(e.target.value); setLoginError(""); }} />
                </div>
                {loginError && <div className="alert-strip red" style={{ marginBottom: 10 }}>{loginError}</div>}
                <button type="submit" className="btn blue full" data-testid="invite-accept-submit">{tx("Activate Account")}</button>
              </form>
            )}

            {authView === "reset" && (
              <form onSubmit={handleCompleteReset} style={{ marginBottom: 14 }} data-testid="password-reset-form">
                <h3 className="h3">{tx("Complete Password Reset")}</h3>
                <div style={{ marginBottom: 10 }}>
                  <label className="small" style={{ display: "block", fontWeight: 700, marginBottom: 4 }}>{tx("Reset Token")}</label>
                  <input className="inp" placeholder={tx("Paste reset token")} value={resetToken} onChange={(e) => { setResetToken(e.target.value); setLoginError(""); }} />
                </div>
                <div style={{ marginBottom: 10 }}>
                  <label className="small" style={{ display: "block", fontWeight: 700, marginBottom: 4 }}>{tx("New Password (min 8 chars)")}</label>
                  <input className="inp" type="password" placeholder={tx("Enter new password")} value={newPassword} onChange={(e) => { setNewPassword(e.target.value); setLoginError(""); }} />
                </div>
                {loginError && <div className="alert-strip red" style={{ marginBottom: 10 }}>{loginError}</div>}
                <button type="submit" className="btn blue full" data-testid="reset-submit">{tx("Reset Password")}</button>
              </form>
            )}

            <div className="row-start" style={{ gap: 8, justifyContent: "center", marginBottom: liveMode ? 0 : 12 }}>
              {authView !== "login" && (
                <button type="button" className="btn grey sm" onClick={() => { setAuthView("login"); setLoginError(""); setInviteToken(""); setResetToken(""); setNewPassword(""); clearAuthUrlParams(); }}>{tx("Back to Sign In")}</button>
              )}
              {authView !== "invite" && (
                <button type="button" className="btn outline sm" onClick={() => { setAuthView("invite"); setLoginError(""); }}>{tx("Accept Invite")}</button>
              )}
              {authView !== "reset" && (
                <button type="button" className="btn outline sm" onClick={() => { setAuthView("reset"); setLoginError(""); }}>{tx("Reset Password")}</button>
              )}
            </div>

            {!liveMode && (
              <div style={{ borderTop: "1px solid #e2e8f0", paddingTop: 12 }}>
                <div className="small" style={{ textAlign: "left", marginBottom: 6, fontWeight: 700 }}>{tx("Or Quick Preview Profile Switch:")}</div>
                <div className="role-grid" style={{ marginBottom: 12 }}>
                  {ROLE_ORDER.map((r) => (
                    <button type="button" key={r} className={"role-pill-btn " + (role === r ? "active" : "")} onClick={ () => { setLoggedInStaffId(null); setRole(r); setLoginError(""); }}>
                      <strong>{displayName(STAFF_PROFILES[r])}</strong>
                      <span>{tx(STAFF_PROFILES[r].title)}</span>
                    </button>
                  ))}
                </div>
                <button type="button" className="btn outline full" onClick={ () => { setLoginError(""); setSignedOut(false); clearNavHistory(); setScreen("home"); }}>
                  {tx("Sign In as")} {displayName(staff)}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const renderTileGrid = (tiles: TileDef[]) => (
    <div className="tile-grid-clean">
      {tiles.map((t) => (
        <button
          key={t.id}
          className={"tile-card" + (t.featured ? " featured" : "")}
          onClick={ () => (t.onOpen ? t.onOpen() : go(t.screen))}
        >
          <div className={"tile-ico " + t.tone}>
            <Icon name={t.icon} size={20} />
          </div>
          <div className="tile-body">
            <div className="tile-name">{tr(lang, t.title)}</div>
            <div className="tile-desc">{tr(lang, t.desc)}</div>
          </div>
          {t.badge ? (
            <span className={"tile-badge" + (t.badgeTone ? " " + t.badgeTone : "")}>{t.badge}</span>
) : null}
        </button>
))}
    </div>
);

  const meta = screen === "maintenance"
    ? MAINT_VIEW_META[maintView]
    : screen === "attendance"
    ? attTab === "roster" || attTab === "clock"
      ? { title: "Shift & Roster", sub: "Shift details and monthly roster calendar" }
      : attTab === "staff-shifts"
        ? { title: "Staff Shift Manager", sub: "Assign monthly staff shifts" }
      : attTab === "ot"
        ? { title: "Overtime (OT)", sub: "Own OT requests, team OT and OT register" }
        : attTab === "myperf"
          ? { title: "My Performance", sub: "Personal attendance summary" }
          : attTab === "live"
            ? { title: "Live Board", sub: "Who is on duty right now" }
            : attTab === "register"
              ? { title: "Attendance Register", sub: "Monthly register and Month Lock" }
              : { title: "Shift & Roster", sub: "Shift details and monthly roster calendar" }
    : screen === "leave"
      ? { ...SCREEN_META.leave, sub: "" }
    : screen === "floor_topup"
      ? { title: "Floor Linen Store Top-Up", sub: "Assigned linen store top-up" }
      : screen === "holidays" && !SHOW_PUBLIC_HOLIDAYS_UI
        ? { title: "MyCiti Staff App", sub: "" }
        : (SCREEN_META[screen] || { title: "MyCiti Staff App", sub: "" });

  const announcementFullScope = isHm || isAdminRole || isHrRole;
  const unreadAnnouncements = sa.announcements.filter((a) => (!a.dept || a.dept === "All" || a.dept === staff.dept || announcementFullScope) && !a.ackBy.includes(meId)).length;

  const showHkHub = isHkRole || isHm || isAdminRole;
  const showMaintHub = !isHrRole;
  const showFoHub = isFoRole || isHkRole || isEngRole || isHm || isAdminRole;
  const showMoreTab = role !== "attendant" && role !== "night_hk";
  const navTabCount = 2 + (showHkHub ? 1 : 0) + (showMaintHub ? 1 : 0) + (showFoHub ? 1 : 0) + (showMoreTab ? 1 : 0);

  const meDisp = displayName(staff);
  const postCheckinExtraBedBadge = state.rooms.filter((r) => {
    const st = r.extraBedStatus || (r.extraBed ? "pending_add" : null);
    if (st !== "pending_add" && st !== "pending_remove") return false;
    if (st === "pending_add" && r.extraBedTiming === "pre_checkin") return false;
    if (role === "attendant" || role === "night_hk") {
      const who = r.extraBedAssignedAttendant || r.assignedTo;
      return who === meDisp || who === staff.nickname || who === staff.name;
    }
    return true;
  }).length;

  const approvedFixtureBadge = state.fixtureIncidents.filter((fi) => {
    if (!fi.supApproved || fi.attendantReplaced) return false;
    if (role === "attendant" || role === "night_hk") {
      const assigned = fi.assignedAttendant || "";
      return assigned === meDisp || assigned === staff.nickname || assigned === staff.name || fi.reportedBy.includes(meDisp);
    }
    return true;
  }).length;

  const openMaintList = state.maintenance.filter((m) => m.status !== "Done");
  const myOpenMaintCount = openMaintList.filter((m) => m.assignedTo && (m.assignedTo.includes(meDisp) || m.assignedTo === staff.shortLabel)).length;
  const unassignedMaintCount = openMaintList.filter((m) => !m.assignedTo).length;
  const completedMaintCount = state.maintenance.filter((m) => m.status === "Done").length;

  const damagedFixturesToReturn = state.fixtureIncidents.filter((fi) => fi.attendantReplaced && !fi.damagedReturned);

  return (
    <div className={phoneFrame ? "phone-frame-outer" : ""}>
      <div className={"app-shell" + (phoneFrame ? " phone-frame" : "")}>
        {/* Minimal, Calm Top Header */}
        <header className="app-header">
          <div className="app-header-inner">
            <div className="hdr-left">
              <button className="brand-btn" onClick={ () => goLanding()} aria-label={tx("MyCiti Hotel KL Home")}>
                <span style={{ fontWeight: 900, fontSize: 15, letterSpacing: "-0.01em", whiteSpace: "nowrap" }}>{tx("MyCiti Hotel KL")}</span>
              </button>
            </div>
            <div className="hdr-right">
              <span
                className={"staff-chip " + (online ? "conn-on" : "conn-off")}
                title={online ? tx("Online · Hotel GPS Ready") : tx("Offline · Clock-in blocked")}
              >
                <span className="conn-dot" />
                {displayName(staff)}
              </span>
              <select
                className="hdr-lang-sel"
                aria-label={tx("App Language")}
                value={lang}
                onChange={(e) => {
                  const nextL = e.target.value;
                  setLang(nextL);
                  setSa((p) => ({ ...p, lang: nextL }));
                  const found = sa.languages.find((l) => l.id === nextL);
                  pushToast(tr(nextL, "Language set to") + " " + (found ? found.label + " (" + found.short + ")" : nextL.toUpperCase()));
                }}
              >
                {sa.languages.filter((l) => l.active).map((l) => (
                  <option key={l.id} value={l.id}>{l.short}</option>
                ))}
              </select>
              {isRealSuperuser && (
                <div className="hdr-viewas-wrap">
                  <button
                    type="button"
                    className="hdr-viewas-btn"
                    data-testid="view-as-switcher"
                    aria-label={tx("View as User")}
                    aria-expanded={viewAsOpen}
                    onClick={() => setViewAsOpen((o) => !o)}
                  >
                    {isViewingAsOther ? "👁 " + tr(lang, "Switch User") : "👁 " + tr(lang, "View as")}
                  </button>

                </div>
              )}
              {!liveMode ? (<button className="hdr-test-btn" onClick={ () => setDrawerOpen(true)} aria-label={tx("Switch Role or Test Controls")}>{tx("Switch Role / Test")}</button>) : (<button className="btn grey sm" data-testid="sign-out-btn" onClick={ () => { void handleSignOut(); }} aria-label={tx("Sign Out")}>{tr(lang, "Sign Out")}</button>)}
            </div>
          </div>
        </header>

        {viewAsOpen && (
          <>
            <div className="viewas-backdrop" onClick={() => setViewAsOpen(false)} />
            <div className="viewas-popover" data-testid="view-as-menu" role="menu">
              {isViewingAsOther && (
                <button
                  type="button"
                  className="viewas-item"
                  style={{ background: "#fef3c7", color: "#92400e", fontWeight: 800, marginBottom: 4 }}
                  onClick={() => {
                    setViewAsOpen(false);
                    void handleStopImpersonate();
                  }}
                >
                  <span>{tx("↩ Return to Superuser")}</span>
                </button>
              )}
              {viewAsTargets.map((t) => (
                <button
                  key={t.uid}
                  type="button"
                  className="viewas-item"
                  data-testid={"view-as-opt-" + t.uid}
                  onClick={() => {
                    setViewAsOpen(false);
                    void handleViewAsUser(t.uid);
                  }}
                >
                  <strong>{t.name}</strong>
                  <span className="va-sub">{t.subtitle.split(" · ").map((x) => tx(x)).join(" · ")}</span>
                </button>
              ))}
            </div>
          </>
        )}

        {isViewingAsOther && (
          <div className="impersonation-banner" data-testid="impersonation-banner" role="status">
            <span>
              👁 {tr(lang, "Viewing as")} <strong>{displayName(staff)}</strong> ({liveMode && liveUser ? tx(liveUser.role.toUpperCase()) : tx(staff.title)} · {tx(staff.dept)})
            </span>
            <div className="imp-actions">
              <button
                type="button"
                className="imp-return-btn"
                data-testid="stop-impersonate-btn"
                onClick={() => { void handleStopImpersonate(); }}
              >
                {tx("Return to Superuser")}
              </button>
            </div>
          </div>
        )}

        {showWorkspaceSwitcher && !hideWorkspaceSwitcherOnPersonal && (
          <div className="workspace-switcher" data-testid="workspace-switcher" role="tablist" aria-label={tx("Workspace Switcher")}>
            <span className="ws-label">{tx("View:")}</span>
            <button
              type="button"
              role="tab"
              aria-selected={activeWorkspace === "personal"}
              className={"ws-tab personal " + (activeWorkspace === "personal" ? "active" : "")}
              data-testid="ws-tab-personal"
              onClick={() => selectWorkspace("personal")}
            >
              {tx("Personal")}
            </button>
            {assignedRolesForMe.map((ar) => {
              const meta = getAssignableRoleMeta(ar);
              const isActive = activeWorkspace === ar;
              const pending = !isActive && meta.isManagerOrSup ? getWorkspacePendingCount(ar) : 0;
              return (
                <button
                  key={ar}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={"ws-tab " + (isActive ? "active" : "")}
                  data-testid={"ws-tab-" + ar}
                  onClick={() => selectWorkspace(ar)}
                >
                  <span>{meta.label}</span>
                  {pending > 0 && <span className="ws-badge">{pending}</span>}
                </button>
              );
            })}
          </div>
        )}

        {installBanner}

        {/* Auto-hiding Welcome Banner (3s) */}
        {showWelcome && (
          <div className="welcome-toast">
            <span>
              {tr(lang, "Welcome")}, <strong>{displayName(staff)}</strong> · {tx(staff.title)} ({tx(staff.dept)})
            </span>
            <button className="btn grey sm" style={{ padding: "2px 8px" }} onClick={ () => setShowWelcome(false)}>✕</button>
          </div>
)}

        {/* Offline Banner */}
        {!online && (
          <div className="offline-banner" style={{ marginTop: 8 }}>
            <span>{tx("⚠ Offline Mode — Clock-In/Out blocked; HK photos & checklists queue locally.")}</span>
            <button className="btn green sm" onClick={ () => { setOnline(true); pushToast("Back online · Hotel GPS connected"); }}>{tx("Go Online")}</button>
          </div>
)}

        <CameraSetupBanner onToast={pushToast} />
        {screen === "home" && hub === "personal" && <PhoneAlertsBanner onToast={pushToast} />}

        {/* Main Content */}
        <main className="app-main">
          {screen === "home" && hub === "personal" && sa.birthdayAnnouncementsEnabled !== false && (() => {
            const todayMmdd = klDateOffset(0).slice(5);
            const celebrants = sa.people.filter((p) => p.active !== false && String(p.birthday || "").slice(-5) === todayMmdd);
            if (celebrants.length === 0) return null;
            return (
              <div className="box soft" data-testid="home-birthday-line" style={{ marginBottom: 8 }}>
                <span className="small">{tx("Today's birthdays")}: {celebrants.map((p) => displayName(p)).join(", ")}</span>
              </div>
            );
          })()}
          {screen === "home" && hub === "personal" && (
            <div className="quick-top-row" data-testid="quick-top-row">
              <button className={"quick-tile announce-tile" + (canSeeGuestRequests ? "" : " announce-tile-full")} data-testid="staff-announcement-tile" onClick={ () => go("announcements")}>
                <span className="quick-ico purple"><Icon name="bell" size={16} /></span>
                <span className="quick-copy">
                  <span className="quick-title">{tr(lang, "Staff Announcement")}</span>
                </span>
                {(unreadAnnouncements > 0 || sa.announcements.length > 0) && <span className="tile-badge amber quick-badge" data-testid="staff-announcement-badge">{unreadAnnouncements > 0 ? unreadAnnouncements : sa.announcements.length}</span>}
              </button>
              {canSeeGuestRequests && (
                <button className="quick-tile" onClick={ () => go("guest_req")}>
                  <span className="quick-ico amber"><Icon name="bell" size={16} /></span>
                  <span className="quick-copy">
                    <span className="quick-title">{tr(lang, "Guest Requests")}</span>
                    <span className="quick-desc">{tr(lang, "Above-FOC FO release & delivery")}</span>
                  </span>
                  {openGuestReq > 0 && <span className="tile-badge quick-badge">{openGuestReq}</span>}
                </button>
              )}
            </div>
          )}
          {screen !== "home" && (
            <div className="subscreen-bar">
              <div className="subscreen-left">
                <button className="back-home-btn" data-testid="nav-back-btn" aria-label={tx("Back")} onClick={ () => goBack()}>
                  <Icon name="back" size={14} /> {tr(lang, "Back")}
                </button>
                <div style={{ minWidth: 0 }}>
                  <div className="subscreen-title">{tr(lang, meta.title)}</div>
                  <div className="subscreen-sub">{tr(lang, meta.sub)}</div>
                </div>
              </div>
              {screen === "attendance" && showViewToggle && (
                <span className="pill p-blue">{sa.attViewMode === "manager" ? tx("Manager") : tx("Personal")}</span>
)}
            </div>
)}

          {/* HOME SCREEN = functional hubs selected from the bottom navigation */}
          {screen === "home" && (
            <div>
              {hub === "personal" && (
              <section className="group-section">
                <div className="group-hdr">
                  <div className="group-title">
                    <Icon name="clock" size={15} /> {tr(lang, "Attendance & Time")}
                  </div>
                  {showViewToggle ? (
                    <div className="row-start" style={{ gap: 4 }}>
                      <button
                        className={"btn sm " + (sa.attViewMode === "personal" ? "blue" : "grey")}
                        style={{ padding: "3px 8px", fontSize: 11.5 }}
                        onClick={ () => setSa((p) => ({ ...p, attViewMode: "personal" }))}
                      >
                        {tr(lang, "Personal")}
                      </button>
                      <button
                        className={"btn sm " + (sa.attViewMode === "manager" ? "blue" : "grey")}
                        style={{ padding: "3px 8px", fontSize: 11.5 }}
                        onClick={ () => setSa((p) => ({ ...p, attViewMode: "manager" }))}
                      >
                        {tr(lang, "Manager")}
                      </button>
                    </div>
) : (
                    <span className="group-sub">{clockedIn ? tr(lang, "On Shift") : tr(lang, "Not Clocked In")}</span>
)}
                </div>
                <ClockCard sa={sa} setSa={setSa} staff={staff} onToast={pushToast} online={online} onEndShift={() => setEndWizardOpen(true)} />
                {renderTileGrid(group1Attendance)}
              </section>
              )}

              {hub === "housekeeping" && (
                <section className="group-section">
                  <div className="group-hdr">
                    <div className="group-title">
                      <Icon name="bed" size={15} /> {tx("Housekeeping & Rooms")}
                    </div>
                    <span className="group-sub">{dirtyRooms} {tx("dirty/cleaning")}</span>
                  </div>
                  {renderTileGrid([
                    ...(topUpAccess.canOpen
                      ? [{ id: "floor_topup", screen: "floor_topup" as ScreenId, title: "Floor Top-Up", desc: "Assigned linen store top-up", icon: "trolley" as const, tone: "amber" as const, featured: true, onOpen: () => openFloorTopUp() }]
                      : []),
                    ...group2Housekeeping.filter((t) => t.id !== "inspection" && t.id !== "shift_builder"),
                    ...(isHkRole || isHm || isAdminRole
                      ? [
                          { id: "fixtures", screen: "fixtures" as ScreenId, title: tx("Room Fixtures"), desc: tx("Kettle, mug & fixture checks"), icon: "sparkles" as const, tone: "amber" as const, badge: approvedFixtureBadge || undefined, badgeTone: "amber" as const },
                          { id: "extra_beds", screen: "extra_beds" as ScreenId, title: tx("Extra Beds"), desc: tx("Post-check-in setup & retrieval"), icon: "bed" as const, tone: "blue" as const, badge: postCheckinExtraBedBadge || undefined, badgeTone: "blue" as const },
                          { id: "staff_req", screen: "staff_req" as ScreenId, title: tx("Staff Requests"), desc: tx("Internal hotel requests"), icon: "message" as const, tone: "blue" as const },
                          { id: "block", screen: "block" as ScreenId, title: tx("Block / Unblock"), desc: tx("Request a room block or unblock"), icon: "lock" as const, tone: "slate" as const },
                          { id: "lost_found", screen: "lost_found" as ScreenId, title: tx("Lost & Found"), desc: tx("Guest items log & claim verification"), icon: "search" as const, tone: "slate" as const },
                        ]
                      : []),
                    ...group2Housekeeping.filter((t) => t.id === "inspection" || t.id === "shift_builder"),
                    ...(canSeeHkInventory
                      ? [
                          { id: "linen_inv", screen: "linen_inv" as ScreenId, title: tx("Linen Inventory"), desc: tx("Normal clean, stained & reorder alerts"), icon: "layers" as const, tone: "green" as const },
                          { id: "amenities_inv", screen: "amenities_inv" as ScreenId, title: tx("Amenities Inventory"), desc: tx("Store stock & reorder alerts"), icon: "cup" as const, tone: "amber" as const },
                        ]
                      : []),
                  ])}
                </section>
              )}

              {hub === "maintenance" && (
                <section className="group-section">
                  <div className="group-hdr">
                    <div className="group-title">
                      <Icon name="wrench" size={15} /> {tx("Maintenance")}
                    </div>
                    <span className="group-sub">{openMaint} {tx("open tasks")}</span>
                  </div>
                  {renderTileGrid([
                    { id: "m-my-open", screen: "maintenance" as ScreenId, title: tx("My Open Tasks"), desc: tx("Open tasks assigned to you"), icon: "wrench" as const, tone: "blue" as const, badge: myOpenMaintCount || undefined, onOpen: () => navigateTo({ screen: "maintenance", maintView: "my_open" }) },
                    { id: "m-all-open", screen: "maintenance" as ScreenId, title: tx("All Open Tasks"), desc: tx("All open tasks with assignees & dates"), icon: "clipboard" as const, tone: "amber" as const, badge: openMaint || undefined, badgeTone: "amber" as const, onOpen: () => navigateTo({ screen: "maintenance", maintView: "all_open" }) },
                    { id: "m-completed", screen: "maintenance" as ScreenId, title: tx("Completed Log"), desc: tx("Cleared tasks, timers, photos & Approve/Redo"), icon: "check" as const, tone: "green" as const, badge: completedMaintCount || undefined, onOpen: () => navigateTo({ screen: "maintenance", maintView: "completed" }) },
                    { id: "m-unassigned", screen: "maintenance" as ScreenId, title: tx("Unassigned Tasks"), desc: tx("Tasks waiting to be claimed or assigned"), icon: "bell" as const, tone: "red" as const, badge: unassignedMaintCount || undefined, badgeTone: "amber" as const, onOpen: () => navigateTo({ screen: "maintenance", maintView: "unassigned" }) },
                    ...(canSeeMaintInventory ? [{ id: "m-inventory", screen: "maintenance" as ScreenId, title: tx("Inventory List"), desc: tx("Maintenance spare parts & tools stock"), icon: "box" as const, tone: "slate" as const, onOpen: () => navigateTo({ screen: "maintenance", maintView: "inventory" }) }] : []),
                    ...(canSeeMaintTeamTools ? [{ id: "m-req-items", screen: "maintenance" as ScreenId, title: tx("Request for Items"), desc: tx("Submit parts purchase request to Manager"), icon: "message" as const, tone: "purple" as const, onOpen: () => navigateTo({ screen: "maintenance", maintView: "request_items" }) }] : []),
                    ...(canSeeMaintTeamTools ? [{ id: "m-pm", screen: "maintenance" as ScreenId, title: tx("Preventive Maintenance (PM)"), desc: tx("Scheduled preventive maintenance tasks"), icon: "settings" as const, tone: "slate" as const, onOpen: () => navigateTo({ screen: "maintenance", maintView: "pm" }) }] : []),
                  ])}
                </section>
              )}

              {hub === "frontoffice" && (
                <section className="group-section">
                  <div className="group-hdr">
                    <div className="group-title">
                      <Icon name="bell" size={15} /> {tx("Front Office")}
                    </div>
                  </div>
                  {renderTileGrid([
                    ...(role === "fo_hod" || isHm || isAdminRole
                      ? [{ id: "fo_dispatch", screen: "rooms" as ScreenId, title: tx("Room Dispatch"), desc: tx("3-filter checkout queue & click-to-reassign"), icon: "bed" as const, tone: "blue" as const }]
                      : []),
                    { id: "fo_fixtures", screen: "fixtures" as ScreenId, title: tx("Fixture Billing Decisions"), desc: tx("Review guest damage & fixture billing queue"), icon: "clipboard" as const, tone: "amber" as const },
                    ...group3GuestAndEng.filter((t) => t.id === "next_ready" || t.id === "block" || (t.id === "guest_req" && canSeeGuestRequests) || t.id === "extra_beds"),
                    ...group2Housekeeping.filter((t) => t.id === "pci"),
                    { id: "lost_found", screen: "lost_found" as ScreenId, title: tx("Lost & Found"), desc: tx("Guest items log & claim verification"), icon: "search" as const, tone: "slate" as const },
                  ])}
                </section>
              )}
            </div>
          )}

          {/* SUB-SCREENS */}
          {screen === "holidays" && SHOW_PUBLIC_HOLIDAYS_UI && (
            <MyHolidaysScreen sa={sa} setSa={setSa} staff={staff} onToast={pushToast} />
          )}
          {screen === "holidays" && !SHOW_PUBLIC_HOLIDAYS_UI && (() => {
            console.info("Holidays screen hidden: SHOW_PUBLIC_HOLIDAYS_UI is false");
            return <div data-testid="public-holidays-ui-hidden" hidden />;
          })()}
          {screen === "announcements" && (
            <AnnouncementsAndBirthdaysScreen sa={sa} setSa={setSa} staff={staff} onToast={pushToast} />
          )}
          {screen === "attendance" && (
            <AttendanceHub sa={sa} setSa={setSa} staff={staff} onToast={pushToast} online={online} tab={attTab} setTab={(t: string) => navigateTo({ attTab: t })} go={go} />
)}

          {screen === "leave" && (
            <LeaveModuleScreen
              sa={sa}
              setSa={setSa}
              state={state}
              setState={setState}
              staff={staff}
              onToast={pushToast}
              initialTab={leaveInitTab}
              key={meId + ":" + role + ":" + sa.attViewMode}
              managerView={sa.attViewMode === "manager" && (showViewToggle || (!liveMode && staff.role === "supervisor"))}
              elPreselectStaff={elTarget}
            />
)}

          {screen === "rooms" && (
            <RoomsAndInspectionScreen state={state} setState={setState} staff={staff} mode="rooms" onToast={pushToast} clockedIn={clockedIn} onClockIn={runDirectClockIn} sa={sa} focusRoomNumber={focusRoomNumber} onFocusRoomHandled={() => setFocusRoomNumber(null)} onNeedFloorTopUp={() => navigateTo({ screen: "floor_topup", hub: "housekeeping" })} />
)}

          {screen === "floor_topup" && (
            <FloorTopUpScreen state={state} setState={setState} staff={staff} onToast={pushToast} onDone={() => goBack()} />
)}

          {screen === "inspection" && (
            <RoomsAndInspectionScreen state={state} setState={setState} staff={staff} mode="inspection" onToast={pushToast} clockedIn={clockedIn} onClockIn={runDirectClockIn} sa={sa} />
)}

          {screen === "laundry" && (
            <LaundryScreen state={state} setState={setState} staff={staff} onToast={pushToast} clockedIn={clockedIn} onClockIn={runDirectClockIn} sa={sa} />
)}

          {screen === "other_duties" && (
            <OtherDutiesScreen state={state} setState={setState} staff={staff} onToast={pushToast} clockedIn={clockedIn} onClockIn={runDirectClockIn} sa={sa} />
)}

          {screen === "night_prep" && (
            <NightPrepScreen state={state} setState={setState} staff={staff} onToast={pushToast} clockedIn={clockedIn} onClockIn={runDirectClockIn} sa={sa} />
)}

          {screen === "pci" && (
            <PciScreen state={state} setState={setState} staff={staff} onToast={pushToast} />
)}

          {screen === "next_ready" && (
            <NextReadyRoomScreen state={state} setState={setState} staff={staff} onToast={pushToast} sa={sa} />
)}

          {screen === "extra_beds" && (
            <ExtraBedsScreen state={state} setState={setState} staff={staff} onToast={pushToast} />
)}

          {screen === "linen_inv" && (canSeeHkInventory ? (
            <LinenInventoryScreen state={state} setState={setState} staff={staff} onToast={pushToast} sa={sa} />
) : (
            <div className="box amber" data-testid="hk-inventory-denied">{tx("Housekeeping / Linen / Amenities / Fixtures inventory is visible only to HK Supervisor, HK Manager, Accounts, HM, Admin, and Superuser.")}</div>
)
)}

          {screen === "amenities_inv" && (canSeeHkInventory ? (
            <AmenitiesInventoryScreen state={state} setState={setState} staff={staff} onToast={pushToast} sa={sa} />
) : (
            <div className="box amber" data-testid="hk-inventory-denied">{tx("Housekeeping / Linen / Amenities / Fixtures inventory is visible only to HK Supervisor, HK Manager, Accounts, HM, Admin, and Superuser.")}</div>
)
)}

          {screen === "full_inventory" && (canSeeHkInventory ? (
            <FullInventoryScreen state={state} staff={staff} sa={sa} />
) : (
            <div className="box amber" data-testid="hk-inventory-denied">{tx("Housekeeping / Linen / Amenities / Fixtures inventory is visible only to HK Supervisor, HK Manager, Accounts, HM, Admin, and Superuser.")}</div>
)
)}

          {screen === "fixtures" && (
            <RoomFixturesScreen state={state} setState={setState} staff={staff} onToast={pushToast} />
)}

          {screen === "guest_req" && canSeeGuestRequests && (
            <RequestsScreen state={state} setState={setState} staff={staff} kind="guest" onToast={pushToast} sa={sa} />
)}
          {screen === "guest_req" && !canSeeGuestRequests && (
            <div className="box amber" data-testid="guest-requests-denied">{tx("Guest Requests are visible only to Front Office staff, Managers, HODs, HM, Admin, and Superuser.")}</div>
          )}

          {screen === "staff_req" && (
            <RequestsScreen state={state} setState={setState} staff={staff} kind="staff" onToast={pushToast} sa={sa} />
)}

          {screen === "maintenance" && (
            <MaintenanceScreen key={maintView} state={state} setState={setState} staff={staff} onToast={pushToast} initialView={maintView} canSeeInventory={canSeeMaintInventory} canSeeTeamTools={canSeeMaintTeamTools} />
)}

          {screen === "block" && (
            <BlockUnblockScreen state={state} setState={setState} staff={staff} onToast={pushToast} canSeeAll={canSeeAllBlockRequests} />
)}

          {screen === "lost_found" && (
            <LostFoundScreen state={state} setState={setState} staff={staff} onToast={pushToast} />
)}

          {screen === "shift_builder" && (
            <ShiftBuilderScreen
              state={state}
              setState={setState}
              staff={staff}
              onToast={pushToast}
              sa={sa}
              setSa={setSa}
              onLaunchEl={(name) => {
                const match = sa.people.find((p) => displayName(p) === name);
                setSa((p) => ({ ...p, attViewMode: "manager" }));
                openLeaveTab("el", match?.id || (liveMode ? "" : "att-0009"));
              }}
            />
)}

          {screen === "reports" && (
            <ReportsHubScreen sa={sa} setSa={setSa} state={state} staff={staff} onToast={pushToast} />
)}

          {screen === "on_duty" && canSeeOnDuty && (
            <OnDutyScreen />
          )}

          {screen === "audit_log" && (
            <AuditLogScreen sa={sa} staff={staff} />
)}

          {(screen === "settings" || screen === "admin_hub") && (
            <AdminSettingsWizard state={state} setState={setState} sa={sa} setSa={setSa} staff={staff} onToast={pushToast} canImpersonate={isRealSuperuser} onViewAsUser={(uid) => { void handleViewAsUser(uid); }} canEditMaintInventory={canEditMaintInventory}
              currentUserId={meId}
              onToggleUserActive={async (uid, active) => {
                if (isLiveServerMode()) await apiSetUserActive(uid, active);
              }}
              onDeleteUser={async (uid) => {
                if (isLiveServerMode()) await apiDeleteUser(uid);
              }} />
)}

          {/* ALERTS TAB — Unified Notifications Inbox */}
          {screen === "alerts" && (
            <div>
              <div className="box row">
                <div>
                  <h3 className="h3" style={{ marginBottom: 2 }}>{tx("Unified Notifications (")}{visibleNotifs.length})</h3>
                  <div className="small">{tx("Scoped to")} {isHm || isAdminRole ? tx("All Departments") : isHrRole ? tx("HR · Attendance, Leave & Operational Hours") : tx(staff.dept)} · {unreadNotifs} {tx("unread")}</div>
                </div>
                {unreadNotifs > 0 && (
                  <button
                    className="btn outline sm"
                    onClick={ () => {
                      setSa((p) => ({ ...p, notifs: p.notifs.map((n) => visibleNotifs.some((v) => v.id === n.id) ? markNotifReadBy(n, viewerStaffId) : n) }));
                      pushToast("All notifications marked read");
                    }}
                  >
                    {tx("Mark All Read")}
                  </button>
)}
              </div>
              {visibleNotifs.length === 0 && (
                <div className="box small">{tx("No alerts for your role right now.")}</div>
)}
              {visibleNotifs.map((n) => (
                <div key={n.id} className={"box " + (!isNotifReadBy(n, viewerStaffId) ? "soft" : "")} style={{ borderLeft: !isNotifReadBy(n, viewerStaffId) ? "4px solid #0b63d6" : undefined, cursor: "pointer" }} onClick={ () => { setSa((p) => ({ ...p, notifs: p.notifs.map((x) => x.id === n.id ? markNotifReadBy(x, viewerStaffId) : x) })); if (liveMode && !n.id.startsWith("derived-")) void apiMarkNotificationRead(n.id).catch((err) => { console.info("Mark notification read failed: " + (err instanceof Error ? err.message : String(err))); }); if (isFloorTopUpAlert(n)) { openFloorTopUp(); return; } const roomNumber = extractAssignedRoomNumber(n); if (roomNumber) { openAssignedRoomFromAlert(roomNumber); return; } if (n.attTab) openAttendanceTab(n.attTab); else go(n.target); }}>
                  <div className="row">
                    <div>
                      <span className={"pill p-" + n.tone} style={{ marginRight: 6 }}>{tx(n.dept)}</span>
                      <strong>{nicknameText(n.title)}</strong>
                    </div>
                    <span className="small">{n.at}</span>
                  </div>
                  <div className="small" style={{ marginTop: 4 }}>{nicknameText(n.sub)}</div>
                </div>
))}
            </div>
)}

          {/* MORE TAB — Inventory, Reports, Audit, Admin, Language & Profile */}
          {screen === "more" && (
            <div>
              <div className="box">
                <div className="row">
                  <div>
                    <h3 className="h3" style={{ marginBottom: 2 }}>{displayName(staff)}</h3>
                    <div className="small">{tx(staff.title)} · {tx(staff.dept)} · {mePerson?.shift || tx("Standard Shift")}</div>
                  </div>
                  {!liveMode && <button className="btn outline sm" onClick={ () => setDrawerOpen(true)}>{tx("Switch Role")}</button>}
                </div>
              </div>

              <section className="group-section">
                <div className="group-hdr">
                  <div className="group-title">{tx("Quick Tools & Administration")}</div>
                </div>
                {renderTileGrid([
                  ...(canSeeHkInventory
                    ? [
                        { id: "m-inv", screen: "full_inventory" as ScreenId, title: tx("Full Inventory"), desc: tx("Linen, Amenities, Fixtures"), icon: "box" as const, tone: "blue" as const },
                        { id: "m-linen", screen: "linen_inv" as ScreenId, title: tx("Linen Store Count"), desc: tx("Normal & Stained ledger"), icon: "layers" as const, tone: "green" as const },
                        { id: "m-amen", screen: "amenities_inv" as ScreenId, title: tx("Amenities Store"), desc: tx("Stock & quick restock"), icon: "cup" as const, tone: "amber" as const },
                      ]
                    : []),
                  ...liveBoardTiles.map((t) => ({ ...t, id: "m-live" })),
                  ...(canSeeOnDuty
                    ? [{ id: "m-onduty", screen: "on_duty" as ScreenId, title: tx("On Duty"), desc: tx("Who is working, including OT"), icon: "users" as const, tone: "green" as const }]
                    : []),
                  ...(isHod || isHrRole || isHm || isAdminRole
                    ? [{ id: "m-rep", screen: "reports" as ScreenId, title: tx("Reports Hub"), desc: tx("CSV/PDF & Excel Export/Import"), icon: "clipboard" as const, tone: "green" as const }]
                    : []),
                  ...(showAudit
                    ? [{ id: "m-aud", screen: "audit_log" as ScreenId, title: tx("Audit Log"), desc: tx("Immutable activity trail"), icon: "search" as const, tone: "slate" as const }]
                    : []),
                  ...(showAdminSettings
                    ? [{ id: "m-adm", screen: "settings" as ScreenId, title: tx("Admin Settings"), desc: tx("Guided Setup & Validator"), icon: "settings" as const, tone: "purple" as const }]
                    : []),
                  ...(!showHkHub && (isHrRole || serverRoles.some((r) => r === "fo_hod" || r === "maint_hod" || r === "accounts_hod" || r === "hr"))
                    ? [{ id: "m-duties", screen: "other_duties" as ScreenId, title: tx("Other / Public Duties"), desc: tx("Public area duties & status"), icon: "clipboard" as const, tone: "slate" as const }]
                    : []),
                  ...(!showFoHub
                    ? [{ id: "m-block", screen: "block" as ScreenId, title: tx("Room Block / Unblock"), desc: tx("Requests & live PMS blocked rooms"), icon: "lock" as const, tone: "slate" as const }]
                    : []),
                  { id: "m-lf", screen: "lost_found" as ScreenId, title: tx("Lost & Found"), desc: tx("Guest items log"), icon: "search" as const, tone: "slate" as const },
                  { id: "m-sreq", screen: "staff_req" as ScreenId, title: tx("Staff Requests"), desc: tx("Internal hotel requests"), icon: "message" as const, tone: "blue" as const },
                ])}
              </section>

              <div className="box">
                <h3 className="h3" style={{ marginBottom: 6 }}>{tx("App Language (8 Attendance v33 Languages)")}</h3>
                <div className="row-start" style={{ flexWrap: "wrap", gap: 6 }}>
                  {sa.languages.filter((l) => l.active).map((l) => (
                    <button
                      key={l.id}
                      className={"btn sm " + (lang === l.id ? "blue" : "grey")}
                      onClick={ () => { setLang(l.id); setSa((p) => ({ ...p, lang: l.id })); pushToast(tr(l.id, "Language set to") + " " + l.label + " (" + l.short + ")"); }}
                    >
                      {l.label} ({l.short})
                    </button>
))}
                </div>
              </div>
            </div>
)}
        </main>

        {/* 6 functional bottom navigation headings */}
        <nav className="bottom-nav" aria-label={tx("Main navigation")} style={{ gridTemplateColumns: "repeat(" + navTabCount + ", minmax(0, 1fr))" }}>
          <button className={screen === "home" && hub === "personal" ? "active" : ""} onClick={ () => openHub("personal")}>
            <Icon name="layers" size={18} />
            <span>{tr(lang, "Personal")}</span>
          </button>
          {showHkHub && (
          <button className={screen === "home" && hub === "housekeeping" ? "active" : ""} onClick={ () => openHub("housekeeping")}>
            <Icon name="bed" size={18} />
            <span>{tr(lang, "Housekeeping")}</span>
          </button>
          )}
          {showMaintHub && (
          <button className={screen === "home" && hub === "maintenance" ? "active" : ""} onClick={ () => openHub("maintenance")}>
            <Icon name="wrench" size={18} />
            <span>{tr(lang, "Maintenance")}</span>
          </button>
          )}
          {showFoHub && (
          <button className={screen === "home" && hub === "frontoffice" ? "active" : ""} onClick={ () => openHub("frontoffice")}>
            <Icon name="bell" size={18} />
            <span>{tr(lang, "Front Office")}</span>
          </button>
          )}
          <button className={screen === "alerts" ? "active" : ""} onClick={ () => go("alerts")}>
            <Icon name="bell" size={18} />
            <span>{tr(lang, "Alerts")}</span>
            {unreadNotifs > 0 && <span className="bn-badge">{unreadNotifs}</span>}
          </button>
          {showMoreTab && (
          <button className={screen === "more" ? "active" : ""} onClick={ () => go("more")}>
            <Icon name="settings" size={18} />
            <span>{tr(lang, "More")}</span>
          </button>
          )}
        </nav>

       
        {endWizardOpen && (
          <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={tx("End Shift")} data-testid="end-shift-wizard" onClick={() => setEndWizardOpen(false)}>
            <div className="modal-card" style={{ maxHeight: "90vh", overflowY: "auto" }} onClick={(e) => e.stopPropagation()}>
              <div className="row" style={{ marginBottom: 8 }}>
                <div>
                  <h3 className="h3" style={{ marginBottom: 2 }}>{tr(lang, "End Shift")}</h3>
                  <div className="small">{role === "attendant" ? tx("Check your assigned Floor Linen Store and return everything to Main HK Store.") : tx("Review Floor Linen Store checks and damaged fixture returns.")}</div>
                </div>
                <button className="btn grey sm" onClick={() => setEndWizardOpen(false)}>✕</button>
              </div>
              {(role === "attendant" && !isNightHkCode) || state.floorStores.some((s) => s.endShiftUid === selfAttendant(state, staff).uid) ? (
                <EndShiftCheck state={state} setState={setState} staff={staff} onToast={pushToast} />
              ) : role !== "night_hk" && role !== "attendant" ? (
                <div className="box" data-testid="end-shift-overview">
                  {state.floorStores.map((s) => (
                    <div key={s.floor} className="row small" style={{ padding: "3px 0", gap: 6, flexWrap: "wrap" }}>
                      <span>{s.name}</span>
                      <strong>{s.reconciliation ? "" + tx("Reconciled by") + " " + shownStaffName(s.reconciliation.by) : s.endShiftName ? "" + tx("Checking:") + " " + shownStaffName(s.endShiftName, s.endShiftUid) : tx("Not checked")}</strong>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="box small">{tx("Night Shift ends with your Attendance clock-out.")}</div>
              )}

              <div className="box soft" style={{ marginTop: 8 }}>
                <div className="small" style={{ fontWeight: 700, marginBottom: 4 }}>{tx("Return Damaged Room Fixtures (")}{damagedFixturesToReturn.length})</div>
                {damagedFixturesToReturn.length === 0 ? (
                  <div className="small">{tx("No damaged fixtures pending return.")}</div>
                ) : (
                  damagedFixturesToReturn.map((fi) => (
                    <div key={fi.id} className="box" style={{ marginBottom: 6, padding: 8 }}>
                      <div className="small"><strong>{tx("Room")} {fi.room} · {fi.qty}× {fi.item}</strong> ({fi.issue})</div>
                      <div className="small" style={{ marginBottom: 6 }}>{tx("Requires HK Supervisor / Manager approval: Repair or Discard")}</div>
                      {(role === "supervisor" || role === "hod" || isHm || isAdminRole) ? (
                        <div className="row-start" style={{ gap: 6 }}>
                          <button
                            className="btn blue sm"
                            onClick={() => {
                              setState((prev) => ({
                                ...prev,
                                fixtureInventory: { ...prev.fixtureInventory, [fi.item]: (prev.fixtureInventory[fi.item] ?? 10) + fi.qty },
                                fixtureIncidents: prev.fixtureIncidents.map((x) =>
                                  x.id === fi.id ? { ...x, damagedReturned: true, endShiftDisposition: "Repair", endShiftApprovedBy: staff.shortLabel, status: "Closed (Repair)" } : x
                                ),
                              }));
                              pushToast("Damaged " + fi.item + " approved for Repair (inventory updated)");
                            }}
                          >
                            {tx("Repair")}
                          </button>
                          <button
                            className="btn red sm"
                            onClick={() => {
                              setState((prev) => ({
                                ...prev,
                                fixtureIncidents: prev.fixtureIncidents.map((x) =>
                                  x.id === fi.id ? { ...x, damagedReturned: true, endShiftDisposition: "Discard", endShiftApprovedBy: staff.shortLabel, status: "Closed (Discard)" } : x
                                ),
                              }));
                              pushToast("Damaged " + fi.item + " approved for Discard (written off)");
                            }}
                          >
                            {tx("Discard")}
                          </button>
                        </div>
                      ) : (
                        <span className="pill p-amber">{tx("Awaiting HK Supervisor / Manager (Repair or Discard)")}</span>
                      )}
                    </div>
                  ))
                )}
              </div>

            </div>
          </div>
        )}

        {/* Toast */}
        {toast && <div className="toast">{toast}</div>}

        {/* Slide-Over Role & Testing Controls Drawer */}
        {!liveMode && drawerOpen && (
          <div className="drawer-backdrop" onClick={ () => setDrawerOpen(false)}>
            <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
              <div className="row">
                <div>
                  <h3 className="h3" style={{ marginBottom: 2 }}>{tx("Switch Role & Test Controls")}</h3>
                  <div className="small">{tx("Preview-only controls (never affects live Attendance)")}</div>
                </div>
                <button className="btn grey sm" onClick={ () => setDrawerOpen(false)}>✕</button>
              </div>

              <div>
                <div className="small" style={{ fontWeight: 800, marginBottom: 6 }}>{tx("Active Role (13 Roles · incl. Superuser)")}</div>
                <div className="role-grid">
                  {(["attendant", "night_hk", "supervisor", "hod", "fo", "fo_hod", "engineering", "accounts_staff", "accounts_hod", "hr", "hm", "admin", "superuser"] as typeof ROLE_ORDER).map((r) => (
                    <button
                      key={r}
                      className={"role-pill-btn " + (role === r ? "active" : "")}
                      onClick={ () => switchRole(r)}
                    >
                      <strong>{displayName(STAFF_PROFILES[r])}</strong>
                      <span>{({
                        attendant: tx("HK Attendant · Housekeeping"),
                        night_hk: tx("Night HK · Housekeeping"),
                        supervisor: tx("HK Supervisor · Housekeeping"),
                        hod: tx("HK HOD / Manager · Housekeeping"),
                        fo: tx("Front Office Staff · Front Office"),
                        fo_hod: tx("Front Office HOD · Front Office"),
                        engineering: tx("Maintenance · HOD"),
                        accounts_staff: tx("Accounts Staff · Accounts"),
                        accounts_hod: tx("Accounts Manager · Accounts"),
                        hr: tx("HR · Admin & Finance"),
                        hm: tx("Hotel Manager (HM)"),
                        admin: tx("Admin"),
                        superuser: tx("Superuser · Dept: None"),
                      } as Record<string, string>)[r]}</span>
                    </button>
))}
                </div>
              </div>

              {role === "admin" && (
                <div className="box soft" style={{ marginBottom: 0 }}>
                  <div className="row">
                    <div>
                      <strong className="small">{tx("Admin + HM Dual-Role")}</strong>
                      <div className="small">{tx("Enables HM final approvals for Admin")}</div>
                    </div>
                    <button
                      className={"btn sm " + (sa.adminDualHm ? "green" : "grey")}
                      onClick={ () => {
                        setSa((p) => ({ ...p, adminDualHm: !p.adminDualHm }));
                        pushToast(!sa.adminDualHm ? "Admin + HM dual-role ON" : "Admin-only mode ON");
                      }}
                    >
                      {sa.adminDualHm ? tx("ON") : tx("OFF")}
                    </button>
                  </div>
                </div>
)}

              <div className="box soft" style={{ marginBottom: 0 }}>
                <div className="small" style={{ fontWeight: 800, marginBottom: 8 }}>{tx("Preview & Network Simulators")}</div>
                <div className="row-start" style={{ flexWrap: "wrap", gap: 6 }}>
                  <button className={"btn sm " + (online ? "green" : "red")} onClick={ () => setOnline((v) => !v)}>
                    {online ? tx("● Online (GPS Ready)") : tx("● Offline Mode")}
                  </button>
                  <button className={"btn sm " + (phoneFrame ? "blue" : "grey")} onClick={ () => setPhoneFrame((v) => !v)}>
                    {phoneFrame ? tx("Phone Frame ON") : tx("Desktop / Auto")}
                  </button>
                  <button className="btn grey sm" data-testid="sign-out-btn" onClick={ () => { void handleSignOut(); }}>
                    {liveMode ? tx("Sign Out") : tx("Sign-In Screen")}
                  </button>
                  <button className="btn red sm" onClick={resetAll}>
                    {tx("Reset Demo Data")}
                  </button>
                  <button className="btn sm blue" onClick={runLiveDaySim}>{simRan ? tx("↻ Re-run Day Sim") : tx("▶ Run Live Day Sim")}</button>
                  <button className="btn sm grey" onClick={() => { setState((prev) => ({ ...prev, floorStores: prev.floorStores.map((s) => ({ ...s, stocked: {}, toppedUp: {}, taken: {}, returned: {}, topUps: [] })) })); pushToast("Preview Floor Linen Store stock emptied"); }}>{tx("Empty Floor Linen Stores")}</button>
                </div>
              </div>
            </div>
          </div>
)}
      </div>
    </div>
);
}

const styleEl = document.createElement("style");
styleEl.textContent = APP_CSS;
document.head.appendChild(styleEl);

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<App />);
}

