// Retrivio standalone server: serves the frontend and proxies PostgREST (read-only).
// Run:  cd server && npm install && npm start   ->  http://localhost:8080
require("dotenv").config({ quiet: true });
const path = require("path");
const crypto = require("crypto");
const express = require("express");

const PORT = Number(process.env.PORT) || 8080;
const POSTGREST_URL = (process.env.POSTGREST_URL || "http://localhost:3000").replace(/\/+$/, "");
const APP_PASSWORD = process.env.APP_PASSWORD || "";           // set this before sharing a public link
let POSTGREST_HEADERS = {};                                    // secret headers added server-side, e.g. {"apikey":"..."}
try { POSTGREST_HEADERS = JSON.parse(process.env.POSTGREST_HEADERS || "{}"); }
catch { console.error("POSTGREST_HEADERS is not valid JSON - ignored"); }
// Supabase shortcut: its REST API (PostgREST) wants the key in an "apikey" header.
if (process.env.SUPABASE_SECRET_KEY) POSTGREST_HEADERS.apikey = process.env.SUPABASE_SECRET_KEY.trim();
const ROOT = path.join(__dirname, "..");

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1); // behind Render/Railway/Nginx: correct https detection for secure cookies

app.use((req, res, next) => {
  res.set({ "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin" });
  next();
});

app.get("/health", (req, res) => res.json({ ok: true }));

// ---------- Password gate (on when APP_PASSWORD is set) ----------
const COOKIE = "retrivio_session";
const token = APP_PASSWORD && crypto.createHmac("sha256", APP_PASSWORD).update("retrivio-session-v1").digest("hex");
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const cookieOf = req => (req.headers.cookie || "").split(/;\s*/).find(c => c.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1) || "";
const loginPage = err => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Retrivio · Sign in</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="assets/favicon.png">
<style>body{font-family:system-ui,sans-serif;background:#f4f6fa;display:grid;place-items:center;min-height:100vh;margin:0}
form{background:#fff;padding:28px;border-radius:12px;box-shadow:0 4px 20px #0001;width:min(320px,90vw)}img{height:40px}
input,button{width:100%;box-sizing:border-box;padding:10px;margin-top:12px;font-size:15px;border-radius:8px;border:1px solid #ccd}
button{background:#2563eb;color:#fff;border:0;cursor:pointer}.e{color:#c00;font-size:14px;margin-top:10px}</style></head>
<body><form method="post" action="login"><img src="assets/logo.png" alt="Retrivio"><input type="password" name="password"
placeholder="Password" autofocus required><button>Sign in</button>${err ? '<div class="e">Wrong password</div>' : ""}</form></body></html>`;

if (APP_PASSWORD) {
  app.use("/assets", express.static(path.join(ROOT, "assets"))); // logo on the login page
  app.get("/login", (req, res) => res.send(loginPage(false)));
  app.post("/login", express.urlencoded({ extended: false, limit: "2kb" }), async (req, res) => {
    if (same(String(req.body?.password || ""), APP_PASSWORD)) {
      res.cookie(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: req.secure, maxAge: 30 * 864e5 });
      return res.redirect("./");
    }
    await new Promise(r => setTimeout(r, 1000)); // slow down password guessing
    res.status(401).send(loginPage(true));
  });
  app.get("/logout", (req, res) => { res.clearCookie(COOKIE); res.redirect("login"); });
  app.use((req, res, next) => {
    if (same(cookieOf(req), token)) return next();
    if (req.path.startsWith("/pg")) return res.status(401).json({ message: "Session expired. Reload the page and sign in." });
    res.redirect("/login");
  });
} else if (process.env.NODE_ENV === "production") {
  console.warn("WARNING: APP_PASSWORD is not set - anyone with the link can use this app and read your data.");
}

// ---------- Frontend ----------
// Only these folders are public, so server/ (.env, node_modules) and postgrest/ stay private.
app.get("/", (req, res) => res.sendFile(path.join(ROOT, "index.html")));
for (const dir of ["css", "js", "assets"]) app.use("/" + dir, express.static(path.join(ROOT, dir)));
// SheetJS served locally, so Excel import/export works without internet.
app.get("/vendor/xlsx.full.min.js", (req, res) =>
  res.sendFile(require.resolve("xlsx/dist/xlsx.full.min.js")));

// ---------- Same-origin PostgREST proxy (read-only) ----------
// The browser talks to /pg, so no CORS is needed and PostgREST/DB keys never reach the browser.
const FORWARD = ["accept", "authorization", "prefer", "range", "accept-profile"];
app.use("/pg", async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).json({ message: "Read-only proxy" });
  const headers = { ...POSTGREST_HEADERS };
  for (const h of FORWARD) if (req.headers[h]) headers[h] = req.headers[h];
  try {
    const r = await fetch(POSTGREST_URL + req.url, { method: req.method, headers, signal: AbortSignal.timeout(30000) });
    res.status(r.status);
    for (const h of ["content-type", "content-range"]) { const x = r.headers.get(h); if (x) res.set(h, x); }
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    console.error("PostgREST proxy error:", e.cause?.code || e.message);
    res.status(502).json({ message: `The database API is not reachable (${e.cause?.code || "error"}). Check POSTGREST_URL on the server.` });
  }
});

app.use((req, res) => res.status(404).send("Not found"));

app.listen(PORT, () => {
  console.log(`Retrivio running at http://localhost:${PORT}` + (APP_PASSWORD ? " (password protected)" : ""));
  console.log(`PostgREST proxy: /pg -> ${POSTGREST_URL}`);
});
