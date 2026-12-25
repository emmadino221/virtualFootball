"""Read-only test: do the bookmaker's goal prices choose better picks than the live models?

It opens matches.db read-only, writes no file and changes no model. Only matches with real
Over/Under 1.5 and GG/NG prices are used (collected since 14 November 2026).

  oldest 60%  the new models learn from these
  next 20%    the best model and the value limit are chosen on these
  newest 20%  every result printed as FINAL comes from these; nothing was chosen on them

Run on the server:
  VIRTUAL_DB_PATH=/var/lib/balls49-virtual/matches.db .venv/bin/python price_backtest.py
"""
import os
# The live services share this server: one processor thread, lowest priority.
for name in ('OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS'):
    os.environ[name] = '1'
if hasattr(os, 'nice'):
    os.nice(19)
import json
import math
import re
import sqlite3
import warnings
from contextlib import closing
from pathlib import Path

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

warnings.filterwarnings('ignore')
MAX_TRAIN = 60_000      # newest matches used for learning, to keep the run short
MIN_ROUNDS = 500
MAX_VALUE_PRICE = 5.0    # long shots are left out of the value test: a few lucky wins would decide it
MARKETS = ('over', 'over25', 'under', 'gg', 'ng', 'win')
NAMES = {'over': 'Over 1.5 (2 picks)', 'over25': 'Over 2.5', 'under': 'Under 1.5', 'gg': 'GG', 'ng': 'NG', 'win': 'Win'}
# Price columns: home, draw, away, over 1.5, under 1.5, GG, NG
BETS = ('Home', 'Draw', 'Away', 'Over 1.5', 'Under 1.5', 'GG', 'NG')


def load(path):
    """Complete rounds only: every match settled, scored and carrying all seven prices."""
    with closing(sqlite3.connect(Path(path).resolve().as_uri() + '?mode=ro', uri=True, timeout=20)) as db:
        have = {row[1] for row in db.execute('PRAGMA table_info(matches)')}
        missing = {'website_round', 'website_markets', 'under_15_odds'} - have
        if missing:
            raise SystemExit(f'This database has no {", ".join(sorted(missing))} column. Use the server database.')
        rounds = {}
        for row in db.execute("""SELECT website_round, home_odds, draw_odds, away_odds, over_15_odds, under_15_odds, gg_odds, ng_odds,
                live_score, match_status, website_markets, prediction FROM matches WHERE website_round IS NOT NULL ORDER BY id"""):
            entry = rounds.setdefault(row[0], [])
            if entry is None:
                continue
            score = re.fullmatch(r'\s*(\d{1,2})\s*-\s*(\d{1,2})\s*', str(row[8]))
            try:
                prices = [float(value or 0) for value in row[1:8]]
                picks = json.loads(row[10] or '[]')
            except (TypeError, ValueError):
                prices, picks = [0], []
            if row[9] != 'SETTLED' or not score or any(not math.isfinite(p) or p <= 1 for p in prices):
                rounds[row[0]] = None
                continue
            flags = [market in picks for market in MARKETS]
            entry.append(prices + [int(score.group(1)), int(score.group(2))] + flags + [{'HOME': 0, 'DRAW': 1, 'AWAY': 2}.get(row[11], -1)])
    kept = [entry for entry in rounds.values() if entry and len(entry) >= 8]
    return kept, len(rounds)


def share(values):
    values = np.asarray(values, dtype=float)
    return f'{values.mean() * 100:5.1f}%' if len(values) else '    -'


def log_loss(chance, truth):
    chance = np.clip(chance, 1e-6, 1 - 1e-6)
    return float(-np.mean(np.where(truth, np.log(chance), np.log(1 - chance))))


def paired(new, old):
    """Difference in points with its 95% range; both lists are the same rounds."""
    gap = np.asarray(new, dtype=float) - np.asarray(old, dtype=float)
    error = gap.std(ddof=1) / math.sqrt(len(gap)) if len(gap) > 1 else math.nan
    return gap.mean(), gap.mean() - 1.96 * error, gap.mean() + 1.96 * error


def verdict(low, high):
    return 'BETTER' if low > 0 else 'WORSE' if high < 0 else 'no clear difference'


def main(path):
    print('VIRTUAL FOOTBALL PRICE TEST (read-only). This takes a few minutes.', flush=True)
    kept, seen = load(path)
    print(f'Rounds saved with picks: {seen}; complete with every price: {len(kept)}')
    if len(kept) < MIN_ROUNDS:
        print('Too few complete priced rounds to test. The price reader may not be saving every price.')
        return
    sizes = [len(entry) for entry in kept]
    data = np.array([row for entry in kept for row in entry], dtype=float)
    where = np.repeat(np.arange(len(kept)), sizes)
    starts = np.concatenate([[0], np.cumsum(sizes)])
    del kept
    price, home, away = data[:, :7], data[:, 7], data[:, 8]
    flags = {market: data[:, 9 + i].astype(bool) for i, market in enumerate(MARKETS)}
    side = data[:, 15].astype(int)
    truth = {'over': home + away >= 2, 'over25': home + away >= 3, 'gg': (home > 0) & (away > 0), 'home': home > away, 'away': away > home}
    truth['draw'] = home == away
    a, b = int(len(sizes) * .6), int(len(sizes) * .8)
    learn, choose, final = where < a, (where >= a) & (where < b), where >= b
    print(f'Learn from {a} rounds, choose on {b - a}, final test on {len(sizes) - b}\n')

    inverse = 1 / price
    margin = [inverse[:, :3].sum(1), inverse[:, 3:5].sum(1), inverse[:, 5:7].sum(1)]
    fair = np.column_stack([inverse[:, :3] / margin[0][:, None], inverse[:, 3:5] / margin[1][:, None], inverse[:, 5:7] / margin[2][:, None]])
    print('A. ARE THE SAVED PRICES SENSIBLE?')
    outcomes = [truth['home'], truth['draw'], truth['away'], truth['over'], ~truth['over'], truth['gg'], ~truth['gg']]
    for i, name in enumerate(BETS):
        print(f'  {name:9} average price {price[:, i].mean():5.2f}   price says {share(fair[:, i])}   really happened {share(outcomes[i])}   return on every one {np.mean(price[:, i] * outcomes[i]) * 100:5.1f} per 100')
    print(f'  bookmaker margin: 1X2 {share(margin[0] - 1)}, Over/Under {share(margin[1] - 1)}, GG/NG {share(margin[2] - 1)}\n')

    odds_only = np.column_stack([price[:, :3], fair[:, :3], margin[0]])
    logs = np.log(fair / (1 - fair))
    everything = np.column_stack([logs, *margin])
    direct = {'over': 3, 'gg': 5, 'home': 0, 'away': 2, 'draw': 1}

    def newest(mask):
        return np.flatnonzero(mask)[-MAX_TRAIN:]

    def fit(build, inputs, target, rows, ask):
        model = build().fit(inputs[rows], target[rows])
        return model.predict_proba(inputs[ask])[:, list(model.classes_).index(True)]

    logistic = lambda: make_pipeline(StandardScaler(), LogisticRegression(max_iter=1000))
    boosting = lambda: HistGradientBoostingClassifier(max_iter=150, learning_rate=.05, max_leaf_nodes=15, min_samples_leaf=200, random_state=89)
    forest = lambda: RandomForestClassifier(n_estimators=100, max_depth=6, min_samples_leaf=10, max_samples=0.5, random_state=89, n_jobs=1)
    options = {'match odds, today\'s model type retrained': (forest, odds_only), 'all prices, simple model': (logistic, everything), 'all prices, boosted model': (boosting, everything)}

    print('B. WHICH INFORMATION JUDGES A MATCH BEST? (lower score is better, chosen on the middle group)')
    chance = {}
    for key in ('over', 'over25', 'gg', 'home', 'draw', 'away'):
        y, scores = truth[key], {}
        plain = np.full(choose.sum(), y[learn].mean())
        if key in direct:
            scores['the price itself'] = log_loss(fair[choose, direct[key]], y[choose])
        for name, (build, inputs) in options.items():
            scores[name] = log_loss(fit(build, inputs, y, newest(learn), choose), y[choose])
        best = min(scores, key=scores.get)
        print(f'  {key:7} no information {log_loss(plain, y[choose]):.4f}; ' + '; '.join(f'{name} {value:.4f}' for name, value in scores.items()))
        print(f'          best: {best}', flush=True)
        chance[key] = np.full(len(y), np.nan)
        if best == 'the price itself':
            chance[key][choose | final] = fair[choose | final, direct[key]]
        else:
            build, inputs = options[best]
            chance[key][choose] = fit(build, inputs, y, newest(learn), choose)
            chance[key][final] = fit(build, inputs, y, newest(learn | choose), final)

    # One result per round: live picks against the new choice, on exactly the same rounds.
    rank = {'over': chance['over'], 'over25': chance['over25'], 'under': 1 - chance['over'], 'gg': chance['gg'], 'ng': 1 - chance['gg']}
    won = {'over': truth['over'], 'over25': truth['over25'], 'under': ~truth['over'], 'gg': truth['gg'], 'ng': ~truth['gg']}
    paid = {'over': price[:, 3], 'over25': None, 'under': price[:, 4], 'gg': price[:, 5], 'ng': price[:, 6]}

    def play(market, first, last):
        rows = []
        for r in range(first, last):
            index = np.arange(starts[r], starts[r + 1])
            live = index[flags[market][index]]
            if len(live) != (2 if market == 'over' else 1):
                continue
            if market == 'win':
                if side[live[0]] not in (0, 2):
                    continue
                bets = [(chance[key][i], i, column) for i in index for key, column in (('home', 0), ('away', 2)) if price[i, column] > 1.70]
                if not bets:
                    continue
                strength, i, column = max(bets)
                hit = lambda i, c: bool(truth['home' if c == 0 else 'away'][i])
                old, new = hit(live[0], side[live[0]]), hit(i, column)
                rows.append((old, new, price[live[0], side[live[0]]], price[i, column], strength, live[0] != i))
                continue
            order = index[np.argsort(-rank[market][index], kind='stable')][:len(live)]
            cost = paid[market]
            rows.append((won[market][live].all(), won[market][order].all(), cost[live].prod() if cost is not None else np.nan,
                         cost[order].prod() if cost is not None else np.nan, rank[market][order].prod(), set(live) != set(order)))
        return np.array(rows, dtype=float).reshape(-1, 6)

    print('\nC. FINAL: LIVE PICKS AGAINST PRICE-BASED PICKS (same newest rounds)')
    print('   return = what 100 staked on every round paid back; above 100 is profit')
    for market in MARKETS:
        rows = play(market, b, len(sizes))
        if len(rows) < 100:
            print(f'  {NAMES[market]:19} too few rounds ({len(rows)})')
            continue
        old, new, old_price, new_price, strength, changed = rows.T
        gap, low, high = paired(new, old)
        print(f'  {NAMES[market]:19} {len(rows):5} rounds  live {share(old)}  new {share(new)}  change {gap * 100:+.1f} points ({low * 100:+.1f} to {high * 100:+.1f})  {verdict(low, high)}; different pick in {share(changed)}')
        if market != 'over25':
            print(f'  {"":19} return: live {np.mean(old * old_price) * 100:.1f}, new {np.mean(new * new_price) * 100:.1f}')
        earlier = play(market, a, b)
        if len(earlier) >= 100:
            limit = np.median(earlier[:, 4])
            strong, weak = new[strength >= limit], new[strength < limit]
            if min(len(strong), len(weak)) >= 50:
                spread = math.sqrt(strong.var() / len(strong) + weak.var() / len(weak))
                difference = strong.mean() - weak.mean()
                note = verdict(difference - 1.96 * spread, difference + 1.96 * spread)
                print(f'  {"":19} PLAY / WAIT at {limit * 100:.1f}% chance: PLAY {share(strong)} ({len(strong)}), WAIT {share(weak)} ({len(weak)}): {note}')

    print('\nEXACT. THE RULES PREPARED FOR THE LIVE PROGRAM (price_picks.py), same newest rounds')
    ways = {'win': [], 'over': []}
    for r in range(b, len(sizes)):
        index = np.arange(starts[r], starts[r + 1])
        live = index[flags['win'][index]]
        bets = [(fair[i, c], i, c) for i in index for c in (0, 2) if price[i, c] > 1.70]
        if len(live) == 1 and side[live[0]] in (0, 2) and bets:
            strength, i, c = max(bets)
            right = {0: truth['home'], 2: truth['away']}
            ways['win'].append((right[side[live[0]]][live[0]], right[c][i], price[live[0], side[live[0]]], price[i, c], strength))
        live = index[flags['over'][index]]
        if len(live) == 2:
            pair = index[np.argsort(-fair[index, 3], kind='stable')][:2]
            ways['over'].append((truth['over'][live].all(), truth['over'][pair].all(), price[live, 3].prod(), price[pair, 3].prod(), fair[pair, 3].min()))
    for market, cut in (('win', .52), ('over', .79)):
        old, new, old_price, new_price, strength = np.array(ways[market], dtype=float).T
        gap, low, high = paired(new, old)
        play_side = strength >= cut
        runs = [max(len(run) for run in ''.join('L' if not hit else ' ' for hit in results).split(' ')) for results in (old, new)]
        print(f'  {NAMES[market]:19} live {share(old)}  new {share(new)}  {verdict(low, high)}; average odds live {old_price.mean():.2f}, new {new_price.mean():.2f}; return live {np.mean(old * old_price) * 100:.1f}, new {np.mean(new * new_price) * 100:.1f}')
        print(f'  {"":19} longest losing run live {runs[0]}, new {runs[1]}; rounds at total odds 1.65 or more: live {share(old_price >= 1.65)}, new {share(new_price >= 1.65)}')
        print(f'  {"":19} PLAY at {cut * 100:.0f}%+: {share(new[play_side])} ({int(play_side.sum())}), WAIT: {share(new[~play_side])} ({int((~play_side).sum())})')

    print('\nD. FINAL: ONLY PLAYING WHEN THE PRICE LOOKS GOOD VALUE')
    # Value = chance x price. The limit is chosen on the middle group, then used once on the final group.
    table = np.column_stack([chance['home'], chance['draw'], chance['away'], chance['over'], 1 - chance['over'], chance['gg'], 1 - chance['gg']])
    value, result = np.where(price <= MAX_VALUE_PRICE, table * price, 0), np.column_stack(outcomes) * price
    best, limit = None, None
    print('   best-value bet of each round, middle group:')
    top = {}
    for name, first, last in (('choose', a, b), ('final', b, len(sizes))):
        picked = []
        for r in range(first, last):
            block = value[starts[r]:starts[r + 1]]
            i, column = np.unravel_index(np.argmax(block), block.shape)
            picked.append((block[i, column], result[starts[r] + i, column], column))
        top[name] = np.array(picked)
    for trial in (0, .96, .98, 1.0, 1.02, 1.04):
        chosen = top['choose'][top['choose'][:, 0] >= trial]
        if len(chosen) < 200:
            continue
        gain = chosen[:, 1].mean()
        print(f'     value {trial:.2f}+ : {len(chosen):5} rounds, return {gain * 100:.1f}')
        if best is None or gain > best:
            best, limit = gain, trial
    chosen = top['final'][top['final'][:, 0] >= limit] if limit is not None else top['final'][:0]
    if len(chosen) < 100:
        print('   Too few value rounds in the final group to judge.')
    else:
        mean, error = chosen[:, 1].mean(), chosen[:, 1].std(ddof=1) / math.sqrt(len(chosen))
        print(f'   FINAL at value {limit:.2f}+: {len(chosen)} of {len(top["final"])} rounds, won {share(chosen[:, 1] > 0)}, return {mean * 100:.1f} (range {100 * (mean - 1.96 * error):.1f} to {100 * (mean + 1.96 * error):.1f})')
        print('   ' + ('PROFIT in this test.' if mean - 1.96 * error > 1 else 'LOSS in this test.' if mean + 1.96 * error < 1 else 'Not proven: the range includes break-even (100).'))
        print('   bets used: ' + ', '.join(f'{name} {int((chosen[:, 2] == i).sum())}' for i, name in enumerate(BETS) if (chosen[:, 2] == i).any()))
    print('\nDone. Nothing was changed.')


if __name__ == '__main__':
    # Read from the environment so the script also works when piped to python over SSH.
    main(os.environ.get('VIRTUAL_DB_PATH') or Path.cwd() / 'matches.db')
