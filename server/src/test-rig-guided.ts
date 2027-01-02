import { klParts, type SqlDatabase } from "./db.ts";

export type GuidedSlot = "Slot 1" | "Slot 2" | "Slot 3" | "Top Clock";

export interface GuidedStepDef {
  id: string;
  module: number;
  title: string;
  slot: GuidedSlot;
  action: string;
  expected: string;
}

export interface GuidedCheckResult {
  ok: true;
  step: string;
  verified: boolean;
  summary: string;
  details: Record<string, unknown>;
  checkedAt: string;
}

export const GUIDED_STEPS: GuidedStepDef[] = [
  { id: "M1.1", module: 1, title: "Login and session check", slot: "Slot 1", action: "Sign Slot 1 in as an active staff member and open Home.", expected: "The staff home screen loads and the session stays signed in." },
  { id: "M1.2", module: 1, title: "Eight-language switching", slot: "Slot 1", action: "Open the language picker and switch through the eight Attendance languages, then return to English.", expected: "Labels change with each language and the same staff session stays signed in." },
  { id: "M1.3", module: 1, title: "Add New User", slot: "Slot 3", action: "On Slot 3 open Admin, tap Add New User, and save a new staff account.", expected: "The new user appears in the staff list." },
  { id: "M1.4", module: 1, title: "Edit staff mobile, email, and nickname", slot: "Slot 3", action: "Edit one staff profile: change nickname, mobile, or email, then save.", expected: "The updated contact details show on the staff record." },
  { id: "M1.5", module: 1, title: "WhatsApp invite link", slot: "Slot 3", action: "Create a WhatsApp invite for a pending or new staff account.", expected: "An invite link is issued for that staff member." },
  { id: "M1.6", module: 1, title: "Admin or HR password reset", slot: "Slot 3", action: "As Admin or HR, issue a password reset for a staff account.", expected: "A password-reset token is created for that user." },
  { id: "M1.7", module: 1, title: "HOD own-department password reset", slot: "Slot 2", action: "As HOD, issue a password reset for a staff member in the same department.", expected: "The reset is created for own-department staff." },
  { id: "M1.8", module: 1, title: "HOD cross-department password reset blocked", slot: "Slot 2", action: "As HOD, try to reset a password for staff in another department.", expected: "The app blocks the reset with a forbidden error." },
  { id: "M1.9", module: 1, title: "Deactivate user and revoke session", slot: "Slot 3", action: "Deactivate a staff account that currently has a live session.", expected: "The account is inactive and its sessions are revoked." },
  { id: "M1.10", module: 1, title: "Activate user", slot: "Slot 3", action: "Reactivate the same staff account.", expected: "The account is active again and can sign in." },
  { id: "M2.1", module: 2, title: "Add or edit shift extras", slot: "Slot 3", action: "Open Manage Shifts, add or edit a shift, set Half day, Night allowance, and colour, and check the paid-hours preview.", expected: "The shift is saved with extras and paid hours." },
  { id: "M2.2", module: 2, title: "Deactivate shift and reassign staff", slot: "Slot 3", action: "Deactivate a shift that staff still use and complete the affected-staff reassignment.", expected: "The shift is inactive and affected staff are moved off it." },
  { id: "M2.3", module: 2, title: "Reactivate shift", slot: "Slot 3", action: "Reactivate the shift that was just deactivated.", expected: "The shift is active again." },
  { id: "M2.4", module: 2, title: "HOD cross-department shift edit blocked", slot: "Slot 2", action: "As HOD, try to edit a shift that belongs to another department.", expected: "The edit is blocked with HTTP 403." },
  { id: "M2.5", module: 2, title: "This day only roster override", slot: "Slot 2", action: "Open Staff Shift Manager, pick one date on the Mon-Sun tile calendar, and save This day only.", expected: "Only that date is overridden on the roster." },
  { id: "M2.6", module: 2, title: "Permanently update default shift", slot: "Slot 2", action: "In Staff Shift Manager choose Permanently and save a new default shift.", expected: "The staff default shift code is updated." },
  { id: "M2.7", module: 2, title: "Multi-staff weekday bulk assign", slot: "Slot 2", action: "Bulk-assign a shift to several staff for selected weekdays.", expected: "Each selected staff roster shows the bulk assignment." },
  { id: "M2.8", module: 2, title: "Full-team copy last week", slot: "Slot 2", action: "Run Copy Last Week for the full team.", expected: "Roster days are copied onto the current week." },
  { id: "M2.9", module: 2, title: "Publish roster and notify staff", slot: "Slot 2", action: "Publish the monthly roster.", expected: "The roster is published and staff receive a roster notification." },
  { id: "M3.1", module: 3, title: "Simplified Shift Clock card", slot: "Slot 1", action: "Open Shift Clock on Slot 1 and inspect the card.", expected: "The simplified card is shown for the signed-in staff member." },
  { id: "M3.2", module: 3, title: "Clock in within the two-hour window", slot: "Slot 1", action: "Clock in during the two-hour pre-shift window with a valid location.", expected: "An open punch is stored on today's attendance ledger." },
  { id: "M3.3", module: 3, title: "GPS or Wi-Fi clock-in block", slot: "Slot 1", action: "Attempt clock-in with failed GPS and Wi-Fi so the hard block appears.", expected: "The punch is refused and a clock failure row stores the reason." },
  { id: "M3.4", module: 3, title: "Live Board Check punch badge", slot: "Slot 3", action: "Open Live Board and find a flagged punch with the Check punch badge.", expected: "The flagged punch is stored with GPS or review flags." },
  { id: "M3.5", module: 3, title: "On Duty screen", slot: "Slot 3", action: "Open On Duty and use +8h, -8h, and Now.", expected: "Currently clocked-in staff appear on the live board." },
  { id: "M3.6", module: 3, title: "Clock out", slot: "Slot 1", action: "Clock out from Slot 1 after a successful clock-in.", expected: "The ledger row has a clock-out time." },
  { id: "M3.7", module: 3, title: "Post-midnight auto clock-out", slot: "Top Clock", action: "Leave a day-shift punch open, then press +8 hr on the rig clock past midnight.", expected: "The open day punch is auto-closed. Overnight shift or OT stays open." },
  { id: "M4.1", module: 4, title: "Apply Standard OT", slot: "Slot 1", action: "Apply Standard OT for today without choosing Day Type or Rate.", expected: "A same-day non-emergency OT request is stored." },
  { id: "M4.2", module: 4, title: "Apply Planned OT", slot: "Slot 1", action: "Apply Planned OT for a future date.", expected: "A future-dated non-emergency OT request is stored." },
  { id: "M4.3", module: 4, title: "Apply Emergency OT", slot: "Slot 1", action: "Apply Emergency OT and select the colleague being replaced.", expected: "An emergency OT request is stored." },
  { id: "M4.4", module: 4, title: "HOD approve OT", slot: "Slot 2", action: "As HOD, approve a pending OT request.", expected: "The OT row moves to approved or pending HM." },
  { id: "M4.5", module: 4, title: "HOD reject OT", slot: "Slot 2", action: "As HOD, reject a pending OT request.", expected: "The OT row is rejected." },
  { id: "M4.6", module: 4, title: "HOD-away cover approval", slot: "Slot 3", action: "Mark the HOD away, then approve the waiting OT with the mandatory cover comment.", expected: "hod_away_uids is set and the cover approval is stored." },
  { id: "M4.7", module: 4, title: "OT clock in", slot: "Slot 1", action: "Clock in to an approved OT window.", expected: "The OT row has an OT clock-in time." },
  { id: "M4.8", module: 4, title: "OT clock out", slot: "Slot 1", action: "Clock out of the open OT punch.", expected: "The OT row has an OT clock-out time." },
  { id: "M4.9", module: 4, title: "Post-midnight Emergency OT end time", slot: "Slot 1", action: "After midnight, enter the actual Emergency OT end time.", expected: "The emergency OT end time is stored." },
  { id: "M4.10", module: 4, title: "OT Register edit", slot: "Slot 3", action: "Filter OT Register by person and period, then edit a row.", expected: "The OT register edit is saved and audited." },
  { id: "M4.11", module: 4, title: "OT Register void", slot: "Slot 3", action: "Void an OT Register row and enter the mandatory reason.", expected: "The row is marked voided and the ledger is synced." },
  { id: "M4.12", module: 4, title: "Admin delete OT row", slot: "Slot 3", action: "As Admin, delete an OT Register row with the mandatory reason.", expected: "The OT row is deleted and the delete is audited." },
  { id: "M5.1", module: 5, title: "Apply leave", slot: "Slot 1", action: "Apply leave and confirm the working-day count skips Sunday and public holidays.", expected: "A leave request is stored with the counted days." },
  { id: "M5.2", module: 5, title: "Leave spanning 2026 and 2027", slot: "Slot 1", action: "Apply leave that crosses the 2026 and 2027 year boundary.", expected: "Leave rows covering 2026 and 2027 dates are stored." },
  { id: "M5.3", module: 5, title: "Backdated leave", slot: "Slot 1", action: "Submit backdated leave that needs HR Manager and HM approval.", expected: "A backdated leave request is stored." },
  { id: "M5.4", module: 5, title: "HOD leave decision", slot: "Slot 2", action: "As HOD, approve or reject a pending leave request.", expected: "The leave row records the HOD decision." },
  { id: "M5.5", module: 5, title: "HM leave approval", slot: "Slot 3", action: "As HM, approve a leave request waiting for HM.", expected: "The leave row is approved by HM." },
  { id: "M5.6", module: 5, title: "Cancel leave", slot: "Slot 1", action: "Cancel a leave request that is still cancellable.", expected: "The leave row is cancelled." },
  { id: "M5.7", module: 5, title: "Submit staff request", slot: "Slot 1", action: "Submit a staff request from Slot 1.", expected: "A pending staff request is stored." },
  { id: "M5.8", module: 5, title: "Department manager staff-request decision", slot: "Slot 2", action: "As department manager, approve or reject the staff request with the mandatory comment.", expected: "The request stores the decision and comment." },
  { id: "M5.9", module: 5, title: "HM staff-request notification", slot: "Slot 3", action: "Open HM notifications after the staff-request decision.", expected: "An HM notification exists for the staff request." },
  { id: "M6.1", module: 6, title: "Floor linen store stock check", slot: "Slot 1", action: "Before starting a room, open the Floor Linen Store and check stock.", expected: "Floor store stock is present in workflow state." },
  { id: "M6.2", module: 6, title: "Assign floor linen top-up duty", slot: "Slot 2", action: "Assign the standalone 15-minute Floor Linen Store Top-Up duty.", expected: "A top-up duty is assigned in workflow state." },
  { id: "M6.3", module: 6, title: "Complete floor linen top-up", slot: "Slot 1", action: "Complete the assigned top-up duty.", expected: "The top-up duty is completed or released." },
  { id: "M6.4", module: 6, title: "Top-up overdue reassignment OK Noted", slot: "Slot 1", action: "Let a top-up go overdue, accept the reassignment, and tap OK Noted.", expected: "A top-up reassignment notice is stored or acknowledged." },
  { id: "M6.5", module: 6, title: "Room cleaning codes", slot: "Slot 1", action: "Start and finish a room clean using VD, FMK, MK, or REFILL.", expected: "A housekeeping task is in progress, completed, or inspected." },
  { id: "M6.6", module: 6, title: "Room photo capture and upload", slot: "Slot 1", action: "Capture the required room photos and wait for background upload.", expected: "A room photo key or attachment is stored." },
  { id: "M6.7", module: 6, title: "Room inspection pass", slot: "Slot 2", action: "Inspect a cleaned room and pass it.", expected: "The housekeeping task is inspected." },
  { id: "M6.8", module: 6, title: "Room inspection reject", slot: "Slot 2", action: "Inspect a cleaned room and reject it for redo.", expected: "The housekeeping task is marked redo." },
  { id: "M6.9", module: 6, title: "End shift inventory check", slot: "Slot 1", action: "Open End Shift Inventory Check, use the steppers and per-item ticks, then Submit.", expected: "A floor reconciliation is stored in workflow state." },
  { id: "M6.10", module: 6, title: "Pre-checkout inspection", slot: "Slot 2", action: "Run a Pre-Checkout Inspection and record deposit plus repair or replace.", expected: "A PCI request is stored with status and outcome." },
  { id: "M6.11", module: 6, title: "Guest service request", slot: "Slot 3", action: "Create, assign, and complete a guest service request.", expected: "A guest request row is stored." },
  { id: "M6.12", module: 6, title: "Maintenance ticket", slot: "Slot 3", action: "Create, assign, and resolve a maintenance ticket.", expected: "A maintenance ticket row is stored." },
  { id: "M6.13", module: 6, title: "Maintenance inventory edit", slot: "Slot 3", action: "Open Maintenance Inventory as Maintenance Manager or Admin and edit an item.", expected: "A maintenance inventory row is updated." },
  { id: "M7.1", module: 7, title: "My Performance", slot: "Slot 1", action: "Open My Performance, move prev/next period, and export Excel or Save PDF.", expected: "Attendance ledger rows with clock times exist for the report." },
  { id: "M7.2", module: 7, title: "Attendance Register Edit Clock", slot: "Slot 3", action: "On Attendance Register use Edit Clock and save a correction with a reason.", expected: "The ledger row stores the adjustment and reason." },
  { id: "M7.3", module: 7, title: "Attendance Register Mark Present", slot: "Slot 3", action: "Use Mark Present on a missing punch and enter the reason.", expected: "A mark-present correction is audited." },
  { id: "M7.4", module: 7, title: "Attendance Register Excuse Late", slot: "Slot 3", action: "Use Excuse Late with a reason.", expected: "The ledger row is excused." },
  { id: "M7.5", module: 7, title: "Flagged punches only filter", slot: "Slot 3", action: "Turn on Flagged punches only on Attendance Register.", expected: "At least one flagged punch exists to filter." },
  { id: "M7.6", module: 7, title: "Hours Dashboard and OT Hours Report", slot: "Slot 3", action: "Open Hours Dashboard and OT Hours Report, then export the breakdown.", expected: "Attendance or OT rows exist for the hours reports." },
  { id: "M7.7", module: 7, title: "Manager team attendance report", slot: "Slot 2", action: "Open the manager team attendance report and apply filters.", expected: "Attendance ledger rows exist for the team report." },
  { id: "M7.8", module: 7, title: "Payroll Excel export", slot: "Slot 3", action: "Export payroll hours for a month or range and check pending or open punches.", expected: "Attendance ledger rows exist for the payroll export." },
  { id: "M7.9", module: 7, title: "Month lock", slot: "Slot 3", action: "Lock a selectable payroll month.", expected: "A month_locks row is stored." },
  { id: "M7.10", module: 7, title: "Month unlock with reason", slot: "Slot 3", action: "Unlock the month and enter the mandatory reason.", expected: "The unlock is audited with the reason." },
  { id: "M7.11", module: 7, title: "Clock failure log", slot: "Slot 3", action: "Open the real Clock Failure Log.", expected: "clock_failures rows are readable." },
  { id: "M7.12", module: 7, title: "Policy late grace minutes", slot: "Slot 3", action: "Change late_grace_minutes in Policy Settings and save.", expected: "The late_grace_minutes setting is stored." },
  { id: "M7.13", module: 7, title: "CSV or Excel staff import", slot: "Slot 3", action: "Import a CSV or Excel staff file that includes extra unused columns.", expected: "Imported staff rows are persisted." },
  { id: "M7.14", module: 7, title: "Birthdays admin and home line", slot: "Slot 3", action: "Set a staff birthday in Birthdays Admin and check the Home birthday line.", expected: "A user birthday_mmdd value is stored." },
  { id: "M7.15", module: 7, title: "Create announcement", slot: "Slot 3", action: "Create an announcement and open the Sent list.", expected: "An announcements row is stored." },
  { id: "M7.16", module: 7, title: "Delete announcement", slot: "Slot 3", action: "Delete an announcement from the Sent list.", expected: "The announcement is closed or the delete is audited." },
  { id: "M7.17", module: 7, title: "Bulk set attendance start date", slot: "Slot 3", action: "Run Bulk Set Attendance Start Date from first clock-in.", expected: "Staff attendance_starts_from values are stored." },
  { id: "M7.18", module: 7, title: "Web Push phone alerts", slot: "Slot 1", action: "On Slot 1 accept the Allow phone alerts banner.", expected: "A push subscription is stored in settings." },
];

const STEP_IDS = new Set(GUIDED_STEPS.map((step) => step.id));

export function isGuidedStepId(step: string): boolean {
  return STEP_IDS.has(step);
}

export function listGuidedStepIds(): string[] {
  return GUIDED_STEPS.map((step) => step.id);
}

export function guidedStepsForModule(moduleNumber: number): GuidedStepDef[] {
  return GUIDED_STEPS.filter((step) => step.module === moduleNumber);
}

async function countRows(db: SqlDatabase, sql: string, params: unknown[] = []): Promise<number> {
  try {
    const row = await db.first<{ n: number }>(sql, params);
    if (!row) {
      console.error("test_rig.check_step_count_missing", sql);
      return 0;
    }
    return Number(row.n ?? 0);
  } catch (err) {
    console.error("test_rig.check_step_query_failed", sql, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

async function readAll<T>(db: SqlDatabase, sql: string, params: unknown[] = []): Promise<T[]> {
  try {
    return await db.all<T>(sql, params);
  } catch (err) {
    console.error("test_rig.check_step_query_failed", sql, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

async function readFirst<T>(db: SqlDatabase, sql: string, params: unknown[] = []): Promise<T | null> {
  try {
    return await db.first<T>(sql, params);
  } catch (err) {
    console.error("test_rig.check_step_query_failed", sql, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

async function readSetting(db: SqlDatabase, key: string): Promise<unknown> {
  const row = await readFirst<{ value_json: string }>(db, "SELECT value_json FROM settings WHERE key = ?", [key]);
  if (!row) {
    console.error("test_rig.check_step_setting_missing", key);
    return null;
  }
  try {
    return JSON.parse(row.value_json) as unknown;
  } catch (err) {
    console.error("test_rig.check_step_setting_invalid", key, err instanceof Error ? err.message : String(err));
    return null;
  }
}

async function readWorkflow(db: SqlDatabase): Promise<Record<string, unknown> | null> {
  const row = await readFirst<{ state_json: string }>(
    db,
    "SELECT state_json FROM hk_workflow_state WHERE id = ? AND tenant_id = ?",
    ["current", "myciti"],
  );
  if (!row) {
    console.error("test_rig.check_step_workflow_missing", "hk_workflow_state current row not found");
    return null;
  }
  try {
    const parsed = JSON.parse(row.state_json) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      console.error("test_rig.check_step_workflow_invalid", "workflow JSON is not an object");
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    console.error("test_rig.check_step_workflow_invalid", err instanceof Error ? err.message : String(err));
    return null;
  }
}

function parseJsonObject(raw: string, label: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      console.error("test_rig.check_step_json_invalid", label);
      return {};
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    console.error("test_rig.check_step_json_invalid", label, err instanceof Error ? err.message : String(err));
    return {};
  }
}

function result(
  step: string,
  verified: boolean,
  summary: string,
  details: Record<string, unknown>,
  now: Date,
): GuidedCheckResult {
  return {
    ok: true,
    step,
    verified,
    summary,
    details,
    checkedAt: now.toISOString(),
  };
}

async function auditCount(db: SqlDatabase, action: string): Promise<number> {
  return countRows(db, "SELECT COUNT(*) AS n FROM audit_log WHERE action = ?", [action]);
}

async function eventCount(db: SqlDatabase, status: number, pathLike: string): Promise<number> {
  return countRows(
    db,
    "SELECT COUNT(*) AS n FROM test_rig_events WHERE status = ? AND path LIKE ?",
    [status, pathLike],
  );
}

export async function checkGuidedStep(db: SqlDatabase, step: string, now: Date): Promise<GuidedCheckResult> {
  if (!isGuidedStepId(step)) {
    throw new Error("Unknown guided step " + step);
  }
  const today = klParts(now).date;
  switch (step) {
    case "M1.1": {
      const activeStaff = await countRows(db, "SELECT COUNT(*) AS n FROM users WHERE active = 1 AND pending = 0");
      const liveSessions = await countRows(db, "SELECT COUNT(*) AS n FROM sessions WHERE revoked_at IS NULL");
      return result(step, activeStaff > 0 && liveSessions > 0, activeStaff + " active staff, " + liveSessions + " live sessions", { activeStaff, liveSessions }, now);
    }
    case "M1.2": {
      const liveSessions = await countRows(db, "SELECT COUNT(*) AS n FROM sessions WHERE revoked_at IS NULL");
      return result(step, liveSessions > 0, liveSessions + " live sessions remain after language switching", { liveSessions }, now);
    }
    case "M1.3": {
      const created = await auditCount(db, "user.create");
      const users = await countRows(db, "SELECT COUNT(*) AS n FROM users");
      return result(step, created > 0, created + " user.create audit rows, " + users + " users", { created, users }, now);
    }
    case "M1.4": {
      const updated = await auditCount(db, "user.update");
      const contacted = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM users WHERE (nickname IS NOT NULL AND nickname != '') OR email IS NOT NULL OR mobile IS NOT NULL",
      );
      return result(step, updated > 0, updated + " user.update audit rows, " + contacted + " users with contact fields", { updated, contacted }, now);
    }
    case "M1.5": {
      const invites = await countRows(db, "SELECT COUNT(*) AS n FROM invites");
      const created = await auditCount(db, "invite.create");
      return result(step, invites > 0 || created > 0, invites + " invites, " + created + " invite.create audit rows", { invites, created }, now);
    }
    case "M1.6": {
      const resets = await countRows(
        db,
        `SELECT COUNT(*) AS n FROM password_resets pr
         JOIN users u ON u.uid = pr.created_by
         WHERE u.role IN ('admin','hr','superuser','hm')`,
      );
      return result(step, resets > 0, resets + " password resets issued by Admin, HR, HM, or Superuser", { resets }, now);
    }
    case "M1.7": {
      const resets = await countRows(
        db,
        `SELECT COUNT(*) AS n FROM password_resets pr
         JOIN users actor ON actor.uid = pr.created_by
         JOIN users target ON target.uid = pr.uid
         WHERE actor.role = 'hod' AND actor.department = target.department`,
      );
      return result(step, resets > 0, resets + " own-department HOD password resets", { resets }, now);
    }
    case "M1.8": {
      const blocked = await eventCount(db, 403, "%/api/password-resets%");
      return result(step, blocked > 0, blocked + " blocked password-reset requests", { blocked }, now);
    }
    case "M1.9": {
      const inactive = await countRows(db, "SELECT COUNT(*) AS n FROM users WHERE active = 0");
      const revoked = await countRows(
        db,
        `SELECT COUNT(*) AS n FROM sessions s
         JOIN users u ON u.uid = s.uid
         WHERE u.active = 0 AND s.revoked_at IS NOT NULL`,
      );
      return result(step, inactive > 0 && revoked > 0, inactive + " inactive users, " + revoked + " revoked sessions", { inactive, revoked }, now);
    }
    case "M1.10": {
      const reactivated = await countRows(
        db,
        `SELECT COUNT(*) AS n FROM users u
         WHERE u.active = 1 AND EXISTS (
           SELECT 1 FROM audit_log a WHERE a.entity_id = u.uid AND a.action = 'user.update'
         )`,
      );
      return result(step, reactivated > 0, reactivated + " active users with a user.update audit row", { reactivated }, now);
    }
    case "M2.1": {
      const shifts = await countRows(db, "SELECT COUNT(*) AS n FROM shifts WHERE tenant_id = 'myciti'");
      const extras = await readSetting(db, "shift_extras");
      const extraCount = extras && typeof extras === "object" && !Array.isArray(extras) ? Object.keys(extras as Record<string, unknown>).length : 0;
      return result(step, shifts > 0 && extraCount > 0, shifts + " shifts, " + extraCount + " shift extra records", { shifts, extraCount }, now);
    }
    case "M2.2": {
      const inactive = await countRows(db, "SELECT COUNT(*) AS n FROM shifts WHERE tenant_id = 'myciti' AND active = 0");
      const deactivated = await auditCount(db, "shift.deactivate");
      const reassigned = await auditCount(db, "shift.reassign_on_deactivate");
      return result(step, inactive > 0 || deactivated > 0, inactive + " inactive shifts, " + deactivated + " deactivate audits, " + reassigned + " reassignment audits", { inactive, deactivated, reassigned }, now);
    }
    case "M2.3": {
      const active = await countRows(db, "SELECT COUNT(*) AS n FROM shifts WHERE tenant_id = 'myciti' AND active = 1");
      const deactivated = await auditCount(db, "shift.deactivate");
      return result(step, active > 0 && deactivated > 0, active + " active shifts after " + deactivated + " deactivate audits", { active, deactivated }, now);
    }
    case "M2.4": {
      const blocked = await eventCount(db, 403, "%/api/shifts%");
      return result(step, blocked > 0, blocked + " blocked shift edits", { blocked }, now);
    }
    case "M2.5": {
      const rows = await readAll<{ draft_days_json: string; published_days_json: string }>(
        db,
        "SELECT draft_days_json, published_days_json FROM rosters WHERE tenant_id = 'myciti'",
      );
      let overrides = 0;
      for (const row of rows) {
        overrides += Object.keys(parseJsonObject(row.draft_days_json || "{}", "draft_days_json")).length;
        overrides += Object.keys(parseJsonObject(row.published_days_json || "{}", "published_days_json")).length;
      }
      return result(step, overrides > 0, overrides + " roster day overrides across " + rows.length + " roster rows", { overrides, rosters: rows.length }, now);
    }
    case "M2.6": {
      const defaults = await countRows(db, "SELECT COUNT(*) AS n FROM users WHERE default_shift_code IS NOT NULL AND default_shift_code != ''");
      const changes = await auditCount(db, "user.default_shift_change");
      return result(step, defaults > 0 || changes > 0, defaults + " users with a default shift, " + changes + " default-shift audits", { defaults, changes }, now);
    }
    case "M2.7": {
      const rows = await readAll<{ uid: string; draft_days_json: string }>(
        db,
        "SELECT uid, draft_days_json FROM rosters WHERE tenant_id = 'myciti'",
      );
      const staffWithDays = rows.filter((row) => Object.keys(parseJsonObject(row.draft_days_json || "{}", "draft_days_json")).length > 0).length;
      return result(step, staffWithDays >= 2, staffWithDays + " staff rosters have draft day assignments", { staffWithDays }, now);
    }
    case "M2.8": {
      const rows = await readAll<{ draft_days_json: string; published_days_json: string }>(
        db,
        "SELECT draft_days_json, published_days_json FROM rosters WHERE tenant_id = 'myciti'",
      );
      let maxDays = 0;
      for (const row of rows) {
        const draft = Object.keys(parseJsonObject(row.draft_days_json || "{}", "draft_days_json")).length;
        const published = Object.keys(parseJsonObject(row.published_days_json || "{}", "published_days_json")).length;
        maxDays = Math.max(maxDays, draft, published);
      }
      return result(step, maxDays >= 7, "Largest roster day map has " + maxDays + " dates", { maxDays, rosters: rows.length }, now);
    }
    case "M2.9": {
      const published = await countRows(db, "SELECT COUNT(*) AS n FROM rosters WHERE tenant_id = 'myciti' AND status = 'published'");
      const notices = await countRows(db, "SELECT COUNT(*) AS n FROM notifications WHERE kind = 'roster_published'");
      return result(step, published > 0 && notices > 0, published + " published rosters, " + notices + " roster notifications", { published, notices }, now);
    }
    case "M3.1": {
      const staffSessions = await countRows(
        db,
        `SELECT COUNT(*) AS n FROM sessions s
         JOIN users u ON u.uid = s.uid
         WHERE s.revoked_at IS NULL AND u.role = 'staff' AND u.active = 1`,
      );
      return result(step, staffSessions > 0, staffSessions + " live staff sessions for the Shift Clock card", { staffSessions }, now);
    }
    case "M3.2": {
      const openPunches = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM attendance_daily_ledger WHERE tenant_id = 'myciti' AND clock_in_at IS NOT NULL AND clock_out_at IS NULL",
      );
      const anyIn = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM attendance_daily_ledger WHERE tenant_id = 'myciti' AND clock_in_at IS NOT NULL",
      );
      return result(step, anyIn > 0, anyIn + " clock-in rows, " + openPunches + " still open", { anyIn, openPunches }, now);
    }
    case "M3.3": {
      const failures = await countRows(db, "SELECT COUNT(*) AS n FROM clock_failures WHERE tenant_id = 'myciti'");
      return result(step, failures > 0, failures + " clock failure rows", { failures }, now);
    }
    case "M3.4": {
      const flagged = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM attendance_daily_ledger WHERE tenant_id = 'myciti' AND (gps_flagged = 1 OR review_required = 1)",
      );
      return result(step, flagged > 0, flagged + " flagged punches", { flagged }, now);
    }
    case "M3.5": {
      const onDuty = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM attendance_daily_ledger WHERE tenant_id = 'myciti' AND clock_in_at IS NOT NULL AND clock_out_at IS NULL",
      );
      return result(step, onDuty > 0, onDuty + " staff currently clocked in", { onDuty }, now);
    }
    case "M3.6": {
      const closed = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM attendance_daily_ledger WHERE tenant_id = 'myciti' AND clock_out_at IS NOT NULL AND auto_closed = 0",
      );
      return result(step, closed > 0, closed + " completed clock-out rows", { closed }, now);
    }
    case "M3.7": {
      const autoClosed = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM attendance_daily_ledger WHERE tenant_id = 'myciti' AND auto_closed = 1",
      );
      return result(step, autoClosed > 0, autoClosed + " post-midnight auto clock-out rows", { autoClosed }, now);
    }
    case "M4.1": {
      const rows = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM ot_requests WHERE tenant_id = 'myciti' AND is_emergency = 0 AND work_date <= ?",
        [today],
      );
      return result(step, rows > 0, rows + " standard OT rows on or before " + today, { rows, today }, now);
    }
    case "M4.2": {
      const rows = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM ot_requests WHERE tenant_id = 'myciti' AND is_emergency = 0 AND work_date > ?",
        [today],
      );
      return result(step, rows > 0, rows + " planned OT rows after " + today, { rows, today }, now);
    }
    case "M4.3": {
      const rows = await countRows(db, "SELECT COUNT(*) AS n FROM ot_requests WHERE tenant_id = 'myciti' AND is_emergency = 1");
      return result(step, rows > 0, rows + " emergency OT rows", { rows }, now);
    }
    case "M4.4": {
      const rows = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM ot_requests WHERE tenant_id = 'myciti' AND (hod_by IS NOT NULL OR status IN ('approved','pending_hm','auto_approved'))",
      );
      return result(step, rows > 0, rows + " OT rows with HOD approval progress", { rows }, now);
    }
    case "M4.5": {
      const rows = await countRows(db, "SELECT COUNT(*) AS n FROM ot_requests WHERE tenant_id = 'myciti' AND status = 'rejected'");
      return result(step, rows > 0, rows + " rejected OT rows", { rows }, now);
    }
    case "M4.6": {
      const away = await readSetting(db, "hod_away_uids");
      const awayCount = Array.isArray(away) ? away.length : 0;
      const cover = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM ot_requests WHERE tenant_id = 'myciti' AND (hm_by IS NOT NULL OR (hm_review_reason IS NOT NULL AND hm_review_reason != ''))",
      );
      return result(step, awayCount > 0 && cover > 0, awayCount + " HOD away uids, " + cover + " cover-approved OT rows", { awayCount, cover }, now);
    }
    case "M4.7": {
      const rows = await countRows(db, "SELECT COUNT(*) AS n FROM ot_requests WHERE tenant_id = 'myciti' AND ot_clock_in_at IS NOT NULL");
      return result(step, rows > 0, rows + " OT clock-in rows", { rows }, now);
    }
    case "M4.8": {
      const rows = await countRows(db, "SELECT COUNT(*) AS n FROM ot_requests WHERE tenant_id = 'myciti' AND ot_clock_out_at IS NOT NULL");
      return result(step, rows > 0, rows + " OT clock-out rows", { rows }, now);
    }
    case "M4.9": {
      const rows = await countRows(
        db,
        `SELECT COUNT(*) AS n FROM ot_requests
         WHERE tenant_id = 'myciti' AND is_emergency = 1
           AND (needs_post_midnight_end_time = 0 OR emergency_end_time_reason IS NOT NULL)
           AND ot_clock_out_at IS NOT NULL`,
      );
      const pending = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM ot_requests WHERE tenant_id = 'myciti' AND needs_post_midnight_end_time = 1",
      );
      return result(step, rows > 0, rows + " emergency OT rows with an end time, " + pending + " still waiting", { rows, pending }, now);
    }
    case "M4.10": {
      const edits = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'ot.register_%' OR action = 'ot.edit'",
      );
      const updated = await countRows(db, "SELECT COUNT(*) AS n FROM ot_requests WHERE tenant_id = 'myciti' AND version > 1");
      return result(step, edits > 0 || updated > 0, edits + " OT register audits, " + updated + " updated OT rows", { edits, updated }, now);
    }
    case "M4.11": {
      const voided = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM ot_requests WHERE tenant_id = 'myciti' AND ot_flags_json LIKE '%register_void%'",
      );
      const audits = await auditCount(db, "ot.register_void");
      return result(step, voided > 0 || audits > 0, voided + " voided OT rows, " + audits + " void audits", { voided, audits }, now);
    }
    case "M4.12": {
      const audits = await auditCount(db, "ot.register_delete");
      return result(step, audits > 0, audits + " OT register delete audits", { audits }, now);
    }
    case "M5.1": {
      const rows = await countRows(db, "SELECT COUNT(*) AS n FROM leave_requests WHERE tenant_id = 'myciti'");
      return result(step, rows > 0, rows + " leave requests", { rows }, now);
    }
    case "M5.2": {
      const y2026 = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM leave_requests WHERE tenant_id = 'myciti' AND (start_date LIKE '2026%' OR end_date LIKE '2026%')",
      );
      const y2027 = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM leave_requests WHERE tenant_id = 'myciti' AND (start_date LIKE '2027%' OR end_date LIKE '2027%')",
      );
      return result(step, y2026 > 0 && y2027 > 0, y2026 + " leave rows touching 2026, " + y2027 + " touching 2027", { y2026, y2027 }, now);
    }
    case "M5.3": {
      const rows = await countRows(db, "SELECT COUNT(*) AS n FROM leave_requests WHERE tenant_id = 'myciti' AND is_backdated = 1");
      return result(step, rows > 0, rows + " backdated leave rows", { rows }, now);
    }
    case "M5.4": {
      const rows = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM leave_requests WHERE tenant_id = 'myciti' AND (hod_by IS NOT NULL OR status IN ('rejected','pending_hm','pending_hr','approved'))",
      );
      return result(step, rows > 0, rows + " leave rows with a HOD or later decision", { rows }, now);
    }
    case "M5.5": {
      const rows = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM leave_requests WHERE tenant_id = 'myciti' AND (hm_by IS NOT NULL OR status = 'approved')",
      );
      return result(step, rows > 0, rows + " leave rows approved or HM-reviewed", { rows }, now);
    }
    case "M5.6": {
      const rows = await countRows(db, "SELECT COUNT(*) AS n FROM leave_requests WHERE tenant_id = 'myciti' AND status = 'cancelled'");
      return result(step, rows > 0, rows + " cancelled leave rows", { rows }, now);
    }
    case "M5.7": {
      const rows = await countRows(db, "SELECT COUNT(*) AS n FROM staff_requests WHERE tenant_id = 'myciti'");
      return result(step, rows > 0, rows + " staff requests", { rows }, now);
    }
    case "M5.8": {
      const rows = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM staff_requests WHERE tenant_id = 'myciti' AND decided_by IS NOT NULL AND decision_comment IS NOT NULL AND decision_comment != ''",
      );
      return result(step, rows > 0, rows + " staff requests with a manager comment", { rows }, now);
    }
    case "M5.9": {
      const notices = await countRows(db, "SELECT COUNT(*) AS n FROM notifications WHERE ref_type = 'staff_request'");
      return result(step, notices > 0, notices + " staff-request notifications", { notices }, now);
    }
    case "M6.1": {
      const doc = await readWorkflow(db);
      const stores = doc && Array.isArray(doc.stores) ? doc.stores.length : 0;
      return result(step, stores > 0, stores + " floor linen stores in workflow state", { stores }, now);
    }
    case "M6.2": {
      const doc = await readWorkflow(db);
      const duties = doc && doc.topUpDuties && typeof doc.topUpDuties === "object" ? Object.keys(doc.topUpDuties as Record<string, unknown>).length : 0;
      const assigned = await auditCount(db, "hk_topup_duty_assigned");
      return result(step, duties > 0 || assigned > 0, duties + " current top-up duties, " + assigned + " assign audits", { duties, assigned }, now);
    }
    case "M6.3": {
      const completed = await auditCount(db, "hk_topup_completed");
      return result(step, completed > 0, completed + " top-up completion audits", { completed }, now);
    }
    case "M6.4": {
      const doc = await readWorkflow(db);
      const notices = doc && Array.isArray(doc.topUpReassignmentNotices) ? doc.topUpReassignmentNotices.length : 0;
      const reassigned = await auditCount(db, "hk_topup_duty_reassigned");
      const acked = await auditCount(db, "hk_topup_reassignment_ack");
      return result(step, notices > 0 || reassigned > 0 || acked > 0, notices + " reassignment notices, " + reassigned + " reassign audits, " + acked + " OK Noted audits", { notices, reassigned, acked }, now);
    }
    case "M6.5": {
      const tasks = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM housekeeping_tasks WHERE tenant_id = 'myciti' AND status IN ('claimed','in_progress','completed','inspected','redo')",
      );
      return result(step, tasks > 0, tasks + " housekeeping tasks in a cleaning state", { tasks }, now);
    }
    case "M6.6": {
      const photos = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM housekeeping_tasks WHERE tenant_id = 'myciti' AND photo_r2_key IS NOT NULL AND photo_r2_key != ''",
      );
      const attachments = await countRows(db, "SELECT COUNT(*) AS n FROM attachments");
      const doc = await readWorkflow(db);
      const roomPhotos = doc && doc.roomPhotos && typeof doc.roomPhotos === "object" ? Object.keys(doc.roomPhotos as Record<string, unknown>).length : 0;
      return result(step, photos > 0 || attachments > 0 || roomPhotos > 0, photos + " task photos, " + attachments + " attachments, " + roomPhotos + " workflow room photos", { photos, attachments, roomPhotos }, now);
    }
    case "M6.7": {
      const tasks = await countRows(db, "SELECT COUNT(*) AS n FROM housekeeping_tasks WHERE tenant_id = 'myciti' AND status = 'inspected'");
      return result(step, tasks > 0, tasks + " inspected housekeeping tasks", { tasks }, now);
    }
    case "M6.8": {
      const tasks = await countRows(db, "SELECT COUNT(*) AS n FROM housekeeping_tasks WHERE tenant_id = 'myciti' AND status = 'redo'");
      return result(step, tasks > 0, tasks + " redo housekeeping tasks", { tasks }, now);
    }
    case "M6.9": {
      const doc = await readWorkflow(db);
      const stores = doc && Array.isArray(doc.stores) ? (doc.stores as Array<Record<string, unknown>>) : [];
      const reconciled = stores.filter((store) => store.reconciliation).length;
      const history = doc && Array.isArray(doc.history) ? doc.history.length : 0;
      return result(step, reconciled > 0 || history > 0, reconciled + " stores with reconciliation, " + history + " history rows", { reconciled, history }, now);
    }
    case "M6.10": {
      const rows = await countRows(db, "SELECT COUNT(*) AS n FROM pci_requests WHERE tenant_id = 'myciti'");
      return result(step, rows > 0, rows + " PCI requests", { rows }, now);
    }
    case "M6.11": {
      const rows = await countRows(db, "SELECT COUNT(*) AS n FROM guest_requests WHERE tenant_id = 'myciti'");
      return result(step, rows > 0, rows + " guest requests", { rows }, now);
    }
    case "M6.12": {
      const rows = await countRows(db, "SELECT COUNT(*) AS n FROM maintenance_tickets WHERE tenant_id = 'myciti'");
      return result(step, rows > 0, rows + " maintenance tickets", { rows }, now);
    }
    case "M6.13": {
      const rows = await countRows(db, "SELECT COUNT(*) AS n FROM maintenance_inventory WHERE tenant_id = 'myciti'");
      const updated = await countRows(db, "SELECT COUNT(*) AS n FROM maintenance_inventory WHERE tenant_id = 'myciti' AND version > 1");
      return result(step, rows > 0, rows + " maintenance inventory rows, " + updated + " edited", { rows, updated }, now);
    }
    case "M7.1": {
      const rows = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM attendance_daily_ledger WHERE tenant_id = 'myciti' AND clock_in_at IS NOT NULL",
      );
      return result(step, rows > 0, rows + " attendance rows with clock-in times", { rows }, now);
    }
    case "M7.2": {
      const rows = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM attendance_daily_ledger WHERE tenant_id = 'myciti' AND adjusted_by IS NOT NULL",
      );
      const audits = await auditCount(db, "attendance.correct");
      return result(step, rows > 0 || audits > 0, rows + " adjusted ledger rows, " + audits + " correct audits", { rows, audits }, now);
    }
    case "M7.3": {
      const audits = await auditCount(db, "attendance.mark_present");
      return result(step, audits > 0, audits + " mark-present audits", { audits }, now);
    }
    case "M7.4": {
      const rows = await countRows(db, "SELECT COUNT(*) AS n FROM attendance_daily_ledger WHERE tenant_id = 'myciti' AND excused = 1");
      const audits = await auditCount(db, "attendance.excuse_late");
      return result(step, rows > 0 || audits > 0, rows + " excused ledger rows, " + audits + " excuse-late audits", { rows, audits }, now);
    }
    case "M7.5": {
      const flagged = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM attendance_daily_ledger WHERE tenant_id = 'myciti' AND (gps_flagged = 1 OR review_required = 1)",
      );
      return result(step, flagged > 0, flagged + " flagged punches available for the filter", { flagged }, now);
    }
    case "M7.6": {
      const attendance = await countRows(db, "SELECT COUNT(*) AS n FROM attendance_daily_ledger WHERE tenant_id = 'myciti'");
      const ot = await countRows(db, "SELECT COUNT(*) AS n FROM ot_requests WHERE tenant_id = 'myciti'");
      return result(step, attendance > 0 || ot > 0, attendance + " attendance rows, " + ot + " OT rows", { attendance, ot }, now);
    }
    case "M7.7": {
      const rows = await countRows(db, "SELECT COUNT(*) AS n FROM attendance_daily_ledger WHERE tenant_id = 'myciti'");
      return result(step, rows > 0, rows + " attendance rows for the team report", { rows }, now);
    }
    case "M7.8": {
      const rows = await countRows(db, "SELECT COUNT(*) AS n FROM attendance_daily_ledger WHERE tenant_id = 'myciti'");
      const open = await countRows(
        db,
        "SELECT COUNT(*) AS n FROM attendance_daily_ledger WHERE tenant_id = 'myciti' AND clock_in_at IS NOT NULL AND clock_out_at IS NULL",
      );
      return result(step, rows > 0, rows + " ledger rows, " + open + " still open", { rows, open }, now);
    }
    case "M7.9": {
      const locks = await countRows(db, "SELECT COUNT(*) AS n FROM month_locks WHERE tenant_id = 'myciti'");
      return result(step, locks > 0, locks + " month lock rows", { locks }, now);
    }
    case "M7.10": {
      const audits = await auditCount(db, "month_lock.unlock");
      return result(step, audits > 0, audits + " month unlock audits", { audits }, now);
    }
    case "M7.11": {
      const failures = await countRows(db, "SELECT COUNT(*) AS n FROM clock_failures WHERE tenant_id = 'myciti'");
      return result(step, failures > 0, failures + " clock failure log rows", { failures }, now);
    }
    case "M7.12": {
      const value = await readSetting(db, "late_grace_minutes");
      const present = value !== null && value !== undefined;
      return result(step, present, present ? "late_grace_minutes is " + JSON.stringify(value) : "late_grace_minutes is not stored", { value }, now);
    }
    case "M7.13": {
      const created = await auditCount(db, "user.create");
      const users = await countRows(db, "SELECT COUNT(*) AS n FROM users");
      return result(step, created > 0, created + " user.create audits after import or add, " + users + " users", { created, users }, now);
    }
    case "M7.14": {
      const rows = await countRows(db, "SELECT COUNT(*) AS n FROM users WHERE birthday_mmdd IS NOT NULL AND birthday_mmdd != ''");
      return result(step, rows > 0, rows + " users with a birthday", { rows }, now);
    }
    case "M7.15": {
      const rows = await countRows(db, "SELECT COUNT(*) AS n FROM announcements");
      return result(step, rows > 0, rows + " announcements", { rows }, now);
    }
    case "M7.16": {
      const closed = await countRows(db, "SELECT COUNT(*) AS n FROM announcements WHERE closed = 1");
      const audits = await auditCount(db, "announcement.delete");
      return result(step, closed > 0 || audits > 0, closed + " closed announcements, " + audits + " delete audits", { closed, audits }, now);
    }
    case "M7.17": {
      const rows = await countRows(db, "SELECT COUNT(*) AS n FROM users WHERE attendance_starts_from IS NOT NULL AND attendance_starts_from != ''");
      const audits = await auditCount(db, "attendance.start_from_first_clock_in");
      return result(step, rows > 0 || audits > 0, rows + " users with attendance start dates, " + audits + " bulk-start audits", { rows, audits }, now);
    }
    case "M7.18": {
      const value = await readSetting(db, "push_subscriptions");
      const count = value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value as Record<string, unknown>).length : 0;
      return result(step, count > 0, count + " stored push subscriptions", { count }, now);
    }
    default: {
      throw new Error("Unhandled guided step " + step);
    }
  }
}
