const KEY_STORAGE = "festive-price-is-right-host-key";
const $ = (id) => document.getElementById(id);
let hostKey = sessionStorage.getItem(KEY_STORAGE);
let overview = null;
let closesInputDirty = false; // do not overwrite the field while the host is editing it

const money = (cents) => (cents === null || cents === undefined ? "-" : `$${(cents / 100).toFixed(2)}`);
const localWhen = (iso) =>
  new Date(iso).toLocaleString(undefined, {
    weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  });

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", "x-admin-key": hostKey || "", ...(options.headers || {}) },
  });
  if (res.status === 401) {
    logout("Your session expired or the organizer key changed. Please log in again.");
    throw new Error("unauthorized");
  }
  return res;
}

function showMessage(id, text) {
  $(id).textContent = text;
  $(id).hidden = !text;
}

// ---------- Login ----------
async function login() {
  const key = $("key-input").value;
  if (!key) return showMessage("login-error", "Enter the organizer key.");
  $("login-btn").disabled = true;
  try {
    const res = await fetch("/api/admin/login", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return showMessage("login-error", body.error || "Could not log in.");
    hostKey = key;
    sessionStorage.setItem(KEY_STORAGE, key);
    $("key-input").value = "";
    showMessage("login-error", "");
    await showDashboard();
  } catch {
    showMessage("login-error", "Network error. Please try again.");
  } finally {
    $("login-btn").disabled = false;
  }
}

function logout(message = "") {
  hostKey = null;
  sessionStorage.removeItem(KEY_STORAGE);
  $("dashboard").hidden = true;
  $("login").hidden = false;
  showMessage("login-error", message);
  $("key-input").focus();
}

// ---------- Dashboard ----------
function toLocalInputValue(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function renderOverview() {
  const o = overview;
  // Status
  if (!o.closesAt) {
    $("status-line").textContent = "Open, no deadline";
  } else if (o.closed) {
    $("status-line").textContent = "Closed";
  } else {
    $("status-line").textContent = "Open";
  }
  const sourceText = { host: "Set on this page.", env: "Set by GAME_CLOSES_AT in Vercel.", none: "" }[o.closesAtSource] || "";
  $("status-detail").textContent = o.closesAt
    ? `${o.closed ? "Closed" : "Closes"} ${localWhen(o.closesAt)}. ${sourceText}`
    : `Players can submit until you set a closing time. ${o.closesAtSource === "host" ? "Deadline removed on this page." : ""}`;
  if (!closesInputDirty) $("closes-input").value = o.closesAt ? toLocalInputValue(new Date(o.closesAt)) : "";
  $("use-env-btn").hidden = !(o.envClosesAt && o.closesAtSource === "host");

  // Counts
  $("finished-count").textContent = o.players.filter((p) => p.finished).length;
  $("progress-count").textContent = o.players.filter((p) => !p.finished).length;

  // Players table
  const rows = o.players.map((p) => {
    const tr = document.createElement("tr");
    const cells = [
      p.rank ? `#${p.rank}` : "-",
      p.name,
      p.email || "(none)",
      p.finished ? "Finished" : `In progress (${p.answered} of ${o.totalRounds})`,
      p.finished ? money(p.totalDiffCents) : "-",
    ];
    for (const text of cells) {
      const td = document.createElement("td");
      td.textContent = text;
      tr.append(td);
    }
    const actions = document.createElement("td");
    const btn = document.createElement("button");
    btn.className = "btn btn-secondary btn-small";
    btn.textContent = "Remove";
    btn.setAttribute("aria-label", `Remove ${p.name}`);
    btn.addEventListener("click", () => removePlayer(p));
    actions.append(btn);
    tr.append(actions);
    return tr;
  });
  $("players-body").replaceChildren(...rows);
  $("players-empty").hidden = o.players.length > 0;
}

async function loadOverview() {
  try {
    const res = await api("/api/admin/overview");
    const body = await res.json();
    if (!res.ok) return showMessage("dash-error", body.error || "Could not load data.");
    showMessage("dash-error", "");
    overview = body;
    renderOverview();
  } catch (err) {
    if (err.message !== "unauthorized") showMessage("dash-error", "Network error. Please refresh.");
  }
}

async function showDashboard() {
  $("login").hidden = true;
  $("dashboard").hidden = false;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  $("tz-note").textContent = `Times use your computer's time zone (${tz}). Players see the deadline in their own time zone.`;
  await loadOverview();
}

async function setClosesAt(payload, message) {
  try {
    const res = await api("/api/admin/closes-at", { method: "POST", body: JSON.stringify(payload) });
    const body = await res.json();
    if (!res.ok) return showMessage("close-msg", body.error || "Could not save.");
    overview = body;
    closesInputDirty = false;
    renderOverview();
    showMessage("close-msg", message);
  } catch (err) {
    if (err.message !== "unauthorized") showMessage("close-msg", "Network error. Please try again.");
  }
}

function saveClosingTime() {
  const value = $("closes-input").value;
  if (!value) return showMessage("close-msg", "Pick a date and time first.");
  const date = new Date(value); // interpreted in the host's local time zone
  if (Number.isNaN(date.getTime())) return showMessage("close-msg", "Enter a valid date and time.");
  const past = date <= new Date();
  if (past && !confirm("That time is in the past, so submissions will close immediately. Continue?")) return;
  setClosesAt({ closesAt: date.toISOString() }, `Saved. Submissions ${past ? "are now closed" : `close ${localWhen(date.toISOString())}`}.`);
}

function closeNow() {
  if (!confirm("Close submissions now? Players still mid-game will not be able to finish.")) return;
  setClosesAt({ closesAt: new Date().toISOString() }, "Submissions are now closed.");
}

function removeDeadline() {
  if (!confirm("Remove the deadline? Submissions will reopen and stay open until you set a new time.")) return;
  setClosesAt({ closesAt: null }, "Deadline removed. Submissions are open.");
}

function useEnv() {
  setClosesAt({ useEnv: true }, "Now using GAME_CLOSES_AT from Vercel.");
}

async function removePlayer(player) {
  const who = player.email ? `${player.name} (${player.email})` : player.name;
  if (!confirm(`Remove ${who}? Their game is deleted and they can play again.`)) return;
  try {
    const res = await api(`/api/admin/player?id=${encodeURIComponent(player.id)}`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) showMessage("dash-error", "Could not remove that player.");
    await loadOverview();
  } catch (err) {
    if (err.message !== "unauthorized") showMessage("dash-error", "Network error. Please try again.");
  }
}

async function exportCsv() {
  $("export-btn").disabled = true;
  showMessage("export-msg", "");
  try {
    const res = await api("/api/admin/export");
    if (!res.ok) return showMessage("export-msg", "Could not export. Please try again.");
    const blob = await res.blob();
    const match = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") || "");
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = match ? match[1] : "leaderboard.csv";
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showMessage("export-msg", "Download started.");
  } catch (err) {
    if (err.message !== "unauthorized") showMessage("export-msg", "Network error. Please try again.");
  } finally {
    $("export-btn").disabled = false;
  }
}

// ---------- Init ----------
$("login-btn").addEventListener("click", login);
$("key-input").addEventListener("keydown", (e) => { if (e.key === "Enter") login(); });
$("logout-btn").addEventListener("click", () => logout());
$("save-close-btn").addEventListener("click", saveClosingTime);
$("closes-input").addEventListener("input", () => { closesInputDirty = true; });
$("close-now-btn").addEventListener("click", closeNow);
$("no-deadline-btn").addEventListener("click", removeDeadline);
$("use-env-btn").addEventListener("click", useEnv);
$("export-btn").addEventListener("click", exportCsv);
$("refresh-btn").addEventListener("click", loadOverview);
setInterval(() => { if (hostKey && !$("dashboard").hidden) loadOverview(); }, 15000);

if (hostKey) showDashboard();
else { $("login").hidden = false; $("key-input").focus(); }
