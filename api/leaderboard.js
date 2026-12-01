import { handler } from "../lib/vercel.js";
import { leaderboard } from "../lib/game.js";
export default handler({ GET: ({ query }) => leaderboard(query.token) });
