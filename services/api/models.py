"""Pydantic models and domain type aliases/constants for SettleFreight.

Extracted from main.py to keep it manageable. Pure schema/data definitions —
no DB, no FastAPI app, no business logic — so this module has no project deps.
"""

from typing import Literal

from pydantic import BaseModel, Field


OrgType = Literal["shipper", "transporter", "warehouse"]

# Upper bound for any rupee field on a request body. Generous (Rs 100 crore) — high
# enough never to reject a real freight figure, low enough to reject garbage/overflow
# values that would otherwise propagate through settlement math and reports.
MAX_RUPEES = 1_000_000_000


class Organization(BaseModel):
    id: str
    name: str
    type: OrgType


class CurrentUser(BaseModel):
    id: str
    name: str
    email: str
    role: str
    org_id: str
    org_name: str
    org_type: OrgType
    permissions: list[str] = []
    tours_seen: list[str] = []


class LoginRequest(BaseModel):
    email: str
    password: str


class AuthResponse(BaseModel):
    token: str
    user: CurrentUser


class OrgMember(BaseModel):
    """A user in the caller's organisation, for the team-management view."""
    id: str
    name: str
    email: str
    role: str
    is_self: bool = False


class OrgInvite(BaseModel):
    """A pending/closed team invite. ``accept_token``/``accept_path`` are populated
    ONLY on the creation response (the one-time token is never re-read from storage)."""
    id: str
    email: str
    role: str
    status: str
    invited_by: str
    created_at: str
    expires_at: str
    accept_token: str | None = None
    accept_path: str | None = None


class CreateInviteRequest(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    role: str = Field(min_length=1, max_length=40)


class AcceptInviteRequest(BaseModel):
    token: str = Field(min_length=1, max_length=200)
    name: str = Field(min_length=1, max_length=120)
    password: str = Field(min_length=8, max_length=200)


class TripEvent(BaseModel):
    id: str
    label: str
    detail: str
    actor: str
    occurred_at: str


class TripLocation(BaseModel):
    """A single GPS breadcrumb shared by the driver during a trip."""

    id: str
    lat: float
    lng: float
    recorded_at: str


class TripDocument(BaseModel):
    id: str
    name: str
    status: Literal["Missing", "Uploaded", "Verified"]
    reference: str | None = None
    note: str | None = None
    uploaded_by_org_id: str | None = None
    uploaded_at: str | None = None
    verified_by_org_id: str | None = None
    verified_at: str | None = None
    # Real proof file (when one has been uploaded). file_url is a short-lived,
    # signature-gated link built on read; has_file lets the UI show a thumbnail.
    file_name: str | None = None
    file_mime: str | None = None
    has_file: bool = False
    file_url: str | None = None


class DocumentActionRequest(BaseModel):
    action: Literal["upload", "verify"]
    reference: str | None = None
    note: str | None = None


class ExtractedDocumentFields(BaseModel):
    eway_bill: str | None = None
    lr_number: str | None = None
    invoice_number: str | None = None
    vehicle_number: str | None = None
    gstin: str | None = None
    amount: int | None = None
    document_date: str | None = None


class OcrScanResult(BaseModel):
    engine: str | None
    fields: ExtractedDocumentFields
    suggested_reference: str | None = None
    text_excerpt: str | None = None
    applied: bool = False
    message: str | None = None


class SettlementLine(BaseModel):
    id: str
    trip_id: str
    kind: Literal["accessorial", "deduction"]
    label: str
    amount: int
    source: Literal["manual", "claim"]
    created_by_org_id: str
    created_at: str


class SettlementLineRequest(BaseModel):
    kind: Literal["accessorial", "deduction"]
    label: str
    amount: int = Field(ge=0, le=MAX_RUPEES)


class SettlementReadiness(BaseModel):
    status: Literal["Ready", "Almost", "Blocked"]
    blockers: list[str] = []


class Trip(BaseModel):
    id: str
    route: str
    truck: str
    driver: str
    phone: str
    customer: str
    status: Literal["Loading", "In transit", "At unloading", "Delivered"]
    eta: str | None = None
    pod: Literal["Not due", "Pending", "Uploaded", "Verified"]
    invoice: Literal["Not raised", "Raised", "Approved", "Partially paid", "Paid"]
    value: int
    expenses: int
    # Sum of payments recorded against this trip (computed on read). Drives the
    # partial-payment state and the receivable-outstanding figure.
    amount_paid: int = 0
    payment_age_days: int = 0
    invoice_raised_at: str | None = None
    risk: Literal["Clean", "POD risk", "ETA risk", "Payment risk"]
    waiting_minutes: int = 0
    waiting_running: bool = False
    settlement_lines: list[SettlementLine] = []
    readiness: SettlementReadiness | None = None
    delivered_at: str | None = None
    # Post-delivery hold that blocks settlement until cleared (customer rejected
    # the delivery, or goods were short/damaged). None = no hold.
    settlement_hold: Literal["POD rejected", "Damage hold"] | None = None
    next_action: str
    transporter_org_id: str | None = None
    shipper_org_id: str | None = None
    warehouse_org_id: str | None = None
    transporter_org_name: str | None = None
    shipper_org_name: str | None = None
    warehouse_org_name: str | None = None
    last_lat: float | None = None
    last_lng: float | None = None
    last_location_at: str | None = None
    trail: list[TripLocation] = []
    events: list[TripEvent]
    documents: list[TripDocument]


class CreateTripRequest(BaseModel):
    route: str
    truck: str
    driver: str
    phone: str = "+91"
    customer: str
    value: int = Field(le=MAX_RUPEES)
    expenses: int | None = Field(default=None, ge=0, le=MAX_RUPEES)
    shipper_org_id: str | None = None
    warehouse_org_id: str | None = None
    # Optional client idempotency key: makes create safe to retry (offline-sync
    # replay / lost response) — the same key returns the already-created trip.
    client_op_id: str | None = None


class TripActionRequest(BaseModel):
    action: Literal[
        "pod_uploaded",
        "pod_verified",
        "payment_received",
        "waiting_started",
        "waiting_ended",
        "location_shared",
        "mark_delivered",
        "callback_requested",
        "pod_rejected",
        "damage_hold",
        "clear_hold",
    ]
    latitude: float | None = Field(default=None, ge=-90, le=90, allow_inf_nan=False)
    longitude: float | None = Field(default=None, ge=-180, le=180, allow_inf_nan=False)
    # For payment_received: the amount received now. Omit to clear the full
    # outstanding balance; a smaller value records a partial payment.
    amount: int | None = Field(default=None, ge=0, le=MAX_RUPEES)


PayoutStatus = Literal["Processing", "Settled", "Failed"]


class Payout(BaseModel):
    id: str
    trip_id: str
    amount: int
    status: PayoutStatus
    provider: str
    provider_ref: str
    initiated_by_org_id: str
    created_at: str
    settled_at: str | None = None


class Settlement(BaseModel):
    trip_id: str
    freight_value: int
    waiting_amount: int
    accessorial_total: int
    deduction_total: int
    receivable: int
    expenses: int
    margin: int
    margin_percent: int
    amount_paid: int = 0
    amount_outstanding: int = 0
    accessorials: list[SettlementLine] = []
    deductions: list[SettlementLine] = []


class PaymentFollowup(BaseModel):
    trip_id: str
    customer: str
    invoice: str
    amount_due: int
    payment_age_days: int
    priority: Literal["Low", "Medium", "High"]
    message: str
    reminder_count: int = 0
    last_reminded_at: str | None = None


class OperationsHealth(BaseModel):
    active_trips: int
    attention_required: int
    payment_pending_rupees: int
    waiting_recoverable_rupees: int
    pod_completion_percent: int
    payment_followups: int
    missing_documents: int


class LaneSla(BaseModel):
    lane: str
    delivered_trips: int
    on_time_trips: int
    on_time_percent: int
    avg_cycle_hours: int


class CustomerStatement(BaseModel):
    counterparty: str
    trip_count: int
    outstanding_rupees: int
    overdue_rupees: int
    paid_rupees: int
    open_claims: int
    avg_payment_age_days: int


class CounterpartyScore(BaseModel):
    counterparty: str
    trip_count: int
    delivered_count: int
    on_time_percent: int
    pod_verified_percent: int
    claim_count: int
    outstanding_rupees: int
    reliability_score: int


class OperationsSummary(BaseModel):
    trip_count: int
    settlement_ready: int
    proof_completeness_percent: int
    open_claims: int
    stale_claims: int
    resolved_claims: int
    claim_rate_percent: int
    waiting_recoverable_rupees: int
    avg_payment_age_days: int
    receivable_rupees: int
    margin_rupees: int


class ComplianceAlert(BaseModel):
    id: str
    truck: str
    item: str
    due_at: str
    severity: Literal["Low", "Medium", "High"]
    status: Literal["Open", "In progress", "Resolved"] = "Open"


class ComplianceActionRequest(BaseModel):
    action: Literal["start", "resolve"]


class ActivityItem(BaseModel):
    id: str
    trip_id: str
    route: str
    truck: str
    customer: str
    risk: Literal["Clean", "POD risk", "ETA risk", "Payment risk"]
    label: str
    detail: str
    actor: str
    occurred_at: str


class WorkQueueItem(BaseModel):
    id: str
    type: Literal["Trip", "Payment", "Compliance", "Claim"]
    title: str
    detail: str
    priority: Literal["Low", "Medium", "High"]
    owner: str
    target_id: str


class InboxItem(BaseModel):
    id: str
    kind: Literal["claim", "document", "payment", "settlement"]
    title: str
    detail: str
    priority: Literal["Low", "Medium", "High"]
    target_type: Literal["trip", "claim"]
    target_id: str


class ProfitabilityItem(BaseModel):
    id: str
    group: Literal["Truck", "Lane"]
    label: str
    trips: int
    revenue: int
    expenses: int
    waiting_amount: int
    margin: int
    margin_percent: int
    status: Literal["Strong", "Watch", "Leak"]


class InsightItem(BaseModel):
    id: str
    title: str
    rationale: str
    action: str
    impact: str
    priority: Literal["Low", "Medium", "High"]


class DocumentException(BaseModel):
    id: str
    trip_id: str
    route: str
    customer: str
    document: str
    status: Literal["Missing", "Uploaded", "Verified"]
    severity: Literal["Low", "Medium", "High"]
    recommended_action: str


class CustomerUpdate(BaseModel):
    trip_id: str
    customer: str
    channel: Literal["WhatsApp", "Email", "SMS"]
    subject: str
    message: str


class DataQualityIssue(BaseModel):
    id: str
    entity: Literal["Trip", "Document", "Payment", "Compliance"]
    severity: Literal["Low", "Medium", "High"]
    issue: str
    recommended_action: str


ClaimCategory = Literal["Waiting charges", "Shortage", "Damage", "POD mismatch", "Rate", "Other"]
ClaimStatus = Literal["Open", "Under review", "Resolved", "Rejected", "Withdrawn"]
CLAIM_TERMINAL_STATUSES = ("Resolved", "Rejected", "Withdrawn")
# An open claim older than this is "stale" — a settlement disagreement that has
# been sitting unresolved and is actively holding up payment. Mirrors the
# STALE_DAYS threshold on the claims page.
CLAIM_STALE_DAYS = 5


class ClaimMessage(BaseModel):
    id: str
    claim_id: str
    kind: Literal["comment", "evidence", "status_change"]
    body: str
    author_user_id: str
    author_name: str
    author_org_id: str
    author_org_name: str
    created_at: str


class Claim(BaseModel):
    id: str
    trip_id: str
    route: str
    customer: str
    category: ClaimCategory
    subject: str
    status: ClaimStatus
    claimed_amount: int | None = None
    raised_by_org_id: str
    raised_by_org_name: str
    raised_by_user_name: str
    created_at: str
    updated_at: str
    message_count: int = 0
    messages: list[ClaimMessage] = []


class OpenClaimRequest(BaseModel):
    category: ClaimCategory
    subject: str
    body: str
    claimed_amount: int | None = Field(default=None, ge=0, le=MAX_RUPEES)


class ClaimMessageRequest(BaseModel):
    body: str
    kind: Literal["comment", "evidence"] = "comment"


class ClaimStatusRequest(BaseModel):
    status: ClaimStatus
    note: str | None = None
    # When resolving, an agreed adjustment can be posted straight onto settlement.
    adjustment_kind: Literal["accessorial", "deduction"] | None = None
    adjustment_amount: int | None = Field(default=None, ge=0, le=MAX_RUPEES)


class BootstrapPayload(BaseModel):
    trips: list[Trip]
    activity: list[ActivityItem]
    work_queue: list[WorkQueueItem]
    compliance: list[ComplianceAlert]
    profitability: list[ProfitabilityItem]
    recommendations: list[InsightItem]
    document_exceptions: list[DocumentException]
    data_quality: list[DataQualityIssue]
    claims: list[Claim]
    operations_health: OperationsHealth
    operations_summary: OperationsSummary
    lane_sla: list[LaneSla]
    ledger: list[CustomerStatement]
    counterparties: list[CounterpartyScore]
    inbox: list[InboxItem]
