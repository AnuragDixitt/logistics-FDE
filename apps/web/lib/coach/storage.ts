import { markCoachTourSeen } from "@/app/api";
import { setStoredUser, type AuthUser } from "@/app/auth";

// Which onboarding tours a user has completed. The authoritative record is
// per-account on the server (`user.toursSeen`, returned at login/fetchMe), so it
// follows the user across browsers and devices. A localStorage cache mirrors it
// for instant, same-session suppression and offline resilience.
const COACH_KEY = "settlefreight.coach.v1";

type SeenMap = Record<string, string>; // "<userId>:<tourId>" -> ISO timestamp

function canUseStorage() {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

function readMap(): SeenMap {
  if (!canUseStorage()) {
    return {};
  }
  try {
    const value = window.localStorage.getItem(COACH_KEY);
    return value ? (JSON.parse(value) as SeenMap) : {};
  } catch {
    return {};
  }
}

function writeMap(map: SeenMap) {
  if (canUseStorage()) {
    window.localStorage.setItem(COACH_KEY, JSON.stringify(map));
  }
}

function key(user: AuthUser, tourId: string) {
  return `${user.id}:${tourId}`;
}

export function hasSeenTour(user: AuthUser, tourId: string): boolean {
  // Server-backed list (per account) wins; fall back to the local cache.
  if (user.toursSeen?.includes(tourId)) {
    return true;
  }
  return Boolean(readMap()[key(user, tourId)]);
}

export function markTourSeen(user: AuthUser, tourId: string): void {
  // Local cache — instant and offline-safe.
  const map = readMap();
  map[key(user, tourId)] = new Date().toISOString();
  writeMap(map);

  // Keep the in-memory + stored user current so the launcher won't re-trigger
  // this session before the next fetchMe refreshes it from the server.
  if (!user.toursSeen?.includes(tourId)) {
    user.toursSeen = [...(user.toursSeen ?? []), tourId];
    setStoredUser(user);
  }

  // Persist per account (best-effort; the local cache covers offline/transient).
  void markCoachTourSeen(tourId).catch(() => {});
}

export function resetTour(user: AuthUser, tourId: string): void {
  const map = readMap();
  delete map[key(user, tourId)];
  writeMap(map);
}
