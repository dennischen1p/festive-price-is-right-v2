// Optional closing time for submissions.
// Set GAME_CLOSES_AT to an ISO 8601 date and time WITH a time zone offset, for example:
//   2026-12-02T17:00:00-05:00   (5:00 PM Eastern, standard time)
//   2026-12-02T22:00:00Z        (same moment in UTC)
// Leave it unset to keep the game open indefinitely.

export class ConfigError extends Error {}

const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

export function getClosesAt() {
  const raw = (process.env.GAME_CLOSES_AT || "").trim();
  if (!raw) return null;
  const date = new Date(raw);
  if (!ISO_WITH_OFFSET.test(raw) || Number.isNaN(date.getTime())) {
    throw new ConfigError(
      `GAME_CLOSES_AT is invalid ("${raw}"). Use a format like 2026-12-02T17:00:00-05:00 (date, time, and time zone offset).`,
    );
  }
  return date;
}

export function scheduleInfo(now = new Date()) {
  const closesAt = getClosesAt();
  return {
    closesAt: closesAt ? closesAt.toISOString() : null,
    closed: closesAt ? now >= closesAt : false,
    serverTime: now.toISOString(),
  };
}

export const CLOSED_ERROR = { error: "Submissions are closed. Thanks for playing!", closed: true };
