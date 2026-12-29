import { Button } from "settlefreight";

const row: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 12,
  alignItems: "center",
};

export function Variants() {
  return (
    <div style={row}>
      <Button>Approve settlement</Button>
      <Button variant="secondary">Save draft</Button>
      <Button variant="outline">Add line item</Button>
      <Button variant="destructive">Raise claim</Button>
      <Button variant="ghost">Cancel</Button>
      <Button variant="link">View POD</Button>
    </div>
  );
}

export function Sizes() {
  return (
    <div style={row}>
      <Button size="sm">Small</Button>
      <Button size="default">Default</Button>
      <Button size="lg">Large</Button>
    </div>
  );
}

export function States() {
  return (
    <div style={row}>
      <Button>Enabled</Button>
      <Button disabled>Disabled</Button>
      <Button variant="outline" disabled>
        Disabled outline
      </Button>
    </div>
  );
}
