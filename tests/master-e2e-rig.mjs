import { createHarness } from "./e2e/harness.mjs";
import * as uiRoles from "./e2e/ui-roles.mjs";
import * as simulationLayout from "./e2e/simulation-layout.mjs";
import * as attendanceOt from "./e2e/attendance-ot.mjs";
import * as auditMovementHk from "./e2e/audit-movement-hk.mjs";
import * as navHeaderRooms from "./e2e/nav-header-rooms.mjs";
import * as rosterHolidaysUi from "./e2e/roster-holidays-ui.mjs";
import * as auditParity from "./e2e/audit-parity.mjs";
import * as viewAsLiveHk from "./e2e/view-as-live-hk.mjs";
import * as accountsAuth from "./e2e/accounts-auth.mjs";
import * as directoryRoster from "./e2e/directory-roster.mjs";
import * as storesShifts from "./e2e/stores-shifts.mjs";
import * as shiftHolidays from "./e2e/shift-holidays.mjs";
import * as roomsUsersPci from "./e2e/rooms-users-pci.mjs";
import * as assignForecast from "./e2e/assign-forecast.mjs";
import * as hardeningClock from "./e2e/hardening-clock.mjs";
import * as leaveAdmin from "./e2e/leave-admin.mjs";

const suites = [
  uiRoles,
  simulationLayout,
  attendanceOt,
  auditMovementHk,
  navHeaderRooms,
  rosterHolidaysUi,
  auditParity,
  viewAsLiveHk,
  accountsAuth,
  directoryRoster,
  storesShifts,
  shiftHolidays,
  roomsUsersPci,
  assignForecast,
  hardeningClock,
  leaveAdmin,
];

const requested = (process.argv[2] || process.env.MYOA_E2E_SUITE || "").trim();
const selected = requested ? suites.filter((suite) => suite.id === requested) : suites;
if (requested && selected.length === 0) {
  console.error("Unknown suite '" + requested + "'. Valid suites: " + suites.map((suite) => suite.id).join(", "));
  process.exit(1);
}
if (requested) {
  console.log("Running suite " + requested);
} else {
  console.log("Running all " + suites.length + " suites");
}

const harness = await createHarness();
try {
  for (const suite of selected) {
    await suite.run(harness);
  }
} finally {
  await harness.close();
}
harness.summarize();
