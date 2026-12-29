"""Database layer — one interface over SQLite (local/dev/tests) and Postgres
(Supabase, production), selected by the DATABASE_URL env var.

The existing code is written against the stdlib ``sqlite3`` API (``connection.execute(
sql, params)`` with ``?`` placeholders and ``row["col"]`` / ``row[0]`` access).
For Postgres we wrap a ``psycopg`` connection so the same calls keep working:

  * ``?``               -> ``%s``           (psycopg paramstyle)
  * literal ``%``       -> ``%%``           (so ``LIKE 'TRP-%'`` survives)
  * ``INSERT OR REPLACE`` -> ``INSERT ... ON CONFLICT (id) DO UPDATE SET ...``
  * rows behave like ``sqlite3.Row`` (both ``row["col"]`` and ``row[0]``)

PyPika is exposed (``Query``, ``Table``, ``PARAM``) for building queries in the
correct dialect going forward.
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from sqlite3 import IntegrityError as _SQLiteIntegrityError
from sqlite3 import Row, connect

DATABASE_URL = os.environ.get("DATABASE_URL") or None
IS_POSTGRES = bool(DATABASE_URL)

# Exception classes raised on a UNIQUE / PRIMARY KEY / constraint violation, per
# backend. Callers catch this to turn a duplicate insert into a clean 409/400
# instead of an unhandled 500. On Postgres psycopg raises its own IntegrityError
# subclass (UniqueViolation, etc.); on SQLite it is sqlite3.IntegrityError.
INTEGRITY_ERRORS: tuple = (_SQLiteIntegrityError,)
if IS_POSTGRES:
    try:  # psycopg is only installed when a Postgres backend is configured
        import psycopg

        INTEGRITY_ERRORS = (_SQLiteIntegrityError, psycopg.errors.IntegrityError)
    except Exception:  # pragma: no cover - driver missing
        pass

# SQLite file for local dev / tests. Tests override this (services.api.db.DB_PATH).
DB_PATH = Path(__file__).with_name("settlefreight.db")

# --- PyPika dialect ---------------------------------------------------------
try:
    from pypika import Field, Order, Parameter, Table  # noqa: F401  (query building)
    from pypika import PostgreSQLQuery, SQLLiteQuery

    Query = PostgreSQLQuery if IS_POSTGRES else SQLLiteQuery
except Exception:  # pragma: no cover - pypika optional at import time
    Query = Table = Field = Parameter = Order = None  # type: ignore

# Placeholder marker for hand-built parameterised SQL / PyPika Parameter().
# We always emit "?" and let the Postgres wrapper translate it to "%s".
PARAM = "?"


def insert_sql(table_name: str, columns: list[str], *, replace: bool = False) -> str:
    """Build a parameterised INSERT for the configured dialect using PyPika.

    With ``replace=True`` it becomes an upsert keyed on ``id``: ``INSERT OR
    REPLACE`` on SQLite, ``INSERT ... ON CONFLICT (id) DO UPDATE`` on Postgres.
    Placeholders are ``?`` (the Postgres wrapper rewrites them to ``%s``).
    """
    table = Table(table_name)
    query = Query.into(table).columns(*columns).insert(*[Parameter(PARAM) for _ in columns])
    sql = query.get_sql()
    if replace:
        if IS_POSTGRES:
            updates = ", ".join(f'"{c}"=EXCLUDED."{c}"' for c in columns if c != "id")
            sql = f'{sql} ON CONFLICT ("id") DO UPDATE SET {updates}'
        else:
            sql = sql.replace("INSERT INTO", "INSERT OR REPLACE INTO", 1)
    return sql


def update_sql(table_name: str, set_columns: list[str], where_columns: list[str]) -> str:
    """Parameterised ``UPDATE ... SET set_cols=? WHERE where_cols=? AND ...`` via
    PyPika. Params are bound in order: set columns first, then where columns."""
    table = Table(table_name)
    query = Query.update(table)
    for column in set_columns:
        query = query.set(column, Parameter(PARAM))
    for column in where_columns:
        query = query.where(Field(column) == Parameter(PARAM))
    return query.get_sql()


def delete_sql(table_name: str, where_columns: list[str]) -> str:
    """Parameterised ``DELETE FROM table WHERE where_cols=? AND ...`` via PyPika."""
    table = Table(table_name)
    query = Query.from_(table).delete()
    for column in where_columns:
        query = query.where(Field(column) == Parameter(PARAM))
    return query.get_sql()


def select_sql(
    table_name: str,
    *,
    columns: list[str] | None = None,
    where_columns: list[str] | None = None,
    order_by: str | None = None,
    descending: bool = False,
) -> str:
    """Build a parameterised ``SELECT`` via PyPika: ``SELECT cols|* FROM table
    [WHERE w=? AND ...] [ORDER BY col ASC|DESC]``. WHERE params bind in order."""
    table = Table(table_name)
    query = Query.from_(table).select(*(columns or [table.star]))
    for column in where_columns or []:
        query = query.where(Field(column) == Parameter(PARAM))
    if order_by:
        query = query.orderby(order_by, order=Order.desc if descending else Order.asc)
    return query.get_sql()


# --- Postgres adapter -------------------------------------------------------

_INSERT_REPLACE_RE = re.compile(
    r"INSERT\s+OR\s+REPLACE\s+INTO\s+\w+\s*\(([^)]*)\)", re.IGNORECASE
)


def _translate(sql: str) -> str:
    """Translate SQLite-flavoured SQL to Postgres for the psycopg wrapper."""
    if "INSERT OR REPLACE" in sql.upper():
        match = _INSERT_REPLACE_RE.search(sql)
        if match:
            columns = [col.strip() for col in match.group(1).split(",")]
            updates = ", ".join(f"{c} = EXCLUDED.{c}" for c in columns if c != "id")
            sql = re.sub(r"INSERT\s+OR\s+REPLACE\s+INTO", "INSERT INTO", sql, flags=re.IGNORECASE)
            sql = sql.rstrip().rstrip(";")
            if updates:
                sql = f"{sql}\nON CONFLICT (id) DO UPDATE SET {updates}"
            else:  # no non-id columns to update -> ignore duplicates
                sql = f"{sql}\nON CONFLICT (id) DO NOTHING"
    # Escape literal % (e.g. LIKE 'TRP-%') BEFORE turning ? into %s.
    sql = sql.replace("%", "%%").replace("?", "%s")
    return sql


class HybridRow:
    """A row that supports both ``row["col"]`` and ``row[0]`` like sqlite3.Row,
    and ``dict(row)`` via the mapping protocol."""

    __slots__ = ("_cols", "_vals", "_map")

    def __init__(self, cols: list[str], vals) -> None:
        self._cols = cols
        self._vals = vals
        self._map: dict | None = None

    def _mapping(self) -> dict:
        if self._map is None:
            self._map = dict(zip(self._cols, self._vals))
        return self._map

    def __getitem__(self, key):
        if isinstance(key, int):
            return self._vals[key]
        return self._mapping()[key]

    def get(self, key, default=None):
        return self._mapping().get(key, default)

    def keys(self):
        return self._cols

    def __iter__(self):
        return iter(self._vals)

    def __contains__(self, key):
        return key in self._cols


def _hybrid_row_factory(cursor):
    cols = [c.name for c in cursor.description] if cursor.description else []

    def make(values):
        return HybridRow(cols, values)

    return make


class PgConnection:
    """Wraps a psycopg connection to mimic the subset of the sqlite3 connection
    API this codebase uses: ``execute()`` returning a cursor, ``commit()``, and a
    context manager that commits on success / rolls back on error.

    The raw connection is checked out of a pool (see ``_get_pool``); on exit it is
    *returned to the pool* rather than closed, so its (expensive, cross-network)
    TCP+TLS+SCRAM handshake is reused by the next request instead of repaid."""

    def __init__(self, raw, pool=None) -> None:
        self._raw = raw
        self._pool = pool

    def execute(self, sql: str, params=()):
        cursor = self._raw.cursor()
        cursor.execute(_translate(sql), tuple(params))
        return cursor

    def commit(self) -> None:
        self._raw.commit()

    def rollback(self) -> None:
        self._raw.rollback()

    def _release(self) -> None:
        if self._pool is not None:
            self._pool.putconn(self._raw)
        else:
            self._raw.close()

    def close(self) -> None:
        self._release()

    def __enter__(self) -> "PgConnection":
        return self

    def __exit__(self, exc_type, exc, tb) -> bool:
        try:
            if exc_type is None:
                self._raw.commit()
            else:
                self._raw.rollback()
        finally:
            self._release()
        return False


_pool = None


def _get_pool():
    """Lazily build a process-wide psycopg connection pool. min_size keeps a warm
    connection ready; ``check`` validates a connection on checkout so a stale one
    (e.g. closed by the Supabase pooler after idle) is transparently replaced
    rather than handed out dead. ``prepare_threshold=None`` keeps the Supabase
    transaction pooler happy (no server-side prepared statements)."""
    global _pool
    if _pool is None:
        from psycopg_pool import ConnectionPool

        # max_size matches Starlette's default sync-route threadpool (40): each
        # concurrent request holds at most one connection for its `with db()` block,
        # so a smaller pool would make excess requests block in getconn() and risk
        # a PoolTimeout -> 500 under load. (Sequential db() calls within one request
        # reuse one slot, so 40 covers 40 concurrent requests.)
        _pool = ConnectionPool(
            DATABASE_URL,
            min_size=1,
            max_size=40,
            max_idle=120.0,
            max_lifetime=1800.0,
            check=ConnectionPool.check_connection,
            kwargs={
                "row_factory": _hybrid_row_factory,
                "autocommit": False,
                "prepare_threshold": None,
            },
            open=False,
        )
        _pool.open()
    return _pool


def connect_postgres() -> PgConnection:
    import psycopg_pool  # noqa: F401  (ensure the dependency is present; clearer error)

    pool = _get_pool()
    raw = pool.getconn()
    return PgConnection(raw, pool=pool)


def db():
    """Open a connection to the configured backend: Postgres when DATABASE_URL is
    set, otherwise the local SQLite file. DB_PATH is read live so tests can point
    it at a temp file."""
    if IS_POSTGRES:
        return connect_postgres()
    connection = connect(DB_PATH)
    connection.row_factory = Row
    # SQLite enforces FOREIGN KEY clauses only when this is enabled, per-connection.
    # Without it the FK declarations are inert on the dev/test backend while Postgres
    # enforces them — a cross-backend divergence. Turn it on so behaviour matches.
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def existing_columns(connection, table: str) -> set[str]:
    """Column names of a table, dialect-aware (for self-healing migrations)."""
    if IS_POSTGRES:
        rows = connection.execute(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_name = ? AND table_schema = current_schema()",
            (table,),
        ).fetchall()
        return {row["column_name"] for row in rows}
    rows = connection.execute(f"PRAGMA table_info({table})").fetchall()
    return {row["name"] for row in rows}


def table_exists(connection, table: str) -> bool:
    """Whether a table exists, dialect-aware."""
    if IS_POSTGRES:
        row = connection.execute(
            "SELECT 1 FROM information_schema.tables "
            "WHERE table_name = ? AND table_schema = current_schema()",
            (table,),
        ).fetchone()
    else:
        row = connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
            (table,),
        ).fetchone()
    return row is not None


def rename_table(connection, old: str, new: str) -> None:
    """Rename a table only if the old one exists and the new does not (idempotent).

    SQLite (>=3.25) and Postgres both support ``ALTER TABLE ... RENAME TO``.
    """
    if table_exists(connection, old) and not table_exists(connection, new):
        connection.execute(f"ALTER TABLE {old} RENAME TO {new}")


def rename_column(connection, table: str, old: str, new: str) -> None:
    """Rename a column only if the old one exists and the new does not (idempotent)."""
    if not table_exists(connection, table):
        return
    cols = existing_columns(connection, table)
    if old in cols and new not in cols:
        connection.execute(f"ALTER TABLE {table} RENAME COLUMN {old} TO {new}")
