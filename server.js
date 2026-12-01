// Standalone server for local testing, Docker, Northflank, Render, etc.
// On Vercel this file is not used: Vercel serves public/ and runs the functions in api/.
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getStore } from "./lib/store.js";
import { ConfigError, resolveClosesAt } from "./lib/schedule.js";
import { listItems, leaderboard, startGame, getGame, submitGuess } from "./lib/game.js";
import { adminLogin, adminOverview, adminSetClosesAt, adminDeletePlayer, adminExportCsv } from "./lib/admin.js";

const PORT = Number(process.env.PORT || 8080);
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");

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
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return {}; }
}

async function handleApi(req, res, url) {
  const route = `${req.method} ${url.pathname}`;
  const adminKey = req.headers["x-admin-key"];
  let result;
  switch (route) {
    case "GET /healthz": result = { status: 200, body: { ok: true } }; break;
    case "GET /api/items": result = await listItems(); break;
    case "GET /api/leaderboard": result = await leaderboard(url.searchParams.get("token")); break;
    case "POST /api/start": result = await startGame(await readJson(req)); break;
    case "GET /api/game": result = await getGame(url.searchParams.get("token") || ""); break;
    case "POST /api/guess": result = await submitGuess(await readJson(req)); break;
    case "POST /api/admin/login": result = await adminLogin((await readJson(req)).key); break;
    case "GET /api/admin/overview": result = await adminOverview(adminKey); break;
    case "POST /api/admin/closes-at": result = await adminSetClosesAt(adminKey, await readJson(req)); break;
    case "GET /api/admin/export": result = await adminExportCsv(adminKey); break;
    case "DELETE /api/admin/player": result = await adminDeletePlayer(adminKey, url.searchParams.get("id")); break;
    default: result = { status: 404, body: { error: "Not found." } };
  }
  if (result.raw) {
    const headers = { "Content-Type": result.raw.contentType, "Cache-Control": "no-store" };
    if (result.raw.filename) headers["Content-Disposition"] = `attachment; filename="${result.raw.filename}"`;
    res.writeHead(result.status, headers);
    return res.end(result.raw.body);
  }
  sendJson(res, result.status, result.body);
}

async function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === "/") rel = "/index.html";
  if (rel === "/admin") rel = "/admin.html";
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
    const error = err instanceof ConfigError ? err.message : "Something went wrong. Please try again.";
    if (!res.headersSent) sendJson(res, 500, { error });
  }
});

const store = await getStore(); // connect and create tables before accepting traffic
const { closesAt, source } = await resolveClosesAt(store); // fails fast if GAME_CLOSES_AT is invalid
console.log(closesAt ? `Submissions close at ${closesAt.toISOString()} (set by ${source}).` : "No closing time set.");
server.listen(PORT, () => console.log(`Festive Price Is Right running on port ${PORT}`));
