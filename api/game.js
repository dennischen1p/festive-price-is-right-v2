import { handler } from "../lib/vercel.js";
import { getGame } from "../lib/game.js";
export default handler({ GET: ({ query }) => getGame(query.token) });
