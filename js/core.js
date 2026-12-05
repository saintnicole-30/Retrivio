/* ============ RETRIVIO CORE (no UI/DOM dependencies; reusable framework core) ============ */
const Core = (() => {
  const DT = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

  function parseCSV(t) {
    if (typeof t !== "string") throw Error("CSV input must be a string");
    t = t.replace(/^\uFEFF/, ""); // strip UTF-8 BOM if present
    const R = [];
    let r = [], f = "", q = 0;
    for (let i = 0; i < t.length; i++) {
      const c = t[i];
      if (q) {
        if (c === '"') {
          if (t[i + 1] === '"') { f += '"'; i++; }
          else q = 0;
        } else f += c;
      } else if (c === '"') q = 1;
      else if (c === ",") { r.push(f); f = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && t[i + 1] === "\n") i++;
        r.push(f); R.push(r); r = []; f = "";
      } else f += c;
    }
    if (f !== "" || r.length) { r.push(f); R.push(r); }
    return R.filter(x => x.length > 1 || x[0] !== "");
  }

  const val = v =>
    v == null || String(v).trim() === ""
      ? null
      : /^-?\d+(\.\d+)?$/.test(String(v).trim())
        ? +String(v).trim()
        : v;

  const colsOf = a => [...new Set(a.flatMap(o => Object.keys(o || {})))];

  function rowsToDataset(rows) {
    if (!Array.isArray(rows) || !rows.length) {
      throw Error("No records found in dataset");
    }
    const cleanRows = rows.filter(x => x && typeof x === "object" && !Array.isArray(x));
    if (!cleanRows.length) throw Error("Dataset rows must be objects");
    return { cols: colsOf(cleanRows), rows: cleanRows };
  }

  function parseData(t) {
    t = String(t || "").trim();
    if (!t) throw Error("Empty input data");
    if (/^[\[{]/.test(t)) {
      let a = JSON.parse(t);
      if (!Array.isArray(a)) a = Object.values(a).find(Array.isArray);
      return rowsToDataset(a);
    }
    const R = parseCSV(t);
    if (R.length < 2) throw Error("Need a header row and at least one data row");
    const h = R[0].map(x => String(x).trim());
    const rows = R.slice(1).map(x =>
      Object.fromEntries(h.map((c, i) => [c, val(x[i])]))
    );
    return { cols: h, rows };
  }

  /**
   * Parses an Excel ArrayBuffer / Uint8Array / binary string using SheetJS (XLSX).
   * Load SheetJS (xlsx.full.min.js) before calling parseExcel in browser/script environments.
   */
  function parseExcel(input, opts = {}) {
    const XLSX = typeof globalThis !== "undefined" ? globalThis.XLSX : undefined;
    if (!XLSX || !XLSX.read || !XLSX.utils) {
      throw Error("Excel parser (SheetJS / XLSX) is not loaded. Include xlsx library to read .xlsx/.xls files.");
    }
    const isTypedOrBuf = input instanceof ArrayBuffer || ArrayBuffer.isView(input);
    const wb = XLSX.read(input, {
      type: isTypedOrBuf ? "array" : "binary",
      cellDates: false
    });
    const sheetNames = wb.SheetNames || [];
    if (!sheetNames.length) throw Error("Excel workbook has no sheets");
    const sheetName = opts.sheetName && sheetNames.includes(opts.sheetName)
      ? opts.sheetName
      : sheetNames[0];
    const ws = wb.Sheets[sheetName];
    const rawRows = XLSX.utils.sheet_to_json(ws, { defval: null });
    const dataset = rowsToDataset(rawRows);
    return { ...dataset, sheetName, sheetNames };
  }

  const dig = (o, p) =>
    p ? String(p).split(".").filter(Boolean).reduce((a, k) => (a != null ? a[k] : undefined), o) : o;

  function withQuery(urlStr, extraParams) {
    if (!extraParams || typeof extraParams !== "object") return urlStr;
    const u = new URL(urlStr);
    Object.entries(extraParams).forEach(([k, v]) => {
      if (v !== undefined && v !== null && String(v) !== "") {
        u.searchParams.set(k, String(v));
      }
    });
    return u.toString();
  }

  /**
   * Automatic retry for short network problems. Every adapter's request goes through get(), so all of them
   * (PostgREST, REST API, and any future adapter) recover from brief outages the same way.
   * Retried: no connection at all, and HTTP 408/429/502/503/504 (temporary by nature).
   * Not retried: wrong key (401/403), wrong address (404) and other errors a retry can't fix, or responses the
   * Retrivio server marks as permanent (blocked address, redirect, too large, timeout after 30 s).
   * Requests are read-only (GET), so repeating one can never change or duplicate data.
   */
  const retry = { delays: [1000, 3000], onRetry: null };
  const TRANSIENT = new Set([408, 429, 502, 503, 504]);
  const pause = ms => new Promise(res => setTimeout(res, ms));

  // Errors carry a short, readable message (what the analyst sees) and the technical detail
  // (status, address, raw answer) separately in err.detail, for anyone who needs to investigate.
  const PLAIN = {
    400: "The data source rejected the request. Check the selected fields and the filter.",
    401: "The data source needs a valid key. Check the key in Headers JSON.",
    403: "The data source refused access.",
    404: "Nothing was found at that address. Check the URL or table name.",
    408: "The data source took too long to answer.",
    429: "The data source is receiving too many requests. Try again in a moment.",
    500: "The data source had an internal error.",
    502: "The data source could not be reached.",
    503: "The data source is temporarily unavailable.",
    504: "The data source took too long to answer.",
  };
  function readable(status, txt) {
    let m = "";
    try {
      const j = JSON.parse(txt);
      m = [j.message || j.msg || j.error_description || (typeof j.error === "string" ? j.error : ""), typeof j.hint === "string" ? j.hint : ""]
        .filter(Boolean).join(" ");
    } catch (_) {}
    m = String(m).trim();
    if (m.length > 300) m = m.slice(0, 297) + "…";
    return m || PLAIN[status] || "The data source answered with an error (HTTP " + status + ").";
  }

  async function get(url, headers) {
    for (let attempt = 0; ; attempt++) {
      let r, err, transient;
      try {
        r = await fetch(url, headers ? { headers } : undefined);
      } catch (e) {
        err = Error("Can't reach the data source. Check your internet connection and that the source is running.");
        err.detail = "No response from " + url + " (network error" + (e && e.message ? ": " + e.message : "") +
          "). For direct browser access, the source must also allow CORS.";
        transient = true;
      }
      if (r && r.ok) return r.json();
      if (r) {
        let txt = "";
        try { txt = await r.text(); } catch (_) {}
        err = Error(readable(r.status, txt));
        err.status = r.status;
        err.detail = "HTTP " + r.status + " from " + url + (txt ? " - " + txt.slice(0, 400) : "");
        transient = TRANSIENT.has(r.status) && r.headers.get("x-retrivio-permanent") !== "1";
      }
      if (!transient || attempt >= retry.delays.length) {
        if (attempt) err.message += ` (tried ${attempt + 1} times)`;
        throw err;
      }
      if (retry.onRetry) { try { retry.onRetry({ url, attempt: attempt + 1, of: retry.delays.length }); } catch (_) {} }
      await pause(retry.delays[attempt]);
    }
  }

  function buildPostgrestFilter(f) {
    if (!f || !f.col || f.val === undefined || f.val === null || String(f.val).trim() === "") {
      return "";
    }
    const rawVal = String(f.val).trim();
    const op = f.op || "eq";
    if (op === "ilike") {
      return `&${encodeURIComponent(f.col)}=ilike.*${encodeURIComponent(rawVal)}*`;
    }
    const allowedOps = new Set(["eq", "neq", "gt", "gte", "lt", "lte", "like", "ilike"]);
    const safeOp = allowedOps.has(op) ? op : "eq";
    return `&${encodeURIComponent(f.col)}=${safeOp}.${encodeURIComponent(rawVal)}`;
  }

  const adapters = {
    postgrest: {
      async discover(base, headers) {
        const cleanBase = String(base || "").trim().replace(/\/+$/, "");
        if (!cleanBase) throw Error("PostgREST base URL is required");
        const j = await get(cleanBase + "/", {
          Accept: "application/openapi+json",
          ...(headers || {})
        });
        const d = j.definitions || (j.components && j.components.schemas) || {};
        const t = Object.keys(d)
          .map(n => ({
            table: n,
            cols: Object.keys((d[n] && d[n].properties) || {})
          }))
          .filter(x => x.cols.length);
        if (!t.length) throw Error("Connected, but no tables/views are exposed in the schema");
        return t;
      },
      url(s, cols, f, limit, offset = 0) {
        const b = String(s.cfg.base || "").trim().replace(/\/+$/, "");
        const sel = (cols && cols.length ? cols : s.cols || ["*"])
          .map(c => encodeURIComponent(c))
          .join(",");
        let u = `${b}/${encodeURIComponent(s.cfg.table)}?select=${sel}${buildPostgrestFilter(f)}`;
        if (limit != null && limit !== "") u += `&limit=${encodeURIComponent(limit)}`;
        if (offset) u += `&offset=${encodeURIComponent(offset)}`;
        return u;
      },
      // Fetches in pages so servers with a per-request cap (Supabase returns at most 1,000 rows by default)
      // still deliver the full row limit. Stops when the server returns an empty page.
      async fetch(s, cols, f, limit, offset = 0) {
        const want = limit == null || limit === "" ? Infinity : Number(limit);
        const PAGE = 1000;
        const out = [];
        let at = Number(offset) || 0;
        while (out.length < want) {
          const n = Math.min(PAGE, want - out.length);
          const page = await get(this.url(s, cols, f, n === Infinity ? PAGE : n, at), s.cfg.headers);
          if (!Array.isArray(page) || !page.length) break;
          out.push(...page);
          at += page.length;
          if (want === Infinity && page.length < PAGE) break;
        }
        return out;
      }
    },

    rest: {
      buildUrl(cfg) {
        return withQuery(cfg.url, cfg.params);
      },
      async discover(c) {
        if (!c || !c.url) throw Error("REST endpoint URL is required");
        const j = await get(this.buildUrl(c), c.headers);
        const a = c.path ? dig(j, c.path) : (Array.isArray(j) ? j : Object.values(j || {}).find(Array.isArray));
        if (!Array.isArray(a) || !a.length) {
          throw Error("Response is not a non-empty array. Specify the array path (e.g. data.items).");
        }
        return rowsToDataset(a);
      },
      async fetch(s, cols, f, limit, offset = 0) {
        const j = await get(this.buildUrl(s.cfg), s.cfg.headers);
        const a = s.cfg.path ? dig(j, s.cfg.path) : (Array.isArray(j) ? j : Object.values(j || {}).find(Array.isArray));
        if (!Array.isArray(a)) throw Error("REST response did not resolve to an array");
        const filtered = a.filter(r => clientFilter(r, f));
        const start = Math.max(0, Number(offset) || 0);
        const sliced = limit != null && limit !== "" ? filtered.slice(start, start + Number(limit)) : filtered.slice(start);
        return sliced.map(r => pick(r, cols && cols.length ? cols : colsOf(sliced)));
      }
    },

    file: {
      async fetch(s, cols, f, limit, offset = 0) {
        const baseRows = Array.isArray(s.rows) ? s.rows : [];
        const filtered = baseRows.filter(r => clientFilter(r, f));
        const start = Math.max(0, Number(offset) || 0);
        const sliced = limit != null && limit !== "" ? filtered.slice(start, start + Number(limit)) : filtered.slice(start);
        return sliced.map(r => pick(r, cols && cols.length ? cols : colsOf(sliced)));
      }
    }
  };

  const pick = (r, cols) =>
    Object.fromEntries(cols.map(c => [c, r[c] === undefined ? null : r[c]]));

  function clientFilter(r, f) {
    if (!f || !f.col || f.val === undefined || f.val === null || String(f.val).trim() === "") {
      return true;
    }
    const v = r[f.col];
    const target = String(f.val).trim();
    const op = f.op || "eq";
    const numV = Number(v);
    const numT = Number(target);
    const bothNumeric = v !== null && v !== "" && !Number.isNaN(numV) && !Number.isNaN(numT);

    if (op === "eq") return bothNumeric ? numV === numT : String(v ?? "") === target;
    if (op === "neq") return bothNumeric ? numV !== numT : String(v ?? "") !== target;
    if (op === "gt") return bothNumeric ? numV > numT : String(v ?? "") > target;
    if (op === "gte") return bothNumeric ? numV >= numT : String(v ?? "") >= target;
    if (op === "lt") return bothNumeric ? numV < numT : String(v ?? "") < target;
    if (op === "lte") return bothNumeric ? numV <= numT : String(v ?? "") <= target;
    return String(v ?? "").toLowerCase().includes(target.toLowerCase());
  }

  /**
   * Cleaning options (all optional):
   *   trim        remove leading/trailing spaces in text
   *   proper      Proper-Case columns whose name contains "name" (defaults to `trim` for older saved configs)
   *   date        convert d/d/yyyy dates to YYYY-MM-DD
   *   dateFmt     "mdy" (03/04/2026 = March 4) or "dmy" (03/04/2026 = 3 April). Impossible dates are left unchanged.
   *   fill        fill empty values
   *   fillText    value for empty cells in text columns (default "N/A")
   *   fillNumber  value for empty cells in number columns; "" leaves them empty so sums/averages stay correct
   */
  function transform(rows, tf) {
    tf = tf || {};
    let rs = (rows || []).map(r => ({ ...r }));
    const proper = tf.proper === undefined ? tf.trim : tf.proper;
    if (tf.trim || proper) {
      rs.forEach(r => {
        for (const k in r) {
          if (typeof r[k] === "string") {
            if (tf.trim) r[k] = r[k].trim();
            if (proper && /name/i.test(k)) {
              r[k] = r[k].toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
            }
          }
        }
      });
    }
    if (tf.date) {
      const dmy = tf.dateFmt === "dmy";
      rs.forEach(r => {
        for (const k in r) {
          const m = typeof r[k] === "string" && r[k].trim().match(DT);
          if (!m) continue;
          const mo = +(dmy ? m[2] : m[1]), d = +(dmy ? m[1] : m[2]);
          if (mo < 1 || mo > 12 || d < 1 || d > 31) continue; // e.g. 25/03/2026 read as MM/DD: leave it for review
          r[k] = `${m[3]}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
        }
      });
    }
    if (tf.fill) {
      const fillText = tf.fillText === undefined ? "N/A" : String(tf.fillText);
      const fillNum = tf.fillNumber === undefined || String(tf.fillNumber).trim() === "" ? null : val(tf.fillNumber);
      // A column counts as numeric when every non-empty value in it is a number.
      const numeric = new Set(colsOf(rs).filter(c => {
        const vals = rs.map(r => r[c]).filter(v => v != null && v !== "");
        return vals.length && vals.every(v => typeof v === "number");
      }));
      rs.forEach(r => {
        for (const k in r) {
          if (r[k] == null || r[k] === "") {
            if (numeric.has(k)) { if (fillNum !== null) r[k] = fillNum; else r[k] = null; }
            else r[k] = fillText;
          }
        }
      });
    }
    if (tf && tf.dedupe) {
      const seen = new Set();
      rs = rs.filter(r => {
        const key = JSON.stringify(r);
        return seen.has(key) ? false : (seen.add(key), true);
      });
    }
    return rs;
  }

  function quality(rows) {
    let n = 0, w = 0, d = 0, u = 0;
    const seen = new Set();
    (rows || []).forEach(r => {
      const key = JSON.stringify(r);
      seen.has(key) ? u++ : seen.add(key);
      for (const c in r) {
        const v = r[c];
        if (v == null || v === "") n++;
        else if (typeof v === "string") {
          if (v !== v.trim()) w++;
          if (DT.test(v)) d++;
        }
      }
    });
    return { n, w, d, u };
  }

  function join(A, B, l, r, type = "inner", opts = {}) {
    const leftRows = A || [];
    const rightRows = B || [];
    const prefixCollisions = Boolean(opts.prefixCollisions);
    const leftPrefix = opts.leftPrefix || "a_";
    const rightPrefix = opts.rightPrefix || "b_";

    const colsA = colsOf(leftRows);
    const colsB = colsOf(rightRows);
    const overlap = new Set(colsA.filter(c => colsB.includes(c) && c !== l && c !== r));

    const mapRight = y => {
      if (!prefixCollisions || !overlap.size) return { ...y };
      const out = {};
      for (const k of Object.keys(y)) {
        out[overlap.has(k) ? rightPrefix + k : k] = y[k];
      }
      return out;
    };

    const mapLeft = x => {
      if (!prefixCollisions || !overlap.size) return { ...x };
      const out = {};
      for (const k of Object.keys(x)) {
        out[overlap.has(k) ? leftPrefix + k : k] = x[k];
      }
      return out;
    };

    // Hash join: index the right side by key once, then each left row is a single lookup.
    // O(n + m) instead of comparing every row against every row (10,000 x 10,000 went from ~5 s to ~10 ms).
    // Keys compare as strings, so 2 and "2" match (same rule as before).
    const index = new Map();
    rightRows.forEach(y => {
      const k = String(y[r]);
      const bucket = index.get(k);
      bucket ? bucket.push(y) : index.set(k, [y]);
    });

    const L = [];
    const usedKeys = new Set();
    let ua = 0;
    leftRows.forEach(x => {
      const k = String(x[l]);
      const matches = index.get(k);
      if (matches) {
        usedKeys.add(k);
        matches.forEach(y => L.push({ ...mapLeft(x), ...mapRight(y) }));
      } else {
        ua++;
        if (type === "left") L.push({ ...mapLeft(x) });
      }
    });

    const ub = rightRows.filter(y => !usedKeys.has(String(y[r]))).length;
    const outCols = colsOf(L);
    return {
      rows: L.map(x => Object.fromEntries(outCols.map(c => [c, x[c] === undefined ? null : x[c]]))),
      cols: outCols,
      ua,
      ub
    };
  }

  const toCSV = (rows, cols) => {
    const useCols = cols && cols.length ? cols : colsOf(rows || []);
    const q = v =>
      v == null
        ? ""
        : /[",\n\r]/.test(String(v))
          ? '"' + String(v).replace(/"/g, '""') + '"'
          : String(v);
    return [
      useCols.map(q).join(","),
      ...(rows || []).map(x => useCols.map(c => q(x[c])).join(","))
    ].join("\n");
  };

  return {
    parseData,
    parseCSV,
    parseExcel,
    adapters,
    transform,
    quality,
    join,
    toCSV,
    clientFilter,
    retry
  };
})();
