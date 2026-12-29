"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Bell, FileText, IndianRupee, MessageSquareWarning, Scale } from "lucide-react";

import type { InboxItem } from "@/app/api";
import { Button } from "@/components/ui/button";
import { toneColors, type BadgeTone } from "@/components/ui/stat-card";
import { cn } from "@/lib/utils";

const KIND_ICON: Record<InboxItem["kind"], typeof Bell> = {
  claim: MessageSquareWarning,
  document: FileText,
  payment: IndianRupee,
  settlement: Scale
};

function priorityTone(priority: InboxItem["priority"]): BadgeTone {
  if (priority === "High") return "red";
  if (priority === "Medium") return "amber";
  return "neutral";
}

/**
 * Global alerts center: a header bell + dropdown surfacing the aggregated inbox
 * (overdue payments, stale claims, missing PODs, settlement blockers). Reuses
 * the same `InboxItem[]` the dashboard already loads from the backend's derived
 * read-models — no new data fetching. Trip alerts call back to select the trip;
 * claim alerts deep-link into the claim room.
 */
export function NotificationsBell({
  items,
  onOpenTrip
}: {
  items: InboxItem[];
  onOpenTrip: (tripId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    function handlePointer(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handlePointer);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handlePointer);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  const count = items.length;
  const hasHigh = items.some((item) => item.priority === "High");

  return (
    <div className="relative" ref={ref}>
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={`Notifications: ${count} item${count === 1 ? "" : "s"} need attention`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="relative"
      >
        <Bell className="h-4 w-4" />
        {count > 0 && (
          <span
            className={cn(
              "absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-none text-white",
              hasHigh ? "bg-red-500" : "bg-amber-500"
            )}
          >
            {count > 9 ? "9+" : count}
          </span>
        )}
      </Button>

      {open && (
        <div className="absolute right-0 z-50 mt-2 w-80 overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg">
          <div className="flex items-center justify-between border-b px-4 py-2.5">
            <p className="text-sm font-semibold">Notifications</p>
            <span className="text-xs text-muted-foreground">{count} open</span>
          </div>
          <div className="max-h-96 overflow-y-auto">
            {count === 0 ? (
              <p className="p-6 text-center text-sm text-muted-foreground">
                You&apos;re all caught up.
              </p>
            ) : (
              items.map((item) => {
                const Icon = KIND_ICON[item.kind] ?? Bell;
                const body = (
                  <div className="flex items-start gap-3">
                    <span
                      className={cn(
                        "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg",
                        toneColors(priorityTone(item.priority))
                      )}
                    >
                      <Icon className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{item.title}</p>
                      <p className="text-xs text-muted-foreground">{item.detail}</p>
                    </div>
                  </div>
                );
                const rowClass =
                  "block w-full border-b px-4 py-3 text-left transition-colors last:border-b-0 hover:bg-muted/50";

                if (item.targetType === "claim") {
                  return (
                    <Link
                      key={item.id}
                      href={`/claims?claim=${item.targetId}`}
                      className={rowClass}
                      onClick={() => setOpen(false)}
                    >
                      {body}
                    </Link>
                  );
                }
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={rowClass}
                    onClick={() => {
                      onOpenTrip(item.targetId);
                      setOpen(false);
                    }}
                  >
                    {body}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
