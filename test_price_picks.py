import unittest

from price_picks import fair_chances, pick_over15, pick_win


def match(home, h=2.5, d=3.4, a=2.8, over=1.25, under=3.8):
    return {'home_team': home, 'away_team': 'X', 'home_odds': h, 'draw_odds': d, 'away_odds': a, 'over_15_odds': over, 'under_15_odds': under}


class PricePicksTest(unittest.TestCase):
    def test_fair_chances_remove_the_margin(self):
        self.assertAlmostEqual(sum(fair_chances(1.9, 3.5, 4.2)), 100)
        self.assertAlmostEqual(fair_chances(1.9, 1.9)[0], 50)
        for bad in (0, 1, None, 'x', float('nan'), float('inf')):
            self.assertIsNone(fair_chances(bad, 2.0))

    def test_win_takes_the_likeliest_team_above_170(self):
        rounds = [match('A', 1.40, 4.5, 8.0), match('B', 1.70, 3.8, 5.0), match('C', 4.6, 3.7, 1.75), match('D', 1.95, 3.5, 3.9)]
        chosen, side, chance = pick_win(rounds)
        self.assertEqual((chosen['home_team'], side), ('C', 'AWAY'))
        self.assertAlmostEqual(chance, fair_chances(4.6, 3.7, 1.75)[2])

    def test_win_without_a_team_above_170_or_without_odds(self):
        self.assertIsNone(pick_win([]))
        self.assertIsNone(pick_win([match('A', None)]))
        self.assertIsNone(pick_win([match('A', 1.5, 1.6, 1.7)]))

    def test_over_takes_the_two_likeliest(self):
        rounds = [match('A', over=1.30, under=3.4), match('B', over=1.12, under=6.0), match('C', over=1.18, under=4.8)]
        self.assertEqual([m['home_team'] for m, _ in pick_over15(rounds)], ['B', 'C'])

    def test_over_needs_every_price_and_60_percent(self):
        self.assertIsNone(pick_over15([match('A'), match('B'), match('C', over=0.0, under=0.0)]))
        self.assertIsNone(pick_over15([match('A'), match('B', over=1.9, under=1.9)]))
        self.assertIsNone(pick_over15([match('A')]))

    def test_same_prices_always_give_the_same_pick(self):
        rounds = [match('B'), match('A'), match('C')]
        self.assertEqual([m['home_team'] for m, _ in pick_over15(rounds)], ['A', 'B'])
        self.assertEqual(pick_win(rounds)[0]['home_team'], 'A')


if __name__ == '__main__':
    unittest.main()
