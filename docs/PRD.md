# SettleFreight — Product Requirements Document (PRD)

**Status:** Living document · reflects the current implementation
**Last updated:** 2026-06-15
**Owner:** Product
**Related:** [User Manual](./USER_MANUAL.md) · [README](../README.md) · [CLAUDE.md](../CLAUDE.md)

---

## 1. Summary

SettleFreight is a multi-party **freight settlement and visibility operating system** for Indian road freight. It is the shared system of record that lets the parties to a trip — shipper, transporter, warehouse, and driver — agree on what happened and what is owed, from dispatch through POD, waiting charges, invoice, and payment.

It is **not** a load board or booking marketplace. The wedge is the *settlement truth layer*: one auditable record of each trip's proof, money, and claims that every party sees according to their role.

## 2. Problem

Indian fleet owners and their counterparties settle freight over WhatsApp, phone calls, paper LRs/PODs, and spreadsheets. The result:

- **Claimed waiting charges and deductions** with no shared evidence trail.
- **Slow payment cycles** because POD/invoice status is opaque and chased manually.
- **Revenue leakage** — waiting charges not billed, deductions not contested, margins eroded silently.
- **No single source of truth** — each party keeps its own version, so reconciliation is adversarial.

## 3. Goals & non-goals

### Goals
1. Give every party a single, role-scoped view of a trip's lifecycle and settlement.
2. Make proof (POD, e-way bill, LR, waiting) first-class, attributed, and auditable.
3. Turn claims into a structured, time-bound, evidence-backed workflow.
4. Compute settlement (freight + waiting charges + accessorials − deductions) consistently for all parties.
5. Shorten the cash cycle: surface what needs action and who owns it.
6. Provide operational visibility (live route, on-time SLA, reliability) and analytics.

### Non-goals (current phase)
- Load discovery / freight marketplace / bidding.
- Full accounting/GST filing suite (we export; we don't replace Tally/ERP).
- Telematics hardware or SIM-based tracking (we use driver-app GPS).
- Multi-currency / cross-border (India-first, INR).

## 4. Users & roles

Organisations have a **type** (`shipper`, `transporter`, `warehouse`); users have a **role** within an org. Visibility is scoped so an org only sees trips it is a party to; RBAC further tailors actions and panels.

| Persona | Org type · role | Primary jobs |
|---|---|---|
| **Fleet desk / admin** | transporter · admin | Create trips, manage proof, run settlement, oversee operations |
| **Finance** | transporter · finance | Chase receivables, edit settlement lines, initiate payouts, reconcile |
| **Driver** | transporter · driver | Upload POD, report gate-in/out, share live GPS, request callback |
| **Shipper** | shipper · logistics | Track shipments, verify proof, raise/respond to claims |
| **Warehouse gate** | warehouse · gate | Confirm gate events and waiting time, upload gate proof |

## 5. Key concepts & domain model

- **Trip** — the unit of work. Status: `Loading → In transit → At unloading → Delivered`. Carries POD status (`Not due/Pending/Uploaded/Verified`), invoice status (`Not raised/Raised/Approved/Paid`), risk (`Clean/POD risk/ETA risk/Payment risk`), value, expenses, party org IDs, and last-known GPS.
- **Trip event** — append-only audit entries; power the activity feed, proof timeline, and audit trail.
- **Document (proof record)** — POD, LR/Bilty, E-way bill, Invoice, Waiting proof, etc., with upload/verify attribution, reference, and note.
- **Settlement** — `receivable = freight value + waiting charges + accessorials − deductions`; `margin = receivable − expenses`. Waiting charges are priced at a single canonical rate (`WAITING_RATE_PER_HOUR = 2500`; the rate constant keeps its internal name).
- **Settlement line** — manual accessorial/deduction, or a locked line auto-posted from a resolved claim.
- **Claim** — multi-party evidence/comment thread with a lifecycle (`Open → Under review → Resolved/Rejected/Withdrawn`). Raiser cannot resolve their own claim. A resolution can post an agreed settlement adjustment.
- **Payout** — a settlement payment (sandbox provider stub today) that closes a receivable.

## 6. Functional requirements (implemented)

### 6.1 Identity, access & visibility
- Multi-org JWT auth (email + password; bcrypt; HS256 tokens, 12h TTL).
- Trip visibility scoped to party orgs; cross-org access to a specific trip returns 404 (no existence leak).
- RBAC capability model (`permissions_for(org_type, role)`); backend enforces with `require_capability`; UI hides actions/panels the role can't use, to keep each view uncluttered.
- **Team management** — org admins (capability `org.manage`) can see the member roster and invite teammates by email + role. An invite yields a single-use link (only its SHA-256 hash is stored); the invitee opens `/accept-invite`, sets their name + password, and is created in the inviting org with the assigned role and signed in. Invites are org-scoped, one-pending-per-email, 7-day expiry, single-use, and revocable. (Token delivery is out-of-band today — the link is shown to the inviter; an email provider drops in behind that seam.)

### 6.2 Trip lifecycle
- Create a trip and **assign party orgs** (shipper, warehouse) so the right parties get visibility; shipper auto-links by customer name when not set.
- Drive lifecycle through a fixed action set: `pod_uploaded`, `pod_verified`, `payment_received`, `waiting_started`, `waiting_ended`, `location_shared`, `mark_delivered`, `callback_requested`. Each mutates status/risk/documents and prepends an event.
- Interval-based waiting clock (start/stop; `waiting_*` actions internally), priced consistently.

### 6.3 Document proof & OCR
- Documents are proof records with upload/verify attribution, reference, and note.
- **OCR scan**: upload a document photo to auto-extract e-way bill, LR/Bilty, invoice number, vehicle number, GSTIN, amount, and date, and pre-fill the proof reference. Open-source engine (PaddleOCR → EasyOCR → Tesseract), with a deterministic field parser; degrades to manual entry when no engine is installed.

### 6.4 Claims
- Open a claim on a trip (category, subject, opening message); multi-party comment/evidence thread; status transitions; the raiser cannot resolve their own.
- Resolution can post an agreed accessorial/deduction to settlement (locked line).
- Time pressure: claims open beyond a threshold (5 days) are flagged "stale" on the claims page, in the control tower, in the action inbox (priority bump), and as a recommendation.

### 6.5 Settlement & payments
- Per-trip settlement with accessorial/deduction line items; only the creating org can remove a manual line; claim-sourced lines are locked.
- **Sandbox payout rails** behind provider-swappable endpoints: initiate a payout (`Processing`) → settle (`Settled`, closes the receivable → invoice `Paid`). Designed so a real provider (Razorpay/Cashfree) drops in behind the same endpoints with a webhook to the settle call.

### 6.6 Visibility & analytics
- **Live route maps** (Leaflet + OpenStreetMap) on the customer and driver views, with real driver-GPS last-known position (browser Geolocation) and a status-derived fallback estimate.
- **Action inbox** — capability-aware list of what *this* user must do next.
- **Control tower** operations summary; **settlement-readiness** scoring; **on-time SLA by lane**; **counterparty scorecard** (reliability from on-time %, POD verification, claim friction); **receivables ledger**; **truck/lane profitability**; **recommendations**.
- **Charts** (Recharts) for reliability, lane on-time %, and margin.
- **Fuzzy search** (Fuse.js) across trips.
- **Proof pack** — printable per-trip audit record (parties, settlement, document proof, timeline, claims).
- **CSV exports** for settlements, ledger, lane SLA, and the counterparty scorecard.

### 6.7 Resilience
- The web app falls back to local demo data and queues writes in the browser when the API is unreachable.
- Schema changes are self-healing on startup (`ensure_column` / `CREATE TABLE IF NOT EXISTS`).

## 7. Non-functional requirements
- **Security:** role/party enforcement on every read and write; no existence leaks across orgs.
- **Auditability:** append-only events; attributed proof; printable proof pack.
- **Consistency:** settlement, priority, and seed logic mirrored across the Python API and the TypeScript offline layer.
- **Portability:** runs on SQLite for dev; Postgres is the production target.
- **Accessibility/UX:** minimalist monochrome theme; responsive; role-decluttered.

## 8. Architecture (current)

- **Web** — Next.js 16 (App Router) + React 19 + TypeScript, Tailwind v4 + shadcn/ui, Recharts, Leaflet/react-leaflet, Fuse.js. Pages: `/` (dashboard), `/claims`, `/driver`, `/customer`, all behind an auth gate.
- **API** — Python FastAPI over SQLite, single module ([services/api/main.py](../services/api/main.py)); Pydantic models double as DB rows and response schemas; derived data (work queue, analytics, reports) computed per request. OCR in [services/api/ocr.py](../services/api/ocr.py).
- **Boundary** — snake_case API ↔ camelCase domain via converters in [apps/web/app/api.ts](../apps/web/app/api.ts).

## 9. Success metrics (proposed)
- **Cycle time:** median dispatch→POD-verified and POD-verified→paid.
- **Leakage recovered:** waiting charges billed vs. accrued; deductions contested/overturned.
- **Claim health:** % resolved within SLA; median days-to-resolve; stale count.
- **Proof discipline:** % trips with all required docs verified at settlement.
- **Adoption:** weekly active orgs per party type; % trips created in-app vs. imported.

## 10. Roadmap

**Done (this build):** multi-party auth/RBAC, trip lifecycle, document proof + OCR, claim room with aging, settlement engine, sandbox payouts, analytics + charts, live GPS maps, **GPS breadcrumb trail + live-refresh polling**, proof pack, CSV exports, fuzzy search, **Postgres/Supabase backend (dual SQLite/Postgres)**, **soft-tinted color system + notifications center**.

**Next:**
- **Live payments** — swap the sandbox payout internals for a real provider (Razorpay/Cashfree) + webhook (needs provider account + keys).
- **Receivables financing** on top of the ledger.
- **Multi-tenant hardening** on the Postgres backend: ~~org invites~~ (done — see §6.1), password reset, refresh tokens; email delivery for invites/reset behind the existing out-of-band seam.
- **Vision-LLM OCR** engine option behind the existing OCR seam.

## 11. Open questions
- Which payment provider(s) to certify first for Indian fleet payouts?
- Tokenised public customer-tracking links (no login) — priority?
- E-invoicing/GST integration depth — export-only vs. native?
