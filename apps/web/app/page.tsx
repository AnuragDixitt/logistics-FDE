import AuthGate from "./AuthGate";
import Dashboard from "./dashboard";

export default function Home() {
  return (
    <AuthGate>
      <Dashboard />
    </AuthGate>
  );
}
