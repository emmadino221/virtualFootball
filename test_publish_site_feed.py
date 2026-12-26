import hashlib
import hmac
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import publish_site_feed
from publish_site_feed import build_snapshot


class BuildSnapshotTests(unittest.TestCase):
    def test_publishes_shortlisted_picks_and_settled_scores(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "matches.db"
            connection = sqlite3.connect(database)
            connection.execute(
                """CREATE TABLE matches (
                    id INTEGER PRIMARY KEY, home_team TEXT, away_team TEXT, week TEXT,
                    prediction TEXT, prediction_gg TEXT, confidence REAL, timestamp TEXT,
                    match_status TEXT, live_score TEXT, is_shortlisted INTEGER
                )"""
            )
            connection.executemany(
                "INSERT INTO matches VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                [
                    (1, "HOME", "AWAY", "Week 1", "HOME", "GG", 75.5,
                     "2026-11-01 08:00:00", "UPCOMING", "0 - 0", 1),
                    (2, "Old", "Match", "Week 1", "DRAW", "NG", 60,
                     "2026-11-01 07:00:00", "UPCOMING", "0 - 0", 0),
                    (3, "Reported", "Game", "Week 1", "AWAY", "NG", 83,
                     "2026-11-01 08:01:00", "SETTLED", "1 - 2", 1),
                ],
            )
            connection.commit()
            connection.close()

            snapshot = build_snapshot(database, source_at=1793510400000)

        self.assertEqual(snapshot["version"], 1)
        self.assertEqual(snapshot["sourceId"], "virtualfootball")
        self.assertEqual(snapshot["sourceAt"], 1793510400000)
        self.assertEqual([match["id"] for match in snapshot["matches"]], [3, 1])
        self.assertEqual(snapshot["matches"][0]["status"], "REPORTED")
        self.assertEqual(snapshot["matches"][0]["score"], "1 - 2")
        self.assertEqual(snapshot["matches"][0]["pick"], "AWAY")
        self.assertEqual(snapshot["matches"][1]["confidence"], 75.5)

    def test_rejects_bad_match_timestamps(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "matches.db"
            connection = sqlite3.connect(database)
            connection.execute(
                """CREATE TABLE matches (
                    id INTEGER PRIMARY KEY, home_team TEXT, away_team TEXT, week TEXT,
                    prediction TEXT, prediction_gg TEXT, confidence REAL, timestamp TEXT,
                    match_status TEXT, live_score TEXT, is_shortlisted INTEGER
                )"""
            )
            connection.execute(
                "INSERT INTO matches VALUES (1,'A','B','Week','HOME','GG',50,'bad','UPCOMING','0 - 0',1)"
            )
            connection.commit()
            connection.close()

            with self.assertRaisesRegex(ValueError, "invalid timestamp"):
                build_snapshot(database)

    def test_publishes_over25_pick_and_confidence(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "matches.db"
            connection = sqlite3.connect(database)
            connection.execute(
                """CREATE TABLE matches (
                    id INTEGER PRIMARY KEY, home_team TEXT, away_team TEXT, week TEXT,
                    prediction TEXT, prediction_gg TEXT, confidence REAL, timestamp TEXT,
                    match_status TEXT, live_score TEXT, is_shortlisted INTEGER,
                    website_round TEXT, website_markets TEXT, confidence_over25 REAL, win_rule TEXT
                )"""
            )
            connection.executemany(
                "INSERT INTO matches VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                [
                    (1, "ARS", "CHE", "Wk 1", "HOME", "GG", 55, "2026-11-01 08:00:00", "UPCOMING", "0 - 0", 1,
                     "a" * 32, '["over25"]', 61.5, "odds"),
                    (2, "LIV", "TOT", "Wk 1", "AWAY", "NG", 52, "2026-11-01 08:00:00", "UPCOMING", "0 - 0", 0,
                     "a" * 32, "[]", None, None),
                ],
            )
            connection.commit()
            connection.close()

            snapshot = build_snapshot(database, source_at=1)

        by_id = {match["id"]: match for match in snapshot["matches"]}
        self.assertEqual(by_id[1]["selectedMarkets"], ["over25"])
        self.assertEqual(by_id[1]["over25Confidence"], 61.5)
        self.assertIsNone(by_id[2]["over25Confidence"])
        self.assertEqual(by_id[1]["winRule"], "odds")
        self.assertIsNone(by_id[2]["winRule"])

    def test_publishes_the_price_of_every_goal_market(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "matches.db"
            connection = sqlite3.connect(database)
            connection.execute(
                """CREATE TABLE matches (
                    id INTEGER PRIMARY KEY, home_team TEXT, away_team TEXT, week TEXT,
                    prediction TEXT, prediction_gg TEXT, confidence REAL, timestamp TEXT,
                    match_status TEXT, live_score TEXT, is_shortlisted INTEGER,
                    over_15_odds REAL, under_15_odds REAL, over_25_odds REAL, gg_odds REAL, ng_odds REAL
                )"""
            )
            row = ("ARS", "CHE", "Wk 1", "HOME", "GG", 55, "2026-11-01 08:00:00", "UPCOMING", "0 - 0", 1)
            connection.execute("INSERT INTO matches VALUES (1,?,?,?,?,?,?,?,?,?,?,1.33,3.33,2.08,1.92,1.88)", row)
            connection.execute("INSERT INTO matches VALUES (2,?,?,?,?,?,?,?,?,?,?,0.0,NULL,NULL,0.0,1.5)", row)
            connection.commit()
            connection.close()

            by_id = {match["id"]: match for match in build_snapshot(database)["matches"]}

        self.assertEqual(by_id[1]["prices"], {"over": 1.33, "under": 3.33, "over25": 2.08, "gg": 1.92, "ng": 1.88})
        self.assertEqual(by_id[2]["prices"], {"over": None, "under": None, "over25": None, "gg": None, "ng": 1.5})

    @patch("publish_site_feed.requests.post")
    def test_signs_the_exact_snapshot_body(self, post):
        response = post.return_value
        response.json.return_value = {"ok": True, "received": 1}
        publish_site_feed.FEED_URL = "https://example.test/internal/virtual-football-snapshot"
        publish_site_feed.FEED_SECRET = "test-secret-with-more-than-thirty-two-characters"
        snapshot = {"version": 1, "sourceId": "virtualfootball", "sourceAt": 1, "matches": []}

        publish_site_feed.publish_snapshot(snapshot)

        _, request = post.call_args
        timestamp = request["headers"]["X-Virtual-Timestamp"]
        body = request["data"].decode("utf-8")
        expected = hmac.new(
            publish_site_feed.FEED_SECRET.encode("utf-8"),
            f"{timestamp}.{body}".encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        self.assertEqual(json.loads(body), snapshot)
        self.assertEqual(request["headers"]["X-Virtual-Signature"], expected)


if __name__ == "__main__":
    unittest.main()
