export type TripStatus = "Loading" | "In transit" | "At unloading" | "Delivered";
export type PodStatus = "Not due" | "Pending" | "Uploaded" | "Verified";
export type InvoiceStatus = "Not raised" | "Raised" | "Approved" | "Partially paid" | "Paid";
export type TripRisk = "Clean" | "POD risk" | "ETA risk" | "Payment risk";

export type TripEvent = {
  id: string;
  label: string;
  detail: string;
  actor: string;
  occurredAt: string;
};

export type TripLocation = {
  id: string;
  lat: number;
  lng: number;
  recordedAt: string;
};

export type TripDocument = {
  id: string;
  name: string;
  status: "Missing" | "Uploaded" | "Verified";
  reference?: string | null;
  note?: string | null;
  uploadedByOrgId?: string | null;
  uploadedAt?: string | null;
  verifiedByOrgId?: string | null;
  verifiedAt?: string | null;
  // Real proof file (when one has been uploaded). fileUrl is a short-lived
  // signed link served by the API; hasFile drives the thumbnail / View control.
  fileName?: string | null;
  fileMime?: string | null;
  hasFile?: boolean;
  fileUrl?: string | null;
};

export type SettlementLineKind = "accessorial" | "deduction";

export type SettlementLine = {
  id: string;
  tripId: string;
  kind: SettlementLineKind;
  label: string;
  amount: number;
  source: "manual" | "claim";
  createdByOrgId: string;
  createdAt: string;
};

export type SettlementReadiness = {
  status: "Ready" | "Almost" | "Blocked";
  blockers: string[];
};

export type Trip = {
  id: string;
  route: string;
  truck: string;
  driver: string;
  phone: string;
  customer: string;
  status: TripStatus;
  eta: string | null;
  pod: PodStatus;
  invoice: InvoiceStatus;
  waitingMinutes: number;
  waitingRunning: boolean;
  settlementLines: SettlementLine[];
  readiness?: SettlementReadiness;
  deliveredAt?: string | null;
  settlementHold?: "POD rejected" | "Damage hold" | null;
  value: number;
  expenses: number;
  amountPaid?: number;
  paymentAgeDays: number;
  risk: TripRisk;
  nextAction: string;
  transporterOrgName?: string | null;
  shipperOrgName?: string | null;
  warehouseOrgName?: string | null;
  lastLat?: number | null;
  lastLng?: number | null;
  lastLocationAt?: string | null;
  trail?: TripLocation[];
  events: TripEvent[];
  documents: TripDocument[];
};

export const WAITING_RATE_PER_HOUR = 2500;

// Seed timestamps are anchored to load time so the offline demo always shows
// recent, relative-looking times. Real data comes from the API as ISO strings.
const seedNow = Date.now();
const minutesAgo = (minutes: number) => new Date(seedNow - minutes * 60_000).toISOString();
const hoursFromNow = (hours: number) => new Date(seedNow + hours * 3_600_000).toISOString();
const daysFromNow = (days: number) => new Date(seedNow + days * 86_400_000).toISOString();

export const trips: Trip[] = [
  {
    id: "TRP-4821",
    route: "Delhi -> Pune",
    truck: "HR55 AT 9182",
    driver: "Ramesh Kumar",
    phone: "+91 98765 11820",
    customer: "Apex Auto Components",
    status: "At unloading",
    eta: hoursFromNow(4),
    pod: "Pending",
    invoice: "Not raised",
    waitingMinutes: 260,
    waitingRunning: true,
    settlementLines: [],
    value: 82400,
    expenses: 63800,
    paymentAgeDays: 0,
    risk: "POD risk",
    nextAction: "Capture signed POD and confirm waiting charges with warehouse gate.",
    events: [
      {
        id: "evt-4821-1",
        label: "Trip dispatched",
        detail: "Vehicle assigned and LR shared with driver.",
        actor: "Dispatcher",
        occurredAt: minutesAgo(360)
      },
      {
        id: "evt-4821-2",
        label: "At unloading",
        detail: "Driver reached consignee gate; waiting clock is running.",
        actor: "Driver",
        occurredAt: minutesAgo(260)
      }
    ],
    documents: [
      { id: "doc-4821-lr", name: "LR / Bilty", status: "Verified" },
      { id: "doc-4821-eway", name: "E-way bill", status: "Verified" },
      { id: "doc-4821-pod", name: "POD", status: "Missing" },
      { id: "doc-4821-invoice", name: "Invoice", status: "Missing" },
      { id: "doc-4821-waiting", name: "Waiting proof", status: "Uploaded" }
    ]
  },
  {
    id: "TRP-4816",
    route: "Chennai -> Hosur",
    truck: "TN09 CX 7721",
    driver: "Muthu Selvan",
    phone: "+91 98404 77210",
    customer: "Veda Retail DC",
    status: "Delivered",
    eta: null,
    pod: "Verified",
    invoice: "Approved",
    waitingMinutes: 110,
    waitingRunning: false,
    settlementLines: [],
    value: 36200,
    expenses: 24800,
    paymentAgeDays: 6,
    risk: "Clean",
    nextAction: "Push approved invoice into payment follow-up queue.",
    events: [
      {
        id: "evt-4816-1",
        label: "POD verified",
        detail: "Signed POD matched against route and customer.",
        actor: "Billing team",
        occurredAt: minutesAgo(1200)
      },
      {
        id: "evt-4816-2",
        label: "Invoice approved",
        detail: "Customer approved invoice for payment cycle.",
        actor: "Finance",
        occurredAt: minutesAgo(180)
      }
    ],
    documents: [
      { id: "doc-4816-lr", name: "LR / Bilty", status: "Verified" },
      { id: "doc-4816-eway", name: "E-way bill", status: "Verified" },
      { id: "doc-4816-pod", name: "POD", status: "Verified" },
      { id: "doc-4816-invoice", name: "Invoice", status: "Uploaded" },
      { id: "doc-4816-waiting", name: "Waiting proof", status: "Missing" }
    ]
  }
  // NOTE: keep this offline seed in sync with services/api/seed_data.py SEED_TRIPS
  // (the canonical API seed). Both currently define the same two trips; adding a trip
  // here without adding it to the Python seed (and vice versa) makes the offline demo
  // diverge from a freshly-seeded API.
];

export const vehicles = [
  { truck: "HR55 AT 9182", profit: 18600, utilization: "82%", issue: "POD pending" },
  { truck: "TN09 CX 7721", profit: 11400, utilization: "91%", issue: "Clean" },
  { truck: "MH04 JK 3380", profit: 9850, utilization: "76%", issue: "ETA risk" },
  { truck: "RJ14 QB 4410", profit: 6920, utilization: "68%", issue: "Fitness due" }
];

export const complianceAlerts = [
  {
    id: "cmp-rj14-fitness",
    truck: "RJ14 QB 4410",
    item: "Fitness certificate",
    dueAt: daysFromNow(4),
    severity: "High",
    status: "Open"
  },
  {
    id: "cmp-mh04-insurance",
    truck: "MH04 JK 3380",
    item: "Insurance renewal",
    dueAt: daysFromNow(12),
    severity: "Medium",
    status: "Open"
  },
  {
    id: "cmp-hr55-puc",
    truck: "HR55 AT 9182",
    item: "PUC check",
    dueAt: daysFromNow(21),
    severity: "Low",
    status: "Open"
  }
] as const;

export const actions = [
  "Upload POD for TRP-4821",
  "Approve Rs 12,400 waiting charges",
  "Renew fitness for RJ14 QB 4410",
  "Send payment reminder to Northline 3PL"
];

export function formatRupees(value: number) {
  return `Rs ${value.toLocaleString("en-IN")}`;
}

export function formatDuration(minutes: number) {
  if (minutes === 0) {
    return "0h";
  }

  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return `${hours}h ${remainingMinutes}m`;
}

// API and seed timestamps are ISO-8601 UTC strings. These helpers render them
// for Indian users; keep them as the single place display formatting happens.
export function formatDateTime(iso: string | null) {
  if (!iso) {
    return "—";
  }

  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }

  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(date);
}

export function formatEta(trip: Trip) {
  if (trip.status === "Delivered") {
    return "Delivered";
  }
  if (!trip.eta) {
    return "Not scheduled";
  }
  return formatDateTime(trip.eta);
}

export function formatRelativeTime(iso: string | null) {
  if (!iso) {
    return "—";
  }

  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) {
    return "—";
  }
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) {
    return "Just now";
  }
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  return `${Math.round(hours / 24)}d ago`;
}

export function formatDueDate(iso: string) {
  const due = new Date(iso);
  if (Number.isNaN(due.getTime())) {
    return "—";
  }
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  const startOfDue = due.setHours(0, 0, 0, 0);
  const diffDays = Math.round((startOfDue - startOfToday) / 86_400_000);

  if (diffDays > 1) {
    return `Due in ${diffDays} days`;
  }
  if (diffDays === 1) {
    return "Due tomorrow";
  }
  if (diffDays === 0) {
    return "Due today";
  }
  if (diffDays === -1) {
    return "Overdue by 1 day";
  }
  return `Overdue by ${Math.abs(diffDays)} days`;
}

// Mirrors the backend readiness check for offline/local trips. It cannot see
// claims (the dashboard does not load them), so the API value is preferred.
export function computeReadiness(trip: Trip): SettlementReadiness {
  const byName = new Map(trip.documents.map((document) => [document.name, document]));
  const blockers: string[] = [];
  let hard = false;

  if (trip.settlementHold) {
    blockers.push(`On hold: ${trip.settlementHold}`);
    hard = true;
  }
  for (const required of ["LR / Bilty", "E-way bill", "POD"]) {
    const document = byName.get(required);
    if (!document || document.status !== "Verified") {
      blockers.push(`${required} not verified`);
      hard = true;
    }
  }
  if (trip.waitingMinutes > 0) {
    const proof = byName.get("Waiting proof");
    if (!proof || proof.status === "Missing") {
      blockers.push("Waiting proof missing");
      hard = true;
    }
  }
  if (trip.invoice === "Not raised") {
    blockers.push("Invoice not raised");
  } else if (trip.invoice === "Raised") {
    blockers.push("Invoice not approved");
  }

  if (blockers.length === 0) {
    return { status: "Ready", blockers: [] };
  }
  return { status: hard ? "Blocked" : "Almost", blockers };
}

export function calculateSettlement(trip: Trip) {
  const waitingAmount = Math.round((trip.waitingMinutes / 60) * WAITING_RATE_PER_HOUR);
  const lines = trip.settlementLines ?? [];
  const accessorials = lines.filter((line) => line.kind === "accessorial");
  const deductions = lines.filter((line) => line.kind === "deduction");
  const accessorialTotal = accessorials.reduce((total, line) => total + line.amount, 0);
  const deductionTotal = deductions.reduce((total, line) => total + line.amount, 0);
  const receivable = trip.value + waitingAmount + accessorialTotal - deductionTotal;
  const margin = receivable - trip.expenses;
  const marginPercent = receivable > 0 ? Math.round((margin / receivable) * 100) : 0;
  const amountPaid = trip.amountPaid ?? 0;
  const amountOutstanding = Math.max(receivable - amountPaid, 0);

  return {
    freightValue: trip.value,
    waitingAmount,
    accessorialTotal,
    deductionTotal,
    accessorials,
    deductions,
    receivable,
    expenses: trip.expenses,
    margin,
    marginPercent,
    amountPaid,
    amountOutstanding
  };
}

export function createTripEvent(label: string, detail: string, actor = "Fleet desk"): TripEvent {
  return {
    id: `evt-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    label,
    detail,
    actor,
    occurredAt: new Date().toISOString()
  };
}

export function defaultTripDocuments(tripId: string): TripDocument[] {
  return [
    { id: `doc-${tripId}-lr`, name: "LR / Bilty", status: "Missing" },
    { id: `doc-${tripId}-eway`, name: "E-way bill", status: "Missing" },
    { id: `doc-${tripId}-pod`, name: "POD", status: "Missing" },
    { id: `doc-${tripId}-invoice`, name: "Invoice", status: "Missing" },
    { id: `doc-${tripId}-waiting`, name: "Waiting proof", status: "Missing" }
  ];
}
