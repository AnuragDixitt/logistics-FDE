"use client";

import { useEffect, useRef, useState } from "react";
import { searchPlaces, type Place } from "@/lib/geocode";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * Type-ahead place picker backed by the open-source Photon (OpenStreetMap)
 * geocoder. The user types, picks a suggestion from the dropdown, and we keep
 * the selected Place (name + coordinates) — no free-form place typing required.
 */
export function PlaceCombobox({
  id,
  placeholder,
  value,
  onSelect
}: {
  id?: string;
  placeholder?: string;
  value: Place | null;
  onSelect: (place: Place | null) => void;
}) {
  const [query, setQuery] = useState(value?.label ?? "");
  const [results, setResults] = useState<Place[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // Debounced search as the user types.
  useEffect(() => {
    if (!open) {
      return;
    }
    const q = query.trim();
    if (q.length < 2 || q === value?.label) {
      setResults([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      const found = await searchPlaces(q, controller.signal);
      setResults(found);
      setLoading(false);
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, open, value?.label]);

  // Close the dropdown on outside click.
  useEffect(() => {
    function onClick(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  function choose(place: Place) {
    onSelect(place);
    setQuery(place.label);
    setOpen(false);
    setResults([]);
  }

  return (
    <div className="relative" ref={containerRef}>
      <Input
        id={id}
        autoComplete="off"
        placeholder={placeholder}
        value={query}
        onFocus={() => setOpen(true)}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
          if (value) {
            onSelect(null); // typing again clears the prior selection
          }
        }}
      />
      {open && (query.trim().length >= 2 || results.length > 0) && (
        <div className="absolute z-50 mt-1 max-h-60 w-full overflow-auto rounded-md border bg-popover p-1 shadow-md">
          {loading && <p className="px-2 py-1.5 text-xs text-muted-foreground">Searching…</p>}
          {!loading && results.length === 0 && (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">No matching places.</p>
          )}
          {results.map((place, index) => (
            <button
              key={`${place.lat},${place.lon}-${index}`}
              type="button"
              onClick={() => choose(place)}
              className={cn(
                "block w-full truncate rounded px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground",
                value?.lat === place.lat && value?.lon === place.lon && "bg-accent"
              )}
            >
              {place.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
