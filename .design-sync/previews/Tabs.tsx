import { Tabs, TabsList, TabsTrigger, TabsContent } from "settlefreight";

const body: React.CSSProperties = {
  margin: "12px 0 0",
  fontSize: 14,
  color: "var(--muted-foreground)",
  lineHeight: 1.5,
};

export function TripTabs() {
  return (
    <div style={{ maxWidth: 420 }}>
      <Tabs defaultValue="settlement">
        <TabsList>
          <TabsTrigger value="settlement">Settlement</TabsTrigger>
          <TabsTrigger value="documents">Documents</TabsTrigger>
          <TabsTrigger value="timeline">Timeline</TabsTrigger>
        </TabsList>
        <TabsContent value="settlement">
          <p style={body}>
            Net payable ₹86,600 — freight ₹84,000 plus ₹5,000 waiting charges,
            less ₹2,400 in deductions.
          </p>
        </TabsContent>
        <TabsContent value="documents">
          <p style={body}>Lorry receipt, e-way bill, and signed POD attached.</p>
        </TabsContent>
        <TabsContent value="timeline">
          <p style={body}>Dispatched, delivered, POD verified, settlement raised.</p>
        </TabsContent>
      </Tabs>
    </div>
  );
}
