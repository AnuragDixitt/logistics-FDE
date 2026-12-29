import unittest

from services.api import db


class TranslateTests(unittest.TestCase):
    """The Postgres wrapper's SQL translation — exercised here without a live
    Postgres, since the API suite runs on SQLite and never hits this path."""

    def test_question_marks_become_percent_s(self) -> None:
        self.assertEqual(
            db._translate("SELECT * FROM trips WHERE id = ? AND status = ?"),
            "SELECT * FROM trips WHERE id = %s AND status = %s",
        )

    def test_literal_percent_is_escaped(self) -> None:
        # LIKE patterns must survive psycopg's %-based paramstyle.
        self.assertEqual(
            db._translate("SELECT id FROM trips WHERE id LIKE 'TRP-%'"),
            "SELECT id FROM trips WHERE id LIKE 'TRP-%%'",
        )

    def test_insert_or_replace_becomes_on_conflict(self) -> None:
        out = db._translate(
            "INSERT OR REPLACE INTO trip_events (id, trip_id, label) VALUES (?, ?, ?)"
        )
        self.assertIn("INSERT INTO trip_events", out)
        self.assertIn("ON CONFLICT (id) DO UPDATE SET", out)
        self.assertIn("trip_id = EXCLUDED.trip_id", out)
        self.assertIn("label = EXCLUDED.label", out)
        self.assertNotIn("EXCLUDED.id", out)  # the conflict key is never self-updated
        self.assertEqual(out.count("%s"), 3)

    def test_create_table_passes_through(self) -> None:
        sql = "CREATE TABLE IF NOT EXISTS trips (id TEXT PRIMARY KEY, value INTEGER)"
        self.assertEqual(db._translate(sql), sql)


class BuilderTests(unittest.TestCase):
    """PyPika builders (SQLite dialect — the active one in tests)."""

    def test_insert_plain_and_upsert(self) -> None:
        self.assertEqual(
            db.insert_sql("trips", ["id", "route"]),
            'INSERT INTO "trips" ("id","route") VALUES (?,?)',
        )
        self.assertTrue(
            db.insert_sql("trips", ["id", "route"], replace=True).startswith(
                'INSERT OR REPLACE INTO "trips"'
            )
        )

    def test_update_sets_then_wheres(self) -> None:
        self.assertEqual(
            db.update_sql("trips", ["invoice", "risk"], ["id"]),
            'UPDATE "trips" SET "invoice"=?,"risk"=? WHERE "id"=?',
        )

    def test_delete_and_select(self) -> None:
        self.assertEqual(db.delete_sql("payouts", ["id"]), 'DELETE FROM "payouts" WHERE "id"=?')
        self.assertEqual(
            db.select_sql("claims", where_columns=["trip_id"], order_by="created_at"),
            'SELECT * FROM "claims" WHERE "trip_id"=? ORDER BY "created_at" ASC',
        )

    def test_hybrid_row_supports_index_key_and_dict(self) -> None:
        row = db.HybridRow(["id", "name"], ["t1", "Pune"])
        self.assertEqual(row[0], "t1")
        self.assertEqual(row["name"], "Pune")
        self.assertEqual(dict(row), {"id": "t1", "name": "Pune"})
        self.assertIn("name", row)


if __name__ == "__main__":
    unittest.main()
