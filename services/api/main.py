from datetime import UTC, datetime, timedelta, timezone
from io import StringIO
from sqlite3 import Connection, Row
from typing import Literal
import base64
import csv
import hashlib
import html
import json
import os
import time
from collections import defaultdict, deque

import bcrypt
import jwt
from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, RedirectResponse, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel

# Works whether this module is imported as the package submodule
# ``services.api.main`` (uvicorn from the repo root, tests) or as a top-level
# ``main`` module (uvicorn run from inside services/api/).
try:
    from . import ocr
    from . import storage
    from . import db as dbmod
except ImportError:  # pragma: no cover - depends on how uvicorn is launched
    import ocr
    import storage
    import db as dbmod


# Connection factory + SQLite path now live in db.py (dual SQLite/Postgres).
db = dbmod.db


# Time/format helpers live in util.py (extracted to keep main.py manageable).
try:
    from .util import *  # noqa: F401,F403
except ImportError:  # pragma: no cover - top-level vs package import
    from util import *  # noqa: F401,F403

app = FastAPI(title="SettleFreight API", version="0.1.0")

# Per-client sliding-window rate limit. A safety net against runaway clients /
# accidental request loops; tuned high enough never to bother normal use. Tune
# via SETTLEFREIGHT_RATE_LIMIT (requests) and SETTLEFREIGHT_RATE_WINDOW (seconds).
RATE_LIMIT_MAX = int(os.environ.get("SETTLEFREIGHT_RATE_LIMIT", "300"))
RATE_LIMIT_WINDOW = float(os.environ.get("SETTLEFREIGHT_RATE_WINDOW", "10"))
_rate_buckets: dict[str, deque] = defaultdict(deque)


# Registered before CORS so CORS stays the OUTERMOST middleware and a 429 still
# carries the CORS headers the browser needs.
@app.middleware("http")
async def rate_limit(request, call_next):
    client = request.client.host if request.client else "unknown"
    now = time.monotonic()
    # Evict empty buckets so the dict can't grow unbounded with one-off / rotating
    # source IPs (a slow memory-growth vector). Only sweep once it's grown, to keep
    # the common path cheap.
    if len(_rate_buckets) > 1024:
        for stale_ip in [ip for ip, b in _rate_buckets.items() if not b]:
            del _rate_buckets[stale_ip]
    bucket = _rate_buckets[client]
    while bucket and now - bucket[0] > RATE_LIMIT_WINDOW:
        bucket.popleft()
    if len(bucket) >= RATE_LIMIT_MAX:
        retry_after = max(1, int(RATE_LIMIT_WINDOW - (now - bucket[0])))
        return JSONResponse(
            status_code=429,
            content={"detail": "Too many requests — slow down."},
            headers={"Retry-After": str(retry_after)},
        )
    bucket.append(now)
    return await call_next(request)


# --- HTTP caching of derived read-models ------------------------------------
# Every GET read-model here is org-scoped and recomputed per request (CLAUDE.md:
# "Everything else is derived per-request"), so a re-poll within a few seconds
# rebuilds identical data. We attach a content-hash ETag + a short `private`
# max-age to those responses: a conditional re-poll (If-None-Match) gets a cheap
# 304, and because every response is `private` with `Vary: Authorization`, a shared
# proxy can never serve one org's read-model to another. This does NOT memoize
# server compute (the frontend cache de-dupes the round-trips); it makes re-polls
# bandwidth-free and lets browsers revalidate. Identity/auth, proof files, CSV
# exports and per-entity "must be fresh" endpoints are marked `no-store` instead.

# Exact GET path -> max-age (seconds) for the cacheable derived read-models.
CACHEABLE_GET_MAX_AGE = {
    "/bootstrap": 15,
    "/trips": 10,
    "/claims": 15,
    "/inbox": 10,
    "/activity": 10,
    "/work-queue": 15,
    "/summary": 20,
    "/operations/health": 20,
    "/reports/operations-summary": 20,
    "/reports/profitability": 30,
    "/reports/ledger": 30,
    "/reports/lane-sla": 60,
    "/reports/counterparties": 30,
    "/insights/recommendations": 30,
    "/documents/exceptions": 20,
    "/data-quality/issues": 20,
    "/payments/followups": 15,
    "/orgs/counterparties": 300,
    "/org/members": 60,
    "/org/invites": 30,
}

# GET responses that must never be cached: identity/permissions (RBAC must take
# effect immediately), sensitive proof bytes, point-in-time CSV exports, and
# real-time finance state.
_NO_STORE_PREFIXES = ("/auth/me", "/health")
_NO_STORE_SUFFIXES = (".csv", "/proof-pack", "/file", "/payouts", "/settlement")


def cache_policy_for(path: str) -> tuple[str | None, int | None]:
    """('cacheable', max_age) | ('no-store', None) | (None, None) for a GET path."""
    if path in CACHEABLE_GET_MAX_AGE:
        return "cacheable", CACHEABLE_GET_MAX_AGE[path]
    if path.startswith(_NO_STORE_PREFIXES) or path.endswith(_NO_STORE_SUFFIXES):
        return "no-store", None
    return None, None


@app.middleware("http")
async def cache_headers(request: Request, call_next):
    response = await call_next(request)
    if request.method != "GET":
        return response
    kind, max_age = cache_policy_for(request.url.path)
    if kind is None:
        return response
    if kind == "no-store":
        response.headers["Cache-Control"] = "private, no-store"
        return response
    # Cacheable read-model: only 200s carry an ETag; everything else passes through.
    if response.status_code != 200:
        return response
    body = b""
    async for chunk in response.body_iterator:
        body += chunk
    etag = 'W/"' + hashlib.sha256(body).hexdigest()[:32] + '"'
    cache_control = f"private, max-age={max_age}"
    if request.headers.get("if-none-match") == etag:
        # Unchanged since the client last saw it — skip re-sending the body.
        return Response(
            status_code=304,
            headers={"ETag": etag, "Cache-Control": cache_control, "Vary": "Authorization"},
        )
    headers = dict(response.headers)
    headers.pop("content-length", None)  # recomputed from the rebuilt body
    headers["ETag"] = etag
    headers["Cache-Control"] = cache_control
    headers["Vary"] = "Authorization"
    return Response(
        content=body,
        status_code=200,
        headers=headers,
        media_type=response.media_type,
    )


# --- Login-specific throttle -------------------------------------------------
# The global limiter above only caps request VOLUME; it is far too permissive to
# slow online password guessing. This adds a dedicated failed-login lockout keyed
# on (email, client-IP): after a few failures that pair is locked out for an
# exponentially growing cooldown. Keying on email+IP (not email alone) means an
# attacker cannot lock a victim out of their own IP, and a successful login clears
# the counter immediately.
LOGIN_MAX_FAILURES = int(os.environ.get("SETTLEFREIGHT_LOGIN_MAX_FAILURES", "5"))
LOGIN_LOCK_BASE_SECONDS = float(os.environ.get("SETTLEFREIGHT_LOGIN_LOCK_SECONDS", "30"))
LOGIN_LOCK_MAX_SECONDS = 900.0
LOGIN_FAILURE_RESET_SECONDS = 900.0
# Behind a trusted reverse proxy, request.client.host is the proxy; set this so the
# real client IP is read from the leftmost X-Forwarded-For entry. Off by default so
# a spoofable header is never trusted unless the operator opts in.
TRUST_PROXY = os.environ.get("SETTLEFREIGHT_TRUST_PROXY", "").lower() in ("1", "true", "yes")
_login_attempts: dict[str, dict] = {}


def client_ip(request: Request) -> str:
    if TRUST_PROXY:
        forwarded = request.headers.get("x-forwarded-for")
        if forwarded:
            return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def enforce_login_throttle(key: str) -> None:
    """Raise 429 if this (email, IP) is currently locked out from prior failures."""
    now = time.monotonic()
    if len(_login_attempts) > 4096:  # bound memory like the global limiter
        for stale in [k for k, e in _login_attempts.items()
                      if now - e["last"] > LOGIN_FAILURE_RESET_SECONDS and now >= e["lock_until"]]:
            del _login_attempts[stale]
    entry = _login_attempts.get(key)
    if entry and now < entry["lock_until"]:
        retry_after = int(entry["lock_until"] - now) + 1
        raise HTTPException(
            status_code=429,
            detail="Too many failed login attempts. Please wait and try again.",
            headers={"Retry-After": str(retry_after)},
        )


def register_login_failure(key: str) -> None:
    now = time.monotonic()
    entry = _login_attempts.get(key)
    if entry is None or (now - entry["last"] > LOGIN_FAILURE_RESET_SECONDS and now >= entry["lock_until"]):
        entry = {"fails": 0, "lock_until": 0.0, "last": now}
        _login_attempts[key] = entry
    entry["fails"] += 1
    entry["last"] = now
    if entry["fails"] >= LOGIN_MAX_FAILURES:
        over = entry["fails"] - LOGIN_MAX_FAILURES
        entry["lock_until"] = now + min(LOGIN_LOCK_BASE_SECONDS * (2 ** over), LOGIN_LOCK_MAX_SECONDS)


def register_login_success(key: str) -> None:
    _login_attempts.pop(key, None)


app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# Pydantic models + domain types live in models.py (extracted to keep main.py
# manageable). Star-import keeps every existing reference working unchanged.
try:
    from .models import *  # noqa: F401,F403
except ImportError:  # pragma: no cover - top-level vs package import
    from models import *  # noqa: F401,F403


# Seed data lives in seed_data.py (extracted to keep main.py manageable).
try:
    from .seed_data import *  # noqa: F401,F403
except ImportError:  # pragma: no cover - top-level vs package import
    from seed_data import *  # noqa: F401,F403


# Auth + RBAC live in auth.py (extracted to keep main.py manageable).
try:
    from .auth import *  # noqa: F401,F403
except ImportError:  # pragma: no cover - top-level vs package import
    from auth import *  # noqa: F401,F403


# Domain logic + read-model builders live in domain.py / reports.py.
try:
    from .domain import *  # noqa: F401,F403
    from .reports import *  # noqa: F401,F403
    from .schema import *  # noqa: F401,F403  (init_db)
except ImportError:  # pragma: no cover - top-level vs package import
    from domain import *  # noqa: F401,F403
    from reports import *  # noqa: F401,F403
    from schema import *  # noqa: F401,F403


@app.on_event("startup")
def on_startup() -> None:
    init_db()


@app.get("/health")
def health() -> dict[str, str]:
    return {
        "status": "ok",
        "checked_at": utc_now().isoformat(),
        "storage": "postgres" if dbmod.IS_POSTGRES else str(dbmod.DB_PATH),
    }


@app.post("/auth/login", response_model=AuthResponse)
def login(payload: LoginRequest, request: Request) -> AuthResponse:
    email = payload.email.strip().lower()
    throttle_key = f"{email}|{client_ip(request)}"
    enforce_login_throttle(throttle_key)
    with db() as connection:
        user_id = authenticate(connection, email, payload.password)
        if user_id is None:
            register_login_failure(throttle_key)
            raise HTTPException(status_code=401, detail="Invalid email or password")
        register_login_success(throttle_key)
        user = load_current_user(connection, user_id)
    assert user is not None
    return AuthResponse(token=create_access_token(user.id), user=user)


@app.get("/auth/me", response_model=CurrentUser)
def me(user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
    return user


@app.post("/me/coach/{tour_id}", response_model=list[str])
def mark_coach_seen(tour_id: str, user: CurrentUser = Depends(get_current_user)) -> list[str]:
    """Record that this user has completed an onboarding tour, per account, so it
    doesn't re-show on another browser/device. Returns the updated list."""
    with db() as connection:
        row = connection.execute(
            "SELECT coach_seen FROM users WHERE id = ?", (user.id,)
        ).fetchone()
        seen = json.loads(row["coach_seen"]) if row and row["coach_seen"] else []
        if tour_id not in seen:
            seen.append(tour_id)
            connection.execute(
                dbmod.update_sql("users", ["coach_seen"], ["id"]),
                (json.dumps(seen), user.id),
            )
        return seen


# --- Team management: org members + invites ---------------------------------


@app.get("/org/members", response_model=list[OrgMember])
def org_members(user: CurrentUser = Depends(get_current_user)) -> list[OrgMember]:
    """Roster of the caller's own organisation (admins only)."""
    require_capability(user, "org.manage")
    return list_org_members(user.org_id, current_user_id=user.id)


@app.get("/org/invites", response_model=list[OrgInvite])
def org_invites(user: CurrentUser = Depends(get_current_user)) -> list[OrgInvite]:
    """Outstanding invites for the caller's org (admins only). Tokens are never
    re-exposed here — only at creation time."""
    require_capability(user, "org.manage")
    return list_pending_invites(user.org_id)


@app.post("/org/invites", response_model=OrgInvite, status_code=201)
def create_org_invite(
    payload: CreateInviteRequest,
    user: CurrentUser = Depends(get_current_user),
) -> OrgInvite:
    """Invite a teammate to the caller's org by email + role. Returns the one-time
    accept token/path (delivered out-of-band; an email provider drops in here)."""
    require_capability(user, "org.manage")
    email = payload.email.strip().lower()
    if "@" not in email or email.startswith("@") or email.endswith("@"):
        raise HTTPException(status_code=400, detail="A valid email address is required")
    role = payload.role.strip().lower()
    allowed = ASSIGNABLE_ROLES.get(user.org_type, [])
    if role not in allowed:
        raise HTTPException(
            status_code=400,
            detail=f"Role must be one of: {', '.join(allowed)}",
        )
    token = generate_invite_token()
    invite_id = new_id("inv")
    with db() as connection:
        if connection.execute(
            "SELECT 1 FROM users WHERE email = ?", (email,)
        ).fetchone() is not None:
            raise HTTPException(status_code=409, detail="A user with this email already exists")
        # Retire any expired-but-still-pending invite for this email so its dead token
        # can't be redeemed and it frees the one-pending-per-email slot for a fresh one.
        connection.execute(
            "UPDATE org_invites SET status = 'expired' "
            "WHERE org_id = ? AND email = ? AND status = 'pending' AND expires_at <= ?",
            (user.org_id, email, utc_now().isoformat()),
        )
        try:
            connection.execute(
                """
                INSERT INTO org_invites
                    (id, org_id, email, role, token_hash, status, invited_by, created_at, expires_at)
                VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)
                """,
                (
                    invite_id,
                    user.org_id,
                    email,
                    role,
                    hash_token(token),
                    user.id,
                    utc_now().isoformat(),
                    iso_days_from_now(INVITE_TTL_DAYS),
                ),
            )
        except dbmod.INTEGRITY_ERRORS:
            # Partial unique index: one pending invite per (org, email).
            raise HTTPException(
                status_code=409, detail="There is already a pending invite for this email"
            )
        row = get_invite_with_inviter(connection, invite_id)
    return row_to_invite(row, accept_token=token)


@app.post("/org/invites/{invite_id}/revoke", response_model=OrgInvite)
def revoke_org_invite(
    invite_id: str,
    user: CurrentUser = Depends(get_current_user),
) -> OrgInvite:
    """Cancel a pending invite so its token can no longer be redeemed (admins only,
    own org). Guarded UPDATE so a concurrent accept/revoke resolves to exactly one."""
    require_capability(user, "org.manage")
    with db() as connection:
        guarded = connection.execute(
            "UPDATE org_invites SET status = 'revoked' "
            "WHERE id = ? AND org_id = ? AND status = 'pending'",
            (invite_id, user.org_id),
        )
        if guarded.rowcount != 1:
            raise HTTPException(status_code=404, detail="Pending invite not found")
        row = get_invite_with_inviter(connection, invite_id)
    return row_to_invite(row)


@app.post("/auth/accept-invite", response_model=AuthResponse)
def accept_invite(payload: AcceptInviteRequest) -> AuthResponse:
    """Redeem an invite token: create the user in the invited org with the invited
    email + role, then log them in. Public (the invitee has no account yet)."""
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Name is required")
    token_hash = hash_token(payload.token.strip())
    with db() as connection:
        row = connection.execute(
            "SELECT id, org_id, email, role, status, expires_at FROM org_invites "
            "WHERE token_hash = ?",
            (token_hash,),
        ).fetchone()
        if row is None or row["status"] != "pending":
            raise HTTPException(
                status_code=400, detail="This invite link is invalid or has already been used"
            )
        if row["expires_at"] <= utc_now().isoformat():
            raise HTTPException(status_code=400, detail="This invite link has expired")
        now = utc_now().isoformat()
        # Claim the invite atomically: a double-submit (or a race with revoke) can
        # mark it accepted only once, so it can never create two users.
        claimed = connection.execute(
            "UPDATE org_invites SET status = 'accepted', accepted_at = ? "
            "WHERE id = ? AND status = 'pending'",
            (now, row["id"]),
        )
        if claimed.rowcount != 1:
            raise HTTPException(
                status_code=409, detail="This invite link has already been used"
            )
        user_id = new_id("usr")
        try:
            connection.execute(
                """
                INSERT INTO users (id, org_id, name, email, password_hash, role, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    user_id,
                    row["org_id"],
                    name,
                    row["email"],
                    hash_password(payload.password),
                    row["role"],
                    now,
                ),
            )
        except dbmod.INTEGRITY_ERRORS:
            # Someone registered this email between the invite and now; roll back
            # the whole transaction (incl. the 'accepted' flip) by raising.
            raise HTTPException(
                status_code=409, detail="An account already exists for this email"
            )
        user = load_current_user(connection, user_id)
    assert user is not None
    return AuthResponse(token=create_access_token(user.id), user=user)


@app.get("/bootstrap", response_model=BootstrapPayload)
def bootstrap(user: CurrentUser = Depends(get_current_user)) -> BootstrapPayload:
    # The dashboard loads everything here in ONE request. Load the three
    # expensive, org-scoped datasets (trips with their full hydration graph,
    # claims, compliance) exactly ONCE and thread them into every read-model
    # builder, instead of each builder re-opening a connection and re-running
    # list_all_trips. This collapses ~8 redundant trip-graph rebuilds (and the
    # ~17 connections they opened) into a single load. The builders keep their
    # standalone behaviour: called without these args (the per-endpoint routes)
    # they still fetch on their own.
    trips = list_all_trips(user.org_id)
    claims = list_claims(user.org_id)
    # Compliance is scoped to transporters (a non-transporter viewer gets []),
    # matching the bootstrap visibility contract enforced by the test suite. The
    # same gated list is reused by the work-queue / data-quality builders.
    compliance = vehicle_compliance() if user.org_type == "transporter" else []
    return BootstrapPayload(
        trips=trips,
        activity=list_activity(user.org_id),
        work_queue=build_work_queue(
            user.org_id, user.org_type, trips=trips, claims=claims, compliance=compliance
        ),
        compliance=compliance,
        profitability=build_profitability(user.org_id, trips=trips),
        recommendations=build_insights(user.org_id, trips=trips, claims=claims),
        document_exceptions=build_document_exceptions(user.org_id, trips=trips),
        data_quality=build_data_quality_issues(
            user.org_id, user.org_type, trips=trips, compliance=compliance
        ),
        claims=claims,
        operations_health=operations_health(user.org_id, trips=trips),
        operations_summary=build_operations_summary(user.org_id, trips=trips, claims=claims),
        lane_sla=build_lane_sla(user.org_id, trips=trips),
        ledger=build_ledger(user.org_id, trips=trips, claims=claims),
        counterparties=build_counterparty_scorecard(user.org_id, trips=trips, claims=claims),
        inbox=build_inbox(user, trips=trips, claims=claims),
    )


@app.get("/trips", response_model=list[Trip])
def list_trips(user: CurrentUser = Depends(get_current_user)) -> list[Trip]:
    return list_all_trips(user.org_id)


@app.get("/orgs/counterparties", response_model=list[Organization])
def list_counterparty_orgs(user: CurrentUser = Depends(get_current_user)) -> list[Organization]:
    """Shipper and warehouse orgs a trip can be shared with, so the creator can
    assign the parties who should get visibility. Excludes the viewer's own org."""
    with db() as connection:
        rows = connection.execute(
            """
            SELECT id, name, type FROM organizations
            WHERE type IN ('shipper', 'warehouse') AND id != ?
            ORDER BY type, name
            """,
            (user.org_id,),
        ).fetchall()
    return [Organization(id=row["id"], name=row["name"], type=row["type"]) for row in rows]


def resolve_party_org(connection, org_id: str | None, org_type: str) -> str | None:
    """Validate that an assigned party org exists and is of the expected type."""
    if not org_id:
        return None
    row = connection.execute(
        "SELECT id FROM organizations WHERE id = ? AND type = ?",
        (org_id, org_type),
    ).fetchone()
    return row["id"] if row else None


@app.post("/trips", response_model=Trip, status_code=201)
def create_trip(
    payload: CreateTripRequest,
    user: CurrentUser = Depends(get_current_user),
) -> Trip:
    require_capability(user, "trips.create")
    value = max(payload.value, 0)
    expenses = payload.expenses if payload.expenses is not None else round(value * 0.72)

    def existing_for_op() -> Trip | None:
        """Return the trip already created for this client_op_id, if any (idempotency)."""
        if not payload.client_op_id:
            return None
        with db() as connection:
            row = connection.execute(
                "SELECT id FROM trips WHERE client_op_id = ?", (payload.client_op_id,)
            ).fetchone()
            return get_trip(connection, row["id"]) if row is not None else None

    # Idempotent replay (offline-sync retry / lost response): same key -> same trip.
    already = existing_for_op()
    if already is not None:
        return already

    # next_trip_id is a read-max-then-insert, so a concurrent create can grab the same
    # TRP-N. Retry with a FRESH transaction each attempt (on Postgres a failed
    # statement aborts the current transaction, so the retry can't reuse it).
    for _ in range(5):
        try:
            with db() as connection:
                trip_id = next_trip_id(connection)
                # Prefer an explicitly assigned shipper; otherwise fall back to matching
                # a shipper org by the customer name so the right party gets visibility.
                shipper_org_id = resolve_party_org(connection, payload.shipper_org_id, "shipper")
                if shipper_org_id is None and not payload.shipper_org_id:
                    shipper_org = connection.execute(
                        "SELECT id FROM organizations WHERE type = 'shipper' AND name = ?",
                        (payload.customer.strip(),),
                    ).fetchone()
                    shipper_org_id = shipper_org["id"] if shipper_org else None
                warehouse_org_id = resolve_party_org(connection, payload.warehouse_org_id, "warehouse")
                trip = Trip(
                    id=trip_id,
                    route=payload.route,
                    truck=payload.truck,
                    driver=payload.driver,
                    phone=payload.phone,
                    customer=payload.customer,
                    status="Loading",
                    eta=iso_hours_from_now(12),
                    pod="Not due",
                    invoice="Not raised",
                    value=value,
                    expenses=max(expenses, 0),
                    risk="ETA risk",
                    next_action="Confirm loading time and share first ETA with customer.",
                    transporter_org_id=user.org_id,
                    shipper_org_id=shipper_org_id,
                    warehouse_org_id=warehouse_org_id,
                    events=[
                        create_event(
                            "Trip created",
                            "Dispatch record created with vehicle, driver, and freight value.",
                        )
                    ],
                    documents=default_documents(trip_id),
                )
                insert_trip(connection, trip, client_op_id=payload.client_op_id)
                return get_trip(connection, trip.id)
        except dbmod.INTEGRITY_ERRORS:
            # Either the TRP-N id collided (retry with a new id) or a concurrent request
            # with the SAME client_op_id won the unique index — return its trip.
            won = existing_for_op()
            if won is not None:
                return won
            continue
    raise HTTPException(status_code=409, detail="Could not allocate a trip id — please retry.")


@app.post("/trips/{trip_id}/actions", response_model=Trip)
def apply_trip_action(
    trip_id: str,
    payload: TripActionRequest,
    user: CurrentUser = Depends(get_current_user),
) -> Trip:
    require_capability(user, ACTION_CAPABILITY[payload.action])
    with db() as connection:
        # Serialize concurrent actions on this trip (Postgres row lock; SQLite no-op)
        # so payment totals and the wholesale status UPDATE can't race / lose updates.
        lock_trip_for_update(connection, trip_id)
        trip = get_visible_trip(connection, trip_id, user.org_id)

        if payload.action == "pod_uploaded":
            trip.pod = "Uploaded"
            if trip.invoice == "Approved":
                trip.risk = "Clean"
            trip.next_action = "Verify POD stamp and submit invoice."
            event = create_event("POD uploaded", "Driver or fleet desk uploaded POD proof.")
            set_document_state(connection, trip.id, "POD", "Uploaded", user.org_id)
        elif payload.action == "pod_verified":
            trip.pod = "Verified"
            if trip.invoice == "Not raised":
                trip.invoice = "Raised"
                trip.invoice_raised_at = utc_now().isoformat()
            trip.risk = "Payment risk" if trip.payment_age_days > 21 else "Clean"
            trip.next_action = "Follow up for invoice approval and payment date."
            event = create_event(
                "POD verified",
                "POD matched expected trip details and invoice moved ahead.",
            )
            set_document_state(connection, trip.id, "POD", "Verified", user.org_id)
            set_document_state(connection, trip.id, "Invoice", "Uploaded", user.org_id)
        elif payload.action == "payment_received":
            settlement = calculate_settlement(trip)
            # Read the paid-to-date total fresh (not the request-start snapshot) so a
            # retry/second click sees prior payments, then re-SUM AFTER inserting to
            # decide Paid vs Partially-paid — never from the stale in-memory value.
            already_paid = payments_total(connection, trip.id)
            outstanding = max(settlement.receivable - already_paid, 0)
            amount = payload.amount if payload.amount is not None else outstanding
            if amount <= 0:
                raise HTTPException(status_code=400, detail="Payment amount must be greater than zero.")
            if amount > outstanding:
                raise HTTPException(
                    status_code=400,
                    detail=f"Payment exceeds the outstanding balance ({_rs(outstanding)}).",
                )
            insert_payment(connection, trip.id, amount, user.org_id)
            new_total = payments_total(connection, trip.id)
            if new_total >= settlement.receivable:
                trip.invoice = "Paid"
                trip.next_action = "Trip closed. Review lane profitability."
                if trip.pod == "Verified":
                    trip.risk = "Clean"
                event = create_event(
                    "Payment received",
                    f"Final payment of {_rs(amount)} received; {_rs(new_total)} collected in full.",
                )
            else:
                trip.invoice = "Partially paid"
                trip.next_action = (
                    f"Balance of {_rs(settlement.receivable - new_total)} pending. Follow up for the rest."
                )
                event = create_event(
                    "Partial payment received",
                    f"Received {_rs(amount)}; {_rs(new_total)} of {_rs(settlement.receivable)} collected.",
                )
        elif payload.action == "waiting_started":
            open_waiting(connection, trip.id)
            trip.risk = "POD risk"
            trip.next_action = "Waiting clock running. Capture gate-in proof now."
            event = create_event(
                "Waiting started",
                "Gate-in recorded. Waiting clock started for this trip.",
                actor="Driver",
            )
            set_document_state(connection, trip.id, "Waiting proof", "Uploaded", user.org_id)
        elif payload.action == "waiting_ended":
            close_waiting(connection, trip.id)
            trip.next_action = "Attach gate-out proof and confirm waiting charges with warehouse."
            event = create_event(
                "Waiting ended",
                "Gate-out recorded. Waiting clock stopped for this trip.",
                actor="Driver",
            )
        elif payload.action == "location_shared":
            if trip.status == "Loading":
                trip.status = "In transit"
            if trip.risk == "ETA risk":
                trip.risk = "Clean"
            trip.next_action = "Monitor live location and share ETA update with customer."
            if payload.latitude is not None and payload.longitude is not None:
                now_iso = utc_now().isoformat()
                connection.execute(
                    dbmod.update_sql("trips", ["last_lat", "last_lng", "last_location_at"], ["id"]),
                    (payload.latitude, payload.longitude, now_iso, trip.id),
                )
                insert_trip_location(
                    connection,
                    trip.id,
                    TripLocation(
                        id=f"loc-{int(utc_now().timestamp() * 1_000_000)}",
                        lat=payload.latitude,
                        lng=payload.longitude,
                        recorded_at=now_iso,
                    ),
                )
            event = create_event(
                "Live location shared",
                f"{trip.driver} shared a live location checkpoint from mobile.",
                actor="Driver",
            )
        elif payload.action == "mark_delivered":
            trip.status = "Delivered"
            if trip.delivered_at is None:
                trip.delivered_at = utc_now().isoformat()
            trip.next_action = "Capture signed POD and start the settlement trail."
            event = create_event(
                "Delivered",
                f"{trip.driver} marked the consignment delivered at the consignee.",
                actor="Driver",
            )
        elif payload.action == "pod_rejected":
            trip.settlement_hold = "POD rejected"
            trip.pod = "Pending"
            trip.risk = "POD risk"
            trip.next_action = "Customer rejected the delivery. Arrange re-delivery or resolve the POD."
            event = create_event(
                "Delivery rejected",
                f"{user.org_name} flagged the delivery as rejected; settlement is on hold.",
                actor=user.org_name,
            )
        elif payload.action == "damage_hold":
            trip.settlement_hold = "Damage hold"
            trip.risk = "POD risk"
            trip.next_action = "Goods short or damaged. Resolve the claim before settling."
            event = create_event(
                "Damage hold",
                f"{user.org_name} placed the trip on a damage/shortage hold; settlement is blocked.",
                actor=user.org_name,
            )
        elif payload.action == "clear_hold":
            if trip.settlement_hold is None:
                raise HTTPException(status_code=400, detail="This trip is not on hold.")
            cleared = trip.settlement_hold
            trip.settlement_hold = None
            if trip.pod == "Verified":
                trip.risk = "Clean"
            trip.next_action = "Hold cleared. Resume settlement."
            event = create_event(
                "Hold cleared",
                f"{user.org_name} cleared the {cleared} hold; settlement can resume.",
                actor=user.org_name,
            )
        else:
            trip.next_action = "Fleet desk should call the driver and record the update."
            event = create_event(
                "Callback requested",
                f"{trip.driver} requested a fleet desk callback from mobile.",
                actor="Driver",
            )

        connection.execute(
            """
            UPDATE trips
            SET status = ?, pod = ?, invoice = ?, invoice_raised_at = ?, delivered_at = ?,
                risk = ?, next_action = ?, settlement_hold = ?
            WHERE id = ?
            """,
            (
                trip.status,
                trip.pod,
                trip.invoice,
                trip.invoice_raised_at,
                trip.delivered_at,
                trip.risk,
                trip.next_action,
                trip.settlement_hold,
                trip.id,
            ),
        )
        prepend_event(connection, trip.id, event)
        return get_trip(connection, trip.id)


@app.get("/trips/{trip_id}/settlement", response_model=Settlement)
def trip_settlement(
    trip_id: str,
    user: CurrentUser = Depends(get_current_user),
) -> Settlement:
    with db() as connection:
        return calculate_settlement(get_visible_trip(connection, trip_id, user.org_id))


def _rs(amount: int) -> str:
    return f"Rs {amount:,}"


def build_proof_pack_html(
    trip: Trip,
    settlement: Settlement,
    claims: list[Claim],
    org_names: dict[str, str],
    proof_images: dict[str, str] | None = None,
) -> str:
    e = html.escape
    proof_images = proof_images or {}

    def org(org_id: str | None) -> str:
        return e(org_names.get(org_id or "", "—")) if org_id else "—"

    def proof_cell(d: TripDocument) -> str:
        # Image proofs are inlined as base64 data URIs so the proof pack is fully
        # self-contained (no tokenless links to leak; it renders forever, even when
        # saved/printed). Non-image files (e.g. PDF) are noted, viewable in-app.
        data_uri = proof_images.get(d.id)
        if data_uri:
            return f"<td><img src='{data_uri}' alt='{e(d.name)} proof' class='proof-img'></td>"
        if d.has_file:
            return "<td>File attached — view in app</td>"
        return "<td>—</td>"

    rows_docs = "".join(
        f"<tr><td>{e(d.name)}</td><td>{e(d.status)}</td>"
        f"<td>{org(d.uploaded_by_org_id)}{(' · ' + e(humanize_datetime(d.uploaded_at))) if d.uploaded_at else ''}</td>"
        f"<td>{org(d.verified_by_org_id)}{(' · ' + e(humanize_datetime(d.verified_at))) if d.verified_at else ''}</td>"
        f"<td>{e(d.reference or '—')}</td>{proof_cell(d)}</tr>"
        for d in trip.documents
    )

    rows_events = "".join(
        f"<tr><td>{e(humanize_datetime(ev.occurred_at))}</td><td>{e(ev.label)}</td>"
        f"<td>{e(ev.detail)}</td><td>{e(ev.actor)}</td></tr>"
        for ev in reversed(trip.events)
    )

    accessorial_rows = "".join(
        f"<tr><td>+ {e(l.label)}</td><td class='r'>{_rs(l.amount)}</td></tr>" for l in settlement.accessorials
    )
    deduction_rows = "".join(
        f"<tr><td>− {e(l.label)}</td><td class='r'>−{_rs(l.amount)}</td></tr>" for l in settlement.deductions
    )

    claims_html = ""
    for d in claims:
        msgs = "".join(
            f"<div class='msg'><b>{e(m.author_name)}</b> ({e(m.author_org_name)}) "
            f"· {e(humanize_datetime(m.created_at))}<br>{e(m.body)}</div>"
            for m in d.messages
        )
        amount = f" · {_rs(d.claimed_amount)} claimed" if d.claimed_amount is not None else ""
        claims_html += (
            f"<div class='claim'><h3>{e(d.subject)} <span class='tag'>{e(d.status)}</span></h3>"
            f"<p class='muted'>{e(d.category)} · raised by {e(d.raised_by_org_name)}{amount}</p>{msgs}</div>"
        )
    if not claims_html:
        claims_html = "<p class='muted'>No claims raised on this trip.</p>"

    readiness = trip.readiness.status if trip.readiness else "—"

    return f"""<!doctype html>
<html><head><meta charset="utf-8"><title>Proof Pack {e(trip.id)}</title>
<style>
* {{ box-sizing: border-box; }}
body {{ font-family: Arial, Helvetica, sans-serif; color: #18181b; max-width: 820px; margin: 32px auto; padding: 0 24px; }}
h1 {{ font-size: 22px; margin: 0 0 4px; }}
h2 {{ font-size: 15px; text-transform: uppercase; letter-spacing: .04em; color: #71717a; border-bottom: 1px solid #e4e4e7; padding-bottom: 6px; margin: 28px 0 12px; }}
h3 {{ font-size: 14px; margin: 0 0 4px; }}
table {{ width: 100%; border-collapse: collapse; font-size: 13px; }}
th, td {{ text-align: left; padding: 7px 8px; border-bottom: 1px solid #ececf0; vertical-align: top; }}
th {{ color: #71717a; font-weight: 700; }}
td.r, th.r {{ text-align: right; }}
.muted {{ color: #71717a; font-size: 13px; }}
.facts {{ display: grid; grid-template-columns: repeat(2, 1fr); gap: 4px 24px; font-size: 13px; }}
.facts span {{ color: #71717a; }}
.tag {{ font-size: 11px; border: 1px solid #d4d4d8; border-radius: 999px; padding: 2px 8px; color: #52525b; }}
.claim {{ border: 1px solid #e4e4e7; border-radius: 8px; padding: 12px; margin-bottom: 10px; }}
.msg {{ font-size: 13px; border-left: 2px solid #e4e4e7; padding-left: 10px; margin: 8px 0; }}
.total td {{ font-weight: 800; border-top: 2px solid #18181b; }}
.proof-img {{ max-height: 64px; max-width: 120px; border: 1px solid #e4e4e7; border-radius: 6px; display: block; }}
@media print {{ body {{ margin: 0; }} }}
</style></head>
<body>
<h1>Settlement Proof Pack — {e(trip.id)}</h1>
<p class="muted">{e(trip.route)} · generated {e(humanize_datetime(utc_now().isoformat()))}</p>

<h2>Trip</h2>
<div class="facts">
  <div><span>Customer</span><br>{e(trip.customer)}</div>
  <div><span>Truck / Driver</span><br>{e(trip.truck)} · {e(trip.driver)}</div>
  <div><span>Status</span><br>{e(trip.status)}</div>
  <div><span>Settlement readiness</span><br>{e(readiness)}</div>
  <div><span>ETA</span><br>{e(humanize_datetime(trip.eta))}</div>
  <div><span>Delivered</span><br>{e(humanize_datetime(trip.delivered_at))}</div>
  <div><span>Transporter</span><br>{org(trip.transporter_org_id)}</div>
  <div><span>Shipper</span><br>{org(trip.shipper_org_id)}</div>
</div>

<h2>Settlement</h2>
<table>
  <tr><td>Freight value</td><td class="r">{_rs(settlement.freight_value)}</td></tr>
  <tr><td>Waiting charges</td><td class="r">{_rs(settlement.waiting_amount)}</td></tr>
  {accessorial_rows}
  {deduction_rows}
  <tr><td>Receivable</td><td class="r">{_rs(settlement.receivable)}</td></tr>
  <tr><td>Expenses</td><td class="r">{_rs(settlement.expenses)}</td></tr>
  <tr class="total"><td>Margin</td><td class="r">{_rs(settlement.margin)} ({settlement.margin_percent}%)</td></tr>
</table>

<h2>Document proof</h2>
<table>
  <tr><th>Document</th><th>Status</th><th>Uploaded</th><th>Verified</th><th>Reference</th><th>Proof</th></tr>
  {rows_docs}
</table>

<h2>Event timeline</h2>
<table>
  <tr><th>When</th><th>Event</th><th>Detail</th><th>By</th></tr>
  {rows_events}
</table>

<h2>Claims</h2>
{claims_html}

<p class="muted" style="margin-top:32px">Generated by SettleFreight · auditable settlement record.</p>
</body></html>"""


@app.get("/trips/{trip_id}/proof-pack")
def trip_proof_pack(
    trip_id: str,
    user: CurrentUser = Depends(get_current_user),
) -> Response:
    with db() as connection:
        trip = get_visible_trip(connection, trip_id, user.org_id)
        settlement = calculate_settlement(trip)
        claim_rows = connection.execute(
            dbmod.select_sql("claims", where_columns=["trip_id"], order_by="created_at"), (trip_id,)
        ).fetchall()
        claims = [row_to_claim(connection, row, include_messages=True) for row in claim_rows]
        org_names = {
            row["id"]: row["name"]
            for row in connection.execute("SELECT id, name FROM organizations").fetchall()
        }
        # Inline image proofs as base64 so the exported HTML is self-contained and
        # carries no tokenless file links (read inside the authorised trip context).
        proof_images: dict[str, str] = {}
        for d in trip.documents:
            if d.has_file and (d.file_mime or "").startswith("image/"):
                ref = get_document_file_ref(connection, trip_id, d.id)
                raw = storage.read_file_bytes(ref["file_path"]) if ref and ref["file_path"] else None
                if raw is not None:
                    encoded = base64.b64encode(raw).decode("ascii")
                    proof_images[d.id] = f"data:{d.file_mime};base64,{encoded}"
    document = build_proof_pack_html(trip, settlement, claims, org_names, proof_images)
    return Response(
        content=document,
        media_type="text/html",
        headers={"Content-Disposition": f"inline; filename=proof-pack-{trip_id}.html"},
    )


@app.post("/trips/{trip_id}/settlement/lines", response_model=Settlement, status_code=201)
def add_trip_settlement_line(
    trip_id: str,
    payload: SettlementLineRequest,
    user: CurrentUser = Depends(get_current_user),
) -> Settlement:
    require_capability(user, "settlement.edit")
    label = payload.label.strip()
    if not label:
        raise HTTPException(status_code=400, detail="Line label is required")
    if payload.amount <= 0:
        raise HTTPException(status_code=400, detail="Line amount must be positive")
    with db() as connection:
        trip = get_visible_trip(connection, trip_id, user.org_id)
        add_settlement_line(
            connection, trip.id, payload.kind, label, payload.amount, "manual", user.org_id
        )
        verb = "accessorial" if payload.kind == "accessorial" else "deduction"
        prepend_event(
            connection,
            trip.id,
            create_event(
                f"Settlement {verb} added",
                f"{user.org_name} added a {verb} of Rs {payload.amount:,}: {label}.",
                actor=user.org_name,
            ),
        )
        return calculate_settlement(get_trip(connection, trip.id))


@app.delete("/trips/{trip_id}/settlement/lines/{line_id}", response_model=Settlement)
def delete_trip_settlement_line(
    trip_id: str,
    line_id: str,
    user: CurrentUser = Depends(get_current_user),
) -> Settlement:
    require_capability(user, "settlement.edit")
    with db() as connection:
        trip = get_visible_trip(connection, trip_id, user.org_id)
        row = connection.execute(
            dbmod.select_sql("settlement_lines", where_columns=["id", "trip_id"]),
            (line_id, trip.id),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Settlement line not found")
        if row["source"] == "claim":
            raise HTTPException(
                status_code=400, detail="Claim-linked lines cannot be removed manually"
            )
        if row["created_by_org_id"] != user.org_id:
            raise HTTPException(
                status_code=403, detail="Only the organisation that added the line can remove it"
            )
        connection.execute(dbmod.delete_sql("settlement_lines", ["id"]), (line_id,))
        return calculate_settlement(get_trip(connection, trip.id))


@app.post("/trips/{trip_id}/documents/{document_id}", response_model=Trip)
def update_trip_document(
    trip_id: str,
    document_id: str,
    payload: DocumentActionRequest,
    user: CurrentUser = Depends(get_current_user),
) -> Trip:
    require_capability(user, "documents.upload" if payload.action == "upload" else "documents.verify")
    with db() as connection:
        trip = get_visible_trip(connection, trip_id, user.org_id)
        document = next((doc for doc in trip.documents if doc.id == document_id), None)
        if document is None:
            raise HTTPException(status_code=404, detail="Document not found")

        status = "Uploaded" if payload.action == "upload" else "Verified"
        if payload.action == "verify" and document.status == "Missing":
            raise HTTPException(status_code=400, detail="Upload the document before verifying it")

        set_document_state(
            connection,
            trip.id,
            document.name,
            status,
            user.org_id,
            reference=payload.reference,
            note=payload.note,
        )
        verb = "uploaded" if payload.action == "upload" else "verified"
        prepend_event(
            connection,
            trip.id,
            create_event(
                f"{document.name} {verb}",
                f"{user.org_name} {verb} {document.name} proof.",
                actor=user.org_name,
            ),
        )
        return get_trip(connection, trip.id)


def row_to_payout(row) -> Payout:
    return Payout(
        id=row["id"],
        trip_id=row["trip_id"],
        amount=row["amount"],
        status=row["status"],
        provider=row["provider"],
        provider_ref=row["provider_ref"],
        initiated_by_org_id=row["initiated_by_org_id"],
        created_at=row["created_at"],
        settled_at=row["settled_at"],
    )


@app.get("/trips/{trip_id}/payouts", response_model=list[Payout])
def list_trip_payouts(trip_id: str, user: CurrentUser = Depends(get_current_user)) -> list[Payout]:
    with db() as connection:
        get_visible_trip(connection, trip_id, user.org_id)  # party-scope / 404
        rows = connection.execute(
            dbmod.select_sql("payouts", where_columns=["trip_id"], order_by="created_at", descending=True),
            (trip_id,),
        ).fetchall()
    return [row_to_payout(row) for row in rows]


@app.post("/trips/{trip_id}/payout", response_model=Payout, status_code=201)
def initiate_payout(trip_id: str, user: CurrentUser = Depends(get_current_user)) -> Payout:
    """Initiate a settlement payout. This is a SANDBOX provider stub: it records a
    payout in 'Processing' with a mock reference, ready to be swapped for a real
    rail (Razorpay/Cashfree) behind the same endpoint. Settled via /payouts/{id}/settle.
    """
    require_capability(user, "trips.finance")
    with db() as connection:
        trip = get_visible_trip(connection, trip_id, user.org_id)
        if trip.invoice == "Paid":
            raise HTTPException(status_code=400, detail="Trip is already settled")
        in_progress = connection.execute(
            "SELECT id FROM payouts WHERE trip_id = ? AND status = 'Processing'", (trip_id,)
        ).fetchone()
        if in_progress:
            raise HTTPException(status_code=400, detail="A payout is already in progress for this trip")
        amount = calculate_settlement(trip).receivable
        now = utc_now().isoformat()
        payout_id = f"pay-{trip_id}-{int(utc_now().timestamp() * 1_000_000)}"
        provider_ref = f"SANDBOX-{int(utc_now().timestamp() * 1000)}"
        try:
            connection.execute(
                """
                INSERT INTO payouts (
                    id, trip_id, amount, status, provider, provider_ref,
                    initiated_by_org_id, created_at, settled_at
                )
                VALUES (?, ?, ?, 'Processing', 'sandbox', ?, ?, ?, NULL)
                """,
                (payout_id, trip_id, amount, provider_ref, user.org_id, now),
            )
        except dbmod.INTEGRITY_ERRORS:
            # uq_payout_processing_per_trip: a concurrent initiate already opened one.
            raise HTTPException(status_code=409, detail="A payout is already in progress for this trip")
        prepend_event(
            connection,
            trip_id,
            create_event(
                "Payout initiated",
                f"{user.org_name} initiated a sandbox payout of Rs {amount:,} (ref {provider_ref}).",
                actor=user.org_name,
            ),
        )
        row = connection.execute(dbmod.select_sql("payouts", where_columns=["id"]), (payout_id,)).fetchone()
        return row_to_payout(row)


@app.post("/payouts/{payout_id}/settle", response_model=Payout)
def settle_payout(payout_id: str, user: CurrentUser = Depends(get_current_user)) -> Payout:
    """Sandbox settlement callback: marks the payout Settled and closes the
    receivable (invoice -> Paid). A real provider would call this via webhook.
    """
    require_capability(user, "trips.finance")
    with db() as connection:
        row = connection.execute(dbmod.select_sql("payouts", where_columns=["id"]), (payout_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Payout not found")
        trip = get_visible_trip(connection, row["trip_id"], user.org_id)  # party-scope / 404
        if row["status"] != "Processing":
            raise HTTPException(status_code=400, detail="Only a processing payout can be settled")
        now = utc_now().isoformat()
        connection.execute(
            dbmod.update_sql("payouts", ["status", "settled_at"], ["id"]),
            ("Settled", now, payout_id),
        )
        new_risk = "Clean" if trip.pod == "Verified" else trip.risk
        connection.execute(
            dbmod.update_sql("trips", ["invoice", "risk", "next_action"], ["id"]),
            ("Paid", new_risk, "Trip closed. Review lane profitability.", trip.id),
        )
        prepend_event(
            connection,
            trip.id,
            create_event(
                "Payout settled",
                f"Sandbox payout {row['provider_ref']} settled; receivable marked paid.",
                actor=user.org_name,
            ),
        )
        updated = connection.execute(dbmod.select_sql("payouts", where_columns=["id"]), (payout_id,)).fetchone()
        return row_to_payout(updated)


@app.post("/trips/{trip_id}/documents/{document_id}/scan", response_model=OcrScanResult)
def scan_trip_document(
    trip_id: str,
    document_id: str,
    file: UploadFile = File(...),
    apply: bool = Form(False),
    user: CurrentUser = Depends(get_current_user),
) -> OcrScanResult:
    """OCR an uploaded document photo and extract freight fields.

    Uses the best installed open-source engine; degrades to manual entry when no
    engine is present. With ``apply=true`` the document is marked Uploaded and its
    reference is pre-filled from the strongest extracted identifier.

    Declared ``def`` (not ``async``) on purpose: it does blocking OCR + DB work, so
    FastAPI runs it in the threadpool, keeping the event loop free. Read the upload
    synchronously via ``file.file`` rather than ``await file.read()``.
    """
    require_capability(user, "documents.upload")
    image_bytes = file.file.read()
    if len(image_bytes) > storage.MAX_FILE_BYTES:
        raise HTTPException(status_code=413, detail="File too large (max 10 MB).")
    if not storage.is_allowed_mime(file.content_type):
        raise HTTPException(status_code=400, detail="Only image or PDF files are accepted.")
    text = ocr.run_ocr(image_bytes)
    engine = ocr.ocr_engine_name()
    fields_dict = ocr.extract_fields(text)
    fields = ExtractedDocumentFields(**fields_dict)

    suggested: str | None = None
    applied = False
    message: str | None = None
    if engine is None:
        message = (
            "No OCR engine installed. Install paddleocr, easyocr, or pytesseract "
            "for automatic extraction, or enter the reference manually."
        )
    elif not text:
        message = "Could not read any text from the image. Enter the reference manually."

    with db() as connection:
        trip = get_visible_trip(connection, trip_id, user.org_id)
        document = next((doc for doc in trip.documents if doc.id == document_id), None)
        if document is None:
            raise HTTPException(status_code=404, detail="Document not found")
        suggested = ocr.suggest_reference(document.name, fields_dict)

        if apply:
            try:
                stored = storage.store_document_file(
                    trip.id, document.name, image_bytes, file.content_type, file.filename
                )
            except RuntimeError:
                # Don't leak the storage provider's raw response body to the client.
                raise HTTPException(status_code=502, detail="Could not store the file, please retry.")
            set_document_file(connection, trip.id, document.name, stored)
            set_document_state(
                connection,
                trip.id,
                document.name,
                "Uploaded",
                user.org_id,
                reference=suggested,
                note=f"Scanned with {engine} OCR." if engine else "Uploaded via scan (no OCR engine).",
            )
            prepend_event(
                connection,
                trip.id,
                create_event(
                    f"{document.name} scanned",
                    (
                        f"{user.org_name} scanned {document.name}"
                        + (f"; extracted reference {suggested}." if suggested else ".")
                    ),
                    actor=user.org_name,
                ),
            )
            applied = True

    return OcrScanResult(
        engine=engine,
        fields=fields,
        suggested_reference=suggested,
        text_excerpt=text[:280] if text else None,
        applied=applied,
        message=message,
    )


@app.post("/trips/{trip_id}/documents/{document_id}/file", response_model=Trip)
def upload_trip_document_file(
    trip_id: str,
    document_id: str,
    file: UploadFile = File(...),
    user: CurrentUser = Depends(get_current_user),
) -> Trip:
    """Attach a real proof file (image or PDF) to a document — no OCR. Stores the
    bytes in Supabase Storage (or the local fallback) and marks the document
    Uploaded. Use ``/scan`` instead when you also want OCR field extraction.

    Declared ``def`` (not ``async``) so the blocking storage + DB work runs in the
    threadpool, off the event loop; read the upload via ``file.file``."""
    require_capability(user, "documents.upload")
    data = file.file.read()
    if len(data) > storage.MAX_FILE_BYTES:
        raise HTTPException(status_code=413, detail="File too large (max 10 MB).")
    if not storage.is_allowed_mime(file.content_type):
        raise HTTPException(status_code=400, detail="Only image or PDF files are accepted.")
    with db() as connection:
        trip = get_visible_trip(connection, trip_id, user.org_id)
        document = next((doc for doc in trip.documents if doc.id == document_id), None)
        if document is None:
            raise HTTPException(status_code=404, detail="Document not found")
        try:
            stored = storage.store_document_file(
                trip.id, document.name, data, file.content_type, file.filename
            )
        except RuntimeError:
            # Don't leak the storage provider's raw response body to the client.
            raise HTTPException(status_code=502, detail="Could not store the file, please retry.")
        set_document_file(connection, trip.id, document.name, stored)
        set_document_state(connection, trip.id, document.name, "Uploaded", user.org_id)
        prepend_event(
            connection,
            trip.id,
            create_event(
                f"{document.name} uploaded",
                f"{user.org_name} uploaded a {document.name} file ({stored.name}).",
                actor=user.org_name,
            ),
        )
        return get_trip(connection, trip.id)


@app.get("/trips/{trip_id}/documents/{document_id}/file")
def get_trip_document_file(
    trip_id: str,
    document_id: str,
    user: CurrentUser = Depends(get_current_user),
):
    """Serve a document's proof file. Authenticated AND org-scoped: the caller must
    present a valid bearer and be a party to the trip (get_visible_trip 404s otherwise),
    so a leaked URL can't be replayed by another org. The frontend fetches it with the
    auth header and opens the blob; the proof pack inlines bytes instead of linking.
    Redirects to a short-lived Supabase signed URL in Supabase mode, or streams locally."""
    with db() as connection:
        get_visible_trip(connection, trip_id, user.org_id)
        ref = get_document_file_ref(connection, trip_id, document_id)
    if ref is None or not ref["file_path"]:
        raise HTTPException(status_code=404, detail="No file for this document")
    key = ref["file_path"]
    mime = ref["file_mime"] or "application/octet-stream"
    if storage.use_supabase():
        url = storage.supabase_signed_url(key)
        if not url:
            raise HTTPException(status_code=502, detail="Could not sign the file URL")
        return RedirectResponse(url)
    data = storage.read_local_file(key)
    if data is None:
        raise HTTPException(status_code=404, detail="File missing from storage")
    return Response(content=data, media_type=mime)


@app.post("/trips/{trip_id}/customer-update", response_model=CustomerUpdate)
def customer_update(
    trip_id: str,
    user: CurrentUser = Depends(get_current_user),
) -> CustomerUpdate:
    require_capability(user, "trips.customer_update")
    with db() as connection:
        trip = get_visible_trip(connection, trip_id, user.org_id)
        update = build_customer_update(trip)
        prepend_event(
            connection,
            trip.id,
            create_event(
                "Customer update generated",
                f"{update.channel} message prepared for {trip.customer}.",
            ),
        )
        return update


@app.get("/claims", response_model=list[Claim])
def claims_list(user: CurrentUser = Depends(get_current_user)) -> list[Claim]:
    return list_claims(user.org_id)


@app.get("/trips/{trip_id}/claims", response_model=list[Claim])
def trip_claims(
    trip_id: str,
    user: CurrentUser = Depends(get_current_user),
) -> list[Claim]:
    with db() as connection:
        get_visible_trip(connection, trip_id, user.org_id)
        rows = connection.execute(
            dbmod.select_sql("claims", where_columns=["trip_id"], order_by="updated_at", descending=True),
            (trip_id,),
        ).fetchall()
        return [row_to_claim(connection, row) for row in rows]


@app.post("/trips/{trip_id}/claims", response_model=Claim, status_code=201)
def open_claim(
    trip_id: str,
    payload: OpenClaimRequest,
    user: CurrentUser = Depends(get_current_user),
) -> Claim:
    require_capability(user, "claims.open")
    subject = payload.subject.strip()
    body = payload.body.strip()
    if not subject or not body:
        raise HTTPException(status_code=400, detail="Subject and opening message are required")
    with db() as connection:
        trip = get_visible_trip(connection, trip_id, user.org_id)
        claim_id = create_claim(
            connection, trip, user, payload.category, subject, body, payload.claimed_amount
        )
        row = connection.execute(dbmod.select_sql("claims", where_columns=["id"]), (claim_id,)).fetchone()
        return row_to_claim(connection, row, include_messages=True)


@app.get("/claims/{claim_id}", response_model=Claim)
def claim_detail(
    claim_id: str,
    user: CurrentUser = Depends(get_current_user),
) -> Claim:
    with db() as connection:
        row = get_visible_claim_row(connection, claim_id, user.org_id)
        return row_to_claim(connection, row, include_messages=True)


@app.post("/claims/{claim_id}/messages", response_model=Claim)
def post_claim_message(
    claim_id: str,
    payload: ClaimMessageRequest,
    user: CurrentUser = Depends(get_current_user),
) -> Claim:
    require_capability(user, "claims.open")
    body = payload.body.strip()
    if not body:
        raise HTTPException(status_code=400, detail="Message body is required")
    with db() as connection:
        row = get_visible_claim_row(connection, claim_id, user.org_id)
        if row["status"] in CLAIM_TERMINAL_STATUSES:
            raise HTTPException(status_code=400, detail="Cannot post to a closed claim")
        now = utc_now().isoformat()
        insert_claim_message(connection, claim_id, payload.kind, body, user.id, user.org_id, created_at=now)
        connection.execute(dbmod.update_sql("claims", ["updated_at"], ["id"]), (now, claim_id))
        refreshed = connection.execute(dbmod.select_sql("claims", where_columns=["id"]), (claim_id,)).fetchone()
        return row_to_claim(connection, refreshed, include_messages=True)


@app.post("/claims/{claim_id}/status", response_model=Claim)
def update_claim_status(
    claim_id: str,
    payload: ClaimStatusRequest,
    user: CurrentUser = Depends(get_current_user),
) -> Claim:
    require_capability(user, "claims.open" if payload.status == "Withdrawn" else "claims.respond")
    with db() as connection:
        row = get_visible_claim_row(connection, claim_id, user.org_id)
        change_claim_status(
            connection,
            row,
            user,
            payload.status,
            payload.note,
            payload.adjustment_kind,
            payload.adjustment_amount,
        )
        refreshed = connection.execute(dbmod.select_sql("claims", where_columns=["id"]), (claim_id,)).fetchone()
        return row_to_claim(connection, refreshed, include_messages=True)


@app.get("/summary")
def summary(user: CurrentUser = Depends(get_current_user)) -> dict[str, int]:
    trips = list_all_trips(user.org_id)
    active_trips = sum(1 for trip in trips if trip.status != "Delivered")
    attention_required = sum(1 for trip in trips if trip.risk != "Clean")
    payment_pending = sum(trip.value for trip in trips if trip.invoice != "Paid")
    waiting_recoverable = sum(round((trip.waiting_minutes / 60) * 2500) for trip in trips)
    pod_completion = (
        round((sum(1 for trip in trips if trip.pod == "Verified") / len(trips)) * 100)
        if trips
        else 0
    )

    return {
        "active_trips": active_trips,
        "attention_required": attention_required,
        "payment_pending_rupees": payment_pending,
        "waiting_recoverable_rupees": waiting_recoverable,
        "pod_completion_percent": pod_completion,
    }


def operations_health(
    viewer_org_id: str | None = None,
    trips: list[Trip] | None = None,
) -> OperationsHealth:
    if trips is None:
        trips = list_all_trips(viewer_org_id)
    pod_completion = (
        round((sum(1 for trip in trips if trip.pod == "Verified") / len(trips)) * 100)
        if trips
        else 0
    )
    return OperationsHealth(
        active_trips=sum(1 for trip in trips if trip.status != "Delivered"),
        attention_required=sum(1 for trip in trips if trip.risk != "Clean"),
        payment_pending_rupees=sum(trip.value for trip in trips if trip.invoice != "Paid"),
        waiting_recoverable_rupees=sum(
            round((trip.waiting_minutes / 60) * WAITING_RATE_PER_HOUR)
            for trip in trips
        ),
        pod_completion_percent=pod_completion,
        payment_followups=len(payment_followups(viewer_org_id, trips=trips)),
        missing_documents=sum(
            1
            for trip in trips
            for document in trip.documents
            if document.status == "Missing"
        ),
    )


@app.get("/operations/health", response_model=OperationsHealth)
def operations_health_endpoint(
    user: CurrentUser = Depends(get_current_user),
) -> OperationsHealth:
    return operations_health(user.org_id)


def build_operations_summary(
    viewer_org_id: str | None = None,
    trips: list[Trip] | None = None,
    claims: list[Claim] | None = None,
) -> OperationsSummary:
    if trips is None:
        trips = list_all_trips(viewer_org_id)
    if claims is None:
        claims = list_claims(viewer_org_id) if viewer_org_id is not None else []

    required_total = 0
    required_complete = 0
    for trip in trips:
        by_name = {document.name: document for document in trip.documents}
        for required in REQUIRED_SETTLEMENT_DOCUMENTS:
            required_total += 1
            document = by_name.get(required)
            if document is not None and document.status == "Verified":
                required_complete += 1
        if trip.waiting_minutes > 0:
            required_total += 1
            proof = by_name.get("Waiting proof")
            if proof is not None and proof.status != "Missing":
                required_complete += 1

    now = utc_now()
    open_claims = 0
    stale_claims = 0
    for d in claims:
        if d.status in CLAIM_TERMINAL_STATUSES:
            continue
        open_claims += 1
        try:
            if (now - datetime.fromisoformat(d.created_at)).days >= CLAIM_STALE_DAYS:
                stale_claims += 1
        except ValueError:
            pass
    resolved_claims = sum(1 for d in claims if d.status == "Resolved")
    trips_with_claims = len({d.trip_id for d in claims})

    unpaid = [trip for trip in trips if trip.invoice != "Paid"]
    open_receivables = [trip for trip in trips if trip.invoice in ("Raised", "Approved", "Partially paid")]
    avg_age = (
        round(sum(trip.payment_age_days for trip in open_receivables) / len(open_receivables))
        if open_receivables
        else 0
    )

    return OperationsSummary(
        trip_count=len(trips),
        settlement_ready=sum(1 for trip in trips if trip.readiness and trip.readiness.status == "Ready"),
        proof_completeness_percent=round((required_complete / required_total) * 100) if required_total else 100,
        open_claims=open_claims,
        stale_claims=stale_claims,
        resolved_claims=resolved_claims,
        claim_rate_percent=round((trips_with_claims / len(trips)) * 100) if trips else 0,
        waiting_recoverable_rupees=sum(calculate_settlement(trip).waiting_amount for trip in unpaid),
        avg_payment_age_days=avg_age,
        receivable_rupees=sum(calculate_settlement(trip).receivable for trip in unpaid),
        margin_rupees=sum(calculate_settlement(trip).margin for trip in trips),
    )


@app.get("/reports/operations-summary", response_model=OperationsSummary)
def operations_summary_endpoint(
    user: CurrentUser = Depends(get_current_user),
) -> OperationsSummary:
    return build_operations_summary(user.org_id)


def build_ledger(
    viewer_org_id: str | None = None,
    trips: list[Trip] | None = None,
    claims: list[Claim] | None = None,
) -> list[CustomerStatement]:
    if trips is None:
        trips = list_all_trips(viewer_org_id)
    if claims is None:
        claims = list_claims(viewer_org_id) if viewer_org_id is not None else []

    customer_by_trip = {trip.id: trip.customer for trip in trips}
    open_claims_by_customer: dict[str, int] = {}
    for claim in claims:
        if claim.status not in CLAIM_TERMINAL_STATUSES:
            customer = customer_by_trip.get(claim.trip_id)
            if customer:
                open_claims_by_customer[customer] = open_claims_by_customer.get(customer, 0) + 1

    buckets: dict[str, dict[str, int]] = {}
    age_totals: dict[str, list[int]] = {}
    for trip in trips:
        bucket = buckets.setdefault(
            trip.customer,
            {"trip_count": 0, "outstanding": 0, "overdue": 0, "paid": 0},
        )
        bucket["trip_count"] += 1
        settlement = calculate_settlement(trip)
        if trip.invoice == "Paid":
            bucket["paid"] += trip.value
        else:
            bucket["outstanding"] += settlement.receivable
            if trip.payment_age_days > 21:
                bucket["overdue"] += settlement.receivable
        if trip.invoice in ("Raised", "Approved", "Partially paid"):
            age_totals.setdefault(trip.customer, []).append(trip.payment_age_days)

    statements = [
        CustomerStatement(
            counterparty=customer,
            trip_count=bucket["trip_count"],
            outstanding_rupees=bucket["outstanding"],
            overdue_rupees=bucket["overdue"],
            paid_rupees=bucket["paid"],
            open_claims=open_claims_by_customer.get(customer, 0),
            avg_payment_age_days=(
                round(sum(age_totals[customer]) / len(age_totals[customer]))
                if age_totals.get(customer)
                else 0
            ),
        )
        for customer, bucket in buckets.items()
    ]
    return sorted(statements, key=lambda item: item.outstanding_rupees, reverse=True)


@app.get("/reports/ledger", response_model=list[CustomerStatement])
def ledger_endpoint(user: CurrentUser = Depends(get_current_user)) -> list[CustomerStatement]:
    return build_ledger(user.org_id)


def build_lane_sla(
    viewer_org_id: str | None = None,
    trips: list[Trip] | None = None,
) -> list[LaneSla]:
    with db() as connection:
        created_rows = connection.execute("SELECT id, created_at FROM trips").fetchall()
    created_by_id = {row["id"]: row["created_at"] for row in created_rows}

    if trips is None:
        trips = list_all_trips(viewer_org_id)
    buckets: dict[str, dict[str, float]] = {}
    for trip in trips:
        if not trip.delivered_at:
            continue
        delivered = datetime.fromisoformat(trip.delivered_at)
        bucket = buckets.setdefault(trip.route, {"delivered": 0, "on_time": 0, "cycle_minutes": 0.0})
        bucket["delivered"] += 1
        if trip.eta and delivered <= datetime.fromisoformat(trip.eta):
            bucket["on_time"] += 1
        created_at = created_by_id.get(trip.id)
        if created_at:
            try:
                created = datetime.fromisoformat(created_at)
                bucket["cycle_minutes"] += max((delivered - created).total_seconds() / 60, 0)
            except ValueError:
                pass

    items = []
    for lane, bucket in buckets.items():
        delivered = int(bucket["delivered"])
        items.append(
            LaneSla(
                lane=lane,
                delivered_trips=delivered,
                on_time_trips=int(bucket["on_time"]),
                on_time_percent=round((bucket["on_time"] / delivered) * 100) if delivered else 0,
                avg_cycle_hours=round((bucket["cycle_minutes"] / delivered) / 60) if delivered else 0,
            )
        )
    return sorted(items, key=lambda item: item.on_time_percent)


@app.get("/reports/lane-sla", response_model=list[LaneSla])
def lane_sla_endpoint(user: CurrentUser = Depends(get_current_user)) -> list[LaneSla]:
    return build_lane_sla(user.org_id)


def build_counterparty_scorecard(
    viewer_org_id: str | None = None,
    trips: list[Trip] | None = None,
    claims: list[Claim] | None = None,
) -> list[CounterpartyScore]:
    """Operational-trust view per counterparty: delivery reliability, proof
    discipline, claim friction and money still owed. Complements the financial
    ledger (which answers 'who owes what') with 'how reliable is this partner'."""
    if trips is None:
        trips = list_all_trips(viewer_org_id)
    if claims is None:
        claims = list_claims(viewer_org_id) if viewer_org_id is not None else []

    customer_by_trip = {trip.id: trip.customer for trip in trips}
    claims_by_customer: dict[str, int] = {}
    for claim in claims:
        customer = customer_by_trip.get(claim.trip_id)
        if customer:
            claims_by_customer[customer] = claims_by_customer.get(customer, 0) + 1

    buckets: dict[str, dict[str, int]] = {}
    for trip in trips:
        bucket = buckets.setdefault(
            trip.customer,
            {"trips": 0, "delivered": 0, "on_time": 0, "pod_verified": 0, "outstanding": 0},
        )
        bucket["trips"] += 1
        if trip.pod == "Verified":
            bucket["pod_verified"] += 1
        if trip.invoice != "Paid":
            bucket["outstanding"] += calculate_settlement(trip).receivable
        if trip.delivered_at:
            bucket["delivered"] += 1
            if trip.eta and datetime.fromisoformat(trip.delivered_at) <= datetime.fromisoformat(trip.eta):
                bucket["on_time"] += 1

    scores = []
    for customer, bucket in buckets.items():
        trip_count = bucket["trips"]
        delivered = bucket["delivered"]
        on_time_percent = round((bucket["on_time"] / delivered) * 100) if delivered else 0
        pod_verified_percent = round((bucket["pod_verified"] / trip_count) * 100) if trip_count else 0
        claim_count = claims_by_customer.get(customer, 0)
        claim_rate = claim_count / trip_count if trip_count else 0
        penalty = round(min(30, claim_rate * 60))
        base = round(0.55 * on_time_percent + 0.45 * pod_verified_percent)
        reliability = max(0, min(100, base - penalty))
        scores.append(
            CounterpartyScore(
                counterparty=customer,
                trip_count=trip_count,
                delivered_count=delivered,
                on_time_percent=on_time_percent,
                pod_verified_percent=pod_verified_percent,
                claim_count=claim_count,
                outstanding_rupees=bucket["outstanding"],
                reliability_score=reliability,
            )
        )
    return sorted(scores, key=lambda item: (item.reliability_score, -item.outstanding_rupees))


@app.get("/reports/counterparties", response_model=list[CounterpartyScore])
def counterparties_endpoint(user: CurrentUser = Depends(get_current_user)) -> list[CounterpartyScore]:
    return build_counterparty_scorecard(user.org_id)


def payment_followups(
    viewer_org_id: str | None = None,
    trips: list[Trip] | None = None,
) -> list[PaymentFollowup]:
    with db() as connection:
        rows = connection.execute(
            "SELECT trip_id, last_reminded_at, reminder_count FROM payment_followups"
        ).fetchall()
        reminder_meta = {row["trip_id"]: row for row in rows}

    if trips is None:
        trips = list_all_trips(viewer_org_id)
    followups = [
        build_followup(
            trip,
            reminder_count=reminder_meta[trip.id]["reminder_count"] if trip.id in reminder_meta else 0,
            last_reminded_at=reminder_meta[trip.id]["last_reminded_at"] if trip.id in reminder_meta else None,
        )
        for trip in trips
        if trip.invoice != "Paid" and (trip.invoice != "Not raised" or trip.pod == "Verified")
    ]
    priority_order = {"High": 0, "Medium": 1, "Low": 2}
    return sorted(
        followups,
        key=lambda followup: (priority_order[followup.priority], -followup.payment_age_days),
    )


@app.get("/payments/followups", response_model=list[PaymentFollowup])
def payment_followups_endpoint(
    user: CurrentUser = Depends(get_current_user),
) -> list[PaymentFollowup]:
    return payment_followups(user.org_id)


@app.post("/payments/followups/{trip_id}/reminders", response_model=PaymentFollowup)
def send_payment_reminder(
    trip_id: str,
    user: CurrentUser = Depends(get_current_user),
) -> PaymentFollowup:
    require_capability(user, "trips.finance")
    with db() as connection:
        trip = get_visible_trip(connection, trip_id, user.org_id)
        if trip.invoice == "Paid":
            raise HTTPException(status_code=400, detail="Trip is already paid")

        now = utc_now().isoformat(timespec="seconds")
        # Increment atomically in SQL so two concurrent reminders both count, instead
        # of read-modify-write where each reads N and writes N+1 (losing one).
        connection.execute(
            """
            INSERT INTO payment_followups (trip_id, last_reminded_at, reminder_count)
            VALUES (?, ?, 1)
            ON CONFLICT(trip_id) DO UPDATE SET
                last_reminded_at = excluded.last_reminded_at,
                reminder_count = payment_followups.reminder_count + 1
            """,
            (trip.id, now),
        )
        reminder_count = connection.execute(
            "SELECT reminder_count FROM payment_followups WHERE trip_id = ?",
            (trip.id,),
        ).fetchone()["reminder_count"]
        prepend_event(
            connection,
            trip.id,
            create_event(
                "Payment reminder sent",
                f"Reminder {reminder_count} sent to {trip.customer} for pending freight payment.",
                actor="Finance",
            ),
        )
        return build_followup(get_trip(connection, trip.id), reminder_count, now)


@app.get("/vehicles/compliance", response_model=list[ComplianceAlert])
def vehicle_compliance_endpoint(
    user: CurrentUser = Depends(get_current_user),
) -> list[ComplianceAlert]:
    # Fleet compliance is transporter-private (truck reg + fitness/insurance/PUC).
    # Scope it to transporters, matching /bootstrap; non-transporters get nothing
    # rather than another org's fleet data.
    if user.org_type != "transporter":
        return []
    return vehicle_compliance()


@app.post("/vehicles/compliance/{alert_id}/actions", response_model=ComplianceAlert)
def update_compliance(
    alert_id: str,
    payload: ComplianceActionRequest,
    user: CurrentUser = Depends(get_current_user),
) -> ComplianceAlert:
    # Only transporters may mutate fleet compliance; without this any authenticated
    # counterparty could clear another fleet's safety/compliance alerts.
    if user.org_type != "transporter":
        raise HTTPException(
            status_code=403, detail="Only transporter organizations can manage vehicle compliance."
        )
    next_status: Literal["In progress", "Resolved"] = (
        "In progress" if payload.action == "start" else "Resolved"
    )
    with db() as connection:
        row = connection.execute(
            dbmod.select_sql("compliance_tasks", where_columns=["id"]),
            (alert_id,),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Compliance task not found")

        connection.execute(
            dbmod.update_sql("compliance_tasks", ["status"], ["id"]),
            (next_status, alert_id),
        )
        updated = connection.execute(
            dbmod.select_sql("compliance_tasks", where_columns=["id"]),
            (alert_id,),
        ).fetchone()
        return ComplianceAlert(**dict(updated))


@app.get("/activity", response_model=list[ActivityItem])
def activity_feed(user: CurrentUser = Depends(get_current_user)) -> list[ActivityItem]:
    return list_activity(user.org_id)


@app.get("/work-queue", response_model=list[WorkQueueItem])
def work_queue(user: CurrentUser = Depends(get_current_user)) -> list[WorkQueueItem]:
    return build_work_queue(user.org_id, user.org_type)


def build_inbox(
    user: CurrentUser,
    trips: list[Trip] | None = None,
    claims: list[Claim] | None = None,
) -> list[InboxItem]:
    """A capability-aware feed of what THIS user needs to act on."""
    caps = set(user.permissions)
    items: list[InboxItem] = []

    if trips is None:
        trips = list_all_trips(user.org_id)
    for trip in trips:
        if "documents.verify" in caps:
            for document in trip.documents:
                if document.status == "Uploaded":
                    items.append(
                        InboxItem(
                            id=f"inbox-doc-{trip.id}-{document.id}",
                            kind="document",
                            title=f"Verify {document.name}",
                            detail=f"{trip.id} · {trip.customer}",
                            priority="High" if document.name == "POD" else "Medium",
                            target_type="trip",
                            target_id=trip.id,
                        )
                    )
        if "trips.finance" in caps and trip.invoice != "Paid" and trip.payment_age_days > 21:
            items.append(
                InboxItem(
                    id=f"inbox-pay-{trip.id}",
                    kind="payment",
                    title="Overdue receivable",
                    detail=f"{trip.customer} · {trip.id} is {trip.payment_age_days} days old",
                    priority="High",
                    target_type="trip",
                    target_id=trip.id,
                )
            )
        if (
            "trips.finance" in caps
            and trip.invoice != "Paid"
            and trip.readiness
            and trip.readiness.status == "Ready"
        ):
            items.append(
                InboxItem(
                    id=f"inbox-settle-{trip.id}",
                    kind="settlement",
                    title="Ready to settle",
                    detail=f"{trip.id} · {trip.customer} has all proof in place",
                    priority="Medium",
                    target_type="trip",
                    target_id=trip.id,
                )
            )

    now = utc_now()
    if claims is None:
        claims = list_claims(user.org_id)
    for claim in claims:
        if claim.status in CLAIM_TERMINAL_STATUSES:
            continue
        if claim.raised_by_org_id != user.org_id and "claims.respond" in caps:
            try:
                days_open = (now - datetime.fromisoformat(claim.created_at)).days
            except ValueError:
                days_open = 0
            stale = days_open >= CLAIM_STALE_DAYS
            detail = f"{claim.subject} · {claim.trip_id}"
            if days_open > 0:
                detail += f" · {days_open}d open{' (stale)' if stale else ''}"
            items.append(
                InboxItem(
                    id=f"inbox-claim-{claim.id}",
                    kind="claim",
                    title="Respond to claim",
                    detail=detail,
                    priority="High" if claim.status == "Open" or stale else "Medium",
                    target_type="claim",
                    target_id=claim.id,
                )
            )

    priority_order = {"High": 0, "Medium": 1, "Low": 2}
    return sorted(items, key=lambda item: priority_order[item.priority])[:12]


@app.get("/inbox", response_model=list[InboxItem])
def inbox(user: CurrentUser = Depends(get_current_user)) -> list[InboxItem]:
    return build_inbox(user)


@app.get("/reports/profitability", response_model=list[ProfitabilityItem])
def profitability_report(
    user: CurrentUser = Depends(get_current_user),
) -> list[ProfitabilityItem]:
    return build_profitability(user.org_id)


@app.get("/insights/recommendations", response_model=list[InsightItem])
def recommendations(user: CurrentUser = Depends(get_current_user)) -> list[InsightItem]:
    return build_insights(user.org_id)


@app.get("/documents/exceptions", response_model=list[DocumentException])
def document_exceptions(
    user: CurrentUser = Depends(get_current_user),
) -> list[DocumentException]:
    return build_document_exceptions(user.org_id)


@app.get("/data-quality/issues", response_model=list[DataQualityIssue])
def data_quality_issues(
    user: CurrentUser = Depends(get_current_user),
) -> list[DataQualityIssue]:
    return build_data_quality_issues(user.org_id, user.org_type)


@app.get("/reports/settlements.csv")
def settlement_report(user: CurrentUser = Depends(get_current_user)) -> Response:
    output = StringIO()
    writer = csv.writer(output)
    writer.writerow(
        [
            "trip_id",
            "route",
            "truck",
            "driver",
            "customer",
            "pod",
            "invoice",
            "freight_value",
            "waiting_amount",
            "accessorial_total",
            "deduction_total",
            "receivable",
            "expenses",
            "margin",
            "margin_percent",
            "next_action",
        ]
    )

    for trip in list_all_trips(user.org_id):
        settlement = calculate_settlement(trip)
        writer.writerow(
            [
                trip.id,
                trip.route,
                trip.truck,
                trip.driver,
                trip.customer,
                trip.pod,
                trip.invoice,
                settlement.freight_value,
                settlement.waiting_amount,
                settlement.accessorial_total,
                settlement.deduction_total,
                settlement.receivable,
                settlement.expenses,
                settlement.margin,
                settlement.margin_percent,
                trip.next_action,
            ]
        )

    return Response(
        content=output.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=settlefreight-settlements.csv"},
    )


@app.get("/reports/ledger.csv")
def ledger_report(user: CurrentUser = Depends(get_current_user)) -> Response:
    output = StringIO()
    writer = csv.writer(output)
    writer.writerow(
        [
            "counterparty",
            "trip_count",
            "outstanding",
            "overdue",
            "paid",
            "open_claims",
            "avg_payment_age_days",
        ]
    )
    for row in build_ledger(user.org_id):
        writer.writerow(
            [
                row.counterparty,
                row.trip_count,
                row.outstanding_rupees,
                row.overdue_rupees,
                row.paid_rupees,
                row.open_claims,
                row.avg_payment_age_days,
            ]
        )
    return Response(
        content=output.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=settlefreight-ledger.csv"},
    )


@app.get("/reports/lane-sla.csv")
def lane_sla_report(user: CurrentUser = Depends(get_current_user)) -> Response:
    output = StringIO()
    writer = csv.writer(output)
    writer.writerow(["lane", "delivered_trips", "on_time_trips", "on_time_percent", "avg_cycle_hours"])
    for row in build_lane_sla(user.org_id):
        writer.writerow(
            [row.lane, row.delivered_trips, row.on_time_trips, row.on_time_percent, row.avg_cycle_hours]
        )
    return Response(
        content=output.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=settlefreight-lane-sla.csv"},
    )


@app.get("/reports/counterparties.csv")
def counterparties_report(user: CurrentUser = Depends(get_current_user)) -> Response:
    output = StringIO()
    writer = csv.writer(output)
    writer.writerow(
        [
            "counterparty",
            "trip_count",
            "delivered_count",
            "on_time_percent",
            "pod_verified_percent",
            "claim_count",
            "outstanding_rupees",
            "reliability_score",
        ]
    )
    for row in build_counterparty_scorecard(user.org_id):
        writer.writerow(
            [
                row.counterparty,
                row.trip_count,
                row.delivered_count,
                row.on_time_percent,
                row.pod_verified_percent,
                row.claim_count,
                row.outstanding_rupees,
                row.reliability_score,
            ]
        )
    return Response(
        content=output.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=settlefreight-counterparties.csv"},
    )
