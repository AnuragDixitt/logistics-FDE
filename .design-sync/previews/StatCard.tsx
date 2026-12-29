import { StatCard } from "settlefreight";
import { Wallet, TrendingUp, Clock, AlertTriangle } from "lucide-react";

const grid: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(2, minmax(170px, 1fr))",
  gap: 16,
  maxWidth: 440,
};

export function CashFlow() {
  return (
    <div style={grid}>
      <StatCard icon={Wallet} label="Net payable" value="₹4.2L" sub="across 18 trips" accent="blue" />
      <StatCard icon={TrendingUp} label="Settled this week" value="₹11.8L" sub="+12% vs last week" accent="green" />
      <StatCard
        icon={Clock}
        label="Awaiting POD"
        value="7"
        sub="₹2.1L blocked"
        accent="amber"
        badge="Action"
        badgeTone="amber"
      />
      <StatCard
        icon={AlertTriangle}
        label="Open claims"
        value="3"
        sub="₹64,000 disputed"
        accent="red"
        badge="Review"
        badgeTone="red"
      />
    </div>
  );
}

export function Single() {
  return (
    <div style={{ maxWidth: 220 }}>
      <StatCard icon={Wallet} label="Net payable" value="₹4,21,600" sub="across 18 trips" accent="blue" />
    </div>
  );
}
