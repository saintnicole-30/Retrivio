// Analyst accounts via Supabase Auth, handled on the server ("backend for frontend"):
// the browser only holds HttpOnly cookies; access/refresh tokens are never readable by page scripts.
const crypto = require("crypto");
const express = require("express");

const AT = "rv_at", RT = "rv_rt";           // cookie names: access token, refresh token
const MAX_AGE = 30 * 864e5;                 // stay signed in for 30 days (refresh token rotates)

module.exports = function createAuth({ SB, KEY, PG_ALLOWED, APP_URL }) {
  // ---------- token verification (ES256/RS256 against the project's public keys) ----------
  let keys = new Map(), keysAt = 0;
  async function publicKey(kid) {
    if (!keys.has(kid) || Date.now() - keysAt > 10 * 60e3) {
      const r = await fetch(SB + "/auth/v1/.well-known/jwks.json", { signal: AbortSignal.timeout(10000) });
      const j = await r.json();
      keys = new Map((j.keys || []).map(k => [k.kid, crypto.createPublicKey({ key: k, format: "jwk" })]));
      keysAt = Date.now();
    }
    return keys.get(kid);
  }
  const part = s => JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
  async function verify(token) {
    const p = String(token || "").split(".");
    if (p.length !== 3) return null;
    let head, claims;
    try { head = part(p[0]); claims = part(p[1]); } catch { return null; }
    if (head.alg !== "ES256" && head.alg !== "RS256") return null;
    const key = await publicKey(head.kid).catch(() => null);
    if (!key) return null;
    const sig = Buffer.from(p[2], "base64url"), data = Buffer.from(p[0] + "." + p[1]);
    const ok = crypto.verify("sha256", data, head.alg === "ES256" ? { key, dsaEncoding: "ieee-p1363" } : key, sig);
    if (!ok || claims.iss !== SB + "/auth/v1" || claims.aud !== "authenticated" || claims.role !== "authenticated") return null;
    return { claims, expired: !(claims.exp > Date.now() / 1000 + 30) };
  }

  // ---------- Supabase Auth API ----------
  const gotrue = (path, { method = "POST", body, token } = {}) =>
    fetch(SB + "/auth/v1" + path, {
      method, signal: AbortSignal.timeout(15000),
      headers: { apikey: KEY, "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const authError = b => {
    const m = b.msg || b.error_description || b.message || b.error || "";
    if (/rate limit/i.test(m) || b.error_code === "over_email_send_rate_limit")
      return "Retrivio can't send more emails right now (hourly email limit). Please try again in about an hour.";
    return m || "Something went wrong. Please try again.";
  };

  // ---------- cookies ----------
  const readCookie = (req, name) =>
    (req.headers.cookie || "").split(/;\s*/).find(c => c.startsWith(name + "="))?.slice(name.length + 1) || "";
  function setSession(req, res, s) {
    const o = { httpOnly: true, sameSite: "lax", secure: req.secure, maxAge: MAX_AGE, path: "/" };
    res.cookie(AT, s.access_token, o);
    res.cookie(RT, s.refresh_token, o);
  }
  function clearSession(res) { res.clearCookie(AT, { path: "/" }); res.clearCookie(RT, { path: "/" }); }

  // One refresh per refresh token at a time (several requests can arrive together after expiry).
  const refreshing = new Map();
  async function session(req, res) {
    const at = readCookie(req, AT), rt = readCookie(req, RT);
    const v = at ? await verify(at) : null;
    if (v && !v.expired) return { claims: v.claims, token: at };
    if (!rt) return null;
    let p = refreshing.get(rt);
    if (!p) {
      p = gotrue("/token?grant_type=refresh_token", { body: { refresh_token: rt } });
      refreshing.set(rt, p);
      setTimeout(() => refreshing.delete(rt), 30e3);
    }
    const r = await p;
    const v2 = r.body.access_token ? await verify(r.body.access_token) : null;
    if (!v2) { clearSession(res); return null; }
    setSession(req, res, r.body);
    return { claims: v2.claims, token: r.body.access_token };
  }

  // Email confirmation is checked with Supabase (cached), so the /pg allow-list can't be claimed
  // by someone who signed up with another person's address.
  const confirmed = new Map();
  async function isConfirmed(s) {
    const c = confirmed.get(s.claims.sub);
    if (c && Date.now() - c.at < 10 * 60e3) return c.ok;
    const r = await gotrue("/user", { method: "GET", token: s.token });
    const ok = r.status === 200 && !!r.body.email_confirmed_at;
    confirmed.set(s.claims.sub, { ok, at: Date.now() });
    return ok;
  }
  const pgListed = email => PG_ALLOWED.includes("*") || PG_ALLOWED.includes(String(email || "").toLowerCase());
  async function canUsePg(s) { return pgListed(s.claims.email) && await isConfirmed(s); }

  // ---------- small in-memory rate limiter ----------
  // Counted per EMAIL (stops password guessing on any one account) and, with a much higher ceiling, per network.
  // A whole office or classroom shares one IP address, so a low per-IP limit would block group sign-ups.
  const hits = new Map();
  const limited = (key, max, windowMs) => {
    const now = Date.now(), h = (hits.get(key) || []).filter(t => now - t < windowMs);
    h.push(now); hits.set(key, h);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some(t => now - t < windowMs)) hits.delete(k);
    return h.length > max;
  };

  // ---------- routes ----------
  const router = express.Router();
  const json = express.json({ limit: "10kb" });
  // Requests that change something must come from this site (blocks cross-site form posts).
  const sameOrigin = (req, res, next) => {
    const o = req.get("origin");
    if (o && o !== `${req.protocol}://${req.get("host")}`) return res.status(403).json({ message: "Blocked: request from another site." });
    next();
  };
  const appUrl = req => APP_URL || `${req.protocol}://${req.get("host")}`;
  const emailOk = e => typeof e === "string" && e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
  const pwOk = p => typeof p === "string" && p.length >= 8 && p.length <= 72;

  router.post("/auth/login", sameOrigin, json, async (req, res) => {
    const { email, password } = req.body || {};
    const who = String(email || "").trim().toLowerCase();
    if (limited("login:" + who, 10, 10 * 60e3) || limited("login-ip:" + req.ip, 100, 10 * 60e3))
      return res.status(429).json({ message: "Too many sign-in attempts. Wait 10 minutes and try again." });
    if (!emailOk(email) || typeof password !== "string") return res.status(400).json({ message: "Enter your email and password." });
    const r = await gotrue("/token?grant_type=password", { body: { email: email.trim(), password } });
    if (!r.body.access_token) {
      const notConfirmed = /not confirmed/i.test(authError(r.body));
      return res.status(401).json({ message: notConfirmed ? "Please confirm your email first: open the link we sent you." : "Wrong email or password." });
    }
    setSession(req, res, r.body);
    res.json({ ok: true });
  });

  router.post("/auth/signup", sameOrigin, json, async (req, res) => {
    const { email, password } = req.body || {};
    const who = String(email || "").trim().toLowerCase();
    if (limited("signup:" + who, 3, 60 * 60e3)) return res.status(429).json({ message: "Too many sign-up attempts for this email. Try again in an hour, or check your inbox for the confirmation link." });
    if (limited("signup-ip:" + req.ip, 30, 60 * 60e3)) return res.status(429).json({ message: "Too many sign-ups from this network in the last hour. Try again later." });
    if (!emailOk(email)) return res.status(400).json({ message: "Enter a valid email address." });
    if (!pwOk(password)) return res.status(400).json({ message: "Use a password of at least 8 characters." });
    const r = await gotrue("/signup?redirect_to=" + encodeURIComponent(appUrl(req) + "/auth/callback"), { body: { email: email.trim(), password } });
    if (r.status >= 400) return res.status(400).json({ message: authError(r.body) });
    // Never sign in straight from sign-up: the account must be confirmed by email first.
    res.json({ ok: true, message: "Check your email and open the confirmation link, then sign in." });
  });

  router.post("/auth/forgot", sameOrigin, json, async (req, res) => {
    const { email } = req.body || {};
    const who = String(email || "").trim().toLowerCase();
    if (limited("forgot:" + who, 3, 60 * 60e3) || limited("forgot-ip:" + req.ip, 30, 60 * 60e3))
      return res.status(429).json({ message: "Too many reset requests. Try again in an hour, or check your inbox for the last link." });
    if (!emailOk(email)) return res.status(400).json({ message: "Enter a valid email address." });
    await gotrue("/recover?redirect_to=" + encodeURIComponent(appUrl(req) + "/auth/callback"), { body: { email: email.trim() } });
    // Same answer whether or not the account exists (doesn't reveal who has an account).
    res.json({ ok: true, message: "If that email has an account, a reset link is on its way." });
  });

  // The confirmation / reset email links land on /auth/callback with tokens in the URL #fragment;
  // the page posts them here once, and they become HttpOnly cookies.
  router.post("/auth/session", sameOrigin, json, async (req, res) => {
    const { access_token, refresh_token } = req.body || {};
    const v = await verify(access_token);
    if (!v || v.expired || typeof refresh_token !== "string") return res.status(400).json({ message: "This link is invalid or has expired. Request a new one." });
    setSession(req, res, { access_token, refresh_token });
    res.json({ ok: true });
  });

  router.post("/auth/password", sameOrigin, json, async (req, res) => {
    const s = await session(req, res);
    if (!s) return res.status(401).json({ message: "Your reset link expired. Request a new one." });
    if (!pwOk(req.body?.password)) return res.status(400).json({ message: "Use a password of at least 8 characters." });
    const r = await gotrue("/user", { method: "PUT", token: s.token, body: { password: req.body.password } });
    if (r.status >= 400) return res.status(400).json({ message: authError(r.body) });
    res.json({ ok: true });
  });

  async function logout(req, res) {
    const at = readCookie(req, AT);
    if (at) await gotrue("/logout?scope=local", { token: at }).catch(() => {});
    clearSession(res);
  }
  router.post("/auth/logout", sameOrigin, async (req, res) => { await logout(req, res); res.json({ ok: true }); });
  router.get("/logout", async (req, res) => { await logout(req, res); res.redirect("/login"); });

  // Gate for everything after this point: pages redirect to /login, API calls get 401.
  async function requireUser(req, res, next) {
    try {
      const s = await session(req, res);
      if (s) { req.user = { id: s.claims.sub, email: s.claims.email, token: s.token, session: s }; return next(); }
    } catch (e) { console.error("session check failed:", e.message); }
    if (req.path.startsWith("/api") || req.path.startsWith("/pg")) return res.status(401).json({ message: "Session expired. Reload the page and sign in." });
    res.redirect("/login");
  }

  return { router, requireUser, canUsePg, pgListed, sameOrigin };
};
