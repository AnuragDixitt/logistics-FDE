"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";

export type BarDatum = { label: string; value: number };

const HEALTHY = "#10b981"; // emerald-500 — at/above threshold
const WARN = "#f59e0b"; // amber-500 — below threshold (needs attention)
const NEUTRAL = "#3b82f6"; // blue-500 — default when no threshold given
const AXIS = "#71717a"; // zinc-500

/**
 * Horizontal bar chart for ranked analytics (reliability, on-time %, outstanding).
 * When a `lowThreshold` is supplied, bars at/above it read emerald (healthy) and
 * those below read amber (attention); without one, bars use a calm blue accent.
 */
export function HorizontalBarChart({
  data,
  unit = "",
  height = 220,
  lowThreshold
}: {
  data: BarDatum[];
  unit?: string;
  height?: number;
  lowThreshold?: number;
}) {
  if (data.length === 0) {
    return null;
  }
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} layout="vertical" margin={{ left: 8, right: 24, top: 4, bottom: 4 }}>
        <CartesianGrid horizontal={false} stroke="#e4e4e7" />
        <XAxis type="number" hide />
        <YAxis
          type="category"
          dataKey="label"
          width={140}
          tick={{ fontSize: 12, fill: AXIS }}
          axisLine={false}
          tickLine={false}
        />
        <Tooltip
          formatter={(value) => [`${value}${unit}`, ""]}
          cursor={{ fill: "rgba(0,0,0,0.04)" }}
          contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid #e4e4e7" }}
        />
        <Bar dataKey="value" radius={[0, 4, 4, 0]} maxBarSize={28}>
          {data.map((entry) => (
            <Cell
              key={entry.label}
              fill={
                lowThreshold === undefined
                  ? NEUTRAL
                  : entry.value < lowThreshold
                    ? WARN
                    : HEALTHY
              }
            />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}
