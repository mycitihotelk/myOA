const phoneGrid = document.getElementById("phone-grid");
const feedList = document.getElementById("feed-list");
const inventoryView = document.getElementById("inventory-view");
const workflowView = document.getElementById("workflow-view");
const phoneCount = document.getElementById("phone-count");
const localUrlEl = document.getElementById("local-url");
const lanUrlEl = document.getElementById("lan-url");

let staff = [];
let nextSlot = 1;
const phones = [];

function stockText(stock) {
  const entries = Object.entries(stock || {}).filter(([, n]) => Number(n) !== 0);
  if (!entries.length) return "—";
  return entries.map(([k, v]) => k + " " + v).join(", ");
}

function renderInventory(snapshot) {
  if (!snapshot) {
    inventoryView.innerHTML = "<p class='muted'>No inventory snapshot yet.</p>";
    return;
  }
  const stores = [snapshot.mainStore, ...(snapshot.floorStores || [])];
  inventoryView.innerHTML = stores.map((store) => {
    const duties = (store.topUpDuties || []).map((d) => d.assignedTo + " · " + d.status).join("; ") || "none";
    return "<h2>" + store.name + "</h2><table><tbody>" +
      "<tr><th>Clean</th><td>" + stockText(store.clean) + "</td></tr>" +
      "<tr><th>Dirty</th><td>" + stockText(store.dirty) + "</td></tr>" +
      "<tr><th>Stained</th><td>" + stockText(store.stained) + "</td></tr>" +
      "<tr><th>Top-up duties</th><td>" + duties + "</td></tr>" +
      "</tbody></table>";
  }).join("");
}

function renderWorkflows(snapshot) {
  if (!snapshot) {
    workflowView.innerHTML = "<p class='muted'>No workflow snapshot yet.</p>";
    return;
  }
  const rooms = (snapshot.rooms || []).map((r) => "<tr><td>" + r.roomNumber + "</td><td>F" + r.floor + "</td><td>" + r.occupancy + "</td><td>" + r.cleanliness + "</td><td>" + r.inspection + "</td></tr>").join("");
  const queue = (snapshot.cleaningQueue || []).map((q) => "<tr><td>" + q.room + "</td><td>" + q.kind + "</td><td>" + q.code + "</td></tr>").join("") || "<tr><td colspan='3'>Empty</td></tr>";
  const clocks = (snapshot.clockIns || []).map((c) => "<tr><td>" + c.name + "</td><td>" + c.role + "</td><td>" + c.department + "</td><td>" + c.clockInTime + "</td></tr>").join("") || "<tr><td colspan='4'>Nobody clocked in</td></tr>";
  const pci = (snapshot.pci || []).map((p) => "<tr><td>" + p.label + "</td><td>" + p.status + "</td></tr>").join("") || "<tr><td colspan='2'>None</td></tr>";
  const maint = (snapshot.maintenance || []).map((p) => "<tr><td>" + p.label + "</td><td>" + p.status + "</td></tr>").join("") || "<tr><td colspan='2'>None</td></tr>";
  const guest = (snapshot.guestRequests || []).map((p) => "<tr><td>" + p.label + "</td><td>" + p.status + "</td></tr>").join("") || "<tr><td colspan='2'>None</td></tr>";
  const staffReq = (snapshot.staffRequests || []).map((p) => "<tr><td>" + p.label + "</td><td>" + p.status + "</td></tr>").join("") || "<tr><td colspan='2'>None</td></tr>";
  workflowView.innerHTML =
    "<h2>On Duty</h2><table><thead><tr><th>Name</th><th>Role</th><th>Department</th><th>In</th></tr></thead><tbody>" + clocks + "</tbody></table>" +
    "<h2>Rooms</h2><table><thead><tr><th>Room</th><th>Floor</th><th>Occupancy</th><th>Clean</th><th>Inspect</th></tr></thead><tbody>" + rooms + "</tbody></table>" +
    "<h2>Cleaning queue</h2><table><thead><tr><th>Room</th><th>Kind</th><th>Code</th></tr></thead><tbody>" + queue + "</tbody></table>" +
    "<h2>PCI</h2><table><tbody>" + pci + "</tbody></table>" +
    "<h2>Maintenance</h2><table><tbody>" + maint + "</tbody></table>" +
    "<h2>Guest requests</h2><table><tbody>" + guest + "</tbody></table>" +
    "<h2>Staff requests</h2><table><tbody>" + staffReq + "</tbody></table>";
}

function renderFeed(items) {
  const rows = [...(items || [])].reverse();
  if (!rows.length) {
    feedList.innerHTML = "<li class='muted'>Waiting for the first staff action.</li>";
    return;
  }
  feedList.innerHTML = rows.map((item) => {
    const events = (item.events || []).map((e) => e.topic).join(", ") || "none";
    const changes = (item.changes || []).map((c) => "<li>" + c + "</li>").join("");
    return "<li><div class='meta'>" + item.at + (item.slotId ? " · slot " + item.slotId : "") + " · HTTP " + item.status + "</div>" +
      "<div class='summary'>" + item.actorName + " · " + (item.actorRole || "unknown") + " · " + item.method + " " + item.endpoint + "</div>" +
      "<div>Events: " + events + "</div><ul>" + changes + "</ul></li>";
  }).join("");
}

function applyState(state) {
  if (!state) return;
  renderInventory(state.inventory);
  renderWorkflows(state.workflows);
  renderFeed(state.feed);
}

function staffOptions() {
  return "<option value=''>Manual login</option>" + staff.map((s) => "<option value='" + s.uid + "'>" + s.label + " · " + s.name + "</option>").join("");
}

function refreshStaffSelects() {
  for (const phone of phones) {
    const select = phone.el.querySelector("select");
    const current = select.value;
    select.innerHTML = staffOptions();
    select.value = current;
  }
}

function addPhone(presetUid) {
  const slotId = String(nextSlot++);
  const wrap = document.createElement("article");
  wrap.className = "phone";
  wrap.innerHTML =
    "<div class='phone-head'><strong>Slot " + slotId + "</strong>" +
    "<select></select>" +
    "<button type='button' class='ghost reload'>Reload</button>" +
    "<button type='button' class='danger remove'>Remove</button></div>" +
    "<iframe title='Slot " + slotId + "' src='/slot/" + slotId + "/'></iframe>";
  const select = wrap.querySelector("select");
  select.innerHTML = staffOptions();
  const iframe = wrap.querySelector("iframe");
  wrap.querySelector(".reload").addEventListener("click", () => {
    iframe.src = "/slot/" + slotId + "/?r=" + Date.now();
  });
  wrap.querySelector(".remove").addEventListener("click", () => {
    wrap.remove();
    const idx = phones.findIndex((p) => p.slotId === slotId);
    if (idx >= 0) phones.splice(idx, 1);
    phoneCount.textContent = phones.length + " phones";
  });
  select.addEventListener("change", async () => {
    if (!select.value) return;
    const res = await fetch("/rig-api/quick-login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ slotId, uid: select.value }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      alert(body.message || "Quick login failed");
      return;
    }
    iframe.src = "/slot/" + slotId + "/?r=" + Date.now();
  });
  phoneGrid.appendChild(wrap);
  phones.push({ slotId, el: wrap });
  phoneCount.textContent = phones.length + " phones";
  if (presetUid) {
    select.value = presetUid;
    select.dispatchEvent(new Event("change"));
  }
}

function uidByLabel(label) {
  const hit = staff.find((s) => s.label === label);
  return hit ? hit.uid : "";
}

async function loadState() {
  const res = await fetch("/rig-api/state");
  if (!res.ok) throw new Error("state " + res.status);
  const state = await res.json();
  staff = state.staff || [];
  localUrlEl.textContent = (state.localUrl || "") + "/rig";
  lanUrlEl.textContent = (state.lanUrls && state.lanUrls[0] ? state.lanUrls[0] : "no LAN IPv4") + "/rig";
  refreshStaffSelects();
  applyState(state);
}

document.getElementById("add-phone").addEventListener("click", () => addPhone());
document.getElementById("pack-4").addEventListener("click", () => {
  ["HK Attendant", "HK Supervisor", "Front Office", "Maintenance"].forEach((label) => addPhone(uidByLabel(label)));
});
document.getElementById("pack-6").addEventListener("click", () => {
  ["HK Attendant", "HK Supervisor", "Front Office", "Maintenance", "HOD Manager", "Hotel Manager"].forEach((label) => addPhone(uidByLabel(label)));
});
document.getElementById("reset-btn").addEventListener("click", async () => {
  if (!confirm("Reset the isolated test database?")) return;
  const res = await fetch("/rig-api/reset", { method: "POST" });
  const body = await res.json();
  if (!res.ok) {
    alert(body.message || "Reset failed");
    return;
  }
  staff = body.state.staff || staff;
  refreshStaffSelects();
  applyState(body.state);
  for (const phone of phones) {
    phone.el.querySelector("iframe").src = "/slot/" + phone.slotId + "/?r=" + Date.now();
  }
});

for (const tab of document.querySelectorAll(".tab")) {
  tab.addEventListener("click", () => {
    for (const t of document.querySelectorAll(".tab")) t.classList.remove("active");
    for (const p of document.querySelectorAll(".tab-panel")) p.classList.remove("active");
    tab.classList.add("active");
    document.getElementById("tab-" + tab.dataset.tab).classList.add("active");
  });
}

const stream = new EventSource("/rig-api/stream");
stream.onmessage = (event) => {
  try {
    const msg = JSON.parse(event.data);
    if (msg.state) applyState(msg.state);
  } catch (err) {
    console.error("rig_sse_parse_failed", err);
  }
};
stream.onerror = () => {
  console.error("rig_sse_error");
};

loadState().catch((err) => {
  console.error("rig_state_failed", err);
  feedList.innerHTML = "<li>Could not load rig state.</li>";
});
