import * as React from "react";
import { type LucideIcon } from "lucide-react";

import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export type Accent = "blue" | "green" | "amber" | "red" | "violet" | "neutral";

/**
 * Soft-tinted accent palette. White cards with a colored icon chip, an
 * accent-colored value, and a thin accent bar along the bottom — premium/calm,
 * extending the Apple aesthetic without full tinted backgrounds. Class strings
 * are static so Tailwind's scanner keeps them.
 */
const ACCENT: Record<Accent, { chip: string; bar: string; value: string }> = {
  blue: { chip: "bg-blue-100 text-blue-600", bar: "bg-blue-500", value: "text-blue-700" },
  green: { chip: "bg-emerald-100 text-emerald-600", bar: "bg-emerald-500", value: "text-emerald-700" },
  amber: { chip: "bg-amber-100 text-amber-600", bar: "bg-amber-500", value: "text-amber-700" },
  red: { chip: "bg-red-100 text-red-600", bar: "bg-red-500", value: "text-red-700" },
  violet: { chip: "bg-violet-100 text-violet-600", bar: "bg-violet-500", value: "text-violet-700" },
  neutral: { chip: "bg-zinc-100 text-zinc-600", bar: "bg-zinc-300", value: "text-foreground" }
};

export type BadgeTone = Accent;

/** Pill classes for status-colored badges (shared with dashboard badge tones). */
const TONE_BADGE: Record<BadgeTone, string> = {
  blue: "bg-blue-100 text-blue-700 border-blue-200",
  green: "bg-emerald-100 text-emerald-700 border-emerald-200",
  amber: "bg-amber-100 text-amber-700 border-amber-200",
  red: "bg-red-100 text-red-700 border-red-200",
  violet: "bg-violet-100 text-violet-700 border-violet-200",
  neutral: "bg-zinc-100 text-zinc-600 border-zinc-200"
};

/** Color-only classes — pass to a shadcn <Badge> to override its tone. */
export function toneColors(tone: BadgeTone): string {
  return TONE_BADGE[tone];
}

/** Static accent-bar background class for a given accent (e.g. card footer strip). */
export function toneBar(accent: Accent): string {
  return ACCENT[accent].bar;
}

/** Full standalone pill (layout + color) — for badges not wrapping <Badge>. */
export function toneBadgeClass(tone: BadgeTone): string {
  return cn(
    "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold",
    TONE_BADGE[tone]
  );
}

export function StatCard({
  icon: Icon,
  label,
  value,
  sub,
  accent = "neutral",
  badge,
  badgeTone = "amber",
  className
}: {
  icon: LucideIcon;
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  accent?: Accent;
  badge?: React.ReactNode;
  badgeTone?: BadgeTone;
  className?: string;
}) {
  const tones = ACCENT[accent];
  return (
    <Card className={cn("relative overflow-hidden", className)}>
      <div className="p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className={cn("flex h-7 w-7 items-center justify-center rounded-lg", tones.chip)}>
              <Icon className="h-4 w-4" />
            </span>
            <p className="text-sm text-muted-foreground">{label}</p>
          </div>
          {badge ? <span className={toneBadgeClass(badgeTone)}>{badge}</span> : null}
        </div>
        <p className={cn("mt-2 text-2xl font-semibold", tones.value)}>{value}</p>
        {sub ? <p className="text-xs text-muted-foreground">{sub}</p> : null}
      </div>
      <div className={cn("h-1 w-full", tones.bar)} />
    </Card>
  );
}
