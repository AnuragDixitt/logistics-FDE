"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import AuthGate from "../AuthGate";
import LoadingScreen from "../LoadingScreen";
import {
  changeClaimStatus,
  fetchClaim,
  fetchClaims,
  fetchTrips,
  openClaim,
  postClaimMessage,
  CLAIM_TERMINAL_STATUSES,
  type Claim,
  type ClaimCategory,
  type ClaimStatus
} from "../api";
import { can, getStoredUser, type AuthUser } from "../auth";
import { formatRelativeTime, formatRupees, type Trip } from "../data";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toneColors, type BadgeTone } from "@/components/ui/stat-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

const CATEGORIES: ClaimCategory[] = ["Waiting charges", "Shortage", "Damage", "POD mismatch", "Rate", "Other"];

function statusTone(status: ClaimStatus): BadgeTone {
  if (status === "Open") return "red";
  if (status === "Under review") return "amber";
  if (status === "Resolved") return "green";
  return "neutral"; // Rejected / Withdrawn
}

function isClosed(status: ClaimStatus) {
  return CLAIM_TERMINAL_STATUSES.includes(status);
}

// An open claim past this age is flagged for time pressure: the longer a
// settlement disagreement sits, the more it delays payment for everyone.
const STALE_DAYS = 5;

function daysSince(iso: string): number {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return 0;
  return Math.max(0, Math.floor((Date.now() - then) / 86_400_000));
}

function ClaimRoom() {
  const [user] = useState<AuthUser | null>(() => getStoredUser());
  const [claims, setClaims] = useState<Claim[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [detail, setDetail] = useState<Claim | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [comment, setComment] = useState("");
  const [note, setNote] = useState("");
  const [adjustAmount, setAdjustAmount] = useState("");
  const [adjustKind, setAdjustKind] = useState<"deduction" | "accessorial">("deduction");
  const [busy, setBusy] = useState(false);

  const [showNew, setShowNew] = useState(false);
  const [form, setForm] = useState({
    tripId: "",
    category: "Waiting charges" as ClaimCategory,
    subject: "",
    body: "",
    amount: ""
  });

  useEffect(() => {
    let active = true;
    Promise.all([fetchClaims(), fetchTrips()])
      .then(([loadedClaims, loadedTrips]) => {
        if (!active) return;
        setClaims(loadedClaims);
        setTrips(loadedTrips);
        setStatus("ready");
        const focusId =
          typeof window !== "undefined"
            ? new URLSearchParams(window.location.search).get("claim")
            : null;
        const target =
          (focusId && loadedClaims.find((claim) => claim.id === focusId)) || loadedClaims[0];
        if (target) {
          void select(target.id);
        }
      })
      .catch(() => active && setStatus("error"));
    return () => {
      active = false;
    };
  }, []);

  async function select(claimId: string) {
    try {
      setDetail(await fetchClaim(claimId));
    } catch {
      // A single failed detail fetch shouldn't blank the whole list — just toast.
      toast.error("Could not load that claim.");
    }
  }

  function applyUpdated(updated: Claim) {
    setDetail(updated);
    setClaims((current) => current.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)));
  }

  async function handleComment(event: FormEvent) {
    event.preventDefault();
    if (!detail || !comment.trim()) return;
    setBusy(true);
    try {
      applyUpdated(await postClaimMessage(detail.id, comment.trim()));
      setComment("");
      toast.success("Comment added.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not send comment.");
    } finally {
      setBusy(false);
    }
  }

  async function handleStatus(next: ClaimStatus) {
    if (!detail) return;
    setBusy(true);
    try {
      const amount = next === "Resolved" && adjustAmount ? Number(adjustAmount) : 0;
      const adjustment = amount > 0 ? { kind: adjustKind, amount } : undefined;
      applyUpdated(await changeClaimStatus(detail.id, next, note.trim() || undefined, adjustment));
      setNote("");
      setAdjustAmount("");
      toast.success(`Claim marked ${next}.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update the claim.");
    } finally {
      setBusy(false);
    }
  }

  async function handleOpen(event: FormEvent) {
    event.preventDefault();
    if (!form.tripId || !form.subject.trim() || !form.body.trim()) return;
    setBusy(true);
    try {
      const created = await openClaim(form.tripId, {
        category: form.category,
        subject: form.subject.trim(),
        body: form.body.trim(),
        claimedAmount: form.amount ? Number(form.amount) : null
      });
      setClaims((current) => [created, ...current]);
      setDetail(created);
      setShowNew(false);
      setForm({ tripId: "", category: "Waiting charges", subject: "", body: "", amount: "" });
      toast.success("Claim raised.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not open the claim.");
    } finally {
      setBusy(false);
    }
  }

  const isRaiser = useMemo(
    () => Boolean(detail && user && detail.raisedByOrgId === user.orgId),
    [detail, user]
  );

  if (status === "loading") {
    return (
      <LoadingScreen
        eyebrow="Settlement claims"
        title="Claim room"
        message="Loading claims…"
        detail="Fetching settlement claims and their evidence trails."
      />
    );
  }

  return (
    <div className="mx-auto grid max-w-7xl gap-4 px-4 py-6 sm:px-6 lg:grid-cols-[360px_minmax(0,1fr)]">
      <Card className="h-fit">
        <CardHeader className="flex-row items-start justify-between gap-2 space-y-0">
          <div>
            <CardDescription className="uppercase tracking-wide">Settlement claims</CardDescription>
            <CardTitle className="text-lg">Claim room</CardTitle>
          </div>
          {can(user, "claims.open") && (
            <Button data-coach="claim-open" size="sm" variant={showNew ? "outline" : "default"} onClick={() => setShowNew((value) => !value)}>
              {showNew ? "Cancel" : "Open claim"}
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {showNew && (
            <form onSubmit={handleOpen} className="space-y-3 rounded-lg border bg-muted/30 p-3">
              <div className="space-y-1.5">
                <Label>Trip</Label>
                <Select value={form.tripId} onValueChange={(value) => setForm({ ...form, tripId: value })}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select trip" />
                  </SelectTrigger>
                  <SelectContent>
                    {trips.map((trip) => (
                      <SelectItem key={trip.id} value={trip.id}>
                        {trip.id} — {trip.route}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Category</Label>
                <Select
                  value={form.category}
                  onValueChange={(value) => setForm({ ...form, category: value as ClaimCategory })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CATEGORIES.map((category) => (
                      <SelectItem key={category} value={category}>
                        {category}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Subject</Label>
                <Input
                  value={form.subject}
                  onChange={(event) => setForm({ ...form, subject: event.target.value })}
                  placeholder="Waiting hours look higher than agreed"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label>Amount in question (optional)</Label>
                <Input
                  type="number"
                  value={form.amount}
                  onChange={(event) => setForm({ ...form, amount: event.target.value })}
                  placeholder="10833"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Opening message</Label>
                <Textarea
                  value={form.body}
                  onChange={(event) => setForm({ ...form, body: event.target.value })}
                  rows={3}
                  required
                />
              </div>
              <Button type="submit" className="w-full" disabled={busy}>
                Raise claim
              </Button>
            </form>
          )}

          {status === "error" && (
            <p className="text-sm text-muted-foreground">Could not load claims. Sign in and try again.</p>
          )}
          {status === "ready" && claims.length === 0 && (
            <p className="text-sm text-muted-foreground">No claims yet. Open one to start a shared evidence trail.</p>
          )}

          <div data-coach="claim-list" className="space-y-2">
            {claims.map((claim) => (
              <button
                key={claim.id}
                type="button"
                onClick={() => select(claim.id)}
                className={cn(
                  "w-full rounded-lg border p-3 text-left transition-colors hover:bg-muted/50",
                  detail?.id === claim.id && "border-foreground ring-1 ring-foreground"
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{claim.subject}</span>
                  <div className="flex items-center gap-1.5">
                    {!isClosed(claim.status) && daysSince(claim.createdAt) >= STALE_DAYS && (
                      <Badge variant="outline" className={toneColors("red")}>Stale</Badge>
                    )}
                    <Badge variant="outline" className={toneColors(statusTone(claim.status))}>{claim.status}</Badge>
                  </div>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {claim.tripId} · {claim.category} · {claim.raisedByOrgName}
                </p>
                <p className="text-xs text-muted-foreground">
                  {isClosed(claim.status)
                    ? `Closed · updated ${formatRelativeTime(claim.updatedAt)}`
                    : `${daysSince(claim.createdAt)}d open · updated ${formatRelativeTime(claim.updatedAt)}`}
                </p>
              </button>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        {!detail ? (
          <CardContent className="p-6 text-sm text-muted-foreground">
            Select a claim to see its evidence trail.
          </CardContent>
        ) : (
          <>
            <CardHeader className="flex-row items-start justify-between gap-3 space-y-0 border-b">
              <div>
                <CardDescription>
                  {detail.tripId} · {detail.category}
                </CardDescription>
                <CardTitle>{detail.subject}</CardTitle>
                <p className="mt-1 text-xs text-muted-foreground">
                  {detail.route} · {detail.customer} · raised by {detail.raisedByOrgName} ({detail.raisedByUserName})
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <Badge variant="outline" className={toneColors(statusTone(detail.status))}>{detail.status}</Badge>
                {detail.claimedAmount != null && (
                  <span className="text-sm font-semibold">{formatRupees(detail.claimedAmount)} in question</span>
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-4 pt-5">
              <div data-coach="claim-thread" className="space-y-2">
                {detail.messages.map((message) => (
                  <div
                    key={message.id}
                    className={cn(
                      "rounded-lg border p-3",
                      message.kind === "status_change" && "border-dashed text-muted-foreground",
                      user && message.authorOrgId === user.orgId && "bg-muted/40"
                    )}
                  >
                    <div className="flex items-baseline gap-2 text-xs">
                      <span className="font-semibold text-foreground">{message.authorName}</span>
                      <span className="text-muted-foreground">{message.authorOrgName}</span>
                      <span className="ml-auto text-muted-foreground">{formatRelativeTime(message.createdAt)}</span>
                    </div>
                    <p className="mt-1 text-sm">{message.body}</p>
                  </div>
                ))}
              </div>

              {isClosed(detail.status) ? (
                <p className="rounded-md bg-muted px-3 py-2 text-center text-sm text-muted-foreground">
                  This claim is {detail.status.toLowerCase()} and locked.
                </p>
              ) : (
                <div className="space-y-3 border-t pt-4">
                  {can(user, "claims.open") && (
                    <form onSubmit={handleComment} className="flex gap-2">
                      <Input
                        value={comment}
                        onChange={(event) => setComment(event.target.value)}
                        placeholder="Add a comment or share evidence..."
                      />
                      <Button type="submit" disabled={busy || !comment.trim()}>
                        Send
                      </Button>
                    </form>
                  )}

                  <div data-coach="claim-actions" className="flex flex-wrap items-center gap-2">
                    {isRaiser ? (
                      can(user, "claims.open") && (
                        <Button variant="outline" disabled={busy} onClick={() => handleStatus("Withdrawn")}>
                          Withdraw
                        </Button>
                      )
                    ) : (
                      can(user, "claims.respond") && (
                        <>
                          <Input
                            value={note}
                            onChange={(event) => setNote(event.target.value)}
                            placeholder="Resolution note (optional)"
                            className="max-w-[200px]"
                          />
                          {detail.status === "Open" && (
                            <Button variant="outline" disabled={busy} onClick={() => handleStatus("Under review")}>
                              Mark under review
                            </Button>
                          )}
                          <Select
                            value={adjustKind}
                            onValueChange={(value) => setAdjustKind(value as "deduction" | "accessorial")}
                          >
                            <SelectTrigger className="w-[150px]">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="deduction">Deduction</SelectItem>
                              <SelectItem value="accessorial">Accessorial</SelectItem>
                            </SelectContent>
                          </Select>
                          <Input
                            type="number"
                            value={adjustAmount}
                            onChange={(event) => setAdjustAmount(event.target.value)}
                            placeholder="Agreed ₹ (optional)"
                            className="max-w-[170px]"
                          />
                          <Button disabled={busy} onClick={() => handleStatus("Resolved")}>
                            Resolve
                          </Button>
                          <Button variant="outline" disabled={busy} onClick={() => handleStatus("Rejected")}>
                            Reject
                          </Button>
                        </>
                      )
                    )}
                  </div>
                </div>
              )}
            </CardContent>
          </>
        )}
      </Card>
    </div>
  );
}

export default function ClaimsPage() {
  return (
    <AuthGate>
      <ClaimRoom />
    </AuthGate>
  );
}
