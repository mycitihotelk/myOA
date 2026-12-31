import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { createSqliteAdapter } from "../server/src/local-server.ts";
import type { SqlDatabase } from "../server/src/db.ts";
import { seedTestRig, type SeededStaff } from "./seed.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, "..", "server", "migrations");

export interface TestRigDatabase {
  sqlite: DatabaseSync;
  db: SqlDatabase;
  dbPath: string;
  staff: SeededStaff[];
}

function applyMigrations(sqlite: DatabaseSync): void {
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const migrationFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
  if (migrationFiles.length === 0) {
    throw new Error("No migration files found in " + MIGRATIONS_DIR);
  }
  for (const file of migrationFiles) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    sqlite.exec(sql);
  }
}

function applySqlSnapshot(sqlite: DatabaseSync, snapshotPath: string): void {
  if (!fs.existsSync(snapshotPath)) {
    throw new Error("Snapshot file not found: " + snapshotPath);
  }
  const sql = fs.readFileSync(snapshotPath, "utf8");
  if (!sql.trim()) {
    throw new Error("Snapshot file is empty: " + snapshotPath);
  }
  sqlite.exec(sql);
}

export async function openTestRigDatabase(options: {
  dbPath: string;
  seedPassword: string;
  snapshotPath?: string;
  now?: Date;
}): Promise<TestRigDatabase> {
  fs.mkdirSync(path.dirname(options.dbPath), { recursive: true });
  if (fs.existsSync(options.dbPath)) {
    fs.unlinkSync(options.dbPath);
  }
  const sqlite = new DatabaseSync(options.dbPath);
  applyMigrations(sqlite);
  const db = createSqliteAdapter(sqlite);
  let staff: SeededStaff[] = [];
  if (options.snapshotPath) {
    applySqlSnapshot(sqlite, options.snapshotPath);
    const users = await db.all<{ uid: string; name: string; nickname: string | null; mobile: string | null; role: string; department: string }>(
      "SELECT uid, name, nickname, mobile, role, department FROM users WHERE active = 1 ORDER BY name",
    );
    staff = users.map((u) => ({
      uid: u.uid,
      name: u.name,
      nickname: String(u.nickname || ""),
      mobile: String(u.mobile || ""),
      role: u.role,
      department: u.department,
      label: u.role + (u.department ? " · " + u.department : ""),
    }));
  } else {
    staff = await seedTestRig(db, options.seedPassword, options.now ?? new Date());
  }
  return { sqlite, db, dbPath: options.dbPath, staff };
}

export async function resetTestRigDatabase(
  current: TestRigDatabase,
  options: { seedPassword: string; snapshotPath?: string; now?: Date },
): Promise<TestRigDatabase> {
  current.sqlite.close();
  if (fs.existsSync(current.dbPath)) fs.unlinkSync(current.dbPath);
  const wal = current.dbPath + "-wal";
  const shm = current.dbPath + "-shm";
  if (fs.existsSync(wal)) fs.unlinkSync(wal);
  if (fs.existsSync(shm)) fs.unlinkSync(shm);
  return openTestRigDatabase({
    dbPath: current.dbPath,
    seedPassword: options.seedPassword,
    snapshotPath: options.snapshotPath,
    now: options.now,
  });
}
