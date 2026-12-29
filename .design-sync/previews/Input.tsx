import { Input, Label } from "settlefreight";

export function WithLabel() {
  return (
    <div style={{ display: "grid", gap: 6, maxWidth: 280 }}>
      <Label htmlFor="lr">Lorry receipt no.</Label>
      <Input id="lr" placeholder="LR-2024-0481" />
    </div>
  );
}

export function States() {
  return (
    <div style={{ display: "grid", gap: 12, maxWidth: 280 }}>
      <Input placeholder="Consignor name" />
      <Input defaultValue="₹84,000" />
      <Input placeholder="Locked field" disabled />
    </div>
  );
}
