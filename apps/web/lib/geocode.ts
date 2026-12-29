// Open-source geocoding (Photon / OpenStreetMap) and routing (OSRM). No API key.
// Photon is built for type-ahead place search; OSRM returns real road geometry.

export type LatLng = [number, number];

export type Place = {
  label: string; // human-readable, e.g. "Bhiwandi, Maharashtra, India"
  name: string; // short name, e.g. "Bhiwandi"
  lat: number;
  lon: number;
};

const PHOTON = "https://photon.komoot.io/api/";
const OSRM = "https://router.project-osrm.org/route/v1/driving";
// Bias results toward India (rough geographic centre).
const INDIA_BIAS = "lat=22.5&lon=79";

const geocodeCache = new Map<string, Place | null>();
const routeCache = new Map<string, LatLng[] | null>();

function toPlace(feature: {
  geometry?: { coordinates?: [number, number] };
  properties?: Record<string, string>;
}): Place | null {
  const coords = feature.geometry?.coordinates;
  const props = feature.properties ?? {};
  if (!coords) {
    return null;
  }
  const [lon, lat] = coords;
  const name = props.name ?? props.city ?? props.state ?? "Unknown";
  const parts = [props.name, props.city, props.state, props.country].filter(Boolean);
  const label = Array.from(new Set(parts)).join(", ") || name;
  return { label, name, lat, lon };
}

/** Type-ahead place search. Returns up to `limit` matches (empty for short queries). */
export async function searchPlaces(
  query: string,
  signal?: AbortSignal,
  limit = 6
): Promise<Place[]> {
  const q = query.trim();
  if (q.length < 2) {
    return [];
  }
  try {
    const response = await fetch(
      `${PHOTON}?q=${encodeURIComponent(q)}&limit=${limit}&lang=en&${INDIA_BIAS}`,
      { signal }
    );
    if (!response.ok) {
      return [];
    }
    const data = (await response.json()) as {
      features?: { properties?: { country?: string } }[];
    };
    const features = data.features ?? [];
    // Prefer India matches (this is an India-first freight product).
    const india = features.filter((f) => f.properties?.country === "India");
    const rest = features.filter((f) => f.properties?.country !== "India");
    return [...india, ...rest]
      .map((feature) => toPlace(feature as never))
      .filter((place): place is Place => place !== null)
      .slice(0, limit);
  } catch {
    return [];
  }
}

/** Geocode a single place name to its best match (cached). */
export async function geocodeOne(query: string, signal?: AbortSignal): Promise<Place | null> {
  const key = query.trim().toLowerCase();
  if (!key) {
    return null;
  }
  if (geocodeCache.has(key)) {
    return geocodeCache.get(key) ?? null;
  }
  // Fetch several so the India-preference ordering can pick the right match.
  const [first] = await searchPlaces(query, signal, 5);
  const place = first ?? null;
  geocodeCache.set(key, place);
  return place;
}

/** Real driving route geometry between two points as [lat, lng] pairs (cached). */
export async function fetchRoadRoute(
  from: LatLng,
  to: LatLng,
  signal?: AbortSignal
): Promise<LatLng[] | null> {
  const key = `${from[0]},${from[1]}|${to[0]},${to[1]}`;
  if (routeCache.has(key)) {
    return routeCache.get(key) ?? null;
  }
  try {
    // OSRM expects lon,lat order.
    const url = `${OSRM}/${from[1]},${from[0]};${to[1]},${to[0]}?overview=full&geometries=geojson`;
    const response = await fetch(url, { signal });
    if (!response.ok) {
      routeCache.set(key, null);
      return null;
    }
    const data = (await response.json()) as {
      routes?: { geometry?: { coordinates?: [number, number][] } }[];
    };
    const coords = data.routes?.[0]?.geometry?.coordinates;
    const line = coords ? coords.map(([lon, lat]) => [lat, lon] as LatLng) : null;
    routeCache.set(key, line);
    return line;
  } catch {
    return null;
  }
}

/** Point at a fraction (0..1) along a polyline, by cumulative distance. */
export function pointAlong(line: LatLng[], fraction: number): LatLng | null {
  if (line.length === 0) {
    return null;
  }
  if (line.length === 1 || fraction <= 0) {
    return line[0];
  }
  if (fraction >= 1) {
    return line[line.length - 1];
  }
  const dist = (a: LatLng, b: LatLng) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  let total = 0;
  for (let i = 1; i < line.length; i += 1) {
    total += dist(line[i - 1], line[i]);
  }
  let target = total * fraction;
  for (let i = 1; i < line.length; i += 1) {
    const segment = dist(line[i - 1], line[i]);
    if (target <= segment) {
      const t = segment === 0 ? 0 : target / segment;
      return [
        line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t,
        line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t
      ];
    }
    target -= segment;
  }
  return line[line.length - 1];
}

/** Fraction along the route implied by trip status. */
export function fractionForStatus(status: string): number {
  switch (status) {
    case "Loading":
      return 0;
    case "In transit":
      return 0.55;
    case "At unloading":
      return 0.95;
    default:
      return 1; // Delivered
  }
}
