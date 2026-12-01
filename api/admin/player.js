import { handler } from "../../lib/vercel.js";
import { deletePlayer } from "../../lib/game.js";
export default handler({ DELETE: ({ query, headers }) => deletePlayer(query.name, headers["x-admin-key"]) });
