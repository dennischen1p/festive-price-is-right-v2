const TOKEN_KEY = "festive-price-is-right-token";
const $ = (id) => document.getElementById(id);

const state = {
  items: [],
  token: localStorage.getItem(TOKEN_KEY),
  game: null,      // server game state
  round: 0,        // round currently shown
  lastResult: null // result of the most recent guess (for the reveal panel)
};

const money = (cents) => `$${(cents / 100).toFixed(2)}`;

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  let body = {};
  try { body = await res.json(); } catch { /* ignore */ }
  return { ok: res.ok, status: res.status, body };
}

function show(screen) {
  for (const id of ["screen-name", "screen-round", "screen-done"]) $(id).hidden = id !== screen;
}

function showGlobalError(message) {
  $("global-error").textContent = message;
  $("global-error").hidden = !message;
}

// ---------- Leaderboard ----------
async function loadLeaderboard() {
  const { ok, body } = await api("/api/leaderboard").catch(() => ({ ok: false }));
  const list = $("lb-list");
  const status = $("lb-status");
  if (!ok) {
    status.textContent = "Could not load the leaderboard. Retrying...";
    status.hidden = false;
    return;
  }
  const myName = state.game?.name?.toLowerCase();
  list.replaceChildren(
    ...body.leaderboard.map((row) => {
      const li = document.createElement("li");
      if (myName && row.name.toLowerCase() === myName) li.classList.add("me");
      const rank = document.createElement("span");
      rank.className = "lb-rank";
      rank.textContent = `#${row.rank}`;
      const name = document.createElement("span");
      name.className = "lb-name";
      name.textContent = row.name;
      name.title = row.name;
      const total = document.createElement("span");
      total.className = "lb-total";
      total.textContent = money(row.totalDiffCents);
      li.append(rank, name, total);
      return li;
    }),
  );
  status.hidden = body.leaderboard.length > 0;
  status.textContent = "No one has finished yet. Be the first!";
  return body.leaderboard;
}

// ---------- Rendering ----------
function renderProgress() {
  const bar = $("progress");
  bar.replaceChildren(
    ...state.items.map((_, i) => {
      const s = document.createElement("span");
      const answered = state.game.answered.length;
      if (i < answered) s.className = "done";
      else if (i === state.round) s.className = "current";
      return s;
    }),
  );
}

function renderRound() {
  const item = state.items[state.round];
  show("screen-round");
  $("round-label").textContent = `${state.game.name} | Round ${state.round + 1} of ${state.items.length}`;
  $("running-total").textContent = `Total difference so far: ${money(state.game.totalDiffCents)}`;
  $("item-image").src = item.image;
  $("item-image").alt = item.imageAlt;
  $("item-eyebrow").textContent = `Item ${state.round + 1}`;
  $("item-name").textContent = item.name;
  $("item-subtitle").textContent = item.subtitle;
  renderProgress();

  if (state.lastResult && state.lastResult.round === state.round) {
    const r = state.lastResult;
    $("guess-form").hidden = true;
    $("reveal").hidden = false;
    $("reveal-price").textContent = money(r.priceCents);
    $("reveal-guess").textContent = money(r.guessCents);
    $("reveal-diff").textContent = money(r.diffCents);
    $("reveal-total").textContent = money(r.totalDiffCents);
    $("next-btn").textContent = r.finished ? "See my results" : "Next item";
    $("next-btn").focus();
  } else {
    $("guess-form").hidden = false;
    $("reveal").hidden = true;
    $("guess-input").value = "";
    $("guess-error").hidden = true;
    $("guess-input").focus();
  }
}

async function renderDone() {
  show("screen-done");
  $("done-name").textContent = state.game.name;
  $("done-total").textContent = money(state.game.totalDiffCents);
  $("breakdown-body").replaceChildren(
    ...state.game.answered.map((g) => {
      const tr = document.createElement("tr");
      for (const text of [state.items[g.round].name, money(g.guessCents), money(g.priceCents), money(g.diffCents)]) {
        const td = document.createElement("td");
        td.textContent = text;
        tr.append(td);
      }
      return tr;
    }),
  );
  const board = await loadLeaderboard();
  const mine = board?.find((row) => row.name.toLowerCase() === state.game.name.toLowerCase());
  $("done-rank").textContent = mine ? `You are #${mine.rank} of ${board.length} on the leaderboard.` : "";
}

function renderFromGame() {
  if (state.game.finished) return renderDone();
  state.round = state.game.nextRound;
  renderRound();
}

// ---------- Actions ----------
async function startGame() {
  const name = $("name-input").value.trim();
  const err = $("name-error");
  if (!name) {
    err.textContent = "Enter your name to begin.";
    err.hidden = false;
    return;
  }
  $("start-btn").disabled = true;
  const { ok, body } = await api("/api/start", { method: "POST", body: JSON.stringify({ name }) })
    .catch(() => ({ ok: false, body: { error: "Network error. Please try again." } }));
  $("start-btn").disabled = false;
  if (!ok) {
    err.textContent = body.error || "Could not start the game.";
    err.hidden = false;
    return;
  }
  err.hidden = true;
  state.token = body.token;
  localStorage.setItem(TOKEN_KEY, body.token);
  state.game = body.game;
  renderFromGame();
}

function validGuess(text) {
  return /^\d{1,6}(\.\d{1,2})?$/.test(text.replace(/[$,\s]/g, ""));
}

async function submitGuess() {
  const text = $("guess-input").value;
  const err = $("guess-error");
  if (!validGuess(text)) {
    err.textContent = "Enter a price like 12 or 12.50 (up to 2 decimal places).";
    err.hidden = false;
    return;
  }
  $("guess-btn").disabled = true;
  const { ok, status, body } = await api("/api/guess", {
    method: "POST",
    body: JSON.stringify({ token: state.token, round: state.round, guess: text }),
  }).catch(() => ({ ok: false, body: { error: "Network error. Please try again." } }));
  $("guess-btn").disabled = false;

  if (!ok) {
    if (status === 409 && body.game) {
      // Round already answered (e.g. another tab). Resync with the server.
      state.game = body.game;
      state.lastResult = null;
      return renderFromGame();
    }
    err.textContent = body.error || "Could not save your guess.";
    err.hidden = false;
    return;
  }

  state.lastResult = body;
  state.game.answered.push({ round: body.round, guessCents: body.guessCents, diffCents: body.diffCents, priceCents: body.priceCents });
  state.game.totalDiffCents = body.totalDiffCents;
  state.game.finished = body.finished;
  state.game.nextRound = body.finished ? null : body.round + 1;
  renderRound();
  if (body.finished) loadLeaderboard();
}

function nextItem() {
  state.lastResult = null;
  renderFromGame();
}

// ---------- Init ----------
async function init() {
  $("start-btn").addEventListener("click", startGame);
  $("name-input").addEventListener("keydown", (e) => { if (e.key === "Enter") startGame(); });
  $("guess-btn").addEventListener("click", submitGuess);
  $("guess-input").addEventListener("keydown", (e) => { if (e.key === "Enter") submitGuess(); });
  $("next-btn").addEventListener("click", nextItem);

  loadLeaderboard();
  setInterval(loadLeaderboard, 10000);

  const itemsRes = await api("/api/items").catch(() => ({ ok: false }));
  if (!itemsRes.ok) {
    showGlobalError("Could not load the game. Please refresh the page.");
    return;
  }
  state.items = itemsRes.body.items;

  if (state.token) {
    const { ok, body } = await api(`/api/game?token=${encodeURIComponent(state.token)}`).catch(() => ({ ok: false }));
    if (ok) {
      state.game = body.game;
      return renderFromGame();
    }
    localStorage.removeItem(TOKEN_KEY);
    state.token = null;
  }
  show("screen-name");
  $("name-input").focus();
}

init();
