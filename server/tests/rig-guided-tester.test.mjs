import assert from "node:assert/strict";
import { createUserProfile } from "../src/auth.ts";
import { openMigratedSqlite } from "../src/local-server.ts";
import worker from "../src/index.ts";
import { checkGuidedStep, listGuidedStepIds } from "../src/test-rig-guided.ts";
import { TEST_RIG_HTML, TEST_RIG_JS } from "../src/test-rig-ui.ts";

const NOW = new Date();
const results = [];

async function runTest(name, fn) {
  try {
    await fn();
    results.push({ name, pass: true });
    console.log("  [PASS] " + name);
  } catch (err) {
    results.push({ name, pass: false, error: err instanceof Error ? err.message : String(err) });
    console.error("  [FAIL] " + name + ": " + (err instanceof Error ? err.stack : err));
  }
}

function sqliteD1(sqlite) {
  const makeStmt = (sql, params = []) => {
    const bound = {
      bind: (...next) => makeStmt(sql, next),
      all: async () => {
        const stmt = sqlite.prepare(sql);
        const rows = stmt.all(...params).map((row) => ({ ...row }));
        return { success: true, results: rows, meta: { changes: 0 } };
      },
      first: async () => {
        const stmt = sqlite.prepare(sql);
        const row = stmt.get(...params);
        return row ? { ...row } : null;
      },
      run: async () => {
        const stmt = sqlite.prepare(sql);
        const res = stmt.run(...params);
        return { success: true, results: [], meta: { changes: Number(res.changes ?? 0) } };
      },
    };
    return bound;
  };
  return {
    prepare: (sql) => makeStmt(sql),
    exec: async (sql) => {
      sqlite.exec(sql);
      return { count: 0, duration: 0 };
    },
    batch: async (statements) => {
      const out = [];
      sqlite.exec("BEGIN");
      try {
        for (const stmt of statements) out.push(await stmt.run());
        sqlite.exec("COMMIT");
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
      return out;
    },
  };
}

async function fixture(enabled) {
  const opened = openMigratedSqlite(":memory:");
  const boot = {
    uid: "u-boot",
    role: "superuser",
    department: "",
    name: "Boot",
    mobile: null,
    email: null,
    staffCode: null,
    extraViewDepts: [],
    canActAsHm: false,
    canClaimOt: false,
    active: true,
    mustChangePassword: false,
    anywhere: true,
  };
  const mk = (uid, role, department, extra) =>
    createUserProfile(
      opened.db,
      boot,
      { uid, staffCode: uid, name: extra.name, mobile: extra.mobile, password: "Password!123", role, department, nickname: extra.nickname },
      NOW,
    );
  await mk("rig-su", "superuser", "", { mobile: "+60129991001", name: "Super User" });
  await mk("rig-hm", "hm", "Management", { mobile: "+60129991002", name: "Hotel Manager" });
  await mk("rig-hod", "hod", "Housekeeping", { mobile: "+60129991006", name: "HK HOD" });
  await mk("rig-hk", "staff", "Housekeeping", { mobile: "+60129991004", name: "HK Staff", nickname: "<script>alert(1)</script>" });
  const env = {
    DB: sqliteD1(opened.sqlite),
    TEST_RIG_ENABLED: enabled ? "true" : undefined,
  };
  const call = (path, init = {}) => worker.fetch(new Request("https://myoa-test.local" + path, init), env);
  const login = async (mobile) => {
    const res = await call("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mobile, password: "Password!123" }),
    });
    const body = await res.json();
    return { res, token: body.token || "" };
  };
  return { ...opened, env, call, login };
}

async function insertAudit(db, action, entityType, entityId) {
  const id = "aud-" + action + "-" + entityId + "-" + Math.random().toString(16).slice(2);
  await db.run(
    `INSERT INTO audit_log (id, at, actor_id, actor_role, action, entity_type, entity_id, details_json, prev_hash, entry_hash)
     VALUES (?, ?, 'rig-hm', 'hm', ?, ?, ?, '{}', 'prev', ?)`,
    [id, NOW.toISOString(), action, entityType, entityId, id],
  );
}

await runTest("every guided step queries a freshly migrated sqlite database without SQL errors", async () => {
  const opened = openMigratedSqlite(":memory:");
  const ids = listGuidedStepIds();
  assert.ok(ids.length >= 70, "expected a comprehensive guided catalog");
  assert.equal(ids[0], "M1.1");
  assert.ok(ids.includes("M7.18"));
  for (let moduleNumber = 1; moduleNumber <= 7; moduleNumber += 1) {
    assert.ok(ids.some((id) => id.startsWith("M" + moduleNumber + ".")), "missing module " + moduleNumber);
  }
  for (const step of ids) {
    const checked = await checkGuidedStep(opened.db, step, NOW);
    assert.equal(checked.ok, true, step);
    assert.equal(checked.step, step);
    assert.equal(typeof checked.verified, "boolean", step);
    assert.equal(typeof checked.summary, "string", step);
    assert.ok(checked.summary.length > 0, step);
    assert.equal(typeof checked.details, "object", step);
    assert.equal(typeof checked.checkedAt, "string", step);
  }
});

await runTest("inserting live rows flips matching guided steps from waiting to verified", async () => {
  const f = await fixture(true);
  const hm = await f.login("+60129991002");
  const auth = { authorization: "Bearer " + hm.token };
  const stamp = NOW.toISOString();
  const today = stamp.slice(0, 10);

  const beforeClock = await f.call("/rig-api/check-step?step=M3.2", { headers: auth });
  assert.equal(beforeClock.status, 200);
  const beforeClockBody = await beforeClock.json();
  assert.equal(beforeClockBody.verified, false);

  await f.db.run(
    `INSERT INTO attendance_daily_ledger
      (id, tenant_id, uid, work_date, day_type, shift_code, shift_start, shift_end, break_minutes, clock_in_at, clock_in_time, clock_in_flags, clock_out_flags, created_at, updated_at)
     VALUES (?, 'myciti', 'rig-hk', ?, 'W', 'HK-AM', '09:00', '17:00', 60, ?, '09:05', '[]', '[]', ?, ?)`,
    ["ledger-guided-hk", today, stamp, stamp, stamp],
  );
  const afterClock = await f.call("/rig-api/check-step?step=M3.2", { headers: auth });
  const afterClockBody = await afterClock.json();
  assert.equal(afterClockBody.verified, true);
  assert.match(afterClockBody.summary, /clock-in/);

  const beforeOt = await (await f.call("/rig-api/check-step?step=M4.1", { headers: auth })).json();
  assert.equal(beforeOt.verified, false);
  await f.db.run(
    `INSERT INTO ot_requests
      (id, tenant_id, uid, department, work_date, day_type, start_time, end_time, requested_minutes, multiplier, source, is_emergency, status, created_by, reason, created_at, updated_at)
     VALUES (?, 'myciti', 'rig-hk', 'Housekeeping', ?, 'W', '18:00', '20:00', 120, 1.5, 'staff', 0, 'pending_hod', 'rig-hk', 'standard', ?, ?)`,
    ["ot-guided-1", today, stamp, stamp],
  );
  const afterOt = await (await f.call("/rig-api/check-step?step=M4.1", { headers: auth })).json();
  assert.equal(afterOt.verified, true);
  assert.match(afterOt.summary, /standard OT/);

  const beforeLeave = await (await f.call("/rig-api/check-step?step=M5.1", { headers: auth })).json();
  assert.equal(beforeLeave.verified, false);
  await f.db.run(
    `INSERT INTO leave_requests
      (id, tenant_id, uid, department, leave_type, start_date, end_date, days, status, reason, created_at, updated_at)
     VALUES (?, 'myciti', 'rig-hk', 'Housekeeping', 'AL', ?, ?, 1, 'pending_hod', 'family', ?, ?)`,
    ["leave-guided-1", today, today, stamp, stamp],
  );
  const afterLeave = await (await f.call("/rig-api/check-step?step=M5.1", { headers: auth })).json();
  assert.equal(afterLeave.verified, true);
  assert.match(afterLeave.summary, /leave requests/);

  const beforeShift = await (await f.call("/rig-api/check-step?step=M2.1", { headers: auth })).json();
  assert.equal(beforeShift.verified, false);
  await f.db.run(
    `INSERT INTO shifts (tenant_id, code, name, department, start_time, end_time, break_minutes, overnight, active, created_at, updated_at)
     VALUES ('myciti', 'HK-AM', 'HK Morning', 'Housekeeping', '09:00', '17:00', 60, 0, 1, ?, ?)`,
    [stamp, stamp],
  );
  await f.db.run(
    `INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES ('shift_extras', ?, 'rig-hm', ?)`,
    [JSON.stringify({ "HK-AM": { halfDay: true, nightAllowance: false, color: "#dbeafe" } }), stamp],
  );
  const afterShift = await (await f.call("/rig-api/check-step?step=M2.1", { headers: auth })).json();
  assert.equal(afterShift.verified, true);
  assert.match(afterShift.summary, /shift/);

  const beforeRoster = await (await f.call("/rig-api/check-step?step=M2.5", { headers: auth })).json();
  assert.equal(beforeRoster.verified, false);
  await f.db.run(
    `INSERT INTO rosters (id, tenant_id, uid, year_month, department, status, draft_days_json, published_days_json, created_at, updated_at)
     VALUES ('roster-guided-1', 'myciti', 'rig-hk', '2027-01', 'Housekeeping', 'draft', ?, '{}', ?, ?)`,
    [JSON.stringify({ "2027-01-05": { shiftCode: "HK-AM", dayType: "W" } }), stamp, stamp],
  );
  const afterRoster = await (await f.call("/rig-api/check-step?step=M2.5", { headers: auth })).json();
  assert.equal(afterRoster.verified, true);
  assert.match(afterRoster.summary, /override/);
});

await runTest("check-step stays hidden when the rig is off, rejects anonymous callers, and rejects unknown steps", async () => {
  const disabled = await fixture(false);
  const hidden = await disabled.call("/rig-api/check-step?step=M1.1");
  assert.equal(hidden.status, 404);
  const hiddenCatalog = await disabled.call("/rig-api/guided-steps");
  assert.equal(hiddenCatalog.status, 404);

  const enabled = await fixture(true);
  const anon = await enabled.call("/rig-api/check-step?step=M1.1");
  assert.equal(anon.status, 401);
  const hm = await enabled.login("+60129991002");
  const unknown = await enabled.call("/rig-api/check-step?step=M9.9", { headers: { authorization: "Bearer " + hm.token } });
  assert.equal(unknown.status, 400);
  const missing = await enabled.call("/rig-api/check-step", { headers: { authorization: "Bearer " + hm.token } });
  assert.equal(missing.status, 400);

  const staff = await enabled.login("+60129991004");
  const denied = await enabled.call("/rig-api/check-step?step=M1.1", { headers: { authorization: "Bearer " + staff.token } });
  assert.equal(denied.status, 403);
});

await runTest("authenticated check-step covers every catalog id over HTTP", async () => {
  const f = await fixture(true);
  const hm = await f.login("+60129991002");
  const catalog = await f.call("/rig-api/guided-steps", { headers: { authorization: "Bearer " + hm.token } });
  assert.equal(catalog.status, 200);
  const catalogBody = await catalog.json();
  assert.equal(catalogBody.ok, true);
  assert.equal(catalogBody.steps.length, listGuidedStepIds().length);
  for (const step of listGuidedStepIds()) {
    const res = await f.call("/rig-api/check-step?step=" + encodeURIComponent(step), { headers: { authorization: "Bearer " + hm.token } });
    assert.equal(res.status, 200, step);
    const body = await res.json();
    assert.equal(body.ok, true, step);
    assert.equal(body.step, step);
    assert.equal(typeof body.verified, "boolean", step);
    assert.equal(typeof body.summary, "string", step);
  }
});

await runTest("rig HTML and JS expose the Guided Test tab without XSS sinks", async () => {
  const f = await fixture(true);
  const html = await f.call("/rig");
  assert.equal(html.status, 200);
  const htmlText = await html.text();
  assert.equal(htmlText, TEST_RIG_HTML);
  assert.match(htmlText, /Guided Test/);
  assert.match(htmlText, /Module 1/);
  assert.match(htmlText, /Module 2/);
  assert.match(htmlText, /Module 3/);
  assert.match(htmlText, /Module 4/);
  assert.match(htmlText, /Module 5/);
  assert.match(htmlText, /Module 6/);
  assert.match(htmlText, /Module 7/);
  assert.match(htmlText, /Load Roles/);
  assert.match(htmlText, /Check DB/);
  assert.match(htmlText, /Copy Failed Steps/);
  assert.match(htmlText, /Check All DB/);
  assert.match(htmlText, /Reset Checklist/);
  assert.match(htmlText, /calc\(\(100% - 24px\) \/ 3\)/);
  assert.match(htmlText, /390/);
  assert.match(htmlText, /844/);
  const js = await f.call("/rig/rig.js");
  assert.equal(js.status, 200);
  const source = await js.text();
  assert.equal(source, TEST_RIG_JS);
  assert.equal(source.includes("innerHTML"), false);
  assert.match(source, /textContent/);
  assert.match(source, /\/rig-api\/check-step\?step=/);
  assert.match(source, /myoa_rig_guided_checklist/);
  assert.match(source, /Load Roles/);
  assert.match(source, /Copy Failed Steps/);
  assert.match(source, /DB Verified/);
  assert.match(source, /Waiting/);
  assert.equal(source.includes("<script>alert(1)</script>"), false);
});

await runTest("audit and settings inserts flip remaining representative steps", async () => {
  const f = await fixture(true);
  const hm = await f.login("+60129991002");
  const auth = { authorization: "Bearer " + hm.token };
  await insertAudit(f.db, "user.create", "user", "rig-new");
  const created = await (await f.call("/rig-api/check-step?step=M1.3", { headers: auth })).json();
  assert.equal(created.verified, true);
  await f.db.run(
    `INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES ('late_grace_minutes', '10', 'rig-hm', ?)`,
    [NOW.toISOString()],
  );
  const grace = await (await f.call("/rig-api/check-step?step=M7.12", { headers: auth })).json();
  assert.equal(grace.verified, true);
  assert.match(grace.summary, /late_grace_minutes/);
});

const failed = results.filter((r) => !r.pass);
console.log("TOTAL " + results.length + " PASS " + (results.length - failed.length) + " FAIL " + failed.length);
if (failed.length) process.exit(1);
