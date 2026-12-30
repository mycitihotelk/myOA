import { AMENITY_KEYS, LINEN_KEYS } from "./data";
import { AmenityKey, LinenKey, RoomType } from "./types";
import { EXTRA_BED_LINEN } from "./extraBed";

export type CleaningChecklistCode = "VD" | "FMK" | "MK" | "REFILL";

export interface CleaningChecklistDef {
  code: CleaningChecklistCode;
  label: string;
  shortLabel: string;
  items: string[];
}

const FMK_ITEMS = [
  "Clean the toilet",
  "Refill all toiletries",
  "Change all bed linen",
  "Sweep and mop the bedroom floor",
  "Clean and wipe the study/work desk",
  "Clean all used coffee mugs",
  "Replenish all room amenities",
  "Empty and clean the dustbin",
];

const MK_ITEMS = [
  "Refill all toiletries as required",
  "Replenish room amenities as required",
  "Clean all used coffee mugs",
  "Sweep the bedroom floor",
  "Clean and wipe the study/work desk",
  "Clean and tidy the bed",
  "Empty and clean the dustbin",
  "Change towels only upon guest request",
  "Make the bed and tidy the room",
];

export const MYCITI_CLEANING_CHECKLISTS: Record<CleaningChecklistCode, CleaningChecklistDef> = {
  VD: {
    code: "VD",
    label: "Check-Out Room / VD Room",
    shortLabel: "VD / Check-Out",
    items: [
      "Clean the toilet",
      "Refill all toiletries",
      "Change all bed linen",
      "Sweep and mop the bedroom floor",
      "Clean all used coffee mugs",
      "Replenish all room amenities",
      "Clean and wipe the bedside tables",
      "Clean and wipe the study/work desk",
      "Clean and wipe the wardrobe",
      "Empty and clean the dustbin",
    ],
  },
  FMK: {
    code: "FMK",
    label: "FMK — Full Make-Up Room",
    shortLabel: "FMK (Full Make-Up)",
    items: FMK_ITEMS,
  },
  MK: {
    code: "MK",
    label: "MK — Make-Up Room",
    shortLabel: "MK (Make-Up)",
    items: MK_ITEMS,
  },
  REFILL: {
    code: "REFILL",
    label: "REFILL — Amenities Replenishment",
    shortLabel: "REFILL (Amenities)",
    items: [
      "Refill all toiletries as required",
      "Replenish room amenities as required",
      "Empty and clean the dustbin",
    ],
  },
};

export interface HkPracticeConfig {
  stayoverSchedule?: "daily" | "on_request";
  defaultStayoverCleaningType?: "MK" | "FMK";
  cleaningTypeItems?: Partial<Record<CleaningChecklistCode, string[]>>;
  stayoverItems?: string[];
}

export const DEFAULT_CLEANING_TYPE_ITEMS: Record<CleaningChecklistCode, string[]> = {
  VD: ["Bedsheet T", "Bedsheet Q", "Duvet T", "Duvet Q", "P.case", "B.towel", "B.mat"],
  FMK: ["Bedsheet T", "Bedsheet Q", "Duvet T", "Duvet Q", "P.case", "B.towel", "B.mat"],
  MK: ["P.case", "B.towel", "B.mat"],
  REFILL: [],
};

export function resolveChecklistForRoom(
  r: { kind: string; cleaningChecklistType?: CleaningChecklistCode; guestRequestStayover?: boolean },
  practice?: HkPracticeConfig
): CleaningChecklistDef {
  if (r.cleaningChecklistType && MYCITI_CLEANING_CHECKLISTS[r.cleaningChecklistType]) {
    return MYCITI_CLEANING_CHECKLISTS[r.cleaningChecklistType];
  }
  if (r.kind === "Checkout") return MYCITI_CLEANING_CHECKLISTS.VD;
  const def = practice?.defaultStayoverCleaningType;
  const fallback: CleaningChecklistCode = def === "FMK" ? "FMK" : "MK";
  return MYCITI_CLEANING_CHECKLISTS[fallback];
}

export const LINEN_DEFAULTS: Record<RoomType, Record<LinenKey, number>> = {
  Family: { "Bedsheet T": 2, "Bedsheet Q": 1, "Duvet T": 2, "Duvet Q": 1, "P.case": 4, "B.towel": 4, "B.mat": 2 },
  Suite: { "Bedsheet T": 0, "Bedsheet Q": 2, "Duvet T": 0, "Duvet Q": 2, "P.case": 4, "B.towel": 4, "B.mat": 2 },
  Triple: { "Bedsheet T": 1, "Bedsheet Q": 1, "Duvet T": 1, "Duvet Q": 1, "P.case": 3, "B.towel": 3, "B.mat": 1 },
  Deluxe: { "Bedsheet T": 0, "Bedsheet Q": 2, "Duvet T": 0, "Duvet Q": 1, "P.case": 2, "B.towel": 3, "B.mat": 1 },
  Superior: { "Bedsheet T": 0, "Bedsheet Q": 2, "Duvet T": 0, "Duvet Q": 1, "P.case": 2, "B.towel": 2, "B.mat": 1 },
  Standard: { "Bedsheet T": 0, "Bedsheet Q": 2, "Duvet T": 0, "Duvet Q": 1, "P.case": 2, "B.towel": 2, "B.mat": 1 },
};

export function safeLinenDefaults(type: RoomType | string): Record<LinenKey, number> {
  return (LINEN_DEFAULTS as Record<string, Record<LinenKey, number>>)[type] || LINEN_DEFAULTS.Standard;
}

export function amenityDefaults(type: RoomType | string): Record<AmenityKey, number> {
  const coffee = type === "Family" || type === "Suite" ? 4 : type === "Triple" ? 3 : 2;
  const o = {} as Record<AmenityKey, number>;
  for (const k of AMENITY_KEYS) o[k] = ["Coffee", "Sugar", "Tea", "Creamer", "Stirrer"].includes(k) ? coffee : 1;
  return o;
}

/** Linen an attendant takes from the Floor Linen Store for one room, using Admin Standard HK Practice and per-type included items. */
export function linenNeedForRoom(
  r: { kind: string; type: RoomType | string; extraBed?: boolean; cleaningChecklistType?: CleaningChecklistCode; guestRequestStayover?: boolean },
  practice?: HkPracticeConfig
): Record<LinenKey, number> {
  const d = safeLinenDefaults(r.type);
  const o = {} as Record<LinenKey, number>;
  const mode = r.kind === "Checkout" ? "VD" : resolveChecklistForRoom(r, practice).code;
  const schedule = practice?.stayoverSchedule || "on_request";
  const stayoverNotScheduled =
    r.kind !== "Checkout" &&
    schedule === "on_request" &&
    !r.guestRequestStayover &&
    !r.cleaningChecklistType;
  const isMk = mode === "MK";
  const isFmk = mode === "FMK";
  const configured =
    practice?.cleaningTypeItems?.[mode] ??
    (isMk ? practice?.cleaningTypeItems?.MK : undefined) ??
    (isFmk ? practice?.cleaningTypeItems?.FMK : undefined);
  const included = configured ?? (isMk && practice?.stayoverItems?.length ? practice.stayoverItems : DEFAULT_CLEANING_TYPE_ITEMS[mode]);

  for (const k of LINEN_KEYS) {
    if (stayoverNotScheduled) {
      o[k] = 0;
      continue;
    }
    if (isMk) {
      const towel = k === "B.towel" || k === "B.mat";
      o[k] = included.includes(k) && (!towel || !!r.guestRequestStayover) ? d[k] : 0;
    } else {
      o[k] = included.includes(k) ? d[k] : 0;
    }
  }
  if (r.extraBed && (mode === "VD" || isFmk) && !stayoverNotScheduled) {
    for (const x of EXTRA_BED_LINEN) o[x.label as LinenKey] += x.qty;
  }
  return o;
}

