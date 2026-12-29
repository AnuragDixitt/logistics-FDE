"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { FormEvent, ReactNode, useEffect, useRef, useState } from "react";
import { fetchInbox, fetchMe, login } from "./api";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import { CoachLauncher } from "@/components/coach-launcher";
import {
  clearAuth,
  getStoredUser,
  getToken,
  UNAUTHORIZED_EVENT,
  type AuthUser
} from "./auth";

const DEMO_ACCOUNTS = [
  { email: "ops@sharma.test", label: "Sharma Transport - Fleet desk" },
  { email: "finance@sharma.test", label: "Sharma Transport - Finance" },
  { email: "logistics@apex.test", label: "Apex Auto - Shipper view" },
  { email: "gate@warehouse.test", label: "Pune Warehouse - Gate" }
];

const SF_GREEN = "#15a34a";

/** Logo mark reused on the nav and sign-in card. */
function LogoMark({ size = 34 }: { size?: number }) {
  return (
    <div
      className="flex items-center justify-center rounded-[9px]"
      style={{ width: size, height: size, background: SF_GREEN, boxShadow: "0 4px 12px rgba(21,163,74,0.32)" }}
    >
      <svg
        width={Math.round(size * 0.59)}
        height={Math.round(size * 0.59)}
        viewBox="0 0 32 32"
        fill="none"
        stroke="#fff"
        strokeWidth={2.1}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M4 9h9a1 1 0 0 1 1 1v11H4a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1z" />
        <path d="M14 13h4.2l3.8 3.8V21h-8z" />
        <circle cx="8.5" cy="23.5" r="2" />
        <circle cx="19" cy="23.5" r="2" />
        <path d="M6.2 15 8.2 17 12 13.2" />
      </svg>
    </div>
  );
}

/** Decorative animated freight-route background behind the sign-in page. */
function AmbientRoutes() {
  const nodes = [
    { cx: 700, cy: 240, begin: "0s" },
    { cx: 780, cy: 600, begin: "1s" },
    { cx: 820, cy: 360, begin: "2s" }
  ];
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
      <div
        className="absolute inset-0 opacity-[0.025]"
        style={{
          backgroundImage:
            "linear-gradient(#1d1d1f 1px, transparent 1px), linear-gradient(90deg, #1d1d1f 1px, transparent 1px)",
          backgroundSize: "56px 56px"
        }}
      />
      <div
        className="absolute -left-[10%] -top-[20%] h-[90%] w-[70%]"
        style={{ background: "radial-gradient(closest-side, rgba(21,163,74,0.10), transparent 70%)" }}
      />
      <div
        className="absolute -bottom-[25%] -right-[12%] h-[80%] w-[60%]"
        style={{ background: "radial-gradient(closest-side, rgba(21,163,74,0.07), transparent 70%)" }}
      />
      <svg viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 h-full w-full opacity-80">
        <g fill="none" stroke="#c7c7cf" strokeWidth={1.6}>
          <path id="sfr1" d="M -60 220 C 220 120, 440 320, 700 240 C 980 150, 1180 200, 1520 320" strokeDasharray="5 11" style={{ animation: "sf-dashflow 4s linear infinite" }} />
          <path id="sfr2" d="M -60 640 C 240 580, 520 720, 780 600 C 1040 480, 1280 580, 1520 520" strokeDasharray="5 11" style={{ animation: "sf-dashflow 5.4s linear infinite" }} />
          <path id="sfr4" d="M 1520 120 C 1200 200, 1080 360, 820 360 C 520 360, 220 460, -60 420" strokeDasharray="5 11" style={{ animation: "sf-dashflow 6.8s linear infinite" }} />
        </g>
        {nodes.map((n) => (
          <g key={`${n.cx}-${n.cy}`}>
            <circle cx={n.cx} cy={n.cy} r={3.5} fill={SF_GREEN} />
            <circle cx={n.cx} cy={n.cy} r={4} fill="none" stroke={SF_GREEN} strokeWidth={1.4}>
              <animate attributeName="r" values="4;16" dur="3.2s" begin={n.begin} repeatCount="indefinite" />
              <animate attributeName="opacity" values="0.6;0" dur="3.2s" begin={n.begin} repeatCount="indefinite" />
            </circle>
          </g>
        ))}
        <g>
          <circle r={4.5} fill={SF_GREEN}>
            <animateMotion dur="15s" repeatCount="indefinite" rotate="auto"><mpath href="#sfr1" /></animateMotion>
          </circle>
          <circle r={4.5} fill={SF_GREEN}>
            <animateMotion dur="17s" begin="-3s" repeatCount="indefinite" rotate="auto"><mpath href="#sfr4" /></animateMotion>
          </circle>
        </g>
      </svg>
    </div>
  );
}

function loaderStatus(p: number) {
  if (p < 18) return "Securing encrypted connection…";
  if (p < 42) return "Loading settlement ledger…";
  if (p < 66) return "Reconciling proofs of delivery…";
  if (p < 88) return "Optimizing carrier routes…";
  return "Finalizing your console…";
}

/**
 * Full-screen branded loader: a truck running Mumbai → Delhi while the page (or
 * a real sign-in request) gets ready. Eases to 100%, then calls onComplete.
 */
function FreightLoader({ onComplete }: { onComplete: () => void }) {
  const [progress, setProgress] = useState(0);
  const tick = useRef<ReturnType<typeof setInterval> | null>(null);
  const done = useRef(false);
  const onCompleteRef = useRef(onComplete);
  // Keep the ref pointed at the latest callback without writing to it during
  // render (React forbids ref mutation in the render phase).
  useEffect(() => {
    onCompleteRef.current = onComplete;
  });

  useEffect(() => {
    tick.current = setInterval(() => {
      setProgress((p) => {
        if (p >= 100) return 100;
        const ease = Math.max(1.1, (100 - p) * 0.06);
        return Math.min(100, p + ease + Math.random() * 1.2);
      });
    }, 72);
    return () => {
      if (tick.current) clearInterval(tick.current);
    };
  }, []);

  useEffect(() => {
    if (progress < 100 || done.current) return;
    done.current = true;
    if (tick.current) clearInterval(tick.current);
    const t = setTimeout(() => onCompleteRef.current(), 640);
    return () => clearTimeout(t);
  }, [progress]);

  const ready = progress >= 100;
  const pct = `${progress.toFixed(1)}%`;

  return (
    <div
      className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-8 bg-white transition-opacity duration-700"
      style={{ opacity: ready ? 0 : 1 }}
    >
      <div className="flex items-center gap-3" style={{ animation: "sf-floatY 4s ease-in-out infinite" }}>
        <LogoMark size={46} />
        <span className="text-2xl font-semibold tracking-[-0.025em]">SettleFreight</span>
      </div>

      <div className="relative h-[62px] w-[min(460px,82vw)]">
        <div className="absolute left-0 top-1/2 -translate-x-1/2 -translate-y-1/2">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#1d1d1f" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
            <circle cx="12" cy="10" r="3" />
          </svg>
        </div>
        <div className="absolute right-0 top-1/2 -translate-y-1/2 translate-x-1/2">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={SF_GREEN} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 22V4" />
            <path d="M4 4 18 8.5a1 1 0 0 1 0 1.9L4 15" />
          </svg>
        </div>
        <div className="absolute left-2 right-2 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full bg-[#e8e8ed]">
          <div className="h-full rounded-full" style={{ width: pct, background: SF_GREEN, transition: "width 0.18s linear" }} />
        </div>
        <div
          className="absolute top-1/2 flex h-[34px] w-[34px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-[#e3e3e8] bg-white shadow-[0_6px_16px_rgba(20,23,33,0.16)]"
          style={{ left: pct, transition: "left 0.18s linear" }}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={SF_GREEN} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <path d="M14 18V6a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h2" />
            <path d="M15 18H9" />
            <path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62l-3.48-4.35A1 1 0 0 0 17.52 8H14" />
            <circle cx="17" cy="18" r="2" />
            <circle cx="7" cy="18" r="2" />
          </svg>
        </div>
      </div>

      <div className="flex flex-col items-center gap-2">
        <span className="text-[34px] font-semibold tabular-nums tracking-[-0.02em] text-[#1d1d1f]">{Math.round(progress)}%</span>
        <div className="min-h-5 text-sm text-[#6e6e73]">{loaderStatus(progress)}</div>
      </div>
    </div>
  );
}

const HERO_FEATURES = [
  {
    title: "Automated POD matching",
    body: "Match proofs of delivery to trips the moment they land.",
    icon: (
      <>
        <circle cx="12" cy="12" r="10" />
        <path d="m9 12 2 2 4-4" />
      </>
    )
  },
  {
    title: "Waiting & accessorial accuracy",
    body: "Catch waiting-charge, loading, and fuel variances before they cost you.",
    icon: (
      <>
        <path d="M12 14 16 10" />
        <path d="M3.34 19a10 10 0 1 1 17.32 0" />
      </>
    )
  },
  {
    title: "Faster carrier payouts",
    body: "Cut settlement cycle time by up to 70%.",
    icon: (
      <>
        <rect x="2" y="6" width="20" height="12" rx="2" />
        <circle cx="12" cy="12" r="2.5" />
        <path d="M6 12h.01M18 12h.01" />
      </>
    )
  }
];

const HERO_STATS = [
  { value: "₹4.2B", label: "settled to date" },
  { value: "12,000+", label: "carriers paid" },
  { value: "70%", label: "faster cycle" }
];

function LoginScreen({
  onAuthenticated,
  playIntro
}: {
  onAuthenticated: (user: AuthUser) => void;
  playIntro: boolean;
}) {
  const [email, setEmail] = useState("ops@sharma.test");
  const [password, setPassword] = useState("demo1234");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Branded freight-route loader: plays once on a fresh page load, never on
  // sign-in or when returning to login via logout / session expiry.
  const [showIntro, setShowIntro] = useState(playIntro);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setIsSubmitting(true);
    setError(null);
    try {
      const user = await login(email.trim(), password);
      onAuthenticated(user);
    } catch (loginError) {
      setError(loginError instanceof Error ? loginError.message : "Login failed");
      setIsSubmitting(false);
    }
  }

  return (
    <main className="relative min-h-screen w-full overflow-x-hidden bg-white text-[#1d1d1f]">
      {showIntro && <FreightLoader onComplete={() => setShowIntro(false)} />}
      <AmbientRoutes />

      {/* nav */}
      <header className="relative z-[2] mx-auto flex max-w-[1240px] items-center justify-between gap-6 px-5 py-5 sm:px-8">
        <div className="flex items-center gap-3">
          <LogoMark />
          <span className="text-lg font-semibold tracking-tight">SettleFreight</span>
        </div>
        <nav className="hidden items-center gap-8 text-sm text-[#424245] lg:flex">
          <span className="cursor-default">Platform</span>
          <span className="cursor-default">Settlements</span>
          <span className="cursor-default">Carriers</span>
          <span className="cursor-default">Docs</span>
        </nav>
        <Button variant="ghost" size="sm">Contact sales</Button>
      </header>

      {/* hero */}
      <div className="relative z-[1] mx-auto flex max-w-[1240px] flex-col items-center justify-between gap-12 px-5 pb-20 pt-6 sm:px-8 lg:flex-row lg:gap-20">
        {/* text column */}
        <section
          className="min-w-0 max-w-[580px] flex-[1.1]"
          style={{ animation: "sf-riseIn 0.7s cubic-bezier(0.2,0.7,0.2,1) both" }}
        >
          <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-[#d2d2d7] bg-white/70 py-1.5 pl-2 pr-3 text-[13px] backdrop-blur">
            <span className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-md" style={{ background: SF_GREEN }}>
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 6 9 17l-5-5" />
              </svg>
            </span>
            Carrier settlements, on autopilot
          </div>

          <h1 className="m-0 text-[clamp(34px,5.2vw,58px)] font-semibold leading-[1.04] tracking-[-0.03em] text-balance">
            Settle every freight invoice in minutes, not weeks.
          </h1>

          <p className="mb-8 mt-5 max-w-[520px] text-[clamp(16px,1.7vw,19px)] leading-[1.55] text-[#424245]">
            SettleFreight reconciles proofs of delivery, waiting charges, and rate agreements automatically — so
            your team approves carrier payouts with total confidence.
          </p>

          <div className="mb-9 flex flex-col gap-4">
            {HERO_FEATURES.map((feature) => (
              <div key={feature.title} className="flex items-start gap-3.5">
                <div className="flex h-[38px] w-[38px] flex-none items-center justify-center rounded-[11px]" style={{ background: "rgba(21,163,74,0.10)" }}>
                  <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke={SF_GREEN} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                    {feature.icon}
                  </svg>
                </div>
                <div>
                  <div className="text-[15px] font-semibold">{feature.title}</div>
                  <div className="text-sm leading-[1.45] text-[#6e6e73]">{feature.body}</div>
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-x-7 gap-y-4">
            {HERO_STATS.map((stat, index) => (
              <div key={stat.label} className="flex items-center gap-x-7">
                {index > 0 && <div className="h-[34px] w-px bg-[#d2d2d7]" />}
                <div>
                  <div className="text-2xl font-semibold tracking-[-0.02em]">{stat.value}</div>
                  <div className="text-[13px] text-[#6e6e73]">{stat.label}</div>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* sign-in column */}
        <section
          className="w-full lg:w-[408px] lg:flex-none"
          style={{ animation: "sf-riseIn 0.7s cubic-bezier(0.2,0.7,0.2,1) 0.08s both" }}
        >
          <div className="rounded-[20px] border border-[#e3e3e8] bg-white p-8 shadow-[0_24px_60px_-24px_rgba(20,23,33,0.30),0_2px_8px_rgba(20,23,33,0.04)]">
            <div className="mb-1.5 flex items-center justify-between">
              <div className="text-[21px] font-semibold tracking-[-0.02em]">Sign in</div>
              <span className="inline-flex items-center gap-1.5 text-xs text-[#1c8a4a]">
                <span className="h-[7px] w-[7px] rounded-full bg-[#1c8a4a] shadow-[0_0_0_3px_rgba(28,138,74,0.15)]" />
                All systems operational
              </span>
            </div>
            <p className="mb-6 mt-0 text-sm text-[#6e6e73]">Access your settlement console.</p>

            <form onSubmit={handleSubmit} className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="email">Work email</Label>
                <Input
                  id="email"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  autoComplete="username"
                  placeholder="you@company.com"
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="password">Password</Label>
                  <span className="cursor-default text-[13px]" style={{ color: SF_GREEN }}>Forgot?</span>
                </div>
                <Input
                  id="password"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete="current-password"
                  placeholder="••••••••"
                  required
                />
              </div>
              <label className="flex cursor-pointer select-none items-center gap-2.5 text-[13px] text-[#424245]">
                <input type="checkbox" defaultChecked className="h-[15px] w-[15px]" style={{ accentColor: SF_GREEN }} />
                Keep me signed in on this device
              </label>

              {error && (
                <p className="rounded-md bg-muted px-3 py-2 text-sm text-foreground">{error}</p>
              )}

              <Button type="submit" className="w-full" disabled={isSubmitting}>
                {isSubmitting ? "Signing in..." : "Sign in"}
              </Button>
            </form>

            <div className="my-5 flex items-center gap-3">
              <div className="h-px flex-1 bg-[#e3e3e8]" />
              <span className="text-xs text-[#9a9aa0]">OR USE A DEMO ACCOUNT</span>
              <div className="h-px flex-1 bg-[#e3e3e8]" />
            </div>

            <div className="grid grid-cols-2 gap-2">
              {DEMO_ACCOUNTS.map((account) => (
                <Button
                  key={account.email}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-auto whitespace-normal py-1.5 text-left leading-tight"
                  onClick={() => {
                    setEmail(account.email);
                    setPassword("demo1234");
                  }}
                >
                  {account.label}
                </Button>
              ))}
            </div>

            <p className="mb-0 mt-5 text-center text-[13px] text-[#6e6e73]">
              New to SettleFreight? <span className="cursor-default font-medium" style={{ color: SF_GREEN }}>Request access</span>
            </p>
          </div>
          <p className="mt-4 text-center text-xs text-[#9a9aa0]">Protected by 256-bit encryption · SOC 2 Type II</p>
        </section>
      </div>
    </main>
  );
}

export default function AuthGate({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checking, setChecking] = useState(true);
  const [inboxCount, setInboxCount] = useState(0);
  // The intro loader is a fresh-page-load splash only — suppress it when we
  // return to the login screen from an in-app logout or a session-expiry bounce.
  const [introConsumed, setIntroConsumed] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    // The dashboard ("/") already fetches the inbox via /bootstrap and renders its
    // own notifications bell, so fetching it here too would duplicate the request.
    // On every other route this badge is the only inbox indicator, so fetch it there.
    if (!user || pathname === "/") {
      setInboxCount(0);
      return;
    }
    let active = true;
    fetchInbox()
      .then((items) => active && setInboxCount(items.length))
      .catch(() => active && setInboxCount(0));
    return () => {
      active = false;
    };
  }, [user, pathname]);

  useEffect(() => {
    if (getToken()) {
      setUser(getStoredUser());
      // Refresh from the server so permissions/roles are current even for
      // sessions created before fields like permissions existed.
      fetchMe()
        .then(setUser)
        .catch(() => {
          /* 401 is handled via the unauthorized event; other errors keep cached user */
        });
    }
    setChecking(false);

    // Once per page load: a 401 bounce to the login screen shouldn't be silent.
    let expiryNotified = false;
    function handleUnauthorized() {
      if (!expiryNotified) {
        expiryNotified = true;
        toast.info("Your session expired — please sign in again.");
      }
      setUser(null);
      setIntroConsumed(true);
    }
    window.addEventListener(UNAUTHORIZED_EVENT, handleUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, handleUnauthorized);
  }, []);

  function handleLogout() {
    clearAuth();
    setUser(null);
    setIntroConsumed(true);
  }

  if (checking) {
    return <main className="min-h-screen bg-background" />;
  }

  if (!user) {
    return <LoginScreen onAuthenticated={setUser} playIntro={!introConsumed} />;
  }

  return (
    <div className="min-h-screen bg-muted/30">
      <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b bg-zinc-950 px-4 py-2.5 text-zinc-50 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">{user.orgName}</span>
          <Badge variant="secondary" className="capitalize">
            {user.orgType}
          </Badge>
          <nav data-coach="app-nav" className="ml-2 flex items-center gap-1 text-sm">
            <Link
              className="flex items-center gap-1.5 rounded-md px-2.5 py-1 text-zinc-300 hover:bg-white/10 hover:text-white"
              href="/"
            >
              Dashboard
              {inboxCount > 0 && (
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-zinc-50 px-1.5 text-xs font-semibold text-zinc-950">
                  {inboxCount}
                </span>
              )}
            </Link>
            <Link className="rounded-md px-2.5 py-1 text-zinc-300 hover:bg-white/10 hover:text-white" href="/claims">
              Claims
            </Link>
            <Link className="rounded-md px-2.5 py-1 text-zinc-300 hover:bg-white/10 hover:text-white" href="/driver">
              Driver
            </Link>
            <Link className="rounded-md px-2.5 py-1 text-zinc-300 hover:bg-white/10 hover:text-white" href="/customer">
              Customer
            </Link>
          </nav>
        </div>
        <div className="flex items-center gap-3 text-sm">
          <CoachLauncher user={user} />
          <span className="text-zinc-300">
            {user.name} · <span className="capitalize">{user.role.replace(/_/g, " ")}</span>
          </span>
          <Button size="sm" variant="secondary" onClick={handleLogout}>
            Log out
          </Button>
        </div>
      </header>
      {children}
    </div>
  );
}
