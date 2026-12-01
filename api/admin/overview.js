import { handler } from "../../lib/vercel.js";
import { adminOverview } from "../../lib/admin.js";
export default handler({ GET: ({ headers }) => adminOverview(headers["x-admin-key"]) });
