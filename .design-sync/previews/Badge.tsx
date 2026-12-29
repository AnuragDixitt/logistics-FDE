import { Badge } from "settlefreight";

const row: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 10,
  alignItems: "center",
};

export function Variants() {
  return (
    <div style={row}>
      <Badge>Settled</Badge>
      <Badge variant="secondary">Awaiting POD</Badge>
      <Badge variant="destructive">Claim open</Badge>
      <Badge variant="outline">Draft</Badge>
    </div>
  );
}

export function TripStatuses() {
  return (
    <div style={row}>
      <Badge variant="secondary">In transit</Badge>
      <Badge variant="secondary">Delivered</Badge>
      <Badge>Payment received</Badge>
      <Badge variant="destructive">Overdue</Badge>
    </div>
  );
}
