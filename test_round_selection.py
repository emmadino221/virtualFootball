"""The round selection in new.py, from raw odds to the saved rows and the website feed. new.py starts
the generator when it is imported, so its selection block is read from the source and run here."""
import ast
import json
import pathlib
import sqlite3
import tempfile
import unittest
import uuid
from datetime import datetime

from price_picks import WIN_RULE, pick_over15, pick_win
from publish_site_feed import build_snapshot

SOURCE = pathlib.Path(__file__).with_name("new.py").read_text(encoding="utf-8")
TREE = ast.parse(SOURCE)
BLOCK = next(n for n in ast.walk(TREE) if isinstance(n, ast.If) and isinstance(n.test, ast.Name) and n.test.id == "raw_matches")
COLUMNS = next(ast.literal_eval(n.iter) for n in ast.walk(TREE) if isinstance(n, ast.For) and isinstance(n.iter, ast.List) and "win_rule" in ast.dump(n.iter))


def run(matches):
    with tempfile.TemporaryDirectory() as directory:
        path = pathlib.Path(directory) / "matches.db"
        conn = sqlite3.connect(path)
        conn.execute("CREATE TABLE matches (id INTEGER PRIMARY KEY AUTOINCREMENT, home_team TEXT, away_team TEXT, home_odds REAL, draw_odds REAL, away_odds REAL, prediction TEXT, confidence REAL, actual_result TEXT, prediction_status TEXT, timestamp TEXT, week TEXT, live_score TEXT, match_status TEXT, is_shortlisted INTEGER DEFAULT 0)")
        for name, kind in COLUMNS:
            conn.execute(f"ALTER TABLE matches ADD COLUMN {name} {kind}")
        space = {"raw_matches": matches, "predict_with_ai": lambda raw: raw, "week_state": {"all_targets": []}, "uuid": uuid, "json": json, "datetime": datetime,
                 "conn": conn, "cursor": conn.cursor(), "current_week": "Wk 01", "OVER25_MIN_CONFIDENCE": 50,
                 "WIN_RULE": WIN_RULE, "pick_win": pick_win, "pick_over15": pick_over15}
        exec(compile(ast.Module(body=BLOCK.body, type_ignores=[]), "new.py", "exec"), space)
        conn.close()
        return {m["home"]: m for m in build_snapshot(path, source_at=1)["matches"]}


def match(name, home=2.6, away=2.7, over=1.25, under=3.8, **extra):
    return {"home_team": name, "away_team": name + "2", "home_odds": home, "draw_odds": 3.4, "away_odds": away, "over_15_odds": over, "under_15_odds": under,
            "gg_odds": 1.8, "ng_odds": 1.9, "prediction": "HOME", "ai_confidence": 40.0, "prediction_gg": "GG", "ai_confidence_gg": 55.0, "model_valid": True,
            "over15_confidence": 72.0, "over25_confidence": 45.0, **extra}


class RoundSelectionTest(unittest.TestCase):
    def selected(self, feed, market):
        return sorted(name for name, m in feed.items() if market in m["selectedMarkets"])

    def test_win_and_over_follow_the_prices(self):
        feed = run([match("A", ai_confidence=60.0, over15_confidence=90.0, over_25_odds=2.08, under_25_odds=1.75), match("B", home=5.0, away=1.75, prediction="DRAW"),
                    match("C", over=1.10, under=6.5), match("D", over=1.15, under=5.0), match("E", over15_confidence=65.0)])
        self.assertEqual(len(feed), 5, "every match of the round is saved")
        self.assertEqual(feed["A"]["prices"], {"over": 1.25, "under": 3.8, "over25": 2.08, "gg": 1.8, "ng": 1.9})
        self.assertIsNone(feed["B"]["prices"]["over25"], "a match without an Over 2.5 price is still saved")
        self.assertEqual(self.selected(feed, "win"), ["B"])
        self.assertEqual((feed["B"]["pick"], feed["B"]["winOdds"], feed["B"]["winRule"]), ("AWAY", 1.75, "odds"))
        self.assertAlmostEqual(feed["B"]["confidence"], 100 / 1.75 / (1 / 5 + 1 / 3.4 + 1 / 1.75))
        self.assertIsNone(feed["A"]["winRule"])
        self.assertEqual(self.selected(feed, "over"), ["C", "D"])
        self.assertEqual((feed["C"]["goals15"], feed["D"]["goals15"]), ("OVER", "OVER"))
        self.assertAlmostEqual(feed["C"]["over15Confidence"], 100 / 1.10 / (1 / 1.10 + 1 / 6.5))
        self.assertEqual(self.selected(feed, "under"), ["E"], "Under 1.5 still follows the model")
        self.assertEqual((feed["E"]["goals15"], feed["E"]["over15Confidence"]), ("UNDER", 65.0))

    def test_a_missing_goal_price_keeps_the_model_for_over(self):
        feed = run([match("A", over15_confidence=80.0), match("B", over15_confidence=78.0), match("C", over=0.0, under=0.0), match("D", over=1.05, under=9.0)])
        self.assertEqual(self.selected(feed, "over"), ["A", "B"])
        self.assertEqual(feed["A"]["over15Confidence"], 80.0)
        self.assertEqual(len(self.selected(feed, "win")), 1)


if __name__ == "__main__":
    unittest.main()
