let isBusy = false;
// Recovery stake for the odds actually on offer: a win pays back everything lost in the
// current losing streak plus the profit a base-stake win would have made at those odds.
function recoveryStake(baseStake, streakLoss, odds) {
    return Math.ceil((baseStake + streakLoss / (odds - 1)) * 100 - 1e-6) / 100;
}
const SELECTORS = {
    currentWeek: "#leagueWeekNumber",                
    tableRow: "tr",                                  
    stakeInput: "#inputAmount",                      
    placeBetBtn: "#button_bet",                      
    confirmBetBtn: "#button_bet_ticket",             
    closeTicketBtn: "#button_sent-ticket-close"      
};

// The server address lives in api-base.js (predictions.emmyfxchart.com, with the IP as fallback).

const POLLING_INTERVAL_MS = 3000;
// A loss is only recovered by the next stake when the odds are at least M / (M - 1).
const DEFAULT_MIN_ODDS = 1.65;
// Per-mode overrides of the default. None at present: on 90,620 settled matches the Over 1.5 double
// won about 62% of rounds, so it loses on average below combined odds of about 1.62.
const DEFAULT_MIN_ODDS_BY_MODE = {};
const PENDING_TIMEOUT_MS = 15 * 60 * 1000;
const WEEK_LOCK_MS = 10 * 60 * 1000;
const RESULT_KEYS = { 'OU': 'ou', '1X2': '1x2', 'GG': 'gg', 'NG': 'ng', 'UN': 'un', 'O25': 'o25' };
// The bot bets the picks the website publishes. `value` is Bet9ja's market in the market
// menu, `find` locates it when the exact value is not there, `picks` is how many
// selections the round needs, and `pick` matches the `for` attribute of the right label.
const MARKETS = {
    'OU': { name: 'Over 1.5', value: 'Over_Under_1_5', find: /^over.{0,3}under.{0,3}1.?5$/i, picks: 2, pick: /(^|_)over[\d_]*$/i, fallbackIndex: 0 },
    '1X2': { name: 'Win', value: 'Match_Result', find: /match.{0,3}result|^1x2$/i, picks: 1 },
    'GG': { name: 'GG', value: 'GoalGoal_NoGoal', picks: 1, pick: /(^|_)(gg|goalgoal|yes)$/i, fallbackIndex: 0 },
    'NG': { name: 'NG', value: 'GoalGoal_NoGoal', picks: 1, pick: /(^|_)(ng|nogoal|no)$/i, fallbackIndex: 1 },
    'UN': { name: 'Under 1.5', value: 'Over_Under_1_5', find: /^over.{0,3}under.{0,3}1.?5$/i, picks: 1, pick: /(^|_)under[\d_]*$/i, fallbackIndex: 1 },
    // Bet9ja's id for this market is assumed from Over_Under_1_5 and not yet seen on the page.
    // If the tab or menu entry is missing the bot stops before clicking anything and the
    // message lists the market values the page does have.
    'O25': { name: 'Over 2.5', value: 'Over_Under_2_5', find: /^over.{0,3}under.{0,3}2.?5$/i, picks: 1, pick: /(^|_)over[\d_]*$/i, fallbackIndex: 0 }
};

function createOverlay() {
    const overlay = document.createElement('div');
    overlay.id = 'bet-automation-overlay';
    overlay.innerHTML = `
        <div class="overlay-header">
            <div class="overlay-title"><i class="overlay-dot" id="overlay-dot"></i>Virtual Football</div>
            <span id="overlay-running-profit">₦0.00</span>
            <div class="overlay-controls">
                <button id="overlay-minimize" title="Minimize or open" aria-label="Minimize or open">−</button>
                <button id="overlay-close" title="Hide until the page reloads" aria-label="Hide until the page reloads">✕</button>
            </div>
        </div>
        <div class="overlay-content">
            <div class="overlay-now">
                <span id="week-text"></span>
                <strong id="status-text" role="status">Starting...</strong>
            </div>
            <div id="matches-list"></div>
            <div class="overlay-money">
                <div><span>Total odds</span><b id="overlay-odds">0.00</b></div>
                <div><span>Stake</span><b id="overlay-stake">₦0.00</b></div>
                <div><span>Win pays</span><b id="overlay-return">₦0.00</b></div>
            </div>
            <div class="overlay-log"><span>Recent</span><div id="stats-log"></div></div>
        </div>
    `;

    const style = document.createElement('style');
    // Sizes inside the panel are in em and the base follows the panel's width (cqi), so the text
    // and cards grow and shrink when the panel is resized.
    style.textContent = `
        @import url('https://fonts.googleapis.com/css2?family=Archivo:wght@500;600;700;800&display=swap');

        #bet-automation-overlay {
            position: fixed; bottom: 20px; right: 20px; z-index: 999999;
            display: flex; flex-direction: column; box-sizing: border-box;
            width: 320px; min-width: 220px; max-width: min(600px, calc(100vw - 16px));
            height: 430px; min-height: 240px; max-height: 88vh;
            overflow: hidden; resize: both; container-type: inline-size;
            border: 1px solid #2c5540; border-radius: 10px; color: #f1f5f2; background: #0a2317;
            box-shadow: 0 16px 38px rgba(0, 0, 0, .55); font: 500 13px/1.4 Archivo, 'Segoe UI', sans-serif; color-scheme: dark; user-select: none;
        }
        #bet-automation-overlay.minimized { height: auto !important; min-height: 0; resize: none; }
        #bet-automation-overlay.minimized .overlay-content { display: none; }
        #bet-automation-overlay * { box-sizing: border-box; margin: 0; font-family: inherit; letter-spacing: normal; text-transform: none; }

        #bet-automation-overlay .overlay-header, #bet-automation-overlay .overlay-content { font-size: clamp(10px, 4.1cqi, 21px); }
        #bet-automation-overlay .overlay-header {
            display: flex; flex-shrink: 0; align-items: center; gap: .6em; padding: .75em .85em; cursor: grab;
            background: radial-gradient(9em 5em at 100% 0, rgba(226, 246, 233, .28), transparent 70%), radial-gradient(9em 5em at 0 0, rgba(226, 246, 233, .16), transparent 70%), linear-gradient(#071610, #0b3421);
            border-bottom: 1px solid #2c5540;
        }
        #bet-automation-overlay .overlay-header:active { cursor: grabbing; }
        #bet-automation-overlay .overlay-title { display: flex; min-width: 0; align-items: center; gap: .5em; color: #fff; font-size: 1.12em; font-weight: 800; white-space: nowrap; }
        #bet-automation-overlay .overlay-dot { width: .6em; height: .6em; flex-shrink: 0; border-radius: 50%; background: #97a39c; }
        #bet-automation-overlay .overlay-dot.is-success { background: #4ade80; }
        #bet-automation-overlay .overlay-dot.is-info { background: #ffd96b; }
        #bet-automation-overlay .overlay-dot.is-error { background: #ff7b70; }
        #overlay-running-profit { margin-left: auto; color: #5ee08f; font-weight: 800; font-variant-numeric: tabular-nums; white-space: nowrap; }
        #overlay-running-profit.is-down { color: #ff9d94; }
        #bet-automation-overlay .overlay-controls { display: flex; flex-shrink: 0; gap: .35em; }
        #bet-automation-overlay .overlay-controls button {
            display: grid; width: 2em; height: 2em; min-width: 0; min-height: 0; padding: 0; place-items: center; border: 1px solid rgba(255, 255, 255, .3);
            border-radius: .45em; color: #fff; background: transparent; font-size: .95em; font-weight: 600; line-height: 1; cursor: pointer;
        }
        #bet-automation-overlay .overlay-controls button:hover { border-color: #ffd96b; color: #ffd96b; }
        #bet-automation-overlay .overlay-controls button:focus-visible { outline: 2px solid #ffd96b; outline-offset: 1px; }

        #bet-automation-overlay .overlay-content { display: flex; flex: 1; min-height: 0; flex-direction: column; gap: .9em; padding: 1em; overflow-y: auto; scrollbar-width: thin; scrollbar-color: #3f6b54 transparent; }
        #bet-automation-overlay .overlay-now span { color: #b3c6bb; font-size: .9em; }
        #bet-automation-overlay #status-text { display: block; color: #fff; font-size: 1.3em; font-weight: 800; line-height: 1.25; overflow-wrap: anywhere; }
        #bet-automation-overlay #status-text.is-error { color: #ff9d94; }

        #bet-automation-overlay #matches-list { display: grid; flex-shrink: 0; gap: .5em; }
        #bet-automation-overlay #matches-list:empty::before { content: 'The next pick shows here.'; padding: 1.3em 0; border: 1px dashed #3f6b54; border-radius: .6em; color: #b3c6bb; text-align: center; }
        #bet-automation-overlay .match-item {
            display: grid; grid-template-columns: 1fr auto; align-items: center; gap: .1em .8em; padding: .7em .9em; border-radius: .6em;
            background: radial-gradient(8em 4em at 100% 0, rgba(226, 246, 233, .2), transparent 70%), linear-gradient(#0e3b26, #0a2c1c); animation: overlay-in .3s ease-out;
        }
        #bet-automation-overlay .match-teams { color: #fff; font-size: 1.35em; font-weight: 800; line-height: 1.2; }
        #bet-automation-overlay .match-teams small { padding: 0 .3em; color: #b3c6bb; font-size: .65em; font-weight: 500; }
        #bet-automation-overlay .match-odds { grid-row: span 2; color: #ffd96b; font-size: 1.6em; font-weight: 800; font-variant-numeric: tabular-nums; }
        #bet-automation-overlay .match-pick { color: #dbe6df; font-weight: 600; }
        #bet-automation-overlay .match-item.is-error .match-odds { color: #ff9d94; }
        #bet-automation-overlay .match-item.is-error .match-pick::after { content: ' (not bet)'; color: #ff9d94; }
        @keyframes overlay-in { from { opacity: 0; transform: translateY(.5em); } }

        #bet-automation-overlay .overlay-money { display: grid; flex-shrink: 0; grid-template-columns: auto auto 1fr; gap: 0 1.3em; padding-top: .8em; border-top: 1px solid #2c5540; }
        #bet-automation-overlay .overlay-money span, #bet-automation-overlay .overlay-log > span { display: block; color: #b3c6bb; font-size: .88em; }
        #bet-automation-overlay .overlay-money b { display: block; color: #fff; font-size: 1.1em; font-weight: 700; font-variant-numeric: tabular-nums; }
        #bet-automation-overlay .overlay-money #overlay-return { color: #5ee08f; }
        #bet-automation-overlay .overlay-money small { display: block; color: #dbe6df; font-size: .8em; font-weight: 500; }
        #bet-automation-overlay .overlay-log { padding-top: .8em; border-top: 1px solid #2c5540; }
        #bet-automation-overlay .overlay-log:not(:has(.log-entry)) { display: none; }
        #bet-automation-overlay .log-entry { padding-top: .25em; color: #dbe6df; font-size: .92em; overflow-wrap: anywhere; }
        @media (prefers-reduced-motion: reduce) { #bet-automation-overlay .match-item { animation: none; } }
    `;
    document.head.appendChild(style);
    document.body.appendChild(overlay);
    
    makeElementDraggable(overlay);
    
    // Hold the top-left corner before the corner is dragged; otherwise the panel, which starts
    // pinned to the bottom right, grows away from the mouse.
    overlay.addEventListener('pointerdown', () => {
        const r = overlay.getBoundingClientRect();
        Object.assign(overlay.style, { left: `${r.left}px`, top: `${r.top}px`, right: 'auto', bottom: 'auto' });
    }, { capture: true });

    document.getElementById('overlay-minimize').addEventListener('click', () => { overlay.classList.toggle('minimized'); });
    document.getElementById('overlay-close').addEventListener('click', () => { overlay.style.display = 'none'; });
    
    return overlay;
}

function makeElementDraggable(element) {
    let pos1 = 0, pos2 = 0, pos3 = 0, pos4 = 0;
    const header = element.querySelector('.overlay-header');
    header.onmousedown = (e) => {
        if (e.target.closest('button')) return;
        e.preventDefault();
        pos3 = e.clientX; pos4 = e.clientY;
        document.onmouseup = () => { document.onmouseup = null; document.onmousemove = null; };
        document.onmousemove = (e) => {
            e.preventDefault();
            pos1 = pos3 - e.clientX; pos2 = pos4 - e.clientY;
            pos3 = e.clientX; pos4 = e.clientY;
            // The header always stays on the screen, so the panel can be dragged back.
            element.style.top = Math.min(Math.max(element.offsetTop - pos2, 0), window.innerHeight - 40) + "px";
            element.style.left = Math.min(Math.max(element.offsetLeft - pos1, 60 - element.offsetWidth), window.innerWidth - 60) + "px";
            element.style.bottom = 'auto'; element.style.right = 'auto';
        };
    };
}

// UI Update Helpers
function updateOverlayStatus(text, type = 'info') {
    try {
        const statusEl = document.getElementById('status-text');
        if (statusEl) {
            statusEl.textContent = text;
            statusEl.className = `is-${type}`;
            document.getElementById('overlay-dot').className = `overlay-dot is-${type}`;
        }
    } catch (e) { }
}

function updateOverlayWeek(week) { try { const weekEl = document.getElementById('week-text'); if (weekEl) weekEl.textContent = week; } catch (e) { } }

function updateOverlayTotalProfit(amount) {
    try {
        const profitEl = document.getElementById('overlay-running-profit');
        if (profitEl) {
            profitEl.textContent = amount >= 0 ? `+₦${amount.toFixed(2)}` : `-₦${Math.abs(amount).toFixed(2)}`;
            profitEl.className = amount >= 0 ? '' : 'is-down';
        }
    } catch (e) {}
}

function addMatchToOverlay(home, away, odds, status = 'success') {
    try {
        const matchList = document.getElementById('matches-list');
        if (!matchList) return;
        // `odds` reads "[Win pick] 2.10": the pick, then its odds.
        const [, pick, price] = /^\[(.*)\]\s*(.*)$/.exec(odds) || [null, '', odds];
        const part = (tag, className, text) => { const node = document.createElement(tag); node.className = className; node.textContent = text; return node; };
        const matchItem = part('div', `match-item is-${status}`, '');
        const teams = part('span', 'match-teams', home);
        teams.appendChild(part('small', '', 'v'));
        teams.appendChild(document.createTextNode(away));
        matchItem.appendChild(teams);
        matchItem.appendChild(part('span', 'match-odds', parseFloat(price) ? parseFloat(price).toFixed(2) : price));
        matchItem.appendChild(part('span', 'match-pick', pick === 'HOME' ? `Win, ${home}` : pick === 'AWAY' ? `Win, ${away}` : pick));
        matchList.appendChild(matchItem);
        while (matchList.children.length > 5) matchList.removeChild(matchList.firstChild);
    } catch (e) { }
}

function updateFinancials(odds, stake, expectedReturn, pureProfit) {
    try {
        document.getElementById('overlay-odds').textContent = odds;
        document.getElementById('overlay-stake').textContent = `₦${stake}`;
        document.getElementById('overlay-return').innerHTML = `₦${expectedReturn}${parseFloat(pureProfit) > 0 ? ` <small>+₦${pureProfit} profit</small>` : ''}`;
    } catch (e) { }
}

function addLogEntry(text) {
    try {
        const logEl = document.getElementById('stats-log');
        if (!logEl) return;
        const entry = document.createElement('div');
        entry.className = 'log-entry';
        entry.textContent = text;
        logEl.insertBefore(entry, logEl.firstChild);
        while (logEl.children.length > 5) logEl.removeChild(logEl.lastChild);
    } catch (e) { }
}

// System Init
window.addEventListener('load', () => {
    createOverlay();
    chrome.storage.local.get(['totalProfit', 'botEnabled'], (res) => {
        updateOverlayTotalProfit(res.totalProfit || 0);
        updateOverlayStatus(res.botEnabled ? 'Running' : 'Ready. Press Start in the extension.', res.botEnabled ? 'success' : 'info');
    });
});

function getIframeDoc() {
    const iframe = document.querySelector('iframe');
    return iframe ? iframe.contentDocument : document;
}

const lastSentHistory = { json: '', at: 0 };
// "Follow the auto tip": these modes skip rounds the tip marks WAIT. The PLAY / WAIT comes from the
// server (the same rules the website's chat tips show). NG has no rule and plays as before.
const TIP_MODES = ['1X2', 'O25', 'GG', 'OU', 'UN'];
// Over 1.5 and Under 1.5 got their rules later: a server that does not call them yet leaves them
// playing every pick, as they did before.
const LATER_TIP_MODES = ['OU', 'UN'];

async function fetchAIData() {
    const empty = { ok: false, targets: [], mode: 'OU', readyWeek: null, roundId: null, results: [], serverSupported: true };
    try {
        const st = await chrome.storage.local.get(['botEnabled', 'baseStake', 'takeProfit', 'stopLoss', 'totalProfit', 'bettingMode', 'licenseKey', 'chatId',
            'localLossStreak', 'streakLoss', 'winStreak', 'maxWinStreak', 'maxLossStreakRec', 'maxLossStreak', 'maxStake', 'minOdds', 'pendingBet', 'betHistory', 'followTip']);
        // The history is sent when it changes, and at least once a minute in case the server restarted.
        const historyJson = JSON.stringify((st.betHistory || []).slice(0, 30));
        const sendHistory = historyJson !== lastSentHistory.json || Date.now() - lastSentHistory.at > 60000;
        const currentMode = st.bettingMode || 'OU';

        const response = await virtualApiFetch('/sync', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-License-Key': st.licenseKey || ''
            },
            body: JSON.stringify({
                botEnabled: !!st.botEnabled,
                baseStake: st.baseStake || 100,
                takeProfit: st.takeProfit || 0,
                stopLoss: st.stopLoss || 0,
                totalProfit: st.totalProfit || 0,
                bettingMode: currentMode,
                followTip: st.followTip === 'on' || st.followTip === 'wait',      // shown on the owner's monitor
                tipSide: st.followTip === 'wait' ? 'WAIT' : st.followTip === 'on' ? 'PLAY' : null,
                chatId: st.chatId || '',
                // Reported for the website dashboard; the server keeps it per licence key.
                localLossStreak: st.localLossStreak || 0,
                streakLoss: st.streakLoss || 0,
                winStreak: st.winStreak || 0,
                maxWinStreak: st.maxWinStreak || 0,
                maxLossStreakRec: st.maxLossStreakRec || 0,
                maxLossStreak: parseInt(st.maxLossStreak, 10) || 0,
                maxStake: parseFloat(st.maxStake) || 0,
                minOdds: parseFloat(st.minOdds) > 1 ? parseFloat(st.minOdds) : DEFAULT_MIN_ODDS,
                pendingBet: st.pendingBet ? { stake: st.pendingBet.stake, week: st.pendingBet.week, mode: st.pendingBet.mode, roundId: st.pendingBet.roundId, odds: st.pendingBet.odds, picks: st.pendingBet.picks, placedAt: st.pendingBet.placedAt } : null,
                ...(sendHistory ? { betHistory: JSON.parse(historyJson) } : {}),
                extensionVersion: chrome.runtime.getManifest ? chrome.runtime.getManifest().version : ''
            })
        });

        if (response.status === 401) {
            if (st.botEnabled) await triggerCircuitBreaker("Invalid License!");
            return empty;
        }
        if (!response.ok) return empty;
        if (sendHistory) Object.assign(lastSentHistory, { json: historyJson, at: Date.now() });

        const data = await response.json();

        if (data.commands && data.commands.length > 0) {
            for (const cmd of data.commands) {
                if (cmd.type === 'STOP') {
                    await chrome.storage.local.set({ botEnabled: false });
                    updateOverlayStatus('Stopped', 'error');
                    addLogEntry('Stopped from the website or Telegram');
                } else if (cmd.type === 'START') {
                    await chrome.storage.local.set({ botEnabled: true, localLossStreak: 0, streakLoss: 0 });
                    updateOverlayStatus('Running', 'success');
                    addLogEntry('Started from the website or Telegram');
                } else if (cmd.type === 'STAKE') {
                    await chrome.storage.local.set({ baseStake: cmd.value });
                    addLogEntry(`Remote: Stake ₦${cmd.value}`);
                } else if (cmd.type === 'TP') {
                    await chrome.storage.local.set({ takeProfit: cmd.value });
                    addLogEntry(`Remote: TP +₦${cmd.value}`);
                } else if (cmd.type === 'SL') {
                    await chrome.storage.local.set({ stopLoss: cmd.value });
                    addLogEntry(`Remote: SL -₦${cmd.value}`);
                } else if (cmd.type === 'RESET') {
                    await chrome.storage.local.set({ totalProfit: 0, pendingBet: null, winStreak: 0, maxWinStreak: 0, maxLossStreakRec: 0, localLossStreak: 0, streakLoss: 0 });
                    updateOverlayTotalProfit(0);
                    addLogEntry('Remote: System Wiped');
                } else if (cmd.type === 'MODE') {
                    await chrome.storage.local.set({ bettingMode: cmd.value });
                    addLogEntry(`Remote: Mode -> ${cmd.value}`);
                }
            }
        }

        const reCheck = await chrome.storage.local.get(['bettingMode']);
        const finalMode = reCheck.bettingMode || 'OU';

        const activeTargets = data.picks && Array.isArray(data.picks[finalMode]) ? data.picks[finalMode] : [];

        return {
            ok: true,
            targets: activeTargets,
            mode: finalMode,
            readyWeek: data.ready_week || null,
            roundId: data.round_id || null,
            results: Array.isArray(data.results) ? data.results : [],
            tipSupported: !!data.tip_calls && typeof data.tip_calls === 'object',
            tipCall: data.tip_calls && typeof data.tip_calls === 'object' ? data.tip_calls[finalMode] ?? null : null,
            tipModes: data.tip_calls && typeof data.tip_calls === 'object' ? Object.keys(data.tip_calls) : [],
            // Older servers do not report rounds or website picks; without them a bet cannot
            // be chosen or settled safely.
            serverSupported: 'round_id' in data && 'results' in data && !!data.picks
        };
    } catch (error) { return empty; }
}

function normalizeWeek(weekStr) {
    const match = String(weekStr).match(/(\d+)/);
    return match ? match[1] : String(weekStr);
}

function simulateHumanClick(element) {
    if (!element) return false;
    element.style.border = "2px solid #e0a800";
    element.dispatchEvent(new MouseEvent('click', { view: window, bubbles: true, cancelable: true }));
    element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    return true;
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const isVisible = (element) => !!element && element.getClientRects().length > 0;

async function waitForVisible(doc, selector, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const element = doc.querySelector(selector);
        if (isVisible(element)) return element;
        await sleep(250);
    }
    return null;
}

async function triggerCircuitBreaker(reason) {
    await chrome.storage.local.set({ botEnabled: false });
    updateOverlayStatus(`Stopped: ${reason}`, 'error');
    addLogEntry(`Stopped: ${reason}`);
}

// Settles the bet this browser actually placed, using the result of the exact round it was
// placed on. Returns true while that result is still outstanding.
// The bets this browser placed, newest first, for the website dashboard's Activity tab.
const BET_HISTORY_KEPT = 50;
async function recordBetHistory(bet, outcome) {
    const { betHistory } = await chrome.storage.local.get(['betHistory']);
    const entry = {
        roundId: bet.roundId || null, week: bet.week || '', mode: bet.mode, stake: bet.stake, odds: bet.odds || null,
        picks: Array.isArray(bet.picks) ? bet.picks : [], outcome,
        profit: outcome === 'WIN' ? bet.profit : outcome === 'LOSS' ? -bet.stake : 0,
        placedAt: bet.placedAt || null, settledAt: Date.now()
    };
    const earlier = (Array.isArray(betHistory) ? betHistory : []).filter(e => !(entry.roundId && e.roundId === entry.roundId && e.mode === entry.mode));
    await chrome.storage.local.set({ betHistory: [entry, ...earlier].slice(0, BET_HISTORY_KEPT) });
}

async function settlePendingBet(results) {
    const st = await chrome.storage.local.get(['pendingBet', 'totalProfit', 'winStreak', 'maxWinStreak', 'maxLossStreakRec', 'localLossStreak', 'streakLoss', 'chatId', 'licenseKey']);
    const bet = st.pendingBet;
    if (!bet) return false;

    const entry = bet.roundId ? results.find(r => r.round_id === bet.roundId) : null;
    const outcome = entry ? entry[RESULT_KEYS[bet.mode]] : null;

    if (outcome !== 'WIN' && outcome !== 'LOSS') {
        // The server reports a round when the page moves on to the next week. Once the page
        // is a further week on and the round is still missing (the generator was restarted
        // mid-round, say), the result is never coming.
        const weekEl = getIframeDoc().querySelector(SELECTORS.currentWeek);
        const pageWeek = weekEl ? parseInt(normalizeWeek(weekEl.innerText), 10) : NaN;
        const betWeek = parseInt(normalizeWeek(bet.week), 10);
        const stillDue = isNaN(pageWeek) || isNaN(betWeek) || pageWeek === betWeek || pageWeek === betWeek + 1 || (pageWeek === 1 && betWeek > 1);
        const waiting = !entry && bet.placedAt && stillDue && Date.now() - bet.placedAt < PENDING_TIMEOUT_MS;
        if (waiting) return true;
        await recordBetHistory(bet, 'UNKNOWN');
        await chrome.storage.local.set({ pendingBet: null });
        addLogEntry(`Result unknown for ${bet.week || 'last bet'} - not counted, check Bet9ja`);
        return false;
    }

    let currentTotal = st.totalProfit || 0;
    let wStrk = st.winStreak || 0;
    let mWStrk = st.maxWinStreak || 0;
    let mLStrk = st.maxLossStreakRec || 0;
    let lossStreak = st.localLossStreak || 0;
    let streakLoss = lossStreak > 0 ? (parseFloat(st.streakLoss) || 0) : 0;

    if (outcome === 'WIN') {
        streakLoss = 0;
        currentTotal += bet.profit;
        addLogEntry(`Won +₦${bet.profit.toFixed(2)}`);
        wStrk++;
        if (wStrk > mWStrk) mWStrk = wStrk;
        lossStreak = 0;
    } else {
        currentTotal -= bet.stake;
        addLogEntry(`Lost -₦${bet.stake.toFixed(2)}`);
        wStrk = 0;
        streakLoss = parseFloat((streakLoss + bet.stake).toFixed(2));
        lossStreak++;
        if (lossStreak > mLStrk) mLStrk = lossStreak;
    }

    await chrome.storage.local.set({
        totalProfit: currentTotal,
        pendingBet: null,
        winStreak: wStrk,
        maxWinStreak: mWStrk,
        maxLossStreakRec: mLStrk,
        localLossStreak: lossStreak,
        streakLoss: streakLoss
    });
    await recordBetHistory(bet, outcome);
    updateOverlayTotalProfit(currentTotal);

    if (st.chatId && st.licenseKey) {
        virtualApiFetch('/send_receipt', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-License-Key': st.licenseKey },
            body: JSON.stringify({ chat_id: st.chatId, result: outcome, stake: bet.stake, profit: bet.profit, net_profit: currentTotal, win_streak: wStrk, loss_streak: lossStreak, max_win_streak: mWStrk, max_loss_streak: mLStrk })
        }).catch(e => console.log("Telegram Receipt Error:", e));
    }
    return false;
}

// Remembered in storage so reloading the page cannot bet the same week twice.
async function markWeekHandled(week) {
    await chrome.storage.local.set({ lastBetMark: { week, at: Date.now() } });
}

// Picks the market in Bet9ja's market menu. Returns the option value, or null if absent.
function findMarketValue(selectMenu, market) {
    const options = Array.from(selectMenu.options || []);
    // Bet9ja's market control is not always a real dropdown with a readable option list.
    // Then the known value is set directly; the picks are still checked against the market
    // the rows actually show before anything is clicked.
    if (options.length === 0) return market.value;
    const exact = options.find(option => option.value === market.value);
    if (exact) return exact.value;
    // Whole-name matches only: "HomeAwayScores_Over_Under_1_5" is a different market.
    const similar = market.find ? options.find(option => market.find.test(option.value) || market.find.test((option.textContent || '').trim())) : null;
    return similar ? similar.value : null;
}

// Match Result, Goal Goal/No Goal and Over/Under 1.5 are tabs above the table, not entries
// of the market menu. Opens the tab and returns true once Bet9ja marks it selected.
async function openMarketTab(tab) {
    const selected = () => !!tab.parentElement && tab.parentElement.getAttribute('aria-selected') === 'true';
    if (selected()) return true;
    simulateHumanClick(tab);
    for (let i = 0; i < 16; i++) {
        await sleep(250);
        if (selected()) { await sleep(500); return true; }
    }
    return false;
}

const inputMarket = input => (input.dataset && input.dataset.marketid) || '';
const inputOutcome = input => (input.dataset && input.dataset.oddid) || '';

function findSelection(row, target, mode, marketValue) {
    const market = MARKETS[mode];
    const inputs = Array.from(row.querySelectorAll('input.checkbox_bets'));
    // Every market's rows sit in the page at once (one hidden panel per tab), so a row only
    // counts when Bet9ja itself tags all its selections with the wanted market.
    if (inputs.some(inputMarket) && !inputs.every(input => inputMarket(input) === marketValue)) return null;
    if (mode === '1X2') {
        if (inputs.length < 3 || !['HOME', 'AWAY'].includes(target.prediction)) return null;
        let targetInput = target.prediction === "HOME" ? inputs[0] : inputs[2];
        if (inputs.some(inputOutcome)) {
            const named = inputs.filter(input => inputOutcome(input).toUpperCase() === target.prediction);
            if (named.length !== 1) return null;
            targetInput = named[0];
        }
        const element = row.querySelector(`label[for='${targetInput.id}']`);
        return isVisible(element) ? { element, tag: target.prediction } : null;
    }
    // Two-way markets: prefer the selection named for this outcome, and only fall back to the
    // position when the row shows exactly the two outcomes of the chosen market.
    const named = inputs.filter(input => market.pick.test(inputOutcome(input)));
    if (named.length === 1) {
        const element = row.querySelector(`label[for='${named[0].id}']`);
        return isVisible(element) ? { element, tag: market.name } : null;
    }
    let labels = Array.from(row.querySelectorAll('label[for]')).filter(label => isVisible(label) && market.pick.test(label.getAttribute('for') || ''));
    const ofMarket = labels.filter(label => (label.getAttribute('for') || '').includes(marketValue));
    if (ofMarket.length) labels = ofMarket;
    let element = labels.length === 1 ? labels[0] : null;
    const showsThisMarket = inputs.every(input => String(input.id || '').includes(marketValue));
    if (!element && labels.length === 0 && inputs.length === 2 && showsThisMarket) {
        const fallback = row.querySelector(`label[for='${inputs[market.fallbackIndex].id}']`);
        if (isVisible(fallback)) element = fallback;
    }
    return element ? { element, tag: market.name } : null;
}

async function executeBets(payload) {
    if (!payload.ok) return;

    const stillPending = await settlePendingBet(payload.results);

    const storage = await chrome.storage.local.get(['botEnabled', 'baseStake', 'takeProfit', 'stopLoss', 'maxLossStreak', 'maxStake', 'minOdds', 'totalProfit', 'localLossStreak', 'streakLoss', 'lastBetMark', 'licenseKey', 'followTip']);
    if (!storage.botEnabled) return;
    if (storage.baseStake === undefined || storage.baseStake === '' ||
        storage.maxLossStreak === undefined || storage.maxLossStreak === '' ||
        !storage.licenseKey) {
        await triggerCircuitBreaker("Setup Missing");
        return;
    }

    const conf = {
        baseStake: parseFloat(storage.baseStake),
        takeProfit: parseFloat(storage.takeProfit) || 0,
        stopLoss: Math.abs(parseFloat(storage.stopLoss)) || 0,
        maxLossStreak: parseInt(storage.maxLossStreak) || 0,
        maxStake: parseFloat(storage.maxStake) || 0,
        minOdds: parseFloat(storage.minOdds) > 1 ? parseFloat(storage.minOdds) : (DEFAULT_MIN_ODDS_BY_MODE[payload.mode] || DEFAULT_MIN_ODDS)
    };
    if (!(conf.baseStake > 0)) { await triggerCircuitBreaker("Invalid Base Stake"); return; }

    if (!payload.serverSupported) { updateOverlayStatus('Server update required', 'error'); return; }
    if (stillPending) {
        // Say which bet is being waited on; the log is lost whenever the page reloads.
        const pending = (await chrome.storage.local.get(['pendingBet'])).pendingBet;
        if (pending) {
            const marketName = MARKETS[pending.mode] ? MARKETS[pending.mode].name : pending.mode;
            updateOverlayWeek(`${pending.week || '-'} | ₦${pending.stake} ${marketName}`);
        }
        updateOverlayStatus('Bet placed. Waiting for the result.', 'info');
        return;
    }

    const currentTotal = storage.totalProfit || 0;
    const lossStreak = storage.localLossStreak || 0;
    if (conf.takeProfit > 0 && currentTotal >= conf.takeProfit) { await triggerCircuitBreaker(`Target Reached (+₦${conf.takeProfit})`); return; }
    if (conf.stopLoss > 0 && currentTotal <= -conf.stopLoss) { await triggerCircuitBreaker(`Stop Loss Hit (-₦${conf.stopLoss})`); return; }
    if (conf.maxLossStreak > 0 && lossStreak >= conf.maxLossStreak) { await triggerCircuitBreaker(`Max Loss Streak (${conf.maxLossStreak})`); return; }

    const doc = getIframeDoc();
    const weekEl = doc.querySelector(SELECTORS.currentWeek);
    if (!weekEl) return;
    const currentWeekStr = weekEl.innerText.trim();

    const mark = storage.lastBetMark;
    if (mark && mark.week === currentWeekStr && Date.now() - mark.at < WEEK_LOCK_MS) return;

    const targets = payload.targets;
    const targetMode = payload.mode;
    const market = MARKETS[targetMode];
    if (!market) { await triggerCircuitBreaker(`Unknown mode ${targetMode}`); return; }
    if (!payload.roundId || !payload.readyWeek || normalizeWeek(payload.readyWeek) !== normalizeWeek(currentWeekStr)) {
        updateOverlayStatus('Waiting for the next pick', 'info');
        return;
    }
    // The website publishes no pick for a market when the round does not qualify.
    if (targets.length !== market.picks) {
        updateOverlayStatus(`No ${market.name} pick this round`, 'info');
        return;
    }
    // Follow the auto tip: bet only rounds the tip marks PLAY (setting 'on'), or only rounds it marks
    // WAIT (setting 'wait'). No bet means the stake and the loss streak stay where they are. Without a
    // call (old server, missing confidence) nothing is bet.
    const tipSide = storage.followTip === 'on' ? 'PLAY' : storage.followTip === 'wait' ? 'WAIT' : null;
    const tipRuleHere = TIP_MODES.includes(targetMode) && !(LATER_TIP_MODES.includes(targetMode) && !(payload.tipModes || []).includes(targetMode));
    if (tipSide && tipRuleHere) {
        if (!payload.tipSupported) { updateOverlayStatus('Server update needed for Follow the auto tip', 'error'); return; }
        if (payload.tipCall !== tipSide) {
            document.getElementById('matches-list').innerHTML = '';      // the last round's bet is over
            updateFinancials("0.00", "0.00", "0.00", "0.00");
            updateOverlayWeek(currentWeekStr);
            const said = payload.tipCall === 'PLAY' ? 'The tip says PLAY.' : payload.tipCall === 'WAIT' ? 'The tip says WAIT.' : 'There is no tip.';
            updateOverlayStatus(`${said} You bet ${tipSide} rounds only, so this ${market.name} round is skipped.`, 'info');
            return;
        }
    }

    document.getElementById('matches-list').innerHTML = '';
    updateFinancials("0.00", "0.00", "0.00", "0.00");
    updateOverlayWeek(currentWeekStr);
    updateOverlayStatus(`Finding the ${market.name} pick`, 'success');

    let dataLoaded = false;
    for (let i = 0; i < 10; i++) {
        if (doc.querySelectorAll(SELECTORS.tableRow).length > 5) { dataLoaded = true; break; }
        await sleep(1000);
    }
    if (!dataLoaded) { updateOverlayStatus('The match list did not load', 'error'); return; }

    const selectMenu = doc.getElementById('bet-select-market');
    const marketTab = doc.querySelector(`#tabs-list-market a[data-value="${market.value}"]`);
    let marketValue = market.value;
    if (marketTab) {
        if (!(await openMarketTab(marketTab))) {
            await triggerCircuitBreaker(`${market.name} tab did not open on Bet9ja - no bet placed`);
            return;
        }
    } else if (selectMenu) {
        marketValue = findMarketValue(selectMenu, market);
        if (!marketValue) {
            const seen = Array.from(selectMenu.options || []).map(option => option.value).join(', ').slice(0, 160);
            await triggerCircuitBreaker(`${market.name} market not found on Bet9ja (menu has: ${seen}) - no bet placed`);
            return;
        }
        selectMenu.value = marketValue;
        selectMenu.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(2500);
    } else if (targetMode !== '1X2') {
        await triggerCircuitBreaker('Market menu not found - no bet placed');
        return;
    }

    // Find every selection first; nothing is clicked unless the whole pick is available.
    const picks = [];
    const allRows = Array.from(doc.querySelectorAll(SELECTORS.tableRow));
    for (const target of targets) {
        for (const row of allRows) {
            const textContent = row.innerText.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
            if (!textContent.includes(target.home_team) || !textContent.includes(target.away_team)) continue;
            const selection = findSelection(row, target, targetMode, marketValue);
            if (selection && !picks.some(p => p.element === selection.element)) { picks.push({ ...selection, target }); break; }
        }
    }

    // From here the week is finished for this browser, whether or not a bet goes through.
    await markWeekHandled(currentWeekStr);

    if (picks.length !== market.picks) {
        updateOverlayStatus(`Only found ${picks.length} of ${market.picks} on the page. No bet placed.`, 'error');
        const seen = Array.from(doc.querySelectorAll(`input.checkbox_bets[data-marketid="${marketValue}"]`)).slice(0, 3).map(input => input.id).join(', ');
        addLogEntry(`Pick not found, or its odds are closed${seen ? ` (page has: ${seen})` : ''}`);
        return;
    }

    let oddsValue = 1;
    for (const p of picks) {
        p.odds = parseFloat(p.element.innerText || p.element.textContent);
        oddsValue *= p.odds;
    }
    oddsValue = parseFloat(oddsValue.toFixed(2));
    if (isNaN(oddsValue) || picks.some(p => !(p.odds > 1)) || oddsValue < conf.minOdds) {
        for (const p of picks) addMatchToOverlay(p.target.home_team, p.target.away_team, `[${p.tag}] ${isNaN(p.odds) ? '-' : p.odds}`, 'error');
        updateOverlayStatus('Skipped: odds too low', 'info');
        addLogEntry(`Skipped ${currentWeekStr}: odds ${isNaN(oddsValue) ? '-' : oddsValue} below ${conf.minOdds}`);
        return;
    }

    const streakLoss = lossStreak > 0 ? (parseFloat(storage.streakLoss) || 0) : 0;
    const finalStake = recoveryStake(conf.baseStake, streakLoss, oddsValue);
    const expectedReturn = parseFloat((finalStake * oddsValue).toFixed(2));
    const pureProfit = parseFloat((expectedReturn - finalStake).toFixed(2));

    if (conf.maxStake > 0 && finalStake > conf.maxStake) { await triggerCircuitBreaker(`Next stake ₦${finalStake} is above Max Stake`); return; }
    if (conf.stopLoss > 0 && currentTotal - finalStake < -conf.stopLoss) { await triggerCircuitBreaker(`Next stake ₦${finalStake} would pass Stop Loss`); return; }

    updateOverlayStatus('Selecting the pick', 'info');
    for (const p of picks) {
        simulateHumanClick(p.element);
        addMatchToOverlay(p.target.home_team, p.target.away_team, `[${p.tag}] ${p.odds}`, 'success');
        await sleep(2000);
    }

    updateFinancials(oddsValue.toFixed(2), finalStake.toFixed(2), expectedReturn.toFixed(2), pureProfit.toFixed(2));
    updateOverlayStatus('Placing the bet', 'info');
    addLogEntry(streakLoss > 0 ? `Stake ₦${finalStake.toFixed(2)} to win back ₦${streakLoss.toFixed(2)}` : `Stake ₦${finalStake.toFixed(2)} (base stake)`);

    const stakeInput = doc.querySelector(SELECTORS.stakeInput);
    const betBtn = doc.querySelector(SELECTORS.placeBetBtn);
    if (!stakeInput || !betBtn) { await triggerCircuitBreaker('Bet slip not found - no bet placed'); return; }

    stakeInput.value = finalStake;
    stakeInput.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(1000);
    simulateHumanClick(betBtn);

    const confirmBtn = await waitForVisible(doc, SELECTORS.confirmBetBtn, 5000);
    if (!confirmBtn) { await triggerCircuitBreaker('Confirm button missing - no bet placed'); return; }
    simulateHumanClick(confirmBtn);

    // Only count the bet once Bet9ja shows the sent-ticket dialog.
    const closeBtn = await waitForVisible(doc, SELECTORS.closeTicketBtn, 8000);
    if (!closeBtn) {
        await triggerCircuitBreaker('Bet not confirmed - check your Bet9ja bet history');
        return;
    }

    await chrome.storage.local.set({ pendingBet: { stake: finalStake, profit: pureProfit, odds: oddsValue, week: currentWeekStr, roundId: payload.roundId, mode: targetMode, placedAt: Date.now(),
        picks: picks.map(p => ({ home: p.target.home_team, away: p.target.away_team, pick: p.tag })) } });
    updateOverlayStatus('Bet confirmed', 'success');
    addLogEntry(`Bet placed: ₦${finalStake.toFixed(2)}`);
    simulateHumanClick(closeBtn);
}

setInterval(async () => {
    if (isBusy) return;
    isBusy = true;
    try {
        const payload = await fetchAIData();
        await executeBets(payload);
    } catch (e) {
        addLogEntry('Error: ' + e.message);
    }
    isBusy = false;
}, POLLING_INTERVAL_MS);
