import { handler } from "../../lib/vercel.js";
import { adminDeletePlayer } from "../../lib/admin.js";
export default handler({ DELETE: ({ query, headers }) => adminDeletePlayer(headers["x-admin-key"], query.id) });
