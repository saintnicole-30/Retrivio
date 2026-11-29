# Retrivio – working version

## Run on the Express server (recommended)
Needs Node.js 18+.

```
cd server
npm install
npm start          # http://localhost:8080   (npm run dev = auto-restart on changes)
```

Settings (optional): copy `server/.env.example` to `server/.env`.
- `PORT`: web server port (default `8080`; PostgREST already uses 3000)
- `POSTGREST_URL`: where the server finds PostgREST (default `http://localhost:3000`)

The server serves only `index.html`, `css/`, `js/` and `assets/`. It also serves SheetJS locally (Excel works offline) and offers
`/pg`, a read-only same-origin proxy to PostgREST, so the browser needs no CORS setup. `/health` reports status.

You can still double-click `index.html` without the server. Excel then loads SheetJS from cdn.sheetjs.com (needs internet),
and you connect to PostgREST directly at `http://localhost:3000`.

```
index.html        page markup
css/style.css     all styles
js/core.js        Retrivio core: parsers, PostgREST/REST/file adapters, cleaning, join, CSV (no DOM code)
js/app.js         UI: the 7-step workflow
assets/           logo + favicon
postgrest/        PostgREST (Docker) config for your own PostgreSQL database
server/           Express server (index.js): static hosting, local SheetJS, /pg PostgREST proxy
```

Keep the folders together.

## Connect your PostgreSQL database (PostgREST)
Needs Docker Desktop and an existing PostgreSQL database.

1. Run `postgrest/setup-roles.sql` once on your database. Set the password and schema first. It creates two roles with read-only access and touches no data.
2. Copy `postgrest/.env.example` to `postgrest/.env` and set `PGRST_DB_URI` and `PGRST_DB_SCHEMAS`.
3. Start PostgREST:
   ```
   cd postgrest
   docker compose up -d
   ```
4. In Retrivio: Sources → PostgREST tab → `http://localhost:8080/pg` (pre-filled when using the server) → **Connect & discover tables**. Every table and view in the exposed schema becomes a source.

Already running PostgREST elsewhere? Skip Docker and set `POSTGREST_URL` in `server/.env`.

## Deploy (shareable link)
The web app is ready for Render, and the `Dockerfile` also works on Railway, Fly.io or any VPS.

1. Push this folder to a GitHub repo. `.gitignore` keeps `.env` and `node_modules` out.
2. Render → **New → Blueprint** → pick the repo (it reads `render.yaml`).
3. Set the environment variables:
   - `APP_PASSWORD`: **required before sharing**. Visitors get a sign-in page. `/logout` signs out.
   - `POSTGREST_URL`: a PostgREST the internet can reach (not `localhost`). Use a hosted database such as Supabase, or PostgREST on a server.
   - `POSTGREST_HEADERS`: optional secret headers as JSON, e.g. `{"apikey":"..."}`. They are added on the server and never reach the browser.
4. You get `https://retrivio-xxxx.onrender.com`. For your own domain: buy one (Namecheap, Cloudflare, Porkbun…), then Render → Settings → **Custom Domains** → add it and create the DNS record Render shows. HTTPS is automatic.

The free Render plan sleeps after 15 minutes idle, so the first visit after that takes ~30–60 s. Saved configurations and added sources live in each person's browser, not on the server.

## Other sources
- **REST API**: any endpoint that returns a JSON array. Set the array path if it's nested, e.g. `data.items`.
- **File**: CSV, JSON or Excel upload, or pasted CSV/JSON text.

## What changed vs. the original framework
- All data and names are HTML-escaped (before, a value like `<img onerror=…>` would run as code).
- Excel (.xlsx/.xls) upload now works (SheetJS loaded from cdnjs), with a sheet picker. Export also adds Download Excel and Download JSON.
- Saved configurations now survive a page reload (localStorage), and Delete is saved too.
- More than 2 sources now integrate: every extra source is mapped to source #1 and joined in order. Before, only the first two were used.
- Key mapping auto-guesses a shared `*_id` column.
- Step navigation can't skip ahead with zero fields selected; loading buttons show "Connecting…/Retrieving…"; requests run in parallel.
- PostgREST tab accepts optional headers (e.g. a JWT).
- Cleaning step highlights changed cells even when duplicates get removed.
- Form inputs no longer get wiped on every re-render.
- Core (parsing, adapters, transform, join, CSV) is unchanged except it's now used for N sources.
