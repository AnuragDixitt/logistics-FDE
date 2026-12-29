# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

SettleFreight is a freight settlement console for Indian fleet owners. It is a two-part monorepo: a Next.js web app (`apps/web`) and a Python FastAPI service (`services/api`). The repo root is a single npm package whose scripts drive both halves; there is no separate package manager workspace.

## Commands

All commands run from the repo root (PowerShell). Python work needs the venv active: `.\.venv\Scripts\Activate.ps1`.

- `npm run dev` — Next.js dev server on http://localhost:3000 (runs `next dev apps/web`)
- `npm run dev:api` — FastAPI on http://localhost:8000 via `uvicorn main:app --reload`
- `npm run build` — production build of the web app; this is the web app's only typecheck/"test" gate
- `npm run lint` — ESLint 9 flat config (`eslint apps/web`; Next 16 removed `next lint`). Config: `eslint.config.mjs` re-exports `eslint-config-next/core-web-vitals`. `react-hooks/set-state-in-effect` is set to `warn` (noisy new rule), so lint exits 0 with warnings.
- `npm run test:api` — backend tests (`python -m unittest discover -s tests`)
- Run a single backend test: `python -m unittest tests.test_api.ApiWorkflowTests.test_create_trip_then_verify_pod_updates_documents_and_followups`

First-time API setup: `python -m venv .venv`, activate, then `pip install -r services/api/requirements.txt`.

## Architecture

### API is the source of truth; the web app degrades to local demo data

The web app calls the API at `NEXT_PUBLIC_API_BASE_URL` (default `http://localhost:8000`). When the API is unreachable, [dashboard.tsx](apps/web/app/dashboard.tsx) falls back to the seed data and pure-function logic in [data.ts](apps/web/app/data.ts) and queues writes in `localStorage` via [offline.ts](apps/web/app/offline.ts) for manual sync later. This means **the same domain logic is implemented twice** — once in Python ([services/api/main.py](services/api/main.py)) and once in TypeScript (`data.ts` / [payments.ts](apps/web/app/payments.ts)). Settlement math, payment-followup priority rules, and seed trips must stay in sync across both. The canonical waiting rate is `WAITING_RATE_PER_HOUR = 2500` in `main.py`; the TS side mirrors it in `data.ts`.

**Naming note:** two concepts were fully renamed (UI **and** code — no old vocabulary remains): the dock-wait charge is **"Waiting charges"** (`waiting*` internally; was "detention"/`detention*`) and the settlement-disagreement feature is **"Claim"** (`claim*` internally, route `/claims`, tables `claims`/`claim_messages`; was "dispute"/`dispute*`). Representative internals: `waiting_minutes`, `waiting_started`/`waiting_ended` actions, `WAITING_RATE_PER_HOUR`, `waiting_intervals` table, `trips.waiting` capability; `ClaimStatus`/`ClaimCategory`, `claims.open`/`claims.respond` capabilities, settlement line `source="claim"`. The only place the retired words "dispute"/"detention" intentionally survive is the **idempotent rename migration** at the top of `init_db` in [schema.py](services/api/schema.py) (it `ALTER … RENAME`s pre-existing `disputes`/`dispute_messages`/`detention_intervals` tables + columns so live Postgres data is preserved).

### Backend: FastAPI, dual SQLite/Postgres, derived data computed on the fly

The backend lives under `services/api/`, split into focused modules. Each is pulled into `main.py` via a `try: from .X import * except ImportError: from X import *` shim that works both as a package submodule (`services.api.main`) and when uvicorn is run from inside `services/api/`:
- [main.py](services/api/main.py) (~1500 lines) — the FastAPI `app`, middleware (CORS + rate limit), the routes, and a few back-half `build_*` report helpers still interleaved with their routes.
- [domain.py](services/api/domain.py) (~780 lines) — the **core** business logic: `insert_*`, `row_to_*`, `get_*/list_*`, `calculate_settlement`, waiting/settlement-line helpers, claim helpers. Imports models/util/auth/seed_data/db. The tightly-coupled trips↔claims↔settlement graph lives here together (splitting it would create import cycles).
- [reports.py](services/api/reports.py) — read-model builders (`list_activity`, `build_work_queue`/`build_profitability`/`build_insights`/`build_document_exceptions`/`build_customer_update`/`build_data_quality_issues`). A clean leaf: `from .domain import *`, consumed by main.
- [schema.py](services/api/schema.py) — `init_db` (CREATE TABLE + self-healing `ensure_column` migrations + seeding) and `seed_demo_claim`. Leaf: `from .domain import *`; only main/tests call `init_db`.
- [models.py](services/api/models.py) — all Pydantic models + `Literal` type aliases/constants.
- [util.py](services/api/util.py) — time/format helpers (`utc_now`, `iso_*`, `humanize_*`, `IST`).
- [auth.py](services/api/auth.py) — JWT, password hashing, the capability model (`permissions_for`/`require_capability`), `get_current_user`.
- [seed_data.py](services/api/seed_data.py) — `ORG_*` ids + `SEED_ORGS`/`SEED_USERS`/`SEED_TRIPS`.
- [db.py](services/api/db.py) — the **dual SQLite/Postgres** layer (see below), `DB_PATH`, `db()`, and the PyPika `insert_sql` builder.
- [ocr.py](services/api/ocr.py) — document OCR engine seam + field parser.

The root [main.py](main.py) re-exports `app` so `uvicorn main:app` works from root; tests import `services.api.main`.

- **Persistence — dual backend** ([db.py](services/api/db.py)): SQLite file `services/api/settlefreight.db` by default (local dev/tests); set `DATABASE_URL` to use **Postgres/Supabase** instead. The root [main.py](main.py) `load_dotenv()`s `.env` (gitignored) before importing the app, so `npm run dev:api` picks up `DATABASE_URL` from `.env`. Tests import `services.api.main` directly (never the root file), so they never load `.env` and always run on SQLite — keep `DATABASE_URL` loading OUT of db.py/services for this reason. `db.py` wraps a `psycopg` connection so the existing `sqlite3`-style code (`?` placeholders, `row["col"]`/`row[0]`, `INSERT OR REPLACE`) runs unchanged on Postgres via on-the-fly SQL translation + a hybrid row. `PyPika` (dialect-aware) is wired for new query building. Schema created+seeded on startup (`init_db`); column changes self-heal via `ensure_column`. Stored entities: `trips`, `trip_events`, `trip_documents`, `payment_followups`, `compliance_tasks`, `claims`, `claim_messages`, `payouts`, `org_invites` (team invites — only a SHA-256 hash of the single-use accept token is stored; one pending invite per (org, email) via partial unique index).
- **Everything else is derived per-request**, not stored: the work queue, profitability by truck/lane, recommendations/insights, document exceptions, data-quality issues, operations health, and the settlements CSV are all computed by `build_*` functions that read live trips/compliance each call. `GET /bootstrap` returns all of them in one payload (what the dashboard loads on mount).
- **Trip lifecycle** is driven by `POST /trips/{id}/actions` with a fixed action enum (`pod_uploaded`, `pod_verified`, `payment_received`, `waiting_started`, `waiting_ended`, `location_shared`, `mark_delivered`, `callback_requested`). Each action mutates trip status/risk/documents and prepends a `TripEvent`. The activity feed and audit timeline are just these events joined back to trips.
- Pydantic models double as the DB row shape and the response schema; status/risk fields are `Literal` unions that must match the TS unions in `api.ts` and `data.ts`.

### Frontend: snake_case API boundary, camelCase domain

[api.ts](apps/web/app/api.ts) is the only place that talks to the backend. It defines `ApiX` types (snake_case, matching FastAPI) and `toX` converter functions that map them to camelCase domain types used everywhere else. When you add or change an API field, update three things: the Pydantic model in `models.py`, the `ApiX` type, and the `toX` converter. `dashboard.tsx` is a large single client component holding all dashboard state; the `/driver` and `/customer` routes are separate page components for the mobile and customer-visibility views.

## Conventions & gotchas

- **Keep the dual implementation in sync.** A change to settlement/priority/seed logic on one side is almost always wrong unless mirrored on the other.
- Tests swap `services.api.db.DB_PATH` (imported as `apidb.DB_PATH`) to a per-test temp file (`tests/test-settlefreight-<uuid>.db`) in `setUp`. On Windows the file sometimes stays locked and can't be unlinked, so stray `test-settlefreight-*.db` files accumulate in `tests/`. They are git-ignored (`*.db`) and safe to delete.
- CORS in `main.py` is hardcoded to `localhost:3000` / `127.0.0.1:3000`. Update the `allow_origins` list if the web app runs elsewhere.
- To point the web app at a non-default API, copy `.env.example` to `.env.local` and set `NEXT_PUBLIC_API_BASE_URL`.
