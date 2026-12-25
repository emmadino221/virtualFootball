"""Win and Over 1.5 picks chosen from the bookmaker's own prices.

On 5,388 unseen rounds (25 December 2026, price_backtest.py) choosing by price won more often than
the trained models: Win about 52% against 48%, both Over 1.5 picks 64% against 62%. The money back
per 100 staked stayed about the same, because likelier picks pay less. The other markets showed no
clear gain and keep their models.
"""
import math

WIN_MIN_ODDS = 1.70      # the picked team's odds must be above this
OVER_MIN_CHANCE = 60.0   # the website refuses Over 1.5 picks below this
WIN_RULE = 'odds'        # stored with the pick, so the website can tell it from older model picks


def _price(value):
    try:
        value = float(value)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) and value > 1 else None


def fair_chances(*prices):
    """Percent chance of each outcome with the bookmaker's margin removed, or None."""
    prices = [_price(value) for value in prices]
    if None in prices:
        return None
    total = sum(1 / value for value in prices)
    return [100 / value / total for value in prices]


def pick_win(matches):
    """(match, 'HOME' or 'AWAY', chance): the likeliest team with odds above 1.70, or None."""
    options = []
    for match in matches:
        chances = fair_chances(match.get('home_odds'), match.get('draw_odds'), match.get('away_odds'))
        if chances is None:
            continue
        for side, chance, field in (('HOME', chances[0], 'home_odds'), ('AWAY', chances[2], 'away_odds')):
            if float(match[field]) > WIN_MIN_ODDS:
                options.append((-chance, match['home_team'], match['away_team'], side, match))
    if not options:
        return None
    best = min(options, key=lambda option: option[:4])
    return best[4], best[3], -best[0]


def pick_over15(matches):
    """[(match, chance), (match, chance)]: the two likeliest Over 1.5 matches.

    None when any match of the round has no Over/Under 1.5 price: the best match could be the one
    without a price, so the caller then uses the trained model for the whole round.
    """
    options = []
    for match in matches:
        chances = fair_chances(match.get('over_15_odds'), match.get('under_15_odds'))
        if chances is None:
            return None
        options.append((match, chances[0]))
    options.sort(key=lambda option: (-option[1], option[0]['home_team'], option[0]['away_team']))
    best = options[:2]
    return best if len(best) == 2 and best[1][1] >= OVER_MIN_CHANCE else None
