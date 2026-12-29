import unittest
from uuid import uuid4
from pathlib import Path

from fastapi.testclient import TestClient

import services.api.db as apidb
import services.api.main as api


class ApiWorkflowTests(unittest.TestCase):
    def setUp(self) -> None:
        # DB_PATH lives in the db module now; override it there for test isolation.
        self.original_db_path = apidb.DB_PATH
        apidb.DB_PATH = Path(__file__).parent / f"test-settlefreight-{uuid4().hex}.db"
        api.init_db()
        self.client = TestClient(api.app)
        # Most tests run as the transporter admin, who is party to every demo trip.
        self.client.headers.update({"Authorization": f"Bearer {self.token_for('ops@sharma.test')}"})

    def token_for(self, email: str, password: str = "demo1234") -> str:
        response = self.client.post("/auth/login", json={"email": email, "password": password})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["token"]

    def auth_headers(self, email: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.token_for(email)}"}

    def tearDown(self) -> None:
        self.client.close()
        test_db = apidb.DB_PATH
        apidb.DB_PATH = self.original_db_path
        try:
            if test_db.exists():
                test_db.unlink()
        except PermissionError:
            pass

    def test_trip_list_includes_documents_events_and_settlement_shape(self) -> None:
        response = self.client.get("/trips")

        self.assertEqual(response.status_code, 200)
        trips = response.json()
        self.assertGreaterEqual(len(trips), 2)
        self.assertIn("events", trips[0])
        self.assertIn("documents", trips[0])

        settlement = self.client.get(f"/trips/{trips[0]['id']}/settlement")
        self.assertEqual(settlement.status_code, 200)
        self.assertIn("margin_percent", settlement.json())

        bootstrap = self.client.get("/bootstrap")
        self.assertEqual(bootstrap.status_code, 200)
        payload = bootstrap.json()
        self.assertIn("trips", payload)
        self.assertIn("work_queue", payload)
        self.assertIn("data_quality", payload)
        self.assertIn("operations_health", payload)

    def test_create_trip_then_verify_pod_updates_documents_and_followups(self) -> None:
        create_response = self.client.post(
            "/trips",
            json={
                "route": "Delhi -> Jaipur",
                "truck": "DL01 AB 1234",
                "driver": "Amit Singh",
                "phone": "+91 90000 11111",
                "customer": "Test Customer",
                "value": 50000,
                "expenses": 36000,
            },
        )
        self.assertEqual(create_response.status_code, 201)
        trip_id = create_response.json()["id"]

        action_response = self.client.post(
            f"/trips/{trip_id}/actions",
            json={"action": "pod_verified"},
        )

        self.assertEqual(action_response.status_code, 200)
        updated_trip = action_response.json()
        documents = {document["name"]: document["status"] for document in updated_trip["documents"]}
        self.assertEqual(updated_trip["pod"], "Verified")
        self.assertEqual(updated_trip["invoice"], "Raised")
        self.assertEqual(documents["POD"], "Verified")
        self.assertEqual(documents["Invoice"], "Uploaded")

        followups = self.client.get("/payments/followups")
        self.assertEqual(followups.status_code, 200)
        self.assertTrue(any(item["trip_id"] == trip_id for item in followups.json()))

        reminder = self.client.post(f"/payments/followups/{trip_id}/reminders")
        self.assertEqual(reminder.status_code, 200)
        self.assertEqual(reminder.json()["reminder_count"], 1)

        activity = self.client.get("/activity").json()
        self.assertTrue(
            any(
                item["trip_id"] == trip_id and item["label"] == "Payment reminder sent"
                for item in activity
            )
        )

    def test_create_trip_is_idempotent_per_client_op_id(self) -> None:
        body = {
            "route": "Pune -> Nashik",
            "truck": "MH12 ZZ 0001",
            "driver": "Idempotent Ivan",
            "phone": "+91 90000 22222",
            "customer": "Replay Co",
            "value": 40000,
            "client_op_id": "op-idempotency-1",
        }
        first = self.client.post("/trips", json=body)
        self.assertEqual(first.status_code, 201)
        first_id = first.json()["id"]

        # Replaying the same client_op_id (e.g. an offline-sync retry after a lost
        # response) must return the original trip, never create a second one.
        second = self.client.post("/trips", json=body)
        self.assertEqual(second.status_code, 201)
        self.assertEqual(second.json()["id"], first_id)

        matching = [t for t in self.client.get("/trips").json() if t["id"] == first_id]
        self.assertEqual(len(matching), 1)

    def test_waiting_clock_start_and_stop_track_minutes_and_events(self) -> None:
        # TRP-4816 is seeded with a closed 110-minute waiting window and no
        # running clock, so it is safe to start a fresh one here.
        start = self.client.post(
            "/trips/TRP-4816/actions",
            json={"action": "waiting_started"},
        )
        self.assertEqual(start.status_code, 200)
        started_trip = start.json()
        documents = {document["name"]: document["status"] for document in started_trip["documents"]}
        self.assertTrue(started_trip["waiting_running"])
        self.assertGreaterEqual(started_trip["waiting_minutes"], 110)
        self.assertEqual(documents["Waiting proof"], "Uploaded")
        self.assertEqual(started_trip["events"][0]["label"], "Waiting started")

        # Starting again while a clock is running is rejected.
        conflict = self.client.post(
            "/trips/TRP-4816/actions",
            json={"action": "waiting_started"},
        )
        self.assertEqual(conflict.status_code, 400)

        stop = self.client.post(
            "/trips/TRP-4816/actions",
            json={"action": "waiting_ended"},
        )
        self.assertEqual(stop.status_code, 200)
        stopped_trip = stop.json()
        self.assertFalse(stopped_trip["waiting_running"])
        self.assertEqual(stopped_trip["events"][0]["label"], "Waiting ended")

        # Stopping with no clock running is rejected.
        no_clock = self.client.post(
            "/trips/TRP-4816/actions",
            json={"action": "waiting_ended"},
        )
        self.assertEqual(no_clock.status_code, 400)

    def test_driver_location_and_callback_actions_create_events(self) -> None:
        create_response = self.client.post(
            "/trips",
            json={
                "route": "Indore -> Bhopal",
                "truck": "MP09 DR 2244",
                "driver": "Rahul Verma",
                "phone": "+91 91111 22222",
                "customer": "Driver Action Test",
                "value": 42000,
                "expenses": 31000,
            },
        )
        eta_trip_id = create_response.json()["id"]

        location_response = self.client.post(
            f"/trips/{eta_trip_id}/actions",
            json={"action": "location_shared"},
        )

        self.assertEqual(location_response.status_code, 200)
        location_trip = location_response.json()
        self.assertEqual(location_trip["risk"], "Clean")
        self.assertEqual(location_trip["events"][0]["label"], "Live location shared")

        callback_response = self.client.post(
            f"/trips/{eta_trip_id}/actions",
            json={"action": "callback_requested"},
        )

        self.assertEqual(callback_response.status_code, 200)
        callback_trip = callback_response.json()
        self.assertEqual(callback_trip["events"][0]["label"], "Callback requested")
        self.assertIn("call the driver", callback_trip["next_action"])

    def test_location_shared_with_coordinates_persists_last_known_position(self) -> None:
        before = next(t for t in self.client.get("/trips").json() if t["id"] == "TRP-4821")
        self.assertIsNone(before["last_lat"])

        response = self.client.post(
            "/trips/TRP-4821/actions",
            json={"action": "location_shared", "latitude": 18.5204, "longitude": 73.8567},
        )
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertAlmostEqual(body["last_lat"], 18.5204)
        self.assertAlmostEqual(body["last_lng"], 73.8567)
        self.assertIsNotNone(body["last_location_at"])

        # A location share without coordinates does not wipe the last known fix.
        kept = self.client.post("/trips/TRP-4821/actions", json={"action": "location_shared"}).json()
        self.assertAlmostEqual(kept["last_lat"], 18.5204)

    def test_location_shares_build_a_breadcrumb_trail(self) -> None:
        self.client.post(
            "/trips/TRP-4821/actions",
            json={"action": "location_shared", "latitude": 19.0760, "longitude": 72.8777},
        )
        self.client.post(
            "/trips/TRP-4821/actions",
            json={"action": "location_shared", "latitude": 18.5204, "longitude": 73.8567},
        )
        trip = next(t for t in self.client.get("/trips").json() if t["id"] == "TRP-4821")
        trail = trip["trail"]
        self.assertEqual(len(trail), 2)
        # Oldest fix first.
        self.assertAlmostEqual(trail[0]["lat"], 19.0760)
        self.assertAlmostEqual(trail[1]["lat"], 18.5204)
        self.assertIsNotNone(trail[1]["recorded_at"])

        # A share without coordinates adds no breadcrumb.
        self.client.post("/trips/TRP-4821/actions", json={"action": "location_shared"})
        trip_after = next(t for t in self.client.get("/trips").json() if t["id"] == "TRP-4821")
        self.assertEqual(len(trip_after["trail"]), 2)

    def test_customer_update_generation_returns_message_and_event(self) -> None:
        response = self.client.post("/trips/TRP-4821/customer-update")

        self.assertEqual(response.status_code, 200)
        update = response.json()
        self.assertEqual(update["trip_id"], "TRP-4821")
        self.assertIn("ETA", update["message"])
        self.assertEqual(update["channel"], "WhatsApp")

        trip = next(
            item for item in self.client.get("/trips").json() if item["id"] == "TRP-4821"
        )
        self.assertTrue(
            any(event["label"] == "Customer update generated" for event in trip["events"])
        )

    def test_activity_feed_includes_trip_context(self) -> None:
        response = self.client.get("/activity")

        self.assertEqual(response.status_code, 200)
        activity = response.json()
        self.assertGreater(len(activity), 0)
        self.assertIn("trip_id", activity[0])
        self.assertIn("customer", activity[0])
        self.assertIn("risk", activity[0])

    def test_work_queue_prioritizes_actionable_items(self) -> None:
        response = self.client.get("/work-queue")

        self.assertEqual(response.status_code, 200)
        queue = response.json()
        self.assertGreater(len(queue), 0)
        self.assertEqual(queue[0]["priority"], "High")
        self.assertIn(queue[0]["type"], ["Trip", "Payment", "Compliance"])
        self.assertIn("target_id", queue[0])

    def test_profitability_report_groups_trucks_and_lanes(self) -> None:
        response = self.client.get("/reports/profitability")

        self.assertEqual(response.status_code, 200)
        report = response.json()
        self.assertGreater(len(report), 0)
        self.assertTrue(any(item["group"] == "Truck" for item in report))
        self.assertTrue(any(item["group"] == "Lane" for item in report))
        self.assertIn("margin_percent", report[0])

    def test_recommendations_return_actionable_insights(self) -> None:
        response = self.client.get("/insights/recommendations")

        self.assertEqual(response.status_code, 200)
        insights = response.json()
        self.assertGreater(len(insights), 0)
        self.assertIn("action", insights[0])
        self.assertIn("impact", insights[0])
        self.assertIn(insights[0]["priority"], ["Low", "Medium", "High"])

    def test_document_exceptions_include_trip_context_and_actions(self) -> None:
        response = self.client.get("/documents/exceptions")

        self.assertEqual(response.status_code, 200)
        exceptions = response.json()
        self.assertGreater(len(exceptions), 0)
        self.assertIn("trip_id", exceptions[0])
        self.assertIn("recommended_action", exceptions[0])
        self.assertIn(exceptions[0]["severity"], ["Low", "Medium", "High"])

    def test_data_quality_issues_are_available(self) -> None:
        response = self.client.get("/data-quality/issues")

        self.assertEqual(response.status_code, 200)
        issues = response.json()
        self.assertIsInstance(issues, list)
        if issues:
            self.assertIn("recommended_action", issues[0])
            self.assertIn(issues[0]["severity"], ["Low", "Medium", "High"])

    def test_settlement_csv_and_operations_health_are_available(self) -> None:
        csv_response = self.client.get("/reports/settlements.csv")
        self.assertEqual(csv_response.status_code, 200)
        self.assertIn("trip_id,route,truck", csv_response.text)

        health_response = self.client.get("/operations/health")
        self.assertEqual(health_response.status_code, 200)
        health = health_response.json()
        self.assertIn("missing_documents", health)
        self.assertIn("payment_followups", health)

        compliance_response = self.client.get("/vehicles/compliance")
        self.assertEqual(compliance_response.status_code, 200)
        compliance = compliance_response.json()
        self.assertEqual(compliance[0]["severity"], "High")
        self.assertEqual(compliance[0]["status"], "Open")

        update_response = self.client.post(
            f"/vehicles/compliance/{compliance[0]['id']}/actions",
            json={"action": "start"},
        )
        self.assertEqual(update_response.status_code, 200)
        self.assertEqual(update_response.json()["status"], "In progress")

        resolve_response = self.client.post(
            f"/vehicles/compliance/{compliance[0]['id']}/actions",
            json={"action": "resolve"},
        )
        self.assertEqual(resolve_response.status_code, 200)
        self.assertEqual(resolve_response.json()["status"], "Resolved")

    def test_summary_and_operations_health_handle_empty_database(self) -> None:
        with api.db() as connection:
            connection.execute("DELETE FROM trip_documents")
            connection.execute("DELETE FROM trip_events")
            connection.execute("DELETE FROM payment_followups")
            connection.execute("DELETE FROM trips")

        summary = self.client.get("/summary")
        self.assertEqual(summary.status_code, 200)
        self.assertEqual(summary.json()["pod_completion_percent"], 0)

        health = self.client.get("/operations/health")
        self.assertEqual(health.status_code, 200)
        self.assertEqual(health.json()["pod_completion_percent"], 0)


    def test_proof_pack_bundles_the_audit_trail_and_is_party_scoped(self) -> None:
        response = self.client.get("/trips/TRP-4821/proof-pack")
        self.assertEqual(response.status_code, 200)
        self.assertIn("text/html", response.headers["content-type"])
        body = response.text
        for marker in ("Settlement Proof Pack", "Document proof", "Event timeline", "Claims", "Receivable"):
            self.assertIn(marker, body)
        # The seeded claim on this trip appears in the pack.
        self.assertIn("Waiting hours look higher", body)

        # A non-party cannot pull the proof pack (trip is hidden).
        self.assertEqual(
            self.client.get(
                "/trips/TRP-4816/proof-pack", headers=self.auth_headers("gate@warehouse.test")
            ).status_code,
            404,
        )

    def test_rbac_capabilities_gate_actions_by_role(self) -> None:
        login = self.client.post(
            "/auth/login", json={"email": "driver@sharma.test", "password": "demo1234"}
        ).json()
        self.assertIn("trips.deliver", login["user"]["permissions"])
        self.assertNotIn("trips.finance", login["user"]["permissions"])
        driver = {"Authorization": f"Bearer {login['token']}"}
        finance = self.auth_headers("finance@sharma.test")

        # Driver may deliver/operate but not take payment or create trips.
        self.assertEqual(
            self.client.post("/trips/TRP-4821/actions", json={"action": "mark_delivered"}, headers=driver).status_code,
            200,
        )
        self.assertEqual(
            self.client.post("/trips/TRP-4821/actions", json={"action": "payment_received"}, headers=driver).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                "/trips",
                json={"route": "A -> B", "truck": "T", "driver": "D", "customer": "C", "value": 1000},
                headers=finance,
            ).status_code,
            403,
        )
        # Finance may edit settlement; driver may not.
        self.assertEqual(
            self.client.post(
                "/trips/TRP-4821/settlement/lines",
                json={"kind": "accessorial", "label": "Toll", "amount": 500},
                headers=driver,
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                "/trips/TRP-4821/settlement/lines",
                json={"kind": "accessorial", "label": "Toll", "amount": 500},
                headers=finance,
            ).status_code,
            201,
        )

    def test_mark_delivered_and_lane_sla_report(self) -> None:
        # The seeded delivered trip (Chennai -> Hosur) is on time.
        sla = {row["lane"]: row for row in self.client.get("/reports/lane-sla").json()}
        self.assertIn("Chennai -> Hosur", sla)
        self.assertEqual(sla["Chennai -> Hosur"]["delivered_trips"], 1)
        self.assertEqual(sla["Chennai -> Hosur"]["on_time_percent"], 100)
        self.assertGreater(sla["Chennai -> Hosur"]["avg_cycle_hours"], 0)

        # Marking another trip delivered adds its lane to the report.
        delivered = self.client.post("/trips/TRP-4821/actions", json={"action": "mark_delivered"})
        self.assertEqual(delivered.status_code, 200)
        self.assertEqual(delivered.json()["status"], "Delivered")
        self.assertIsNotNone(delivered.json()["delivered_at"])
        self.assertTrue(any(e["label"] == "Delivered" for e in delivered.json()["events"]))

        lanes = {row["lane"] for row in self.client.get("/reports/lane-sla").json()}
        self.assertIn("Delhi -> Pune", lanes)

    def test_inbox_is_capability_and_party_aware(self) -> None:
        # The transporter admin can verify docs and respond to the shipper's claim.
        ops = self.client.get("/inbox").json()
        self.assertTrue(any(i["kind"] == "claim" for i in ops))
        self.assertTrue(any(i["kind"] == "document" for i in ops))

        # The driver has none of those capabilities -> empty inbox.
        driver = self.client.get("/inbox", headers=self.auth_headers("driver@sharma.test")).json()
        self.assertEqual(driver, [])

        # The shipper raised the claim, so it is not asked to "respond" to its own.
        apex = self.client.get("/inbox", headers=self.auth_headers("logistics@apex.test")).json()
        self.assertFalse(any(i["kind"] == "claim" for i in apex))

    def test_ledger_groups_receivables_by_counterparty(self) -> None:
        ledger = {row["counterparty"]: row for row in self.client.get("/reports/ledger").json()}
        self.assertIn("Apex Auto Components", ledger)
        self.assertIn("Veda Retail DC", ledger)
        # Apex's trip carries the seeded open claim and is unpaid (outstanding > 0).
        apex = ledger["Apex Auto Components"]
        self.assertEqual(apex["open_claims"], 1)
        self.assertGreater(apex["outstanding_rupees"], 0)
        for field in ("trip_count", "overdue_rupees", "paid_rupees", "avg_payment_age_days"):
            self.assertIn(field, apex)

        # Scoped to the viewer: the Apex shipper only sees its own statement.
        apex_view = self.client.get(
            "/reports/ledger", headers=self.auth_headers("logistics@apex.test")
        ).json()
        self.assertEqual([row["counterparty"] for row in apex_view], ["Apex Auto Components"])

    def test_operations_summary_reports_org_scoped_analytics(self) -> None:
        summary = self.client.get("/reports/operations-summary").json()
        self.assertEqual(summary["trip_count"], 2)  # transporter sees both demo trips
        self.assertEqual(summary["open_claims"], 1)
        self.assertEqual(summary["claim_rate_percent"], 50)  # 1 of 2 trips has a claim
        for field in ("proof_completeness_percent", "waiting_recoverable_rupees", "margin_rupees"):
            self.assertIn(field, summary)

        # The shipper only sees its own trip, which carries the claim -> 100%.
        apex = self.client.get(
            "/reports/operations-summary", headers=self.auth_headers("logistics@apex.test")
        ).json()
        self.assertEqual(apex["trip_count"], 1)
        self.assertEqual(apex["claim_rate_percent"], 100)

    def test_counterparty_scorecard_scores_partners_and_is_org_scoped(self) -> None:
        rows = {row["counterparty"]: row for row in self.client.get("/reports/counterparties").json()}
        self.assertIn("Apex Auto Components", rows)
        self.assertIn("Veda Retail DC", rows)
        apex = rows["Apex Auto Components"]
        # Apex's trip carries the seeded open claim.
        self.assertGreaterEqual(apex["claim_count"], 1)
        for field in (
            "trip_count",
            "delivered_count",
            "on_time_percent",
            "pod_verified_percent",
            "outstanding_rupees",
            "reliability_score",
        ):
            self.assertIn(field, apex)
        self.assertGreaterEqual(apex["reliability_score"], 0)
        self.assertLessEqual(apex["reliability_score"], 100)

        # CSV mirror is available with the score column.
        csv_response = self.client.get("/reports/counterparties.csv")
        self.assertEqual(csv_response.status_code, 200)
        self.assertIn("reliability_score", csv_response.text.splitlines()[0])

        # Scoped to the viewer: the Apex shipper only sees its own scorecard row.
        apex_view = self.client.get(
            "/reports/counterparties", headers=self.auth_headers("logistics@apex.test")
        ).json()
        self.assertEqual([row["counterparty"] for row in apex_view], ["Apex Auto Components"])

    def test_stale_claims_surface_in_summary_inbox_and_insights(self) -> None:
        # Fresh seed: the seeded claim is only hours old, so nothing is stale yet.
        summary = self.client.get("/reports/operations-summary").json()
        self.assertIn("stale_claims", summary)
        self.assertEqual(summary["stale_claims"], 0)

        # Backdate the open claim past the stale threshold.
        with api.db() as connection:
            connection.execute(
                "UPDATE claims SET created_at = ? WHERE id = ?",
                (api.iso_days_ago(api.CLAIM_STALE_DAYS + 2), "clm-TRP-4821-1"),
            )

        summary = self.client.get("/reports/operations-summary").json()
        self.assertEqual(summary["stale_claims"], 1)

        # The transporter is the counterparty (not the raiser) and can respond, so the
        # stale claim shows up as a High-priority inbox item flagged "stale".
        inbox = self.client.get("/inbox").json()
        claim_items = [item for item in inbox if item["kind"] == "claim"]
        self.assertTrue(claim_items)
        self.assertTrue(all(item["priority"] == "High" for item in claim_items))
        self.assertTrue(any("stale" in item["detail"] for item in claim_items))

        # And it drives a recommendation in the insights engine.
        insights = self.client.get("/insights/recommendations").json()
        self.assertTrue(any(item["id"] == "insight-stale-claims" for item in insights))

    def test_created_trip_assigns_party_orgs_for_cross_org_visibility(self) -> None:
        # The counterparties endpoint offers other orgs to assign, never the viewer's own.
        orgs = self.client.get("/orgs/counterparties").json()
        types = {org["type"] for org in orgs}
        self.assertIn("shipper", types)
        self.assertIn("warehouse", types)
        self.assertTrue(all(org["type"] != "transporter" for org in orgs))

        # Explicitly assign a shipper and warehouse even though the customer name
        # matches no org, so name-based auto-linking would not have found them.
        shared = self.client.post(
            "/trips",
            json={
                "route": "Pune -> Surat",
                "truck": "MH12 ZZ 0001",
                "driver": "Test Driver",
                "customer": "Unmatched Shipper Name",
                "value": 60000,
                "shipper_org_id": "ORG-APEX",
                "warehouse_org_id": "ORG-PUNE-WH",
            },
        )
        self.assertEqual(shared.status_code, 201, shared.text)
        shared_id = shared.json()["id"]
        self.assertEqual(shared.json()["shipper_org_id"], "ORG-APEX")
        self.assertEqual(shared.json()["warehouse_org_id"], "ORG-PUNE-WH")

        # A trip created without a warehouse party stays invisible to the warehouse org.
        private = self.client.post(
            "/trips",
            json={
                "route": "Pune -> Nashik",
                "truck": "MH12 ZZ 0002",
                "driver": "Solo",
                "customer": "Unmatched Shipper Name",
                "value": 40000,
            },
        )
        private_id = private.json()["id"]

        # Both assigned parties see the shared trip despite the unmatched customer name.
        for email in ("logistics@apex.test", "gate@warehouse.test"):
            ids = {trip["id"] for trip in self.client.get("/trips", headers=self.auth_headers(email)).json()}
            self.assertIn(shared_id, ids, email)

        # The warehouse-less trip is not exposed to the warehouse org.
        gate_ids = {
            trip["id"]
            for trip in self.client.get("/trips", headers=self.auth_headers("gate@warehouse.test")).json()
        }
        self.assertNotIn(private_id, gate_ids)

    def test_document_scan_extracts_fields_and_applies_reference(self) -> None:
        import services.api.ocr as ocr_mod

        sample = "LR No: BLR-44821\nVehicle No: MH12AB1234\nEWB No: 1234 5678 9012"
        original_run, original_engine = ocr_mod.run_ocr, ocr_mod.ocr_engine_name
        ocr_mod.run_ocr = lambda _data: sample
        ocr_mod.ocr_engine_name = lambda: "stub-engine"
        try:
            trip = next(t for t in self.client.get("/trips").json() if t["id"] == "TRP-4821")
            pod = next(doc for doc in trip["documents"] if doc["name"] == "POD")
            resp = self.client.post(
                f"/trips/TRP-4821/documents/{pod['id']}/scan",
                files={"file": ("pod.jpg", b"fakebytes", "image/jpeg")},
                data={"apply": "true"},
            )
            self.assertEqual(resp.status_code, 200, resp.text)
            body = resp.json()
            self.assertEqual(body["engine"], "stub-engine")
            self.assertEqual(body["fields"]["lr_number"], "BLR-44821")
            self.assertEqual(body["fields"]["vehicle_number"], "MH12AB1234")
            # POD documents key off the LR / consignment number.
            self.assertEqual(body["suggested_reference"], "BLR-44821")
            self.assertTrue(body["applied"])

            updated = next(t for t in self.client.get("/trips").json() if t["id"] == "TRP-4821")
            updated_pod = next(doc for doc in updated["documents"] if doc["name"] == "POD")
            self.assertEqual(updated_pod["status"], "Uploaded")
            self.assertEqual(updated_pod["reference"], "BLR-44821")
        finally:
            ocr_mod.run_ocr, ocr_mod.ocr_engine_name = original_run, original_engine

    def test_document_scan_degrades_when_no_ocr_engine_installed(self) -> None:
        import services.api.ocr as ocr_mod

        original_run, original_engine = ocr_mod.run_ocr, ocr_mod.ocr_engine_name
        ocr_mod.run_ocr = lambda _data: None
        ocr_mod.ocr_engine_name = lambda: None
        try:
            trip = next(t for t in self.client.get("/trips").json() if t["id"] == "TRP-4821")
            pod = next(doc for doc in trip["documents"] if doc["name"] == "POD")
            resp = self.client.post(
                f"/trips/TRP-4821/documents/{pod['id']}/scan",
                files={"file": ("pod.jpg", b"fakebytes", "image/jpeg")},
                data={"apply": "false"},
            )
            self.assertEqual(resp.status_code, 200, resp.text)
            body = resp.json()
            self.assertIsNone(body["engine"])
            self.assertFalse(body["applied"])
            self.assertIn("No OCR engine", body["message"])
        finally:
            ocr_mod.run_ocr, ocr_mod.ocr_engine_name = original_run, original_engine

    def test_document_file_upload_stores_and_serves_the_file(self) -> None:
        import shutil
        import tempfile
        from pathlib import Path as _Path

        import services.api.storage as storage_mod

        original_dir = storage_mod.UPLOAD_DIR
        tmp = _Path(tempfile.mkdtemp(prefix="sf-uploads-")).resolve()
        storage_mod.UPLOAD_DIR = tmp
        try:
            trip = next(t for t in self.client.get("/trips").json() if t["id"] == "TRP-4821")
            pod = next(doc for doc in trip["documents"] if doc["name"] == "POD")
            payload = b"\x89PNG\r\n\x1a\n-fake-proof-image-bytes"
            resp = self.client.post(
                f"/trips/TRP-4821/documents/{pod['id']}/file",
                files={"file": ("pod.png", payload, "image/png")},
            )
            self.assertEqual(resp.status_code, 200, resp.text)
            updated_pod = next(d for d in resp.json()["documents"] if d["name"] == "POD")
            self.assertEqual(updated_pod["status"], "Uploaded")
            self.assertTrue(updated_pod["has_file"])
            self.assertTrue(updated_pod["file_url"])

            # An authenticated party to the trip gets the exact bytes back.
            served = self.client.get(updated_pod["file_url"])
            self.assertEqual(served.status_code, 200, served.text)
            self.assertEqual(served.content, payload)

            # The link is NOT tokenless: an unauthenticated request is rejected, so a
            # leaked URL can't be replayed by another org.
            unauth = TestClient(api.app)
            try:
                self.assertIn(unauth.get(updated_pod["file_url"]).status_code, (401, 403))
            finally:
                unauth.close()

            # The proof pack inlines the image as a base64 data URI (self-contained,
            # no tokenless file link that could leak the document cross-org).
            pack = self.client.get("/trips/TRP-4821/proof-pack")
            self.assertEqual(pack.status_code, 200, pack.text)
            self.assertIn("data:image/png;base64,", pack.text)
            self.assertNotIn("/file?", pack.text)
        finally:
            storage_mod.UPLOAD_DIR = original_dir
            shutil.rmtree(tmp, ignore_errors=True)

    def test_non_image_document_upload_is_rejected(self) -> None:
        trip = next(t for t in self.client.get("/trips").json() if t["id"] == "TRP-4821")
        pod = next(doc for doc in trip["documents"] if doc["name"] == "POD")
        resp = self.client.post(
            f"/trips/TRP-4821/documents/{pod['id']}/file",
            files={"file": ("notes.txt", b"not an image", "text/plain")},
        )
        self.assertEqual(resp.status_code, 400, resp.text)

    def test_partial_payment_marks_partially_paid_then_paid(self) -> None:
        settlement = self.client.get("/trips/TRP-4821/settlement").json()
        receivable = settlement["receivable"]
        self.assertEqual(settlement["amount_paid"], 0)
        self.assertEqual(settlement["amount_outstanding"], receivable)

        half = receivable // 2
        first = self.client.post(
            "/trips/TRP-4821/actions", json={"action": "payment_received", "amount": half}
        )
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(first.json()["invoice"], "Partially paid")
        self.assertEqual(first.json()["amount_paid"], half)

        mid = self.client.get("/trips/TRP-4821/settlement").json()
        self.assertEqual(mid["amount_paid"], half)
        self.assertEqual(mid["amount_outstanding"], receivable - half)

        # Omitting the amount clears the remaining balance.
        second = self.client.post("/trips/TRP-4821/actions", json={"action": "payment_received"})
        self.assertEqual(second.status_code, 200, second.text)
        self.assertEqual(second.json()["invoice"], "Paid")
        self.assertEqual(self.client.get("/trips/TRP-4821/settlement").json()["amount_outstanding"], 0)

    def test_zero_payment_amount_is_rejected(self) -> None:
        resp = self.client.post(
            "/trips/TRP-4821/actions", json={"action": "payment_received", "amount": 0}
        )
        self.assertEqual(resp.status_code, 400, resp.text)

    def test_damage_hold_blocks_then_clears_settlement(self) -> None:
        hold = self.client.post("/trips/TRP-4816/actions", json={"action": "damage_hold"})
        self.assertEqual(hold.status_code, 200, hold.text)
        trip = hold.json()
        self.assertEqual(trip["settlement_hold"], "Damage hold")
        self.assertEqual(trip["readiness"]["status"], "Blocked")
        self.assertTrue(any("on hold" in b.lower() for b in trip["readiness"]["blockers"]))

        clear = self.client.post("/trips/TRP-4816/actions", json={"action": "clear_hold"})
        self.assertEqual(clear.status_code, 200, clear.text)
        cleared = clear.json()
        self.assertIsNone(cleared["settlement_hold"])
        self.assertFalse(any("on hold" in b.lower() for b in cleared["readiness"]["blockers"]))

    def test_clear_hold_without_a_hold_is_rejected(self) -> None:
        resp = self.client.post("/trips/TRP-4821/actions", json={"action": "clear_hold"})
        self.assertEqual(resp.status_code, 400, resp.text)

    def test_pod_rejected_puts_trip_on_hold(self) -> None:
        resp = self.client.post("/trips/TRP-4821/actions", json={"action": "pod_rejected"})
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()["settlement_hold"], "POD rejected")

    def test_sandbox_payout_lifecycle_initiates_then_settles_the_receivable(self) -> None:
        # Settlement value for the receivable assertion.
        settlement = self.client.get("/trips/TRP-4821/settlement").json()

        initiate = self.client.post("/trips/TRP-4821/payout")
        self.assertEqual(initiate.status_code, 201, initiate.text)
        payout = initiate.json()
        self.assertEqual(payout["status"], "Processing")
        self.assertEqual(payout["amount"], settlement["receivable"])
        self.assertTrue(payout["provider_ref"].startswith("SANDBOX-"))

        # A second concurrent initiation is rejected.
        self.assertEqual(self.client.post("/trips/TRP-4821/payout").status_code, 400)

        listed = self.client.get("/trips/TRP-4821/payouts").json()
        self.assertEqual([p["id"] for p in listed], [payout["id"]])

        settle = self.client.post(f"/payouts/{payout['id']}/settle")
        self.assertEqual(settle.status_code, 200, settle.text)
        self.assertEqual(settle.json()["status"], "Settled")
        self.assertIsNotNone(settle.json()["settled_at"])

        # Settling closes the receivable on the trip.
        trip = next(t for t in self.client.get("/trips").json() if t["id"] == "TRP-4821")
        self.assertEqual(trip["invoice"], "Paid")

        # A settled payout cannot be settled again, and a paid trip rejects new payouts.
        self.assertEqual(self.client.post(f"/payouts/{payout['id']}/settle").status_code, 400)
        self.assertEqual(self.client.post("/trips/TRP-4821/payout").status_code, 400)

    def test_payout_requires_finance_capability_and_party_scope(self) -> None:
        # The warehouse gate has no finance capability -> 403.
        gate = self.auth_headers("gate@warehouse.test")
        self.assertEqual(self.client.post("/trips/TRP-4821/payout", headers=gate).status_code, 403)

    def test_rate_limit_returns_429_when_a_client_floods(self) -> None:
        original_max = api.RATE_LIMIT_MAX
        api.RATE_LIMIT_MAX = 5
        api._rate_buckets.clear()
        try:
            codes = [self.client.get("/health").status_code for _ in range(8)]
            self.assertEqual(codes[:5], [200, 200, 200, 200, 200])
            self.assertEqual(codes[5], 429)
        finally:
            api.RATE_LIMIT_MAX = original_max
            api._rate_buckets.clear()

    def test_settlement_readiness_reflects_proof_claim_and_invoice_state(self) -> None:
        # Seeded TRP-4821: POD missing, waiting running, an open claim -> Blocked.
        trip = next(t for t in self.client.get("/trips").json() if t["id"] == "TRP-4821")
        self.assertEqual(trip["readiness"]["status"], "Blocked")
        self.assertIn("POD not verified", trip["readiness"]["blockers"])
        self.assertTrue(any("open claim" in b for b in trip["readiness"]["blockers"]))

        # A trip with all required docs verified, no waiting, approved invoice -> Ready.
        new_id = self.client.post(
            "/trips",
            json={"route": "A -> B", "truck": "T1", "driver": "D", "customer": "Apex Auto Components", "value": 40000},
        ).json()["id"]
        new_trip = next(t for t in self.client.get("/trips").json() if t["id"] == new_id)
        for document in new_trip["documents"]:
            if document["name"] in ("LR / Bilty", "E-way bill", "POD"):
                self.client.post(f"/trips/{new_id}/documents/{document['id']}", json={"action": "upload"})
                self.client.post(f"/trips/{new_id}/documents/{document['id']}", json={"action": "verify"})
        with api.db() as connection:
            connection.execute("UPDATE trips SET invoice = 'Approved' WHERE id = ?", (new_id,))
        ready = next(t for t in self.client.get("/trips").json() if t["id"] == new_id)
        self.assertEqual(ready["readiness"]["status"], "Ready")
        self.assertEqual(ready["readiness"]["blockers"], [])

    def test_document_upload_and_verify_record_proof_attribution(self) -> None:
        trip = next(t for t in self.client.get("/trips").json() if t["id"] == "TRP-4821")
        pod = next(d for d in trip["documents"] if d["name"] == "POD")
        self.assertEqual(pod["status"], "Missing")

        uploaded = self.client.post(
            f"/trips/TRP-4821/documents/{pod['id']}",
            json={"action": "upload", "reference": "pod-4821.jpg", "note": "signed at gate"},
        )
        self.assertEqual(uploaded.status_code, 200)
        pod_after = next(d for d in uploaded.json()["documents"] if d["name"] == "POD")
        self.assertEqual(pod_after["status"], "Uploaded")
        self.assertEqual(pod_after["uploaded_by_org_id"], "ORG-SHARMA")
        self.assertEqual(pod_after["reference"], "pod-4821.jpg")
        self.assertIsNotNone(pod_after["uploaded_at"])
        self.assertTrue(any(e["label"] == "POD uploaded" for e in uploaded.json()["events"]))

        # A different party verifies; the upload reference is preserved.
        verified = self.client.post(
            f"/trips/TRP-4821/documents/{pod['id']}",
            json={"action": "verify"},
            headers=self.auth_headers("logistics@apex.test"),
        )
        pod_verified = next(d for d in verified.json()["documents"] if d["name"] == "POD")
        self.assertEqual(pod_verified["status"], "Verified")
        self.assertEqual(pod_verified["verified_by_org_id"], "ORG-APEX")
        self.assertEqual(pod_verified["reference"], "pod-4821.jpg")

    def test_document_endpoint_enforces_party_and_upload_before_verify(self) -> None:
        # The warehouse gate can upload documents but is not a party to TRP-4816,
        # so the trip is hidden (404) rather than leaking its existence.
        self.assertEqual(
            self.client.post(
                "/trips/TRP-4816/documents/doc-4816-pod",
                json={"action": "upload"},
                headers=self.auth_headers("gate@warehouse.test"),
            ).status_code,
            404,
        )
        # An unknown document id is a 404.
        self.assertEqual(
            self.client.post("/trips/TRP-4821/documents/nope", json={"action": "upload"}).status_code,
            404,
        )
        # A still-missing document cannot be verified.
        invoice = next(
            d
            for t in self.client.get("/trips").json()
            if t["id"] == "TRP-4821"
            for d in t["documents"]
            if d["name"] == "Invoice"
        )
        self.assertEqual(
            self.client.post(
                f"/trips/TRP-4821/documents/{invoice['id']}", json={"action": "verify"}
            ).status_code,
            400,
        )

    def test_payment_age_is_computed_from_invoice_raised_date(self) -> None:
        create = self.client.post(
            "/trips",
            json={"route": "Pune -> Surat", "truck": "MH14 X 1", "driver": "D", "customer": "C", "value": 50000},
        )
        trip_id = create.json()["id"]
        self.assertEqual(create.json()["payment_age_days"], 0)  # not raised yet

        self.client.post(f"/trips/{trip_id}/actions", json={"action": "pod_verified"})
        raised = next(t for t in self.client.get("/trips").json() if t["id"] == trip_id)
        self.assertEqual(raised["invoice"], "Raised")
        self.assertEqual(raised["payment_age_days"], 0)
        self.assertIsNotNone(raised["invoice_raised_at"])

        # Back-date the invoice; the age must move with real time, not a stored counter.
        with api.db() as connection:
            connection.execute(
                "UPDATE trips SET invoice_raised_at = ? WHERE id = ?",
                (api.iso_days_ago(25), trip_id),
            )
        aged = next(t for t in self.client.get("/trips").json() if t["id"] == trip_id)
        self.assertGreaterEqual(aged["payment_age_days"], 24)
        followup = next(f for f in self.client.get("/payments/followups").json() if f["trip_id"] == trip_id)
        self.assertEqual(followup["priority"], "High")

        # Once paid, the receivable has no age.
        self.client.post(f"/trips/{trip_id}/actions", json={"action": "payment_received"})
        paid = next(t for t in self.client.get("/trips").json() if t["id"] == trip_id)
        self.assertEqual(paid["payment_age_days"], 0)

    def test_settlement_lines_change_receivable_and_enforce_ownership(self) -> None:
        apex = self.auth_headers("logistics@apex.test")
        base = self.client.get("/trips/TRP-4821/settlement").json()["receivable"]

        added = self.client.post(
            "/trips/TRP-4821/settlement/lines",
            json={"kind": "accessorial", "label": "Toll + parking", "amount": 1500},
        )
        self.assertEqual(added.status_code, 201)
        self.assertEqual(added.json()["receivable"], base + 1500)
        self.assertEqual(added.json()["accessorial_total"], 1500)
        line_id = added.json()["accessorials"][0]["id"]

        deducted = self.client.post(
            "/trips/TRP-4821/settlement/lines",
            json={"kind": "deduction", "label": "Shortage 1 carton", "amount": 2000},
            headers=apex,
        )
        self.assertEqual(deducted.json()["receivable"], base + 1500 - 2000)

        # Only the creating org can remove its line.
        self.assertEqual(
            self.client.delete(f"/trips/TRP-4821/settlement/lines/{line_id}", headers=apex).status_code,
            403,
        )
        self.assertEqual(
            self.client.delete(f"/trips/TRP-4821/settlement/lines/{line_id}").status_code, 200
        )

        # Invalid input is rejected.
        self.assertEqual(
            self.client.post(
                "/trips/TRP-4821/settlement/lines", json={"kind": "deduction", "label": "x", "amount": 0}
            ).status_code,
            400,
        )

    def test_resolving_claim_with_adjustment_posts_a_locked_settlement_line(self) -> None:
        resolved = self.client.post(
            "/claims/clm-TRP-4821-1/status",
            json={"status": "Resolved", "adjustment_kind": "deduction", "adjustment_amount": 5000},
        )
        self.assertEqual(resolved.status_code, 200)
        self.assertEqual(resolved.json()["status"], "Resolved")

        settlement = self.client.get("/trips/TRP-4821/settlement").json()
        claim_lines = [line for line in settlement["deductions"] if line["source"] == "claim"]
        self.assertEqual(len(claim_lines), 1)
        self.assertEqual(claim_lines[0]["amount"], 5000)

        # Claim-sourced lines cannot be removed by hand.
        self.assertEqual(
            self.client.delete(
                f"/trips/TRP-4821/settlement/lines/{claim_lines[0]['id']}"
            ).status_code,
            400,
        )

    def test_seeded_claim_is_visible_to_both_parties_with_thread(self) -> None:
        # The seed claim is raised by Apex (shipper) on TRP-4821, on which both
        # Apex and the transporter are parties.
        for email in ("ops@sharma.test", "logistics@apex.test"):
            claims = self.client.get("/claims", headers=self.auth_headers(email)).json()
            self.assertTrue(any(d["id"] == "clm-TRP-4821-1" for d in claims), email)

        detail = self.client.get(
            "/claims/clm-TRP-4821-1", headers=self.auth_headers("logistics@apex.test")
        ).json()
        self.assertEqual(detail["status"], "Under review")
        self.assertEqual(detail["category"], "Waiting charges")
        self.assertGreaterEqual(detail["message_count"], 3)
        self.assertEqual(len(detail["messages"]), detail["message_count"])

    def test_claim_open_comment_and_resolution_flow(self) -> None:
        apex = self.auth_headers("logistics@apex.test")

        opened = self.client.post(
            "/trips/TRP-4821/claims",
            json={
                "category": "Shortage",
                "subject": "Short by 2 cartons",
                "body": "Consignee counted 2 fewer cartons than the LR.",
                "claimed_amount": 5000,
            },
            headers=apex,
        )
        self.assertEqual(opened.status_code, 201)
        claim_id = opened.json()["id"]
        self.assertEqual(opened.json()["status"], "Open")

        # The raiser cannot resolve their own claim; the counterparty can.
        self.assertEqual(
            self.client.post(f"/claims/{claim_id}/status", json={"status": "Resolved"}, headers=apex).status_code,
            403,
        )
        resolved = self.client.post(
            f"/claims/{claim_id}/status",
            json={"status": "Resolved", "note": "Credit note issued."},
            headers={"Authorization": self.client.headers["Authorization"]},  # transporter admin
        )
        self.assertEqual(resolved.status_code, 200)
        self.assertEqual(resolved.json()["status"], "Resolved")

        # No further messages can be posted to a closed claim.
        self.assertEqual(
            self.client.post(f"/claims/{claim_id}/messages", json={"body": "more"}, headers=apex).status_code,
            400,
        )

        # Opening the claim left an auditable trip event.
        activity = self.client.get("/activity", headers=apex).json()
        self.assertTrue(any(item["label"] == "Claim opened" for item in activity))

    def test_claims_are_scoped_to_trip_parties(self) -> None:
        # Veda's finance-less shipper org is not party to TRP-4821, so it must not
        # see that trip's claims nor reach them by id.
        veda = self.auth_headers("logistics@apex.test")  # Apex IS a party; sanity that it sees one
        self.assertTrue(self.client.get("/claims", headers=veda).json())

        # A shipper cannot open a claim on a trip it is not party to.
        forbidden = self.client.post(
            "/trips/TRP-4816/claims",
            json={"category": "Rate", "subject": "x", "body": "y"},
            headers=self.auth_headers("logistics@apex.test"),
        )
        self.assertEqual(forbidden.status_code, 404)

    def test_login_returns_token_and_user_context(self) -> None:
        response = self.client.post(
            "/auth/login", json={"email": "ops@sharma.test", "password": "demo1234"}
        )
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertIn("token", body)
        self.assertEqual(body["user"]["org_type"], "transporter")
        self.assertEqual(body["user"]["org_name"], "Sharma Transport Co")

        bad = self.client.post(
            "/auth/login", json={"email": "ops@sharma.test", "password": "nope"}
        )
        self.assertEqual(bad.status_code, 401)

    def test_repeated_failed_logins_are_locked_out(self) -> None:
        # Unknown email so this never touches a real seeded account; the lockout is
        # keyed on (email, client-IP) and a successful login would otherwise reset it.
        email = "lockout-probe@example.test"
        for _ in range(5):
            attempt = self.client.post("/auth/login", json={"email": email, "password": "wrong"})
            self.assertEqual(attempt.status_code, 401)
        locked = self.client.post("/auth/login", json={"email": email, "password": "wrong"})
        self.assertEqual(locked.status_code, 429)
        self.assertIn("Retry-After", locked.headers)

    def test_coach_tours_seen_persists_per_account(self) -> None:
        headers = self.auth_headers("ops@sharma.test")
        # Fresh account has seen no tours.
        self.assertEqual(self.client.get("/auth/me", headers=headers).json()["tours_seen"], [])

        marked = self.client.post("/me/coach/dashboard", headers=headers)
        self.assertEqual(marked.status_code, 200)
        self.assertEqual(marked.json(), ["dashboard"])

        # Persisted: a fresh /auth/me (i.e. another browser/session) sees it.
        self.assertEqual(
            self.client.get("/auth/me", headers=headers).json()["tours_seen"], ["dashboard"]
        )
        # Idempotent: re-marking doesn't duplicate, and a second tour appends.
        self.assertEqual(self.client.post("/me/coach/dashboard", headers=headers).json(), ["dashboard"])
        self.assertEqual(
            self.client.post("/me/coach/driver", headers=headers).json(), ["dashboard", "driver"]
        )

    def test_protected_endpoints_require_authentication(self) -> None:
        anon = TestClient(api.app)  # no Authorization header
        self.assertIn(anon.get("/trips").status_code, (401, 403))
        self.assertIn(anon.get("/bootstrap").status_code, (401, 403))
        self.assertEqual(
            anon.get("/trips", headers={"Authorization": "Bearer not-a-real-token"}).status_code,
            401,
        )

    def test_trip_visibility_is_scoped_to_the_viewers_org(self) -> None:
        apex_headers = self.auth_headers("logistics@apex.test")

        trips = self.client.get("/trips", headers=apex_headers).json()
        trip_ids = {trip["id"] for trip in trips}
        self.assertIn("TRP-4821", trip_ids)  # Apex is the shipper on this trip
        self.assertNotIn("TRP-4816", trip_ids)  # Veda's trip must not leak to Apex

        # Apex cannot reach a trip it is not party to, even by direct id.
        self.assertEqual(
            self.client.get("/trips/TRP-4816/settlement", headers=apex_headers).status_code,
            404,
        )
        self.assertEqual(
            self.client.get("/trips/TRP-4821/settlement", headers=apex_headers).status_code,
            200,
        )

        # Shippers cannot create trips and do not see fleet compliance tasks.
        create = self.client.post(
            "/trips",
            json={"route": "A -> B", "truck": "X", "driver": "Y", "customer": "Z", "value": 1000},
            headers=apex_headers,
        )
        self.assertEqual(create.status_code, 403)
        self.assertEqual(self.client.get("/bootstrap", headers=apex_headers).json()["compliance"], [])

    # --- Team management: invites + members ---------------------------------

    def test_admin_invites_teammate_who_accepts_and_joins_the_org(self) -> None:
        # The admin (seed ops@sharma.test) has org.manage; finance does not.
        me = self.client.get("/auth/me").json()
        self.assertIn("org.manage", me["permissions"])

        invite = self.client.post(
            "/org/invites", json={"email": "NewFinance@Sharma.test", "role": "finance"}
        )
        self.assertEqual(invite.status_code, 201, invite.text)
        body = invite.json()
        self.assertEqual(body["email"], "newfinance@sharma.test")  # normalised
        self.assertEqual(body["role"], "finance")
        self.assertEqual(body["status"], "pending")
        self.assertTrue(body["accept_token"])
        self.assertTrue(body["accept_path"].startswith("/accept-invite?token="))

        # It shows up in the pending list, but WITHOUT the token (never re-exposed).
        pending = self.client.get("/org/invites").json()
        self.assertEqual(len(pending), 1)
        self.assertIsNone(pending[0]["accept_token"])

        # Redeem it: a brand-new user is created and logged in immediately.
        accept = self.client.post(
            "/auth/accept-invite",
            json={"token": body["accept_token"], "name": "Neha Finance", "password": "s3cretpw!"},
        )
        self.assertEqual(accept.status_code, 200, accept.text)
        new_user = accept.json()["user"]
        self.assertEqual(new_user["email"], "newfinance@sharma.test")
        self.assertEqual(new_user["org_id"], me["org_id"])
        self.assertEqual(new_user["role"], "finance")
        self.assertIn("trips.finance", new_user["permissions"])

        # The new account's token works, and the member appears on the roster.
        new_headers = {"Authorization": f"Bearer {accept.json()['token']}"}
        self.assertEqual(self.client.get("/auth/me", headers=new_headers).status_code, 200)
        emails = {m["email"] for m in self.client.get("/org/members").json()}
        self.assertIn("newfinance@sharma.test", emails)

        # The invite is consumed: re-list shows nothing pending.
        self.assertEqual(self.client.get("/org/invites").json(), [])

    def test_accept_invite_is_single_use(self) -> None:
        token = self.client.post(
            "/org/invites", json={"email": "once@sharma.test", "role": "driver"}
        ).json()["accept_token"]
        first = self.client.post(
            "/auth/accept-invite",
            json={"token": token, "name": "First", "password": "password1"},
        )
        self.assertEqual(first.status_code, 200)
        second = self.client.post(
            "/auth/accept-invite",
            json={"token": token, "name": "Second", "password": "password2"},
        )
        self.assertIn(second.status_code, (400, 409))

    def test_non_admin_cannot_manage_team(self) -> None:
        finance = self.auth_headers("finance@sharma.test")
        self.assertNotIn("org.manage", self.client.get("/auth/me", headers=finance).json()["permissions"])
        self.assertEqual(self.client.get("/org/members", headers=finance).status_code, 403)
        self.assertEqual(self.client.get("/org/invites", headers=finance).status_code, 403)
        self.assertEqual(
            self.client.post(
                "/org/invites", json={"email": "x@sharma.test", "role": "driver"}, headers=finance
            ).status_code,
            403,
        )

    def test_invite_rejects_existing_email_and_bad_role(self) -> None:
        existing = self.client.post(
            "/org/invites", json={"email": "finance@sharma.test", "role": "driver"}
        )
        self.assertEqual(existing.status_code, 409)

        bad_role = self.client.post(
            "/org/invites", json={"email": "fresh@sharma.test", "role": "superuser"}
        )
        self.assertEqual(bad_role.status_code, 400)

        # A second pending invite for the same email collides on the partial unique index.
        self.client.post("/org/invites", json={"email": "dup@sharma.test", "role": "driver"})
        dup = self.client.post("/org/invites", json={"email": "dup@sharma.test", "role": "driver"})
        self.assertEqual(dup.status_code, 409)

    def test_revoked_invite_cannot_be_accepted(self) -> None:
        invite = self.client.post(
            "/org/invites", json={"email": "revokeme@sharma.test", "role": "driver"}
        ).json()
        revoke = self.client.post(f"/org/invites/{invite['id']}/revoke")
        self.assertEqual(revoke.status_code, 200)
        self.assertEqual(revoke.json()["status"], "revoked")
        self.assertEqual(self.client.get("/org/invites").json(), [])

        blocked = self.client.post(
            "/auth/accept-invite",
            json={"token": invite["accept_token"], "name": "Nope", "password": "password1"},
        )
        self.assertEqual(blocked.status_code, 400)

    # --- HTTP caching of derived read-models --------------------------------

    def test_bootstrap_carries_private_etag(self) -> None:
        response = self.client.get("/bootstrap")
        self.assertEqual(response.status_code, 200)
        self.assertIn("etag", response.headers)
        cache_control = response.headers.get("cache-control", "")
        self.assertIn("private", cache_control)
        self.assertIn("max-age", cache_control)
        self.assertEqual(response.headers.get("vary"), "Authorization")

    def test_conditional_get_returns_304(self) -> None:
        first = self.client.get("/bootstrap")
        etag = first.headers["etag"]
        again = self.client.get("/bootstrap", headers={"If-None-Match": etag})
        self.assertEqual(again.status_code, 304)
        self.assertEqual(again.content, b"")
        self.assertEqual(again.headers.get("etag"), etag)

    def test_mutation_invalidates_etag(self) -> None:
        etag = self.client.get("/bootstrap").headers["etag"]
        # A write changes the derived read-model, so the old ETag must no longer match.
        created = self.client.post(
            "/trips",
            json={
                "route": "Surat -> Vapi",
                "truck": "GJ05 AA 0001",
                "driver": "Etag Tester",
                "customer": "Cache Co",
                "value": 25000,
            },
        )
        self.assertEqual(created.status_code, 201)
        revalidate = self.client.get("/bootstrap", headers={"If-None-Match": etag})
        self.assertEqual(revalidate.status_code, 200)
        self.assertNotEqual(revalidate.headers["etag"], etag)

    def test_identity_and_exports_are_no_store(self) -> None:
        me = self.client.get("/auth/me")
        self.assertIn("no-store", me.headers.get("cache-control", ""))
        csv_export = self.client.get("/reports/settlements.csv")
        self.assertEqual(csv_export.status_code, 200)
        self.assertIn("no-store", csv_export.headers.get("cache-control", ""))

    def test_invites_are_org_scoped(self) -> None:
        # The transporter admin invites someone; the shipper admin must not see it.
        self.client.post("/org/invites", json={"email": "scoped@sharma.test", "role": "driver"})
        # Promote the shipper seed user is not possible here, so assert the shipper
        # logistics user (no org.manage) is simply forbidden — invites never leak.
        apex = self.auth_headers("logistics@apex.test")
        self.assertEqual(self.client.get("/org/invites", headers=apex).status_code, 403)

        # A teammate the admin revokes by a foreign id is a 404 (scoped to own org).
        self.assertEqual(
            self.client.post("/org/invites/inv-does-not-exist/revoke").status_code, 404
        )


if __name__ == "__main__":
    unittest.main()
