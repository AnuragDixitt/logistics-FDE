import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
  Button,
  Badge,
} from "settlefreight";

const line: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  fontSize: 14,
  padding: "6px 0",
};

export function SettlementSummary() {
  return (
    <Card style={{ maxWidth: 380 }}>
      <CardHeader>
        <CardTitle>Settlement #SF-20481</CardTitle>
        <CardDescription>Mumbai → Delhi · Trip TR-1183</CardDescription>
      </CardHeader>
      <CardContent>
        <div style={line}>
          <span style={{ color: "var(--muted-foreground)" }}>Freight</span>
          <span style={{ fontWeight: 500 }}>₹84,000</span>
        </div>
        <div style={line}>
          <span style={{ color: "var(--muted-foreground)" }}>Waiting charges</span>
          <span style={{ fontWeight: 500 }}>₹5,000</span>
        </div>
        <div style={line}>
          <span style={{ color: "var(--muted-foreground)" }}>Deductions</span>
          <span style={{ fontWeight: 500 }}>− ₹2,400</span>
        </div>
        <div
          style={{
            ...line,
            borderTop: "1px solid var(--border)",
            marginTop: 4,
            fontSize: 15,
            fontWeight: 600,
          }}
        >
          <span>Net payable</span>
          <span>₹86,600</span>
        </div>
      </CardContent>
      <CardFooter style={{ justifyContent: "space-between", width: "100%" }}>
        <Badge variant="secondary">Awaiting POD</Badge>
        <Button size="sm">Approve</Button>
      </CardFooter>
    </Card>
  );
}

export function Plain() {
  return (
    <Card style={{ maxWidth: 360 }}>
      <CardHeader>
        <CardTitle>Driver payout</CardTitle>
        <CardDescription>
          Advance and balance are released against verified delivery proof.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <p style={{ margin: 0, fontSize: 14, color: "var(--muted-foreground)" }}>
          ₹40,000 advance paid on dispatch. Balance of ₹46,600 is queued for the
          next settlement run once the POD is verified.
        </p>
      </CardContent>
    </Card>
  );
}
