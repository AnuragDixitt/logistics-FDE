import type { CreateTripPayload, TripAction } from "./api";
import type { Trip } from "./data";

const TRIPS_KEY = "settlefreight.trips.v1";
const QUEUE_KEY = "settlefreight.pendingOps.v1";
// Persisted localTripId -> serverTripId map, so a create that already synced is never
// replayed (which would duplicate the trip) and later queued actions still resolve to
// the real server id even across separate sync attempts / page reloads.
const IDMAP_KEY = "settlefreight.syncedIds.v1";

export type PendingOperation =
  | {
      id: string;
      type: "create_trip";
      payload: CreateTripPayload;
      localTripId: string;
      createdAt: string;
    }
  | {
      id: string;
      type: "trip_action";
      tripId: string;
      action: TripAction;
      createdAt: string;
    };

function canUseStorage() {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

function readJson<T>(key: string, fallback: T): T {
  if (!canUseStorage()) {
    return fallback;
  }

  try {
    const value = window.localStorage.getItem(key);
    return value ? (JSON.parse(value) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson<T>(key: string, value: T) {
  if (!canUseStorage()) {
    return;
  }

  window.localStorage.setItem(key, JSON.stringify(value));
}

export function loadStoredTrips() {
  return readJson<Trip[]>(TRIPS_KEY, []);
}

export function saveStoredTrips(trips: Trip[]) {
  writeJson(TRIPS_KEY, trips);
}

export function loadPendingOperations() {
  return readJson<PendingOperation[]>(QUEUE_KEY, []);
}

export function savePendingOperations(operations: PendingOperation[]) {
  writeJson(QUEUE_KEY, operations);
}

/** Drop one operation from the persisted queue once it has synced successfully, so a
 *  later failure in the same run doesn't replay already-committed work. */
export function removePendingOperation(id: string) {
  savePendingOperations(loadPendingOperations().filter((operation) => operation.id !== id));
}

export function loadSyncedIdMap(): Record<string, string> {
  return readJson<Record<string, string>>(IDMAP_KEY, {});
}

export function recordSyncedId(localTripId: string, serverTripId: string) {
  const map = loadSyncedIdMap();
  map[localTripId] = serverTripId;
  writeJson(IDMAP_KEY, map);
}

export function clearSyncedIdMap() {
  writeJson(IDMAP_KEY, {});
}

export function queueCreateTrip(localTripId: string, payload: CreateTripPayload) {
  const operation: PendingOperation = {
    id: `op-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    type: "create_trip",
    payload,
    localTripId,
    createdAt: new Date().toISOString()
  };
  savePendingOperations([...loadPendingOperations(), operation]);
  return operation;
}

export function queueTripAction(tripId: string, action: TripAction) {
  const operation: PendingOperation = {
    id: `op-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    type: "trip_action",
    tripId,
    action,
    createdAt: new Date().toISOString()
  };
  savePendingOperations([...loadPendingOperations(), operation]);
  return operation;
}
