document.addEventListener('DOMContentLoaded', () => {
    const serverStatus = document.getElementById('server-status');
    const botStatus = document.getElementById('bot-status');
    const toggleBtn = document.getElementById('toggle-btn');
    const saveBtn = document.getElementById('save-btn');
    const profitDisplay = document.getElementById('profit-display');
    const resetBtn = document.getElementById('reset-btn');
    const alertMsg = document.getElementById('alert-msg');
    const streakDisplay = document.getElementById('streak-display');
    const unsavedNote = document.getElementById('unsaved-note');
    
    const inputs = {
        licenseKey: document.getElementById('license-key'),
        baseStake: document.getElementById('base-stake'),
        takeProfit: document.getElementById('tp-limit'),
        stopLoss: document.getElementById('sl-limit'),
        maxLossStreak: document.getElementById('max-streak-limit'),
        maxStake: document.getElementById('max-stake-limit'),
        minOdds: document.getElementById('min-odds-limit'),
        chatId: document.getElementById('chat-id-input'),
        bettingMode: document.getElementById('betting-mode'),
        followTip: document.getElementById('follow-tip')
    };
    
    let isRunning = false;

    chrome.storage.local.get(['botEnabled', 'licenseKey', 'baseStake', 'takeProfit', 'stopLoss', 'maxLossStreak', 'maxStake', 'minOdds', 'chatId', 'totalProfit', 'bettingMode', 'followTip', 'localLossStreak'], (res) => {
        isRunning = !!res.botEnabled;
        if (res.licenseKey !== undefined) inputs.licenseKey.value = res.licenseKey;
        if (res.baseStake !== undefined) inputs.baseStake.value = res.baseStake;
        if (res.takeProfit !== undefined) inputs.takeProfit.value = res.takeProfit;
        if (res.stopLoss !== undefined) inputs.stopLoss.value = res.stopLoss;
        if (res.maxLossStreak !== undefined) inputs.maxLossStreak.value = res.maxLossStreak;
        if (res.maxStake) inputs.maxStake.value = res.maxStake;
        if (res.minOdds) inputs.minOdds.value = res.minOdds;
        if (res.chatId !== undefined) inputs.chatId.value = res.chatId;
        if (res.bettingMode !== undefined) inputs.bettingMode.value = res.bettingMode;
        inputs.followTip.value = ['on', 'wait'].includes(res.followTip) ? res.followTip : 'off';
        
        updateProfitUI(res.totalProfit || 0, res.localLossStreak);
        updateUI();
        showTipNote();
        if (!res.licenseKey) showTab('account');      // the first thing a new member needs
    });

    let alertTimer = null;
    function showAlert(msg, isError = false) {
        alertMsg.textContent = msg;
        alertMsg.className = isError ? 'is-error' : '';
        clearTimeout(alertTimer);
        alertTimer = setTimeout(() => { alertMsg.textContent = ''; }, isError ? 8000 : 4000);
    }

    // Two tabs: Play and Account.
    const tabs = [...document.querySelectorAll('[role="tab"]')];
    function showTab(name) {
        for (const tab of tabs) {
            const chosen = tab.dataset.tab === name;
            tab.setAttribute('aria-selected', String(chosen));
            tab.tabIndex = chosen ? 0 : -1;
            document.getElementById(`tab-${tab.dataset.tab}`).hidden = !chosen;
        }
        document.getElementById('tab-body').scrollTop = 0;
    }
    for (const tab of tabs) {
        tab.addEventListener('click', () => showTab(tab.dataset.tab));
        tab.addEventListener('keydown', (event) => {
            if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
            const other = tabs.find(t => t !== tab);
            showTab(other.dataset.tab);
            other.focus();
        });
    }

    // Marks the empty boxes that must be filled in and opens the tab of the first one.
    function missingInput() {
        const needed = [inputs.licenseKey, inputs.baseStake, inputs.takeProfit, inputs.stopLoss, inputs.maxLossStreak];
        const missing = needed.filter(input => !input.value.trim());
        needed.forEach(input => input.classList.toggle('is-missing', missing.includes(input)));
        if (missing.length) showTab(missing[0] === inputs.licenseKey ? 'account' : 'play');
        return missing.length > 0;
    }

    document.getElementById('tab-body').addEventListener('input', (event) => {
        event.target.classList.remove('is-missing');
        if (event.target.closest('[data-instant]')) return;
        unsavedNote.hidden = false;
        showTipNote();
    });

    function showTipNote() {
        const mode = inputs.bettingMode.value, tip = inputs.followTip.value;
        const weaker = ['OU', 'UN'].includes(mode) ? ' The rule for this bet is weaker than the others.' : '';
        document.getElementById('tip-note').textContent = tip === 'off' ? 'Bets every pick the website publishes.'
            : mode === 'NG' ? 'NG has no PLAY or WAIT tip, so every NG pick is still played.'
            : tip === 'on' ? 'Skips rounds the tip marks WAIT. The stake and losing streak stay as they are.' + weaker
            : 'Skips rounds the tip marks PLAY. In past results WAIT rounds won less often than PLAY rounds.' + weaker;
    }

    // Colours: the website's light and dark themes. Follows the computer until one is chosen.
    const themeSelect = document.getElementById('theme-select');
    function applyTheme(theme) {
        if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
        else delete document.documentElement.dataset.theme;
    }
    themeSelect.value = localStorage.getItem('virtual_theme') || 'auto';
    applyTheme(themeSelect.value);
    themeSelect.addEventListener('change', () => { localStorage.setItem('virtual_theme', themeSelect.value); applyTheme(themeSelect.value); });

    saveBtn.addEventListener('click', () => {
        const conf = {
            licenseKey: inputs.licenseKey.value.trim(),
            baseStake: parseFloat(inputs.baseStake.value),
            takeProfit: parseFloat(inputs.takeProfit.value),
            stopLoss: parseFloat(inputs.stopLoss.value),
            maxLossStreak: parseInt(inputs.maxLossStreak.value),
            maxStake: parseFloat(inputs.maxStake.value) || 0,
            minOdds: parseFloat(inputs.minOdds.value) || 0,
            chatId: inputs.chatId.value.trim(),
            bettingMode: inputs.bettingMode.value,
            followTip: ['on', 'wait'].includes(inputs.followTip.value) ? inputs.followTip.value : 'off'
        };

        if (!conf.licenseKey) {
            missingInput();
            showAlert('Enter your licence key.', true);
            return;
        }

        if (conf.minOdds && conf.minOdds <= 1) {
            showAlert('Lowest total odds must be above 1.', true);
            return;
        }

        if (isNaN(conf.baseStake) || isNaN(conf.takeProfit) || isNaN(conf.stopLoss) || isNaN(conf.maxLossStreak)) {
            missingInput();
            showAlert('Fill in the stake, stop loss, take profit and losses in a row.', true);
            return;
        }

        chrome.storage.local.set(conf, () => {
            unsavedNote.hidden = true;
            showAlert('Settings saved.');
        });
    });

    // Asked inside the popup: Chrome's own confirm() box does not fit in an extension popup and freezes it.
    const resetAsk = document.getElementById('reset-ask'), resetCancel = document.getElementById('reset-cancel');
    function askReset(asking) {
        resetAsk.hidden = asking;
        document.getElementById('reset-confirm').hidden = !asking;
        (asking ? resetCancel : resetAsk).focus();
    }
    resetAsk.addEventListener('click', () => askReset(true));
    resetCancel.addEventListener('click', () => askReset(false));

    resetBtn.addEventListener('click', () => {
        askReset(false);
        chrome.storage.local.set({ 
            totalProfit: 0, pendingBet: null, winStreak: 0, maxWinStreak: 0, 
            maxLossStreakRec: 0, localLossStreak: 0, streakLoss: 0, lastBetMark: null,
            licenseKey: '', baseStake: '', takeProfit: '', stopLoss: '', maxLossStreak: '', maxStake: 0, minOdds: 0
        });
        inputs.maxStake.value = '';
        inputs.minOdds.value = '';
        
        inputs.licenseKey.value = '';
        inputs.baseStake.value = '';
        inputs.takeProfit.value = '';
        inputs.stopLoss.value = '';
        inputs.maxLossStreak.value = '';
        
        updateProfitUI(0, 0);
        unsavedNote.hidden = true;
        showAlert('Everything is cleared.');
    });

    toggleBtn.addEventListener('click', () => {
        if (!isRunning) {
            const lk = inputs.licenseKey.value;
            const bs = inputs.baseStake.value;
            const tp = inputs.takeProfit.value;
            const sl = inputs.stopLoss.value;
            const mls = inputs.maxLossStreak.value;

            if (!lk || !bs || !tp || !sl || !mls) {
                missingInput();
                showAlert('Fill in the marked boxes and save before you start.', true);
                return; 
            }
            // Betting uses the saved settings, so never start with others on the screen.
            if (!unsavedNote.hidden) {
                showAlert('Save your changes before you start.', true);
                return;
            }
            chrome.storage.local.set({ botEnabled: true, localLossStreak: 0, streakLoss: 0 });
        } else {
            chrome.storage.local.set({ botEnabled: false });
        }
    });

    function updateProfitUI(amount, lossStreak = 0) {
        profitDisplay.textContent = amount >= 0 ? `+₦${amount.toFixed(2)}` : `-₦${Math.abs(amount).toFixed(2)}`;
        profitDisplay.className = amount > 0 ? 'is-up' : amount < 0 ? 'is-down' : '';
        streakDisplay.textContent = lossStreak || 0;
    }

    function updateUI() {
        toggleBtn.textContent = isRunning ? 'Stop' : 'Start';
        toggleBtn.className = isRunning ? 'is-on' : '';
        botStatus.textContent = isRunning ? 'Running' : 'Stopped';
        botStatus.className = isRunning ? 'is-on' : '';
    }

    function showServer(text, bad) {
        serverStatus.textContent = text;
        serverStatus.className = bad ? 'is-bad' : '';
    }

    setInterval(async () => {
        chrome.storage.local.get(['totalProfit', 'botEnabled', 'licenseKey', 'localLossStreak'], async (res) => {
            updateProfitUI(res.totalProfit || 0, res.localLossStreak);
            if (isRunning !== !!res.botEnabled) {
                isRunning = !!res.botEnabled;
                updateUI();
            }

            try {
                const response = await virtualApiFetch('/get_bets', {
                    headers: { 'X-License-Key': res.licenseKey || '' }
                });
                
                if (response.status === 401) showServer(res.licenseKey ? 'This licence key is not accepted.' : 'Enter your licence key and save.', true);
                else if (!response.ok) showServer(`The server has a problem (error ${response.status}).`, true);
                else showServer('Connected. Your licence key works.');
            } catch (e) {
                showServer('The server cannot be reached.', true);
            }
        });
    }, 2000);
});