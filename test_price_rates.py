"""The price win rates: every finished match counted once, in the right band, on the right side."""
import random
import sqlite3
import tempfile
import time
import unittest
from contextlib import closing
from pathlib import Path

import price_rates
from price_rates import EDGES, STILL_PLAYING, PriceRates

FIELDS = "home_odds, away_odds, over_15_odds, under_15_odds, over_25_odds, gg_odds, ng_odds, live_score, match_status, timestamp"


class PriceRatesTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "matches.db"
        with closing(sqlite3.connect(self.path)) as db:
            db.execute("CREATE TABLE matches (id INTEGER PRIMARY KEY, home_odds REAL, away_odds REAL, over_15_odds REAL, under_15_odds REAL, over_25_odds REAL, gg_odds REAL, ng_odds REAL, live_score TEXT, match_status TEXT, timestamp TEXT)")
            db.commit()

    def add(self, *rows, filler=STILL_PLAYING):
        with closing(sqlite3.connect(self.path)) as db:
            marks = f"INSERT INTO matches ({FIELDS}) VALUES (?,?,?,?,?,?,?,?,?,?)"
            db.executemany(marks, rows)
            db.executemany(marks, [(None,) * 7 + ("0 - 0", "UPCOMING", "2026-12-26 10:00:00")] * filler)
            db.commit()

    def test_counts_each_side_of_every_market(self):
        day = "2026-12-01 10:00:00"
        self.add((1.95, 3.4, 1.15, 5.3, 2.08, 1.67, 2.2, "2 - 1", "SETTLED", day), (1.9, 3.4, 1.19, 5.3, None, 0.0, 2.2, "0 - 0", "SETTLED", day),
                 (1.95, 3.4, 1.15, 5.3, 2.08, 1.67, 2.2, "3 - 0", "SETTLED", "2026-11-01 10:00:00"), (1.95, 3.4, 1.15, 5.3, 2.08, 1.67, 2.2, "abc", "SETTLED", day))
        counter = PriceRates(self.path)
        expected = {"win": [[1.9, 2.0, 2, 1], [3.0, 3.5, 2, 0]], "over": [[1.1, 1.2, 2, 1]], "over25": [[2.0, 2.2, 1, 1]],
                    "under": [[5.0, 7.0, 2, 1]], "gg": [[1.6, 1.7, 1, 1]], "ng": [[2.2, 2.4, 2, 1]]}
        self.assertEqual(counter.update(), expected)
        self.assertEqual(counter.update(), expected, "nothing is counted twice")
        self.add((2.0, 1.5, None, None, None, None, None, "0 - 2", "SETTLED", day))
        self.assertEqual(counter.update()["win"], [[1.5, 1.6, 1, 1], [1.9, 2.0, 2, 1], [2.0, 2.2, 1, 0], [3.0, 3.5, 2, 0]])

    def test_the_newest_matches_wait_and_an_empty_database_is_fine(self):
        counter = PriceRates(self.path)
        self.assertEqual(counter.update()["win"], [])
        self.add((1.95, 3.4, 1.15, 5.3, None, 1.67, 2.2, "2 - 1", "SETTLED", "2026-12-01 10:00:00"), filler=10)
        self.assertEqual(counter.update()["win"], [])

    def test_a_long_history_is_counted_quickly_in_parts(self):
        dice = random.Random(7)
        self.add(*[(dice.choice([1.5, 2.05]), 4.2, 1.25, 4.0, None, 1.8, 2.0, f"{dice.randint(0, 3)} - {dice.randint(0, 2)}", "SETTLED", "2026-12-01 10:00:00") for _ in range(60000)])
        begun = time.perf_counter()
        rates = PriceRates(self.path).update()
        self.assertLess(time.perf_counter() - begun, 15)
        self.assertEqual(sum(band[2] for band in rates["over"]), 60000)
        self.assertEqual(rates["over"][0][3] + rates["under"][0][3], 60000)
        self.assertEqual(EDGES, sorted(EDGES))
        self.assertGreater(60000, price_rates.CHUNK)


if __name__ == "__main__":
    unittest.main()
