export const SHOW_PUBLIC_HOLIDAYS_UI = false;

export function publicHolidayDayLabel(label: string, badge: string): string {
  if (!SHOW_PUBLIC_HOLIDAYS_UI && label === "Public Holiday") return badge;
  return label;
}

export function publicHolidayGroupLabel(label: string): string {
  if (SHOW_PUBLIC_HOLIDAYS_UI) return label;
  if (label === "All OT (Normal, Rest & PH)") return "All OT (Normal & Rest)";
  if (label === "PH & Rest Day") return "Rest Day";
  return label;
}

export function rosterShiftDisplay(kind: string, shift: string): string {
  if (!SHOW_PUBLIC_HOLIDAYS_UI && (kind === "ph" || shift === "PH" || shift.startsWith("PH · "))) return "Off";
  return shift;
}

export function calendarCodeDisplay(code: string): string {
  if (!SHOW_PUBLIC_HOLIDAYS_UI && (code === "PH" || code.startsWith("PH"))) return "Off";
  return code;
}
