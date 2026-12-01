import { handler } from "../lib/vercel.js";
import { submitGuess } from "../lib/game.js";
export default handler({ POST: ({ body }) => submitGuess(body) });
