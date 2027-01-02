export const APP_CSS = `
:root {
  --pri: #1d78f2;
  --pri-d: #0b4fb8;
  --ink: #0b1730;
  --mut: #475569;
  --line: #cfe0f7;
  --bg: #e8eef7;
  --card: #ffffff;
  --soft: #f3f7fd;
}
* { box-sizing: border-box; }
html, body, #root { margin: 0; min-height: 100%; max-width: 100%; overflow-x: hidden; }
body {
  font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  background: var(--bg);
  color: var(--ink);
  font-size: 15px;
  line-height: 1.45;
}
button, input, textarea, select { font-family: inherit; }
button { -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible {
  outline: 3px solid #0070e0;
  outline-offset: 2px;
}

/* Slim unobtrusive Reviewer Bar */
.revbar {
  position: sticky;
  top: 0;
  z-index: 100;
  background: #0f172a;
  color: #e2e8f0;
  padding: 6px 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: nowrap;
  overflow-x: auto;
  scrollbar-width: none;
  border-bottom: 1px solid #1e293b;
  font-size: 11.5px;
}
.revbar::-webkit-scrollbar { display: none; }
.revbar-left, .revbar-right {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: nowrap;
  flex: none;
}
.revbar-label {
  color: #94a3b8;
  font-weight: 700;
  margin-right: 2px;
  white-space: nowrap;
}
.rev-pill {
  border: 1px solid #334155;
  background: #1e293b;
  color: #cbd5e1;
  border-radius: 999px;
  padding: 3px 8px;
  font-size: 11.5px;
  font-weight: 700;
  white-space: nowrap;
  cursor: pointer;
  transition: background .15s, color .15s, border-color .15s;
}
.rev-pill:hover { background: #334155; color: #fff; }
.rev-pill.active {
  background: #1d78f2;
  border-color: #3b82f6;
  color: #fff;
}
.rev-sep { width: 1px; height: 18px; background: #334155; margin: 0 2px; }

/* Phone preview container */
.viewport-stage {
  min-height: calc(100vh - 42px);
  background: var(--bg);
}
.viewport-stage.phone-mode {
  background: #cbd5e1;
  padding: 18px 12px 32px;
  display: flex;
  justify-content: center;
  align-items: flex-start;
}
.app-frame {
  width: 100%;
  min-height: calc(100vh - 42px);
  background: var(--bg);
}
.viewport-stage.phone-mode .app-frame {
  width: 390px;
  max-width: 100%;
  min-height: 780px;
  border-radius: 28px;
  overflow: hidden;
  box-shadow: 0 20px 50px rgba(15, 23, 42, 0.28);
  border: 6px solid #1e293b;
  background: var(--bg);
}

/* MyCiti Housekeeping Header (exact PWA gradient) */
.app-header {
  position: sticky;
  top: 40px;
  z-index: 40;
  background: linear-gradient(135deg, #1494f0 0%, #0b63d6 55%, #0a2a8a 100%);
  color: #fff;
  padding: 10px 20px;
  box-shadow: 0 4px 16px rgba(11, 79, 184, 0.25);
}
.viewport-stage.phone-mode .app-header {
  top: 0;
  padding: 10px 14px;
}
.app-header-inner {
  max-width: 1240px;
  margin: 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.brand-btn {
  display: flex;
  align-items: center;
  gap: 10px;
  background: none;
  border: 0;
  color: #fff;
  cursor: pointer;
  padding: 2px 0;
  text-align: left;
}
.brand-mark {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.2);
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 900;
  font-size: 16px;
  letter-spacing: -0.5px;
  border: 1px solid rgba(255, 255, 255, 0.3);
}
.brand-title { font-size: 17px; font-weight: 800; line-height: 1.05; letter-spacing: -0.02em; }
.brand-sub { font-size: 10px; font-weight: 700; letter-spacing: 2.2px; opacity: 0.9; margin-top: 2px; }

.header-right {
  display: flex;
  align-items: center;
  gap: 8px;
}
.staff-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: rgba(255, 255, 255, 0.16);
  border: 1px solid rgba(255, 255, 255, 0.25);
  border-radius: 999px;
  padding: 5px 12px;
  font-size: 13px;
  font-weight: 700;
  color: #fff;
}
.viewport-stage.phone-mode .staff-chip .staff-role-txt { display: none; }
.hdr-btn {
  position: relative;
  border: 0;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.2);
  color: #fff;
  height: 36px;
  min-width: 36px;
  padding: 0 12px;
  font-size: 13px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
}
.hdr-btn:hover { background: rgba(255, 255, 255, 0.3); }
.hdr-badge {
  position: absolute;
  top: -4px;
  right: -4px;
  min-width: 18px;
  height: 18px;
  border-radius: 999px;
  background: #ef4444;
  color: #fff;
  font-size: 11px;
  font-weight: 800;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 4px;
  border: 2px solid #0b63d6;
}
.chime-pulse {
  animation: pulseRing 1.5s infinite;
}
@keyframes pulseRing {
  0% { box-shadow: 0 0 0 0 rgba(245, 158, 11, 0.7); }
  70% { box-shadow: 0 0 0 10px rgba(245, 158, 11, 0); }
  100% { box-shadow: 0 0 0 0 rgba(245, 158, 11, 0); }
}

/* Main Content Wrapper */
.app-main {
  max-width: 1240px;
  margin: 0 auto;
  padding: 18px 20px 64px;
}
.viewport-stage.phone-mode .app-main {
  padding: 12px 12px 48px;
}

/* Back Bar */
.subhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.back-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 7px 14px;
  color: var(--pri-d);
  font-weight: 800;
  font-size: 14px;
  cursor: pointer;
  box-shadow: 0 2px 6px rgba(0, 80, 180, 0.06);
}
.back-btn:hover { background: #f0f7ff; }
.screen-title {
  margin: 0;
  font-size: 22px;
  font-weight: 800;
  color: var(--ink);
  letter-spacing: -0.02em;
}
.viewport-stage.phone-mode .screen-title { font-size: 19px; }

/* Home Greeting Banner */
.home-hero {
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 18px;
  padding: 16px 20px;
  margin-bottom: 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  box-shadow: 0 4px 14px rgba(0, 80, 180, 0.07);
}
.home-hero h2 { margin: 0 0 2px; font-size: 20px; font-weight: 800; }
.home-hero p { margin: 0; color: var(--mut); font-size: 13.5px; }

/* Home Tiles Grid */
.tile-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 14px;
}
.viewport-stage.phone-mode .tile-grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
@media (max-width: 600px) {
  .tile-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
  .home-tile { padding: 14px 12px; gap: 8px; }
  .tile-title { font-size: 14px; }
  .tile-sub { font-size: 12px; }
  .staff-chip .staff-role-txt { display: none; }
  .app-main { padding: 12px 12px 48px; }
  .app-header { top: 36px; padding: 10px 12px; }
}
.home-tile {
  position: relative;
  background: #fff;
  border: 1.5px solid var(--line);
  border-radius: 18px;
  padding: 18px 16px;
  text-align: left;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 10px;
  box-shadow: 0 4px 14px rgba(0, 80, 180, 0.07);
  transition: transform .12s, border-color .15s, box-shadow .15s;
}
.home-tile:hover {
  transform: translateY(-2px);
  border-color: #60a5fa;
  box-shadow: 0 8px 22px rgba(0, 112, 224, 0.14);
}
.home-tile.alert-tile {
  border-color: #f59e0b;
  background: linear-gradient(180deg, #fffbeb 0%, #ffffff 100%);
}
.home-tile.urgent-tile {
  border-color: #ef4444;
  background: linear-gradient(180deg, #fff1f2 0%, #ffffff 100%);
}
.tile-icon {
  width: 44px;
  height: 44px;
  border-radius: 13px;
  background: #e8f3ff;
  color: #0b63d6;
  display: flex;
  align-items: center;
  justify-content: center;
}
.tile-icon.amber { background: #fef3c7; color: #b45309; }
.tile-icon.green { background: #dcfce7; color: #15803d; }
.tile-icon.red { background: #fee2e2; color: #b91c1c; }
.tile-icon.violet { background: #ede9fe; color: #6d28d9; }
.tile-icon.teal { background: #ccfbf1; color: #0f766e; }
.tile-title { font-size: 16px; font-weight: 800; color: var(--ink); line-height: 1.2; }
.viewport-stage.phone-mode .tile-title { font-size: 14.5px; }
.tile-sub { font-size: 12.5px; color: var(--mut); line-height: 1.35; }
.tile-badge {
  position: absolute;
  top: 14px;
  right: 14px;
  min-width: 24px;
  height: 24px;
  padding: 0 8px;
  border-radius: 999px;
  background: #1d78f2;
  color: #fff;
  font-size: 12px;
  font-weight: 800;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.tile-badge.red { background: #dc2626; }
.tile-badge.amber { background: #d97706; }
.tile-badge.green { background: #16a34a; }

/* Standard Cards (.box) */
.box {
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 18px;
  padding: 16px 18px;
  margin-bottom: 14px;
  box-shadow: 0 4px 14px rgba(0, 80, 180, 0.07);
}
.box.soft { background: #f5f9ff; }
.box.amber { border-color: #f59e0b; background: #fffbeb; }
.box.red { border-color: #fca5a5; background: #fff1f2; }
.box.green { border-color: #86efac; background: #f0fdf4; }

.grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.grid-4 {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
@media (max-width: 780px) {
  .grid-2, .grid-3, .grid-4 { grid-template-columns: 1fr; }
}
.viewport-stage.phone-mode .grid-2,
.viewport-stage.phone-mode .grid-3 { grid-template-columns: 1fr; }
.viewport-stage.phone-mode .grid-4 { grid-template-columns: repeat(2, minmax(0, 1fr)); }

/* Typography & Layout helpers */
.row { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.row-start { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.small { font-size: 13px; color: var(--mut); }
.muted { color: var(--mut); }
.h3 { margin: 0 0 8px; font-size: 16.5px; font-weight: 800; color: var(--ink); }
.divider { height: 1px; background: #e2ecf8; margin: 12px 0; }

/* Pills */
.pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 800;
  white-space: nowrap;
}
.p-blue { background: #dbeafe; color: #1d4ed8; }
.p-green { background: #dcfce7; color: #15803d; }
.p-amber { background: #fef3c7; color: #b45309; }
.p-red { background: #fee2e2; color: #b91c1c; }
.p-grey { background: #eef2f7; color: #475569; }
.p-violet { background: #ede9fe; color: #6d28d9; }

/* Buttons */
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 0;
  border-radius: 12px;
  font-size: 14px;
  font-weight: 800;
  min-height: 42px;
  padding: 8px 16px;
  cursor: pointer;
  transition: opacity .15s, transform .08s;
}
.btn:active { transform: scale(0.98); }
.btn.full { width: 100%; min-height: 46px; font-size: 15px; }
.btn.sm { min-height: 34px; padding: 5px 11px; font-size: 13px; border-radius: 10px; }
.btn.blue { background: linear-gradient(135deg, #00a2ff, #0070e0); color: #fff; }
.btn.green { background: linear-gradient(135deg, #22c55e, #15803d); color: #fff; }
.btn.amber { background: linear-gradient(135deg, #fbbf24, #d97706); color: #fff; }
.btn.red { background: linear-gradient(135deg, #f43f5e, #e11d48); color: #fff; }
.btn.grey { background: #eef2f7; color: #0f172a; border: 1px solid #d5e1f0; }
.btn.outline { background: #fff; color: #0b63d6; border: 1.5px solid #93c5fd; }
.btn:disabled { opacity: 0.5; cursor: not-allowed; }
.photobtn { position: relative; overflow: hidden; }
label.btn.photobtn { position: relative; overflow: hidden; }
.photobtn[aria-disabled="true"] { opacity: 0.5; cursor: not-allowed; pointer-events: none; }
.sr-file-input { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }

/* Segmented Tabs */
.seg {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  background: #dce8f8;
  border-radius: 14px;
  padding: 4px;
  margin-bottom: 14px;
}
.seg button {
  flex: 1 1 auto;
  border: 0;
  background: transparent;
  color: #334155;
  font-weight: 800;
  font-size: 13.5px;
  padding: 8px 12px;
  border-radius: 10px;
  cursor: pointer;
}
.seg button.active {
  background: #fff;
  color: #0b4fb8;
  box-shadow: 0 2px 6px rgba(0, 80, 180, 0.12);
}

/* Inputs */
.inp, .sel, .txt {
  width: 100%;
  border: 1.5px solid #cbd9ec;
  border-radius: 12px;
  padding: 9px 12px;
  font-size: 14px;
  background: #fff;
  color: var(--ink);
}
.txt { min-height: 70px; resize: vertical; }

/* Stepper */
.stepper {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: #f1f6fd;
  border: 1px solid #cfe0f7;
  border-radius: 10px;
  padding: 2px;
}
.step-btn {
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: 8px;
  background: #fff;
  color: #0b4fb8;
  font-size: 17px;
  font-weight: 800;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 1px 2px rgba(0,0,0,0.06);
}
.step-val {
  min-width: 26px;
  text-align: center;
  font-weight: 800;
  font-size: 14px;
}

/* Tables */
.tbl-wrap { overflow-x: auto; }
.tbl {
  width: 100%;
  border-collapse: collapse;
  font-size: 13.5px;
}
.tbl th {
  text-align: left;
  padding: 8px 10px;
  color: var(--mut);
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  border-bottom: 1.5px solid #dce8f8;
}
.tbl td {
  padding: 9px 10px;
  border-bottom: 1px solid #edf3fb;
  vertical-align: middle;
}
.tbl tr:last-child td { border-bottom: 0; }
.staff-shift-grid th.staff-shift-name,
.staff-shift-grid td.staff-shift-name {
  position: sticky;
  left: 0;
  background: var(--card);
  z-index: 1;
}
.staff-shift-grid td .pill { cursor: pointer; border: 0; }
table.users-dir-table td.ud-code { white-space: nowrap; }
table.users-dir-table td.ud-actions .btn, table.users-dir-table td.ud-roles .role-badge, table.users-dir-table td.ud-status .pill { white-space: nowrap; }
.user-contact-line { color: #64748b; }

/* KPI Stat */
.kpi-card {
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 16px;
  padding: 14px 16px;
  box-shadow: 0 3px 10px rgba(0, 80, 180, 0.06);
}
.kpi-label { font-size: 12px; font-weight: 700; color: var(--mut); text-transform: uppercase; letter-spacing: 0.04em; }
.kpi-num { font-size: 26px; font-weight: 900; color: var(--ink); margin-top: 2px; }

/* Live Banner (Chime / Alert) */
.chime-banner {
  background: linear-gradient(135deg, #fffbeb 0%, #fef3c7 100%);
  border: 2px solid #f59e0b;
  border-radius: 16px;
  padding: 12px 16px;
  margin-bottom: 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.alarm-banner {
  background: linear-gradient(135deg, #fff1f2 0%, #fee2e2 100%);
  border: 2px solid #ef4444;
  border-radius: 16px;
  padding: 12px 16px;
  margin-bottom: 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

/* Sign-in Screen */
.signin-wrap {
  min-height: calc(100vh - 42px);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px 16px;
  background: linear-gradient(180deg, #dbeafe 0%, #e8eef7 55%, #e8eef7 100%);
}
.signin-card {
  width: min(420px, 100%);
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 22px;
  overflow: hidden;
  box-shadow: 0 14px 36px rgba(11, 79, 184, 0.14);
}
.signin-head {
  background: linear-gradient(135deg, #1494f0 0%, #0b63d6 55%, #0a2a8a 100%);
  color: #fff;
  padding: 26px 24px;
  text-align: center;
}
.signin-body { padding: 22px 24px 26px; }

/* Notification Popover */
.notif-pop {
  position: fixed;
  top: 96px;
  right: 20px;
  width: min(360px, calc(100vw - 24px));
  background: #fff;
  border: 1.5px solid var(--line);
  border-radius: 18px;
  box-shadow: 0 16px 40px rgba(11, 23, 48, 0.22);
  z-index: 90;
  padding: 14px;
}
.notif-item {
  padding: 10px;
  border-radius: 12px;
  background: #f8fbff;
  border: 1px solid #dce8f8;
  margin-top: 8px;
  cursor: pointer;
}
.notif-item:hover { background: #eff6ff; border-color: #93c5fd; }

/* Toast */
.toast {
  position: fixed;
  bottom: 20px;
  left: 50%;
  transform: translateX(-50%);
  background: #0f172a;
  color: #fff;
  padding: 10px 18px;
  border-radius: 12px;
  font-size: 13.5px;
  font-weight: 700;
  box-shadow: 0 10px 26px rgba(15, 23, 42, 0.3);
  z-index: 120;
  white-space: normal;
  max-width: min(92vw, 420px);
  line-height: 1.4;
  text-align: left;
  overflow-wrap: anywhere;
  word-break: break-word;
}

/* Checklist row */
.check-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid #dce8f8;
  background: #fff;
  margin-bottom: 8px;
  cursor: pointer;
}
.check-row.done { background: #f0fdf4; border-color: #86efac; }
.check-box {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  border: 2px solid #93c5fd;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  background: #fff;
  color: #fff;
}
.check-row.done .check-box { background: #16a34a; border-color: #16a34a; }

/* Photo placeholder badge */
.photo-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 10px;
  background: #dcfce7;
  color: #15803d;
  font-size: 13px;
  font-weight: 700;
}

/* Room cleaning wizard */
.wiz-bg {
  position: fixed; inset: 0; z-index: 150; background: rgba(11, 23, 48, 0.55);
  display: flex; align-items: center; justify-content: center; padding: 16px;
}
.wiz {
  width: min(520px, 100%); max-height: calc(100vh - 32px); background: #fff;
  border-radius: 20px; display: flex; flex-direction: column; overflow: hidden;
  box-shadow: 0 24px 60px rgba(11, 23, 48, 0.35);
}
.wiz-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; padding: 14px 16px 8px; }
.wiz-room { font-size: 18px; font-weight: 800; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.wiz-title { font-size: 14px; font-weight: 800; color: #0b4fb8; margin-top: 4px; }
.wiz-x {
  border: 0; background: #eef2f7; color: #334155; width: 34px; height: 34px; border-radius: 999px;
  font-size: 15px; font-weight: 800; cursor: pointer; flex: none;
}
.wiz-steps { display: flex; gap: 6px; padding: 0 16px 10px; border-bottom: 1px solid #e2ecf8; }
.wiz-dot { flex: 1; height: 5px; border-radius: 999px; background: #e2e8f0; }
.wiz-dot.done { background: #86efac; }
.wiz-dot.on { background: #1d78f2; }
.wiz-body { padding: 12px 16px; overflow-y: auto; flex: 1; }
.wiz-foot { display: flex; gap: 8px; padding: 10px 16px 14px; border-top: 1px solid #e2ecf8; background: #fff; }
.wiz-main { flex: 1; min-height: 48px; font-size: 16px; }
.wiz-big { min-height: 54px; font-size: 18px; }
.dnd-bar {
  display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap;
  background: #f5f9ff; border: 1px dashed #bfd6f5; border-radius: 12px; padding: 8px 10px; margin-bottom: 12px;
}
.thumb-row { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
.thumb {
  width: 78px; height: 62px; border-radius: 10px; background: linear-gradient(135deg, #dbeafe, #eff6ff);
  border: 1px solid #bfdbfe; color: #0b4fb8; display: flex; flex-direction: column; align-items: center;
  justify-content: center; gap: 2px; font-size: 11px; font-weight: 700;
}
.linen-check {
  display: flex; justify-content: space-between; align-items: center; gap: 10px;
  padding: 10px 0; border-bottom: 1px solid #edf3fb;
}
.stained-list { margin-top: 10px; border: 1px solid #fcd9a0; background: #fffbeb; border-radius: 14px; padding: 8px 12px; }
.stained-head { font-weight: 800; font-size: 16px; }
.stained-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 7px 0; border-top: 1px solid #fde7bf; }
.wiz-summary { background: #f5f9ff; border: 1px solid #dce8f8; border-radius: 14px; padding: 6px 12px; }
.wiz-summary .row { padding: 6px 0; border-bottom: 1px solid #e2ecf8; }
.wiz-summary .row:last-child { border-bottom: 0; }
.elapsed-label { font-size: 12px; font-weight: 800; color: #475569; text-transform: uppercase; letter-spacing: 0.05em; margin-top: 6px; }
.elapsed { font-size: 44px; font-weight: 900; color: #0b4fb8; letter-spacing: 0.02em; font-variant-numeric: tabular-nums; margin: 2px 0 6px; }

/* Compact fixtures */
.fx-list { border: 1px solid #dce8f8; border-radius: 14px; overflow: hidden; }
.fx-item { border-bottom: 1px solid #edf3fb; }
.fx-item:last-child { border-bottom: 0; }
.fx-item.reduced { background: #fffbeb; }
.fx-line { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 8px 10px; min-height: 46px; }
.fx-name { font-weight: 700; font-size: 14.5px; min-width: 0; }
.fx-short { color: #b45309; font-weight: 800; font-size: 12.5px; }
.fx-ctl { display: flex; align-items: center; gap: 6px; flex: none; }
.fx-ok { font-size: 11.5px; font-weight: 800; color: #15803d; background: #dcfce7; border-radius: 999px; padding: 2px 7px; }
.fx-count { min-width: 22px; text-align: center; font-weight: 900; font-size: 17px; }
.fx-count.short { color: #b45309; }
.fx-minus, .fx-mini {
  width: 34px; height: 34px; border-radius: 10px; border: 0; background: #e0f0ff; color: #0058c4;
  font-size: 20px; font-weight: 800; cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
}
.fx-mini { background: #fef3c7; color: #b45309; font-size: 17px; width: 30px; height: 30px; }
.fx-minus:disabled { opacity: 0.35; cursor: default; }
.fx-actions { display: flex; gap: 6px; padding: 0 10px 8px; flex-wrap: wrap; }
.fx-actions .btn.sm { min-height: 32px; padding: 4px 10px; font-size: 12.5px; }

/* Stain camera */
.cam-bg { position: fixed; inset: 0; z-index: 170; background: rgba(11, 23, 48, 0.7); display: flex; align-items: center; justify-content: center; padding: 16px; }
.cam { position: relative; width: min(420px, 100%); background: #fff; border-radius: 20px; padding: 14px 16px 16px; box-shadow: 0 24px 60px rgba(11, 23, 48, 0.4); }
.cam-view {
  height: 190px; margin: 12px 0; border-radius: 14px; background: radial-gradient(circle at 50% 40%, #334155, #0f172a);
  color: #cbd5e1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; font-weight: 700;
  overflow: hidden; text-align: center; padding: 8px;
}
.cam-view video { width: 100%; height: 100%; object-fit: cover; border-radius: 14px; display: block; }
.cam .btn, .cam .photobtn { margin: 6px 0 0; }

/* Floor strip */
.floor-strip { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 8px; }
.floor-kpi { padding: 10px 10px; }
.floor-kpi .kpi-num { font-size: 22px; }
@media (max-width: 900px) { .floor-strip { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
.viewport-stage.phone-mode .floor-strip { grid-template-columns: repeat(4, minmax(0, 1fr)); }
@media (max-width: 600px) {
  .wiz-bg, .cam-bg { padding: 0; align-items: flex-end; }
  .wiz { width: 100%; max-height: 94vh; border-radius: 20px 20px 0 0; }
  .cam { width: 100%; border-radius: 20px 20px 0 0; }
}
.viewport-stage.phone-mode .wiz-bg, .viewport-stage.phone-mode .cam-bg { padding: 0; align-items: flex-end; }
.viewport-stage.phone-mode .wiz { width: 100%; max-height: 94%; border-radius: 20px 20px 0 0; }
.viewport-stage.phone-mode .cam { width: 100%; border-radius: 20px 20px 0 0; }

/* Live v1.10 room cleaning flow (5 steps incl. Fixtures) */
.roomflow { max-width: 760px; margin: 0 auto; }
.roomchrome { background: #fff; border: 1px solid var(--line); border-radius: 18px; padding: 12px 14px 10px; box-shadow: 0 4px 14px rgba(0, 80, 180, 0.07); }
.roomhead .rtitle { font-size: 19px; font-weight: 800; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.roomhead .assigned { font-size: 13px; color: var(--mut); margin-top: 2px; }
.stepnav .backrow { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 4px; }
.stepnav .backlink { margin-top: 0; }
.linkb { background: none; border: 0; color: #0070e0; font-weight: 800; font-size: 14px; min-height: 40px; cursor: pointer; }
.stepper5 { display: grid; grid-template-columns: repeat(5, 1fr); gap: 5px; margin: 4px 0 0; }
.stepper5 button { border: 1.5px solid var(--line); background: #fff; border-radius: 12px; min-height: 44px; padding: 4px 2px; font-weight: 800; font-size: 11.5px; color: #64748b; cursor: pointer; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0; line-height: 1.15; }
.stepper5 button .n { font-size: 12px; display: flex; align-items: center; justify-content: center; min-height: 16px; }
.stepper5 button.on { background: #0b4fb8; color: #fff; border-color: #0b4fb8; }
.stepper5 button.done { background: #e8f1ff; color: #0b4fb8; border-color: #93c5fd; }
.stepper5 button:disabled { opacity: .4; cursor: not-allowed; background: #f8fafc; color: #94a3b8; }
.tipsfold { margin: 10px 0 0; background: #fff; border: 1px solid var(--line); border-radius: 14px; overflow: hidden; }
.tipsfold > button { width: 100%; border: 0; background: #f0f6ff; color: #0b4fb8; font-weight: 800; font-size: 14px; min-height: 44px; padding: 8px 14px; text-align: left; cursor: pointer; display: flex; justify-content: space-between; align-items: center; }
.tipsfold .tipsbody { padding: 4px 14px 12px; }
.tips .tip { display: flex; gap: 8px; align-items: flex-start; margin-top: 6px; }
.tips .tip p { margin: 0; font-size: 13.5px; }
.tips .num { flex: none; width: 20px; height: 20px; border-radius: 50%; background: #dbeafe; color: #1d4ed8; font-size: 11px; font-weight: 800; display: flex; align-items: center; justify-content: center; }
.photogrid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: 8px; }
@media (min-width: 900px) { .viewport-stage:not(.phone-mode) .photogrid { grid-template-columns: repeat(4, 1fr); } }
.phototile { position: relative; border-radius: 12px; overflow: hidden; background: #0b1730; aspect-ratio: 2/1; box-shadow: 0 2px 8px rgba(0,80,180,.08); }
.phototile > img { width: 100%; height: 100%; object-fit: cover; display: block; }
.phototile .stamp { position: absolute; left: 6px; top: 6px; max-width: 68%; background: rgba(11,23,48,.78); color: #fff; font-size: 9px; font-weight: 700; padding: 2px 6px; border-radius: 6px; line-height: 1.3; }
.phototile .tile-cap { position: absolute; left: 0; right: 0; bottom: 0; display: flex; align-items: center; justify-content: space-between; gap: 4px; background: linear-gradient(transparent, rgba(11,23,48,.88)); color: #fff; font-size: 12px; font-weight: 800; padding: 16px 6px 4px 8px; line-height: 1.15; pointer-events: none; z-index: 2; }
.phototile .cam, .phototile .info { pointer-events: auto; border: 0; cursor: pointer; display: flex; align-items: center; justify-content: center; padding: 0; }
.phototile .cam { position: absolute; top: 2px; right: 2px; width: 44px; height: 44px; border-radius: 50%; background: rgba(11,23,48,.78); color: #fff; box-shadow: 0 0 0 2px rgba(255,255,255,.4); z-index: 4; overflow: hidden; }
.phototile .info { flex: none; width: 32px; height: 32px; margin: 0; border-radius: 50%; background: transparent; color: #fff; font-size: 16px; position: relative; z-index: 4; }
.phototile .tick { position: absolute; top: 6px; right: 6px; width: 22px; height: 22px; border-radius: 50%; background: #16a34a; color: #fff; font-size: 13px; font-weight: 800; display: flex; align-items: center; justify-content: center; box-shadow: 0 0 0 2px #fff; line-height: 1; z-index: 2; }
.phototile .tilecam { position: absolute; inset: 0; z-index: 1; overflow: hidden; cursor: pointer; background: transparent; border: 0; padding: 0; margin: 0; appearance: none; -webkit-appearance: none; outline: none; }
.phototile.asking > img { filter: brightness(.72); }
.phototile .standshow { position: absolute; left: 8px; right: 8px; top: 8px; background: rgba(11,23,48,.92); color: #fff; border-radius: 10px; padding: 8px 10px; font-size: 12px; line-height: 1.35; z-index: 3; font-weight: 650; cursor: pointer; }
.phototile .standshow b { color: #93c5fd; font-size: 10px; letter-spacing: .4px; margin-right: 4px; }
.quickdemo { display: block; margin: 8px auto 0; background: none; border: 0; color: #0070e0; font-weight: 800; font-size: 13.5px; text-decoration: underline; cursor: pointer; min-height: 36px; }
.photofoot, .stockfoot { margin-top: 10px; padding: 8px 0 4px; }
.photofoot .cnt { text-align: center; font-size: 14px; font-weight: 800; margin: 0 0 6px; color: #0b1730; }
.flabel { font-size: 13px; font-weight: 800; color: #0b4fb8; margin: 10px 0 4px; text-transform: uppercase; letter-spacing: .03em; }
.stockgrid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin: 4px 0 8px; }
@media (min-width: 760px) { .viewport-stage:not(.phone-mode) .stockgrid { grid-template-columns: repeat(4, 1fr); } }
@media (max-width: 600px) { .stockgrid { grid-template-columns: 1fr 1fr; } }
.stockcell { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 6px 6px 4px; }
.stockcell .ln { font-size: 12px; font-weight: 800; line-height: 1.2; min-height: 16px; }
.stockcell .qty { display: flex; align-items: center; width: 100%; justify-content: space-between; margin-top: 2px; }
.stockcell .qbtn { width: 40px; height: 40px; border-radius: 50%; border: 0; background: #e0f0ff; color: #0058c4; font-size: 20px; font-weight: 800; cursor: pointer; }
.stockcell .qbtn:disabled { opacity: .35; cursor: default; }
.stockcell .qty b { min-width: 16px; font-size: 15px; text-align: center; }
.twoact { display: flex; gap: 8px; flex-wrap: wrap; }
.twoact .minibtn.on { background: #dcfce7; color: #15803d; }
.timer-hero { display: flex; flex-direction: column; align-items: center; margin: 10px 0 2px; }
.tring { position: relative; width: 112px; height: 112px; }
.tring svg { width: 112px; height: 112px; display: block; transform: rotate(-90deg); }
.tring .track { fill: none; stroke: #e2e8f0; stroke-width: 7; }
.tring .prog { fill: none; stroke: #16a34a; stroke-width: 7; stroke-linecap: round; transition: stroke-dashoffset .4s linear, stroke .2s; }
.tring.over .track { stroke: #fecaca; }
.tring.over .prog { stroke: #e11d48; }
.t-read { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; pointer-events: none; }
.t-time { font-size: 22px; font-weight: 800; letter-spacing: -0.03em; color: #0f172a; font-variant-numeric: tabular-nums; line-height: 1; }
.tring.over .t-time { color: #e11d48; }
.t-lab { margin-top: 3px; font-size: 11px; font-weight: 700; color: #64748b; line-height: 1; }
.timerchip { display: inline-flex; align-items: center; gap: 6px; margin-top: 6px; font-size: 12px; font-weight: 800; border-radius: 8px; padding: 3px 8px; }
.timerchip.ok { background: #dcfce7; color: #166534; }
.timerchip.over { background: #fee2e2; color: #b91c1c; }

/* Welcome card auto-hide */
.welcome-wrap { display: grid; grid-template-rows: 1fr; opacity: 1; transition: grid-template-rows .45s ease, opacity .4s ease; }
.welcome-wrap > .home-hero { min-height: 0; overflow: hidden; }
.welcome-wrap.hiding { grid-template-rows: 0fr; opacity: 0; }
.welcome-wrap.hiding > .home-hero { margin-bottom: 0; padding-top: 0; padding-bottom: 0; border-width: 0; transition: margin .45s ease, padding .45s ease; }

/* Staff pill = connection indicator */
.staff-chip { cursor: pointer; font: inherit; font-size: 13px; font-weight: 700; transition: box-shadow .2s, background .2s, color .2s; }
.staff-chip .conn-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.staff-chip.conn-on { border: 2.5px solid #22c55e; box-shadow: 0 0 0 2px rgba(34, 197, 94, 0.35), 0 0 10px rgba(34, 197, 94, 0.55); }
.staff-chip.conn-on .conn-dot { background: #22c55e; box-shadow: 0 0 0 2px rgba(255,255,255,.5); }
.staff-chip.conn-off { background: #fff1f2 !important; color: #b91c1c; border: 3px solid #dc2626; font-weight: 900; box-shadow: 0 0 0 2px rgba(220, 38, 38, 0.35); }
.staff-chip.conn-off .staff-role-txt { color: #b91c1c; }
.staff-chip.conn-off .conn-dot { background: #dc2626; }
.conn-queue { background: #dc2626; color: #fff; border-radius: 999px; padding: 1px 7px; font-size: 11px; font-weight: 800; }
.rev-pill.rev-online { border-color: #22c55e; color: #86efac; }
.rev-pill.rev-offline { border-color: #ef4444; background: #7f1d1d; color: #fff; font-weight: 900; }

/* FO extra bed */
.fo-xbed { border: 1.5px solid #c4b5fd; background: #f5f3ff; color: #4c1d95; border-radius: 14px; padding: 10px 12px; }
.fo-xbed.compact { padding: 8px 10px; }
.fo-xbed b { color: #5b21b6; }
.fo-xbed .small { color: #5b21b6; }
.minibtn.fo { box-shadow: 0 0 0 3px #c4b5fd; border-color: #7c3aed; }
.fo-xbed-row.on { background: #f5f3ff; border-radius: 10px; }

/* Inventory tables on narrow phones */
.tbl-wrap { max-width: 100%; }
.shortfall-tbl td, .shortfall-tbl th { padding: 7px 8px; }
@media (max-width: 480px) {
  .tbl th, .tbl td { padding: 7px 6px; font-size: 12.5px; }
  .tbl .pill { padding: 3px 8px; min-width: 26px; justify-content: center; }
  .grid-3 { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
}

.tbl .stepper { gap: 4px; }
.tbl .step-btn { width: 30px; height: 30px; min-width: 30px; }
@media (max-width: 480px) {
  .tbl .stepper { gap: 2px; }
  .tbl .step-btn { width: 26px; height: 26px; min-width: 26px; font-size: 14px; }
  .tbl .step-val { min-width: 16px; }
}

@media (max-width: 480px) {
  .tbl th, .tbl td { padding: 6px 3px; font-size: 12px; }
  .tbl th { font-size: 10.5px; letter-spacing: 0.02em; }
  .tbl .stepper { gap: 1px; padding: 1px; }
  .tbl .step-btn { width: 22px; height: 24px; min-width: 22px; font-size: 13px; }
  .tbl .step-val { min-width: 14px; font-size: 12px; }
}

/* Maintenance v6 */
.maint-tabs { margin-bottom: 10px; }
.maint-filters { margin-bottom: 12px; }
.maint-view { margin-bottom: 8px; background: #fff; border: 1px solid #d6e3f5; }
.maint-view button { font-size: 13px; padding: 7px 8px; }
.maint-pills { display: flex; flex-wrap: wrap; gap: 6px; }
.fpill { border: 1px solid #c9daf2; background: #fff; color: #0b3d91; border-radius: 999px; padding: 6px 11px; font-weight: 700; font-size: 12.5px; cursor: pointer; }
.fpill.on { background: #0b63d6; border-color: #0b63d6; color: #fff; }
.maint-meta { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 12px; margin-top: 8px; padding: 8px 10px; background: #f5f9ff; border: 1px solid #e1ebf9; border-radius: 12px; font-size: 13px; }
.maint-meta > div { display: flex; flex-direction: column; min-width: 0; overflow-wrap: anywhere; }
.maint-meta .k { font-size: 11px; font-weight: 800; color: #5b6b88; text-transform: uppercase; letter-spacing: 0.03em; }
.redo-box { margin-top: 10px; padding: 10px; border: 1px dashed #f0b35a; border-radius: 12px; background: #fffbeb; display: flex; flex-direction: column; gap: 8px; }
@media (max-width: 420px) { .maint-meta { grid-template-columns: 1fr; } }

/* Integrated Staff App */
.status-strip { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 14px; background: #f3f7fd; border-bottom: 1px solid #dbe6f5; position: relative; z-index: 30; }
.clock-pill { display: inline-flex; align-items: center; gap: 6px; border-radius: 999px; padding: 5px 11px; font-weight: 800; font-size: 12.5px; border: 1.5px solid #86efac; background: #f0fdf4; color: #15803d; cursor: pointer; white-space: nowrap; }
.clock-pill .cdot { width: 8px; height: 8px; border-radius: 50%; background: #16a34a; }
.clock-pill.out { border-color: #cbd5e1; background: #f8fafc; color: #475569; }
.clock-pill.out .cdot { background: #94a3b8; }
.lang-wrap { position: relative; }
.lang-btn { border: 1px solid #c9daf2; background: #fff; color: #0b3d91; border-radius: 999px; padding: 5px 10px; font-weight: 800; font-size: 12.5px; cursor: pointer; }
.lang-menu { position: absolute; right: 0; top: calc(100% + 6px); background: #fff; border: 1px solid #d6e3f5; border-radius: 12px; box-shadow: 0 10px 30px rgba(10,42,138,.18); min-width: 190px; padding: 6px; z-index: 60; }
.lang-menu button { display: flex; justify-content: space-between; gap: 8px; width: 100%; border: 0; background: transparent; padding: 8px 10px; border-radius: 8px; font-weight: 700; cursor: pointer; text-align: left; }
.lang-menu button.on { background: #e8f1ff; color: #0b4fb8; }
.bottom-nav { position: sticky; bottom: 0; display: flex; background: #fff; border-top: 1px solid #dbe6f5; box-shadow: 0 -4px 16px rgba(10,42,138,.08); z-index: 40; padding-bottom: env(safe-area-inset-bottom); }
.bottom-nav button { flex: 1 1 0; min-width: 0; position: relative; border: 0; background: transparent; padding: 8px 4px 7px; display: flex; flex-direction: column; align-items: center; gap: 2px; color: #5b6b88; font-weight: 700; font-size: 11px; cursor: pointer; }
.bottom-nav button span:not(.bn-badge) { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bottom-nav button.active { color: #0b63d6; }
.bn-badge { position: absolute; top: 3px; right: calc(50% - 20px); background: #dc2626; color: #fff; border-radius: 999px; font-size: 10px; padding: 0 5px; font-weight: 900; }
.app-main { padding-bottom: 18px; }
.section-label { margin: 12px 2px 8px; font-size: 12px; font-weight: 900; letter-spacing: .05em; text-transform: uppercase; color: #5b6b88; }
.ot-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-top: 8px; }
.ot-form-col { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.ot-form-col .inp, .ot-form-col .sel { width: 100%; min-width: 0; max-width: 100%; box-sizing: border-box; }
.clock-quiet { padding: 6px 2px 12px; color: #475569; }
.link-btn { background: none; border: 0; padding: 2px 0; color: #0b63d6; font-size: 12px; font-weight: 600; text-decoration: underline; cursor: pointer; }
.clock-wifi-hint { margin-top: 8px; font-size: 11.5px; color: #64748b; }
.clock-card { background: #fff; border: 1px solid #d8e4f5; border-left: 4px solid #16a34a; border-radius: 14px; padding: 12px 14px; margin-bottom: 10px; box-shadow: 0 2px 6px rgba(10,42,138,.04); }
.clock-preview { display: flex; gap: 12px; margin-top: 12px; padding: 10px; border-radius: 14px; background: #f5f9ff; border: 1px solid #dce8f8; }
.selfie { width: 84px; min-height: 84px; border-radius: 12px; background: #dbeafe; display: flex; flex-direction: column; align-items: center; justify-content: center; font-size: 26px; text-align: center; }
.selfie span { font-size: 10px; font-weight: 800; color: #0b3d91; padding: 0 4px; }
.ot-form { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.ot-form label { display: flex; flex-direction: column; gap: 3px; font-size: 12px; font-weight: 800; color: #334155; min-width: 0; }
.ot-form label.wide { grid-column: 1 / -1; }
.ot-form .inp, .ot-form .sel { width: 100%; min-width: 0; }
.roster-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; margin-top: 10px; }
.roster-day { border-radius: 10px; padding: 6px 2px; text-align: center; background: #e8f1ff; border: 1px solid #cfe0f7; min-width: 0; }
.roster-day.off { background: #f1f5f9; border-color: #e2e8f0; color: #475569; }
.roster-day.leave { background: #fff7ed; border-color: #fed7aa; color: #9a3412; }
.att-tabs button { font-size: 12.5px; }
@media (max-width: 420px) { .roster-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } .selfie { width: 70px; } }
.net-toggle { border: 1px solid #bbf7d0; background: #f0fdf4; color: #15803d; font-weight: 800; border-radius: 999px; padding: 4px 10px; font-size: 12px; cursor: pointer; white-space: nowrap; }
.net-toggle.off { border-color: #fecaca; background: #fef2f2; color: #b91c1c; }
.offline-banner { margin: 0 12px 8px; padding: 8px 12px; border-radius: 12px; background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; font-size: 13px; font-weight: 700; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }

/* GR-39 Clean Grouped UI Redesign */
.app-header { position: sticky; top: 0; z-index: 45; }
.app-header-inner { padding: 10px 14px; display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.hdr-right { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; justify-content: flex-end; max-width: 100%; }
.staff-chip.conn-on { border: 2px solid #22c55e; background: rgba(255,255,255,0.16); color: #fff; border-radius: 999px; padding: 4px 10px; font-size: 12.5px; font-weight: 800; display: inline-flex; align-items: center; gap: 6px; max-width: 170px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.staff-chip.conn-off { border: 2.5px solid #ef4444; background: #fee2e2; color: #991b1b; border-radius: 999px; padding: 4px 10px; font-size: 12.5px; font-weight: 900; display: inline-flex; align-items: center; gap: 6px; max-width: 170px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.conn-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
.conn-on .conn-dot { background: #22c55e; box-shadow: 0 0 0 2px rgba(34,197,94,0.3); }
.conn-off .conn-dot { background: #dc2626; box-shadow: 0 0 0 2px rgba(220,38,38,0.3); }
.hdr-test-btn { border: 1px solid rgba(255,255,255,0.35); background: rgba(255,255,255,0.14); color: #fff; border-radius: 999px; padding: 5px 11px; font-size: 12px; font-weight: 800; cursor: pointer; white-space: nowrap; }
.hdr-test-btn:hover { background: rgba(255,255,255,0.24); }

.welcome-toast { margin: 10px 14px 0; padding: 9px 13px; border-radius: 12px; background: #e8f3ff; border: 1px solid #bfdbfe; color: #0b3d91; font-size: 13px; font-weight: 700; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.camera-setup-banner { margin: 10px 14px 0; padding: 10px 13px; border-radius: 12px; background: #e8f3ff; border: 1px solid #bfdbfe; color: #0b3d91; font-size: 13px; font-weight: 700; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.camera-setup-banner .camera-setup-copy { flex: 1 1 180px; min-width: 0; }
.camera-setup-banner .camera-setup-copy strong { display: block; font-size: 13.5px; }
.camera-setup-banner .camera-setup-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

.group-section { margin-bottom: 16px; }
.group-hdr { display: flex; align-items: center; justify-content: space-between; margin: 4px 2px 8px; padding-bottom: 5px; border-bottom: 1.5px solid #d5e2f4; }
.group-title { font-size: 12.5px; font-weight: 900; letter-spacing: .04em; text-transform: uppercase; color: #0b3d91; display: flex; align-items: center; gap: 6px; }
.group-sub { font-size: 11.5px; color: #5b6b88; font-weight: 700; }

.tile-grid-clean { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
@media (min-width: 720px) { .tile-grid-clean { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
.tile-card { position: relative; background: #fff; border: 1px solid #d8e4f5; border-radius: 14px; padding: 12px; text-align: left; cursor: pointer; display: flex; align-items: flex-start; gap: 10px; transition: transform .12s ease, box-shadow .12s ease, border-color .12s ease; box-shadow: 0 2px 6px rgba(10,42,138,.04); min-width: 0; }
.tile-card:hover { border-color: #1494f0; box-shadow: 0 6px 16px rgba(20,148,240,.12); transform: translateY(-1px); }
.tile-card.featured { border-color: #93c5fd; background: linear-gradient(180deg, #ffffff 0%, #f5faff 100%); }
.tile-ico { width: 38px; height: 38px; border-radius: 11px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.tile-ico.blue { background: #e8f2ff; color: #0b63d6; }
.tile-ico.green { background: #dcfce7; color: #15803d; }
.tile-ico.amber { background: #fef3c7; color: #b45309; }
.tile-ico.red { background: #fee2e2; color: #b91c1c; }
.tile-ico.purple { background: #f3e8ff; color: #7e22ce; }
.tile-ico.slate { background: #eef2f7; color: #334155; }
.tile-body { min-width: 0; flex: 1; }
.tile-name { font-size: 13.5px; font-weight: 800; color: #0f172a; line-height: 1.25; padding-right: 22px; }
.tile-desc { font-size: 11.5px; color: #5b6b88; margin-top: 2px; line-height: 1.3; }
.tile-badge { position: absolute; top: 8px; right: 8px; background: #dc2626; color: #fff; font-size: 10.5px; font-weight: 900; border-radius: 999px; padding: 1px 7px; }
.tile-badge.blue { background: #0b63d6; }
.tile-badge.amber { background: #d97706; }

.subscreen-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; padding: 10px 12px; background: #fff; border: 1px solid #d8e4f5; border-radius: 14px; }
.subscreen-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
.back-home-btn { display: inline-flex; align-items: center; gap: 5px; border: 1px solid #c9daf2; background: #f3f8ff; color: #0b4fb8; border-radius: 10px; padding: 6px 10px; font-size: 12.5px; font-weight: 800; cursor: pointer; white-space: nowrap; }
.back-home-btn:hover { background: #e3efff; }
.subscreen-title { font-size: 15.5px; font-weight: 900; color: #0f172a; line-height: 1.2; }
.subscreen-sub { font-size: 12px; color: #5b6b88; }

.drawer-backdrop { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.48); z-index: 90; display: flex; justify-content: flex-end; }
.drawer-panel { width: min(360px, 92vw); max-width: 100%; height: 100%; background: #fff; box-shadow: -8px 0 32px rgba(10, 42, 138, 0.2); padding: 16px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; }
.role-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
.role-pill-btn { border: 1px solid #d4e2f5; background: #f8fbff; color: #0f172a; border-radius: 10px; padding: 8px 9px; text-align: left; cursor: pointer; font-size: 12px; font-weight: 700; display: flex; flex-direction: column; gap: 2px; }
.role-pill-btn.active { background: #0b63d6; border-color: #0b63d6; color: #fff; }
.role-pill-btn span { font-size: 10.5px; opacity: 0.8; font-weight: 600; }

.bottom-nav { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); }
.bottom-nav button { padding: 8px 2px 7px; }
.bottom-nav button.active { color: #0b63d6; background: #f2f7ff; border-top: 2px solid #0b63d6; }

/* Real-Phone Layout Fixes: Pinned Bottom Nav + Zero Right-Edge Clipping (360px / 390px / 412px) */
html, body, #root { margin: 0; width: 100%; min-height: 100dvh; max-width: 100vw; overflow-x: hidden; }
.app-shell { display: flex; flex-direction: column; min-height: 100dvh; width: 100%; max-width: 100vw; overflow-x: clip; }
.app-main { flex: 1 0 auto; width: 100%; max-width: 1240px; margin: 0 auto; padding: 12px 12px 88px; min-width: 0; }
.bottom-nav {
  position: fixed;
  bottom: 0;
  left: 0;
  right: 0;
  width: 100%;
  max-width: 100vw;
  z-index: 60;
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  background: #fff;
  border-top: 1px solid #dbe6f5;
  box-shadow: 0 -4px 16px rgba(10,42,138,.08);
  padding-bottom: env(safe-area-inset-bottom);
}
.phone-frame { min-height: 780px; display: flex; flex-direction: column; }
.phone-frame .bottom-nav { position: sticky; bottom: 0; left: auto; right: auto; }
.box, .h1, .h2, .h3, .small, .row, .row-start, .subscreen-bar, .subscreen-left, .tile-body, .tile-name, .tile-desc {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.row { flex-wrap: wrap; gap: 8px; }
.seg { display: flex; flex-wrap: wrap; gap: 4px; max-width: 100%; }
.seg button { flex: 1 1 auto; min-width: 0; white-space: normal; line-height: 1.25; text-align: center; padding: 8px 6px; font-size: 12.5px; }
.grid-2, .grid-3, .grid-4 { min-width: 0; max-width: 100%; }
@media (max-width: 480px) {
  .grid-2 { grid-template-columns: minmax(0, 1fr); }
  .app-header-inner { padding: 9px 10px; gap: 6px; }
  .hdr-test-btn { padding: 5px 9px; font-size: 11.5px; }
  .staff-chip.conn-on, .staff-chip.conn-off { max-width: 115px; padding: 4px 8px; font-size: 12px; }
  .subscreen-bar { padding: 9px 10px; }
}

/* six functional nav tabs */
.bottom-nav button { min-width: 0; flex: 1; padding: 7px 1px 6px; }
.bottom-nav button span:not(.bn-badge) { font-size: 10px; white-space: nowrap; max-width: 100%; overflow: hidden; text-overflow: clip; letter-spacing: -0.02em; }
@media (max-width: 370px) {
  .bottom-nav button span:not(.bn-badge) { font-size: 9px; letter-spacing: -0.03em; }
}

/* GR-57 top header staff name + quick tiles */
.brand-btn { min-width: 0; max-width: 100%; flex-wrap: wrap; }
.hdr-staff-name { font-weight: 800; font-size: 15px; letter-spacing: 0.01em; color: #fff; max-width: 46vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.quick-top-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px; margin-bottom: 10px; }
.quick-tile { display: flex; align-items: center; gap: 8px; min-width: 0; text-align: left; background: #fff; border: 1px solid #dbe6f5; border-radius: 12px; padding: 8px 8px; cursor: pointer; position: relative; }
.quick-tile.announce-tile { justify-content: center; text-align: center; padding-right: 28px; padding-left: 28px; }
.quick-tile.announce-tile.announce-tile-full { grid-column: 1 / -1; }
.quick-tile.announce-tile .quick-copy { align-items: center; text-align: center; width: 100%; }
.quick-tile.announce-tile .quick-title { white-space: normal; }
.quick-ico { width: 28px; height: 28px; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; }
.quick-ico.purple { background: #f3e8ff; color: #7c3aed; }
.quick-ico.amber { background: #fef3c7; color: #b45309; }
.quick-copy { display: flex; flex-direction: column; min-width: 0; }
.quick-title { font-weight: 800; font-size: 12.5px; color: #0f172a; line-height: 1.2; }
.quick-desc { font-size: 10.5px; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.quick-badge { position: absolute; top: 6px; right: 6px; }
.ann-row { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 8px; text-align: left; background: #f8fbff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 8px 10px; margin-bottom: 6px; cursor: pointer; }
.ann-row-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
@media (max-width: 370px) {
  .quick-title { font-size: 11.5px; }
  .quick-desc { display: none; }
  .hdr-staff-name { font-size: 13px; max-width: 38vw; }
}

  .shift-details-card { width: 100%; text-align: left; border: 1px solid #bfdbfe; background: #f8fbff; }
  .roster-month-pills { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 10px; }
  .month-pill { border: 1px solid #cbd5e1; background: #fff; color: #334155; border-radius: 999px; padding: 6px 14px; font-size: 13px; font-weight: 700; cursor: pointer; }
  .month-pill.active { background: #0b63d6; border-color: #0b63d6; color: #fff; }
  .duty-cal-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; width: 100%; }
  .duty-cal-dow { text-align: center; font-size: 11px; font-weight: 800; color: #475569; padding: 4px 0; }
  .duty-cal-day { min-height: 50px; min-width: 0; padding: 6px 2px; border-radius: 8px; display: flex; flex-direction: column; gap: 5px; align-items: center; justify-content: center; font-weight: 700; font-size: 13px; line-height: 1.1; background: #f1f5f9; color: #334155; }
  button.duty-cal-day { width: 100%; cursor: pointer; font: inherit; }
  .duty-cal-time { display: block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 9px; line-height: 1.1; font-weight: 600; }
  .duty-cal-day.empty { background: transparent; }
  .duty-cal-day.on-duty { background: #dbeafe; color: #1e3a8a; border: 1px solid #60a5fa; }
  .duty-cal-day.off-day { background: #f8fafc; color: #64748b; border: 1px solid #e2e8f0; }
  .duty-legend { display: flex; gap: 14px; flex-wrap: wrap; margin-top: 8px; font-size: 12px; font-weight: 700; }
  .duty-swatch { display: inline-block; width: 12px; height: 12px; border-radius: 4px; margin-right: 4px; vertical-align: -1px; }
  .duty-swatch.on-duty { background: #dbeafe; border: 1px solid #60a5fa; }
  .duty-swatch.off-day { background: #f8fafc; border: 1px solid #cbd5e1; }

  .hdr-left { display: flex; align-items: center; gap: 6px; min-width: 0; flex-wrap: wrap; }
  .hdr-shift-btns { display: flex; align-items: center; gap: 4px; flex-wrap: nowrap; }
  .hdr-shift-btn {
    border: 1px solid rgba(255,255,255,0.45);
    background: rgba(255,255,255,0.16);
    color: #fff;
    border-radius: 999px;
    padding: 3px 8px;
    font-size: 11px;
    font-weight: 700;
    cursor: pointer;
    white-space: nowrap;
  }
  .hdr-shift-btn:hover { background: rgba(255,255,255,0.28); }
  .hdr-lang-sel {
    border: 1px solid rgba(255,255,255,0.45);
    background: rgba(15,23,42,0.35);
    color: #fff;
    border-radius: 999px;
    padding: 3px 6px;
    font-size: 11px;
    font-weight: 700;
    cursor: pointer;
    max-width: 62px;
  }
  .hdr-lang-sel option { color: #0f172a; background: #fff; }
  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(15,23,42,0.55);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 14px;
    z-index: 90;
  }
  .modal-card {
    background: #fff;
    border-radius: 14px;
    padding: 16px;
    width: 100%;
    max-width: 520px;
    max-height: 85vh;
    overflow-y: auto;
    box-shadow: 0 18px 42px rgba(15,23,42,0.28);
  }
  @media (max-width: 480px) {
    .app-header-inner { flex-wrap: wrap; row-gap: 6px; padding: 8px 10px; }
    .hdr-right { gap: 4px; flex-wrap: wrap; }
    .hdr-test-btn { padding: 4px 8px; font-size: 11px; }
    .staff-chip { padding: 3px 7px; font-size: 11px; }
  }

.hdr-viewas-wrap { position: relative; }
.hdr-viewas-btn { height: 28px; padding: 0 9px; border-radius: 7px; border: 1px solid #fbbf24; background: #fffbeb; color: #92400e; font-size: 11.5px; font-weight: 800; cursor: pointer; white-space: nowrap; }
.hdr-viewas-btn:hover { background: #fef3c7; }
.viewas-backdrop { position: fixed; inset: 0; z-index: 999; background: rgba(15, 23, 42, 0.18); }
.viewas-popover { position: fixed; right: 16px; top: 58px; width: 300px; max-width: calc(100vw - 24px); max-height: 72vh; overflow-y: auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; box-shadow: 0 14px 36px rgba(15, 23, 42, 0.26); z-index: 1000; padding: 6px; box-sizing: border-box; }
@media (max-width: 768px) {
  .viewas-popover { left: 12px; right: 12px; top: 64px; width: auto; max-width: 366px; margin: 0 auto; }
}
.viewas-item { width: 100%; text-align: left; background: transparent; border: none; border-radius: 7px; padding: 7px 9px; cursor: pointer; display: flex; flex-direction: column; gap: 1px; color: #0f172a; font-size: 12.5px; }
.viewas-item:hover { background: #f1f5f9; }
.viewas-item .va-sub { font-size: 11px; color: #64748b; }
.impersonation-banner { position: sticky; top: 52px; z-index: 45; background: linear-gradient(90deg, #92400e, #b45309); color: #fff; padding: 8px 14px; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; font-size: 12.5px; font-weight: 700; box-shadow: 0 2px 8px rgba(146, 64, 14, 0.25); }
.impersonation-banner .imp-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.impersonation-banner .imp-return-btn { background: #fff; color: #92400e; border: none; border-radius: 7px; padding: 5px 11px; font-size: 12px; font-weight: 800; cursor: pointer; white-space: nowrap; }
.impersonation-banner .imp-return-btn:hover { background: #fef3c7; }
.workspace-switcher {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  background: #f8fafc;
  border-bottom: 1px solid #e2e8f0;
  overflow-x: auto;
  max-width: 100%;
  box-sizing: border-box;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
}
.workspace-switcher::-webkit-scrollbar { display: none; }
.ws-label {
  font-size: 11px;
  font-weight: 800;
  color: #64748b;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  white-space: nowrap;
  flex-shrink: 0;
}
.ws-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid #cbd5e1;
  background: #fff;
  color: #334155;
  border-radius: 999px;
  padding: 5px 11px;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}
.ws-tab:hover { background: #f1f5f9; border-color: #94a3b8; }
.ws-tab.active {
  background: #1d4ed8;
  border-color: #1d4ed8;
  color: #fff;
  box-shadow: 0 1px 4px rgba(29, 78, 216, 0.25);
}
.ws-tab.personal.active {
  background: #0f766e;
  border-color: #0f766e;
  color: #fff;
}
.ws-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 17px;
  height: 17px;
  padding: 0 5px;
  border-radius: 999px;
  background: #ef4444;
  color: #fff;
  font-size: 10.5px;
  font-weight: 800;
  line-height: 1;
}
.role-chip-group {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}
.role-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border-radius: 999px;
  border: 1px solid #cbd5e1;
  background: #fff;
  color: #334155;
  font-size: 11.5px;
  font-weight: 700;
  cursor: pointer;
  user-select: none;
}
.role-chip.selected {
  background: #dbeafe;
  border-color: #2563eb;
  color: #1e40af;
}
.role-chip input[type="checkbox"] {
  margin: 0;
  accent-color: #2563eb;
}
.role-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  color: #1e40af;
  font-size: 10.5px;
  font-weight: 700;
  white-space: nowrap;
}


/* GR-100: Admin tables become stacked, readable cards on phones/tablets (<= 768px). Desktop keeps the full table. */
@media (max-width: 768px) {
  .users-dir-wrap, .admin-card-wrap { overflow-x: visible; }
  table.users-dir-table, table.users-dir-table > tbody,
  table.admin-card-table, table.admin-card-table > tbody { display: block; width: 100%; }
  table.users-dir-table > thead, table.admin-card-table > thead { display: none; }
  table.users-dir-table > tbody, table.admin-card-table > tbody { display: flex; flex-direction: column; gap: 10px; }
  table.users-dir-table td, table.users-dir-table th,
  table.admin-card-table td, table.admin-card-table th,
  table.users-dir-table td *, table.admin-card-table td * {
    word-break: normal;
    overflow-wrap: break-word;
  }
  table.users-dir-table [data-label]::before, table.admin-card-table td::before {
    display: block;
    font-size: 10.5px;
    font-weight: 800;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: #64748b;
    margin-bottom: 3px;
    white-space: nowrap;
  }
  table.users-dir-table [data-label]::before { content: attr(data-label); }

  /* Users directory card */
  table.users-dir-table > tbody > tr.users-dir-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 10px 12px;
    width: 100%;
    box-sizing: border-box;
    border: 1px solid #dbe6f5;
    border-radius: 12px;
    background: #fff;
    padding: 12px;
    box-shadow: 0 1px 3px rgba(10, 42, 138, 0.06);
  }
  table.users-dir-table > tbody > tr.users-dir-row > td {
    display: block;
    padding: 0;
    border: 0;
    min-width: 0;
    max-width: 100%;
  }
  table.users-dir-table td.ud-code { grid-column: 1; grid-row: 1; align-self: center; font-weight: 800; font-size: 14px; color: #0f172a; white-space: nowrap; overflow-wrap: normal; word-break: keep-all; }
  table.users-dir-table td.ud-status { grid-column: 2; grid-row: 1; justify-self: end; text-align: right; align-self: center; }
  table.users-dir-table td.ud-status::before { text-align: right; }
  table.users-dir-table td.ud-name { grid-column: 1 / -1; font-size: 15px; }
  table.users-dir-table td.ud-roles { grid-column: 1 / -1; }
  table.users-dir-table td.ud-actions { grid-column: 1 / -1; padding-top: 8px; border-top: 1px dashed #e2e8f0; }
  table.users-dir-table td.ud-actions > div { gap: 8px !important; }
  table.users-dir-table td.ud-actions .btn, table.users-dir-table td.ud-roles .btn {
    min-height: 34px;
    padding: 6px 12px !important;
    font-size: 12.5px !important;
    white-space: nowrap;
    overflow-wrap: normal;
    word-break: keep-all;
  }
  table.users-dir-table > tbody > tr.users-dir-edit { display: block; width: 100%; box-sizing: border-box; margin-top: -6px; }
  table.users-dir-table > tbody > tr.users-dir-edit > td { display: block; width: 100%; box-sizing: border-box; border-radius: 10px; }
  table.users-dir-table > tbody > tr:not(.users-dir-row):not(.users-dir-edit) { display: block; }
  table.users-dir-table > tbody > tr:not(.users-dir-row):not(.users-dir-edit) > td { display: block; }

  /* Shifts Management + Inventory cards */
  table.admin-card-table > tbody > tr.admin-card-row {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px 12px;
    width: 100%;
    box-sizing: border-box;
    border: 1px solid #dbe6f5;
    border-radius: 12px;
    background: #fff;
    padding: 12px;
  }
  table.admin-card-table > tbody > tr.admin-card-row > td { display: block; padding: 0; border: 0; min-width: 0; max-width: 100%; }
  table.admin-card-table > tbody > tr:not(.admin-card-row) { display: block; }
  table.admin-card-table > tbody > tr:not(.admin-card-row) > td { display: block; }
  table.shifts-card-table td:nth-child(1)::before { content: "Code"; }
  table.shifts-card-table td:nth-child(2)::before { content: "Name"; }
  table.shifts-card-table td:nth-child(3)::before { content: "Department"; }
  table.shifts-card-table td:nth-child(4)::before { content: "Start–End"; }
  table.shifts-card-table td:nth-child(5)::before { content: "Break (min)"; }
  table.shifts-card-table td:nth-child(6)::before { content: "Overnight"; }
  table.shifts-card-table td:nth-child(7)::before { content: "Actions"; }
  table.shifts-card-table td:nth-child(1) { grid-column: 1 / 3; font-size: 14px; }
  table.shifts-card-table td:nth-child(2) { grid-column: 1 / -1; font-weight: 700; }
  table.shifts-card-table td:nth-child(3) { grid-column: 1 / -1; }
  table.shifts-card-table td:nth-child(7) { grid-column: 3; grid-row: 1; justify-self: end; }
  table.shifts-card-table td:nth-child(7)::before { text-align: right; }
  table.shifts-card-table td .btn { min-height: 32px; white-space: nowrap; }
  table.shifts-card-table td:nth-child(7) > div { justify-content: flex-end; }
  table.inventory-card-table td:nth-child(1)::before { content: "Code"; }
  table.inventory-card-table td:nth-child(2)::before { content: "Item"; }
  table.inventory-card-table td:nth-child(3)::before { content: "Reorder"; }
  table.inventory-card-table td:nth-child(4)::before { content: "Opening"; }
  table.inventory-card-table td:nth-child(5)::before { content: "Pack"; }
  table.inventory-card-table td:nth-child(6)::before { content: "Active"; }
  table.inventory-card-table td:nth-child(7)::before { content: "Del"; }
  table.inventory-card-table td:nth-child(1) { grid-column: 1 / 3; }
  table.inventory-card-table td:nth-child(2) { grid-column: 1 / -1; font-size: 14px; }
  table.inventory-card-table td:nth-child(6) { grid-column: 3; grid-row: 1; justify-self: end; text-align: right; }
  table.inventory-card-table td:nth-child(7) { grid-column: 1 / -1; }
  table.inventory-card-table td input.inp { width: 100% !important; max-width: 110px; box-sizing: border-box; min-height: 32px; }
  table.inventory-card-table td .btn { min-height: 32px; white-space: nowrap; }
}

/* M277 mobile clipping & multiline error safety */
.alert-strip, .box, .toast { overflow-wrap: anywhere; word-break: break-word; }
.alert-strip { white-space: normal; line-height: 1.4; }
@media (max-width: 480px) {
  .row-start > .btn, .row > .btn { min-height: 36px; }
  .toast { max-width: min(92vw, 420px); white-space: normal; line-height: 1.4; text-align: left; border-radius: 12px; }
}
`;
