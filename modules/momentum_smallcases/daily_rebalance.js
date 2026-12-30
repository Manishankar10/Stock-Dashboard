/**
 * CAPITAL DESK - OPTIONAL DAILY REBALANCE POPUP MODULE (ISOLATED / CUTTABLE)
 * Location: modules/momentum_smallcases/daily_rebalance.js
 *
 * Self-contained popup modal UI for Daily Rebalance after Withdraw:
 * - Set window.MSC_DAILY_REBALANCE_ENABLED = false (or remove script tag) to cut anytime.
 * - Renders inside a dedicated popup modal (#mscDailyRebalanceModal) strictly showing:
 *   1. Daily Rebalance Timeline (trading days only, starting after last monthly rebalance)
 *   2. Rebalance Data (Added, Removed, Retained)
 *   3. Portfolio Holdings Snapshot
 *   4. Exited Stocks
 */

(function () {
    if (typeof window.MSC_DAILY_REBALANCE_ENABLED === 'undefined') {
        window.MSC_DAILY_REBALANCE_ENABLED = true;
    }

    const MODAL_ID = 'mscDailyRebalanceModal';
    const BTN_ID = 'mscDailyRebalanceBtn';
    let dailyState = createEmptyDailyState(null);

    function createEmptyDailyState(strategyId) {
        return {
            strategyId: strategyId || null,
            baseRunDate: null,
            baseRunTitle: null,
            baseRunValue: null,
            latestSyncedDate: null,
            priceMode: null,
            needsRefresh: false,
            monthSummary: null,
            cutoffDate: null,
            runs: [],
            selectedIdx: null,
            exitScope: 'day',
            isLoading: false,
        };
    }

    function applyDailyResponseData(strategyId, data) {
        const runs = Array.isArray(data && data.runs) ? data.runs : [];
        dailyState = {
            strategyId,
            baseRunDate: (data && data.base_run_date) || null,
            baseRunTitle: (data && data.base_run_title) || 'Last Monthly Rebalance',
            baseRunValue: (data && data.base_run_value != null) ? Number(data.base_run_value) : null,
            latestSyncedDate: (data && data.latest_synced_date) || null,
            priceMode: (data && data.price_mode) || null,
            needsRefresh: Boolean(data && data.needs_refresh),
            monthSummary: (data && data.month_summary) || null,
            cutoffDate: (data && data.cutoff_date) || null,
            runs,
            selectedIdx: runs.length > 0 ? runs.length - 1 : null,
            exitScope: 'day',
            isLoading: false,
        };
    }

    function resolveSnapshotVal(snap) {
        const s = snap || {};
        if (s.total_portfolio_value != null) return Number(s.total_portfolio_value || 0);
        const holdings = Array.isArray(s.holdings) ? s.holdings : [];
        const hVal = holdings.reduce((acc, h) => {
            const v = (h.current_value != null) ? Number(h.current_value) : (Number(h.quantity || 0) * Number(h.current_price || 0));
            return acc + (Number.isFinite(v) ? v : 0);
        }, 0);
        return hVal + Number(s.wallet_balance || 0);
    }

    function resolveRunMonthMetrics(runIdx) {
        const runs = dailyState.runs || [];
        const run = runs[runIdx];
        if (!run) {
            return { baseVal: 0, curVal: 0, monthPnl: 0, monthPnlPct: 0, dayChange: 0, dayChangePct: 0 };
        }
        const curVal = resolveSnapshotVal(run.portfolio_snapshot);
        const baseVal = (run.base_run_value != null)
            ? Number(run.base_run_value)
            : (dailyState.baseRunValue != null ? Number(dailyState.baseRunValue) : curVal);
        const prevVal = runIdx > 0 ? resolveSnapshotVal(runs[runIdx - 1].portfolio_snapshot) : baseVal;

        const monthPnl = (run.month_pnl != null) ? Number(run.month_pnl) : (curVal - baseVal);
        const monthPnlPct = (run.month_pnl_percent != null)
            ? Number(run.month_pnl_percent)
            : (baseVal > 0 ? (monthPnl / baseVal) * 100.0 : 0.0);
        const dayChange = (run.day_change != null) ? Number(run.day_change) : (curVal - prevVal);
        const dayChangePct = (run.day_change_percent != null)
            ? Number(run.day_change_percent)
            : (prevVal > 0 ? (dayChange / prevVal) * 100.0 : 0.0);

        return { baseVal, curVal, monthPnl, monthPnlPct, dayChange, dayChangePct };
    }

    function resolveMonthSummary() {
        const runs = dailyState.runs || [];
        const ms = dailyState.monthSummary;
        if (ms && ms.total_pnl != null && ms.exited_month_pnl != null) {
            return {
                startValue: Number(ms.start_value || 0),
                latestValue: Number(ms.latest_value || 0),
                totalPnl: Number(ms.total_pnl || 0),
                totalPnlPct: Number(ms.total_pnl_percent || 0),
                totalFees: Number(ms.total_fees_paid || 0),
                tradingDays: Number(ms.trading_days || runs.length),
                exitedCount: Number(ms.exited_count || 0),
                exitedMonthBasis: Number(ms.exited_month_basis || 0),
                exitedMonthValue: Number(ms.exited_month_value || 0),
                exitedMonthPnl: Number(ms.exited_month_pnl || 0),
                exitedMonthPnlPct: Number(ms.exited_month_pnl_percent || 0),
                exitedRealizedInvested: Number(ms.exited_realized_invested || 0),
                exitedRealizedPnl: Number(ms.exited_realized_pnl || 0),
                exitedRealizedPnlPct: Number(ms.exited_realized_pnl_percent || 0),
                exitedFees: Number(ms.exited_fees_paid || 0),
                monthExitedStocks: Array.isArray(ms.month_exited_stocks) ? ms.month_exited_stocks : [],
            };
        }
        if (runs.length === 0) {
            const startVal = Number(dailyState.baseRunValue || 0);
            return {
                startValue: startVal,
                latestValue: startVal,
                totalPnl: 0,
                totalPnlPct: 0,
                totalFees: 0,
                tradingDays: 0,
                exitedCount: 0,
                exitedMonthBasis: 0,
                exitedMonthValue: 0,
                exitedMonthPnl: 0,
                exitedMonthPnlPct: 0,
                exitedRealizedInvested: 0,
                exitedRealizedPnl: 0,
                exitedRealizedPnlPct: 0,
                exitedFees: 0,
                monthExitedStocks: [],
            };
        }
        const lastMetrics = resolveRunMonthMetrics(runs.length - 1);
        const totalFees = runs.reduce((acc, r) => acc + Number((r.portfolio_snapshot && r.portfolio_snapshot.fees_paid) || 0), 0);
        const monthExitedStocks = [];
        let exitedInv = 0;
        let exitedVal = 0;
        let exitedPnl = 0;
        let exitedFees = 0;
        runs.forEach((r, idx) => {
            const list = r.exited_stocks || (r.portfolio_snapshot && r.portfolio_snapshot.exited_stocks) || [];
            list.forEach((ex) => {
                const qty = Number(ex.quantity || 0);
                const avgPx = Number(ex.average_price || 0);
                const exitPx = Number(ex.exit_price || 0);
                const inv = ex.invested != null ? Number(ex.invested) : qty * avgPx;
                const val = ex.exit_value != null ? Number(ex.exit_value) : qty * exitPx;
                const pnl = ex.pnl != null ? Number(ex.pnl) : (val - inv);
                const fee = ex.fee != null ? Number(ex.fee) : (val * 0.001);
                exitedInv += inv;
                exitedVal += val;
                exitedPnl += pnl;
                exitedFees += fee;
                monthExitedStocks.push({
                    run_title: r.title || `Day #${idx + 1}`,
                    executed_date: r.executed_date,
                    symbol: ex.symbol,
                    quantity: qty,
                    average_price: avgPx,
                    month_basis_price: avgPx,
                    exit_price: exitPx,
                    invested: inv,
                    month_basis_value: inv,
                    exit_value: val,
                    month_pnl: pnl,
                    month_pnl_percent: inv > 0 ? (pnl / inv) * 100.0 : 0.0,
                    pnl,
                    pnl_percent: ex.pnl_percent != null ? Number(ex.pnl_percent) : (inv > 0 ? (pnl / inv) * 100.0 : 0.0),
                    fee,
                });
            });
        });
        const exitedPct = exitedInv > 0 ? (exitedPnl / exitedInv) * 100.0 : 0.0;
        return {
            startValue: lastMetrics.baseVal,
            latestValue: lastMetrics.curVal,
            totalPnl: lastMetrics.monthPnl,
            totalPnlPct: lastMetrics.monthPnlPct,
            totalFees,
            tradingDays: runs.length,
            exitedCount: monthExitedStocks.length,
            exitedMonthBasis: exitedInv,
            exitedMonthValue: exitedVal,
            exitedMonthPnl: exitedPnl,
            exitedMonthPnlPct: exitedPct,
            exitedRealizedInvested: exitedInv,
            exitedRealizedPnl: exitedPnl,
            exitedRealizedPnlPct: exitedPct,
            exitedFees,
            monthExitedStocks,
        };
    }

    function setDailyExitScope(scope) {
        dailyState.exitScope = scope === 'month' ? 'month' : 'day';
        renderSelectedDailyRunBody();
    }

    function escHtml(str) {
        if (str === null || str === undefined) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function fmtCur(num) {
        const val = Number(num || 0);
        return val.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function fmtSignedCur(num, showPlus = true) {
        const val = Number(num || 0);
        const absStr = Math.abs(val).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        if (val < 0) return `-₹${absStr}`;
        return showPlus ? `+₹${absStr}` : `₹${absStr}`;
    }

    function fmtPct(num, showPlus = true) {
        const val = Number(num || 0);
        if (val < 0) return `${val.toFixed(2)}%`;
        return `${showPlus ? '+' : ''}${val.toFixed(2)}%`;
    }

    function fmtDate(dStr) {
        if (!dStr) return '—';
        const clean = String(dStr).trim().substring(0, 10);
        const parts = clean.split('-');
        if (parts.length === 3 && parts[0].length === 4) {
            return `${parts[2]}/${parts[1]}/${parts[0]}`;
        }
        return clean;
    }

    function notify(msg, type = 'info') {
        if (typeof window.alertToast === 'function') {
            window.alertToast(msg, type);
        } else {
            console.log(`[DailyRebalance:${type}]`, msg);
        }
    }

    function attachHorizontalScroll(mount) {
        if (!mount || mount._mscDailyScrollAttached) return;
        mount._mscDailyScrollAttached = true;

        mount.addEventListener('wheel', (evt) => {
            if (mount.scrollWidth - mount.clientWidth <= 0) return;
            const delta = Math.abs(evt.deltaY) >= Math.abs(evt.deltaX) ? evt.deltaY : evt.deltaX;
            if (delta !== 0) {
                evt.preventDefault();
                mount.scrollLeft += delta;
            }
        }, { passive: false });
    }

    function ensureDailyRebalanceModal() {
        if (typeof document === 'undefined' || !document.body) return null;
        let modal = document.getElementById(MODAL_ID);
        if (modal) {
            if (modal.parentElement !== document.body) {
                document.body.appendChild(modal);
            }
            return modal;
        }

        modal = document.createElement('div');
        modal.id = MODAL_ID;
        modal.className = 'modal-backdrop msc-modal-backdrop';
        modal.style.display = 'none';
        modal.onclick = function (event) {
            if (event.target === modal) {
                closeDailyRebalanceModal();
            }
        };

        modal.innerHTML = `
            <div class="modal-container msc-modal-container msc-modal-container-xl" role="dialog" aria-modal="true" style="max-width: 1220px; width: 96%; max-height: 92vh; display: flex; flex-direction: column;">
                <div class="msc-modal-header" style="padding: 14px 20px; border-bottom: 1px solid var(--border-color); display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-shrink: 0;">
                    <div style="display: flex; align-items: center; gap: 10px; min-width: 0;">
                        <span style="display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 34px; border-radius: 8px; background: rgba(99, 102, 241, 0.16); color: #818cf8; border: 1px solid rgba(99, 102, 241, 0.35); font-size: 17px; flex-shrink: 0;">
                            📅
                        </span>
                        <div style="min-width: 0;">
                            <h3 class="msc-modal-title" style="margin: 0; font-size: 16px; font-weight: 700; color: var(--text-primary); display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                                <span>Daily Rebalance Timeline (Trading Days Only)</span>
                                <span id="mscDailyCountBadge" class="badge" style="display: none; background: rgba(99, 102, 241, 0.16); color: #818cf8; font-size: 11px; padding: 2px 8px; border-radius: 999px;">0 Trading Days</span>
                            </h3>
                            <div id="mscDailySubtitle" style="font-size: 11.5px; color: var(--text-secondary); margin-top: 2px;">
                                Compares trading days sequentially from last monthly rebalance up to today.
                            </div>
                        </div>
                    </div>
                    <button type="button" class="msc-modal-close-btn" onclick="closeDailyRebalanceModal()" style="font-size: 18px; line-height: 1; padding: 4px 8px;">✕</button>
                </div>

                <div id="mscDailyModalBody" class="msc-modal-body" style="padding: 16px 20px; overflow-y: auto; flex: 1 1 auto; min-height: 0;">
                    <div style="text-align: center; padding: 40px 20px; color: var(--text-secondary);">Ready to load Daily Rebalance.</div>
                </div>

                <div class="msc-modal-footer" style="padding: 12px 20px; border-top: 1px solid var(--border-color); display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; flex-shrink: 0;">
                    <div style="font-size: 11.5px; color: var(--text-secondary);">
                        💡 Separate trading-day tracker anchored to last monthly rebalance &bull; Automatically cleared on next Monthly Rebalance.
                    </div>
                    <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                        <button type="button" id="mscDailyRefreshBtn" class="btn-secondary" onclick="refreshDailyRebalanceInModal()" style="font-size: 12.5px; padding: 6px 14px; display: inline-flex; align-items: center; gap: 5px;" title="Recompute daily sequence up to today">
                            <span>↻</span> <span>Refresh Daily</span>
                        </button>
                        <button type="button" id="mscDailyClearBtn" class="btn-secondary" onclick="clearDailyRebalance()" style="font-size: 12.5px; padding: 6px 14px; color: #ef4444; border-color: rgba(239, 68, 68, 0.35); display: inline-flex; align-items: center; gap: 5px;" title="Delete stored daily rebalance timeline">
                            <span>🗑️</span> <span>Clear</span>
                        </button>
                        <button type="button" class="btn-secondary" onclick="closeDailyRebalanceModal()" style="font-size: 12.5px; padding: 6px 18px;">Close</button>
                    </div>
                </div>
            </div>
        `;

        document.body.appendChild(modal);
        return modal;
    }

    function hideDailyRebalancePanel() {
        const modal = document.getElementById(MODAL_ID);
        if (modal) {
            modal.style.display = 'none';
        }
    }

    function closeDailyRebalanceModal() {
        hideDailyRebalancePanel();
    }

    function renderDailyRebalanceActionButton(strategy) {
        if (!window.MSC_DAILY_REBALANCE_ENABLED) return '';
        if (!strategy || strategy.status !== 'ACTIVE') return '';
        const runsLen = Array.isArray(strategy.runs)
            ? strategy.runs.length
            : Number(strategy.runs_count || 0);
        if (runsLen <= 0) return '';

        const sid = escHtml(String(strategy.id || ''));
        return `
            <button type="button"
                id="${BTN_ID}"
                class="btn-secondary"
                onclick="openDailyRebalanceModal('${sid}')"
                style="font-size: 13px; padding: 7px 16px; display: inline-flex; align-items: center; gap: 6px; background: rgba(99, 102, 241, 0.12); color: #818cf8; border: 1px solid rgba(99, 102, 241, 0.38); border-radius: 6px; font-weight: 600; cursor: pointer; transition: all 0.2s;"
                onmouseover="this.style.background='rgba(99, 102, 241, 0.22)'"
                onmouseout="this.style.background='rgba(99, 102, 241, 0.12)'"
                title="Open Daily Rebalance popup (trading days from last monthly rebalance up to today)">
                <span>📅</span> <span>Daily Rebalance</span>
            </button>
        `;
    }

    function setButtonLoading(loading) {
        const btn = document.getElementById(BTN_ID);
        if (btn) {
            btn.disabled = loading;
            btn.innerHTML = loading
                ? '<span>⏳</span> <span>Running Daily...</span>'
                : '<span>📅</span> <span>Daily Rebalance</span>';
        }
        const refBtn = document.getElementById('mscDailyRefreshBtn');
        if (refBtn) {
            refBtn.disabled = loading;
            refBtn.innerHTML = loading
                ? '<span>⏳</span> <span>Running...</span>'
                : '<span>↻</span> <span>Refresh Daily</span>';
        }
    }

    async function loadDailyRebalanceState(strategyId) {
        if (!window.MSC_DAILY_REBALANCE_ENABLED || !strategyId) {
            hideDailyRebalancePanel();
            return;
        }
        if (dailyState.strategyId !== strategyId) {
            dailyState = createEmptyDailyState(strategyId);
            hideDailyRebalancePanel();
        }

        try {
            const res = await fetch(`/api/momentum-smallcases/strategies/${encodeURIComponent(strategyId)}/daily-rebalance`);
            const data = await res.json();
            if (!res.ok || !data.success || data.enabled === false) {
                dailyState.runs = [];
                dailyState.monthSummary = null;
                dailyState.selectedIdx = null;
                return;
            }
            const runs = Array.isArray(data.runs) ? data.runs : [];
            applyDailyResponseData(strategyId, data);
            const modal = document.getElementById(MODAL_ID);
            if (modal && modal.style.display === 'flex') {
                if (runs.length > 0) {
                    renderDailyModalContent(true);
                } else {
                    hideDailyRebalancePanel();
                }
            }
        } catch (err) {
            console.warn('Error loading Daily Rebalance state:', err);
        }
    }

    async function openDailyRebalanceModal(strategyId) {
        if (!window.MSC_DAILY_REBALANCE_ENABLED || !strategyId) return;
        const modal = ensureDailyRebalanceModal();
        if (!modal) return;
        modal.style.display = 'flex';

        if (dailyState.strategyId !== strategyId) {
            dailyState = createEmptyDailyState(strategyId);
        }

        // Check stored state first; if up to date for this strategy display immediately in popup
        if (dailyState.runs && dailyState.runs.length > 0 && !dailyState.needsRefresh) {
            renderDailyModalContent(true);
            return;
        }

        // Fetch GET first in case another tab computed it; auto-refresh if missing, legacy T-1, or behind latest synced date
        const body = document.getElementById('mscDailyModalBody');
        if (body) {
            body.innerHTML = (typeof window.createBrandLoaderHTML === 'function')
                ? window.createBrandLoaderHTML({
                    title: 'Loading Daily Rebalance...',
                    badge: 'Trading Days Only',
                    subtitle: 'Checking stored daily timeline and syncing up to the latest synced price date...'
                })
                : `<div style="text-align: center; padding: 36px; color: var(--text-secondary);">Loading Daily Rebalance...</div>`;
        }

        try {
            const gRes = await fetch(`/api/momentum-smallcases/strategies/${encodeURIComponent(strategyId)}/daily-rebalance`);
            const gData = await gRes.json();
            if (gRes.ok && gData.success && Array.isArray(gData.runs) && gData.runs.length > 0 && !gData.needs_refresh) {
                applyDailyResponseData(strategyId, gData);
                renderDailyModalContent(true);
                return;
            }
        } catch (_) {}

        await executeDailyRebalance(strategyId, true);
    }

    function refreshDailyRebalanceInModal() {
        if (dailyState.strategyId) {
            executeDailyRebalance(dailyState.strategyId, true);
        }
    }

    async function executeDailyRebalance(strategyId, openPopup = true) {
        if (!window.MSC_DAILY_REBALANCE_ENABLED || !strategyId || dailyState.isLoading) return;
        dailyState.isLoading = true;
        setButtonLoading(true);

        const modal = openPopup ? ensureDailyRebalanceModal() : document.getElementById(MODAL_ID);
        if (modal && openPopup) {
            modal.style.display = 'flex';
        }

        const body = document.getElementById('mscDailyModalBody');
        const badge = document.getElementById('mscDailyCountBadge');
        if (badge) badge.style.display = 'none';
        if (body) {
            body.innerHTML = (typeof window.createBrandLoaderHTML === 'function')
                ? window.createBrandLoaderHTML({
                    title: 'Running Daily Rebalance...',
                    badge: 'Trading Days Only',
                    subtitle: 'Evaluating daily rankings sequentially from last monthly rebalance date up to today...'
                })
                : `<div style="text-align: center; padding: 36px; color: var(--text-secondary);">Running Daily Rebalance from last monthly rebalance up to today...</div>`;
        }

        try {
            const res = await fetch(`/api/momentum-smallcases/strategies/${encodeURIComponent(strategyId)}/daily-rebalance`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({})
            });
            const data = await res.json();
            if (!res.ok || !data.success) {
                throw new Error(data.error || 'Failed to execute Daily Rebalance.');
            }
            const runs = Array.isArray(data.runs) ? data.runs : [];
            applyDailyResponseData(strategyId, data);
            renderDailyModalContent(true);
            notify(data.message || `Daily Rebalance ready (${runs.length} trading days).`, 'success');
        } catch (err) {
            console.error('Daily Rebalance error:', err);
            notify(err.message || 'Error executing Daily Rebalance', 'error');
            if (dailyState.runs && dailyState.runs.length > 0) {
                renderDailyModalContent(false);
            } else if (body) {
                body.innerHTML = `<div style="text-align: center; padding: 36px 20px; color: #ef4444; font-size: 13.5px;">${escHtml(err.message || 'Failed to execute Daily Rebalance.')}</div>`;
            }
        } finally {
            dailyState.isLoading = false;
            setButtonLoading(false);
        }
    }

    async function clearDailyRebalance(strategyId) {
        const sid = strategyId || dailyState.strategyId;
        if (!sid) return;
        try {
            await fetch(`/api/momentum-smallcases/strategies/${encodeURIComponent(sid)}/daily-rebalance`, {
                method: 'DELETE',
            });
            dailyState.runs = [];
            dailyState.monthSummary = null;
            dailyState.selectedIdx = null;
            closeDailyRebalanceModal();
            notify('Daily Rebalance cleared.', 'info');
        } catch (err) {
            notify(`Failed to clear Daily Rebalance: ${err.message}`, 'error');
        }
    }

    function selectDailyTimelineRun(runIdx) {
        const runs = dailyState.runs || [];
        if (runIdx < 0 || runIdx >= runs.length) return;
        dailyState.selectedIdx = runIdx;
        const mount = document.getElementById('sd-daily-timeline-mount');
        if (mount) {
            mount.querySelectorAll('.msc-timeline-node').forEach((node, idx) => {
                node.classList.toggle('selected', idx === runIdx);
            });
        }
        renderSelectedDailyRunBody();
    }

    function renderDailyModalContent(autoScrollLatest = false) {
        const modal = ensureDailyRebalanceModal();
        const body = document.getElementById('mscDailyModalBody');
        const badge = document.getElementById('mscDailyCountBadge');
        const sub = document.getElementById('mscDailySubtitle');
        if (!modal || !body) return;

        const runs = dailyState.runs || [];
        if (runs.length === 0) {
            if (badge) badge.style.display = 'none';
            if (sub) sub.textContent = 'No daily rebalance runs available yet.';
            body.innerHTML = `<div style="text-align: center; padding: 36px 20px; color: var(--text-secondary);">No daily rebalance runs found after the last monthly rebalance.</div>`;
            return;
        }

        const baseTxt = dailyState.baseRunDate
            ? `${escHtml(dailyState.baseRunTitle || 'Last Rebalance')} (${fmtDate(dailyState.baseRunDate)})`
            : 'Last Rebalance';
        const latestTxt = fmtDate(runs[runs.length - 1].executed_date);
        const summary = resolveMonthSummary();
        const isMonthGain = summary.totalPnl >= 0;
        const monthColor = isMonthGain ? '#10b981' : '#ef4444';
        const monthBg = isMonthGain ? 'rgba(16, 185, 129, 0.10)' : 'rgba(239, 68, 68, 0.10)';
        const monthBorder = isMonthGain ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)';
        const monthTitle = summary.totalPnl > 0 ? 'Month Total Gain' : (summary.totalPnl < 0 ? 'Month Total Loss' : 'Month Total P&L');

        const hasExits = summary.exitedCount > 0;
        const isExitGain = summary.exitedMonthPnl >= 0;
        const exitColor = !hasExits ? 'var(--text-secondary)' : (isExitGain ? '#10b981' : '#ef4444');
        const exitBg = !hasExits ? 'var(--bg-subtle)' : (isExitGain ? 'rgba(16, 185, 129, 0.10)' : 'rgba(239, 68, 68, 0.10)');
        const exitBorder = !hasExits ? 'var(--border-color)' : (isExitGain ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)');
        const exitTitle = !hasExits
            ? 'Month Exit Stocks P&L'
            : (summary.exitedMonthPnl > 0 ? 'Month Exit Stocks Gain' : (summary.exitedMonthPnl < 0 ? 'Month Exit Stocks Loss' : 'Month Exit Stocks P&L'));
        const showVsAvgBuy = hasExits && Math.abs(summary.exitedRealizedPnl - summary.exitedMonthPnl) >= 0.05;

        if (badge) {
            badge.style.display = 'inline-flex';
            badge.textContent = `${runs.length} Trading Day${runs.length === 1 ? '' : 's'}`;
        }
        if (sub) {
            const syncedBadge = dailyState.latestSyncedDate
                ? ` &bull; Synced Closes (through <strong>${fmtDate(dailyState.latestSyncedDate)}</strong>)`
                : ' &bull; Synced Closes';
            sub.innerHTML = `Base Anchor: <strong>${baseTxt}</strong> &rarr; Latest Trading Day: <strong>${latestTxt}</strong>${syncedBadge}`;
        }

        let timelineHtml = '';
        runs.forEach((r, idx) => {
            const isSel = idx === dailyState.selectedIdx;
            const dStr = fmtDate(r.executed_date);
            const label = r.title || `Day #${idx + 1}`;
            const m = resolveRunMonthMetrics(idx);
            const nodeCol = m.monthPnl >= 0 ? '#10b981' : '#ef4444';
            timelineHtml += `
                <div class="msc-timeline-node ${isSel ? 'selected' : ''}" onclick="selectDailyTimelineRun(${idx})" title="View Daily Rebalance on ${dStr} | Month P&amp;L: ${fmtSignedCur(m.monthPnl)} (${fmtPct(m.monthPnlPct)})">
                    <div class="msc-timeline-icon completed" style="font-size: 12px; font-weight: 700;">D${idx + 1}</div>
                    <div class="msc-timeline-label">${escHtml(label)}</div>
                    <div class="msc-timeline-subtext">${dStr}</div>
                    <div class="msc-timeline-subtext" style="margin-top: 3px; font-family: monospace; font-weight: 700; font-size: 10.5px; color: ${nodeCol};">
                        ${fmtSignedCur(m.monthPnl)} (${fmtPct(m.monthPnlPct)})
                    </div>
                </div>
            `;
            if (idx < runs.length - 1) {
                timelineHtml += `<div class="msc-timeline-connector completed"></div>`;
            }
        });

        body.innerHTML = `
            <!-- Month Summary Row: Full Portfolio & Exit-Stocks-Only (This Rebalance Month Only) -->
            <div id="mscDailyMonthSummaryRow" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 10px; margin-bottom: 12px;">
                <div id="mscDailyMonthSummary" style="background: ${monthBg}; border: 1px solid ${monthBorder}; border-radius: 8px; padding: 10px 14px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
                    <div style="min-width: 0; flex: 1 1 200px;">
                        <div style="font-size: 12.5px; font-weight: 700; color: var(--text-primary); display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                            <span>${isMonthGain ? '📈' : '📉'}</span>
                            <span>${monthTitle} (Only This Month: ${fmtDate(dailyState.baseRunDate)} &rarr; ${latestTxt})</span>
                        </div>
                        <div style="font-size: 11.5px; color: var(--text-secondary); margin-top: 3px; display: flex; gap: 8px; flex-wrap: wrap;">
                            <span>Anchor: <strong style="color: var(--text-primary); font-family: monospace;">₹${fmtCur(summary.startValue)}</strong></span>
                            <span>&rarr;</span>
                            <span>Latest: <strong style="color: var(--text-primary); font-family: monospace;">₹${fmtCur(summary.latestValue)}</strong></span>
                            ${summary.totalFees > 0 ? `<span>&bull; Fees: <strong style="color: var(--text-primary); font-family: monospace;">₹${fmtCur(summary.totalFees)}</strong></span>` : ''}
                        </div>
                    </div>
                    <div style="text-align: right; font-family: monospace; flex-shrink: 0;">
                        <div style="font-size: 15.5px; font-weight: 800; color: ${monthColor}; line-height: 1.2;">
                            ${fmtSignedCur(summary.totalPnl)}
                        </div>
                        <div style="font-size: 11px; font-weight: 700; color: ${monthColor};">
                            ${fmtPct(summary.totalPnlPct)} (${summary.tradingDays}d)
                        </div>
                    </div>
                </div>

                <div id="mscDailyExitMonthSummary" style="background: ${exitBg}; border: 1px solid ${exitBorder}; border-radius: 8px; padding: 10px 14px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
                    <div style="min-width: 0; flex: 1 1 200px;">
                        <div style="font-size: 12.5px; font-weight: 700; color: var(--text-primary); display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                            <span>🚪</span>
                            <span>${exitTitle} (Only Exit Stocks: ${summary.exitedCount} exit${summary.exitedCount === 1 ? '' : 's'})</span>
                        </div>
                        <div style="font-size: 11.5px; color: var(--text-secondary); margin-top: 3px; display: flex; gap: 8px; flex-wrap: wrap;">
                            ${hasExits ? `
                                <span>Basis: <strong style="color: var(--text-primary); font-family: monospace;">₹${fmtCur(summary.exitedMonthBasis)}</strong></span>
                                <span>&rarr;</span>
                                <span>Exit Val: <strong style="color: var(--text-primary); font-family: monospace;">₹${fmtCur(summary.exitedMonthValue)}</strong></span>
                                ${showVsAvgBuy ? `<span title="Realized P&amp;L vs historical Avg Buy Price across prior months">&bull; Vs Avg Buy: <strong style="color: ${summary.exitedRealizedPnl >= 0 ? '#10b981' : '#ef4444'}; font-family: monospace;">${fmtSignedCur(summary.exitedRealizedPnl)}</strong></span>` : ''}
                            ` : `<span>No stocks exited across ${summary.tradingDays} trading day${summary.tradingDays === 1 ? '' : 's'} in this month.</span>`}
                        </div>
                    </div>
                    <div style="text-align: right; font-family: monospace; flex-shrink: 0;">
                        <div style="font-size: 15.5px; font-weight: 800; color: ${exitColor}; line-height: 1.2;">
                            ${hasExits ? fmtSignedCur(summary.exitedMonthPnl) : '₹0.00'}
                        </div>
                        <div style="font-size: 11px; font-weight: 700; color: ${exitColor};">
                            ${hasExits ? `${fmtPct(summary.exitedMonthPnlPct)} (${summary.exitedCount} exit${summary.exitedCount === 1 ? '' : 's'})` : '0 exits in month'}
                        </div>
                    </div>
                </div>
            </div>

            <!-- 1. Rebalance Timeline (Trading Days Only) -->
            <div class="msc-timeline-wrapper" id="sd-daily-timeline-mount" style="margin-bottom: 16px;">
                ${timelineHtml}
            </div>

            <!-- 2. Selected Day: Rebalance Data + Portfolio Holdings Snapshot + Exited Stocks Only -->
            <div id="sd-daily-selected-body"></div>
        `;

        const mount = document.getElementById('sd-daily-timeline-mount');
        attachHorizontalScroll(mount);
        renderSelectedDailyRunBody();

        if (autoScrollLatest && mount) {
            requestAnimationFrame(() => {
                mount.scrollTo({ left: mount.scrollWidth, behavior: 'smooth' });
            });
        }
    }

    function renderSelectedDailyRunBody() {
        const container = document.getElementById('sd-daily-selected-body');
        const runs = dailyState.runs || [];
        const run = (dailyState.selectedIdx != null) ? runs[dailyState.selectedIdx] : null;
        if (!container || !run) return;

        const changes = run.changes || { added: [], removed: [], retained: [] };
        const added = changes.added || [];
        const removed = changes.removed || [];
        const retained = changes.retained || [];

        const portfolio = run.portfolio_snapshot || {};
        const holdings = portfolio.holdings || [];
        const exitedStocks = run.exited_stocks || portfolio.exited_stocks || [];

        const snapVal = Number(portfolio.total_portfolio_value || 0);
        const snapCap = Number(portfolio.total_capital || 0);
        const metrics = resolveRunMonthMetrics(dailyState.selectedIdx);
        const monthColor = metrics.monthPnl >= 0 ? '#10b981' : '#ef4444';
        const dayColor = metrics.dayChange >= 0 ? '#10b981' : '#ef4444';
        const monthSummary = resolveMonthSummary();
        const showAllMonthExits = dailyState.exitScope === 'month';
        const monthExitedStocks = monthSummary.monthExitedStocks || [];
        const monthExitColor = monthSummary.exitedCount === 0
            ? 'var(--text-secondary)'
            : (monthSummary.exitedMonthPnl >= 0 ? '#10b981' : '#ef4444');

        const totalExitedPnl = exitedStocks.reduce((acc, s) => acc + (Number(s.pnl) || 0), 0);
        const totalExitedInv = exitedStocks.reduce((acc, s) => acc + (Number(s.invested) || 0), 0);
        const totalExitedPct = totalExitedInv > 0 ? (totalExitedPnl / totalExitedInv) * 100.0 : 0.0;
        const exitedColor = totalExitedPnl >= 0 ? '#10b981' : '#ef4444';

        let html = `
            <!-- Daily Run Context Strip -->
            <div style="background: var(--bg-subtle); border: 1px solid var(--border-color); border-radius: 8px; padding: 12px 16px; margin-bottom: 16px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
                <div>
                    <div style="font-size: 14.5px; font-weight: 700; color: var(--text-primary);">
                        ${escHtml(run.title || 'Daily Rebalance')} &bull; ${fmtDate(run.executed_date)}
                    </div>
                    <div style="font-size: 12px; color: var(--text-secondary); margin-top: 2px;">
                        Compared vs: <strong>${escHtml(run.compared_against_label || fmtDate(run.compared_against_date))}</strong>
                        &bull; Eligible stocks: <strong>${run.eligible_stocks_count || 0}</strong>
                    </div>
                </div>
                <div style="display: flex; gap: 14px; align-items: center; flex-wrap: wrap; font-size: 12px;">
                    <span style="color: var(--text-secondary);">
                        Snapshot Value: <strong style="color: var(--text-primary); font-family: monospace;">₹${fmtCur(snapVal)}</strong>
                    </span>
                    <span style="color: var(--text-secondary);" title="Net gain/loss only for this rebalance month vs Anchor ₹${fmtCur(metrics.baseVal)}">
                        Month Gain/Loss: <strong style="color: ${monthColor}; font-family: monospace;">${fmtSignedCur(metrics.monthPnl)} (${fmtPct(metrics.monthPnlPct)})</strong>
                    </span>
                    <span style="color: var(--text-secondary);" title="Change vs ${escHtml(run.compared_against_label || fmtDate(run.compared_against_date))}">
                        Day Change: <strong style="color: ${dayColor}; font-family: monospace;">${fmtSignedCur(metrics.dayChange)} (${fmtPct(metrics.dayChangePct)})</strong>
                    </span>
                    <span style="color: var(--text-secondary);">
                        Wallet: <strong style="color: var(--text-primary); font-family: monospace;">₹${fmtCur(portfolio.wallet_balance || 0)}</strong>
                    </span>
                </div>
            </div>

            <!-- 2. Rebalance Data (Added, Removed, Retained) -->
            <div class="msc-changes-grid" style="margin-bottom: 18px;">
                <div class="msc-change-card added">
                    <div class="msc-change-header">
                        <span class="msc-change-title" style="color: #10b981;">➕ Added Stocks</span>
                        <span class="msc-change-count" style="color: #10b981;">${added.length}</span>
                    </div>
                    <div class="msc-change-chips">
                        ${added.length === 0 ? '<span style="font-size: 12px; color: var(--text-secondary);">None</span>' : added.map(s => `<span class="msc-stock-chip add">${escHtml(typeof s === 'object' ? s.symbol : s)}</span>`).join('')}
                    </div>
                </div>
                <div class="msc-change-card removed">
                    <div class="msc-change-header">
                        <span class="msc-change-title" style="color: #ef4444;">➖ Removed / Exited</span>
                        <span class="msc-change-count" style="color: #ef4444;">${removed.length}</span>
                    </div>
                    <div class="msc-change-chips">
                        ${removed.length === 0 ? '<span style="font-size: 12px; color: var(--text-secondary);">None</span>' : removed.map(s => `<span class="msc-stock-chip rem">${escHtml(typeof s === 'object' ? s.symbol : s)}</span>`).join('')}
                    </div>
                </div>
                <div class="msc-change-card retained">
                    <div class="msc-change-header">
                        <span class="msc-change-title" style="color: #3b82f6;">🔄 Retained Stocks</span>
                        <span class="msc-change-count" style="color: #3b82f6;">${retained.length}</span>
                    </div>
                    <div class="msc-change-chips">
                        ${retained.length === 0 ? '<span style="font-size: 12px; color: var(--text-secondary);">None</span>' : retained.map(s => `<span class="msc-stock-chip ret">${escHtml(typeof s === 'object' ? s.symbol : s)}</span>`).join('')}
                    </div>
                </div>
            </div>

            <!-- 3. Portfolio Holdings Snapshot -->
            <div class="msc-card-section" style="background: var(--bg-subtle); border: 1px solid var(--border-color); border-radius: 8px; padding: 16px; margin-bottom: 18px;">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; flex-wrap: wrap; gap: 8px;">
                    <h4 style="margin: 0; font-size: 14px; font-weight: 700; color: var(--text-primary); display: flex; align-items: center; gap: 6px;">
                        <span>💼</span> <span>Portfolio Holdings Snapshot (${holdings.length} stocks)</span>
                    </h4>
                </div>
                <div class="msc-table-responsive" style="overflow-x: auto;">
                    <table class="msc-indices-table" style="font-size: 12px;">
                        <thead>
                            <tr style="background: var(--bg-card);">
                                <th style="width: 40px;">#</th>
                                <th>SYMBOL</th>
                                <th style="text-align: right;">QTY</th>
                                <th style="text-align: right;">BUY PRICE</th>
                                <th style="text-align: right;">CURRENT PRICE</th>
                                <th style="text-align: right;">INVESTED</th>
                                <th style="text-align: right;">CURRENT VALUE</th>
                                <th style="text-align: right;">ALLOC %</th>
                                <th style="text-align: right;">P&amp;L (₹)</th>
                                <th style="text-align: right;">P&amp;L %</th>
                            </tr>
                        </thead>
                        <tbody>
        `;

        if (holdings.length === 0) {
            html += `<tr><td colspan="10" style="text-align: center; padding: 18px; color: var(--text-secondary);">No active stock holdings in this daily snapshot.</td></tr>`;
        } else {
            holdings.forEach((h, idx) => {
                const pnl = Number(h.pnl || 0);
                const pnlPct = Number(h.pnl_percent || 0);
                const pCol = pnl >= 0 ? '#10b981' : '#ef4444';
                const capBase = snapCap || Number(portfolio.invested_value || 1);
                const wDisp = h.weight_percent != null
                    ? `${Number(h.weight_percent).toFixed(1)}%`
                    : (capBase > 0 ? `${((Number(h.invested || 0) / capBase) * 100).toFixed(1)}%` : '—');
                html += `
                    <tr>
                        <td style="color: var(--text-secondary);">${idx + 1}</td>
                        <td>
                            <strong style="color: var(--text-primary); cursor: pointer;" onclick="if(typeof openInHouseChart==='function') openInHouseChart('${escHtml(h.symbol)}');">${escHtml(h.symbol)}</strong>
                        </td>
                        <td style="text-align: right; font-family: monospace; font-weight: 600;">${h.quantity}</td>
                        <td style="text-align: right; font-family: monospace;">₹${fmtCur(h.buy_price)}</td>
                        <td style="text-align: right; font-family: monospace; font-weight: 600;">₹${fmtCur(h.current_price)}</td>
                        <td style="text-align: right; font-family: monospace;">₹${fmtCur(h.invested)}</td>
                        <td style="text-align: right; font-family: monospace; font-weight: 700; color: var(--text-primary);">₹${fmtCur(h.current_value)}</td>
                        <td style="text-align: right; font-family: monospace; font-weight: 600; color: #3b82f6;">${wDisp}</td>
                        <td style="text-align: right; font-family: monospace; font-weight: 600; color: ${pCol};">${fmtSignedCur(pnl)}</td>
                        <td style="text-align: right; font-family: monospace; font-weight: 600; color: ${pCol};">${fmtPct(pnlPct)}</td>
                    </tr>
                `;
            });
        }

        html += `
                        </tbody>
                    </table>
                </div>
            </div>

            <!-- 4. Exited Stocks -->
            <div class="msc-card-section" style="background: var(--bg-subtle); border: 1px solid var(--border-color); border-radius: 8px; padding: 16px;">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; flex-wrap: wrap; gap: 8px;">
                    <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
                        <h4 style="margin: 0; font-size: 14px; font-weight: 700; color: var(--text-primary); display: flex; align-items: center; gap: 6px;">
                            <span style="color: #ef4444;">🚪</span> <span>Exited Stocks</span>
                        </h4>
                        <div style="display: inline-flex; background: var(--bg-card); border: 1px solid var(--border-color); border-radius: 6px; padding: 2px; gap: 2px;">
                            <button type="button" id="mscDailyExitScopeDayBtn" onclick="setDailyExitScope('day')" style="font-size: 11px; font-weight: 600; padding: 3px 9px; border-radius: 4px; border: none; cursor: pointer; background: ${!showAllMonthExits ? '#6366f1' : 'transparent'}; color: ${!showAllMonthExits ? '#ffffff' : 'var(--text-secondary)'};">
                                This Day (${exitedStocks.length})
                            </button>
                            <button type="button" id="mscDailyExitScopeMonthBtn" onclick="setDailyExitScope('month')" style="font-size: 11px; font-weight: 600; padding: 3px 9px; border-radius: 4px; border: none; cursor: pointer; background: ${showAllMonthExits ? '#6366f1' : 'transparent'}; color: ${showAllMonthExits ? '#ffffff' : 'var(--text-secondary)'};">
                                All Month Exits (${monthSummary.exitedCount})
                            </button>
                        </div>
                    </div>
                    <div style="display: flex; gap: 14px; align-items: center; flex-wrap: wrap; font-size: 12px; font-family: monospace;">
                        ${!showAllMonthExits && exitedStocks.length > 0 ? `
                            <span>
                                <span style="color: var(--text-secondary);">Day Exited P&amp;L:</span>
                                <strong style="color: ${exitedColor}; font-weight: 700; margin-left: 4px;">${fmtSignedCur(totalExitedPnl)} (${fmtPct(totalExitedPct)})</strong>
                            </span>
                        ` : ''}
                        <span>
                            <span style="color: var(--text-secondary);">Month Exit Total (${monthSummary.exitedCount}):</span>
                            <strong style="color: ${monthExitColor}; font-weight: 700; margin-left: 4px;">${monthSummary.exitedCount > 0 ? `${fmtSignedCur(monthSummary.exitedMonthPnl)} (${fmtPct(monthSummary.exitedMonthPnlPct)})` : '₹0.00 (0.00%)'}</strong>
                        </span>
                    </div>
                </div>
                <div class="msc-table-responsive" style="overflow-x: auto;">
                    <table class="msc-indices-table" style="font-size: 12px;">
        `;

        if (showAllMonthExits) {
            const hasDiffBasis = monthExitedStocks.some((s) => Math.abs((Number(s.month_basis_value) || 0) - (Number(s.invested) || 0)) >= 0.05);
            html += `
                        <thead>
                            <tr style="background: var(--bg-card);">
                                <th style="width: 45px;">S.NO</th>
                                <th>EXIT DAY</th>
                                <th>STOCK SYMBOL</th>
                                <th style="text-align: right;">QTY</th>
                                <th style="text-align: right;">${hasDiffBasis ? 'MONTH BASIS PRICE' : 'AVERAGE PRICE'}</th>
                                <th style="text-align: right;">EXIT PRICE</th>
                                <th style="text-align: right;">MONTH P/L</th>
                                <th style="text-align: right;">MONTH P/L %</th>
                                ${hasDiffBasis ? '<th style="text-align: right;">VS AVG BUY P/L</th>' : ''}
                            </tr>
                        </thead>
                        <tbody>
            `;
            const colSpan = hasDiffBasis ? 9 : 8;
            if (monthExitedStocks.length === 0) {
                html += `
                    <tr>
                        <td colspan="${colSpan}" style="text-align: center; padding: 18px; color: var(--text-secondary);">
                            No stocks exited during this rebalance month.
                        </td>
                    </tr>
                `;
            } else {
                monthExitedStocks.forEach((s, idx) => {
                    const mPnl = Number(s.month_pnl != null ? s.month_pnl : (s.pnl || 0));
                    const mPct = Number(s.month_pnl_percent != null ? s.month_pnl_percent : (s.pnl_percent || 0));
                    const mCol = mPnl >= 0 ? '#10b981' : '#ef4444';
                    const rPnl = Number(s.pnl || 0);
                    const rCol = rPnl >= 0 ? '#10b981' : '#ef4444';
                    const basisPx = s.month_basis_price != null ? s.month_basis_price : s.average_price;
                    html += `
                        <tr>
                            <td style="color: var(--text-secondary); font-weight: 500;">${idx + 1}</td>
                            <td style="font-size: 11.5px; color: var(--text-secondary); white-space: nowrap;">
                                <strong>${escHtml(s.run_title || '')}</strong> &bull; ${fmtDate(s.executed_date)}
                            </td>
                            <td>
                                <strong style="color: var(--text-primary); cursor: pointer;" onclick="if(typeof openInHouseChart==='function') openInHouseChart('${escHtml(s.symbol)}');">${escHtml(s.symbol)}</strong>
                            </td>
                            <td style="text-align: right; font-family: monospace; font-weight: 600;">${s.quantity}</td>
                            <td style="text-align: right; font-family: monospace;">
                                ₹${fmtCur(basisPx)}
                                ${hasDiffBasis && Math.abs((Number(basisPx) || 0) - (Number(s.average_price) || 0)) >= 0.05 ? `<div style="font-size: 10px; color: var(--text-secondary);">Avg: ₹${fmtCur(s.average_price)}</div>` : ''}
                            </td>
                            <td style="text-align: right; font-family: monospace; font-weight: 600;">₹${fmtCur(s.exit_price)}</td>
                            <td style="text-align: right; font-family: monospace; font-weight: 700; color: ${mCol};">${fmtSignedCur(mPnl)}</td>
                            <td style="text-align: right; font-family: monospace; font-weight: 700; color: ${mCol};">${fmtPct(mPct)}</td>
                            ${hasDiffBasis ? `<td style="text-align: right; font-family: monospace; font-weight: 600; color: ${rCol};">${fmtSignedCur(rPnl)}</td>` : ''}
                        </tr>
                    `;
                });
                const totMCol = monthSummary.exitedMonthPnl >= 0 ? '#10b981' : '#ef4444';
                const totRCol = monthSummary.exitedRealizedPnl >= 0 ? '#10b981' : '#ef4444';
                html += `
                    <tr style="background: var(--bg-card); border-top: 2px solid var(--border-color); font-weight: 700;">
                        <td colspan="4" style="color: var(--text-primary);">Total Month Exits (${monthSummary.exitedCount})</td>
                        <td style="text-align: right; font-family: monospace; color: var(--text-secondary);">₹${fmtCur(monthSummary.exitedMonthBasis)}</td>
                        <td style="text-align: right; font-family: monospace; color: var(--text-primary);">₹${fmtCur(monthSummary.exitedMonthValue)}</td>
                        <td style="text-align: right; font-family: monospace; color: ${totMCol};">${fmtSignedCur(monthSummary.exitedMonthPnl)}</td>
                        <td style="text-align: right; font-family: monospace; color: ${totMCol};">${fmtPct(monthSummary.exitedMonthPnlPct)}</td>
                        ${hasDiffBasis ? `<td style="text-align: right; font-family: monospace; color: ${totRCol};">${fmtSignedCur(monthSummary.exitedRealizedPnl)}</td>` : ''}
                    </tr>
                `;
            }
        } else {
            html += `
                        <thead>
                            <tr style="background: var(--bg-card);">
                                <th style="width: 45px;">S.NO</th>
                                <th>STOCK SYMBOL</th>
                                <th style="text-align: right;">QTY</th>
                                <th style="text-align: right;">AVERAGE PRICE</th>
                                <th style="text-align: right;">EXIT PRICE</th>
                                <th style="text-align: right;">TOTAL P/L</th>
                                <th style="text-align: right;">P/L %</th>
                            </tr>
                        </thead>
                        <tbody>
            `;
            if (exitedStocks.length === 0) {
                html += `
                    <tr>
                        <td colspan="7" style="text-align: center; padding: 18px; color: var(--text-secondary);">
                            No stocks exited on this trading day (all holdings stayed within exit regime rank).
                        </td>
                    </tr>
                `;
            } else {
                exitedStocks.forEach((s, idx) => {
                    const pnl = Number(s.pnl || 0);
                    const pnlPct = Number(s.pnl_percent || 0);
                    const pCol = pnl >= 0 ? '#10b981' : '#ef4444';
                    html += `
                        <tr>
                            <td style="color: var(--text-secondary); font-weight: 500;">${idx + 1}</td>
                            <td>
                                <strong style="color: var(--text-primary); cursor: pointer;" onclick="if(typeof openInHouseChart==='function') openInHouseChart('${escHtml(s.symbol)}');">${escHtml(s.symbol)}</strong>
                            </td>
                            <td style="text-align: right; font-family: monospace; font-weight: 600;">${s.quantity}</td>
                            <td style="text-align: right; font-family: monospace;">₹${fmtCur(s.average_price)}</td>
                            <td style="text-align: right; font-family: monospace; font-weight: 600;">₹${fmtCur(s.exit_price)}</td>
                            <td style="text-align: right; font-family: monospace; font-weight: 700; color: ${pCol};">${fmtSignedCur(pnl)}</td>
                            <td style="text-align: right; font-family: monospace; font-weight: 700; color: ${pCol};">${fmtPct(pnlPct)}</td>
                        </tr>
                    `;
                });
            }
        }

        html += `
                        </tbody>
                    </table>
                </div>
            </div>
        `;
        container.innerHTML = html;
    }

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            const modal = document.getElementById(MODAL_ID);
            if (modal && modal.style.display === 'flex') {
                closeDailyRebalanceModal();
            }
        }
    });

    window.renderDailyRebalanceActionButton = renderDailyRebalanceActionButton;
    window.loadDailyRebalanceState = loadDailyRebalanceState;
    window.openDailyRebalanceModal = openDailyRebalanceModal;
    window.closeDailyRebalanceModal = closeDailyRebalanceModal;
    window.refreshDailyRebalanceInModal = refreshDailyRebalanceInModal;
    window.executeDailyRebalance = executeDailyRebalance;
    window.clearDailyRebalance = clearDailyRebalance;
    window.selectDailyTimelineRun = selectDailyTimelineRun;
    window.setDailyExitScope = setDailyExitScope;
    window.hideDailyRebalancePanel = hideDailyRebalancePanel;
})();
