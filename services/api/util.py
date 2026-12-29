"""Time and formatting helpers (IST display, ISO timestamp builders, payment
age). Pure stdlib — no project deps — so any module can import these freely.
"""

from datetime import UTC, datetime, timedelta, timezone


# India Standard Time as a fixed offset so timestamp formatting does not depend
# on an IANA tz database being present (it often is not on Windows).
IST = timezone(timedelta(hours=5, minutes=30))


def utc_now() -> datetime:
    return datetime.now(UTC)


def iso_minutes_ago(minutes: int) -> str:
    return (utc_now() - timedelta(minutes=minutes)).isoformat()


def iso_hours_from_now(hours: int) -> str:
    return (utc_now() + timedelta(hours=hours)).isoformat()


def iso_days_from_now(days: int) -> str:
    return (utc_now() + timedelta(days=days)).isoformat()


def iso_days_ago(days: int) -> str:
    return (utc_now() - timedelta(days=days)).isoformat()


def compute_payment_age_days(invoice_status: str, invoice_raised_at: str | None) -> int:
    """Age of an open receivable, derived from when its invoice was raised.

    Unlike a stored counter this stays correct as real time passes. Paid or
    not-yet-raised invoices have no age; a *partially* paid invoice still has an
    outstanding balance, so it keeps aging until fully paid (otherwise a token
    payment would silently hide an overdue receivable from every aging report).
    """
    if invoice_status in ("Raised", "Approved", "Partially paid") and invoice_raised_at:
        return max((utc_now() - datetime.fromisoformat(invoice_raised_at)).days, 0)
    return 0


def humanize_datetime(iso: str | None) -> str:
    if not iso:
        return "Not scheduled"
    return datetime.fromisoformat(iso).astimezone(IST).strftime("%d %b, %H:%M")


def humanize_due(due_at: str) -> str:
    delta_days = (datetime.fromisoformat(due_at).astimezone(IST).date() - utc_now().astimezone(IST).date()).days
    if delta_days > 1:
        return f"Due in {delta_days} days"
    if delta_days == 1:
        return "Due tomorrow"
    if delta_days == 0:
        return "Due today"
    if delta_days == -1:
        return "Overdue by 1 day"
    return f"Overdue by {abs(delta_days)} days"
