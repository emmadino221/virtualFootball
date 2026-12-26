"""The prices read from the game page land on the right side of each market."""
import ast
import re
import unittest
from pathlib import Path

SOURCE = Path(__file__).with_name("new.py").read_text(encoding="utf-8")


def read_odds(tabs):
    # new.py opens a browser when imported, so only the one function is loaded here.
    function = next(node for node in ast.parse(SOURCE).body if isinstance(node, ast.FunctionDef) and node.name == "get_all_market_odds")
    scope = {
        "re": re, "extract_tab_odds_js": lambda: tabs, "print": lambda *args, **kwargs: None,
        "extract_raw_odds_js": lambda: [{"home_team": "ARS", "away_team": "CHE", "home_odds": 1.95, "draw_odds": 3.29, "away_odds": 3.4}],
    }
    exec(compile(ast.Module([function], []), "new.py", "exec"), scope)
    return scope["get_all_market_odds"]()[0]


def tab(market, odd1, odd2, name1, name2):
    return {"market": market, "home_team": "ARS", "away_team": "CHE", "odd1": odd1, "odd2": odd2, "name1": name1, "name2": name2}


class MarketOddsTests(unittest.TestCase):
    def test_reads_every_market_as_the_page_names_it(self):
        row = read_odds([tab("Over_Under_1_5", 1.33, 3.33, "over", "under"), tab("GoalGoal_NoGoal", 1.92, 1.88, "gg", "nog"),
                         tab("Over_Under_2_5", 2.08, 1.75, "over2", "under2")])
        self.assertEqual([row[key] for key in ("over_15_odds", "under_15_odds", "gg_odds", "ng_odds", "over_25_odds", "under_25_odds")],
                         [1.33, 3.33, 1.92, 1.88, 2.08, 1.75])

    def test_over_25_follows_the_names_and_is_left_empty_without_them(self):
        self.assertEqual(read_odds([tab("Over_Under_2_5", 1.75, 2.08, "under2", "over2")])["over_25_odds"], 2.08)
        self.assertIsNone(read_odds([tab("Over_Under_2_5", 1.75, 2.08, "", "")])["over_25_odds"])
        self.assertIsNone(read_odds([])["over_25_odds"])


if __name__ == "__main__":
    unittest.main()
