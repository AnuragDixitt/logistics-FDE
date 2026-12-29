import { Textarea, Label } from "settlefreight";

export function WithLabel() {
  return (
    <div style={{ display: "grid", gap: 6, maxWidth: 360 }}>
      <Label htmlFor="note">Claim note</Label>
      <Textarea id="note" placeholder="Describe the shortage or damage…" rows={4} />
    </div>
  );
}

export function Filled() {
  return (
    <div style={{ maxWidth: 360 }}>
      <Textarea
        defaultValue="Driver reported 2 cartons short at unloading. POD annotated and counter-signed by the consignee."
        rows={4}
      />
    </div>
  );
}
