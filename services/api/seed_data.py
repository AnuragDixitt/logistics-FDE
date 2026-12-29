"""Seed organisations, users, and demo trips. Pure data built from models +
time helpers; consumed by init_db in main.py.
"""

try:
    from .models import *  # noqa: F401,F403  (Organization, Trip, ComplianceAlert, ...)
    from .util import (  # noqa: F401
        iso_days_ago,
        iso_days_from_now,
        iso_hours_from_now,
        iso_minutes_ago,
    )
except ImportError:  # pragma: no cover - top-level vs package import
    from models import *  # noqa: F401,F403
    from util import (  # noqa: F401
        iso_days_ago,
        iso_days_from_now,
        iso_hours_from_now,
        iso_minutes_ago,
    )


ORG_TRANSPORTER = "ORG-SHARMA"
ORG_SHIPPER_APEX = "ORG-APEX"
ORG_SHIPPER_VEDA = "ORG-VEDA"
ORG_WAREHOUSE = "ORG-PUNE-WH"

SEED_ORGS = [
    Organization(id=ORG_TRANSPORTER, name="Sharma Transport Co", type="transporter"),
    Organization(id=ORG_SHIPPER_APEX, name="Apex Auto Components", type="shipper"),
    Organization(id=ORG_SHIPPER_VEDA, name="Veda Retail DC", type="shipper"),
    Organization(id=ORG_WAREHOUSE, name="Pune Consignee Warehouse", type="warehouse"),
]

# Demo users. All share the same password so the pilot can be explored from each
# party's perspective. Change these before any real deployment.
SEED_PASSWORD = "demo1234"
SEED_USERS = [
    {"id": "usr-ops", "org_id": ORG_TRANSPORTER, "name": "Fleet Desk", "email": "ops@sharma.test", "role": "admin"},
    {"id": "usr-finance", "org_id": ORG_TRANSPORTER, "name": "Anita Rao", "email": "finance@sharma.test", "role": "finance"},
    {"id": "usr-driver", "org_id": ORG_TRANSPORTER, "name": "Ramesh Kumar", "email": "driver@sharma.test", "role": "driver"},
    {"id": "usr-apex", "org_id": ORG_SHIPPER_APEX, "name": "Priya Nair", "email": "logistics@apex.test", "role": "logistics_manager"},
    {"id": "usr-gate", "org_id": ORG_WAREHOUSE, "name": "Gate Supervisor", "email": "gate@warehouse.test", "role": "gate_supervisor"},
]

# Which organisations are party to each seed trip (transporter, shipper, warehouse).
SEED_TRIP_PARTIES = {
    "TRP-4821": (ORG_TRANSPORTER, ORG_SHIPPER_APEX, ORG_WAREHOUSE),
    "TRP-4816": (ORG_TRANSPORTER, ORG_SHIPPER_VEDA, None),
}


COMPLIANCE_ALERTS = [
    ComplianceAlert(
        id="cmp-rj14-fitness",
        truck="RJ14 QB 4410",
        item="Fitness certificate",
        due_at=iso_days_from_now(4),
        severity="High",
    ),
    ComplianceAlert(
        id="cmp-mh04-insurance",
        truck="MH04 JK 3380",
        item="Insurance renewal",
        due_at=iso_days_from_now(12),
        severity="Medium",
    ),
    ComplianceAlert(
        id="cmp-hr55-puc",
        truck="HR55 AT 9182",
        item="PUC check",
        due_at=iso_days_from_now(21),
        severity="Low",
    ),
]

# Seeded gate-in/gate-out waiting windows, keyed by trip id. A None end means
# the waiting clock is still running. waiting_minutes is derived from these.
SEED_WAITING: dict[str, list[tuple[str, str | None]]] = {
    "TRP-4821": [(iso_minutes_ago(260), None)],
    "TRP-4816": [(iso_minutes_ago(300), iso_minutes_ago(190))],
}


SEED_TRIPS = [
    Trip(
        id="TRP-4821",
        route="Delhi -> Pune",
        truck="HR55 AT 9182",
        driver="Ramesh Kumar",
        phone="+91 98765 11820",
        customer="Apex Auto Components",
        status="At unloading",
        eta=iso_hours_from_now(4),
        pod="Pending",
        invoice="Not raised",
        value=82400,
        expenses=63800,
        risk="POD risk",
        next_action="Capture signed POD and confirm waiting charges with warehouse gate.",
        events=[
            TripEvent(
                id="evt-4821-1",
                label="Trip dispatched",
                detail="Vehicle assigned and LR shared with driver.",
                actor="Dispatcher",
                occurred_at=iso_minutes_ago(360),
            ),
            TripEvent(
                id="evt-4821-2",
                label="At unloading",
                detail="Driver reached consignee gate; waiting clock is running.",
                actor="Driver",
                occurred_at=iso_minutes_ago(260),
            ),
        ],
        documents=[
            TripDocument(id="doc-4821-lr", name="LR / Bilty", status="Verified"),
            TripDocument(id="doc-4821-eway", name="E-way bill", status="Verified"),
            TripDocument(id="doc-4821-pod", name="POD", status="Missing"),
            TripDocument(id="doc-4821-invoice", name="Invoice", status="Missing"),
            TripDocument(id="doc-4821-waiting", name="Waiting proof", status="Uploaded"),
        ],
    ),
    Trip(
        id="TRP-4816",
        route="Chennai -> Hosur",
        truck="TN09 CX 7721",
        driver="Muthu Selvan",
        phone="+91 98404 77210",
        customer="Veda Retail DC",
        status="Delivered",
        eta=iso_minutes_ago(90),
        pod="Verified",
        invoice="Approved",
        value=36200,
        expenses=24800,
        invoice_raised_at=iso_days_ago(6),
        delivered_at=iso_minutes_ago(120),
        risk="Clean",
        next_action="Push approved invoice into payment follow-up queue.",
        events=[
            TripEvent(
                id="evt-4816-1",
                label="POD verified",
                detail="Signed POD matched against route and customer.",
                actor="Billing team",
                occurred_at=iso_minutes_ago(1200),
            ),
            TripEvent(
                id="evt-4816-2",
                label="Invoice approved",
                detail="Customer approved invoice for payment cycle.",
                actor="Finance",
                occurred_at=iso_minutes_ago(180),
            ),
        ],
        documents=[
            TripDocument(id="doc-4816-lr", name="LR / Bilty", status="Verified"),
            TripDocument(id="doc-4816-eway", name="E-way bill", status="Verified"),
            TripDocument(id="doc-4816-pod", name="POD", status="Verified"),
            TripDocument(id="doc-4816-invoice", name="Invoice", status="Uploaded"),
            TripDocument(id="doc-4816-waiting", name="Waiting proof", status="Missing"),
        ],
    ),
]
