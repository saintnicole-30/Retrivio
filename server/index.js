// Retrivio standalone server: serves the frontend, analyst accounts, per-analyst storage,
// and a read-only PostgREST proxy.
// Run:  cd server && npm install && npm start   ->  http://localhost:8080
//
// Sign-in modes (picked automatically):
//   accounts  - SUPABASE_SECRET_KEY + a Supabase URL are set: each analyst has an email/password account
//   password  - only APP_PASSWORD is set: one shared password (for setups without Supabase)
//   open      - neither: no sign-in (local use only)
require("dotenv").config({ quiet: true });
const path = require("path");
const crypto = require("crypto");
const express = require("express");

const PORT = Number(process.env.PORT) || 8080;
const POSTGREST_URL = (process.env.POSTGREST_URL || "http://localhost:3000").replace(/\/+$/, "");
const SECRET = (process.env.SUPABASE_SECRET_KEY || "").trim();
// Supabase project URL: SUPABASE_URL, or worked out from a Supabase POSTGREST_URL (https://<ref>.supabase.co/rest/v1)
const SB = (process.env.SUPABASE_URL || (/^https:\/\/[a-z0-9-]+\.supabase\.co\/rest\/v1$/i.test(POSTGREST_URL) ? POSTGREST_URL.replace(/\/rest\/v1$/, "") : "")).replace(/\/+$/, "");
const ACCOUNTS = !!(SB && SECRET);
const APP_PASSWORD = ACCOUNTS ? "" : process.env.APP_PASSWORD || "";
// Who may read the shared database through /pg (accounts mode): confirmed emails, comma-separated; "*" = every account.
const PG_ALLOWED = (process.env.PG_ALLOWED_EMAILS || "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
let POSTGREST_HEADERS = {};                                    // secret headers added server-side, e.g. {"apikey":"..."}
try { POSTGREST_HEADERS = JSON.parse(process.env.POSTGREST_HEADERS || "{}"); }
catch { console.error("POSTGREST_HEADERS is not valid JSON - ignored"); }
if (SECRET) POSTGREST_HEADERS.apikey = SECRET;                 // Supabase's REST API wants its key as "apikey"
const ROOT = path.join(__dirname, "..");

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1); // behind Render/Railway/Nginx: correct https detection for secure cookies

app.use((req, res, next) => {
  res.set({ "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin" });
  next();
});

app.get("/health", (req, res) => res.json({ ok: true }));

// Keep-alive + monitoring: runs one tiny query on the database (supabase/keepalive.sql), so Supabase's free plan
// sees activity and doesn't pause the project. An outside scheduler (cron-job.org) opens this every few hours;
// it answers 503 when the database can't be reached, so the scheduler can email an alert.
// Public on purpose (schedulers can't sign in); the database is queried at most once a minute.
let lastPing = { at: 0, ok: false };
app.get("/health/db", async (req, res) => {
  if (Date.now() - lastPing.at > 60e3) {
    try {
      const r = await fetch(POSTGREST_URL + "/rpc/retrivio_ping", { headers: POSTGREST_HEADERS, signal: AbortSignal.timeout(20000) });
      lastPing = { at: Date.now(), ok: r.ok };
      if (!r.ok) console.error("keep-alive ping failed: HTTP", r.status);
    } catch (e) {
      lastPing = { at: Date.now(), ok: false };
      console.error("keep-alive ping failed:", e.cause?.code || e.message);
    }
  }
  res.set("Cache-Control", "no-store").status(lastPing.ok ? 200 : 503)
    .json({ ok: lastPing.ok, database: lastPing.ok ? "reachable" : "not reachable", checked: new Date(lastPing.at).toISOString() });
});

// Public files needed by the sign-in page
app.use("/assets", express.static(path.join(ROOT, "assets")));
app.use("/css", express.static(path.join(ROOT, "css")));
// User guide: open to everyone, so people can read it before signing up
app.get(["/help", "/help.html"], (req, res) => res.sendFile(path.join(ROOT, "help.html")));

// ---------- Sign-in ----------
let canUsePg = async () => true;
if (ACCOUNTS) {
  const auth = require("./auth")({ SB, KEY: SECRET, PG_ALLOWED, APP_URL: (process.env.APP_URL || "").replace(/\/+$/, "") });
  const loginPage = (req, res) => res.sendFile(path.join(ROOT, "login.html"));
  app.get("/login", loginPage);
  app.get("/auth/callback", loginPage);
  app.use(auth.router);
  app.use(auth.requireUser);
  canUsePg = req => auth.canUsePg(req.user.session);
  // Phase 2: analysts own connections (keys encrypted with CONNECTIONS_SECRET). Internal addresses are only
  // reachable when developing locally, or when ALLOW_PRIVATE_CONNECTIONS=1 is set on purpose.
  const allowInternal = process.env.ALLOW_PRIVATE_CONNECTIONS === "1" || process.env.NODE_ENV !== "production";
  const conns = require("./connections")({ SB, KEY: SECRET, SECRET: process.env.CONNECTIONS_SECRET || "", sameOrigin: auth.sameOrigin, allowInternal });
  if (!conns.enabled) console.warn("Note: CONNECTIONS_SECRET is missing or shorter than 32 characters - analysts cannot add their own connections.");
  app.use("/api/connections", conns.api);
  app.use("/c/:id", conns.proxy);
  app.use("/api", require("./api")({ SB, KEY: SECRET, canUsePg: s => auth.canUsePg(s), sameOrigin: auth.sameOrigin, connections: conns.enabled }));
  if (!PG_ALLOWED.length) console.warn("Note: PG_ALLOWED_EMAILS is empty - nobody can read the shared database through /pg.");
} else if (APP_PASSWORD) {
  // One shared password (setups without Supabase)
  const COOKIE = "retrivio_session";
  const token = crypto.createHmac("sha256", APP_PASSWORD).update("retrivio-session-v1").digest("hex");
  const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const cookieOf = req => (req.headers.cookie || "").split(/;\s*/).find(c => c.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1) || "";
  const page = err => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Retrivio · Sign in</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="assets/favicon.png">
<style>body{font-family:system-ui,sans-serif;background:#f4f6fa;display:grid;place-items:center;min-height:100vh;margin:0}
form{background:#fff;padding:28px;border-radius:12px;box-shadow:0 4px 20px #0001;width:min(320px,90vw)}img{height:40px}
input,button{width:100%;box-sizing:border-box;padding:10px;margin-top:12px;font-size:15px;border-radius:8px;border:1px solid #ccd}
button{background:#2563eb;color:#fff;border:0;cursor:pointer}.e{color:#c00;font-size:14px;margin-top:10px}</style></head>
<body><form method="post" action="login"><img src="assets/logo.png" alt="Retrivio"><input type="password" name="password"
placeholder="Password" autofocus required><button>Sign in</button>${err ? '<div class="e">Wrong password</div>' : ""}</form></body></html>`;
  app.get("/login", (req, res) => res.send(page(false)));
  app.post("/login", express.urlencoded({ extended: false, limit: "2kb" }), async (req, res) => {
    if (same(String(req.body?.password || ""), APP_PASSWORD)) {
      res.cookie(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: req.secure, maxAge: 30 * 864e5 });
      return res.redirect("./");
    }
    await new Promise(r => setTimeout(r, 1000)); // slow down password guessing
    res.status(401).send(page(true));
  });
  app.get("/logout", (req, res) => { res.clearCookie(COOKIE); res.redirect("login"); });
  app.use((req, res, next) => {
    if (same(cookieOf(req), token)) return next();
    if (req.path.startsWith("/pg")) return res.status(401).json({ message: "Session expired. Reload the page and sign in." });
    res.redirect("/login");
  });
} else if (process.env.NODE_ENV === "production") {
  console.warn("WARNING: no sign-in configured - anyone with the link can use this app and read your data.");
}

// Without accounts the app keeps its work in the browser; tell it so (instead of a 404 in the console).
if (!ACCOUNTS) app.get("/api/me", (req, res) => res.json({ accounts: false }));

// ---------- Frontend ----------
// Only these folders are public, so server/ (.env, node_modules), postgrest/ and supabase/ stay private.
app.get("/", (req, res) => res.sendFile(path.join(ROOT, "index.html")));
app.use("/js", express.static(path.join(ROOT, "js")));
// SheetJS served locally, so Excel import/export works without internet.
app.get("/vendor/xlsx.full.min.js", (req, res) =>
  res.sendFile(require.resolve("xlsx/dist/xlsx.full.min.js")));

// ---------- Same-origin PostgREST proxy (read-only) ----------
// The browser talks to /pg, so no CORS is needed and PostgREST/DB keys never reach the browser.
// Retrivio's own storage tables (retrivio_*) are hidden: they are app data, not data sources.
const FORWARD = ["accept", "authorization", "prefer", "range", "accept-profile"];
const HIDDEN = /^retrivio_/;
app.use("/pg", async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).json({ message: "Read-only proxy" });
  if (!(await canUsePg(req).catch(() => false)))
    return res.status(403).json({ message: "Your account can't use the shared database. Ask the admin to add your email, or connect your own data (file, REST API, or your own PostgREST URL)." });
  const table = decodeURIComponent(req.path.split("/")[1] || "");
  if (HIDDEN.test(table)) return res.status(404).json({ message: "Not found" });
  const headers = { ...POSTGREST_HEADERS };
  for (const h of FORWARD) if (req.headers[h]) headers[h] = req.headers[h];
  // In accounts mode the browser's cookie session is the analyst's; never forward an Authorization header
  // that would replace the server key's access to the shared database.
  if (ACCOUNTS) delete headers.authorization;
  try {
    const r = await fetch(POSTGREST_URL + req.url, { method: req.method, headers, signal: AbortSignal.timeout(30000) });
    res.status(r.status);
    for (const h of ["content-type", "content-range"]) { const x = r.headers.get(h); if (x) res.set(h, x); }
    let buf = Buffer.from(await r.arrayBuffer());
    if (!table && r.ok && /json/.test(r.headers.get("content-type") || "")) {
      try { // remove hidden tables from the OpenAPI catalogue
        const j = JSON.parse(buf.toString("utf8"));
        for (const k of Object.keys(j.definitions || {})) if (HIDDEN.test(k)) delete j.definitions[k];
        for (const k of Object.keys(j.paths || {})) if (HIDDEN.test(k.replace(/^\//, ""))) delete j.paths[k];
        buf = Buffer.from(JSON.stringify(j));
      } catch { /* not OpenAPI JSON: pass through */ }
    }
    res.send(buf);
  } catch (e) {
    console.error("PostgREST proxy error:", e.cause?.code || e.message);
    res.status(502).json({ message: `The database API is not reachable (${e.cause?.code || "error"}). Check POSTGREST_URL on the server.` });
  }
});

app.use((req, res) => res.status(404).send("Not found"));

app.listen(PORT, () => {
  const mode = ACCOUNTS ? "analyst accounts" : APP_PASSWORD ? "shared password" : "no sign-in";
  console.log(`Retrivio running at http://localhost:${PORT} (${mode})`);
  console.log(`PostgREST proxy: /pg -> ${POSTGREST_URL}` + (ACCOUNTS ? ` (allowed: ${PG_ALLOWED.join(", ") || "nobody"})` : ""));
});
