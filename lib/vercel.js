import { ConfigError } from "./schedule.js";

// Small wrapper so each Vercel function handles methods and errors the same way.
export function handler(methods) {
  return async function (req, res) {
    res.setHeader("Cache-Control", "no-store");
    const fn = methods[req.method];
    if (!fn) {
      res.setHeader("Allow", Object.keys(methods).join(", "));
      return res.status(405).json({ error: "Method not allowed." });
    }
    try {
      let body = req.body;
      if (typeof body === "string") {
        try { body = JSON.parse(body); } catch { body = {}; }
      }
      const result = await fn({ query: req.query || {}, body: body || {}, headers: req.headers });
      if (result.raw) {
        res.setHeader("Content-Type", result.raw.contentType);
        if (result.raw.filename) {
          res.setHeader("Content-Disposition", `attachment; filename="${result.raw.filename}"`);
        }
        return res.status(result.status).send(result.raw.body);
      }
      return res.status(result.status).json(result.body);
    } catch (err) {
      console.error(err);
      const error = err instanceof ConfigError ? err.message : "Something went wrong. Please try again.";
      return res.status(500).json({ error });
    }
  };
}
