// Host-only actions. Every request must send the ADMIN_KEY in the "x-admin-key" header.
import crypto from "node:crypto";
import { ITEMS } from "./items.js";
import { getStore } from "./store.js";
import { CLOSES_AT_SETTING, resolveClosesAt, scheduleInfo } from "./schedule.js";

const FORBIDDEN = { status: 401, body: { error: "Incorrect organizer key." } };

function isAdmin(provided) {
  const expected = process.env.ADMIN_KEY || "";
  if (!expected || typeof provided !== "string" || provided.length === 0) return false;
  const a = crypto.createHash("sha256").update(provided).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

async function denied() {
  await new Promise((r) => setTimeout(r, 600)); // slow down guessing
  return FORBIDDEN;
}

export async function adminLogin(key) {
  if (!process.env.ADMIN_KEY) {
    return { status: 503, body: { error: "ADMIN_KEY is not set on the server. Add it, then redeploy." } };
  }
  if (!isAdmin(key)) return denied();
  return { status: 200, body: { ok: true } };
}

export async function adminOverview(key) {
  if (!isAdmin(key)) return denied();
  const store = await getStore();
  const { source } = await resolveClosesAt(store);
  const players = await store.listPlayers();
  let rank = 0;
  return {
    status: 200,
    body: {
      ...(await scheduleInfo(store)),
      closesAtSource: source,
      envClosesAt: process.env.GAME_CLOSES_AT || null,
      totalRounds: ITEMS.length,
      players: players.map((p) => ({
        id: p.id,
        rank: p.finishedAt ? ++rank : null,
        name: p.name,
        email: p.email || null,
        finished: Boolean(p.finishedAt),
        answered: p.answered,
        totalDiffCents: p.totalDiffCents,
        startedAt: p.startedAt,
        finishedAt: p.finishedAt,
      })),
    },
  };
}

// body.closesAt: ISO string to set a deadline, null to remove the deadline,
// body.useEnv: true to go back to the GAME_CLOSES_AT environment variable.
export async function adminSetClosesAt(key, body) {
  if (!isAdmin(key)) return denied();
  const store = await getStore();
  if (body?.useEnv === true) {
    await store.deleteSetting(CLOSES_AT_SETTING);
  } else if (body?.closesAt === null) {
    await store.setSetting(CLOSES_AT_SETTING, "");
  } else {
    const date = new Date(body?.closesAt);
    if (typeof body?.closesAt !== "string" || Number.isNaN(date.getTime())) {
      return { status: 400, body: { error: "Enter a valid date and time." } };
    }
    await store.setSetting(CLOSES_AT_SETTING, date.toISOString());
  }
  return adminOverview(key);
}

export async function adminDeletePlayer(key, id) {
  if (!isAdmin(key)) return denied();
  const playerId = Number(id);
  if (!Number.isInteger(playerId) || playerId < 1) return { status: 400, body: { error: "Missing player id." } };
  const store = await getStore();
  const deleted = await store.deletePlayer(playerId);
  return { status: deleted ? 200 : 404, body: { deleted } };
}

// ---------- CSV export ----------
function csvCell(value) {
  let text = value === null || value === undefined ? "" : String(value);
  // Stop spreadsheet apps from treating names like "=SUM(...)" as formulas.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
const dollars = (cents) => (cents === null || cents === undefined ? "" : (cents / 100).toFixed(2));
const iso = (d) => (d ? new Date(d).toISOString() : "");

export async function adminExportCsv(key) {
  if (!isAdmin(key)) return denied();
  const store = await getStore();
  const rows = await store.exportRows();
  const header = ["Rank", "Name", "Work Email", "Total Difference (USD)", "Started (UTC)", "Finished (UTC)"];
  for (const item of ITEMS) {
    header.push(`${item.name} - Guess (USD)`, `${item.name} - Actual (USD)`, `${item.name} - Difference (USD)`);
  }
  const lines = [header.map(csvCell).join(",")];
  rows.forEach((r, i) => {
    const cells = [i + 1, r.name, r.email || "", dollars(r.totalDiffCents), iso(r.startedAt), iso(r.finishedAt)];
    ITEMS.forEach((item, round) => {
      const g = r.guesses.find((x) => x.round === round);
      cells.push(dollars(g?.guessCents), dollars(item.priceCents), dollars(g?.diffCents));
    });
    lines.push(cells.map(csvCell).join(","));
  });
  const date = new Date().toISOString().slice(0, 10);
  return {
    status: 200,
    raw: {
      contentType: "text/csv; charset=utf-8",
      filename: `festive-price-is-right-leaderboard-${date}.csv`,
      body: "\uFEFF" + lines.join("\r\n") + "\r\n", // BOM so Excel reads the file as UTF-8
    },
  };
}
