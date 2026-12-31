# MyOA multi-user mobile test rig

This folder runs the real MyOA Hono backend and the real built web app on a local Node.js server with an isolated SQLite database. It never talks to Cloudflare production.

## One-click Windows installer

1. Double-click `test-rig/Install-MyOA-Test-Rig.bat`.
2. The installer checks for Node.js 22+, installs dependencies, builds the web app, and creates a **MyOA Test Rig** Desktop icon.
3. Double-click **MyOA Test Rig** any time to start the rig. If it is already running, the icon opens the workbench instead of starting a second copy.
4. The console prints the workbench URL for this PC and the LAN URL for other PCs and phones.

If the installer is not run as Administrator, Windows may ask to allow port `8788` through the firewall on first launch.

## Start on one Windows PC

1. Install Node.js 22 or newer, or use the one-click installer above.
2. Double-click the **MyOA Test Rig** Desktop icon, double-click `test-rig/start-test-rig.bat`, or from the repo root run `npm run test-rig`.
3. The launcher opens `http://localhost:8788/rig` for the workbench.
4. The launcher prints the LAN URL, for example `http://192.168.x.x:8788`. Other PCs and phones on the same hotel network can open that URL and sign in as unique staff.

Default listen address is `0.0.0.0:8788`. Override with `TEST_RIG_PORT` and `TEST_RIG_HOST`. Set `TEST_RIG_NO_OPEN=1` to skip opening a browser.

## Seeded staff (local only)

If `TEST_RIG_SEED_PASSWORD` is unset, the launcher uses `TestRig-Local-Only`. Change it in the environment if you want a different local password. These accounts exist only in `test-rig/.data/test-rig.sqlite`.

| Role | Mobile |
| --- | --- |
| Superuser | 0190000101 |
| Hotel Manager | 0190000102 |
| HOD Manager | 0190000103 |
| HK Supervisor | 0190000104 |
| HK Attendant | 0190000105 |
| HK Attendant 2 | 0190000108 |
| Front Office | 0190000106 |
| Maintenance | 0190000107 |

Each phone pane on the workbench uses `/slot/<id>/` so cookies stay isolated. Staff can also log in manually inside a pane.

## Other computers on the LAN

The rig is local to one host PC, and it listens on the LAN so two or more computers can test together in the same live session. Keep the host PC running, then open the printed LAN URL on each other PC or phone. Each browser has its own cookie jar, so it can log in as a different staff member while the first PC keeps its own sessions. Allow the port through Windows Firewall if the other PC cannot connect.

## Reset and snapshots

Use **Reset Test DB** on the workbench, or `POST /rig-api/reset`. To start from a SQLite `.sql` dump instead of seed data:

```
node test-rig/launch.mjs --snapshot path\to\backup.sql
```

Floor linen stores are seeded with enough clean stock for two HK attendants to start rooms, compete on top-up, and submit end-shift counts. Both HK attendants start clocked in for the current MYT date.

## Tests

```
npm run test-rig:test
npm test
```

`npm run test-rig:test` runs the original rig checks and the multi-user positive + negative suite in `test-rig/negative-suite.test.ts`. Unified `npm test` includes that command.
