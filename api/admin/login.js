import { handler } from "../../lib/vercel.js";
import { adminLogin } from "../../lib/admin.js";
export default handler({ POST: ({ body }) => adminLogin(body.key) });
