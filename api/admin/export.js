import { handler } from "../../lib/vercel.js";
import { adminExportCsv } from "../../lib/admin.js";
export default handler({ GET: ({ headers }) => adminExportCsv(headers["x-admin-key"]) });
