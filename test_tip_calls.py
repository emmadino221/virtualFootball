"""PLAY / WAIT for "Follow the auto tip" (new.py tip_calls). new.py starts the generator when it is
imported, so the function and its rule are read from the source instead."""
import ast
import pathlib
import unittest

SOURCE = pathlib.Path(__file__).with_name("new.py").read_text(encoding="utf-8")
tree = ast.parse(SOURCE)
wanted = [n for n in tree.body if (isinstance(n, ast.FunctionDef) and n.name == "tip_calls")
          or (isinstance(n, ast.Assign) and any(getattr(t, "id", None) == "TIP_PLAY_FROM" for t in n.targets))]
namespace = {}
exec(compile(ast.Module(body=wanted, type_ignores=[]), "new.py", "exec"), namespace)
tip_calls = namespace["tip_calls"]


class TipCallsTest(unittest.TestCase):
    def test_cut_offs_match_the_website(self):
        self.assertEqual(namespace["TIP_PLAY_FROM"], {"1X2": ("ai_confidence", 54), "O25": ("over25_confidence", 60), "GG": ("ai_confidence_gg", 58)})

    def test_play_and_wait(self):
        picks = {"1X2": [{"ai_confidence": 54.0}], "O25": [{"over25_confidence": 59.99}], "GG": [{"ai_confidence_gg": 71.2}],
                 "OU": [{}, {}], "NG": [{"ai_confidence_gg": 90}], "UN": [{}]}
        self.assertEqual(tip_calls(picks), {"1X2": "PLAY", "O25": "WAIT", "GG": "PLAY"})

    def test_no_pick_or_no_confidence_gives_no_call(self):
        self.assertEqual(tip_calls({"1X2": [], "O25": [{"over25_confidence": None}], "GG": [{"ai_confidence_gg": "x"}]}),
                         {"1X2": None, "O25": None, "GG": None})
        self.assertEqual(tip_calls({}), {"1X2": None, "O25": None, "GG": None})


if __name__ == "__main__":
    unittest.main()
