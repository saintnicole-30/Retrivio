// Per-analyst storage: sources and saved configurations live in Supabase (retrivio_sources / retrivio_configs).
// Every call uses the SIGNED-IN ANALYST'S token, so Supabase's Row Level Security decides what they can
// see or change (see supabase/accounts.sql). The server adds no extra access of its own.
const express = require("express");

module.exports = function createApi({ SB, KEY, canUsePg, sameOrigin, connections = false }) {
  const router = express.Router();
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const TYPES = new Set(["postgrest", "rest", "file"]);

  async function db(req, path, { method = "GET", body } = {}) {
    const r = await fetch(SB + "/rest/v1" + path, {
      method, signal: AbortSignal.timeout(30000),
      headers: { apikey: KEY, Authorization: "Bearer " + req.user.token, "Content-Type": "application/json", Prefer: "return=representation" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const out = await r.json().catch(() => null);
    if (!r.ok) {
      const e = Error(out?.message || "Database error " + r.status);
      e.status = r.status >= 500 ? 502 : r.status;
      throw e;
    }
    return out;
  }
  const route = fn => async (req, res) => {
    try { res.json(await fn(req, res)); }
    catch (e) { res.status(e.status || 500).json({ message: e.message }); }
  };
  const bad = msg => Object.assign(Error(msg), { status: 400 });
  const text = (x, max) => typeof x === "string" && x.trim().length > 0 && x.length <= max;

  router.use(sameOrigin);
  router.use(express.json({ limit: "25mb" })); // uploaded files are stored with their rows

  router.get("/me", route(async req => ({ email: req.user.email, pgAllowed: await canUsePg(req.user.session), connections })));

  // ---------- sources ----------
  // The list is sent WITHOUT file rows (only their count): signing in stays fast and uses little data.
  // Rows are fetched per source with GET /sources/:id when the analyst actually retrieves data.
  const META = "id,name,type,cfg,cols,row_count,created_at";
  router.get("/sources", route(req => db(req, `/retrivio_sources?select=${META}&owner=eq.${req.user.id}&order=created_at`)));
  router.get("/sources/:id", route(async req => {
    if (!UUID.test(req.params.id)) throw bad("Invalid id.");
    // RLS allows: own sources, and sources used by a configuration a teammate shared.
    const r = await db(req, `/retrivio_sources?select=${META},owner,rows&id=eq.${req.params.id}`);
    if (!r.length) throw Object.assign(Error("This source was removed, or its configuration is no longer shared."), { status: 404 });
    const { owner, ...s } = r[0];
    return { ...s, mine: owner === req.user.id };
  }));
  router.post("/sources", route(async req => {
    const { name, type, cfg = {}, cols = [], rows = null } = req.body || {};
    if (!text(name, 200)) throw bad("Source name is required.");
    if (!TYPES.has(type)) throw bad("Unknown source type.");
    if (typeof cfg !== "object" || !Array.isArray(cols) || (rows !== null && !Array.isArray(rows))) throw bad("Invalid source data.");
    const row_count = Array.isArray(rows) ? rows.length : null;
    return (await db(req, `/retrivio_sources?select=${META}`, { method: "POST", body: { name, type, cfg, cols, rows, row_count } }))[0];
  }));
  router.delete("/sources/:id", route(async req => {
    if (!UUID.test(req.params.id)) throw bad("Invalid id.");
    const gone = await db(req, "/retrivio_sources?select=id&id=eq." + req.params.id, { method: "DELETE" });
    if (!gone.length) throw Object.assign(Error("Not found."), { status: 404 });
    return { ok: true };
  }));

  // ---------- saved configurations (own + shared by teammates) ----------
  router.get("/configs", route(async req => {
    const list = await db(req, "/retrivio_configs?select=id,owner,owner_email,name,body,shared,created_at,updated_at&order=created_at");
    return list.map(({ owner, ...c }) => ({ ...c, mine: owner === req.user.id }));
  }));
  router.post("/configs", route(async req => {
    const { name, body } = req.body || {};
    if (!text(name, 200)) throw bad("Configuration name is required.");
    if (!body || typeof body !== "object") throw bad("Invalid configuration.");
    const c = (await db(req, "/retrivio_configs?select=id,owner_email,name,body,shared,created_at,updated_at", { method: "POST", body: { name, body } }))[0];
    return { ...c, mine: true };
  }));
  router.patch("/configs/:id", route(async req => {
    if (!UUID.test(req.params.id)) throw bad("Invalid id.");
    if (typeof req.body?.shared !== "boolean") throw bad("Only sharing can be changed.");
    const c = await db(req, "/retrivio_configs?select=id,shared&id=eq." + req.params.id, { method: "PATCH", body: { shared: req.body.shared } });
    if (!c.length) throw Object.assign(Error("Only the owner can change this configuration."), { status: 403 });
    return c[0];
  }));
  router.delete("/configs/:id", route(async req => {
    if (!UUID.test(req.params.id)) throw bad("Invalid id.");
    const gone = await db(req, "/retrivio_configs?select=id&id=eq." + req.params.id, { method: "DELETE" });
    if (!gone.length) throw Object.assign(Error("Only the owner can delete this configuration."), { status: 403 });
    return { ok: true };
  }));

  router.use((req, res) => res.status(404).json({ message: "Not found" }));
  return router;
};
