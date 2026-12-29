// Guided-tour definitions, one per route. Steps point at `data-coach="…"`
// anchors in the pages. Role differences and not-yet-mounted targets are handled
// generically by the launcher, which filters steps to those whose anchor is
// actually present in the DOM — so e.g. a shipper simply skips the ops-only tabs.

export type CoachStep = {
  element: string;
  popover: {
    title: string;
    description: string;
    side?: "top" | "right" | "bottom" | "left";
    align?: "start" | "center" | "end";
  };
};

export type Tour = { id: string; steps: CoachStep[] };

const anchor = (id: string) => `[data-coach="${id}"]`;

const dashboard: Tour = {
  id: "dashboard",
  steps: [
    {
      element: anchor("app-nav"),
      popover: {
        title: "Move around the app",
        description:
          "The main areas: your Dashboard, Claims, the Driver console and the Customer view. You only ever see trips your organisation is a party to.",
        side: "bottom",
        align: "start"
      }
    },
    {
      element: anchor("bell"),
      popover: {
        title: "Your alerts",
        description:
          "Anything needing attention — overdue payments, open claims, missing PODs — shows up here. Click an alert to jump straight to that trip or claim.",
        side: "bottom",
        align: "end"
      }
    },
    {
      element: anchor("tab-inbox"),
      popover: {
        title: "Start your day here",
        description:
          "The Inbox is exactly what you need to act on right now, with a one-click Open on every item.",
        side: "bottom"
      }
    },
    {
      element: anchor("tab-trips"),
      popover: {
        title: "The settlement pipeline",
        description:
          "Every trip from dispatch to delivery to paid. Pick a trip to see its proof, settlement breakdown, and the actions you can take.",
        side: "bottom"
      }
    },
    {
      element: anchor("tab-overview"),
      popover: {
        title: "Your control tower",
        description:
          "Cash collected vs outstanding vs at-risk, settlement readiness, and on-time delivery at a glance.",
        side: "bottom"
      }
    },
    {
      element: anchor("tab-ledger"),
      popover: {
        title: "Receivables ledger",
        description: "Outstanding, overdue and paid by customer — your payment follow-up cockpit.",
        side: "bottom"
      }
    },
    {
      element: anchor("tab-priority"),
      popover: {
        title: "Priority desk",
        description: "The day's highest-value moves, ranked, plus records that need cleanup.",
        side: "bottom"
      }
    },
    {
      element: anchor("tab-partners"),
      popover: {
        title: "Partner scorecard",
        description: "Which counterparties are reliable and which create friction.",
        side: "bottom"
      }
    },
    {
      element: anchor("create-trip"),
      popover: {
        title: "Add a dispatch",
        description: "Create a new trip here — it enters the pipeline in Loading.",
        side: "bottom",
        align: "end"
      }
    },
    {
      element: anchor("coach-button"),
      popover: {
        title: "Replay anytime",
        description: "Need a refresher later? Hit this to run the tour for any page again.",
        side: "bottom",
        align: "end"
      }
    }
  ]
};

const driverTour: Tour = {
  id: "driver",
  steps: [
    {
      element: anchor("driver-trips"),
      popover: {
        title: "Your assigned trip",
        description:
          "This is your active trip. If you're assigned more than one, you can switch between them — the details below follow the selected trip.",
        side: "bottom"
      }
    },
    {
      element: anchor("driver-facts"),
      popover: {
        title: "Waiting time",
        description:
          "When you report gate-in, the waiting clock starts (it shows ‘running’). It bills your halt at the dock — so always report gate-in and gate-out.",
        side: "bottom"
      }
    },
    {
      element: anchor("driver-map"),
      popover: {
        title: "Your route",
        description:
          "The planned route, plus your live position and trail once you share your location.",
        side: "top"
      }
    },
    {
      element: anchor("driver-proof"),
      popover: {
        title: "Proof checklist",
        description: "Capture each proof (POD, waiting proof…). Status goes Missing → Uploaded → Verified.",
        side: "top"
      }
    },
    {
      element: anchor("driver-actions"),
      popover: {
        title: "Your actions",
        description:
          "Upload the POD photo, report gate-in/out to run the waiting clock, share live location, or call the fleet desk. Tip: gate-in before gate-out, and upload the POD on delivery.",
        side: "top"
      }
    }
  ]
};

const customer: Tour = {
  id: "customer",
  steps: [
    {
      element: anchor("cust-status"),
      popover: {
        title: "Where your shipment is",
        description: "The current status and ETA, updated automatically as the trip progresses.",
        side: "bottom"
      }
    },
    {
      element: anchor("cust-map"),
      popover: {
        title: "Live route",
        description:
          "The vehicle's last shared GPS position — or an estimate from trip status if the driver hasn't shared a fix yet.",
        side: "top"
      }
    },
    {
      element: anchor("cust-facts"),
      popover: {
        title: "Shipment facts",
        description: "Driver, POD, invoice and waiting time at a glance.",
        side: "top"
      }
    },
    {
      element: anchor("cust-milestones"),
      popover: {
        title: "Milestones",
        description: "A live timeline of what's happened on this trip, newest first.",
        side: "top"
      }
    },
    {
      element: anchor("cust-shipments"),
      popover: {
        title: "Your shipments",
        description: "Switch between your open shipments here.",
        side: "top"
      }
    }
  ]
};

const claims: Tour = {
  id: "claims",
  steps: [
    {
      element: anchor("claim-open"),
      popover: {
        title: "Raise a claim",
        description:
          "Disagree on waiting charges, a shortage, damage or a rate? Open a claim instead of arguing over WhatsApp — pick a trip and category, add a subject and a message.",
        side: "bottom"
      }
    },
    {
      element: anchor("claim-list"),
      popover: {
        title: "Your claims",
        description:
          "Each claim and its status live here. Anything left open past 5 days is flagged ‘Stale’ to keep payments moving.",
        side: "right"
      }
    },
    {
      element: anchor("claim-thread"),
      popover: {
        title: "Shared evidence trail",
        description:
          "Both parties add comments and evidence in one thread; status changes are recorded too, so there's a single source of truth.",
        side: "left"
      }
    },
    {
      element: anchor("claim-actions"),
      popover: {
        title: "Who can do what",
        description:
          "The party who RAISED a claim can only withdraw it. The counterparty reviews, then resolves or rejects — and a resolution can post an agreed adjustment into the settlement.",
        side: "top"
      }
    }
  ]
};

const TOURS: Record<string, Tour> = {
  dashboard,
  driver: driverTour,
  customer,
  claims
};

export function tourForPath(pathname: string): Tour | null {
  if (pathname === "/") return TOURS.dashboard;
  if (pathname.startsWith("/driver")) return TOURS.driver;
  if (pathname.startsWith("/customer")) return TOURS.customer;
  if (pathname.startsWith("/claims")) return TOURS.claims;
  return null;
}
