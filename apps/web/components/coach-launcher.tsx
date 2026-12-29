"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";
import { driver } from "driver.js";
import "driver.js/dist/driver.css";
import { HelpCircle } from "lucide-react";

import { type AuthUser } from "@/app/auth";
import { hasSeenTour, markTourSeen } from "@/lib/coach/storage";
import { tourForPath, type CoachStep } from "@/lib/coach/tours";

// Only the steps whose anchor is actually on the page right now. This is what
// makes one tour serve every role (a shipper has no ops tabs) and tolerate
// content that isn't mounted yet.
function presentSteps(steps: CoachStep[]): CoachStep[] {
  if (typeof document === "undefined") return [];
  return steps.filter((step) => document.querySelector(step.element));
}

/**
 * Global onboarding coach. Mounted once in the AuthGate header (so it rides
 * along on every page), it runs driver.js for whichever route the user is on —
 * auto-starting on first visit (remembered per user) and re-runnable via the
 * header "Tour" button.
 */
export function CoachLauncher({ user }: { user: AuthUser }) {
  const pathname = usePathname();
  const tour = tourForPath(pathname);
  const instanceRef = useRef<ReturnType<typeof driver> | null>(null);

  const runTour = useCallback(() => {
    if (!tour) return;
    const steps = presentSteps(tour.steps);
    if (steps.length === 0) return;
    instanceRef.current?.destroy();
    const instance = driver({
      showProgress: true,
      overlayOpacity: 0.6,
      stagePadding: 6,
      popoverClass: "sf-coach",
      nextBtnText: "Next",
      prevBtnText: "Back",
      doneBtnText: "Done",
      steps,
      onDestroyed: () => markTourSeen(user, tour.id)
    });
    instanceRef.current = instance;
    instance.drive();
  }, [tour, user]);

  // Auto-start once per user per route, waiting (bounded) for async page content
  // to mount so the spotlight never fires against an empty page.
  useEffect(() => {
    if (!tour || hasSeenTour(user, tour.id)) return;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const attempt = () => {
      if (presentSteps(tour.steps).length > 0) {
        runTour();
        return;
      }
      if (tries++ < 12) {
        timer = setTimeout(attempt, 400);
      }
    };
    timer = setTimeout(attempt, 600);
    return () => clearTimeout(timer);
  }, [pathname, user.id, tour, runTour, user]);

  useEffect(() => () => instanceRef.current?.destroy(), []);

  if (!tour) return null;

  return (
    <button
      type="button"
      data-coach="coach-button"
      onClick={runTour}
      aria-label="Take a guided tour of this page"
      className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
    >
      <HelpCircle className="h-4 w-4" />
      <span className="hidden sm:inline">Tour</span>
    </button>
  );
}
