import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "settlefreight";

// The open dropdown is an overlay (Radix Portal) that can't position itself in a
// static headless render, so the preview shows the styled trigger control. The
// SelectContent / SelectItem options are still declared so the API reads true.
export function TripStatus() {
  return (
    <div style={{ maxWidth: 240 }}>
      <Select>
        <SelectTrigger>
          <SelectValue placeholder="Select trip status" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="in_transit">In transit</SelectItem>
          <SelectItem value="delivered">Delivered</SelectItem>
          <SelectItem value="settled">Settled</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}

export function Disabled() {
  return (
    <div style={{ maxWidth: 240 }}>
      <Select disabled>
        <SelectTrigger>
          <SelectValue placeholder="Locked status" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="settled">Settled</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}
