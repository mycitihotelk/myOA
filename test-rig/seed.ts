import { createUserProfile } from "../server/src/auth.ts";
import { klParts, type SqlDatabase } from "../server/src/db.ts";
import { CORE_AMENITIES, CORE_LINEN, emptyFloorStores } from "../server/src/hk-workflow-core.ts";
import type { SessionUser } from "../server/src/types.ts";

export interface SeededStaff {
  uid: string;
  name: string;
  nickname: string;
  mobile: string;
  role: string;
  department: string;
  label: string;
}

export const SEEDED_STAFF: SeededStaff[] = [
  { uid: "rig-su", name: "Rig Superuser", nickname: "Super", mobile: "0190000101", role: "superuser", department: "", label: "Superuser" },
  { uid: "rig-hm", name: "Rig Hotel Manager", nickname: "HM", mobile: "0190000102", role: "hm", department: "Management", label: "Hotel Manager" },
  { uid: "rig-hod", name: "Rig HK Manager", nickname: "HOD", mobile: "0190000103", role: "hod", department: "Housekeeping", label: "HOD Manager" },
  { uid: "rig-hk-sup", name: "Rig HK Supervisor", nickname: "HK Sup", mobile: "0190000104", role: "supervisor", department: "Housekeeping", label: "HK Supervisor" },
  { uid: "rig-hk", name: "Rig HK Attendant", nickname: "HK", mobile: "0190000105", role: "staff", department: "Housekeeping", label: "HK Attendant" },
  { uid: "rig-hk-2", name: "Rig HK Attendant 2", nickname: "HK2", mobile: "0190000108", role: "staff", department: "Housekeeping", label: "HK Attendant 2" },
  { uid: "rig-fo", name: "Rig Front Office", nickname: "FO", mobile: "0190000106", role: "staff", department: "Front Office", label: "Front Office" },
  { uid: "rig-mnt", name: "Rig Maintenance", nickname: "MNT", mobile: "0190000107", role: "staff", department: "Maintenance", label: "Maintenance" },
];

const BOOT_ACTOR: SessionUser = {
  uid: "rig-boot",
  staffCode: null,
  name: "Rig Boot",
  nickname: "",
  mobile: null,
  email: null,
  role: "superuser",
  roles: ["superuser"],
  department: "",
  extraViewDepts: [],
  canActAsHm: false,
  canClaimOt: false,
  active: true,
  mustChangePassword: false,
  anywhere: true,
};

function linenInventory(): Record<string, { normal: number; stained: number; par: number }> {
  const out: Record<string, { normal: number; stained: number; par: number }> = {};
  for (const item of CORE_LINEN) out[item] = { normal: 80, stained: 2, par: 40 };
  return out;
}

function amenityInventory(): Record<string, { stock: number; par: number }> {
  const out: Record<string, { stock: number; par: number }> = {};
  for (const item of CORE_AMENITIES) out[item] = { stock: 120, par: 40 };
  return out;
}

export async function seedTestRig(db: SqlDatabase, password: string, now = new Date()): Promise<SeededStaff[]> {
  if (!password || password.length < 8) {
    throw new Error("TEST_RIG_SEED_PASSWORD must be at least 8 characters");
  }
  const stamp = now.toISOString();
  const today = klParts(now);
  const yearMonth = today.date.slice(0, 7);

  for (const staff of SEEDED_STAFF) {
    await createUserProfile(
      db,
      BOOT_ACTOR,
      {
        uid: staff.uid,
        staffCode: staff.uid.toUpperCase(),
        name: staff.name,
        nickname: staff.nickname,
        mobile: staff.mobile,
        password,
        role: staff.role as SessionUser["role"],
        department: staff.department as SessionUser["department"],
        anywhere: staff.role === "superuser" || staff.role === "hm" || staff.role === "hod",
        attendanceStartsFrom: "2026-01-01",
        defaultShiftCode: staff.department === "Housekeeping" ? "HK-DAY" : staff.department === "Front Office" ? "FO-AM" : staff.department === "Maintenance" ? "MNT-DAY" : "MGMT",
      },
      now,
    );
  }

  const shifts = [
    ["HK-DAY", "HK Day", "Housekeeping", "08:00", "17:00", 0],
    ["FO-AM", "FO Morning", "Front Office", "07:00", "16:00", 0],
    ["MNT-DAY", "Maintenance Day", "Maintenance", "08:00", "17:00", 0],
    ["MGMT", "Management", "Management", "09:00", "18:00", 0],
  ] as const;
  for (const [code, name, department, start, end, overnight] of shifts) {
    const inserted = await db.run(
      "INSERT INTO shifts (tenant_id, code, name, department, start_time, end_time, break_minutes, overnight, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 60, ?, 1, ?, ?)",
      ["myciti", code, name, department, start, end, overnight, stamp, stamp],
    );
    if (inserted.changes !== 1) throw new Error("Failed to insert shift " + code);
  }

  const daysInMonth = new Date(Date.UTC(Number(yearMonth.slice(0, 4)), Number(yearMonth.slice(5, 7)), 0)).getUTCDate();
  for (const staff of SEEDED_STAFF) {
    if (!staff.department) continue;
    const days: Record<string, { dayType: "W"; shiftCode: string }> = {};
    for (let d = 1; d <= daysInMonth; d++) {
      const key = yearMonth + "-" + String(d).padStart(2, "0");
      days[key] = { dayType: "W", shiftCode: staff.department === "Housekeeping" ? "HK-DAY" : staff.department === "Front Office" ? "FO-AM" : staff.department === "Maintenance" ? "MNT-DAY" : "MGMT" };
    }
    const json = JSON.stringify(days);
    const inserted = await db.run(
      "INSERT INTO rosters (id, tenant_id, uid, year_month, department, status, draft_days_json, published_days_json, published_by, published_at, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'published', ?, ?, ?, ?, 1, ?, ?)",
      [staff.uid + "_" + yearMonth, "myciti", staff.uid, yearMonth, staff.department, json, json, "rig-hm", stamp, stamp, stamp],
    );
    if (inserted.changes !== 1) throw new Error("Failed to insert roster for " + staff.uid);
  }

  for (let floor = 1; floor <= 8; floor++) {
    for (let n = 1; n <= 4; n++) {
      const roomNumber = String(floor) + String(n).padStart(2, "0");
      const dirty = n === 1;
      const inserted = await db.run(
        "INSERT INTO rooms (room_number, tenant_id, floor, room_type, occupancy_status, cleanliness_status, inspection_status, block_status, maintenance_status, updated_at) VALUES (?, 'myciti', ?, 'Standard', ?, ?, ?, 'none', 'ok', ?)",
        [roomNumber, floor, dirty ? "vacant" : "occupied", dirty ? "dirty" : "clean", dirty ? "pending" : "inspected", stamp],
      );
      if (inserted.changes !== 1) throw new Error("Failed to insert room " + roomNumber);
    }
  }

  const linenWrite = await db.run(
    "INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?)",
    ["linen_inventory", JSON.stringify(linenInventory()), "rig-su", stamp],
  );
  if (linenWrite.changes !== 1) throw new Error("Failed to seed linen_inventory");
  const amenWrite = await db.run(
    "INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?)",
    ["amenities_inventory", JSON.stringify(amenityInventory()), "rig-su", stamp],
  );
  if (amenWrite.changes !== 1) throw new Error("Failed to seed amenities_inventory");

  const stores = emptyFloorStores(today.date).map((store) => ({
    ...store,
    prepared: true,
    preparedBy: "rig-hk-sup",
    preparedAt: stamp,
    stocked: {
      "Bedsheet Q": 40,
      "Bedsheet T": 20,
      "Duvet Q": 20,
      "Duvet T": 10,
      "P.case": 40,
      "B.towel": 40,
      "B.mat": 20,
      Coffee: 40,
      Sugar: 40,
      Tea: 40,
      Creamer: 40,
      Stirrer: 40,
      Soap: 40,
      "Bath gel": 40,
      Shampoo: 40,
      "Tissue roll": 40,
      "Plastic bag (blue)": 40,
      "Plastic bag (white)": 40,
    },
  }));
  const workflow = {
    stores,
    queue: [],
    staffFlags: {},
    soiled: { dirty: {}, stained: {} },
    extraBeds: {},
    dutyHandovers: [],
    duties: [],
    history: [],
    topUpDuties: {},
    topUpReassignmentNotices: [],
    roomPhotos: {},
  };
  const workflowWrite = await db.run(
    "INSERT INTO hk_workflow_state (id, tenant_id, state_json, version, updated_at) VALUES (?, ?, ?, 1, ?)",
    ["current", "myciti", JSON.stringify(workflow), stamp],
  );
  if (workflowWrite.changes !== 1) throw new Error("Failed to seed hk_workflow_state");

  for (const uid of ["rig-hk", "rig-hk-2"]) {
    const clocked = await db.run(
      "INSERT INTO attendance_daily_ledger (id, tenant_id, uid, work_date, day_type, shift_code, shift_start, shift_end, break_minutes, clock_in_at, clock_in_time, clock_in_flags, created_at, updated_at) VALUES (?, 'myciti', ?, ?, 'W', 'HK-DAY', '08:00', '17:00', 60, ?, ?, '[]', ?, ?)",
      [uid + "_" + today.date, uid, today.date, stamp, today.time, stamp, stamp],
    );
    if (clocked.changes !== 1) throw new Error("Failed to seed clock-in for " + uid);
  }

  return SEEDED_STAFF;
}
