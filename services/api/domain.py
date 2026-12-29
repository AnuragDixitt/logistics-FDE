"""Domain layer: schema + seed (init_db, ensure_column), persistence helpers
(insert_*, row_to_*, get_*/list_*), settlement math, and the build_* read
models. Extracted from main.py; imports models/util/auth/seed_data/db, and
nothing imports it except main (so no import cycle).
"""

from datetime import UTC, datetime, timedelta, timezone  # noqa: F401
from sqlite3 import Connection, Row  # noqa: F401
from typing import Literal  # noqa: F401

from fastapi import HTTPException  # noqa: F401

try:
    from . import db as dbmod
    from .auth import *  # noqa: F401,F403
    from .models import *  # noqa: F401,F403
    from .seed_data import *  # noqa: F401,F403
    from .util import *  # noqa: F401,F403
except ImportError:  # pragma: no cover - top-level vs package import
    import db as dbmod
    from auth import *  # noqa: F401,F403
    from models import *  # noqa: F401,F403
    from seed_data import *  # noqa: F401,F403
    from util import *  # noqa: F401,F403

db = dbmod.db


WAITING_RATE_PER_HOUR = 2500


def trip_is_visible_to(trip: Trip, org_id: str) -> bool:
    return org_id in (trip.transporter_org_id, trip.shipper_org_id, trip.warehouse_org_id)


def ensure_column(connection, table: str, column: str, decl: str) -> None:
    """Add a column if it's missing (idempotent), for in-place schema upgrades."""
    if column not in dbmod.existing_columns(connection, table):
        connection.execute(f"ALTER TABLE {table} ADD COLUMN {column} {decl}")


def insert_trip(
    connection, trip: Trip, created_at: str | None = None, client_op_id: str | None = None
) -> None:
    columns = [
        "id", "route", "truck", "driver", "phone", "customer", "status", "eta", "pod",
        "invoice", "value", "expenses", "invoice_raised_at", "delivered_at", "risk",
        "next_action", "settlement_hold", "transporter_org_id", "shipper_org_id",
        "warehouse_org_id", "created_at",
    ]
    values = [
        trip.id,
        trip.route,
        trip.truck,
        trip.driver,
        trip.phone,
        trip.customer,
        trip.status,
        trip.eta,
        trip.pod,
        trip.invoice,
        trip.value,
        trip.expenses,
        trip.invoice_raised_at,
        trip.delivered_at,
        trip.risk,
        trip.next_action,
        trip.settlement_hold,
        trip.transporter_org_id,
        trip.shipper_org_id,
        trip.warehouse_org_id,
        created_at or utc_now().isoformat(),
    ]
    # Idempotency key (optional): a client-supplied id that makes create safe to retry.
    # Only set on real client creates; seeding leaves it NULL.
    if client_op_id is not None:
        columns.append("client_op_id")
        values.append(client_op_id)
    connection.execute(dbmod.insert_sql("trips", columns), tuple(values))
    for index, event in enumerate(trip.events):
        insert_event(connection, trip.id, event, sort_order=index)
    for index, document in enumerate(trip.documents):
        insert_document(connection, trip.id, document, sort_order=index)


def insert_event(connection, trip_id: str, event: TripEvent, sort_order: int = 0) -> None:
    connection.execute(
        dbmod.insert_sql(
            "trip_events",
            ["id", "trip_id", "label", "detail", "actor", "occurred_at", "sort_order"],
            replace=True,
        ),
        (
            event.id,
            trip_id,
            event.label,
            event.detail,
            event.actor,
            event.occurred_at,
            sort_order,
        ),
    )


def insert_document(connection, trip_id: str, document: TripDocument, sort_order: int = 0) -> None:
    connection.execute(
        dbmod.insert_sql(
            "trip_documents",
            [
                "id", "trip_id", "name", "status", "reference", "note",
                "uploaded_by_org_id", "uploaded_at", "verified_by_org_id", "verified_at",
                "sort_order",
            ],
            replace=True,
        ),
        (
            document.id,
            trip_id,
            document.name,
            document.status,
            document.reference,
            document.note,
            document.uploaded_by_org_id,
            document.uploaded_at,
            document.verified_by_org_id,
            document.verified_at,
            sort_order,
        ),
    )


def insert_payment(connection, trip_id: str, amount: int, org_id: str | None = None, method: str | None = None) -> None:
    """Record one payment received against a trip (supports partial payments)."""
    connection.execute(
        dbmod.insert_sql(
            "payments",
            ["id", "trip_id", "amount", "method", "received_at", "recorded_by_org_id"],
        ),
        (
            f"pay-{trip_id}-{int(utc_now().timestamp() * 1_000_000)}",
            trip_id,
            amount,
            method,
            utc_now().isoformat(),
            org_id,
        ),
    )


def payments_total(connection, trip_id: str) -> int:
    """Total amount received against a trip across all recorded payments."""
    row = connection.execute(
        "SELECT COALESCE(SUM(amount), 0) FROM payments WHERE trip_id = ?",
        (trip_id,),
    ).fetchone()
    return int(row[0] if row else 0)


def insert_trip_location(connection, trip_id: str, location: TripLocation) -> None:
    connection.execute(
        dbmod.insert_sql(
            "trip_locations",
            ["id", "trip_id", "lat", "lng", "recorded_at"],
            replace=True,
        ),
        (location.id, trip_id, location.lat, location.lng, location.recorded_at),
    )


def list_trip_locations(connection, trip_id: str) -> list[TripLocation]:
    """The trip's GPS breadcrumb trail, oldest fix first."""
    rows = connection.execute(
        dbmod.select_sql(
            "trip_locations",
            columns=["id", "lat", "lng", "recorded_at"],
            where_columns=["trip_id"],
            order_by="recorded_at",
        ),
        (trip_id,),
    ).fetchall()
    return [TripLocation(**dict(row)) for row in rows]


def insert_waiting_interval(
    connection: Connection,
    trip_id: str,
    started_at: str,
    ended_at: str | None,
    sort_order: int,
) -> None:
    connection.execute(
        """
        INSERT INTO waiting_intervals (id, trip_id, started_at, ended_at, sort_order)
        VALUES (?, ?, ?, ?, ?)
        """,
        (f"det-{trip_id}-{sort_order}", trip_id, started_at, ended_at, sort_order),
    )


def waiting_state(connection: Connection, trip_id: str) -> tuple[int, bool]:
    """Return (total waiting minutes, is the clock currently running) for a trip."""
    rows = connection.execute(
        "SELECT started_at, ended_at FROM waiting_intervals WHERE trip_id = ? ORDER BY sort_order ASC",
        (trip_id,),
    ).fetchall()
    now = utc_now()
    total_minutes = 0.0
    running = False
    for row in rows:
        start = datetime.fromisoformat(row["started_at"])
        if row["ended_at"] is None:
            running = True
            end = now
        else:
            end = datetime.fromisoformat(row["ended_at"])
        total_minutes += max((end - start).total_seconds() / 60, 0)
    return round(total_minutes), running


def open_waiting(connection: Connection, trip_id: str) -> None:
    running = connection.execute(
        "SELECT 1 FROM waiting_intervals WHERE trip_id = ? AND ended_at IS NULL",
        (trip_id,),
    ).fetchone()
    if running is not None:
        raise HTTPException(status_code=400, detail="Waiting clock is already running")
    sort_order = connection.execute(
        "SELECT COUNT(*) FROM waiting_intervals WHERE trip_id = ?",
        (trip_id,),
    ).fetchone()[0]
    try:
        insert_waiting_interval(connection, trip_id, utc_now().isoformat(), None, sort_order)
    except dbmod.INTEGRITY_ERRORS:
        # The uq_waiting_open_per_trip partial index (or the id collision) means a
        # concurrent waiting_started already opened a clock — treat as already running.
        raise HTTPException(status_code=400, detail="Waiting clock is already running")


def close_waiting(connection: Connection, trip_id: str) -> None:
    row = connection.execute(
        """
        SELECT id FROM waiting_intervals
        WHERE trip_id = ? AND ended_at IS NULL
        ORDER BY sort_order DESC LIMIT 1
        """,
        (trip_id,),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=400, detail="No waiting clock is running")
    connection.execute(
        dbmod.update_sql("waiting_intervals", ["ended_at"], ["id"]),
        (utc_now().isoformat(), row["id"]),
    )


def list_settlement_lines(connection: Connection, trip_id: str) -> list[SettlementLine]:
    rows = connection.execute(
        """
        SELECT id, trip_id, kind, label, amount, source, created_by_org_id, created_at
        FROM settlement_lines
        WHERE trip_id = ?
        ORDER BY sort_order ASC
        """,
        (trip_id,),
    ).fetchall()
    return [SettlementLine(**dict(row)) for row in rows]


def add_settlement_line(
    connection: Connection,
    trip_id: str,
    kind: str,
    label: str,
    amount: int,
    source: str,
    created_by_org_id: str,
) -> SettlementLine:
    # COUNT-based ids collide after a delete (a removed suffix gets reused), so
    # derive the id from a high-resolution timestamp instead.
    sort_order = connection.execute(
        "SELECT COUNT(*) FROM settlement_lines WHERE trip_id = ?", (trip_id,)
    ).fetchone()[0]
    line_id = f"line-{trip_id}-{int(utc_now().timestamp() * 1_000_000)}"
    created_at = utc_now().isoformat()
    connection.execute(
        """
        INSERT INTO settlement_lines (
            id, trip_id, kind, label, amount, source, created_by_org_id, created_at, sort_order
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (line_id, trip_id, kind, label, amount, source, created_by_org_id, created_at, sort_order),
    )
    return SettlementLine(
        id=line_id,
        trip_id=trip_id,
        kind=kind,
        label=label,
        amount=amount,
        source=source,
        created_by_org_id=created_by_org_id,
        created_at=created_at,
    )


def default_documents(trip_id: str) -> list[TripDocument]:
    return [
        TripDocument(id=f"doc-{trip_id}-lr", name="LR / Bilty", status="Missing"),
        TripDocument(id=f"doc-{trip_id}-eway", name="E-way bill", status="Missing"),
        TripDocument(id=f"doc-{trip_id}-pod", name="POD", status="Missing"),
        TripDocument(id=f"doc-{trip_id}-invoice", name="Invoice", status="Missing"),
        TripDocument(id=f"doc-{trip_id}-waiting", name="Waiting proof", status="Missing"),
    ]


REQUIRED_SETTLEMENT_DOCUMENTS = ("LR / Bilty", "E-way bill", "POD")


def compute_readiness(
    documents: list[TripDocument],
    waiting_minutes: int,
    invoice: str,
    open_claims: int,
    settlement_hold: str | None = None,
) -> SettlementReadiness:
    """Whether a trip's proof + commercial trail is complete enough to settle."""
    by_name = {document.name: document for document in documents}
    blockers: list[str] = []
    hard = False

    if settlement_hold:
        blockers.append(f"On hold: {settlement_hold}")
        hard = True

    for required in REQUIRED_SETTLEMENT_DOCUMENTS:
        document = by_name.get(required)
        if document is None or document.status != "Verified":
            blockers.append(f"{required} not verified")
            hard = True

    if waiting_minutes > 0:
        proof = by_name.get("Waiting proof")
        if proof is None or proof.status == "Missing":
            blockers.append("Waiting proof missing")
            hard = True

    if open_claims > 0:
        blockers.append(f"{open_claims} open claim{'s' if open_claims != 1 else ''}")
        hard = True

    if invoice == "Not raised":
        blockers.append("Invoice not raised")
    elif invoice == "Raised":
        blockers.append("Invoice not approved")

    if not blockers:
        return SettlementReadiness(status="Ready")
    return SettlementReadiness(status="Blocked" if hard else "Almost", blockers=blockers)


def count_open_claims(connection: Connection, trip_id: str) -> int:
    return connection.execute(
        """
        SELECT COUNT(*) FROM claims
        WHERE trip_id = ? AND status NOT IN ('Resolved', 'Rejected', 'Withdrawn')
        """,
        (trip_id,),
    ).fetchone()[0]


def row_to_trip(connection, row: Row, org_names: dict[str, str] | None = None) -> Trip:
    if org_names is None:
        org_names = {
            org_row["id"]: org_row["name"]
            for org_row in connection.execute("SELECT id, name FROM organizations").fetchall()
        }
    event_rows = connection.execute(
        """
        SELECT id, label, detail, actor, occurred_at
        FROM trip_events
        WHERE trip_id = ?
        ORDER BY sort_order ASC
        """,
        (row["id"],),
    ).fetchall()
    events = [TripEvent(**dict(event_row)) for event_row in event_rows]
    document_rows = connection.execute(
        """
        SELECT id, name, status, reference, note,
               uploaded_by_org_id, uploaded_at, verified_by_org_id, verified_at,
               file_name, file_mime, file_path
        FROM trip_documents
        WHERE trip_id = ?
        ORDER BY sort_order ASC
        """,
        (row["id"],),
    ).fetchall()
    documents = []
    for document_row in document_rows:
        data = dict(document_row)
        file_path = data.pop("file_path", None)
        file_url = None
        if file_path:
            # The serve route is authenticated + org-scoped (a bearer is required and
            # the trip must be visible to the caller's org), so the URL is a plain,
            # non-secret path — the frontend fetches it with the auth header and the
            # proof pack inlines the bytes instead of linking. No tokenless link to leak.
            file_url = f"/trips/{row['id']}/documents/{data['id']}/file"
        documents.append(TripDocument(**data, has_file=bool(file_path), file_url=file_url))
    waiting_minutes, waiting_running = waiting_state(connection, row["id"])
    settlement_lines = list_settlement_lines(connection, row["id"])
    readiness = compute_readiness(
        documents,
        waiting_minutes,
        row["invoice"],
        count_open_claims(connection, row["id"]),
        settlement_hold=row["settlement_hold"],
    )
    return Trip(
        id=row["id"],
        route=row["route"],
        truck=row["truck"],
        driver=row["driver"],
        phone=row["phone"],
        customer=row["customer"],
        status=row["status"],
        eta=row["eta"],
        pod=row["pod"],
        invoice=row["invoice"],
        value=row["value"],
        expenses=row["expenses"],
        amount_paid=payments_total(connection, row["id"]),
        payment_age_days=compute_payment_age_days(row["invoice"], row["invoice_raised_at"]),
        invoice_raised_at=row["invoice_raised_at"],
        risk=row["risk"],
        waiting_minutes=waiting_minutes,
        waiting_running=waiting_running,
        settlement_lines=settlement_lines,
        readiness=readiness,
        delivered_at=row["delivered_at"],
        settlement_hold=row["settlement_hold"],
        next_action=row["next_action"],
        transporter_org_id=row["transporter_org_id"],
        shipper_org_id=row["shipper_org_id"],
        warehouse_org_id=row["warehouse_org_id"],
        transporter_org_name=org_names.get(row["transporter_org_id"]),
        shipper_org_name=org_names.get(row["shipper_org_id"]),
        warehouse_org_name=org_names.get(row["warehouse_org_id"]),
        last_lat=row["last_lat"],
        last_lng=row["last_lng"],
        last_location_at=row["last_location_at"],
        trail=list_trip_locations(connection, row["id"]),
        events=events,
        documents=documents,
    )


def list_all_trips(viewer_org_id: str | None = None) -> list[Trip]:
    """Return trips, scoped to those the viewer's organisation is a party to.

    Passing ``None`` returns every trip and is only for internal/seed use, never
    for data served to an authenticated user.
    """
    with db() as connection:
        if viewer_org_id is None:
            rows = connection.execute(
                "SELECT * FROM trips ORDER BY created_at DESC, id DESC"
            ).fetchall()
        else:
            rows = connection.execute(
                """
                SELECT * FROM trips
                WHERE transporter_org_id = ? OR shipper_org_id = ? OR warehouse_org_id = ?
                ORDER BY created_at DESC, id DESC
                """,
                (viewer_org_id, viewer_org_id, viewer_org_id),
            ).fetchall()
        org_names = {
            org_row["id"]: org_row["name"]
            for org_row in connection.execute("SELECT id, name FROM organizations").fetchall()
        }
        return [row_to_trip(connection, row, org_names) for row in rows]


def next_trip_id(connection) -> str:
    rows = connection.execute("SELECT id FROM trips WHERE id LIKE 'TRP-%'").fetchall()
    numeric_ids = [
        int(row["id"].replace("TRP-", ""))
        for row in rows
        if row["id"].replace("TRP-", "").isdigit()
    ]
    return f"TRP-{max(numeric_ids, default=5000) + 1}"


def get_trip(connection, trip_id: str) -> Trip:
    row = connection.execute(dbmod.select_sql("trips", where_columns=["id"]), (trip_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Trip not found")
    return row_to_trip(connection, row)


def lock_trip_for_update(connection, trip_id: str) -> None:
    """Serialize concurrent mutations of one trip. On Postgres take a row-level lock
    so read-modify-write actions (payment totals, status flips, the wholesale action
    UPDATE) can't interleave and lose updates / over-collect. On SQLite the
    database-level write lock already serializes writers, so this is a no-op. Must be
    called inside the request transaction, before reading the trip you intend to
    mutate; the lock is held until the transaction commits or rolls back."""
    if dbmod.IS_POSTGRES:
        connection.execute("SELECT 1 FROM trips WHERE id = ? FOR UPDATE", (trip_id,))


def get_visible_trip(connection, trip_id: str, viewer_org_id: str) -> Trip:
    """Load a trip but treat trips the viewer is not a party to as not found."""
    trip = get_trip(connection, trip_id)
    if not trip_is_visible_to(trip, viewer_org_id):
        raise HTTPException(status_code=404, detail="Trip not found")
    return trip


def create_event(label: str, detail: str, actor: str = "Fleet desk") -> TripEvent:
    return TripEvent(
        id=f"evt-{int(utc_now().timestamp() * 1000)}",
        label=label,
        detail=detail,
        actor=actor,
        occurred_at=utc_now().isoformat(),
    )


def calculate_settlement(trip: Trip) -> Settlement:
    waiting_amount = round((trip.waiting_minutes / 60) * WAITING_RATE_PER_HOUR)
    accessorials = [line for line in trip.settlement_lines if line.kind == "accessorial"]
    deductions = [line for line in trip.settlement_lines if line.kind == "deduction"]
    accessorial_total = sum(line.amount for line in accessorials)
    deduction_total = sum(line.amount for line in deductions)
    receivable = trip.value + waiting_amount + accessorial_total - deduction_total
    margin = receivable - trip.expenses
    margin_percent = round((margin / receivable) * 100) if receivable > 0 else 0
    amount_outstanding = max(receivable - trip.amount_paid, 0)
    return Settlement(
        trip_id=trip.id,
        freight_value=trip.value,
        waiting_amount=waiting_amount,
        accessorial_total=accessorial_total,
        deduction_total=deduction_total,
        receivable=receivable,
        expenses=trip.expenses,
        margin=margin,
        margin_percent=margin_percent,
        amount_paid=trip.amount_paid,
        amount_outstanding=amount_outstanding,
        accessorials=accessorials,
        deductions=deductions,
    )


def build_followup(
    trip: Trip,
    reminder_count: int = 0,
    last_reminded_at: str | None = None,
) -> PaymentFollowup:
    settlement = calculate_settlement(trip)
    if trip.payment_age_days > 21:
        priority: Literal["Low", "Medium", "High"] = "High"
    elif trip.invoice in ("Raised", "Approved", "Partially paid"):
        priority = "Medium"
    else:
        priority = "Low"

    if trip.invoice == "Not raised":
        message = f"Raise invoice for {trip.id} after POD verification."
    elif trip.invoice == "Paid":
        message = f"{trip.id} is paid. No follow-up required."
    elif trip.invoice == "Partially paid":
        message = (
            f"Partial payment received for {trip.id}: {trip.customer} still owes "
            f"Rs {settlement.amount_outstanding:,} of Rs {settlement.receivable:,}."
        )
    else:
        message = (
            f"Payment follow-up for {trip.id}: {trip.customer} owes "
            f"Rs {settlement.amount_outstanding:,}."
        )

    return PaymentFollowup(
        trip_id=trip.id,
        customer=trip.customer,
        invoice=trip.invoice,
        amount_due=settlement.amount_outstanding,
        payment_age_days=trip.payment_age_days,
        priority=priority,
        message=message,
        reminder_count=reminder_count,
        last_reminded_at=last_reminded_at,
    )


def prepend_event(connection, trip_id: str, event: TripEvent) -> None:
    connection.execute(
        "UPDATE trip_events SET sort_order = sort_order + 1 WHERE trip_id = ?",
        (trip_id,),
    )
    insert_event(connection, trip_id, event, sort_order=0)


def set_document_file(connection, trip_id: str, name: str, stored) -> None:
    """Attach a stored proof file (storage key + metadata) to a document."""
    connection.execute(
        """
        UPDATE trip_documents
        SET file_path = ?, file_name = ?, file_mime = ?, file_size = ?, file_uploaded_at = ?
        WHERE trip_id = ? AND name = ?
        """,
        (stored.path, stored.name, stored.mime, stored.size, utc_now().isoformat(), trip_id, name),
    )


def get_document_file_ref(connection, trip_id: str, document_id: str):
    """The storage key + mime for one document's file (or None), by document id."""
    return connection.execute(
        "SELECT name, file_path, file_mime, file_name FROM trip_documents WHERE trip_id = ? AND id = ?",
        (trip_id, document_id),
    ).fetchone()


def set_document_state(
    connection,
    trip_id: str,
    name: str,
    status: str,
    org_id: str | None = None,
    reference: str | None = None,
    note: str | None = None,
) -> None:
    """Set a document's status and record who/when for the proof trail.

    COALESCE keeps prior attribution when a caller does not supply new values.
    """
    now = utc_now().isoformat()
    if status == "Uploaded":
        connection.execute(
            """
            UPDATE trip_documents
            SET status = ?, uploaded_by_org_id = COALESCE(?, uploaded_by_org_id),
                uploaded_at = ?, reference = COALESCE(?, reference), note = COALESCE(?, note)
            WHERE trip_id = ? AND name = ?
            """,
            (status, org_id, now, reference, note, trip_id, name),
        )
    elif status == "Verified":
        connection.execute(
            """
            UPDATE trip_documents
            SET status = ?, verified_by_org_id = COALESCE(?, verified_by_org_id), verified_at = ?
            WHERE trip_id = ? AND name = ?
            """,
            (status, org_id, now, trip_id, name),
        )
    else:
        connection.execute(
            dbmod.update_sql("trip_documents", ["status"], ["trip_id", "name"]),
            (status, trip_id, name),
        )




# --- Claims (multi-party evidence + settlement workflow) -------------------

def insert_claim_message(
    connection: Connection,
    claim_id: str,
    kind: str,
    body: str,
    author_user_id: str,
    author_org_id: str,
    created_at: str | None = None,
    sort_order: int | None = None,
) -> None:
    if sort_order is None:
        sort_order = connection.execute(
            "SELECT COUNT(*) FROM claim_messages WHERE claim_id = ?",
            (claim_id,),
        ).fetchone()[0]
    connection.execute(
        """
        INSERT INTO claim_messages (
            id, claim_id, kind, body, author_user_id, author_org_id, created_at, sort_order
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            f"dmsg-{claim_id}-{sort_order}",
            claim_id,
            kind,
            body,
            author_user_id,
            author_org_id,
            created_at or utc_now().isoformat(),
            sort_order,
        ),
    )


def list_claim_messages(connection: Connection, claim_id: str) -> list[ClaimMessage]:
    rows = connection.execute(
        """
        SELECT m.id, m.claim_id, m.kind, m.body, m.author_user_id, m.created_at,
               m.author_org_id, u.name AS author_name, o.name AS author_org_name
        FROM claim_messages m
        JOIN users u ON u.id = m.author_user_id
        JOIN organizations o ON o.id = m.author_org_id
        WHERE m.claim_id = ?
        ORDER BY m.sort_order ASC
        """,
        (claim_id,),
    ).fetchall()
    return [ClaimMessage(**dict(row)) for row in rows]


def row_to_claim(connection: Connection, row: Row, include_messages: bool = False) -> Claim:
    org = connection.execute(
        "SELECT name FROM organizations WHERE id = ?", (row["raised_by_org_id"],)
    ).fetchone()
    user = connection.execute(
        "SELECT name FROM users WHERE id = ?", (row["raised_by_user_id"],)
    ).fetchone()
    trip = connection.execute(
        "SELECT route, customer FROM trips WHERE id = ?", (row["trip_id"],)
    ).fetchone()
    message_count = connection.execute(
        "SELECT COUNT(*) FROM claim_messages WHERE claim_id = ?", (row["id"],)
    ).fetchone()[0]
    return Claim(
        id=row["id"],
        trip_id=row["trip_id"],
        route=trip["route"] if trip else "",
        customer=trip["customer"] if trip else "",
        category=row["category"],
        subject=row["subject"],
        status=row["status"],
        claimed_amount=row["claimed_amount"],
        raised_by_org_id=row["raised_by_org_id"],
        raised_by_org_name=org["name"] if org else "",
        raised_by_user_name=user["name"] if user else "",
        created_at=row["created_at"],
        updated_at=row["updated_at"],
        message_count=message_count,
        messages=list_claim_messages(connection, row["id"]) if include_messages else [],
    )


def list_claims_for_org(connection: Connection, viewer_org_id: str) -> list[Claim]:
    rows = connection.execute(
        """
        SELECT d.* FROM claims d
        JOIN trips t ON t.id = d.trip_id
        WHERE t.transporter_org_id = ? OR t.shipper_org_id = ? OR t.warehouse_org_id = ?
        ORDER BY d.updated_at DESC
        """,
        (viewer_org_id, viewer_org_id, viewer_org_id),
    ).fetchall()
    return [row_to_claim(connection, row) for row in rows]


def list_claims(viewer_org_id: str) -> list[Claim]:
    with db() as connection:
        return list_claims_for_org(connection, viewer_org_id)


def get_visible_claim_row(connection: Connection, claim_id: str, viewer_org_id: str) -> Row:
    row = connection.execute(dbmod.select_sql("claims", where_columns=["id"]), (claim_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Claim not found")
    trip = get_trip(connection, row["trip_id"])
    if not trip_is_visible_to(trip, viewer_org_id):
        raise HTTPException(status_code=404, detail="Claim not found")
    return row


def create_claim(
    connection: Connection,
    trip: Trip,
    user: "CurrentUser",
    category: str,
    subject: str,
    body: str,
    claimed_amount: int | None,
) -> str:
    sequence = connection.execute(
        "SELECT COUNT(*) FROM claims WHERE trip_id = ?", (trip.id,)
    ).fetchone()[0]
    claim_id = f"clm-{trip.id}-{sequence + 1}"
    now = utc_now().isoformat()
    connection.execute(
        """
        INSERT INTO claims (
            id, trip_id, category, subject, status, claimed_amount,
            raised_by_org_id, raised_by_user_id, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, 'Open', ?, ?, ?, ?, ?)
        """,
        (claim_id, trip.id, category, subject, claimed_amount, user.org_id, user.id, now, now),
    )
    insert_claim_message(connection, claim_id, "comment", body, user.id, user.org_id, created_at=now)
    prepend_event(
        connection,
        trip.id,
        create_event(
            "Claim opened",
            f"{user.org_name} opened a {category.lower()} claim: {subject}.",
            actor=user.org_name,
        ),
    )
    return claim_id


def change_claim_status(
    connection: Connection,
    row: Row,
    user: "CurrentUser",
    new_status: str,
    note: str | None,
    adjustment_kind: str | None = None,
    adjustment_amount: int | None = None,
) -> None:
    if row["status"] in CLAIM_TERMINAL_STATUSES:
        raise HTTPException(status_code=400, detail="Claim is already closed")
    if new_status == "Withdrawn":
        if user.org_id != row["raised_by_org_id"]:
            raise HTTPException(
                status_code=403, detail="Only the organisation that raised the claim can withdraw it"
            )
    elif user.org_id == row["raised_by_org_id"]:
        raise HTTPException(
            status_code=403, detail="The raising organisation cannot review or resolve its own claim"
        )

    if adjustment_amount is not None and (new_status != "Resolved" or not adjustment_kind):
        raise HTTPException(
            status_code=400, detail="A settlement adjustment can only be applied when resolving a claim"
        )

    now = utc_now().isoformat()
    # Guarded transition: only flip the status if the claim is still non-terminal at
    # write time. Two concurrent resolves would otherwise both pass the snapshot check
    # above and each apply the settlement adjustment (double deduction). rowcount==0
    # means another transaction closed it first.
    placeholders = ", ".join("?" for _ in CLAIM_TERMINAL_STATUSES)
    guarded = connection.execute(
        f"UPDATE claims SET status = ?, updated_at = ? WHERE id = ? AND status NOT IN ({placeholders})",
        (new_status, now, row["id"], *CLAIM_TERMINAL_STATUSES),
    )
    if guarded.rowcount == 0:
        raise HTTPException(
            status_code=409, detail="This claim was just updated by another party. Reload and retry."
        )
    body = f"Status changed to {new_status}." + (f" {note}" if note else "")

    if new_status == "Resolved" and adjustment_kind and adjustment_amount and adjustment_amount > 0:
        add_settlement_line(
            connection,
            row["trip_id"],
            adjustment_kind,
            f"Agreed from claim: {row['subject']}",
            adjustment_amount,
            "claim",
            user.org_id,
        )
        body += f" Applied a settlement {adjustment_kind} of Rs {adjustment_amount:,}."

    insert_claim_message(connection, row["id"], "status_change", body, user.id, user.org_id, created_at=now)
    label = {
        "Under review": "Claim under review",
        "Resolved": "Claim resolved",
        "Rejected": "Claim rejected",
        "Withdrawn": "Claim withdrawn",
    }.get(new_status, "Claim updated")
    prepend_event(
        connection,
        row["trip_id"],
        create_event(label, f"{user.org_name}: {body}", actor=user.org_name),
    )


def insert_compliance_task(connection, alert: ComplianceAlert) -> None:
    connection.execute(
        dbmod.insert_sql(
            "compliance_tasks",
            ["id", "truck", "item", "due_at", "severity", "status"],
            replace=True,
        ),
        (alert.id, alert.truck, alert.item, alert.due_at, alert.severity, alert.status),
    )



def vehicle_compliance() -> list[ComplianceAlert]:
    severity_order = {"High": 0, "Medium": 1, "Low": 2}
    status_order = {"Open": 0, "In progress": 1, "Resolved": 2}
    with db() as connection:
        rows = connection.execute("SELECT * FROM compliance_tasks").fetchall()
        alerts = [ComplianceAlert(**dict(row)) for row in rows]
    return sorted(
        alerts,
        key=lambda alert: (status_order[alert.status], severity_order[alert.severity]),
    )


# --- Team management: org members + invites ---------------------------------


def list_org_members(org_id: str, current_user_id: str | None = None) -> list[OrgMember]:
    """Every user in an organisation, for the team roster. Admins first, then by name."""
    role_order = {"admin": 0, "finance": 1}
    with db() as connection:
        rows = connection.execute(
            "SELECT id, name, email, role FROM users WHERE org_id = ? ORDER BY name",
            (org_id,),
        ).fetchall()
    members = [
        OrgMember(
            id=row["id"],
            name=row["name"],
            email=row["email"],
            role=row["role"],
            is_self=(row["id"] == current_user_id),
        )
        for row in rows
    ]
    return sorted(members, key=lambda m: (role_order.get(m.role, 2), m.name.lower()))


def row_to_invite(row, *, accept_token: str | None = None) -> OrgInvite:
    """Build an OrgInvite response. ``accept_token`` is supplied ONLY right after
    creation (the one-time token isn't stored), and yields the accept-page path."""
    return OrgInvite(
        id=row["id"],
        email=row["email"],
        role=row["role"],
        status=row["status"],
        invited_by=row["invited_by_name"] or "—",
        created_at=row["created_at"],
        expires_at=row["expires_at"],
        accept_token=accept_token,
        accept_path=(f"/accept-invite?token={accept_token}" if accept_token else None),
    )


_INVITE_WITH_INVITER = """
    SELECT i.id, i.email, i.role, i.status, i.created_at, i.expires_at,
           u.name AS invited_by_name
    FROM org_invites i
    LEFT JOIN users u ON u.id = i.invited_by
    WHERE {where}
"""


def get_invite_with_inviter(connection: Connection, invite_id: str):
    return connection.execute(
        _INVITE_WITH_INVITER.format(where="i.id = ?"), (invite_id,)
    ).fetchone()


def list_pending_invites(org_id: str) -> list[OrgInvite]:
    """Outstanding (pending, unexpired) invites for an org, newest first. Expired-but-
    unaccepted rows are filtered out so the roster only shows links that still work."""
    now = utc_now().isoformat()
    with db() as connection:
        rows = connection.execute(
            _INVITE_WITH_INVITER.format(
                where="i.org_id = ? AND i.status = 'pending' AND i.expires_at > ? "
                "ORDER BY i.created_at DESC"
            ),
            (org_id, now),
        ).fetchall()
    return [row_to_invite(row) for row in rows]


