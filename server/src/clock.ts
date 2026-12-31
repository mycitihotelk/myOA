import type { SqlDatabase } from "./db.ts";
import { klParts } from "./db.ts";
import type { MyoaEnv } from "./types.ts";

export const CLOCK_ADVANCE_MIN_MINUTES = -10080;
export const CLOCK_ADVANCE_MAX_MINUTES = 10080;

export function isTestRigEnabled(env: { TEST_RIG_ENABLED?: string } | undefined): boolean {
  return env?.TEST_RIG_ENABLED === "true";
}

export function isRigSurfacePath(pathname: string): boolean {
  return (
    pathname === "/rig" ||
    pathname.startsWith("/rig/") ||
    pathname === "/rig-api" ||
    pathname.startsWith("/rig-api/") ||
    pathname === "/slot" ||
    pathname.startsWith("/slot/")
  );
}

export async function readClockOffsetMs(db: SqlDatabase): Promise<number> {
  const row = await db.first<{ clock_offset_ms: number }>(
    "SELECT clock_offset_ms FROM test_rig_state WHERE id = 1",
  );
  if (!row) {
    console.error("test_rig.clock_state_missing", "test_rig_state row id=1 was not found");
    const inserted = await db.run(
      "INSERT OR IGNORE INTO test_rig_state (id, clock_offset_ms, updated_at) VALUES (1, 0, ?)",
      [new Date().toISOString()],
    );
    if (inserted.changes < 0) {
      throw new Error("Failed to initialize test_rig_state");
    }
    const again = await db.first<{ clock_offset_ms: number }>(
      "SELECT clock_offset_ms FROM test_rig_state WHERE id = 1",
    );
    if (!again) {
      throw new Error("test_rig_state row id=1 is still missing after insert");
    }
    return Number(again.clock_offset_ms) || 0;
  }
  const offset = Number(row.clock_offset_ms);
  if (!Number.isFinite(offset)) {
    console.error("test_rig.clock_offset_invalid", String(row.clock_offset_ms));
    throw new Error("test_rig_state.clock_offset_ms is not a finite number");
  }
  return offset;
}

export async function resolveServerNow(env: MyoaEnv | undefined, db: SqlDatabase | undefined): Promise<Date> {
  if (!isTestRigEnabled(env)) {
    return new Date();
  }
  if (!db) {
    console.error("test_rig.clock_db_missing", "TEST_RIG_ENABLED is true but DB is missing");
    throw new Error("D1 database binding DB is missing.");
  }
  const offsetMs = await readClockOffsetMs(db);
  return new Date(Date.now() + offsetMs);
}

export async function advanceClockOffsetMs(db: SqlDatabase, deltaMs: number, nowIso: string): Promise<number> {
  const updated = await db.run(
    "UPDATE test_rig_state SET clock_offset_ms = clock_offset_ms + ?, updated_at = ? WHERE id = 1",
    [deltaMs, nowIso],
  );
  if (updated.changes !== 1) {
    console.error("test_rig.clock_advance_missed", "UPDATE test_rig_state changed " + String(updated.changes) + " rows");
    throw new Error("Failed to advance the simulated clock");
  }
  return readClockOffsetMs(db);
}

export async function resetClockOffsetMs(db: SqlDatabase, nowIso: string): Promise<number> {
  const updated = await db.run(
    "UPDATE test_rig_state SET clock_offset_ms = 0, updated_at = ? WHERE id = 1",
    [nowIso],
  );
  if (updated.changes !== 1) {
    console.error("test_rig.clock_reset_missed", "UPDATE test_rig_state changed " + String(updated.changes) + " rows");
    const inserted = await db.run(
      "INSERT OR IGNORE INTO test_rig_state (id, clock_offset_ms, updated_at) VALUES (1, 0, ?)",
      [nowIso],
    );
    if (inserted.changes !== 1) {
      throw new Error("Failed to reset the simulated clock");
    }
  }
  return 0;
}

export function formatMytDisplay(now: Date): string {
  const kl = klParts(now);
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(kl.date + "T00:00:00.000Z").getUTCDay()];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const month = months[Number(kl.date.slice(5, 7)) - 1] || kl.date.slice(5, 7);
  const day = String(Number(kl.date.slice(8, 10)));
  return weekday + " " + day + " " + month + ", " + kl.time + " MYT";
}

export function formatOffsetBadge(offsetMinutes: number): string {
  if (offsetMinutes === 0) return "live";
  const sign = offsetMinutes > 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const hours = Math.floor(abs / 60);
  const minutes = abs % 60;
  if (hours && minutes) return sign + hours + "h " + minutes + "m";
  if (hours) return sign + hours + "h";
  return sign + minutes + "m";
}

export function clockPayload(realNow: Date, offsetMs: number): {
  realNowIso: string;
  simulatedNowIso: string;
  offsetMinutes: number;
  mytDisplay: string;
  offsetBadge: string;
} {
  const simulated = new Date(realNow.getTime() + offsetMs);
  const offsetMinutes = Math.round(offsetMs / 60000);
  return {
    realNowIso: realNow.toISOString(),
    simulatedNowIso: simulated.toISOString(),
    offsetMinutes,
    mytDisplay: formatMytDisplay(simulated),
    offsetBadge: formatOffsetBadge(offsetMinutes),
  };
}
