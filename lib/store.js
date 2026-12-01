import crypto from "node:crypto";

export class ConflictError extends Error {}
export class NotFoundError extends Error {}

// ---------- In-memory store (local testing only, data is lost on restart) ----------
class MemoryStore {
  constructor() {
    this.players = [];
    this.nextId = 1;
  }
  async init() {}
  async createPlayer(name, nameKey) {
    if (this.players.some((p) => p.nameKey === nameKey)) throw new ConflictError("name taken");
    const player = {
      id: this.nextId++, name, nameKey, token: crypto.randomUUID(),
      startedAt: new Date(), finishedAt: null, totalDiffCents: null, guesses: [],
    };
    this.players.push(player);
    return { token: player.token, name: player.name };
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
  async leaderboard() {
    return this.players
      .filter((p) => p.finishedAt)
      .sort((a, b) => a.totalDiffCents - b.totalDiffCents || a.finishedAt - b.finishedAt)
      .map((p) => ({ name: p.name, nameKey: p.nameKey, totalDiffCents: p.totalDiffCents }));
  }
  async deletePlayer(nameKey) {
    const before = this.players.length;
    this.players = this.players.filter((p) => p.nameKey !== nameKey);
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
        name_key TEXT NOT NULL UNIQUE,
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
    `);
    } catch (err) {
      // Two instances creating the tables at the same moment can race; the tables exist either way.
      if (err.code !== "23505" && err.code !== "42P07") throw err;
    }
  }
  async createPlayer(name, nameKey) {
    const token = crypto.randomUUID();
    try {
      await this.pool.query(
        "INSERT INTO players (name, name_key, token) VALUES ($1, $2, $3)",
        [name, nameKey, token],
      );
    } catch (err) {
      if (err.code === "23505") throw new ConflictError("name taken");
      throw err;
    }
    return { token, name };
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
      `SELECT name, name_key, total_diff_cents FROM players
       WHERE finished_at IS NOT NULL
       ORDER BY total_diff_cents ASC, finished_at ASC
       LIMIT 200`,
    );
    return rows.map((r) => ({ name: r.name, nameKey: r.name_key, totalDiffCents: r.total_diff_cents }));
  }
  async deletePlayer(nameKey) {
    const res = await this.pool.query("DELETE FROM players WHERE name_key = $1", [nameKey]);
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
