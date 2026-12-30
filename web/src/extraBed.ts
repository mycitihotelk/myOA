import { RoomItem } from "./types";

export const EXTRA_BED_LINEN: { label: string; qty: number }[] = [
  { label: "Bedsheet T", qty: 1 },
  { label: "Duvet T", qty: 1 },
  { label: "P.case", qty: 1 },
  { label: "B.towel", qty: 1 },
];
export const EXTRA_BED_LINEN_TEXT = EXTRA_BED_LINEN.map((x) => `+${x.qty} ${x.label}`).join(", ");

export function extraBedNotice(r: RoomItem): string {
  const who = (r.extraBedBy || "Front Office").replace(" (Front Office)", " · FO");
  return r.kind === "Checkout"
    ? `Extra bed (set by ${who}) — Collect extra bed linen on checkout`
    : `Extra bed (set by ${who}) — Set up extra bed linen`;
}
