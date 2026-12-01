import crypto from "node:crypto";

export class ConflictError extends Error {}
export class NotFoundError extends Error {}

// ---------- In-memory store (local testing only, data is lost on restart) ----------
class MemoryStore {
  constructor() {
    this.players = [];
    this.nextId = 1;
    this.settings = new Map();
  }
  async init() {}
  async getSetting(key) {
    return this.settings.has(key) ? this.settings.get(key) : null;
  }
  async setSetting(key, value) {
    this.settings.set(key, value);
  }
  async deleteSetting(key) {
    this.settings.delete(key);
  }
  async createPlayer(name, email) {
    if (this.players.some((p) => p.email === email)) throw new ConflictError("email taken");
    const player = {
      id: this.nextId++, name, email, token: crypto.randomUUID(),
      startedAt: new Date(), finishedAt: null, totalDiffCents: null, guesses: [],
    };
    this.players.push(player);
    return { token: player.token };
  }
  async getGame(token) {
    const p = this.players.find((x) => x.token === token);
    if (!p) return null;
    return {
      name: p.name, finished: p.finishedAt !== null, totalDiffCents: p.totalDiffCents,
      guesses: p.guesses.map((g) => ({ ...g })),
    };
  }
  async addGuess(token, round, guessCents, priceCents, totalRounds) {
    const p = this.players.find((x) => x.token === token);
    if (!p) throw new NotFoundError("player not found");
    if (p.finishedAt || round !== p.guesses.length) throw new ConflictError("round already answered");
    const diffCents = Math.abs(guessCents - priceCents);
    p.guesses.push({ round, guessCents, diffCents });
    const total = p.guesses.reduce((s, g) => s + g.diffCents, 0);
    if (p.guesses.length === totalRounds) { p.finishedAt = new Date(); p.totalDiffCents = total; }
    return { diffCents, totalDiffCents: total, finished: p.finishedAt !== null };
  }
  #finishedSorted() {
    return this.players
      .filter((p) => p.finishedAt)
      .sort((a, b) => a.totalDiffCents - b.totalDiffCents || a.finishedAt - b.finishedAt);
  }
  async leaderboard() {
    return this.#finishedSorted().map((p) => ({ name: p.name, token: p.token, totalDiffCents: p.totalDiffCents }));
  }
  async listPlayers() {
    const finished = this.#finishedSorted();
    const unfinished = this.players.filter((p) => !p.finishedAt).sort((a, b) => a.startedAt - b.startedAt);
    return [...finished, ...unfinished].map((p) => ({
      id: p.id, name: p.name, email: p.email, startedAt: p.startedAt, finishedAt: p.finishedAt,
      totalDiffCents: p.totalDiffCents, answered: p.guesses.length,
    }));
  }
  async exportRows() {
    return this.#finishedSorted().map((p) => ({
      name: p.name, email: p.email, totalDiffCents: p.totalDiffCents, startedAt: p.startedAt, finishedAt: p.finishedAt,
      guesses: p.guesses.map((g) => ({ ...g })),
    }));
  }
  async deletePlayer(id) {
    const before = this.players.length;
    this.players = this.players.filter((p) => p.id !== id);
    return before !== this.players.length;
  }
}

// ---------- PostgreSQL store (used when DATABASE_URL is set) ----------
class PostgresStore {
  constructor(connectionString) {
    this.connectionString = connectionString;
  }
  async init() {
    const { default: pg } = await import("pg");
    const ssl = process.env.DB_SSL === "false" ? false : { rejectUnauthorized: false };
    // Serverless (Vercel) runs many small instances, so keep each pool small.
    const max = process.env.VERCEL ? 2 : 10;
    this.pool = new pg.Pool({ connectionString: this.connectionString, ssl, max });
    for (let attempt = 1; ; attempt++) {
      try {
        await this.pool.query("SELECT 1");
        break;
      } catch (err) {
        if (attempt >= 10) throw err;
        console.log(`Database not ready (attempt ${attempt}): ${err.message}. Retrying in 3s...`);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
    try {
      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS players (
          id SERIAL PRIMARY KEY,
          name TEXT NOT NULL,
          name_key TEXT,
          email TEXT,
          token TEXT NOT NULL UNIQUE,
          started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          finished_at TIMESTAMPTZ,
          total_diff_cents INTEGER
        );
        CREATE TABLE IF NOT EXISTS guesses (
          player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
          round INTEGER NOT NULL,
          guess_cents INTEGER NOT NULL,
          diff_cents INTEGER NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (player_id, round)
        );
        CREATE TABLE IF NOT EXISTS settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        -- Upgrades from the earlier name-only version:
        ALTER TABLE players ADD COLUMN IF NOT EXISTS email TEXT;
        ALTER TABLE players DROP CONSTRAINT IF EXISTS players_name_key_key;
        ALTER TABLE players ALTER COLUMN name_key DROP NOT NULL;
        -- One game per work email (not case-sensitive)
        CREATE UNIQUE INDEX IF NOT EXISTS players_email_unique ON players (lower(email)) WHERE email IS NOT NULL;
      `);
    } catch (err) {
      // Two instances running this at the same moment can race; the result is the same either way.
      if (err.code !== "23505" && err.code !== "42P07") throw err;
    }
  }
  async getSetting(key) {
    const { rows } = await this.pool.query("SELECT value FROM settings WHERE key = $1", [key]);
    return rows.length ? rows[0].value : null;
  }
  async setSetting(key, value) {
    await this.pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [key, value],
    );
  }
  async deleteSetting(key) {
    await this.pool.query("DELETE FROM settings WHERE key = $1", [key]);
  }
  async createPlayer(name, email) {
    const token = crypto.randomUUID();
    try {
      await this.pool.query(
        "INSERT INTO players (name, name_key, email, token) VALUES ($1, $2, $3, $4)",
        [name, name.toLowerCase(), email, token],
      );
    } catch (err) {
      if (err.code === "23505") throw new ConflictError("email taken");
      throw err;
    }
    return { token };
  }
  async getGame(token) {
    const { rows } = await this.pool.query(
      "SELECT id, name, finished_at, total_diff_cents FROM players WHERE token = $1",
      [token],
    );
    if (rows.length === 0) return null;
    const p = rows[0];
    const g = await this.pool.query(
      "SELECT round, guess_cents, diff_cents FROM guesses WHERE player_id = $1 ORDER BY round",
      [p.id],
    );
    return {
      name: p.name,
      finished: p.finished_at !== null,
      totalDiffCents: p.total_diff_cents,
      guesses: g.rows.map((r) => ({ round: r.round, guessCents: r.guess_cents, diffCents: r.diff_cents })),
    };
  }
  async addGuess(token, round, guessCents, priceCents, totalRounds) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        "SELECT id, finished_at FROM players WHERE token = $1 FOR UPDATE",
        [token],
      );
      if (rows.length === 0) throw new NotFoundError("player not found");
      const player = rows[0];
      const countRes = await client.query(
        "SELECT COUNT(*)::int AS n, COALESCE(SUM(diff_cents), 0)::int AS total FROM guesses WHERE player_id = $1",
        [player.id],
      );
      const { n, total } = countRes.rows[0];
      if (player.finished_at || round !== n) throw new ConflictError("round already answered");
      const diffCents = Math.abs(guessCents - priceCents);
      await client.query(
        "INSERT INTO guesses (player_id, round, guess_cents, diff_cents) VALUES ($1, $2, $3, $4)",
        [player.id, round, guessCents, diffCents],
      );
      const newTotal = total + diffCents;
      const finished = n + 1 === totalRounds;
      if (finished) {
        await client.query(
          "UPDATE players SET finished_at = now(), total_diff_cents = $2 WHERE id = $1",
          [player.id, newTotal],
        );
      }
      await client.query("COMMIT");
      return { diffCents, totalDiffCents: newTotal, finished };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
  async leaderboard() {
    const { rows } = await this.pool.query(
      `SELECT name, token, total_diff_cents FROM players
       WHERE finished_at IS NOT NULL
       ORDER BY total_diff_cents ASC, finished_at ASC
       LIMIT 500`,
    );
    return rows.map((r) => ({ name: r.name, token: r.token, totalDiffCents: r.total_diff_cents }));
  }
  async listPlayers() {
    const { rows } = await this.pool.query(`
      SELECT p.id, p.name, p.email, p.started_at, p.finished_at, p.total_diff_cents, COUNT(g.round)::int AS answered
      FROM players p LEFT JOIN guesses g ON g.player_id = p.id
      GROUP BY p.id
      ORDER BY (p.finished_at IS NULL), p.total_diff_cents ASC, p.finished_at ASC, p.started_at ASC`);
    return rows.map((r) => ({
      id: r.id, name: r.name, email: r.email, startedAt: r.started_at, finishedAt: r.finished_at,
      totalDiffCents: r.total_diff_cents, answered: r.answered,
    }));
  }
  async exportRows() {
    const players = await this.pool.query(`
      SELECT id, name, email, total_diff_cents, started_at, finished_at FROM players
      WHERE finished_at IS NOT NULL
      ORDER BY total_diff_cents ASC, finished_at ASC`);
    if (players.rows.length === 0) return [];
    const ids = players.rows.map((p) => p.id);
    const guesses = await this.pool.query(
      "SELECT player_id, round, guess_cents, diff_cents FROM guesses WHERE player_id = ANY($1) ORDER BY round",
      [ids],
    );
    const byPlayer = new Map(ids.map((id) => [id, []]));
    for (const g of guesses.rows) {
      byPlayer.get(g.player_id).push({ round: g.round, guessCents: g.guess_cents, diffCents: g.diff_cents });
    }
    return players.rows.map((p) => ({
      name: p.name, email: p.email, totalDiffCents: p.total_diff_cents, startedAt: p.started_at, finishedAt: p.finished_at,
      guesses: byPlayer.get(p.id),
    }));
  }
  async deletePlayer(id) {
    const res = await this.pool.query("DELETE FROM players WHERE id = $1", [id]);
    return res.rowCount > 0;
  }
}

function createStore() {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.POSTGRES_URI;
  if (url) {
    console.log("Using PostgreSQL storage.");
    return new PostgresStore(url);
  }
  if (process.env.VERCEL) {
    throw new Error("DATABASE_URL is not set. Connect a Postgres database (for example Neon) to this Vercel project.");
  }
  console.warn("DATABASE_URL is not set. Using in-memory storage (data is lost on restart).");
  return new MemoryStore();
}

// One store per process (or per warm serverless instance), initialized on first use.
let readyPromise = null;
export function getStore() {
  if (!readyPromise) {
    readyPromise = (async () => {
      const store = createStore();
      await store.init();
      return store;
    })().catch((err) => {
      readyPromise = null; // allow a retry on the next request
      throw err;
    });
  }
  return readyPromise;
}
