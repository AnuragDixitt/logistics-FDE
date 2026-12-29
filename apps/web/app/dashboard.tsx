"use client";

import Link from "next/link";
import { FormEvent, useEffect, useMemo, useState } from "react";
import LoadingScreen from "./LoadingScreen";
import {
  addSettlementLine,
  applyTripAction,
  createTrip,
  fetchBootstrap,
  fetchCounterpartyOrgs,
  deleteSettlementLine,
  downloadReportCsv,
  fetchProofPackHtml,
  fetchTrips,
  openDocumentFile,
  generateCustomerUpdate,
  sendPaymentReminder,
  updateComplianceAlert,
  fetchTripPayouts,
  initiatePayout,
  settlePayout,
  scanDocument,
  updateTripDocument,
  uploadDocumentFile,
  type Bootstrap,
  type DocumentAction,
  type ActivityItem,
  type ComplianceAction,
  type ComplianceAlert,
  type CreateTripPayload,
  type Organization,
  type CustomerUpdate,
  type DataQualityIssue,
  type DocumentException,
  type CounterpartyScore,
  type CustomerStatement,
  type Payout,
  type InboxItem,
  type InsightItem,
  type LaneSla,
  type OperationsSummary,
  type ProfitabilityItem,
  type TripAction,
  type WorkQueueItem
} from "./api";
import {
  calculateSettlement,
  computeReadiness,
  createTripEvent,
  defaultTripDocuments,
  formatDuration,
  formatDueDate,
  formatEta,
  formatRelativeTime,
  formatRupees,
  complianceAlerts as initialComplianceAlerts,
  trips as initialTrips,
  type Trip
} from "./data";
import {
  clearSyncedIdMap,
  loadPendingOperations,
  loadStoredTrips,
  loadSyncedIdMap,
  queueCreateTrip,
  queueTripAction,
  recordSyncedId,
  removePendingOperation,
  saveStoredTrips,
  type PendingOperation
} from "./offline";
import { buildPaymentFollowups } from "./payments";
import { can, getStoredUser, type AuthUser } from "./auth";

// A role-aware "typical day" so a brand-new user knows where to start instead of
// landing cold in a dense, multi-tab console.
function buildWelcome(user: AuthUser): { role: string; steps: string[] } {
  const caps = user.permissions ?? [];
  if (caps.includes("trips.pod") && !caps.includes("trips.bill")) {
    return {
      role: "Driver",
      steps: ["Open your assigned trip", "Tap Upload POD photo when delivered", "Report gate-in / gate-out so waiting is tracked"]
    };
  }
  if (user.orgType === "shipper") {
    return {
      role: "Shipper",
      steps: ["Track your shipments on the Trips tab", "Verify delivery proof when it arrives", "Raise a claim if there's a shortage or damage"]
    };
  }
  if (user.orgType === "warehouse") {
    return {
      role: "Warehouse",
      steps: ["Find the trip at your gate", "Report gate-in / gate-out", "Upload the waiting proof photo"]
    };
  }
  if (caps.includes("trips.finance") && !caps.includes("trips.create")) {
    return {
      role: "Finance",
      steps: ["Review receivables in the Ledger", "Verify invoices and record payments", "Send payment reminders"]
    };
  }
  return {
    role: "Fleet desk",
    steps: ["Check the Inbox for what needs action", "Verify POD photos on the Trips tab", "Follow up payments in the Ledger"]
  };
}
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { HorizontalBarChart } from "@/components/charts";
import { StatCard, toneColors, type BadgeTone } from "@/components/ui/stat-card";
import { NotificationsBell } from "@/components/notifications-bell";
import { TeamPanel } from "@/components/team-panel";
import { toast } from "@/components/ui/toast";
import { docStatusTone } from "@/lib/status-tone";
import { PlaceCombobox } from "@/components/place-combobox";
import { type Place } from "@/lib/geocode";
import Fuse from "fuse.js";
import { cn } from "@/lib/utils";
import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  FileCheck2,
  Timer,
  Truck,
  Wallet
} from "lucide-react";

type Filter = "All" | "Needs action" | "POD pending" | "Payment delayed";

const filters: Filter[] = ["All", "Needs action", "POD pending", "Payment delayed"];

/** Severity → color tone for status badges (High/Medium/Low and friends). */
function levelTone(level: string): BadgeTone {
  if (level === "High") return "red";
  if (level === "Medium") return "amber";
  return "neutral";
}

function matchesFilter(trip: Trip, filter: Filter) {
  if (filter === "Needs action") {
    return trip.risk !== "Clean";
  }
  if (filter === "POD pending") {
    return trip.pod === "Pending" || trip.pod === "Uploaded";
  }
  if (filter === "Payment delayed") {
    return trip.paymentAgeDays > 21;
  }
  return true;
}

function normalizeTrips(trips: Trip[]) {
  return trips.map((trip) => ({
    ...trip,
    events: trip.events ?? [
      createTripEvent("Trip restored", "Older saved trip restored without prior event history.", "System")
    ],
    documents: trip.documents ?? defaultTripDocuments(trip.id)
  }));
}

function updateDocumentStatus(
  trip: Trip,
  documentName: string,
  status: Trip["documents"][number]["status"]
) {
  return trip.documents.map((document) =>
    document.name === documentName ? { ...document, status } : document
  );
}

function buildActivityFromTrips(trips: Trip[]): ActivityItem[] {
  return trips
    .flatMap((trip) =>
      trip.events.map((event) => ({
        id: `${trip.id}-${event.id}`,
        tripId: trip.id,
        route: trip.route,
        truck: trip.truck,
        customer: trip.customer,
        risk: trip.risk,
        label: event.label,
        detail: event.detail,
        actor: event.actor,
        occurredAt: event.occurredAt
      }))
    )
    .slice(0, 12);
}

function buildWorkQueueFromState(
  trips: Trip[],
  complianceAlerts: ComplianceAlert[]
): WorkQueueItem[] {
  const queue: WorkQueueItem[] = [];

  trips.forEach((trip) => {
    if (trip.risk !== "Clean") {
      queue.push({
        id: `work-trip-${trip.id}`,
        type: "Trip",
        title: `${trip.id}: ${trip.risk}`,
        detail: trip.nextAction,
        priority: trip.risk === "ETA risk" ? "Medium" : "High",
        owner: "Fleet desk",
        targetId: trip.id
      });
    }

    if (trip.invoice !== "Paid" && trip.paymentAgeDays > 21) {
      queue.push({
        id: `work-payment-${trip.id}`,
        type: "Payment",
        title: `Payment delayed: ${trip.customer}`,
        detail: `${trip.id} invoice is ${trip.paymentAgeDays} days old.`,
        priority: "High",
        owner: "Finance",
        targetId: trip.id
      });
    }
  });

  complianceAlerts
    .filter((alert) => alert.status !== "Resolved")
    .forEach((alert) => {
      queue.push({
        id: `work-compliance-${alert.id}`,
        type: "Compliance",
        title: `${alert.item}: ${alert.truck}`,
        detail: `${formatDueDate(alert.dueAt)}. Current status: ${alert.status}.`,
        priority: alert.severity,
        owner: "Fleet admin",
        targetId: alert.id
      });
    });

  const priorityOrder = { High: 0, Medium: 1, Low: 2 };
  return queue.sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority]).slice(0, 10);
}

function buildProfitabilityFromTrips(trips: Trip[]): ProfitabilityItem[] {
  const buckets = new Map<string, ProfitabilityItem>();

  trips.forEach((trip) => {
    const settlement = calculateSettlement(trip);
    [
      { group: "Truck" as const, label: trip.truck },
      { group: "Lane" as const, label: trip.route }
    ].forEach(({ group, label }) => {
      const id = `${group.toLowerCase()}-${label}`;
      const current =
        buckets.get(id) ??
        {
          id,
          group,
          label,
          trips: 0,
          revenue: 0,
          expenses: 0,
          waitingAmount: 0,
          margin: 0,
          marginPercent: 0,
          status: "Watch" as const
        };

      current.trips += 1;
      current.revenue += settlement.receivable;
      current.expenses += settlement.expenses;
      current.waitingAmount += settlement.waitingAmount;
      current.margin += settlement.margin;
      current.marginPercent =
        current.revenue > 0 ? Math.round((current.margin / current.revenue) * 100) : 0;
      current.status =
        current.marginPercent >= 20 ? "Strong" : current.marginPercent >= 10 ? "Watch" : "Leak";
      buckets.set(id, current);
    });
  });

  const statusOrder = { Leak: 0, Watch: 1, Strong: 2 };
  return Array.from(buckets.values()).sort(
    (a, b) => statusOrder[a.status] - statusOrder[b.status] || a.margin - b.margin
  );
}

function buildRecommendationsFromState(
  trips: Trip[],
  profitability: ProfitabilityItem[]
): InsightItem[] {
  const delayedValue = trips
    .filter((trip) => trip.invoice !== "Paid" && trip.paymentAgeDays > 21)
    .reduce((total, trip) => total + trip.value, 0);
  const waitingValue = trips.reduce(
    (total, trip) =>
      total + (trip.invoice !== "Paid" ? calculateSettlement(trip).waitingAmount : 0),
    0
  );
  const podRiskCount = trips.filter((trip) => trip.pod === "Pending" || trip.pod === "Uploaded").length;
  const weakest = profitability.find((item) => item.status === "Leak");
  const insights: InsightItem[] = [];

  if (delayedValue > 0) {
    insights.push({
      id: "insight-payment-aging",
      title: "Prioritize delayed receivables",
      rationale: `${formatRupees(delayedValue)} is tied up in invoices older than 21 days.`,
      action: "Send reminders and ask for confirmed payment dates today.",
      impact: "Improves cash conversion and reduces owner-funded working capital.",
      priority: "High"
    });
  }

  if (waitingValue > 0) {
    insights.push({
      id: "insight-waiting-recovery",
      title: "Recover waiting charges before invoice closure",
      rationale: `${formatRupees(waitingValue)} of waiting charges is attached to unpaid trips.`,
      action: "Verify gate proofs and add waiting charge lines before invoice approval.",
      impact: "Prevents recoverable delay cost from being written off.",
      priority: "High"
    });
  }

  if (podRiskCount > 0) {
    insights.push({
      id: "insight-pod-desk",
      title: "Clear POD exceptions",
      rationale: `${podRiskCount} trips have PODs pending or awaiting verification.`,
      action: "Use driver follow-up and proof timeline to close POD gaps.",
      impact: "Reduces invoice delays and customer claims.",
      priority: "Medium"
    });
  }

  if (weakest) {
    insights.push({
      id: "insight-margin-leak",
      title: "Review low-margin lane or truck",
      rationale: `${weakest.label} is running at ${weakest.marginPercent}% margin.`,
      action: "Check expenses, waiting charges, and next quote before assigning again.",
      impact: "Protects margin before repeat dispatch decisions.",
      priority: "Medium"
    });
  }

  return insights.length > 0
    ? insights
    : [
        {
          id: "insight-clean-desk",
          title: "Operations are under control",
          rationale: "No high-priority settlement, payment, or compliance exceptions are open.",
          action: "Review profitability before accepting the next load.",
          impact: "Keeps dispatch decisions tied to realized margin.",
          priority: "Low"
        }
      ];
}

function buildDocumentExceptionsFromTrips(trips: Trip[]): DocumentException[] {
  const severityOrder = { High: 0, Medium: 1, Low: 2 };

  return trips
    .flatMap((trip) =>
      trip.documents
        .filter((document) => document.status !== "Verified")
        .map((document) => {
          const severity: DocumentException["severity"] =
            document.name === "POD" && trip.status === "Delivered"
              ? "High"
              : document.name === "Invoice" && trip.pod === "Verified" && trip.invoice === "Not raised"
                ? "High"
                : document.status === "Missing"
                  ? "Medium"
                  : "Low";
          const recommendedAction =
            document.status === "Missing"
              ? `Collect ${document.name} from driver or fleet desk.`
              : document.name === "POD"
                ? "Verify POD stamp, consignee name, and trip details."
                : document.name === "Invoice"
                  ? "Attach invoice copy before payment follow-up."
                  : `Verify uploaded ${document.name}.`;

          return {
            id: `${trip.id}-${document.id}`,
            tripId: trip.id,
            route: trip.route,
            customer: trip.customer,
            document: document.name,
            status: document.status,
            severity,
            recommendedAction
          };
        })
    )
    .sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);
}

function buildDataQualityIssuesFromState(
  trips: Trip[],
  complianceAlerts: ComplianceAlert[]
): DataQualityIssue[] {
  const issues: DataQualityIssue[] = [];

  trips.forEach((trip) => {
    if (trip.status === "Delivered" && trip.pod !== "Verified") {
      issues.push({
        id: `dq-pod-${trip.id}`,
        entity: "Document",
        severity: "High",
        issue: `${trip.id} is delivered but POD is ${trip.pod}.`,
        recommendedAction: "Verify POD before raising or chasing the invoice."
      });
    }
    if (trip.invoice === "Paid" && trip.pod !== "Verified") {
      issues.push({
        id: `dq-paid-pod-${trip.id}`,
        entity: "Payment",
        severity: "Medium",
        issue: `${trip.id} is paid but POD is not verified.`,
        recommendedAction: "Close the proof trail to keep audit history complete."
      });
    }
    if (
      trip.waitingMinutes > 0 &&
      !trip.documents.some(
        (document) => document.name === "Waiting proof" && document.status !== "Missing"
      )
    ) {
      issues.push({
        id: `dq-waiting-${trip.id}`,
        entity: "Document",
        severity: "High",
        issue: `${trip.id} has waiting time without a waiting proof.`,
        recommendedAction: "Attach gate timestamp or warehouse confirmation."
      });
    }
    if (!trip.phone.startsWith("+91")) {
      issues.push({
        id: `dq-phone-${trip.id}`,
        entity: "Trip",
        severity: "Low",
        issue: `${trip.id} driver phone may not be normalized.`,
        recommendedAction: "Store driver phone in +91 format for WhatsApp and SMS workflows."
      });
    }
  });

  complianceAlerts
    .filter((alert) => alert.severity === "High" && alert.status === "Open")
    .forEach((alert) => {
      issues.push({
        id: `dq-compliance-${alert.id}`,
        entity: "Compliance",
        severity: "High",
        issue: `${alert.truck} has an open high-severity compliance task.`,
        recommendedAction: "Move the task to In progress or resolve it with proof."
      });
    });

  const severityOrder = { High: 0, Medium: 1, Low: 2 };
  return issues.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);
}

export default function Dashboard() {
  const currentUser = getStoredUser();
  // Operations/finance roles get the full command centre; drivers, shippers and
  // gate staff get a focused view (just trips they are party to + their actions).
  const showOpsView =
    can(currentUser, "trips.create") ||
    can(currentUser, "trips.bill") ||
    can(currentUser, "trips.finance");
  const [tripList, setTripList] = useState<Trip[]>(initialTrips);
  const [serverActivity, setServerActivity] = useState<ActivityItem[]>([]);
  const [serverWorkQueue, setServerWorkQueue] = useState<WorkQueueItem[]>([]);
  const [serverProfitability, setServerProfitability] = useState<ProfitabilityItem[]>([]);
  const [serverInsights, setServerInsights] = useState<InsightItem[]>([]);
  const [serverDocumentExceptions, setServerDocumentExceptions] = useState<DocumentException[]>([]);
  const [serverDataQualityIssues, setServerDataQualityIssues] = useState<DataQualityIssue[]>([]);
  const [serverSummary, setServerSummary] = useState<OperationsSummary | null>(null);
  const [serverLaneSla, setServerLaneSla] = useState<LaneSla[]>([]);
  const [serverLedger, setServerLedger] = useState<CustomerStatement[]>([]);
  const [serverScorecard, setServerScorecard] = useState<CounterpartyScore[]>([]);
  const [serverInbox, setServerInbox] = useState<InboxItem[]>([]);
  const [tab, setTab] = useState<string>(() => {
    if (typeof window === "undefined") return "inbox";
    const stored = window.localStorage.getItem("settlefreight.tab.v1");
    if (!stored) return "inbox";
    if (["overview", "priority", "operations", "partners"].includes(stored) && !showOpsView) return "inbox";
    if (stored === "ledger" && !can(currentUser, "trips.finance")) return "inbox";
    if (stored === "team" && !can(currentUser, "org.manage")) return "inbox";
    return stored;
  });

  const welcomeKey = currentUser ? `settlefreight.welcome.v1.${currentUser.id}` : null;
  const [welcomeDismissed, setWelcomeDismissed] = useState<boolean>(() => {
    if (typeof window === "undefined" || !welcomeKey) return true;
    return window.localStorage.getItem(welcomeKey) === "1";
  });
  function dismissWelcome() {
    setWelcomeDismissed(true);
    if (typeof window !== "undefined" && welcomeKey) {
      window.localStorage.setItem(welcomeKey, "1");
    }
  }

  const [paymentAmount, setPaymentAmount] = useState("");

  useEffect(() => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem("settlefreight.tab.v1", tab);
    }
  }, [tab]);
  const [complianceList, setComplianceList] = useState<ComplianceAlert[]>(
    initialComplianceAlerts.map((alert) => ({ ...alert }))
  );
  const [reminderCounts, setReminderCounts] = useState<Record<string, number>>({});
  const [filter, setFilter] = useState<Filter>(() => {
    if (typeof window === "undefined") return "All";
    const stored = window.localStorage.getItem("settlefreight.filter.v1");
    const valid: Filter[] = ["All", "Needs action", "POD pending", "Payment delayed"];
    return stored && (valid as string[]).includes(stored) ? (stored as Filter) : "All";
  });

  useEffect(() => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem("settlefreight.filter.v1", filter);
    }
  }, [filter]);
  const [selectedTripId, setSelectedTripId] = useState(initialTrips[0].id);
  const [isCreatingTrip, setIsCreatingTrip] = useState(false);
  const [counterpartyOrgs, setCounterpartyOrgs] = useState<Organization[]>([]);
  const [tripPayouts, setTripPayouts] = useState<Payout[]>([]);
  const [tripOrigin, setTripOrigin] = useState<Place | null>(null);
  const [tripDestination, setTripDestination] = useState<Place | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [notice, setNotice] = useState("Ready to settle today's trips.");
  const [customerUpdate, setCustomerUpdate] = useState<CustomerUpdate | null>(null);
  const [lineForm, setLineForm] = useState<{ kind: "accessorial" | "deduction"; label: string; amount: string }>({
    kind: "accessorial",
    label: "",
    amount: ""
  });
  const [apiStatus, setApiStatus] = useState<"Connecting" | "Live API" | "Local demo">("Connecting");
  const [pendingOps, setPendingOps] = useState<PendingOperation[]>([]);
  const [isSyncing, setIsSyncing] = useState(false);

  // Distribute a /bootstrap payload into the trip list + every server read-model.
  // Used by the initial mount load and by refreshBootstrap() after mutations.
  function applyBootstrapData(data: Bootstrap) {
    const trips = normalizeTrips(data.trips);
    setTripList(trips);
    saveStoredTrips(trips);
    setServerActivity(data.activity);
    setComplianceList(data.compliance);
    setServerWorkQueue(data.workQueue);
    setServerProfitability(data.profitability);
    setServerInsights(data.recommendations);
    setServerDocumentExceptions(data.documentExceptions);
    setServerDataQualityIssues(data.dataQuality);
    setServerSummary(data.operationsSummary);
    setServerLaneSla(data.laneSla);
    setServerLedger(data.ledger);
    setServerScorecard(data.counterparties);
    setServerInbox(data.inbox);
  }

  // After a successful Live-API mutation, re-pull the authoritative server read-models
  // rather than zeroing them (which silently fell back to divergent local recompute
  // until a full reload). Best-effort — on failure we keep the optimistic local state.
  async function refreshBootstrap() {
    try {
      applyBootstrapData(await fetchBootstrap());
    } catch {
      /* keep current state; a later reload reconciles */
    }
  }

  useEffect(() => {
    let isActive = true;
    const storedTrips = normalizeTrips(loadStoredTrips());
    const storedOperations = loadPendingOperations();

    if (storedTrips.length > 0) {
      setTripList(storedTrips);
      setSelectedTripId(storedTrips[0].id);
      setNotice("Restored saved offline work from this browser.");
    }

    setPendingOps(storedOperations);

    // One request returns every read-model the dashboard needs on mount. This
    // replaces the ~14 separate endpoint calls that used to fan out here — each
    // re-ran the expensive trip-graph query on the server and queued behind the
    // others, so the dashboard took many seconds to fill in.
    fetchBootstrap()
      .then((data) => {
        if (!isActive) {
          return;
        }

        applyBootstrapData(data);
        // Only auto-select a real trip; never fall back to a seed/demo id for a live
        // (possibly empty) org, which would wire the action buttons to a phantom trip.
        setSelectedTripId(data.trips[0]?.id ?? "");
        setApiStatus("Live API");
        setNotice(
          storedOperations.length > 0
            ? `Connected to FastAPI. ${storedOperations.length} offline changes are ready to sync.`
            : "Connected to FastAPI. Changes will persist while the API process is running."
        );

        if (can(currentUser, "trips.create")) {
          fetchCounterpartyOrgs()
            .then((orgs) => {
              if (isActive) {
                setCounterpartyOrgs(orgs);
              }
            })
            .catch(() => setCounterpartyOrgs([]));
        }
      })
      .catch(() => {
        if (!isActive) {
          return;
        }

        setApiStatus("Local demo");
        setServerWorkQueue([]);
        setServerProfitability([]);
        setServerInsights([]);
        setServerDocumentExceptions([]);
        setServerDataQualityIssues([]);
        setServerSummary(null);
        setServerLaneSla([]);
        setServerLedger([]);
        setServerScorecard([]);
        setServerInbox([]);
        setNotice(
          storedTrips.length > 0
            ? "FastAPI is offline. Using saved browser data and queueing changes."
            : "FastAPI is offline, so the dashboard is using local demo data."
        );
      });

    return () => {
      isActive = false;
    };
  }, []);

  useEffect(() => {
    if (apiStatus !== "Connecting") {
      saveStoredTrips(tripList);
    }
  }, [apiStatus, tripList]);

  const tripFuse = useMemo(
    () =>
      new Fuse(tripList, {
        keys: ["id", "route", "truck", "driver", "customer", "pod", "invoice", "risk"],
        threshold: 0.4,
        ignoreLocation: true
      }),
    [tripList]
  );
  const filteredTrips = useMemo(() => {
    const base = tripList.filter((trip) => matchesFilter(trip, filter));
    const query = searchQuery.trim();
    if (!query) {
      return base;
    }
    // Fuzzy search (typo-tolerant) over the filtered set.
    const matchedIds = new Set(tripFuse.search(query).map((result) => result.item.id));
    return base.filter((trip) => matchedIds.has(trip.id));
  }, [filter, searchQuery, tripList, tripFuse]);

  const selectedTrip = tripList.find((trip) => trip.id === selectedTripId) ?? tripList[0] ?? initialTrips[0];
  const selectedSettlement = calculateSettlement(selectedTrip);
  const selectedReadiness = selectedTrip.readiness ?? computeReadiness(selectedTrip);

  // Depend on the capability as a stable boolean, not the currentUser object —
  // getStoredUser() returns a fresh object each render, which would otherwise
  // re-run this effect every render and hammer the API.
  const canViewPayouts = can(currentUser, "trips.finance");
  useEffect(() => {
    if (apiStatus !== "Live API" || !canViewPayouts) {
      setTripPayouts([]);
      return;
    }
    let active = true;
    fetchTripPayouts(selectedTripId)
      .then((payouts) => active && setTripPayouts(payouts))
      .catch(() => active && setTripPayouts([]));
    return () => {
      active = false;
    };
  }, [selectedTripId, apiStatus, canViewPayouts]);
  const settlementReadyCount = tripList.filter(
    (trip) => (trip.readiness ?? computeReadiness(trip)).status === "Ready"
  ).length;
  const activityFeed = serverActivity.length > 0 ? serverActivity : buildActivityFromTrips(tripList);
  const workQueue =
    serverWorkQueue.length > 0 ? serverWorkQueue : buildWorkQueueFromState(tripList, complianceList);
  const profitabilityReport =
    serverProfitability.length > 0 ? serverProfitability : buildProfitabilityFromTrips(tripList);
  const recommendationList =
    serverInsights.length > 0
      ? serverInsights
      : buildRecommendationsFromState(tripList, profitabilityReport);
  const documentExceptions =
    serverDocumentExceptions.length > 0
      ? serverDocumentExceptions
      : buildDocumentExceptionsFromTrips(tripList);
  const dataQualityIssues =
    serverDataQualityIssues.length > 0
      ? serverDataQualityIssues
      : buildDataQualityIssuesFromState(tripList, complianceList);
  const activeTrips = tripList.filter((trip) => trip.status !== "Delivered").length;
  const attentionTrips = tripList.filter((trip) => trip.risk !== "Clean").length;
  const pendingTrips = tripList.filter((trip) => trip.invoice !== "Paid");
  const pendingPayments = pendingTrips.reduce((total, trip) => total + trip.value, 0);
  const pendingTripCount = pendingTrips.length;
  const collectedPayments = tripList
    .filter((trip) => trip.invoice === "Paid")
    .reduce((total, trip) => total + trip.value, 0);
  const paidTripCount = tripList.filter((trip) => trip.invoice === "Paid").length;
  const delayedTrips = tripList.filter((trip) => trip.paymentAgeDays > 21);
  const delayedPayments = delayedTrips.reduce((total, trip) => total + trip.value, 0);
  const delayedTripCount = delayedTrips.length;
  const waitingRecoverable = tripList.reduce(
    (total, trip) => total + Math.round((trip.waitingMinutes / 60) * 2500),
    0
  );
  const podCompletion =
    tripList.length > 0
      ? Math.round((tripList.filter((trip) => trip.pod === "Verified").length / tripList.length) * 100)
      : 0;
  const paymentFollowups = buildPaymentFollowups(tripList);
  const paymentAging = tripList.reduce(
    (buckets, trip) => {
      if (trip.invoice === "Paid") {
        return buckets;
      }

      if (trip.paymentAgeDays <= 7) {
        buckets.current += trip.value;
      } else if (trip.paymentAgeDays <= 21) {
        buckets.watch += trip.value;
      } else {
        buckets.delayed += trip.value;
      }
      return buckets;
    },
    { current: 0, watch: 0, delayed: 0 }
  );

  function updateSelectedTripLocally(updater: (trip: Trip) => Trip, message: string) {
    setTripList((currentTrips) =>
      currentTrips.map((trip) => (trip.id === selectedTrip.id ? updater(trip) : trip))
    );
    // Offline fallback — an info toast, never an error (the write is safely queued).
    toast.info(message);
  }

  function rememberPendingOperation(operation: PendingOperation) {
    setPendingOps(loadPendingOperations());
    setNotice(`Queued offline change ${operation.id}. It will sync when FastAPI is available.`);
  }

  // Guard against acting on a phantom trip: in a live org with no trips, selectedTrip
  // falls back to a seed/demo object the backend doesn't own, so any mutation would
  // 404 and (worse) spuriously flip the whole app to Local demo. Skipped in Local-demo
  // mode, where the seed trips ARE the working set. Returns false (with a notice) when
  // the selection isn't a real, owned trip.
  function selectedTripIsLive(): boolean {
    if (apiStatus !== "Local demo" && !tripList.some((trip) => trip.id === selectedTrip.id)) {
      toast.warning(
        tripList.length === 0 ? "No trips yet — create one to get started." : "Select a live trip first."
      );
      return false;
    }
    return true;
  }

  async function runTripAction(
    action: TripAction,
    updater: (trip: Trip) => Trip,
    successMessage: string,
    options?: { amount?: number }
  ) {
    if (!selectedTripIsLive()) return;
    if (apiStatus === "Live API") {
      try {
        const updatedTrip = await applyTripAction(selectedTrip.id, action, undefined, options);
        setTripList((currentTrips) =>
          currentTrips.map((trip) => (trip.id === updatedTrip.id ? updatedTrip : trip))
        );
        toast.success(successMessage);
        // Re-pull authoritative server read-models rather than zeroing them (which
        // would fall back to divergent local recomputation until a reload).
        void refreshBootstrap();
        return;
      } catch {
        setApiStatus("Local demo");
        setServerActivity([]);
      }
    }

    const operation = queueTripAction(selectedTrip.id, action);
    rememberPendingOperation(operation);
    updateSelectedTripLocally(updater, `${successMessage} Saved locally because the API is offline.`);
  }

  function handleRecordPayment() {
    const outstanding = selectedSettlement.amountOutstanding;
    const raw = paymentAmount.trim();
    const amount = raw === "" ? outstanding : Math.round(Number(raw));
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error("Enter a payment amount greater than zero.");
      return;
    }
    const newPaid = (selectedTrip.amountPaid ?? 0) + amount;
    const fullyPaid = newPaid >= selectedSettlement.receivable;
    void runTripAction(
      "payment_received",
      (trip) => ({
        ...trip,
        amountPaid: newPaid,
        invoice: fullyPaid ? "Paid" : "Partially paid",
        paymentAgeDays: fullyPaid ? 0 : trip.paymentAgeDays,
        risk: fullyPaid && trip.pod === "Verified" ? "Clean" : trip.risk,
        nextAction: fullyPaid
          ? "Trip closed. Review lane profitability."
          : `Balance of ${formatRupees(selectedSettlement.receivable - newPaid)} pending. Follow up for the rest.`,
        events: [
          createTripEvent(
            fullyPaid ? "Payment received" : "Partial payment received",
            `Received ${formatRupees(amount)}; ${formatRupees(newPaid)} of ${formatRupees(
              selectedSettlement.receivable
            )} collected.`
          ),
          ...trip.events
        ]
      }),
      `${selectedTrip.id}: ${formatRupees(amount)} recorded.`,
      raw === "" ? undefined : { amount }
    );
    setPaymentAmount("");
  }

  function applyTripLines(tripId: string, lines: Trip["settlementLines"]) {
    setTripList((currentTrips) =>
      currentTrips.map((trip) => (trip.id === tripId ? { ...trip, settlementLines: lines } : trip))
    );
  }

  async function handleAddSettlementLine() {
    if (!selectedTripIsLive()) return;
    const amount = Number(lineForm.amount);
    if (!lineForm.label.trim() || !amount || amount <= 0) {
      toast.error("Enter a label and a positive amount for the settlement line.");
      return;
    }
    if (apiStatus !== "Live API") {
      toast.error("Settlement lines need the live API. Start the API and reconnect.");
      return;
    }
    try {
      const settlement = await addSettlementLine(
        selectedTrip.id,
        lineForm.kind,
        lineForm.label.trim(),
        amount
      );
      applyTripLines(selectedTrip.id, [...settlement.accessorials, ...settlement.deductions]);
      setLineForm({ kind: "accessorial", label: "", amount: "" });
      toast.success(`Added ${lineForm.kind} of ${formatRupees(amount)} to ${selectedTrip.id}.`);
    } catch {
      toast.error("Could not add the settlement line.");
    }
  }

  async function handleRemoveSettlementLine(lineId: string) {
    if (apiStatus !== "Live API") {
      toast.error("Settlement lines need the live API.");
      return;
    }
    try {
      const settlement = await deleteSettlementLine(selectedTrip.id, lineId);
      applyTripLines(selectedTrip.id, [...settlement.accessorials, ...settlement.deductions]);
      toast.success("Settlement line removed.");
    } catch {
      toast.error("Could not remove that line (claim-linked or not yours).");
    }
  }

  async function handleDocumentAction(documentId: string, action: DocumentAction) {
    if (!selectedTripIsLive()) return;
    if (apiStatus !== "Live API") {
      toast.error("Document proof updates need the live API.");
      return;
    }
    try {
      const updated = await updateTripDocument(selectedTrip.id, documentId, action);
      setTripList((currentTrips) =>
        currentTrips.map((trip) => (trip.id === updated.id ? updated : trip))
      );
      toast.success(`Document ${action === "upload" ? "uploaded" : "verified"} for ${selectedTrip.id}.`);
    } catch {
      toast.error("Could not update the document.");
    }
  }

  async function handleUploadDocument(documentId: string, file: File) {
    if (!selectedTripIsLive()) return;
    if (apiStatus !== "Live API") {
      toast.error("Uploading a document file needs the live API.");
      return;
    }
    const toastId = toast.loading("Uploading document…");
    try {
      const updated = await uploadDocumentFile(selectedTrip.id, documentId, file);
      setTripList((currentTrips) =>
        currentTrips.map((trip) => (trip.id === updated.id ? updated : trip))
      );
      toast.success(`Document uploaded for ${selectedTrip.id}.`, { id: toastId });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not upload the document.", {
        id: toastId
      });
    }
  }

  // Turn a cryptic readiness blocker into a plain "here's how to clear it" hint
  // so the user is never left staring at "Almost" with no idea what to do.
  function blockerHint(blocker: string): string {
    const b = blocker.toLowerCase();
    if (b.includes("not verified")) return "Upload the file, then Verify it in Documents above.";
    if (b.includes("waiting proof")) return "Upload the gate-in / gate-out photo in Documents above.";
    if (b.includes("invoice not raised")) return "Verify the POD to raise the invoice.";
    if (b.includes("invoice not approved")) return "Follow up with the customer to approve the invoice.";
    return "Resolve it in the trip actions above.";
  }

  async function handleScanDocument(documentId: string, file: File) {
    if (!selectedTripIsLive()) return;
    if (apiStatus !== "Live API") {
      toast.error("Document scanning needs the live API.");
      return;
    }
    const toastId = toast.loading("Scanning document…");
    try {
      const result = await scanDocument(selectedTrip.id, documentId, file, true);
      const fresh = await fetchTrips();
      setTripList(fresh);
      if (result.message) {
        toast.success(result.message, { id: toastId });
      } else {
        const detail = result.suggestedReference
          ? `reference ${result.suggestedReference}`
          : "no reference found";
        toast.success(`Scanned with ${result.engine} · ${detail}.`, { id: toastId });
      }
    } catch {
      toast.error("Could not scan the document.", { id: toastId });
    }
  }

  async function refreshPayoutsAndTrips() {
    const [payouts, trips] = await Promise.all([fetchTripPayouts(selectedTrip.id), fetchTrips()]);
    setTripPayouts(payouts);
    setTripList(trips);
  }

  async function handleInitiatePayout() {
    if (!selectedTripIsLive()) return;
    if (apiStatus !== "Live API") {
      toast.error("Payouts need the live API.");
      return;
    }
    try {
      await initiatePayout(selectedTrip.id);
      await refreshPayoutsAndTrips();
      toast.success(`Sandbox payout initiated for ${selectedTrip.id}.`);
    } catch {
      toast.error("Could not initiate the payout.");
    }
  }

  async function handleSettlePayout(payoutId: string) {
    try {
      await settlePayout(payoutId);
      await refreshPayoutsAndTrips();
      toast.success(`Payout settled — ${selectedTrip.id} marked paid.`);
    } catch {
      toast.error("Could not settle the payout.");
    }
  }

  async function handleProofPack() {
    if (!selectedTripIsLive()) return;
    if (apiStatus !== "Live API") {
      toast.error("The proof pack needs the live API.");
      return;
    }
    try {
      const html = await fetchProofPackHtml(selectedTrip.id);
      const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
      window.open(url, "_blank", "noopener");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch {
      toast.error("Could not generate the proof pack.");
    }
  }

  function buildLocalCustomerUpdate(trip: Trip): CustomerUpdate {
    const statusLine =
      trip.status === "Delivered" && trip.pod === "Verified"
        ? "delivery is complete and POD has been verified"
        : trip.status === "Delivered"
          ? "delivery is complete and POD verification is pending"
          : trip.status === "At unloading"
            ? "vehicle is at the unloading point"
            : trip.status === "In transit"
              ? "vehicle is in transit"
              : "vehicle has been assigned";
    const waitingLine =
      trip.waitingMinutes > 0
        ? ` Waiting time currently recorded: ${trip.waitingMinutes} minutes.`
        : "";

    return {
      tripId: trip.id,
      customer: trip.customer,
      channel: "WhatsApp",
      subject: `${trip.id} status update`,
      message: `Update for ${trip.id} (${trip.route}): ${statusLine}. Truck ${trip.truck}, driver ${trip.driver}. ETA: ${formatEta(trip)}. POD status: ${trip.pod}. Invoice status: ${trip.invoice}.${waitingLine}`
    };
  }

  async function handleGenerateCustomerUpdate() {
    if (!selectedTripIsLive()) return;
    if (apiStatus === "Live API") {
      try {
        const update = await generateCustomerUpdate(selectedTrip.id);
        setCustomerUpdate(update);
        const apiTrips = normalizeTrips(await fetchTrips());
        setTripList(apiTrips);
        setServerActivity(buildActivityFromTrips(apiTrips));
        toast.success(`${update.channel} update prepared for ${update.customer}.`);
        return;
      } catch {
        setApiStatus("Local demo");
      }
    }

    const update = buildLocalCustomerUpdate(selectedTrip);
    setCustomerUpdate(update);
    updateSelectedTripLocally(
      (trip) => ({
        ...trip,
        events: [
          createTripEvent(
            "Customer update generated",
            `${update.channel} message prepared for ${trip.customer}.`
          ),
          ...trip.events
        ]
      }),
      `${update.channel} update prepared locally for ${update.customer}.`
    );
  }

  async function handleCreateTrip(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tripOrigin || !tripDestination) {
      toast.error("Pick an origin and destination from the place suggestions.");
      return;
    }
    const form = new FormData(event.currentTarget);
    const value = Number(form.get("value")) || 0;
    const expenses = Number(form.get("expenses")) || Math.round(value * 0.72);
    const shipperOrgId = String(form.get("shipper_org_id") || "");
    const warehouseOrgId = String(form.get("warehouse_org_id") || "");
    const payload: CreateTripPayload = {
      route: `${tripOrigin.name} -> ${tripDestination.name}`,
      truck: String(form.get("truck") || "New truck"),
      driver: String(form.get("driver") || "Driver not assigned"),
      phone: String(form.get("phone") || "+91"),
      customer: String(form.get("customer") || "New customer"),
      value,
      expenses,
      shipperOrgId: shipperOrgId || undefined,
      warehouseOrgId: warehouseOrgId || undefined,
      // Stable idempotency key (persisted with any offline op) so replaying this
      // create — or recovering from a lost response — returns the original trip.
      clientOpId: `create-${Date.now()}-${Math.random().toString(16).slice(2)}`
    };
    const localTripId = `TRP-${Math.floor(5000 + Math.random() * 800)}`;
    let createdTrip: Trip = {
      id: localTripId,
      route: payload.route,
      truck: payload.truck,
      driver: payload.driver,
      phone: payload.phone,
      customer: payload.customer,
      status: "Loading",
      eta: new Date(Date.now() + 12 * 3_600_000).toISOString(),
      pod: "Not due",
      invoice: "Not raised",
      waitingMinutes: 0,
      waitingRunning: false,
      settlementLines: [],
      value,
      expenses,
      paymentAgeDays: 0,
      risk: "ETA risk",
      nextAction: "Confirm loading time and share first ETA with customer.",
      events: [
        createTripEvent(
          "Trip created",
          "Dispatch record created locally with vehicle, driver, and freight value."
        )
      ],
      documents: defaultTripDocuments(localTripId)
    };

    let createdViaApi = false;

    if (apiStatus === "Live API") {
      try {
        createdTrip = await createTrip(payload);
        createdViaApi = true;
      } catch {
        setApiStatus("Local demo");
        setServerWorkQueue([]);
        setServerProfitability([]);
        setServerInsights([]);
      }
    }

    if (!createdViaApi) {
      const operation = queueCreateTrip(createdTrip.id, payload);
      rememberPendingOperation(operation);
    }

    if (createdViaApi) {
      setTripList((currentTrips) => [createdTrip, ...currentTrips]);
      void refreshBootstrap();
    } else {
      setTripList((currentTrips) => {
        const updatedTrips = [createdTrip, ...currentTrips];
        setServerActivity(buildActivityFromTrips(updatedTrips));
        setServerProfitability(buildProfitabilityFromTrips(updatedTrips));
        setServerInsights([]);
        setServerDocumentExceptions([]);
        setServerDataQualityIssues([]);
        return updatedTrips;
      });
    }
    setSelectedTripId(createdTrip.id);
    setIsCreatingTrip(false);
    setTripOrigin(null);
    setTripDestination(null);
    setFilter("All");
    if (createdViaApi) {
      toast.success(`${createdTrip.id} created and added to the settlement pipeline.`);
    } else {
      toast.info(`${createdTrip.id} created locally — it will sync when the API is back.`);
    }
  }

  async function syncPendingOperations() {
    const operations = loadPendingOperations();

    if (operations.length === 0) {
      toast.info("No offline changes to sync.");
      setPendingOps([]);
      return;
    }

    setIsSyncing(true);

    // Persisted across attempts: maps each locally-created trip id to its real server
    // id, so a create that already succeeded is never replayed (duplicate trip) and a
    // queued action referencing it still resolves — even after a reload mid-sync.
    const syncedLocalIds = loadSyncedIdMap();

    try {
      for (const operation of operations) {
        if (operation.type === "create_trip") {
          if (!syncedLocalIds[operation.localTripId]) {
            const apiTrip = await createTrip(operation.payload);
            syncedLocalIds[operation.localTripId] = apiTrip.id;
            recordSyncedId(operation.localTripId, apiTrip.id);
          }
        } else {
          const apiTripId = syncedLocalIds[operation.tripId] ?? operation.tripId;
          await applyTripAction(apiTripId, operation.action);
        }
        // Commit each op out of the persisted queue as it lands, so a later failure
        // (or reload) resumes from here instead of replaying completed work.
        removePendingOperation(operation.id);
      }

      clearSyncedIdMap();
      applyBootstrapData(await fetchBootstrap());
      setSelectedTripId("");
      setPendingOps([]);
      setApiStatus("Live API");
      toast.success(`Synced ${operations.length} offline changes to FastAPI.`);
    } catch {
      setApiStatus("Local demo");
      setServerActivity([]);
      setServerWorkQueue([]);
      setServerProfitability([]);
      setServerInsights([]);
      setServerDocumentExceptions([]);
      setServerDataQualityIssues([]);
      setPendingOps(loadPendingOperations());
      toast.error("Sync failed. FastAPI may be offline, so changes remain queued in this browser.");
    } finally {
      setIsSyncing(false);
    }
  }

  async function handleSendReminder(tripId: string) {
    const targetTrip = tripList.find((trip) => trip.id === tripId);
    if (!targetTrip) {
      return;
    }

    if (apiStatus === "Live API") {
      try {
        const reminder = await sendPaymentReminder(tripId);
        setReminderCounts((current) => ({
          ...current,
          [tripId]: reminder.reminderCount
        }));
        toast.success(`Payment reminder ${reminder.reminderCount} sent to ${reminder.customer}.`);
        void refreshBootstrap();
        return;
      } catch {
        setApiStatus("Local demo");
        setServerActivity([]);
      }
    }

    const nextCount = (reminderCounts[tripId] ?? 0) + 1;
    setReminderCounts((current) => ({ ...current, [tripId]: nextCount }));
    setTripList((currentTrips) => {
      const updatedTrips = currentTrips.map((trip) =>
        trip.id === tripId
          ? {
              ...trip,
              events: [
                createTripEvent(
                  "Payment reminder sent",
                  `Reminder ${nextCount} logged locally for pending freight payment.`,
                  "Finance"
                ),
                ...trip.events
              ]
            }
          : trip
      );
      setServerActivity(buildActivityFromTrips(updatedTrips));
      setServerProfitability(buildProfitabilityFromTrips(updatedTrips));
      setServerInsights([]);
      setServerDocumentExceptions([]);
      setServerDataQualityIssues([]);
      return updatedTrips;
    });
    toast.info(`Payment reminder ${nextCount} saved locally for ${targetTrip.customer}.`);
  }

  async function handleComplianceAction(alertId: string, action: ComplianceAction) {
    const targetAlert = complianceList.find((alert) => alert.id === alertId);
    if (!targetAlert) {
      return;
    }

    const nextStatus: ComplianceAlert["status"] =
      action === "start" ? "In progress" : "Resolved";

    if (apiStatus === "Live API") {
      try {
        const updatedAlert = await updateComplianceAlert(alertId, action);
        setComplianceList((currentAlerts) =>
          currentAlerts.map((alert) => (alert.id === updatedAlert.id ? updatedAlert : alert))
        );
        toast.success(`${updatedAlert.item} for ${updatedAlert.truck} marked ${updatedAlert.status}.`);
        void refreshBootstrap();
        return;
      } catch {
        setApiStatus("Local demo");
      }
    }

    setComplianceList((currentAlerts) =>
      currentAlerts.map((alert) =>
        alert.id === alertId ? { ...alert, status: nextStatus } : alert
      )
    );
    setServerWorkQueue([]);
    setServerDataQualityIssues([]);
    toast.info(`${targetAlert.item} for ${targetAlert.truck} marked ${nextStatus} locally.`);
  }

  // Hold a dedicated loading screen until the first data load settles (the
  // bootstrap call flips apiStatus to "Live API" or, if the API is down, to
  // "Local demo"). Without this the user briefly saw the full shell with empty
  // "all caught up" panels while the request was still in flight.
  if (apiStatus === "Connecting") {
    return (
      <LoadingScreen
        eyebrow="Fleet command center"
        title="Settlement operations"
        message="Loading your settlement console…"
        detail="Fetching trips, payments, and your action inbox."
      />
    );
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Fleet command center
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight">Settlement operations</h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span data-coach="bell" className="inline-flex">
              <NotificationsBell
                items={serverInbox}
                onOpenTrip={(tripId) => {
                  setSelectedTripId(tripId);
                  setTab("trips");
                }}
              />
            </span>
            {showOpsView && (
              <Button
                variant="outline"
                onClick={() =>
                  downloadReportCsv("/reports/settlements.csv", "settlefreight-settlements.csv").catch(() =>
                    toast.error("Could not export settlements CSV.")
                  )
                }
              >
                Export CSV
              </Button>
            )}
            {can(currentUser, "trips.create") && (
              <Button data-coach="create-trip" onClick={() => setIsCreatingTrip(true)}>Create trip</Button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge variant={apiStatus === "Live API" ? "default" : "secondary"}>{apiStatus}</Badge>
          <Badge variant="outline">{pendingOps.length} queued</Badge>
          <Button
            size="sm"
            variant="ghost"
            disabled={isSyncing || pendingOps.length === 0}
            onClick={syncPendingOperations}
          >
            {isSyncing ? "Syncing" : "Sync now"}
          </Button>
          <span className="text-muted-foreground">{notice}</span>
        </div>

      <Tabs value={tab} onValueChange={setTab} className="w-full">
        <TabsList className="flex-wrap">
          <TabsTrigger value="inbox" data-coach="tab-inbox">
            Inbox{serverInbox.length > 0 ? ` (${serverInbox.length})` : ""}
          </TabsTrigger>
          {showOpsView && <TabsTrigger value="overview" data-coach="tab-overview">Overview</TabsTrigger>}
          <TabsTrigger value="trips" data-coach="tab-trips">Trips</TabsTrigger>
          {showOpsView && <TabsTrigger value="priority" data-coach="tab-priority">Priority desk</TabsTrigger>}
          {can(currentUser, "trips.finance") && <TabsTrigger value="ledger" data-coach="tab-ledger">Ledger</TabsTrigger>}
          {showOpsView && <TabsTrigger value="operations">Operations</TabsTrigger>}
          {showOpsView && <TabsTrigger value="partners" data-coach="tab-partners">Partners</TabsTrigger>}
          {can(currentUser, "org.manage") && <TabsTrigger value="team" data-coach="tab-team">Team</TabsTrigger>}
        </TabsList>

        <TabsContent value="inbox" className="space-y-4">
          {currentUser && !welcomeDismissed && (
            <Card className="border-l-4 border-l-[var(--apple-blue)] bg-green-50/60">
              <CardContent className="flex items-start justify-between gap-4 p-4">
                <div>
                  <p className="text-sm font-semibold">
                    Welcome to SettleFreight, {currentUser.name.split(" ")[0]} 👋
                  </p>
                  {(() => {
                    const guide = buildWelcome(currentUser);
                    return (
                      <>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          You&apos;re signed in as <span className="font-medium text-foreground">{guide.role}</span>. A typical day:
                        </p>
                        <ol className="mt-2 space-y-1 text-sm">
                          {guide.steps.map((step, index) => (
                            <li key={step} className="flex items-start gap-2">
                              <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--apple-blue)] text-[11px] font-semibold text-white">
                                {index + 1}
                              </span>
                              <span>{step}</span>
                            </li>
                          ))}
                        </ol>
                      </>
                    );
                  })()}
                </div>
                <Button size="sm" variant="ghost" type="button" onClick={dismissWelcome}>
                  Dismiss
                </Button>
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardDescription className="uppercase tracking-wide">Your inbox</CardDescription>
              <CardTitle className="text-base">What needs your attention</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {serverInbox.length === 0 ? (
                <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                  You&apos;re all caught up — nothing needs your action right now.
                </p>
              ) : (
                serverInbox.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 rounded-lg border p-3"
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <Badge variant="outline" className={toneColors(levelTone(item.priority))}>{item.priority}</Badge>
                      <div className="min-w-0">
                        <p className="font-medium">{item.title}</p>
                        <p className="text-xs text-muted-foreground">{item.detail}</p>
                      </div>
                    </div>
                    {item.targetType === "claim" ? (
                      <Button asChild size="sm" variant="outline" className="shrink-0">
                        <Link href={`/claims?claim=${item.targetId}`}>Open</Link>
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        className="shrink-0"
                        type="button"
                        onClick={() => {
                          setSelectedTripId(item.targetId);
                          setTab("trips");
                        }}
                      >
                        Open
                      </Button>
                    )}
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {showOpsView && (
        <TabsContent value="overview" className="space-y-4">
        <Card className="overflow-hidden">
          <div className="grid grid-cols-1 divide-y sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            <div className="flex items-start gap-3 p-4">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-100 text-emerald-600">
                <CheckCircle2 className="h-5 w-5" />
              </span>
              <div>
                <p className="text-sm text-muted-foreground">Collected</p>
                <p className="mt-1 text-2xl font-semibold text-emerald-700">{formatRupees(collectedPayments)}</p>
                <p className="text-xs text-muted-foreground">{paidTripCount} trips settled</p>
              </div>
            </div>
            <div className="flex items-start gap-3 p-4">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-zinc-100 text-zinc-600">
                <CircleDashed className="h-5 w-5" />
              </span>
              <div>
                <p className="text-sm text-muted-foreground">Outstanding</p>
                <p className="mt-1 text-2xl font-semibold">{formatRupees(pendingPayments)}</p>
                <p className="text-xs text-muted-foreground">{pendingTripCount} invoices pending</p>
              </div>
            </div>
            <div className="flex items-start gap-3 p-4">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-red-100 text-red-600">
                <AlertTriangle className="h-5 w-5" />
              </span>
              <div>
                <p className="text-sm text-muted-foreground">At-risk</p>
                <p className="mt-1 text-2xl font-semibold text-red-700">{formatRupees(delayedPayments)}</p>
                <p className="text-xs text-muted-foreground">{delayedTripCount} over 22 days</p>
              </div>
            </div>
          </div>
        </Card>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard
            icon={Truck}
            accent="blue"
            label="Active trips"
            value={activeTrips}
            sub={`${attentionTrips} need attention`}
            badge={attentionTrips > 0 ? `${attentionTrips} ⚠` : undefined}
            badgeTone="amber"
          />
          <StatCard
            icon={Wallet}
            accent="amber"
            label="Payment pending"
            value={formatRupees(pendingPayments)}
            sub={`${formatRupees(delayedPayments)} over 22 days`}
          />
          <StatCard
            icon={Timer}
            accent="violet"
            label="Waiting charges recoverable"
            value={formatRupees(waitingRecoverable)}
            sub={`${tripList.filter((trip) => trip.waitingMinutes > 0).length} verified claims`}
          />
          <StatCard
            icon={FileCheck2}
            accent={podCompletion >= 80 ? "green" : "amber"}
            label="POD completion"
            value={`${podCompletion}%`}
            sub={`${tripList.filter((trip) => trip.pod === "Verified").length} trips fully verified`}
          />
        </div>
        {serverSummary && (
          <Card>
            <CardContent className="grid grid-cols-2 gap-4 p-4 sm:grid-cols-3 lg:grid-cols-5">
              <div>
                <p className="text-sm text-muted-foreground">Settlement-ready</p>
                <p className="mt-1 text-lg font-semibold">
                  {serverSummary.settlementReady}/{serverSummary.tripCount}
                </p>
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Proof completeness</p>
                <p className="mt-1 text-lg font-semibold">{serverSummary.proofCompletenessPercent}%</p>
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Claim rate</p>
                <p className="mt-1 text-lg font-semibold">{serverSummary.claimRatePercent}%</p>
                <p className="text-xs text-muted-foreground">
                  {serverSummary.openClaims} open
                  {serverSummary.staleClaims > 0 && (
                    <span className="font-medium text-foreground"> · {serverSummary.staleClaims} stale</span>
                  )}
                </p>
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Avg payment age</p>
                <p className="mt-1 text-lg font-semibold">{serverSummary.avgPaymentAgeDays}d</p>
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Open receivable</p>
                <p className="mt-1 text-lg font-semibold">{formatRupees(serverSummary.receivableRupees)}</p>
              </div>
            </CardContent>
          </Card>
        )}
        {serverLaneSla.length > 0 && (
          <Card>
            <CardHeader className="flex-row items-start justify-between space-y-0">
              <div>
                <CardDescription className="uppercase tracking-wide">Service levels</CardDescription>
                <CardTitle className="text-base">On-time delivery by lane</CardTitle>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  downloadReportCsv("/reports/lane-sla.csv", "settlefreight-lane-sla.csv").catch(() =>
                    toast.error("Could not export lane SLA CSV.")
                  )
                }
              >
                Export CSV
              </Button>
            </CardHeader>
            <CardContent className="space-y-2">
              <HorizontalBarChart
                data={serverLaneSla.map((lane) => ({ label: lane.lane, value: lane.onTimePercent }))}
                unit="%"
                lowThreshold={90}
                height={Math.max(140, serverLaneSla.length * 38)}
              />
              {serverLaneSla.map((lane) => (
                <div
                  key={lane.lane}
                  className="flex items-center justify-between gap-3 rounded-lg border p-3"
                >
                  <div>
                    <p className="font-medium">{lane.lane}</p>
                    <p className="text-xs text-muted-foreground">
                      {lane.deliveredTrips} delivered · ~{lane.avgCycleHours}h cycle
                    </p>
                  </div>
                  <Badge variant="outline" className={toneColors(lane.onTimePercent >= 90 ? "green" : "amber")}>
                    {lane.onTimePercent}% on time
                  </Badge>
                </div>
              ))}
            </CardContent>
          </Card>
        )}
        </TabsContent>
        )}

        {showOpsView && (
        <TabsContent value="priority" className="space-y-4">
          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <div>
                <CardDescription className="uppercase tracking-wide">Priority desk</CardDescription>
                <CardTitle className="text-base">Today&apos;s work queue</CardTitle>
              </div>
              <Badge variant="secondary">{workQueue.length} tasks</Badge>
            </CardHeader>
            <CardContent className="space-y-2">
              {workQueue.slice(0, 5).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    if (item.type === "Compliance") {
                      // Take the user to where compliance tasks are actioned
                      // instead of leaving the click as a dead-end toast.
                      setTab("operations");
                      setNotice(`${item.title} — ${item.detail}. Opened Operations to action it.`);
                      return;
                    }
                    if (item.type === "Claim") {
                      // Claim rows carry a claim id (not a trip id) — open the claim
                      // room rather than mis-selecting an arbitrary trip.
                      window.location.href = `/claims?claim=${item.targetId}`;
                      return;
                    }
                    setSelectedTripId(item.targetId);
                    setTab("trips");
                  }}
                  className="flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors hover:bg-muted/50"
                >
                  <Badge variant="outline" className={toneColors(levelTone(item.priority))}>{item.priority}</Badge>
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{item.title}</p>
                    <p className="text-xs text-muted-foreground">{item.detail}</p>
                  </div>
                  <div className="shrink-0 text-right text-xs text-muted-foreground">
                    <p className="font-medium text-foreground">{item.type}</p>
                    <p>{item.owner}</p>
                  </div>
                </button>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <div>
                <CardDescription className="uppercase tracking-wide">Decision assist</CardDescription>
                <CardTitle className="text-base">Recommended next moves</CardTitle>
              </div>
              <Badge variant="secondary">{recommendationList.length} insights</Badge>
            </CardHeader>
            <CardContent className="space-y-2">
              {recommendationList.slice(0, 3).map((insight) => (
                <div key={insight.id} className="flex items-start gap-3 rounded-lg border p-3">
                  <Badge variant="outline" className={toneColors(levelTone(insight.priority))}>{insight.priority}</Badge>
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{insight.title}</p>
                    <p className="text-sm text-muted-foreground">{insight.rationale}</p>
                    <p className="text-xs text-muted-foreground">{insight.action}</p>
                  </div>
                  <p className="hidden max-w-[40%] shrink-0 text-right text-xs text-muted-foreground sm:block">
                    {insight.impact}
                  </p>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <div>
                <CardDescription className="uppercase tracking-wide">Data quality</CardDescription>
                <CardTitle className="text-base">Records needing cleanup</CardTitle>
              </div>
              <Badge variant="secondary">{dataQualityIssues.length} issues</Badge>
            </CardHeader>
            <CardContent className="space-y-2">
              {dataQualityIssues.length === 0 && (
                <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                  No data quality issues detected.
                </p>
              )}
              {dataQualityIssues.slice(0, 4).map((issue) => (
                <div key={issue.id} className="flex items-start gap-3 rounded-lg border p-3">
                  <Badge variant="outline" className={toneColors(levelTone(issue.severity))}>{issue.severity}</Badge>
                  <div className="min-w-0">
                    <p className="font-medium">{issue.entity}</p>
                    <p className="text-sm text-muted-foreground">{issue.issue}</p>
                    <p className="text-xs text-muted-foreground">{issue.recommendedAction}</p>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </TabsContent>
        )}

        {can(currentUser, "trips.finance") && (
        <TabsContent value="ledger" className="space-y-4">
          <Card>
            <CardHeader className="flex-row items-start justify-between space-y-0">
              <div>
                <CardDescription className="uppercase tracking-wide">Receivables ledger</CardDescription>
                <CardTitle className="text-base">Statements by counterparty</CardTitle>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  downloadReportCsv("/reports/ledger.csv", "settlefreight-ledger.csv").catch(() =>
                    toast.error("Could not export ledger CSV.")
                  )
                }
              >
                Export CSV
              </Button>
            </CardHeader>
            <CardContent>
              {serverLedger.length === 0 ? (
                <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                  No ledger data yet.
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Counterparty</TableHead>
                      <TableHead className="text-right">Trips</TableHead>
                      <TableHead className="text-right">Outstanding</TableHead>
                      <TableHead className="text-right">Overdue</TableHead>
                      <TableHead className="text-right">Paid</TableHead>
                      <TableHead className="text-right">Avg age</TableHead>
                      <TableHead className="text-right">Claims</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {serverLedger.map((row) => (
                      <TableRow
                        key={row.counterparty}
                        className="cursor-pointer"
                        onClick={() => {
                          setSearchQuery(row.counterparty);
                          setFilter("All");
                          setTab("trips");
                        }}
                      >
                        <TableCell className="font-medium">{row.counterparty}</TableCell>
                        <TableCell className="text-right">{row.tripCount}</TableCell>
                        <TableCell className="text-right">{formatRupees(row.outstandingRupees)}</TableCell>
                        <TableCell className="text-right">{formatRupees(row.overdueRupees)}</TableCell>
                        <TableCell className="text-right text-muted-foreground">
                          {formatRupees(row.paidRupees)}
                        </TableCell>
                        <TableCell className="text-right">{row.avgPaymentAgeDays}d</TableCell>
                        <TableCell className="text-right">
                          {row.openClaims > 0 ? (
                            <Badge variant="default">{row.openClaims}</Badge>
                          ) : (
                            <span className="text-muted-foreground">0</span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
        )}

        {showOpsView && (
        <TabsContent value="partners" className="space-y-4">
          {serverScorecard.length > 0 && (
            <Card>
              <CardHeader>
                <CardDescription className="uppercase tracking-wide">Reliability score</CardDescription>
                <CardTitle className="text-base">Partners ranked (lower = needs attention)</CardTitle>
              </CardHeader>
              <CardContent>
                <HorizontalBarChart
                  data={serverScorecard.map((row) => ({
                    label: row.counterparty,
                    value: row.reliabilityScore
                  }))}
                  lowThreshold={50}
                  height={Math.max(160, serverScorecard.length * 40)}
                />
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader className="flex-row items-start justify-between space-y-0">
              <div>
                <CardDescription className="uppercase tracking-wide">Counterparty scorecard</CardDescription>
                <CardTitle className="text-base">Partner reliability</CardTitle>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  downloadReportCsv(
                    "/reports/counterparties.csv",
                    "settlefreight-counterparties.csv"
                  ).catch(() => toast.error("Could not export scorecard CSV."))
                }
              >
                Export CSV
              </Button>
            </CardHeader>
            <CardContent>
              {serverScorecard.length === 0 ? (
                <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                  No counterparty data yet.
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Counterparty</TableHead>
                      <TableHead className="text-right">Reliability</TableHead>
                      <TableHead className="text-right">On-time</TableHead>
                      <TableHead className="text-right">POD verified</TableHead>
                      <TableHead className="text-right">Claims</TableHead>
                      <TableHead className="text-right">Trips</TableHead>
                      <TableHead className="text-right">Outstanding</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {serverScorecard.map((row) => (
                      <TableRow
                        key={row.counterparty}
                        className="cursor-pointer"
                        onClick={() => {
                          setSearchQuery(row.counterparty);
                          setFilter("All");
                          setTab("trips");
                        }}
                      >
                        <TableCell className="font-medium">{row.counterparty}</TableCell>
                        <TableCell className="text-right">
                          <Badge variant={row.reliabilityScore >= 80 ? "outline" : row.reliabilityScore >= 50 ? "secondary" : "default"}>
                            {row.reliabilityScore}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          {row.deliveredCount > 0 ? `${row.onTimePercent}%` : "—"}
                        </TableCell>
                        <TableCell className="text-right">{row.podVerifiedPercent}%</TableCell>
                        <TableCell className="text-right">
                          {row.claimCount > 0 ? (
                            <Badge variant="default">{row.claimCount}</Badge>
                          ) : (
                            <span className="text-muted-foreground">0</span>
                          )}
                        </TableCell>
                        <TableCell className="text-right text-muted-foreground">{row.tripCount}</TableCell>
                        <TableCell className="text-right">{formatRupees(row.outstandingRupees)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
        )}

        {currentUser && can(currentUser, "org.manage") && (
          <TabsContent value="team" className="space-y-4">
            <TeamPanel user={currentUser} />
          </TabsContent>
        )}

        <TabsContent value="trips" className="space-y-4">
        <section className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
          <Card>
            <CardHeader className="gap-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <CardTitle>Settlement pipeline</CardTitle>
                  <CardDescription>
                    {settlementReadyCount} of {tripList.length} ready to settle
                  </CardDescription>
                </div>
                <Input
                  aria-label="Search trips"
                  className="max-w-xs"
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder="Search trip, truck, driver, route"
                  value={searchQuery}
                />
              </div>
              <div className="flex flex-wrap gap-2">
                {filters.map((item) => (
                  <Button
                    key={item}
                    size="sm"
                    variant={item === filter ? "default" : "outline"}
                    onClick={() => setFilter(item)}
                  >
                    {item}
                  </Button>
                ))}
              </div>
            </CardHeader>
            <CardContent className="space-y-2">
              {filteredTrips.length === 0 && (
                <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                  No trips match the current search and filter.
                </p>
              )}
              {filteredTrips.map((trip) => (
                <button
                  key={trip.id}
                  type="button"
                  onClick={() => setSelectedTripId(trip.id)}
                  className={cn(
                    "flex w-full items-center justify-between gap-3 rounded-lg border p-3 text-left transition-colors hover:bg-muted/50",
                    trip.id === selectedTrip.id && "border-foreground ring-1 ring-foreground"
                  )}
                >
                  <div className="min-w-0">
                    <p className="font-semibold">{trip.id}</p>
                    <p className="truncate text-sm text-muted-foreground">{trip.route}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {trip.truck} · {trip.driver}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <Badge variant="outline" className={toneColors(trip.risk === "Clean" ? "neutral" : "amber")}>
                      {trip.status}
                    </Badge>
                    <p className="mt-1 text-sm font-semibold">{formatRupees(trip.value)}</p>
                    <p className="text-xs text-muted-foreground">
                      POD {trip.pod} · ETA {formatEta(trip)}
                    </p>
                  </div>
                </button>
              ))}
            </CardContent>
          </Card>

          <Card className="h-fit p-5">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Selected trip
            </p>
            <h2 className="mt-1 text-lg font-semibold tracking-tight">{selectedTrip.id}</h2>
            <div className="mt-4 grid gap-3 border-b pb-4 text-sm">
              <div>
                <p className="text-muted-foreground">Driver</p>
                <p className="font-medium">{selectedTrip.driver}</p>
                <p className="text-xs text-muted-foreground">{selectedTrip.phone}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Trip margin</p>
                <p className="font-medium">{formatRupees(selectedSettlement.margin)}</p>
                <p className="text-xs text-muted-foreground">{selectedTrip.customer}</p>
              </div>
              <div className="rounded-lg border-l-4 border-[var(--apple-blue)] bg-green-50 px-3 py-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-[var(--apple-blue)]">
                  Next step
                </p>
                <p className="font-semibold text-foreground">{selectedTrip.nextAction}</p>
              </div>
              {(selectedTrip.shipperOrgName ||
                selectedTrip.warehouseOrgName ||
                selectedTrip.transporterOrgName) && (
                <div>
                  <p className="text-muted-foreground">Parties</p>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {selectedTrip.transporterOrgName && (
                      <Badge variant="outline">Carrier · {selectedTrip.transporterOrgName}</Badge>
                    )}
                    {selectedTrip.shipperOrgName && (
                      <Badge variant="outline">Shipper · {selectedTrip.shipperOrgName}</Badge>
                    )}
                    {selectedTrip.warehouseOrgName && (
                      <Badge variant="outline">Warehouse · {selectedTrip.warehouseOrgName}</Badge>
                    )}
                  </div>
                </div>
              )}
            </div>
            {selectedTrip.settlementHold && (
              <div className="mt-4 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm">
                <span className="font-semibold text-red-700">On hold: {selectedTrip.settlementHold}</span>
                <span className="text-red-700/80">— settlement is blocked until this is cleared.</span>
              </div>
            )}
            <div className="mt-4 grid gap-2">
              <Button variant="outline" className="w-full justify-start" type="button" onClick={handleProofPack}>
                Download proof pack
              </Button>
              {can(currentUser, "trips.hold") &&
                (selectedTrip.settlementHold ? (
                  <Button
                    variant="outline"
                    className="w-full justify-start"
                    type="button"
                    onClick={() =>
                      runTripAction(
                        "clear_hold",
                        (trip) => ({
                          ...trip,
                          settlementHold: null,
                          risk: trip.pod === "Verified" ? "Clean" : trip.risk,
                          nextAction: "Hold cleared. Resume settlement.",
                          events: [
                            createTripEvent("Hold cleared", `${trip.settlementHold} hold cleared; settlement can resume.`),
                            ...trip.events
                          ]
                        }),
                        `${selectedTrip.id} hold cleared.`
                      )
                    }
                  >
                    Clear settlement hold
                  </Button>
                ) : (
                  selectedTrip.status === "Delivered" && (
                    <>
                      <Button
                        variant="outline"
                        className="w-full justify-start"
                        type="button"
                        onClick={() =>
                          runTripAction(
                            "pod_rejected",
                            (trip) => ({
                              ...trip,
                              settlementHold: "POD rejected",
                              pod: "Pending",
                              risk: "POD risk",
                              nextAction: "Customer rejected the delivery. Arrange re-delivery or resolve the POD.",
                              events: [
                                createTripEvent("Delivery rejected", "Delivery flagged as rejected; settlement on hold."),
                                ...trip.events
                              ]
                            }),
                            `${selectedTrip.id} marked delivery rejected.`
                          )
                        }
                      >
                        Mark delivery rejected
                      </Button>
                      <Button
                        variant="outline"
                        className="w-full justify-start"
                        type="button"
                        onClick={() =>
                          runTripAction(
                            "damage_hold",
                            (trip) => ({
                              ...trip,
                              settlementHold: "Damage hold",
                              risk: "POD risk",
                              nextAction: "Goods short or damaged. Resolve the claim before settling.",
                              events: [
                                createTripEvent("Damage hold", "Trip placed on damage/shortage hold."),
                                ...trip.events
                              ]
                            }),
                            `${selectedTrip.id} placed on damage hold.`
                          )
                        }
                      >
                        Place on damage hold
                      </Button>
                    </>
                  )
                ))}
              {can(currentUser, "trips.deliver") && selectedTrip.status !== "Delivered" && (
                <Button
                  variant="outline"
                  className="w-full justify-start"
                  onClick={() =>
                    runTripAction(
                      "mark_delivered",
                      (trip) => ({
                        ...trip,
                        status: "Delivered",
                        deliveredAt: trip.deliveredAt ?? new Date().toISOString(),
                        nextAction: "Capture signed POD and start the settlement trail.",
                        events: [
                          createTripEvent(
                            "Delivered",
                            `${trip.driver} marked the consignment delivered at the consignee.`,
                            "Driver"
                          ),
                          ...trip.events
                        ]
                      }),
                      `${selectedTrip.id} marked delivered.`
                    )
                  }
                  type="button"
                >
                  Mark delivered
                </Button>
              )}
              {can(currentUser, "trips.bill") && (
              <Button
                variant="outline"
                className="w-full justify-start"
                onClick={() =>
                  runTripAction(
                    "pod_verified",
                    (trip) => ({
                      ...trip,
                      pod: "Verified",
                      invoice: trip.invoice === "Not raised" ? "Raised" : trip.invoice,
                      risk: trip.paymentAgeDays > 21 ? "Payment risk" : "Clean",
                      nextAction: "Follow up for invoice approval and payment date.",
                      events: [
                        createTripEvent(
                          "POD verified",
                          "POD matched expected trip details and invoice moved ahead."
                        ),
                        ...trip.events
                      ],
                      documents: updateDocumentStatus(
                        { ...trip, documents: updateDocumentStatus(trip, "POD", "Verified") },
                        "Invoice",
                        "Uploaded"
                      )
                    }),
                    `${selectedTrip.id} POD verified and invoice moved ahead.`
                  )
                }
                type="button"
              >
                Verify POD and raise invoice
              </Button>
              )}
              {can(currentUser, "trips.finance") && selectedTrip.invoice !== "Paid" && (
                <div className="rounded-lg border p-3">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-muted-foreground">Outstanding</span>
                    <span className="font-semibold">
                      {formatRupees(selectedSettlement.amountOutstanding)}
                    </span>
                  </div>
                  <div className="mt-2 flex gap-2">
                    <Input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      placeholder="Full balance"
                      value={paymentAmount}
                      onChange={(event) => setPaymentAmount(event.target.value)}
                    />
                    <Button type="button" variant="outline" onClick={handleRecordPayment}>
                      Record payment
                    </Button>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Leave blank to record the full balance, or enter a part-payment.
                  </p>
                </div>
              )}
              {can(currentUser, "trips.waiting") &&
                (selectedTrip.waitingRunning ? (
                <Button
                  variant="outline"
                  className="w-full justify-start"
                  onClick={() =>
                    runTripAction(
                      "waiting_ended",
                      (trip) => ({
                        ...trip,
                        waitingRunning: false,
                        nextAction: "Attach gate-out proof and confirm waiting charges with warehouse.",
                        events: [
                          createTripEvent(
                            "Waiting ended",
                            "Gate-out recorded. Waiting clock stopped for this trip.",
                            "Driver"
                          ),
                          ...trip.events
                        ]
                      }),
                      `Waiting clock stopped for ${selectedTrip.id}.`
                    )
                  }
                  type="button"
                >
                  Stop waiting clock
                </Button>
              ) : (
                <Button
                  variant="outline"
                  className="w-full justify-start"
                  onClick={() =>
                    runTripAction(
                      "waiting_started",
                      (trip) => ({
                        ...trip,
                        waitingRunning: true,
                        risk: "POD risk",
                        nextAction: "Waiting clock running. Capture gate-in proof now.",
                        events: [
                          createTripEvent(
                            "Waiting started",
                            "Gate-in recorded. Waiting clock started for this trip.",
                            "Driver"
                          ),
                          ...trip.events
                        ],
                        documents: updateDocumentStatus(trip, "Waiting proof", "Uploaded")
                      }),
                      `Waiting clock started for ${selectedTrip.id}.`
                    )
                  }
                  type="button"
                >
                  Start waiting clock
                </Button>
                ))}
              {can(currentUser, "trips.customer_update") && (
                <Button variant="outline" className="w-full justify-start" onClick={handleGenerateCustomerUpdate} type="button">
                  Generate customer update
                </Button>
              )}
            </div>
            {customerUpdate && customerUpdate.tripId === selectedTrip.id && (
              <div className="mt-4 rounded-lg border bg-muted/40 p-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {customerUpdate.channel} draft
                </p>
                <p className="mt-1 font-medium">{customerUpdate.subject}</p>
                <p className="text-sm text-muted-foreground">{customerUpdate.message}</p>
              </div>
            )}
            <div className="mt-4 rounded-lg border p-3">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Settlement readiness
                </p>
                <Badge
                  variant="outline"
                  className={toneColors(
                    selectedReadiness.status === "Ready"
                      ? "green"
                      : selectedReadiness.status === "Almost"
                        ? "amber"
                        : "red"
                  )}
                >
                  {selectedReadiness.status}
                </Badge>
              </div>
              {selectedReadiness.blockers.length > 0 ? (
                <ul className="mt-2 space-y-1.5 text-sm">
                  {selectedReadiness.blockers.map((blocker, index) => (
                    <li key={`${selectedTrip.id}-blocker-${index}`} className="flex items-start gap-2">
                      <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                      <span>
                        <span className="font-medium text-foreground">{blocker}</span>
                        <span className="text-muted-foreground"> — {blockerHint(blocker)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">All proof and approvals in place.</p>
              )}
            </div>
            <div className="mt-4 rounded-lg border p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Settlement</p>
              <dl className="mt-2 space-y-1.5 text-sm">
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Freight</dt>
                  <dd className="font-medium">{formatRupees(selectedSettlement.freightValue)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Waiting charges</dt>
                  <dd className="font-medium">{formatRupees(selectedSettlement.waitingAmount)}</dd>
                </div>
                {selectedSettlement.accessorials.map((line) => (
                  <div className="flex items-center justify-between gap-2" key={line.id}>
                    <dt className="text-muted-foreground">
                      + {line.label}
                      {line.source === "claim" && <span className="text-xs"> · claim</span>}
                    </dt>
                    <dd className="flex items-center gap-1 font-medium">
                      {formatRupees(line.amount)}
                      {can(currentUser, "settlement.edit") && line.source === "manual" && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-5 w-5"
                          type="button"
                          onClick={() => handleRemoveSettlementLine(line.id)}
                        >
                          ×
                        </Button>
                      )}
                    </dd>
                  </div>
                ))}
                {selectedSettlement.deductions.map((line) => (
                  <div className="flex items-center justify-between gap-2" key={line.id}>
                    <dt className="text-muted-foreground">
                      − {line.label}
                      {line.source === "claim" && <span className="text-xs"> · claim</span>}
                    </dt>
                    <dd className="flex items-center gap-1 font-medium">
                      −{formatRupees(line.amount)}
                      {can(currentUser, "settlement.edit") && line.source === "manual" && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-5 w-5"
                          type="button"
                          onClick={() => handleRemoveSettlementLine(line.id)}
                        >
                          ×
                        </Button>
                      )}
                    </dd>
                  </div>
                ))}
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Receivable</dt>
                  <dd className="font-medium">{formatRupees(selectedSettlement.receivable)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Expenses</dt>
                  <dd className="font-medium">{formatRupees(selectedSettlement.expenses)}</dd>
                </div>
                <div className="flex justify-between border-t pt-1.5 font-semibold">
                  <dt>Estimated margin</dt>
                  <dd
                    className={
                      selectedSettlement.margin < 0
                        ? "text-red-700"
                        : selectedSettlement.marginPercent < 10
                          ? "text-amber-700"
                          : "text-emerald-700"
                    }
                  >
                    {formatRupees(selectedSettlement.margin)} ({selectedSettlement.marginPercent}%)
                  </dd>
                </div>
              </dl>
              {can(currentUser, "settlement.edit") && (
                <div className="mt-3 flex flex-wrap gap-2 border-t pt-3">
                  <Select
                    value={lineForm.kind}
                    onValueChange={(value) =>
                      setLineForm({ ...lineForm, kind: value as "accessorial" | "deduction" })
                    }
                  >
                    <SelectTrigger className="w-[130px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="accessorial">Accessorial</SelectItem>
                      <SelectItem value="deduction">Deduction</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input
                    value={lineForm.label}
                    onChange={(event) => setLineForm({ ...lineForm, label: event.target.value })}
                    placeholder="Label (e.g. Toll)"
                    className="min-w-[120px] flex-1"
                  />
                  <Input
                    type="number"
                    value={lineForm.amount}
                    onChange={(event) => setLineForm({ ...lineForm, amount: event.target.value })}
                    placeholder="Amount"
                    className="w-24"
                  />
                  <Button type="button" onClick={handleAddSettlementLine}>
                    Add
                  </Button>
                </div>
              )}
            </div>
            <div className="mt-4 rounded-lg border p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Documents</p>
              <div className="mt-2 space-y-2">
                {selectedTrip.documents.map((document) => (
                  <div className="flex items-center justify-between gap-2" key={document.id}>
                    <div className="min-w-0">
                      <p className="text-sm">{document.name}</p>
                      {document.status === "Verified" && document.verifiedByOrgId ? (
                        <p className="text-xs text-muted-foreground">
                          Verified · {formatRelativeTime(document.verifiedAt ?? null)}
                        </p>
                      ) : document.status === "Uploaded" && document.uploadedAt ? (
                        <p className="text-xs text-muted-foreground">
                          Uploaded · {formatRelativeTime(document.uploadedAt)}
                          {document.reference ? ` · ${document.reference}` : ""}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {document.hasFile && document.fileUrl ? (
                        <button
                          type="button"
                          onClick={() =>
                            openDocumentFile(document.fileUrl!).catch(() =>
                              toast.error("Could not open the file.")
                            )
                          }
                          className="text-xs font-medium text-[var(--apple-blue)] hover:underline"
                        >
                          View
                        </button>
                      ) : null}
                      <Badge variant="outline" className={toneColors(docStatusTone(document.status))}>
                        {document.status}
                      </Badge>
                      {can(currentUser, "documents.upload") && document.status !== "Verified" && (
                        <label className="inline-flex h-8 cursor-pointer items-center rounded-md border border-input bg-background px-3 text-xs font-medium shadow-sm hover:bg-accent hover:text-accent-foreground">
                          {document.hasFile ? "Replace" : "Upload"}
                          <input
                            type="file"
                            accept="image/*,application/pdf"
                            className="hidden"
                            onChange={(event) => {
                              const file = event.target.files?.[0];
                              if (file) {
                                void handleUploadDocument(document.id, file);
                              }
                              event.target.value = "";
                            }}
                          />
                        </label>
                      )}
                      {can(currentUser, "documents.upload") && document.status !== "Verified" && (
                        <label className="inline-flex h-8 cursor-pointer items-center rounded-md border border-input bg-background px-3 text-xs font-medium shadow-sm hover:bg-accent hover:text-accent-foreground">
                          Scan
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(event) => {
                              const file = event.target.files?.[0];
                              if (file) {
                                void handleScanDocument(document.id, file);
                              }
                              event.target.value = "";
                            }}
                          />
                        </label>
                      )}
                      {can(currentUser, "documents.verify") && document.status === "Uploaded" && (
                        <Button size="sm" variant="outline" type="button" onClick={() => handleDocumentAction(document.id, "verify")}>
                          Verify
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
            {can(currentUser, "trips.finance") && (
              <div className="mt-4 rounded-lg border p-3">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Settlement payout
                  </p>
                  <Badge variant="outline">Sandbox</Badge>
                </div>
                {tripPayouts.length === 0 ? (
                  <p className="mt-2 text-sm text-muted-foreground">
                    No payout yet · receivable {formatRupees(selectedSettlement.receivable)}.
                  </p>
                ) : (
                  <div className="mt-2 space-y-2">
                    {tripPayouts.map((payout) => (
                      <div key={payout.id} className="flex items-center justify-between gap-2 text-sm">
                        <div className="min-w-0">
                          <p className="font-medium">{formatRupees(payout.amount)}</p>
                          <p className="truncate text-xs text-muted-foreground">{payout.providerRef}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <Badge variant="outline" className={toneColors(payout.status === "Settled" ? "green" : "amber")}>
                            {payout.status}
                          </Badge>
                          {payout.status === "Processing" && (
                            <Button
                              size="sm"
                              variant="outline"
                              type="button"
                              onClick={() => handleSettlePayout(payout.id)}
                            >
                              Mark settled
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {selectedTrip.invoice !== "Paid" &&
                  !tripPayouts.some((payout) => payout.status === "Processing") && (
                    <Button size="sm" className="mt-3 w-full" type="button" onClick={handleInitiatePayout}>
                      Initiate payout (sandbox)
                    </Button>
                  )}
              </div>
            )}
            <div className="mt-4 rounded-lg border p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Proof timeline</p>
              <div className="mt-2 space-y-3">
                {selectedTrip.events.slice(0, 4).map((event) => (
                  <div className="border-l-2 border-border pl-3" key={event.id}>
                    <p className="text-sm font-medium">{event.label}</p>
                    <p className="text-sm text-muted-foreground">{event.detail}</p>
                    <p className="text-xs text-muted-foreground">
                      {event.actor} · {formatRelativeTime(event.occurredAt)}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </Card>
        </section>
        </TabsContent>

        {showOpsView && (
        <TabsContent value="operations" className="space-y-4">
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <div>
              <CardDescription className="uppercase tracking-wide">Control tower</CardDescription>
              <CardTitle className="text-base">Latest settlement activity</CardTitle>
            </div>
            <Badge variant="secondary">{activityFeed.length} events</Badge>
          </CardHeader>
          <CardContent className="space-y-2">
            {activityFeed.slice(0, 6).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSelectedTripId(item.tripId);
                  setTab("trips");
                }}
                className="flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors hover:bg-muted/50"
              >
                <span
                  className={cn(
                    "mt-1 h-2 w-2 shrink-0 rounded-full",
                    item.risk === "Clean" ? "bg-emerald-500" : "bg-red-500"
                  )}
                />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{item.label}</p>
                  <p className="text-xs text-muted-foreground">{item.tripId} · {item.route}</p>
                  <p className="text-xs text-muted-foreground">{item.detail}</p>
                </div>
                <div className="hidden shrink-0 text-right text-xs text-muted-foreground sm:block">
                  <p className="font-medium text-foreground">{item.customer}</p>
                  <p>{item.actor} · {formatRelativeTime(item.occurredAt)}</p>
                </div>
              </button>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <div>
              <CardDescription className="uppercase tracking-wide">Document desk</CardDescription>
              <CardTitle className="text-base">Settlement proof exceptions</CardTitle>
            </div>
            <Badge variant="outline" className={toneColors(documentExceptions.length > 0 ? "amber" : "green")}>
              {documentExceptions.length} open
            </Badge>
          </CardHeader>
          <CardContent className="space-y-2">
            {documentExceptions.length === 0 && (
              <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                No document exceptions open.
              </p>
            )}
            {documentExceptions.slice(0, 5).map((exception) => (
              <button
                key={exception.id}
                type="button"
                onClick={() => {
                  setSelectedTripId(exception.tripId);
                  setTab("trips");
                }}
                className="flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors hover:bg-muted/50"
              >
                <Badge variant="outline" className={toneColors(levelTone(exception.severity))}>{exception.severity}</Badge>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{exception.document} · {exception.status}</p>
                  <p className="text-xs text-muted-foreground">{exception.tripId} · {exception.route}</p>
                  <p className="text-xs text-muted-foreground">{exception.recommendedAction}</p>
                </div>
                <p className="hidden shrink-0 text-right text-xs text-muted-foreground sm:block">
                  {exception.customer}
                </p>
              </button>
            ))}
          </CardContent>
        </Card>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardDescription className="uppercase tracking-wide">Receivables</CardDescription>
              <CardTitle className="text-base">Payment aging</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid grid-cols-3 gap-2">
                {[
                  ["0-7 days", paymentAging.current, "border-emerald-200 bg-emerald-50", "text-emerald-700"],
                  ["8-21 days", paymentAging.watch, "border-amber-200 bg-amber-50", "text-amber-700"],
                  ["22+ days", paymentAging.delayed, "border-red-200 bg-red-50", "text-red-700"]
                ].map(([label, value, box, ink]) => (
                  <div key={label as string} className={cn("rounded-lg border p-3", box as string)}>
                    <p className="text-xs text-muted-foreground">{label}</p>
                    <p className={cn("mt-1 font-semibold", ink as string)}>{formatRupees(value as number)}</p>
                  </div>
                ))}
              </div>
              <div className="space-y-2 border-t pt-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Follow-up queue
                </p>
                {paymentFollowups.length === 0 && (
                  <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                    No payment follow-ups pending.
                  </p>
                )}
                {paymentFollowups.slice(0, 4).map((followup) => (
                  <div key={followup.tripId} className="rounded-lg border p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-medium">{followup.tripId}</p>
                        <p className="text-xs text-muted-foreground">{followup.customer}</p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="font-semibold">{formatRupees(followup.amountDue)}</p>
                        <Badge variant="outline" className={toneColors(levelTone(followup.priority))}>{followup.priority}</Badge>
                      </div>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">{followup.message}</p>
                    <div className="mt-2 flex items-center justify-between">
                      <span className="text-xs text-muted-foreground">
                        {reminderCounts[followup.tripId] ?? 0} reminders sent
                      </span>
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          type="button"
                          onClick={() => {
                            setSelectedTripId(followup.tripId);
                            setTab("trips");
                          }}
                        >
                          View
                        </Button>
                        {can(currentUser, "trips.finance") && (
                          <Button size="sm" type="button" onClick={() => handleSendReminder(followup.tripId)}>
                            Send reminder
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardDescription className="uppercase tracking-wide">Fleet health</CardDescription>
              <CardTitle className="text-base">Truck profitability</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {profitabilityReport.length > 0 && (
                <HorizontalBarChart
                  data={profitabilityReport
                    .slice(0, 6)
                    .map((item) => ({ label: item.label, value: item.marginPercent }))}
                  unit="%"
                  lowThreshold={10}
                  height={Math.max(140, Math.min(profitabilityReport.length, 6) * 38)}
                />
              )}
              <div className="space-y-2">
                {profitabilityReport.slice(0, 5).map((item) => (
                  <div key={item.id} className="flex items-center justify-between gap-3 rounded-lg border p-3">
                    <div className="min-w-0">
                      <p className="font-medium">{item.label}</p>
                      <p className="text-xs text-muted-foreground">{item.group} · {item.trips} trips</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-3 text-sm">
                      <span className="font-medium">{formatRupees(item.margin)}</span>
                      <span className="text-muted-foreground">{item.marginPercent}%</span>
                      <Badge variant="outline" className={toneColors(item.status === "Strong" ? "green" : item.status === "Watch" ? "amber" : "red")}>
                        {item.status}
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
              <div className="space-y-2 border-t pt-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Compliance alerts
                </p>
                {complianceList.map((alert) => (
                  <div key={alert.id} className="rounded-lg border p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-medium">{alert.item}</p>
                        <p className="text-xs text-muted-foreground">{alert.truck} · {alert.status}</p>
                      </div>
                      <div className="shrink-0 text-right">
                        <Badge variant="outline" className={toneColors(levelTone(alert.severity))}>{alert.severity}</Badge>
                        <p className="mt-1 text-xs text-muted-foreground">{formatDueDate(alert.dueAt)}</p>
                      </div>
                    </div>
                    <div className="mt-2 flex justify-end gap-2">
                      {alert.status === "Open" && (
                        <Button size="sm" variant="outline" type="button" onClick={() => handleComplianceAction(alert.id, "start")}>
                          Start
                        </Button>
                      )}
                      {alert.status !== "Resolved" && (
                        <Button size="sm" type="button" onClick={() => handleComplianceAction(alert.id, "resolve")}>
                          Resolve
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </div>
        </TabsContent>
        )}
      </Tabs>

      {isCreatingTrip && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="presentation"
          onClick={() => {
            setIsCreatingTrip(false);
            setTripOrigin(null);
            setTripDestination(null);
          }}
        >
          <form
            onSubmit={handleCreateTrip}
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-md space-y-3 rounded-xl border bg-card p-6 shadow-2xl"
          >
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">New trip</p>
                <h2 className="text-lg font-semibold tracking-tight">Create dispatch record</h2>
              </div>
              <Button variant="ghost" size="sm" onClick={() => {
            setIsCreatingTrip(false);
            setTripOrigin(null);
            setTripDestination(null);
          }} type="button">
                Close
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="t-origin">Origin</Label>
                <PlaceCombobox
                  id="t-origin"
                  placeholder="Search a city…"
                  value={tripOrigin}
                  onSelect={setTripOrigin}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="t-destination">Destination</Label>
                <PlaceCombobox
                  id="t-destination"
                  placeholder="Search a city…"
                  value={tripDestination}
                  onSelect={setTripDestination}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="t-customer">Customer</Label>
              <Input id="t-customer" name="customer" placeholder="Customer name" required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="t-truck">Truck</Label>
              <Input id="t-truck" name="truck" placeholder="MH04 AB 1234" required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="t-driver">Driver</Label>
              <Input id="t-driver" name="driver" placeholder="Driver name" required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="t-phone">Driver phone</Label>
              <Input id="t-phone" name="phone" placeholder="+91 98765 43210" />
            </div>
            {counterpartyOrgs.some((org) => org.type === "shipper") && (
              <div className="space-y-1.5">
                <Label htmlFor="t-shipper">Shipper (optional)</Label>
                <select
                  id="t-shipper"
                  name="shipper_org_id"
                  defaultValue=""
                  className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm"
                >
                  <option value="">Match by customer name</option>
                  {counterpartyOrgs
                    .filter((org) => org.type === "shipper")
                    .map((org) => (
                      <option key={org.id} value={org.id}>
                        {org.name}
                      </option>
                    ))}
                </select>
              </div>
            )}
            {counterpartyOrgs.some((org) => org.type === "warehouse") && (
              <div className="space-y-1.5">
                <Label htmlFor="t-warehouse">Warehouse (optional)</Label>
                <select
                  id="t-warehouse"
                  name="warehouse_org_id"
                  defaultValue=""
                  className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm"
                >
                  <option value="">No warehouse party</option>
                  {counterpartyOrgs
                    .filter((org) => org.type === "warehouse")
                    .map((org) => (
                      <option key={org.id} value={org.id}>
                        {org.name}
                      </option>
                    ))}
                </select>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="t-value">Freight value</Label>
                <Input id="t-value" min="0" name="value" placeholder="82400" required type="number" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="t-expenses">Expected expenses</Label>
                <Input id="t-expenses" min="0" name="expenses" placeholder="63800" type="number" />
              </div>
            </div>
            <Button className="w-full" type="submit">
              Add trip
            </Button>
          </form>
        </div>
      )}
    </div>
  );
}
