import { handler } from "../lib/vercel.js";
import { listItems } from "../lib/game.js";
export default handler({ GET: async () => listItems() });
