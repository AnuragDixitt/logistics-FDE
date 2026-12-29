import { type BadgeTone } from "@/components/ui/stat-card";

/**
 * Shared status → color-tone mappings for status badges across the driver,
 * customer, and claims views. Keeps the soft-tinted palette consistent with
 * the dashboard. Purely presentational — no domain logic lives here.
 */

export function tripStatusTone(status: string): BadgeTone {
  if (status === "Delivered") return "green";
  if (status === "In transit" || status === "At unloading") return "blue";
  if (status === "Loading") return "amber";
  return "neutral";
}

export function docStatusTone(status: string): BadgeTone {
  if (status === "Verified") return "green";
  if (status === "Uploaded") return "blue";
  return "amber"; // Pending / Missing
}

/** Live-API connection chip: connected reads green, otherwise neutral. */
export function liveStatusTone(isLive: boolean): BadgeTone {
  return isLive ? "green" : "neutral";
}
