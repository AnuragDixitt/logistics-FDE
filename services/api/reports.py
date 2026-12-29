"""Read-model builders: activity feed, work queue, truck/lane profitability,
recommendations, document exceptions, customer-update drafts, data-quality.
These CONSUME the domain core (and nothing in the core depends on them), so
this is a clean leaf module. ``from .domain import *`` pulls the core plus the
models/util/db names domain re-exports.
"""

try:
    from .domain import *  # noqa: F401,F403
except ImportError:  # pragma: no cover - top-level vs package import
    from domain import *  # noqa: F401,F403


def list_activity(viewer_org_id: str | None = None, limit: int = 12) -> list[ActivityItem]:
    scope = ""
    params: tuple = (limit,)
    if viewer_org_id is not None:
        scope = "WHERE t.transporter_org_id = ? OR t.shipper_org_id = ? OR t.warehouse_org_id = ?"
        params = (viewer_org_id, viewer_org_id, viewer_org_id, limit)
    with db() as connection:
        rows = connection.execute(
            f"""
            SELECT
                e.id,
                e.trip_id,
                t.route,
                t.truck,
                t.customer,
                t.risk,
                e.label,
                e.detail,
                e.actor,
                e.occurred_at
            FROM trip_events e
            JOIN trips t ON t.id = e.trip_id
            {scope}
            ORDER BY t.created_at DESC, e.sort_order ASC
            LIMIT ?
            """,
            params,
        ).fetchall()
        return [ActivityItem(**dict(row)) for row in rows]


def build_work_queue(
    viewer_org_id: str | None = None,
    viewer_org_type: OrgType | None = None,
    trips: list[Trip] | None = None,
    claims: list[Claim] | None = None,
    compliance: list[ComplianceAlert] | None = None,
) -> list[WorkQueueItem]:
    queue: list[WorkQueueItem] = []

    if trips is None:
        trips = list_all_trips(viewer_org_id)
    for trip in trips:
        if trip.risk != "Clean":
            priority: Literal["Low", "Medium", "High"] = (
                "High" if trip.risk in ("POD risk", "Payment risk") else "Medium"
            )
            queue.append(
                WorkQueueItem(
                    id=f"work-trip-{trip.id}",
                    type="Trip",
                    title=f"{trip.id}: {trip.risk}",
                    detail=trip.next_action,
                    priority=priority,
                    owner="Fleet desk",
                    target_id=trip.id,
                )
            )

        if trip.invoice != "Paid" and trip.payment_age_days > 21:
            queue.append(
                WorkQueueItem(
                    id=f"work-payment-{trip.id}",
                    type="Payment",
                    title=f"Payment delayed: {trip.customer}",
                    detail=f"{trip.id} invoice is {trip.payment_age_days} days old.",
                    priority="High",
                    owner="Finance",
                    target_id=trip.id,
                )
            )

    if compliance is None:
        compliance = vehicle_compliance() if viewer_org_type == "transporter" else []
    compliance_alerts = compliance
    for alert in compliance_alerts:
        if alert.status != "Resolved":
            priority = alert.severity
            queue.append(
                WorkQueueItem(
                    id=f"work-compliance-{alert.id}",
                    type="Compliance",
                    title=f"{alert.item}: {alert.truck}",
                    detail=f"{humanize_due(alert.due_at)}. Current status: {alert.status}.",
                    priority=priority,
                    owner="Fleet admin",
                    target_id=alert.id,
                )
            )

    if viewer_org_id is not None:
        if claims is None:
            claims = list_claims(viewer_org_id)
        for claim in claims:
            if claim.status not in CLAIM_TERMINAL_STATUSES:
                queue.append(
                    WorkQueueItem(
                        id=f"work-claim-{claim.id}",
                        type="Claim",
                        title=f"Claim: {claim.subject}",
                        detail=(
                            f"{claim.trip_id} - {claim.category} raised by "
                            f"{claim.raised_by_org_name}. Status: {claim.status}."
                        ),
                        priority="High" if claim.status == "Open" else "Medium",
                        owner="Settlement desk",
                        target_id=claim.id,
                    )
                )

    priority_order = {"High": 0, "Medium": 1, "Low": 2}
    return sorted(queue, key=lambda item: priority_order[item.priority])[:10]


def build_profitability(
    viewer_org_id: str | None = None,
    trips: list[Trip] | None = None,
) -> list[ProfitabilityItem]:
    buckets: dict[tuple[str, str], dict[str, int | str]] = {}

    if trips is None:
        trips = list_all_trips(viewer_org_id)
    for trip in trips:
        settlement = calculate_settlement(trip)
        groups = [("Truck", trip.truck), ("Lane", trip.route)]

        for group, label in groups:
            key = (group, label)
            if key not in buckets:
                buckets[key] = {
                    "trips": 0,
                    "revenue": 0,
                    "expenses": 0,
                    "waiting_amount": 0,
                    "margin": 0,
                }
            buckets[key]["trips"] = int(buckets[key]["trips"]) + 1
            buckets[key]["revenue"] = int(buckets[key]["revenue"]) + settlement.receivable
            buckets[key]["expenses"] = int(buckets[key]["expenses"]) + settlement.expenses
            buckets[key]["waiting_amount"] = (
                int(buckets[key]["waiting_amount"]) + settlement.waiting_amount
            )
            buckets[key]["margin"] = int(buckets[key]["margin"]) + settlement.margin

    items: list[ProfitabilityItem] = []
    for (group, label), bucket in buckets.items():
        revenue = int(bucket["revenue"])
        margin = int(bucket["margin"])
        margin_percent = round((margin / revenue) * 100) if revenue > 0 else 0
        if margin_percent >= 20:
            status: Literal["Strong", "Watch", "Leak"] = "Strong"
        elif margin_percent >= 10:
            status = "Watch"
        else:
            status = "Leak"

        items.append(
            ProfitabilityItem(
                id=f"{group.lower()}-{label.lower().replace(' ', '-').replace('->', 'to')}",
                group=group,
                label=label,
                trips=int(bucket["trips"]),
                revenue=revenue,
                expenses=int(bucket["expenses"]),
                waiting_amount=int(bucket["waiting_amount"]),
                margin=margin,
                margin_percent=margin_percent,
                status=status,
            )
        )

    return sorted(items, key=lambda item: (item.status == "Leak", item.margin), reverse=True)


def build_insights(
    viewer_org_id: str | None = None,
    trips: list[Trip] | None = None,
    claims: list[Claim] | None = None,
) -> list[InsightItem]:
    if trips is None:
        trips = list_all_trips(viewer_org_id)
    insights: list[InsightItem] = []
    delayed_value = sum(trip.value for trip in trips if trip.invoice != "Paid" and trip.payment_age_days > 21)
    waiting_value = sum(
        calculate_settlement(trip).waiting_amount
        for trip in trips
        if trip.waiting_minutes > 0 and trip.invoice != "Paid"
    )
    pod_risk_count = sum(1 for trip in trips if trip.pod in ("Pending", "Uploaded"))
    leak_items = [item for item in build_profitability(viewer_org_id, trips=trips) if item.status == "Leak"]

    if claims is None:
        claims = list_claims(viewer_org_id) if viewer_org_id is not None else []
    now = utc_now()
    stale_claim_count = 0
    for claim in claims:
        if claim.status in CLAIM_TERMINAL_STATUSES:
            continue
        try:
            if (now - datetime.fromisoformat(claim.created_at)).days >= CLAIM_STALE_DAYS:
                stale_claim_count += 1
        except ValueError:
            pass

    if delayed_value > 0:
        insights.append(
            InsightItem(
                id="insight-payment-aging",
                title="Prioritize delayed receivables",
                rationale=f"Rs {delayed_value:,} is tied up in invoices older than 21 days.",
                action="Send reminders and ask for confirmed payment dates today.",
                impact="Improves cash conversion and reduces owner-funded working capital.",
                priority="High",
            )
        )

    if waiting_value > 0:
        insights.append(
            InsightItem(
                id="insight-waiting-recovery",
                title="Recover waiting before invoice closure",
                rationale=f"Rs {waiting_value:,} of waiting is attached to unpaid trips.",
                action="Verify gate proofs and add waiting lines before final invoice approval.",
                impact="Prevents recoverable delay cost from being written off.",
                priority="High",
            )
        )

    if pod_risk_count > 0:
        insights.append(
            InsightItem(
                id="insight-pod-desk",
                title="Clear POD exceptions",
                rationale=f"{pod_risk_count} trips have PODs pending or awaiting verification.",
                action="Use driver follow-up and proof timeline to close POD gaps.",
                impact="Reduces invoice delays and customer claims.",
                priority="Medium",
            )
        )

    if stale_claim_count > 0:
        insights.append(
            InsightItem(
                id="insight-stale-claims",
                title="Resolve stale claims blocking settlement",
                rationale=(
                    f"{stale_claim_count} claim(s) have been open more than "
                    f"{CLAIM_STALE_DAYS} days, holding up payment for those trips."
                ),
                action="Respond in the claim room with evidence and push for a resolution.",
                impact="Unblocks settlement and prevents disagreements from aging into write-offs.",
                priority="High",
            )
        )

    if leak_items:
        weakest = leak_items[0]
        insights.append(
            InsightItem(
                id="insight-margin-leak",
                title="Review low-margin lane or truck",
                rationale=f"{weakest.label} is running at {weakest.margin_percent}% margin.",
                action="Check expense assumptions, waiting, and next quote before assigning again.",
                impact="Protects margin before repeat dispatch decisions.",
                priority="Medium",
            )
        )

    if not insights:
        insights.append(
            InsightItem(
                id="insight-clean-desk",
                title="Operations are under control",
                rationale="No high-priority settlement, payment, or compliance exceptions are open.",
                action="Review profitability before accepting the next load.",
                impact="Keeps dispatch decisions tied to realized margin.",
                priority="Low",
            )
        )

    priority_order = {"High": 0, "Medium": 1, "Low": 2}
    return sorted(insights, key=lambda insight: priority_order[insight.priority])


def build_document_exceptions(
    viewer_org_id: str | None = None,
    trips: list[Trip] | None = None,
) -> list[DocumentException]:
    exceptions: list[DocumentException] = []

    if trips is None:
        trips = list_all_trips(viewer_org_id)
    for trip in trips:
        for document in trip.documents:
            if document.status == "Verified":
                continue

            if document.name == "POD" and trip.status == "Delivered":
                severity: Literal["Low", "Medium", "High"] = "High"
            elif document.name == "Invoice" and trip.pod == "Verified" and trip.invoice == "Not raised":
                severity = "High"
            elif document.status == "Missing":
                severity = "Medium"
            else:
                severity = "Low"

            if document.status == "Missing":
                recommended_action = f"Collect {document.name} from driver or fleet desk."
            elif document.name == "POD":
                recommended_action = "Verify POD stamp, consignee name, and trip details."
            elif document.name == "Invoice":
                recommended_action = "Attach invoice copy before payment follow-up."
            else:
                recommended_action = f"Verify uploaded {document.name}."

            exceptions.append(
                DocumentException(
                    id=f"{trip.id}-{document.id}",
                    trip_id=trip.id,
                    route=trip.route,
                    customer=trip.customer,
                    document=document.name,
                    status=document.status,
                    severity=severity,
                    recommended_action=recommended_action,
                )
            )

    severity_order = {"High": 0, "Medium": 1, "Low": 2}
    return sorted(exceptions, key=lambda item: severity_order[item.severity])


def build_customer_update(trip: Trip, channel: Literal["WhatsApp", "Email", "SMS"] = "WhatsApp") -> CustomerUpdate:
    if trip.status == "Delivered" and trip.pod == "Verified":
        status_line = "delivery is complete and POD has been verified"
    elif trip.status == "Delivered":
        status_line = "delivery is complete and POD verification is pending"
    elif trip.status == "At unloading":
        status_line = "vehicle is at the unloading point"
    elif trip.status == "In transit":
        status_line = "vehicle is in transit"
    else:
        status_line = "vehicle has been assigned"

    waiting_line = (
        f" Waiting time currently recorded: {trip.waiting_minutes} minutes."
        if trip.waiting_minutes > 0
        else ""
    )
    message = (
        f"Update for {trip.id} ({trip.route}): {status_line}. "
        f"Truck {trip.truck}, driver {trip.driver}. ETA: {humanize_datetime(trip.eta)}. "
        f"POD status: {trip.pod}. Invoice status: {trip.invoice}.{waiting_line}"
    )
    return CustomerUpdate(
        trip_id=trip.id,
        customer=trip.customer,
        channel=channel,
        subject=f"{trip.id} status update",
        message=message,
    )


def build_data_quality_issues(
    viewer_org_id: str | None = None,
    viewer_org_type: OrgType | None = None,
    trips: list[Trip] | None = None,
    compliance: list[ComplianceAlert] | None = None,
) -> list[DataQualityIssue]:
    issues: list[DataQualityIssue] = []

    if trips is None:
        trips = list_all_trips(viewer_org_id)
    for trip in trips:
        if trip.status == "Delivered" and trip.pod != "Verified":
            issues.append(
                DataQualityIssue(
                    id=f"dq-pod-{trip.id}",
                    entity="Document",
                    severity="High",
                    issue=f"{trip.id} is delivered but POD is {trip.pod}.",
                    recommended_action="Verify POD before raising or chasing the invoice.",
                )
            )
        if trip.invoice == "Paid" and trip.pod != "Verified":
            issues.append(
                DataQualityIssue(
                    id=f"dq-paid-pod-{trip.id}",
                    entity="Payment",
                    severity="Medium",
                    issue=f"{trip.id} is paid but POD is not verified.",
                    recommended_action="Close the proof trail to keep audit history complete.",
                )
            )
        if trip.waiting_minutes > 0 and not any(
            document.name == "Waiting proof" and document.status != "Missing"
            for document in trip.documents
        ):
            issues.append(
                DataQualityIssue(
                    id=f"dq-waiting-{trip.id}",
                    entity="Document",
                    severity="High",
                    issue=f"{trip.id} has waiting time without a waiting proof.",
                    recommended_action="Attach gate timestamp or warehouse confirmation.",
                )
            )
        if not trip.phone.startswith("+91"):
            issues.append(
                DataQualityIssue(
                    id=f"dq-phone-{trip.id}",
                    entity="Trip",
                    severity="Low",
                    issue=f"{trip.id} driver phone may not be normalized.",
                    recommended_action="Store driver phone in +91 format for WhatsApp and SMS workflows.",
                )
            )

    if compliance is None:
        compliance = vehicle_compliance() if viewer_org_type == "transporter" else []
    compliance_alerts = compliance
    for alert in compliance_alerts:
        if alert.severity == "High" and alert.status == "Open":
            issues.append(
                DataQualityIssue(
                    id=f"dq-compliance-{alert.id}",
                    entity="Compliance",
                    severity="High",
                    issue=f"{alert.truck} has an open high-severity compliance task.",
                    recommended_action="Move the task to In progress or resolve it with proof.",
                )
            )

    severity_order = {"High": 0, "Medium": 1, "Low": 2}
    return sorted(issues, key=lambda issue: severity_order[issue.severity])
