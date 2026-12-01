import { handler } from "../../lib/vercel.js";
import { adminSetClosesAt } from "../../lib/admin.js";
export default handler({ POST: ({ headers, body }) => adminSetClosesAt(headers["x-admin-key"], body) });
