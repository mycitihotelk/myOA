export type SqlRow = Record<string, unknown>;

export interface SqlDatabase {
  all<T = SqlRow>(sql: string, params?: unknown[]): Promise<T[]>;
  first<T = SqlRow>(sql: string, params?: unknown[]): Promise<T | null>;
  run(sql: string, params?: unknown[]): Promise<{ changes: number }>;
  exec(sql: string): Promise<void>;
  batch(statements: SqlStatement[]): Promise<void>;
}

export interface SqlStatement {
  sql: string;
  params?: unknown[];
}

export function wrapD1(d1: D1Database): SqlDatabase {
  return {
    async all<T = SqlRow>(sql: string, params: unknown[] = []): Promise<T[]> {
      const stmt = d1.prepare(sql).bind(...params);
      const res = await stmt.all<T>();
      return res.results;
    },
    async first<T = SqlRow>(sql: string, params: unknown[] = []): Promise<T | null> {
      const stmt = d1.prepare(sql).bind(...params);
      const row = await stmt.first<T>();
      return row ?? null;
    },
    async run(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
      const stmt = d1.prepare(sql).bind(...params);
      const res = await stmt.run();
      return { changes: res.meta?.changes ?? 0 };
    },
    async exec(sql: string): Promise<void> {
      await d1.exec(sql);
    },
    async batch(statements: SqlStatement[]): Promise<void> {
      if (!statements.length) return;
      await d1.batch(statements.map((s) => d1.prepare(s.sql).bind(...(s.params ?? []))));
    },
  };
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function randomToken(byteLen = 24): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLen));
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function klParts(now = new Date()): { date: string; time: string; iso: string; hour: number; minute: number; mmdd: string } {
  const ms = now.getTime();
  const shifted = ms + 8 * 3600 * 1000;
  if (!Number.isFinite(ms) || !Number.isFinite(shifted) || Math.abs(ms) > 8.64e15 || Math.abs(shifted) > 8.64e15) {
    throw new RangeError("Invalid time value");
  }
  const kl = new Date(shifted);
  if (!Number.isFinite(kl.getTime())) {
    throw new RangeError("Invalid time value");
  }
  const year = kl.getUTCFullYear();
  const month = kl.getUTCMonth() + 1;
  const day = kl.getUTCDate();
  const hour = kl.getUTCHours();
  const minute = kl.getUTCMinutes();
  const date = `${year}-${pad2(month)}-${pad2(day)}`;
  const time = `${pad2(hour)}:${pad2(minute)}`;
  const mmdd = `${pad2(month)}-${pad2(day)}`;
  return { date, time, iso: now.toISOString(), hour, minute, mmdd };
}

export function addDays(isoDate: string, deltaDays: number): string {
  const d = new Date(`${isoDate}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

export function klDateTimeToUtc(date: string, hhmm: string): Date {
  const [hStr, mStr] = hhmm.split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  const base = new Date(`${date}T00:00:00.000Z`).getTime();
  return new Date(base + (h * 60 + m - 8 * 60) * 60 * 1000);
}

export function maskIdLast4(raw: string | null | undefined): string {
  if (!raw) return "";
  const cleaned = raw.trim();
  if (cleaned.length <= 4) return "*".repeat(cleaned.length);
  return `${"*".repeat(cleaned.length - 4)}${cleaned.slice(-4)}`;
}

export function normalizeMobile(raw: string): string {
  if (typeof raw !== "string") return "";
  const digits = raw.replace(/[^0-9]/g, "");
  if (!digits) return "";
  const normalized = digits.startsWith("0") ? `60${digits.slice(1)}` : digits;
  if (normalized.length < 9 || normalized.length > 15) return "";
  return normalized;
}

export function normalizeEmail(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw new ApiError(400, "INVALID_EMAIL", "Email must be text.");
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > 254) {
    throw new ApiError(400, "INVALID_EMAIL", "Email must be 254 characters or fewer.");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    throw new ApiError(400, "INVALID_EMAIL", "Enter a valid email address.");
  }
  return trimmed.toLowerCase();
}

export function isValidIsoDate(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

export function isValidHhMm(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const m = /^(\d{2}):(\d{2})$/.exec(raw);
  if (!m) return false;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h >= 0 && h <= 23 && mi >= 0 && mi <= 59;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
