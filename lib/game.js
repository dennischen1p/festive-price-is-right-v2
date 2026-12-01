// Game logic shared by the standalone server (server.js) and Vercel functions (api/).
// Every function returns { status, body }.
import { ITEMS } from "./items.js";
import { getStore, ConflictError, NotFoundError } from "./store.js";
import { scheduleInfo, CLOSED_ERROR } from "./schedule.js";

function cleanName(raw) {
  if (typeof raw !== "string") return null;
  const name = raw.replace(/\s+/g, " ").trim();
  if (name.length < 1 || name.length > 40) return null;
  return { name, nameKey: name.toLowerCase() };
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

export function listItems() {
  const items = ITEMS.map(({ name, subtitle, image, imageAlt }) => ({ name, subtitle, image, imageAlt }));
  return { status: 200, body: { items, ...scheduleInfo() } };
}

export async function leaderboard() {
  const store = await getStore();
  const rows = await store.leaderboard();
  return {
    status: 200,
    body: {
      leaderboard: rows.map((r, i) => ({ rank: i + 1, name: r.name, totalDiffCents: r.totalDiffCents })),
      ...scheduleInfo(),
    },
  };
}

export async function startGame(body) {
  const cleaned = cleanName(body?.name);
  if (scheduleInfo().closed) return { status: 403, body: CLOSED_ERROR };
  if (!cleaned) return { status: 400, body: { error: "Enter a name between 1 and 40 characters." } };
  const store = await getStore();
  try {
    const { token } = await store.createPlayer(cleaned.name, cleaned.nameKey);
    return { status: 201, body: { token, game: await gameState(store, token) } };
  } catch (err) {
    if (err instanceof ConflictError) {
      return { status: 409, body: { error: "That name has already played. Each person gets one attempt." } };
    }
    throw err;
  }
}

export async function getGame(token) {
  const store = await getStore();
  const game = await gameState(store, typeof token === "string" ? token : "");
  if (!game) return { status: 404, body: { error: "Game not found." } };
  return { status: 200, body: { game, ...scheduleInfo() } };
}

export async function submitGuess(body) {
  if (scheduleInfo().closed) return { status: 403, body: CLOSED_ERROR };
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

// Remove a player so they can play again (for example, a typo in their name).
export async function deletePlayer(name, adminKeyHeader) {
  const adminKey = process.env.ADMIN_KEY || "";
  if (!adminKey || adminKeyHeader !== adminKey) return { status: 403, body: { error: "Forbidden." } };
  const cleaned = cleanName(name || "");
  if (!cleaned) return { status: 400, body: { error: "Missing name." } };
  const store = await getStore();
  const deleted = await store.deletePlayer(cleaned.nameKey);
  return { status: deleted ? 200 : 404, body: { deleted } };
}
