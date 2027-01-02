import { tx } from "../i18nV33";
import React, { useRef, useState } from "react";
import { StaffProfile, displayName } from "../types";
import {
  StaffAppState,
  HkItemConfig,
  idToDept,
  deptToId,
  isEffectiveHm,
  isDateInLockedPeriod,
  nowShortTime,
  parseKlMs,
  klDateOffset,
} from "../staffData";
import { apiCreateUser, apiSaveShift, apiUpdateStaffDefaultShift, apiUpdateUser, isLiveServerMode } from "../apiClient";
import { roleIdToDefaultAssignableRole, type RoleId } from "../types";

const HEADER_ALIASES: Record<string, string> = {
  staffid: "staffId",
  "staff id": "staffId",
  staffcode: "staffCode",
  "staff code": "staffCode",
  "employee code": "staffCode",
  employeecode: "staffCode",
  "emp code": "staffCode",
  empcode: "staffCode",
  "staff name": "name",
  "employee name": "name",
  employeename: "name",
  defaultshift: "defaultShift",
  "default shift": "defaultShift",
  shift: "defaultShift",
  "shift code": "defaultShift",
  shiftcode: "defaultShift",
  birthday: "birthday",
  dob: "birthday",
  "date of birth": "birthday",
};

export function canonicalizeImportHeader(header: string): string {
  const key = String(header || "").trim();
  return HEADER_ALIASES[key.toLowerCase()] || key;
}

export function remapImportTable(headers: string[], rows: Record<string, string>[]): { headers: string[]; rows: Record<string, string>[] } {
  const mappedHeaders = headers.map(canonicalizeImportHeader);
  const mappedRows = rows.map((row) => {
    const next: Record<string, string> = {};
    headers.forEach((h, idx) => {
      const canon = mappedHeaders[idx];
      if (next[canon] == null || next[canon] === "") next[canon] = row[h] ?? "";
    });
    if (!next.staffId && next.staffCode) next.staffId = next.staffCode;
    return next;
  });
  return { headers: mappedHeaders, rows: mappedRows };
}
import { SHOW_PUBLIC_HOLIDAYS_UI } from "../uiFlags";

export type ImportTemplateKey =
  | "leave_entitlements"
  | "inventory_reorder"
  | "roster_targets"
  | "payroll_attendance"
  | "staff_directory"
  | "shifts_holidays"
  | "rooms_master"
  | "default_shifts"
  | "staff_birthdays";

export const IMPORT_TEMPLATES: Record<
  ImportTemplateKey,
  { label: string; headers: string[]; sampleRows: string[][] }
> = {
  leave_entitlements: {
    label: "Leave Entitlements (EA 1955)",
    headers: ["staffId", "name", "dept", "annualTotal", "mcTotal", "hospTotal", "compTotal", "maternityTotal", "paternityTotal", "replTotal"],
    sampleRows: [
      ["att-0007", "Siti", "Housekeeping", "16", "14", "60", "3", "98", "7", "3"],
      ["att-0008", "Mina", "Housekeeping", "15", "14", "60", "3", "98", "7", "2"],
    ],
  },
  inventory_reorder: {
    label: "Inventory & Reorder Triggers (hk_items)",
    headers: ["code", "name", "category", "reorderQty", "opening_qty", "pack_size", "active", "tracked"],
    sampleRows: [
      ["LIN-BT", "B.towel", "Linen", "165", "220", "20", "true", "true"],
      ["AMN-COF", "Coffee", "Amenities", "250", "400", "50", "true", "true"],
    ],
  },
  roster_targets: {
    label: "Shift & Roster Targets",
    headers: ["staffId", "date", "shift", "kind"],
    sampleRows: [
      ["att-0007", "2026-12-22", "HK 08:00–17:00", "work"],
      ["att-0008", "2026-12-22", "Off", "off"],
    ],
  },
  payroll_attendance: {
    label: "Attendance Adjustments",
    headers: ["staffId", "date", "status", "otHours", "otReason"],
    sampleRows: [
      ["att-0007", "2026-12-28", "Present", "2", "Peak year-end arrivals"],
      ["att-0006", "2026-12-28", "Present", "0", "Regular shift"],
    ],
  },
  staff_directory: {
    label: "Staff / Users Directory (v33 users)",
    headers: ["staffCode", "name", "nickname", "mobile", "role", "departmentId", "defaultShift", "anywhere", "resignDate", "active"],
    sampleRows: [
      ["MC-0021", "Nadia Azman", "Nadia", "+60 12-310 4421", "attendant", "housekeeping", "HK 08:00–17:00", "false", "", "true"],
      ["MC-0022", "Kamal Hassan", "Kamal", "+60 12-310 4422", "fo", "front-office", "FO 07:00–16:00", "false", "", "true"],
    ],
  },
  shifts_holidays: {
    label: "Shifts & Public Holidays Calendar",
    headers: ["kind", "code_or_date", "name", "start_or_state", "end_or_ph"],
    sampleRows: [
      ["shift", "HK-MID", "HK Mid Shift", "10:00", "19:00"],
      ["holiday", "2027-05-01", "Labour Day", "National", "true"],
    ],
  },
  rooms_master: {
    label: "135 Rooms Master List (hk_rooms)",
    headers: ["roomNumber", "floor", "roomType", "bedLayout"],
    sampleRows: [
      ["818", "8", "Family", "1 Queen + 1 Twin"],
      ["819", "8", "Deluxe", "1 Queen"],
    ],
  },
  default_shifts: {
    label: "Default Shifts CSV Import (v33)",
    headers: ["staffId", "defaultShift", "shiftPattern"],
    sampleRows: [
      ["att-0007", "HK 08:00–17:00", "WWWWWRO"],
      ["att-0005", "FO 07:00–16:00", "WWWWWRO"],
    ],
  },
  staff_birthdays: {
    label: "Staff Birthdays CSV Import (v33)",
    headers: ["staffId", "birthday"],
    sampleRows: [
      ["att-0007", "1994-12-24"],
      ["att-0003", "1991-06-15"],
    ],
  },
};

/** Convert Excel serial date (e.g. 46010) to YYYY-MM-DD if numeric, otherwise return trimmed string. */
export function normalizeImportDate(raw: string): string {
  const s = (raw || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const serial = Math.floor(Number(s));
    if (serial > 20000 && serial < 90000) {
      const utcMs = Date.UTC(1899, 11, 30) + serial * 86400000;
      return new Date(utcMs).toISOString().slice(0, 10);
    }
  }
  return s;
}

/** F11/F40: RFC-4180 CSV parser supporting quoted commas, escaped quotes, and quoted newlines + duplicate header rejection. */
export type CsvParseResult = string[][] & { headers: string[]; rows: Record<string, string>[]; duplicateHeaders?: string[]; parseError?: string };

export function parseCsvText(text: string): CsvParseResult {
  const src = text.replace(/^\uFEFF/, "");
  const records: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"') {
      if (inQ && src[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQ = !inQ;
      }
    } else if (ch === "," && !inQ) {
      row.push(cur.trim());
      cur = "";
    } else if ((ch === "\n" || ch === "\r") && !inQ) {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cur.trim());
      if (row.some((c) => c !== "")) records.push(row);
      row = [];
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (inQ) {
    throw new Error("Malformed CSV: unclosed quote detected.");
  }
  row.push(cur.trim());
  if (row.some((c) => c !== "")) records.push(row);
  if (records.length === 0) return Object.assign([] as string[][], { headers: [] as string[], rows: [] as Record<string, string>[] });
  const headers = records[0];
  const seen = new Set<string>();
  const dupes: string[] = [];
  for (const h of headers) {
    const k = h.toLowerCase();
    if (k && seen.has(k)) dupes.push(h);
    seen.add(k);
  }
  if (dupes.length > 0) return Object.assign(records.slice(), { headers, rows: [] as Record<string, string>[], duplicateHeaders: dupes });
  const rows: Record<string, string>[] = [];
  for (let i = 1; i < records.length; i++) {
    const cols = records[i];
    if (cols.length > headers.length) {
      throw new Error("Malformed CSV: row " + (i + 1) + " has " + cols.length + " columns, expected at most " + headers.length + ".");
    }
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => { obj[h] = cols[idx] ?? ""; });
    rows.push(obj);
  }
  return Object.assign(records.slice(), { headers, rows });
}

async function parseXlsxBufferToCsv(buf: ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(buf);
  if (bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error("Invalid Excel (.xlsx) file: missing ZIP/OOXML header.");
  }
  const dv = new DataView(buf);
  // Locate End of Central Directory (EOCD: 0x06054b50)
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Invalid or truncated .xlsx archive (missing ZIP central directory).");
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  if (cdOffset + cdSize > bytes.length) throw new Error("Corrupt .xlsx archive (central directory out of bounds).");

  const entries = new Map<string, { method: number; compSize: number; localOffset: number }>();
  const td = new TextDecoder("utf-8");
  let pos = cdOffset;
  while (pos < cdOffset + cdSize) {
    if (dv.getUint32(pos, true) !== 0x02014b50) break;
    const method = dv.getUint16(pos + 10, true);
    const compSize = dv.getUint32(pos + 20, true);
    const nameLen = dv.getUint16(pos + 28, true);
    const extraLen = dv.getUint16(pos + 30, true);
    const commentLen = dv.getUint16(pos + 32, true);
    const localOffset = dv.getUint32(pos + 42, true);
    const name = td.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    entries.set(name, { method, compSize, localOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }

  const readEntryText = async (name: string): Promise<string | null> => {
    const e = entries.get(name);
    if (!e) return null;
    if (dv.getUint32(e.localOffset, true) !== 0x04034b50) throw new Error("Corrupt local ZIP header in .xlsx.");
    const fnLen = dv.getUint16(e.localOffset + 26, true);
    const exLen = dv.getUint16(e.localOffset + 28, true);
    const dataStart = e.localOffset + 30 + fnLen + exLen;
    const slice = bytes.subarray(dataStart, dataStart + e.compSize);
    if (e.method === 0) return td.decode(slice);
    if (e.method === 8) {
      if (typeof DecompressionStream === "undefined") throw new Error("Browser lacks DecompressionStream for .xlsx decompression.");
      const ds = new DecompressionStream("deflate-raw");
      const w = ds.writable.getWriter();
      w.write(slice);
      w.close();
      const out = await new Response(ds.readable).arrayBuffer();
      return td.decode(new Uint8Array(out));
    }
    throw new Error("Unsupported ZIP compression method (" + e.method + ") in .xlsx.");
  };

  // Find first worksheet (prefer xl/worksheets/sheet1.xml)
  const sheetKey = entries.has("xl/worksheets/sheet1.xml")
    ? "xl/worksheets/sheet1.xml"
    : Array.from(entries.keys()).find((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k));
  if (!sheetKey) throw new Error("Invalid .xlsx workbook: no worksheet XML found.");

  const sharedXml = await readEntryText("xl/sharedStrings.xml");
  const sharedStrings: string[] = [];
  const parser = new DOMParser();
  if (sharedXml) {
    const sdoc = parser.parseFromString(sharedXml, "application/xml");
    const sis = Array.from(sdoc.getElementsByTagName("si"));
    for (const si of sis) {
      const ts = Array.from(si.getElementsByTagName("t"));
      sharedStrings.push(ts.map((t) => t.textContent || "").join(""));
    }
  }

  const sheetXml = await readEntryText(sheetKey);
  if (!sheetXml) throw new Error("Unable to read worksheet XML from .xlsx.");
  const doc = parser.parseFromString(sheetXml, "application/xml");
  const colToIdx = (ref: string): number => {
    const m = ref.match(/^([A-Z]+)/i);
    if (!m) return -1;
    let idx = 0;
    for (const ch of m[1].toUpperCase()) idx = idx * 26 + (ch.charCodeAt(0) - 64);
    return idx - 1;
  };

  const csvLines: string[] = [];
  const rowEls = Array.from(doc.getElementsByTagName("row"));
  for (const rowEl of rowEls) {
    const cells: string[] = [];
    const cEls = Array.from(rowEl.getElementsByTagName("c"));
    for (const cEl of cEls) {
      const ref = cEl.getAttribute("r") || "";
      const colIdx = ref ? colToIdx(ref) : cells.length;
      const t = cEl.getAttribute("t") || "";
      let val = "";
      if (t === "s") {
        const vEl = cEl.getElementsByTagName("v")[0];
        const sIdx = vEl ? Number(vEl.textContent) : -1;
        val = sIdx >= 0 && sIdx < sharedStrings.length ? sharedStrings[sIdx] : "";
      } else if (t === "inlineStr") {
        val = Array.from(cEl.getElementsByTagName("t")).map((n) => n.textContent || "").join("");
      } else {
        const vEl = cEl.getElementsByTagName("v")[0];
        val = vEl ? (vEl.textContent || "") : "";
      }
      while (cells.length < colIdx) cells.push("");
      cells[colIdx] = val;
    }
    const esc = (v: string) => (/[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);
    csvLines.push(cells.map((v) => esc(v || "")).join(","));
  }
  if (csvLines.length === 0) throw new Error("Excel worksheet is empty.");
  return csvLines.join("\n");
}

/** Live mode: template rows come from real staff (sa.people); templates without staff rows are headers-only. */
export function liveTemplateRows(template: ImportTemplateKey, sa: StaffAppState): string[][] {
  const people = sa.people.filter((p) => p.active !== false && p.role !== "admin" && p.role !== "superuser");
  const code = (p: StaffAppState["people"][number]) => p.staffCode || p.id;
  const today = klDateOffset(0);
  switch (template) {
    case "leave_entitlements":
      return people.map((p) => {
        const e = sa.entitlements.find((x) => x.staffId === p.id);
        return [code(p), p.name, p.dept, e ? String(e.annualTotal) : "", e ? String(e.mcTotal) : "", e ? String(e.hospTotal) : "", e ? String(e.compTotal) : "", e ? String(e.maternityTotal) : "", e ? String(e.paternityTotal) : "", e ? String(e.replTotal) : ""];
      });
    case "roster_targets":
      return people.map((p) => [code(p), today, p.defaultShiftCode || p.defaultShift || "", "work"]);
    case "payroll_attendance":
      return people.map((p) => [code(p), today, "", "", ""]);
    case "staff_directory":
      return people.map((p) => [code(p), p.name, p.nickname || "", p.phone || "", String(p.role), p.departmentId, p.defaultShift || "", p.anywhere ? "true" : "false", p.resignDate || "", "true"]);
    case "default_shifts":
      return people.map((p) => [code(p), p.defaultShift || "", ""]);
    case "staff_birthdays":
      return people.map((p) => [code(p), p.birthday || ""]);
    default:
      return [];
  }
}

interface Props {
  template: ImportTemplateKey;
  sa: StaffAppState;
  setSa: React.Dispatch<React.SetStateAction<StaffAppState>>;
  staff: StaffProfile;
  onToast: (m: string) => void;
  compact?: boolean;
}

interface ParsedCheck { rowNo: number; summary: string; valid: boolean; reason?: string; raw: Record<string, string>; }

export function ImportCsvXlsx({ template, sa, setSa, staff, onToast, compact }: Props) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [fileName, setFileName] = useState<string>("");
  const [headerError, setHeaderError] = useState<string | null>(null);
  const [checks, setChecks] = useState<ParsedCheck[]>([]);
  const spec = IMPORT_TEMPLATES[template];
  const isFullScope = isEffectiveHm(staff.role, sa) || staff.role === "hr" || staff.role === "admin";

  const downloadTemplate = () => {
    const rawSampleRows = isLiveServerMode() ? liveTemplateRows(template, sa) : spec.sampleRows;
    const sampleRows = template === "shifts_holidays" && !SHOW_PUBLIC_HOLIDAYS_UI ? rawSampleRows.filter((r) => r[0] !== "holiday") : rawSampleRows;
    const lines = [spec.headers.join(","), ...sampleRows.map((r) => r.map((v) => (v.includes(",") ? '"' + v + '"' : v)).join(","))];
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "myciti-" + template + "-template.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onToast("Downloaded template: myciti-" + template + "-template.csv (" + spec.headers.join(", ") + ")");
  };

  const validateCsv = (text: string, fname: string) => {
    setFileName(fname);
    let parsed: CsvParseResult;
    try {
      parsed = parseCsvText(text);
    } catch (err: any) {
      setHeaderError(String(err?.message || "Malformed CSV rejected."));
      setChecks([]);
      return;
    }
    if (parsed.parseError) {
      setHeaderError(parsed.parseError);
      setChecks([]);
      return;
    }
    if (parsed.duplicateHeaders?.length) { setHeaderError("Duplicate CSV header column(s) rejected: " + parsed.duplicateHeaders.join(", ")); setChecks([]); return; }
        const remapped = remapImportTable(parsed.headers, parsed.rows);
        const headers = remapped.headers;
        const rows = remapped.rows;
    const required = template === "default_shifts"
      ? ["defaultShift"]
      : spec.headers;
    const missing = required.filter((h) => !headers.includes(h) && !(template === "default_shifts" && h === "staffId"));
    const hasStaffKey = headers.includes("staffId") || headers.includes("staffCode") || headers.includes("name");
    if (missing.length > 0 || (template === "default_shifts" && !hasStaffKey) || (template !== "default_shifts" && spec.headers.filter((h) => !headers.includes(h)).length > 0 && template !== "staff_birthdays")) {
      const stillMissing = template === "default_shifts"
        ? [...(hasStaffKey ? [] : ["staffId"]), ...(!headers.includes("defaultShift") ? ["defaultShift"] : [])]
        : spec.headers.filter((h) => !headers.includes(h));
      if (stillMissing.length > 0) {
        setHeaderError("Missing required column(s): " + stillMissing.join(", ") + ".");
        setChecks([]);
        return;
      }
    }
    if (template === "staff_birthdays") {
      const birthMissing = ["birthday"].filter((h) => !headers.includes(h));
      if (!hasStaffKey || birthMissing.length) {
        setHeaderError("Missing required column(s): " + [...(!hasStaffKey ? ["staffId"] : []), ...birthMissing].join(", ") + ".");
        setChecks([]);
        return;
      }
    }
    setHeaderError(null);
    const seen = new Set<string>;
    const out: ParsedCheck[] = rows.map((r, i) => {
      const rowNo = i + 2;
      if (template === "leave_entitlements") {
        const target = sa.people.find((p) => p.id === r.staffId || p.name === r.name || p.nickname === r.name);
        if (!target) return { rowNo, summary: r.staffId + " · " + r.name, valid: false, reason: "Unknown staffId", raw: r };
        if (!isFullScope && target.dept !== staff.dept) return { rowNo, summary: target.name, valid: false, reason: "Outside HOD dept scope", raw: r };
        const numKeys = ["annualTotal", "mcTotal", "hospTotal", "compTotal", "maternityTotal", "paternityTotal", "replTotal"];
        const hasBlankNum = numKeys.some((k) => r[k] == null || String(r[k]).trim() === "");
        const nums = numKeys.map((k) => Number(String(r[k] ?? "").trim()));
        if (hasBlankNum || nums.some((n) => !Number.isFinite(n) || n < 0)) return { rowNo, summary: target.name, valid: false, reason: "Blank, non-numeric, or negative balance rejected", raw: r };
        if (seen.has(target.id)) return { rowNo, summary: target.name, valid: false, reason: "Duplicate staffId in file", raw: r };
        seen.add(target.id);
        return { rowNo, summary: (target.nickname || target.name) + " · AL=" + r.annualTotal + " MC=" + r.mcTotal + " Mat=" + r.maternityTotal + " Pat=" + r.paternityTotal, valid: true, raw: r };
      }
      if (template === "inventory_reorder") {
        const catOk = ["Linen", "Amenities", "Fixtures"].includes(r.category);
        const blankInv = [r.reorderQty, r.opening_qty, r.pack_size].some((v) => v == null || String(v).trim() === "");
        const rq = Number(r.reorderQty);
        const oq = Number(r.opening_qty);
        const ps = Number(r.pack_size);
        if (!r.code || !r.name) return { rowNo, summary: r.code || r.name, valid: false, reason: "Missing code or name", raw: r };
        if (!catOk) return { rowNo, summary: r.name, valid: false, reason: "Category must be Linen/Amenities/Fixtures", raw: r };
        if (blankInv || !Number.isFinite(rq) || rq < 0 || !Number.isFinite(oq) || oq < 0 || !Number.isFinite(ps) || ps < 1) return { rowNo, summary: r.name, valid: false, reason: "Blank or invalid reorder/opening/pack qty", raw: r };
        if (seen.has(r.code)) return { rowNo, summary: r.code, valid: false, reason: "Duplicate item code", raw: r };
        seen.add(r.code);
        return { rowNo, summary: r.code + " · " + r.name + " (reorder≤" + rq + ", pack=" + ps + ")", valid: true, raw: r };
      }
      if (template === "roster_targets") {
        const target = sa.people.find((p) => p.id === r.staffId);
        if (!target) return { rowNo, summary: r.staffId, valid: false, reason: "Unknown staffId", raw: r };
        if (!isFullScope && target.dept !== staff.dept) return { rowNo, summary: target.name, valid: false, reason: "Outside HOD dept scope", raw: r };
        if (isDateInLockedPeriod(r.date, r.date, sa.monthLock)) return { rowNo, summary: target.name + " " + r.date, valid: false, reason: "Month Lock active for " + r.date, raw: r };
        const hasLeave = sa.leaves.some((l) => l.staffId === target.id && l.status === "Approved" && l.from <= r.date && l.to >= r.date);
        if (hasLeave) return { rowNo, summary: target.name + " " + r.date, valid: false, reason: "Approved Leave exists on " + r.date, raw: r };
        if (!["work", "off", "rest"].includes(r.kind)) return { rowNo, summary: target.name, valid: false, reason: "kind must be work/off/rest", raw: r };
        return { rowNo, summary: (target.nickname || target.name) + " · " + r.date + " → " + r.shift, valid: true, raw: r };
      }
      if (template === "payroll_attendance") {
        const target = sa.people.find((p) => p.id === r.staffId);
        if (!target) return { rowNo, summary: r.staffId, valid: false, reason: "Unknown staffId", raw: r };
        if (isDateInLockedPeriod(r.date, r.date, sa.monthLock)) return { rowNo, summary: target.name + " " + r.date, valid: false, reason: "Month Lock active for " + r.date, raw: r };
        const otH = Number(r.otHours || "0");
        if (isNaN(otH) || otH < 0 || otH > 8) return { rowNo, summary: target.name, valid: false, reason: "otHours must be 0..8", raw: r };
        return { rowNo, summary: (target.nickname || target.name) + " · " + r.date + " (" + r.status + (otH > 0 ? " +" + otH + "h OT" : "") + ")", valid: true, raw: r };
      }
      if (template === "staff_directory") {
        if (!r.staffCode || !r.name) return { rowNo, summary: r.staffCode || r.name, valid: false, reason: "Missing staffCode or name", raw: r };
        if (seen.has(r.staffCode)) return { rowNo, summary: r.staffCode, valid: false, reason: "Duplicate staffCode", raw: r };
        seen.add(r.staffCode);
        return { rowNo, summary: r.staffCode + " · " + r.name + " (" + r.departmentId + ")", valid: true, raw: r };
      }
      if (template === "shifts_holidays") {
        if (!SHOW_PUBLIC_HOLIDAYS_UI && r.kind === "holiday") {
          console.info("Holiday CSV row skipped: SHOW_PUBLIC_HOLIDAYS_UI is false", { rowNo, date: r.code_or_date });
          return { rowNo, summary: r.code_or_date || r.name, valid: false, reason: "Holiday rows are hidden", raw: r };
        }
        if (!["shift", "holiday"].includes(r.kind)) return { rowNo, summary: r.name, valid: false, reason: "kind must be shift or holiday", raw: r };
        if (!r.code_or_date || !r.name) return { rowNo, summary: r.code_or_date, valid: false, reason: "Missing code_or_date or name", raw: r };
        return { rowNo, summary: r.kind.toUpperCase() + " · " + r.code_or_date + " · " + r.name, valid: true, raw: r };
      }
      if (template === "default_shifts") {
        const target = sa.people.find((x) => x.id === r.staffId || x.staffCode === r.staffId || x.staffCode === r.staffCode || x.name === r.name || x.nickname === r.name);
        if (!target) return { rowNo, summary: r.staffId || r.staffCode || r.name, valid: false, reason: "Unknown staffId", raw: r };
        if (!r.defaultShift) return { rowNo, summary: target.name, valid: false, reason: "Missing defaultShift", raw: r };
        return { rowNo, summary: (target.nickname || target.name) + " → " + r.defaultShift + (r.shiftPattern ? " (" + r.shiftPattern + ")" : ""), valid: true, raw: { ...r, staffId: target.id } };
      }
      if (template === "staff_birthdays") {
        const target = sa.people.find((x) => x.id === r.staffId || x.staffCode === r.staffId || x.staffCode === r.staffCode || x.name === r.name);
        if (!target) return { rowNo, summary: r.staffId || r.staffCode || r.name, valid: false, reason: "Unknown staffId", raw: r };
        const birthday = normalizeImportDate(r.birthday || "");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(birthday) && !/^\d{2}-\d{2}$/.test(r.birthday || "")) return { rowNo, summary: target.name, valid: false, reason: "Birthday must be YYYY-MM-DD", raw: r };
        return { rowNo, summary: (target.nickname || target.name) + " birthday → " + (birthday || r.birthday), valid: true, raw: { ...r, staffId: target.id, birthday: birthday || r.birthday } };
      }
      // rooms_master
      const fl = Number(r.floor);
      if (!r.roomNumber || isNaN(fl) || fl < 1 || fl > 8) return { rowNo, summary: r.roomNumber, valid: false, reason: "Floor must be 1..8", raw: r };
      if (!r.roomType) return { rowNo, summary: r.roomNumber, valid: false, reason: "Missing roomType", raw: r };
      return { rowNo, summary: "Room " + r.roomNumber + " (F" + fl + ") · " + r.roomType + " · " + r.bedLayout, valid: true, raw: r };
    });
    setChecks(out);
  };

  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const lower = f.name.toLowerCase();
    if (lower.endsWith(".xlsx") || lower.endsWith(".xls")) {
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const buf = reader.result as ArrayBuffer;
          const bytes = new Uint8Array(buf);
          // Real OOXML .xlsx starts with ZIP magic bytes PK\x03\x04
          if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
            const csvText = await parseXlsxBufferToCsv(buf);
            validateCsv(csvText, f.name);
          } else {
            // Plain CSV/text saved with .xlsx/.xls extension
            const txt = new TextDecoder("utf-8").decode(bytes);
            if (txt.includes(",") && !txt.includes("\u0000")) {
              validateCsv(txt, f.name);
            } else {
              setFileName(f.name);
              setHeaderError("Unsupported or corrupt Excel binary file. Please upload a valid .xlsx workbook or .csv file.");
              setChecks([]);
            }
          }
        } catch (err: any) {
          setFileName(f.name);
          setHeaderError("Excel (.xlsx) parse error: " + (err?.message || "Invalid workbook"));
          setChecks([]);
        }
      };
      reader.readAsArrayBuffer(f);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => validateCsv(String(reader.result || ""), f.name);
    reader.readAsText(f);
  };

  const validRows = checks.filter((c) => c.valid);

  const persistImportedRows = async (): Promise<{ imported: number; skipped: number; errors: number }> => {
    let imported = 0;
    let skipped = 0;
    let errors = 0;
    if (!isLiveServerMode()) {
      console.error("import.skip_preview_local_only", template);
      return { imported: validRows.length, skipped: checks.length - validRows.length, errors: 0 };
    }
    for (const row of validRows) {
      try {
        if (template === "staff_directory") {
          const existing = sa.people.find((p) => p.staffCode === row.raw.staffCode);
          if (existing) {
            await apiUpdateUser(existing.id, {
              name: row.raw.name,
              nickname: row.raw.nickname || null,
              mobile: row.raw.mobile,
              anywhere: row.raw.anywhere.toLowerCase() === "true",
              resignDate: row.raw.resignDate || null,
              defaultShiftCode: row.raw.defaultShift,
            });
          } else {
            if (!row.raw.mobile) {
              console.error("import.staff_directory_skip_missing_mobile", row.raw.staffCode);
              skipped += 1;
              continue;
            }
            await apiCreateUser({
              staffCode: row.raw.staffCode,
              name: row.raw.name,
              mobile: row.raw.mobile,
              nickname: row.raw.nickname || null,
              roles: [roleIdToDefaultAssignableRole((row.raw.role || "staff") as RoleId | "other")],
              department: idToDept(row.raw.departmentId) === "Housekeeping" ? "Housekeeping" : idToDept(row.raw.departmentId) === "Front Office" ? "Front Office" : idToDept(row.raw.departmentId) === "Maintenance" ? "Maintenance" : "Management",
              anywhere: row.raw.anywhere.toLowerCase() === "true",
            });
          }
          imported += 1;
        } else if (template === "shifts_holidays" && row.raw.kind === "shift") {
          await apiSaveShift({
            code: row.raw.code_or_date,
            name: row.raw.name,
            department: staff.dept === "Front Office" ? "Front Office" : staff.dept === "Maintenance" ? "Maintenance" : "Housekeeping",
            startTime: row.raw.start_or_state || "08:00",
            endTime: row.raw.end_or_ph || "17:00",
            breakMinutes: 60,
            overnight: (row.raw.end_or_ph || "") < (row.raw.start_or_state || ""),
          });
          imported += 1;
        } else if (template === "default_shifts") {
          const person = sa.people.find((p) => p.id === row.raw.staffId);
          if (!person) {
            console.error("import.default_shift_skip_unknown", row.raw.staffId);
            skipped += 1;
            continue;
          }
          const defs = sa.adminCfg.shiftDefs;
          const label = row.raw.defaultShift;
          const match = defs.find((d) => d.code.toLowerCase() === label.toLowerCase() || (d.code + " " + d.start + "–" + d.end).toLowerCase() === label.toLowerCase() || label.toLowerCase().includes(d.code.toLowerCase()));
          const code = match?.code || label.trim().toUpperCase();
          await apiUpdateStaffDefaultShift({ uid: person.id, defaultShiftCode: code });
          imported += 1;
        } else if (template === "staff_birthdays") {
          await apiUpdateUser(row.raw.staffId, { birthdayMmdd: row.raw.birthday });
          imported += 1;
        } else {
          console.error("import.persist_unsupported_template", template, row.rowNo);
          skipped += 1;
        }
      } catch (err) {
        errors += 1;
        console.error("import.row_failed", template, row.rowNo, err instanceof Error ? err.message : String(err));
      }
    }
    return { imported, skipped: skipped + (checks.length - validRows.length), errors };
  };

  const commitImport = () => {
    if (validRows.length === 0) return;
    void persistImportedRows().then((counts) => {
      if (counts.errors > 0 && counts.imported === 0) {
        onToast("Import failed: " + counts.errors + " error(s), " + counts.skipped + " skipped.");
        return;
      }
    const t = nowShortTime();
    if (isLiveServerMode() && counts.imported === 0) {
      onToast("Imported 0, skipped " + counts.skipped + ", errors " + counts.errors + ".");
      return;
    }
    setSa((prev) => {
      let next = { ...prev };
      const logs = [...prev.auditLogs];

      if (template === "leave_entitlements") {
        next.entitlements = prev.entitlements.map((e) => {
          const hit = validRows.find((c) => c.raw.staffId === e.staffId || c.raw.name === e.name);
          if (!hit) return e;
          return {
            ...e,
            annualTotal: Number(hit.raw.annualTotal),
            mcTotal: Number(hit.raw.mcTotal),
            hospTotal: Number(hit.raw.hospTotal),
            compTotal: Number(hit.raw.compTotal),
            maternityTotal: Number(hit.raw.maternityTotal),
            paternityTotal: Number(hit.raw.paternityTotal),
            replTotal: Number(hit.raw.replTotal),
          };
        });
      } else if (template === "inventory_reorder") {
        const items: HkItemConfig[] = [...prev.adminCfg.hkItems];
        for (const c of validRows) {
          const rq = Number(c.raw.reorderQty);
          const oq = Number(c.raw.opening_qty);
          const ps = Number(c.raw.pack_size);
          const act = c.raw.active.toLowerCase() !== "false";
          const trk = c.raw.tracked.toLowerCase() !== "false";
          const idx = items.findIndex((x) => x.code === c.raw.code || x.name.toLowerCase() === c.raw.name.toLowerCase());
          if (idx >= 0) {
            items[idx] = { ...items[idx], code: c.raw.code, name: c.raw.name, category: c.raw.category as HkItemConfig["category"], reorderQty: rq, low_at: rq, opening_qty: oq, pack_size: ps, active: act, tracked: trk };
          } else {
            items.push({ id: "it-" + Date.now() + "-" + c.rowNo, code: c.raw.code, name: c.raw.name, category: c.raw.category as HkItemConfig["category"], reorderQty: rq, low_at: rq, opening_qty: oq, pack_size: ps, active: act, tracked: trk });
          }
        }
        next.adminCfg = { ...prev.adminCfg, hkItems: items };
      } else if (template === "roster_targets") {
        const nextRoster = { ...prev.roster };
        for (const c of validRows) {
          const list = [...(nextRoster[c.raw.staffId] || [])];
          const idx = list.findIndex((d) => d.date === c.raw.date);
          const kind = c.raw.kind as "work" | "off" | "rest";
          if (idx >= 0) {
            list[idx] = { ...list[idx], shift: c.raw.shift, kind };
          } else {
            list.push({ date: c.raw.date, label: c.raw.date.slice(5), shift: c.raw.shift, kind });
          }
          nextRoster[c.raw.staffId] = list;
        }
        next.roster = nextRoster;
      } else if (template === "payroll_attendance") {
        let nextPeople = [...prev.people];
        const newOts = [...prev.ots];
        for (const c of validRows) {
          nextPeople = nextPeople.map((p) => (p.id === c.raw.staffId ? { ...p, status: (c.raw.status as typeof p.status) || p.status } : p));
          const normDate = normalizeImportDate(c.raw.date);
          const otH = Number(c.raw.otHours || "0");
          if (otH > 0 && otH <= 12) {
            const person = nextPeople.find((p) => p.id === c.raw.staffId);
            if (person) {
              const dup = newOts.some((o) => o.staffId === person.id && o.date === normDate && o.start === "17:00" && o.hours === otH);
              if (!dup) {
                const endTotalMin = (17 * 60 + Math.round(otH * 60)) % 1440;
                const endHHMM = String(Math.floor(endTotalMin / 60)).padStart(2, "0") + ":" + String(endTotalMin % 60).padStart(2, "0");
                newOts.unshift({
                  id: "ot-imp-" + Date.now() + "-" + c.rowNo,
                  staffId: person.id,
                  name: displayName(person),
                  dept: person.dept,
                  date: normDate,
                  start: "17:00",
                  end: endHHMM,
                  hours: otH,
                  reason: c.raw.otReason || "Excel Import (Pending Review)",
                  source: "OT Tab",
                  createdBy: staff.shortLabel,
                  createdByRole: isEffectiveHm(staff.role, prev) ? "hm" : "hod",
                  createdAtMs: Date.now(),
                  startMs: parseKlMs(normDate, "17:00"),
                  status: "pending_hod",
                  hmAutoApproveAtMs: null,
                  hmAutoApproved: false,
                  hmAck: null,
                });
              }
            }
          }
        }
        next.people = nextPeople;
        next.ots = newOts;
      } else if (template === "staff_directory") {
        const nextPeople = [...prev.people];
        const nextEnt = [...prev.entitlements];
        for (const c of validRows) {
          const dept = idToDept(c.raw.departmentId);
          const idx = nextPeople.findIndex((p) => p.staffCode === c.raw.staffCode);
          const uid = idx >= 0 ? nextPeople[idx].id : "att-imp-" + Date.now() + "-" + c.rowNo;
          const rec = {
            id: uid,
            uid,
            staffCode: c.raw.staffCode,
            name: c.raw.name,
            nickname: c.raw.nickname || c.raw.name.split(" ")[0],
            phone: c.raw.mobile || "",
            role: (c.raw.role as any) || "other",
            dept,
            departmentId: deptToId(dept),
            shift: c.raw.defaultShift || "HK 08:00–17:00",
            defaultShift: c.raw.defaultShift || "HK 08:00–17:00",
            defaultShiftCode: "STD",
            shiftType: (c.raw.defaultShift || "").toLowerCase().includes("night") ? ("night" as const) : ("day" as const),
            anywhere: c.raw.anywhere.toLowerCase() === "true",
            resignDate: c.raw.resignDate || undefined,
            active: c.raw.active.toLowerCase() !== "false",
            autoBreakMin: 60,
            status: "Not in yet" as const,
          };
          if (idx >= 0) nextPeople[idx] = { ...nextPeople[idx], ...rec };
          else {
            nextPeople.push(rec);
            nextEnt.push({ staffId: uid, name: rec.nickname || rec.name, dept, annualTotal: 14, annualUsed: 0, mcTotal: 14, mcUsed: 0, hospTotal: 60, hospUsed: 0, compTotal: 3, compUsed: 0, maternityTotal: 98, maternityUsed: 0, paternityTotal: 7, paternityUsed: 0, marriageTotal: 3, marriageUsed: 0, replTotal: 0, replUsed: 0, unpaidUsed: 0 });
          }
        }
        next.people = nextPeople;
        next.entitlements = nextEnt;
      } else if (template === "shifts_holidays") {
        const shifts = [...prev.adminCfg.shiftDefs];
        const phs = [...prev.adminCfg.publicHolidays];
        for (const c of validRows) {
          if (c.raw.kind === "shift") {
            const idx = shifts.findIndex((s) => s.code === c.raw.code_or_date);
            const row = { code: c.raw.code_or_date, name: c.raw.name, dept: "Housekeeping" as const, start: c.raw.start_or_state || "08:00", end: c.raw.end_or_ph || "17:00", shiftType: (c.raw.start_or_state || "").startsWith("23") ? ("night" as const) : ("day" as const), autoBreakMin: 60 };
            if (idx >= 0) shifts[idx] = row; else shifts.push(row);
          } else {
            const idx = phs.findIndex((p) => p.date === c.raw.code_or_date);
            const row = { id: "ph-imp-" + c.rowNo, date: c.raw.code_or_date, name: c.raw.name, state: (c.raw.start_or_state === "KL" ? "KL" : "National") as "KL" | "National", phInLieuEligible: c.raw.end_or_ph.toLowerCase() !== "false" };
            if (idx >= 0) phs[idx] = row; else phs.push(row);
          }
        }
        next.adminCfg = { ...prev.adminCfg, shiftDefs: shifts, publicHolidays: phs };
      } else if (template === "default_shifts") {
        next.people = prev.people.map((p) => {
          const hit = validRows.find((r) => r.raw.staffId === p.id || r.raw.staffId === p.staffCode);
          if (!hit) return p;
          return { ...p, defaultShift: hit.raw.defaultShift || p.defaultShift, shiftPattern: hit.raw.shiftPattern || p.shiftPattern };
        });
      } else if (template === "staff_birthdays") {
        next.people = prev.people.map((p) => {
          const hit = validRows.find((r) => r.raw.staffId === p.id || r.raw.staffId === p.staffCode);
          if (!hit) return p;
          return { ...p, birthday: hit.raw.birthday || p.birthday };
        });
      } else if (template === "rooms_master") {
        const rooms = [...prev.adminCfg.roomsMaster];
        for (const c of validRows) {
          const idx = rooms.findIndex((rm) => rm.roomNumber === c.raw.roomNumber);
          const row = { roomNumber: c.raw.roomNumber, floor: Number(c.raw.floor), roomType: c.raw.roomType, bedLayout: c.raw.bedLayout || "1 Queen" };
          if (idx >= 0) rooms[idx] = row; else rooms.push(row);
        }
        next.adminCfg = { ...prev.adminCfg, roomsMaster: rooms };
      }

      for (const c of validRows) {
        logs.unshift({
          id: "au-imp-" + Date.now() + "-" + c.rowNo,
          module: template === "leave_entitlements" ? "Leave" : template === "inventory_reorder" ? "Inventory" : "Admin",
          action: "CSV/Excel Import (" + template + ")",
          detail: "Row #" + c.rowNo + ": " + c.summary,
          by: displayName(staff),
          dept: staff.dept,
          at: t,
        });
      }
      next.auditLogs = logs;
      return next;
    });
    onToast("Imported " + counts.imported + ", skipped " + counts.skipped + ", errors " + counts.errors + ".");
    setChecks([]);
    setFileName("");
    if (fileRef.current) fileRef.current.value = "";
    });
  };

  return (
    <div className="box soft" style={{ marginTop: compact ? 8 : 0 }}>
      <div className="row" style={{ flexWrap: "wrap", gap: 6, marginBottom: 6 }}>
        <div>
          <strong className="small">{tx("CSV / Excel Import ·")} {template === "shifts_holidays" && !SHOW_PUBLIC_HOLIDAYS_UI ? tx("Shifts Calendar") : spec.label}</strong>
          <div className="small" style={{ color: "#475569" }}>{tx("Required columns:")} <code>{spec.headers.join(", ")}</code></div>
        </div>
        <div className="row-start" style={{ flexWrap: "wrap", gap: 6 }}>
          <button type="button" className="btn outline sm" onClick={downloadTemplate}>{tx("Download Template (.csv)")}</button>
          <label className="btn blue sm" style={{ cursor: "pointer", display: "inline-flex", alignItems: "center" }}>
            {tx("Upload CSV / Excel")}
            <input ref={fileRef} data-testid={"import-file-" + template} type="file" accept=".csv,.xlsx,.xls" style={{ display: "none" }} onChange={onFileChange} />
          </label>
        </div>
      </div>
      {fileName && <div className="small" style={{ marginBottom: 4 }}>{tx("Loaded file:")} <strong>{fileName}</strong></div>}
      {headerError && <div className="box red small" style={{ marginTop: 6 }}>{headerError}</div>}
      {checks.length > 0 && (
        <div style={{ marginTop: 8 }}>
          <div className="row" style={{ marginBottom: 6 }}>
            <strong className="small">{tx("Preview-Before-Commit:")} {validRows.length} {tx("valid /")} {checks.length} {tx("total")}</strong>
            <button type="button" className="btn green sm" disabled={validRows.length === 0} onClick={commitImport}>
              {tx("Commit")} {validRows.length} {tx("Valid Row(s)")}
            </button>
          </div>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr><th>{tx("Row")}</th><th>{tx("Parsed Summary")}</th><th>{tx("Status")}</th></tr>
              </thead>
              <tbody>
                {checks.map((k) => (
                  <tr key={k.rowNo}>
                    <td>#{k.rowNo}</td>
                    <td>{k.summary}</td>
                    <td>{k.valid ? <span className="pill p-green">{tx("Valid")}</span> : <span className="pill p-red">{k.reason}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
