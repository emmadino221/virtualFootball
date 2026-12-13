"""PLAY / WAIT for "Follow the auto tip" (new.py tip_calls). new.py starts the generator when it is
imported, so the function and its rule are read from the source instead."""
import ast
import pathlib
import unittest

SOURCE = pathlib.Path(__file__).with_name("new.py").read_text(encoding="utf-8")
tree = ast.parse(SOURCE)
wanted = [n for n in tree.body if (isinstance(n, ast.FunctionDef) and n.name == "tip_calls")
          or (isinstance(n, ast.Assign) and any(getattr(t, "id", None) in ("TIP_PLAY_FROM", "TIP_PICK_COUNT") for t in n.targets))]
namespace = {}
exec(compile(ast.Module(body=wanted, type_ignores=[]), "new.py", "exec"), namespace)
tip_calls = namespace["tip_calls"]
NONE = {"1X2": None, "OU": None, "O25": None, "GG": None, "UN": None}


class TipCallsTest(unittest.TestCase):
    def test_cut_offs_match_the_website(self):
        self.assertEqual(namespace["TIP_PLAY_FROM"], {"1X2": ("ai_confidence", 54), "OU": ("over15_confidence", 79),
                                                      "O25": ("over25_confidence", 60), "GG": ("ai_confidence_gg", 58)})

    def test_play_and_wait(self):
        picks = {"1X2": [{"ai_confidence": 54.0}], "O25": [{"over25_confidence": 59.99}], "GG": [{"ai_confidence_gg": 71.2}],
                 "OU": [{"over15_confidence": 85}, {"over15_confidence": 79}], "NG": [{"ai_confidence_gg": 90}], "UN": [{}]}
        self.assertEqual(tip_calls(picks, "WIN"), {"1X2": "PLAY", "OU": "PLAY", "O25": "WAIT", "GG": "PLAY", "UN": "PLAY"})

    def test_over_15_follows_the_lower_pick(self):
        self.assertEqual(tip_calls({"OU": [{"over15_confidence": 95}, {"over15_confidence": 78.9}]})["OU"], "WAIT")
        self.assertIsNone(tip_calls({"OU": [{"over15_confidence": 95}]})["OU"], "one pick is not a full Over 1.5 round")

    def test_under_15_follows_the_last_under_round(self):
        self.assertEqual(tip_calls({"UN": [{}]}, "LOSS")["UN"], "WAIT")
        self.assertIsNone(tip_calls({"UN": [{}]}, None)["UN"], "no settled Under round yet")
        self.assertIsNone(tip_calls({"UN": []}, "WIN")["UN"], "no Under pick this round")

    def test_no_pick_or_no_confidence_gives_no_call(self):
        self.assertEqual(tip_calls({"1X2": [], "O25": [{"over25_confidence": None}], "GG": [{"ai_confidence_gg": "x"}]}), NONE)
        self.assertEqual(tip_calls({}), NONE)


if __name__ == "__main__":
    unittest.main()
