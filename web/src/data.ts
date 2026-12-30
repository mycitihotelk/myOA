import type { OccupancyForecastDay } from "./apiClient";
import { addStock, defaultRoomNeed, emptyFloorStores, logRoomStock, stockFloorStore, type FloorLinenStore, type Stock } from "./hkWorkflowCore";
import {
  StaffProfile, RoleId, RoomItem, HkAttendant, PciRequest,
  DutyTask, NightJdTask, ExternalBatch, FixtureIncident, RequestTicket,
  MaintenanceTicket, BlockRequest, LostFoundItem, AppSettings, MaintInventoryItem, MaintPurchaseRequest, PmTask, LinenKey, AmenityKey, ServiceRequestTask, RoomType, HkShiftInfo
} from "./types";

export const LINEN_KEYS: LinenKey[] = ["Bedsheet T", "Bedsheet Q", "Duvet T", "Duvet Q", "P.case", "B.towel", "B.mat"];
export const AMENITY_KEYS: AmenityKey[] = ["Coffee", "Sugar", "Tea", "Creamer", "Stirrer", "Soap", "Bath gel", "Shampoo", "Tissue roll", "Plastic bag (blue)", "Plastic bag (white)"];

export const STAFF_PROFILES: Record<RoleId, StaffProfile> = {
  attendant: { role: "attendant", name: "Siti Aminah", nickname: "Siti", title: "HK Attendant (Day)", shortLabel: "Siti (HK Attendant)", phone: "+60 12-310 4407", email: "siti@mycitihotel.com", dept: "Housekeeping" },
  night_hk: { role: "night_hk", name: "Yuvaraj Krishnan", nickname: "Yuva", title: "HK Attendant (Night Shift)", shortLabel: "Yuva (Night HK)", phone: "+60 12-310 4412", email: "yuva@mycitihotel.com", dept: "Housekeeping" },
  supervisor: { role: "supervisor", name: "Nurul Huda", nickname: "Nurul", title: "HK Supervisor", shortLabel: "Nurul (HK Supervisor)", phone: "+60 12-310 4403", email: "nurul@mycitihotel.com", dept: "Housekeeping" },
  hod: { role: "hod", name: "Farah Nadia", nickname: "Farah", title: "HK Manager (HOD)", shortLabel: "Farah (HK HOD)", phone: "+60 12-310 4402", email: "farah@mycitihotel.com", dept: "Housekeeping" },
  fo: { role: "fo", name: "Mohamad Amir", nickname: "Amir", title: "Front Office Staff", shortLabel: "Amir (Front Office)", phone: "+60 12-310 4405", email: "amir@mycitihotel.com", dept: "Front Office" },
  fo_hod: { role: "fo_hod", name: "Zainab Omar", nickname: "Zainab", title: "Front Office Manager (HOD)", shortLabel: "Zainab (FO HOD)", phone: "+60 12-310 4415", email: "zainab@mycitihotel.com", dept: "Front Office" },
  engineering: { role: "engineering", name: "Hafiz Rahman", nickname: "Hafiz", title: "Maintenance Staff / HOD", shortLabel: "Hafiz (Maintenance HOD)", phone: "+60 12-310 4406", email: "hafiz@mycitihotel.com", dept: "Maintenance" },
  hm: { role: "hm", name: "Harvinder Singh", nickname: "Harvinder", title: "Hotel Manager (HM)", shortLabel: "Harvinder (HM)", phone: "+60 12-310 4401", email: "harvinder@mycitihotel.com", dept: "Admin & Finance" },
  hr: { role: "hr", name: "Aina Sofea", nickname: "Aina", title: "HR", shortLabel: "Aina (HR)", phone: "+60 12-310 4404", email: "aina@mycitihotel.com", dept: "Admin & Finance" },
  admin: { role: "admin", name: "Irfan Hakim", nickname: "Irfan", title: "Admin", shortLabel: "Irfan (Admin)", phone: "+60 12-310 4400", email: "admin@mycitihotel.com", dept: "Admin & Finance" },
  accounts_staff: { role: "accounts_staff", name: "Accounts Staff", nickname: "Accounts Staff", title: "Accounts Staff", shortLabel: "Accounts Staff", phone: "", email: "", dept: "Accounts" },
  accounts_hod: { role: "accounts_hod", name: "Accounts Manager", nickname: "Accounts Manager", title: "Accounts Manager", shortLabel: "Accounts Manager", phone: "", email: "", dept: "Accounts" },
  superuser: { role: "superuser", name: "System Superuser", nickname: "Superuser", title: "Superuser", shortLabel: "Superuser", phone: "+60 12-310 4499", email: "superuser@mycitihotel.com", dept: "None" },
};

export const ROLE_ORDER: RoleId[] = ["attendant", "night_hk", "supervisor", "hod", "fo", "fo_hod", "engineering", "accounts_staff", "accounts_hod", "hm", "hr", "admin", "superuser"];

export function makeDefaultFixtures(){
  return [
    { id: "mug", name: "Drinking mug", expected: 2, qty: 2, issue: null as null | "Broken" | "Missing", note: "", photo: false },
    { id: "kettle", name: "Hot water kettle", expected: 1, qty: 1, issue: null as null | "Broken" | "Missing", note: "", photo: false },
    { id: "container", name: "Amenities container", expected: 1, qty: 1, issue: null as null | "Broken" | "Missing", note: "", photo: false },
    { id: "tray", name: "Tray", expected: 1, qty: 1, issue: null as null | "Broken" | "Missing", note: "", photo: false },
    { id: "glass", name: "Toothbrush glass holder", expected: 1, qty: 1, issue: null as null | "Broken" | "Missing", note: "", photo: false },
  ];
}

export function emptyStained(): Record<LinenKey, number> {
  return { "Bedsheet T": 0, "Bedsheet Q": 0, "Duvet T": 0, "Duvet Q": 0, "P.case": 0, "B.towel": 0, "B.mat": 0 };
}

export interface TopUpDuty {
  floor: number;
  assigneeUid: string;
  assigneeName: string;
  room: string;
  items: Stock;
  assignedAt: string;
  dueAt: string;
}

export interface TopUpReassignmentNotice {
  id: string;
  floor: number;
  toUid: string;
  newAssigneeUid: string;
  newAssigneeName: string;
  reassignedAt: string;
}

export interface HkWorkflowLive {
  date: string;
  serviceDate: string;
  queue: Array<{ taskId: string; room: string; floor: number; kind: "checkout" | "stayover"; code: string; priority: string; queuedAt: string; need: Stock; reason?: string }>;
  extraBeds: Record<string, { by: string; at: string }>;
  shortages?: Record<string, Stock>;
  topUpDuties?: Record<string, TopUpDuty>;
  topUpReassignmentNotices?: TopUpReassignmentNotice[];
  prep?: Record<string, Array<{ floor: number; rooms: string[]; need: Stock }>>;
  lastPmsSyncAt?: string | null;
}

export function createInitialState(){
  const rooms: RoomItem[] = [
    {
      id: "r301", number: "301", floor: 3, type: "Deluxe", kind: "Checkout", cleaningChecklistType: "VD", priority: "Early Check-in",
      status: "Cleaning", assignedTo: "Siti", startedAt: "10:12 AM", remainingMin: 11, nextArrival: "1:00 PM",
      beforePhoto: true, afterPhoto: false, amenitiesChecked: true,
      fixtures: makeDefaultFixtures(), stained: emptyStained(),
    },
    {
      id: "r304", number: "304", floor: 3, type: "Family", kind: "Checkout", priority: "VIP",
      status: "Dirty", assignedTo: "Siti", nextArrival: "2:00 PM",
      extraBed: true, extraBedBy: "Amir (Front Office)", extraBedAt: "7:40 AM",
      extraBedStatus: "pending_add", extraBedTiming: "pre_checkin", extraBedAssignedAttendant: "Siti", extraBedReturnAt: "2026-12-26 11:00 AM",
      beforePhoto: false, afterPhoto: false, amenitiesChecked: false,
      fixtures: makeDefaultFixtures(), stained: emptyStained(),
    },
    {
      id: "r306", number: "306", floor: 3, type: "Standard", kind: "Checkout", priority: "Normal",
      adhocItems: [{ item: "Extra pillow", qty: 1, deliveredBy: "Siti (HK Attendant)", at: "19 Dec, 03:20 PM" }, { item: "B.towel", qty: 2, deliveredBy: "Yuva (Night HK)", at: "19 Dec, 11:40 PM" }],
      status: "Dirty", assignedTo: "Siti", nextArrival: "3:00 PM",
      beforePhoto: false, afterPhoto: false, amenitiesChecked: false,
      fixtures: makeDefaultFixtures(), stained: emptyStained(),
    },
    {
      id: "r309", number: "309", floor: 3, type: "Standard", kind: "Stayover", cleaningChecklistType: "REFILL", priority: "Normal",
      status: "Dirty", assignedTo: "Siti", beforePhoto: false, afterPhoto: false, amenitiesChecked: false,
      fixtures: makeDefaultFixtures(), stained: emptyStained(),
    },
    {
      id: "r308", number: "308", floor: 3, type: "Standard", kind: "Stayover", cleaningChecklistType: "FMK", priority: "Normal",
      extraBed: true, extraBedBy: "Amir (Front Office)", extraBedAt: "10:35 AM", extraBedStatus: "pending_add", extraBedTiming: "post_checkin", extraBedAssignedAttendant: "Siti", extraBedReturnAt: "2026-12-27 11:00 AM",
      guestRequestStayover: true, status: "Dirty", assignedTo: "Siti",
      beforePhoto: false, afterPhoto: false, amenitiesChecked: false,
      fixtures: makeDefaultFixtures(), stained: emptyStained(),
    },
    {
      id: "r305", number: "305", floor: 3, type: "Standard", kind: "Stayover", cleaningChecklistType: "MK", priority: "Normal",
      status: "Ready for Inspection", assignedTo: "Siti", startedAt: "9:30 AM", finishedAt: "9:52 AM",
      finishedBy: "Siti (HK Attendant)", waitingMin: 26, nextArrival: "Stayover",
      beforePhoto: true, afterPhoto: true, amenitiesChecked: true,
      fixtures: makeDefaultFixtures(), stained: { "Bedsheet T": 0, "Bedsheet Q": 1, "Duvet T": 0, "Duvet Q": 0, "P.case": 0, "B.towel": 1, "B.mat": 0 },
    },
    {
      id: "r201", number: "201", floor: 2, type: "Deluxe", kind: "Checkout", priority: "Early Check-in",
      status: "Ready for Inspection", assignedTo: "Mina", startedAt: "9:15 AM", finishedAt: "9:44 AM",
      finishedBy: "Mina (HK Attendant)", waitingMin: 34, nextArrival: "12:30 PM",
      beforePhoto: true, afterPhoto: true, amenitiesChecked: true,
      fixtures: makeDefaultFixtures(), stained: { "Bedsheet T": 0, "Bedsheet Q": 0, "Duvet T": 0, "Duvet Q": 0, "P.case": 1, "B.towel": 0, "B.mat": 0 },
    },
    {
      id: "r203", number: "203", floor: 2, type: "Standard", kind: "Checkout", priority: "Normal",
      status: "Cleaning", assignedTo: "Mina", startedAt: "10:05 AM", remainingMin: 18, nextArrival: "2:30 PM",
      beforePhoto: true, afterPhoto: false, amenitiesChecked: false,
      fixtures: makeDefaultFixtures(), stained: emptyStained(),
    },
    {
      id: "r205", number: "205", floor: 2, type: "Standard", kind: "Checkout", priority: "Normal",
      status: "Released", assignedTo: "Mina", startedAt: "8:35 AM", finishedAt: "9:05 AM",
      finishedBy: "Mina (HK Attendant)", inspectedAt: "9:14 AM", inspectedBy: "Nurul (Supervisor)",
      beforePhoto: true, afterPhoto: true, amenitiesChecked: true,
      fixtures: makeDefaultFixtures(), stained: emptyStained(),
    },
    {
      id: "r401", number: "401", floor: 4, type: "Family", kind: "Checkout", priority: "Urgent",
      status: "Cleaning", assignedTo: "Rani", startedAt: "9:58 AM", remainingMin: 7, nextArrival: "12:45 PM",
      beforePhoto: true, afterPhoto: false, amenitiesChecked: true,
      fixtures: makeDefaultFixtures(), stained: emptyStained(),
    },
    {
      id: "r402", number: "402", floor: 4, type: "Deluxe", kind: "Checkout", priority: "Normal",
      status: "Released", assignedTo: "Rani", startedAt: "8:40 AM", finishedAt: "9:12 AM",
      finishedBy: "Rani (HK Attendant)", inspectedAt: "9:22 AM", inspectedBy: "Nurul (Supervisor)",
      beforePhoto: true, afterPhoto: true, amenitiesChecked: true,
      fixtures: makeDefaultFixtures(), stained: emptyStained(),
    },
    {
      id: "r405", number: "405", floor: 4, type: "Family", kind: "Checkout", priority: "Normal",
      status: "Released", assignedTo: "Rani", startedAt: "8:20 AM", finishedAt: "8:55 AM",
      finishedBy: "Rani (HK Attendant)", inspectedAt: "9:08 AM", inspectedBy: "Nurul (Supervisor)",
      beforePhoto: true, afterPhoto: true, amenitiesChecked: true,
      fixtures: makeDefaultFixtures(), stained: emptyStained(),
    },
    {
      id: "r408", number: "408", floor: 4, type: "Standard", kind: "Checkout", priority: "Normal",
      status: "Blocked", assignedTo: "Rani",
      pmsBlockedBy: "Amir", pmsBlockedAt: "2026-12-20T09:10:00+08:00", pmsBlockReason: "AC compressor leaking water onto carpet",
      beforePhoto: false, afterPhoto: false, amenitiesChecked: false,
      fixtures: makeDefaultFixtures(), stained: emptyStained(),
    },
    {
      id: "r307", number: "307", floor: 3, type: "Standard", kind: "Checkout", priority: "Urgent",
      status: "Dirty", assignedTo: "Siti",
      beforePhoto: false, afterPhoto: false, amenitiesChecked: false,
      fixtures: makeDefaultFixtures(), stained: emptyStained(),
    },
    {
      id: "r501", number: "501", floor: 5, type: "Standard", kind: "Checkout", priority: "Normal",
      status: "Dirty", assignedTo: "",
      beforePhoto: false, afterPhoto: false, amenitiesChecked: false,
      fixtures: makeDefaultFixtures(), stained: emptyStained(),
    },
    {
      id: "r601", number: "601", floor: 6, type: "Deluxe", kind: "Checkout", priority: "Normal",
      status: "Dirty", assignedTo: "", waitingCheckout: true,
      beforePhoto: false, afterPhoto: false, amenitiesChecked: false,
      fixtures: makeDefaultFixtures(), stained: emptyStained(),
    },
  ];


  // Populate all 135 hotel rooms across Floors 1-8 (5 room types: Standard, Deluxe, Triple, Family, Suite)
  // while preserving the 16 interactive workflow rooms above untouched.
  const seedNumbers = new Set(rooms.map((r) => r.number));
  const perFloorCounts = [10, 18, 18, 18, 18, 18, 18, 17]; // sums to 135
  const roomTypesCycle: RoomType[] = ["Standard", "Deluxe", "Triple", "Family", "Suite"];
  perFloorCounts.forEach((count, fIdx) => {
    const floor = fIdx + 1;
    for (let i = 1; i <= count; i++) {
      const num = String(floor * 100 + i);
      if (seedNumbers.has(num)) continue;
      const rType: RoomType =
        i === count && floor >= 6 ? "Suite"
        : i % 5 === 0 ? "Family"
        : i % 4 === 0 ? "Triple"
        : i % 2 === 0 ? "Deluxe"
        : roomTypesCycle[i % roomTypesCycle.length];
      const isStayover = i % 3 !== 0;
      const status = i % 11 === 0 ? "Dirty" : "Released";
      rooms.push({
        id: "r" + num,
        number: num,
        floor,
        type: rType,
        kind: isStayover ? "Stayover" : "Checkout",
        priority: "Normal",
        status,
        assignedTo: "",
        beforePhoto: status === "Released",
        afterPhoto: status === "Released",
        amenitiesChecked: status === "Released",
        fixtures: makeDefaultFixtures(),
        stained: emptyStained(),
        stayId: "stay-" + num + "-202612",
        occupiedEzee: isStayover,
      });
    }
  });
  rooms.forEach((r) => {
    if (!r.stayId) r.stayId = "stay-" + r.number + "-202612";
  });

  const hkAttendants: HkAttendant[] = [
    { uid: "Siti", name: "Siti", clockedIn: true, status: "Available", currentFloor: 3 },
    { uid: "Mina", name: "Mina", clockedIn: true, status: "Available", currentFloor: 2 },
    { uid: "Rani", name: "Rani", clockedIn: true, status: "Available", currentFloor: 4 },
    { uid: "Lina", name: "Lina", clockedIn: true, status: "Available", currentFloor: 6 },
  ];

  const floorStores: FloorLinenStore[] = emptyFloorStores("2026-12-20").map((s) => {
    if (![2, 3, 4, 6].includes(s.floor)) return s;
    const planned = rooms.filter((r) => r.floor === s.floor && r.kind === "Checkout" && r.status !== "Blocked");
    let need: Stock = {};
    for (const r of planned) need = addStock(need, defaultRoomNeed(r.type, "VD", !!r.extraBed));
    let store = stockFloorStore(s, need, planned.map((r) => r.number), "Yuva (Night HK)", "5:40 AM", "2026-12-20");
    for (const r of planned.filter((x) => x.status === "Released" || x.status === "Ready for Inspection")) {
      const used = defaultRoomNeed(r.type, "VD", !!r.extraBed);
      const linenUsed = Object.fromEntries(LINEN_KEYS.filter((k) => used[k]).map((k) => [k, used[k]]));
      store = logRoomStock(store, { id: "demo-" + r.number, room: r.number, by: r.assignedTo, at: r.finishedAt || "9:00 AM", taken: used, returned: {}, dirty: linenUsed, stained: {} });
    }
    return store;
  });

  const pciRequests: PciRequest[] = [
    {
      id: "pci-1", room: "304", requestedBy: "Amir (Front Office)", requestedAt: "10:21 AM",
      waitMin: 3, status: "Pending",
    },
    {
      id: "pci-dmg", room: "412", requestedBy: "Amir (Front Office)", requestedAt: "10:40 AM",
      waitMin: 0, status: "Damaged", inspectedBy: "Siti (HK Attendant)", inspectedAt: "10:52 AM",
      category: "Fixtures", comment: "Kettle cracked and leaking on the desk.", photo: true, roomPrepared: false,
    },
    {
      id: "pci-2", room: "205", requestedBy: "Amir (Front Office)", requestedAt: "9:02 AM",
      waitMin: 2, status: "Closed", inspectedBy: "Nurul (Supervisor)", inspectedAt: "9:04 AM",
      foResolution: "All clear — RM 100 cash deposit refunded to guest.", closedBy: "Amir (Front Office)", closedAt: "9:05 AM",
    },
  ];

  const otherDuties: DutyTask[] = [
    {
      id: "d1", name: "Corridor Carpet Vacuum Cleaning", area: "Floor 3 Corridor",
      assignedTo: "Siti", assignedBy: "Nurul (Supervisor)", schedule: "Daily", roleGroup: "Floor attendant",
      steps: ["Clear debris from the corridor", "Vacuum the full corridor length and edges", "Spot-check stains and skirting"],
      afterLabel: "After photo", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false,
    },
    {
      id: "d2", name: "Lobby Cleaning", area: "Main Lobby",
      assignedTo: "Siti", assignedBy: "Nurul (Supervisor)", schedule: "Daily", roleGroup: "Shift",
      steps: ["Clear trash and wipe tables", "Dust glass doors and counters", "Vacuum / mop floor (put out wet-floor sign)", "Straighten chairs and mats"],
      afterLabel: "After photo", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false,
    },
    {
      id: "d3", name: "Stairs Cleaning", area: "Staircase A & B",
      assignedTo: "Siti", assignedBy: "Nurul (Supervisor)", schedule: "Daily", roleGroup: "Shift",
      steps: ["Sweep top to bottom", "Wipe handrails and ledges", "Mop steps (put out wet-floor sign)", "Check stairwell lights and litter"],
      afterLabel: "After photo", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false,
    },
    {
      id: "d4", name: "Clear Garbage", area: "Floor 3 Chute & Refuse Area",
      assignedTo: "Siti", assignedBy: "Nurul (Supervisor)", schedule: "Daily", roleGroup: "Floor attendant",
      steps: ["Collect bags from floor bins / chutes", "Tie and seal bags", "Move to main refuse area", "Replace bin liners and wipe lids"],
      afterLabel: "After photo", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false,
    },
    {
      id: "d5", name: "Basement Cleaning", area: "Basement Car Park & Store",
      assignedTo: "Siti", assignedBy: "Farah (HK HOD)", schedule: "Weekly", days: ["Sat"], roleGroup: "Shift",
      steps: ["Sweep floor and corners", "Clear loose trash and boxes", "Mop / clean drain areas", "Check for leaks or odours (report Maintenance if found)"],
      afterLabel: "After photo", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false,
    },
    {
      id: "d6", name: "Outside Hotel Cleaning", area: "Main Entrance & Walkway",
      assignedTo: "Yuva", assignedBy: "Farah (HK HOD)", schedule: "Daily", roleGroup: "Night HK",
      steps: ["Sweep entrance, walkway and frontage", "Empty outdoor ashtrays and bins", "Wipe entrance glass and signage", "Check drainage grates"],
      afterLabel: "After photo", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false,
    },
    {
      id: "d10", name: "Back-of-House Store Sweep", area: "Level 1 Service Corridor",
      assignedTo: "", assignedBy: "Unassigned", schedule: "Weekly", roleGroup: "Shift",
      steps: ["Sweep floor", "Organise empty cartons"],
      afterLabel: "After photo", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false,
    },
    {
      id: "d7", name: "Hostel Cleaning", area: "Staff / Hostel Wing",
      assignedTo: "Siti", assignedBy: "Nurul (Supervisor)", schedule: "Specific days", days: ["Mon", "Thu", "Sat"], roleGroup: "Shift",
      steps: ["Strip and change used bunks / linens", "Clean lockers, desks and common surfaces", "Clean shared bathroom and top up soap / tissue", "Sweep and mop floor"],
      afterLabel: "After photo", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false,
    },
    {
      id: "d8", name: "Kitchen Cleaning", area: "Cafe & Pantry Kitchen",
      assignedTo: "Yuva", assignedBy: "Farah (HK HOD)", schedule: "Daily", roleGroup: "Night HK",
      steps: ["Clear and sanitise prep counters and sinks", "Degrease stove and hood", "Empty bins and replace liners", "Sweep and mop floor"],
      afterLabel: "After photo", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false,
    },
    {
      id: "d9", name: "Linen Counting", area: "Main Linen Store",
      assignedTo: "Siti", assignedBy: "Farah (HK HOD)", schedule: "Daily", roleGroup: "Shift",
      steps: ["Count clean normal linen in store by item", "Count stained linen in stained bin by item", "Enter both counts in Linen Inventory", "Flag any shortage against par"],
      afterLabel: "Photo of store shelves", started: false, beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false,
    },
  ];

  const nightJd: NightJdTask[] = [
    { id: "n1", title: "Cleans lobby restrooms and hand wash area", schedule: "Daily", done: true, doneBy: "Yuva (Night HK)", doneAt: "12:35 AM" },
    { id: "n2", title: "Clean the front of the hotel free from trash", schedule: "Daily", done: true, doneBy: "Yuva (Night HK)", doneAt: "1:05 AM" },
    { id: "n3", title: "Clean the glass panels at lobby", schedule: "Daily", done: true, doneBy: "Yuva (Night HK)", doneAt: "1:25 AM" },
    { id: "n4", title: "Vacuums and polishes elevators (Lift 1 & 2)", schedule: "Daily", done: true, doneBy: "Yuva (Night HK)", doneAt: "1:50 AM" },
    { id: "n5", title: "Cleans Back Office", schedule: "Daily", done: false },
    { id: "n6", title: "Sweep staircase A & B", schedule: "Daily", done: false },
    { id: "n7", title: "Mop staircase (A level 1 & lobby)", schedule: "Daily", done: false },
    { id: "n8", title: "Wash the front of the hotel (outside area)", schedule: "Daily", done: false },
    { id: "n9", title: "Cleans lobby: vacuum carpet, sweep and mop", schedule: "Daily", done: false },
    { id: "n10", title: "Assist FO for the room requirement if there is any needed", schedule: "Daily", done: false },
    { id: "n11", title: "Cleans cafe", schedule: "Daily", done: false },
    { id: "n12", title: "Prepare breakfast buffet", schedule: "Daily", done: false },
    { id: "nw1", title: "Mop staircase (alternate)", schedule: "Weekly", done: false },
    { id: "ns1", title: "Stained Linen soaking / pre-wash count", schedule: "Shift Setting", needsCount: true, countValue: 9, done: false },
    { id: "ns2", title: "Contractor send-out sheet prep", schedule: "Shift Setting", done: false },
  ];

  const externalBatches: ExternalBatch[] = [
    {
      id: "eb1", batchNo: "EXT-2026-1218A", kind: "Normal", sentAt: "18 Dec, 4:30 PM", sentBy: "Nurul (Supervisor)",
      expectedReturn: "19 Dec, 2:00 PM", contractor: "KL Fresh Linen Sdn Bhd", status: "Partial Return",
      items: [
        { name: "Bedsheet Q", sent: 40, returned: 38, missing: 2 },
        { name: "P.case", sent: 60, returned: 60, missing: 0 },
        { name: "Bath towel", sent: 50, returned: 50, missing: 0 },
      ],
      note: "2 Bedsheets short-returned; contractor driver confirmed balance on tomorrow's truck.",
    },
    {
      id: "eb2", batchNo: "EXT-2026-1219S", manifestSignedBy: "Farah (HK HOD)", manifestSignedAt: "19 Dec, 8:15 AM", invoiceRatePerPiece: 3.5, claims: [], passedToClean: false, kind: "Stain", sentAt: "19 Dec, 8:15 AM", sentBy: "Farah (HK HOD)",
      expectedReturn: "21 Dec, 2:00 PM", contractor: "KL Fresh Linen Sdn Bhd", status: "Out",
      items: [
        { name: "Bedsheet Q", sent: 8, returned: 0, missing: 0 },
        { name: "Bath towel", sent: 6, returned: 0, missing: 0 },
      ],
    },
  ];

  const linenInventory: Record<LinenKey, { normal: number; stained: number; par: number }> = {
    "Bedsheet T": { normal: 64, stained: 4, par: 70 },
    "Bedsheet Q": { normal: 142, stained: 9, par: 150 },
    "Duvet T": { normal: 58, stained: 3, par: 65 },
    "Duvet Q": { normal: 96, stained: 5, par: 100 },
    "P.case": { normal: 248, stained: 6, par: 220 },
    "B.towel": { normal: 186, stained: 11, par: 180 },
    "B.mat": { normal: 82, stained: 3, par: 90 },
  };

  const amenitiesInventory: Record<AmenityKey, { stock: number; par: number }> = {
    Coffee: { stock: 165, par: 150 }, Sugar: { stock: 180, par: 150 }, Tea: { stock: 170, par: 150 }, Creamer: { stock: 160, par: 150 }, Stirrer: { stock: 240, par: 200 },
    Soap: { stock: 130, par: 120 }, "Bath gel": { stock: 118, par: 120 }, Shampoo: { stock: 112, par: 120 }, "Tissue roll": { stock: 94, par: 140 }, "Plastic bag (blue)": { stock: 150, par: 120 }, "Plastic bag (white)": { stock: 140, par: 120 },
  };

  const fixtureInventory: Record<string, number> = {
    "Drinking mug": 34,
    "Hot water kettle": 8,
    "Amenities container": 22,
    Tray: 19,
    "Toothbrush glass holder": 14,
  };
  const extraPillowStock = 16;
  const fixtureIncidents: FixtureIncident[] = [
    {
      id: "fi1", room: "204", item: "Drinking mug", qty: 1, issue: "Broken",
      reportedBy: "Mina (HK Attendant)", reportedAt: "09:28 AM",
      note: "Chipped handle found during checkout cleaning.", photo: true, status: "Open",
      foDecision: "Pending", supApproved: false, assignedAttendant: "Mina",
      damagedPhoto: false, replacementPhoto: false, attendantReplaced: false, damagedReturned: false, endShiftDisposition: "Pending",
    },
    {
      id: "fi2", room: "301", item: "Kettle", qty: 1, issue: "Broken",
      reportedBy: "Siti (HK Attendant)", reportedAt: "09:45 AM",
      note: "Lid hinge snapped during checkout check.", photo: true, status: "Approved for Replacement",
      foDecision: "Deposit", foDecidedBy: "Amir (Front Office)", supApproved: true, supApprovedBy: "Nurul (Supervisor)",
      assignedAttendant: "Siti", damagedPhoto: false, replacementPhoto: false, attendantReplaced: false, damagedReturned: false, endShiftDisposition: "Pending",
    },
  ];

  const requests: RequestTicket[] = [
    {
      id: "gr1", kind: "guest", room: "312", title: "Extra 2 Bath Towels & Pillows",
      detail: "Guest called Front Desk for family check-in.", urgent: true, reminder10m: true,
      createdBy: "Amir (Front Office)", createdAt: "10:11 AM", status: "Open",
    },
    {
      id: "gr-foc1", kind: "guest", room: "305", title: "Extra pillow × 2", focItem: "Extra pillow", focQty: 2,
      detail: "Guest asked for 2 extra pillows. FOC allowance per stay: 1 extra pillow.", urgent: false, reminder10m: false,
      createdBy: "Siti (HK Attendant)", createdAt: "10:26 AM", status: "Open", focStatus: "fo_pending", focUsed: "Extra pillow 1 / 1 used this stay", foReleased: false,
    },
    {
      id: "gr-foc2", kind: "guest", room: "411", title: "Coffee × 2", focItem: "Coffee", focQty: 2,
      detail: "Within FOC allowance (2 coffee per stay).", urgent: false, reminder10m: false,
      createdBy: "Mina (HK Attendant)", createdAt: "10:05 AM", status: "Done", handledBy: "Mina (HK Attendant)", focStatus: "within", focUsed: "Coffee 2 / 2 used this stay",
    },
    {
      id: "gr2", kind: "guest", room: "208", title: "Iron & Ironing Board",
      detail: "Requested for 1 hour.", urgent: false, reminder10m: false,
      createdBy: "Amir (Front Office)", createdAt: "9:50 AM", status: "In Progress", handledBy: "Mina (HK Attendant)",
    },
    {
      id: "sr1", kind: "staff", room: "Floor 3 Pantry", title: "Refill Toilet Roll Carton",
      detail: "Low stock on Level 3 pantry shelf.", urgent: false, reminder10m: false,
      createdBy: "Siti (HK Attendant)", createdAt: "9:40 AM", status: "Open",
    },
    {
      id: "sr2", kind: "staff", room: "Lobby", title: "Wet Floor Sign Needed Near Lift 2",
      detail: "Rainwater tracked in near entrance.", urgent: true, reminder10m: false,
      createdBy: "Amir (Front Office)", createdAt: "10:16 AM", status: "Open",
    },
  ];

  const blockRequests: BlockRequest[] = [
    {
      id: "bl1", room: "408", action: "Block", reason: "AC compressor leaking water onto carpet",
      requestedBy: "Rani", department: "Housekeeping", requestedAt: "20 Dec 2026, 8:55 AM", status: "Done in PMS",
    },
  ];

  const maintenance: MaintenanceTicket[] = [
    {
      id: "mt1", room: "408", category: "Aircond", title: "AC indoor unit water leak — room blocked",
      reportedBy: "Rani (HK Attendant)", reportedAt: "06:54 AM", reportedDate: "20 Dec 2026", status: "In Progress",
      assignedTo: "Hafiz (Maintenance)", assignedAt: "20 Dec 2026 · 07:05 AM", linkedBlockId: "bl1", unblockPrompted: false,
    },
    {
      id: "mt6", room: "502", category: "Electrical", title: "Corridor downlight flickering outside Room 502",
      reportedBy: "Amir (Front Office)", reportedAt: "08:30 AM", reportedDate: "20 Dec 2026", status: "Open",
      assignedTo: "Raju (Maintenance)", assignedAt: "20 Dec 2026 · 08:40 AM",
    },
    {
      id: "mt2", room: "306", category: "Plumbing", title: "Slow sink drainage in bathroom",
      reportedBy: "Siti (HK Attendant)", reportedAt: "07:15 AM", reportedDate: "20 Dec 2026", status: "Open",
    },    {
      id: "mt3", room: "302", category: "Plumbing", title: "Shower mixer dripping, replaced cartridge",
      reportedBy: "Siti (HK Attendant)", reportedAt: "06:37 AM", reportedDate: "20 Dec 2026", status: "Done",
      occupiedEzee: true, completedBy: "Raju (Maintenance)", completedAt: "07:15 AM", waitMin: 22, repairMin: 38, closePhoto: true, completedDate: "20 Dec 2026", durationMin: 38,
      approval: "Pending",
    },
    {
      id: "mt4", room: "508", category: "Aircond", title: "Aircond not cooling, filter cleaned and gas topped up",
      reportedBy: "Mina (HK Attendant)", reportedAt: "10:20 PM", reportedDate: "19 Dec 2026", status: "Done",
      completedBy: "Hafiz (Maintenance)", completedAt: "11:32 PM", waitMin: 35, repairMin: 72, closePhoto: true, completedDate: "19 Dec 2026", durationMin: 72,
      approval: "Pending",
    },
    {
      id: "mt5", room: "204", category: "Electrical", title: "Bedside lamp socket not working, socket replaced",
      reportedBy: "Yuva (Night HK)", reportedAt: "05:10 AM", reportedDate: "20 Dec 2026", status: "Done",
      completedBy: "Raju (Maintenance)", completedAt: "05:55 AM", waitMin: 14, repairMin: 45, closePhoto: true, completedDate: "20 Dec 2026", durationMin: 45,
      approval: "Approved", approvedBy: "Farah (HK HOD)", approvedAt: "06:20 AM", approvedDate: "20 Dec 2026",
    },
  ];

  const lostFound: LostFoundItem[] = [
    {
      id: "lf1", room: "205", item: "Black USB-C Power Bank (Anker)", foundBy: "Mina (HK Attendant)",
      foundAt: "8:58 AM", location: "HK Office Cabinet B", photo: true, status: "Stored",
    },
    {
      id: "lf2", room: "301", item: "Silver Wristwatch", foundBy: "Siti (HK Attendant)",
      foundAt: "9:35 AM", location: "HK Office Cabinet A", photo: true, status: "Stored",
    },
  ];

  const settings: AppSettings = {
    stayoverSchedule: "on_request" as "daily" | "on_request",
    defaultStayoverCleaningType: "MK" as "MK" | "FMK",
    cleaningTypeItems: {
      VD: ["Bedsheet T", "Bedsheet Q", "Duvet T", "Duvet Q", "P.case", "B.towel", "B.mat"],
      FMK: ["Bedsheet T", "Bedsheet Q", "Duvet T", "Duvet Q", "P.case", "B.towel", "B.mat"],
      MK: ["P.case", "B.towel", "B.mat"],
      REFILL: [] as string[],
    },
    maxRoomsPerAttendant: 16,
    inspectionSupervisor: "Nurul (Supervisor)",
    autoCarryForward: true,
    rosterAlarm9pm: true,
    rosterAlarm10pm: true,
    rosterStatus: "confirmed",
    sitiHasOtherDuties: true,
  };

  return {
    rooms,
    hkAttendants,
    floorStores,
    soiledHolding: { dirty: {}, stained: {} } as { dirty: Stock; stained: Stock },
    hkWorkflowLive: undefined as HkWorkflowLive | undefined,
    topUpDuties: {} as Record<string, TopUpDuty>,
    topUpReassignmentNotices: [] as TopUpReassignmentNotice[],
    pciRequests,
    occupancyForecast: [] as OccupancyForecastDay[],
    occupancyForecastVersion: "",
    otherDuties,
    nightJd,
    externalBatches,
    linenInventory,
    amenitiesInventory,
    fixtureInventory,
    extraPillowStock,
    fixtureIncidents,
    requests,
    blockRequests,
    maintenance,
    lostFound,
    extraBedTotal: 12,
    maintInventory: [
      { id: "mi1", name: "LED Downlight Bulb (12W Warm)", category: "Electrical", stock: 18, reorderAt: 10, unit: "pcs" },
      { id: "mi2", name: "Toilet Flush Valve Kit", category: "Plumbing", stock: 6, reorderAt: 5, unit: "sets" },
      { id: "mi3", name: "Keycard Door Lock Battery (AA Pack)", category: "Electrical", stock: 24, reorderAt: 12, unit: "packs" },
      { id: "mi4", name: "Split-Unit AC Washable Filter", category: "Aircond", stock: 4, reorderAt: 6, unit: "pcs" },
      { id: "mi5", name: "3-Pin Wall Power Socket (13A)", category: "Electrical", stock: 11, reorderAt: 5, unit: "pcs" },
      { id: "mi6", name: "Bathroom Silicone Sealant Tube", category: "Plumbing", stock: 8, reorderAt: 4, unit: "tubes" },
      { id: "mi7", name: "Adjustable Pipe Wrench & Tool Kit", category: "Tools", stock: 3, reorderAt: 2, unit: "sets" },
    ] as MaintInventoryItem[],
    maintPurchaseRequests: [
      { id: "mpr1", item: "Split-Unit AC Washable Filter", qty: 10, note: "Stock below reorder level before January PM cycle", requestedBy: "Hafiz (Maintenance)", requestedAt: "20 Dec 2026 · 08:50 AM", status: "Pending Manager" },
    ] as MaintPurchaseRequest[],
    pmTasks: [
      { id: "pm1", title: "AC Filter Servicing (Floor 3 Rooms)", area: "Floor 3", schedule: "Monthly", checklist: ["Remove & rinse washable filters", "Check condensate drain line", "Test cooling temperature & remote"], doneChecks: [], photoProof: false, status: "Due" },
      { id: "pm2", title: "Water Pump Pressure & Leak Check", area: "Rooftop Pump Room", schedule: "Weekly", checklist: ["Inspect booster pump pressure gauge", "Check pipe joints for leaks", "Test backup pump switchover"], doneChecks: [], photoProof: false, status: "Due" },
      { id: "pm3", title: "Genset & Fire Panel Readiness Test", area: "Basement Plant Room", schedule: "Weekly", checklist: ["Check genset fuel & battery voltage", "Verify main fire panel status green", "Log test reading in safety book"], doneChecks: [], photoProof: false, status: "Due" },
    ] as PmTask[],
    serviceTasks: [] as ServiceRequestTask[],
    settings,
    discardBin: { "Bedsheet T": 1, "Bedsheet Q": 3, "Duvet T": 1, "Duvet Q": 2, "P.case": 5, "B.towel": 4, "B.mat": 1 } as Record<LinenKey, number>,
    hkShiftInfo: undefined as HkShiftInfo | undefined,
  };
}

export type AppState = ReturnType<typeof createInitialState>;

export function nowTime(): string {
  return new Date().toLocaleTimeString("en-MY", { hour: "numeric", minute: "2-digit", hour12: true });
}
