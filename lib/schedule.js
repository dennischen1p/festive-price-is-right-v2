// Closing time for submissions.
// 1. If the host set a closing time (or removed it) on the /admin page, that wins.
// 2. Otherwise the optional GAME_CLOSES_AT environment variable is used, for example
//    2026-12-02T17:00:00-05:00 (date, time, and time zone offset).
// 3. Otherwise the game stays open.

export class ConfigError extends Error {}

export const CLOSES_AT_SETTING = "closes_at";
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

export function getEnvClosesAt() {
  const raw = (process.env.GAME_CLOSES_AT || "").trim();
  if (!raw) return null;
  const date = new Date(raw);
  if (!ISO_WITH_OFFSET.test(raw) || Number.isNaN(date.getTime())) {
    throw new ConfigError(
      `GAME_CLOSES_AT is invalid ("${raw}"). Use a format like 2026-12-02T17:00:00-05:00, or set the closing time on the /admin page instead.`,
    );
  }
  return date;
}

// Returns { closesAt: Date|null, source: "host" | "env" | "none" }
export async function resolveClosesAt(store) {
  const saved = await store.getSetting(CLOSES_AT_SETTING);
  if (saved !== null) {
    // An empty value means the host chose "no deadline", which overrides GAME_CLOSES_AT.
    const date = saved ? new Date(saved) : null;
    return { closesAt: date && !Number.isNaN(date.getTime()) ? date : null, source: "host" };
  }
  const env = getEnvClosesAt();
  return { closesAt: env, source: env ? "env" : "none" };
}

export async function scheduleInfo(store, now = new Date()) {
  const { closesAt } = await resolveClosesAt(store);
  return {
    closesAt: closesAt ? closesAt.toISOString() : null,
    closed: closesAt ? now >= closesAt : false,
    serverTime: now.toISOString(),
  };
}

export const CLOSED_ERROR = { error: "Submissions are closed. Thanks for playing!", closed: true };
