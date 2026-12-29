import { Label, Input } from "settlefreight";

export function WithInput() {
  return (
    <div style={{ display: "grid", gap: 6, maxWidth: 280 }}>
      <Label htmlFor="truck">Truck number</Label>
      <Input id="truck" placeholder="MH-12-AB-1234" />
    </div>
  );
}

export function Standalone() {
  return <Label>Consignor name</Label>;
}
