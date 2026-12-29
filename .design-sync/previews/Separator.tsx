import { Separator } from "settlefreight";

export function Horizontal() {
  return (
    <div style={{ maxWidth: 300 }}>
      <div style={{ fontWeight: 600, fontSize: 14 }}>Trip TR-1183</div>
      <div style={{ fontSize: 13, color: "var(--muted-foreground)" }}>
        Mumbai → Delhi
      </div>
      <Separator style={{ margin: "12px 0" }} />
      <div
        style={{
          display: "flex",
          gap: 12,
          fontSize: 13,
          alignItems: "center",
          color: "var(--muted-foreground)",
        }}
      >
        <span>POD verified</span>
        <Separator orientation="vertical" style={{ height: 16 }} />
        <span>Settled</span>
      </div>
    </div>
  );
}
