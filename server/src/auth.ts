import { appendAuditLog } from "./audit-log.ts";
import { computeAnnualLeaveEntitlement, isValidLeaveDays } from "./labor-law-leave.ts";
import { exposedCarryForward } from "./leave.ts";
import { ApiError, klParts, normalizeEmail, normalizeMobile, randomToken, sha256Hex, type SqlDatabase } from "./db.ts";
import {
  assertCanGrantAssignableRole,
  assertCanGrantRole,
  assertSuperuserDepartmentRule,
  assignableRoleToPrimary,
  canAccessDepartment,
  canGrantRole,
  canManageUsers,
  canViewStatutoryLeaveEntitlements,
  defaultCanClaimOt,
  highestUserRole,
  roleRank,
  deriveDefaultAssignableRole,
  hasRole,
  isAdminLike,
  isNonStaff,
  isValidAssignableRole,
  isValidDepartment,
  isValidRole,
  parseUserRoles,
  seesAllDepartments,
} from "./rbac.ts";
import { preferredStaffName, type AssignableRole, type Department, type Role, type SessionUser, type UserRecord } from "./types.ts";

const PBKDF2_ITERATIONS = 100_000;
const SESSION_TTL_MS = 14 * 24 * 3600 * 1000; // 14 days
const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;   // 7 days
const RESET_TTL_MS = 24 * 3600 * 1000;        // 24 hours

function bytesToB64(bytes: Uint8Array): string {
  let raw = "";
  for (const b of bytes) raw += String.fromCharCode(b);
  return btoa(raw);
}

function b64ToBytes(value: string): Uint8Array {
  const raw = atob(value);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
    key,
    256,
  );
  return new Uint8Array(bits);
}

export async function hashPassword(password: string): Promise<string> {
  if (password.length < 8) {
    throw new ApiError(400, "WEAK_PASSWORD", "Password must be at least 8 characters.");
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToB64(salt)}$${bytesToB64(hash)}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;
  const [scheme, iterText, saltB64, hashB64] = stored.split("$");
  if (scheme !== "pbkdf2" || !saltB64 || !hashB64) return false;
  const iterations = Number(iterText);
  if (!Number.isFinite(iterations) || iterations < 1) return false;
  const actual = await pbkdf2(password, b64ToBytes(saltB64), iterations);
  const expected = b64ToBytes(hashB64);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i += 1) diff |= actual[i] ^ expected[i];
  return diff === 0;
}

export function toSessionUser(row: UserRecord): SessionUser {
  let extraViewDepts: string[] = [];
  try {
    const parsed = JSON.parse(row.extra_view_depts_json);
    if (Array.isArray(parsed)) extraViewDepts = parsed.map(String);
  } catch {
    extraViewDepts = [];
  }
  const roles = parseUserRoles(row);
  return {
    uid: row.uid,
    staffCode: row.staff_code,
    name: row.name,
    nickname: String(row.nickname ?? "").trim(),
    mobile: row.mobile,
    email: row.email,
    role: row.role,
    roles,
    department: row.department,
    extraViewDepts,
    canActAsHm: row.can_act_as_hm === 1,
    canClaimOt: row.can_claim_ot === undefined || row.can_claim_ot === null ? defaultCanClaimOt(row) : row.can_claim_ot === 1,
    active: row.active === 1,
    mustChangePassword: row.must_change_password === 1,
    anywhere: row.anywhere === 1 || isAdminLike({ role: row.role, roles }),
    birthdayMmdd: row.birthday_mmdd,
    defaultShiftCode: row.default_shift_code || "",
  };
}

export function normalizeBirthdayMmdd(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null;
  const text = String(raw).trim();
  if (!text) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const mmdd = iso ? iso[2] + "-" + iso[3] : text;
  if (!/^\d{2}-\d{2}$/.test(mmdd)) {
    throw new ApiError(400, "INVALID_BIRTHDAY", "Birthday must be MM-DD or YYYY-MM-DD.");
  }
  const month = Number(mmdd.slice(0, 2));
  const day = Number(mmdd.slice(3, 5));
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    throw new ApiError(400, "INVALID_BIRTHDAY", "Birthday must be a valid MM-DD.");
  }
  return mmdd;
}

function isAccountBlockedByResign(row: UserRecord, nowDate: string): boolean {
  if (!row.resign_date) return false;
  return nowDate > row.resign_date;
}

/** M012: Revoke sessions where user is either the active identity OR the impersonator. */
async function revokeAllSessionsForUser(db: SqlDatabase, uid: string, nowIso: string, exceptTokenHash?: string): Promise<void> {
  if (exceptTokenHash) {
    await db.run(
      "UPDATE sessions SET revoked_at = ? WHERE (uid = ? OR impersonator_uid = ?) AND revoked_at IS NULL AND token_hash != ?",
      [nowIso, uid, uid, exceptTokenHash],
    );
  } else {
    await db.run(
      "UPDATE sessions SET revoked_at = ? WHERE (uid = ? OR impersonator_uid = ?) AND revoked_at IS NULL",
      [nowIso, uid, uid],
    );
  }
}

/** M105: Reject non-boolean types instead of silently coercing strings like 'false' to true. */
function assertOptionalBool(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    throw new ApiError(400, "INVALID_BOOLEAN", `Field '${field}' must be a boolean.`);
  }
  return value;
}

const LOGIN_MAX_ATTEMPTS = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

export async function createSession(db: SqlDatabase, uid: string, now = new Date()): Promise<{ token: string; expiresAt: string }> {
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
  await db.run(
    "INSERT INTO sessions (token_hash, uid, created_at, expires_at) VALUES (?, ?, ?, ?)",
    [tokenHash, uid, createdAt, expiresAt],
  );
  return { token, expiresAt };
}

export interface ImpersonationState {
  active: boolean;
  originalUser?: {
    uid: string;
    name: string;
    nickname?: string;
    role: Role;
  };
}

export interface AuthenticatedSession {
  user: SessionUser;
  impersonating: ImpersonationState;
  realActor: SessionUser;
  sessionCreatedAt: string;
}

export async function authenticateSession(
  db: SqlDatabase,
  token: string,
  now = new Date(),
): Promise<AuthenticatedSession | null> {
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const session = await db.first<{
    uid: string;
    impersonator_uid: string | null;
    created_at: string;
    expires_at: string;
    revoked_at: string | null;
  }>(
    "SELECT uid, impersonator_uid, created_at, expires_at, revoked_at FROM sessions WHERE token_hash = ?",
    [tokenHash],
  );
  if (!session || session.revoked_at) return null;
  if (new Date(session.expires_at).getTime() <= now.getTime()) return null;

  const user = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [session.uid]);
  if (!user || user.active !== 1 || user.pending === 1) return null;
  const todayKl = new Date(now.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  if (isAccountBlockedByResign(user, todayKl)) return null;

  const sessionUser = toSessionUser(user);
  if (session.impersonator_uid && session.impersonator_uid !== session.uid) {
    const orig = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [session.impersonator_uid]);
    if (!orig || orig.active !== 1 || orig.pending === 1 || isAccountBlockedByResign(orig, todayKl)) {
      await db.run("UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL", [now.toISOString(), tokenHash]);
      return null;
    }
    const realActor = toSessionUser(orig);
    if (!hasRole(realActor, "superuser")) {
      await db.run("UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL", [now.toISOString(), tokenHash]);
      return null;
    }
    sessionUser.impersonatorUid = realActor.uid;
    return {
      user: sessionUser,
      realActor,
      sessionCreatedAt: session.created_at,
      impersonating: {
        active: true,
        originalUser: { uid: realActor.uid, name: realActor.name, nickname: realActor.nickname ?? "", role: realActor.role },
      },
    };
  }

  return {
    user: sessionUser,
    realActor: sessionUser,
    sessionCreatedAt: session.created_at,
    impersonating: { active: false },
  };
}

export async function authenticateToken(db: SqlDatabase, token: string, now = new Date()): Promise<SessionUser | null> {
  const session = await authenticateSession(db, token, now);
  return session?.user ?? null;
}

export async function startImpersonation(
  db: SqlDatabase,
  token: string,
  targetUid: string,
  now = new Date(),
): Promise<{ user: SessionUser; impersonating: ImpersonationState }> {
  const session = await authenticateSession(db, token, now);
  if (!session) throw new ApiError(401, "UNAUTHORIZED", "Authentication required.");
  const realActor = session.realActor;
  if (realActor.role !== "superuser" || !realActor.active) {
    throw new ApiError(403, "FORBIDDEN", "Only Superuser can view as another user.");
  }
  const cleanUid = targetUid.trim();
  if (!cleanUid) throw new ApiError(400, "MISSING_UID", "Target user uid is required.");

  const target = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [cleanUid]);
  if (!target) throw new ApiError(404, "USER_NOT_FOUND", "Target user not found.");
  if (target.active !== 1 || target.pending === 1) {
    throw new ApiError(409, "ACCOUNT_INACTIVE", "Target user account is inactive.");
  }

  const tokenHash = await sha256Hex(token);
  const nowIso = now.toISOString();
  const targetSessionUser = toSessionUser(target);

  if (target.uid === realActor.uid) {
    await db.run(
      "UPDATE sessions SET uid = ?, impersonator_uid = NULL WHERE token_hash = ?",
      [realActor.uid, tokenHash],
    );
    await appendAuditLog(db, {
      actorId: realActor.uid,
      actorRole: realActor.role,
      action: "IMPERSONATE_END",
      entityType: "session",
      entityId: session.user.uid,
      details: { returnedTo: realActor.uid },
      at: nowIso,
    });
    return { user: targetSessionUser, impersonating: { active: false } };
  }

  await db.run(
    "UPDATE sessions SET uid = ?, impersonator_uid = ? WHERE token_hash = ?",
    [target.uid, realActor.uid, tokenHash],
  );
  await appendAuditLog(db, {
    actorId: realActor.uid,
    actorRole: realActor.role,
    action: "IMPERSONATE_START",
    entityType: "session",
    entityId: target.uid,
    details: { targetUid: target.uid, targetName: target.name, targetRole: target.role, targetDepartment: target.department },
    at: nowIso,
  });
  return {
    user: targetSessionUser,
    impersonating: {
      active: true,
      originalUser: { uid: realActor.uid, name: realActor.name, nickname: realActor.nickname ?? "", role: realActor.role },
    },
  };
}

export async function stopImpersonation(
  db: SqlDatabase,
  token: string,
  now = new Date(),
): Promise<{ user: SessionUser; impersonating: ImpersonationState }> {
  const session = await authenticateSession(db, token, now);
  if (!session) throw new ApiError(401, "UNAUTHORIZED", "Authentication required.");
  if (!session.impersonating.active || !session.impersonating.originalUser) {
    throw new ApiError(400, "NOT_IMPERSONATING", "Session is not currently viewing as another user.");
  }
  const realActor = session.realActor;
  const tokenHash = await sha256Hex(token);
  const nowIso = now.toISOString();
  await db.run(
    "UPDATE sessions SET uid = ?, impersonator_uid = NULL WHERE token_hash = ?",
    [realActor.uid, tokenHash],
  );
  await appendAuditLog(db, {
    actorId: realActor.uid,
    actorRole: realActor.role,
    action: "IMPERSONATE_END",
    entityType: "session",
    entityId: session.user.uid,
    details: { endedTargetUid: session.user.uid, returnedTo: realActor.uid },
    at: nowIso,
  });
  return { user: realActor, impersonating: { active: false } };
}

export async function loginWithMobile(
  db: SqlDatabase,
  identifier: string,
  password: string,
  now = new Date(),
): Promise<{ token: string; expiresAt: string; user: SessionUser }> {
  const trimmed = identifier.trim();
  if (!trimmed || !password) {
    throw new ApiError(400, "MISSING_CREDENTIALS", "Mobile number and password are required.");
  }

  const normalized = normalizeMobile(trimmed);
  const plusNormalized = normalized ? `+${normalized}` : "";
  const throttleKey = (normalized || trimmed).toLowerCase();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();

  // M098: Check login throttling
  const attemptRow = await db.first<{ attempts: number; window_start: string; locked_until: string | null }>(
    "SELECT attempts, window_start, locked_until FROM login_attempts WHERE key = ?",
    [throttleKey],
  );
  if (attemptRow?.locked_until && new Date(attemptRow.locked_until).getTime() > nowMs) {
    throw new ApiError(429, "TOO_MANY_ATTEMPTS", "Too many failed login attempts. Please try again later.");
  }

  const recordFailure = async () => {
    const windowExpired = !attemptRow || nowMs - new Date(attemptRow.window_start).getTime() > LOGIN_WINDOW_MS;
    const nextAttempts = windowExpired ? 1 : (attemptRow.attempts + 1);
    const windowStart = windowExpired ? nowIso : attemptRow.window_start;
    const lockedUntil = nextAttempts >= LOGIN_MAX_ATTEMPTS ? new Date(nowMs + LOGIN_WINDOW_MS).toISOString() : null;
    await db.run(
      `INSERT INTO login_attempts (key, attempts, window_start, locked_until, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET attempts = excluded.attempts, window_start = excluded.window_start, locked_until = excluded.locked_until, updated_at = excluded.updated_at`,
      [throttleKey, nextAttempts, windowStart, lockedUntil, nowIso],
    );
  };

  // M239: Reject ambiguous identifiers
  const matches = await db.all<UserRecord>(
    `SELECT * FROM users
     WHERE (mobile IS NOT NULL AND mobile != '' AND (mobile = ? OR mobile = ? OR mobile = ?))
        OR (email IS NOT NULL AND email != '' AND LOWER(email) = LOWER(?))
        OR (staff_code IS NOT NULL AND staff_code != '' AND staff_code = ?)
     LIMIT 2`,
    [normalized || "__none__", plusNormalized || "__none__", trimmed, trimmed, trimmed],
  );
  if (matches.length !== 1) {
    await recordFailure();
    throw new ApiError(401, "INVALID_CREDENTIALS", "Invalid mobile number or password.");
  }
  const row = matches[0];
  const ok = await verifyPassword(password, row.password_hash);
  if (!ok) {
    await recordFailure();
    throw new ApiError(401, "INVALID_CREDENTIALS", "Invalid mobile number or password.");
  }
  await db.run("DELETE FROM login_attempts WHERE key = ?", [throttleKey]);
  // M240: Clean up expired sessions opportunistically
  await db.run("DELETE FROM sessions WHERE expires_at < ?", [nowIso]);
  if (row.pending === 1) {
    throw new ApiError(403, "ACCOUNT_PENDING", "Account invite has not been accepted yet.");
  }
  if (row.active !== 1) {
    throw new ApiError(403, "ACCOUNT_INACTIVE", "This account is inactive.");
  }
  const todayKl = new Date(now.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  if (isAccountBlockedByResign(row, todayKl)) {
    throw new ApiError(403, "ACCOUNT_RESIGNED", "This account is past its resignation cutoff date.");
  }

  const { token, expiresAt } = await createSession(db, row.uid, now);
  const user = toSessionUser(row);
  await appendAuditLog(db, {
    actorId: user.uid,
    actorRole: user.role,
    action: "auth.login",
    entityType: "session",
    entityId: user.uid,
    details: { identifier: normalized || trimmed },
    at: now.toISOString(),
  });
  return { token, expiresAt, user };
}

export async function logoutSession(db: SqlDatabase, token: string, actor: SessionUser, now = new Date()): Promise<void> {
  const tokenHash = await sha256Hex(token);
  await db.run("UPDATE sessions SET revoked_at = ? WHERE token_hash = ?", [now.toISOString(), tokenHash]);
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "auth.logout",
    entityType: "session",
    entityId: actor.uid,
    at: now.toISOString(),
  });
}

export async function changeOwnPassword(
  db: SqlDatabase,
  actor: SessionUser,
  currentPassword: string,
  newPassword: string,
  now = new Date(),
  currentToken?: string,
): Promise<void> {
  const row = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [actor.uid]);
  if (!row) throw new ApiError(404, "USER_NOT_FOUND", "User not found.");
  const ok = await verifyPassword(currentPassword, row.password_hash);
  if (!ok) throw new ApiError(401, "INVALID_PASSWORD", "Current password is incorrect.");
  const nextHash = await hashPassword(newPassword);
  const nowIso = now.toISOString();
  await db.run(
    "UPDATE users SET password_hash = ?, must_change_password = 0, version = version + 1, updated_at = ? WHERE uid = ?",
    [nextHash, nowIso, actor.uid],
  );
  const keepHash = currentToken ? await sha256Hex(currentToken) : undefined;
  await revokeAllSessionsForUser(db, actor.uid, nowIso, keepHash);
  // M104: Invalidate outstanding password reset links after password change
  await db.run("UPDATE password_resets SET status = 'cancelled' WHERE uid = ? AND status = 'pending'", [actor.uid]);
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "auth.change_password",
    entityType: "user",
    entityId: actor.uid,
    at: now.toISOString(),
  });
}

// ============================================================================
// User Management (strict server-side RBAC + Superuser rules)
// ============================================================================

export interface CreateUserInput {
  uid?: string;
  staffCode?: string | null;
  name: string;
  mobile: string;
  email?: string | null;
  role?: Role;
  roles?: AssignableRole[];
  department?: Department;
  password?: string;
  canActAsHm?: boolean;
  anywhere?: boolean;
  defaultShiftCode?: string;
  pattern?: string;
  attendanceStartsFrom?: string | null;
  resignDate?: string | null;
  nickname?: string | null;
  birthdayMmdd?: string | null;
  alEntitlement?: number;
  mcEntitlement?: number;
  hospEntitlement?: number;
  maternityEntitlement?: number;
  paternityEntitlement?: number;
  compassionateEntitlement?: number;
  marriageEntitlement?: number;
  gender?: string;
  alCarryForward?: number | null;
  mustChangePassword?: boolean;
}

export async function createUserProfile(
  db: SqlDatabase,
  actor: SessionUser,
  input: CreateUserInput,
  now = new Date(),
): Promise<SessionUser> {
  if (!canManageUsers(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Not permitted to create user profiles.");
  }

  let resolvedRoles: AssignableRole[] = [];
  if (Array.isArray(input.roles) && input.roles.length > 0) {
    for (const r of input.roles) {
      if (!isValidAssignableRole(r)) {
        throw new ApiError(400, "INVALID_ROLE", `Invalid assignable role: ${String(r)}`);
      }
      if (!resolvedRoles.includes(r)) resolvedRoles.push(r);
    }
    for (const r of resolvedRoles) {
      assertCanGrantAssignableRole(actor, r);
    }
  }

  const primaryFromRoles = resolvedRoles.length > 0 ? assignableRoleToPrimary(resolvedRoles[0]) : null;
  const resolvedRole: Role = input.role ?? primaryFromRoles?.role ?? "staff";
  const resolvedDept: Department = input.department !== undefined ? input.department : (primaryFromRoles?.department ?? "");

  if (!isValidRole(resolvedRole)) {
    throw new ApiError(400, "INVALID_ROLE", `Invalid role: ${String(resolvedRole)}`);
  }
  if (!isValidDepartment(resolvedDept)) {
    throw new ApiError(400, "INVALID_DEPARTMENT", `Invalid department: ${String(resolvedDept)}`);
  }
  assertCanGrantRole(actor, resolvedRole);
  assertSuperuserDepartmentRule(resolvedRole, resolvedDept);
  // M005: Only Superuser can grant Admin + HM approval authority
  const canActAsHmVal = assertOptionalBool(input.canActAsHm, "canActAsHm");
  if (canActAsHmVal === true && !hasRole(actor, "superuser")) {
    throw new ApiError(403, "FORBIDDEN", "Only a Superuser may grant Admin + HM authority.");
  }
  assertOptionalBool(input.anywhere, "anywhere");
  assertOptionalBool(input.mustChangePassword, "mustChangePassword");

  if (resolvedRoles.length === 0) {
    const derived = deriveDefaultAssignableRole(resolvedRole, resolvedDept);
    if (derived) resolvedRoles = [derived];
  }

  if (input.canActAsHm && !hasRole(actor, "superuser")) {
    throw new ApiError(403, "FORBIDDEN", "Only a Superuser may grant Admin + HM authority.");
  }
  if (typeof input.mobile !== "string" || input.mobile.trim().length > 32) {
    throw new ApiError(400, "INVALID_MOBILE", "Valid mobile number (9-15 digits) is required.");
  }
  const mobile = normalizeMobile(input.mobile);
  if (!mobile) throw new ApiError(400, "INVALID_MOBILE", "Valid mobile number (9-15 digits) is required.");

  const existing = await db.first<{ uid: string }>("SELECT uid FROM users WHERE mobile = ?", [mobile]);
  if (existing) throw new ApiError(409, "MOBILE_EXISTS", "Mobile number is already registered.");

  const email = normalizeEmail(input.email);
  if (email) {
    const emailTaken = await db.first<{ uid: string }>("SELECT uid FROM users WHERE email IS NOT NULL AND LOWER(email) = ?", [email]);
    if (emailTaken) throw new ApiError(409, "EMAIL_EXISTS", "Email address is already registered.");
  }

  const uid = input.uid ?? `U-${crypto.randomUUID().slice(0, 8)}`;
  const passwordHash = input.password ? await hashPassword(input.password) : null;
  const accountReady = passwordHash ? 1 : 0;
  const pending = passwordHash ? 0 : 1;
  const nowIso = now.toISOString();
  const gender = normalizeGender(input.gender);
  const year = Number(klParts(now).date.slice(0, 4));
  const alEntitlement = input.alEntitlement ?? (input.attendanceStartsFrom ? computeAnnualLeaveEntitlement(input.attendanceStartsFrom, year) : 8);
  const maternityEntitlement = input.maternityEntitlement ?? (gender === "male" ? 0 : 98);
  const paternityEntitlement = input.paternityEntitlement ?? (gender === "female" ? 0 : 7);
  const createdCf = input.alCarryForward;
  const cfConfirmed = createdCf === undefined || createdCf === null ? 0 : 1;
  const cfDays = createdCf === undefined || createdCf === null ? 0 : createdCf;

  const inserted = await db.run(
    `INSERT INTO users
      (uid, staff_code, name, mobile, email, role, department, roles_json, can_act_as_hm, can_claim_ot, active, pending, account_ready,
       must_change_password, anywhere, default_shift_code, pattern, attendance_starts_from,
       resign_date, birthday_mmdd, al_entitlement, mc_entitlement, hosp_entitlement,
       password_hash, created_at, updated_at, nickname, gender, maternity_entitlement, paternity_entitlement,
       compassionate_entitlement, marriage_entitlement, al_carry_forward, al_carry_forward_year, al_carry_forward_confirmed)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      uid,
      input.staffCode ?? null,
      input.name.trim(),
      mobile,
      email,
      resolvedRole,
      resolvedRole === "superuser" ? "" : resolvedDept,
      JSON.stringify(resolvedRoles),
      input.canActAsHm && resolvedRole === "admin" ? 1 : 0,
      defaultCanClaimOt({ role: resolvedRole, department: resolvedDept, roles: resolvedRoles }) ? 1 : 0,
      pending,
      accountReady,
      input.anywhere || isAdminLike({ role: resolvedRole, roles: resolvedRoles }) ? 1 : 0,
      input.defaultShiftCode ?? "",
      input.pattern ?? "WWWWWRO",
      input.attendanceStartsFrom ?? null,
      input.resignDate ?? null,
      normalizeBirthdayMmdd(input.birthdayMmdd ?? null),
      alEntitlement,
      input.mcEntitlement ?? 14,
      input.hospEntitlement ?? 60,
      passwordHash,
      nowIso,
      nowIso,
      String(input.nickname ?? "").replace(/\s+/g, " ").trim().slice(0, 40),
      gender,
      maternityEntitlement,
      paternityEntitlement,
      input.compassionateEntitlement ?? 3,
      input.marriageEntitlement ?? 3,
      cfDays,
      cfConfirmed ? year : 2027,
      cfConfirmed,
    ],
  );
  if (inserted.changes !== 1) throw new ApiError(500, "USER_CREATE_FAILED", "Failed to create user profile.");

  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "user.create",
    entityType: "user",
    entityId: uid,
    details: { role: resolvedRole, roles: resolvedRoles, department: resolvedDept },
    at: nowIso,
  });

  const created = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [uid]);
  if (!created) throw new Error("Failed to read created user");
  return withLeaveEntitlement(created, actor);
}

export async function updateUserRoleOrStatus(
  db: SqlDatabase,
  actor: SessionUser,
  targetUid: string,
  patch: {
    role?: Role;
    roles?: AssignableRole[];
    department?: Department;
    canActAsHm?: boolean;
    canClaimOt?: boolean;
    active?: boolean;
    resignDate?: string | null;
    attendanceStartsFrom?: string | null;
    anywhere?: boolean;
    defaultShiftCode?: string;
    birthdayMmdd?: string | null;
    nickname?: string | null;
    name?: string;
    mobile?: string;
    email?: string | null;
    alEntitlement?: number;
    mcEntitlement?: number;
    hospEntitlement?: number;
    maternityEntitlement?: number;
    paternityEntitlement?: number;
    compassionateEntitlement?: number;
    marriageEntitlement?: number;
    gender?: string;
    alCarryForward?: number | null;
  },
  now = new Date(),
): Promise<SessionUser> {
  if (!canManageUsers(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Not permitted to update user profiles.");
  }
  const existing = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [targetUid]);
  if (!existing) throw new ApiError(404, "USER_NOT_FOUND", "User not found.");


  const existingRoles = parseUserRoles(existing);
  const targetIsSuperuser = existing.role === "superuser" || existingRoles.includes("superuser");
  const targetIsAdminLike = isAdminLike({ role: existing.role, roles: existingRoles });

  // Q2=C: Only a Superuser may modify, downgrade, or deactivate a Superuser account
  if (targetIsSuperuser && !hasRole(actor, "superuser")) {
    throw new ApiError(403, "FORBIDDEN", "Only a Superuser can modify or deactivate a Superuser account.");
  }
  // Non-admin cannot modify an admin
  if (targetIsAdminLike && !isAdminLike(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Only Admin or Superuser can modify Admin/Superuser accounts.");
  }
  assertOptionalBool(patch.active, "active");
  assertOptionalBool(patch.canActAsHm, "canActAsHm");
  assertOptionalBool(patch.anywhere, "anywhere");
  if (patch.canActAsHm !== undefined && !hasRole(actor, "superuser")) {
    throw new ApiError(403, "FORBIDDEN", "Only a Superuser may grant or revoke Admin + HM authority.");
  }

  let nextRoles: AssignableRole[] = existingRoles;
  let primaryFromRoles: { role: Role; department: Department } | null = null;
  if (patch.roles !== undefined) {
    if (!Array.isArray(patch.roles) || patch.roles.length === 0) {
      throw new ApiError(400, "INVALID_ROLE", "At least one assignable role is required.");
    }
    const deduped: AssignableRole[] = [];
    for (const r of patch.roles) {
      if (!isValidAssignableRole(r)) {
        throw new ApiError(400, "INVALID_ROLE", `Invalid assignable role: ${String(r)}`);
      }
      if (!deduped.includes(r)) deduped.push(r);
    }
    for (const r of deduped) {
      if (!existingRoles.includes(r)) {
        assertCanGrantAssignableRole(actor, r);
      }
    }
    nextRoles = deduped;
    primaryFromRoles = assignableRoleToPrimary(deduped[0]);
  }

  const nextRole = patch.role ?? primaryFromRoles?.role ?? existing.role;
  const nextDept =
    patch.department !== undefined
      ? patch.department
      : (primaryFromRoles ? (nextRole === "superuser" ? "" : primaryFromRoles.department) : existing.department);
  const nextActive = patch.active !== undefined ? (patch.active ? 1 : 0) : existing.active;
  if (!isValidRole(nextRole)) throw new ApiError(400, "INVALID_ROLE", "Invalid role.");
  if (!isValidDepartment(nextDept)) throw new ApiError(400, "INVALID_DEPARTMENT", "Invalid department.");
  if (patch.role && patch.role !== existing.role) {
    assertCanGrantRole(actor, nextRole);
  }
  assertSuperuserDepartmentRule(nextRole, nextDept);

  if (patch.roles === undefined && (patch.role !== undefined || patch.department !== undefined) && existingRoles.length <= 1) {
    const derived = deriveDefaultAssignableRole(nextRole, nextDept);
    nextRoles = derived ? [derived] : [];
  }

  // Q2=C: Last active Superuser can NEVER be downgraded or deactivated
  const nextIsSuperuser = nextRole === "superuser" || nextRoles.includes("superuser");
  if (targetIsSuperuser && existing.active === 1 && (!nextIsSuperuser || nextActive === 0)) {
    if ((await countActiveSuperusers(db)) <= 1) {
      throw new ApiError(409, "LAST_SUPERUSER_PROTECTED", "The last active Superuser cannot be downgraded or deactivated.");
    }
  }

  // Q2: nobody may deactivate their own account (checked after the last-Superuser rule so that rule keeps its 409)
  if (patch.active === false && targetUid === actor.uid) {
    throw new ApiError(400, "CANNOT_DEACTIVATE_SELF", "You cannot deactivate your own account.");
  }

  const nextCanActAsHm =
    nextRole === "admin"
      ? (patch.canActAsHm !== undefined ? (patch.canActAsHm ? 1 : 0) : existing.can_act_as_hm)
      : 0;

  const nextCanClaimOt =
    patch.canClaimOt !== undefined
      ? (patch.canClaimOt ? 1 : 0)
      : (existing.can_claim_ot === undefined || existing.can_claim_ot === null
        ? (defaultCanClaimOt({ role: nextRole, department: nextDept, roles: nextRoles }) ? 1 : 0)
        : existing.can_claim_ot);

  const nextAl = patch.alEntitlement ?? existing.al_entitlement;
  if (patch.alEntitlement !== undefined && !isValidLeaveDays(patch.alEntitlement, 0)) {
    throw new ApiError(400, "INVALID_AL_ENTITLEMENT", "AL Entitled must be between 0 and 366 days in half-day steps.");
  }
  const statutoryPatch = patch.mcEntitlement !== undefined || patch.hospEntitlement !== undefined || patch.maternityEntitlement !== undefined
    || patch.paternityEntitlement !== undefined || patch.compassionateEntitlement !== undefined || patch.marriageEntitlement !== undefined;
  if (statutoryPatch && !canViewStatutoryLeaveEntitlements(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Only HR Manager, Hotel Manager, or Superuser can view or edit statutory leave entitlements.");
  }
  const nextMc = patch.mcEntitlement ?? existing.mc_entitlement;
  const nextHosp = patch.hospEntitlement ?? existing.hosp_entitlement;
  const nextMl = patch.maternityEntitlement ?? existing.maternity_entitlement ?? 98;
  const nextPl = patch.paternityEntitlement ?? existing.paternity_entitlement ?? 7;
  const nextCl = patch.compassionateEntitlement ?? existing.compassionate_entitlement ?? 3;
  const nextMrl = patch.marriageEntitlement ?? existing.marriage_entitlement ?? 3;
  for (const [label, value] of [["MC", nextMc], ["HL", nextHosp], ["ML", nextMl], ["PL", nextPl], ["CL", nextCl], ["MRL", nextMrl]] as const) {
    if (!isValidLeaveDays(value, 0)) throw new ApiError(400, "INVALID_LEAVE_ENTITLEMENT", `${label} entitlement must be between 0 and 366 days in half-day steps.`);
  }
  const nextGender = patch.gender !== undefined ? normalizeGender(patch.gender) : String(existing.gender ?? "");
  let nextMobile = existing.mobile;
  if (patch.mobile !== undefined) {
    if (typeof patch.mobile !== "string" || patch.mobile.trim().length > 32) {
      throw new ApiError(400, "INVALID_MOBILE", "Valid mobile number (9-15 digits) is required.");
    }
    const normalizedMobile = normalizeMobile(patch.mobile);
    if (!normalizedMobile) throw new ApiError(400, "INVALID_MOBILE", "Valid mobile number (9-15 digits) is required.");
    const mobileTaken = await db.first<{ uid: string }>("SELECT uid FROM users WHERE mobile = ? AND uid != ?", [normalizedMobile, targetUid]);
    if (mobileTaken) throw new ApiError(409, "MOBILE_EXISTS", "Mobile number is already registered.");
    nextMobile = normalizedMobile;
  }
  let nextEmail = existing.email;
  if (patch.email !== undefined) {
    nextEmail = normalizeEmail(patch.email);
    if (nextEmail) {
      const emailTaken = await db.first<{ uid: string }>("SELECT uid FROM users WHERE email IS NOT NULL AND LOWER(email) = ? AND uid != ?", [nextEmail, targetUid]);
      if (emailTaken) throw new ApiError(409, "EMAIL_EXISTS", "Email address is already registered.");
    }
  }
  let nextCf = existing.al_carry_forward ?? 0;
  let nextCfYear = existing.al_carry_forward_year ?? null;
  let nextCfConfirmed = existing.al_carry_forward_confirmed ?? 0;
  if (patch.alCarryForward !== undefined) {
    if (patch.alCarryForward === null) {
      nextCf = 0;
      nextCfYear = 2027;
      nextCfConfirmed = 0;
    } else {
      if (!isValidLeaveDays(patch.alCarryForward, -366)) {
        throw new ApiError(400, "INVALID_CARRY_FORWARD", "Carry Forward must be a number in half-day steps.");
      }
      nextCf = patch.alCarryForward;
      nextCfYear = Number(klParts(now).date.slice(0, 4));
      nextCfConfirmed = 1;
    }
  }

  const nowIso = now.toISOString();
  const updatedRow = await db.run(
    `UPDATE users
     SET al_entitlement = ?, role = ?, department = ?, roles_json = ?, can_act_as_hm = ?, can_claim_ot = ?, active = ?, resign_date = ?, attendance_starts_from = ?,
         anywhere = ?, default_shift_code = ?, birthday_mmdd = ?, nickname = ?, name = ?, mc_entitlement = ?, hosp_entitlement = ?,
         maternity_entitlement = ?, paternity_entitlement = ?, compassionate_entitlement = ?, marriage_entitlement = ?, gender = ?,
         al_carry_forward = ?, al_carry_forward_year = ?, al_carry_forward_confirmed = ?, mobile = ?, email = ?, version = version + 1, updated_at = ?
     WHERE uid = ? AND version = ?`,
    [
      nextAl,
      nextRole,
      nextRole === "superuser" ? "" : nextDept,
      JSON.stringify(nextRoles),
      nextCanActAsHm,
      nextCanClaimOt,
      nextActive,
      patch.resignDate !== undefined ? patch.resignDate : existing.resign_date,
      patch.attendanceStartsFrom !== undefined ? patch.attendanceStartsFrom : existing.attendance_starts_from,
      patch.anywhere !== undefined ? (patch.anywhere ? 1 : 0) : existing.anywhere,
      patch.defaultShiftCode !== undefined ? patch.defaultShiftCode : existing.default_shift_code,
      patch.birthdayMmdd !== undefined ? normalizeBirthdayMmdd(patch.birthdayMmdd) : existing.birthday_mmdd,
      patch.nickname !== undefined ? String(patch.nickname ?? "").replace(/\s+/g, " ").trim().slice(0, 40) : String(existing.nickname ?? ""),
      typeof patch.name === "string" && patch.name.trim() ? patch.name.trim() : existing.name,
      nextMc,
      nextHosp,
      nextMl,
      nextPl,
      nextCl,
      nextMrl,
      nextGender,
      nextCf,
      nextCfYear,
      nextCfConfirmed,
      nextMobile,
      nextEmail,
      nowIso,
      targetUid,
      existing.version,
    ],
  );
  if (updatedRow.changes !== 1) throw new ApiError(409, "CONCURRENT_MODIFICATION", "This user was modified by another request. Please refresh.");

  // M012: Revoke active sessions (including impersonation sessions) on deactivation, resignation, or superuser downgrade
  const todayKl = new Date(now.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const resignBlocked = Boolean(patch.resignDate && todayKl > patch.resignDate);
  if (patch.active === false || resignBlocked || (targetIsSuperuser && !nextIsSuperuser)) {
    await revokeAllSessionsForUser(db, targetUid, nowIso);
  }
  // M247: Keep roster department metadata & version in sync when user changes department
  if (patch.department !== undefined && patch.department !== existing.department) {
    await db.run(
      "UPDATE rosters SET department = ?, version = version + 1, updated_at = ? WHERE uid = ?",
      [nextRole === "superuser" ? "" : nextDept, nowIso, targetUid],
    );
  }

  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "user.update",
    entityType: "user",
    entityId: targetUid,
    details: {
      role: nextRole, roles: nextRoles, department: nextDept, active: patch.active,
      ...(patch.alEntitlement !== undefined ? { alEntitlement: { from: existing.al_entitlement, to: nextAl } } : {}),
    },
    at: nowIso,
  });

  const updated = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [targetUid]);
  if (!updated) throw new Error("Failed to read updated user");
  return withLeaveEntitlement(updated, actor);
}

/**
 * List staff profiles. By default excludes non-staff roles (admin & superuser)
 * per Attendance v37/v38 non-staff rules unless includeNonStaff=true is requested by Admin/Superuser.
 */
export async function listUsers(
  db: SqlDatabase,
  actor: SessionUser,
  options: { includeNonStaff?: boolean; department?: string } = {},
): Promise<SessionUser[]> {
  const rows = await db.all<UserRecord>("SELECT * FROM users ORDER BY name ASC");
  const allowNonStaff = options.includeNonStaff === true && isAdminLike(actor);
  return rows
    .filter((r) => {
      if (!allowNonStaff && isNonStaff({ role: r.role, roles: parseUserRoles(r) })) return false;
      if (options.department && r.department !== options.department) return false;
      if (seesAllDepartments(actor)) return true;
      if (hasRole(actor, "hod") || hasRole(actor, "supervisor")) {
        return canAccessDepartment(actor, r.department) || r.uid === actor.uid;
      }
      if (actor.role === "staff") {
        return r.uid === actor.uid;
      }
      return true;
    })
    .map((r) => (canManageUsers(actor) ? withLeaveEntitlement(r, actor) : toSessionUser(r)));
}

function normalizeGender(value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  if (value === "female" || value === "male") return value;
  throw new ApiError(400, "INVALID_GENDER", "Gender must be unset, female, or male.");
}

function withLeaveEntitlement(row: UserRecord, actor: SessionUser): SessionUser {
  const base: SessionUser = {
    ...toSessionUser(row),
    alEntitlement: row.al_entitlement,
    alCarryForward: exposedCarryForward(row),
    alCarryForwardYear: row.al_carry_forward_year ?? null,
    alCarryForwardConfirmed: (row.al_carry_forward_confirmed ?? 0) === 1,
    gender: String(row.gender ?? ""),
  };
  if (!canViewStatutoryLeaveEntitlements(actor)) return base;
  return {
    ...base,
    mcEntitlement: row.mc_entitlement,
    hospEntitlement: row.hosp_entitlement,
    maternityEntitlement: row.maternity_entitlement ?? 98,
    paternityEntitlement: row.paternity_entitlement ?? 7,
    compassionateEntitlement: row.compassionate_entitlement ?? 3,
    marriageEntitlement: row.marriage_entitlement ?? 3,
  };
}

// ============================================================================
// 7-Day Invite Links (Create, Resend, Cancel, Accept)
// ============================================================================

export async function createInvite(
  db: SqlDatabase,
  actor: SessionUser,
  targetUid: string,
  now = new Date(),
): Promise<{ inviteId: string; token: string; expiresAt: string; mobile: string }> {
  if (!isAdminLike(actor) && !hasRole(actor, "hr")) {
    throw new ApiError(403, "FORBIDDEN", "Only Admin, Superuser, or HR can create invites.");
  }
  const person = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [targetUid]);
  if (!person) throw new ApiError(404, "USER_NOT_FOUND", "Profile not found.");
  if (person.active !== 1) {
    throw new ApiError(409, "ACCOUNT_INACTIVE", "Cannot invite a deactivated account.");
  }
  // M001: Enforce target-role hierarchy across primary + additional roles
  const targetHighest = highestUserRole({ role: person.role, roles: parseUserRoles(person) });
  if (!canGrantRole(actor, targetHighest)) {
    throw new ApiError(403, "FORBIDDEN", "Cannot create an invite for a higher-privilege account.");
  }
  if (person.account_ready === 1) {
    throw new ApiError(409, "ALREADY_ACTIVE", "This person already has an active account.");
  }
  if (!person.mobile) {
    throw new ApiError(400, "MISSING_MOBILE", "Profile has no mobile number.");
  }

  const nowIso = now.toISOString();
  // Cancel any prior pending invites for this user
  await db.run(
    "UPDATE invites SET status = 'cancelled', updated_at = ? WHERE uid = ? AND status = 'pending'",
    [nowIso, targetUid],
  );

  const inviteId = crypto.randomUUID();
  const token = randomToken(24);
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(now.getTime() + INVITE_TTL_MS).toISOString();

  await db.run(
    `INSERT INTO invites (id, uid, token_hash, mobile, invited_by, status, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    [inviteId, targetUid, tokenHash, person.mobile, actor.uid, expiresAt, nowIso, nowIso],
  );

  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "invite.create",
    entityType: "invite",
    entityId: inviteId,
    details: { uid: targetUid, expiresAt },
    at: nowIso,
  });

  return { inviteId, token, expiresAt, mobile: person.mobile };
}

export async function resendInvite(
  db: SqlDatabase,
  actor: SessionUser,
  targetUid: string,
  now = new Date(),
): Promise<{ inviteId: string; token: string; expiresAt: string; mobile: string }> {
  return createInvite(db, actor, targetUid, now);
}

export async function cancelInvite(
  db: SqlDatabase,
  actor: SessionUser,
  inviteId: string,
  now = new Date(),
): Promise<void> {
  if (!isAdminLike(actor) && !hasRole(actor, "hr")) {
    throw new ApiError(403, "FORBIDDEN", "Only Admin, Superuser, or HR can cancel invites.");
  }
  const invRow = await db.first<{ id: string; uid: string }>("SELECT id, uid FROM invites WHERE id = ? AND status = 'pending'", [inviteId]);
  if (!invRow) throw new ApiError(404, "INVITE_NOT_FOUND", "Pending invite not found.");
  const invUser = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [invRow.uid]);
  if (invUser && !canGrantRole(actor, highestUserRole({ role: invUser.role, roles: parseUserRoles(invUser) }))) {
    throw new ApiError(403, "FORBIDDEN", "Cannot cancel an invite for a higher-privilege account.");
  }
  const res = await db.run(
    "UPDATE invites SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'pending'",
    [now.toISOString(), inviteId],
  );
  if (res.changes === 0) {
    throw new ApiError(404, "INVITE_NOT_FOUND", "Pending invite not found.");
  }
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "invite.cancel",
    entityType: "invite",
    entityId: inviteId,
    at: now.toISOString(),
  });
}

export async function acceptInvite(
  db: SqlDatabase,
  token: string,
  password: string,
  now = new Date(),
): Promise<{ sessionToken: string; expiresAt: string; user: SessionUser }> {
  const tokenHash = await sha256Hex(token);
  const invite = await db.first<{ id: string; uid: string; status: string; expires_at: string }>(
    "SELECT id, uid, status, expires_at FROM invites WHERE token_hash = ?",
    [tokenHash],
  );
  if (!invite || invite.status !== "pending") {
    throw new ApiError(400, "INVALID_INVITE", "Invite link is invalid or already used.");
  }
  if (new Date(invite.expires_at).getTime() <= now.getTime()) {
    await db.run("UPDATE invites SET status = 'expired', updated_at = ? WHERE id = ?", [now.toISOString(), invite.id]);
    throw new ApiError(410, "INVITE_EXPIRED", "Invite link has expired (7-day limit).");
  }

  const targetUser = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [invite.uid]);
  if (!targetUser) {
    throw new ApiError(404, "USER_NOT_FOUND", "Invited account no longer exists.");
  }
  if (targetUser.active !== 1) {
    throw new ApiError(403, "ACCOUNT_DEACTIVATED", "This account was deactivated and cannot be reactivated by an old invite link.");
  }

  const passwordHash = await hashPassword(password);
  const nowIso = now.toISOString();
  // M013: Atomic single-use consumption BEFORE updating user
  const consumed = await db.run(
    "UPDATE invites SET status = 'accepted', accepted_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'",
    [nowIso, nowIso, invite.id],
  );
  if (consumed.changes !== 1) {
    throw new ApiError(400, "INVALID_INVITE", "Invite link is invalid or already used.");
  }
  await db.run(
    "UPDATE users SET password_hash = ?, pending = 0, account_ready = 1, must_change_password = 0, version = version + 1, updated_at = ? WHERE uid = ? AND active = 1",
    [passwordHash, nowIso, invite.uid],
  );

  const session = await createSession(db, invite.uid, now);
  const userRow = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [invite.uid]);
  if (!userRow) throw new Error("User vanished after invite accept");
  const user = toSessionUser(userRow);

  await appendAuditLog(db, {
    actorId: user.uid,
    actorRole: user.role,
    action: "invite.accept",
    entityType: "invite",
    entityId: invite.id,
    at: nowIso,
  });

  return { sessionToken: session.token, expiresAt: session.expiresAt, user };
}

// ============================================================================
// Password Reset Links
// ============================================================================

export async function createPasswordReset(
  db: SqlDatabase,
  actor: SessionUser,
  targetUid: string,
  now = new Date(),
): Promise<{ resetId: string; token: string | null; deliveredToOwner: boolean; expiresAt: string }> {
  const actorIsHod = hasRole(actor, "hod") && !isAdminLike(actor) && !hasRole(actor, "hr") && !hasRole(actor, "hm");
  if (!isAdminLike(actor) && !hasRole(actor, "hr") && !actorIsHod) {
    throw new ApiError(403, "FORBIDDEN", "Only Admin, Superuser, HR, or a department manager can issue password resets.");
  }
  const person = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [targetUid]);
  if (!person) throw new ApiError(404, "USER_NOT_FOUND", "User not found.");
  const targetHighest = highestUserRole({ role: person.role, roles: parseUserRoles(person) });
  const actorHighest = highestUserRole(actor);
  if (actorIsHod) {
    const blockedTarget = targetHighest === "admin" || targetHighest === "superuser" || targetHighest === "hm" || targetHighest === "hr"
      || hasRole({ role: person.role, roles: parseUserRoles(person) }, "admin")
      || hasRole({ role: person.role, roles: parseUserRoles(person) }, "superuser")
      || hasRole({ role: person.role, roles: parseUserRoles(person) }, "hm")
      || hasRole({ role: person.role, roles: parseUserRoles(person) }, "hr");
    if (blockedTarget || person.department !== actor.department) {
      throw new ApiError(403, "FORBIDDEN", "Department managers can only issue password resets for staff in their own department.");
    }
  }
  if ((targetHighest === "superuser" || targetHighest === "admin") && !isAdminLike(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Only Admin or Superuser can issue a password reset for Admin/Superuser accounts.");
  }
  const isHigherPrivilegeTarget = roleRank(targetHighest) > roleRank(actorHighest);

  const resetId = crypto.randomUUID();
  const token = randomToken(24);
  const tokenHash = await sha256Hex(token);
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + RESET_TTL_MS).toISOString();

  // Revoke any earlier pending password resets for this user
  await db.run(
    "UPDATE password_resets SET status = 'cancelled' WHERE uid = ? AND status = 'pending'",
    [targetUid],
  );

  await db.run(
    `INSERT INTO password_resets (id, uid, token_hash, created_by, status, expires_at, created_at)
     VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
    [resetId, targetUid, tokenHash, actor.uid, expiresAt, nowIso],
  );
  await revokeAllSessionsForUser(db, targetUid, nowIso);

  if (isHigherPrivilegeTarget) {
    // Deliver recovery notice to the account owner rather than exposing raw token to initiating Admin
    await db.run(
      `INSERT INTO notifications (id, uid, kind, title, body, ref_type, ref_id, created_at)
       VALUES (?, ?, 'password_reset_owner_delivery', 'Password reset initiated', ?, 'password_reset', ?, ?)`,
      [
        crypto.randomUUID(),
        targetUid,
        `A password reset was initiated by ${preferredStaffName(actor)}. Reset ID: ${resetId}.`,
        resetId,
        nowIso,
      ],
    );
  }

  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "password_reset.create",
    entityType: "password_reset",
    entityId: resetId,
    details: { uid: targetUid, deliveredToOwner: isHigherPrivilegeTarget, ...(actor.impersonatorUid ? { impersonatorUid: actor.impersonatorUid } : {}) },
    at: nowIso,
  });

  return {
    resetId,
    token: isHigherPrivilegeTarget ? null : token,
    deliveredToOwner: isHigherPrivilegeTarget,
    expiresAt,
  };
}

export async function completePasswordReset(
  db: SqlDatabase,
  token: string,
  newPassword: string,
  now = new Date(),
): Promise<{ uid: string }> {
  const tokenHash = await sha256Hex(token);
  const reset = await db.first<{ id: string; uid: string; status: string; expires_at: string }>(
    "SELECT id, uid, status, expires_at FROM password_resets WHERE token_hash = ?",
    [tokenHash],
  );
  if (!reset || reset.status !== "pending") {
    throw new ApiError(400, "INVALID_RESET_TOKEN", "Password reset link is invalid or already used.");
  }
  if (new Date(reset.expires_at).getTime() <= now.getTime()) {
    await db.run("UPDATE password_resets SET status = 'expired' WHERE id = ?", [reset.id]);
    throw new ApiError(410, "RESET_TOKEN_EXPIRED", "Password reset link has expired.");
  }

  const nextHash = await hashPassword(newPassword);
  const nowIso = now.toISOString();
  // M013: Atomic single-use token consumption
  const consumed = await db.run(
    "UPDATE password_resets SET status = 'used', used_at = ? WHERE id = ? AND status = 'pending'",
    [nowIso, reset.id],
  );
  if (consumed.changes !== 1) {
    throw new ApiError(400, "INVALID_RESET_TOKEN", "Password reset link is invalid or already used.");
  }
  await db.run(
    "UPDATE users SET password_hash = ?, must_change_password = 0, version = version + 1, updated_at = ? WHERE uid = ?",
    [nextHash, nowIso, reset.uid],
  );
  await revokeAllSessionsForUser(db, reset.uid, nowIso);
  const userRow = await db.first<{ role: string }>("SELECT role FROM users WHERE uid = ?", [reset.uid]);

  await appendAuditLog(db, {
    actorId: reset.uid,
    actorRole: userRow?.role ?? "staff",
    action: "password_reset.complete",
    entityType: "password_reset",
    entityId: reset.id,
    at: nowIso,
  });

  return { uid: reset.uid };
}

// ============================================================================
// Permanent User Deletion (Superuser / Admin only)
// ============================================================================

/**
 * Every column with a FOREIGN KEY to users(uid) across the migrations, classified by how a
 * permanent delete must treat it:
 *  - own:    rows belonging to the deleted user (personal records) -> deleted
 *  - detach: nullable references from other records (approver / assignee / publisher) -> set NULL
 *  - reassign: NOT NULL references from records that must be kept (other users' invites,
 *            locks, requests, ledgers) -> re-attributed to the deleting Superuser/Admin
 */
const USER_FK_OWN_ROWS: ReadonlyArray<[string, string]> = [
  ["sessions", "uid"],
  ["invites", "uid"],
  ["password_resets", "uid"],
  ["notifications", "uid"],
  ["notification_reads", "uid"],
  ["announcement_receipts", "uid"],
  ["attachments", "uid"],
  ["rosters", "uid"],
  ["attendance_daily_ledger", "uid"],
  ["clock_failures", "uid"],
  ["missed_clock_in_reminders", "uid"],
  ["ot_requests", "uid"],
  ["leave_carry_forward_requests", "uid"],
  ["leave_deletion_requests", "uid"],
  ["leave_year_end_settlements", "uid"],
  ["leave_requests", "uid"],
  ["staff_requests", "requester_id"],
  ["daily_shift_snapshots", "uid"],
];

const USER_FK_NULLABLE_REFS: ReadonlyArray<[string, string]> = [
  ["sessions", "impersonator_uid"],
  ["settings", "updated_by"],
  ["rosters", "published_by"],
  ["attendance_daily_ledger", "adjusted_by"],
  ["ot_requests", "replaces_uid"],
  ["ot_requests", "hod_by"],
  ["ot_requests", "hm_by"],
  ["leave_requests", "hod_by"],
  ["leave_requests", "hm_by"],
  ["leave_requests", "hr_by"],
  ["announcements", "sender_uid"],
  ["housekeeping_tasks", "claimed_by"],
  ["housekeeping_tasks", "inspected_by"],
  ["guest_requests", "assigned_to"],
  ["maintenance_tickets", "assigned_to"],
  ["maintenance_inventory", "updated_by"],
  ["maintenance_purchase_requests", "approved_by"],
  ["linen_vendor_batches", "signed_by_staff"],
  ["lost_and_found", "authorized_by"],
  ["ezee_reconciliation_queue", "resolved_by"],
  ["staff_requests", "decided_by"],
];

const USER_FK_REQUIRED_REFS: ReadonlyArray<[string, string]> = [
  ["invites", "invited_by"],
  ["password_resets", "created_by"],
  ["month_locks", "locked_by"],
  ["ot_requests", "created_by"],
  ["guest_requests", "created_by"],
  ["maintenance_tickets", "reported_by"],
  ["maintenance_purchase_requests", "requested_by"],
  ["linen_ledger", "actor_id"],
  ["lost_and_found", "found_by"],
  ["sync_queue", "actor_id"],
];

/** M014: Count only active, non-pending, non-resigned Superusers with a usable password_hash. */
async function countActiveSuperusers(db: SqlDatabase, now = new Date()): Promise<number> {
  const todayKl = new Date(now.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const rows = await db.all<UserRecord>("SELECT * FROM users WHERE active = 1 AND pending = 0 AND password_hash IS NOT NULL AND password_hash != ''");
  return rows.filter((r) => !isAccountBlockedByResign(r, todayKl) && (r.role === "superuser" || parseUserRoles(r).includes("superuser"))).length;
}

export async function deleteUserPermanently(
  db: SqlDatabase,
  actor: SessionUser,
  targetUid: string,
  now = new Date(),
): Promise<{ ok: true; deleted: { uid: string; staffCode: string | null; name: string } }> {
  if (!isAdminLike(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Only a Superuser or Admin can permanently delete users.");
  }
  if (targetUid === actor.uid) {
    throw new ApiError(400, "CANNOT_DELETE_SELF", "You cannot delete your own account.");
  }
  const existing = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [targetUid]);
  if (!existing) throw new ApiError(404, "USER_NOT_FOUND", "User not found.");

  const targetIsSuperuser = existing.role === "superuser" || parseUserRoles(existing).includes("superuser");
  if (targetIsSuperuser && !hasRole(actor, "superuser")) {
    throw new ApiError(403, "FORBIDDEN", "Only a Superuser can delete a Superuser account.");
  }
  if (targetIsSuperuser && existing.active === 1 && (await countActiveSuperusers(db)) <= 1) {
    throw new ApiError(403, "LAST_SUPERUSER_PROTECTED", "The last active Superuser cannot be deleted.");
  }

  await db.batch([
    ...USER_FK_OWN_ROWS.map(([table, col]) => ({ sql: `DELETE FROM ${table} WHERE ${col} = ?`, params: [targetUid] })),
    ...USER_FK_NULLABLE_REFS.map(([table, col]) => ({ sql: `UPDATE ${table} SET ${col} = NULL WHERE ${col} = ?`, params: [targetUid] })),
    ...USER_FK_REQUIRED_REFS.map(([table, col]) => ({ sql: `UPDATE ${table} SET ${col} = ? WHERE ${col} = ?`, params: [actor.uid, targetUid] })),
    { sql: "DELETE FROM users WHERE uid = ?", params: [targetUid] },
  ]);

  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "user.delete",
    entityType: "user",
    entityId: targetUid,
    details: { uid: targetUid, staff_code: existing.staff_code, name: existing.name, role: existing.role, permanent: true },
    at: now.toISOString(),
  });

  return { ok: true, deleted: { uid: targetUid, staffCode: existing.staff_code, name: existing.name } };
}
