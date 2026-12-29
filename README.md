# SettleFreight

A multi-party freight **settlement and visibility OS** for Indian road freight. SettleFreight is the shared settlement-truth layer across shipper, transporter, warehouse, and driver — from dispatch through POD, waiting charges, invoice, and payment. It is not a booking marketplace; it is the system of record that lets the parties to a trip agree on what is owed and settle it.

## Documentation

- **[User Manual](docs/USER_MANUAL.md)** — how to run and use the product, by role and task.
- **[Product Requirements (PRD)](docs/PRD.md)** — problem, users, requirements, architecture, and roadmap.

## Stack

- Web app: Next.js + React + TypeScript (Tailwind v4 + shadcn/ui)
- API service: Python FastAPI over SQLite
- Future mobile: Expo / React Native
- Future database: PostgreSQL
- Future desktop: Tauri or Electron wrapper for Windows and macOS

## Multi-party model

Every organisation signs in and sees **only the trips its organisation is party to** (transporter, shipper, or warehouse). Role-based access control further tailors which actions and panels each user sees, so a driver, a finance user, and a fleet admin in the same org get different, decluttered views.

Demo logins (password `demo1234`):

| Email | Organisation | Role |
| --- | --- | --- |
| `ops@sharma.test` | Sharma Transport (transporter) | Fleet admin |
| `finance@sharma.test` | Sharma Transport | Finance |
| `driver@sharma.test` | Sharma Transport | Driver |
| `logistics@apex.test` | Apex Auto (shipper) | Shipper |
| `gate@warehouse.test` | Pune Warehouse | Gate |

## Run the web app

```powershell
npm install
npm run dev
```

Then open `http://localhost:3000`.

Useful web routes:

- Control tower dashboard: `http://localhost:3000`
- Claim room: `http://localhost:3000/claims`
- Driver mobile view: `http://localhost:3000/driver`
- Customer visibility view: `http://localhost:3000/customer`

## Run the API

```powershell
cd "C:\Users\AnuragDixit\Documents\New project"
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r services/api/requirements.txt
npm run dev:api
```

Then open `http://localhost:8000/health`.
FastAPI interactive docs are available at `http://localhost:8000/docs`.

The web app automatically connects to `http://localhost:8000` when the API is running. If the API is stopped, the dashboard falls back to local demo data and queues writes in the browser for manual sync.
To point the web app at another API host, copy `.env.example` to `.env.local` and update `NEXT_PUBLIC_API_BASE_URL`.

## Test

```powershell
npm run build      # web app type-check + production build (the web app's test gate)
npm run test:api   # backend test suite
```

## Capabilities

**Settlement engine**
- Per-trip settlement with accessorial and deduction line items
- Canonical waiting clock (start/stop) priced at a single shared rate
- Claim-driven settlement adjustments posted as locked lines
- Settlement readiness scoring (Ready / Almost / Blocked with blockers)
- Sandbox payout flow (initiate → settle → receivable closed) behind provider-swappable endpoints

**Multi-party trust**
- Multi-org JWT auth with org-scoped trip visibility
- Role-based access control over actions and dashboard panels
- Claim room: multi-party evidence/comment trail with a claim lifecycle (raiser cannot resolve their own claim)
- Claim time-pressure surfaced everywhere — "stale" claims (open past the threshold) flagged on the claims page, the control tower, the action inbox, and recommendations

**Proof and audit**
- Trip documents as proof records with upload/verify attribution and references
- **Document OCR** — scan a document photo to auto-extract freight fields (e-way bill, LR/Bilty, invoice number, vehicle number, GSTIN, amount, date) and pre-fill the proof reference. Uses the best installed open-source engine (PaddleOCR → EasyOCR → Tesseract), degrading gracefully to manual entry when none is present
- Printable proof pack per trip (parties, settlement, document proof, timeline, claims)
- Control-tower activity feed and auditable customer status-update drafts

**Analytics and reporting**
- Capability-aware action inbox: what *this* user must act on next
- Operations summary (settlement-ready, proof completeness, claims, receivables, margin)
- Receivables ledger by counterparty (outstanding / overdue / paid / aging)
- Counterparty scorecard: partner reliability blended from on-time %, POD verification, and claim friction
- On-time delivery SLA by lane and truck/lane profitability
- Decision recommendations for payment, POD, waiting-charge, claim, and margin risks
- Document exception desk and data-quality checks
- CSV exports for settlements, ledger, lane SLA, and the counterparty scorecard

### Enabling OCR

The field parser works out of the box; image-to-text needs one open-source engine. Pick whichever fits — uncomment it in `services/api/requirements.txt` and install:

```powershell
pip install easyocr        # easiest pure-pip install, strong accuracy
# or: pip install paddleocr # best accuracy on real-world photos
# or: pip install pytesseract  # lightest; also install the system `tesseract` binary
```

No engine installed → the Scan action returns a clear "enter the reference manually" message instead of erroring.

## On the roadmap

- **Payment & financing rails** — a **sandbox** payout flow is built end to end (initiate → settle → receivable closed) behind real endpoints (`POST /trips/{id}/payout`, `POST /payouts/{id}/settle`). Swap the sandbox internals for a live provider (Razorpay/Cashfree) behind the same endpoints, then wire the provider webhook to the settle call. Receivables financing builds on the same ledger.
