// Game logic shared by the standalone server (server.js) and Vercel functions (api/).
// Every function returns { status, body }.
import { ITEMS } from "./items.js";
import { getStore, ConflictError, NotFoundError } from "./store.js";
import { scheduleInfo, CLOSED_ERROR } from "./schedule.js";

function cleanName(raw) {
  if (typeof raw !== "string") return null;
  const name = raw.replace(/\s+/g, " ").trim();
  if (name.length < 1 || name.length > 60) return null;
  return name;
}

// Optional: ALLOWED_EMAIL_DOMAINS=agilebits.com,1password.com limits who can play.
function allowedDomains() {
  return (process.env.ALLOWED_EMAIL_DOMAINS || "")
    .split(",")
    .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
    .filter(Boolean);
}

function cleanEmail(raw) {
  if (typeof raw !== "string") return { error: "Enter your work email." };
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: "Enter a valid work email, like jane.doe@company.com." };
  }
  const domains = allowedDomains();
  const domain = email.split("@")[1];
  if (domains.length > 0 && !domains.includes(domain)) {
    return { error: `Use your work email (${domains.map((d) => "@" + d).join(" or ")}).` };
  }
  return { email };
}

// Accepts "12", "12.5", "12.50", "$1,234.99". Max 2 decimals. Returns cents or null.
function parseGuessToCents(raw) {
  const text = String(raw ?? "").replace(/[$,\s]/g, "");
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

async function gameState(store, token) {
  const game = await store.getGame(token);
  if (!game) return null;
  return {
    name: game.name,
    finished: game.finished,
    totalDiffCents: game.guesses.reduce((s, g) => s + g.diffCents, 0),
    // Prices are revealed only for rounds already answered
    answered: game.guesses.map((g) => ({ ...g, priceCents: ITEMS[g.round].priceCents })),
    nextRound: game.finished ? null : game.guesses.length,
  };
}

export async function listItems() {
  const items = ITEMS.map(({ name, subtitle, image, imageAlt }) => ({ name, subtitle, image, imageAlt }));
  const store = await getStore();
  return { status: 200, body: { items, ...(await scheduleInfo(store)) } };
}

export async function leaderboard(token) {
  const store = await getStore();
  const rows = await store.leaderboard();
  const myToken = typeof token === "string" && token ? token : null;
  return {
    status: 200,
    body: {
      // Tokens and emails are never sent to the browser; "me" only marks the viewer's own row.
      leaderboard: rows.map((r, i) => ({
        rank: i + 1, name: r.name, totalDiffCents: r.totalDiffCents, me: myToken !== null && r.token === myToken,
      })),
      ...(await scheduleInfo(store)),
    },
  };
}

export async function startGame(body) {
  const name = cleanName(body?.name);
  if (!name) return { status: 400, body: { error: "Enter your name (up to 60 characters).", field: "name" } };
  const { email, error } = cleanEmail(body?.email);
  if (error) return { status: 400, body: { error, field: "email" } };
  const store = await getStore();
  if ((await scheduleInfo(store)).closed) return { status: 403, body: CLOSED_ERROR };
  try {
    const { token } = await store.createPlayer(name, email);
    return { status: 201, body: { token, game: await gameState(store, token) } };
  } catch (err) {
    if (err instanceof ConflictError) {
      return {
        status: 409,
        body: { error: "This email has already been used to play. Each person gets one attempt.", field: "email" },
      };
    }
    throw err;
  }
}

export async function getGame(token) {
  const store = await getStore();
  const game = await gameState(store, typeof token === "string" ? token : "");
  if (!game) return { status: 404, body: { error: "Game not found." } };
  return { status: 200, body: { game, ...(await scheduleInfo(store)) } };
}

export async function submitGuess(body) {
  const token = typeof body?.token === "string" ? body.token : "";
  const round = Number(body?.round);
  if (!Number.isInteger(round) || round < 0 || round >= ITEMS.length) {
    return { status: 400, body: { error: "Invalid round." } };
  }
  const guessCents = parseGuessToCents(body?.guess);
  if (guessCents === null) {
    return { status: 400, body: { error: "Enter a price like 12 or 12.50 (up to 2 decimal places)." } };
  }
  const store = await getStore();
  if ((await scheduleInfo(store)).closed) return { status: 403, body: CLOSED_ERROR };
  try {
    const priceCents = ITEMS[round].priceCents;
    const result = await store.addGuess(token, round, guessCents, priceCents, ITEMS.length);
    return { status: 200, body: { round, guessCents, priceCents, ...result } };
  } catch (err) {
    if (err instanceof NotFoundError) return { status: 404, body: { error: "Game not found." } };
    if (err instanceof ConflictError) {
      return {
        status: 409,
        body: { error: "That round is not available. Resyncing your game.", game: await gameState(store, token) },
      };
    }
    throw err;
  }
}
