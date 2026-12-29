"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import AuthGate from "../AuthGate";
import { applyTripAction, fetchTrips, openDocumentFile, uploadDocumentFile, type TripAction } from "../api";
import {
  createTripEvent,
  formatDuration,
  formatEta,
  formatRupees,
  trips as fallbackTrips,
  WAITING_RATE_PER_HOUR,
  type Trip,
  type TripDocument
} from "../data";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { toneColors } from "@/components/ui/stat-card";
import { toast } from "@/components/ui/toast";
import { docStatusTone, liveStatusTone, tripStatusTone } from "@/lib/status-tone";

// Leaflet needs `window`; load the map client-only.
const TripMap = dynamic(() => import("@/components/trip-map"), {
  ssr: false,
  loading: () => <div className="h-60 animate-pulse rounded-lg border bg-muted/40" />
});

function DriverConsole() {
  const [trips, setTrips] = useState<Trip[]>(fallbackTrips);
  const [status, setStatus] = useState<"Connecting" | "Live API" | "Offline demo">("Connecting");
  const [notice, setNotice] = useState("Open tasks will update the fleet desk.");
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    let isActive = true;

    fetchTrips()
      .then((apiTrips) => {
        if (!isActive) {
          return;
        }
        setTrips(apiTrips);
        setStatus("Live API");
      })
      .catch(() => {
        if (!isActive) {
          return;
        }
        setTrips(fallbackTrips);
        setStatus("Offline demo");
      });

    return () => {
      isActive = false;
    };
  }, []);

  // Live-refresh: re-pull trips so the map breadcrumb and ETA stay current
  // without a manual reload.
  useEffect(() => {
    const interval = setInterval(() => {
      // force: bypass the read cache — a live-refresh tick must get a genuinely
      // fresh position (and it refreshes the cache for other surfaces).
      fetchTrips({ force: true })
        .then((apiTrips) => {
          setTrips(apiTrips);
          setStatus("Live API");
        })
        .catch(() => {
          /* keep the last good data; next tick retries */
        });
    }, 20000);
    return () => clearInterval(interval);
  }, []);

  const [selectedTripId, setSelectedTripId] = useState<string | null>(null);
  const activeTrips = useMemo(() => trips.filter((trip) => trip.status !== "Delivered"), [trips]);
  const assignedTrip = useMemo(
    () =>
      trips.find((trip) => trip.id === selectedTripId) ?? activeTrips[0] ?? trips[0] ?? fallbackTrips[0],
    [trips, activeTrips, selectedTripId]
  );

  function updateAssignedTrip(updater: (trip: Trip) => Trip) {
    setTrips((currentTrips) =>
      currentTrips.map((trip) => (trip.id === assignedTrip.id ? updater(trip) : trip))
    );
  }

  async function runDriverAction(
    action: TripAction,
    fallback: (trip: Trip) => Trip,
    message: string,
    coords?: { latitude: number; longitude: number }
  ) {
    setIsSubmitting(true);

    if (status === "Live API") {
      try {
        const updatedTrip = await applyTripAction(assignedTrip.id, action, coords);
        updateAssignedTrip(() => updatedTrip);
        toast.success(message);
        setIsSubmitting(false);
        return;
      } catch {
        setStatus("Offline demo");
      }
    }

    updateAssignedTrip(fallback);
    setNotice(`${message} Saved locally because the API is offline.`);
    setIsSubmitting(false);
  }

  // Upload a real proof photo (camera or gallery) for a document. Online it goes
  // to storage via the API; offline it degrades to marking the doc uploaded so
  // the flow isn't blocked, with a clear note that the photo wasn't stored.
  async function uploadDocument(documentId: string, documentName: string, file: File) {
    setIsSubmitting(true);
    if (status === "Live API") {
      try {
        const updatedTrip = await uploadDocumentFile(assignedTrip.id, documentId, file);
        updateAssignedTrip(() => updatedTrip);
        toast.success(`${documentName} photo uploaded for ${assignedTrip.id}.`);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Upload failed.");
      }
      setIsSubmitting(false);
      return;
    }
    updateAssignedTrip((trip) => ({
      ...trip,
      pod: documentName === "POD" ? "Uploaded" : trip.pod,
      documents: trip.documents.map((document) =>
        document.id === documentId ? { ...document, status: "Uploaded" } : document
      ),
      events: [
        createTripEvent(`${documentName} marked uploaded`, "Marked locally; connect to upload the actual photo.", "Driver"),
        ...trip.events
      ]
    }));
    setNotice(`${documentName} marked uploaded. Connect to upload the actual photo.`);
    setIsSubmitting(false);
  }

  // Camera/file control reused by the proof checklist and the primary POD action.
  // `capture="environment"` opens the rear camera directly on a phone.
  function DocUpload({ document, label, primary }: { document: TripDocument; label: string; primary?: boolean }) {
    return (
      <label
        className={
          primary
            ? "inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-[var(--apple-blue)] px-4 py-2 text-sm font-medium text-white shadow-sm transition-colors hover:bg-[var(--apple-blue-hover)] aria-disabled:pointer-events-none aria-disabled:opacity-50"
            : "inline-flex h-8 cursor-pointer items-center rounded-md border border-input bg-background px-2.5 text-xs font-medium shadow-sm hover:bg-accent hover:text-accent-foreground aria-disabled:pointer-events-none aria-disabled:opacity-50"
        }
        aria-disabled={isSubmitting}
      >
        {label}
        <input
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          disabled={isSubmitting}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) {
              void uploadDocument(document.id, document.name, file);
            }
            event.target.value = "";
          }}
        />
      </label>
    );
  }

  function handleShareLocation() {
    const fallback = (trip: Trip): Trip => ({
      ...trip,
      status: trip.status === "Loading" ? "In transit" : trip.status,
      risk: trip.risk === "ETA risk" ? "Clean" : trip.risk,
      events: [
        createTripEvent("Live location shared", "Driver shared a live location checkpoint from mobile.", "Driver"),
        ...trip.events
      ],
      nextAction: "Monitor live location and share ETA update with customer."
    });
    const share = (coords?: { latitude: number; longitude: number }) =>
      void runDriverAction(
        "location_shared",
        coords ? (trip) => ({ ...fallback(trip), lastLat: coords.latitude, lastLng: coords.longitude }) : fallback,
        coords ? `Live GPS shared for ${assignedTrip.id}.` : `Location shared for ${assignedTrip.id}.`,
        coords
      );

    if (typeof navigator !== "undefined" && navigator.geolocation) {
      setNotice("Getting your GPS location…");
      navigator.geolocation.getCurrentPosition(
        (position) => share({ latitude: position.coords.latitude, longitude: position.coords.longitude }),
        () => share(undefined), // permission denied / unavailable → share without a fix
        { enableHighAccuracy: true, timeout: 10000 }
      );
    } else {
      share(undefined);
    }
  }

  return (
    <div className="mx-auto max-w-xl space-y-4 px-4 py-6 sm:px-6">
      <div data-coach="driver-trips" className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Driver trip
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">{assignedTrip.route}</h1>
        </div>
        <Badge variant="outline" className={toneColors(tripStatusTone(assignedTrip.status))}>
          {assignedTrip.status}
        </Badge>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge variant="outline" className={toneColors(liveStatusTone(status === "Live API"))}>{status}</Badge>
        <span className="text-muted-foreground">{notice}</span>
      </div>

      {activeTrips.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {activeTrips.map((trip) => (
            <Button
              key={trip.id}
              type="button"
              size="sm"
              variant={trip.id === assignedTrip.id ? "default" : "outline"}
              onClick={() => setSelectedTripId(trip.id)}
            >
              {trip.id}
            </Button>
          ))}
        </div>
      )}

      <Card data-coach="driver-facts">
        <CardHeader>
          <CardTitle className="text-base">
            {assignedTrip.id} · <span className="font-normal text-muted-foreground">{assignedTrip.truck}</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-3 text-sm">
          {[
            ["Customer", assignedTrip.customer],
            ["ETA", formatEta(assignedTrip)],
            [
              "Waiting time",
              assignedTrip.waitingRunning
                ? `${formatDuration(assignedTrip.waitingMinutes)} · running`
                : formatDuration(assignedTrip.waitingMinutes)
            ],
            ["Freight", formatRupees(assignedTrip.value)]
          ].map(([label, value]) => (
            <div key={label}>
              <p className="text-muted-foreground">{label}</p>
              <p className="font-medium">{value}</p>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card data-coach="driver-map">
        <CardHeader>
          <CardTitle className="text-base">Route</CardTitle>
        </CardHeader>
        <CardContent>
          <TripMap
            route={assignedTrip.route}
            status={assignedTrip.status}
            height={220}
            live={
              assignedTrip.lastLat != null && assignedTrip.lastLng != null
                ? { lat: assignedTrip.lastLat, lng: assignedTrip.lastLng }
                : null
            }
            trail={(assignedTrip.trail ?? []).map((point) => ({ lat: point.lat, lng: point.lng }))}
          />
        </CardContent>
      </Card>

      <Card data-coach="driver-proof">
        <CardHeader>
          <CardTitle className="text-base">Proof checklist</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {assignedTrip.documents.map((document) => (
            <div key={document.id} className="flex items-center justify-between gap-2 text-sm">
              <span className="min-w-0 truncate">{document.name}</span>
              <div className="flex shrink-0 items-center gap-2">
                {document.hasFile && document.fileUrl ? (
                  <button
                    type="button"
                    onClick={() =>
                      openDocumentFile(document.fileUrl!).catch(() => toast.error("Could not open the file."))
                    }
                    className="text-xs font-medium text-[var(--apple-blue)] hover:underline"
                  >
                    View
                  </button>
                ) : null}
                <Badge variant="outline" className={toneColors(docStatusTone(document.status))}>
                  {document.status}
                </Badge>
                {document.status !== "Verified" && (
                  <DocUpload document={document} label={document.status === "Missing" ? "Upload" : "Replace"} />
                )}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card data-coach="driver-actions">
        <CardHeader>
          <CardTitle className="text-base">Actions</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2">
          {assignedTrip.documents
            .filter((document) => document.name === "POD")
            .map((document) => (
              <DocUpload key={document.id} document={document} label="Upload POD photo" primary />
            ))}
          {assignedTrip.waitingRunning ? (
            <Button
              variant="outline"
              className="w-full justify-start"
              disabled={isSubmitting}
              onClick={() =>
                runDriverAction(
                  "waiting_ended",
                  (trip) => ({
                    ...trip,
                    waitingRunning: false,
                    events: [
                      createTripEvent("Gate-out reported", "Driver reported gate-out; waiting clock stopped.", "Driver"),
                      ...trip.events
                    ],
                    nextAction: "Attach gate-out proof and confirm waiting charges with warehouse."
                  }),
                  `Gate-out reported for ${assignedTrip.id}.`
                )
              }
              type="button"
            >
              Report gate-out
            </Button>
          ) : (
            <Button
              variant="outline"
              className="w-full justify-start"
              disabled={isSubmitting}
              onClick={() => {
                // Gate-in starts a billable clock — make the cost explicit so a
                // driver never triggers waiting charges by accident.
                if (
                  typeof window !== "undefined" &&
                  !window.confirm(
                    `Start the waiting clock?\n\nWaiting is billed at ${formatRupees(WAITING_RATE_PER_HOUR)} per hour from now. ` +
                      `Report gate-out as soon as you leave so charges stop.`
                  )
                ) {
                  return;
                }
                void runDriverAction(
                  "waiting_started",
                  (trip) => ({
                    ...trip,
                    waitingRunning: true,
                    documents: trip.documents.map((document) =>
                      document.name === "Waiting proof"
                        ? { ...document, status: "Uploaded" }
                        : document
                    ),
                    events: [
                      createTripEvent("Gate-in reported", "Driver reported gate-in; waiting clock started.", "Driver"),
                      ...trip.events
                    ],
                    nextAction: "Waiting clock running. Capture gate-in proof now."
                  }),
                  `Gate-in reported for ${assignedTrip.id}.`
                );
              }}
              type="button"
            >
              Report gate-in
            </Button>
          )}
          <Button
            variant="outline"
            className="w-full justify-start"
            disabled={isSubmitting}
            onClick={handleShareLocation}
            type="button"
          >
            Share live location
          </Button>
          <Button
            variant="outline"
            className="w-full justify-start"
            disabled={isSubmitting}
            onClick={() =>
              runDriverAction(
                "callback_requested",
                (trip) => ({
                  ...trip,
                  events: [
                    createTripEvent(
                      "Callback requested",
                      "Driver requested a fleet desk callback from mobile.",
                      "Driver"
                    ),
                    ...trip.events
                  ],
                  nextAction: "Fleet desk should call the driver and record the update."
                }),
                `Fleet desk callback requested for ${assignedTrip.driver}.`
              )
            }
            type="button"
          >
            Call fleet desk
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

export default function DriverPage() {
  return (
    <AuthGate>
      <DriverConsole />
    </AuthGate>
  );
}
