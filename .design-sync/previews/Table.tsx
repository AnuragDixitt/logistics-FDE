import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
  Badge,
} from "settlefreight";

const right: React.CSSProperties = { textAlign: "right" };

export function Settlements() {
  return (
    <div style={{ maxWidth: 560 }}>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Trip</TableHead>
            <TableHead>Lane</TableHead>
            <TableHead>Status</TableHead>
            <TableHead style={right}>Net payable</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell style={{ fontWeight: 500 }}>TR-1183</TableCell>
            <TableCell>Mumbai → Delhi</TableCell>
            <TableCell>
              <Badge variant="secondary">Settled</Badge>
            </TableCell>
            <TableCell style={right}>₹86,600</TableCell>
          </TableRow>
          <TableRow>
            <TableCell style={{ fontWeight: 500 }}>TR-1184</TableCell>
            <TableCell>Pune → Surat</TableCell>
            <TableCell>
              <Badge variant="secondary">Awaiting POD</Badge>
            </TableCell>
            <TableCell style={right}>₹52,400</TableCell>
          </TableRow>
          <TableRow>
            <TableCell style={{ fontWeight: 500 }}>TR-1185</TableCell>
            <TableCell>Delhi → Jaipur</TableCell>
            <TableCell>
              <Badge variant="destructive">Claim open</Badge>
            </TableCell>
            <TableCell style={right}>₹31,900</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>
  );
}
