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
server/           Express server: index.js (hosting, /pg proxy), auth.js (accounts), api.js (saved work)
supabase/         accounts.sql + connections.sql: tables + Row Level Security for analyst accounts and connections
login.html        sign in / create account / reset password
help.html         user guide for analysts (open to everyone at /help)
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
   - `POSTGREST_URL`: a PostgREST the internet can reach (not `localhost`), e.g. `https://<ref>.supabase.co/rest/v1`.
   - `SUPABASE_SECRET_KEY`: Supabase secret key. With a Supabase URL this switches on **analyst accounts** (below).
   - `PG_ALLOWED_EMAILS`: who may read the shared database through `/pg` (comma-separated, `*` = every account).
   - Without Supabase: `APP_PASSWORD` gives one shared password instead, and `POSTGREST_HEADERS` (JSON) adds secret headers.
4. You get `https://retrivio-xxxx.onrender.com`. For your own domain: buy one (Namecheap, Cloudflare, Porkbun…), then Render → Settings → **Custom Domains** → add it and create the DNS record Render shows. HTTPS is automatic.

The free Render plan sleeps after 15 minutes idle, so the first visit after that takes ~30–60 s.

**Keep-alive / monitoring.** Supabase's free plan pauses a project after about a week without activity. Run
`supabase/keepalive.sql` once, then let a free scheduler such as cron-job.org open `https://<your app>/health/db`
every 12 hours. Each call runs one tiny query (at most once a minute), so the project never counts as idle. It answers
`503` when the database can't be reached, so the scheduler can email you.

## Analyst accounts (Supabase Auth)
Each analyst signs up with email + password. Their sources and saved configurations are stored in their account
(any computer, any browser), private by default; a configuration can be **shared with the team**.

One-time setup:
1. Run `supabase/accounts.sql` in the Supabase SQL Editor. It creates `retrivio_sources` and `retrivio_configs` with Row Level Security.
2. Supabase → Authentication → **URL Configuration**: Site URL = your app address; add `<app address>/auth/callback` (and `http://localhost:8080/auth/callback` for local testing) to Redirect URLs.
3. Supabase → Authentication → **Emails → SMTP Settings**: add your own email sender (e.g. Resend, Brevo, Gmail). Supabase's built-in sender is for testing only and sends very few emails.
4. Set `PG_ALLOWED_EMAILS` to the accounts that may read the shared database.

Own connections (Phase 2): in the PostgREST and REST API tabs, any address other than this server's `/pg` is saved as
the analyst's **secure connection** (`supabase/connections.sql`). Keys are encrypted with AES-256-GCM using `CONNECTIONS_SECRET`
(bound to the owner's id) before they reach the database; requests go through the server at `/c/<id>` (read-only), so
keys never reach the browser and CORS does not matter. The server refuses localhost, private and cloud-metadata addresses
(checked at connect time) and never follows redirects. Set `ALLOW_PRIVATE_CONNECTIONS=1` only on a trusted internal server.

How it is secured:
- Sign-in happens on the server; the browser only holds HttpOnly cookies (page scripts can't read the tokens).
- Storage calls run with the analyst's own token, so the database's RLS decides what each one sees or changes.
- `/pg` only serves confirmed emails in `PG_ALLOWED_EMAILS`; Retrivio's own tables are hidden from it.
- Shared configurations include copies of their sources so teammates can run them, but API keys in headers are never shared.
- Work saved in a browser before accounts existed is offered for import once ("Move to my account").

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
