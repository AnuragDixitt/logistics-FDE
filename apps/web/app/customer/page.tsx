"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import AuthGate from "../AuthGate";
import { fetchTrips } from "../api";
import { formatDuration, formatEta, formatRelativeTime, trips as fallbackTrips, type Trip } from "../data";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toneBar, toneColors } from "@/components/ui/stat-card";
import { liveStatusTone, tripStatusTone } from "@/lib/status-tone";
import { cn } from "@/lib/utils";
import { MapPin } from "lucide-react";

// Leaflet touches `window`, so the map is client-only (no SSR/prerender).
const TripMap = dynamic(() => import("@/components/trip-map"), {
  ssr: false,
  loading: () => <div className="h-70 animate-pulse rounded-lg border bg-muted/40" />
});

function publicStatusText(trip: Trip) {
  if (trip.status === "Delivered" && trip.pod === "Verified") {
    return "Delivery proof verified";
  }
  if (trip.status === "Delivered") {
    return "Delivered, proof review pending";
  }
  if (trip.status === "At unloading") {
    return "Vehicle at unloading point";
  }
  if (trip.status === "In transit") {
    return "Vehicle in transit";
  }
  return "Vehicle assigned";
}

function CustomerView() {
  const [trips, setTrips] = useState<Trip[]>(fallbackTrips);
  const [status, setStatus] = useState<"Connecting" | "Live API" | "Demo">("Connecting");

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
        setStatus("Demo");
      });

    return () => {
      isActive = false;
    };
  }, []);

  // Live-refresh so the customer sees the vehicle move along its breadcrumb and
  // the ETA update without reloading the page.
  useEffect(() => {
    const interval = setInterval(() => {
      // force: bypass the read cache so each live-refresh tick gets a fresh position.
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
  const publicTrips = useMemo(
    () => trips.filter((trip) => trip.status !== "Delivered" || trip.pod !== "Verified"),
    [trips]
  );
  const selectedTrip =
    publicTrips.find((trip) => trip.id === selectedTripId) ?? publicTrips[0] ?? trips[0] ?? fallbackTrips[0];
  const milestones = selectedTrip.events.slice(0, 4);

  return (
    <div className="mx-auto max-w-3xl space-y-4 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Customer visibility
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">{selectedTrip.route}</h1>
          <p className="text-sm text-muted-foreground">{selectedTrip.customer}</p>
        </div>
        <Badge variant="outline" className={toneColors(liveStatusTone(status === "Live API"))}>{status}</Badge>
      </div>

      <Card data-coach="cust-status" className="overflow-hidden">
        <CardContent className="flex flex-wrap items-center justify-between gap-4 p-5">
          <div className="flex items-start gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-green-100 text-green-700">
              <MapPin className="h-5 w-5" />
            </span>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Current status
              </p>
              <p className="mt-1 text-lg font-semibold">{publicStatusText(selectedTrip)}</p>
              <p className="text-sm text-muted-foreground">
                {selectedTrip.id} · {selectedTrip.truck}
              </p>
            </div>
          </div>
          <div className="text-right">
            <p className="text-sm text-muted-foreground">ETA</p>
            <p className="text-lg font-semibold">{formatEta(selectedTrip)}</p>
          </div>
        </CardContent>
        <div className={cn("h-1 w-full", toneBar(tripStatusTone(selectedTrip.status)))} />
      </Card>

      <Card data-coach="cust-map">
        <CardHeader>
          <CardDescription className="uppercase tracking-wide">Live route</CardDescription>
          <CardTitle className="text-base">{selectedTrip.route}</CardTitle>
        </CardHeader>
        <CardContent>
          <TripMap
            route={selectedTrip.route}
            status={selectedTrip.status}
            live={
              selectedTrip.lastLat != null && selectedTrip.lastLng != null
                ? { lat: selectedTrip.lastLat, lng: selectedTrip.lastLng }
                : null
            }
            trail={(selectedTrip.trail ?? []).map((point) => ({ lat: point.lat, lng: point.lng }))}
          />
          <p className="mt-2 text-xs text-muted-foreground">
            {selectedTrip.lastLat != null
              ? "Showing the driver's last shared GPS location."
              : "Vehicle position is estimated from trip status."}{" "}
            Map data © OpenStreetMap contributors.
          </p>
        </CardContent>
      </Card>

      <div className="grid gap-4 sm:grid-cols-2">
        <Card data-coach="cust-facts">
          <CardHeader>
            <CardTitle className="text-base">Shipment facts</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-3 text-sm">
            {[
              ["Driver", selectedTrip.driver],
              ["POD", selectedTrip.pod],
              ["Invoice", selectedTrip.invoice],
              ["Waiting time", formatDuration(selectedTrip.waitingMinutes)]
            ].map(([label, value]) => (
              <div key={label}>
                <p className="text-muted-foreground">{label}</p>
                <p className="font-medium">{value}</p>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card data-coach="cust-milestones">
          <CardHeader>
            <CardTitle className="text-base">Milestones</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {milestones.map((event) => (
              <div key={event.id} className="border-l-2 border-border pl-3">
                <p className="text-sm font-medium">{event.label}</p>
                <p className="text-sm text-muted-foreground">{event.detail}</p>
                <p className="text-xs text-muted-foreground">{formatRelativeTime(event.occurredAt)}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <Card data-coach="cust-shipments">
        <CardHeader>
          <CardDescription className="uppercase tracking-wide">Open shipments</CardDescription>
          <CardTitle className="text-base">Trips visible to customer</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {publicTrips.slice(0, 5).map((trip) => (
            <button
              key={trip.id}
              type="button"
              onClick={() => setSelectedTripId(trip.id)}
              className={cn(
                "flex w-full items-center justify-between gap-3 rounded-lg border p-3 text-left text-sm transition-colors hover:bg-muted/50",
                trip.id === selectedTrip.id && "border-foreground ring-1 ring-foreground"
              )}
            >
              <div className="min-w-0">
                <p className="font-medium">{trip.id}</p>
                <p className="truncate text-muted-foreground">{trip.route}</p>
              </div>
              <Badge variant="outline" className={toneColors(tripStatusTone(trip.status))}>{trip.status}</Badge>
              <span className="shrink-0 text-muted-foreground">{formatEta(trip)}</span>
            </button>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

export default function CustomerPage() {
  return (
    <AuthGate>
      <CustomerView />
    </AuthGate>
  );
}
