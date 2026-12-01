import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ITEMS } from "./src/items.js";
import { createStore, ConflictError, NotFoundError } from "./src/store.js";

const PORT = Number(process.env.PORT || 8080);
const ADMIN_KEY = process.env.ADMIN_KEY || "";
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");
const store = createStore();

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

// ---------- helpers ----------
function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 10_000) throw new Error("Body too large");
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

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

function publicItems() {
  return ITEMS.map(({ name, subtitle, image, imageAlt }) => ({ name, subtitle, image, imageAlt }));
}

async function gameState(token) {
  const game = await store.getGame(token);
  if (!game) return null;
  return {
    name: game.name,
    finished: game.finished,
    totalDiffCents: game.guesses.reduce((s, g) => s + g.diffCents, 0),
    // Reveal prices only for rounds already answered
    answered: game.guesses.map((g) => ({ ...g, priceCents: ITEMS[g.round].priceCents })),
    nextRound: game.finished ? null : game.guesses.length,
  };
}

// ---------- API ----------
async function handleApi(req, res, url) {
  const route = `${req.method} ${url.pathname}`;

  if (route === "GET /healthz") return sendJson(res, 200, { ok: true });

  if (route === "GET /api/items") return sendJson(res, 200, { items: publicItems() });

  if (route === "GET /api/leaderboard") {
    const rows = await store.leaderboard();
    return sendJson(res, 200, {
      leaderboard: rows.map((r, i) => ({ rank: i + 1, name: r.name, totalDiffCents: r.totalDiffCents })),
    });
  }

  if (route === "POST /api/start") {
    const body = await readJson(req);
    const cleaned = cleanName(body.name);
    if (!cleaned) return sendJson(res, 400, { error: "Enter a name between 1 and 40 characters." });
    try {
      const { token } = await store.createPlayer(cleaned.name, cleaned.nameKey);
      return sendJson(res, 201, { token, game: await gameState(token) });
    } catch (err) {
      if (err instanceof ConflictError) {
        return sendJson(res, 409, { error: "That name has already played. Each person gets one attempt." });
      }
      throw err;
    }
  }

  if (route === "GET /api/game") {
    const token = url.searchParams.get("token") || "";
    const game = await gameState(token);
    if (!game) return sendJson(res, 404, { error: "Game not found." });
    return sendJson(res, 200, { game });
  }

  if (route === "POST /api/guess") {
    const body = await readJson(req);
    const token = typeof body.token === "string" ? body.token : "";
    const round = Number(body.round);
    if (!Number.isInteger(round) || round < 0 || round >= ITEMS.length) {
      return sendJson(res, 400, { error: "Invalid round." });
    }
    const guessCents = parseGuessToCents(body.guess);
    if (guessCents === null) {
      return sendJson(res, 400, { error: "Enter a price like 12 or 12.50 (up to 2 decimal places)." });
    }
    try {
      const priceCents = ITEMS[round].priceCents;
      const result = await store.addGuess(token, round, guessCents, priceCents, ITEMS.length);
      return sendJson(res, 200, { round, guessCents, priceCents, ...result });
    } catch (err) {
      if (err instanceof NotFoundError) return sendJson(res, 404, { error: "Game not found." });
      if (err instanceof ConflictError) {
        return sendJson(res, 409, { error: "That round is not available. Resyncing your game.", game: await gameState(token) });
      }
      throw err;
    }
  }

  // Admin: remove a player so they can play again (e.g. a typo in their name).
  // curl -X DELETE "https://<your-url>/api/admin/player?name=Jane%20Doe" -H "x-admin-key: <ADMIN_KEY>"
  if (route === "DELETE /api/admin/player") {
    if (!ADMIN_KEY || req.headers["x-admin-key"] !== ADMIN_KEY) return sendJson(res, 403, { error: "Forbidden." });
    const cleaned = cleanName(url.searchParams.get("name") || "");
    if (!cleaned) return sendJson(res, 400, { error: "Missing name." });
    const deleted = await store.deletePlayer(cleaned.nameKey);
    return sendJson(res, deleted ? 200 : 404, { deleted });
  }

  return sendJson(res, 404, { error: "Not found." });
}

// ---------- static files ----------
async function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === "/") rel = "/index.html";
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }
  try {
    const data = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const cache = ext === ".html" ? "no-cache" : "public, max-age=3600";
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream", "Cache-Control": cache });
    res.end(data);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  try {
    if (url.pathname.startsWith("/api/") || url.pathname === "/healthz") {
      await handleApi(req, res, url);
    } else if (req.method === "GET" || req.method === "HEAD") {
      await serveStatic(req, res, url);
    } else {
      sendJson(res, 405, { error: "Method not allowed." });
    }
  } catch (err) {
    console.error(err);
    if (!res.headersSent) sendJson(res, 500, { error: "Something went wrong. Please try again." });
  }
});

await store.init();
server.listen(PORT, () => console.log(`Festive Price Is Right running on port ${PORT}`));
