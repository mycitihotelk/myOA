export const TEST_RIG_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>MyOA Cloudflare Test Rig</title>
  <style>
    :root { --pri:#1d78f2; --ink:#0b1730; --mut:#475569; --line:#cfe0f7; --bg:#e8eef7; --card:#fff; --danger:#b91c1c; }
    * { box-sizing: border-box; }
    html, body { margin: 0; min-height: 100%; }
    body { font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: var(--bg); color: var(--ink); }
    .topbar { display: flex; justify-content: space-between; gap: 16px; align-items: center; padding: 14px 18px; background: #0f172a; color: #e2e8f0; flex-wrap: wrap; }
    .topbar h1 { margin: 0; font-size: 20px; }
    .sub { margin: 4px 0 0; color: #94a3b8; font-size: 13px; }
    .clockbar { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; padding: 10px 18px; background: #1e293b; color: #e2e8f0; }
    .clockbar strong { font-size: 18px; }
    .badge { background: #0ea5e9; color: #082f49; border-radius: 999px; padding: 2px 10px; font-weight: 700; }
    button { border: 0; background: var(--pri); color: white; border-radius: 8px; padding: 8px 12px; cursor: pointer; font-weight: 600; }
    button.ghost { background: #334155; }
    button.danger { background: var(--danger); }
    input, select { border: 1px solid var(--line); border-radius: 8px; padding: 8px; }
    .layout { display: grid; grid-template-columns: minmax(0, 1fr) minmax(280px, 360px); gap: 12px; padding: 12px; }
    .phones-pane, .monitor, .gate { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 12px; min-width: 0; }
    .toolbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 10px; }
    .phone-thumbs { display: flex; gap: 8px; align-items: stretch; flex-wrap: nowrap; flex: 1 1 240px; min-width: 0; overflow-x: auto; }
    #add-phone-staff { min-width: 180px; max-width: 280px; }
    .phone-thumb { display: flex; gap: 8px; align-items: center; background: #1e293b; color: #e2e8f0; border: 1px solid #334155; border-radius: 10px; padding: 6px 8px; cursor: pointer; max-width: 220px; }
    .phone-thumb.active { border-color: var(--pri); background: #0f172a; }
    .phone-thumb-preview { width: 28px; height: 48px; border-radius: 6px; background: var(--bg); border: 1px solid var(--line); flex: 0 0 auto; }
    .phone-thumb-meta { min-width: 0; flex: 1 1 auto; }
    .phone-thumb-slot { font-size: 11px; color: #94a3b8; }
    .phone-thumb-name { font-weight: 700; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .phone-thumb-role { font-size: 11px; color: #94a3b8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .phone-thumb-remove { background: var(--danger); padding: 2px 7px; border-radius: 6px; flex: 0 0 auto; }
    .phone-grid { display: flex; gap: 12px; position: relative; overflow: hidden; padding-bottom: 8px; min-width: 0; }
    .phone { width: calc((100% - 24px) / 3); max-width: 390px; flex: 1 1 0; min-width: 0; border: 1px solid var(--line); border-radius: 16px; overflow: hidden; background: #0f172a; }
    .phone-active[data-stage="0"] { order: 0; }
    .phone-active[data-stage="1"] { order: 1; }
    .phone-active[data-stage="2"] { order: 2; }
    .phone-parked { position: absolute; left: -12000px; top: 0; width: 390px; max-width: 390px; flex: 0 0 390px; visibility: hidden; pointer-events: none; order: 9; }
    .phone-head { display: flex; flex-direction: column; gap: 6px; align-items: stretch; padding: 8px; background: #1e293b; color: #e2e8f0; min-width: 0; }
    .phone-head-row { display: flex; gap: 6px; align-items: center; justify-content: space-between; min-width: 0; }
    .phone-head-actions { display: flex; gap: 6px; align-items: center; flex: 0 0 auto; }
    .phone-head strong { flex: 0 0 auto; }
    .phone-head select { width: 100%; min-width: 0; }
    .phone-head button { flex: 0 0 auto; padding: 4px 8px; font-size: 12px; }
    .phone-viewport { width: 100%; overflow: hidden; position: relative; }
    .phone iframe { width: 390px; height: 844px; border: 0; background: white; display: block; transform-origin: top left; }
    .tabs { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 8px; }
    .tab { background: #e2e8f0; color: #0f172a; }
    .tab.active { background: var(--pri); color: white; }
    .tab-panel { display: none; max-height: 80vh; overflow: auto; overflow-wrap: anywhere; word-break: break-word; }
    .tab-panel.active { display: block; }
    .monitor { overflow-wrap: anywhere; word-break: break-word; }
    .feed { list-style: none; padding: 0; margin: 0; overflow-wrap: anywhere; word-break: break-word; }
    .feed li { border-bottom: 1px solid var(--line); padding: 8px 0; overflow-wrap: anywhere; word-break: break-word; }
    .feed li div, .feed li ul, .feed li ul li { overflow-wrap: anywhere; word-break: break-word; }
    .muted { color: var(--mut); }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { border-bottom: 1px solid var(--line); text-align: left; padding: 4px; vertical-align: top; }
    .hidden { display: none; }
    .error { color: var(--danger); }
    .guided-progress { font-weight: 700; }
    .guided-modules { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 8px; }
    .guided-step { border: 1px solid var(--line); border-radius: 8px; padding: 8px; margin-bottom: 8px; background: var(--card); }
    .guided-step h3 { margin: 0 0 6px; font-size: 14px; }
    .guided-actions { display: flex; gap: 6px; flex-wrap: wrap; margin: 6px 0; }
    .guided-note { width: 100%; margin-top: 6px; }
    .guided-wait { background: #e2e8f0; color: #0f172a; }
    .guided-pass { outline: 2px solid var(--pri); }
    .guided-fail { outline: 2px solid var(--danger); }
    .guided-module { background: #e2e8f0; color: #0f172a; }
    .guided-module.active { background: var(--pri); color: white; }
    @media (max-width: 1100px) { .layout { grid-template-columns: 1fr; } }
  </style>
</head>
<body>
  <header class="topbar">
    <div>
      <h1>MyOA Cloudflare Test Rig</h1>
      <p class="sub">Live myoa-test workbench with isolated mobile slots and a shared simulated clock</p>
    </div>
    <form id="login-form" class="toolbar">
      <input id="login-mobile" name="mobile" placeholder="Manager mobile" autocomplete="username" />
      <input id="login-password" name="password" type="password" placeholder="Password" autocomplete="current-password" />
      <button type="submit">Sign in</button>
      <button type="button" id="logout-btn" class="ghost">Sign out</button>
    </form>
  </header>
  <div id="gate" class="gate">
    <p>Sign in as Hotel Manager, Admin, or Superuser to open the workbench. Staff on phones and remote PCs can still use the main app URL.</p>
    <p id="gate-error" class="error"></p>
  </div>
  <div id="workbench" class="hidden">
    <div class="clockbar">
      <strong id="clock-display">…</strong>
      <span id="clock-offset" class="badge">live</span>
      <button type="button" data-advance="30">+30 min</button>
      <button type="button" data-advance="60">+1 hr</button>
      <button type="button" data-advance="480">+8 hr</button>
      <button type="button" id="clock-reset" class="ghost">Reset to Now</button>
      <button type="button" id="clear-feed" class="ghost">Clear feed</button>
      <button type="button" id="reset-ops" class="danger">Reset ops</button>
    </div>
    <main class="layout">
      <section class="phones-pane">
        <div class="toolbar">
          <button type="button" id="add-phone">+ Add Phone</button>
          <select id="add-phone-staff"><option value="">Manual login</option></select>
          <div id="phone-thumbs" class="phone-thumbs hidden"></div>
          <span id="phone-count" class="muted"></span>
        </div>
        <div id="phone-grid" class="phone-grid"></div>
      </section>
      <aside class="monitor">
        <div class="tabs">
          <button type="button" class="tab active" data-tab="feed">What Just Happened</button>
          <button type="button" class="tab" data-tab="inventory">Inventory</button>
          <button type="button" class="tab" data-tab="workflows">Workflows</button>
          <button type="button" class="tab" data-tab="onduty">On Duty</button>
          <button type="button" class="tab" data-tab="guided">Guided Test</button>
        </div>
        <div id="tab-feed" class="tab-panel active"><ol id="feed-list" class="feed"></ol></div>
        <div id="tab-inventory" class="tab-panel"><div id="inventory-view"></div></div>
        <div id="tab-workflows" class="tab-panel"><div id="workflow-view"></div></div>
        <div id="tab-onduty" class="tab-panel"><div id="onduty-view"></div></div>
        <div id="tab-guided" class="tab-panel">
          <div class="toolbar">
            <span id="guided-progress" class="guided-progress">0/0</span>
            <button type="button" id="guided-load-roles">Load Roles</button>
            <button type="button" id="guided-check-all">Check All DB</button>
            <button type="button" id="guided-copy-failed" class="ghost">Copy Failed Steps</button>
            <button type="button" id="guided-reset" class="ghost">Reset Checklist</button>
          </div>
          <div class="guided-modules">
            <button type="button" class="guided-module active" data-module="1">Module 1 Login <span data-module-count="1">0/0</span></button>
            <button type="button" class="guided-module" data-module="2">Module 2 Shifts <span data-module-count="2">0/0</span></button>
            <button type="button" class="guided-module" data-module="3">Module 3 Clock <span data-module-count="3">0/0</span></button>
            <button type="button" class="guided-module" data-module="4">Module 4 OT <span data-module-count="4">0/0</span></button>
            <button type="button" class="guided-module" data-module="5">Module 5 Leave <span data-module-count="5">0/0</span></button>
            <button type="button" class="guided-module" data-module="6">Module 6 Housekeeping <span data-module-count="6">0/0</span></button>
            <button type="button" class="guided-module" data-module="7">Module 7 Reports <span data-module-count="7">0/0</span></button>
          </div>
          <p class="muted">Each step has a Check DB button that reads myoa-test-db live. Pass and Fail stay on this browser.</p>
          <div id="guided-steps"></div>
        </div>
      </aside>
    </main>
  </div>
  <script src="/rig/rig.js"></script>
</body>
</html>`;

export const TEST_RIG_JS = `const gate = document.getElementById("gate");
const workbench = document.getElementById("workbench");
const gateError = document.getElementById("gate-error");
const phoneGrid = document.getElementById("phone-grid");
const phoneThumbs = document.getElementById("phone-thumbs");
const feedList = document.getElementById("feed-list");
const inventoryView = document.getElementById("inventory-view");
const workflowView = document.getElementById("workflow-view");
const ondutyView = document.getElementById("onduty-view");
const phoneCount = document.getElementById("phone-count");
const clockDisplay = document.getElementById("clock-display");
const clockOffset = document.getElementById("clock-offset");

let staff = [];
let nextSlot = 1;
const rigTabId = readRigTabId();
let lastEventId = 0;
let feedItems = [];
let addingPhone = false;
let lastStaffSignature = "";
let lastThumbSignature = "";
const phones = [];
const activeSlots = [];
const ACTIVE_SLOT_LIMIT = 3;

function randomRigTabId() {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let id = "";
  for (const b of bytes) id += alphabet[b % alphabet.length];
  return id;
}

function readRigTabId() {
  try {
    const existing = sessionStorage.getItem("myoa_rig_tab_id");
    if (existing && /^[A-Za-z0-9]{6}$/.test(existing)) return existing;
    if (existing) console.error("rig_tab_id_invalid", existing, "stored tab id is not 6 alphanumeric characters");
  } catch (err) {
    console.error("rig_tab_id_read_failed", err instanceof Error ? err.message : String(err));
  }
  const created = randomRigTabId();
  try {
    sessionStorage.setItem("myoa_rig_tab_id", created);
  } catch (err) {
    console.error("rig_tab_id_write_failed", err instanceof Error ? err.message : String(err));
  }
  return created;
}

function makeSlotId(tabId, slotNumber) {
  return tabId + "-" + slotNumber;
}

function slotLabel(phone) {
  return "Slot " + phone.slotNumber;
}

function el(tag, attrs, text) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "className") node.className = v;
      else node.setAttribute(k, v);
    }
  }
  if (text !== undefined) node.textContent = String(text);
  return node;
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function stockText(stock) {
  const entries = Object.entries(stock || {}).filter(([, n]) => Number(n) !== 0);
  if (!entries.length) return "none";
  return entries.map(([k, v]) => k + " " + v).join(", ");
}

function formatFeedTimeMyt(iso) {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return String(iso);
  const shifted = new Date(ms + 8 * 3600 * 1000);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const day = String(shifted.getUTCDate());
  const month = months[shifted.getUTCMonth()] || "";
  const hh = String(shifted.getUTCHours()).padStart(2, "0");
  const mm = String(shifted.getUTCMinutes()).padStart(2, "0");
  const ss = String(shifted.getUTCSeconds()).padStart(2, "0");
  return day + " " + month + ", " + hh + ":" + mm + ":" + ss + " MYT";
}

function staffByUid(uid) {
  return staff.find((s) => s.uid === uid) || null;
}

function phoneIdentity(phone) {
  const uid = phone.uid || (phone.select && phone.select.value) || "";
  const person = uid ? staffByUid(uid) : null;
  if (!person) return { name: "Not signed in", roleLine: "" };
  const nick = String(person.nickname || "").trim();
  const full = String(person.name || "").trim();
  return {
    name: nick || full || "Not signed in",
    roleLine: [person.role, person.department].filter(Boolean).join(" · "),
  };
}

function renderInventory(snapshot) {
  clear(inventoryView);
  if (!snapshot) {
    inventoryView.appendChild(el("p", { className: "muted" }, "No inventory snapshot yet."));
    return;
  }
  const stores = [snapshot.mainStore, ...(snapshot.floorStores || [])];
  for (const store of stores) {
    inventoryView.appendChild(el("h2", null, store.name || "Store"));
    const table = el("table");
    const body = el("tbody");
    const rows = [
      ["Clean", stockText(store.clean)],
      ["Dirty", stockText(store.dirty)],
      ["Stained", stockText(store.stained)],
      ["Top-up duties", (store.topUpDuties || []).map((d) => (d.assignedTo || "") + " · " + (d.status || "")).join("; ") || "none"],
    ];
    for (const [label, value] of rows) {
      const tr = el("tr");
      tr.appendChild(el("th", null, label));
      tr.appendChild(el("td", null, value));
      body.appendChild(tr);
    }
    table.appendChild(body);
    inventoryView.appendChild(table);
  }
}

function addTable(parent, title, headers, rows) {
  parent.appendChild(el("h2", null, title));
  const table = el("table");
  if (headers) {
    const thead = el("thead");
    const tr = el("tr");
    for (const h of headers) tr.appendChild(el("th", null, h));
    thead.appendChild(tr);
    table.appendChild(thead);
  }
  const tbody = el("tbody");
  if (!rows.length) {
    const tr = el("tr");
    const td = el("td", { colspan: String((headers || ["x"]).length) }, "None");
    tr.appendChild(td);
    tbody.appendChild(tr);
  } else {
    for (const row of rows) {
      const tr = el("tr");
      for (const cell of row) tr.appendChild(el("td", null, cell));
      tbody.appendChild(tr);
    }
  }
  table.appendChild(tbody);
  parent.appendChild(table);
}

function renderWorkflows(snapshot) {
  clear(workflowView);
  if (!snapshot) {
    workflowView.appendChild(el("p", { className: "muted" }, "No workflow snapshot yet."));
    return;
  }
  addTable(workflowView, "Rooms", ["Room", "Floor", "Occupancy", "Clean", "Inspect"], (snapshot.rooms || []).map((r) => [r.roomNumber, "F" + r.floor, r.occupancy, r.cleanliness, r.inspection]));
  addTable(workflowView, "Cleaning queue", ["Room", "Kind", "Code"], (snapshot.cleaningQueue || []).map((q) => [q.room, q.kind, q.code]));
  addTable(workflowView, "Maintenance", ["Ticket", "Status"], (snapshot.maintenance || []).map((p) => [p.label, p.status]));
  addTable(workflowView, "Guest requests", ["Request", "Status"], (snapshot.guestRequests || []).map((p) => [p.label, p.status]));
  addTable(workflowView, "Staff requests", ["Request", "Status"], (snapshot.staffRequests || []).map((p) => [p.label, p.status]));
}

function renderOnDuty(snapshot) {
  clear(ondutyView);
  addTable(ondutyView, "On Duty", ["Name", "Role", "Department", "In"], ((snapshot && snapshot.clockIns) || []).map((c) => [c.name, c.role, c.department, c.clockInTime]));
}

function renderFeed(items) {
  clear(feedList);
  const rows = [...(items || [])].reverse();
  if (!rows.length) {
    feedList.appendChild(el("li", { className: "muted" }, "Waiting for the first staff action."));
    return;
  }
  for (const item of rows) {
    const li = el("li");
    li.appendChild(el("div", { className: "muted" }, formatFeedTimeMyt(item.simulatedAt || item.at || "") + (item.slotId ? " · slot " + item.slotId : "") + " · HTTP " + item.status));
    li.appendChild(el("div", null, (item.actorNickname || item.actorName || "Anonymous") + " · " + (item.actorRole || "unknown") + " · " + item.method + " " + item.path));
    li.appendChild(el("div", null, item.summary || ""));
    const ul = el("ul");
    for (const change of item.changes || []) ul.appendChild(el("li", null, change));
    li.appendChild(ul);
    feedList.appendChild(li);
  }
}

function applyClock(clock) {
  if (!clock) return;
  clockDisplay.textContent = clock.mytDisplay || clock.simulatedNowIso || "";
  clockOffset.textContent = clock.offsetBadge || "live";
}

function applyState(state) {
  if (!state) return;
  applyClock(state.clock);
  renderInventory(state.inventory);
  renderWorkflows(state.workflows);
  renderOnDuty(state.workflows);
  if (state.incremental) {
    const seen = new Set(feedItems.map((item) => item.id));
    for (const item of state.feed || []) {
      if (!seen.has(item.id)) feedItems.push(item);
    }
  } else {
    feedItems = [...(state.feed || [])];
  }
  renderFeed(feedItems);
  if (typeof state.lastEventId === "number") lastEventId = state.lastEventId;
}

function staffSignature(list) {
  return (list || []).map((s) => [s.uid, s.nickname, s.name, s.role, s.department].map((v) => String(v || "")).join("|")).join(";");
}

function sortedStaff() {
  return [...staff].sort((a, b) => {
    const left = String(a.nickname || a.name || "");
    const right = String(b.nickname || b.name || "");
    const byNick = left.localeCompare(right);
    if (byNick) return byNick;
    return String(a.name || "").localeCompare(String(b.name || ""));
  });
}

function staffOptions(select) {
  clear(select);
  select.appendChild(el("option", { value: "" }, "Manual login"));
  for (const s of sortedStaff()) {
    select.appendChild(el("option", { value: s.uid }, (s.nickname || s.name) + " · " + s.role + " · " + (s.department || "")));
  }
}

function rebuildStaffSelect(select, signature) {
  if (!select) {
    console.error("rig_staff_select_missing", "staff select node is missing");
    return;
  }
  if (document.activeElement === select) {
    console.error("rig_staff_select_skipped", select.id || "slot-select", "select is focused");
    return;
  }
  if (select.dataset.staffSig === signature && lastStaffSignature === signature) {
    console.error("rig_staff_select_skipped", select.id || "slot-select", "staff signature unchanged");
    return;
  }
  if (select.dataset.staffSig === signature) {
    console.error("rig_staff_select_skipped", select.id || "slot-select", "select signature already matches current staff");
    return;
  }
  const current = select.value;
  staffOptions(select);
  if (current && Array.from(select.options).some((o) => o.value === current)) select.value = current;
  else select.value = "";
  select.dataset.staffSig = signature;
}

function findPhone(slotId) {
  return phones.find((p) => p.slotId === slotId) || null;
}

function fillActiveSlots() {
  for (const phone of phones) {
    if (activeSlots.length >= ACTIVE_SLOT_LIMIT) break;
    if (!activeSlots.includes(phone.slotId)) activeSlots.push(phone.slotId);
  }
}

function parkedPhones() {
  return phones.filter((phone) => !activeSlots.includes(phone.slotId));
}

function thumbSignature() {
  return parkedPhones().map((phone) => {
    const identity = phoneIdentity(phone);
    return [phone.slotId, identity.name, identity.roleLine].join("|");
  }).join(";") + "#n=" + phones.length + "#a=" + activeSlots.join(",");
}

function renderThumbs() {
  const parked = parkedPhones();
  if (phones.length <= ACTIVE_SLOT_LIMIT || !parked.length) {
    if (phoneThumbs.childNodes.length || !phoneThumbs.classList.contains("hidden") || lastThumbSignature) {
      clear(phoneThumbs);
      phoneThumbs.classList.add("hidden");
      lastThumbSignature = "";
    } else {
      console.error("rig_thumbs_skipped", "no parked phones to render");
    }
    return;
  }
  const signature = thumbSignature();
  if (signature === lastThumbSignature && phoneThumbs.childNodes.length === parked.length) {
    console.error("rig_thumbs_skipped", "thumbnail signature unchanged");
    phoneThumbs.classList.remove("hidden");
    return;
  }
  lastThumbSignature = signature;
  clear(phoneThumbs);
  phoneThumbs.classList.remove("hidden");
  for (const phone of parked) {
    const identity = phoneIdentity(phone);
    const thumb = el("div", {
      className: "phone-thumb",
      "data-slot-id": phone.slotId,
      "data-active": "false",
      role: "button",
      tabindex: "0",
    });
    thumb.appendChild(el("div", { className: "phone-thumb-preview" }));
    const meta = el("div", { className: "phone-thumb-meta" });
    meta.appendChild(el("div", { className: "phone-thumb-slot" }, slotLabel(phone)));
    meta.appendChild(el("div", { className: "phone-thumb-name" }, identity.name));
    meta.appendChild(el("div", { className: "phone-thumb-role" }, identity.roleLine || "No role"));
    thumb.appendChild(meta);
    const remove = el("button", { type: "button", className: "phone-thumb-remove", "data-slot-id": phone.slotId }, "×");
    remove.addEventListener("click", (event) => {
      event.stopPropagation();
      removePhone(phone.slotId);
    });
    thumb.appendChild(remove);
    thumb.addEventListener("click", () => activateSlot(phone.slotId));
    thumb.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        activateSlot(phone.slotId);
      }
    });
    phoneThumbs.appendChild(thumb);
  }
}

function scalePhoneViewport(phone) {
  const viewport = phone.el.querySelector(".phone-viewport");
  const iframe = phone.iframe;
  if (!viewport || !iframe) {
    console.error("rig_phone_scale_skipped", phone.slotId, "viewport or iframe missing");
    return;
  }
  const viewportWidth = viewport.clientWidth;
  if (!viewportWidth) {
    console.error("rig_phone_scale_skipped", phone.slotId, "viewport width is 0");
    return;
  }
  const scale = Math.min(1, viewportWidth / 390);
  iframe.style.transform = "scale(" + scale + ")";
  viewport.style.height = Math.round(844 * scale) + "px";
}

function scalePhoneViewports() {
  if (!phones.length) {
    console.error("rig_phone_scale_skipped", "no phones to scale");
    return;
  }
  for (const phone of phones) scalePhoneViewport(phone);
}

function layoutPhones() {
  for (const phone of phones) {
    const stage = activeSlots.indexOf(phone.slotId);
    if (stage >= 0) {
      phone.el.classList.add("phone-active");
      phone.el.classList.remove("phone-parked");
      phone.el.setAttribute("data-stage", String(stage));
    } else {
      phone.el.classList.add("phone-parked");
      phone.el.classList.remove("phone-active");
      phone.el.removeAttribute("data-stage");
    }
  }
  phoneCount.textContent = phones.length + " phones";
  renderThumbs();
  scalePhoneViewports();
}

function activateSlot(slotId) {
  const phone = findPhone(slotId);
  if (!phone) {
    console.error("rig_activate_missing", slotId);
    return;
  }
  if (activeSlots.includes(slotId)) {
    console.error("rig_activate_skipped", slotId, "already on the active stage");
    return;
  }
  if (activeSlots.length < ACTIVE_SLOT_LIMIT) {
    activeSlots.push(slotId);
  } else {
    activeSlots[ACTIVE_SLOT_LIMIT - 1] = slotId;
  }
  layoutPhones();
}

function removePhone(slotId) {
  const phone = findPhone(slotId);
  if (!phone) {
    console.error("rig_remove_missing", slotId);
    return;
  }
  const viewport = phone.el.querySelector(".phone-viewport");
  if (viewport && phoneViewportObserver) phoneViewportObserver.unobserve(viewport);
  else if (!viewport) console.error("rig_phone_unobserve_skipped", slotId, "viewport missing");
  else console.error("rig_phone_unobserve_skipped", slotId, "ResizeObserver is unavailable");
  phone.el.remove();
  const idx = phones.findIndex((p) => p.slotId === slotId);
  if (idx >= 0) phones.splice(idx, 1);
  const activeIdx = activeSlots.indexOf(slotId);
  if (activeIdx >= 0) activeSlots.splice(activeIdx, 1);
  fillActiveSlots();
  layoutPhones();
}

function refreshStaffSelects() {
  const signature = staffSignature(staff);
  const addSelect = document.getElementById("add-phone-staff");
  rebuildStaffSelect(addSelect, signature);
  for (const phone of phones) {
    rebuildStaffSelect(phone.select, signature);
  }
  lastStaffSignature = signature;
  renderThumbs();
}

async function refreshPhoneIdentity(phone) {
  const res = await fetch("/slot/" + phone.slotId + "/api/auth/me", { credentials: "include" });
  if (res.status === 401) {
    phone.uid = "";
    return;
  }
  if (!res.ok) {
    console.error("rig_slot_me_failed", phone.slotId, res.status);
    return;
  }
  const body = await res.json().catch((err) => {
    console.error("rig_slot_me_json_failed", phone.slotId, err instanceof Error ? err.message : String(err));
    return null;
  });
  if (!body) return;
  const user = body.user || body;
  phone.uid = user && user.uid ? String(user.uid) : "";
  if (phone.uid && phone.select && Array.from(phone.select.options).some((o) => o.value === phone.uid)) {
    phone.select.value = phone.uid;
  }
}

async function refreshAllPhoneIdentities() {
  for (const phone of phones) {
    await refreshPhoneIdentity(phone);
  }
  renderThumbs();
}

async function quickLoginPhone(phone, uid) {
  const res = await fetch("/rig-api/quick-login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ slotId: phone.slotId, uid }),
  });
  if (!res.ok) {
    const body = await res.json().catch((err) => {
      console.error("rig_quick_login_json_failed", phone.slotId, err instanceof Error ? err.message : String(err));
      return {};
    });
    alert(body.message || "Quick login failed");
    return false;
  }
  phone.uid = uid;
  if (phone.select) phone.select.value = uid;
  renderThumbs();
  phone.iframe.src = "/slot/" + phone.slotId + "/?r=" + Date.now();
  return true;
}

async function addPhone() {
  if (addingPhone) {
    console.error("rig_add_phone_skipped", "add already in progress");
    return;
  }
  if (phones.length >= 6) {
    console.error("rig_add_phone_skipped", "workbench already has 6 phones");
    alert("The workbench supports up to 6 phones.");
    return;
  }
  addingPhone = true;
  try {
    const addSelect = document.getElementById("add-phone-staff");
    if (!addSelect) console.error("rig_add_phone_staff_missing", "add-phone staff selector is missing");
    const pendingUid = addSelect ? String(addSelect.value || "") : "";
    const slotNumber = nextSlot++;
    const slotId = makeSlotId(rigTabId, slotNumber);
    const wrap = el("article", { className: "phone", "data-slot-id": slotId });
    const head = el("div", { className: "phone-head" });
    const headRow = el("div", { className: "phone-head-row" });
    headRow.appendChild(el("strong", null, "Slot " + slotNumber));
    const actions = el("div", { className: "phone-head-actions" });
    const reload = el("button", { type: "button", className: "ghost" }, "Reload");
    const remove = el("button", { type: "button", className: "danger" }, "Remove");
    actions.appendChild(reload);
    actions.appendChild(remove);
    headRow.appendChild(actions);
    const select = el("select");
    staffOptions(select);
    select.dataset.staffSig = staffSignature(staff);
    head.appendChild(headRow);
    head.appendChild(select);
    const iframe = el("iframe", { title: "Slot " + slotNumber, src: "/slot/" + slotId + "/", "data-slot-id": slotId });
    const viewport = el("div", { className: "phone-viewport" });
    viewport.appendChild(iframe);
    wrap.appendChild(head);
    wrap.appendChild(viewport);
    if (typeof ResizeObserver === "function") phoneViewportObserver.observe(viewport);
    else console.error("rig_phone_scale_skipped", slotId, "ResizeObserver is unavailable");
    const phone = { slotId, slotNumber, el: wrap, iframe, select, uid: "" };
    reload.addEventListener("click", () => {
      iframe.src = "/slot/" + slotId + "/?r=" + Date.now();
    });
    remove.addEventListener("click", () => removePhone(slotId));
    iframe.addEventListener("load", () => {
      refreshPhoneIdentity(phone).then(() => renderThumbs()).catch((err) => {
        console.error("rig_slot_identity_failed", slotId, err instanceof Error ? err.message : String(err));
      });
    });
    select.addEventListener("change", async () => {
      if (!select.value) {
        phone.uid = "";
        renderThumbs();
        return;
      }
      await quickLoginPhone(phone, select.value);
    });
    phoneGrid.appendChild(wrap);
    phones.push(phone);
    if (phones.length <= ACTIVE_SLOT_LIMIT) {
      if (!activeSlots.includes(slotId)) activeSlots.push(slotId);
    } else if (activeSlots.length < ACTIVE_SLOT_LIMIT) {
      activeSlots.push(slotId);
    } else {
      activeSlots[ACTIVE_SLOT_LIMIT - 1] = slotId;
    }
    layoutPhones();
    if (pendingUid) {
      await quickLoginPhone(phone, pendingUid);
    } else {
      console.error("rig_add_phone_manual", slotId, "manual login selected");
    }
    if (addSelect) addSelect.value = "";
  } finally {
    addingPhone = false;
  }
}

async function loadState() {
  const url = lastEventId ? "/rig-api/state?afterId=" + encodeURIComponent(String(lastEventId)) : "/rig-api/state";
  const res = await fetch(url, { credentials: "include" });
  if (res.status === 401 || res.status === 403) {
    workbench.classList.add("hidden");
    gate.classList.remove("hidden");
    return false;
  }
  if (!res.ok) throw new Error("state " + res.status);
  const state = await res.json();
  staff = state.staff || staff;
  refreshStaffSelects();
  applyState(state);
  gate.classList.add("hidden");
  workbench.classList.remove("hidden");
  if (!guidedSteps.length) {
    loadGuidedCatalog().catch((err) => console.error("rig_guided_catalog_failed", err instanceof Error ? err.message : String(err)));
  }
  await refreshAllPhoneIdentities();
  if (phones.length) layoutPhones();
  return true;
}

document.getElementById("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  gateError.textContent = "";
  const mobile = document.getElementById("login-mobile").value;
  const password = document.getElementById("login-password").value;
  const res = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ mobile, password }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    gateError.textContent = body.message || "Sign-in failed";
    return;
  }
  try {
    await loadState();
  } catch (err) {
    gateError.textContent = err instanceof Error ? err.message : "Could not load rig state";
  }
});

document.getElementById("logout-btn").addEventListener("click", async () => {
  const res = await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
  if (!res.ok) {
    console.error("rig_logout_failed", res.status);
  }
  workbench.classList.add("hidden");
  gate.classList.remove("hidden");
});

document.getElementById("add-phone").addEventListener("click", () => {
  addPhone().catch((err) => {
    console.error("rig_add_phone_failed", err instanceof Error ? err.message : String(err));
  });
});

for (const btn of document.querySelectorAll("[data-advance]")) {
  btn.addEventListener("click", async () => {
    const minutes = Number(btn.getAttribute("data-advance"));
    const res = await fetch("/rig-api/clock", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ action: "advance", minutes }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert(body.message || "Clock advance failed");
      return;
    }
    applyClock(body.clock || body);
    await loadState();
  });
}

document.getElementById("clock-reset").addEventListener("click", async () => {
  const res = await fetch("/rig-api/clock", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ action: "reset" }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    alert(body.message || "Clock reset failed");
    return;
  }
  applyClock(body.clock || body);
  await loadState();
});

document.getElementById("clear-feed").addEventListener("click", async () => {
  const res = await fetch("/rig-api/clear-feed", { method: "POST", credentials: "include" });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    alert(body.message || "Clear feed failed");
    return;
  }
  lastEventId = 0;
  feedItems = [];
  await loadState();
});

document.getElementById("reset-ops").addEventListener("click", async () => {
  if (!confirm("Reset operational test activity and the simulated clock?")) return;
  const res = await fetch("/rig-api/reset-ops", { method: "POST", credentials: "include" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    alert(body.message || "Reset failed");
    return;
  }
  lastEventId = 0;
  feedItems = [];
  await loadState();
  for (const phone of phones) {
    phone.el.querySelector("iframe").src = "/slot/" + phone.slotId + "/?r=" + Date.now();
  }
});

const GUIDED_STORE_KEY = "myoa_rig_guided_checklist";
let guidedSteps = [];
let guidedModule = 1;
let guidedChecks = {};
let guidedBusy = false;

function readGuidedStore() {
  try {
    const raw = localStorage.getItem(GUIDED_STORE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      console.error("rig_guided_store_invalid", "stored checklist is not an object");
      return {};
    }
    return parsed;
  } catch (err) {
    console.error("rig_guided_store_read_failed", err instanceof Error ? err.message : String(err));
    return {};
  }
}

function writeGuidedStore(store) {
  try {
    localStorage.setItem(GUIDED_STORE_KEY, JSON.stringify(store));
  } catch (err) {
    console.error("rig_guided_store_write_failed", err instanceof Error ? err.message : String(err));
  }
}

function guidedStore() {
  return readGuidedStore();
}

function guidedEntry(stepId) {
  const store = guidedStore();
  const row = store[stepId];
  if (!row || typeof row !== "object") return { status: "", note: "" };
  return { status: String(row.status || ""), note: String(row.note || "") };
}

function setGuidedEntry(stepId, patch) {
  const store = guidedStore();
  const current = guidedEntry(stepId);
  store[stepId] = { status: patch.status !== undefined ? patch.status : current.status, note: patch.note !== undefined ? patch.note : current.note };
  writeGuidedStore(store);
}

function guidedStepsForModule(moduleNumber) {
  return guidedSteps.filter((step) => Number(step.module) === Number(moduleNumber));
}

function updateGuidedCounts() {
  let done = 0;
  for (const step of guidedSteps) {
    if (guidedEntry(step.id).status === "pass") done += 1;
  }
  const progress = document.getElementById("guided-progress");
  if (progress) progress.textContent = done + "/" + guidedSteps.length;
  else console.error("rig_guided_progress_missing", "guided progress node is missing");
  for (let moduleNumber = 1; moduleNumber <= 7; moduleNumber += 1) {
    const steps = guidedStepsForModule(moduleNumber);
    const passed = steps.filter((step) => guidedEntry(step.id).status === "pass").length;
    const badge = document.querySelector("[data-module-count='" + moduleNumber + "']");
    if (badge) badge.textContent = passed + "/" + steps.length;
    else console.error("rig_guided_module_count_missing", moduleNumber);
  }
}

function renderGuidedDbBadge(parent, stepId) {
  const check = guidedChecks[stepId];
  const badge = el("span", { className: check && check.verified ? "badge" : "badge guided-wait" }, check ? (check.verified ? "DB Verified" : "Waiting") : "Waiting");
  parent.appendChild(badge);
  if (check && check.summary) parent.appendChild(el("div", { className: "muted" }, check.summary));
}

function renderGuidedSteps() {
  const root = document.getElementById("guided-steps");
  if (!root) {
    console.error("rig_guided_steps_missing", "guided steps node is missing");
    return;
  }
  clear(root);
  const steps = guidedStepsForModule(guidedModule);
  if (!steps.length) {
    root.appendChild(el("p", { className: "muted" }, "Guided steps are not loaded yet."));
    updateGuidedCounts();
    return;
  }
  for (const step of steps) {
    const entry = guidedEntry(step.id);
    const card = el("article", { className: "guided-step" + (entry.status === "pass" ? " guided-pass" : entry.status === "fail" ? " guided-fail" : ""), "data-step-id": step.id });
    card.appendChild(el("h3", null, step.id + " · " + step.title));
    card.appendChild(el("div", { className: "badge" }, step.slot));
    card.appendChild(el("p", null, "Action: " + step.action));
    card.appendChild(el("p", null, "Expected: " + step.expected));
    const dbRow = el("div", { className: "guided-actions" });
    const checkBtn = el("button", { type: "button" }, "Check DB");
    checkBtn.addEventListener("click", () => {
      checkGuidedStep(step.id).catch((err) => {
        console.error("rig_guided_check_failed", step.id, err instanceof Error ? err.message : String(err));
      });
    });
    dbRow.appendChild(checkBtn);
    renderGuidedDbBadge(dbRow, step.id);
    card.appendChild(dbRow);
    const actions = el("div", { className: "guided-actions" });
    const passBtn = el("button", { type: "button" }, "Pass");
    const failBtn = el("button", { type: "button", className: "danger" }, "Fail");
    passBtn.addEventListener("click", () => {
      setGuidedEntry(step.id, { status: entry.status === "pass" ? "" : "pass" });
      renderGuidedSteps();
    });
    failBtn.addEventListener("click", () => {
      setGuidedEntry(step.id, { status: entry.status === "fail" ? "" : "fail" });
      renderGuidedSteps();
    });
    actions.appendChild(passBtn);
    actions.appendChild(failBtn);
    card.appendChild(actions);
    const note = el("input", { className: "guided-note", type: "text", maxlength: "240", placeholder: "Note" });
    note.value = entry.note;
    note.addEventListener("change", () => {
      setGuidedEntry(step.id, { note: note.value });
      updateGuidedCounts();
    });
    card.appendChild(note);
    root.appendChild(card);
  }
  updateGuidedCounts();
}

async function loadGuidedCatalog() {
  const res = await fetch("/rig-api/guided-steps", { credentials: "include" });
  if (res.status === 401 || res.status === 403) {
    console.error("rig_guided_catalog_denied", res.status);
    return false;
  }
  if (!res.ok) {
    console.error("rig_guided_catalog_failed", res.status);
    return false;
  }
  const body = await res.json().catch((err) => {
    console.error("rig_guided_catalog_json_failed", err instanceof Error ? err.message : String(err));
    return null;
  });
  if (!body || !Array.isArray(body.steps)) {
    console.error("rig_guided_catalog_invalid", "guided steps payload is missing");
    return false;
  }
  guidedSteps = body.steps;
  renderGuidedSteps();
  return true;
}

async function checkGuidedStep(stepId) {
  const res = await fetch("/rig-api/check-step?step=" + encodeURIComponent(stepId), { credentials: "include" });
  const body = await res.json().catch((err) => {
    console.error("rig_guided_check_json_failed", stepId, err instanceof Error ? err.message : String(err));
    return {};
  });
  if (!res.ok) {
    guidedChecks[stepId] = { verified: false, summary: body.message || ("Check failed with HTTP " + res.status) };
    renderGuidedSteps();
    return guidedChecks[stepId];
  }
  guidedChecks[stepId] = { verified: Boolean(body.verified), summary: String(body.summary || "") };
  renderGuidedSteps();
  return guidedChecks[stepId];
}

async function checkAllGuidedDb() {
  if (guidedBusy) {
    console.error("rig_guided_check_all_skipped", "a guided check is already running");
    return;
  }
  guidedBusy = true;
  try {
    for (const step of guidedStepsForModule(guidedModule)) {
      await checkGuidedStep(step.id);
    }
  } finally {
    guidedBusy = false;
  }
}

function pickStaffByRole(predicate) {
  return sortedStaff().find(predicate) || null;
}

function rolesForModule(moduleNumber) {
  const staffHk = pickStaffByRole((s) => s.role === "staff" && s.department === "Housekeeping") || pickStaffByRole((s) => s.role === "staff");
  const hodHk = pickStaffByRole((s) => s.role === "hod" && s.department === "Housekeeping") || pickStaffByRole((s) => s.role === "hod");
  const hodAny = pickStaffByRole((s) => s.role === "hod") || hodHk;
  const manager = pickStaffByRole((s) => s.role === "hm") || pickStaffByRole((s) => s.role === "admin") || pickStaffByRole((s) => s.role === "superuser");
  if (Number(moduleNumber) === 6) return [staffHk, hodHk || hodAny, manager];
  return [staffHk, hodAny, manager];
}

async function ensureThreePhones() {
  while (phones.length < 3) {
    const before = phones.length;
    await addPhone();
    if (phones.length === before) {
      console.error("rig_guided_add_phone_skipped", "could not add phone for Load Roles");
      break;
    }
  }
}

async function loadGuidedRoles() {
  if (!staff.length) {
    console.error("rig_guided_load_roles_skipped", "staff list is empty");
    alert("Staff list is not loaded yet.");
    return;
  }
  await ensureThreePhones();
  const picks = rolesForModule(guidedModule);
  for (let i = 0; i < 3; i += 1) {
    const phone = phones.find((item) => item.slotNumber === i + 1) || phones[i];
    const person = picks[i];
    if (!phone) {
      console.error("rig_guided_load_roles_missing_phone", i + 1);
      continue;
    }
    if (!person) {
      console.error("rig_guided_load_roles_missing_staff", i + 1, "no matching active staff for this slot");
      continue;
    }
    activateSlot(phone.slotId);
    await quickLoginPhone(phone, person.uid);
  }
}

async function copyFailedGuidedSteps() {
  const lines = ["Failed guided steps"];
  for (const step of guidedSteps) {
    const entry = guidedEntry(step.id);
    if (entry.status !== "fail") continue;
    const check = guidedChecks[step.id];
    lines.push("- " + step.id + " " + step.title + (entry.note ? " | note: " + entry.note : "") + (check && check.summary ? " | DB: " + check.summary : ""));
  }
  if (lines.length === 1) {
    console.error("rig_guided_copy_failed_skipped", "no failed steps to copy");
    lines.push("- none");
  }
  const text = lines.join("\\n");
  try {
    await navigator.clipboard.writeText(text);
  } catch (err) {
    console.error("rig_guided_copy_failed", err instanceof Error ? err.message : String(err));
    alert("Could not copy failed steps.");
  }
}

function resetGuidedModule() {
  const store = guidedStore();
  for (const step of guidedStepsForModule(guidedModule)) {
    delete store[step.id];
    delete guidedChecks[step.id];
  }
  writeGuidedStore(store);
  renderGuidedSteps();
}

for (const tab of document.querySelectorAll(".tabs .tab")) {
  tab.addEventListener("click", () => {
    for (const t of document.querySelectorAll(".tabs .tab")) t.classList.remove("active");
    for (const p of document.querySelectorAll(".tab-panel")) p.classList.remove("active");
    tab.classList.add("active");
    const panel = document.getElementById("tab-" + tab.dataset.tab);
    if (!panel) {
      console.error("rig_tab_panel_missing", tab.dataset.tab);
      return;
    }
    panel.classList.add("active");
    if (tab.dataset.tab === "guided") {
      loadGuidedCatalog().catch((err) => console.error("rig_guided_catalog_failed", err instanceof Error ? err.message : String(err)));
    }
  });
}

for (const btn of document.querySelectorAll(".guided-module")) {
  btn.addEventListener("click", () => {
    for (const other of document.querySelectorAll(".guided-module")) other.classList.remove("active");
    btn.classList.add("active");
    guidedModule = Number(btn.getAttribute("data-module") || "1");
    renderGuidedSteps();
  });
}

const guidedLoadRoles = document.getElementById("guided-load-roles");
if (guidedLoadRoles) {
  guidedLoadRoles.addEventListener("click", () => {
    loadGuidedRoles().catch((err) => console.error("rig_guided_load_roles_failed", err instanceof Error ? err.message : String(err)));
  });
} else {
  console.error("rig_guided_load_roles_missing", "Load Roles button is missing");
}

const guidedCheckAll = document.getElementById("guided-check-all");
if (guidedCheckAll) {
  guidedCheckAll.addEventListener("click", () => {
    checkAllGuidedDb().catch((err) => console.error("rig_guided_check_all_failed", err instanceof Error ? err.message : String(err)));
  });
} else {
  console.error("rig_guided_check_all_missing", "Check All DB button is missing");
}

const guidedCopyFailed = document.getElementById("guided-copy-failed");
if (guidedCopyFailed) {
  guidedCopyFailed.addEventListener("click", () => {
    copyFailedGuidedSteps().catch((err) => console.error("rig_guided_copy_failed", err instanceof Error ? err.message : String(err)));
  });
} else {
  console.error("rig_guided_copy_missing", "Copy Failed Steps button is missing");
}

const guidedReset = document.getElementById("guided-reset");
if (guidedReset) {
  guidedReset.addEventListener("click", () => resetGuidedModule());
} else {
  console.error("rig_guided_reset_missing", "Reset Checklist button is missing");
}

const phoneViewportObserver = typeof ResizeObserver === "function"
  ? new ResizeObserver(() => {
    scalePhoneViewports();
  })
  : null;
if (phoneViewportObserver) {
  phoneViewportObserver.observe(phoneGrid);
} else {
  console.error("rig_phone_scale_skipped", "ResizeObserver is unavailable");
}
window.addEventListener("resize", () => {
  layoutPhones();
});

loadState().catch((err) => {
  console.error("rig_state_failed", err);
  gateError.textContent = "Could not load rig state.";
});

setInterval(() => {
  if (workbench.classList.contains("hidden")) return;
  loadState().catch((err) => console.error("rig_poll_failed", err));
}, 1500);
`;
