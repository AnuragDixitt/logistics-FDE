"""Authentication and role-based access control: JWT tokens, password hashing,
the capability model (permissions_for / require_capability), and the
get_current_user FastAPI dependency. Extracted from main.py.
"""

import hashlib
import json
import os
import secrets
from datetime import timedelta
from sqlite3 import Connection

import bcrypt
import jwt
from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

try:
    from .db import db
    from .models import CurrentUser, Trip  # noqa: F401
    from .util import utc_now
except ImportError:  # pragma: no cover - top-level vs package import
    from db import db
    from models import CurrentUser, Trip  # noqa: F401
    from util import utc_now


# Auth configuration. The secret MUST be set in any real deployment; we refuse to
# boot on the insecure placeholder whenever a real (Postgres) backend is configured.
# Local SQLite dev/tests fall back to a clearly-marked dev secret so they need no
# configuration (DATABASE_URL is unset there).
_DEV_INSECURE_SECRET = "dev-insecure-secret-change-me-in-production-0123456789"
JWT_SECRET = os.environ.get("SETTLEFREIGHT_JWT_SECRET") or _DEV_INSECURE_SECRET

# Fail fast: if a production database is wired up, refuse the insecure default
# rather than silently signing forgeable tokens with a value that lives in the repo.
if os.environ.get("DATABASE_URL") and JWT_SECRET == _DEV_INSECURE_SECRET:
    raise RuntimeError(
        "SETTLEFREIGHT_JWT_SECRET must be set to a strong, non-default value when "
        "DATABASE_URL (a real Postgres/Supabase backend) is configured. Generate one "
        'with: python -c "import secrets; print(secrets.token_hex(32))"'
    )

JWT_ALGORITHM = "HS256"
TOKEN_TTL_HOURS = 12


bearer_scheme = HTTPBearer(auto_error=True)

# Role-based capabilities. Each capability maps to a UI action / endpoint; the
# frontend hides controls a user lacks, the backend enforces them.
ALL_TRANSPORTER_CAPS = {
    "trips.create",
    "trips.pod",
    "trips.deliver",
    "trips.waiting",
    "trips.location",
    "trips.bill",
    "trips.finance",
    "trips.customer_update",
    "trips.hold",
    "documents.upload",
    "documents.verify",
    "settlement.edit",
    "claims.open",
    "claims.respond",
}


def permissions_for(org_type: str, role: str) -> list[str]:
    role = (role or "").lower()
    caps: set[str] = set()
    if org_type == "transporter":
        if role == "admin":
            caps = set(ALL_TRANSPORTER_CAPS)
        elif role == "finance":
            caps = {
                "trips.bill",
                "trips.finance",
                "trips.customer_update",
                "trips.hold",
                "settlement.edit",
                "documents.verify",
                "claims.open",
                "claims.respond",
            }
        elif role == "driver":
            caps = {
                "trips.pod",
                "trips.deliver",
                "trips.waiting",
                "trips.location",
                "documents.upload",
                "claims.open",
            }
        else:
            caps = {
                "trips.pod",
                "trips.deliver",
                "trips.waiting",
                "trips.location",
                "documents.upload",
                "claims.open",
            }
    elif org_type == "shipper":
        caps = {"documents.verify", "settlement.edit", "claims.open", "claims.respond", "trips.hold"}
    elif org_type == "warehouse":
        caps = {"trips.waiting", "documents.upload", "claims.open", "trips.hold"}
    # Org admins (any party type) can manage their own team: invite members,
    # list the roster, revoke pending invites.
    if role == "admin":
        caps.add("org.manage")
    return sorted(caps)


# Roles an admin may assign when inviting a teammate, per org type. The invitee's
# capabilities are derived from (org_type, role) by permissions_for, so this is the
# allow-list of roles that map to a meaningful capability set for each party type.
ASSIGNABLE_ROLES: dict[str, list[str]] = {
    "transporter": ["admin", "finance", "driver"],
    "shipper": ["admin", "logistics_manager"],
    "warehouse": ["admin", "gate_supervisor"],
}


# Invites expire after a week if unaccepted.
INVITE_TTL_DAYS = 7


def generate_invite_token() -> str:
    """A high-entropy, URL-safe single-use invite token. Shown to the inviter once;
    only its hash is stored, so the raw value can't be recovered from the database."""
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    """SHA-256 of an invite token. Tokens are random 256-bit secrets (not low-entropy
    passwords), so a fast hash is the right primitive — and lets us look one up by hash."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def new_id(prefix: str) -> str:
    """Short, collision-resistant id with a human-readable prefix (e.g. 'inv', 'usr')."""
    return f"{prefix}-{secrets.token_hex(6)}"


def require_capability(user: CurrentUser, capability: str) -> None:
    if capability not in user.permissions:
        raise HTTPException(
            status_code=403, detail=f"Your role does not permit this action ({capability})"
        )


ACTION_CAPABILITY = {
    "pod_uploaded": "trips.pod",
    "pod_verified": "trips.bill",
    "payment_received": "trips.finance",
    "waiting_started": "trips.waiting",
    "waiting_ended": "trips.waiting",
    "location_shared": "trips.location",
    "mark_delivered": "trips.deliver",
    "callback_requested": "trips.location",
    "pod_rejected": "trips.hold",
    "damage_hold": "trips.hold",
    "clear_hold": "trips.hold",
}


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode("utf-8"), password_hash.encode("utf-8"))
    except ValueError:
        return False


# A real bcrypt hash to compare against when the email is unknown, so login spends
# the same time whether or not the account exists (defeats user-enumeration by timing).
DUMMY_PASSWORD_HASH = hash_password("settlefreight-constant-time-placeholder")


def authenticate(connection, email: str, password: str) -> str | None:
    """Return the user id for valid credentials, else None. Always runs exactly one
    bcrypt check (against a dummy hash for unknown emails) so response time does not
    reveal whether the email is registered."""
    row = connection.execute(
        "SELECT id, password_hash FROM users WHERE email = ?",
        (email,),
    ).fetchone()
    password_hash = row["password_hash"] if row is not None else DUMMY_PASSWORD_HASH
    is_valid = verify_password(password, password_hash)
    return row["id"] if (row is not None and is_valid) else None


def create_access_token(user_id: str) -> str:
    payload = {
        "sub": user_id,
        "iat": utc_now(),
        "exp": utc_now() + timedelta(hours=TOKEN_TTL_HOURS),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


def load_current_user(connection: Connection, user_id: str) -> CurrentUser | None:
    row = connection.execute(
        """
        SELECT u.id, u.name, u.email, u.role, u.org_id, u.coach_seen,
               o.name AS org_name, o.type AS org_type
        FROM users u
        JOIN organizations o ON o.id = u.org_id
        WHERE u.id = ?
        """,
        (user_id,),
    ).fetchone()
    if row is None:
        return None
    data = dict(row)
    data["permissions"] = permissions_for(data["org_type"], data["role"])
    raw_seen = data.pop("coach_seen", None)
    data["tours_seen"] = json.loads(raw_seen) if raw_seen else []
    return CurrentUser(**data)


def get_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(bearer_scheme),
) -> CurrentUser:
    try:
        payload = jwt.decode(credentials.credentials, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    except jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="Invalid or expired token")

    user_id = payload.get("sub")
    if not user_id:
        raise HTTPException(status_code=401, detail="Invalid token payload")

    with db() as connection:
        user = load_current_user(connection, user_id)
    if user is None:
        raise HTTPException(status_code=401, detail="User no longer exists")
    return user
