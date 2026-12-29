"""Database schema creation + initial seed: init_db (CREATE TABLE IF NOT
EXISTS, self-healing ensure_column migrations, and seeding orgs/users/trips/
compliance/claim) and seed_demo_claim. A clean leaf: it consumes the
domain core (insert_*, get_trip, calculate_settlement, ...) and seed_data,
and only main/tests call init_db.
"""

try:
    from .domain import *  # noqa: F401,F403  (core + re-exported models/util/auth/seed_data/db)
except ImportError:  # pragma: no cover - top-level vs package import
    from domain import *  # noqa: F401,F403


def init_db() -> None:
    with db() as connection:
        # One-time rename migration (idempotent). The "dispute"/"detention"
        # vocabulary was renamed to "claim"/"waiting" everywhere, including the
        # schema. Rename any pre-existing tables/columns in place so live data
        # is preserved; on a fresh DB these are no-ops and the CREATE statements
        # below build the new names directly. These old names are the only place
        # the retired words intentionally remain (as migration source).
        dbmod.rename_table(connection, "disputes", "claims")
        dbmod.rename_table(connection, "dispute_messages", "claim_messages")
        dbmod.rename_table(connection, "detention_intervals", "waiting_intervals")
        dbmod.rename_column(connection, "claims", "disputed_amount", "claimed_amount")
        dbmod.rename_column(connection, "claim_messages", "dispute_id", "claim_id")
        if dbmod.table_exists(connection, "settlement_lines"):
            connection.execute(
                "UPDATE settlement_lines SET source = 'claim' WHERE source = 'dispute'"
            )
        # The rename also retired the "Detention" claim category in favour of
        # "Waiting charges". Migrate the stored value so pre-existing rows still
        # validate against the renamed ClaimCategory literal.
        if dbmod.table_exists(connection, "claims"):
            connection.execute(
                "UPDATE claims SET category = 'Waiting charges' WHERE category = 'Detention'"
            )

        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS organizations (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                type TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                org_id TEXT NOT NULL,
                name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (org_id) REFERENCES organizations(id)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS trips (
                id TEXT PRIMARY KEY,
                route TEXT NOT NULL,
                truck TEXT NOT NULL,
                driver TEXT NOT NULL,
                phone TEXT NOT NULL,
                customer TEXT NOT NULL,
                status TEXT NOT NULL,
                eta TEXT,
                pod TEXT NOT NULL,
                invoice TEXT NOT NULL,
                value INTEGER NOT NULL,
                expenses INTEGER NOT NULL,
                invoice_raised_at TEXT,
                delivered_at TEXT,
                risk TEXT NOT NULL,
                next_action TEXT NOT NULL,
                settlement_hold TEXT,
                transporter_org_id TEXT,
                shipper_org_id TEXT,
                warehouse_org_id TEXT,
                last_lat REAL,
                last_lng REAL,
                last_location_at TEXT,
                created_at TEXT NOT NULL
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS waiting_intervals (
                id TEXT PRIMARY KEY,
                trip_id TEXT NOT NULL,
                started_at TEXT NOT NULL,
                ended_at TEXT,
                sort_order INTEGER NOT NULL,
                FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS settlement_lines (
                id TEXT PRIMARY KEY,
                trip_id TEXT NOT NULL,
                kind TEXT NOT NULL,
                label TEXT NOT NULL,
                amount INTEGER NOT NULL,
                source TEXT NOT NULL,
                created_by_org_id TEXT NOT NULL,
                created_at TEXT NOT NULL,
                sort_order INTEGER NOT NULL,
                FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS trip_events (
                id TEXT PRIMARY KEY,
                trip_id TEXT NOT NULL,
                label TEXT NOT NULL,
                detail TEXT NOT NULL,
                actor TEXT NOT NULL,
                occurred_at TEXT NOT NULL,
                sort_order INTEGER NOT NULL,
                FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS trip_locations (
                id TEXT PRIMARY KEY,
                trip_id TEXT NOT NULL,
                lat REAL NOT NULL,
                lng REAL NOT NULL,
                recorded_at TEXT NOT NULL,
                FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS trip_documents (
                id TEXT PRIMARY KEY,
                trip_id TEXT NOT NULL,
                name TEXT NOT NULL,
                status TEXT NOT NULL,
                reference TEXT,
                note TEXT,
                uploaded_by_org_id TEXT,
                uploaded_at TEXT,
                verified_by_org_id TEXT,
                verified_at TEXT,
                sort_order INTEGER NOT NULL,
                FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS payment_followups (
                trip_id TEXT PRIMARY KEY,
                last_reminded_at TEXT,
                reminder_count INTEGER NOT NULL DEFAULT 0,
                FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS compliance_tasks (
                id TEXT PRIMARY KEY,
                truck TEXT NOT NULL,
                item TEXT NOT NULL,
                due_at TEXT NOT NULL,
                severity TEXT NOT NULL,
                status TEXT NOT NULL
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS claims (
                id TEXT PRIMARY KEY,
                trip_id TEXT NOT NULL,
                category TEXT NOT NULL,
                subject TEXT NOT NULL,
                status TEXT NOT NULL,
                claimed_amount INTEGER,
                raised_by_org_id TEXT NOT NULL,
                raised_by_user_id TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS claim_messages (
                id TEXT PRIMARY KEY,
                claim_id TEXT NOT NULL,
                kind TEXT NOT NULL,
                body TEXT NOT NULL,
                author_user_id TEXT NOT NULL,
                author_org_id TEXT NOT NULL,
                created_at TEXT NOT NULL,
                sort_order INTEGER NOT NULL,
                FOREIGN KEY (claim_id) REFERENCES claims(id) ON DELETE CASCADE
            )
            """
        )

        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS payments (
                id TEXT PRIMARY KEY,
                trip_id TEXT NOT NULL,
                amount INTEGER NOT NULL,
                method TEXT,
                received_at TEXT NOT NULL,
                recorded_by_org_id TEXT,
                FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE
            )
            """
        )

        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS payouts (
                id TEXT PRIMARY KEY,
                trip_id TEXT NOT NULL,
                amount INTEGER NOT NULL,
                status TEXT NOT NULL,
                provider TEXT NOT NULL,
                provider_ref TEXT NOT NULL,
                initiated_by_org_id TEXT NOT NULL,
                created_at TEXT NOT NULL,
                settled_at TEXT,
                FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE
            )
            """
        )

        # Team invites: an org admin invites a teammate by email + role. We store
        # only a SHA-256 hash of the single-use accept token (the raw token is shown
        # to the inviter once, never persisted), so a DB leak can't replay invites.
        # status: 'pending' -> 'accepted' | 'revoked' (or silently expired via expires_at).
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS org_invites (
                id TEXT PRIMARY KEY,
                org_id TEXT NOT NULL,
                email TEXT NOT NULL,
                role TEXT NOT NULL,
                token_hash TEXT NOT NULL,
                status TEXT NOT NULL,
                invited_by TEXT NOT NULL,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                accepted_at TEXT,
                FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE,
                FOREIGN KEY (invited_by) REFERENCES users(id)
            )
            """
        )

        # Self-healing migrations: add columns introduced after a database may
        # have first been created, so an existing dev DB never needs deleting.
        ensure_column(connection, "trips", "last_lat", "REAL")
        ensure_column(connection, "trips", "last_lng", "REAL")
        ensure_column(connection, "trips", "last_location_at", "TEXT")
        ensure_column(connection, "trips", "settlement_hold", "TEXT")
        # Optional client-supplied idempotency key for trip creation, so an offline
        # create that is replayed (or whose response was lost) returns the original
        # trip instead of allocating a duplicate.
        ensure_column(connection, "trips", "client_op_id", "TEXT")
        # Real proof files (POD/e-way/invoice photos) now back each document. The
        # bytes live in Supabase Storage / the local uploads/ fallback; only the
        # storage key + metadata are kept in the row.
        ensure_column(connection, "trip_documents", "file_path", "TEXT")
        ensure_column(connection, "trip_documents", "file_name", "TEXT")
        ensure_column(connection, "trip_documents", "file_mime", "TEXT")
        ensure_column(connection, "trip_documents", "file_size", "INTEGER")
        ensure_column(connection, "trip_documents", "file_uploaded_at", "TEXT")
        # Per-account record of which onboarding tours a user has completed
        # (JSON array), so the coach doesn't re-show across browsers/devices.
        ensure_column(connection, "users", "coach_seen", "TEXT")
        # "NCR" is a region, not a city, and geocodes ambiguously on the map;
        # correct the seed lane in place so existing dev DBs need no reseed.
        connection.execute("UPDATE trips SET route = 'Delhi -> Pune' WHERE route = 'NCR -> Pune'")

        # Indexes on the foreign keys every per-trip / per-claim sub-query filters
        # by. Without these, each `WHERE trip_id = ?` lookup (events, documents,
        # waiting, settlement lines, payments, locations, claims) is a sequential
        # scan that grows linearly with the table. `IF NOT EXISTS` is supported by
        # both SQLite and Postgres, so this is idempotent on every startup.
        for index_name, table, column in (
            ("idx_trip_events_trip_id", "trip_events", "trip_id"),
            ("idx_trip_documents_trip_id", "trip_documents", "trip_id"),
            ("idx_waiting_intervals_trip_id", "waiting_intervals", "trip_id"),
            ("idx_settlement_lines_trip_id", "settlement_lines", "trip_id"),
            ("idx_trip_locations_trip_id", "trip_locations", "trip_id"),
            ("idx_payments_trip_id", "payments", "trip_id"),
            ("idx_payouts_trip_id", "payouts", "trip_id"),
            ("idx_claims_trip_id", "claims", "trip_id"),
            ("idx_claim_messages_claim_id", "claim_messages", "claim_id"),
            ("idx_org_invites_org_id", "org_invites", "org_id"),
            ("idx_org_invites_token_hash", "org_invites", "token_hash"),
        ):
            connection.execute(
                f"CREATE INDEX IF NOT EXISTS {index_name} ON {table}({column})"
            )

        # Partial UNIQUE indexes that enforce business invariants atomically, so a
        # concurrent double-action fails at the DB rather than racing past a
        # check-then-insert: at most one OPEN waiting interval per trip, and at most
        # one Processing payout per trip. Partial indexes work on both SQLite and
        # Postgres.
        #
        # First de-duplicate any rows that already violate these invariants (a live
        # DB may have accumulated them via the very race these indexes close), so the
        # CREATE UNIQUE INDEX can't fail validation and abort startup. Both cleanups
        # keep the most recent row and retire the older duplicates; on a fresh/seeded
        # DB they are no-ops.
        connection.execute(
            """
            UPDATE waiting_intervals
            SET ended_at = started_at
            WHERE ended_at IS NULL
              AND sort_order < (
                SELECT MAX(w2.sort_order) FROM waiting_intervals w2
                WHERE w2.trip_id = waiting_intervals.trip_id AND w2.ended_at IS NULL
              )
            """
        )
        connection.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_waiting_open_per_trip "
            "ON waiting_intervals(trip_id) WHERE ended_at IS NULL"
        )
        connection.execute(
            """
            UPDATE payouts
            SET status = 'Failed'
            WHERE status = 'Processing'
              AND created_at < (
                SELECT MAX(p2.created_at) FROM payouts p2
                WHERE p2.trip_id = payouts.trip_id AND p2.status = 'Processing'
              )
            """
        )
        connection.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_payout_processing_per_trip "
            "ON payouts(trip_id) WHERE status = 'Processing'"
        )
        # Enforce one trip per client idempotency key, so a replayed create collides
        # at the DB (caught and resolved to the original trip) instead of duplicating.
        connection.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_trips_client_op_id "
            "ON trips(client_op_id) WHERE client_op_id IS NOT NULL"
        )
        # At most one OUTSTANDING invite per (org, email), so re-inviting the same
        # person doesn't pile up live tokens. Accepted/revoked rows don't count, so a
        # past member can be re-invited after leaving. Partial index → SQLite + Postgres.
        connection.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_invite_pending_per_email "
            "ON org_invites(org_id, email) WHERE status = 'pending'"
        )

        # Persist the schema before seeding so a seeding error (e.g. against a
        # stale database from an earlier schema) can never roll back the tables
        # and leave an empty database behind.
        connection.commit()

        # Serialize the seeding block across concurrently-starting instances. Each
        # seed step is a COUNT==0 check then fixed-id INSERTs; without this, two
        # empty-DB boots can both pass the check and the second's INSERT hits a
        # unique violation that aborts its startup transaction. A transaction-scoped
        # Postgres advisory lock makes later starters wait, then see the committed
        # seed and skip. SQLite already serializes writers, so it's a no-op there.
        # Released automatically when this transaction commits at the with-block exit.
        if dbmod.IS_POSTGRES:
            connection.execute("SELECT pg_advisory_xact_lock(?)", (4_021_968,))

        org_count = connection.execute("SELECT COUNT(*) FROM organizations").fetchone()[0]
        if org_count == 0:
            for org in SEED_ORGS:
                connection.execute(
                    "INSERT INTO organizations (id, name, type, created_at) VALUES (?, ?, ?, ?)",
                    (org.id, org.name, org.type, utc_now().isoformat()),
                )

        user_count = connection.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        if user_count == 0:
            for user in SEED_USERS:
                connection.execute(
                    """
                    INSERT INTO users (id, org_id, name, email, password_hash, role, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        user["id"],
                        user["org_id"],
                        user["name"],
                        user["email"],
                        hash_password(SEED_PASSWORD),
                        user["role"],
                        utc_now().isoformat(),
                    ),
                )

        trip_count = connection.execute("SELECT COUNT(*) FROM trips").fetchone()[0]
        if trip_count == 0:
            for index, trip in enumerate(SEED_TRIPS):
                transporter, shipper, warehouse = SEED_TRIP_PARTIES.get(trip.id, (None, None, None))
                trip.transporter_org_id = transporter
                trip.shipper_org_id = shipper
                trip.warehouse_org_id = warehouse
                # Delivered trips were dispatched well before delivery so cycle time is positive.
                created_at = iso_minutes_ago(700) if trip.delivered_at else iso_minutes_ago(
                    (len(SEED_TRIPS) - index) * 30
                )
                insert_trip(connection, trip, created_at=created_at)
            for trip_id, intervals in SEED_WAITING.items():
                for order, (started_at, ended_at) in enumerate(intervals):
                    insert_waiting_interval(connection, trip_id, started_at, ended_at, order)

        document_count = connection.execute("SELECT COUNT(*) FROM trip_documents").fetchone()[0]
        if document_count == 0:
            rows = connection.execute("SELECT id FROM trips").fetchall()
            seed_by_id = {trip.id: trip for trip in SEED_TRIPS}
            for row in rows:
                documents = seed_by_id.get(row["id"]).documents if row["id"] in seed_by_id else default_documents(row["id"])
                for index, document in enumerate(documents):
                    insert_document(connection, row["id"], document, sort_order=index)

        compliance_count = connection.execute("SELECT COUNT(*) FROM compliance_tasks").fetchone()[0]
        if compliance_count == 0:
            for alert in COMPLIANCE_ALERTS:
                insert_compliance_task(connection, alert)

        claim_count = connection.execute("SELECT COUNT(*) FROM claims").fetchone()[0]
        seed_trip_exists = connection.execute(
            "SELECT 1 FROM trips WHERE id = 'TRP-4821'"
        ).fetchone()
        if claim_count == 0 and seed_trip_exists is not None:
            seed_demo_claim(connection)




def seed_demo_claim(connection: Connection) -> None:
    trip = get_trip(connection, "TRP-4821")
    waiting_amount = calculate_settlement(trip).waiting_amount
    claim_id = "clm-TRP-4821-1"
    opened_at = iso_minutes_ago(180)
    connection.execute(
        """
        INSERT INTO claims (
            id, trip_id, category, subject, status, claimed_amount,
            raised_by_org_id, raised_by_user_id, created_at, updated_at
        )
        VALUES (?, 'TRP-4821', 'Waiting charges', 'Waiting hours look higher than agreed',
                'Under review', ?, ?, 'usr-apex', ?, ?)
        """,
        (claim_id, waiting_amount, ORG_SHIPPER_APEX, opened_at, iso_minutes_ago(90)),
    )
    insert_claim_message(
        connection,
        claim_id,
        "comment",
        "Our gate log shows the truck left earlier than the recorded waiting window. "
        "Please share the gate-out timestamp before we approve this charge.",
        "usr-apex",
        ORG_SHIPPER_APEX,
        created_at=opened_at,
        sort_order=0,
    )
    insert_claim_message(
        connection,
        claim_id,
        "comment",
        "Waiting clock is still open pending gate-out confirmation. Attaching the warehouse "
        "gate-in record (14:20) and will share gate-out once the consignee confirms.",
        "usr-ops",
        ORG_TRANSPORTER,
        created_at=iso_minutes_ago(120),
        sort_order=1,
    )
    insert_claim_message(
        connection,
        claim_id,
        "status_change",
        "Status changed to Under review.",
        "usr-ops",
        ORG_TRANSPORTER,
        created_at=iso_minutes_ago(90),
        sort_order=2,
    )




