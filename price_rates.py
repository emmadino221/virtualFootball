"""How often each price has really won, for the win rate the website shows beside the odds.

Every finished match with saved prices counts, not only our picks. Goal prices saved before
14 November 2026 are unreliable, so counting starts there. Prices are grouped in small bands.
"""
import bisect
import re
import sqlite3
from contextlib import closing

FIRST_DAY = "2026-11-14 12:00:00"
# A band runs from one edge up to, but not including, the next.
EDGES = [1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2.0, 2.2, 2.4, 2.6, 2.8, 3.0, 3.5, 4.0, 5.0, 7.0, 10000.0]
MARKETS = ("win", "over", "over25", "under", "gg", "ng")
CHUNK = 20000        # rows read at a time, so the generator never waits long for the database
STILL_PLAYING = 400  # the newest matches are left for later: their scores may still be open
COLUMNS = ("home_odds", "away_odds", "over_15_odds", "under_15_odds", "over_25_odds", "gg_odds", "ng_odds")


class PriceRates:
    """Counts new matches only: the first call reads the whole history, later ones a few rows."""

    def __init__(self, db_path):
        self.db_path = db_path
        self.last_id = 0
        self.counts = {market: [[0, 0] for _ in EDGES[1:]] for market in MARKETS}

    def _add(self, market, price, won):
        if price is None or not 1 < price < EDGES[-1]:
            return
        band = self.counts[market][bisect.bisect_right(EDGES, price) - 1]
        band[0] += 1
        band[1] += bool(won)

    def _count(self, home_odds, away_odds, over, under, over25, gg, ng, score):
        found = re.fullmatch(r"\s*(\d{1,2})\s*-\s*(\d{1,2})\s*", str(score))
        if not found:
            return
        home, away = int(found[1]), int(found[2])
        self._add("win", home_odds, home > away)
        self._add("win", away_odds, away > home)
        self._add("over", over, home + away >= 2)
        self._add("under", under, home + away < 2)
        self._add("over25", over25, home + away >= 3)
        self._add("gg", gg, home > 0 and away > 0)
        self._add("ng", ng, not (home > 0 and away > 0))

    def update(self):
        with closing(sqlite3.connect(self.db_path, timeout=10)) as db:
            have = {row[1] for row in db.execute("PRAGMA table_info(matches)")}
            columns = ", ".join(name if name in have else f"NULL AS {name}" for name in COLUMNS)
            newest = (db.execute("SELECT MAX(id) FROM matches").fetchone()[0] or 0) - STILL_PLAYING
            while self.last_id < newest:
                end = min(self.last_id + CHUNK, newest)
                rows = db.execute(f"""SELECT {columns}, live_score FROM matches WHERE id > ? AND id <= ?
                    AND match_status = 'SETTLED' AND timestamp >= ?""", (self.last_id, end, FIRST_DAY)).fetchall()
                for row in rows:
                    self._count(*row)
                self.last_id = end
        return self.view()

    def view(self):
        """{market: [[from, to, matches, won], ...]}, bands without matches left out."""
        return {market: [[EDGES[i], EDGES[i + 1], total, won] for i, (total, won) in enumerate(bands) if total]
                for market, bands in self.counts.items()}
