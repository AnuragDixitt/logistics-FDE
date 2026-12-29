import type { SettlementLine, SettlementReadiness, Trip } from "./data";
import {
  getStoredUser,
  getToken,
  notifyUnauthorized,
  setStoredUser,
  setToken,
  type AuthUser,
  type OrgType
} from "./auth";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:8000";

export class UnauthorizedError extends Error {
  constructor() {
    super("Unauthorized");
    this.name = "UnauthorizedError";
  }
}

type ApiCurrentUser = {
  id: string;
  name: string;
  email: string;
  tours_seen?: string[];
  role: string;
  org_id: string;
  org_name: string;
  org_type: OrgType;
  permissions: string[];
};

function toAuthUser(user: ApiCurrentUser): AuthUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    orgId: user.org_id,
    orgName: user.org_name,
    orgType: user.org_type,
    permissions: user.permissions ?? [],
    toursSeen: user.tours_seen ?? []
  };
}

/** Persist (per account) that the user finished an onboarding tour. */
export async function markCoachTourSeen(tourId: string): Promise<string[]> {
  return request<string[]>(`/me/coach/${encodeURIComponent(tourId)}`, { method: "POST" });
}

export async function fetchMe(): Promise<AuthUser> {
  const user = toAuthUser(await request<ApiCurrentUser>("/auth/me"));
  setStoredUser(user);
  return user;
}

export async function login(email: string, password: string): Promise<AuthUser> {
  const response = await fetch(`${API_BASE_URL}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password })
  });
  if (!response.ok) {
    throw new Error(response.status === 401 ? "Invalid email or password" : "Login failed");
  }
  const data = (await response.json()) as { token: string; user: ApiCurrentUser };
  setToken(data.token);
  const user = toAuthUser(data.user);
  setStoredUser(user);
  clearReadCache(); // fresh session — never inherit a prior user's cached read-models
  return user;
}

type ApiTrip = {
  id: string;
  route: string;
  truck: string;
  driver: string;
  phone: string;
  customer: string;
  status: Trip["status"];
  eta: string | null;
  pod: Trip["pod"];
  invoice: Trip["invoice"];
  value: number;
  expenses: number;
  amount_paid: number;
  payment_age_days: number;
  risk: Trip["risk"];
  waiting_minutes: number;
  waiting_running: boolean;
  settlement_lines: ApiSettlementLine[];
  readiness: SettlementReadiness | null;
  delivered_at: string | null;
  settlement_hold: Trip["settlementHold"];
  next_action: string;
  transporter_org_name: string | null;
  shipper_org_name: string | null;
  warehouse_org_name: string | null;
  last_lat: number | null;
  last_lng: number | null;
  last_location_at: string | null;
  trail: ApiTripLocation[];
  events: ApiTripEvent[];
  documents: ApiTripDocument[];
};

type ApiTripLocation = {
  id: string;
  lat: number;
  lng: number;
  recorded_at: string;
};

type ApiSettlementLine = {
  id: string;
  trip_id: string;
  kind: "accessorial" | "deduction";
  label: string;
  amount: number;
  source: "manual" | "claim";
  created_by_org_id: string;
  created_at: string;
};

type ApiTripEvent = {
  id: string;
  label: string;
  detail: string;
  actor: string;
  occurred_at: string;
};

type ApiTripDocument = {
  id: string;
  name: string;
  status: Trip["documents"][number]["status"];
  reference: string | null;
  note: string | null;
  uploaded_by_org_id: string | null;
  uploaded_at: string | null;
  verified_by_org_id: string | null;
  verified_at: string | null;
  file_name: string | null;
  file_mime: string | null;
  has_file: boolean;
  file_url: string | null;
};

export type DocumentAction = "upload" | "verify";

type ApiActivityItem = {
  id: string;
  trip_id: string;
  route: string;
  truck: string;
  customer: string;
  risk: Trip["risk"];
  label: string;
  detail: string;
  actor: string;
  occurred_at: string;
};

export type ActivityItem = {
  id: string;
  tripId: string;
  route: string;
  truck: string;
  customer: string;
  risk: Trip["risk"];
  label: string;
  detail: string;
  actor: string;
  occurredAt: string;
};

type ApiPaymentFollowup = {
  trip_id: string;
  customer: string;
  invoice: Trip["invoice"];
  amount_due: number;
  payment_age_days: number;
  priority: "Low" | "Medium" | "High";
  message: string;
  reminder_count: number;
  last_reminded_at: string | null;
};

export type PaymentReminder = {
  tripId: string;
  customer: string;
  invoice: Trip["invoice"];
  amountDue: number;
  paymentAgeDays: number;
  priority: "Low" | "Medium" | "High";
  message: string;
  reminderCount: number;
  lastRemindedAt: string | null;
};

type ApiComplianceAlert = {
  id: string;
  truck: string;
  item: string;
  due_at: string;
  severity: "Low" | "Medium" | "High";
  status: "Open" | "In progress" | "Resolved";
};

export type ComplianceAlert = {
  id: string;
  truck: string;
  item: string;
  dueAt: string;
  severity: "Low" | "Medium" | "High";
  status: "Open" | "In progress" | "Resolved";
};

export type ComplianceAction = "start" | "resolve";

type ApiWorkQueueItem = {
  id: string;
  type: "Trip" | "Payment" | "Compliance" | "Claim";
  title: string;
  detail: string;
  priority: "Low" | "Medium" | "High";
  owner: string;
  target_id: string;
};

export type WorkQueueItem = {
  id: string;
  type: "Trip" | "Payment" | "Compliance" | "Claim";
  title: string;
  detail: string;
  priority: "Low" | "Medium" | "High";
  owner: string;
  targetId: string;
};

type ApiProfitabilityItem = {
  id: string;
  group: "Truck" | "Lane";
  label: string;
  trips: number;
  revenue: number;
  expenses: number;
  waiting_amount: number;
  margin: number;
  margin_percent: number;
  status: "Strong" | "Watch" | "Leak";
};

export type ProfitabilityItem = {
  id: string;
  group: "Truck" | "Lane";
  label: string;
  trips: number;
  revenue: number;
  expenses: number;
  waitingAmount: number;
  margin: number;
  marginPercent: number;
  status: "Strong" | "Watch" | "Leak";
};

type ApiInsightItem = {
  id: string;
  title: string;
  rationale: string;
  action: string;
  impact: string;
  priority: "Low" | "Medium" | "High";
};

export type InsightItem = {
  id: string;
  title: string;
  rationale: string;
  action: string;
  impact: string;
  priority: "Low" | "Medium" | "High";
};

type ApiDocumentException = {
  id: string;
  trip_id: string;
  route: string;
  customer: string;
  document: string;
  status: "Missing" | "Uploaded" | "Verified";
  severity: "Low" | "Medium" | "High";
  recommended_action: string;
};

export type DocumentException = {
  id: string;
  tripId: string;
  route: string;
  customer: string;
  document: string;
  status: "Missing" | "Uploaded" | "Verified";
  severity: "Low" | "Medium" | "High";
  recommendedAction: string;
};

type ApiCustomerUpdate = {
  trip_id: string;
  customer: string;
  channel: "WhatsApp" | "Email" | "SMS";
  subject: string;
  message: string;
};

export type CustomerUpdate = {
  tripId: string;
  customer: string;
  channel: "WhatsApp" | "Email" | "SMS";
  subject: string;
  message: string;
};

type ApiDataQualityIssue = {
  id: string;
  entity: "Trip" | "Document" | "Payment" | "Compliance";
  severity: "Low" | "Medium" | "High";
  issue: string;
  recommended_action: string;
};

export type DataQualityIssue = {
  id: string;
  entity: "Trip" | "Document" | "Payment" | "Compliance";
  severity: "Low" | "Medium" | "High";
  issue: string;
  recommendedAction: string;
};

export type TripAction =
  | "pod_uploaded"
  | "pod_verified"
  | "payment_received"
  | "waiting_started"
  | "waiting_ended"
  | "location_shared"
  | "mark_delivered"
  | "callback_requested"
  | "pod_rejected"
  | "damage_hold"
  | "clear_hold";

export type CreateTripPayload = {
  route: string;
  truck: string;
  driver: string;
  phone: string;
  customer: string;
  value: number;
  expenses?: number;
  shipperOrgId?: string;
  warehouseOrgId?: string;
  /** Client idempotency key so an offline-queued create that is replayed (or whose
   *  response was lost) returns the original trip instead of creating a duplicate. */
  clientOpId?: string;
};

export type Organization = {
  id: string;
  name: string;
  type: OrgType;
};

export async function fetchCounterpartyOrgs(): Promise<Organization[]> {
  return request<Organization[]>("/orgs/counterparties");
}

function toTrip(apiTrip: ApiTrip): Trip {
  return {
    id: apiTrip.id,
    route: apiTrip.route,
    truck: apiTrip.truck,
    driver: apiTrip.driver,
    phone: apiTrip.phone,
    customer: apiTrip.customer,
    status: apiTrip.status,
    eta: apiTrip.eta,
    pod: apiTrip.pod,
    invoice: apiTrip.invoice,
    amountPaid: apiTrip.amount_paid ?? 0,
    waitingMinutes: apiTrip.waiting_minutes,
    waitingRunning: apiTrip.waiting_running,
    settlementLines: (apiTrip.settlement_lines ?? []).map(toSettlementLine),
    readiness: apiTrip.readiness ?? undefined,
    deliveredAt: apiTrip.delivered_at,
    settlementHold: apiTrip.settlement_hold ?? null,
    value: apiTrip.value,
    expenses: apiTrip.expenses,
    paymentAgeDays: apiTrip.payment_age_days,
    risk: apiTrip.risk,
    nextAction: apiTrip.next_action,
    transporterOrgName: apiTrip.transporter_org_name,
    shipperOrgName: apiTrip.shipper_org_name,
    warehouseOrgName: apiTrip.warehouse_org_name,
    lastLat: apiTrip.last_lat,
    lastLng: apiTrip.last_lng,
    lastLocationAt: apiTrip.last_location_at,
    trail: (apiTrip.trail ?? []).map((point) => ({
      id: point.id,
      lat: point.lat,
      lng: point.lng,
      recordedAt: point.recorded_at
    })),
    events: apiTrip.events.map((event) => ({
      id: event.id,
      label: event.label,
      detail: event.detail,
      actor: event.actor,
      occurredAt: event.occurred_at
    })),
    documents: apiTrip.documents.map((document) => ({
      id: document.id,
      name: document.name,
      status: document.status,
      reference: document.reference,
      note: document.note,
      uploadedByOrgId: document.uploaded_by_org_id,
      uploadedAt: document.uploaded_at,
      verifiedByOrgId: document.verified_by_org_id,
      verifiedAt: document.verified_at,
      fileName: document.file_name,
      fileMime: document.file_mime,
      hasFile: document.has_file ?? false,
      // The API returns a root-relative, signature-gated link; make it absolute
      // so it loads directly in an <img src> / new tab.
      fileUrl: document.file_url ? `${API_BASE_URL}${document.file_url}` : null
    }))
  };
}

function toActivityItem(item: ApiActivityItem): ActivityItem {
  return {
    id: item.id,
    tripId: item.trip_id,
    route: item.route,
    truck: item.truck,
    customer: item.customer,
    risk: item.risk,
    label: item.label,
    detail: item.detail,
    actor: item.actor,
    occurredAt: item.occurred_at
  };
}

function toPaymentReminder(item: ApiPaymentFollowup): PaymentReminder {
  return {
    tripId: item.trip_id,
    customer: item.customer,
    invoice: item.invoice,
    amountDue: item.amount_due,
    paymentAgeDays: item.payment_age_days,
    priority: item.priority,
    message: item.message,
    reminderCount: item.reminder_count,
    lastRemindedAt: item.last_reminded_at
  };
}

function toComplianceAlert(alert: ApiComplianceAlert): ComplianceAlert {
  return {
    id: alert.id,
    truck: alert.truck,
    item: alert.item,
    dueAt: alert.due_at,
    severity: alert.severity,
    status: alert.status
  };
}

function toWorkQueueItem(item: ApiWorkQueueItem): WorkQueueItem {
  return {
    id: item.id,
    type: item.type,
    title: item.title,
    detail: item.detail,
    priority: item.priority,
    owner: item.owner,
    targetId: item.target_id
  };
}

function toProfitabilityItem(item: ApiProfitabilityItem): ProfitabilityItem {
  return {
    id: item.id,
    group: item.group,
    label: item.label,
    trips: item.trips,
    revenue: item.revenue,
    expenses: item.expenses,
    waitingAmount: item.waiting_amount,
    margin: item.margin,
    marginPercent: item.margin_percent,
    status: item.status
  };
}

function toInsightItem(item: ApiInsightItem): InsightItem {
  return {
    id: item.id,
    title: item.title,
    rationale: item.rationale,
    action: item.action,
    impact: item.impact,
    priority: item.priority
  };
}

function toDocumentException(item: ApiDocumentException): DocumentException {
  return {
    id: item.id,
    tripId: item.trip_id,
    route: item.route,
    customer: item.customer,
    document: item.document,
    status: item.status,
    severity: item.severity,
    recommendedAction: item.recommended_action
  };
}

function toCustomerUpdate(item: ApiCustomerUpdate): CustomerUpdate {
  return {
    tripId: item.trip_id,
    customer: item.customer,
    channel: item.channel,
    subject: item.subject,
    message: item.message
  };
}

function toDataQualityIssue(item: ApiDataQualityIssue): DataQualityIssue {
  return {
    id: item.id,
    entity: item.entity,
    severity: item.severity,
    issue: item.issue,
    recommendedAction: item.recommended_action
  };
}

function toSettlementLine(line: ApiSettlementLine): SettlementLine {
  return {
    id: line.id,
    tripId: line.trip_id,
    kind: line.kind,
    label: line.label,
    amount: line.amount,
    source: line.source,
    createdByOrgId: line.created_by_org_id,
    createdAt: line.created_at
  };
}

export type Settlement = {
  tripId: string;
  freightValue: number;
  waitingAmount: number;
  accessorialTotal: number;
  deductionTotal: number;
  receivable: number;
  expenses: number;
  margin: number;
  marginPercent: number;
  amountPaid: number;
  amountOutstanding: number;
  accessorials: SettlementLine[];
  deductions: SettlementLine[];
};

type ApiSettlement = {
  trip_id: string;
  freight_value: number;
  waiting_amount: number;
  accessorial_total: number;
  deduction_total: number;
  receivable: number;
  expenses: number;
  margin: number;
  margin_percent: number;
  amount_paid: number;
  amount_outstanding: number;
  accessorials: ApiSettlementLine[];
  deductions: ApiSettlementLine[];
};

function toSettlement(settlement: ApiSettlement): Settlement {
  return {
    tripId: settlement.trip_id,
    freightValue: settlement.freight_value,
    waitingAmount: settlement.waiting_amount,
    accessorialTotal: settlement.accessorial_total,
    deductionTotal: settlement.deduction_total,
    receivable: settlement.receivable,
    expenses: settlement.expenses,
    margin: settlement.margin,
    marginPercent: settlement.margin_percent,
    amountPaid: settlement.amount_paid ?? 0,
    amountOutstanding: settlement.amount_outstanding ?? settlement.receivable,
    accessorials: settlement.accessorials.map(toSettlementLine),
    deductions: settlement.deductions.map(toSettlementLine)
  };
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getToken();
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init?.headers
    }
  });

  if (response.status === 401) {
    clearReadCache();
    notifyUnauthorized();
    throw new UnauthorizedError();
  }

  if (!response.ok) {
    throw new Error(`API request failed: ${response.status}`);
  }

  return response.json() as Promise<T>;
}

// --- read-model cache -------------------------------------------------------
// A small in-memory TTL cache over the derived GET read-models. The win is
// instant cross-route navigation (dashboard <-> claims <-> driver <-> customer
// all overlap on trips/claims/inbox) without a network round-trip, while every
// write invalidates it so a read is never stale-after-write. Identity/permission
// and per-entity "must be fresh" endpoints deliberately stay UNCACHED.

type CacheEntry = { expiry: number; data: unknown };
const readCache = new Map<string, CacheEntry>();

function cacheNamespace(): string {
  // Scope keys by org so a logout / org-switch can never serve another org's
  // read-models from a warm cache.
  return getStoredUser()?.orgId ?? "anon";
}

async function cached<T>(path: string, ttlMs: number, opts?: { force?: boolean }): Promise<T> {
  const key = `${cacheNamespace()}:${path}`;
  if (!opts?.force) {
    const hit = readCache.get(key);
    if (hit && hit.expiry > Date.now()) {
      return hit.data as T;
    }
  }
  const data = await request<T>(path);
  readCache.set(key, { expiry: Date.now() + ttlMs, data });
  return data;
}

/** Drop every cached read-model for the CURRENT org. Call after any write so the
 *  next read re-pulls authoritative data (the server derives every read-model from
 *  one trip load, so a write can touch any of them — clearing the org's slice is the
 *  simple correct rule). */
export function invalidateReadModels(): void {
  const prefix = `${cacheNamespace()}:`;
  for (const key of [...readCache.keys()]) {
    if (key.startsWith(prefix)) readCache.delete(key);
  }
}

/** Wipe the whole read cache (on login / accept-invite / unauthorized) so a new
 *  session never sees a prior session's data. */
export function clearReadCache(): void {
  readCache.clear();
}

export async function fetchTrips(opts?: { force?: boolean }) {
  // force=true is for the driver/customer live-refresh polls, which must bypass
  // the cache to get a genuinely fresh position each tick (and refresh the cache).
  const apiTrips = await cached<ApiTrip[]>("/trips", 12_000, opts);
  return apiTrips.map(toTrip);
}

/**
 * Open a document's proof file in a new tab. The serve route is authenticated and
 * org-scoped (a plain <a href> would 401, since the browser can't attach the bearer
 * to a navigation), so we fetch the bytes with the auth header and open a blob URL.
 */
export async function openDocumentFile(fileUrl: string): Promise<void> {
  const token = getToken();
  const response = await fetch(fileUrl, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  if (response.status === 401) {
    notifyUnauthorized();
    throw new UnauthorizedError();
  }
  if (!response.ok) {
    throw new Error(`Could not open file: ${response.status}`);
  }
  const objectUrl = URL.createObjectURL(await response.blob());
  window.open(objectUrl, "_blank", "noopener");
  // Give the new tab time to load before releasing the blob.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
}

export async function fetchActivity() {
  const activity = await request<ApiActivityItem[]>("/activity");
  return activity.map(toActivityItem);
}

export async function fetchComplianceAlerts() {
  const alerts = await request<ApiComplianceAlert[]>("/vehicles/compliance");
  return alerts.map(toComplianceAlert);
}

export async function fetchWorkQueue() {
  const queue = await request<ApiWorkQueueItem[]>("/work-queue");
  return queue.map(toWorkQueueItem);
}

export async function fetchProfitability() {
  const report = await request<ApiProfitabilityItem[]>("/reports/profitability");
  return report.map(toProfitabilityItem);
}

export async function fetchRecommendations() {
  const insights = await request<ApiInsightItem[]>("/insights/recommendations");
  return insights.map(toInsightItem);
}

export async function fetchDocumentExceptions() {
  const exceptions = await request<ApiDocumentException[]>("/documents/exceptions");
  return exceptions.map(toDocumentException);
}

export async function fetchDataQualityIssues() {
  const issues = await request<ApiDataQualityIssue[]>("/data-quality/issues");
  return issues.map(toDataQualityIssue);
}

export async function createTrip(payload: CreateTripPayload) {
  const apiTrip = await request<ApiTrip>("/trips", {
    method: "POST",
    body: JSON.stringify({
      route: payload.route,
      truck: payload.truck,
      driver: payload.driver,
      phone: payload.phone,
      customer: payload.customer,
      value: payload.value,
      expenses: payload.expenses,
      shipper_org_id: payload.shipperOrgId || null,
      warehouse_org_id: payload.warehouseOrgId || null,
      client_op_id: payload.clientOpId || null
    })
  });
  invalidateReadModels();
  return toTrip(apiTrip);
}

export async function applyTripAction(
  tripId: string,
  action: TripAction,
  coords?: { latitude: number; longitude: number },
  options?: { amount?: number }
) {
  const body: Record<string, unknown> = { action };
  if (coords) Object.assign(body, coords);
  if (options?.amount != null) body.amount = options.amount;
  const apiTrip = await request<ApiTrip>(`/trips/${tripId}/actions`, {
    method: "POST",
    body: JSON.stringify(body)
  });
  invalidateReadModels();
  return toTrip(apiTrip);
}

export async function updateTripDocument(
  tripId: string,
  documentId: string,
  action: DocumentAction,
  options?: { reference?: string; note?: string }
) {
  const apiTrip = await request<ApiTrip>(`/trips/${tripId}/documents/${documentId}`, {
    method: "POST",
    body: JSON.stringify({
      action,
      reference: options?.reference ?? null,
      note: options?.note ?? null
    })
  });
  invalidateReadModels();
  return toTrip(apiTrip);
}

/** Attach a real proof file (image or PDF) to a document and mark it Uploaded. */
export async function uploadDocumentFile(
  tripId: string,
  documentId: string,
  file: File
): Promise<Trip> {
  const token = getToken();
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(`${API_BASE_URL}/trips/${tripId}/documents/${documentId}/file`, {
    method: "POST",
    // No explicit Content-Type: the browser sets the multipart boundary itself.
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form
  });
  if (response.status === 401) {
    notifyUnauthorized();
    throw new UnauthorizedError();
  }
  if (!response.ok) {
    let detail = `Upload failed: ${response.status}`;
    try {
      const body = await response.json();
      if (body?.detail) detail = String(body.detail);
    } catch {
      // non-JSON error body — keep the status-based message
    }
    throw new Error(detail);
  }
  invalidateReadModels();
  return toTrip((await response.json()) as ApiTrip);
}

export type OcrScanResult = {
  engine: string | null;
  fields: {
    eway_bill: string | null;
    lr_number: string | null;
    invoice_number: string | null;
    vehicle_number: string | null;
    gstin: string | null;
    amount: number | null;
    document_date: string | null;
  };
  suggestedReference: string | null;
  textExcerpt: string | null;
  applied: boolean;
  message: string | null;
};

export async function scanDocument(
  tripId: string,
  documentId: string,
  file: File,
  apply: boolean
): Promise<OcrScanResult> {
  const token = getToken();
  const form = new FormData();
  form.append("file", file);
  form.append("apply", apply ? "true" : "false");
  const response = await fetch(`${API_BASE_URL}/trips/${tripId}/documents/${documentId}/scan`, {
    method: "POST",
    // No explicit Content-Type: the browser sets the multipart boundary itself.
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form
  });
  if (response.status === 401) {
    notifyUnauthorized();
    throw new UnauthorizedError();
  }
  if (!response.ok) {
    throw new Error(`Scan failed: ${response.status}`);
  }
  const data = await response.json();
  // Only an applied scan persists a reference (pure OCR with apply=false is read-only).
  if (data.applied) invalidateReadModels();
  return {
    engine: data.engine,
    fields: data.fields,
    suggestedReference: data.suggested_reference,
    textExcerpt: data.text_excerpt,
    applied: data.applied,
    message: data.message
  };
}

type ApiPayout = {
  id: string;
  trip_id: string;
  amount: number;
  status: "Processing" | "Settled" | "Failed";
  provider: string;
  provider_ref: string;
  initiated_by_org_id: string;
  created_at: string;
  settled_at: string | null;
};

export type Payout = {
  id: string;
  tripId: string;
  amount: number;
  status: "Processing" | "Settled" | "Failed";
  provider: string;
  providerRef: string;
  createdAt: string;
  settledAt: string | null;
};

function toPayout(payout: ApiPayout): Payout {
  return {
    id: payout.id,
    tripId: payout.trip_id,
    amount: payout.amount,
    status: payout.status,
    provider: payout.provider,
    providerRef: payout.provider_ref,
    createdAt: payout.created_at,
    settledAt: payout.settled_at
  };
}

export async function fetchTripPayouts(tripId: string): Promise<Payout[]> {
  const rows = await request<ApiPayout[]>(`/trips/${tripId}/payouts`);
  return rows.map(toPayout);
}

export async function initiatePayout(tripId: string): Promise<Payout> {
  const payout = toPayout(await request<ApiPayout>(`/trips/${tripId}/payout`, { method: "POST" }));
  invalidateReadModels();
  return payout;
}

export async function settlePayout(payoutId: string): Promise<Payout> {
  const payout = toPayout(await request<ApiPayout>(`/payouts/${payoutId}/settle`, { method: "POST" }));
  invalidateReadModels();
  return payout;
}

export async function generateCustomerUpdate(tripId: string) {
  const update = await request<ApiCustomerUpdate>(`/trips/${tripId}/customer-update`, {
    method: "POST"
  });
  invalidateReadModels();
  return toCustomerUpdate(update);
}

export async function sendPaymentReminder(tripId: string) {
  const reminder = await request<ApiPaymentFollowup>(
    `/payments/followups/${tripId}/reminders`,
    { method: "POST" }
  );
  invalidateReadModels();
  return toPaymentReminder(reminder);
}

export async function updateComplianceAlert(alertId: string, action: ComplianceAction) {
  const alert = await request<ApiComplianceAlert>(`/vehicles/compliance/${alertId}/actions`, {
    method: "POST",
    body: JSON.stringify({ action })
  });
  invalidateReadModels();
  return toComplianceAlert(alert);
}

type ApiOperationsSummary = {
  trip_count: number;
  settlement_ready: number;
  proof_completeness_percent: number;
  open_claims: number;
  stale_claims: number;
  resolved_claims: number;
  claim_rate_percent: number;
  waiting_recoverable_rupees: number;
  avg_payment_age_days: number;
  receivable_rupees: number;
  margin_rupees: number;
};

export type OperationsSummary = {
  tripCount: number;
  settlementReady: number;
  proofCompletenessPercent: number;
  openClaims: number;
  staleClaims: number;
  resolvedClaims: number;
  claimRatePercent: number;
  waitingRecoverableRupees: number;
  avgPaymentAgeDays: number;
  receivableRupees: number;
  marginRupees: number;
};

type ApiInboxItem = {
  id: string;
  kind: "claim" | "document" | "payment" | "settlement";
  title: string;
  detail: string;
  priority: "Low" | "Medium" | "High";
  target_type: "trip" | "claim";
  target_id: string;
};

export type InboxItem = {
  id: string;
  kind: "claim" | "document" | "payment" | "settlement";
  title: string;
  detail: string;
  priority: "Low" | "Medium" | "High";
  targetType: "trip" | "claim";
  targetId: string;
};

function toInboxItem(row: ApiInboxItem): InboxItem {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    detail: row.detail,
    priority: row.priority,
    targetType: row.target_type,
    targetId: row.target_id
  };
}

export async function fetchInbox(): Promise<InboxItem[]> {
  // Cached: AuthGate re-fetches this on every non-dashboard route navigation for the
  // header badge, so a short TTL makes cross-route nav instant.
  const rows = await cached<ApiInboxItem[]>("/inbox", 10_000);
  return rows.map(toInboxItem);
}

type ApiCustomerStatement = {
  counterparty: string;
  trip_count: number;
  outstanding_rupees: number;
  overdue_rupees: number;
  paid_rupees: number;
  open_claims: number;
  avg_payment_age_days: number;
};

export type CustomerStatement = {
  counterparty: string;
  tripCount: number;
  outstandingRupees: number;
  overdueRupees: number;
  paidRupees: number;
  openClaims: number;
  avgPaymentAgeDays: number;
};

function toCustomerStatement(row: ApiCustomerStatement): CustomerStatement {
  return {
    counterparty: row.counterparty,
    tripCount: row.trip_count,
    outstandingRupees: row.outstanding_rupees,
    overdueRupees: row.overdue_rupees,
    paidRupees: row.paid_rupees,
    openClaims: row.open_claims,
    avgPaymentAgeDays: row.avg_payment_age_days
  };
}

export async function fetchLedger(): Promise<CustomerStatement[]> {
  const rows = await request<ApiCustomerStatement[]>("/reports/ledger");
  return rows.map(toCustomerStatement);
}

function toOperationsSummary(s: ApiOperationsSummary): OperationsSummary {
  return {
    tripCount: s.trip_count,
    settlementReady: s.settlement_ready,
    proofCompletenessPercent: s.proof_completeness_percent,
    openClaims: s.open_claims,
    staleClaims: s.stale_claims,
    resolvedClaims: s.resolved_claims,
    claimRatePercent: s.claim_rate_percent,
    waitingRecoverableRupees: s.waiting_recoverable_rupees,
    avgPaymentAgeDays: s.avg_payment_age_days,
    receivableRupees: s.receivable_rupees,
    marginRupees: s.margin_rupees
  };
}

export async function fetchOperationsSummary(): Promise<OperationsSummary> {
  return toOperationsSummary(await request<ApiOperationsSummary>("/reports/operations-summary"));
}

type ApiLaneSla = {
  lane: string;
  delivered_trips: number;
  on_time_trips: number;
  on_time_percent: number;
  avg_cycle_hours: number;
};

export type LaneSla = {
  lane: string;
  deliveredTrips: number;
  onTimeTrips: number;
  onTimePercent: number;
  avgCycleHours: number;
};

function toLaneSla(row: ApiLaneSla): LaneSla {
  return {
    lane: row.lane,
    deliveredTrips: row.delivered_trips,
    onTimeTrips: row.on_time_trips,
    onTimePercent: row.on_time_percent,
    avgCycleHours: row.avg_cycle_hours
  };
}

export async function fetchLaneSla(): Promise<LaneSla[]> {
  const rows = await request<ApiLaneSla[]>("/reports/lane-sla");
  return rows.map(toLaneSla);
}

type ApiCounterpartyScore = {
  counterparty: string;
  trip_count: number;
  delivered_count: number;
  on_time_percent: number;
  pod_verified_percent: number;
  claim_count: number;
  outstanding_rupees: number;
  reliability_score: number;
};

export type CounterpartyScore = {
  counterparty: string;
  tripCount: number;
  deliveredCount: number;
  onTimePercent: number;
  podVerifiedPercent: number;
  claimCount: number;
  outstandingRupees: number;
  reliabilityScore: number;
};

function toCounterpartyScore(row: ApiCounterpartyScore): CounterpartyScore {
  return {
    counterparty: row.counterparty,
    tripCount: row.trip_count,
    deliveredCount: row.delivered_count,
    onTimePercent: row.on_time_percent,
    podVerifiedPercent: row.pod_verified_percent,
    claimCount: row.claim_count,
    outstandingRupees: row.outstanding_rupees,
    reliabilityScore: row.reliability_score
  };
}

export async function fetchCounterparties(): Promise<CounterpartyScore[]> {
  const rows = await request<ApiCounterpartyScore[]>("/reports/counterparties");
  return rows.map(toCounterpartyScore);
}

type ApiBootstrap = {
  trips: ApiTrip[];
  activity: ApiActivityItem[];
  work_queue: ApiWorkQueueItem[];
  compliance: ApiComplianceAlert[];
  profitability: ApiProfitabilityItem[];
  recommendations: ApiInsightItem[];
  document_exceptions: ApiDocumentException[];
  data_quality: ApiDataQualityIssue[];
  claims: ApiClaim[];
  operations_summary: ApiOperationsSummary;
  lane_sla: ApiLaneSla[];
  ledger: ApiCustomerStatement[];
  counterparties: ApiCounterpartyScore[];
  inbox: ApiInboxItem[];
};

export type Bootstrap = {
  trips: Trip[];
  activity: ActivityItem[];
  workQueue: WorkQueueItem[];
  compliance: ComplianceAlert[];
  profitability: ProfitabilityItem[];
  recommendations: InsightItem[];
  documentExceptions: DocumentException[];
  dataQuality: DataQualityIssue[];
  claims: Claim[];
  operationsSummary: OperationsSummary;
  laneSla: LaneSla[];
  ledger: CustomerStatement[];
  counterparties: CounterpartyScore[];
  inbox: InboxItem[];
};

/**
 * One request that returns every read-model the dashboard needs on mount,
 * computed server-side from a single trip load. Replaces the ~14 separate
 * endpoint calls the dashboard used to fan out (each of which independently
 * re-ran the expensive trip-graph query and queued behind the others).
 */
export async function fetchBootstrap(): Promise<Bootstrap> {
  // The single heaviest read (the whole dashboard read-model graph). Cached briefly
  // so route nav / re-mounts are instant; every write invalidateReadModels()s it, so
  // the dashboard's post-action refreshBootstrap() still gets fresh data.
  const b = await cached<ApiBootstrap>("/bootstrap", 15_000);
  return {
    trips: b.trips.map(toTrip),
    activity: b.activity.map(toActivityItem),
    workQueue: b.work_queue.map(toWorkQueueItem),
    compliance: b.compliance.map(toComplianceAlert),
    profitability: b.profitability.map(toProfitabilityItem),
    recommendations: b.recommendations.map(toInsightItem),
    documentExceptions: b.document_exceptions.map(toDocumentException),
    dataQuality: b.data_quality.map(toDataQualityIssue),
    claims: b.claims.map(toClaim),
    operationsSummary: toOperationsSummary(b.operations_summary),
    laneSla: b.lane_sla.map(toLaneSla),
    ledger: b.ledger.map(toCustomerStatement),
    counterparties: b.counterparties.map(toCounterpartyScore),
    inbox: b.inbox.map(toInboxItem)
  };
}

export async function downloadReportCsv(path: string, filename: string): Promise<void> {
  const token = getToken();
  const response = await fetch(`${API_BASE_URL}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  if (response.status === 401) {
    notifyUnauthorized();
    throw new UnauthorizedError();
  }
  if (!response.ok) {
    throw new Error(`CSV request failed: ${response.status}`);
  }
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export async function fetchProofPackHtml(tripId: string): Promise<string> {
  const token = getToken();
  const response = await fetch(`${API_BASE_URL}/trips/${tripId}/proof-pack`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  if (response.status === 401) {
    notifyUnauthorized();
    throw new UnauthorizedError();
  }
  if (!response.ok) {
    throw new Error(`Proof pack request failed: ${response.status}`);
  }
  return response.text();
}

export async function fetchSettlement(tripId: string) {
  return toSettlement(await request<ApiSettlement>(`/trips/${tripId}/settlement`));
}

export async function addSettlementLine(
  tripId: string,
  kind: "accessorial" | "deduction",
  label: string,
  amount: number
) {
  const settlement = await request<ApiSettlement>(`/trips/${tripId}/settlement/lines`, {
    method: "POST",
    body: JSON.stringify({ kind, label, amount })
  });
  invalidateReadModels();
  return toSettlement(settlement);
}

export async function deleteSettlementLine(tripId: string, lineId: string) {
  const settlement = await request<ApiSettlement>(`/trips/${tripId}/settlement/lines/${lineId}`, {
    method: "DELETE"
  });
  invalidateReadModels();
  return toSettlement(settlement);
}

// --- Claims ---------------------------------------------------------------

export type ClaimCategory = "Waiting charges" | "Shortage" | "Damage" | "POD mismatch" | "Rate" | "Other";
export type ClaimStatus = "Open" | "Under review" | "Resolved" | "Rejected" | "Withdrawn";
export type ClaimMessageKind = "comment" | "evidence" | "status_change";

export const CLAIM_TERMINAL_STATUSES: ClaimStatus[] = ["Resolved", "Rejected", "Withdrawn"];

type ApiClaimMessage = {
  id: string;
  claim_id: string;
  kind: ClaimMessageKind;
  body: string;
  author_user_id: string;
  author_name: string;
  author_org_id: string;
  author_org_name: string;
  created_at: string;
};

export type ClaimMessage = {
  id: string;
  claimId: string;
  kind: ClaimMessageKind;
  body: string;
  authorUserId: string;
  authorName: string;
  authorOrgId: string;
  authorOrgName: string;
  createdAt: string;
};

type ApiClaim = {
  id: string;
  trip_id: string;
  route: string;
  customer: string;
  category: ClaimCategory;
  subject: string;
  status: ClaimStatus;
  claimed_amount: number | null;
  raised_by_org_id: string;
  raised_by_org_name: string;
  raised_by_user_name: string;
  created_at: string;
  updated_at: string;
  message_count: number;
  messages: ApiClaimMessage[];
};

export type Claim = {
  id: string;
  tripId: string;
  route: string;
  customer: string;
  category: ClaimCategory;
  subject: string;
  status: ClaimStatus;
  claimedAmount: number | null;
  raisedByOrgId: string;
  raisedByOrgName: string;
  raisedByUserName: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  messages: ClaimMessage[];
};

export type OpenClaimPayload = {
  category: ClaimCategory;
  subject: string;
  body: string;
  claimedAmount?: number | null;
};

function toClaimMessage(message: ApiClaimMessage): ClaimMessage {
  return {
    id: message.id,
    claimId: message.claim_id,
    kind: message.kind,
    body: message.body,
    authorUserId: message.author_user_id,
    authorName: message.author_name,
    authorOrgId: message.author_org_id,
    authorOrgName: message.author_org_name,
    createdAt: message.created_at
  };
}

function toClaim(claim: ApiClaim): Claim {
  return {
    id: claim.id,
    tripId: claim.trip_id,
    route: claim.route,
    customer: claim.customer,
    category: claim.category,
    subject: claim.subject,
    status: claim.status,
    claimedAmount: claim.claimed_amount,
    raisedByOrgId: claim.raised_by_org_id,
    raisedByOrgName: claim.raised_by_org_name,
    raisedByUserName: claim.raised_by_user_name,
    createdAt: claim.created_at,
    updatedAt: claim.updated_at,
    messageCount: claim.message_count,
    messages: (claim.messages ?? []).map(toClaimMessage)
  };
}

export async function fetchClaims() {
  const claims = await cached<ApiClaim[]>("/claims", 15_000);
  return claims.map(toClaim);
}

export async function fetchClaim(claimId: string) {
  return toClaim(await request<ApiClaim>(`/claims/${claimId}`));
}

export async function openClaim(tripId: string, payload: OpenClaimPayload) {
  const claim = await request<ApiClaim>(`/trips/${tripId}/claims`, {
    method: "POST",
    body: JSON.stringify({
      category: payload.category,
      subject: payload.subject,
      body: payload.body,
      claimed_amount: payload.claimedAmount ?? null
    })
  });
  invalidateReadModels();
  return toClaim(claim);
}

export async function postClaimMessage(
  claimId: string,
  body: string,
  kind: "comment" | "evidence" = "comment"
) {
  const claim = await request<ApiClaim>(`/claims/${claimId}/messages`, {
    method: "POST",
    body: JSON.stringify({ body, kind })
  });
  invalidateReadModels();
  return toClaim(claim);
}

export type ClaimAdjustment = {
  kind: "accessorial" | "deduction";
  amount: number;
};

export async function changeClaimStatus(
  claimId: string,
  status: ClaimStatus,
  note?: string,
  adjustment?: ClaimAdjustment
) {
  const claim = await request<ApiClaim>(`/claims/${claimId}/status`, {
    method: "POST",
    body: JSON.stringify({
      status,
      note: note ?? null,
      adjustment_kind: adjustment?.kind ?? null,
      adjustment_amount: adjustment?.amount ?? null
    })
  });
  invalidateReadModels();
  return toClaim(claim);
}

// --- Team management: org members + invites ---------------------------------

export type OrgMember = {
  id: string;
  name: string;
  email: string;
  role: string;
  isSelf: boolean;
};

export type OrgInvite = {
  id: string;
  email: string;
  role: string;
  status: string;
  invitedBy: string;
  createdAt: string;
  expiresAt: string;
  acceptToken: string | null;
  acceptPath: string | null;
};

type ApiOrgMember = {
  id: string;
  name: string;
  email: string;
  role: string;
  is_self: boolean;
};

type ApiOrgInvite = {
  id: string;
  email: string;
  role: string;
  status: string;
  invited_by: string;
  created_at: string;
  expires_at: string;
  accept_token: string | null;
  accept_path: string | null;
};

function toOrgMember(member: ApiOrgMember): OrgMember {
  return {
    id: member.id,
    name: member.name,
    email: member.email,
    role: member.role,
    isSelf: member.is_self
  };
}

function toOrgInvite(invite: ApiOrgInvite): OrgInvite {
  return {
    id: invite.id,
    email: invite.email,
    role: invite.role,
    status: invite.status,
    invitedBy: invite.invited_by,
    createdAt: invite.created_at,
    expiresAt: invite.expires_at,
    acceptToken: invite.accept_token,
    acceptPath: invite.accept_path
  };
}

/** Like request(), but surfaces the server's `detail` message so the team UI can
 *  show "already invited" / "email already exists" instead of a bare status code. */
async function requestWithDetail<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getToken();
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init?.headers
    }
  });
  if (response.status === 401) {
    notifyUnauthorized();
    throw new UnauthorizedError();
  }
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, `Request failed (${response.status})`));
  }
  return response.json() as Promise<T>;
}

async function readErrorDetail(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { detail?: unknown };
    if (typeof body?.detail === "string") return body.detail;
    if (body?.detail) return JSON.stringify(body.detail);
  } catch {
    // non-JSON body; fall through
  }
  return fallback;
}

export async function fetchOrgMembers(): Promise<OrgMember[]> {
  // Low-churn roster — a longer TTL is safe; invalidated when an invite is accepted.
  const rows = await cached<ApiOrgMember[]>("/org/members", 60_000);
  return rows.map(toOrgMember);
}

export async function fetchOrgInvites(): Promise<OrgInvite[]> {
  const rows = await cached<ApiOrgInvite[]>("/org/invites", 30_000);
  return rows.map(toOrgInvite);
}

export async function createOrgInvite(email: string, role: string): Promise<OrgInvite> {
  const row = await requestWithDetail<ApiOrgInvite>("/org/invites", {
    method: "POST",
    body: JSON.stringify({ email, role })
  });
  invalidateReadModels();
  return toOrgInvite(row);
}

export async function revokeOrgInvite(inviteId: string): Promise<OrgInvite> {
  const row = await requestWithDetail<ApiOrgInvite>(
    `/org/invites/${encodeURIComponent(inviteId)}/revoke`,
    { method: "POST" }
  );
  invalidateReadModels();
  return toOrgInvite(row);
}

/** Redeem an invite token: creates the account on the server and logs in. Public
 *  (the invitee has no session yet), so it doesn't go through request(). */
export async function acceptInvite(
  token: string,
  name: string,
  password: string
): Promise<AuthUser> {
  const response = await fetch(`${API_BASE_URL}/auth/accept-invite`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, name, password })
  });
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, "Could not accept this invite"));
  }
  const data = (await response.json()) as { token: string; user: ApiCurrentUser };
  setToken(data.token);
  const user = toAuthUser(data.user);
  setStoredUser(user);
  clearReadCache(); // fresh session — never inherit a prior user's cached read-models
  return user;
}
