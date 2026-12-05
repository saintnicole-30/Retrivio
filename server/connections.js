// Phase 2: each analyst's own data connections.
//  * Secret headers (API keys, tokens) are encrypted with AES-256-GCM before they are stored, using a key
//    derived from CONNECTIONS_SECRET and bound to the owner's id. The database only ever holds ciphertext.
//  * The browser reaches a connection through /c/<id>/... ; the server decrypts the headers and makes the
//    request itself (read-only GET), so keys never reach the browser and CORS does not matter.
//  * SSRF protection: the server refuses to connect to loopback, private, link-local (cloud metadata) and
//    other internal addresses, checked at connect time (also stops DNS tricks), and never follows redirects.
const crypto = require("crypto");
const dns = require("dns");
const net = require("net");
const http = require("http");
const https = require("https");
const express = require("express");

// ---------- address checks ----------
function isInternal(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||   // carrier-grade NAT
      (a === 169 && b === 254) ||             // link-local, incl. cloud metadata 169.254.169.254
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  const x = String(ip).toLowerCase();
  if (x === "::" || x === "::1") return true;
  const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isInternal(mapped[1]);
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x) || x.startsWith("64:ff9b:") || x.startsWith("2001:db8");
}

function makeLookup(allowInternal) {
  return (hostname, opts, cb) => {
    if (typeof opts === "function") { cb = opts; opts = {}; }
    dns.lookup(hostname, { ...opts, all: true }, (err, addrs) => {
      if (err) return cb(err);
      if (!allowInternal && addrs.some(a => isInternal(a.address)))
        return cb(Object.assign(Error("internal address blocked"), { code: "EBLOCKED" }));
      if (opts.all) return cb(null, addrs);
      cb(null, addrs[0].address, addrs[0].family);
    });
  };
}

// GET with SSRF guard, timeout, size cap and no redirects.
function safeGet(url, headers, { allowInternal = false, timeout = 30000, maxBytes = 50 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch { return reject(Object.assign(Error("Invalid URL"), { code: "EURL" })); }
    if (u.protocol !== "https:" && u.protocol !== "http:") return reject(Object.assign(Error("Only http(s) URLs"), { code: "EURL" }));
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(host) && !allowInternal && isInternal(host))
      return reject(Object.assign(Error("internal address blocked"), { code: "EBLOCKED" }));
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(u, {
      method: "GET", lookup: makeLookup(allowInternal), timeout,
      headers: { "Accept-Encoding": "identity", "User-Agent": "Retrivio", ...headers },
    }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400) {
        res.resume();
        return reject(Object.assign(Error("The server redirected to another address; use the final URL instead."), { code: "EREDIRECT" }));
      }
      const chunks = []; let size = 0;
      res.on("data", c => {
        size += c.length;
        if (size > maxBytes) { req.destroy(); reject(Object.assign(Error("Response is larger than 50 MB."), { code: "ETOOBIG" })); }
        else chunks.push(c);
      });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(Object.assign(Error("The data source took longer than 30 seconds."), { code: "ETIMEOUT" })));
    req.on("error", reject);
    req.end();
  });
}

// ---------- encryption ----------
function makeCrypto(secret) {
  const key = Buffer.from(crypto.hkdfSync("sha256", Buffer.from(secret), Buffer.from("retrivio"), Buffer.from("connections-v1"), 32));
  const b = x => Buffer.from(x).toString("base64url");
  return {
    seal(obj, owner) {
      const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", key, iv);
      c.setAAD(Buffer.from(owner));
      const ct = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
      return ["v1", b(iv), b(c.getAuthTag()), b(ct)].join(".");
    },
    open(str, owner) {
      const [v, iv, tag, ct] = String(str).split(".");
      if (v !== "v1") throw Error("unknown format");
      const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
      d.setAAD(Buffer.from(owner));
      d.setAuthTag(Buffer.from(tag, "base64url"));
      return JSON.parse(Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8"));
    },
  };
}

module.exports = function createConnections({ SB, KEY, SECRET, sameOrigin, allowInternal }) {
  const box = SECRET && SECRET.length >= 32 ? makeCrypto(SECRET) : null;
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const FIELDS = "id,name,kind,base_url,header_names,created_at";
  const fail = (status, message) => Object.assign(Error(message), { status });

  async function db(req, path, { method = "GET", body } = {}) {
    const r = await fetch(SB + "/rest/v1" + path, {
      method, signal: AbortSignal.timeout(30000),
      headers: { apikey: KEY, Authorization: "Bearer " + req.user.token, "Content-Type": "application/json", Prefer: "return=representation" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const out = await r.json().catch(() => null);
    if (!r.ok) throw fail(r.status >= 500 ? 502 : r.status, out?.message || "Database error " + r.status);
    return out;
  }

  // Short cache of decrypted connections (paging makes several requests in a row).
  const cache = new Map();
  async function connectionFor(req, id) {
    const k = req.user.id + ":" + id, hit = cache.get(k);
    if (hit && Date.now() - hit.at < 60e3) return hit.c;
    const rows = await db(req, `/retrivio_connections?select=id,kind,base_url,headers_enc&id=eq.${id}`);
    if (!rows.length) return null;
    const c = { ...rows[0], headers: rows[0].headers_enc ? box.open(rows[0].headers_enc, req.user.id) : {} };
    cache.set(k, { c, at: Date.now() });
    if (cache.size > 2000) cache.delete(cache.keys().next().value);
    return c;
  }

  // ---------- API: /api/connections ----------
  const api = express.Router();
  api.use(sameOrigin, express.json({ limit: "64kb" }));
  const route = fn => async (req, res) => {
    try { res.json(await fn(req, res)); } catch (e) { res.status(e.status || 500).json({ message: e.message }); }
  };
  const ready = () => { if (!box) throw fail(503, "Connections are not set up on this server yet (CONNECTIONS_SECRET is missing)."); };

  api.get("/", route(async req => { ready(); return db(req, `/retrivio_connections?select=${FIELDS}&order=created_at`); }));
  api.post("/", route(async req => {
    ready();
    const { name, kind, base_url, headers = {} } = req.body || {};
    if (typeof name !== "string" || !name.trim() || name.length > 200) throw fail(400, "Connection name is required.");
    if (kind !== "postgrest" && kind !== "rest") throw fail(400, "Unknown connection type.");
    let u;
    try { u = new URL(String(base_url || "").trim()); } catch { throw fail(400, "That is not a valid URL."); }
    if (!/^https?:$/.test(u.protocol)) throw fail(400, "Use an http:// or https:// address.");
    if (u.username || u.password) throw fail(400, "Put usernames and passwords in the headers, not in the URL.");
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (!allowInternal && (host === "localhost" || host.endsWith(".localhost") || (net.isIP(host) && isInternal(host))))
      throw fail(400, "Retrivio can't connect to local or private network addresses. Use an address that is reachable from the internet.");
    if (!headers || typeof headers !== "object" || Array.isArray(headers)) throw fail(400, "Headers must be a JSON object.");
    const clean = {};
    for (const [k, v] of Object.entries(headers)) {
      if (!/^[A-Za-z0-9-]{1,100}$/.test(k) || typeof v !== "string" || v.length > 8000) throw fail(400, `Header "${k}" is not valid.`);
      if (/^(host|content-length|transfer-encoding|connection|cookie)$/i.test(k)) throw fail(400, `Header "${k}" can't be set.`);
      clean[k] = v;
    }
    const row = {
      name: name.trim(), kind, base_url: kind === "postgrest" ? u.toString().replace(/\/+$/, "") : u.toString(),
      headers_enc: Object.keys(clean).length ? box.seal(clean, req.user.id) : null,
      header_names: Object.keys(clean),
    };
    return (await db(req, `/retrivio_connections?select=${FIELDS}`, { method: "POST", body: row }))[0];
  }));
  api.delete("/:id", route(async req => {
    if (!UUID.test(req.params.id)) throw fail(400, "Invalid id.");
    const gone = await db(req, `/retrivio_connections?select=id&id=eq.${req.params.id}`, { method: "DELETE" });
    if (!gone.length) throw fail(404, "Connection not found.");
    cache.delete(req.user.id + ":" + req.params.id);
    return { ok: true };
  }));

  // ---------- proxy: /c/<id>/... ----------
  const FORWARD = ["accept", "prefer", "range", "accept-profile"];
  async function proxy(req, res) {
    if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).json({ message: "Read-only connection" });
    const id = req.params.id;
    if (!UUID.test(id)) return res.status(404).json({ message: "Connection not found." });
    if (!box) return res.status(503).json({ message: "Connections are not set up on this server yet." });
    let c;
    try { c = await connectionFor(req, id); }
    catch (e) { return res.status(500).json({ message: "This connection's saved keys can't be read (the server's CONNECTIONS_SECRET changed?). Remove it and add it again." }); }
    if (!c) return res.status(404).json({ message: "This source uses a connection that isn't yours (or was removed). Add your own connection to use it." });
    const q = req.url.indexOf("?"), sub = q < 0 ? req.url : req.url.slice(0, q), qs = q < 0 ? "" : req.url.slice(q + 1);
    let target = c.base_url;
    if (c.kind === "postgrest") target += sub === "/" ? "/" : sub;
    else if (sub !== "/") target = target.replace(/\/+$/, "") + sub;
    if (qs) target += (target.includes("?") ? "&" : "?") + qs;
    const headers = {};
    for (const h of FORWARD) if (req.headers[h]) headers[h] = req.headers[h];
    Object.assign(headers, c.headers);
    try {
      const r = await safeGet(target, headers, { allowInternal });
      res.status(r.status);
      for (const h of ["content-type", "content-range"]) if (r.headers[h]) res.set(h, r.headers[h]);
      let body = r.body;
      // Connected to the same Supabase that Retrivio itself uses: hide Retrivio's own storage tables.
      if (c.kind === "postgrest" && new URL(c.base_url).host === new URL(SB).host) {
        if (/^\/retrivio_/.test(sub)) return res.status(404).json({ message: "Not found" });
        if (sub === "/" && r.status === 200) {
          try {
            const j = JSON.parse(body.toString("utf8"));
            for (const k of Object.keys(j.definitions || {})) if (/^retrivio_/.test(k)) delete j.definitions[k];
            for (const k of Object.keys(j.paths || {})) if (/^\/retrivio_/.test(k)) delete j.paths[k];
            body = Buffer.from(JSON.stringify(j));
          } catch { /* not JSON: pass through */ }
        }
      }
      res.send(body);
    } catch (e) {
      const msg = {
        EBLOCKED: "This address points to a local or private network, which Retrivio doesn't allow.",
        EREDIRECT: e.message, ETOOBIG: e.message, ETIMEOUT: e.message,
        ENOTFOUND: "That address could not be found. Check the URL.",
        ECONNREFUSED: "The data source refused the connection. Is it running and reachable from the internet?",
      }[e.code] || "Could not reach the data source (" + (e.code || e.message) + ").";
      // Errors a retry can't fix are marked, so the app doesn't retry them (a 30 s timeout would take 90 s).
      if (["EBLOCKED", "EREDIRECT", "ETOOBIG", "ETIMEOUT", "ENOTFOUND", "EURL"].includes(e.code)) res.set("X-Retrivio-Permanent", "1");
      res.status(e.code === "ETIMEOUT" ? 504 : 502).json({ message: msg });
    }
  }

  return { api, proxy, enabled: !!box };
};

module.exports.isInternal = isInternal;
module.exports.safeGet = safeGet;
module.exports.makeCrypto = makeCrypto;
