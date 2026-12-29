"use client";

import "leaflet/dist/leaflet.css";
import { useEffect, useMemo, useState } from "react";
import { CircleMarker, MapContainer, Polyline, TileLayer, Tooltip, useMap } from "react-leaflet";
import {
  fetchRoadRoute,
  fractionForStatus,
  geocodeOne,
  pointAlong,
  type LatLng,
  type Place
} from "@/lib/geocode";

const INK = "#27272a";
const TRAIL = "#3b82f6"; // blue-500 — the driver's actual shared GPS breadcrumb

function splitRoute(route: string): [string | null, string | null] {
  const parts = route
    .split(/->|→|\bto\b/i)
    .map((part) => part.trim())
    .filter(Boolean);
  return [parts[0] ?? null, parts.length > 1 ? parts[parts.length - 1] : null];
}

// Fit the view to the geometry and fix sizing (Leaflet renders blank if the
// container had no size at mount — e.g. inside a freshly-shown tab).
function MapView({ bounds }: { bounds: LatLng[] }) {
  const map = useMap();
  useEffect(() => {
    map.invalidateSize();
    if (bounds.length === 1) {
      map.setView(bounds[0], 9);
    } else if (bounds.length > 1) {
      map.fitBounds(bounds as [number, number][], { padding: [30, 30] });
    }
  }, [map, bounds]);
  return null;
}

/**
 * OpenStreetMap view of a trip's route. Origin/destination are geocoded live via
 * Photon (OpenStreetMap), the route line is the real driving path from OSRM, and
 * the vehicle dot is the driver's shared GPS fix (or a status estimate along the
 * route). Import with `next/dynamic({ ssr: false })` — Leaflet needs `window`.
 */
export default function TripMap({
  route,
  status,
  live,
  trail,
  height = 280
}: {
  route: string;
  status: string;
  live?: { lat: number; lng: number } | null;
  trail?: { lat: number; lng: number }[];
  height?: number;
}) {
  const [origin, setOrigin] = useState<Place | null>(null);
  const [destination, setDestination] = useState<Place | null>(null);
  const [roadLine, setRoadLine] = useState<LatLng[] | null>(null);
  const [loading, setLoading] = useState(true);

  const [originName, destinationName] = useMemo(() => splitRoute(route), [route]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setRoadLine(null);
    (async () => {
      const [o, d] = await Promise.all([
        originName ? geocodeOne(originName, controller.signal) : Promise.resolve(null),
        destinationName ? geocodeOne(destinationName, controller.signal) : Promise.resolve(null)
      ]);
      if (!active) {
        return;
      }
      setOrigin(o);
      setDestination(d);
      setLoading(false);
      if (o && d) {
        const line = await fetchRoadRoute([o.lat, o.lon], [d.lat, d.lon], controller.signal);
        if (active) {
          setRoadLine(line);
        }
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [originName, destinationName]);

  const originLL: LatLng | null = origin ? [origin.lat, origin.lon] : null;
  const destLL: LatLng | null = destination ? [destination.lat, destination.lon] : null;
  const isLive = Boolean(live);
  const line: LatLng[] = roadLine ?? ([originLL, destLL].filter(Boolean) as LatLng[]);
  const trailLine: LatLng[] = (trail ?? []).map((point) => [point.lat, point.lng]);
  const vehicle: LatLng | null = live
    ? [live.lat, live.lng]
    : line.length >= 2
      ? pointAlong(line, fractionForStatus(status))
      : originLL ?? destLL;
  const bounds = [originLL, destLL, isLive ? vehicle : null, ...trailLine].filter(
    Boolean
  ) as LatLng[];

  if (loading) {
    return <div style={{ height }} className="animate-pulse rounded-lg border bg-muted/40" />;
  }
  if (bounds.length === 0) {
    return (
      <div
        style={{ height }}
        className="flex items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground"
      >
        Couldn&apos;t locate this route on the map.
      </div>
    );
  }

  return (
    <div style={{ height }} className="overflow-hidden rounded-lg border">
      <MapContainer
        center={bounds[0]}
        zoom={6}
        scrollWheelZoom={false}
        style={{ height: "100%", width: "100%" }}
      >
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <MapView bounds={bounds} />
        {line.length >= 2 && (
          <Polyline
            positions={line}
            pathOptions={{
              color: INK,
              weight: roadLine ? 4 : 3,
              opacity: roadLine ? 0.85 : 1,
              dashArray: roadLine ? undefined : "6 6"
            }}
          />
        )}
        {trailLine.length >= 2 && (
          <Polyline
            positions={trailLine}
            pathOptions={{ color: TRAIL, weight: 3, opacity: 0.9 }}
          />
        )}
        {trailLine.slice(0, -1).map((point, index) => (
          <CircleMarker
            key={`trail-${index}`}
            center={point}
            radius={3}
            pathOptions={{ color: TRAIL, fillColor: TRAIL, fillOpacity: 0.9, weight: 1 }}
          />
        ))}
        {originLL && (
          <CircleMarker center={originLL} radius={6} pathOptions={{ color: INK, fillColor: INK, fillOpacity: 1 }}>
            <Tooltip>{origin?.label ?? originName}</Tooltip>
          </CircleMarker>
        )}
        {destLL && (
          <CircleMarker
            center={destLL}
            radius={6}
            pathOptions={{ color: INK, fillColor: "#ffffff", fillOpacity: 1, weight: 2 }}
          >
            <Tooltip>{destination?.label ?? destinationName}</Tooltip>
          </CircleMarker>
        )}
        {vehicle && (
          <CircleMarker
            center={vehicle}
            radius={isLive ? 9 : 8}
            pathOptions={{ color: INK, fillColor: INK, fillOpacity: isLive ? 1 : 0.85, weight: 2 }}
          >
            <Tooltip>{isLive ? `Vehicle (live) · ${status}` : `Vehicle · ${status}`}</Tooltip>
          </CircleMarker>
        )}
      </MapContainer>
    </div>
  );
}
