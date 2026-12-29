# SettleFreight — User Instruction Manual

A practical guide to using SettleFreight, the multi-party freight settlement and visibility console.
**Related:** [PRD](./PRD.md) · [README](../README.md)

---

## 1. What SettleFreight does

SettleFreight is the shared record of a freight trip across everyone involved — shipper, transporter, warehouse, and driver. It tracks each trip from dispatch to delivery to payment, keeps the proof (POD, e-way bill, LR, waiting), computes the settlement, and gives each party a view scoped to their role. You only ever see trips your organisation is a party to.

---

## 2. Getting started

### 2.1 Run it locally

You need two processes running.

**API (FastAPI):**
```powershell
cd "<project root>"
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r services/api/requirements.txt
npm run dev:api          # serves http://localhost:8000
```
> You can also run it directly from the service folder: `cd services/api` then `uvicorn main:app --reload --port 8000`.

**Web app (Next.js):**
```powershell
npm install
npm run dev              # serves http://localhost:3000
```

Open **http://localhost:3000**. If the API is stopped, the dashboard still works on local demo data and queues your changes for later.

### 2.2 Sign in (demo accounts)

All demo users share the password **`demo1234`**. Each shows a different role-scoped experience:

| Email | You are… | What you'll see |
|---|---|---|
| `ops@sharma.test` | Transporter fleet admin | Full console: trips, operations, settlement, partners |
| `finance@sharma.test` | Transporter finance | Ledger, receivables, settlement editing, payouts |
| `driver@sharma.test` | Driver | Mobile trip view: POD, gate events, GPS, callback |
| `logistics@apex.test` | Shipper | Their shipments + claim room |
| `gate@warehouse.test` | Warehouse gate | Trips at their dock + gate/waiting proof |

On the login screen you can click a demo-login chip to fill the credentials, then **Sign in**.

---

## 3. Navigating the app

The top bar shows your organisation, your role, and links to the main areas:

- **Dashboard** (`/`) — your control tower. Tabs adapt to your role: Inbox, Overview, Trips, Priority desk, Ledger, Operations, Partners. A badge shows how many items need your attention.
- **Claims** (`/claims`) — the shared claim room.
- **Driver** (`/driver`) — the mobile driver console.
- **Customer** (`/customer`) — the shipment-visibility view, including a live map.

What appears is filtered by your role, so different users see different tabs and buttons. That's intentional — it keeps each view uncluttered.

---

## 4. Everyday tasks

### 4.1 Start your day — the Inbox
The **Inbox** tab lists exactly what *you* need to act on: documents to verify, overdue receivables, trips ready to settle, and claims awaiting your response. Each item has an **Open** action that jumps to the relevant trip or claim.

### 4.2 Create a trip *(fleet admin)*
1. On the **Trips** tab, choose **New trip** / **Create dispatch record**.
2. Fill route (e.g. `Pune -> Surat`), customer, truck, driver, phone, freight value, and expected expenses.
3. Optionally assign the **Shipper** and **Warehouse** parties from the dropdowns so they get visibility (if you leave Shipper blank, it auto-links by customer name when a matching org exists).
4. **Add trip.** It starts in *Loading*.

### 4.3 Move a trip through its lifecycle
Open a trip in the **Trips** tab to see its detail, then use the action buttons your role allows:
- **Upload / Verify POD** — record and confirm proof of delivery.
- **Report gate-in / gate-out** — starts/stops the waiting clock.
- **Share live location** *(driver)* — see §4.7.
- **Mark delivered** — sets status to *Delivered* and stamps the delivery time.
- **Payment received** — closes the receivable.

Every action writes an entry to the trip's **proof timeline** and the activity feed, with who did it and when.

### 4.4 Manage proof documents & scan with OCR
In a trip's **Documents** panel:
- **Upload** / **Verify** a document, optionally with a reference and note.
- **Scan** — pick a photo of the document. SettleFreight runs OCR and auto-extracts the e-way bill, LR/Bilty, invoice number, vehicle number, GSTIN, amount, and date, then pre-fills the reference and marks the document uploaded.
  - *If OCR isn't set up*, you'll get a clear "enter the reference manually" message — nothing breaks. To enable it, install one engine (easiest: `pip install easyocr`); see the README.

### 4.5 Build the settlement *(fleet admin / finance)*
The trip's settlement shows **receivable = freight + waiting charges + accessorials − deductions**, and the resulting **margin**.
- Add an **accessorial** (extra you're owed) or **deduction** (a reduction) as a line with a label and amount.
- Waiting charges are added automatically from the waiting clock at the standard rate.
- Lines created from a resolved claim are **locked** and can't be removed manually.

### 4.6 Get paid — initiate a payout *(finance)*
In the trip detail, the **Settlement payout (Sandbox)** panel lets you:
1. **Initiate payout (sandbox)** — records a payout for the receivable in *Processing*.
2. **Mark settled** — completes it; the trip's invoice becomes *Paid*.

> This is a **sandbox** flow for demonstrating the end-to-end lifecycle — no real money moves. In production it is replaced by a real payment provider behind the same steps.

### 4.7 Driver console *(driver)*
Open **Driver** (`/driver`). You'll see your active trip (and a switcher if you have more than one), the route on a map, a proof checklist, and action buttons:
- **Upload POD photo**, **Report gate-in / gate-out**, **Call fleet desk**.
- **Share live location** — your browser asks for location permission; if you allow, your real GPS fix is saved and appears as a live dot on the map for the customer and fleet desk. If you decline, the location is still shared without exact coordinates.

### 4.8 Customer visibility *(shipper)*
Open **Customer** (`/customer`) to see your shipments: current status, ETA, a **live route map** (driver's last-known GPS, or an estimate from trip status), milestones, and shipment facts. Click any open shipment to focus its details.

---

## 5. Claims

When parties disagree (waiting hours, a shortage, a rate, a POD mismatch), open a claim instead of arguing over WhatsApp.

1. Go to **Claims** (`/claims`) and choose **Open claim**.
2. Pick the trip and a **category** (Waiting charges, Shortage, Damage, POD mismatch, Rate, Other), add a subject and an opening message.
3. Both parties exchange comments/evidence in a shared thread.
4. The **counterparty** (not the person who raised it) moves it to *Under review* and then **Resolves**, **Rejects**, or it can be **Withdrawn**. On resolution you can post an **agreed adjustment** that flows into the trip's settlement as a locked line.

**Stale claims:** anything left open beyond 5 days is flagged **Stale** — on the claims list, in the control tower, in your inbox (bumped to high priority), and as a recommendation — so disagreements don't quietly stall payment.

---

## 6. Analytics & reports *(operations / finance roles)*

On the dashboard tabs:
- **Overview** — control-tower summary (settlement-ready count, proof completeness, open/stale claims, receivables, margin), recommendations, and truck/lane profitability with a margin chart.
- **Operations** — on-time delivery by lane (with a chart) and service levels.
- **Ledger** — receivables by counterparty (outstanding / overdue / paid / aging).
- **Partners** — the **counterparty scorecard**: each partner ranked by a reliability score blended from on-time %, POD verification, and claim friction, with a chart.
- **Priority desk** — the day's highest-value actions.

**Export CSV** buttons on the Ledger, Lane SLA, Settlements, and Partners views download the data for your records or ERP.

**Proof pack:** from a trip, **Download proof pack** opens a printable, self-contained audit record — parties, settlement, document proof, timeline, and claims — ideal for attaching to an invoice or settling a claim.

**Search:** the trip search is typo-tolerant — partial or slightly misspelled IDs, routes, trucks, drivers, or customers still match.

---

## 7. Tips & troubleshooting

- **"You only see some tabs/buttons."** That's role-based access. A driver, finance user, and fleet admin each get a different, focused view. Log in as `ops@sharma.test` to see the full console.
- **API offline banner.** If FastAPI isn't running, the dashboard uses local demo data and queues your writes; start the API and they sync.
- **OCR says no engine installed.** The field parser needs an OCR engine for image-to-text. Install one (`pip install easyocr`) and restart the API; everything else works without it.
- **Map shows an estimate, not a live dot.** A live dot appears only after the driver shares GPS via **Share live location**; otherwise position is estimated from trip status.
- **Server won't start (`ImportError`/`no such table`).** Make sure you installed `services/api/requirements.txt` in your active venv. The database self-heals its schema on startup, so you should not need to delete `services/api/settlefreight.db`; if it ever gets into a bad state, deleting it triggers a fresh seed.
- **Changing the API location.** Copy `.env.example` to `.env.local` and set `NEXT_PUBLIC_API_BASE_URL`.

---

## 8. Glossary

- **POD** — Proof of Delivery (the signed/stamped delivery confirmation).
- **LR / Bilty** — Lorry Receipt / consignment note.
- **E-way bill** — the GST electronic waybill (12-digit number) required for goods movement.
- **Waiting charges** — billed for time a vehicle is held at loading/unloading beyond free time, at the standard rate.
- **Claim** — a multi-party disagreement over a settlement (waiting charges, shortage, damage, rate, POD mismatch) resolved through a shared evidence/comment trail with an Open → Under review → Resolved/Rejected/Withdrawn lifecycle.
- **Accessorial / Deduction** — an add-to / subtract-from line on the settlement.
- **Receivable** — what the transporter is owed for the trip (freight + waiting charges + accessorials − deductions).
- **Settlement-ready** — a trip with all required proof verified and no blockers, ready to bill/settle.
- **Counterparty** — the other organisation on a trip (e.g. the shipper, from the transporter's view).
