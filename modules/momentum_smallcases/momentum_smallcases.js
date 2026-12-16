/**
 * CAPITAL DESK - MOMENTUM SMALLCASES MODULE
 * Location: modules/momentum_smallcases/momentum_smallcases.js
 * Front-end logic for managing:
 * 1. Momentum Smallcase Strategies (Dashboard, Add, Detail View, Timeline, Run Init, Run Rebalance, Step-up, Formula Edit)
 * 2. Manual Momentum Indices (CRUD, Parse, Live Preview, Format String)
 */

(function () {
    // State caches
    let activeSubView = 'strategies'; // 'strategies' | 'strategy-detail' | 'manual-indices'
    let strategiesCache = [];
    let compareStrategiesCache = [];
    let strategiesSummary = {};

    function getStrategyRunsCount(s) {
        if (!s) return 0;
        if (Array.isArray(s.runs)) return s.runs.length;
        return Number(s.runs_count || 0);
    }

    function normalizeTradingDaysValue(val, fallback = 21) {
        if (typeof val === 'string') {
            const s = val.trim().toLowerCase();
            if (['calendar', 'cal', 'cal30', 'calendar_30', 'cal_30', '30cal', '30_calendar', '30 calendar days', 'calendar30'].includes(s)) {
                return 'calendar';
            }
            if (s === '21' || s === '21d') return 21;
            if (s === '30' || s === '30d') return 30;
        }
        const n = parseInt(val, 10);
        if (n === 21) return 21;
        if (n === 30) return 30;
        return fallback;
    }

    function formatTradingDaysBadge(val, fallback = 21) {
        const mode = normalizeTradingDaysValue(val, fallback);
        return mode === 'calendar' ? '30cal' : `${mode}d`;
    }
    let currentStrategy = null;
    let selectedRunIndex = null;
    let indicesCatalogCache = [];
    let stratSelectedIndices = [];
    let stratNameEditedManually = false;
    const openMultiIndexPickerIds = new Set();
    let multiIndexPickerSearchMap = {};

    // =========================================================================
    // SEPARATE MULTI-INDEX SELECTION HELPERS (SINGLE-INDEX PATHS PRESERVED)
    // =========================================================================
    function getActiveIndexCatalogList() {
        if (typeof comparisonState !== 'undefined' && Array.isArray(comparisonState.indicesCatalog) && comparisonState.indicesCatalog.length > 0) {
            return comparisonState.indicesCatalog;
        }
        return Array.isArray(indicesCatalogCache) ? indicesCatalogCache : [];
    }

    function normalizeMultiIndexSelection(rawList, fallbackId = '', fallbackName = '', fallbackType = '') {
        const cat = getActiveIndexCatalogList();
        const rawArr = [];
        if (Array.isArray(rawList) && rawList.length > 0) {
            rawArr.push(...rawList);
        } else if (fallbackId) {
            const rawStr = String(fallbackId).trim();
            if (rawStr.includes('+') && (!fallbackType || String(fallbackType).toLowerCase() === 'multi')) {
                const idParts = rawStr.split('+').map(s => s.trim()).filter(Boolean);
                const nameParts = String(fallbackName || '').split('+').map(s => s.trim());
                idParts.forEach((pid, i) => {
                    rawArr.push({ index_id: pid, index_name: nameParts[i] || '', index_type: '' });
                });
            } else {
                rawArr.push({ index_id: rawStr, index_name: fallbackName || '', index_type: fallbackType || '' });
            }
        }

        const out = [];
        const seen = new Set();
        rawArr.forEach(item => {
            const rawId = String((item && (item.index_id || item.id)) || (typeof item === 'string' ? item : '')).trim();
            if (!rawId) return;
            const catMatch = cat.find(c => c && (c.id === rawId || String(c.id || '').toUpperCase() === rawId.toUpperCase()));
            const canonId = catMatch ? catMatch.id : rawId;
            const dedupKey = canonId.startsWith('midx_') ? canonId : canonId.toUpperCase();
            if (seen.has(dedupKey)) return;
            seen.add(dedupKey);
            const rawType = String((item && (item.index_type || item.type)) || (catMatch && catMatch.type) || (canonId.startsWith('midx_') ? 'manual' : 'nifty')).toLowerCase();
            const resolvedType = (rawType === 'manual' || canonId.startsWith('midx_')) ? 'manual' : 'nifty';
            const resolvedName = String((catMatch && catMatch.name) || (item && (item.index_name || item.name)) || canonId).trim();
            out.push({
                index_id: canonId,
                index_name: resolvedName,
                index_type: resolvedType,
            });
        });
        return out;
    }

    function isMultiIndexList(sel) {
        return Array.isArray(sel) && sel.length > 1;
    }

    function buildMultiIndexParamToken(sel) {
        const norm = normalizeMultiIndexSelection(sel);
        const tokens = Array.from(new Set(norm.map(x => String(x.index_id || '').trim().toUpperCase()).filter(Boolean))).sort();
        return tokens.join('+');
    }

    function buildMultiIndexDisplayName(sel, fallbackName = '') {
        const norm = normalizeMultiIndexSelection(sel);
        if (norm.length === 0) return String(fallbackName || '').trim();
        return norm.map(x => x.index_name || x.index_id).join(' + ');
    }

    function buildMultiIndexStrategyPayload(basePayload, selectedItems) {
        const norm = normalizeMultiIndexSelection(selectedItems);
        return {
            ...basePayload,
            index_id: buildMultiIndexParamToken(norm),
            index_name: buildMultiIndexDisplayName(norm),
            index_type: 'multi',
            selected_indices: norm,
        };
    }

    function renderMultiIndexPickerMarkup({
        pickerId,
        catalog,
        selectedItems,
        onToggleExpr,
        onOnlyExpr,
        onClearExpr,
        onDoneExpr,
        placeholder = 'Select 1 or more indices...',
        triggerBg = 'var(--bg-input, var(--bg-card))'
    }) {
        const normSel = normalizeMultiIndexSelection(selectedItems);
        const selIdSet = new Set(normSel.map(x => (x.index_id.startsWith('midx_') ? x.index_id : x.index_id.toUpperCase())));
        const isOpen = openMultiIndexPickerIds.has(pickerId);
        const searchVal = (multiIndexPickerSearchMap[pickerId] || '').trim();
        const searchLower = searchVal.toLowerCase();

        const displayText = normSel.length > 0
            ? buildMultiIndexDisplayName(normSel)
            : placeholder;
        const countBadge = normSel.length > 1
            ? `<span class="msc-multi-picker-count" title="${normSel.length} indices merged (union, no duplicates)">${normSel.length} Merged</span>`
            : (normSel.length === 1 ? `<span class="msc-multi-picker-count" style="background: rgba(148,163,184,0.14); color: var(--text-secondary);">Single</span>` : '');

        const catList = Array.isArray(catalog) ? catalog : [];
        const filteredCat = searchLower
            ? catList.filter(c => String(c.name || '').toLowerCase().includes(searchLower) || String(c.id || '').toLowerCase().includes(searchLower))
            : catList;

        const manualItems = filteredCat.filter(c => c.type === 'manual');
        const niftyItems = filteredCat.filter(c => c.type !== 'manual');

        const renderOptionGroup = (items, groupTitle) => {
            if (!items || items.length === 0) return '';
            let h = `<div class="msc-multi-picker-group-hdr">${escapeHtml(groupTitle)}</div>`;
            items.forEach(c => {
                const cKey = String(c.id || '').startsWith('midx_') ? c.id : String(c.id || '').toUpperCase();
                const checked = selIdSet.has(cKey);
                const cntText = c.stock_count != null ? ` (${c.stock_count} stocks)` : '';
                const safeIdArg = escapeHtml(String(c.id || '').replace(/'/g, "\\'"));
                h += `
                    <div class="msc-multi-picker-item ${checked ? 'is-checked' : ''}" onclick="event.stopPropagation(); ${onToggleExpr}('${safeIdArg}', event)">
                        <input type="checkbox" ${checked ? 'checked' : ''} tabindex="-1" onclick="event.stopPropagation(); ${onToggleExpr}('${safeIdArg}', event)">
                        <span class="msc-multi-picker-item-name" title="${escapeHtml(c.name + cntText)}">${escapeHtml(c.name)}${escapeHtml(cntText)}</span>
                        <button type="button" class="msc-multi-picker-only-btn" onclick="event.stopPropagation(); ${onOnlyExpr}('${safeIdArg}', event)" title="Select only this index">Only</button>
                    </div>
                `;
            });
            return h;
        };

        let optionsHtml = '';
        if (filteredCat.length === 0) {
            optionsHtml = `<div style="padding: 14px 10px; text-align: center; font-size: 11.5px; color: var(--text-secondary);">No matching indices found.</div>`;
        } else {
            optionsHtml = renderOptionGroup(manualItems, '📑 Manual Momentum Indices') + renderOptionGroup(niftyItems, '📊 Official Benchmark Indices');
        }

        const safePickerArg = escapeHtml(String(pickerId).replace(/'/g, "\\'"));
        return `
            <div class="msc-multi-picker ${isOpen ? 'is-open' : ''}" data-picker-id="${escapeHtml(pickerId)}" onclick="event.stopPropagation()">
                <button type="button" class="msc-multi-picker-trigger" style="background: ${triggerBg};" onclick="toggleMultiIndexPickerDropdown('${safePickerArg}', event)" title="${escapeHtml(displayText)}">
                    <span class="msc-multi-picker-label" style="${normSel.length === 0 ? 'color: var(--text-secondary);' : ''}">${escapeHtml(displayText)}</span>
                    <span class="msc-multi-picker-meta">
                        ${countBadge}
                        <span class="msc-multi-picker-caret">${isOpen ? '▲' : '▼'}</span>
                    </span>
                </button>
                <div class="msc-multi-picker-dropdown" onclick="event.stopPropagation()">
                    <div class="msc-multi-picker-search-wrap">
                        <input type="text" class="msc-multi-picker-search" placeholder="Search manual or Nifty indices..." value="${escapeHtml(searchVal)}" oninput="handleMultiIndexPickerSearch('${safePickerArg}', this.value)">
                    </div>
                    <div class="msc-multi-picker-options" id="opts_${escapeHtml(pickerId)}">
                        ${optionsHtml}
                    </div>
                    <div class="msc-multi-picker-footer">
                        <span style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${normSel.length > 1 ? 'Merged union (no duplicate stocks)' : ''}">${normSel.length} selected</span>
                        <div class="msc-multi-picker-footer-actions">
                            <button type="button" class="btn-secondary" style="font-size: 10.5px; padding: 2px 8px; height: 22px;" onclick="${onClearExpr}; event.stopPropagation();">Clear</button>
                            <button type="button" class="btn-primary" style="font-size: 10.5px; padding: 2px 10px; height: 22px;" onclick="${onDoneExpr}; event.stopPropagation();">Done</button>
                        </div>
                    </div>
                </div>
            </div>
        `;
    }

    function closeAllMultiIndexPickers(exceptId = null) {
        let changed = false;
        Array.from(openMultiIndexPickerIds).forEach(pid => {
            if (pid !== exceptId) {
                openMultiIndexPickerIds.delete(pid);
                const el = document.querySelector(`.msc-multi-picker[data-picker-id="${CSS.escape(pid)}"]`);
                if (el) el.classList.remove('is-open');
                changed = true;
            }
        });
        return changed;
    }

    function toggleMultiIndexPickerDropdown(pickerId, evt) {
        if (evt) evt.stopPropagation();
        if (openMultiIndexPickerIds.has(pickerId)) {
            openMultiIndexPickerIds.delete(pickerId);
        } else {
            closeAllMultiIndexPickers(pickerId);
            openMultiIndexPickerIds.add(pickerId);
        }
        document.querySelectorAll('.msc-multi-picker').forEach(el => {
            const pid = el.getAttribute('data-picker-id');
            const open = openMultiIndexPickerIds.has(pid);
            el.classList.toggle('is-open', open);
            const caret = el.querySelector('.msc-multi-picker-caret');
            if (caret) caret.innerText = open ? '▲' : '▼';
            if (open && pid === pickerId) {
                const inp = el.querySelector('.msc-multi-picker-search');
                if (inp) setTimeout(() => inp.focus(), 20);
            }
        });
    }

    function handleMultiIndexPickerSearch(pickerId, query) {
        multiIndexPickerSearchMap[pickerId] = query || '';
        const q = String(query || '').trim().toLowerCase();
        const pickerEl = document.querySelector(`.msc-multi-picker[data-picker-id="${CSS.escape(pickerId)}"]`);
        if (!pickerEl) return;
        const optsEl = pickerEl.querySelector('.msc-multi-picker-options');
        if (!optsEl) return;
        const items = optsEl.querySelectorAll('.msc-multi-picker-item');
        items.forEach(itemEl => {
            const txt = (itemEl.textContent || '').toLowerCase();
            itemEl.style.display = (!q || txt.includes(q)) ? 'flex' : 'none';
        });
    }

    if (typeof document !== 'undefined' && !window.__mscMultiPickerDocClickBound) {
        window.__mscMultiPickerDocClickBound = true;
        document.addEventListener('click', (e) => {
            if (openMultiIndexPickerIds.size === 0) return;
            if (e.target && e.target.closest && e.target.closest('.msc-multi-picker')) return;
            closeAllMultiIndexPickers(null);
            document.querySelectorAll('.msc-multi-picker.is-open').forEach(el => {
                el.classList.remove('is-open');
                const caret = el.querySelector('.msc-multi-picker-caret');
                if (caret) caret.innerText = '▼';
            });
        });
    }
    let capitalLogsSectionState = {
        strategyId: null,
        expanded: false,
        loading: false,
        loaded: false,
        logs: [],
        error: null,
    };

    function resetCapitalLogsState(strategyId = null) {
        capitalLogsSectionState = {
            strategyId: strategyId,
            expanded: false,
            loading: false,
            loaded: false,
            logs: [],
            error: null,
        };
    }

    let momentumIndicesCache = [];
    let momentumSummaryCache = {};
    let currentViewingIndex = null;
    let isSubmitting = false;
    let isDownloadingRankedExcel = false;

    // =========================================================================
    // MODAL TELEPORTATION HELPER
    // Ensures all modals and global loaders are direct children of document.body
    // so they are never clipped or trapped by .tab-content CSS transforms.
    // =========================================================================
    const MSC_MODAL_ELEMENT_IDS = [
        'mscGlobalProcessLoader',
        'runRebalanceModal',
        'runAllRebalanceModal',
        'addStrategyModal',
        'editFormulaModal',
        'consolidatedStocksModal',
        'momentumIndexFormModal',
        'momentumIndexViewModal',
        'momentumIndexDeleteModal',
        'walletLogTransactionsModal',
        'taxLogsModal',
        'performanceGraphModal',
        'strategyWithdrawalModal',
        'mscIndexComparisonModal',
        'mscCompareSmallcasesModal',
        'mscFloatingDocksContainer'
    ];

    function getTodayISTStr() {
        try {
            const fmt = new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Asia/Kolkata',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit'
            }).format(new Date());
            if (/^\d{4}-\d{2}-\d{2}$/.test(fmt)) return fmt;
        } catch (_) {}
        const d = new Date();
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }

    function ensureModalsAttachedToBody() {
        if (typeof document === 'undefined' || !document.body) return;
        MSC_MODAL_ELEMENT_IDS.forEach(id => {
            const el = document.getElementById(id);
            if (el && el.parentElement !== document.body) {
                document.body.appendChild(el);
            }
        });

        // Ensure floating docks stay cleanly inside mscFloatingDocksContainer
        const container = document.getElementById('mscFloatingDocksContainer');
        if (container) {
            ['mscCompareSmallcasesDock', 'mscIndexComparisonDock', 'mscPerformanceGraphDock'].forEach(dockId => {
                const dock = document.getElementById(dockId);
                if (dock && dock.parentElement !== container) {
                    container.appendChild(dock);
                }
            });
        }

        // Ensure global toast notification container stays at the very end of body (highest in stacking context)
        const toastCont = document.getElementById('appBottomToastContainer');
        if (toastCont) {
            document.body.appendChild(toastCont);
        }

        // Enforce max date on start date pickers to prevent selecting future dates
        const todayStr = getTodayISTStr();
        const sDate = document.getElementById('stratStartDateInput');
        if (sDate) sDate.max = todayStr;
        const cDate = document.getElementById('mscCompStartDate');
        if (cDate) cDate.max = todayStr;
    }

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', ensureModalsAttachedToBody);
        } else {
            ensureModalsAttachedToBody();
        }
    }

    // =========================================================================
    // BRAND LOGO LOADER HELPERS
    // =========================================================================
    function showSmallcaseGlobalLoader({ title = 'Processing...', badge = 'Momentum Engine', subtitle = '' } = {}) {
        ensureModalsAttachedToBody();
        const overlay = document.getElementById('mscGlobalProcessLoader');
        if (!overlay) return;
        const titleEl = document.getElementById('mscGlobalLoaderTitle');
        const badgeEl = document.getElementById('mscGlobalLoaderBadge');
        const subEl = document.getElementById('mscGlobalLoaderSubtitle');
        if (titleEl && title) titleEl.textContent = title;
        if (badgeEl) {
            badgeEl.textContent = badge;
            badgeEl.style.display = badge ? 'inline-block' : 'none';
        }
        if (subEl) {
            subEl.textContent = subtitle;
            subEl.style.display = subtitle ? 'block' : 'none';
        }
        overlay.style.display = 'flex';
    }

    function hideSmallcaseGlobalLoader() {
        const overlay = document.getElementById('mscGlobalProcessLoader');
        if (overlay) overlay.style.display = 'none';
    }

    function setSmallcaseModalLoader(modalId, isLoading, options = {}) {
        if (typeof window.setModalBrandLoader === 'function') {
            return window.setModalBrandLoader(modalId, isLoading, options);
        }
        return false;
    }

    // Crisp SVG vector icons to avoid platform emoji rendering quirks (e.g. blue square emoji on Windows)
    function getRebalanceIconSVG(size = 15, strokeWidth = 2.4, extraStyle = '') {
        return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" style="display: inline-block; vertical-align: middle; ${extraStyle}"><path d="M21 2v6h-6"></path><path d="M3 12a9 9 0 0 1 15-6.7L21 8"></path><path d="M3 22v-6h6"></path><path d="M21 12a9 9 0 0 1-15 6.7L3 16"></path></svg>`;
    }

    function getCheckIconSVG(size = 15, strokeWidth = 2.8, extraStyle = '') {
        return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" style="display: inline-block; vertical-align: middle; ${extraStyle}"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
    }

    function getClockIconSVG(size = 14, strokeWidth = 2, extraStyle = '') {
        return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" style="display: inline-block; vertical-align: middle; ${extraStyle}"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>`;
    }

    function getPlayIconSVG(size = 13, extraStyle = '') {
        return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" style="display: inline-block; vertical-align: middle; ${extraStyle}"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>`;
    }

    // Robust JSON fetch wrapper that intercepts 502/504 gateway timeouts and non-JSON error pages
    async function safeFetchJson(url, options = {}) {
        let res;
        try {
            res = await fetch(url, options);
        } catch (netErr) {
            throw new Error('Network error or server unreachable: ' + (netErr.message || 'connection failed'));
        }

        let data = null;
        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (contentType.includes('application/json')) {
            try {
                data = await res.json();
            } catch (_) {
                data = null;
            }
        }

        if (data === null) {
            const rawText = await res.text().catch(() => '');
            const cleanText = rawText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
            if (res.status === 502) {
                throw new Error('502 Bad Gateway: Upstream connection timed out or server restarted. Please check if the Flask server is running.');
            }
            if (res.status === 504) {
                throw new Error('504 Gateway Timeout: The calculation took longer than the proxy timeout limit. Please retry now that data is partially cached.');
            }
            throw new Error(`Server returned HTTP ${res.status} (${res.statusText || 'Error'})${cleanText ? ': ' + cleanText : ''}`);
        }

        if (!res.ok) {
            const msg = (data && data.error) ? data.error : `HTTP ${res.status}: ${res.statusText || 'Request failed'}`;
            const err = new Error(msg);
            err.data = data;
            err.status = res.status;
            throw err;
        }

        return data;
    }

    // Polls background execution job until completion (immune to reverse proxy / Gunicorn 502/504 timeouts)
    async function pollJobUntilComplete(jobId, statusTitle = 'Executing...', strategyId = null, expectedMinRuns = null) {
        const startTime = Date.now();
        const maxPollMs = 300000; // 5 minute max safety threshold
        const pollInterval = 1100; // 1.1s poll interval
        let consecutiveNotFound = 0;

        while (Date.now() - startTime < maxPollMs) {
            await new Promise(r => setTimeout(r, pollInterval));
            let res = null;
            try {
                const params = new URLSearchParams();
                if (strategyId) params.set('strategy_id', strategyId);
                if (expectedMinRuns != null) params.set('min_runs', String(expectedMinRuns));
                const queryStr = params.toString() ? `?${params.toString()}` : '';
                res = await safeFetchJson(`/api/momentum-smallcases/jobs/${encodeURIComponent(jobId)}${queryStr}`);
            } catch (pollErr) {
                const errMsg = String(pollErr.message || '');
                if (pollErr.status === 404 || errMsg.includes('Job not found')) {
                    consecutiveNotFound++;
                    if (consecutiveNotFound >= 3) {
                        // Job was not found 3 times in a row. Check if strategy state has already reached expectedMinRuns
                        if (strategyId) {
                            try {
                                const checkStrat = await safeFetchJson(`/api/momentum-smallcases/strategies/${encodeURIComponent(strategyId)}`);
                                const runsCount = (checkStrat && checkStrat.strategy && Array.isArray(checkStrat.strategy.runs)) ? checkStrat.strategy.runs.length : 0;
                                const metTarget = expectedMinRuns != null ? (runsCount >= expectedMinRuns) : (runsCount > 0);
                                if (metTarget) {
                                    console.info('Job not in memory but strategy has updated runs. Resolving successfully.');
                                    return { success: true, strategy: checkStrat.strategy, message: 'Execution completed.' };
                                }
                            } catch (_) {}
                        }
                        throw new Error('The execution job was interrupted (server was restarted or worker recycled). Please retry the rebalance.');
                    }
                }
                console.warn('Transient polling error:', pollErr);
                continue;
            }

            consecutiveNotFound = 0;
            if (!res || !res.success || !res.job) {
                continue;
            }

            const job = res.job;
            if (job.status === 'COMPLETED') {
                return job.result;
            }
            if (job.status === 'FAILED') {
                throw new Error(job.error || 'Execution failed');
            }
        }
        throw new Error('Calculation timed out after 5 minutes. Please refresh the page to view current progress.');
    }

    async function extractOrReloadStrategy(payload, strategyId) {
        if (payload && payload.strategy && payload.strategy.id) {
            return payload.strategy;
        }
        if (payload && payload.id && Array.isArray(payload.runs)) {
            return payload;
        }
        if (strategyId) {
            const fetched = await safeFetchJson(`/api/momentum-smallcases/strategies/${encodeURIComponent(strategyId)}`);
            if (fetched && fetched.strategy) {
                return fetched.strategy;
            }
        }
        return null;
    }

    // =========================================================================
    // UTILITY FORMATTERS
    // =========================================================================
    function escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function formatCurrency(val) {
        if (val == null || isNaN(val)) return '0.00';
        return Number(val).toLocaleString('en-IN', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        });
    }

    function formatPercent(val, withSign = true) {
        if (val == null || isNaN(val)) return '—';
        const num = Number(val);
        const formatted = Math.abs(num).toFixed(2) + '%';
        if (num > 0 && withSign) return `+${formatted}`;
        if (num < 0 && withSign) return `-${formatted}`;
        return formatted;
    }

    function formatSignedCurrency(val, withPlus = true) {
        if (val == null || isNaN(val)) return '₹0.00';
        const num = Number(val);
        const absStr = formatCurrency(Math.abs(num));
        if (num > 0) return (withPlus ? '+₹' : '₹') + absStr;
        if (num < 0) return '-₹' + absStr;
        return '₹' + absStr;
    }

    function formatOrdinalDay(dayNum) {
        const d = parseInt(dayNum, 10);
        if (isNaN(d)) return String(dayNum || '');
        const mod100 = d % 100;
        if (mod100 >= 11 && mod100 <= 13) return `${d}th`;
        switch (d % 10) {
            case 1: return `${d}st`;
            case 2: return `${d}nd`;
            case 3: return `${d}rd`;
            default: return `${d}th`;
        }
    }

    function formatDateDisplay(isoOrStr) {
        if (!isoOrStr) return '—';
        try {
            const s = String(isoOrStr).trim();
            // Parse bare YYYY-MM-DD as local calendar date so UTC-negative timezones never shift backward 1 day
            const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
            if (isoMatch) {
                const localD = new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
                if (!isNaN(localD.getTime())) {
                    return localD.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
                }
            }
            const d = new Date(s);
            if (!isNaN(d.getTime())) {
                return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
            }
        } catch (_) {}
        return isoOrStr;
    }

    function formatDateTimeDisplay(isoOrStr) {
        if (!isoOrStr) return '—';
        try {
            const d = new Date(isoOrStr);
            if (!isNaN(d.getTime())) {
                return d.toLocaleString('en-IN', {
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit'
                });
            }
        } catch (_) {}
        return isoOrStr;
    }

    function normalizeToIsoYMD(val) {
        if (!val) return '';
        const s = String(val).trim();
        if (!s || s === '—') return '';
        // 1. YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS...
        let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
        if (m) {
            const yr = parseInt(m[1], 10);
            if (yr < 1990 || yr > 2100) return '';
            return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
        }
        // 2. DD/MM/YYYY or DD-MM-YYYY
        m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
        if (m) {
            const yr = parseInt(m[3], 10);
            if (yr < 1990 || yr > 2100) return '';
            return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
        }
        // 3. DD Mon YYYY (e.g. "21 Jan 2025")
        m = s.match(/^(\d{1,2})[\s\-]([A-Za-z]{3,})[\s\-,]+(\d{4})/);
        if (m) {
            const months = { jan:'01', feb:'02', mar:'03', apr:'04', may:'05', jun:'06', jul:'07', aug:'08', sep:'09', oct:'10', nov:'11', dec:'12' };
            const monKey = m[2].substring(0, 3).toLowerCase();
            if (months[monKey]) {
                return `${m[3]}-${months[monKey]}-${m[1].padStart(2, '0')}`;
            }
        }
        // 4. General Date fallback
        try {
            const dt = new Date(s);
            if (!isNaN(dt.getTime()) && dt.getFullYear() >= 1990 && dt.getFullYear() <= 2100) {
                const y = dt.getFullYear();
                const mo = String(dt.getMonth() + 1).padStart(2, '0');
                const da = String(dt.getDate()).padStart(2, '0');
                return `${y}-${mo}-${da}`;
            }
        } catch (_) {}
        return '';
    }

    // Helper to parse DD/MM/YYYY into timestamp for chronological sorting
    function parseDateAddedForSort(dtStr) {
        if (!dtStr || typeof dtStr !== 'string') return 0;
        const parts = dtStr.trim().replace(/[\-\.]/g, '/').split('/');
        if (parts.length === 3) {
            const d = parseInt(parts[0], 10);
            const m = parseInt(parts[1], 10) - 1;
            let y = parseInt(parts[2], 10);
            if (y < 100) y += 2000;
            return new Date(y, m, d).getTime();
        }
        const t = new Date(dtStr).getTime();
        return isNaN(t) ? 0 : t;
    }

    // Client-side parser for manual index format: [stockname, DD/MM/YYYY] or [stockname, DD/MM/YYYY, DD/MM/YYYY]
    function normalizeClientDateStr(rawDt) {
        let dt = String(rawDt || '').trim().replace(/[\-\.]/g, '/');
        const parts = dt.split('/');
        if (parts.length === 3) {
            const d = parseInt(parts[0], 10);
            const m = parseInt(parts[1], 10);
            let y = parseInt(parts[2], 10);
            if (!isNaN(d) && !isNaN(m) && !isNaN(y)) {
                if (y < 100) y += 2000;
                return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
            }
        }
        return dt;
    }

    function parseStocksClient(stocksStr) {
        if (!stocksStr || typeof stocksStr !== 'string') return [];
        const results = [];
        const seen = new Set();
        const pattern = /\[\s*([^,\]\r\n]+?)\s*,\s*([0-9]{1,2}[\/\-\.][0-9]{1,2}[\/\-\.][0-9]{2,4})(?:\s*,\s*([0-9]{1,2}[\/\-\.][0-9]{1,2}[\/\-\.][0-9]{2,4}))?\s*\]/g;
        let match;
        while ((match = pattern.exec(stocksStr)) !== null) {
            const sym = match[1].trim().toUpperCase();
            const dt = normalizeClientDateStr(match[2]);
            const ex = match[3] ? normalizeClientDateStr(match[3]) : null;
            const key = sym + '_' + dt + '_' + (ex || '');
            if (!seen.has(key)) {
                seen.add(key);
                const item = { symbol: sym, date_added: dt };
                if (ex) item.date_exited = ex;
                results.push(item);
            }
        }

        // Fallback for unbracketed lines or comma-separated pairs
        if (results.length === 0 && stocksStr.trim()) {
            const lines = stocksStr.split(/[\r\n,]+/).map(l => l.trim()).filter(Boolean);
            const now = new Date();
            const todayStr = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;
            for (const line of lines) {
                const dateMatch = line.match(/([0-9]{1,2}[\/\-\.][0-9]{1,2}[\/\-\.][0-9]{2,4})\s*$/);
                let sym = '';
                let dt = todayStr;
                if (dateMatch) {
                    dt = dateMatch[1].replace(/[\-\.]/g, '/');
                    sym = line.slice(0, dateMatch.index).trim().replace(/[\[\(\"\'\],]+$/g, '').trim();
                } else {
                    sym = line.replace(/^[\[\(\"\'\s]+|[\]\)\"\'\s,]+$/g, '').trim();
                }
                sym = sym.toUpperCase();
                if (sym && sym.length > 1) {
                    const key = sym + '_' + dt;
                    if (!seen.has(key)) {
                        seen.add(key);
                        results.push({ symbol: sym, date_added: dt });
                    }
                }
            }
        }

        // Chronologically sort by date_added ascending, then symbol ascending
        results.sort((a, b) => {
            const dtA = parseDateAddedForSort(a.date_added);
            const dtB = parseDateAddedForSort(b.date_added);
            if (dtA !== dtB) return dtA - dtB;
            return (a.symbol || '').localeCompare(b.symbol || '');
        });
        return results;
    }

    // =========================================================================
    // SUB-VIEW SWITCHER
    // =========================================================================
    function switchMomentumSubView(subview, optStrategyId) {
        activeSubView = subview;

        const stratBtn = document.getElementById('msc-subnav-strategies-btn');
        const manualBtn = document.getElementById('msc-subnav-manual-btn');

        const secStrategies = document.getElementById('msc-subview-strategies');
        const secDetail = document.getElementById('msc-subview-strategy-detail');
        const secManual = document.getElementById('msc-subview-manual-indices');

        // Reset display
        if (secStrategies) secStrategies.style.display = 'none';
        if (secDetail) secDetail.style.display = 'none';
        if (secManual) secManual.style.display = 'none';
        if (subview !== 'strategy-detail' && typeof window.hideDailyRebalancePanel === 'function') {
            window.hideDailyRebalancePanel();
        }

        if (stratBtn) stratBtn.classList.remove('active');
        if (manualBtn) manualBtn.classList.remove('active');

        if (subview === 'strategies') {
            if (stratBtn) stratBtn.classList.add('active');
            if (secStrategies) secStrategies.style.display = 'block';
            loadStrategiesList();
        } else if (subview === 'strategy-detail') {
            if (stratBtn) stratBtn.classList.add('active');
            if (secDetail) secDetail.style.display = 'block';
            if (optStrategyId) {
                openStrategyDetailView(optStrategyId);
            }
        } else if (subview === 'manual-indices') {
            if (manualBtn) manualBtn.classList.add('active');
            if (secManual) secManual.style.display = 'block';
            loadMomentumManualIndices();
        }
    }

    // Main entry point called by router on tab activation
    function loadMomentumSmallcasesTab() {
        ensureModalsAttachedToBody();
        if (activeSubView === 'manual-indices') {
            loadMomentumManualIndices();
        } else if (activeSubView === 'strategy-detail' && currentStrategy) {
            openStrategyDetailView(currentStrategy.id);
        } else {
            switchMomentumSubView('strategies');
        }
    }

    // =========================================================================
    // 1. MOMENTUM SMALLCASE STRATEGIES (DASHBOARD)
    // =========================================================================
    async function loadStrategiesList() {
        const mount = document.getElementById('momentum-strategies-mount');
        if (!mount) return;

        const refreshBtn = document.getElementById('msc-strategies-refresh-btn');
        if (refreshBtn) {
            refreshBtn.classList.add('refreshing');
            refreshBtn.setAttribute('aria-busy', 'true');
        }

        if (typeof window.createBrandLoaderHTML === 'function') {
            mount.innerHTML = window.createBrandLoaderHTML({
                title: 'Loading Momentum Smallcases...',
                badge: 'Smallcase Dashboard',
                subtitle: 'Loading smallcase portfolios, rankings, and rebalance schedules...'
            });
        } else {
            mount.innerHTML = `
                <div style="text-align: center; padding: 45px 20px; color: var(--text-secondary);">
                    <span class="spinning" style="display: inline-block; font-size: 24px; margin-bottom: 8px;">⏳</span><br>
                    Loading Momentum Smallcases...
                </div>
            `;
        }

        try {
            const data = await safeFetchJson('/api/momentum-smallcases/strategies');
            if (!data || !data.success) {
                mount.innerHTML = `<div style="text-align: center; padding: 30px; color: #ef4444;">Failed to load strategies: ${escapeHtml(data?.error || 'Server error')}</div>`;
                return;
            }

            strategiesCache = data.strategies || [];
            compareStrategiesCache = [];
            strategiesSummary = data.summary || {};

            renderStrategiesStats();
            renderStrategiesTable(strategiesCache);
        } catch (err) {
            console.error('Error loading strategies list:', err);
            mount.innerHTML = `<div style="text-align: center; padding: 30px; color: #ef4444;">Failed to load strategies: ${escapeHtml(err.message)}</div>`;
        } finally {
            if (refreshBtn) {
                refreshBtn.classList.remove('refreshing');
                refreshBtn.removeAttribute('aria-busy');
            }
        }
    }

    function renderStrategiesStats() {
        const s = strategiesSummary;
        const totalEl = document.getElementById('msc-stat-total-strats');
        const activeEl = document.getElementById('msc-stat-active-strats');
        const capEl = document.getElementById('msc-stat-total-capital');
        const portEl = document.getElementById('msc-stat-portfolio-val');

        if (totalEl) totalEl.innerText = s.total_strategies || 0;
        if (activeEl) activeEl.innerText = s.active_strategies || 0;
        if (capEl) capEl.innerText = `₹${formatCurrency(s.total_capital || 0)}`;
        if (portEl) portEl.innerText = `₹${formatCurrency(s.total_portfolio_value || 0)}`;
    }

    function renderStrategiesTable(strategies) {
        const mount = document.getElementById('momentum-strategies-mount');
        if (!mount) return;

        const countBadge = document.getElementById('msc-strategies-count-badge');
        if (countBadge) {
            countBadge.innerText = `${strategies.length} ${strategies.length === 1 ? 'Smallcase' : 'Smallcases'}`;
        }

        if (!strategies || strategies.length === 0) {
            mount.innerHTML = `
                <div style="text-align: center; padding: 60px 20px; color: var(--text-secondary);">
                    <div style="font-size: 44px; margin-bottom: 12px;">🚀</div>
                    <h3 style="margin: 0 0 6px 0; font-size: 17px; color: var(--text-primary);">No Momentum Smallcases Created</h3>
                    <p style="margin: 0 0 18px 0; font-size: 13px; max-width: 480px; margin-inline: auto; line-height: 1.5;">
                        Create your systematic momentum smallcase with your preferred universe (Nifty benchmark or Manual Custom Index), target portfolio size, exit regime ranking, and scheduled monthly rebalancing.
                    </p>
                    <button type="button" class="btn-primary" onclick="openAddStrategyModal()" style="font-size: 13px; padding: 8px 20px; display: inline-flex; align-items: center; gap: 6px;">
                        <span>➕</span> <span>Add Smallcase</span>
                    </button>
                </div>
            `;
            return;
        }

        let html = `
            <div class="msc-table-responsive" style="overflow-x: auto;">
                <table class="msc-indices-table">
                    <thead>
                        <tr>
                            <th style="min-width: 220px;">SMALLCASE NAME</th>
                            <th style="min-width: 170px;">INDEX UNIVERSE</th>
                            <th style="min-width: 140px;">TARGETS</th>
                            <th style="min-width: 120px;">REBALANCE</th>
                            <th style="min-width: 130px; text-align: right;">INVESTED</th>
                            <th style="min-width: 130px; text-align: right;">CURRENT VALUE</th>
                            <th style="min-width: 110px; text-align: center;">STATUS</th>
                            <th style="min-width: 170px; text-align: right;">ACTIONS</th>
                        </tr>
                    </thead>
                    <tbody>
        `;

        strategies.forEach(s => {
            const isDraft = s.status === 'DRAFT' || getStrategyRunsCount(s) === 0;
            const statusBadge = isDraft
                ? `<span class="badge" style="background: rgba(148, 163, 184, 0.15); color: #94a3b8; font-size: 11px; padding: 3px 8px; border-radius: 4px;">DRAFT</span>`
                : `<span class="badge" style="background: rgba(16, 185, 129, 0.15); color: #10b981; font-size: 11px; padding: 3px 8px; border-radius: 4px; font-weight: 700;">ACTIVE</span>`;

            const invested = Number(s.total_capital != null ? s.total_capital : (s.amount_to_invest || 0));
            const currVal = Number(s.current_portfolio_value != null ? s.current_portfolio_value : invested);
            const pnl = s.total_pnl != null ? Number(s.total_pnl) : (currVal - invested);
            const pnlPct = invested > 0 ? (pnl / invested) * 100 : 0;

            let pnlHtml = '';
            if (!isDraft) {
                const color = pnl >= 0 ? '#10b981' : '#ef4444';
                pnlHtml = `<div style="font-size: 11px; color: ${color}; font-weight: 600;">${formatSignedCurrency(pnl, true)} (${formatPercent(pnlPct, true)})</div>`;
            }

            html += `
                <tr>
                    <td>
                        <div class="msc-index-name" style="cursor: pointer;" onclick="openStrategyDetailView('${escapeHtml(s.id)}')">
                            <span>🚀</span>
                            <span style="color: var(--text-primary); text-decoration: underline; text-decoration-color: transparent; transition: text-decoration-color 0.15s;" onmouseover="this.style.textDecorationColor='currentColor'" onmouseout="this.style.textDecorationColor='transparent'">${escapeHtml(s.name)}</span>
                        </div>
                        <div style="font-size: 11.5px; color: var(--text-secondary); margin-top: 3px;">
                            Start: ${formatDateDisplay(s.start_date)}
                        </div>
                    </td>
                    <td>
                        <div style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap;">
                            <span style="font-size: 12px; font-weight: 600; color: var(--text-primary);">${escapeHtml(s.index_name || s.index_id)}</span>
                            ${(s.index_type === 'multi' || (Array.isArray(s.selected_indices) && s.selected_indices.length > 1))
                                ? `<span class="badge" style="background: rgba(99, 102, 241, 0.16); color: #818cf8; font-size: 10px; padding: 1px 5px; border-radius: 3px;">MULTI (${Array.isArray(s.selected_indices) ? s.selected_indices.length : (String(s.index_id || '').split('+').filter(Boolean).length || 2)})</span>`
                                : (s.index_type === 'manual' ? `<span class="badge" style="background: rgba(59, 130, 246, 0.15); color: #3b82f6; font-size: 10px; padding: 1px 5px; border-radius: 3px;">MANUAL</span>` : '')}
                        </div>
                    </td>
                    <td>
                        <div style="font-size: 12px;">
                            <span style="color: #10b981; font-weight: 700;">${s.no_of_stocks} Top</span> / 
                            <span style="color: #eab308; font-weight: 700;">Exit &le; ${s.exit_regime_ranking}</span>
                        </div>
                        <div style="font-size: 10.5px; color: var(--text-secondary); margin-top: 3px;">
                            Trim: <strong style="color: ${s.trim_existing === false ? '#eab308' : 'var(--text-primary)'};">${s.trim_existing === false ? 'No' : 'Yes'}</strong> &bull; <strong>${formatTradingDaysBadge(s.trading_days_per_month, 30)}/mo</strong> &bull; Tax: <strong style="color: ${s.apply_tax === false ? '#94a3b8' : '#10b981'};">${s.apply_tax === false ? 'Skip' : 'On'}</strong>
                        </div>
                    </td>
                    <td>
                        <div style="font-size: 12.5px; color: var(--text-primary);">
                            <strong>${escapeHtml(formatOrdinalDay(s.rebalance_day))}</strong> <span style="font-size: 11px; color: var(--text-secondary);">monthly</span>
                        </div>
                    </td>
                    <td style="text-align: right; font-family: monospace; font-size: 13px; font-weight: 600;">
                        ₹${formatCurrency(invested)}
                    </td>
                    <td style="text-align: right; font-family: monospace;">
                        <div style="font-size: 13px; font-weight: 700; color: var(--text-primary);">₹${formatCurrency(currVal)}</div>
                        ${pnlHtml}
                    </td>
                    <td style="text-align: center;">
                        ${statusBadge}
                    </td>
                    <td style="text-align: right;">
                        <div style="display: inline-flex; gap: 6px; justify-content: flex-end; align-items: center;">
                            <button type="button" class="msc-action-btn view" onclick="openStrategyDetailView('${escapeHtml(s.id)}')" title="View Details & Timeline">
                                <span>👁️ Details</span>
                            </button>
                            <button type="button" class="msc-action-btn delete" onclick="openDeleteStrategyModal('${escapeHtml(s.id)}')" title="Delete Smallcase">
                                <span>🗑️</span>
                            </button>
                        </div>
                    </td>
                </tr>
            `;
        });

        html += `
                    </tbody>
                </table>
            </div>
        `;

        mount.innerHTML = html;
    }

    function filterStrategiesList(query) {
        query = (query || '').trim().toLowerCase();
        if (!query) {
            renderStrategiesTable(strategiesCache);
            return;
        }

        const filtered = strategiesCache.filter(s => {
            const nameMatch = (s.name || '').toLowerCase().includes(query);
            const idxMatch = (s.index_name || '').toLowerCase().includes(query);
            return nameMatch || idxMatch;
        });

        renderStrategiesTable(filtered);
    }

    // =========================================================================
    // 2. ADD STRATEGY MODAL
    // =========================================================================
    async function openAddStrategyModal() {
        ensureModalsAttachedToBody();
        setSmallcaseModalLoader('addStrategyModal', false);
        const modal = document.getElementById('addStrategyModal');
        const select = document.getElementById('stratIndexSelect');
        const submitBtn = document.getElementById('stratCreateSubmitBtn');
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerText = 'Create Smallcase';
        }

        // Set default date to today and clamp max to today
        const todayStr = new Date().toISOString().slice(0, 10);
        const dateInput = document.getElementById('stratStartDateInput');
        if (dateInput) {
            dateInput.value = todayStr;
            dateInput.max = todayStr;
        }
        const nameInputEl = document.getElementById('stratNameInput');
        if (nameInputEl) {
            nameInputEl.value = '';
            nameInputEl.placeholder = 'e.g. Nifty High Momentum 12';
            nameInputEl.oninput = () => { stratNameEditedManually = true; };
        }
        stratNameEditedManually = false;
        stratSelectedIndices = [];
        openMultiIndexPickerIds.delete('strat_create_multi');
        document.getElementById('stratNoOfStocksInput').value = '12';
        document.getElementById('stratExitRegimeInput').value = '22';
        document.getElementById('stratRebalDayInput').value = '21';
        document.getElementById('stratAmountInput').value = '';
        const trimSelect = document.getElementById('stratTrimExistingSelect');
        if (trimSelect) trimSelect.value = 'no';
        const tdSelect = document.getElementById('stratTradingDaysPerMonthSelect');
        if (tdSelect) tdSelect.value = '21';
        const taxSelect = document.getElementById('stratApplyTaxSelect');
        if (taxSelect) taxSelect.value = 'yes';
        document.getElementById('stratFormulaInput').value =
            '(50% * 1M price return + 30% * 2M price return + 10% * 5M price return + 10% * 9M price return ) / (1M Price Volatility + 3M Price Volatility)';

        if (modal) modal.style.display = 'flex';
        setTimeout(() => {
            const input = document.getElementById('stratNameInput');
            if (input) input.focus();
        }, 50);

        const syncStratNameAndHiddenSelect = () => {
            if (select) {
                select.style.display = 'none';
                select.value = stratSelectedIndices.length > 0 ? stratSelectedIndices[0].index_id : '';
            }
            const nameEl = document.getElementById('stratNameInput');
            if (nameEl) {
                if (isMultiIndexList(stratSelectedIndices)) {
                    const autoMultiName = buildMultiIndexDisplayName(stratSelectedIndices);
                    nameEl.placeholder = autoMultiName;
                    if (!stratNameEditedManually) {
                        nameEl.value = autoMultiName;
                    }
                } else {
                    nameEl.placeholder = 'e.g. Nifty High Momentum 12';
                    if (!stratNameEditedManually) {
                        nameEl.value = '';
                    }
                }
            }
        };

        window.renderStratMultiIndexPicker = function() {
            const container = document.getElementById('stratMultiIndexPickerContainer');
            if (!container) return;
            container.innerHTML = renderMultiIndexPickerMarkup({
                pickerId: 'strat_create_multi',
                catalog: indicesCatalogCache || [],
                selectedItems: stratSelectedIndices,
                onToggleExpr: 'toggleStrategyMultiIndex',
                onOnlyExpr: 'selectOnlyStrategyMultiIndex',
                onClearExpr: 'clearStrategyMultiIndexSelection()',
                onDoneExpr: 'doneStrategyMultiIndexPicker()',
                placeholder: 'Select 1 or more indices...',
            });
            syncStratNameAndHiddenSelect();
        };

        const renderIndexCatalogSelect = (catalog) => {
            let optHtml = '';
            const manualIndices = catalog.filter(x => x.type === 'manual');
            const niftyIndices = catalog.filter(x => x.type === 'nifty');

            if (manualIndices.length > 0) {
                optHtml += `<optgroup label="📑 Manual Momentum Indices">`;
                manualIndices.forEach(idx => {
                    optHtml += `<option value="${escapeHtml(idx.id)}">${escapeHtml(idx.name)} (${idx.stock_count || 0} stocks)</option>`;
                });
                optHtml += `</optgroup>`;
            }

            if (niftyIndices.length > 0) {
                optHtml += `<optgroup label="📊 Nifty Benchmark Indices">`;
                niftyIndices.forEach(idx => {
                    optHtml += `<option value="${escapeHtml(idx.id)}">${escapeHtml(idx.name)} (${idx.stock_count || 0} stocks)</option>`;
                });
                optHtml += `</optgroup>`;
            }

            select.innerHTML = optHtml || '<option value="">No indices available</option>';
            select.style.display = 'none';
            if (stratSelectedIndices.length === 0 && catalog && catalog.length > 0) {
                stratSelectedIndices = normalizeMultiIndexSelection([catalog[0]]);
            }
            window.renderStratMultiIndexPicker();
            checkStratDateAndIndexMatch();
        };

        // Populate indices catalog (instant from cache if available, otherwise async while modal is already open)
        if (select) {
            if (Array.isArray(indicesCatalogCache) && indicesCatalogCache.length > 0) {
                renderIndexCatalogSelect(indicesCatalogCache);
            } else {
                select.innerHTML = '<option value="">Loading indices...</option>';
                try {
                    const res = await fetch('/api/momentum-smallcases/indices-catalog');
                    const data = await res.json();
                    if (data.success && Array.isArray(data.indices)) {
                        indicesCatalogCache = data.indices;
                        renderIndexCatalogSelect(indicesCatalogCache);
                    } else {
                        select.innerHTML = '<option value="">Failed to load indices</option>';
                    }
                } catch (e) {
                    console.error('Error fetching indices catalog:', e);
                    select.innerHTML = '<option value="">Error loading catalog</option>';
                }
            }
        }
    }

    function toggleStrategyMultiIndex(indexId, evt) {
        if (evt) evt.stopPropagation();
        const key = String(indexId || '').startsWith('midx_') ? indexId : String(indexId || '').toUpperCase();
        const exists = stratSelectedIndices.some(x => (x.index_id.startsWith('midx_') ? x.index_id : x.index_id.toUpperCase()) === key);
        if (exists) {
            stratSelectedIndices = stratSelectedIndices.filter(x => (x.index_id.startsWith('midx_') ? x.index_id : x.index_id.toUpperCase()) !== key);
        } else {
            const found = (indicesCatalogCache || []).find(c => c && (c.id === indexId || String(c.id || '').toUpperCase() === key));
            const next = found
                ? { index_id: found.id, index_name: found.name, index_type: found.type || 'nifty' }
                : { index_id: indexId, index_name: indexId, index_type: String(indexId).startsWith('midx_') ? 'manual' : 'nifty' };
            stratSelectedIndices = normalizeMultiIndexSelection([...stratSelectedIndices, next]);
        }
        if (typeof window.renderStratMultiIndexPicker === 'function') window.renderStratMultiIndexPicker();
        checkStratDateAndIndexMatch();
    }

    function selectOnlyStrategyMultiIndex(indexId, evt) {
        if (evt) evt.stopPropagation();
        const key = String(indexId || '').startsWith('midx_') ? indexId : String(indexId || '').toUpperCase();
        const found = (indicesCatalogCache || []).find(c => c && (c.id === indexId || String(c.id || '').toUpperCase() === key));
        stratSelectedIndices = normalizeMultiIndexSelection([
            found ? { index_id: found.id, index_name: found.name, index_type: found.type || 'nifty' } : { index_id: indexId }
        ]);
        openMultiIndexPickerIds.delete('strat_create_multi');
        if (typeof window.renderStratMultiIndexPicker === 'function') window.renderStratMultiIndexPicker();
        checkStratDateAndIndexMatch();
    }

    function clearStrategyMultiIndexSelection() {
        stratSelectedIndices = [];
        if (typeof window.renderStratMultiIndexPicker === 'function') window.renderStratMultiIndexPicker();
        checkStratDateAndIndexMatch();
    }

    function doneStrategyMultiIndexPicker() {
        openMultiIndexPickerIds.delete('strat_create_multi');
        if (typeof window.renderStratMultiIndexPicker === 'function') window.renderStratMultiIndexPicker();
    }

    async function checkMultiIndexStratDateMatch(selectedItems, startDateVal) {
        const hintEl = document.getElementById('stratIndexHint');
        const dateHintEl = document.getElementById('stratStartDateHint');
        if (!hintEl) return;

        const manualIds = selectedItems.filter(x => x.index_type === 'manual').map(x => x.index_id);
        const manualMap = {};
        if (manualIds.length > 0) {
            await Promise.all(manualIds.map(async mid => {
                let manualIdx = momentumIndicesCache.find(x => x.id === mid);
                if (!manualIdx || !manualIdx.stocks) {
                    try {
                        const res = await fetch(`/api/momentum-smallcases/indices/${encodeURIComponent(mid)}?enrich=0`);
                        const data = await res.json();
                        if (data.success && data.index) manualIdx = data.index;
                    } catch (_) {}
                }
                if (manualIdx) manualMap[mid] = manualIdx;
            }));
        }

        const hasNifty = selectedItems.some(x => x.index_type !== 'manual');
        const totalApproxNifty = selectedItems
            .filter(x => x.index_type !== 'manual')
            .reduce((sum, x) => {
                const cat = (indicesCatalogCache || []).find(c => c.id === x.index_id);
                return sum + Number((cat && cat.stock_count) || 50);
            }, 0);

        const uniqueManualEligible = new Set();
        const uniqueManualAll = new Set();
        const startD = startDateVal ? new Date(startDateVal) : null;
        manualIds.forEach(mid => {
            const stocks = (manualMap[mid] && manualMap[mid].stocks) || [];
            stocks.forEach(s => {
                const sym = String(s.symbol || '').trim().toUpperCase();
                if (!sym) return;
                uniqueManualAll.add(sym);
                if (!startD || !s.date_added) {
                    uniqueManualEligible.add(sym);
                    return;
                }
                const parts = String(s.date_added).replace(/[\-\.]/g, '/').split('/');
                if (parts.length === 3) {
                    const stockD = new Date(parseInt(parts[2], 10), parseInt(parts[1], 10) - 1, parseInt(parts[0], 10));
                    if (stockD <= startD) uniqueManualEligible.add(sym);
                } else {
                    uniqueManualEligible.add(sym);
                }
            });
        });

        const joinedNames = buildMultiIndexDisplayName(selectedItems);
        if (hasNifty && manualIds.length === 0) {
            hintEl.innerHTML = `<span style="color: #10b981; font-weight: 600;">✓ Merged ${selectedItems.length} Nifty indices (${escapeHtml(joinedNames)}). Union universe deduplicated cleanly (~${totalApproxNifty} before overlap removal).</span>`;
        } else if (!hasNifty && manualIds.length > 0) {
            const eligCnt = uniqueManualEligible.size;
            const totCnt = uniqueManualAll.size;
            if (eligCnt === 0) {
                hintEl.innerHTML = `<span style="color: #f59e0b; font-weight: 600;">⚠️ 0 of ${totCnt} unique manual stocks eligible on Start Date across ${selectedItems.length} indices.</span>`;
            } else {
                hintEl.innerHTML = `<span style="color: #10b981; font-weight: 600;">✓ Merged ${selectedItems.length} manual indices: ${eligCnt} of ${totCnt} unique stocks eligible on Start Date.</span>`;
            }
        } else {
            hintEl.innerHTML = `<span style="color: #10b981; font-weight: 600;">✓ Merged ${selectedItems.length} mixed indices (${escapeHtml(joinedNames)}): ~${totalApproxNifty + uniqueManualEligible.size} constituents (deduplicated at evaluation).</span>`;
        }
        if (dateHintEl) dateHintEl.innerHTML = `📅 If holiday/weekend, auto-advances to next trading day.`;
    }

    async function checkStratDateAndIndexMatch() {
        const startDateVal = document.getElementById('stratStartDateInput')?.value;
        const hintEl = document.getElementById('stratIndexHint');
        const dateHintEl = document.getElementById('stratStartDateHint');
        if (!hintEl) return;

        if (isMultiIndexList(stratSelectedIndices)) {
            await checkMultiIndexStratDateMatch(stratSelectedIndices, startDateVal);
            return;
        }

        const indexId = stratSelectedIndices.length === 1
            ? stratSelectedIndices[0].index_id
            : document.getElementById('stratIndexSelect')?.value;
        if (!indexId) {
            hintEl.innerHTML = `<span style="color: var(--text-secondary);">Select 1 or more index universes to evaluate momentum rankings from.</span>`;
            if (dateHintEl) dateHintEl.innerHTML = `📅 If holiday/weekend, auto-advances to next trading day.`;
            return;
        }

        const found = indicesCatalogCache.find(x => x.id === indexId);
        if (!found) return;

        if (found.type === 'nifty') {
            hintEl.innerHTML = `<span style="color: #10b981; font-weight: 600;">✓ Official Nifty benchmark (${found.stock_count} constituents). All stocks eligible.</span>`;
            if (dateHintEl) dateHintEl.innerHTML = `📅 If holiday/weekend, auto-advances to next trading day.`;
            return;
        }

        // For manual index: fetch or find index constituents
        let manualIdx = momentumIndicesCache.find(x => x.id === indexId);
        if (!manualIdx || !manualIdx.stocks) {
            try {
                const res = await fetch(`/api/momentum-smallcases/indices/${encodeURIComponent(indexId)}?enrich=0`);
                const data = await res.json();
                if (data.success && data.index) {
                    manualIdx = data.index;
                }
            } catch (_) {}
        }

        if (!manualIdx || !manualIdx.stocks || manualIdx.stocks.length === 0) {
            hintEl.innerHTML = `<span style="color: #ef4444; font-weight: 600;">⚠️ This index has 0 constituent stocks! Please add stocks in Manual Indices first.</span>`;
            return;
        }

        const stocks = manualIdx.stocks;
        if (!startDateVal) {
            hintEl.innerHTML = `<span style="color: var(--text-secondary);">Index has ${stocks.length} stocks. Select a Start Date to check eligibility.</span>`;
            return;
        }

        const startD = new Date(startDateVal);
        let eligibleCount = 0;
        let earliestDate = null;
        let latestDate = null;

        stocks.forEach(s => {
            const dtStr = s.date_added;
            if (!dtStr) {
                eligibleCount++;
                return;
            }
            const parts = dtStr.replace(/[\-\.]/g, '/').split('/');
            if (parts.length === 3) {
                const d = parseInt(parts[0], 10);
                const m = parseInt(parts[1], 10) - 1;
                const y = parseInt(parts[2], 10);
                const stockD = new Date(y, m, d);
                if (!earliestDate || stockD < earliestDate) earliestDate = stockD;
                if (!latestDate || stockD > latestDate) latestDate = stockD;
                if (stockD <= startD) eligibleCount++;
            } else {
                eligibleCount++;
            }
        });

        const earliestFmt = earliestDate ? earliestDate.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : 'N/A';
        const latestFmt = latestDate ? latestDate.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : 'N/A';

        if (eligibleCount === 0) {
            hintEl.innerHTML = `<span style="color: #f59e0b; font-weight: 600;">⚠️ 0 of ${stocks.length} stocks eligible! Earliest stock added on ${earliestFmt}.</span>`;
            if (dateHintEl) {
                dateHintEl.innerHTML = `<span style="color: #f59e0b; font-weight: 600;">⚠️ Start Date is before all constituent stock dates (earliest: ${earliestFmt}). Set Start Date &ge; ${earliestFmt} to include stocks in Init.</span>`;
            }
        } else {
            hintEl.innerHTML = `<span style="color: #10b981; font-weight: 600;">✓ ${eligibleCount} of ${stocks.length} stocks eligible for Init on this start date (Added: ${earliestFmt} to ${latestFmt}).</span>`;
            if (dateHintEl) {
                dateHintEl.innerHTML = `📅 If holiday/weekend, auto-advances to next trading day.`;
            }
        }
    }

    function closeAddStrategyModal() {
        setSmallcaseModalLoader('addStrategyModal', false);
        const modal = document.getElementById('addStrategyModal');
        if (modal) modal.style.display = 'none';
    }

    async function submitCreateStrategy() {
        if (isSubmitting) return;

        let name = (document.getElementById('stratNameInput')?.value || '').trim();
        const startDate = (document.getElementById('stratStartDateInput')?.value || '').trim();
        const selectedUniverse = stratSelectedIndices.length > 0
            ? stratSelectedIndices
            : normalizeMultiIndexSelection([], (document.getElementById('stratIndexSelect')?.value || '').trim());
        const isMulti = isMultiIndexList(selectedUniverse);
        const indexId = selectedUniverse.length === 1
            ? selectedUniverse[0].index_id
            : buildMultiIndexParamToken(selectedUniverse);
        if (!name && isMulti) {
            name = buildMultiIndexDisplayName(selectedUniverse);
        }
        const noOfStocks = parseInt(document.getElementById('stratNoOfStocksInput')?.value, 10);
        const exitRegime = parseInt(document.getElementById('stratExitRegimeInput')?.value, 10);
        const rebalDay = parseInt(document.getElementById('stratRebalDayInput')?.value, 10);
        const amount = parseFloat(document.getElementById('stratAmountInput')?.value);
        const trimExisting = (document.getElementById('stratTrimExistingSelect')?.value || 'no') === 'yes';
        const tradingDaysPerMonth = normalizeTradingDaysValue(document.getElementById('stratTradingDaysPerMonthSelect')?.value, 21);
        const applyTax = (document.getElementById('stratApplyTaxSelect')?.value || 'yes') !== 'no';
        const formula = (document.getElementById('stratFormulaInput')?.value || '').trim();

        if (!name) {
            alertToast('Please enter a smallcase name', 'warning');
            document.getElementById('stratNameInput')?.focus();
            return;
        }
        if (!startDate) {
            alertToast('Please select a start date', 'warning');
            return;
        }
        const todayStr = new Date().toISOString().substring(0, 10);
        if (startDate > todayStr) {
            alertToast(`Cannot set start date in the future (${formatDateDisplay(startDate)}). Today is ${formatDateDisplay(todayStr)}.`, 'error');
            return;
        }
        if (!indexId) {
            alertToast('Please select an index universe', 'warning');
            return;
        }
        if (isNaN(noOfStocks) || noOfStocks < 1) {
            alertToast('No. of stocks must be at least 1', 'warning');
            return;
        }
        if (isNaN(exitRegime) || exitRegime < noOfStocks) {
            alertToast(`Exit regime ranking must be >= No. of stocks (${noOfStocks})`, 'warning');
            return;
        }
        if (isNaN(rebalDay) || rebalDay < 1 || rebalDay > 31) {
            alertToast('Rebalance day must be between 1 and 31', 'warning');
            return;
        }
        if (isNaN(amount) || amount <= 0) {
            alertToast('Please enter an amount to invest (e.g. 100000)', 'warning');
            return;
        }

        const submitBtn = document.getElementById('stratCreateSubmitBtn');
        const origText = submitBtn ? submitBtn.innerText : 'Create';
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<span>⏳</span> Creating...';
        }
        isSubmitting = true;

        setSmallcaseModalLoader('addStrategyModal', true, {
            title: 'Creating Momentum Smallcase...',
            badge: 'Smallcase Engine',
            subtitle: 'Configuring universe, exit regime & scheduling rebalance dates...'
        });

        try {
            const baseCreatePayload = {
                name: name,
                start_date: startDate,
                index_id: indexId,
                no_of_stocks: noOfStocks,
                exit_regime_ranking: exitRegime,
                rebalance_day: rebalDay,
                amount_to_invest: amount,
                trim_existing: trimExisting,
                trading_days_per_month: tradingDaysPerMonth,
                apply_tax: applyTax,
                formula: formula
            };
            const createPayload = isMulti
                ? buildMultiIndexStrategyPayload(baseCreatePayload, selectedUniverse)
                : baseCreatePayload;
            const data = await safeFetchJson('/api/momentum-smallcases/strategies', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(createPayload)
            });

            if (!data.success) {
                alertToast(data.error || 'Failed to create strategy', 'error');
                return;
            }

            closeAddStrategyModal();
            alertToast(`Smallcase "${name}" created successfully!`, 'success');

            if (data.strategy && data.strategy.id) {
                const created = data.strategy;
                const summaryEntry = {
                    ...created,
                    runs_count: Array.isArray(created.runs) ? created.runs.length : 0
                };
                delete summaryEntry.runs;
                delete summaryEntry.holdings;
                delete summaryEntry.capital_logs;
                strategiesCache = [summaryEntry, ...(strategiesCache || []).filter(s => s.id !== created.id)];
                compareStrategiesCache = [];
                strategiesSummary = {
                    total_strategies: strategiesCache.length,
                    active_strategies: strategiesCache.filter(s => s.status === 'ACTIVE').length,
                    total_capital: strategiesCache.reduce((sum, s) => sum + Number(s.amount_to_invest || 0), 0),
                    total_portfolio_value: strategiesCache.reduce((sum, s) => sum + Number(s.current_portfolio_value != null ? s.current_portfolio_value : (s.amount_to_invest || 0)), 0)
                };
                renderStrategiesStats();
                renderStrategiesTable(strategiesCache);
                openStrategyDetailView(created.id, null, created);
            } else {
                await loadStrategiesList();
            }
        } catch (err) {
            console.error('Error creating strategy:', err);
            alertToast('Failed to create smallcase: ' + err.message, 'error');
        } finally {
            isSubmitting = false;
            setSmallcaseModalLoader('addStrategyModal', false);
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerText = origText;
            }
        }
    }

    // =========================================================================
    // 3. STRATEGY DETAILS & EXECUTION TIMELINE VIEW
    // =========================================================================
    async function openStrategyDetailView(strategyId, optRunIndex = null, preloadedStrategy = null) {
        resetCapitalLogsState(strategyId);
        switchMomentumSubView('strategy-detail');

        const container = document.getElementById('sd-selected-run-container');
        if (container && !(preloadedStrategy && preloadedStrategy.id === strategyId)) {
            container.innerHTML = (typeof window.createBrandLoaderHTML === 'function')
                ? window.createBrandLoaderHTML({
                    title: 'Loading Smallcase Details...',
                    badge: 'Strategy Analytics',
                    subtitle: 'Loading formula, execution timeline, and constituent holdings...'
                })
                : `
                    <div style="text-align: center; padding: 40px; color: var(--text-secondary);">
                        <span class="spinning" style="display: inline-block; font-size: 24px; margin-bottom: 8px;">⏳</span><br>
                        Loading Smallcase Details...
                    </div>
                `;
        }

        try {
            let data;
            if (preloadedStrategy && preloadedStrategy.id === strategyId) {
                data = { success: true, strategy: preloadedStrategy };
            } else {
                const res = await fetch(`/api/momentum-smallcases/strategies/${encodeURIComponent(strategyId)}`);
                data = await res.json();
            }
            if (!data.success || !data.strategy) {
                if (container) {
                    container.innerHTML = `<div style="text-align: center; padding: 30px; color: #ef4444;">Failed to load smallcase details.</div>`;
                }
                return;
            }

            currentStrategy = data.strategy;
            const s = currentStrategy;

            // Render Header
            document.getElementById('sd-strategy-name').innerHTML = `<span>🚀</span> <span>${escapeHtml(s.name)}</span>`;
            const badgeEl = document.getElementById('sd-status-badge');
            if (badgeEl) {
                if (s.status === 'ACTIVE') {
                    badgeEl.innerText = 'ACTIVE';
                    badgeEl.style.background = 'rgba(16, 185, 129, 0.15)';
                    badgeEl.style.color = '#10b981';
                    badgeEl.style.border = '1px solid rgba(16, 185, 129, 0.4)';
                } else {
                    badgeEl.innerText = 'DRAFT';
                    badgeEl.style.background = 'rgba(148, 163, 184, 0.15)';
                    badgeEl.style.color = '#94a3b8';
                    badgeEl.style.border = '1px solid rgba(148, 163, 184, 0.3)';
                }
            }

            document.getElementById('sd-index-name').innerText = s.index_name || s.index_id;
            let startText = formatDateDisplay(s.start_date);
            if (s.is_start_holiday_moved) {
                startText += ` (Trading day: ${formatDateDisplay(s.effective_start_date)})`;
            }
            document.getElementById('sd-start-date').innerText = startText;
            document.getElementById('sd-stock-counts').innerText = `Top ${s.no_of_stocks} (Green) / Exit Rank ${s.exit_regime_ranking} (Yellow)`;
            document.getElementById('sd-rebal-day').innerText = `${formatOrdinalDay(s.rebalance_day)} monthly`;
            const trimEl = document.getElementById('sd-trim-existing');
            if (trimEl) {
                trimEl.innerText = (s.trim_existing === false) ? 'No' : 'Yes';
                trimEl.style.color = (s.trim_existing === false) ? '#eab308' : 'var(--text-primary)';
            }
            const taxChipEl = document.getElementById('sd-apply-tax');
            if (taxChipEl) {
                const isTaxOn = (s.apply_tax !== false);
                taxChipEl.innerText = isTaxOn ? 'Enabled' : 'Skipped';
                taxChipEl.style.color = isTaxOn ? '#10b981' : '#f59e0b';
            }
            const tdEl = document.getElementById('sd-trading-days');
            if (tdEl) {
                tdEl.innerText = formatTradingDaysBadge(s.trading_days_per_month, 30);
            }
            const maxAllocEl = document.getElementById('sd-max-alloc');
            if (maxAllocEl) {
                maxAllocEl.innerText = 'Equal Weight';
            }

            // Render Financial Metrics
            const capVal = Number(s.total_capital != null ? s.total_capital : (s.amount_to_invest || 0));
            const portVal = Number(s.current_portfolio_value != null ? s.current_portfolio_value : capVal);
            const walletVal = Number(s.current_wallet || 0);
            const feesVal = Number(s.total_fees_paid || 0);
            const holdingsCount = (s.holdings || []).length;
            const pnlVal = s.total_pnl != null ? Number(s.total_pnl) : (portVal - capVal);
            const pnlPct = capVal > 0 ? (pnlVal / capVal) * 100 : 0;
            const isPnlPositive = pnlVal >= 0;
            const pnlColor = isPnlPositive ? '#10b981' : '#ef4444';

            document.getElementById('sd-metric-capital').innerText = `₹${formatCurrency(capVal)}`;
            
            const portValEl = document.getElementById('sd-metric-port-value');
            if (portValEl) {
                portValEl.innerText = `₹${formatCurrency(portVal)}`;
                portValEl.style.color = pnlColor;
            }

            const pnlEl = document.getElementById('sd-metric-pnl');
            if (pnlEl) {
                pnlEl.style.color = pnlColor;
                pnlEl.innerHTML = `${formatSignedCurrency(pnlVal, true)} <span id="sd-metric-pnl-pct" style="font-size: 12px; font-weight: 600; color: ${pnlColor};">(${formatPercent(pnlPct, true)})</span>`;
            }

            document.getElementById('sd-metric-wallet').innerText = `₹${formatCurrency(walletVal)}`;
            document.getElementById('sd-metric-fees').innerText = `₹${formatCurrency(feesVal)}`;
            const taxesEl = document.getElementById('sd-metric-taxes');
            const taxesSubEl = document.getElementById('sd-metric-taxes-sub');
            const taxesPaid = Number(s.total_taxes_paid || 0);
            const pendingTax = Number(s.pending_tax_liability || 0);
            const cfLoss = Number(s.carry_forward_loss || 0);
            if (taxesEl) taxesEl.innerText = `₹${formatCurrency(taxesPaid)}`;
            if (taxesSubEl) {
                if (pendingTax > 0) {
                    taxesSubEl.innerText = `Pending: ₹${formatCurrency(pendingTax)}`;
                    taxesSubEl.style.color = '#ef4444';
                } else if (cfLoss > 0) {
                    taxesSubEl.innerText = `CF Loss: ₹${formatCurrency(cfLoss)}`;
                    taxesSubEl.style.color = '#3b82f6';
                } else {
                    taxesSubEl.innerText = (s.apply_tax === false) ? 'Skipped' : 'April LTCG/STCG';
                    taxesSubEl.style.color = 'var(--text-secondary)';
                }
            }
            document.getElementById('sd-metric-holdings-count').innerText = `${holdingsCount} ${holdingsCount === 1 ? 'stock' : 'stocks'}`;

            // Render Formula
            document.getElementById('sd-formula-text').innerText = s.formula || '—';

            // Render Timeline & Selected Run (focus the recent one / most right)
            const runs = s.runs || [];
            if (optRunIndex != null && optRunIndex >= 0 && optRunIndex < runs.length) {
                selectedRunIndex = optRunIndex;
            } else {
                selectedRunIndex = runs.length > 0 ? runs.length - 1 : null;
            }

            renderTimeline(runs, s.next_rebalance_date, s.status, true, optRunIndex);

            if (runs.length > 0 && selectedRunIndex != null) {
                renderRunResults(runs[selectedRunIndex]);
            } else {
                renderUnrunStrategyView(s);
            }
            if (typeof window.loadDailyRebalanceState === 'function') {
                window.loadDailyRebalanceState(s.id);
            }
        } catch (err) {
            console.error('Error fetching strategy detail:', err);
            if (container) {
                container.innerHTML = `<div style="text-align: center; padding: 30px; color: #ef4444;">Error: ${escapeHtml(err.message)}</div>`;
            }
        }
    }

    function renderTimeline(runs, nextRebalDate, status, isInitialLoad = false, optRunIndex = null) {
        const mount = document.getElementById('sd-timeline-mount');
        const actionSlot = document.getElementById('sd-timeline-action-slot');
        if (!mount) return;

        let actionBtnHtml = '';
        if (status === 'DRAFT' || runs.length === 0) {
            actionBtnHtml = `
                <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
                    <button type="button" class="btn-primary" onclick="runStrategyInit('${escapeHtml(currentStrategy.id)}')" style="font-size: 13px; padding: 7px 18px; display: inline-flex; align-items: center; gap: 6px; background: linear-gradient(135deg, #10b981 0%, #059669 100%); box-shadow: 0 2px 6px rgba(16, 185, 129, 0.35);" title="Execute initial portfolio allocation only">
                        <span>${getPlayIconSVG(12)}</span> <span>Run Init Only</span>
                    </button>
                    <button type="button" class="btn-primary" onclick="openRunAllModal('${escapeHtml(currentStrategy.id)}')" style="font-size: 13px; padding: 7px 18px; display: inline-flex; align-items: center; gap: 6px; background: linear-gradient(135deg, #6366f1 0%, #4f46e5 100%); box-shadow: 0 2px 6px rgba(99, 102, 241, 0.35);" title="Run Init and all scheduled monthly rebalances sequentially">
                        <span>⚡</span> <span>Rebalance All (Init + Schedules)</span>
                    </button>
                </div>
            `;
        } else {
            const todayStr = getTodayISTStr();
            const isNextRebalFuture = nextRebalDate && nextRebalDate.substring(0, 10) > todayStr;
            const hasHoldings = Array.isArray(currentStrategy?.holdings) && currentStrategy.holdings.length > 0;
            const withdrawBtnHtml = hasHoldings ? `
                <button type="button" class="btn-secondary" onclick="openStrategyWithdrawalModal()" style="font-size: 13px; padding: 7px 16px; display: inline-flex; align-items: center; gap: 6px; background: rgba(245, 158, 11, 0.12); color: #f59e0b; border: 1px solid rgba(245, 158, 11, 0.35); border-radius: 6px; font-weight: 600; cursor: pointer; transition: all 0.2s;" onmouseover="this.style.background='rgba(245, 158, 11, 0.2)'" onmouseout="this.style.background='rgba(245, 158, 11, 0.12)'" title="Withdraw and liquidate shares from active smallcase holdings">
                    <span>💸</span> <span>Withdraw</span>
                </button>
            ` : '';

            const dailyRebalanceBtnHtml = (typeof window.renderDailyRebalanceActionButton === 'function')
                ? window.renderDailyRebalanceActionButton(currentStrategy)
                : '';

            if (isNextRebalFuture) {
                actionBtnHtml = `
                    <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
                        <button type="button" class="btn-secondary" style="font-size: 13px; padding: 7px 16px; display: inline-flex; align-items: center; gap: 6px; color: #10b981; border-color: rgba(16, 185, 129, 0.4); cursor: default;" title="All scheduled rebalances up to today are completed">
                            <span>✓</span> <span>Up to Date</span>
                        </button>
                        <button type="button" class="btn-secondary" onclick="openRunRebalanceModal()" style="font-size: 13px; padding: 7px 16px; display: inline-flex; align-items: center; gap: 6px; opacity: 0.7;" title="Next scheduled rebalance on ${formatDateDisplay(nextRebalDate)} is in the future">
                            <span style="display: inline-flex; align-items: center;">${getClockIconSVG(14)}</span> <span>Next: ${formatDateDisplay(nextRebalDate)}</span>
                        </button>
                        ${withdrawBtnHtml}
                        ${dailyRebalanceBtnHtml}
                    </div>
                `;
            } else {
                actionBtnHtml = `
                    <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
                        <button type="button" class="btn-primary" onclick="openRunRebalanceModal()" style="font-size: 13px; padding: 7px 18px; display: inline-flex; align-items: center; gap: 6px; background: linear-gradient(135deg, #10b981 0%, #059669 100%); box-shadow: 0 2px 6px rgba(16, 185, 129, 0.35);">
                            <span style="display: inline-flex; align-items: center;">${getRebalanceIconSVG(14, 2.5)}</span> <span>Run Next Rebalance</span>
                        </button>
                        <button type="button" class="btn-primary" onclick="openRunAllModal('${escapeHtml(currentStrategy.id)}')" style="font-size: 13px; padding: 7px 18px; display: inline-flex; align-items: center; gap: 6px; background: linear-gradient(135deg, #6366f1 0%, #4f46e5 100%); box-shadow: 0 2px 6px rgba(99, 102, 241, 0.35);" title="Run all remaining scheduled monthly rebalances sequentially">
                            <span>⚡</span> <span>Rebalance All Remaining</span>
                        </button>
                        ${withdrawBtnHtml}
                        ${dailyRebalanceBtnHtml}
                    </div>
                `;
            }
        }
        if (actionSlot) actionSlot.innerHTML = actionBtnHtml;

        let html = '';

        if (runs.length === 0) {
            // Unrun Init Node
            html += `
                <div class="msc-timeline-node selected" onclick="selectTimelineRun(null)">
                    <div class="msc-timeline-icon current">${getPlayIconSVG(13)}</div>
                    <div class="msc-timeline-label">Init</div>
                    <div class="msc-timeline-subtext">Scheduled: ${formatDateDisplay(currentStrategy.start_date)}</div>
                </div>
                <div class="msc-timeline-connector"></div>
                <div class="msc-timeline-node" style="opacity: 0.6; cursor: default;">
                    <div class="msc-timeline-icon upcoming">${getClockIconSVG(14)}</div>
                    <div class="msc-timeline-label">Next Rebalance</div>
                    <div class="msc-timeline-subtext">Scheduled: ${formatDateDisplay(nextRebalDate)}</div>
                </div>
            `;
        } else {
            runs.forEach((r, idx) => {
                const isSelected = idx === selectedRunIndex;
                const isInit = r.run_type === 'INIT';
                const isWithdrawal = r.run_type === 'WITHDRAWAL';
                const label = isInit ? 'Init' : (isWithdrawal ? (r.title || 'Withdrawal') : (r.title || `Rebalance #${r.run_number || idx}`));
                const execDate = formatDateDisplay(r.executed_date || r.scheduled_date);
                const holidayNote = r.is_holiday_adjusted ? ' (Adj)' : '';

                let nodeIcon = getRebalanceIconSVG(16, 2.4);
                let iconClass = 'completed';
                if (isInit) {
                    nodeIcon = getCheckIconSVG(16, 2.8);
                } else if (isWithdrawal) {
                    nodeIcon = '💸';
                    iconClass = 'completed withdrawal';
                }

                html += `
                    <div class="msc-timeline-node ${isSelected ? 'selected' : ''}" onclick="selectTimelineRun(${idx})" title="Click to view run results on ${execDate}">
                        <div class="msc-timeline-icon ${iconClass}">${nodeIcon}</div>
                        <div class="msc-timeline-label">${escapeHtml(label)}</div>
                        <div class="msc-timeline-subtext">${execDate}${holidayNote}</div>
                    </div>
                `;

                // Connecting line
                html += `<div class="msc-timeline-connector completed"></div>`;
            });

            // Upcoming Next Rebalance node (Readonly)
            html += `
                <div class="msc-timeline-node" style="opacity: 0.85; cursor: default;" title="Upcoming next scheduled rebalancing day">
                    <div class="msc-timeline-icon upcoming">${getClockIconSVG(14)}</div>
                    <div class="msc-timeline-label" style="color: var(--text-secondary);">Next Rebalance</div>
                    <div class="msc-timeline-subtext" style="color: #10b981; font-weight: 600;">${formatDateDisplay(nextRebalDate)}</div>
                </div>
            `;
        }

        mount.innerHTML = html;
        attachTimelineMouseScroll(mount);

        // Auto-scroll the timeline horizontally ONLY on initial page load to keep the active recent rightmost node in view
        if (isInitialLoad) {
            const scrollRecentNode = () => {
                if (optRunIndex == null && runs && runs.length > 0) {
                    // Focus the most recent rightmost run node on initial view load
                    mount.scrollTo({ left: mount.scrollWidth, behavior: 'smooth' });
                } else {
                    const selectedNode = mount.querySelector('.msc-timeline-node.selected');
                    if (selectedNode) {
                        const offsetLeft = selectedNode.offsetLeft - mount.offsetLeft;
                        const targetScrollLeft = offsetLeft - (mount.clientWidth / 2) + (selectedNode.offsetWidth / 2);
                        mount.scrollTo({ left: Math.max(0, targetScrollLeft), behavior: 'smooth' });
                    }
                }
            };

            requestAnimationFrame(scrollRecentNode);
            setTimeout(scrollRecentNode, 80);
            setTimeout(scrollRecentNode, 250);
        }
    }

    function attachTimelineMouseScroll(mount) {
        if (!mount || mount._hasMouseScrollAttached) return;
        mount._hasMouseScrollAttached = true;

        // 1. Mouse Wheel -> Horizontal Timeline Scroll
        // Translates vertical wheel rotation (deltaY) into horizontal scrolling
        mount.addEventListener('wheel', (evt) => {
            const maxScroll = mount.scrollWidth - mount.clientWidth;
            if (maxScroll <= 0) return;

            const delta = Math.abs(evt.deltaY) >= Math.abs(evt.deltaX) ? evt.deltaY : evt.deltaX;
            if (delta !== 0) {
                evt.preventDefault();
                mount.scrollLeft += delta;
            }
        }, { passive: false });

        // 2. Mouse Click-and-Drag (Grab to scroll horizontally)
        let isDown = false;
        let startX = 0;
        let initialScrollLeft = 0;
        let draggedDistance = 0;

        mount.addEventListener('mousedown', (e) => {
            if (e.button !== 0) return; // Only primary/left mouse click
            isDown = true;
            mount.classList.add('is-dragging');
            startX = e.pageX - mount.offsetLeft;
            initialScrollLeft = mount.scrollLeft;
            draggedDistance = 0;
        });

        const handleMouseUp = () => {
            if (!isDown) return;
            isDown = false;
            mount.classList.remove('is-dragging');
        };

        window.addEventListener('mouseup', handleMouseUp);
        mount.addEventListener('mouseleave', handleMouseUp);

        mount.addEventListener('mousemove', (e) => {
            if (!isDown) return;
            const x = e.pageX - mount.offsetLeft;
            const walk = (x - startX);
            draggedDistance = Math.abs(walk);
            if (draggedDistance > 3) {
                e.preventDefault();
                mount.scrollLeft = initialScrollLeft - walk;
            }
        });

        // Prevent accidental timeline node selection when dragging
        mount.addEventListener('click', (e) => {
            if (draggedDistance > 6) {
                e.stopPropagation();
                e.preventDefault();
            }
        }, true);
    }

    function selectTimelineRun(runIndex) {
        selectedRunIndex = runIndex;
        if (!currentStrategy) return;

        const runs = currentStrategy.runs || [];
        const mount = document.getElementById('sd-timeline-mount');
        if (mount) {
            const nodes = mount.querySelectorAll('.msc-timeline-node');
            if (nodes.length > 0) {
                // Update selected node classes in place without resetting or jumping the scroll position
                nodes.forEach((node, idx) => {
                    if (idx === runIndex || (runIndex === null && idx === 0 && runs.length === 0)) {
                        node.classList.add('selected');
                    } else {
                        node.classList.remove('selected');
                    }
                });
            } else {
                renderTimeline(runs, currentStrategy.next_rebalance_date, currentStrategy.status, false, runIndex);
            }
        }

        if (runIndex != null && runs[runIndex]) {
            renderRunResults(runs[runIndex]);
        } else {
            renderUnrunStrategyView(currentStrategy);
        }
    }

    function renderUnrunStrategyView(strategy) {
        const container = document.getElementById('sd-selected-run-container');
        if (!container) return;

        container.innerHTML = `
            <div style="background: var(--bg-card); border: 1px dashed var(--border-color); border-radius: 8px; padding: 40px 20px; text-align: center; margin-top: 10px;">
                <div style="font-size: 38px; margin-bottom: 10px;">🎯</div>
                <h3 style="margin: 0 0 8px 0; font-size: 17px; color: var(--text-primary);">Ready to Execute Initial Portfolio (Init)</h3>
                <p style="margin: 0 auto 20px auto; font-size: 13px; max-width: 520px; color: var(--text-secondary); line-height: 1.5;">
                    Executing Init will evaluate all constituent stocks added on or before <strong>${formatDateDisplay(strategy.start_date)}</strong>, rank them using your momentum formula, allocate equal capital across the top <strong>${strategy.no_of_stocks}</strong> stocks (deducting 0.10% transaction fees), and place the smallcase in <strong>ACTIVE</strong> state.
                </p>
                <div style="display: flex; gap: 10px; justify-content: center; flex-wrap: wrap;">
                    <button type="button" class="btn-primary" onclick="runStrategyInit('${escapeHtml(strategy.id)}')" style="font-size: 13.5px; padding: 9px 24px; display: inline-flex; align-items: center; gap: 8px; background: linear-gradient(135deg, #10b981 0%, #059669 100%); box-shadow: 0 2px 8px rgba(16, 185, 129, 0.35);">
                        <span>▶</span> <span>Execute Init</span>
                    </button>
                </div>
            </div>
        `;
    }

    function renderRunResults(run) {
        const container = document.getElementById('sd-selected-run-container');
        if (!container) return;

        const changes = run.changes || { added: [], removed: [], retained: [] };
        const added = changes.added || [];
        const removed = changes.removed || [];
        const retained = changes.retained || [];

        const rankedStocks = run.ranked_stocks || [];
        const portfolio = run.portfolio_snapshot || {};
        const holdings = portfolio.holdings || currentStrategy.holdings || [];

        // Header info of selected run
        const isInit = run.run_type === 'INIT';
        const isWithdrawal = run.run_type === 'WITHDRAWAL';
        const runTitle = isInit ? 'Initial Run (Init)' : (isWithdrawal ? (run.title || 'Withdrawal') : (run.title || 'Rebalance Run'));
        const execDate = formatDateDisplay(run.executed_date);
        const schedDate = formatDateDisplay(run.scheduled_date);
        let dateNote = `Executed: <strong>${execDate}</strong>`;
        if (run.is_holiday_adjusted) {
            dateNote += ` <span class="badge" style="background: rgba(234, 179, 8, 0.15); color: #eab308; font-size: 11px;">Holiday Adjusted from ${schedDate}</span>`;
        }

        const snapVal = Number(portfolio.total_portfolio_value || 0);
        const snapCap = Number(portfolio.total_capital != null ? portfolio.total_capital : (currentStrategy.amount_to_invest || 0));
        const snapPnl = portfolio.total_pnl != null ? Number(portfolio.total_pnl) : (snapVal - snapCap);
        const snapPnlPct = snapCap > 0 ? (snapPnl / snapCap) * 100 : 0;
        const snapColor = snapPnl >= 0 ? '#10b981' : '#ef4444';

        const wdrTypeLabel = run.withdrawal_type_label || (run.withdrawal_type === 'TO_WALLET' ? 'To Wallet' : (run.withdrawal_type === 'OUT_OF_WALLET' ? 'Out of Wallet' : ''));
        const wdrTypeBadge = (isWithdrawal && wdrTypeLabel)
            ? `<span class="badge" style="font-size: 11px; padding: 2px 8px; border-radius: 9999px; background: ${run.withdrawal_type === 'TO_WALLET' ? 'rgba(16, 185, 129, 0.15)' : 'rgba(245, 158, 11, 0.15)'}; color: ${run.withdrawal_type === 'TO_WALLET' ? '#10b981' : '#f59e0b'}; border: 1px solid ${run.withdrawal_type === 'TO_WALLET' ? 'rgba(16, 185, 129, 0.35)' : 'rgba(245, 158, 11, 0.35)'};">${escapeHtml(wdrTypeLabel)}</span>`
            : '';

        let html = `
            <!-- Run Summary Banner -->
            <div class="msc-run-summary-banner" style="background: var(--bg-card); border: 1px solid var(--border-color); border-radius: 8px; padding: 14px 18px; margin-bottom: 18px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
                <div class="msc-run-summary-info">
                    <div style="font-size: 16px; font-weight: 700; color: var(--text-primary); display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                        <span style="display: inline-flex; align-items: center;">${isInit ? '🎯' : (isWithdrawal ? '💸' : getRebalanceIconSVG(17, 2.4))}</span> <span>${escapeHtml(runTitle)}</span>
                        ${wdrTypeBadge}
                    </div>
                    <div style="font-size: 12.5px; color: var(--text-secondary); margin-top: 4px;">
                        ${dateNote} ${isWithdrawal ? `&bull; Withdrawn: <strong style="color: #3b82f6;">₹${formatCurrency(run.total_withdrawn_amount || 0)}</strong> &bull; Realized P&L: <strong style="color: ${(run.total_withdrawn_pnl || 0) >= 0 ? '#10b981' : '#ef4444'};">${(run.total_withdrawn_pnl || 0) >= 0 ? '+' : ''}₹${formatCurrency(run.total_withdrawn_pnl || 0)}</strong>` : `&bull; Universe eligible stocks: <strong>${run.eligible_stocks_count || rankedStocks.length}</strong> &bull; Trim Overweight: <strong>${(currentStrategy && currentStrategy.trim_existing === false) ? 'No' : 'Yes'}</strong> &bull; Days/Mo: <strong>${formatTradingDaysBadge(currentStrategy && currentStrategy.trading_days_per_month, 30)}</strong>`}
                    </div>
                </div>
                <div class="msc-run-summary-metrics" style="display: flex; gap: 12px; align-items: center; flex-wrap: wrap;">
                    <span style="font-size: 12px; color: var(--text-secondary);">
                        Snapshot Value: <strong style="color: ${snapColor}; font-family: monospace;">₹${formatCurrency(snapVal)}</strong>
                        <span style="font-size: 11px; font-weight: 600; color: ${snapColor}; margin-left: 3px;">(${formatSignedCurrency(snapPnl, true)} / ${formatPercent(snapPnlPct, true)})</span>
                    </span>
                    <span style="font-size: 12px; color: var(--text-secondary);">
                        Cash in Wallet: <strong style="color: var(--text-primary); font-family: monospace;">₹${formatCurrency(portfolio.wallet_balance || 0)}</strong>
                    </span>
                </div>
            </div>`;

        if (isWithdrawal) {
            html += `
                <!-- Withdrawn Stocks Detail Box -->
                <div class="msc-card-section" style="background: var(--bg-card); border: 1px solid var(--border-color); border-radius: 8px; padding: 18px; margin-bottom: 22px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; flex-wrap: wrap; gap: 8px;">
                        <div>
                            <h4 style="margin: 0; font-size: 14.5px; font-weight: 700; color: #f59e0b; display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                                <span>💸</span> <span>Liquidated Positions (${(run.transactions || []).length} stocks)</span>
                                ${wdrTypeBadge}
                            </h4>
                            <div style="font-size: 11.5px; color: var(--text-secondary); margin-top: 3px;">
                                ${run.withdrawal_type === 'TO_WALLET' ? 'Net liquidation proceeds credited to smallcase wallet.' : 'Liquidated and paid out of wallet (wallet balance unchanged).'}
                            </div>
                        </div>
                        <div style="display: flex; gap: 12px; align-items: center; flex-wrap: wrap; font-size: 12px;">
                            <span style="color: var(--text-secondary);">Withdrawn: <strong style="color: #3b82f6; font-family: monospace;">₹${formatCurrency(run.total_withdrawn_amount || 0)}</strong></span>
                            <span style="color: var(--text-secondary);">Realized P&L: <strong style="color: ${(run.total_withdrawn_pnl || 0) >= 0 ? '#10b981' : '#ef4444'}; font-family: monospace;">${(run.total_withdrawn_pnl || 0) >= 0 ? '+' : ''}₹${formatCurrency(run.total_withdrawn_pnl || 0)}</strong></span>
                            <span style="color: var(--text-secondary);">Fees: <strong style="color: var(--text-primary); font-family: monospace;">₹${formatCurrency(run.fees_paid || 0)}</strong></span>
                        </div>
                    </div>
                    ${run.comments ? `<div style="font-size: 12px; color: var(--text-secondary); background: rgba(255, 255, 255, 0.03); padding: 8px 12px; border-radius: 6px; border: 1px solid var(--border-color); margin-bottom: 14px;"><strong>Comments:</strong> ${escapeHtml(run.comments)}</div>` : ''}
                    <div style="overflow-x: auto;">
                        <table class="table msc-indices-table" style="width: 100%; border-collapse: collapse; font-size: 12px;">
                            <thead>
                                <tr style="background: var(--bg-subtle); border-bottom: 1px solid var(--border-color); color: var(--text-secondary); font-size: 11px;">
                                    <th style="padding: 9px 12px;">STOCK</th>
                                    <th style="padding: 9px 12px; text-align: right;">WITHDRAWN QTY</th>
                                    <th style="padding: 9px 12px; text-align: right;">BUY PRICE</th>
                                    <th style="padding: 9px 12px; text-align: right;">SELL CMP</th>
                                    <th style="padding: 9px 12px; text-align: right;">PROCEEDS</th>
                                    <th style="padding: 9px 12px; text-align: right;">REALIZED P&L</th>
                                    <th style="padding: 9px 12px; text-align: right;">CHARGES</th>
                                    <th style="padding: 9px 12px;">COMMENTS</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${(run.transactions || []).map(tx => {
                                    const txPnl = Number(tx.pnl || 0);
                                    const txPos = txPnl >= 0;
                                    return `
                                        <tr style="border-bottom: 1px solid var(--border-color);">
                                            <td style="padding: 9px 12px;">
                                                <strong style="color: var(--text-primary);">${escapeHtml(tx.symbol)}</strong>
                                                ${tx.company_name && tx.company_name !== tx.symbol ? `<div style="font-size: 11px; color: var(--text-secondary);">${escapeHtml(tx.company_name)}</div>` : ''}
                                            </td>
                                            <td style="padding: 9px 12px; text-align: right; font-family: monospace; font-weight: 600;">${tx.quantity}</td>
                                            <td style="padding: 9px 12px; text-align: right; font-family: monospace; color: var(--text-secondary);">₹${formatCurrency(tx.buy_price)}</td>
                                            <td style="padding: 9px 12px; text-align: right; font-family: monospace; font-weight: 600; color: var(--text-primary);">₹${formatCurrency(tx.price)}</td>
                                            <td style="padding: 9px 12px; text-align: right; font-family: monospace; font-weight: 700; color: #3b82f6;">₹${formatCurrency(tx.amount)}</td>
                                            <td style="padding: 9px 12px; text-align: right; font-family: monospace; font-weight: 700; color: ${txPos ? '#10b981' : '#ef4444'};">
                                                ${txPos ? '+' : ''}₹${formatCurrency(txPnl)} (${txPos ? '+' : ''}${Number(tx.pnl_percent || 0).toFixed(2)}%)
                                            </td>
                                            <td style="padding: 9px 12px; text-align: right; font-family: monospace; color: var(--text-secondary);">₹${formatCurrency(tx.fee || 0)}</td>
                                            <td style="padding: 9px 12px; font-size: 11.5px; color: var(--text-secondary);">${escapeHtml(tx.comments || tx.notes || '—')}</td>
                                        </tr>
                                    `;
                                }).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
            `;
        } else {
            html += `
            <!-- Comparison & Changes Box -->
            <div class="msc-changes-grid">
                <div class="msc-change-card added">
                    <div class="msc-change-header">
                        <span class="msc-change-title" style="color: #10b981;">➕ Added Stocks</span>
                        <span class="msc-change-count" style="color: #10b981;">${added.length}</span>
                    </div>
                    <div class="msc-change-chips">
                        ${added.length === 0 ? '<span style="font-size: 12px; color: var(--text-secondary);">None</span>' : added.map(s => `<span class="msc-stock-chip add">${escapeHtml(typeof s === 'object' ? s.symbol : s)}</span>`).join('')}
                    </div>
                </div>
                <div class="msc-change-card removed">
                    <div class="msc-change-header">
                        <span class="msc-change-title" style="color: #ef4444;">➖ Removed / Exited</span>
                        <span class="msc-change-count" style="color: #ef4444;">${removed.length}</span>
                    </div>
                    <div class="msc-change-chips">
                        ${removed.length === 0 ? '<span style="font-size: 12px; color: var(--text-secondary);">None</span>' : removed.map(s => `<span class="msc-stock-chip rem">${escapeHtml(typeof s === 'object' ? s.symbol : s)}</span>`).join('')}
                    </div>
                </div>
                <div class="msc-change-card retained">
                    <div class="msc-change-header">
                        <span class="msc-change-title" style="color: #3b82f6; display: flex; align-items: center; gap: 5px;">
                            ${getRebalanceIconSVG(13, 2.3)} Retained Stocks
                        </span>
                        <span class="msc-change-count" style="color: #3b82f6;">${retained.length}</span>
                    </div>
                    <div class="msc-change-chips">
                        ${retained.length === 0 ? '<span style="font-size: 12px; color: var(--text-secondary);">None</span>' : retained.map(s => `<span class="msc-stock-chip ret">${escapeHtml(typeof s === 'object' ? s.symbol : s)}</span>`).join('')}
                    </div>
                </div>
            </div>

            <!-- Ranked Stocks Formula Evaluation Table -->
            <div class="msc-card-section" style="background: var(--bg-card); border: 1px solid var(--border-color); border-radius: 8px; padding: 18px; margin-bottom: 22px;">
                <div class="msc-section-header msc-ranked-header" style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; flex-wrap: wrap; gap: 8px;">
                    <div>
                        <h4 style="margin: 0; font-size: 14.5px; font-weight: 700; color: var(--text-primary); display: flex; align-items: center; gap: 6px;">
                            <span>🏆</span> <span>Ranked Stocks by Momentum Formula (Limit: Exit Ranking + 15)</span>
                        </h4>
                        <div style="font-size: 11.5px; color: var(--text-secondary); margin-top: 3px;">
                            <span style="display: inline-block; width: 10px; height: 10px; background: #10b981; border-radius: 2px; margin-right: 3px; vertical-align: middle;"></span> Green: Top ${currentStrategy.no_of_stocks} picks &nbsp;|&nbsp;
                            <span style="display: inline-block; width: 10px; height: 10px; background: #ca8a04; border-radius: 2px; margin-right: 3px; vertical-align: middle;"></span> Dark Yellow: Exit Regime (Rank &le; ${currentStrategy.exit_regime_ranking}) &nbsp;|&nbsp;
                            Showing top ${rankedStocks.length} stocks
                        </div>
                    </div>
                    <div style="display: inline-flex; align-items: center; gap: 6px; background: rgba(59, 130, 246, 0.08); border: 1px solid rgba(59, 130, 246, 0.3); border-radius: 6px; padding: 2px 4px;">
                        <select id="mscRankedExportScope" ${isDownloadingRankedExcel ? 'disabled' : ''} style="font-size: 11px; font-weight: 700; background: var(--bg-card); color: #3b82f6; border: 1px solid rgba(59, 130, 246, 0.4); border-radius: 4px; padding: 3px 6px; cursor: pointer; outline: none;" title="Choose whether to download the Current run or All runs as separate tabs">
                            <option value="current" selected>Current</option>
                            <option value="all">All</option>
                        </select>
                        <button type="button" id="mscDownloadRankedExcelBtn" class="btn-secondary msc-header-btn" onclick="downloadAllRankedStocksExcel(this)" ${isDownloadingRankedExcel ? 'disabled' : ''} style="display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; padding: 5px 12px; font-weight: 600; border-radius: 4px; background: #3b82f6; color: #ffffff; border: none; cursor: pointer; transition: all 0.15s ease;" title="Download Excel covering ranked stocks (.xlsx)">
                            ${isDownloadingRankedExcel
                                ? '<span class="msc-btn-spinner" aria-hidden="true"></span><span>Downloading...</span>'
                                : '<span>📥</span> <span>Download Ranked Stocks (.xlsx)</span>'}
                        </button>
                    </div>
                </div>

                <div class="msc-table-responsive" style="overflow-x: auto; max-height: 480px;">
                    <table class="msc-indices-table" style="font-size: 12px;">
                        <thead>
                            <tr style="position: sticky; top: 0; z-index: 2; background: var(--bg-subtle);">
                                <th style="width: 50px; text-align: center;">RANK</th>
                                <th style="min-width: 140px;">STOCK</th>
                                <th style="text-align: right; min-width: 85px;">1M RET</th>
                                <th style="text-align: right; min-width: 85px;">2M RET</th>
                                <th style="text-align: right; min-width: 85px;">5M RET</th>
                                <th style="text-align: right; min-width: 85px;">9M RET</th>
                                <th style="text-align: right; min-width: 85px;">1M VOL</th>
                                <th style="text-align: right; min-width: 85px;">3M VOL</th>
                                <th style="text-align: right; min-width: 95px;">TOTAL SCORE</th>
                                <th style="text-align: right; min-width: 95px;">PRICE (₹)</th>
                                <th style="text-align: center; min-width: 110px;">ACTION</th>
                            </tr>
                        </thead>
                        <tbody>
        `;

        if (rankedStocks.length === 0) {
            html += `<tr><td colspan="11" style="text-align: center; padding: 25px; color: var(--text-secondary);">No calculated stock rankings available for this run.</td></tr>`;
        } else {
            rankedStocks.forEach(s => {
                const rank = s.rank || 0;
                let rowClass = '';
                let tierBadge = '';

                if (rank <= currentStrategy.no_of_stocks) {
                    rowClass = 'msc-row-top-selection';
                    tierBadge = `<span class="msc-tier-badge top-pick">Top ${rank}</span>`;
                } else if (rank <= currentStrategy.exit_regime_ranking) {
                    rowClass = 'msc-row-exit-regime';
                    tierBadge = `<span class="msc-tier-badge exit-regime">Exit ${rank}</span>`;
                } else {
                    rowClass = 'msc-row-excluded';
                    tierBadge = `<span class="msc-tier-badge excluded">#${rank}</span>`;
                }

                // Action pill
                let actionPill = '<span class="msc-action-pill none">—</span>';
                if (s.action_label) {
                    const actClass = s.action === 'BUY' ? 'buy' : (s.action === 'SELL' ? 'sell' : (s.action === 'HOLD' ? 'hold' : 'none'));
                    actionPill = `<span class="msc-action-pill ${actClass}">${escapeHtml(s.action_label)}</span>`;
                } else if (s.action === 'BUY') {
                    actionPill = `<span class="msc-action-pill buy">BUY (${s.quantity || 0})</span>`;
                } else if (s.action === 'HOLD') {
                    actionPill = `<span class="msc-action-pill hold">HOLD (${s.quantity || 0})</span>`;
                } else if (s.action === 'SELL') {
                    actionPill = `<span class="msc-action-pill sell">SELL</span>`;
                } else if (s.action === 'SKIPPED') {
                    actionPill = `<span class="msc-action-pill none">SKIPPED</span>`;
                }

                html += `
                    <tr class="${rowClass}">
                        <td style="text-align: center; font-weight: 700;">
                            ${tierBadge}
                        </td>
                        <td>
                            <strong style="color: var(--text-primary); cursor: pointer;" onclick="if(typeof openInHouseChart==='function') openInHouseChart('${escapeHtml(s.symbol)}');" title="Open chart">
                                ${escapeHtml(s.symbol)}
                            </strong>
                            ${s.date_added ? `<div style="font-size: 10px; color: var(--text-secondary);">Added: ${escapeHtml(s.date_added)}</div>` : ''}
                        </td>
                        <td style="text-align: right; font-family: monospace; ${colorForNum(s.ret_1m)}">${formatPercent(s.ret_1m)}</td>
                        <td style="text-align: right; font-family: monospace; ${colorForNum(s.ret_2m)}">${formatPercent(s.ret_2m)}</td>
                        <td style="text-align: right; font-family: monospace; ${colorForNum(s.ret_5m)}">${formatPercent(s.ret_5m)}</td>
                        <td style="text-align: right; font-family: monospace; ${colorForNum(s.ret_9m)}">${formatPercent(s.ret_9m)}</td>
                        <td style="text-align: right; font-family: monospace; color: var(--text-secondary);">${formatPercent(s.vol_1m, false)}</td>
                        <td style="text-align: right; font-family: monospace; color: var(--text-secondary);">${formatPercent(s.vol_3m, false)}</td>
                        <td style="text-align: right; font-family: monospace; font-weight: 700; color: #10b981; font-size: 12.5px;">
                            ${s.total_score != null ? Number(s.total_score).toFixed(4) : '—'}
                        </td>
                        <td style="text-align: right; font-family: monospace; font-weight: 600;">
                            ₹${s.price != null ? formatCurrency(s.price) : '—'}
                        </td>
                        <td style="text-align: center;">
                            ${actionPill}
                        </td>
                    </tr>
                `;
            });
        }

        html += `
                        </tbody>
                    </table>
                </div>
            </div>
        `;
        }

        html += `
            <!-- Current Portfolio Holdings Snapshot Table -->
            <div class="msc-card-section" style="background: var(--bg-card); border: 1px solid var(--border-color); border-radius: 8px; padding: 18px; margin-bottom: 22px;">
                <div class="msc-section-header msc-holdings-header" style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; flex-wrap: wrap; gap: 8px;">
                    <h4 style="margin: 0; font-size: 14.5px; font-weight: 700; color: var(--text-primary); display: flex; align-items: center; gap: 6px;">
                        <span>💼</span> <span>Portfolio Holdings Snapshot (${holdings.length} stocks)</span>
                    </h4>
                    <div class="msc-holdings-header-actions" style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                        <button type="button" class="btn-secondary msc-header-btn" onclick="openPerformanceGraphModal()" style="display: inline-flex; align-items: center; gap: 6px; font-size: 12px; padding: 6px 14px; font-weight: 600; border-radius: 6px; background: rgba(59, 130, 246, 0.12); color: #3b82f6; border: 1px solid rgba(59, 130, 246, 0.35); cursor: pointer; transition: all 0.15s ease;" onmouseover="this.style.background='rgba(59, 130, 246, 0.22)'" onmouseout="this.style.background='rgba(59, 130, 246, 0.12)'" title="View historical performance line graph of invested capital vs portfolio value with drawdowns and momentum KPIs">
                            <span>📈</span> <span>Performance Graph</span>
                        </button>
                        <button type="button" class="btn-secondary msc-header-btn" onclick="openConsolidatedStocksModal()" style="display: inline-flex; align-items: center; gap: 6px; font-size: 12px; padding: 6px 14px; font-weight: 600; border-radius: 6px; background: rgba(16, 185, 129, 0.12); color: #10b981; border: 1px solid rgba(16, 185, 129, 0.35); cursor: pointer; transition: all 0.15s ease;" onmouseover="this.style.background='rgba(16, 185, 129, 0.22)'" onmouseout="this.style.background='rgba(16, 185, 129, 0.12)'" title="View all participated stocks history with holding durations and consolidated P&amp;L">
                            <span>📊</span> <span>Consolidated Stocks</span>
                        </button>
                    </div>
                </div>
                <div class="msc-table-responsive" style="overflow-x: auto;">
                    <table class="msc-indices-table" style="font-size: 12px;">
                        <thead>
                            <tr style="background: var(--bg-subtle);">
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
            html += `<tr><td colspan="10" style="text-align: center; padding: 20px; color: var(--text-secondary);">No active stock holdings in this snapshot.</td></tr>`;
        } else {
            holdings.forEach((h, idx) => {
                const pnl = Number(h.pnl || 0);
                const pnlPct = Number(h.pnl_percent || 0);
                const pnlColor = pnl >= 0 ? '#10b981' : '#ef4444';
                const capBase = Number(portfolio.total_capital != null ? portfolio.total_capital : (portfolio.invested_value || (currentStrategy && currentStrategy.amount_to_invest) || 1));
                const weightDisplay = h.weight_percent != null
                    ? `${Number(h.weight_percent).toFixed(1)}%`
                    : (capBase > 0 ? `${((h.invested / capBase) * 100).toFixed(1)}%` : '—');

                html += `
                    <tr>
                        <td style="color: var(--text-secondary);">${idx + 1}</td>
                        <td>
                            <strong style="color: var(--text-primary); cursor: pointer;" onclick="if(typeof openInHouseChart==='function') openInHouseChart('${escapeHtml(h.symbol)}');">
                                ${escapeHtml(h.symbol)}
                            </strong>
                        </td>
                        <td style="text-align: right; font-family: monospace; font-weight: 600;">${h.quantity}</td>
                        <td style="text-align: right; font-family: monospace;">₹${formatCurrency(h.buy_price)}</td>
                        <td style="text-align: right; font-family: monospace; font-weight: 600;">₹${formatCurrency(h.current_price)}</td>
                        <td style="text-align: right; font-family: monospace;">₹${formatCurrency(h.invested)}</td>
                        <td style="text-align: right; font-family: monospace; font-weight: 700; color: var(--text-primary);">₹${formatCurrency(h.current_value)}</td>
                        <td style="text-align: right; font-family: monospace; font-weight: 600; color: #3b82f6;">${weightDisplay}</td>
                        <td style="text-align: right; font-family: monospace; font-weight: 600; color: ${pnlColor};">
                            ${formatSignedCurrency(pnl, true)}
                        </td>
                        <td style="text-align: right; font-family: monospace; font-weight: 600; color: ${pnlColor};">
                            ${formatPercent(pnlPct, true)}
                        </td>
                    </tr>
                `;
            });
        }

        html += `
                        </tbody>
                    </table>
                </div>
            </div>
        `;

        // In every rebalancing after Portfolio Holdings Snapshot: show Exited Stocks Details
        if (!isInit && !isWithdrawal) {
            let exitedStocks = run.exited_stocks || portfolio.exited_stocks || (changes && changes.exited_stocks) || [];

            // Fallback derivation for any previous runs
            if ((!exitedStocks || exitedStocks.length === 0) && removed && removed.length > 0) {
                const prevHoldings = (currentStrategy.runs && selectedRunIndex > 0)
                    ? (currentStrategy.runs[selectedRunIndex - 1]?.portfolio_snapshot?.holdings || [])
                    : [];
                const prevMap = {};
                prevHoldings.forEach(h => { prevMap[h.symbol] = h; });
                const rankMap = {};
                (run.ranked_stocks || []).forEach(s => { rankMap[s.symbol] = s; });

                exitedStocks = removed.map(sym => {
                    const h = prevMap[sym] || {};
                    const stk = rankMap[sym] || {};
                    const qty = Number(h.quantity || 0);
                    const avgPrice = Number(h.buy_price || 0);
                    const exitPrice = Number(stk.price || h.current_price || avgPrice);
                    const invested = qty * avgPrice;
                    const exitVal = qty * exitPrice;
                    const pnl = exitVal - invested;
                    const pnlPct = avgPrice > 0 ? ((exitPrice - avgPrice) / avgPrice) * 100 : 0;
                    return {
                        symbol: sym,
                        quantity: qty,
                        average_price: avgPrice,
                        exit_price: exitPrice,
                        invested: invested,
                        exit_value: exitVal,
                        pnl: pnl,
                        pnl_percent: pnlPct
                    };
                });
            }

            const totalExitedPnl = (exitedStocks || []).reduce((sum, s) => sum + (Number(s.pnl) || 0), 0);
            const totalExitedInvested = (exitedStocks || []).reduce((sum, s) => sum + (Number(s.invested) || 0), 0);
            const totalExitedPnlPct = totalExitedInvested > 0 ? (totalExitedPnl / totalExitedInvested) * 100 : 0;
            const totalPnlColor = totalExitedPnl >= 0 ? '#10b981' : '#ef4444';

            html += `
                <!-- Exited Stocks Details Table -->
                <div class="msc-card-section" style="background: var(--bg-card); border: 1px solid var(--border-color); border-radius: 8px; padding: 18px; margin-bottom: 22px;">
                    <div class="msc-section-header" style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; flex-wrap: wrap; gap: 8px;">
                        <h4 style="margin: 0; font-size: 14.5px; font-weight: 700; color: var(--text-primary); display: flex; align-items: center; gap: 6px;">
                            <span style="color: #ef4444;">🚪</span> <span>Exited Stocks (${(exitedStocks || []).length} ${(exitedStocks || []).length === 1 ? 'stock' : 'stocks'})</span>
                        </h4>
                        ${(exitedStocks && exitedStocks.length > 0) ? `
                            <div style="font-size: 12.5px; font-family: monospace;">
                                <span style="color: var(--text-secondary);">Total Exited P&amp;L:</span>
                                <strong style="color: ${totalPnlColor}; font-weight: 700; margin-left: 4px;">
                                    ${formatSignedCurrency(totalExitedPnl, true)} (${formatPercent(totalExitedPnlPct, true)})
                                </strong>
                            </div>
                        ` : ''}
                    </div>
                    <div class="msc-table-responsive" style="overflow-x: auto;">
                        <table class="msc-indices-table" style="font-size: 12px;">
                            <thead>
                                <tr style="background: var(--bg-subtle);">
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

            if (!exitedStocks || exitedStocks.length === 0) {
                html += `
                    <tr>
                        <td colspan="7" style="text-align: center; padding: 22px; color: var(--text-secondary);">
                            No stocks exited during this rebalancing (all constituent holdings remained within the exit regime rank).
                        </td>
                    </tr>
                `;
            } else {
                exitedStocks.forEach((s, idx) => {
                    const pnl = Number(s.pnl || 0);
                    const pnlPct = Number(s.pnl_percent || 0);
                    const pnlColor = pnl >= 0 ? '#10b981' : '#ef4444';

                    html += `
                        <tr>
                            <td style="color: var(--text-secondary); font-weight: 500;">${idx + 1}</td>
                            <td>
                                <strong style="color: var(--text-primary); cursor: pointer;" onclick="if(typeof openInHouseChart==='function') openInHouseChart('${escapeHtml(s.symbol)}');" title="Open chart for ${escapeHtml(s.symbol)}">
                                    ${escapeHtml(s.symbol)}
                                </strong>
                            </td>
                            <td style="text-align: right; font-family: monospace; font-weight: 600;">${s.quantity}</td>
                            <td style="text-align: right; font-family: monospace;">₹${formatCurrency(s.average_price)}</td>
                            <td style="text-align: right; font-family: monospace; font-weight: 600;">₹${formatCurrency(s.exit_price)}</td>
                            <td style="text-align: right; font-family: monospace; font-weight: 700; color: ${pnlColor};">
                                ${formatSignedCurrency(pnl, true)}
                            </td>
                            <td style="text-align: right; font-family: monospace; font-weight: 700; color: ${pnlColor};">
                                ${formatPercent(pnlPct, true)}
                            </td>
                        </tr>
                    `;
                });
            }

            html += `
                            </tbody>
                        </table>
                    </div>
                </div>
            `;
        }

        if (run.tax_summary) {
            const ts = run.tax_summary;
            if (ts.skipped) {
                html += `
                    <div class="msc-card-section" style="background: var(--bg-card); border: 1px solid rgba(148, 163, 184, 0.35); border-radius: 8px; padding: 14px 18px; margin-bottom: 18px;">
                        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
                            <div style="font-size: 13.5px; font-weight: 700; color: #94a3b8;">🧾 Equity Tax Skipped (${escapeHtml(ts.fy || '')})</div>
                            <button type="button" class="btn-secondary" onclick="openTaxLogsModal()" style="font-size: 11.5px; padding: 4px 10px;">View Tax Logs &amp; Slabs</button>
                        </div>
                        <div style="font-size: 12px; color: var(--text-secondary); margin-top: 6px;">${escapeHtml(ts.notes || 'Tax calculation skipped for this rebalance.')}</div>
                    </div>
                `;
            } else {
                const fa = ts.fy_assessment;
                const cfTotal = Number(ts.carry_forward_stcl || 0) + Number(ts.carry_forward_ltcl || 0);
                html += `
                    <div class="msc-card-section" style="background: var(--bg-card); border: 1px solid rgba(245, 158, 11, 0.35); border-radius: 8px; padding: 16px 18px; margin-bottom: 18px;">
                        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; flex-wrap: wrap; gap: 8px;">
                            <h4 style="margin: 0; font-size: 14.5px; font-weight: 700; color: #f59e0b; display: flex; align-items: center; gap: 6px;">
                                <span>🧾</span> <span>Equity Tax Summary &bull; FY ${escapeHtml(ts.fy || '—')}</span>
                            </h4>
                            <button type="button" class="btn-secondary" onclick="openTaxLogsModal()" style="font-size: 11.5px; padding: 4px 10px; border-radius: 6px;">View Full Tax Logs &amp; Slabs</button>
                        </div>
                        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; font-size: 12px;">
                            ${fa ? `
                                <div style="background: var(--bg-subtle); padding: 8px 10px; border-radius: 6px; border: 1px solid var(--border-color);">
                                    <div style="font-size: 10.5px; color: var(--text-secondary);">FY Realized P&amp;L</div>
                                    <div style="font-weight: 700; font-family: monospace; color: ${Number(fa.total_realized_pnl || 0) >= 0 ? '#10b981' : '#ef4444'};">${formatSignedCurrency(fa.total_realized_pnl || 0, true)}</div>
                                    <div style="font-size: 10px; color: var(--text-secondary);">ST: ${formatSignedCurrency(fa.stcg_net || 0, true)} &bull; LT: ${formatSignedCurrency(fa.ltcg_net || 0, true)}</div>
                                </div>
                                <div style="background: var(--bg-subtle); padding: 8px 10px; border-radius: 6px; border: 1px solid var(--border-color);">
                                    <div style="font-size: 10.5px; color: var(--text-secondary);">FY Tax Assessed</div>
                                    <div style="font-weight: 700; font-family: monospace; color: #f59e0b;">₹${formatCurrency(fa.total_tax_assessed || 0)}</div>
                                    <div style="font-size: 10px; color: var(--text-secondary);">Exemp: ₹${formatCurrency(fa.ltcg_exemption_applied || 0)} &bull; Cess: ₹${formatCurrency(fa.cess_amount || 0)}</div>
                                </div>
                            ` : ''}
                            <div style="background: var(--bg-subtle); padding: 8px 10px; border-radius: 6px; border: 1px solid var(--border-color);">
                                <div style="font-size: 10.5px; color: var(--text-secondary);">Deducted This Rebalance</div>
                                <div style="font-weight: 700; font-family: monospace; color: #ef4444;">-₹${formatCurrency(ts.tax_deducted_this_run || 0)}</div>
                                <div style="font-size: 10px; color: var(--text-secondary);">Reinv: ₹${formatCurrency(ts.reinvestment_before_tax || 0)} → ₹${formatCurrency(ts.reinvestment_after_tax || 0)}</div>
                            </div>
                            <div style="background: var(--bg-subtle); padding: 8px 10px; border-radius: 6px; border: 1px solid var(--border-color);">
                                <div style="font-size: 10.5px; color: var(--text-secondary);">Pending Tax (Next Months)</div>
                                <div style="font-weight: 700; font-family: monospace; color: ${Number(ts.pending_tax_after || 0) > 0 ? '#ef4444' : '#10b981'};">₹${formatCurrency(ts.pending_tax_after || 0)}</div>
                                <div style="font-size: 10px; color: var(--text-secondary);">CF Loss Out: ₹${formatCurrency(cfTotal)}</div>
                            </div>
                        </div>
                    </div>
                `;
            }
        }

        if (!capitalLogsSectionState || capitalLogsSectionState.strategyId !== currentStrategy.id) {
            resetCapitalLogsState(currentStrategy.id);
        }
        const isLogsExpanded = Boolean(capitalLogsSectionState.expanded);

        html += `
            <!-- Capital & Wallet Audit Logs (Collapsed on default; API fetched on expand) -->
            <div class="msc-card-section" style="background: var(--bg-card); border: 1px solid var(--border-color); border-radius: 8px; padding: 14px 18px;">
                <div class="msc-section-header msc-capital-logs-header" onclick="toggleCapitalLogsAccordion()" style="display: flex; justify-content: space-between; align-items: center; margin-bottom: ${isLogsExpanded ? '12px' : '0'}; flex-wrap: wrap; gap: 8px; cursor: pointer; user-select: none;">
                    <h4 style="margin: 0; font-size: 14.5px; font-weight: 700; color: var(--text-primary); display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                        <span id="sd-capital-logs-chevron" style="font-size: 11px; color: var(--text-secondary); display: inline-block; width: 12px; transition: transform 0.15s ease;">${isLogsExpanded ? '▼' : '▶'}</span>
                        <span>📜</span>
                        <span>Capital &amp; Wallet Activity Logs</span>
                        <span id="sd-capital-logs-status-badge" style="font-size: 11px; font-weight: 600; color: var(--text-secondary); background: var(--bg-subtle); border: 1px solid var(--border-color); padding: 1px 8px; border-radius: 10px;">
                            ${escapeHtml(getCapitalLogsBadgeText())}
                        </span>
                    </h4>
                    <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;" onclick="event.stopPropagation();">
                        <button type="button" class="btn-sm btn-secondary msc-header-btn" onclick="openTaxLogsModal()" style="padding: 5px 12px; font-size: 12px; display: inline-flex; align-items: center; gap: 6px; border-radius: 6px; font-weight: 600; cursor: pointer; border: 1px solid rgba(245, 158, 11, 0.35); background: rgba(245, 158, 11, 0.1); color: #f59e0b;" title="View FY P&L tax logs, carried-forward losses, and tax slabs">
                            <span>🧾</span> <span>Tax Logs &amp; Slabs</span>
                        </button>
                        <button type="button" class="btn-sm btn-secondary msc-header-btn" onclick="openLogTransactionsModal()" style="padding: 5px 12px; font-size: 12px; display: inline-flex; align-items: center; gap: 6px; border-radius: 6px; font-weight: 600; cursor: pointer; border: 1px solid var(--border-color); background: var(--bg-card); color: var(--text-primary);" title="View all stock buy and sell execution details">
                            <span>📋</span> <span>Transactions</span>
                        </button>
                    </div>
                </div>
                <div id="sd-capital-logs-body" style="display: ${isLogsExpanded ? 'block' : 'none'};">
                    ${isLogsExpanded ? renderCapitalLogsBodyHtml(capitalLogsSectionState) : ''}
                </div>
            </div>
        `;

        container.innerHTML = html;
    }

    function getCapitalLogsBadgeText() {
        if (!capitalLogsSectionState || capitalLogsSectionState.strategyId !== currentStrategy?.id) {
            return 'Collapsed · Click to load';
        }
        if (capitalLogsSectionState.loading) return 'Loading...';
        if (capitalLogsSectionState.error) return 'Failed to load';
        if (capitalLogsSectionState.loaded) {
            const cnt = (capitalLogsSectionState.logs || []).length;
            return `${cnt} ${cnt === 1 ? 'log' : 'logs'}`;
        }
        return 'Collapsed · Click to load';
    }

    function renderCapitalLogsBodyHtml(state) {
        if (state.loading) {
            return `
                <div style="text-align: center; padding: 22px; color: var(--text-secondary); font-size: 12.5px;">
                    <span class="spinning" style="display: inline-block; margin-right: 6px;">⏳</span>
                    Loading Capital &amp; Wallet Activity Logs...
                </div>
            `;
        }
        if (state.error) {
            return `
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 14px 16px; border-radius: 6px; background: rgba(239, 68, 68, 0.1); border: 1px solid rgba(239, 68, 68, 0.3); color: #ef4444; font-size: 12px;">
                    <span>Failed to load capital logs: ${escapeHtml(state.error)}</span>
                    <button type="button" class="btn-secondary" onclick="event.stopPropagation(); retryLoadCapitalLogs()" style="font-size: 11.5px; padding: 4px 10px;">Retry</button>
                </div>
            `;
        }
        const capitalLogs = Array.isArray(state.logs) ? state.logs : [];
        let rowsHtml = '';
        if (capitalLogs.length === 0) {
            rowsHtml = `<tr><td colspan="6" style="text-align: center; padding: 20px; color: var(--text-secondary);">No capital logs recorded.</td></tr>`;
        } else {
            rowsHtml = capitalLogs.slice().reverse().map(log => {
                const logType = String(log.type || 'LOG');
                let badgeBg = 'var(--bg-subtle)';
                let badgeBorder = 'var(--border-color)';
                let badgeColor = 'var(--text-primary)';
                if (logType === 'WITHDRAWAL_TO_WALLET') {
                    badgeBg = 'rgba(16, 185, 129, 0.14)';
                    badgeBorder = 'rgba(16, 185, 129, 0.35)';
                    badgeColor = '#10b981';
                } else if (logType === 'WITHDRAWAL_OUT_OF_WALLET' || logType === 'WITHDRAWAL') {
                    badgeBg = 'rgba(245, 158, 11, 0.14)';
                    badgeBorder = 'rgba(245, 158, 11, 0.35)';
                    badgeColor = '#f59e0b';
                } else if (logType === 'FY_TAX_ASSESSED') {
                    badgeBg = 'rgba(59, 130, 246, 0.14)';
                    badgeBorder = 'rgba(59, 130, 246, 0.35)';
                    badgeColor = '#3b82f6';
                } else if (logType === 'TAX_DEDUCTED') {
                    badgeBg = 'rgba(239, 68, 68, 0.14)';
                    badgeBorder = 'rgba(239, 68, 68, 0.35)';
                    badgeColor = '#ef4444';
                } else if (logType === 'TAX_SKIPPED') {
                    badgeBg = 'rgba(148, 163, 184, 0.14)';
                    badgeBorder = 'rgba(148, 163, 184, 0.35)';
                    badgeColor = '#94a3b8';
                }
                const rawLogAmt = Number(log.amount || 0);
                const logAmtDisplay = rawLogAmt < 0 ? `-₹${formatCurrency(Math.abs(rawLogAmt))}` : `₹${formatCurrency(rawLogAmt)}`;
                const logAmtColor = rawLogAmt < 0 ? '#ef4444' : 'var(--text-primary)';
                const logDateStr = log.withdrawal_date ? `${formatDateDisplay(log.withdrawal_date)} · ` : '';
                return `
                    <tr>
                        <td style="font-size: 11.5px; color: var(--text-secondary);">${logDateStr}${formatDateTimeDisplay(log.timestamp)}</td>
                        <td>
                            <span class="badge" style="background: ${badgeBg}; border: 1px solid ${badgeBorder}; color: ${badgeColor}; font-size: 10.5px; padding: 2px 6px;">
                                ${escapeHtml(logType)}
                            </span>
                        </td>
                        <td style="text-align: right; font-family: monospace; color: ${logAmtColor};">${logAmtDisplay}</td>
                        <td style="text-align: right; font-family: monospace; color: var(--text-secondary);">₹${formatCurrency(log.fees || 0)}</td>
                        <td style="text-align: right; font-family: monospace; font-weight: 600; color: #10b981;">₹${formatCurrency(log.wallet_after || 0)}</td>
                        <td style="font-size: 12px; color: var(--text-secondary);">${escapeHtml(log.notes || '—')}</td>
                    </tr>
                `;
            }).join('');
        }

        return `
            <div class="msc-table-responsive" style="overflow-x: auto; max-height: 240px;">
                <table class="msc-indices-table" style="font-size: 12px;">
                    <thead>
                        <tr style="position: sticky; top: 0; z-index: 2; background: var(--bg-subtle);">
                            <th style="min-width: 130px;">DATE / TIME</th>
                            <th style="min-width: 140px;">EVENT TYPE</th>
                            <th style="text-align: right; min-width: 100px;">AMOUNT / STEP-UP</th>
                            <th style="text-align: right; min-width: 90px;">FEES (0.10%)</th>
                            <th style="text-align: right; min-width: 100px;">WALLET AFTER</th>
                            <th style="min-width: 250px;">NOTES</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${rowsHtml}
                    </tbody>
                </table>
            </div>
        `;
    }

    function refreshCapitalLogsContainerDom() {
        const bodyEl = document.getElementById('sd-capital-logs-body');
        const chevronEl = document.getElementById('sd-capital-logs-chevron');
        const badgeEl = document.getElementById('sd-capital-logs-status-badge');
        const headerEl = document.querySelector('.msc-capital-logs-header');
        const expanded = Boolean(capitalLogsSectionState.expanded);

        if (chevronEl) chevronEl.innerText = expanded ? '▼' : '▶';
        if (headerEl) headerEl.style.marginBottom = expanded ? '12px' : '0';
        if (badgeEl) badgeEl.innerText = getCapitalLogsBadgeText();
        if (bodyEl) {
            bodyEl.style.display = expanded ? 'block' : 'none';
            if (expanded) {
                bodyEl.innerHTML = renderCapitalLogsBodyHtml(capitalLogsSectionState);
            }
        }
    }

    async function loadStrategyCapitalLogs(forceReload = false) {
        if (!currentStrategy || !currentStrategy.id) return;
        const stratId = currentStrategy.id;
        if (capitalLogsSectionState.loading) return;
        if (capitalLogsSectionState.loaded && !forceReload && capitalLogsSectionState.strategyId === stratId) {
            refreshCapitalLogsContainerDom();
            return;
        }

        capitalLogsSectionState.strategyId = stratId;
        capitalLogsSectionState.loading = true;
        capitalLogsSectionState.error = null;
        refreshCapitalLogsContainerDom();

        try {
            const data = await safeFetchJson(`/api/momentum-smallcases/strategies/${encodeURIComponent(stratId)}/capital-logs`);
            if (!data || !data.success) {
                throw new Error((data && data.error) || 'Failed to load capital logs');
            }
            if (capitalLogsSectionState.strategyId !== stratId) return;
            const logs = Array.isArray(data.capital_logs) ? data.capital_logs : [];
            capitalLogsSectionState.logs = logs;
            capitalLogsSectionState.loaded = true;
            if (currentStrategy && currentStrategy.id === stratId) {
                currentStrategy.capital_logs = logs;
            }
        } catch (err) {
            if (capitalLogsSectionState.strategyId !== stratId) return;
            capitalLogsSectionState.error = err.message || 'Network error';
        } finally {
            if (capitalLogsSectionState.strategyId === stratId) {
                capitalLogsSectionState.loading = false;
                refreshCapitalLogsContainerDom();
            }
        }
    }

    function toggleCapitalLogsAccordion() {
        if (!currentStrategy || !currentStrategy.id) return;
        if (capitalLogsSectionState.strategyId !== currentStrategy.id) {
            resetCapitalLogsState(currentStrategy.id);
        }
        capitalLogsSectionState.expanded = !capitalLogsSectionState.expanded;
        refreshCapitalLogsContainerDom();
        if (capitalLogsSectionState.expanded && !capitalLogsSectionState.loaded && !capitalLogsSectionState.loading) {
            loadStrategyCapitalLogs(false);
        }
    }

    function retryLoadCapitalLogs() {
        if (!currentStrategy || !currentStrategy.id) return;
        capitalLogsSectionState.expanded = true;
        loadStrategyCapitalLogs(true);
    }

    function colorForNum(val) {
        if (val == null) return 'color: var(--text-secondary);';
        const num = Number(val);
        if (num > 0) return 'color: #10b981; font-weight: 600;';
        if (num < 0) return 'color: #ef4444; font-weight: 600;';
        return 'color: var(--text-secondary);';
    }

    // =========================================================================
    // 4. EXECUTION ACTIONS: RUN INIT & RUN REBALANCE
    // =========================================================================
    async function runStrategyInit(strategyId) {
        if (!confirm('Run initial momentum calculation and allocate equal capital across top stocks?')) {
            return;
        }

        alertToast('Executing Init... Fetching quotes & computing momentum metrics', 'info');
        showSmallcaseGlobalLoader({
            title: 'Executing Initial Portfolio Allocation...',
            badge: 'Momentum Engine',
            subtitle: 'Fetching historical quotes, evaluating 1M, 2M, 5M, 9M returns & volatilities, and executing equal-weight allocation...'
        });

        try {
            const data = await safeFetchJson(`/api/momentum-smallcases/strategies/${encodeURIComponent(strategyId)}/run-init`, {
                method: 'POST'
            });

            if (!data.success) {
                alertToast(data.error || 'Failed to execute Init', 'error');
                return;
            }

            if (data.async && data.job_id) {
                await pollJobUntilComplete(data.job_id, 'Executing Initial Allocation...', strategyId, 1);
            }

            alertToast('Init execution completed successfully!', 'success');
            await openStrategyDetailView(strategyId);
            await loadStrategiesList();
        } catch (err) {
            console.error('Error running Init:', err);
            alertToast('Init execution failed: ' + err.message, 'error');
        } finally {
            hideSmallcaseGlobalLoader();
        }
    }

    function getPreviousRebalanceStepup(strategy) {
        if (!strategy) return null;
        const runs = strategy.runs || [];
        const rebalRuns = runs.filter(r => r && r.run_type === 'REBALANCE');
        if (rebalRuns.length === 0) {
            if (strategy.last_stepup_amount !== undefined && strategy.last_stepup_amount !== null) {
                return Number(strategy.last_stepup_amount);
            }
            // Only Init has been executed (or no runs), so return null (show empty)
            return null;
        }
        // Get step-up amount from the most recent executed rebalance run
        const lastRebal = rebalRuns[rebalRuns.length - 1];
        if (lastRebal.stepup_amount !== undefined && lastRebal.stepup_amount !== null) {
            return Number(lastRebal.stepup_amount);
        }
        if (lastRebal.portfolio_snapshot && lastRebal.portfolio_snapshot.stepup_amount !== undefined && lastRebal.portfolio_snapshot.stepup_amount !== null) {
            return Number(lastRebal.portfolio_snapshot.stepup_amount);
        }
        const logs = strategy.capital_logs || [];
        for (let i = logs.length - 1; i >= 0; i--) {
            const l = logs[i];
            if (l.type === 'REBALANCE_EXECUTED' || l.type === 'STEPUP_DEPOSIT') {
                if (l.amount !== undefined && l.amount !== null) return Number(l.amount);
            }
        }
        if (strategy.last_stepup_amount !== undefined && strategy.last_stepup_amount !== null) {
            return Number(strategy.last_stepup_amount);
        }
        return null;
    }

    function openRunRebalanceModal() {
        if (!currentStrategy) return;
        ensureModalsAttachedToBody();

        const nextRebalStr = (currentStrategy.next_rebalance_date || '').substring(0, 10);
        const todayStr = getTodayISTStr();
        if (nextRebalStr && nextRebalStr > todayStr) {
            alertToast(`Cannot execute rebalance for future date (${formatDateDisplay(nextRebalStr)}). Market data is not available for future dates (today is ${formatDateDisplay(todayStr)}).`, 'error');
            return;
        }

        setSmallcaseModalLoader('runRebalanceModal', false);
        document.getElementById('rebal-modal-strat-name').innerText = currentStrategy.name;
        document.getElementById('rebal-modal-date').innerText = formatDateDisplay(currentStrategy.next_rebalance_date);
        
        // Get step-up amount from previous rebalance time. If only init has run, show empty.
        const prevStepup = getPreviousRebalanceStepup(currentStrategy);
        const stepupInput = document.getElementById('rebalStepupInput');
        if (stepupInput) {
            if (prevStepup !== null && prevStepup > 0) {
                stepupInput.value = prevStepup;
            } else {
                stepupInput.value = '';
            }
        }

        const trimSel = document.getElementById('rebalTrimSelect');
        if (trimSel) {
            trimSel.value = (currentStrategy.trim_existing === false) ? 'no' : 'yes';
        }
        const rebalTaxSel = document.getElementById('rebalApplyTaxSelect');
        if (rebalTaxSel) {
            rebalTaxSel.value = 'default';
        }

        const modal = document.getElementById('runRebalanceModal');
        if (modal) modal.style.display = 'flex';
        setTimeout(() => {
            const input = document.getElementById('rebalStepupInput');
            if (input) input.focus();
        }, 100);
    }

    function closeRunRebalanceModal() {
        setSmallcaseModalLoader('runRebalanceModal', false);
        const modal = document.getElementById('runRebalanceModal');
        if (modal) modal.style.display = 'none';
    }

    async function confirmRunRebalance() {
        if (!currentStrategy || isSubmitting) return;

        const nextRebalStr = (currentStrategy.next_rebalance_date || '').substring(0, 10);
        const todayStr = getTodayISTStr();
        if (nextRebalStr && nextRebalStr > todayStr) {
            alertToast(`Cannot execute rebalance for future date (${formatDateDisplay(nextRebalStr)}). Market data is not available for future dates (today is ${formatDateDisplay(todayStr)}).`, 'error');
            return;
        }

        // Empty string means 0
        const rawStepup = (document.getElementById('rebalStepupInput')?.value || '').trim();
        const stepupVal = rawStepup === '' ? 0 : parseFloat(rawStepup);
        if (isNaN(stepupVal) || stepupVal < 0) {
            alertToast('Step-up amount cannot be negative', 'warning');
            return;
        }

        const trimVal = (document.getElementById('rebalTrimSelect')?.value === 'no') ? false : true;
        const rawTaxOpt = document.getElementById('rebalApplyTaxSelect')?.value || 'default';
        const applyTaxOpt = rawTaxOpt === 'default' ? null : (rawTaxOpt === 'yes');

        const btn = document.getElementById('rebalConfirmSubmitBtn');
        const origText = btn ? btn.innerText : 'Confirm';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<span>⏳</span> Rebalancing...';
        }
        isSubmitting = true;

        // Keep modal open and display brand loader inside it
        setSmallcaseModalLoader('runRebalanceModal', true, {
            title: 'Executing Rebalance...',
            badge: 'Scheduled Rebalance',
            subtitle: 'Re-evaluating momentum universe, liquidating exit stocks, and buying top momentum picks...'
        });

        try {
            const data = await safeFetchJson(`/api/momentum-smallcases/strategies/${encodeURIComponent(currentStrategy.id)}/run-rebalance`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    stepup_amount: stepupVal,
                    trim_existing: trimVal,
                    apply_tax: applyTaxOpt
                })
            });

            if (!data.success) {
                alertToast(data.error || 'Failed to execute rebalance', 'error');
                return;
            }

            if (data.async && data.job_id) {
                const prevRunsLen = Array.isArray(currentStrategy.runs) ? currentStrategy.runs.length : 0;
                await pollJobUntilComplete(data.job_id, 'Executing Rebalance...', currentStrategy.id, prevRunsLen + 1);
            }

            closeRunRebalanceModal();
            alertToast('Rebalance executed successfully!', 'success');
            await openStrategyDetailView(currentStrategy.id);
            await loadStrategiesList();
        } catch (err) {
            console.error('Error running rebalance:', err);
            alertToast('Rebalance failed: ' + err.message, 'error');
        } finally {
            isSubmitting = false;
            setSmallcaseModalLoader('runRebalanceModal', false);
            hideSmallcaseGlobalLoader();
            if (btn) {
                btn.disabled = false;
                btn.innerText = origText;
            }
        }
    }

    // =========================================================================
    // 4B. RUN ALL (INIT + REBALANCES) BATCH ENGINE
    // =========================================================================
    function openRunAllModal(strategyId) {
        ensureModalsAttachedToBody();
        setSmallcaseModalLoader('runAllRebalanceModal', false);
        let strat = currentStrategy;
        if (strategyId) {
            const cached = (strategiesCache || []).find(s => s.id === strategyId);
            if (currentStrategy && currentStrategy.id === strategyId) {
                const curLen = getStrategyRunsCount(currentStrategy);
                const cacheLen = cached ? getStrategyRunsCount(cached) : -1;
                const curHasRuns = Array.isArray(currentStrategy.runs);
                const cacheHasRuns = Boolean(cached && Array.isArray(cached.runs));
                strat = (cacheLen > curLen || (!curHasRuns && cacheHasRuns)) ? cached : currentStrategy;
            } else {
                strat = cached || currentStrategy;
            }
            if (strat) currentStrategy = strat;
        }

        if (!currentStrategy) {
            alertToast('No strategy selected', 'warning');
            return;
        }

        const isDraft = currentStrategy.status === 'DRAFT' || getStrategyRunsCount(currentStrategy) === 0;
        const todayStr = getTodayISTStr();
        const nextRebalStr = (currentStrategy.next_rebalance_date || '').substring(0, 10);
        if (!isDraft && nextRebalStr && nextRebalStr > todayStr) {
            alertToast(`Cannot execute rebalance for future date (${formatDateDisplay(nextRebalStr)}). Smallcase is already up to date up to today (${formatDateDisplay(todayStr)}).`, 'error');
            return;
        }

        const modal = document.getElementById('runAllRebalanceModal');
        const titleEl = document.getElementById('runall-modal-title');
        const descEl = document.getElementById('runall-modal-desc');
        const subdescEl = document.getElementById('runall-modal-subdesc');
        const stepupInput = document.getElementById('runAllStepupInput');
        const cutoffInput = document.getElementById('runAllCutoffDateInput');

        const prevStepup = getPreviousRebalanceStepup(currentStrategy);
        if (stepupInput) {
            if (prevStepup !== null && prevStepup > 0) {
                stepupInput.value = prevStepup;
            } else {
                stepupInput.value = '';
            }
        }
        if (cutoffInput) {
            cutoffInput.value = todayStr;
            cutoffInput.max = todayStr;
        }

        if (isDraft) {
            if (titleEl) titleEl.innerText = `Run All (Init + Rebalances): ${currentStrategy.name}`;
            if (descEl) {
                descEl.innerHTML = `Will first execute <strong>Init</strong> on start date <strong>${formatDateDisplay(currentStrategy.start_date)}</strong>, and then sequentially execute all scheduled monthly rebalances up to the cutoff date.`;
            }
            if (subdescEl) {
                subdescEl.innerText = `Initial capital: ₹${formatCurrency(currentStrategy.amount_to_invest)}. Any step-up specified below will be added on each subsequent rebalance run.`;
            }
        } else {
            if (titleEl) titleEl.innerText = `Run All Rebalances: ${currentStrategy.name}`;
            if (descEl) {
                descEl.innerHTML = `Will iteratively execute all pending scheduled monthly rebalances starting from <strong>${formatDateDisplay(currentStrategy.next_rebalance_date)}</strong> up to the cutoff date.`;
            }
            if (subdescEl) {
                subdescEl.innerText = `Current wallet: ₹${formatCurrency(currentStrategy.current_wallet || 0)}. Any step-up specified below will be added before each rebalance run.`;
            }
        }

        const runAllTrim = document.getElementById('runAllTrimSelect');
        if (runAllTrim) {
            runAllTrim.value = (currentStrategy.trim_existing === false) ? 'no' : 'yes';
        }

        if (modal) modal.style.display = 'flex';
        setTimeout(() => {
            if (stepupInput) stepupInput.focus();
        }, 100);
    }

    function closeRunAllModal() {
        setSmallcaseModalLoader('runAllRebalanceModal', false);
        const modal = document.getElementById('runAllRebalanceModal');
        if (modal) modal.style.display = 'none';
    }

    async function confirmRunAllRebalances() {
        if (!currentStrategy || isSubmitting) return;

        // Consider empty means 0
        const rawStepup = (document.getElementById('runAllStepupInput')?.value || '').trim();
        const stepupVal = rawStepup === '' ? 0 : parseFloat(rawStepup);
        if (isNaN(stepupVal) || stepupVal < 0) {
            alertToast('Step-up amount cannot be negative', 'warning');
            return;
        }

        const trimVal = (document.getElementById('runAllTrimSelect')?.value === 'no') ? false : true;

        const cutoffVal = document.getElementById('runAllCutoffDateInput')?.value || '';
        const todayStr = getTodayISTStr();
        if (cutoffVal && cutoffVal > todayStr) {
            alertToast(`Cannot execute rebalance for future date (${formatDateDisplay(cutoffVal)}). Cutoff date cannot be in the future (today is ${formatDateDisplay(todayStr)}).`, 'error');
            return;
        }

        const effectiveCutoff = cutoffVal || todayStr;
        let isDraft = currentStrategy.status === 'DRAFT' || !currentStrategy.runs || currentStrategy.runs.length === 0;
        const nextRebalStr = (currentStrategy.next_rebalance_date || '').substring(0, 10);
        if (!isDraft && nextRebalStr && nextRebalStr > effectiveCutoff) {
            alertToast(`Cannot execute rebalance for future date (${formatDateDisplay(nextRebalStr)}). Smallcase is already up to date up to ${formatDateDisplay(effectiveCutoff)}.`, 'info');
            return;
        }

        const btn = document.getElementById('runAllConfirmBtn');
        const origHtml = btn ? btn.innerHTML : '⚡ Run All Now';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<span>⏳</span> Executing Runs...';
        }
        isSubmitting = true;

        // Keep modal open and display brand loader inside it
        setSmallcaseModalLoader('runAllRebalanceModal', true, {
            title: 'Starting Rebalance All (One-by-One Engine)...',
            badge: 'Safe Async Sequential Runner',
            subtitle: 'Preparing sequential schedule execution...'
        });

        let initExecuted = false;
        let rebalancesExecuted = 0;
        let strat = currentStrategy;

        try {
            // STEP 1: Execute Init asynchronously if DRAFT (prevents 30s reverse proxy 502 timeouts)
            if (strat.status === 'DRAFT' || !strat.runs || strat.runs.length === 0) {
                const startStr = (strat.start_date || '').substring(0, 10);
                if (startStr > effectiveCutoff) {
                    throw new Error(`Start date (${formatDateDisplay(startStr)}) is after cutoff date (${formatDateDisplay(effectiveCutoff)}). Cannot run Init.`);
                }

                setSmallcaseModalLoader('runAllRebalanceModal', true, {
                    title: 'Executing Initial Portfolio Allocation (Init)...',
                    badge: 'Step 1 of Rebalance All',
                    subtitle: `Allocating initial capital ₹${formatCurrency(strat.amount_to_invest)} on ${formatDateDisplay(strat.start_date)}...`
                });

                const initData = await safeFetchJson(`/api/momentum-smallcases/strategies/${encodeURIComponent(strat.id)}/run-init`, {
                    method: 'POST'
                });

                if (!initData || !initData.success) {
                    throw new Error((initData && initData.error) || 'Failed to execute Init');
                }

                let initResult = initData;
                if (initData.async && initData.job_id) {
                    initResult = await pollJobUntilComplete(initData.job_id, 'Executing Initial Allocation (Init)...', strat.id, 1);
                }

                const updatedInitStrat = await extractOrReloadStrategy(initResult, strat.id);
                if (!updatedInitStrat) {
                    throw new Error('Init completed but could not load updated strategy state.');
                }
                strat = updatedInitStrat;
                currentStrategy = strat;
                initExecuted = true;
            }

            // STEP 2: Sequentially execute pending monthly rebalance schedules via async jobs
            const maxSchedules = 150; // Guard against infinite loop (12+ years)
            let lastProcessedDate = null;

            while (rebalancesExecuted < maxSchedules) {
                const schedRebalStr = (strat.next_rebalance_date || '').substring(0, 10);
                if (!schedRebalStr) break;
                if (schedRebalStr > effectiveCutoff) {
                    // Reached beyond cutoff date or today
                    break;
                }
                if (lastProcessedDate && schedRebalStr <= lastProcessedDate) {
                    console.warn(`Rebalance date did not advance: ${schedRebalStr} <= ${lastProcessedDate}`);
                    break;
                }

                const schedNum = rebalancesExecuted + 1;
                const prevRunsLen = Array.isArray(strat.runs) ? strat.runs.length : 0;
                setSmallcaseModalLoader('runAllRebalanceModal', true, {
                    title: `Executing Rebalance #${schedNum}...`,
                    badge: `Schedule ${schedNum}`,
                    subtitle: `Running rebalance for ${formatDateDisplay(schedRebalStr)}${stepupVal > 0 ? ' with step-up ₹' + formatCurrency(stepupVal) : ''}...`
                });

                let rebalResult;
                try {
                    const rebalData = await safeFetchJson(`/api/momentum-smallcases/strategies/${encodeURIComponent(strat.id)}/run-rebalance`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            stepup_amount: stepupVal,
                            trim_existing: trimVal
                        })
                    });

                    if (!rebalData || !rebalData.success) {
                        throw new Error((rebalData && rebalData.error) || `Failed during rebalance execution on ${formatDateDisplay(schedRebalStr)}`);
                    }

                    rebalResult = rebalData;
                    if (rebalData.async && rebalData.job_id) {
                        rebalResult = await pollJobUntilComplete(
                            rebalData.job_id,
                            `Executing Rebalance #${schedNum}...`,
                            strat.id,
                            prevRunsLen + 1
                        );
                    }
                } catch (stepErr) {
                    const msgLow = String(stepErr && stepErr.message || '').toLowerCase();
                    // Holiday-adjusted next rebalance fell after today cleanly ends remaining schedules
                    if ((initExecuted || rebalancesExecuted > 0) && msgLow.includes('future date')) {
                        break;
                    }
                    throw stepErr;
                }

                const updatedRebalStrat = await extractOrReloadStrategy(rebalResult, strat.id);
                if (!updatedRebalStrat) {
                    throw new Error(`Rebalance #${schedNum} completed but could not load updated strategy state.`);
                }
                strat = updatedRebalStrat;
                currentStrategy = strat;
                lastProcessedDate = schedRebalStr;
                rebalancesExecuted++;
            }

            const totalRuns = (initExecuted ? 1 : 0) + rebalancesExecuted;
            closeRunAllModal();

            if (totalRuns === 0) {
                alertToast(`No rebalance schedules due before ${formatDateDisplay(effectiveCutoff)}. Smallcase is already up to date.`, 'info');
            } else {
                const parts = [];
                if (initExecuted) parts.push('Init');
                if (rebalancesExecuted > 0) parts.push(`${rebalancesExecuted} rebalance(s)`);
                alertToast(`Rebalance All completed successfully! Executed ${parts.join(' + ')}.`, 'success');
            }

            // Refresh view and select latest run
            selectedRunIndex = null;
            await openStrategyDetailView(currentStrategy.id);
            await loadStrategiesList();
        } catch (err) {
            console.error('Error running all rebalances one-by-one:', err);
            const partialDone = [];
            if (initExecuted) partialDone.push('Init');
            if (rebalancesExecuted > 0) partialDone.push(`${rebalancesExecuted} rebalance(s)`);
            const statusSummary = partialDone.length > 0 ? ` (Saved so far: ${partialDone.join(' + ')})` : '';
            alertToast(`Rebalance All stopped: ${err.message}${statusSummary}`, 'error');

            if (currentStrategy && currentStrategy.id) {
                selectedRunIndex = null;
                await openStrategyDetailView(currentStrategy.id);
                await loadStrategiesList();
            }
        } finally {
            isSubmitting = false;
            setSmallcaseModalLoader('runAllRebalanceModal', false);
            hideSmallcaseGlobalLoader();
            if (btn) {
                delete btn.dataset.cdWasDisabled;
                btn.disabled = false;
                btn.innerHTML = origHtml;
            }
        }
    }

    // =========================================================================
    // 4D. STRATEGY WITHDRAWAL POPUP & LOGIC
    // =========================================================================
    let _withdrawalDateBounds = { min: '', max: '' };
    let _withdrawalPriceFetchSeq = 0;

    function computeWithdrawalDateBounds(strategy) {
        const runs = (strategy && strategy.runs) || [];
        let lastRebalStr = '';
        runs.forEach(r => {
            if (r && (r.run_type === 'INIT' || r.run_type === 'REBALANCE')) {
                const d = String(r.executed_date || r.scheduled_date || '').substring(0, 10);
                if (d && (!lastRebalStr || d > lastRebalStr)) {
                    lastRebalStr = d;
                }
            }
        });
        if (!lastRebalStr && strategy && strategy.start_date) {
            lastRebalStr = String(strategy.start_date).substring(0, 10);
        }

        const todayStr = getTodayISTStr();
        const nextRebalStr = String((strategy && strategy.next_rebalance_date) || '').substring(0, 10);
        let maxStr = todayStr;
        if (nextRebalStr && nextRebalStr < todayStr) {
            maxStr = nextRebalStr;
        }
        if (lastRebalStr && maxStr < lastRebalStr) {
            maxStr = lastRebalStr;
        }
        return { min: lastRebalStr, max: maxStr, today: todayStr, nextRebal: nextRebalStr };
    }

    function getSelectedWithdrawalDestination() {
        const checked = document.querySelector('input[name="mscWithdrawDestination"]:checked');
        return checked ? checked.value : '';
    }

    function handleWithdrawalDestinationChange() {
        const mode = getSelectedWithdrawalDestination();
        const hasSelection = mode === 'TO_WALLET' || mode === 'OUT_OF_WALLET';
        const isToWallet = mode === 'TO_WALLET';
        const wLbl = document.getElementById('mscWithdrawOptWalletLbl');
        const oLbl = document.getElementById('mscWithdrawOptOutLbl');
        if (wLbl) wLbl.style.borderColor = (hasSelection && isToWallet) ? '#10b981' : 'var(--border-color)';
        if (oLbl) oLbl.style.borderColor = (hasSelection && !isToWallet) ? '#f59e0b' : 'var(--border-color)';

        const hintEl = document.getElementById('mscWithdrawDestHint');
        if (hintEl) {
            if (!hasSelection) {
                hintEl.innerText = 'Select Withdraw to Wallet or Out of Wallet';
                hintEl.style.color = 'var(--text-secondary)';
            } else if (isToWallet) {
                hintEl.innerText = 'Net proceeds added to smallcase wallet';
                hintEl.style.color = '#10b981';
            } else {
                hintEl.innerText = 'Paid out of wallet (wallet unchanged)';
                hintEl.style.color = '#f59e0b';
            }
        }
        updateWithdrawalSummary();
    }

    async function loadWithdrawalPricesForDate(dateStr) {
        if (!currentStrategy || !dateStr) return;
        const seq = ++_withdrawalPriceFetchSeq;
        const statusEl = document.getElementById('mscWithdrawPriceStatus');
        if (statusEl) {
            statusEl.innerText = `⏳ Loading closing prices for ${formatDateDisplay(dateStr)}...`;
            statusEl.style.color = '#0ea5e9';
        }
        setSmallcaseModalLoader('strategyWithdrawalModal', true, {
            title: 'Loading Closing Prices...',
            badge: `Date: ${formatDateDisplay(dateStr)}`,
            subtitle: 'Fetching daily closing quotes to prefill editable withdrawal prices...'
        });

        try {
            const res = await fetch(`/api/momentum-smallcases/strategies/${encodeURIComponent(currentStrategy.id)}/withdrawal-prices`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ date: dateStr })
            });
            const data = await res.json();
            if (seq !== _withdrawalPriceFetchSeq) return;
            if (!res.ok || !data.success) {
                throw new Error(data.error || 'Could not fetch closing prices');
            }

            const pricesMap = data.prices || {};
            const rows = document.querySelectorAll('#mscWithdrawalTbody tr');
            rows.forEach(tr => {
                const idx = tr.getAttribute('data-index');
                const sym = (tr.getAttribute('data-symbol') || '').toUpperCase();
                const info = pricesMap[sym];
                if (info && info.price > 0) {
                    const px = Number(info.price);
                    tr.setAttribute('data-cmp', px);
                    const priceInput = tr.querySelector('.msc-withdraw-price-input');
                    if (priceInput) {
                        priceInput.value = px.toFixed(2);
                    }
                    const metaEl = document.getElementById(`mscWithdrawPriceMeta_${idx}`);
                    if (metaEl) {
                        if (info.price_date) {
                            metaEl.innerText = info.exact_match
                                ? `Close: ${formatDateDisplay(info.price_date)}`
                                : `Prev close: ${formatDateDisplay(info.price_date)}`;
                        } else {
                            metaEl.innerText = 'Fallback CMP';
                        }
                    }
                }
            });

            if (statusEl) {
                statusEl.innerText = `✓ Closing prices loaded for ${formatDateDisplay(dateStr)} (editable)`;
                statusEl.style.color = '#10b981';
            }
        } catch (err) {
            if (seq !== _withdrawalPriceFetchSeq) return;
            console.error('Error loading withdrawal closing prices:', err);
            if (statusEl) {
                statusEl.innerText = `⚠️ ${err.message}`;
                statusEl.style.color = '#f59e0b';
            }
        } finally {
            if (seq === _withdrawalPriceFetchSeq) {
                setSmallcaseModalLoader('strategyWithdrawalModal', false);
                updateWithdrawalSummary();
            }
        }
    }

    function handleWithdrawalDateChange() {
        const dateInput = document.getElementById('mscWithdrawalDate');
        if (!dateInput) return;
        const val = (dateInput.value || '').substring(0, 10);
        const { min, max } = _withdrawalDateBounds;
        if (!val) return;
        if (max && val > max) {
            alertToast(`Withdrawal date cannot exceed ${formatDateDisplay(max)} (no future dates or dates past next rebalance).`, 'warning');
            dateInput.value = max;
        } else if (min && val < min) {
            alertToast(`Withdrawal date cannot be earlier than last rebalance (${formatDateDisplay(min)}).`, 'warning');
            dateInput.value = min;
        }
        loadWithdrawalPricesForDate(dateInput.value);
    }

    function openStrategyWithdrawalModal() {
        if (!currentStrategy) {
            alertToast('No active smallcase selected.', 'error');
            return;
        }
        ensureModalsAttachedToBody();

        const holdings = currentStrategy.holdings || [];
        if (holdings.length === 0) {
            alertToast('Current smallcase has no active holdings to withdraw.', 'error');
            return;
        }

        const badgeEl = document.getElementById('mscWithdrawalStratBadge');
        if (badgeEl) badgeEl.innerText = currentStrategy.name || 'Smallcase';

        const capVal = Number(currentStrategy.total_capital != null ? currentStrategy.total_capital : (currentStrategy.amount_to_invest || 0));
        const portVal = Number(currentStrategy.current_portfolio_value != null ? currentStrategy.current_portfolio_value : capVal);
        const walletVal = Number(currentStrategy.current_wallet || 0);
        const capEl = document.getElementById('mscWithdrawCurrentCap');
        if (capEl) capEl.innerText = `₹${formatCurrency(capVal)}`;
        const portEl = document.getElementById('mscWithdrawPortfolioVal');
        if (portEl) {
            portEl.innerText = `₹${formatCurrency(portVal)}`;
            portEl.style.color = portVal >= capVal ? '#10b981' : '#ef4444';
        }
        const walletEl = document.getElementById('mscWithdrawCurrentWallet');
        if (walletEl) walletEl.innerText = `₹${formatCurrency(walletVal)}`;

        // Configure Date bounds: [last rebalance/init, min(next rebalance, today)]
        _withdrawalDateBounds = computeWithdrawalDateBounds(currentStrategy);
        const dateInput = document.getElementById('mscWithdrawalDate');
        const rangeHint = document.getElementById('mscWithdrawDateRangeHint');
        if (dateInput) {
            if (_withdrawalDateBounds.min) dateInput.min = _withdrawalDateBounds.min;
            else dateInput.removeAttribute('min');
            dateInput.max = _withdrawalDateBounds.max;
            dateInput.value = _withdrawalDateBounds.max;
        }
        if (rangeHint) {
            const minTxt = _withdrawalDateBounds.min ? formatDateDisplay(_withdrawalDateBounds.min) : 'Start';
            const maxTxt = _withdrawalDateBounds.max ? formatDateDisplay(_withdrawalDateBounds.max) : 'Today';
            rangeHint.innerText = `Active: ${minTxt} – ${maxTxt}`;
        }

        // No default destination — require explicit user selection
        document.querySelectorAll('input[name="mscWithdrawDestination"]').forEach(r => {
            r.checked = false;
        });

        const commentsInput = document.getElementById('mscWithdrawalComments');
        if (commentsInput) commentsInput.value = '';

        const submitBtn = document.getElementById('mscSubmitWithdrawalBtn');
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerHTML = '<span>💸</span> <span>Confirm Withdrawal</span>';
        }

        const tbody = document.getElementById('mscWithdrawalTbody');
        if (!tbody) return;

        tbody.innerHTML = holdings.map((h, idx) => {
            const sym = h.symbol || 'STOCK';
            const company = h.company_name || sym;
            const qty = Number(h.quantity || 0);
            const buyPrice = Number(h.buy_price || 0);
            const cmp = Number(h.current_price || buyPrice);
            const pnl = Number(h.pnl != null ? h.pnl : ((cmp - buyPrice) * qty));
            const pnlPct = Number(h.pnl_percent != null ? h.pnl_percent : (buyPrice > 0 ? ((cmp - buyPrice) / buyPrice * 100) : 0));
            const pnlColor = pnl >= 0 ? '#10b981' : '#ef4444';
            const sign = pnl >= 0 ? '+' : '';

            return `
                <tr data-index="${idx}" data-symbol="${escapeHtml(sym)}" data-max-qty="${qty}" data-buy-price="${buyPrice}" data-cmp="${cmp}">
                    <td style="text-align: center; color: var(--text-secondary); font-size: 11px;">${idx + 1}</td>
                    <td>
                        <strong style="color: var(--text-primary); font-family: monospace; font-size: 12.5px;">${escapeHtml(sym)}</strong>
                        ${company && company !== sym ? `<div style="font-size: 11px; color: var(--text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 170px;">${escapeHtml(company)}</div>` : ''}
                    </td>
                    <td style="text-align: right; font-family: monospace;">
                        <div style="font-weight: 700; color: var(--text-primary);">${qty.toLocaleString('en-IN')}</div>
                        <div style="font-size: 10.5px; color: var(--text-secondary);">Avg: ₹${formatCurrency(buyPrice)}</div>
                    </td>
                    <td style="text-align: right; font-family: monospace;">
                        <input type="number" step="0.01" min="0.01" value="${cmp.toFixed(2)}" class="msc-modal-input msc-withdraw-price-input" data-index="${idx}" oninput="updateWithdrawalSummary()" onchange="updateWithdrawalSummary()" style="width: 105px; padding: 5px 8px; font-family: monospace; font-size: 12px; font-weight: 700; text-align: right;">
                        <div id="mscWithdrawPriceMeta_${idx}" style="font-size: 10px; color: var(--text-secondary); margin-top: 2px;">CMP: ₹${formatCurrency(cmp)}</div>
                    </td>
                    <td style="text-align: right; font-family: monospace; font-weight: 700; color: ${pnlColor};">
                        <div id="mscWithdrawRowHoldingPnl_${idx}">${sign}₹${formatCurrency(pnl)}</div>
                        <div id="mscWithdrawRowHoldingPnlPct_${idx}" style="font-size: 10.5px; font-weight: 600;">${sign}${pnlPct.toFixed(2)}%</div>
                    </td>
                    <td style="text-align: center;">
                        <div style="display: inline-flex; align-items: center; justify-content: center; gap: 5px;">
                            <input type="number" min="0" max="${qty}" step="1" value="0" class="msc-modal-input msc-withdraw-qty-input" data-index="${idx}" oninput="updateWithdrawalSummary()" onchange="updateWithdrawalSummary()" style="width: 78px; padding: 5px 8px; font-family: monospace; font-size: 12px; text-align: right;">
                            <button type="button" class="btn-secondary" onclick="setWithdrawalMax(${idx}, ${qty})" style="padding: 4px 8px; font-size: 10.5px; font-weight: 600; border-radius: 4px; cursor: pointer;" title="Withdraw all ${qty} shares of ${escapeHtml(sym)}">Max</button>
                        </div>
                    </td>
                    <td style="text-align: right; font-family: monospace;">
                        <div id="mscWithdrawVal_${idx}" style="font-weight: 700; color: var(--text-primary);">₹0.00</div>
                        <div id="mscWithdrawPnl_${idx}" style="font-size: 10.5px; font-weight: 600; color: var(--text-secondary);">₹0.00 (0.00%)</div>
                    </td>
                    <td>
                        <input type="text" class="msc-modal-input msc-withdraw-comment-input" data-index="${idx}" placeholder="Stock note / comment..." style="width: 100%; min-width: 145px; padding: 5px 8px; font-size: 11.5px;">
                    </td>
                </tr>
            `;
        }).join('');

        handleWithdrawalDestinationChange();
        const modal = document.getElementById('strategyWithdrawalModal');
        if (modal) modal.style.display = 'flex';
        if (dateInput && dateInput.value) {
            loadWithdrawalPricesForDate(dateInput.value);
        }
    }

    function closeStrategyWithdrawalModal() {
        _withdrawalPriceFetchSeq++;
        setSmallcaseModalLoader('strategyWithdrawalModal', false);
        const modal = document.getElementById('strategyWithdrawalModal');
        if (modal) modal.style.display = 'none';
    }

    function setWithdrawalMax(idx, maxQty) {
        const input = document.querySelector(`.msc-withdraw-qty-input[data-index="${idx}"]`);
        if (input) {
            input.value = maxQty;
            updateWithdrawalSummary();
        }
    }

    function withdrawAllHoldingsMax() {
        const rows = document.querySelectorAll('#mscWithdrawalTbody tr');
        rows.forEach(tr => {
            const maxQty = parseInt(tr.getAttribute('data-max-qty'), 10) || 0;
            const input = tr.querySelector('.msc-withdraw-qty-input');
            if (input) input.value = maxQty;
        });
        updateWithdrawalSummary();
    }

    function resetWithdrawalInputs() {
        const rows = document.querySelectorAll('#mscWithdrawalTbody tr');
        rows.forEach(tr => {
            const qtyIn = tr.querySelector('.msc-withdraw-qty-input');
            const cmtIn = tr.querySelector('.msc-withdraw-comment-input');
            const priceIn = tr.querySelector('.msc-withdraw-price-input');
            const cmp = parseFloat(tr.getAttribute('data-cmp')) || 0;
            if (qtyIn) qtyIn.value = '0';
            if (cmtIn) cmtIn.value = '';
            if (priceIn && cmp > 0) priceIn.value = cmp.toFixed(2);
        });
        const genCmt = document.getElementById('mscWithdrawalComments');
        if (genCmt) genCmt.value = '';
        document.querySelectorAll('input[name="mscWithdrawDestination"]').forEach(r => {
            r.checked = false;
        });
        handleWithdrawalDestinationChange();
    }

    function updateWithdrawalSummary() {
        const rows = document.querySelectorAll('#mscWithdrawalTbody tr');
        let totalStocks = 0;
        let totalShares = 0;
        let totalAmount = 0.0;
        let totalCost = 0.0;
        let totalPnl = 0.0;
        let hasInvalidPrice = false;

        rows.forEach(tr => {
            const idx = tr.getAttribute('data-index');
            const maxQty = parseInt(tr.getAttribute('data-max-qty'), 10) || 0;
            const buyPrice = parseFloat(tr.getAttribute('data-buy-price')) || 0;
            const fallbackCmp = parseFloat(tr.getAttribute('data-cmp')) || buyPrice;
            const priceInput = tr.querySelector('.msc-withdraw-price-input');
            const parsedPrice = priceInput ? parseFloat(priceInput.value) : fallbackCmp;
            const cmp = (!isNaN(parsedPrice) && parsedPrice > 0) ? parsedPrice : 0;

            const holdPnlEl = document.getElementById(`mscWithdrawRowHoldingPnl_${idx}`);
            const holdPnlPctEl = document.getElementById(`mscWithdrawRowHoldingPnlPct_${idx}`);
            if (holdPnlEl && holdPnlPctEl && cmp > 0) {
                const fullHoldPnl = (cmp - buyPrice) * maxQty;
                const fullHoldPct = buyPrice > 0 ? ((cmp - buyPrice) / buyPrice * 100) : 0;
                const hPos = fullHoldPnl >= 0;
                const hSign = hPos ? '+' : '';
                const hColor = hPos ? '#10b981' : '#ef4444';
                holdPnlEl.innerText = `${hSign}₹${formatCurrency(fullHoldPnl)}`;
                holdPnlPctEl.innerText = `${hSign}${fullHoldPct.toFixed(2)}%`;
                holdPnlEl.parentElement.style.color = hColor;
            }

            const input = tr.querySelector('.msc-withdraw-qty-input');
            const valSpan = document.getElementById(`mscWithdrawVal_${idx}`);
            const pnlSpan = document.getElementById(`mscWithdrawPnl_${idx}`);

            let reqQty = parseInt(input?.value, 10);
            if (isNaN(reqQty) || reqQty < 0) reqQty = 0;
            if (reqQty > maxQty) {
                reqQty = maxQty;
                if (input) input.value = maxQty;
            }

            if (reqQty > 0 && cmp <= 0) {
                hasInvalidPrice = true;
            }

            const rowVal = reqQty * cmp;
            const rowCost = reqQty * buyPrice;
            const rowPnl = rowVal - rowCost;
            const rowPnlPct = rowCost > 0 ? (rowPnl / rowCost * 100) : 0;

            if (valSpan) {
                valSpan.innerText = reqQty > 0 ? `₹${formatCurrency(rowVal)}` : '₹0.00';
                valSpan.style.color = reqQty > 0 ? '#3b82f6' : 'var(--text-primary)';
            }
            if (pnlSpan) {
                if (reqQty > 0) {
                    const isPos = rowPnl >= 0;
                    const sign = isPos ? '+' : '';
                    pnlSpan.innerText = `${sign}₹${formatCurrency(rowPnl)} (${sign}${rowPnlPct.toFixed(2)}%)`;
                    pnlSpan.style.color = isPos ? '#10b981' : '#ef4444';
                } else {
                    pnlSpan.innerText = '₹0.00 (0.00%)';
                    pnlSpan.style.color = 'var(--text-secondary)';
                }
            }

            if (reqQty > 0) {
                totalStocks += 1;
                totalShares += reqQty;
                totalAmount += rowVal;
                totalCost += rowCost;
                totalPnl += rowPnl;
            }
        });

        const totalFee = Math.round(totalAmount * 0.0010 * 100) / 100;
        const stocksEl = document.getElementById('mscWithdrawTotalStocks');
        const sharesEl = document.getElementById('mscWithdrawTotalShares');
        const amountEl = document.getElementById('mscWithdrawTotalAmount');
        const feeEl = document.getElementById('mscWithdrawTotalFee');
        const pnlEl = document.getElementById('mscWithdrawTotalPnl');
        const submitBtn = document.getElementById('mscSubmitWithdrawalBtn');

        if (stocksEl) stocksEl.innerText = `${totalStocks} ${totalStocks === 1 ? 'stock' : 'stocks'}`;
        if (sharesEl) sharesEl.innerText = totalShares.toLocaleString('en-IN');
        if (amountEl) amountEl.innerText = `₹${formatCurrency(totalAmount)}`;
        if (feeEl) feeEl.innerText = `₹${formatCurrency(totalFee)}`;
        if (pnlEl) {
            const isPos = totalPnl >= 0;
            const sign = isPos ? '+' : '';
            const pnlPct = totalCost > 0 ? (totalPnl / totalCost * 100) : 0;
            pnlEl.innerText = totalShares > 0
                ? `${sign}₹${formatCurrency(totalPnl)} (${sign}${pnlPct.toFixed(2)}%)`
                : '₹0.00 (0.00%)';
            pnlEl.style.color = totalShares > 0 ? (isPos ? '#10b981' : '#ef4444') : 'var(--text-secondary)';
        }

        const destMode = getSelectedWithdrawalDestination();
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.title = !destMode
                ? 'Select Withdrawal Destination and quantities to confirm withdrawal'
                : '';
        }
    }

    async function submitStrategyWithdrawal() {
        if (!currentStrategy || isSubmitting) return;

        const withdrawTo = getSelectedWithdrawalDestination();
        if (!withdrawTo) {
            alertToast('Please select a Withdrawal Destination (Withdraw to Wallet or Out of Wallet).', 'info');
            const wRadio = document.getElementById('mscWithdrawDestWallet');
            if (wRadio) wRadio.focus();
            return;
        }

        const dateInput = document.getElementById('mscWithdrawalDate');
        const withdrawalDate = (dateInput?.value || '').substring(0, 10);
        const { min, max } = _withdrawalDateBounds;
        if (!withdrawalDate) {
            alertToast('Please select a Date of Withdrawal.', 'info');
            if (dateInput) dateInput.focus();
            return;
        }
        if ((max && withdrawalDate > max) || (min && withdrawalDate < min)) {
            const minTxt = min ? formatDateDisplay(min) : 'Start';
            const maxTxt = max ? formatDateDisplay(max) : 'Today';
            alertToast(`Please select a valid withdrawal date between ${minTxt} and ${maxTxt}.`, 'info');
            if (dateInput) dateInput.focus();
            return;
        }

        const batchComments = (document.getElementById('mscWithdrawalComments')?.value || '').trim();
        const rows = document.querySelectorAll('#mscWithdrawalTbody tr');
        const withdrawals = [];

        for (const tr of rows) {
            const sym = tr.getAttribute('data-symbol');
            const maxQty = parseInt(tr.getAttribute('data-max-qty'), 10) || 0;
            const priceInput = tr.querySelector('.msc-withdraw-price-input');
            const rawPriceStr = priceInput ? String(priceInput.value || '').trim() : '';
            const cmp = priceInput ? parseFloat(rawPriceStr) : (parseFloat(tr.getAttribute('data-cmp')) || 0);
            const qtyInput = tr.querySelector('.msc-withdraw-qty-input');
            const commentInput = tr.querySelector('.msc-withdraw-comment-input');
            const reqQty = parseInt(qtyInput?.value, 10) || 0;
            const rowComment = (commentInput?.value || '').trim() || batchComments;

            if (reqQty > 0 && reqQty <= maxQty) {
                if (!rawPriceStr || !isFinite(cmp) || cmp <= 0) {
                    alertToast(`Please enter a valid positive withdrawal price for ${sym}.`, 'info');
                    if (priceInput) priceInput.focus();
                    return;
                }
                withdrawals.push({
                    symbol: sym,
                    quantity: reqQty,
                    price: Number(cmp.toFixed(2)),
                    comments: rowComment
                });
            }
        }

        if (withdrawals.length === 0) {
            alertToast('Please enter a withdrawal quantity greater than 0 for at least one stock.', 'info');
            const firstQty = document.querySelector('#mscWithdrawalTbody .msc-withdraw-qty-input');
            if (firstQty) firstQty.focus();
            return;
        }

        const submitBtn = document.getElementById('mscSubmitWithdrawalBtn');
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<span>⏳</span> <span>Executing Withdrawal...</span>';
        }
        isSubmitting = true;

        setSmallcaseModalLoader('strategyWithdrawalModal', true, {
            title: 'Executing Withdrawal...',
            badge: withdrawTo === 'TO_WALLET' ? 'Withdraw to Wallet' : 'Out of Wallet',
            subtitle: `Liquidating ${withdrawals.length} stock(s) on ${formatDateDisplay(withdrawalDate)} and recording logs...`
        });

        try {
            const res = await fetch(`/api/momentum-smallcases/strategies/${encodeURIComponent(currentStrategy.id)}/withdraw`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    withdrawals: withdrawals,
                    comments: batchComments,
                    withdraw_to: withdrawTo,
                    withdrawal_date: withdrawalDate
                })
            });

            const data = await res.json();
            if (!res.ok || !data.success) {
                throw new Error(data.error || 'Failed to execute withdrawal.');
            }

            closeStrategyWithdrawalModal();
            const destTxt = data.withdrawal_type_label ? ` (${data.withdrawal_type_label})` : '';
            alertToast(data.message || `Withdrawn ₹${formatCurrency(data.withdrawn_amount || 0)}${destTxt} successfully!`, 'success');

            currentStrategy = data.strategy || currentStrategy;
            const runsLen = (currentStrategy.runs || []).length;
            const targetRunIdx = runsLen > 0 ? runsLen - 1 : null;
            selectedRunIndex = targetRunIdx;
            await openStrategyDetailView(currentStrategy.id, targetRunIdx);
            await loadStrategiesList();
        } catch (e) {
            console.error('Withdrawal error:', e);
            alertToast(`Withdrawal Error: ${e.message}`, 'error');
        } finally {
            isSubmitting = false;
            setSmallcaseModalLoader('strategyWithdrawalModal', false);
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<span>💸</span> <span>Confirm Withdrawal</span>';
            }
            updateWithdrawalSummary();
        }
    }

    window.openStrategyWithdrawalModal = openStrategyWithdrawalModal;
    window.closeStrategyWithdrawalModal = closeStrategyWithdrawalModal;
    window.handleWithdrawalDestinationChange = handleWithdrawalDestinationChange;
    window.handleWithdrawalDateChange = handleWithdrawalDateChange;
    window.loadWithdrawalPricesForDate = loadWithdrawalPricesForDate;
    window.setWithdrawalMax = setWithdrawalMax;
    window.withdrawAllHoldingsMax = withdrawAllHoldingsMax;
    window.resetWithdrawalInputs = resetWithdrawalInputs;
    window.updateWithdrawalSummary = updateWithdrawalSummary;
    window.submitStrategyWithdrawal = submitStrategyWithdrawal;

    // =========================================================================
    // 5. FORMULA & SETTINGS EDIT MODAL
    // =========================================================================
    function openEditFormulaModal() {
        if (!currentStrategy) return;
        ensureModalsAttachedToBody();
        setSmallcaseModalLoader('editFormulaModal', false);
        document.getElementById('formulaEditInput').value = currentStrategy.formula || '';
        const trimSel = document.getElementById('formulaTrimExistingSelect');
        if (trimSel) {
            trimSel.value = (currentStrategy.trim_existing === false) ? 'no' : 'yes';
        }
        const tdSel = document.getElementById('formulaTradingDaysSelect');
        if (tdSel) {
            tdSel.value = String(normalizeTradingDaysValue(currentStrategy.trading_days_per_month, 30));
        }
        const taxSel = document.getElementById('formulaApplyTaxSelect');
        if (taxSel) {
            taxSel.value = (currentStrategy.apply_tax === false) ? 'no' : 'yes';
        }
        const modal = document.getElementById('editFormulaModal');
        if (modal) modal.style.display = 'flex';
        setTimeout(() => {
            const ta = document.getElementById('formulaEditInput');
            if (ta) ta.focus();
        }, 100);
    }

    function closeEditFormulaModal() {
        setSmallcaseModalLoader('editFormulaModal', false);
        const modal = document.getElementById('editFormulaModal');
        if (modal) modal.style.display = 'none';
    }

    async function saveEditedFormula() {
        if (!currentStrategy || isSubmitting) return;

        const formula = (document.getElementById('formulaEditInput')?.value || '').trim();
        if (!formula) {
            alertToast('Formula cannot be empty', 'warning');
            return;
        }

        const trimVal = (document.getElementById('formulaTrimExistingSelect')?.value === 'no') ? false : true;
        const tdVal = normalizeTradingDaysValue(document.getElementById('formulaTradingDaysSelect')?.value, 21);
        const applyTaxVal = (document.getElementById('formulaApplyTaxSelect')?.value === 'no') ? false : true;

        const btn = document.getElementById('formulaSaveSubmitBtn');
        const origText = btn ? btn.innerText : 'Save Settings';
        if (btn) {
            btn.disabled = true;
            btn.innerText = 'Saving...';
        }
        isSubmitting = true;

        setSmallcaseModalLoader('editFormulaModal', true, {
            title: 'Saving Smallcase Settings...',
            badge: 'Settings Editor',
            subtitle: 'Updating momentum formula & stock trim behavior for future rebalances...'
        });

        try {
            const data = await safeFetchJson(`/api/momentum-smallcases/strategies/${encodeURIComponent(currentStrategy.id)}/settings`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    formula: formula,
                    trim_existing: trimVal,
                    trading_days_per_month: tdVal,
                    apply_tax: applyTaxVal
                })
            });

            if (!data.success) {
                alertToast(data.error || 'Failed to update settings', 'error');
                return;
            }

            if (data.strategy) {
                const preservedRuns = currentStrategy ? currentStrategy.runs : null;
                currentStrategy = {
                    ...currentStrategy,
                    ...data.strategy,
                    runs: (Array.isArray(data.strategy.runs) && data.strategy.runs.length > 0) ? data.strategy.runs : preservedRuns
                };
            } else {
                currentStrategy.formula = formula;
                currentStrategy.trim_existing = trimVal;
                currentStrategy.trading_days_per_month = tdVal;
                currentStrategy.apply_tax = applyTaxVal;
            }

            const formulaEl = document.getElementById('sd-formula-text');
            if (formulaEl) formulaEl.innerText = formula;
            const trimEl = document.getElementById('sd-trim-existing');
            if (trimEl) {
                trimEl.innerText = (currentStrategy.trim_existing === false) ? 'No' : 'Yes';
                trimEl.style.color = (currentStrategy.trim_existing === false) ? '#eab308' : 'var(--text-primary)';
            }
            const tdEl = document.getElementById('sd-trading-days');
            if (tdEl) {
                tdEl.innerText = formatTradingDaysBadge(currentStrategy.trading_days_per_month, 30);
            }
            const taxChipEl = document.getElementById('sd-apply-tax');
            if (taxChipEl) {
                const isTaxOn = (currentStrategy.apply_tax !== false);
                taxChipEl.innerText = isTaxOn ? 'Enabled' : 'Skipped';
                taxChipEl.style.color = isTaxOn ? '#10b981' : '#f59e0b';
            }

            closeEditFormulaModal();
            alertToast('Formula & settings updated successfully', 'success');
        } catch (err) {
            console.error('Error saving settings:', err);
            alertToast('Error saving settings: ' + err.message, 'error');
        } finally {
            isSubmitting = false;
            setSmallcaseModalLoader('editFormulaModal', false);
            if (btn) {
                btn.disabled = false;
                btn.innerText = origText;
            }
        }
    }

    async function toggleStrategyTrimExisting() {
        if (!currentStrategy || isSubmitting) return;
        const currentTrim = (currentStrategy.trim_existing !== false);
        const newTrim = !currentTrim;

        try {
            isSubmitting = true;
            const res = await safeFetchJson(`/api/momentum-smallcases/strategies/${encodeURIComponent(currentStrategy.id)}/settings`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ trim_existing: newTrim })
            });
            if (res.success && res.strategy) {
                const preservedRuns = currentStrategy ? currentStrategy.runs : null;
                currentStrategy = {
                    ...currentStrategy,
                    ...res.strategy,
                    runs: (Array.isArray(res.strategy.runs) && res.strategy.runs.length > 0) ? res.strategy.runs : preservedRuns
                };
                const trimEl = document.getElementById('sd-trim-existing');
                if (trimEl) {
                    trimEl.innerText = newTrim ? 'Yes' : 'No';
                    trimEl.style.color = newTrim ? 'var(--text-primary)' : '#eab308';
                }
                alertToast(
                    newTrim
                        ? 'Trim Overweight set to YES: Overweight stocks will be trimmed to target weight on rebalance.'
                        : 'Trim Overweight set to NO: Retained stock sizes will NEVER be decreased on rebalance.',
                    'info'
                );
            } else {
                alertToast(res.error || 'Failed to update trim setting', 'error');
            }
        } catch (e) {
            alertToast('Failed to update trim setting: ' + e.message, 'error');
        } finally {
            isSubmitting = false;
        }
    }

    async function toggleStrategyApplyTax() {
        if (!currentStrategy || isSubmitting) return;
        const currentTax = (currentStrategy.apply_tax !== false);
        const newTax = !currentTax;

        try {
            isSubmitting = true;
            const res = await safeFetchJson(`/api/momentum-smallcases/strategies/${encodeURIComponent(currentStrategy.id)}/settings`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ apply_tax: newTax })
            });
            if (res.success && res.strategy) {
                const preservedRuns = currentStrategy ? currentStrategy.runs : null;
                currentStrategy = {
                    ...currentStrategy,
                    ...res.strategy,
                    runs: (Array.isArray(res.strategy.runs) && res.strategy.runs.length > 0) ? res.strategy.runs : preservedRuns
                };
                const taxChipEl = document.getElementById('sd-apply-tax');
                if (taxChipEl) {
                    taxChipEl.innerText = newTax ? 'Enabled' : 'Skipped';
                    taxChipEl.style.color = newTax ? '#10b981' : '#f59e0b';
                }
                const taxesSubEl = document.getElementById('sd-metric-taxes-sub');
                if (taxesSubEl && Number(currentStrategy.pending_tax_liability || 0) <= 0 && Number(currentStrategy.carry_forward_loss || 0) <= 0) {
                    taxesSubEl.innerText = newTax ? 'April LTCG/STCG' : 'Skipped';
                }
                alertToast(
                    newTax
                        ? 'Equity Tax ENABLED: April FY LTCG/STCG tax will be calculated and deducted from reinvestment cash.'
                        : 'Equity Tax SKIPPED: Future April rebalances will skip tax calculation and deductions.',
                    'info'
                );
            } else {
                alertToast(res.error || 'Failed to update tax setting', 'error');
            }
        } catch (e) {
            alertToast('Failed to update tax setting: ' + e.message, 'error');
        } finally {
            isSubmitting = false;
        }
    }

    let _cachedTaxModalData = null;
    let _cachedStandaloneSlabs = null;

    async function fetchTaxJsonSafe(url) {
        const res = await fetch(url);
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (!ct.includes('application/json')) {
            if (res.status === 404) {
                throw new Error(`API route not found (HTTP 404). Please restart the Flask server (python app.py) to load updated tax routes.`);
            }
            if (res.status === 401 || res.status === 403) {
                throw new Error('Session expired or unauthorized. Please refresh and log in again.');
            }
            throw new Error(`Server returned non-JSON response (HTTP ${res.status}).`);
        }
        const data = await res.json();
        if (!res.ok || !data.success) {
            throw new Error(data.error || `Request failed (HTTP ${res.status})`);
        }
        return data;
    }

    function renderTaxSlabsTable(slabs, slabsTbody) {
        if (!slabsTbody) return;
        if (!Array.isArray(slabs) || slabs.length === 0) {
            slabsTbody.innerHTML = '<tr><td colspan="7" style="text-align: center; padding: 24px; color: var(--text-secondary);">No tax slabs found in equity_tax_slabs.</td></tr>';
            return;
        }
        slabsTbody.innerHTML = slabs.map(sb => {
            const exTxt = sb.ltcg_exemption_limit != null ? `₹${formatCurrency(sb.ltcg_exemption_limit)}` : (Number(sb.ltcg_rate_pct || 0) === 0 ? 'Unlimited (Exempt)' : 'None');
            return `
                <tr>
                    <td>
                        <div style="font-weight: 700; color: var(--text-primary);">${escapeHtml(sb.fy_label || sb.rule_id)}</div>
                        <div style="font-size: 10.5px; color: var(--text-secondary); font-family: monospace;">${escapeHtml(sb.effective_from || '')} → ${escapeHtml(sb.effective_to || 'Present')}</div>
                    </td>
                    <td style="text-align: center; font-family: monospace; font-weight: 700; color: #ef4444;">${Number(sb.stcg_rate_pct || 0)}%</td>
                    <td style="text-align: center; font-family: monospace; font-weight: 700; color: #10b981;">${Number(sb.ltcg_rate_pct || 0)}%</td>
                    <td style="text-align: right; font-family: monospace;">${exTxt}</td>
                    <td style="text-align: center; font-family: monospace;">${Number(sb.cess_rate_pct || 0)}%</td>
                    <td style="font-size: 11px; color: var(--text-secondary);">
                        <div>ST: ${escapeHtml(sb.stcg_section || '—')}</div>
                        <div>LT: ${escapeHtml(sb.ltcg_section || '—')}</div>
                    </td>
                    <td style="font-size: 11.5px; color: var(--text-secondary);">${escapeHtml(sb.notes || '—')}</td>
                </tr>
            `;
        }).join('');
    }

    async function loadStandaloneTaxSlabs(slabsTbody) {
        if (!slabsTbody) return;
        slabsTbody.innerHTML = '<tr><td colspan="7" style="text-align: center; padding: 24px; color: var(--text-secondary);">⏳ Loading historical tax slabs...</td></tr>';
        try {
            const slabData = await fetchTaxJsonSafe('/api/momentum-smallcases/tax-slabs');
            _cachedStandaloneSlabs = Array.isArray(slabData.slabs) ? slabData.slabs : [];
            renderTaxSlabsTable(_cachedStandaloneSlabs, slabsTbody);
        } catch (slabErr) {
            slabsTbody.innerHTML = `<tr><td colspan="7" style="text-align: center; padding: 24px; color: #ef4444;">Error loading tax slabs: ${escapeHtml(slabErr.message)}</td></tr>`;
        }
    }

    function switchTaxLogsTab(tab) {
        const logsPane = document.getElementById('taxLogsTabPane');
        const slabsPane = document.getElementById('taxSlabsTabPane');
        const logsBtn = document.getElementById('taxTabLogsBtn');
        const slabsBtn = document.getElementById('taxTabSlabsBtn');
        if (tab === 'slabs') {
            if (logsPane) logsPane.style.display = 'none';
            if (slabsPane) slabsPane.style.display = 'block';
            if (logsBtn) logsBtn.className = 'btn-secondary';
            if (slabsBtn) slabsBtn.className = 'btn-primary';
            const slabsTbody = document.getElementById('taxSlabsTbody');
            if (_cachedStandaloneSlabs && _cachedStandaloneSlabs.length > 0 && slabsTbody && slabsTbody.innerText.includes('Loading')) {
                renderTaxSlabsTable(_cachedStandaloneSlabs, slabsTbody);
            } else if (!_cachedTaxModalData && slabsTbody && slabsTbody.innerText.includes('Loading')) {
                loadStandaloneTaxSlabs(slabsTbody);
            }
        } else {
            if (logsPane) logsPane.style.display = 'block';
            if (slabsPane) slabsPane.style.display = 'none';
            if (logsBtn) logsBtn.className = 'btn-primary';
            if (slabsBtn) slabsBtn.className = 'btn-secondary';
        }
    }

    async function openTaxLogsModal() {
        if (!currentStrategy) return;
        ensureModalsAttachedToBody();
        switchTaxLogsTab('logs');
        _cachedTaxModalData = null;

        const modal = document.getElementById('taxLogsModal');
        const badge = document.getElementById('taxModalStratBadge');
        if (badge) badge.innerText = currentStrategy.name || 'Smallcase';
        const logsTbody = document.getElementById('taxLogsTbody');
        const slabsTbody = document.getElementById('taxSlabsTbody');
        if (logsTbody) logsTbody.innerHTML = '<tr><td colspan="10" style="text-align: center; padding: 24px; color: var(--text-secondary);">⏳ Loading equity tax logs...</td></tr>';
        if (slabsTbody) slabsTbody.innerHTML = '<tr><td colspan="7" style="text-align: center; padding: 24px; color: var(--text-secondary);">⏳ Loading historical tax slabs...</td></tr>';
        if (modal) modal.style.display = 'flex';

        try {
            const data = await fetchTaxJsonSafe(`/api/momentum-smallcases/strategies/${encodeURIComponent(currentStrategy.id)}/tax-logs`);
            _cachedTaxModalData = data;

            const ts = data.tax_state || {};
            const stcl = Number(ts.carry_forward_stcl || 0);
            const ltcl = Number(ts.carry_forward_ltcl || 0);
            const assessedEl = document.getElementById('taxModalAssessedTotal');
            const paidEl = document.getElementById('taxModalPaidTotal');
            const pendingEl = document.getElementById('taxModalPendingTotal');
            const cfEl = document.getElementById('taxModalCfLossTotal');
            const cfBreakEl = document.getElementById('taxModalCfBreakdown');
            if (assessedEl) assessedEl.innerText = `₹${formatCurrency(ts.total_taxes_assessed || 0)}`;
            if (paidEl) paidEl.innerText = `₹${formatCurrency(ts.total_taxes_paid || 0)}`;
            if (pendingEl) {
                const pend = Number(ts.pending_tax_liability || 0);
                pendingEl.innerText = `₹${formatCurrency(pend)}`;
                pendingEl.style.color = pend > 0 ? '#ef4444' : '#10b981';
            }
            if (cfEl) cfEl.innerText = `₹${formatCurrency(stcl + ltcl)}`;
            if (cfBreakEl) cfBreakEl.innerText = `STCL: ₹${formatCurrency(stcl)} • LTCL: ₹${formatCurrency(ltcl)}`;

            const logs = Array.isArray(data.tax_logs) ? data.tax_logs.slice().reverse() : [];
            if (logsTbody) {
                if (logs.length === 0) {
                    const hasPreTaxAprilRuns = (currentStrategy.runs || []).some(r => String(r?.executed_date || '').includes('-04-') && !r?.tax_summary);
                    const emptyHint = hasPreTaxAprilRuns
                        ? '<div style="font-size: 11px; color: #f59e0b; margin-top: 6px;">Note: Existing April runs were executed without tax calculation (before server restart or while tax was skipped). Execute new rebalances or re-create/re-run this strategy on the updated server to record FY tax logs.</div>'
                        : '';
                    logsTbody.innerHTML = `<tr><td colspan="10" style="text-align: center; padding: 26px; color: var(--text-secondary);">No April FY tax assessments or deductions recorded yet.${emptyHint}</td></tr>`;
                } else {
                    logsTbody.innerHTML = logs.map(l => {
                        const ev = String(l.event_type || '');
                        const evColor = ev === 'TAX_SKIPPED' ? '#94a3b8' : (ev === 'MONTHLY_TAX_DEDUCTION' ? '#ef4444' : '#3b82f6');
                        const stcgNet = l.stcg_net != null ? formatSignedCurrency(l.stcg_net, true) : '—';
                        const ltcgNet = l.ltcg_net != null ? formatSignedCurrency(l.ltcg_net, true) : '—';
                        const cfOut = (l.carry_forward_out_stcl != null || l.carry_forward_out_ltcl != null)
                            ? `₹${formatCurrency(Number(l.carry_forward_out_stcl || 0) + Number(l.carry_forward_out_ltcl || 0))}`
                            : '—';
                        const tradesCount = Array.isArray(l.trade_details) ? l.trade_details.length : (l.realized_trades_count || 0);
                        return `
                            <tr>
                                <td style="font-family: monospace; font-size: 11.5px;">${formatDateDisplay(l.event_date || l.timestamp)}</td>
                                <td><span class="badge" style="font-size: 10px; padding: 2px 6px; color: ${evColor}; border: 1px solid ${evColor}55; background: ${evColor}18;">${escapeHtml(ev)}</span></td>
                                <td style="font-weight: 600;">${escapeHtml(l.fy || '—')}</td>
                                <td style="text-align: right; font-family: monospace; ${l.stcg_net != null ? colorForNum(l.stcg_net) : ''}">${stcgNet}</td>
                                <td style="text-align: right; font-family: monospace; ${l.ltcg_net != null ? colorForNum(l.ltcg_net) : ''}">${ltcgNet}</td>
                                <td style="text-align: right; font-family: monospace; font-weight: 600; color: #f59e0b;">${l.total_tax_assessed != null ? `₹${formatCurrency(l.total_tax_assessed)}` : '—'}</td>
                                <td style="text-align: right; font-family: monospace; font-weight: 600; color: #ef4444;">₹${formatCurrency(l.tax_deducted_this_run || 0)}</td>
                                <td style="text-align: right; font-family: monospace; color: ${Number(l.pending_tax_after || 0) > 0 ? '#ef4444' : '#10b981'};">₹${formatCurrency(l.pending_tax_after || 0)}</td>
                                <td style="text-align: right; font-family: monospace; color: #3b82f6;">${cfOut}</td>
                                <td style="font-size: 11.5px; color: var(--text-secondary);">
                                    <div>${escapeHtml(l.notes || '—')}</div>
                                    ${tradesCount > 0 ? `<div style="font-size: 10.5px; color: #3b82f6; margin-top: 2px;">${tradesCount} realized FIFO lot(s)</div>` : ''}
                                </td>
                            </tr>
                        `;
                    }).join('');
                }
            }

            const slabs = Array.isArray(data.tax_slabs) ? data.tax_slabs : [];
            if (slabs.length > 0) {
                _cachedStandaloneSlabs = slabs;
                renderTaxSlabsTable(slabs, slabsTbody);
            } else {
                await loadStandaloneTaxSlabs(slabsTbody);
            }
        } catch (err) {
            if (logsTbody) {
                logsTbody.innerHTML = `<tr><td colspan="10" style="text-align: center; padding: 24px; color: #ef4444;">Error loading tax logs: ${escapeHtml(err.message)}</td></tr>`;
            }
            await loadStandaloneTaxSlabs(slabsTbody);
        }
    }

    function closeTaxLogsModal() {
        const modal = document.getElementById('taxLogsModal');
        if (modal) modal.style.display = 'none';
    }

    // =========================================================================
    // 5a. EXCEL EXPORT FOR ALL / CURRENT RANKED STOCKS
    // =========================================================================
    async function downloadAllRankedStocksExcel(btnEl) {
        if (!currentStrategy) {
            alertToast('Please select a momentum smallcase strategy first.', 'error');
            return;
        }
        if (isDownloadingRankedExcel) return;

        const btn = btnEl || document.getElementById('mscDownloadRankedExcelBtn');
        const scopeSelect = document.getElementById('mscRankedExportScope');
        if (btn && btn.disabled) return;

        const origBtnHtml = btn ? btn.innerHTML : '<span>📥</span> <span>Download Ranked Stocks (.xlsx)</span>';
        isDownloadingRankedExcel = true;
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<span class="msc-btn-spinner" aria-hidden="true"></span><span>Downloading...</span>';
        }
        if (scopeSelect) {
            scopeSelect.disabled = true;
        }

        const runIdx = (selectedRunIndex != null) ? selectedRunIndex : (currentStrategy.runs ? currentStrategy.runs.length - 1 : 0);
        const scope = (scopeSelect ? scopeSelect.value : 'current') || 'current';
        const url = `/api/momentum-smallcases/strategies/${encodeURIComponent(currentStrategy.id)}/runs/${encodeURIComponent(runIdx)}/export-ranked-excel?scope=${encodeURIComponent(scope)}`;

        alertToast(scope === 'all' ? 'Downloading Excel workbook for all runs (separate tabs)...' : 'Downloading Excel workbook for current run...', 'info');
        try {
            const resp = await fetch(url);
            if (!resp.ok) {
                let errMsg = `Download failed (HTTP ${resp.status})`;
                try {
                    const j = await resp.json();
                    if (j && j.error) errMsg = j.error;
                } catch (_) {}
                alertToast(errMsg, 'error');
                return;
            }
            const blob = await resp.blob();
            let filename = `Ranked_Stocks_${scope}.xlsx`;
            const cd = resp.headers.get('Content-Disposition') || '';
            const fnMatch = cd.match(/filename\*?=(?:UTF-8'')?"?([^";\n]+)"?/i);
            if (fnMatch && fnMatch[1]) {
                filename = decodeURIComponent(fnMatch[1].trim());
            }
            const blobUrl = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = blobUrl;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
        } catch (err) {
            alertToast('Error downloading Excel: ' + (err.message || err), 'error');
        } finally {
            isDownloadingRankedExcel = false;
            const activeBtn = document.getElementById('mscDownloadRankedExcelBtn') || btn;
            const activeScope = document.getElementById('mscRankedExportScope') || scopeSelect;
            if (activeBtn) {
                activeBtn.disabled = false;
                activeBtn.innerHTML = origBtnHtml;
            }
            if (activeScope) {
                activeScope.disabled = false;
            }
        }
    }

    // =========================================================================
    // 5b. CONSOLIDATED PARTICIPATED STOCKS HISTORY MODAL
    // Displays all participated stocks across Init and Rebalances
    // Ordered by longer holding period descending, with In/Out dates,
    // holding durations, stint P/L & %, total cumulative P/L & %, supporting negative returns,
    // and consolidated portfolio total at the bottom.
    // =========================================================================
    let consolidatedStocksData = null;
    let currentConsolidatedFilter = 'all';
    let consolidatedSearchQuery = '';

    function updateFilterPillStates() {
        const pills = [
            { id: 'csPillAll', filter: 'all' },
            { id: 'csPillHolding', filter: 'holding' },
            { id: 'csPillExited', filter: 'exited' }
        ];
        pills.forEach(p => {
            const btn = document.getElementById(p.id);
            if (!btn) return;
            if (p.filter === currentConsolidatedFilter) {
                btn.classList.add('active');
            } else {
                btn.classList.remove('active');
            }
        });
    }

    function setConsolidatedLoadingState() {
        const countEl = document.getElementById('csSummaryCount');
        const breakdownEl = document.getElementById('csSummaryBreakdown');
        const invEl = document.getElementById('csSummaryInvested');
        const valEl = document.getElementById('csSummaryValue');
        const pnlEl = document.getElementById('csSummaryPnl');
        const pnlPctEl = document.getElementById('csSummaryPnlPct');
        const tbody = document.getElementById('csStocksTbody');
        const tfoot = document.getElementById('csStocksTfoot');

        if (countEl) countEl.innerText = 'Calculating...';
        if (breakdownEl) breakdownEl.innerText = 'Evaluating all execution runs...';
        if (invEl) invEl.innerText = '₹...';
        if (valEl) valEl.innerText = '₹...';
        if (pnlEl) {
            pnlEl.innerText = '₹...';
            pnlEl.style.color = 'var(--text-primary)';
        }
        if (pnlPctEl) {
            pnlPctEl.innerText = '...%';
            pnlPctEl.style.color = 'var(--text-primary)';
        }
        if (tbody) {
            tbody.innerHTML = `<tr><td colspan="12" style="text-align: center; padding: 36px 20px; color: var(--text-secondary);"><div style="font-size: 14px; font-weight: 600; margin-bottom: 4px;">⏳ Loading Consolidated Stocks History...</div><div style="font-size: 11.5px;">Compiling holding periods, entry/exit dates and performance metrics</div></td></tr>`;
        }
        if (tfoot) tfoot.innerHTML = '';
    }

    function deriveConsolidatedStocksLocally(strategy) {
        if (!strategy || !strategy.runs || strategy.runs.length === 0) {
            return {
                stocks: [],
                summary: {
                    total_participated: 0,
                    holding_count: 0,
                    exited_count: 0,
                    total_invested: 0,
                    total_value: 0,
                    consolidated_pnl: 0,
                    consolidated_pnl_percent: 0
                }
            };
        }

        const parseDate = (dStr) => {
            if (!dStr) return null;
            try {
                const parts = String(dStr).slice(0, 10).split('-');
                if (parts.length === 3) {
                    return new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
                }
            } catch (_) {}
            return null;
        };

        const formatMonthYear = (dObj) => {
            if (!dObj || isNaN(dObj.getTime())) return '—';
            return dObj.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
        };

        const activeStints = {};
        const allStints = [];
        const runs = strategy.runs || [];

        runs.forEach((run, runIdx) => {
            const execDateStr = run.executed_date || run.scheduled_date || '';
            const execDate = parseDate(execDateStr);
            const portfolio = run.portfolio_snapshot || {};
            const holdings = portfolio.holdings || [];
            const exited = portfolio.exited_stocks || (portfolio.changes && portfolio.changes.exited_stocks) || [];

            // Exited stocks
            exited.forEach(ex => {
                const sym = ex.symbol;
                if (!sym) return;
                const exitPrice = Number(ex.exit_price || 0);
                const qty = Number(ex.quantity || 0);
                const avgPrice = Number(ex.average_price || ex.buy_price || 0);
                const exitVal = Number(ex.exit_value || (qty * exitPrice));

                if (activeStints[sym]) {
                    const stint = activeStints[sym];
                    delete activeStints[sym];
                    stint.exit_date = execDateStr;
                    stint.exit_date_obj = execDate;
                    stint.exit_month_year = formatMonthYear(execDate);
                    stint.exit_price = exitPrice;
                    stint.exit_value = exitVal;
                    stint.current_or_exit_value = exitVal;
                    stint.status = 'EXITED';

                    const inv = stint.invested;
                    const pnl = Number((exitVal - inv).toFixed(2));
                    const pnlPct = inv > 0 ? Number((((exitVal - inv) / inv) * 100).toFixed(2)) : 0;
                    stint.pnl = pnl;
                    stint.pnl_percent = pnlPct;
                    allStints.push(stint);
                } else {
                    const inv = Number(ex.invested || (qty * avgPrice));
                    const pnl = ex.pnl !== undefined ? Number(ex.pnl) : Number((exitVal - inv).toFixed(2));
                    const pnlPct = ex.pnl_percent !== undefined ? Number(ex.pnl_percent) : (inv > 0 ? Number((((exitVal - inv) / inv) * 100).toFixed(2)) : 0);
                    const prevRunDateStr = runIdx > 0 ? (runs[runIdx - 1].executed_date || runs[runIdx - 1].scheduled_date) : execDateStr;
                    const prevDate = parseDate(prevRunDateStr);
                    allStints.push({
                        symbol: sym,
                        status: 'EXITED',
                        entry_date: prevRunDateStr,
                        entry_date_obj: prevDate,
                        entry_month_year: formatMonthYear(prevDate),
                        entry_price: avgPrice,
                        exit_date: execDateStr,
                        exit_date_obj: execDate,
                        exit_month_year: formatMonthYear(execDate),
                        exit_price: exitPrice,
                        quantity: qty,
                        invested: inv,
                        current_or_exit_value: exitVal,
                        pnl: pnl,
                        pnl_percent: pnlPct
                    });
                }
            });

            // Holdings in this run
            holdings.forEach(h => {
                const sym = h.symbol;
                if (!sym) return;
                const qty = Number(h.quantity || 0);
                const buyPrice = Number(h.buy_price || 0);
                const currPrice = Number(h.current_price || buyPrice);
                const inv = Number(h.invested || (qty * buyPrice));
                const currVal = Number(h.current_value || (qty * currPrice));
                const pnl = h.pnl !== undefined ? Number(h.pnl) : Number((currVal - inv).toFixed(2));
                const pnlPct = h.pnl_percent !== undefined ? Number(h.pnl_percent) : (inv > 0 ? Number((((currVal - inv) / inv) * 100).toFixed(2)) : 0);

                if (!activeStints[sym]) {
                    activeStints[sym] = {
                        symbol: sym,
                        status: 'HOLDING',
                        entry_date: execDateStr,
                        entry_date_obj: execDate,
                        entry_month_year: formatMonthYear(execDate),
                        entry_price: buyPrice,
                        exit_date: null,
                        exit_date_obj: null,
                        exit_month_year: 'Holding',
                        exit_price: null,
                        quantity: qty,
                        invested: inv,
                        current_price: currPrice,
                        current_or_exit_value: currVal,
                        pnl: pnl,
                        pnl_percent: pnlPct,
                        last_date_obj: execDate
                    };
                } else {
                    const s = activeStints[sym];
                    s.quantity = qty;
                    s.current_price = currPrice;
                    s.invested = inv;
                    s.current_or_exit_value = currVal;
                    s.pnl = pnl;
                    s.pnl_percent = pnlPct;
                    s.last_date_obj = execDate;
                }
            });
        });

        const latestRunDate = parseDate(runs[runs.length - 1].executed_date || runs[runs.length - 1].scheduled_date);
        Object.values(activeStints).forEach(stint => {
            stint.status = 'HOLDING';
            stint.exit_month_year = 'Holding';
            stint.exit_date = null;
            stint.exit_date_obj = stint.last_date_obj || latestRunDate;
            allStints.push(stint);
        });

        // Compute holding duration in days and text
        allStints.forEach(s => {
            const dStart = s.entry_date_obj || latestRunDate;
            const dEnd = s.exit_date_obj || latestRunDate;
            let days = 0;
            if (dStart && dEnd) {
                const diffTime = dEnd.getTime() - dStart.getTime();
                days = Math.max(0, Math.round(diffTime / (1000 * 60 * 60 * 24)));
            }
            s.days_held = days;
            const months = Math.round(days / 30.4);
            if (months >= 1) {
                s.holding_period_text = `${months} mo${months !== 1 ? 's' : ''} (${days}d)`;
            } else if (days > 0) {
                s.holding_period_text = `${days} day${days !== 1 ? 's' : ''}`;
            } else {
                s.holding_period_text = 'Current (0d)';
            }
        });

        // Total per symbol
        const symTotals = {};
        allStints.forEach(s => {
            if (!symTotals[s.symbol]) symTotals[s.symbol] = { invested: 0, pnl: 0 };
            symTotals[s.symbol].invested += s.invested;
            symTotals[s.symbol].pnl += s.pnl;
        });

        // Assign round numbers chronologically per symbol
        const stintsBySym = {};
        allStints.forEach(s => {
            if (!stintsBySym[s.symbol]) stintsBySym[s.symbol] = [];
            stintsBySym[s.symbol].push(s);
        });

        Object.values(stintsBySym).forEach(group => {
            group.sort((a, b) => String(a.entry_date || '').localeCompare(String(b.entry_date || '')));
            const tot = group.length;
            group.forEach((item, idx) => {
                item.round_number = idx + 1;
                item.total_rounds = tot;
            });
        });

        allStints.forEach(s => {
            const tInv = symTotals[s.symbol].invested;
            const tPnl = symTotals[s.symbol].pnl;
            s.total_stock_pnl = Number(tPnl.toFixed(2));
            s.total_stock_pnl_percent = tInv > 0 ? Number(((tPnl / tInv) * 100).toFixed(2)) : 0;
        });

        // Order by longer holding period descending
        allStints.sort((a, b) => {
            if (b.days_held !== a.days_held) return b.days_held - a.days_held;
            return b.pnl - a.pnl;
        });

        const totInvested = Number(allStints.reduce((acc, s) => acc + s.invested, 0).toFixed(2));
        const totVal = Number(allStints.reduce((acc, s) => acc + s.current_or_exit_value, 0).toFixed(2));
        const totPnl = Number(allStints.reduce((acc, s) => acc + s.pnl, 0).toFixed(2));
        const totPnlPct = totInvested > 0 ? Number(((totPnl / totInvested) * 100).toFixed(2)) : 0;

        return {
            stocks: allStints,
            summary: {
                total_participated: allStints.length,
                holding_count: allStints.filter(s => s.status === 'HOLDING').length,
                exited_count: allStints.filter(s => s.status === 'EXITED').length,
                total_invested: totInvested,
                total_value: totVal,
                consolidated_pnl: totPnl,
                consolidated_pnl_percent: totPnlPct
            }
        };
    }

    async function openConsolidatedStocksModal() {
        if (!currentStrategy) {
            alertToast('Please select a momentum smallcase strategy first.', 'error');
            return;
        }

        ensureModalsAttachedToBody();

        const badgeEl = document.getElementById('csModalStrategyBadge');
        if (badgeEl) badgeEl.innerText = currentStrategy.name || 'Strategy';

        const searchInput = document.getElementById('csSearchInput');
        if (searchInput) searchInput.value = '';
        consolidatedSearchQuery = '';
        currentConsolidatedFilter = 'all';
        updateFilterPillStates();

        setConsolidatedLoadingState();

        const modal = document.getElementById('consolidatedStocksModal');
        if (modal) modal.style.display = 'flex';

        try {
            const resp = await safeFetchJson(`/api/momentum-smallcases/strategies/${encodeURIComponent(currentStrategy.id)}/consolidated-stocks`);
            if (resp && resp.success && resp.data) {
                consolidatedStocksData = resp.data;
            } else {
                consolidatedStocksData = deriveConsolidatedStocksLocally(currentStrategy);
            }
        } catch (err) {
            console.warn('API error fetching consolidated stocks, falling back to client derivation:', err);
            consolidatedStocksData = deriveConsolidatedStocksLocally(currentStrategy);
        }

        renderConsolidatedStocksView();
    }

    function closeConsolidatedStocksModal() {
        const modal = document.getElementById('consolidatedStocksModal');
        if (modal) modal.style.display = 'none';
    }

    function filterConsolidatedTable(filterType) {
        currentConsolidatedFilter = filterType || 'all';
        updateFilterPillStates();
        renderConsolidatedStocksTableRows();
    }

    function handleConsolidatedSearch() {
        const input = document.getElementById('csSearchInput');
        consolidatedSearchQuery = (input ? input.value : '').trim().toUpperCase();
        renderConsolidatedStocksTableRows();
    }

    function renderConsolidatedStocksView() {
        if (!consolidatedStocksData) return;
        const summary = consolidatedStocksData.summary || {};

        // Top Summary Cards
        const countEl = document.getElementById('csSummaryCount');
        const breakdownEl = document.getElementById('csSummaryBreakdown');
        const invEl = document.getElementById('csSummaryInvested');
        const valEl = document.getElementById('csSummaryValue');
        const pnlEl = document.getElementById('csSummaryPnl');
        const pnlPctEl = document.getElementById('csSummaryPnlPct');

        if (countEl) countEl.innerText = `${summary.total_participated || 0} stocks`;
        if (breakdownEl) breakdownEl.innerText = `${summary.holding_count || 0} active holding · ${summary.exited_count || 0} exited`;
        if (invEl) invEl.innerText = `₹${formatCurrency(summary.total_invested || 0)}`;
        if (valEl) valEl.innerText = `₹${formatCurrency(summary.total_value || 0)}`;

        const pnl = Number(summary.consolidated_pnl || 0);
        const pnlPct = Number(summary.consolidated_pnl_percent || 0);
        const pnlColor = pnl >= 0 ? '#10b981' : '#ef4444';

        if (pnlEl) {
            pnlEl.innerText = formatSignedCurrency(pnl, true);
            pnlEl.style.color = pnlColor;
        }
        if (pnlPctEl) {
            pnlPctEl.innerText = formatPercent(pnlPct, true);
            pnlPctEl.style.color = pnlColor;
        }

        // Pill counts
        const pillAll = document.getElementById('csPillCountAll');
        const pillHold = document.getElementById('csPillCountHolding');
        const pillExit = document.getElementById('csPillCountExited');
        if (pillAll) pillAll.innerText = summary.total_participated || 0;
        if (pillHold) pillHold.innerText = summary.holding_count || 0;
        if (pillExit) pillExit.innerText = summary.exited_count || 0;

        renderConsolidatedStocksTableRows();
    }

    function renderConsolidatedStocksTableRows() {
        if (!consolidatedStocksData) return;
        const allStocks = consolidatedStocksData.stocks || [];
        const summary = consolidatedStocksData.summary || {};
        const tbody = document.getElementById('csStocksTbody');
        const tfoot = document.getElementById('csStocksTfoot');
        if (!tbody) return;

        // Apply filter
        let filtered = allStocks.filter(s => {
            if (currentConsolidatedFilter === 'holding') return s.status === 'HOLDING';
            if (currentConsolidatedFilter === 'exited') return s.status === 'EXITED';
            return true;
        });

        // Apply search
        if (consolidatedSearchQuery) {
            filtered = filtered.filter(s => (s.symbol || '').toUpperCase().includes(consolidatedSearchQuery));
        }

        if (filtered.length === 0) {
            tbody.innerHTML = `<tr><td colspan="12" style="text-align: center; padding: 32px 20px; color: var(--text-secondary);"><div style="font-size: 13.5px;">No stocks match your filter criteria (${escapeHtml(currentConsolidatedFilter)}${consolidatedSearchQuery ? ' · ' + escapeHtml(consolidatedSearchQuery) : ''}).</div></td></tr>`;
        } else {
            let html = '';
            filtered.forEach((s, idx) => {
                const isHolding = s.status === 'HOLDING';
                const statusBadge = isHolding
                    ? `<span style="font-size: 10.5px; font-weight: 700; padding: 2px 8px; border-radius: 9999px; background: rgba(16, 185, 129, 0.15); color: #10b981; border: 1px solid rgba(16, 185, 129, 0.35);">Holding</span>`
                    : `<span style="font-size: 10.5px; font-weight: 700; padding: 2px 8px; border-radius: 9999px; background: rgba(148, 163, 184, 0.12); color: #94a3b8; border: 1px solid rgba(148, 163, 184, 0.25);">Exited</span>`;

                const outDisplay = isHolding
                    ? `<span style="color: #10b981; font-weight: 600;">Holding</span>`
                    : `<span style="color: var(--text-secondary);">${escapeHtml(s.exit_month_year || '—')}</span>`;

                const stintPnl = Number(s.pnl || 0);
                const stintPnlPct = Number(s.pnl_percent || 0);
                const stintColor = stintPnl >= 0 ? '#10b981' : '#ef4444';

                const totalPnl = Number(s.total_stock_pnl || 0);
                const totalPnlPct = Number(s.total_stock_pnl_percent || 0);
                const totalColor = totalPnl >= 0 ? '#10b981' : '#ef4444';

                const roundBadge = (s.total_rounds && s.total_rounds > 1)
                    ? `<span style="font-size: 10px; font-weight: 600; padding: 2px 7px; border-radius: 4px; background: rgba(59, 130, 246, 0.15); color: #60a5fa; border: 1px solid rgba(59, 130, 246, 0.3); margin-left: 6px; white-space: nowrap;" title="Participation round ${s.round_number} of ${s.total_rounds} for ${escapeHtml(s.symbol)}">Round ${s.round_number} of ${s.total_rounds}</span>`
                    : '';

                html += `
                    <tr style="border-bottom: 1px solid var(--border-color); transition: background-color 0.12s ease;">
                        <td style="text-align: center; color: var(--text-secondary); font-size: 11px;">${idx + 1}</td>
                        <td style="font-weight: 700; color: var(--text-primary); letter-spacing: 0.3px; white-space: nowrap;">
                            ${escapeHtml(s.symbol)}
                            ${roundBadge}
                        </td>
                        <td style="text-align: center;">${statusBadge}</td>
                        <td style="text-align: center; font-weight: 500; color: var(--text-primary);">${escapeHtml(s.entry_month_year || '—')}</td>
                        <td style="text-align: center;">${outDisplay}</td>
                        <td style="text-align: center; font-family: monospace; font-weight: 700; color: var(--text-primary);">
                            ${escapeHtml(s.holding_period_text || '—')}
                        </td>
                        <td style="text-align: right; font-family: monospace; color: var(--text-secondary);">
                            ₹${formatCurrency(s.invested || 0)}
                        </td>
                        <td style="text-align: right; font-family: monospace; font-weight: 600; color: var(--text-primary);">
                            ₹${formatCurrency(s.current_or_exit_value || 0)}
                        </td>
                        <td style="text-align: right; font-family: monospace; font-weight: 700; color: ${stintColor};">
                            ${formatSignedCurrency(stintPnl, true)}
                        </td>
                        <td style="text-align: right; font-family: monospace; font-weight: 700; color: ${stintColor};">
                            ${formatPercent(stintPnlPct, true)}
                        </td>
                        <td style="text-align: right; font-family: monospace; font-weight: 700; color: ${totalColor};">
                            ${formatSignedCurrency(totalPnl, true)}
                        </td>
                        <td style="text-align: right; font-family: monospace; font-weight: 700; color: ${totalColor};">
                            ${formatPercent(totalPnlPct, true)}
                        </td>
                    </tr>
                `;
            });
            tbody.innerHTML = html;
        }

        // Consolidated Total in tfoot (scoped to active filter/search when applied)
        if (tfoot) {
            const isFiltered = currentConsolidatedFilter !== 'all' || Boolean(consolidatedSearchQuery);
            let totInvested = Number(summary.total_invested || 0);
            let totValue = Number(summary.total_value || 0);
            let totPnl = Number(summary.consolidated_pnl || 0);
            let totPnlPct = Number(summary.consolidated_pnl_percent || 0);
            let totCount = summary.total_participated ?? allStocks.length;

            if (isFiltered) {
                totInvested = filtered.reduce((acc, s) => acc + Number(s.invested || 0), 0);
                totValue = filtered.reduce((acc, s) => acc + Number(s.current_or_exit_value || 0), 0);
                totPnl = filtered.reduce((acc, s) => acc + Number(s.pnl || 0), 0);
                totPnlPct = totInvested > 0 ? Number(((totPnl / totInvested) * 100).toFixed(2)) : 0;
                totCount = filtered.length;
            }

            const totPnlColor = totPnl >= 0 ? '#10b981' : '#ef4444';
            const scopeParts = [];
            if (currentConsolidatedFilter === 'holding') scopeParts.push('Active Holding');
            else if (currentConsolidatedFilter === 'exited') scopeParts.push('Exited');
            if (consolidatedSearchQuery) scopeParts.push(`Search: "${escapeHtml(consolidatedSearchQuery)}"`);
            const scopeLabel = isFiltered
                ? `📊 Consolidated Portfolio Total (${scopeParts.join(' · ')} — ${totCount} matching)`
                : `📊 Consolidated Portfolio Total (${totCount} participated stocks)`;

            tfoot.innerHTML = `
                <tr style="background: var(--bg-subtle, rgba(255,255,255,0.04));">
                    <td colspan="6" style="text-align: left; padding: 12px 14px; font-weight: 700; color: var(--text-primary);">
                        ${scopeLabel}
                    </td>
                    <td style="text-align: right; font-family: monospace; padding: 12px 8px; font-weight: 700; color: var(--text-primary);">
                        ₹${formatCurrency(totInvested)}
                    </td>
                    <td style="text-align: right; font-family: monospace; padding: 12px 8px; font-weight: 700; color: var(--text-primary);">
                        ₹${formatCurrency(totValue)}
                    </td>
                    <td style="text-align: right; font-family: monospace; padding: 12px 8px; font-weight: 700; color: ${totPnlColor};">
                        ${formatSignedCurrency(totPnl, true)}
                    </td>
                    <td style="text-align: right; font-family: monospace; padding: 12px 8px; font-weight: 700; color: ${totPnlColor};">
                        ${formatPercent(totPnlPct, true)}
                    </td>
                    <td style="text-align: right; font-family: monospace; padding: 12px 8px; font-weight: 700; color: ${totPnlColor};">
                        ${formatSignedCurrency(totPnl, true)}
                    </td>
                    <td style="text-align: right; font-family: monospace; padding: 12px 8px; font-weight: 700; color: ${totPnlColor};">
                        ${formatPercent(totPnlPct, true)}
                    </td>
                </tr>
            `;
        }
    }

    // =========================================================================
    // 5B. WALLET ACTIVITY LOG TRANSACTIONS MODAL
    // Shows all stock buy/sell order details with consolidated total amount and charges
    // =========================================================================
    let currentLogTradesState = {
        log: null,
        run: null,
        trades: [],
        filter: 'all',
        query: '',
        fromDate: null,
        toDate: null,
        scope: 'all'
    };

    function hasLogTransactions(log, strategy) {
        if (!log || !strategy) return false;
        if (log.type === 'PORTFOLIO_INIT' || log.type === 'REBALANCE_EXECUTED') return true;
        if (log.run_id) return true;
        if (log.type === 'INITIAL_DEPOSIT' && strategy.runs && strategy.runs.length > 0) return true;
        return false;
    }

    function getLogTransactions(log, strategy) {
        if (!log || !strategy) return { run: null, trades: [] };
        const runs = strategy.runs || [];
        let matchedRun = null;

        // 1. Match run by run_id
        if (log.run_id) {
            matchedRun = runs.find(r => r.run_id === log.run_id);
        }
        // 2. Match by run_number
        if (!matchedRun && log.run_number !== undefined && log.run_number !== null) {
            matchedRun = runs.find(r => r.run_number === log.run_number);
        }
        // 3. Match by notes regex (e.g. "Rebalance #1")
        if (!matchedRun && log.notes) {
            const m = log.notes.match(/Rebalance #(\d+)/i);
            if (m) {
                const num = parseInt(m[1], 10);
                matchedRun = runs.find(r => r.run_number === num || (r.title && r.title.includes('#' + num)));
            }
        }
        // 4. Match by log type
        if (!matchedRun) {
            if (log.type === 'PORTFOLIO_INIT' || log.type === 'INITIAL_DEPOSIT') {
                matchedRun = runs.find(r => r.run_type === 'INIT') || runs[0];
            } else if (log.type === 'REBALANCE_EXECUTED') {
                const rebalRuns = runs.filter(r => r.run_type === 'REBALANCE');
                if (rebalRuns.length > 0) {
                    matchedRun = rebalRuns[rebalRuns.length - 1];
                }
            }
        }

        if (!matchedRun) return { run: null, trades: [] };
        return { run: matchedRun, trades: getTransactionsForRun(matchedRun, strategy) };
    }

    function getTransactionsForRun(run, strategy) {
        if (!run || !strategy) return [];
        const runs = strategy.runs || [];
        const runIdx = runs.indexOf(run);
        const snapshot = run.portfolio_snapshot || {};
        const runIsoDate = normalizeToIsoYMD(run.executed_date || run.scheduled_date || '');
        const runDate = formatDateDisplay(run.executed_date || run.scheduled_date || '');
        const isInit = run.run_type === 'INIT' || runIdx === 0;
        const isWithdraw = run.run_type === 'WITHDRAWAL';
        const runTitle = isInit ? 'Init' : (run.title || (isWithdraw ? 'Withdrawal' : `Rebalance #${runIdx}`));

        // 1. Check if pre-calculated transactions exist
        if (snapshot.transactions && Array.isArray(snapshot.transactions) && snapshot.transactions.length > 0) {
            return snapshot.transactions.map(t => {
                let pnl = t.pnl;
                let pnlPct = t.pnl_percent;
                if (pnl == null && t.action === 'SELL') {
                    const price = Number(t.price || 0);
                    const qty = Number(t.quantity || 0);
                    const buyP = Number(t.buy_price || t.average_price || 0);
                    if (buyP > 0) {
                        pnl = (price - buyP) * qty;
                        pnlPct = ((price - buyP) / buyP) * 100;
                    }
                }
                return {
                    ...t,
                    pnl: pnl != null ? Math.round(Number(pnl) * 100) / 100 : null,
                    pnl_percent: pnlPct != null ? Math.round(Number(pnlPct) * 100) / 100 : null,
                    run_index: runIdx,
                    run_title: t.run_title || runTitle,
                    run_date: runDate,
                    run_iso_date: runIsoDate
                };
            });
        }
        if (run.transactions && Array.isArray(run.transactions) && run.transactions.length > 0) {
            return run.transactions.map(t => {
                let pnl = t.pnl;
                let pnlPct = t.pnl_percent;
                if (pnl == null && t.action === 'SELL') {
                    const price = Number(t.price || 0);
                    const qty = Number(t.quantity || 0);
                    const buyP = Number(t.buy_price || t.average_price || 0);
                    if (buyP > 0) {
                        pnl = (price - buyP) * qty;
                        pnlPct = ((price - buyP) / buyP) * 100;
                    }
                }
                return {
                    ...t,
                    pnl: pnl != null ? Math.round(Number(pnl) * 100) / 100 : null,
                    pnl_percent: pnlPct != null ? Math.round(Number(pnlPct) * 100) / 100 : null,
                    run_index: runIdx,
                    run_title: t.run_title || runTitle,
                    run_date: runDate,
                    run_iso_date: runIsoDate
                };
            });
        }

        // 2. Fallback: derive trades dynamically from holdings, changes, and exited_stocks
        const trades = [];

        if (isInit) {
            const holdings = snapshot.holdings || [];
            holdings.forEach(h => {
                const qty = Number(h.quantity || 0);
                const price = Number(h.buy_price || h.current_price || 0);
                const amt = Number(h.invested || (qty * price));
                const fee = Number(h.fee || (amt * 0.0010));
                trades.push({
                    symbol: h.symbol,
                    action: 'BUY',
                    action_label: `BUY (${qty})`,
                    quantity: qty,
                    price: price,
                    amount: Math.round(amt * 100) / 100,
                    fee: Math.round(fee * 100) / 100,
                    trade_type: 'INITIAL_BUY',
                    notes: 'Initial Portfolio Allocation',
                    run_index: runIdx,
                    run_title: runTitle,
                    run_date: runDate
                });
            });
        } else {
            const prevRun = runIdx > 0 ? runs[runIdx - 1] : null;
            const prevHoldings = (prevRun && prevRun.portfolio_snapshot && prevRun.portfolio_snapshot.holdings) || [];
            const prevMap = {};
            prevHoldings.forEach(h => { prevMap[h.symbol] = h; });

            const currHoldings = snapshot.holdings || [];
            const currMap = {};
            currHoldings.forEach(h => { currMap[h.symbol] = h; });

            const exited = run.exited_stocks || snapshot.exited_stocks || (snapshot.changes && snapshot.changes.exited_stocks) || [];
            const exitedSyms = new Set();

            // Exits
            exited.forEach(ex => {
                exitedSyms.add(ex.symbol);
                const qty = Number(ex.quantity || 0);
                const price = Number(ex.exit_price || ex.average_price || 0);
                const amt = Number(ex.exit_value || (qty * price));
                const fee = Number(ex.fee || (amt * 0.0010));
                const avgPrice = Number(ex.average_price || ex.buy_price || 0);
                let pnl = ex.pnl;
                let pnlPct = ex.pnl_percent;
                if (pnl == null && avgPrice > 0) {
                    pnl = (price - avgPrice) * qty;
                    pnlPct = ((price - avgPrice) / avgPrice) * 100;
                }
                trades.push({
                    symbol: ex.symbol,
                    action: 'SELL',
                    action_label: 'SELL (Exit)',
                    quantity: qty,
                    price: price,
                    amount: Math.round(amt * 100) / 100,
                    fee: Math.round(fee * 100) / 100,
                    pnl: pnl != null ? Math.round(Number(pnl) * 100) / 100 : null,
                    pnl_percent: pnlPct != null ? Math.round(Number(pnlPct) * 100) / 100 : null,
                    trade_type: 'EXIT_SELL',
                    notes: 'Exit (Dropped Rank)',
                    run_index: runIdx,
                    run_title: runTitle,
                    run_date: runDate
                });
            });

            // Any removed symbols not captured in exited list
            prevHoldings.forEach(prevH => {
                if (!currMap[prevH.symbol] && !exitedSyms.has(prevH.symbol)) {
                    const qty = Number(prevH.quantity || 0);
                    const price = Number(prevH.current_price || prevH.buy_price || 0);
                    const amt = Number(qty * price);
                    const avgPrice = Number(prevH.average_price || prevH.buy_price || price);
                    const pnl = (price - avgPrice) * qty;
                    const pnlPct = avgPrice > 0 ? ((price - avgPrice) / avgPrice) * 100 : 0;
                    trades.push({
                        symbol: prevH.symbol,
                        action: 'SELL',
                        action_label: 'SELL (Exit)',
                        quantity: qty,
                        price: price,
                        amount: Math.round(amt * 100) / 100,
                        fee: Math.round(amt * 0.0010 * 100) / 100,
                        pnl: Math.round(pnl * 100) / 100,
                        pnl_percent: Math.round(pnlPct * 100) / 100,
                        trade_type: 'EXIT_SELL',
                        notes: 'Exit (Dropped Rank)',
                        run_index: runIdx,
                        run_title: runTitle,
                        run_date: runDate
                    });
                }
            });

            // Trims and Buys
            currHoldings.forEach(currH => {
                const sym = currH.symbol;
                const prevH = prevMap[sym];
                const prevQ = prevH ? Number(prevH.quantity || 0) : 0;
                const currQ = Number(currH.quantity || 0);
                const price = Number(currH.current_price || currH.buy_price || 0);

                if (currQ < prevQ) {
                    const trimQty = prevQ - currQ;
                    const amt = trimQty * price;
                    const avgPrice = Number(prevH ? (prevH.average_price || prevH.buy_price || price) : price);
                    const pnl = (price - avgPrice) * trimQty;
                    const pnlPct = avgPrice > 0 ? ((price - avgPrice) / avgPrice) * 100 : 0;
                    trades.push({
                        symbol: sym,
                        action: 'SELL',
                        action_label: `TRIM (-${trimQty})`,
                        quantity: trimQty,
                        price: price,
                        amount: Math.round(amt * 100) / 100,
                        fee: Math.round(amt * 0.0010 * 100) / 100,
                        pnl: Math.round(pnl * 100) / 100,
                        pnl_percent: Math.round(pnlPct * 100) / 100,
                        trade_type: 'TRIM_SELL',
                        notes: `Trim Overweight (-${trimQty} shares)`,
                        run_index: runIdx,
                        run_title: runTitle,
                        run_date: runDate
                    });
                } else if (currQ > prevQ) {
                    const buyQty = currQ - prevQ;
                    const amt = buyQty * price;
                    const isNew = !prevH || prevQ === 0;
                    trades.push({
                        symbol: sym,
                        action: 'BUY',
                        action_label: isNew ? `BUY (${currQ})` : `BUY (+${buyQty})`,
                        quantity: buyQty,
                        price: price,
                        amount: Math.round(amt * 100) / 100,
                        fee: Math.round(amt * 0.0010 * 100) / 100,
                        trade_type: isNew ? 'NEW_BUY' : 'ADD_BUY',
                        notes: isNew ? 'New Entry' : `Rebalance Addition (+${buyQty} shares)`,
                        run_index: runIdx,
                        run_title: runTitle,
                        run_date: runDate
                    });
                }
            });
        }

        return trades.map(t => ({
            ...t,
            run_iso_date: t.run_iso_date || runIsoDate
        }));
    }

    function getAllStrategyTrades(strategy) {
        if (!strategy) return [];
        const runs = strategy.runs || [];
        let all = [];
        runs.forEach(r => {
            const list = getTransactionsForRun(r, strategy);
            all = all.concat(list);
        });
        return all;
    }

    function openLogTransactionsModal(optParam) {
        if (!currentStrategy) return;
        ensureModalsAttachedToBody();

        const runs = currentStrategy.runs || [];
        if (runs.length === 0) {
            alertToast('No strategy runs or transactions recorded yet.', 'warning');
            return;
        }

        // Determine initial run index:
        // Priority: optParam (if number or logId) -> selectedRunIndex -> latest run
        let initialRunIdx = null;
        if (typeof optParam === 'number' && optParam >= 0 && optParam < runs.length) {
            initialRunIdx = optParam;
        } else if (typeof optParam === 'string' && optParam.startsWith('log_')) {
            const logs = currentStrategy.capital_logs || [];
            const log = logs.find(l => l.id === optParam);
            if (log) {
                const { run } = getLogTransactions(log, currentStrategy);
                if (run) initialRunIdx = runs.indexOf(run);
            }
        }

        if (initialRunIdx == null || initialRunIdx < 0 || initialRunIdx >= runs.length) {
            if (selectedRunIndex != null && selectedRunIndex >= 0 && selectedRunIndex < runs.length) {
                initialRunIdx = selectedRunIndex;
            } else {
                initialRunIdx = runs.length - 1;
            }
        }

        const modal = document.getElementById('walletLogTransactionsModal');
        if (!modal) return;

        // Reset search & filter
        const searchInput = document.getElementById('wltSearchInput');
        if (searchInput) searchInput.value = '';
        currentLogTradesState.filter = 'all';
        currentLogTradesState.query = '';
        const typeSelect = document.getElementById('wltTypeFilterSelect');
        if (typeSelect) typeSelect.value = 'all';

        // Populate Scope Dropdown
        const scopeSelect = document.getElementById('wltScopeSelect');
        if (scopeSelect) {
            let optsHtml = `<option value="all">🌐 All Transactions (Entire History)</option>`;
            runs.forEach((r, idx) => {
                const isInit = r.run_type === 'INIT' || idx === 0;
                const isWithdraw = r.run_type === 'WITHDRAWAL';
                const title = isInit ? 'Init' : (r.title || (isWithdraw ? 'Withdrawal' : `Rebalance #${idx}`));
                const dateStr = formatDateDisplay(r.executed_date || r.scheduled_date || '');
                const icon = isInit ? '🚀' : (isWithdraw ? '💸' : '🔄');
                optsHtml += `<option value="${idx}">${icon} ${title} (${dateStr})</option>`;
            });
            scopeSelect.innerHTML = optsHtml;
            // Initially select the active/selected rebalance or init milestone
            scopeSelect.value = String(initialRunIdx);
        }

        // Reset date filter
        const fromInput = document.getElementById('wltFromDate');
        const toInput = document.getElementById('wltToDate');
        if (fromInput) fromInput.value = '';
        if (toInput) toInput.value = '';
        currentLogTradesState.fromDate = null;
        currentLogTradesState.toDate = null;

        // Load trades for initial scope
        changeLogTransactionsScope(String(initialRunIdx));

        modal.style.display = 'flex';
    }

    function changeLogTransactionsScope(scopeVal) {
        if (!currentStrategy) return;
        const runs = currentStrategy.runs || [];
        let trades = [];
        let badgeText = 'Selected Run';
        let subText = '';

        const dateRangeEl = document.getElementById('wltDateRangeContainer');
        if (scopeVal === 'all') {
            trades = getAllStrategyTrades(currentStrategy);
            badgeText = `All Transactions (${runs.length} Runs)`;
            subText = `${currentStrategy.name} · Complete strategy transaction history across all milestones`;
            currentLogTradesState.scope = 'all';
            currentLogTradesState.activeRunIndex = null;
            if (dateRangeEl) dateRangeEl.style.display = 'inline-flex';
        } else {
            const runIdx = parseInt(scopeVal, 10);
            const run = runs[runIdx] || runs[0];
            trades = getTransactionsForRun(run, currentStrategy);
            const isInit = run && (run.run_type === 'INIT' || runIdx === 0);
            const title = isInit ? 'Init' : (run ? run.title || `Rebalance #${runIdx}` : 'Run');
            const dateStr = run ? formatDateDisplay(run.executed_date || run.scheduled_date || '') : '';
            badgeText = `${title} (${dateStr})`;
            subText = `${currentStrategy.name} · Milestone: ${title} · Executed: ${dateStr}`;
            currentLogTradesState.scope = scopeVal;
            currentLogTradesState.activeRunIndex = runIdx;
            if (dateRangeEl) dateRangeEl.style.display = 'none';
        }

        currentLogTradesState.trades = trades;

        // Update Modal Badges & Subtitle
        const runBadge = document.getElementById('wltModalRunBadge');
        if (runBadge) {
            runBadge.innerText = badgeText;
            runBadge.style.display = 'inline-block';
        }
        const subEl = document.getElementById('wltModalSubtitle');
        if (subEl) {
            subEl.innerText = subText;
        }

        // Render Table & Footer
        renderLogTransactionsTable();
    }

    function handleLogTransactionsDateChange() {
        const fromInput = document.getElementById('wltFromDate');
        const toInput = document.getElementById('wltToDate');
        currentLogTradesState.fromDate = fromInput ? fromInput.value.trim() : null;
        currentLogTradesState.toDate = toInput ? toInput.value.trim() : null;
        renderLogTransactionsTable();
    }

    function clearLogTransactionsDateFilter() {
        const fromInput = document.getElementById('wltFromDate');
        const toInput = document.getElementById('wltToDate');
        if (fromInput) fromInput.value = '';
        if (toInput) toInput.value = '';
        currentLogTradesState.fromDate = null;
        currentLogTradesState.toDate = null;
        renderLogTransactionsTable();
    }

    function updateLogTransactionsKPIs(trades) {
        const totalTrades = trades.length;
        const buyTrades = trades.filter(t => t.action === 'BUY');
        const sellTrades = trades.filter(t => t.action === 'SELL' || t.type === 'WITHDRAWAL' || t.action === 'WITHDRAW');
        const totalBuyAmt = buyTrades.reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
        const totalSellAmt = sellTrades.reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
        const totalCharges = trades.reduce((sum, t) => sum + (Number(t.fee) || 0), 0);

        // Realized P&L from closed positions (exits & trims)
        const sellTradesWithPnl = sellTrades.filter(t => t.pnl != null);
        const totalRealizedPnl = sellTradesWithPnl.reduce((sum, t) => sum + Number(t.pnl || 0), 0);
        const totalSoldCost = sellTradesWithPnl.reduce((sum, t) => sum + (Number(t.amount || 0) - Number(t.pnl || 0)), 0);
        const totalPnlPct = totalSoldCost > 0 ? ((totalRealizedPnl / totalSoldCost) * 100) : 0;

        const countEl = document.getElementById('wltSummaryTradesCount');
        if (countEl) countEl.innerText = `${totalTrades} ${totalTrades === 1 ? 'trade' : 'trades'}`;

        const breakdownEl = document.getElementById('wltSummaryTradesBreakdown');
        if (breakdownEl) breakdownEl.innerText = `${buyTrades.length} BUY · ${sellTrades.length} SELL`;

        const buyAmtEl = document.getElementById('wltSummaryBuyAmount');
        if (buyAmtEl) buyAmtEl.innerText = `₹${formatCurrency(totalBuyAmt)}`;

        const sellAmtEl = document.getElementById('wltSummarySellAmount');
        if (sellAmtEl) sellAmtEl.innerText = `₹${formatCurrency(totalSellAmt)}`;

        const pnlEl = document.getElementById('wltSummaryPnl');
        const pnlSubEl = document.getElementById('wltSummaryPnlSubtitle');
        if (pnlEl) {
            if (sellTrades.length === 0) {
                pnlEl.innerText = '₹0.00';
                pnlEl.style.color = 'var(--text-secondary)';
                if (pnlSubEl) pnlSubEl.innerText = 'No closed positions yet';
            } else {
                const isPos = totalRealizedPnl >= 0;
                const sign = isPos ? '+' : '';
                pnlEl.innerText = `${sign}₹${formatCurrency(totalRealizedPnl)} (${sign}${totalPnlPct.toFixed(2)}%)`;
                pnlEl.style.color = isPos ? '#10b981' : '#ef4444';
                if (pnlSubEl) pnlSubEl.innerText = `${sellTrades.length} closed position${sellTrades.length === 1 ? '' : 's'}`;
            }
        }

        const chargesEl = document.getElementById('wltSummaryCharges');
        if (chargesEl) chargesEl.innerText = `₹${formatCurrency(totalCharges)}`;

        // Update Dropdown Option Counts
        const optAll = document.getElementById('wltOptAll');
        if (optAll) optAll.textContent = `All (${totalTrades})`;
        const optBuy = document.getElementById('wltOptBuy');
        if (optBuy) optBuy.textContent = `Buy (${buyTrades.length})`;
        const optSell = document.getElementById('wltOptSell');
        if (optSell) optSell.textContent = `Sell (${sellTrades.length})`;
    }

    function closeLogTransactionsModal() {
        const modal = document.getElementById('walletLogTransactionsModal');
        if (modal) modal.style.display = 'none';
    }

    function renderLogTransactionsTable() {
        const tbody = document.getElementById('wltTransactionsTbody');
        const tfoot = document.getElementById('wltTransactionsTfoot');
        if (!tbody || !tfoot) return;

        const { trades, filter, query, fromDate, toDate, scope } = currentLogTradesState;
        let filtered = trades.slice();

        // 1. Filter by Date Range (when scope is all transactions)
        if (scope === 'all') {
            const fromIso = normalizeToIsoYMD(fromDate);
            const toIso = normalizeToIsoYMD(toDate);
            if (fromIso) {
                filtered = filtered.filter(t => {
                    const d = normalizeToIsoYMD(t.run_iso_date || t.date || t.executed_date || t.run_date);
                    return !d || d >= fromIso;
                });
            }
            if (toIso) {
                filtered = filtered.filter(t => {
                    const d = normalizeToIsoYMD(t.run_iso_date || t.date || t.executed_date || t.run_date);
                    return !d || d <= toIso;
                });
            }
        }

        // Update KPI Cards and Pill Counts for active date-filtered trades
        updateLogTransactionsKPIs(filtered);

        // 2. Filter by BUY / SELL
        if (filter === 'buy') {
            filtered = filtered.filter(t => t.action === 'BUY');
        } else if (filter === 'sell') {
            filtered = filtered.filter(t => t.action === 'SELL' || t.type === 'WITHDRAWAL' || t.action === 'WITHDRAW');
        }

        // 3. Filter by search query (symbol, action_label, notes, comments, or run_title)
        if (query && query.trim()) {
            const q = query.trim().toUpperCase();
            filtered = filtered.filter(t => 
                (t.symbol || '').toUpperCase().includes(q) ||
                (t.notes || '').toUpperCase().includes(q) ||
                (t.comments || '').toUpperCase().includes(q) ||
                (t.action_label || '').toUpperCase().includes(q) ||
                (t.run_title || '').toUpperCase().includes(q)
            );
        }

        if (filtered.length === 0) {
            tbody.innerHTML = `<tr><td colspan="10" style="text-align: center; padding: 28px; color: var(--text-secondary);">No transactions match your search/filter criteria.</td></tr>`;
            tfoot.innerHTML = '';
            return;
        }

        // Build Rows
        let rowsHtml = '';
        let totQty = 0;
        let totAmount = 0;
        let totFee = 0;
        let totBuy = 0;
        let totSell = 0;
        let totRealizedPnl = 0;
        let totSoldCost = 0;
        let buyCount = 0;
        let sellCount = 0;

        filtered.forEach((t, i) => {
            const isBuy = t.action === 'BUY';
            const isWithdraw = t.type === 'WITHDRAWAL' || t.action === 'WITHDRAW' || (t.action_label && t.action_label.includes('WITHDRAW'));
            const isSell = t.action === 'SELL' || isWithdraw;
            const qty = Number(t.quantity || 0);
            const price = Number(t.price || 0);
            const amt = Number(t.amount || (qty * price));
            const fee = Number(t.fee || (amt * 0.0010));
            const pnl = t.pnl != null ? Number(t.pnl) : null;
            const pnlPct = t.pnl_percent != null ? Number(t.pnl_percent) : null;

            totQty += qty;
            totAmount += amt;
            totFee += fee;

            if (isBuy) {
                totBuy += amt;
                buyCount++;
            } else if (isSell) {
                totSell += amt;
                sellCount++;
                if (pnl != null) {
                    totRealizedPnl += pnl;
                    totSoldCost += (amt - pnl);
                }
            }

            let badgeBg = isBuy ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)';
            let badgeColor = isBuy ? '#10b981' : '#ef4444';
            let badgeBorder = isBuy ? 'rgba(16, 185, 129, 0.3)' : 'rgba(239, 68, 68, 0.3)';
            const wdrMode = t.withdrawal_type || '';
            const wdrToWallet = wdrMode === 'TO_WALLET';
            if (isWithdraw) {
                badgeBg = wdrToWallet ? 'rgba(16, 185, 129, 0.14)' : 'rgba(245, 158, 11, 0.15)';
                badgeColor = wdrToWallet ? '#10b981' : '#f59e0b';
                badgeBorder = wdrToWallet ? 'rgba(16, 185, 129, 0.35)' : 'rgba(245, 158, 11, 0.35)';
            }
            const wdrTypeTag = isWithdraw && (t.withdrawal_type_label || wdrMode)
                ? ` · ${t.withdrawal_type_label || (wdrToWallet ? 'To Wallet' : 'Out of Wallet')}`
                : '';
            const actionLabel = isWithdraw ? `${t.action_label || 'WITHDRAW'}${wdrTypeTag}` : (t.action_label || t.action || 'TRADE');

            let pnlHtml = `<span style="color: var(--text-secondary); font-size: 11px;">—</span>`;
            if (isSell && pnl != null) {
                const isPnlPos = pnl >= 0;
                const pColor = isPnlPos ? '#10b981' : '#ef4444';
                const pSign = isPnlPos ? '+' : '';
                pnlHtml = `
                    <div style="font-weight: 700; color: ${pColor};">${pSign}₹${formatCurrency(pnl)}</div>
                    <div style="font-size: 10px; font-weight: 600; color: ${pColor}; opacity: 0.9;">${pSign}${Number(pnlPct || 0).toFixed(2)}%</div>
                `;
            }

            rowsHtml += `
                <tr style="border-bottom: 1px solid var(--border-color);">
                    <td style="text-align: center; color: var(--text-secondary); font-size: 11px;">${i + 1}</td>
                    <td style="font-size: 11.5px; white-space: nowrap;">
                        <span style="font-weight: 600; color: var(--text-primary);">${escapeHtml(t.run_title || 'Run')}</span>
                        <div style="font-size: 10px; color: var(--text-secondary);">${escapeHtml(t.run_date || '')}</div>
                    </td>
                    <td>
                        <strong style="color: var(--text-primary); font-size: 12.5px; font-family: monospace;">${escapeHtml(t.symbol)}</strong>
                    </td>
                    <td style="text-align: center;">
                        <span style="display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 11px; font-weight: 700; background: ${badgeBg}; color: ${badgeColor}; border: 1px solid ${badgeBorder};">
                            ${escapeHtml(actionLabel)}
                        </span>
                    </td>
                    <td style="text-align: right; font-family: monospace; font-size: 12px; font-weight: 600;">
                        ${qty.toLocaleString('en-IN')}
                    </td>
                    <td style="text-align: right; font-family: monospace; font-size: 12px; color: var(--text-secondary);">
                        ₹${formatCurrency(price)}
                    </td>
                    <td style="text-align: right; font-family: monospace; font-size: 12px; font-weight: 700; color: ${badgeColor};">
                        ₹${formatCurrency(amt)}
                    </td>
                    <td style="text-align: right; font-family: monospace; font-size: 12px;">
                        ${pnlHtml}
                    </td>
                    <td style="text-align: right; font-family: monospace; font-size: 11.5px; color: var(--text-secondary);">
                        ₹${formatCurrency(fee)}
                    </td>
                    <td style="font-size: 11.5px; color: var(--text-secondary);">
                        ${escapeHtml(t.notes || t.comments || '—')}
                    </td>
                </tr>
            `;
        });

        tbody.innerHTML = rowsHtml;

        // Table Footer with Consolidated Totals & P&L
        const totPnlPct = totSoldCost > 0 ? ((totRealizedPnl / totSoldCost) * 100) : 0;
        const isTotPos = totRealizedPnl >= 0;
        const totPnlColor = isTotPos ? '#10b981' : '#ef4444';
        const totPnlSign = isTotPos ? '+' : '';
        const hasSells = sellCount > 0;

        tfoot.innerHTML = `
            <tr style="background: var(--bg-subtle); border-top: 2px solid var(--border-color); font-weight: 700;">
                <td colspan="4" style="padding: 10px 14px;">
                    <div style="font-size: 12.5px; color: var(--text-primary); font-weight: 700;">Consolidated Totals</div>
                    <div style="font-size: 11px; font-weight: normal; color: var(--text-secondary); margin-top: 2px;">
                        ${filtered.length} ${filtered.length === 1 ? 'Trade' : 'Trades'} (${buyCount} BUY, ${sellCount} SELL)
                    </div>
                </td>
                <td style="text-align: right; font-family: monospace; font-size: 12px; font-weight: 700; padding: 10px 12px; color: var(--text-primary);">
                    ${totQty.toLocaleString('en-IN')} shares
                </td>
                <td style="text-align: right; color: var(--text-secondary); padding: 10px 12px;">—</td>
                <td style="text-align: right; font-family: monospace; padding: 10px 12px;">
                    <div style="font-size: 13px; font-weight: 700; color: var(--text-primary); white-space: nowrap;">₹${formatCurrency(totAmount)}</div>
                    <div style="font-size: 10px; font-weight: normal; color: var(--text-secondary); margin-top: 2px; white-space: nowrap;">
                        Buy: ₹${formatCurrency(totBuy)} · Sell: ₹${formatCurrency(totSell)}
                    </div>
                    ${hasSells ? `
                    <div style="font-size: 10.5px; font-weight: 700; color: ${totPnlColor}; margin-top: 3px; white-space: nowrap;">
                        P&L: ${totPnlSign}₹${formatCurrency(totRealizedPnl)} (${totPnlSign}${totPnlPct.toFixed(2)}%)
                    </div>` : ''}
                </td>
                <td style="text-align: right; font-family: monospace; padding: 10px 12px;">
                    ${hasSells ? `
                    <div style="font-size: 13px; font-weight: 700; color: ${totPnlColor};">${totPnlSign}₹${formatCurrency(totRealizedPnl)}</div>
                    <div style="font-size: 10px; font-weight: 600; color: ${totPnlColor}; margin-top: 2px;">
                        ${totPnlSign}${totPnlPct.toFixed(2)}%
                    </div>` : `<span style="color: var(--text-secondary); font-weight: normal; font-size: 11px;">—</span>`}
                </td>
                <td style="text-align: right; font-family: monospace; font-size: 13px; color: #f59e0b; font-weight: 700; padding: 10px 12px;">
                    ₹${formatCurrency(totFee)}
                </td>
                <td style="font-size: 11px; font-weight: normal; color: var(--text-secondary); padding: 10px 14px;">
                    0.10% total transaction charges
                </td>
            </tr>
        `;
    }

    function filterLogTransactionsTable(type) {
        currentLogTradesState.filter = type || 'all';
        const sel = document.getElementById('wltTypeFilterSelect');
        if (sel && sel.value !== currentLogTradesState.filter) {
            sel.value = currentLogTradesState.filter;
        }
        renderLogTransactionsTable();
    }

    function handleLogTransactionsSearch() {
        const input = document.getElementById('wltSearchInput');
        currentLogTradesState.query = (input ? input.value : '') || '';
        renderLogTransactionsTable();
    }

    // =========================================================================
    // 5C. PERFORMANCE GRAPH & VALUATION DRILLDOWN ENGINE
    // Evaluates invested capital vs portfolio value with drawdown and momentum KPIs
    // =========================================================================
    let currentPerformanceGraphState = {
        strategyId: null,
        jobId: null,
        pollTimer: null,
        chartInstance: null,
        data: null,
        negTab: 'day',
        isMinimized: false,
        elapsedSeconds: 0,
        elapsedTimer: null
    };

    async function openPerformanceGraphModal(forceRefresh = false) {
        if (!currentStrategy) {
            alertToast('Please select a momentum smallcase strategy first.', 'error');
            return;
        }

        const runs = currentStrategy.runs || [];
        if (runs.length === 0) {
            alertToast('Cannot generate graph for an uninitialized smallcase. Please run Init first.', 'warning');
            return;
        }

        ensureModalsAttachedToBody();

        const modal = document.getElementById('performanceGraphModal');
        const dock = document.getElementById('mscPerformanceGraphDock');
        if (!modal) return;

        // Reset state if strategy changed
        if (currentPerformanceGraphState.strategyId !== currentStrategy.id) {
            if (currentPerformanceGraphState.pollTimer) clearInterval(currentPerformanceGraphState.pollTimer);
            if (currentPerformanceGraphState.elapsedTimer) clearInterval(currentPerformanceGraphState.elapsedTimer);
            currentPerformanceGraphState.jobId = null;
            currentPerformanceGraphState.data = null;
            currentPerformanceGraphState.strategyId = currentStrategy.id;
        }

        currentPerformanceGraphState.isMinimized = false;
        if (dock) dock.style.display = 'none';
        modal.style.display = 'flex';

        // Set Badges
        const stratBadge = document.getElementById('pgModalStratBadge');
        if (stratBadge) stratBadge.innerText = currentStrategy.name;

        const subEl = document.getElementById('pgModalSubtitle');
        if (subEl) subEl.innerText = `${currentStrategy.name} · Scheduled Day: ${currentStrategy.rebalance_day}th · Initial Capital: ₹${formatCurrency(currentStrategy.amount_to_invest)}`;

        // If we already have fresh data and not forceRefresh, render immediately
        if (!forceRefresh && currentPerformanceGraphState.data && currentPerformanceGraphState.data.strategy_id === currentStrategy.id) {
            renderPerformanceGraph(currentPerformanceGraphState.data);
            return;
        }

        // Show Loading State
        const loadingState = document.getElementById('pgLoadingState');
        const contentState = document.getElementById('pgContentState');
        const alreadyNotice = document.getElementById('pgAlreadyRunningNotice');
        if (loadingState) loadingState.style.display = 'block';
        if (contentState) contentState.style.display = 'none';
        if (alreadyNotice) alreadyNotice.style.display = 'none';

        const progressEl = document.getElementById('pgLoadingProgress');
        if (progressEl) progressEl.innerText = 'Evaluating stock prices (Priority 1: DB, Priority 2: Live Provider)...';

        // Start elapsed seconds timer
        currentPerformanceGraphState.elapsedSeconds = 0;
        if (currentPerformanceGraphState.elapsedTimer) clearInterval(currentPerformanceGraphState.elapsedTimer);
        currentPerformanceGraphState.elapsedTimer = setInterval(() => {
            currentPerformanceGraphState.elapsedSeconds++;
            const dockStatus = document.getElementById('pgDockStatus');
            if (dockStatus && currentPerformanceGraphState.isMinimized) {
                dockStatus.innerText = `⏳ Calculating... (${currentPerformanceGraphState.elapsedSeconds}s)`;
            }
        }, 1000);

        try {
            const res = await safeFetchJson(`/api/momentum-smallcases/strategies/${encodeURIComponent(currentStrategy.id)}/performance-graph`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ force_refresh: forceRefresh })
            });

            if (!res.success) {
                if (progressEl) progressEl.innerText = `❌ Error: ${res.error || 'Failed to start calculation'}`;
                return;
            }

            if (res.already_running) {
                if (alreadyNotice) alreadyNotice.style.display = 'block';
                if (progressEl) progressEl.innerText = '⏳ Already calculating for smallcase. Attaching to existing background calculation...';
            }

            // If completed from cache
            if (res.status === 'COMPLETED' && res.data) {
                if (currentPerformanceGraphState.elapsedTimer) clearInterval(currentPerformanceGraphState.elapsedTimer);
                currentPerformanceGraphState.data = res.data;
                renderPerformanceGraph(res.data);
                return;
            }

            // Running in background -> Start 5-second polling loop
            currentPerformanceGraphState.jobId = res.job_id;
            startPerformanceGraphPolling();

        } catch (err) {
            console.error('Error starting performance graph:', err);
            if (progressEl) progressEl.innerText = `❌ Error: ${err.message || 'Network error'}`;
        }
    }

    function startPerformanceGraphPolling() {
        if (currentPerformanceGraphState.pollTimer) clearInterval(currentPerformanceGraphState.pollTimer);

        // Immediate first check after 1.5s then every 5000ms
        setTimeout(() => checkPerformanceGraphStatus(), 1500);

        currentPerformanceGraphState.pollTimer = setInterval(() => {
            checkPerformanceGraphStatus();
        }, 5000);
    }

    async function checkPerformanceGraphStatus() {
        const jobId = currentPerformanceGraphState.jobId;
        if (!jobId) return;

        try {
            const res = await safeFetchJson(`/api/momentum-smallcases/performance-graph/jobs/${encodeURIComponent(jobId)}`);
            if (!res.success || !res.job) return;

            const job = res.job;
            const progressEl = document.getElementById('pgLoadingProgress');

            if (job.status === 'RUNNING') {
                if (progressEl && job.progress) {
                    progressEl.innerText = job.progress;
                }
                const dockStatus = document.getElementById('pgDockStatus');
                if (dockStatus) {
                    dockStatus.innerText = `⏳ Calculating... (${currentPerformanceGraphState.elapsedSeconds}s)`;
                }
            } else if (job.status === 'COMPLETED') {
                if (currentPerformanceGraphState.pollTimer) clearInterval(currentPerformanceGraphState.pollTimer);
                if (currentPerformanceGraphState.elapsedTimer) clearInterval(currentPerformanceGraphState.elapsedTimer);

                currentPerformanceGraphState.data = job.result;

                const dockStatus = document.getElementById('pgDockStatus');
                if (dockStatus) dockStatus.innerText = '✅ Ready - View Graph';

                if (!currentPerformanceGraphState.isMinimized) {
                    renderPerformanceGraph(job.result);
                }
            } else if (job.status === 'FAILED') {
                if (currentPerformanceGraphState.pollTimer) clearInterval(currentPerformanceGraphState.pollTimer);
                if (currentPerformanceGraphState.elapsedTimer) clearInterval(currentPerformanceGraphState.elapsedTimer);

                if (progressEl) progressEl.innerText = `❌ Calculation failed: ${job.error || 'Unknown error'}`;
                const dockStatus = document.getElementById('pgDockStatus');
                if (dockStatus) dockStatus.innerText = '❌ Failed';
            }
        } catch (err) {
            console.error('Error polling performance graph status:', err);
        }
    }

    function renderPerformanceGraph(data) {
        if (!data) return;

        const loadingState = document.getElementById('pgLoadingState');
        const contentState = document.getElementById('pgContentState');
        if (loadingState) loadingState.style.display = 'none';
        if (contentState) contentState.style.display = 'block';

        const kpis = data.kpis || {};

        // 1. Badges & Headers
        const granBadge = document.getElementById('pgModalGranularityBadge');
        if (granBadge) granBadge.innerText = data.granularity_label || data.granularity;

        const subEl = document.getElementById('pgModalSubtitle');
        if (subEl) {
            subEl.innerText = `${formatDateDisplay(data.start_date)} → ${formatDateDisplay(data.end_date)} (${data.total_days} days) · ${data.points_count} valuation points`;
        }

        const dataCountEl = document.getElementById('pgChartDataCount');
        if (dataCountEl) {
            dataCountEl.innerText = `${data.points_count} data points (${data.granularity_label || data.granularity})`;
        }

        // 2. Top Summary KPI Cards
        const currValEl = document.getElementById('pgKpiCurrentVal');
        if (currValEl) currValEl.innerText = `₹${formatCurrency(kpis.current_value || 0)}`;

        const retSubEl = document.getElementById('pgKpiReturnSub');
        if (retSubEl) {
            const retAmt = kpis.total_return_amount || 0;
            const retPct = kpis.total_return_percent || 0;
            const color = retAmt >= 0 ? '#10b981' : '#ef4444';
            retSubEl.style.color = color;
            retSubEl.innerText = `${formatSignedCurrency(retAmt, true)} (${formatPercent(retPct, true)})`;
        }

        const maxDdEl = document.getElementById('pgKpiMaxDd');
        if (maxDdEl) {
            const dd = kpis.max_drawdown || {};
            maxDdEl.innerText = `${formatPercent(dd.max_drawdown_percent || 0, true)}`;
        }

        const maxDdSubEl = document.getElementById('pgKpiMaxDdSub');
        if (maxDdSubEl) {
            const dd = kpis.max_drawdown || {};
            maxDdSubEl.innerText = `Trough on ${formatDateDisplay(dd.trough_date)} (Peak: ₹${formatCurrency(dd.peak_value)})`;
        }

        // New KPI: Maximum Drilldown Below Investment Capital
        const maxBelowInvEl = document.getElementById('pgKpiMaxBelowInv');
        const maxBelowInvSubEl = document.getElementById('pgKpiMaxBelowInvSub');
        const belowInv = kpis.max_drilldown_below_investment || {};
        if (maxBelowInvEl) {
            if (belowInv.was_ever_below && belowInv.max_deficit_percent < 0) {
                maxBelowInvEl.style.color = '#ef4444';
                maxBelowInvEl.innerText = `${formatPercent(belowInv.max_deficit_percent, true)}`;
            } else {
                maxBelowInvEl.style.color = '#10b981';
                maxBelowInvEl.innerText = '0.00%';
            }
        }
        if (maxBelowInvSubEl) {
            if (belowInv.was_ever_below && belowInv.max_deficit_percent < 0) {
                maxBelowInvSubEl.innerText = `Deepest on ${formatDateDisplay(belowInv.date)} (₹${formatCurrency(belowInv.portfolio_value)} vs ₹${formatCurrency(belowInv.invested)})`;
            } else {
                maxBelowInvSubEl.innerText = 'Never dropped below investment';
            }
        }

        const topGainEl = document.getElementById('pgKpiTopGain');
        const topGainSubEl = document.getElementById('pgKpiTopGainSub');
        const topPos = kpis.top_3_positive || [];
        if (topPos.length > 0) {
            if (topGainEl) topGainEl.innerText = `${formatPercent(topPos[0].change_percent, true)}`;
            if (topGainSubEl) topGainSubEl.innerText = `On ${formatDateDisplay(topPos[0].date)} (+₹${formatCurrency(topPos[0].change_amount)})`;
        } else {
            if (topGainEl) topGainEl.innerText = '—';
            if (topGainSubEl) topGainSubEl.innerText = 'No positive days recorded';
        }

        const cagrEl = document.getElementById('pgKpiCagr');
        if (cagrEl) cagrEl.innerText = `${formatPercent(kpis.cagr || 0, true)}`;

        const winRateSubEl = document.getElementById('pgKpiWinRateSub');
        if (winRateSubEl) {
            winRateSubEl.innerText = `Win Rate: ${formatPercent(kpis.win_rate || 0)} (${kpis.positive_days_count || 0}+ / ${kpis.negative_days_count || 0}-)`;
        }

        // 3. Negative Drilldown Drops / Below Investment Table
        renderNegativeTable();

        // 4. Top 3 Positive Momentum Days Table
        const posTbody = document.getElementById('pgTopPositiveTbody');
        if (posTbody) {
            if (topPos.length === 0) {
                posTbody.innerHTML = `<tr><td colspan="5" style="text-align: center; padding: 14px; color: var(--text-secondary);">No positive momentum days recorded.</td></tr>`;
            } else {
                posTbody.innerHTML = topPos.map(item => `
                    <tr style="border-bottom: 1px solid var(--border-color);">
                        <td style="text-align: center; font-weight: 700; color: #10b981;">#${item.rank}</td>
                        <td style="font-weight: 600; color: var(--text-primary);">${formatDateDisplay(item.date)}</td>
                        <td style="text-align: right; font-family: monospace; font-weight: 700; color: #10b981;">${formatPercent(item.change_percent, true)}</td>
                        <td style="text-align: right; font-family: monospace; color: #10b981;">+₹${formatCurrency(item.change_amount)}</td>
                        <td style="text-align: right; font-family: monospace; font-weight: 600; color: var(--text-primary);">₹${formatCurrency(item.portfolio_value)}</td>
                    </tr>
                `).join('');
            }
        }

        // 5. Consolidated Drawdown Breakdown
        const dd = kpis.max_drawdown || {};
        const maxDdHighlight = document.getElementById('pgMaxDdHighlight');
        if (maxDdHighlight) {
            maxDdHighlight.innerText = `${formatPercent(dd.max_drawdown_percent || 0, true)} (${formatSignedCurrency(dd.drawdown_amount || 0, true)})`;
        }

        const maxDdDetails = document.getElementById('pgMaxDdDetails');
        if (maxDdDetails) {
            maxDdDetails.innerText = `Peak: ₹${formatCurrency(dd.peak_value)} on ${formatDateDisplay(dd.peak_date)}  ➔  Trough: ₹${formatCurrency(dd.trough_value)} on ${formatDateDisplay(dd.trough_date)}`;
        }

        const maxBelowInvHighlight = document.getElementById('pgMaxBelowInvHighlight');
        const maxBelowInvDetails = document.getElementById('pgMaxBelowInvDetails');
        const belowDaysText = document.getElementById('pgBelowInvDaysText');

        if (maxBelowInvHighlight) {
            if (belowInv.was_ever_below && belowInv.max_deficit_percent < 0) {
                maxBelowInvHighlight.style.color = '#ef4444';
                maxBelowInvHighlight.innerText = `${formatPercent(belowInv.max_deficit_percent, true)} (${formatSignedCurrency(belowInv.max_deficit_amount || 0, true)})`;
            } else {
                maxBelowInvHighlight.style.color = '#10b981';
                maxBelowInvHighlight.innerText = '0.00% (₹0.00)';
            }
        }

        if (maxBelowInvDetails) {
            if (belowInv.was_ever_below && belowInv.max_deficit_percent < 0) {
                maxBelowInvDetails.innerText = `Deepest on ${formatDateDisplay(belowInv.date)} · Val: ₹${formatCurrency(belowInv.portfolio_value)} (Inv: ₹${formatCurrency(belowInv.invested)})`;
            } else {
                maxBelowInvDetails.innerText = 'Portfolio was always at or above cumulative capital';
            }
        }

        if (belowDaysText) {
            const count = belowInv.below_investment_days_count || 0;
            belowDaysText.innerText = count > 0 
                ? `Days Below Invested: ${count} days` 
                : 'Days Below Invested: 0 days (100% Above)';
        }

        const peakValText = document.getElementById('pgPeakValuationText');
        if (peakValText) {
            peakValText.innerText = `All-Time Peak: ₹${formatCurrency(kpis.peak_portfolio_value)} (${formatDateDisplay(kpis.peak_date)})`;
        }

        // 6. Dual-Line Chart.js
        renderChartJsInstance(data);
    }

    function renderNegativeTable() {
        const negTbody = document.getElementById('pgTopNegativeTbody');
        const tableTitle = document.getElementById('pgNegTableTitle');
        const colDropHeader = document.getElementById('pgNegColDropHeader');
        const colChangeHeader = document.getElementById('pgNegColChangeHeader');
        const colValHeader = document.getElementById('pgNegColValHeader');
        const btnDay = document.getElementById('pgBtnTabDayDrop');
        const btnBelow = document.getElementById('pgBtnTabBelowInv');

        if (!negTbody) return;

        const kpis = (currentPerformanceGraphState.data && currentPerformanceGraphState.data.kpis) || {};
        const isBelowInv = currentPerformanceGraphState.negTab === 'below_inv';

        if (btnDay && btnBelow) {
            if (isBelowInv) {
                btnDay.style.background = 'transparent';
                btnDay.style.color = 'var(--text-secondary)';
                btnDay.style.fontWeight = '500';
                btnBelow.style.background = 'var(--primary-color, #3b82f6)';
                btnBelow.style.color = '#fff';
                btnBelow.style.fontWeight = '600';
            } else {
                btnDay.style.background = 'var(--primary-color, #3b82f6)';
                btnDay.style.color = '#fff';
                btnDay.style.fontWeight = '600';
                btnBelow.style.background = 'transparent';
                btnBelow.style.color = 'var(--text-secondary)';
                btnBelow.style.fontWeight = '500';
            }
        }

        if (isBelowInv) {
            if (tableTitle) tableTitle.innerText = 'Top 3 Drilldowns Below Investment Capital';
            if (colDropHeader) colDropHeader.innerText = 'DEFICIT %';
            if (colChangeHeader) colChangeHeader.innerText = 'DEFICIT (₹)';
            if (colValHeader) colValHeader.innerText = 'VALUATION (vs CAPITAL)';

            const list = kpis.top_3_below_investment || [];
            if (list.length === 0) {
                negTbody.innerHTML = `<tr><td colspan="5" style="text-align: center; padding: 14px; color: #10b981; font-weight: 500;">✨ Portfolio has never dropped below cumulative investment amount!</td></tr>`;
            } else {
                negTbody.innerHTML = list.map(item => `
                    <tr style="border-bottom: 1px solid var(--border-color);">
                        <td style="text-align: center; font-weight: 700; color: #ef4444;">#${item.rank}</td>
                        <td style="font-weight: 600; color: var(--text-primary);">${formatDateDisplay(item.date)}</td>
                        <td style="text-align: right; font-family: monospace; font-weight: 700; color: #ef4444;">${formatPercent(item.deficit_percent, true)}</td>
                        <td style="text-align: right; font-family: monospace; color: #ef4444;">${formatSignedCurrency(item.deficit_amount, true)}</td>
                        <td style="text-align: right; font-family: monospace; font-weight: 600; color: var(--text-primary);">₹${formatCurrency(item.portfolio_value)} <span style="font-size: 10.5px; color: var(--text-secondary);">(Inv: ₹${formatCurrency(item.invested)})</span></td>
                    </tr>
                `).join('');
            }
        } else {
            if (tableTitle) tableTitle.innerText = 'Maximum Top 3 Negative Drilldown %';
            if (colDropHeader) colDropHeader.innerText = 'DROP %';
            if (colChangeHeader) colChangeHeader.innerText = 'CHANGE (₹)';
            if (colValHeader) colValHeader.innerText = 'PORTFOLIO VALUE';

            const list = kpis.top_3_negative || [];
            if (list.length === 0) {
                negTbody.innerHTML = `<tr><td colspan="5" style="text-align: center; padding: 14px; color: var(--text-secondary);">No negative drilldowns recorded.</td></tr>`;
            } else {
                negTbody.innerHTML = list.map(item => `
                    <tr style="border-bottom: 1px solid var(--border-color);">
                        <td style="text-align: center; font-weight: 700; color: #ef4444;">#${item.rank}</td>
                        <td style="font-weight: 600; color: var(--text-primary);">${formatDateDisplay(item.date)}</td>
                        <td style="text-align: right; font-family: monospace; font-weight: 700; color: #ef4444;">${formatPercent(item.change_percent, true)}</td>
                        <td style="text-align: right; font-family: monospace; color: #ef4444;">${formatSignedCurrency(item.change_amount, true)}</td>
                        <td style="text-align: right; font-family: monospace; font-weight: 600; color: var(--text-primary);">₹${formatCurrency(item.portfolio_value)}</td>
                    </tr>
                `).join('');
            }
        }
    }

    function switchPgNegativeTableTab(tabType) {
        currentPerformanceGraphState.negTab = tabType;
        renderNegativeTable();
    }

    const CHART_ZOOM_UI_META = {
        mscPerformanceChartCanvas: {
            tooltipId: 'mscPerfChartCustomTooltip',
            resetBtnId: 'pgChartResetZoomBtn',
            badgeId: 'pgChartZoomBadge',
        },
        mscCompChartCanvas: {
            tooltipId: 'mscCompChartCustomTooltip',
            resetBtnId: 'mscCompChartResetZoomBtn',
            badgeId: 'mscCompChartZoomBadge',
        },
        mscStratCompChartCanvas: {
            tooltipId: 'mscStratCompChartCustomTooltip',
            resetBtnId: 'mscStratCompChartResetZoomBtn',
            badgeId: 'mscStratCompChartZoomBadge',
        },
    };

    function hideChartTooltipById(tooltipId) {
        if (!tooltipId) return;
        const tip = document.getElementById(tooltipId);
        if (tip) {
            tip.style.opacity = '0';
            tip.style.display = 'none';
        }
    }

    function getScaleBoundaryIndex(xScale, rawBound, labels, fallbackIdx) {
        if (typeof rawBound === 'number' && Number.isFinite(rawBound)) {
            return rawBound;
        }
        if (rawBound != null && Array.isArray(labels)) {
            const found = labels.indexOf(rawBound);
            if (found >= 0) return found;
        }
        return fallbackIdx;
    }

    function isXAxisZoomed(chart) {
        if (!chart || !chart.scales || !chart.scales.x) return false;
        const labels = (chart.data && chart.data.labels) || [];
        if (labels.length <= 2) return false;
        const xScale = chart.scales.x;
        const minIdx = Math.max(0, Math.round(getScaleBoundaryIndex(xScale, xScale.min, labels, 0)));
        const maxIdx = Math.min(labels.length - 1, Math.round(getScaleBoundaryIndex(xScale, xScale.max, labels, labels.length - 1)));
        return minIdx > 0 || maxIdx < labels.length - 1;
    }

    function resetZoomUiControls(canvasId, pointCount = 0) {
        const meta = CHART_ZOOM_UI_META[canvasId];
        if (meta) {
            const btn = document.getElementById(meta.resetBtnId);
            if (btn) btn.disabled = true;
            const badge = document.getElementById(meta.badgeId);
            if (badge) {
                badge.innerText = pointCount > 2 ? '🔍 Ctrl+Scroll / Drag' : '🔍 Zoom';
                badge.classList.remove('is-zoomed');
            }
        }
        const canvas = document.getElementById(canvasId);
        if (canvas) canvas.style.cursor = 'crosshair';
    }

    function syncZoomedChartView(chart, canvasId) {
        if (!chart || chart.__syncingZoomY) return;
        const meta = CHART_ZOOM_UI_META[canvasId] || {};
        const labels = (chart.data && chart.data.labels) || [];
        const pointCount = labels.length;
        const xScale = chart.scales && chart.scales.x;
        const yOpts = chart.options && chart.options.scales && chart.options.scales.y;
        if (!xScale || !yOpts || pointCount === 0) {
            resetZoomUiControls(canvasId, pointCount);
            return;
        }

        const minIdx = Math.max(0, Math.floor(getScaleBoundaryIndex(xScale, xScale.min, labels, 0)));
        const maxIdx = Math.min(pointCount - 1, Math.ceil(getScaleBoundaryIndex(xScale, xScale.max, labels, pointCount - 1)));
        const zoomed = pointCount > 2 && (minIdx > 0 || maxIdx < pointCount - 1);

        if (zoomed) {
            let yMin = Infinity;
            let yMax = -Infinity;
            (chart.data.datasets || []).forEach((ds, dsIdx) => {
                if (typeof chart.isDatasetVisible === 'function' && !chart.isDatasetVisible(dsIdx)) return;
                const series = Array.isArray(ds.data) ? ds.data : [];
                for (let i = minIdx; i <= maxIdx && i < series.length; i++) {
                    const val = Number(series[i]);
                    if (series[i] !== null && series[i] !== undefined && Number.isFinite(val)) {
                        if (val < yMin) yMin = val;
                        if (val > yMax) yMax = val;
                    }
                }
            });
            if (Number.isFinite(yMin) && Number.isFinite(yMax)) {
                const span = yMax - yMin;
                const pad = span > 0 ? span * 0.08 : Math.max(Math.abs(yMax) * 0.05, 1);
                yOpts.min = yMin >= 0 ? Math.max(0, yMin - pad) : (yMin - pad);
                yOpts.max = yMax + pad;
            }
        } else {
            delete yOpts.min;
            delete yOpts.max;
        }

        chart.__syncingZoomY = true;
        try {
            chart.update('none');
        } finally {
            chart.__syncingZoomY = false;
        }

        const btn = meta.resetBtnId ? document.getElementById(meta.resetBtnId) : null;
        if (btn) btn.disabled = !zoomed;
        const badge = meta.badgeId ? document.getElementById(meta.badgeId) : null;
        if (badge) {
            if (zoomed) {
                const visCount = Math.max(1, maxIdx - minIdx + 1);
                badge.innerText = `🔍 ${labels[minIdx]} → ${labels[maxIdx]} (${visCount} pts)`;
                badge.classList.add('is-zoomed');
            } else {
                badge.innerText = pointCount > 2 ? '🔍 Ctrl+Scroll / Drag' : '🔍 Zoom';
                badge.classList.remove('is-zoomed');
            }
        }
        if (chart.canvas) {
            chart.canvas.style.cursor = zoomed ? 'grab' : 'crosshair';
        }
    }

    function buildChartZoomPluginConfig(canvasId, pointCount) {
        const meta = CHART_ZOOM_UI_META[canvasId] || {};
        const minRange = Math.min(2, Math.max(1, pointCount - 1));
        return {
            limits: {
                x: { min: 'original', max: 'original', minRange: minRange }
            },
            pan: {
                enabled: pointCount > 2,
                mode: 'x',
                threshold: 6,
                onPanStart: function({ chart }) {
                    hideChartTooltipById(meta.tooltipId);
                    return isXAxisZoomed(chart);
                },
                onPanComplete: function({ chart }) {
                    syncZoomedChartView(chart, canvasId);
                }
            },
            zoom: {
                wheel: {
                    enabled: pointCount > 2,
                    modifierKey: 'ctrl',
                    speed: 0.12
                },
                drag: {
                    enabled: pointCount > 2,
                    modifierKey: 'shift',
                    backgroundColor: 'rgba(99, 102, 241, 0.16)',
                    borderColor: 'rgba(99, 102, 241, 0.7)',
                    borderWidth: 1
                },
                pinch: {
                    enabled: pointCount > 2
                },
                mode: 'x',
                onZoomStart: function({ chart }) {
                    hideChartTooltipById(meta.tooltipId);
                },
                onZoomComplete: function({ chart }) {
                    syncZoomedChartView(chart, canvasId);
                }
            }
        };
    }

    function bindChartCanvasZoomHandlers(canvas, pointCount) {
        if (!canvas) return;
        const canvasId = canvas.id;
        resetZoomUiControls(canvasId, pointCount);
        if (canvas.dataset.mscZoomBound === '1') return;
        canvas.dataset.mscZoomBound = '1';

        canvas.addEventListener('dblclick', () => mscResetChartZoom(canvasId));
        canvas.addEventListener('mousedown', () => {
            const chart = (typeof Chart !== 'undefined' && Chart.getChart) ? Chart.getChart(canvas) : null;
            if (chart && isXAxisZoomed(chart)) {
                canvas.style.cursor = 'grabbing';
            }
        });
        canvas.addEventListener('mouseup', () => {
            const chart = (typeof Chart !== 'undefined' && Chart.getChart) ? Chart.getChart(canvas) : null;
            canvas.style.cursor = (chart && isXAxisZoomed(chart)) ? 'grab' : 'crosshair';
        });
    }

    function mscZoomChart(canvasId, factor) {
        if (typeof Chart === 'undefined' || !Chart.getChart) return;
        const chart = Chart.getChart(canvasId);
        if (!chart || typeof chart.zoom !== 'function') return;
        const labels = (chart.data && chart.data.labels) || [];
        if (labels.length <= 2) return;
        const meta = CHART_ZOOM_UI_META[canvasId] || {};
        hideChartTooltipById(meta.tooltipId);
        chart.zoom(factor);
        syncZoomedChartView(chart, canvasId);
    }

    function mscResetChartZoom(canvasId) {
        if (typeof Chart === 'undefined' || !Chart.getChart) return;
        const chart = Chart.getChart(canvasId);
        if (!chart) return;
        const meta = CHART_ZOOM_UI_META[canvasId] || {};
        hideChartTooltipById(meta.tooltipId);
        if (typeof chart.resetZoom === 'function') {
            chart.resetZoom('none');
        }
        syncZoomedChartView(chart, canvasId);
    }

    function renderChartJsInstance(data) {
        const canvas = document.getElementById('mscPerformanceChartCanvas');
        if (!canvas || typeof Chart === 'undefined') return;

        if (currentPerformanceGraphState.chartInstance) {
            currentPerformanceGraphState.chartInstance.destroy();
            currentPerformanceGraphState.chartInstance = null;
        }
        const existingPerfTip = document.getElementById('mscPerfChartCustomTooltip');
        if (existingPerfTip) existingPerfTip.remove();

        const ctx = canvas.getContext('2d');
        const isDark = document.documentElement.getAttribute('data-theme') !== 'light';

        const labels = (data.dates || []).map(d => formatDateDisplay(d));
        const portfolioData = data.portfolio_value_series || [];
        const investedData = data.invested_series || [];
        const isDense = labels.length > 50;

        // Gradient for portfolio value
        const gradient = ctx.createLinearGradient(0, 0, 0, 360);
        gradient.addColorStop(0, 'rgba(16, 185, 129, 0.35)');
        gradient.addColorStop(0.5, 'rgba(16, 185, 129, 0.12)');
        gradient.addColorStop(1, 'rgba(16, 185, 129, 0.00)');

        bindChartCanvasZoomHandlers(canvas, labels.length);

        currentPerformanceGraphState.chartInstance = new Chart(ctx, {
            type: 'line',
            data: {
                labels: labels,
                datasets: [
                    {
                        label: 'Portfolio Value (₹)',
                        data: portfolioData,
                        borderColor: '#10b981',
                        borderWidth: 2.8,
                        backgroundColor: gradient,
                        fill: true,
                        tension: 0.22,
                        pointRadius: isDense ? 0 : 4,
                        pointHoverRadius: 7,
                        pointHitRadius: 12,
                        pointBackgroundColor: '#10b981',
                        pointBorderColor: '#ffffff',
                        pointBorderWidth: 2
                    },
                    {
                        label: 'Invested Capital (₹)',
                        data: investedData,
                        borderColor: '#818cf8',
                        borderWidth: 2.0,
                        borderDash: [6, 4],
                        fill: false,
                        tension: 0.1,
                        pointRadius: isDense ? 0 : 3,
                        pointHoverRadius: 6,
                        pointHitRadius: 10,
                        pointBackgroundColor: '#818cf8',
                        pointBorderColor: '#ffffff',
                        pointBorderWidth: 1.5
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: {
                    mode: 'index',
                    intersect: false
                },
                plugins: {
                    legend: {
                        display: false
                    },
                    zoom: buildChartZoomPluginConfig('mscPerformanceChartCanvas', labels.length),
                    tooltip: {
                        enabled: false,
                        external: function(context) {
                            const { chart, tooltip } = context;
                            let tooltipEl = document.getElementById('mscPerfChartCustomTooltip');
                            if (!tooltipEl) {
                                tooltipEl = document.createElement('div');
                                tooltipEl.id = 'mscPerfChartCustomTooltip';
                                tooltipEl.style.position = 'absolute';
                                tooltipEl.style.pointerEvents = 'none';
                                tooltipEl.style.zIndex = '30';
                                tooltipEl.style.transition = 'opacity 0.12s ease, transform 0.12s ease';
                                tooltipEl.style.background = isDark ? 'rgba(15, 23, 42, 0.96)' : 'rgba(255, 255, 255, 0.98)';
                                tooltipEl.style.border = isDark ? '1px solid rgba(255, 255, 255, 0.16)' : '1px solid rgba(15, 23, 42, 0.14)';
                                tooltipEl.style.borderRadius = '8px';
                                tooltipEl.style.boxShadow = isDark ? '0 12px 30px rgba(0, 0, 0, 0.6)' : '0 10px 25px rgba(15, 23, 42, 0.15)';
                                tooltipEl.style.backdropFilter = 'blur(10px)';
                                tooltipEl.style.webkitBackdropFilter = 'blur(10px)';
                                tooltipEl.style.padding = '10px 14px';
                                tooltipEl.style.minWidth = '295px';
                                tooltipEl.style.width = 'max-content';
                                tooltipEl.style.maxWidth = 'none';
                                tooltipEl.style.whiteSpace = 'nowrap';
                                tooltipEl.style.boxSizing = 'border-box';
                                chart.canvas.parentNode.appendChild(tooltipEl);
                            }

                            if (tooltip.opacity === 0) {
                                tooltipEl.style.opacity = '0';
                                tooltipEl.style.display = 'none';
                                return;
                            }

                            const activeEls = chart.getActiveElements();
                            let dotX = tooltip.caretX;
                            let dotY = tooltip.caretY;
                            if (activeEls && activeEls.length > 0 && activeEls[0].element) {
                                const ptEl = activeEls[0].element;
                                if (typeof ptEl.x === 'number' && typeof ptEl.y === 'number') {
                                    dotX = ptEl.x;
                                    dotY = ptEl.y;
                                }
                            }

                            if (tooltip.dataPoints && tooltip.dataPoints.length > 0) {
                                const idx = tooltip.dataPoints[0].dataIndex;
                                const points = data.points || [];
                                const pt = points[idx] || {};
                                const dateLabel = labels[idx] || (tooltip.title ? tooltip.title[0] : '');

                                const inv = pt.invested != null ? Number(pt.invested) : Number(investedData[idx] || 0);
                                const val = pt.portfolio_value != null ? Number(pt.portfolio_value) : Number(portfolioData[idx] || 0);
                                const pnl = val - inv;
                                const pnlPct = inv > 0 ? ((pnl / inv) * 100) : 0;
                                const isPos = pnl >= 0;
                                const sign = isPos ? '+' : '';
                                const pctColor = isPos ? '#10b981' : '#ef4444';
                                const pctBg = isPos ? 'rgba(16, 185, 129, 0.16)' : 'rgba(239, 68, 68, 0.16)';
                                const pctBorder = isPos ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)';

                                const titleColor = isDark ? '#94a3b8' : '#64748b';
                                const labelColor = isDark ? '#f8fafc' : '#0f172a';
                                const mutedLabel = isDark ? '#94a3b8' : '#475569';
                                const amtColor = isDark ? '#e2e8f0' : '#1e293b';
                                const dividerColor = isDark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.09)';
                                const titleColBase = 'width: 152px; min-width: 152px; flex: 0 0 152px; white-space: nowrap;';

                                const eligStr = pt.eligible_count ? ` (${pt.eligible_count})` : '';
                                const milestoneBadge = pt.milestone
                                    ? `<span style="font-size: 10px; font-weight: 600; color: ${mutedLabel}; background: ${isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.06)'}; padding: 1px 6px; border-radius: 4px; white-space: nowrap;">${escapeHtml(pt.milestone)}</span>`
                                    : '';

                                let html = `
                                    <div style="font-size: 11px; font-weight: 700; color: ${titleColor}; margin-bottom: 8px; border-bottom: 1px solid ${dividerColor}; padding-bottom: 5px; display: flex; align-items: center; justify-content: space-between; gap: 14px; white-space: nowrap;">
                                        <span style="white-space: nowrap;">📅 ${escapeHtml(dateLabel)}</span>
                                        ${milestoneBadge}
                                    </div>
                                    <div style="display: flex; flex-direction: column; gap: 6px; white-space: nowrap;">
                                        <div style="display: flex; align-items: center; justify-content: space-between; gap: 16px; font-size: 11.5px; white-space: nowrap;">
                                            <span style="${titleColBase} display: inline-flex; align-items: center; gap: 6px; color: ${labelColor}; font-weight: 600;">
                                                <span style="display: inline-block; width: 8px; height: 8px; flex-shrink: 0; border-radius: 50%; background: #10b981;"></span>
                                                <span>Portfolio Value${escapeHtml(eligStr)}</span>
                                            </span>
                                            <span style="font-family: monospace; font-weight: 600; color: ${amtColor}; white-space: nowrap;">₹${formatCurrency(val)}</span>
                                        </div>
                                        <div style="display: flex; align-items: center; justify-content: space-between; gap: 16px; font-size: 11.5px; white-space: nowrap;">
                                            <span style="${titleColBase} display: inline-flex; align-items: center; gap: 6px; color: ${mutedLabel}; font-weight: 500;">
                                                <span style="display: inline-block; width: 8px; height: 8px; flex-shrink: 0; border-radius: 50%; background: #818cf8;"></span>
                                                <span>Invested Capital</span>
                                            </span>
                                            <span style="font-family: monospace; font-weight: 600; color: ${amtColor}; white-space: nowrap;">₹${formatCurrency(inv)}</span>
                                        </div>
                                        <div style="display: flex; align-items: center; justify-content: space-between; gap: 16px; font-size: 11.5px; padding-top: 5px; border-top: 1px dashed ${dividerColor}; white-space: nowrap;">
                                            <span style="${titleColBase} color: ${mutedLabel}; font-weight: 500;">Net Return</span>
                                            <span style="display: inline-flex; align-items: center; justify-content: flex-end; gap: 6px; white-space: nowrap;">
                                                <span style="font-family: monospace; font-weight: 600; color: ${amtColor}; white-space: nowrap;">${formatSignedCurrency(pnl)}</span>
                                                <span style="font-family: monospace; font-size: 11px; font-weight: 700; color: ${pctColor}; background: ${pctBg}; border: 1px solid ${pctBorder}; padding: 1px 6px; border-radius: 4px; white-space: nowrap;">
                                                    ${sign}${pnlPct.toFixed(2)}%
                                                </span>
                                            </span>
                                        </div>
                                `;

                                if (pt.change_percent !== undefined && pt.change_percent !== null) {
                                    const chgPct = Number(pt.change_percent) || 0;
                                    const chgPos = chgPct >= 0;
                                    const chgSign = chgPos ? '+' : '';
                                    const chgColor = chgPos ? '#10b981' : '#ef4444';
                                    html += `
                                        <div style="display: flex; align-items: center; justify-content: space-between; gap: 16px; font-size: 11.5px; white-space: nowrap;">
                                            <span style="${titleColBase} color: ${mutedLabel}; font-weight: 500;">Period Move</span>
                                            <span style="font-family: monospace; font-size: 11px; font-weight: 700; color: ${chgColor}; white-space: nowrap;">${chgSign}${chgPct.toFixed(2)}%</span>
                                        </div>
                                    `;
                                }

                                if (pnl < 0) {
                                    html += `
                                        <div style="display: flex; align-items: center; justify-content: space-between; gap: 16px; font-size: 11px; white-space: nowrap;">
                                            <span style="${titleColBase} color: ${mutedLabel};">🔻 Deficit Below Capital</span>
                                            <span style="display: inline-flex; align-items: center; justify-content: flex-end; gap: 5px; white-space: nowrap;">
                                                <span style="font-family: monospace; color: ${amtColor}; white-space: nowrap;">-₹${formatCurrency(Math.abs(pnl))}</span>
                                                <span style="font-family: monospace; font-weight: 700; color: #ef4444; white-space: nowrap;">(${pnlPct.toFixed(2)}%)</span>
                                            </span>
                                        </div>
                                    `;
                                }

                                html += `</div>`;
                                tooltipEl.innerHTML = html;
                            }

                            tooltipEl.style.display = 'block';
                            const wrapRect = chart.canvas.parentNode.getBoundingClientRect();
                            const wrapWidth = wrapRect.width || chart.canvas.parentNode.clientWidth || 600;
                            const tipW = tooltipEl.offsetWidth || 300;
                            const isNearTop = dotY < 165;

                            let tipLeft = dotX - (tipW / 2);
                            if (dotX > wrapWidth - (tipW * 0.65)) {
                                tipLeft = dotX - tipW - 10;
                            } else if (dotX < (tipW * 0.65)) {
                                tipLeft = dotX + 10;
                            }
                            tipLeft = Math.max(8, Math.min(tipLeft, wrapWidth - tipW - 8));

                            tooltipEl.style.left = tipLeft + 'px';
                            tooltipEl.style.top = isNearTop ? ((dotY + 14) + 'px') : ((dotY - 10) + 'px');
                            tooltipEl.style.transform = isNearTop ? 'translateY(0)' : 'translateY(-100%)';
                            tooltipEl.style.opacity = '1';
                        }
                    }
                },
                scales: {
                    x: {
                        grid: {
                            color: isDark ? 'rgba(255, 255, 255, 0.05)' : 'rgba(0, 0, 0, 0.05)',
                            drawBorder: false
                        },
                        ticks: {
                            color: isDark ? '#94a3b8' : '#64748b',
                            font: { size: 11 },
                            maxRotation: 0,
                            autoSkip: true,
                            maxTicksLimit: 12
                        }
                    },
                    y: {
                        grid: {
                            color: isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(0, 0, 0, 0.06)',
                            drawBorder: false
                        },
                        ticks: {
                            color: isDark ? '#94a3b8' : '#64748b',
                            font: { size: 11, family: 'monospace' },
                            callback: function(val) {
                                return '₹' + formatCurrency(val);
                            }
                        }
                    }
                }
            }
        });
    }

    function minimizePerformanceGraphModal() {
        ensureModalsAttachedToBody();
        currentPerformanceGraphState.isMinimized = true;
        const modal = document.getElementById('performanceGraphModal');
        const dock = document.getElementById('mscPerformanceGraphDock');
        if (modal) modal.style.display = 'none';
        if (dock) {
            dock.style.display = 'flex';
            const nameEl = document.getElementById('pgDockStratName');
            if (nameEl && currentStrategy) nameEl.innerText = `${currentStrategy.name} Graph`;
            const statusEl = document.getElementById('pgDockStatus');
            if (statusEl) {
                if (currentPerformanceGraphState.data) {
                    statusEl.innerText = '✅ Ready (Click to expand)';
                } else {
                    statusEl.innerText = `⏳ Calculating... (${currentPerformanceGraphState.elapsedSeconds}s)`;
                }
            }
        }
    }

    function restorePerformanceGraphModal() {
        currentPerformanceGraphState.isMinimized = false;
        const modal = document.getElementById('performanceGraphModal');
        const dock = document.getElementById('mscPerformanceGraphDock');
        if (dock) dock.style.display = 'none';
        if (modal) {
            modal.style.display = 'flex';
            if (currentPerformanceGraphState.data) {
                renderPerformanceGraph(currentPerformanceGraphState.data);
            }
        }
    }

    function closePerformanceGraphModal() {
        const modal = document.getElementById('performanceGraphModal');
        const dock = document.getElementById('mscPerformanceGraphDock');
        const tip = document.getElementById('mscPerfChartCustomTooltip');
        if (tip) tip.style.display = 'none';
        if (modal) modal.style.display = 'none';
        if (dock) dock.style.display = 'none';

        if (currentPerformanceGraphState.pollTimer) {
            clearInterval(currentPerformanceGraphState.pollTimer);
            currentPerformanceGraphState.pollTimer = null;
        }
        if (currentPerformanceGraphState.elapsedTimer) {
            clearInterval(currentPerformanceGraphState.elapsedTimer);
            currentPerformanceGraphState.elapsedTimer = null;
        }
    }

    function closePerformanceGraphDock() {
        const dock = document.getElementById('mscPerformanceGraphDock');
        if (dock) dock.style.display = 'none';
        if (currentPerformanceGraphState.pollTimer) {
            clearInterval(currentPerformanceGraphState.pollTimer);
            currentPerformanceGraphState.pollTimer = null;
        }
        if (currentPerformanceGraphState.elapsedTimer) {
            clearInterval(currentPerformanceGraphState.elapsedTimer);
            currentPerformanceGraphState.elapsedTimer = null;
        }
    }

    function refreshPerformanceGraph() {
        openPerformanceGraphModal(true);
    }

    // =========================================================================
    // 6. DELETE STRATEGY / INDEX HANDLER
    // =========================================================================
    function openDeleteStrategyModal(strategyId, optName) {
        if (!strategyId) return;
        ensureModalsAttachedToBody();
        setSmallcaseModalLoader('momentumIndexDeleteModal', false);
        const strat = (strategiesCache || []).find(x => x.id === strategyId) || (currentStrategy && currentStrategy.id === strategyId ? currentStrategy : null);
        const name = optName || (strat ? strat.name : '') || 'this smallcase';

        const idInput = document.getElementById('mIndexDeleteId');
        const typeInput = document.getElementById('mIndexDeleteType');
        const headerEl = document.getElementById('mscDeleteModalHeader');
        const nameEl = document.getElementById('mIndexDeleteName');

        if (idInput) idInput.value = strategyId;
        if (typeInput) typeInput.value = 'strategy';
        if (headerEl) headerEl.innerText = 'Delete Smallcase';
        if (nameEl) nameEl.innerText = name;

        const modal = document.getElementById('momentumIndexDeleteModal');
        if (modal) modal.style.display = 'flex';
    }

    function promptDeleteCurrentStrategy() {
        if (!currentStrategy || !currentStrategy.id) {
            alertToast('No strategy selected to delete', 'warning');
            return;
        }
        openDeleteStrategyModal(currentStrategy.id, currentStrategy.name);
    }

    function openDeleteManualIndexModal(indexId, optName) {
        if (!indexId) return;
        ensureModalsAttachedToBody();
        setSmallcaseModalLoader('momentumIndexDeleteModal', false);
        const idx = (momentumIndicesCache || []).find(x => x.id === indexId) || (currentViewingIndex && currentViewingIndex.id === indexId ? currentViewingIndex : null);
        const name = optName || (idx ? idx.name : '') || 'this index';

        const idInput = document.getElementById('mIndexDeleteId');
        const typeInput = document.getElementById('mIndexDeleteType');
        const headerEl = document.getElementById('mscDeleteModalHeader');
        const nameEl = document.getElementById('mIndexDeleteName');

        if (idInput) idInput.value = indexId;
        if (typeInput) typeInput.value = 'index';
        if (headerEl) headerEl.innerText = 'Delete Manual Index';
        if (nameEl) nameEl.innerText = name;

        const modal = document.getElementById('momentumIndexDeleteModal');
        if (modal) modal.style.display = 'flex';
    }

    function closeMomentumDeleteModal() {
        setSmallcaseModalLoader('momentumIndexDeleteModal', false);
        const modal = document.getElementById('momentumIndexDeleteModal');
        if (modal) modal.style.display = 'none';
    }

    async function confirmDeleteTarget() {
        const id = document.getElementById('mIndexDeleteId')?.value;
        const targetType = document.getElementById('mIndexDeleteType')?.value || 'index';
        if (!id) return;

        const btn = document.getElementById('mIndexConfirmDeleteBtn');
        if (btn) {
            btn.disabled = true;
            btn.innerText = 'Deleting...';
        }

        setSmallcaseModalLoader('momentumIndexDeleteModal', true, {
            title: 'Deleting Record...',
            badge: targetType === 'strategy' ? 'Momentum Smallcase' : 'Manual Index',
            subtitle: 'Permanently removing record and calculation logs...'
        });

        try {
            const baseUrl = targetType === 'strategy'
                ? `/api/momentum-smallcases/strategies/${encodeURIComponent(id)}`
                : `/api/momentum-smallcases/indices/${encodeURIComponent(id)}`;

            let data = null;
            try {
                data = await safeFetchJson(baseUrl, { method: 'DELETE' });
            } catch (delErr) {
                // Fallback to POST /delete if DELETE method is intercepted or blocked
                data = await safeFetchJson(`${baseUrl}/delete`, { method: 'POST' });
            }

            if (!data || !data.success) {
                alertToast(data?.error || 'Failed to delete record', 'error');
                return;
            }

            closeMomentumDeleteModal();
            alertToast(targetType === 'strategy' ? 'Smallcase deleted successfully' : 'Manual Index deleted successfully', 'info');

            if (targetType === 'strategy') {
                currentStrategy = null;
                if (activeSubView === 'strategy-detail') {
                    switchMomentumSubView('strategies');
                } else {
                    await loadStrategiesList();
                }
            } else {
                currentViewingIndex = null;
                if (typeof comparisonState !== 'undefined' && comparisonState.cachedIndices) {
                comparisonState.cachedIndices = {};
            }
            await loadMomentumManualIndices();
            }
        } catch (err) {
            console.error('Error deleting target:', err);
            alertToast('Delete error: ' + err.message, 'error');
        } finally {
            setSmallcaseModalLoader('momentumIndexDeleteModal', false);
            if (btn) {
                btn.disabled = false;
                btn.innerText = 'Delete';
            }
        }
    }

    // =========================================================================
    // 7. MANUAL CUSTOM INDICES (CRUD & PREVIEW)
    // =========================================================================
    async function loadMomentumManualIndices() {
        const mount = document.getElementById('momentum-indices-mount');
        if (!mount) return;

        if (typeof window.createBrandLoaderHTML === 'function') {
            mount.innerHTML = window.createBrandLoaderHTML({
                title: 'Loading Manual Indices...',
                badge: 'Constituent Universes',
                subtitle: 'Retrieving manual constituent lists and tracking dates...'
            });
        } else {
            mount.innerHTML = `
                <div style="text-align: center; padding: 45px 20px; color: var(--text-secondary);">
                    <span class="spinning" style="display: inline-block; font-size: 24px; margin-bottom: 8px;">⏳</span><br>
                    Loading Manual Indices...
                </div>
            `;
        }

        try {
            const res = await fetch('/api/momentum-smallcases/indices');
            const data = await res.json();
            if (!data.success) {
                mount.innerHTML = `<div style="text-align: center; padding: 30px; color: #ef4444;">Failed to load indices: ${escapeHtml(data.error || 'Server error')}</div>`;
                return;
            }

            momentumIndicesCache = data.indices || [];
            momentumSummaryCache = data.summary || {};

            renderManualIndicesSummaryStats();
            renderMomentumIndicesTable(momentumIndicesCache);
        } catch (err) {
            console.error('Error loading momentum indices:', err);
            mount.innerHTML = `<div style="text-align: center; padding: 30px; color: #ef4444;">Failed to load indices: ${escapeHtml(err.message)}</div>`;
        }
    }

    function renderManualIndicesSummaryStats() {
        const s = momentumSummaryCache;
        const totalIdxEl = document.getElementById('msc-stat-total-indices');
        const totalStocksEl = document.getElementById('msc-stat-total-stocks');
        const avgStocksEl = document.getElementById('msc-stat-avg-stocks');
        const lastActEl = document.getElementById('msc-stat-last-activity');

        if (totalIdxEl) totalIdxEl.innerText = s.total_indices || 0;
        if (totalStocksEl) totalStocksEl.innerText = s.total_stocks || 0;
        if (avgStocksEl) avgStocksEl.innerText = s.avg_stocks || 0;
        if (lastActEl) {
            lastActEl.innerText = s.last_updated ? formatDateDisplay(s.last_updated) : 'None';
        }
    }

    function renderMomentumIndicesTable(indices) {
        const mount = document.getElementById('momentum-indices-mount');
        if (!mount) return;

        const countBadge = document.getElementById('msc-indices-count-badge');
        if (countBadge) {
            countBadge.innerText = `${indices.length} ${indices.length === 1 ? 'Index' : 'Indices'}`;
        }

        if (!indices || indices.length === 0) {
            mount.innerHTML = `
                <div style="text-align: center; padding: 60px 20px; color: var(--text-secondary);">
                    <div style="font-size: 42px; margin-bottom: 12px;">📊</div>
                    <h3 style="margin: 0 0 6px 0; font-size: 17px; color: var(--text-primary);">No Manual Momentum Indices Yet</h3>
                    <p style="margin: 0 0 18px 0; font-size: 13px; max-width: 440px; margin-inline: auto; line-height: 1.5;">
                        Create your first manual momentum index with constituent stocks and dates in the format:
                        <code>[StockSymbol, DD/MM/YYYY]</code>.
                    </p>
                    <button type="button" class="btn-primary" onclick="openAddManualIndexModal()" style="font-size: 13px; padding: 8px 18px; display: inline-flex; align-items: center; gap: 6px;">
                        <span>➕</span> <span>Add Manual Index</span>
                    </button>
                </div>
            `;
            return;
        }

        let html = `
            <div class="msc-table-responsive" style="overflow-x: auto;">
                <table class="msc-indices-table">
                    <thead>
                        <tr>
                            <th style="min-width: 200px;">INDEX NAME</th>
                            <th style="min-width: 220px;">DESCRIPTION</th>
                            <th style="min-width: 220px;">CONSTITUENT STOCKS</th>
                            <th style="min-width: 130px;">LAST UPDATED</th>
                            <th style="min-width: 170px; text-align: right;">ACTIONS</th>
                        </tr>
                    </thead>
                    <tbody>
        `;

        indices.forEach(idx => {
            const stocks = idx.stocks || [];
            const count = idx.stock_count || stocks.length;

            let previewsHtml = '';
            const previewCount = Math.min(stocks.length, 3);
            for (let i = 0; i < previewCount; i++) {
                const s = stocks[i];
                previewsHtml += `<span class="msc-stock-preview-badge">${escapeHtml(s.symbol)}</span>`;
            }
            if (stocks.length > 3) {
                previewsHtml += `<span class="msc-stock-preview-badge" style="color: var(--text-secondary); background: transparent; border-style: dashed;">+${stocks.length - 3} more</span>`;
            }

            html += `
                <tr>
                    <td>
                        <div class="msc-index-name">
                            <span>📈</span>
                            <span>${escapeHtml(idx.name)}</span>
                        </div>
                    </td>
                    <td>
                        <div class="msc-index-desc" title="${escapeHtml(idx.description || '')}">
                            ${escapeHtml(idx.description || 'No description provided')}
                        </div>
                    </td>
                    <td>
                        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                            <span class="msc-stock-count-pill">
                                <span>📦</span> ${count} ${count === 1 ? 'stock' : 'stocks'}
                            </span>
                            <div style="display: inline-flex; align-items: center; flex-wrap: wrap;">
                                ${previewsHtml}
                            </div>
                        </div>
                    </td>
                    <td>
                        <span style="font-size: 12.5px; color: var(--text-secondary);">
                            ${formatDateDisplay(idx.updated_at || idx.created_at)}
                        </span>
                    </td>
                    <td style="text-align: right;">
                        <div style="display: inline-flex; gap: 6px; justify-content: flex-end;">
                            <button type="button" class="msc-action-btn view" onclick="openViewManualIndexModal('${escapeHtml(idx.id)}')" title="View Index Details">
                                <span>👁️ View</span>
                            </button>
                            <button type="button" class="msc-action-btn edit" onclick="openEditManualIndexModal('${escapeHtml(idx.id)}')" title="Edit Index">
                                <span>✏️ Edit</span>
                            </button>
                            <button type="button" class="msc-action-btn delete" onclick="openDeleteManualIndexModal('${escapeHtml(idx.id)}')" title="Delete Index">
                                <span>🗑️</span>
                            </button>
                        </div>
                    </td>
                </tr>
            `;
        });

        html += `
                    </tbody>
                </table>
            </div>
        `;

        mount.innerHTML = html;
    }

    function filterMomentumIndices(query) {
        query = (query || '').trim().toLowerCase();
        if (!query) {
            renderMomentumIndicesTable(momentumIndicesCache);
            return;
        }

        const filtered = momentumIndicesCache.filter(idx => {
            const nameMatch = (idx.name || '').toLowerCase().includes(query);
            const descMatch = (idx.description || '').toLowerCase().includes(query);
            const stockMatch = (idx.stocks || []).some(s => (s.symbol || '').toLowerCase().includes(query));
            return nameMatch || descMatch || stockMatch;
        });

        renderMomentumIndicesTable(filtered);
    }

    // Manual Index Form: Add / Edit
    function openAddManualIndexModal() {
        ensureModalsAttachedToBody();
        setSmallcaseModalLoader('momentumIndexFormModal', false);
        document.getElementById('mIndexEditId').value = '';
        document.getElementById('mIndexNameInput').value = '';
        document.getElementById('mIndexDescInput').value = '';
        document.getElementById('mIndexStocksInput').value = '';

        document.getElementById('mIndexModalIcon').innerText = '➕';
        document.getElementById('mIndexModalTitle').innerText = 'Add Manual Index';
        document.getElementById('mIndexSaveBtn').innerText = 'Create Index';

        clearLiveStocksChipsSearch({ skipRender: true, noFocus: true });
        updateLiveStocksChipsPreview('');

        const modal = document.getElementById('momentumIndexFormModal');
        if (modal) modal.style.display = 'flex';
        setTimeout(() => {
            const input = document.getElementById('mIndexNameInput');
            if (input) input.focus();
        }, 100);
    }

    async function openEditManualIndexModal(indexId) {
        ensureModalsAttachedToBody();
        setSmallcaseModalLoader('momentumIndexFormModal', false);
        let idx = momentumIndicesCache.find(x => x.id === indexId);
        if (!idx) {
            try {
                const data = await safeFetchJson(`/api/momentum-smallcases/indices/${encodeURIComponent(indexId)}?enrich=0`);
                if (data.success && data.index) {
                    idx = data.index;
                }
            } catch (e) {
                console.error('Error fetching index for edit:', e);
            }
        }

        if (!idx) {
            alertToast('Could not load index for editing', 'error');
            return;
        }

        document.getElementById('mIndexEditId').value = idx.id;
        document.getElementById('mIndexNameInput').value = idx.name || '';
        document.getElementById('mIndexDescInput').value = idx.description || '';

        let stocksText = idx.raw_stocks || '';
        if (!stocksText && idx.stocks && idx.stocks.length > 0) {
            stocksText = idx.stocks.map(s => s.date_exited ? `[${s.symbol}, ${s.date_added}, ${s.date_exited}]` : `[${s.symbol}, ${s.date_added}]`).join(', ');
        }
        document.getElementById('mIndexStocksInput').value = stocksText;

        document.getElementById('mIndexModalIcon').innerText = '✏️';
        document.getElementById('mIndexModalTitle').innerText = 'Edit Manual Index';
        document.getElementById('mIndexSaveBtn').innerText = 'Save Changes';

        clearLiveStocksChipsSearch({ skipRender: true, noFocus: true });
        updateLiveStocksChipsPreview(stocksText);

        const modal = document.getElementById('momentumIndexFormModal');
        if (modal) modal.style.display = 'flex';
        setTimeout(() => {
            const input = document.getElementById('mIndexNameInput');
            if (input) input.focus();
        }, 100);
    }

    function closeMomentumFormModal() {
        setSmallcaseModalLoader('momentumIndexFormModal', false);
        const modal = document.getElementById('momentumIndexFormModal');
        if (modal) modal.style.display = 'none';
    }

    let liveParsedChipsCache = [];

    function focusStockInTextarea(symbol, dateAdded) {
        const textarea = document.getElementById('mIndexStocksInput');
        if (!textarea || !symbol) return;
        const text = textarea.value || '';
        const escSym = symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        let idx = -1;
        let len = symbol.length;
        if (dateAdded) {
            const dParts = dateAdded.split('/');
            if (dParts.length === 3) {
                const dayNum = parseInt(dParts[0], 10);
                const monNum = parseInt(dParts[1], 10);
                const yr = dParts[2];
                const re = new RegExp(`\\[\\s*${escSym}\\s*,\\s*0?${dayNum}[\\/\\-\\.]0?${monNum}[\\/\\-\\.](?:${yr}|${yr.slice(-2)})[^\\]]*\\]`, 'i');
                const m = re.exec(text);
                if (m) {
                    idx = m.index;
                    len = m[0].length;
                }
            }
        }
        if (idx === -1) {
            const m2 = new RegExp(escSym, 'i').exec(text);
            if (m2) {
                idx = m2.index;
                len = m2[0].length;
            }
        }
        if (idx !== -1) {
            textarea.focus();
            textarea.setSelectionRange(idx, idx + len);
            const linesBefore = text.slice(0, idx).split('\n').length - 1;
            const totalLines = Math.max(1, text.split('\n').length);
            textarea.scrollTop = Math.max(0, (linesBefore / totalLines) * textarea.scrollHeight - textarea.clientHeight / 3);
        }
    }

    function renderLiveStocksChipsList() {
        const container = document.getElementById('mIndexLiveChipsContainer');
        const list = document.getElementById('mIndexLiveChipsList');
        const countEl = document.getElementById('mIndexLiveChipsCount');
        const matchInfoEl = document.getElementById('mIndexLiveChipsMatchInfo');
        const searchEl = document.getElementById('mIndexChipsSearchInput');
        const clearBtn = document.getElementById('mIndexChipsSearchClearBtn');
        if (!container || !list) return;

        if (!list.dataset.chipClickBound) {
            list.dataset.chipClickBound = '1';
            list.addEventListener('click', (e) => {
                const chip = e.target.closest('.msc-chip');
                if (!chip) return;
                focusStockInTextarea(chip.dataset.symbol || '', chip.dataset.date || '');
            });
        }

        const total = liveParsedChipsCache.length;
        if (total === 0) {
            container.style.display = 'none';
            list.innerHTML = '';
            if (countEl) countEl.innerText = '0';
            if (matchInfoEl) {
                matchInfoEl.innerText = '';
                matchInfoEl.style.display = 'none';
            }
            if (clearBtn) clearBtn.style.display = 'none';
            return;
        }

        container.style.display = 'block';
        if (countEl) countEl.innerText = total;

        const rawQuery = searchEl ? searchEl.value.trim() : '';
        const query = rawQuery.toUpperCase();
        if (clearBtn) clearBtn.style.display = rawQuery ? 'inline-flex' : 'none';

        const filtered = query
            ? liveParsedChipsCache.filter(s => {
                const sym = String(s.symbol || '').toUpperCase();
                const dAdd = String(s.date_added || '').toUpperCase();
                const dExit = String(s.date_exited || '').toUpperCase();
                return sym.includes(query) || dAdd.includes(query) || dExit.includes(query);
            })
            : liveParsedChipsCache;

        if (matchInfoEl) {
            if (query) {
                matchInfoEl.innerText = ` · ${filtered.length} shown`;
                matchInfoEl.style.display = 'inline';
            } else {
                matchInfoEl.innerText = '';
                matchInfoEl.style.display = 'none';
            }
        }

        if (filtered.length === 0) {
            list.innerHTML = `<div class="msc-chips-empty">No constituents match "${escapeHtml(rawQuery)}"</div>`;
            return;
        }

        let chipsHtml = '';
        filtered.forEach(s => {
            const dateLabel = s.date_exited
                ? `${escapeHtml(s.date_added)} → ${escapeHtml(s.date_exited)}`
                : escapeHtml(s.date_added);
            chipsHtml += `
                <div class="msc-chip" data-symbol="${escapeHtml(s.symbol)}" data-date="${escapeHtml(s.date_added || '')}" title="Click to highlight ${escapeHtml(s.symbol)} in Stocks input">
                    <span class="msc-chip-sym">${escapeHtml(s.symbol)}</span>
                    <span class="msc-chip-date">${dateLabel}</span>
                </div>
            `;
        });
        list.innerHTML = chipsHtml;
    }

    function updateLiveStocksChipsPreview(text) {
        liveParsedChipsCache = parseStocksClient(text);
        renderLiveStocksChipsList();
    }

    function filterLiveStocksChipsPreview() {
        renderLiveStocksChipsList();
    }

    function clearLiveStocksChipsSearch(opts = {}) {
        const searchEl = document.getElementById('mIndexChipsSearchInput');
        if (searchEl) searchEl.value = '';
        if (opts && opts.skipRender) return;
        renderLiveStocksChipsList();
        if (searchEl && !(opts && opts.noFocus)) {
            searchEl.focus();
        }
    }

    function insertSampleStocksFormat() {
        const sample = `[RELIANCE, 01/01/2026], [TCS, 15/01/2026], [TITAN, 01/02/2026], [BAJFINANCE, 15/02/2026], [BHARTIARTL, 20/02/2026]`;
        const textarea = document.getElementById('mIndexStocksInput');
        if (textarea) {
            textarea.value = sample;
            updateLiveStocksChipsPreview(sample);
            textarea.focus();
        }
    }

    function clearStocksInput() {
        const textarea = document.getElementById('mIndexStocksInput');
        if (textarea) {
            textarea.value = '';
            clearLiveStocksChipsSearch({ skipRender: true, noFocus: true });
            updateLiveStocksChipsPreview('');
            textarea.focus();
        }
    }

    async function resolveStocksInput() {
        const textarea = document.getElementById('mIndexStocksInput');
        if (!textarea) return;
        const text = (textarea.value || '').trim();
        if (!text) {
            alertToast('Please enter stock names or symbols first', 'info');
            textarea.focus();
            return;
        }

        const resolveBtn = document.getElementById('mIndexResolveBtn');
        const origText = resolveBtn ? resolveBtn.innerHTML : '⚡ Resolve Symbols';
        if (resolveBtn) {
            resolveBtn.disabled = true;
            resolveBtn.innerHTML = '<span>⏳</span> Resolving...';
        }

        try {
            const res = await safeFetchJson('/api/momentum-smallcases/resolve-stocks', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ stocks: text })
            });

            if (res && res.success) {
                if (res.formatted_stocks) {
                    textarea.value = res.formatted_stocks;
                    updateLiveStocksChipsPreview(res.formatted_stocks);
                }
                const count = res.resolved_count || 0;
                const notEligible = Array.isArray(res.not_eligible) ? res.not_eligible : [];
                let msg = '';
                if (count > 0) {
                    const sampleList = Object.entries(res.replacements || {})
                        .slice(0, 4)
                        .map(([k, v]) => `${k} → ${v}`)
                        .join(', ');
                    msg = `Resolved ${count} stock name(s) to NSE tickers: ${sampleList}`;
                } else {
                    msg = `Verified ${res.eligible_count ?? res.total_count ?? 0} stock(s) as valid NSE tickers.`;
                }
                if (notEligible.length > 0) {
                    const badSample = notEligible.slice(0, 4).map(x => `${x.symbol || x.input}`).join(', ');
                    msg += ` | Not eligible (${notEligible.length}): ${badSample}`;
                    alertToast(msg, 'warning');
                } else {
                    alertToast(msg, 'success');
                }
            } else {
                alertToast(res?.error || 'Could not resolve symbols', 'warning');
            }
        } catch (err) {
            console.error('Error resolving stock symbols:', err);
            alertToast('Error resolving stock symbols: ' + err.message, 'error');
        } finally {
            if (resolveBtn) {
                resolveBtn.disabled = false;
                resolveBtn.innerHTML = origText;
            }
        }
    }

    async function saveManualIndex() {
        if (isSubmitting) return;

        const name = (document.getElementById('mIndexNameInput')?.value || '').trim();
        const description = (document.getElementById('mIndexDescInput')?.value || '').trim();
        const stocks = (document.getElementById('mIndexStocksInput')?.value || '').trim();
        const editId = (document.getElementById('mIndexEditId')?.value || '').trim();

        if (!name) {
            alertToast('Please enter an index name', 'warning');
            document.getElementById('mIndexNameInput')?.focus();
            return;
        }

        const saveBtn = document.getElementById('mIndexSaveBtn');
        const originalText = saveBtn ? saveBtn.innerText : 'Save';
        if (saveBtn) {
            saveBtn.disabled = true;
            saveBtn.innerHTML = '<span>⏳</span> Saving...';
        }
        isSubmitting = true;

        setSmallcaseModalLoader('momentumIndexFormModal', true, {
            title: editId ? 'Updating Manual Index...' : 'Creating Manual Index...',
            badge: 'Constituent Universe',
            subtitle: 'Validating format and registering constituent stocks...'
        });

        const url = editId ? `/api/momentum-smallcases/indices/${encodeURIComponent(editId)}` : '/api/momentum-smallcases/indices';
        const method = editId ? 'PUT' : 'POST';

        try {
            const data = await safeFetchJson(url, {
                method: method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: name,
                    description: description,
                    stocks: stocks
                })
            });

            if (!data.success) {
                alertToast(data.error || 'Failed to save index', 'error');
                return;
            }

            closeMomentumFormModal();

            const report = data.sync_report;
            if (report && typeof report === 'object') {
                const alreadyCnt = report.already_available_count || 0;
                const newlyCnt = report.newly_added_count || 0;
                const notEligCnt = report.not_eligible_count || 0;
                const newlySyms = Array.isArray(report.newly_added_symbols) ? report.newly_added_symbols : [];
                const notEligList = Array.isArray(report.not_eligible) ? report.not_eligible : [];

                const toastSummary = `${editId ? 'Updated' : 'Created'} "${name}": ${alreadyCnt} already available, ${newlyCnt} newly added${notEligCnt > 0 ? `, ${notEligCnt} not eligible` : ''}`;
                alertToast(toastSummary, notEligCnt > 0 ? 'warning' : 'success');

                const subview = document.getElementById('msc-subview-manual-indices');
                if (subview) {
                    const prev = document.getElementById('msc-manual-index-sync-report');
                    if (prev) prev.remove();
                    const banner = document.createElement('div');
                    banner.id = 'msc-manual-index-sync-report';
                    banner.style.cssText = 'margin-bottom: 16px; padding: 14px 16px; border-radius: 8px; background: var(--bg-card); border: 1px solid rgba(14, 165, 233, 0.35); display: flex; flex-direction: column; gap: 6px; font-size: 13px;';
                    const newlyHtml = newlySyms.length > 0
                        ? `<div style="color: #10b981;"><strong>Newly Added (${newlyCnt}):</strong> ${newlySyms.map(s => `<code>${escapeHtml(s)}</code>`).join(', ')}${report.bg_sync_started ? ' <span style="opacity:0.85;">(Backfilling prices in background)</span>' : ''}</div>`
                        : '';
                    const notEligHtml = notEligList.length > 0
                        ? `<div style="color: #f59e0b;"><strong>Not Eligible (${notEligCnt}):</strong> ${notEligList.map(x => `<code>${escapeHtml(x.symbol || x.input)}</code> (${escapeHtml(x.reason || 'Unverified')})`).join(', ')}</div>`
                        : '';
                    banner.innerHTML = `
                        <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px;">
                            <div style="font-weight: 700; color: var(--text-primary);">
                                Stock Closing Prices Verification — ${escapeHtml(name)}
                            </div>
                            <button type="button" onclick="this.closest('#msc-manual-index-sync-report').remove()" style="background: none; border: none; color: var(--text-secondary); cursor: pointer; font-size: 16px;">&times;</button>
                        </div>
                        <div style="color: var(--text-secondary);">
                            Already Available: <strong style="color: var(--text-primary);">${alreadyCnt}</strong> &bull;
                            Newly Added: <strong style="color: #10b981;">${newlyCnt}</strong> &bull;
                            Not Eligible: <strong style="color: ${notEligCnt > 0 ? '#f59e0b' : 'var(--text-primary)'};">${notEligCnt}</strong>
                        </div>
                        ${newlyHtml}
                        ${notEligHtml}
                    `;
                    subview.prepend(banner);
                }
            } else {
                alertToast(editId ? `Updated index "${name}"` : `Created index "${name}"`, 'success');
            }
            if (typeof comparisonState !== 'undefined' && comparisonState.cachedIndices) {
                comparisonState.cachedIndices = {};
            }
            await loadMomentumManualIndices();
        } catch (err) {
            console.error('Error saving manual index:', err);
            alertToast('Error saving index: ' + err.message, 'error');
        } finally {
            isSubmitting = false;
            setSmallcaseModalLoader('momentumIndexFormModal', false);
            if (saveBtn) {
                saveBtn.disabled = false;
                saveBtn.innerText = originalText;
            }
        }
    }

    // View Manual Index Modal
    async function openViewManualIndexModal(indexId) {
        ensureModalsAttachedToBody();
        currentViewingIndex = null;
        setSmallcaseModalLoader('momentumIndexViewModal', true, {
            title: 'Loading Index Constituents...',
            badge: 'Constituent Universe',
            subtitle: 'Retrieving constituent stocks and tracking dates...'
        });
        const modal = document.getElementById('momentumIndexViewModal');
        if (modal) modal.style.display = 'flex';

        const nameEl = document.getElementById('mIndexViewName');
        const subEl = document.getElementById('mIndexViewSubtitle');
        const descEl = document.getElementById('mIndexViewDescBox');
        const countEl = document.getElementById('mIndexViewCount');
        const createdEl = document.getElementById('mIndexViewCreated');
        const updatedEl = document.getElementById('mIndexViewUpdated');
        const tbody = document.getElementById('mIndexViewStocksTbody');
        const rawEl = document.getElementById('mIndexViewRawStocks');
        const counter = document.getElementById('mIndexViewStocksCounter');

        if (nameEl) nameEl.innerText = 'Loading Index...';
        if (subEl) subEl.innerText = 'Fetching constituent data...';
        if (descEl) descEl.innerText = '—';
        if (tbody) tbody.innerHTML = `<tr><td colspan="3" style="text-align: center; padding: 30px; color: var(--text-secondary);">⏳ Loading constituent stocks...</td></tr>`;

        try {
            const data = await safeFetchJson(`/api/momentum-smallcases/indices/${encodeURIComponent(indexId)}?enrich=0`);
            if (!data.success || !data.index) {
                if (tbody) tbody.innerHTML = `<tr><td colspan="3" style="text-align: center; color: #ef4444; padding: 20px;">Could not load index details.</td></tr>`;
                return;
            }

            const idx = data.index;
            currentViewingIndex = idx;

            if (nameEl) nameEl.innerText = idx.name || 'Unnamed Index';
            if (subEl) subEl.innerText = `ID: ${idx.id}`;
            if (descEl) {
                descEl.innerText = idx.description || 'No description provided for this index.';
            }

            // Strictly sort constituent stocks by date_added ascending, then symbol ascending
            const stocks = (idx.stocks || []).slice().sort((a, b) => {
                const dtA = parseDateAddedForSort(a.date_added);
                const dtB = parseDateAddedForSort(b.date_added);
                if (dtA !== dtB) return dtA - dtB;
                return (a.symbol || '').localeCompare(b.symbol || '');
            });
            idx.stocks = stocks;

            if (countEl) countEl.innerText = stocks.length;
            if (createdEl) createdEl.innerText = formatDateDisplay(idx.created_at);
            if (updatedEl) updatedEl.innerText = formatDateDisplay(idx.updated_at || idx.created_at);

            let rawStr = stocks.length > 0 ? stocks.map(s => `[${s.symbol}, ${s.date_added}]`).join(', ') : (idx.raw_stocks || '');
            if (rawEl) rawEl.innerText = rawStr || 'No constituent stocks registered.';

            if (counter) counter.innerText = `${stocks.length} ${stocks.length === 1 ? 'constituent' : 'constituents'} (ordered by Date Added ▲ ASC)`;

            if (stocks.length === 0) {
                if (tbody) tbody.innerHTML = `<tr><td colspan="3" style="text-align: center; color: var(--text-secondary); padding: 30px;">No stocks in this index. Click "Edit Index" to add stocks.</td></tr>`;
            } else {
                let rowsHtml = '';
                stocks.forEach((s, i) => {
                    rowsHtml += `
                        <tr>
                            <td style="color: var(--text-secondary); padding: 9px 14px; width: 45px;">${i + 1}</td>
                            <td style="padding: 9px 14px;">
                                <div style="display: flex; align-items: center; gap: 6px;">
                                    <strong style="color: var(--text-primary); font-size: 13px; cursor: pointer;" onclick="if(typeof openInHouseChart==='function') openInHouseChart('${escapeHtml(s.symbol)}');" title="Open chart for ${escapeHtml(s.symbol)}">
                                        ${escapeHtml(s.symbol)}
                                    </strong>
                                    ${s.company_name && s.company_name !== s.symbol ? `<span style="font-size: 11.5px; color: var(--text-secondary);">(${escapeHtml(s.company_name)})</span>` : ''}
                                </div>
                            </td>
                            <td style="padding: 9px 14px;">
                                <span class="badge" style="background: rgba(16, 185, 129, 0.1); border: 1px solid rgba(16, 185, 129, 0.3); color: #10b981; font-size: 11.5px; font-weight: 600; padding: 2px 8px; border-radius: 4px; font-family: monospace;">
                                    📅 ${escapeHtml(s.date_added)}
                                </span>
                            </td>
                        </tr>
                    `;
                });
                if (tbody) tbody.innerHTML = rowsHtml;
            }
        } catch (err) {
            console.error('Error fetching view details:', err);
            if (tbody) tbody.innerHTML = `<tr><td colspan="3" style="text-align: center; color: #ef4444; padding: 20px;">Failed to load details: ${escapeHtml(err.message)}</td></tr>`;
        } finally {
            setSmallcaseModalLoader('momentumIndexViewModal', false);
        }
    }

    function closeMomentumViewModal() {
        setSmallcaseModalLoader('momentumIndexViewModal', false);
        const modal = document.getElementById('momentumIndexViewModal');
        if (modal) modal.style.display = 'none';
        currentViewingIndex = null;
    }

    function editFromViewModal() {
        if (!currentViewingIndex || !currentViewingIndex.id) return;
        const id = currentViewingIndex.id;
        closeMomentumViewModal();
        openEditManualIndexModal(id);
    }

    function copyViewRawStocks() {
        const rawEl = document.getElementById('mIndexViewRawStocks');
        if (!rawEl) return;
        const text = rawEl.innerText || '';
        if (!text) {
            alertToast('No stocks string to copy', 'info');
            return;
        }

        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(() => {
                alertToast('Stocks string copied to clipboard!', 'success');
            }).catch(() => {
                fallbackCopy(text);
            });
        } else {
            fallbackCopy(text);
        }
    }

    function fallbackCopy(text) {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        try {
            document.execCommand('copy');
            alertToast('Stocks string copied to clipboard!', 'success');
        } catch (_) {
            alertToast('Could not copy string', 'error');
        }
        document.body.removeChild(ta);
    }

    // Compare Index Top Error Alert helpers
    function showComparisonTopError(msg, title = 'Comparison Error') {
        const banner = document.getElementById('mscCompTopErrorAlert');
        const msgEl = document.getElementById('mscCompTopErrorMsg');
        const titleEl = document.getElementById('mscCompTopErrorTitle');
        const body = document.querySelector('.msc-comp-body');
        if (msgEl) msgEl.innerText = msg;
        if (titleEl) titleEl.innerText = title;
        if (banner) {
            banner.style.display = 'flex';
            if (body) {
                try {
                    body.scrollTo({ top: 0, behavior: 'smooth' });
                } catch (_) {
                    body.scrollTop = 0;
                }
            }
        }
    }

    function hideComparisonTopError() {
        const banner = document.getElementById('mscCompTopErrorAlert');
        if (banner) banner.style.display = 'none';
    }

    window.showComparisonTopError = showComparisonTopError;
    window.hideComparisonTopError = hideComparisonTopError;

    // Unified Toast / Alert (Guaranteed to always show on top of any active popup)
    function alertToast(msg, type = 'info') {
        const compModal = document.getElementById('mscIndexComparisonModal');
        const isCompOpen = compModal && compModal.style.display !== 'none' && !comparisonState.isMinimized;
        if (isCompOpen && (type === 'error' || type === 'warning')) {
            showComparisonTopError(msg, type === 'error' ? 'Comparison Error' : 'Validation Notice');
        }

        // Always re-append toast container to body so it stays at the top of the stacking tree
        const toastCont = document.getElementById('appBottomToastContainer');
        if (toastCont && toastCont.parentElement) {
            toastCont.style.zIndex = '9999999';
            if (toastCont.parentElement !== document.body) {
                document.body.appendChild(toastCont);
            }
        }

        if (typeof window.showToast === 'function') {
            window.showToast(msg, type);
        } else {
            alert(msg);
        }
    }

    // =========================================================================
    // MULTI-INDEX MOMENTUM COMPARISON ENGINE (SAME GRAPH, DB DATA ONLY)
    // =========================================================================
    const DEFAULT_COMP_FORMULA = '(50% * 1M price return + 30% * 2M price return + 10% * 5M price return + 10% * 9M price return ) / (1M Price Volatility + 3M Price Volatility)';

    const comparisonState = {
        indicesCatalog: [],
        indexRows: [],
        chartInstance: null,
        simulationResults: null,
        activeSelectedIndexId: null,
        isRunning: false,
        isMinimized: false,
        cachedIndices: {},
        savedResults: [],
        selectedSavedId: '',
        isSavingRowId: null,
        hasLoadedSavedOrRun: false,
        lastCacheDate: (function() {
            try { return localStorage.getItem('msc_comp_cache_date'); } catch(e) { return null; }
        })()
    };

    const COMPARISON_PALETTE = [
        '#3b82f6', // 0: Blue
        '#10b981', // 1: Emerald
        '#f59e0b', // 2: Amber
        '#ec4899', // 3: Pink
        '#8b5cf6', // 4: Purple
        '#06b6d4', // 5: Cyan
        '#ef4444', // 6: Red
        '#14b8a6', // 7: Teal
        '#f97316', // 8: Bright Orange
        '#6366f1', // 9: Indigo
        '#84cc16', // 10: Lime
        '#d946ef', // 11: Fuchsia
        '#0284c7', // 12: Sky Blue
        '#e11d48', // 13: Rose
        '#eab308', // 14: Yellow
        '#22c55e', // 15: Green
        '#a855f7', // 16: Violet
        '#38bdf8', // 17: Light Blue
        '#fb923c', // 18: Coral
        '#4ade80', // 19: Mint
        '#c084fc', // 20: Lavender
        '#f43f5e', // 21: Watermelon
        '#2dd4bf', // 22: Aqua
        '#fbbf24', // 23: Marigold
        '#818cf8', // 24: Periwinkle
    ];

    function getUniqueComparisonColor(existingRows) {
        const usedColors = new Set((existingRows || []).map(r => (r.color || '').trim().toLowerCase()).filter(Boolean));
        for (const c of COMPARISON_PALETTE) {
            if (!usedColors.has(c.toLowerCase())) {
                return c;
            }
        }
        // Fallback: Golden angle HSL generation for theoretically unlimited non-repeating colors
        const idx = existingRows ? existingRows.length : 0;
        const hue = Math.round((idx * 137.508) % 360);
        return `hsl(${hue}, 80%, 50%)`;
    }

    function ensureUniqueComparisonColors(rows) {
        if (!rows || !Array.isArray(rows)) return;
        const seen = new Set();
        rows.forEach((row, idx) => {
            const c = (row.color || '').trim().toLowerCase();
            if (!c || seen.has(c)) {
                row.color = getUniqueComparisonColor(rows.filter((_, i) => i < idx));
            }
            seen.add((row.color || '').trim().toLowerCase());
        });
    }

    function getCurrentComparisonCommonParams() {
        const startInput = document.getElementById('mscCompStartDate');
        const amountInput = document.getElementById('mscCompAmount');
        const stepupInput = document.getElementById('mscCompStepupAmount');
        const feeInput = document.getElementById('mscCompFeePct');
        const cutoffInput = document.getElementById('mscCompCutoffDate');
        const applyTaxInput = document.getElementById('mscCompApplyTax');

        let startDate = (startInput?.value || '2024-01-01').trim().slice(0, 10) || '2024-01-01';
        const parts = startDate.split('-');
        if (parts.length === 3 && parseInt(parts[0], 10) < 2013) {
            startDate = '2013-01-01';
        }
        const rawAmt = parseFloat(amountInput?.value);
        const amount = (Number.isFinite(rawAmt) && rawAmt > 0) ? Math.round(rawAmt * 100) / 100 : 100000;
        const rawStep = (stepupInput?.value || '').trim();
        const parsedStep = rawStep === '' ? 0.0 : parseFloat(rawStep);
        const stepup = (Number.isFinite(parsedStep) && parsedStep >= 0) ? Math.round(parsedStep * 100) / 100 : 0.0;
        const rawFee = (feeInput?.value || '').trim();
        const parsedFee = rawFee === '' ? 0.0 : parseFloat(rawFee);
        const feePct = (Number.isFinite(parsedFee) && parsedFee >= 0 && parsedFee <= 100) ? Math.round(parsedFee * 10000) / 10000 : 0.1;
        const cutoffDate = (cutoffInput?.value || '').trim().slice(0, 10) || getTodayISTStr();
        const applyTax = applyTaxInput ? (applyTaxInput.value === 'yes') : true;

        return {
            start_date: startDate,
            cutoff_date: cutoffDate,
            amount_to_invest: amount,
            stepup_amount: stepup,
            fee_pct: feePct,
            apply_tax: applyTax,
        };
    }

    function applyComparisonCommonParamsToDOM(common) {
        if (!common || typeof common !== 'object') return;
        const startInput = document.getElementById('mscCompStartDate');
        const amountInput = document.getElementById('mscCompAmount');
        const stepupInput = document.getElementById('mscCompStepupAmount');
        const feeInput = document.getElementById('mscCompFeePct');
        const cutoffInput = document.getElementById('mscCompCutoffDate');
        const applyTaxInput = document.getElementById('mscCompApplyTax');

        if (startInput && common.start_date) startInput.value = String(common.start_date).slice(0, 10);
        if (amountInput && common.amount_to_invest != null) amountInput.value = Number(common.amount_to_invest);
        if (stepupInput) {
            const st = Number(common.stepup_amount || 0);
            stepupInput.value = st > 0 ? st : '';
        }
        if (feeInput && common.fee_pct != null) {
            feeInput.value = formatFeePctLabel(common.fee_pct);
        }
        if (cutoffInput && common.cutoff_date) cutoffInput.value = String(common.cutoff_date).slice(0, 10);
        if (applyTaxInput && common.apply_tax != null) {
            applyTaxInput.value = common.apply_tax ? 'yes' : 'no';
        }
    }

    function getRowSelectedIndices(row) {
        if (!row) return [];
        return normalizeMultiIndexSelection(
            row.selected_indices,
            row.index_id,
            row.index_name,
            row.index_type
        );
    }

    function syncMultiIndexRowFields(row) {
        if (!row) return row;
        const normSel = getRowSelectedIndices(row);
        row.selected_indices = normSel;
        if (isMultiIndexList(normSel)) {
            row.index_id = buildMultiIndexParamToken(normSel);
            row.index_name = buildMultiIndexDisplayName(normSel);
            row.index_type = 'multi';
        } else if (normSel.length === 1) {
            row.index_id = normSel[0].index_id;
            row.index_name = normSel[0].index_name;
            row.index_type = normSel[0].index_type || 'nifty';
        } else {
            row.index_id = '';
            row.index_name = '';
            row.index_type = 'nifty';
        }
        return row;
    }

    function restoreMultiIndexRowFromSaved(savedCfg, savedResult) {
        const rawSel = (savedCfg && savedCfg.selected_indices) || (savedResult && savedResult.selected_indices);
        const rawId = (savedCfg && savedCfg.index_id) || (savedResult && savedResult.index_id) || 'NIFTY_50';
        const rawName = (savedCfg && savedCfg.index_name) || (savedResult && savedResult.index_name) || 'Index';
        const rawType = (savedCfg && savedCfg.index_type) || (savedResult && savedResult.index_type)
            || (String(rawId).startsWith('midx_') ? 'manual' : 'nifty');
        const normSel = normalizeMultiIndexSelection(rawSel, rawId, rawName, rawType);
        if (isMultiIndexList(normSel)) {
            return {
                selected_indices: normSel,
                index_id: buildMultiIndexParamToken(normSel),
                index_name: buildMultiIndexDisplayName(normSel, rawName),
                index_type: 'multi',
            };
        }
        const one = normSel[0] || { index_id: rawId, index_name: rawName, index_type: rawType };
        return {
            selected_indices: normSel,
            index_id: one.index_id,
            index_name: one.index_name,
            index_type: one.index_type,
        };
    }

    function buildComparisonParamKey(common, row) {
        const startD = String((common && common.start_date) || '2024-01-01').trim().slice(0, 10) || '2024-01-01';
        const cutoffD = String((common && common.cutoff_date) || '').trim().slice(0, 10) || getTodayISTStr();
        const amtNum = Number((common && common.amount_to_invest) || 100000);
        const stepNum = Number((common && common.stepup_amount) || 0);
        const feeNum = Number((common && common.fee_pct != null) ? common.fee_pct : 0.1);
        const applyTax = Boolean(common && common.apply_tax);

        const rowSel = getRowSelectedIndices(row);
        const idxId = isMultiIndexList(rowSel)
            ? buildMultiIndexParamToken(rowSel)
            : String((row && row.index_id) || (rowSel[0] && rowSel[0].index_id) || '').trim().toUpperCase();
        const stocks = Math.max(1, parseInt((row && row.no_of_stocks) || 12, 10) || 12);
        const exitReg = Math.max(1, parseInt((row && row.exit_regime_ranking) || 22, 10) || 22);
        const rebalDay = Math.max(1, Math.min(28, parseInt((row && row.rebalance_day) || 21, 10) || 21));
        const trimYes = Boolean(row && (row.trim_existing === true || String(row.trim_existing).toLowerCase() === 'yes' || row.trim_existing === 'true' || row.trim_existing === '1' || row.trim_existing === 1));
        const daysPerMo = normalizeTradingDaysValue(row && row.trading_days_per_month, 21);
        const rawFormula = String((row && row.formula) || DEFAULT_COMP_FORMULA).trim() || DEFAULT_COMP_FORMULA;
        const formulaTok = (rawFormula === DEFAULT_COMP_FORMULA.trim()) ? 'DEFAULT' : rawFormula;

        return [
            startD,
            cutoffD,
            (Number.isFinite(amtNum) && amtNum > 0 ? amtNum : 100000).toFixed(2),
            (Number.isFinite(stepNum) && stepNum >= 0 ? stepNum : 0).toFixed(2),
            (Number.isFinite(feeNum) && feeNum >= 0 ? feeNum : 0.1).toFixed(4),
            applyTax ? 'tax_on' : 'tax_off',
            idxId,
            String(stocks),
            String(exitReg),
            String(rebalDay),
            trimYes ? 'yes' : 'no',
            String(daysPerMo),
            formulaTok
        ].join('|');
    }

    function formatSavedComparisonOptionText(saved, allSaved) {
        const base = String(saved?.name || saved?.index_id || 'Saved Result');
        const dupCount = (allSaved || []).filter(x => x && x.name === base).length;
        if (dupCount <= 1) return base;
        const c = saved.common || {};
        const cfg = saved.config || {};
        const amtLabel = c.amount_to_invest != null ? `₹${formatCurrency(c.amount_to_invest)}` : '';
        const feeLabel = c.fee_pct != null ? `${formatFeePctLabel(c.fee_pct)}%` : '';
        const taxLabel = c.apply_tax ? 'Tax' : 'PreTax';
        const cutParts = String(c.cutoff_date || '').split('-');
        const cutLabel = cutParts.length === 3 ? `to ${cutParts[1]}/${cutParts[0].slice(-2)}` : '';
        const rebLabel = cfg.rebalance_day ? `R${cfg.rebalance_day}` : '';
        const trimLabel = cfg.trim_existing ? 'Trim' : '';
        const extra = [amtLabel, feeLabel, taxLabel, rebLabel, trimLabel, cutLabel].filter(Boolean).join(' · ');
        return extra ? `${base} [${extra}]` : base;
    }

    function renderSavedComparisonDropdown() {
        const sel = document.getElementById('mscCompSavedSelect');
        const loadBtn = document.getElementById('mscCompLoadSavedBtn');
        const delBtn = document.getElementById('mscCompDeleteSavedBtn');
        const allSaved = Array.isArray(comparisonState.savedResults) ? comparisonState.savedResults : [];
        const loadedSavedIds = new Set(
            (comparisonState.indexRows || [])
                .map(r => r && r.loadedSavedId)
                .filter(Boolean)
        );
        const list = allSaved.filter(item => item && item.id && !loadedSavedIds.has(item.id));

        if (sel) {
            const prevSelected = comparisonState.selectedSavedId || sel.value || '';
            const defaultOptionLabel = (list.length === 0 && allSaved.length > 0)
                ? `📂 All Saved Loaded (${allSaved.length})`
                : `📂 Saved Results (${list.length})`;
            let optsHtml = `<option value="">${escapeHtml(defaultOptionLabel)}</option>`;
            list.forEach(item => {
                const label = formatSavedComparisonOptionText(item, allSaved);
                const c = item.common || {};
                const prev = item.summary_preview || {};
                const titleInfo = `${item.name} | Inv: ₹${formatCurrency(c.amount_to_invest || 0)} | Cutoff: ${formatDateDisplay(c.cutoff_date || '')} | Fee: ${formatFeePctLabel(c.fee_pct != null ? c.fee_pct : 0.1)}% | ${c.apply_tax ? 'Equity Tax' : 'Pre-Tax'} | CAGR: ${Number(prev.cagr || 0).toFixed(2)}%`;
                optsHtml += `<option value="${escapeHtml(item.id)}" title="${escapeHtml(titleInfo)}">${escapeHtml(label)}</option>`;
            });
            sel.innerHTML = optsHtml;
            const stillExists = list.some(x => x && x.id === prevSelected);
            sel.value = stillExists ? prevSelected : '';
            comparisonState.selectedSavedId = sel.value;
        }

        const hasSelection = Boolean(sel && sel.value);
        if (loadBtn) loadBtn.disabled = !hasSelection;
        if (delBtn) delBtn.disabled = !hasSelection;
    }

    function handleSavedComparisonSelectChange() {
        const sel = document.getElementById('mscCompSavedSelect');
        comparisonState.selectedSavedId = sel ? sel.value : '';
        const loadBtn = document.getElementById('mscCompLoadSavedBtn');
        const delBtn = document.getElementById('mscCompDeleteSavedBtn');
        const hasSelection = Boolean(comparisonState.selectedSavedId);
        if (loadBtn) loadBtn.disabled = !hasSelection;
        if (delBtn) delBtn.disabled = !hasSelection;
    }

    async function loadSavedComparisonResultsList() {
        try {
            const data = await safeFetchJson('/api/momentum-smallcases/compare-indices/saved');
            if (data && data.success && Array.isArray(data.saved)) {
                comparisonState.savedResults = data.saved;
            }
        } catch (e) {
            console.warn('Error fetching saved comparison results:', e);
        }
        renderSavedComparisonDropdown();
        refreshComparisonSaveButtonsState();
    }

    function refreshComparisonSaveButtonsState() {
        const btns = document.querySelectorAll('.msc-comp-save-btn');
        if (!btns || btns.length === 0) return;
        const commonObj = getCurrentComparisonCommonParams();
        const savedByKey = new Map();
        (comparisonState.savedResults || []).forEach(s => {
            if (s && s.param_key) savedByKey.set(s.param_key, s);
        });

        btns.forEach(btn => {
            const rowId = btn.getAttribute('data-row-id');
            const row = (comparisonState.indexRows || []).find(r => r.id === rowId);
            if (!row) {
                btn.disabled = true;
                btn.classList.remove('is-saved');
                btn.innerHTML = '💾 Save';
                return;
            }
            if (comparisonState.isSavingRowId === rowId) {
                btn.disabled = true;
                btn.innerHTML = '⏳ Saving...';
                return;
            }
            const key = buildComparisonParamKey(commonObj, row);
            const hasLoadedData = Boolean(comparisonState.cachedIndices && comparisonState.cachedIndices[key]);
            const existingSaved = savedByKey.get(key);

            if (!hasLoadedData) {
                btn.disabled = true;
                btn.classList.remove('is-saved');
                btn.innerHTML = '💾 Save';
                btn.title = 'Run Comparison first to load data before saving';
            } else if (existingSaved) {
                btn.disabled = true;
                btn.classList.add('is-saved');
                btn.innerHTML = '✅ Saved';
                btn.title = `Saved in DB as "${existingSaved.name}"`;
            } else {
                btn.disabled = false;
                btn.classList.remove('is-saved');
                btn.innerHTML = '💾 Save';
                btn.title = 'Save this index comparison result for instant reuse';
            }
        });
    }

    function onComparisonConfigInputChanged() {
        syncComparisonRowsFromDOM();
        refreshComparisonSaveButtonsState();
    }

    async function loadComparisonIndicesCatalog() {
        if (comparisonState.indicesCatalog && comparisonState.indicesCatalog.length > 0) {
            return comparisonState.indicesCatalog;
        }
        try {
            const res = await fetch('/api/momentum-smallcases/indices-catalog');
            const data = await res.json();
            if (data.success && Array.isArray(data.indices)) {
                comparisonState.indicesCatalog = data.indices;
                if (data.earliest_month) {
                    const badge = document.getElementById('mscCompDataAvailableBadge');
                    if (badge) badge.innerText = `💡 Data available from ${data.earliest_month}`;
                }
                return data.indices;
            }
        } catch (e) {
            console.error('Error fetching indices catalog for comparison:', e);
        }
        return [];
    }

    async function openIndexComparisonModal() {
        ensureModalsAttachedToBody();
        comparisonState.isMinimized = false;
        const dock = document.getElementById('mscIndexComparisonDock');
        if (dock) dock.style.display = 'none';

        const modal = document.getElementById('mscIndexComparisonModal');
        if (!modal) return;
        modal.style.display = 'flex';

        // Check fresh day rollover: Clear cache once per day when date changes
        const todayStr = getTodayISTStr();
        if (comparisonState.lastCacheDate !== todayStr) {
            console.log(`[Multi-Index Comparison] Fresh day detected (${todayStr} vs previous ${comparisonState.lastCacheDate}). Clearing cache once for today.`);
            comparisonState.cachedIndices = {};
            comparisonState.lastCacheDate = todayStr;
            try {
                localStorage.setItem('msc_comp_cache_date', todayStr);
            } catch (e) {}
        }

        // Set default dates and capital
        const startInput = document.getElementById('mscCompStartDate');
        const amountInput = document.getElementById('mscCompAmount');
        const stepupInput = document.getElementById('mscCompStepupAmount');
        const feeInput = document.getElementById('mscCompFeePct');
        const cutoffInput = document.getElementById('mscCompCutoffDate');

        if (startInput) {
            if (!startInput.value) startInput.value = '2024-01-01';
            startInput.min = '2013-01-01';
            startInput.max = todayStr;
        }
        if (amountInput && !amountInput.value) amountInput.value = '100000';
        if (stepupInput) stepupInput.value = '';
        if (feeInput && feeInput.value === '') feeInput.value = '0.10';
        if (cutoffInput && !cutoffInput.value) {
            cutoffInput.value = todayStr;
        }

        // Fetch catalog & saved comparison results list in parallel
        await Promise.all([
            loadComparisonIndicesCatalog(),
            loadSavedComparisonResultsList(),
        ]);

        // Initialize default 2 rows if empty
        if (!comparisonState.indexRows || comparisonState.indexRows.length === 0) {
            const cat = comparisonState.indicesCatalog || [];
            const idx1 = cat[0] || { id: 'NIFTY_50', name: 'NIFTY 50', type: 'nifty' };
            const idx2 = cat[3] || cat[1] || { id: 'NIFTY_SMALLCAP_250', name: 'NIFTY SMALLCAP 250', type: 'nifty' };

            comparisonState.indexRows = [
                {
                    id: 'comp_row_1',
                    index_id: idx1.id,
                    index_name: idx1.name,
                    index_type: idx1.type || 'nifty',
                    selected_indices: [{ index_id: idx1.id, index_name: idx1.name, index_type: idx1.type || 'nifty' }],
                    no_of_stocks: 12,
                    exit_regime_ranking: 22,
                    rebalance_day: 21,
                    trim_existing: 'no',
                    trading_days_per_month: 21,
                    color: COMPARISON_PALETTE[0]
                },
                {
                    id: 'comp_row_2',
                    index_id: idx2.id,
                    index_name: idx2.name,
                    index_type: idx2.type || 'nifty',
                    selected_indices: [{ index_id: idx2.id, index_name: idx2.name, index_type: idx2.type || 'nifty' }],
                    no_of_stocks: 12,
                    exit_regime_ranking: 22,
                    rebalance_day: 21,
                    trim_existing: 'no',
                    trading_days_per_month: 21,
                    color: COMPARISON_PALETTE[1]
                }
            ];
        }

        renderComparisonIndexRows();
        refreshComparisonSaveButtonsState();

        // If results already exist and user was minimized or re-opened, render chart/summary
        if (comparisonState.simulationResults) {
            const emptyNotice = document.getElementById('mscCompChartEmptyNotice');
            if (emptyNotice) emptyNotice.style.display = 'none';
            setTimeout(() => {
                if (comparisonState.chartInstance) {
                    comparisonState.chartInstance.resize();
                } else {
                    renderComparisonMultiLineChart(comparisonState.simulationResults);
                }
            }, 50);
            return;
        }

        // Show friendly initial placeholder - only run simulation when user clicks 'Run Comparison'
        const emptyNotice = document.getElementById('mscCompChartEmptyNotice');
        const emptyText = document.getElementById('mscCompChartEmptyText');
        if (emptyNotice) {
            emptyNotice.style.display = 'flex';
            const iconSpan = emptyNotice.querySelector('span:first-child');
            if (iconSpan) iconSpan.innerText = '📊';
        }
        if (emptyText) {
            emptyText.innerText = "Configure parameters and indices above, then click 'Run Comparison' to simulate.";
        }
    }

    function closeIndexComparisonModal() {
        hideComparisonTopError();
        const existingCustomTip = document.getElementById('mscCompChartCustomTooltip');
        if (existingCustomTip) existingCustomTip.remove();
        comparisonState.isMinimized = false;
        const dock = document.getElementById('mscIndexComparisonDock');
        if (dock) dock.style.display = 'none';

        const modal = document.getElementById('mscIndexComparisonModal');
        if (modal) modal.style.display = 'none';
        if (comparisonState.chartInstance) {
            comparisonState.chartInstance.destroy();
            comparisonState.chartInstance = null;
        }
    }

    function minimizeIndexComparisonModal() {
        ensureModalsAttachedToBody();
        comparisonState.isMinimized = true;
        const modal = document.getElementById('mscIndexComparisonModal');
        const dock = document.getElementById('mscIndexComparisonDock');
        if (modal) modal.style.display = 'none';
        if (dock) {
            dock.style.display = 'flex';
            updateIndexComparisonDockUI();
        }
    }

    function restoreIndexComparisonModal() {
        comparisonState.isMinimized = false;
        const modal = document.getElementById('mscIndexComparisonModal');
        const dock = document.getElementById('mscIndexComparisonDock');
        if (dock) dock.style.display = 'none';
        if (modal) {
            modal.style.display = 'flex';
            if (comparisonState.simulationResults) {
                setTimeout(() => {
                    if (comparisonState.chartInstance) {
                        comparisonState.chartInstance.resize();
                    } else {
                        renderComparisonMultiLineChart(comparisonState.simulationResults);
                    }
                }, 50);
            }
        }
    }

    function closeIndexComparisonDock() {
        comparisonState.isMinimized = false;
        const dock = document.getElementById('mscIndexComparisonDock');
        if (dock) dock.style.display = 'none';
    }

    function updateIndexComparisonDockUI() {
        const dock = document.getElementById('mscIndexComparisonDock');
        if (!dock) return;
        const titleEl = document.getElementById('compDockTitle');
        const statusEl = document.getElementById('compDockStatus');
        const count = (comparisonState.indexRows || []).length;
        if (titleEl) {
            titleEl.innerText = `Index Comparison (${count} ${count === 1 ? 'Index' : 'Indices'})`;
        }
        if (statusEl) {
            if (comparisonState.isRunning) {
                statusEl.innerText = '⏳ Simulating...';
                statusEl.style.color = '#f59e0b';
            } else if (comparisonState.simulationResults) {
                statusEl.innerText = '✅ Results Ready (Click to expand)';
                statusEl.style.color = '#10b981';
            } else {
                statusEl.innerText = '📊 Configured (Click to expand)';
                statusEl.style.color = '#818cf8';
            }
        }
    }

    function renderComparisonIndexRows() {
        const container = document.getElementById('mscCompIndicesList');
        if (!container) return;

        // Ensure every active index row has a distinct non-repeating color
        ensureUniqueComparisonColors(comparisonState.indexRows);

        const countBadge = document.getElementById('mscCompIndexCountBadge');
        if (countBadge) {
            countBadge.innerText = `${comparisonState.indexRows.length} ${comparisonState.indexRows.length === 1 ? 'Index' : 'Indices'}`;
        }

        const cat = comparisonState.indicesCatalog || [];

        container.innerHTML = comparisonState.indexRows.map((row, idx) => {
            syncMultiIndexRowFields(row);
            const rowSel = getRowSelectedIndices(row);
            const isRowMulti = isMultiIndexList(rowSel);
            const color = row.color || getUniqueComparisonColor(comparisonState.indexRows.filter((_, i) => i < idx));
            row.color = color;
            const isFirst = (idx === 0);

            // Group catalog options (for hidden compatibility select)
            const manualIndices = cat.filter(c => c.type === 'manual');
            const benchmarkIndices = cat.filter(c => c.type !== 'manual');

            const manualOptions = manualIndices.map(c => `
                <option value="${escapeHtml(c.id)}" data-name="${escapeHtml(c.name)}" data-type="manual" ${c.id === row.index_id ? 'selected' : ''}>
                    ${escapeHtml(c.name)} (${c.stock_count || (c.stocks && c.stocks.length) || 0} stocks)
                </option>
            `).join('');

            const benchmarkOptions = benchmarkIndices.map(c => `
                <option value="${escapeHtml(c.id)}" data-name="${escapeHtml(c.name)}" data-type="nifty" ${c.id === row.index_id ? 'selected' : ''}>
                    ${escapeHtml(c.name)}
                </option>
            `).join('');

            const inCatalog = cat.some(c => c.id === row.index_id);
            const fallbackSavedOption = (!inCatalog && row.index_id)
                ? `<option value="${escapeHtml(row.index_id)}" data-name="${escapeHtml(row.index_name || row.index_id)}" data-type="${escapeHtml(row.index_type || 'nifty')}" selected>${escapeHtml(row.index_name || row.index_id)} (Saved)</option>`
                : '';
            const canRemoveRow = comparisonState.indexRows.length > 1 || Boolean(row.loadedSavedId || comparisonState.simulationResults);
            const safeRowArg = escapeHtml(String(row.id || '').replace(/'/g, "\\'"));
            const multiPickerHtml = renderMultiIndexPickerMarkup({
                pickerId: `comp_row_${row.id}`,
                catalog: cat,
                selectedItems: rowSel,
                onToggleExpr: `((id, e) => toggleComparisonRowIndex('${safeRowArg}', id, e))`,
                onOnlyExpr: `((id, e) => selectOnlyComparisonRowIndex('${safeRowArg}', id, e))`,
                onClearExpr: `clearComparisonRowIndices('${safeRowArg}')`,
                onDoneExpr: `doneComparisonRowPicker('${safeRowArg}')`,
                placeholder: 'Select 1 or more indices...',
            });

            return `
                <div class="msc-comp-row-card" data-row-id="${escapeHtml(row.id)}" style="background: var(--bg-subtle); border: 1px solid var(--border-color); border-left: 4px solid ${color}; border-radius: 8px; padding: 12px 14px; display: flex; flex-direction: column; gap: 8px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
                        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                            <span style="display: inline-block; width: 12px; height: 12px; border-radius: 50%; background: ${color};"></span>
                            <strong style="font-size: 13px; color: var(--text-primary);">Index #${idx + 1}</strong>
                            ${isRowMulti ? `<span class="badge" style="background: rgba(99, 102, 241, 0.16); color: #818cf8; font-size: 10px; padding: 1px 6px; border-radius: 3px;" title="Merged union (no duplicate stocks)">MULTI (${rowSel.length})</span>` : ''}
                            ${isFirst ? '<span class="badge" style="background: rgba(59, 130, 246, 0.15); color: #3b82f6; font-size: 10px; padding: 1px 6px; border-radius: 3px;">Primary / Default Template</span>' : ''}
                        </div>
                        <div style="display: flex; align-items: center; gap: 6px;">
                            <button type="button" class="btn-secondary msc-comp-save-btn" data-row-id="${escapeHtml(row.id)}" onclick="saveComparisonIndexRow('${escapeHtml(row.id)}')" disabled title="Run Comparison first to load data before saving">
                                💾 Save
                            </button>
                            <button type="button" class="btn-secondary" onclick="removeComparisonIndexRow('${escapeHtml(row.id)}')" ${!canRemoveRow ? 'disabled' : ''} style="height: 26px; font-size: 11px; padding: 0 9px; border-radius: 6px; color: #ef4444; border-color: rgba(239, 68, 68, 0.35); display: inline-flex; align-items: center; gap: 4px; ${!canRemoveRow ? 'opacity: 0.4; cursor: not-allowed;' : ''}" title="${comparisonState.indexRows.length <= 1 ? (canRemoveRow ? 'Remove loaded result and reset card' : 'At least one index is required for comparison') : 'Remove this index from comparison'}">
                                🗑️ Remove
                            </button>
                        </div>
                    </div>

                    <!-- Config Grid -->
                    <div style="display: grid; grid-template-columns: minmax(0, 2fr) repeat(5, minmax(0, 1fr)); gap: 10px; align-items: flex-end;" class="msc-comp-config-grid">
                        <!-- 1. Universe Selection (Single or Multi-Index Union) -->
                        <div class="msc-form-group" style="margin-bottom: 0; min-width: 0;">
                            <label style="font-size: 10.5px; font-weight: 600; color: var(--text-secondary); display: block; margin-bottom: 3px;">
                                Index Universe <span style="color: #ef4444;">*</span>
                            </label>
                            <select class="msc-modal-input msc-comp-universe-select" data-row-id="${escapeHtml(row.id)}" onchange="updateComparisonRowUniverse('${escapeHtml(row.id)}', this)" style="display: none;">
                                ${fallbackSavedOption}
                                ${manualOptions ? `<optgroup label="Manual Momentum Indices">${manualOptions}</optgroup>` : ''}
                                ${benchmarkOptions ? `<optgroup label="Official Benchmark Indices">${benchmarkOptions}</optgroup>` : ''}
                            </select>
                            <div class="msc-comp-multi-picker-slot" data-row-id="${escapeHtml(row.id)}">${multiPickerHtml}</div>
                        </div>

                        <!-- 2. No. of Stocks -->
                        <div class="msc-form-group" style="margin-bottom: 0;">
                            <label style="font-size: 10.5px; font-weight: 600; color: var(--text-secondary); display: block; margin-bottom: 3px;">
                                Top Picks
                            </label>
                            <input type="number" class="msc-modal-input msc-comp-stocks-input" data-row-id="${escapeHtml(row.id)}" value="${row.no_of_stocks || 12}" min="3" max="50" oninput="onComparisonConfigInputChanged()" onchange="onComparisonConfigInputChanged()" style="font-size: 12px; padding: 5px 8px;">
                        </div>

                        <!-- 3. Exit Regime Ranking -->
                        <div class="msc-form-group" style="margin-bottom: 0;">
                            <label style="font-size: 10.5px; font-weight: 600; color: var(--text-secondary); display: block; margin-bottom: 3px;">
                                Exit Regime
                            </label>
                            <input type="number" class="msc-modal-input msc-comp-exit-input" data-row-id="${escapeHtml(row.id)}" value="${row.exit_regime_ranking || 22}" min="3" max="100" oninput="onComparisonConfigInputChanged()" onchange="onComparisonConfigInputChanged()" style="font-size: 12px; padding: 5px 8px;">
                        </div>

                        <!-- 4. Rebalance Day -->
                        <div class="msc-form-group" style="margin-bottom: 0;">
                            <label style="font-size: 10.5px; font-weight: 600; color: var(--text-secondary); display: block; margin-bottom: 3px;">
                                Rebalance Day
                            </label>
                            <input type="number" class="msc-modal-input msc-comp-rebal-input" data-row-id="${escapeHtml(row.id)}" value="${row.rebalance_day || 21}" min="1" max="28" oninput="onComparisonConfigInputChanged()" onchange="onComparisonConfigInputChanged()" style="font-size: 12px; padding: 5px 8px; cursor: pointer;" title="Rebalance day of month (1 to 28)">
                        </div>

                        <!-- 5. Trim Existing Stock -->
                        <div class="msc-form-group" style="margin-bottom: 0;">
                            <label style="font-size: 10.5px; font-weight: 600; color: var(--text-secondary); display: block; margin-bottom: 3px;">
                                Trim Existing
                            </label>
                            <select class="msc-modal-input msc-comp-trim-select" data-row-id="${escapeHtml(row.id)}" onchange="onComparisonConfigInputChanged()" style="font-size: 12px; padding: 5px 8px; cursor: pointer;">
                                <option value="no" ${String(row.trim_existing).toLowerCase() !== 'yes' ? 'selected' : ''}>No (Default)</option>
                                <option value="yes" ${String(row.trim_existing).toLowerCase() === 'yes' ? 'selected' : ''}>Yes</option>
                            </select>
                        </div>

                        <!-- 6. Trading Days per Month -->
                        <div class="msc-form-group" style="margin-bottom: 0;">
                            <label style="font-size: 10.5px; font-weight: 600; color: var(--text-secondary); display: block; margin-bottom: 3px;">
                                Days / Month
                            </label>
                            <select class="msc-modal-input msc-comp-days-select" data-row-id="${escapeHtml(row.id)}" onchange="onComparisonConfigInputChanged()" style="font-size: 12px; padding: 5px 8px; cursor: pointer;">
                                <option value="21" ${normalizeTradingDaysValue(row.trading_days_per_month, 21) === 21 ? 'selected' : ''}>21 Trading Days (Default)</option>
                                <option value="30" ${normalizeTradingDaysValue(row.trading_days_per_month, 21) === 30 ? 'selected' : ''}>30 Trading Days</option>
                                <option value="calendar" ${normalizeTradingDaysValue(row.trading_days_per_month, 21) === 'calendar' ? 'selected' : ''}>30 Calendar Days</option>
                            </select>
                        </div>
                    </div>
                </div>
            `;
        }).join('');
        refreshComparisonSaveButtonsState();
    }

    function syncComparisonRowsFromDOM() {
        comparisonState.indexRows.forEach(row => {
            syncMultiIndexRowFields(row);
            const card = document.querySelector(`.msc-comp-row-card[data-row-id="${row.id}"]`);
            if (!card) return;

            const stocksIn = card.querySelector('.msc-comp-stocks-input');
            if (stocksIn) row.no_of_stocks = parseInt(stocksIn.value, 10) || 12;

            const exitIn = card.querySelector('.msc-comp-exit-input');
            if (exitIn) row.exit_regime_ranking = parseInt(exitIn.value, 10) || 22;

            const rebalIn = card.querySelector('.msc-comp-rebal-input');
            if (rebalIn) {
                const parsedVal = parseInt(rebalIn.value, 10);
                row.rebalance_day = (!isNaN(parsedVal) && parsedVal >= 1 && parsedVal <= 28) ? parsedVal : (row.rebalance_day || 21);
            }

            const trimSel = card.querySelector('.msc-comp-trim-select');
            if (trimSel) row.trim_existing = trimSel.value === 'yes';

            const daysSel = card.querySelector('.msc-comp-days-select');
            if (daysSel) row.trading_days_per_month = normalizeTradingDaysValue(daysSel.value, 21);
        });
    }

    function updateComparisonRowUniverse(rowId, selectEl) {
        const row = comparisonState.indexRows.find(r => r.id === rowId);
        if (!row || !selectEl) return;
        const opt = selectEl.selectedOptions[0];
        const iName = (opt && (opt.getAttribute('data-name') || opt.text.trim())) || selectEl.value;
        const iType = (opt && opt.getAttribute('data-type')) || (String(selectEl.value).startsWith('midx_') ? 'manual' : 'nifty');
        row.selected_indices = normalizeMultiIndexSelection([{ index_id: selectEl.value, index_name: iName, index_type: iType }]);
        syncMultiIndexRowFields(row);
        onComparisonConfigInputChanged();
    }

    function refreshComparisonRowPickerOnly(rowId) {
        renderComparisonIndexRows();
        onComparisonConfigInputChanged();
    }

    function toggleComparisonRowIndex(rowId, indexId, evt) {
        if (evt) evt.stopPropagation();
        const row = (comparisonState.indexRows || []).find(r => r.id === rowId);
        if (!row) return;
        syncComparisonRowsFromDOM();
        const current = getRowSelectedIndices(row);
        const key = String(indexId || '').startsWith('midx_') ? indexId : String(indexId || '').toUpperCase();
        const exists = current.some(x => (x.index_id.startsWith('midx_') ? x.index_id : x.index_id.toUpperCase()) === key);
        if (exists) {
            row.selected_indices = current.filter(x => (x.index_id.startsWith('midx_') ? x.index_id : x.index_id.toUpperCase()) !== key);
        } else {
            const cat = comparisonState.indicesCatalog || [];
            const found = cat.find(c => c && (c.id === indexId || String(c.id || '').toUpperCase() === key));
            const added = found
                ? { index_id: found.id, index_name: found.name, index_type: found.type || 'nifty' }
                : { index_id: indexId, index_name: indexId, index_type: String(indexId).startsWith('midx_') ? 'manual' : 'nifty' };
            row.selected_indices = normalizeMultiIndexSelection([...current, added]);
        }
        syncMultiIndexRowFields(row);
        refreshComparisonRowPickerOnly(rowId);
    }

    function selectOnlyComparisonRowIndex(rowId, indexId, evt) {
        if (evt) evt.stopPropagation();
        const row = (comparisonState.indexRows || []).find(r => r.id === rowId);
        if (!row) return;
        syncComparisonRowsFromDOM();
        const cat = comparisonState.indicesCatalog || [];
        const key = String(indexId || '').startsWith('midx_') ? indexId : String(indexId || '').toUpperCase();
        const found = cat.find(c => c && (c.id === indexId || String(c.id || '').toUpperCase() === key));
        row.selected_indices = normalizeMultiIndexSelection([
            found ? { index_id: found.id, index_name: found.name, index_type: found.type || 'nifty' } : { index_id: indexId }
        ]);
        syncMultiIndexRowFields(row);
        openMultiIndexPickerIds.delete(`comp_row_${rowId}`);
        refreshComparisonRowPickerOnly(rowId);
    }

    function clearComparisonRowIndices(rowId) {
        const row = (comparisonState.indexRows || []).find(r => r.id === rowId);
        if (!row) return;
        syncComparisonRowsFromDOM();
        row.selected_indices = [];
        syncMultiIndexRowFields(row);
        refreshComparisonRowPickerOnly(rowId);
    }

    function doneComparisonRowPicker(rowId) {
        openMultiIndexPickerIds.delete(`comp_row_${rowId}`);
        renderComparisonIndexRows();
    }

    function addComparisonIndexRow() {
        syncComparisonRowsFromDOM();

        // 1. Read first index values as default for the new index
        const first = comparisonState.indexRows[0] || {};
        const defStocks = first.no_of_stocks || 12;
        const defExit = first.exit_regime_ranking || 22;
        const defRebal = first.rebalance_day || 21;
        const defTrim = (first.trim_existing === true || String(first.trim_existing).toLowerCase() === 'yes') ? 'yes' : 'no';
        const defDays = normalizeTradingDaysValue(first.trading_days_per_month, 21);

        // 2. Pick next unused universe from catalog
        const cat = comparisonState.indicesCatalog || [];
        const usedIds = new Set();
        comparisonState.indexRows.forEach(r => {
            getRowSelectedIndices(r).forEach(s => usedIds.add(s.index_id));
        });
        const candidate = cat.find(c => !usedIds.has(c.id)) || cat[0] || { id: 'NIFTY_500', name: 'NIFTY 500', type: 'nifty' };

        const newRowId = `comp_row_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
        // Assign a strictly unique non-repeating color
        const nextColor = getUniqueComparisonColor(comparisonState.indexRows);

        comparisonState.indexRows.push({
            id: newRowId,
            index_id: candidate.id,
            index_name: candidate.name,
            index_type: candidate.type || 'nifty',
            selected_indices: [{ index_id: candidate.id, index_name: candidate.name, index_type: candidate.type || 'nifty' }],
            no_of_stocks: defStocks,
            exit_regime_ranking: defExit,
            rebalance_day: defRebal,
            trim_existing: defTrim,
            trading_days_per_month: defDays,
            color: nextColor
        });

        renderComparisonIndexRows();
        alertToast(`Added index #${comparisonState.indexRows.length} with defaults from Index #1`, 'info');
    }

    // Extract trade statistics (buys, sells, trades, unique stocks) with dynamic milestone points fallback
    function extractTradeStats(res) {
        if (!res) return { total_buys: 0, total_sells: 0, total_trades: 0, unique_stocks_count: 0 };
        const kpis = res.kpis || {};
        let buys = Number(res.total_buys != null ? res.total_buys : (kpis.total_buys != null ? kpis.total_buys : 0));
        let sells = Number(res.total_sells != null ? res.total_sells : (kpis.total_sells != null ? kpis.total_sells : 0));
        let trades = Number(res.total_trades != null ? res.total_trades : (kpis.total_trades != null ? kpis.total_trades : 0));
        let uniqueCount = Number(res.unique_stocks_count != null ? res.unique_stocks_count : (kpis.unique_stocks_count != null ? kpis.unique_stocks_count : 0));

        // If buys or sells already exist from backend calculation, use them directly
        if (buys > 0 || sells > 0) {
            if (uniqueCount === 0) {
                if (Array.isArray(res.unique_stocks) && res.unique_stocks.length > 0) {
                    uniqueCount = res.unique_stocks.length;
                } else if (Array.isArray(kpis.unique_stocks) && kpis.unique_stocks.length > 0) {
                    uniqueCount = kpis.unique_stocks.length;
                } else if (res.constituents_count > 0) {
                    uniqueCount = Math.min(buys, res.constituents_count);
                } else {
                    uniqueCount = buys;
                }
            }
            if (trades === 0) trades = buys + sells;
            return {
                total_buys: buys,
                total_sells: sells,
                total_trades: trades,
                unique_stocks_count: uniqueCount
            };
        }

        // Fallback: Calculate from points array only if buys and sells are both 0
        const pts = Array.isArray(res.points) ? res.points : [];
        const uniqueSet = new Set();
        let calcBuys = 0;
        let calcSells = 0;

        const hasTransactions = pts.some(pt => Array.isArray(pt.transactions) && pt.transactions.length > 0);
        if (hasTransactions) {
            pts.forEach((pt) => {
                if (Array.isArray(pt.transactions) && pt.transactions.length > 0) {
                    pt.transactions.forEach(tx => {
                        const sym = tx.symbol || tx.stock;
                        if (sym) uniqueSet.add(sym);
                        const act = String(tx.action || '').toUpperCase();
                        if (act === 'BUY') calcBuys++;
                        else if (act === 'SELL') calcSells++;
                    });
                }
                if (Array.isArray(pt.holdings)) {
                    pt.holdings.forEach(h => {
                        if (h.symbol && (h.quantity > 0 || h.current_value > 0)) {
                            uniqueSet.add(h.symbol);
                        }
                    });
                }
            });
        } else if (pts.length > 0) {
            let prevSymbols = new Set();
            pts.forEach((pt, pIdx) => {
                const currHoldings = Array.isArray(pt.holdings) ? pt.holdings : [];
                const currSymbols = new Set(
                    currHoldings.filter(h => h.symbol && (h.quantity > 0 || h.current_value > 0)).map(h => h.symbol)
                );
                currSymbols.forEach(s => uniqueSet.add(s));

                if (pIdx === 0 || (pIdx === 1 && prevSymbols.size === 0)) {
                    calcBuys += currSymbols.size;
                } else if (currSymbols.size > 0 && prevSymbols.size > 0) {
                    let sellsCount = 0;
                    prevSymbols.forEach(s => {
                        if (!currSymbols.has(s)) sellsCount++;
                    });
                    let buysCount = 0;
                    currSymbols.forEach(s => {
                        if (!prevSymbols.has(s)) buysCount++;
                    });
                    calcBuys += buysCount;
                    calcSells += sellsCount;
                }
                if (currSymbols.size > 0) {
                    prevSymbols = currSymbols;
                }
            });
        }

        pts.forEach(pt => {
            if (Array.isArray(pt.holdings)) {
                pt.holdings.forEach(h => {
                    if (h.symbol && (h.quantity > 0 || h.current_value > 0)) {
                        uniqueSet.add(h.symbol);
                    }
                });
            }
        });

        if (buys === 0 && sells === 0 && (calcBuys > 0 || calcSells > 0)) {
            buys = calcBuys;
            sells = calcSells;
        }
        if (uniqueCount === 0 && uniqueSet.size > 0) {
            uniqueCount = uniqueSet.size;
        }

        if (trades === 0 && (buys > 0 || sells > 0)) {
            trades = buys + sells;
        }

        return {
            total_buys: buys,
            total_sells: sells,
            total_trades: trades,
            unique_stocks_count: uniqueCount || (buys > 0 ? buys : 0)
        };
    }

    function formatFeePctLabel(val) {
        const num = Number(val);
        if (!Number.isFinite(num)) return '0.10';
        const rounded = Math.round(num * 10000) / 10000;
        const str = String(rounded);
        if (!str.includes('.')) return rounded.toFixed(2);
        const decLen = str.split('.')[1].length;
        return decLen < 2 ? rounded.toFixed(2) : str;
    }

    function resetComparisonKPIs() {
        const titleEl = document.getElementById('mscCompActiveTitle');
        const dotEl = document.getElementById('mscCompActiveDot');
        const badgeEl = document.getElementById('mscCompActiveBadge');
        if (titleEl) titleEl.innerText = 'Index Performance Metrics';
        if (dotEl) dotEl.style.background = '#6366f1';
        if (badgeEl) {
            badgeEl.innerText = 'Select or simulate an index';
            badgeEl.style.color = 'var(--text-secondary)';
            badgeEl.style.background = 'var(--bg-subtle)';
        }

        const finalValEl = document.getElementById('compKpiFinalVal');
        const netPnlEl = document.getElementById('compKpiNetPnl');
        if (finalValEl) finalValEl.innerText = '₹0.00';
        if (netPnlEl) netPnlEl.innerHTML = '<span style="color: var(--text-secondary);">₹0.00 (0.00%)</span>';

        const cagrEl = document.getElementById('compKpiCagr');
        const winRateEl = document.getElementById('compKpiWinRate');
        const tradesCountEl = document.getElementById('compKpiTradesCount');
        const feesEl = document.getElementById('compKpiFees');
        const taxesEl = document.getElementById('compKpiTaxes');
        if (cagrEl) {
            cagrEl.innerText = '0.00%';
            cagrEl.style.color = 'var(--text-secondary)';
        }
        if (winRateEl) winRateEl.innerText = 'Win Rate: 0.0%';
        if (tradesCountEl) tradesCountEl.innerHTML = '<span style="color: #10b981; font-weight: 600;">0 Buys</span> / <span style="color: #ef4444; font-weight: 600;">0 Sells</span> &bull; 0 Unique Stocks';
        if (feesEl) {
            const feeInput = document.getElementById('mscCompFeePct');
            const rawFee = (feeInput?.value || '').trim();
            const feePct = rawFee === '' ? 0.0 : parseFloat(rawFee);
            const feeLabel = Number.isFinite(feePct) ? formatFeePctLabel(feePct) : '0.10';
            feesEl.innerHTML = `Fees (${feeLabel}%): <strong style="font-family: monospace; color: #f59e0b;">₹0.00</strong>`;
        }
        if (taxesEl) {
            const applyTaxInput = document.getElementById('mscCompApplyTax');
            const taxSkipped = applyTaxInput && applyTaxInput.value === 'no';
            taxesEl.style.display = 'block';
            taxesEl.innerHTML = taxSkipped
                ? `Total Tax: <strong style="font-family: monospace; color: var(--text-secondary);">₹0.00</strong> <span style="font-size: 10px; color: var(--text-secondary);">(Skipped)</span>`
                : `Total Tax: <strong style="font-family: monospace; color: #f59e0b;">₹0.00</strong>`;
        }

        const maxDdEl = document.getElementById('compKpiMaxDd');
        const maxDdDetailsEl = document.getElementById('compKpiMaxDdDetails');
        if (maxDdEl) maxDdEl.innerText = '0.00%';
        if (maxDdDetailsEl) maxDdDetailsEl.innerText = 'Peak to trough decline';

        const belowInvEl = document.getElementById('compKpiBelowInv');
        const belowInvDetailsEl = document.getElementById('compKpiBelowInvDetails');
        if (belowInvEl) {
            belowInvEl.innerText = '0.00%';
            belowInvEl.style.color = 'var(--text-secondary)';
        }
        if (belowInvDetailsEl) belowInvDetailsEl.innerText = 'Below initial capital';

        const legendContainer = document.getElementById('mscCompLegendPills');
        const selectorContainer = document.getElementById('mscCompPillSelector');
        if (legendContainer) legendContainer.innerHTML = '';
        if (selectorContainer) selectorContainer.innerHTML = '';
    }

    function removeComparisonIndexRow(rowId) {
        const removedRow = comparisonState.indexRows.find(r => r.id === rowId);
        const canClearSingleLoaded = comparisonState.indexRows.length <= 1 && Boolean(removedRow?.loadedSavedId || comparisonState.simulationResults);
        if (comparisonState.indexRows.length <= 1 && !canClearSingleLoaded) {
            alertToast('At least one index is required for comparison.', 'warning');
            return;
        }

        // Get index name before removing
        const removedName = removedRow?.index_name || 'Index';

        syncComparisonRowsFromDOM();
        if (canClearSingleLoaded && removedRow) {
            delete removedRow.loadedSavedId;
            const cat = comparisonState.indicesCatalog || [];
            const defIdx = cat[0] || { id: 'NIFTY_50', name: 'NIFTY 50', type: 'nifty' };
            removedRow.index_id = defIdx.id;
            removedRow.index_name = defIdx.name;
            removedRow.index_type = defIdx.type || 'nifty';
            removedRow.selected_indices = [{ index_id: defIdx.id, index_name: defIdx.name, index_type: defIdx.type || 'nifty' }];
            removedRow.no_of_stocks = 12;
            removedRow.exit_regime_ranking = 22;
            removedRow.rebalance_day = 21;
            removedRow.trim_existing = 'no';
            removedRow.trading_days_per_month = 21;
            removedRow.formula = DEFAULT_COMP_FORMULA;
        } else {
            openMultiIndexPickerIds.delete(`comp_row_${rowId}`);
            comparisonState.indexRows = comparisonState.indexRows.filter(r => r.id !== rowId);
        }

        // If simulation results are currently active, remove line from graph and update details
        if (comparisonState.simulationResults) {
            if (Array.isArray(comparisonState.simulationResults.results)) {
                comparisonState.simulationResults.results = comparisonState.simulationResults.results.filter(r => r.id !== rowId);
            }

            if (Array.isArray(comparisonState.simulationResults.summary)) {
                comparisonState.simulationResults.summary = comparisonState.simulationResults.summary.filter(s => s.id !== rowId);
                // Re-calculate leaderboard ranks
                comparisonState.simulationResults.summary.forEach((item, idx) => {
                    item.rank = idx + 1;
                });
            }

            const remainingResults = comparisonState.simulationResults.results || [];

            if (remainingResults.length > 0 && !canClearSingleLoaded) {
                renderComparisonIndexRows();
                // Re-render Chart.js multi-line canvas with remaining index lines
                renderComparisonMultiLineChart(comparisonState.simulationResults);

                // Re-render Leaderboard Summary Table
                renderComparisonSummaryTable(comparisonState.simulationResults.summary || []);

                // Showcase top remaining index (Rank #1) in KPI cards
                selectComparedIndexKPI(0);

                alertToast(`Removed '${removedName}' from comparison graph and details.`, 'info');
            } else {
                // No simulation results remaining
                comparisonState.simulationResults = null;
                renderComparisonIndexRows();
                if (comparisonState.chartInstance) {
                    comparisonState.chartInstance.destroy();
                    comparisonState.chartInstance = null;
                }
                const dateRangeBadge = document.getElementById('mscCompChartDateRangeBadge');
                if (dateRangeBadge) dateRangeBadge.style.display = 'none';
                const emptyNotice = document.getElementById('mscCompChartEmptyNotice');
                const emptyText = document.getElementById('mscCompChartEmptyText');
                if (emptyNotice) {
                    emptyNotice.style.display = 'flex';
                    const iconSpan = emptyNotice.querySelector('span:first-child');
                    if (iconSpan) iconSpan.innerText = '📊';
                }
                if (emptyText) {
                    emptyText.innerText = "Configure parameters and indices above, then click 'Run Comparison' to simulate.";
                }
                renderComparisonSummaryTable([]);
                resetComparisonKPIs();
                alertToast(`Removed '${removedName}'.`, 'info');
            }
        } else {
            renderComparisonIndexRows();
            alertToast(`Removed '${removedName}' from comparison configuration.`, 'info');
        }

        renderSavedComparisonDropdown();

        // Keep floating dock in sync if minimized
        if (comparisonState.isMinimized) {
            updateIndexComparisonDockUI();
        }
    }

    // Helper to enforce start date rule: minimum available date 01-01-2013 (supports any day with Pattern 2 daily bars)
    window.handleComparisonStartDateChange = function(inputEl) {
        if (!inputEl || !inputEl.value) return;
        const val = inputEl.value;
        const parts = val.split('-');
        if (parts.length === 3) {
            const year = parseInt(parts[0], 10);
            if (year < 2013) {
                inputEl.value = '2013-01-01';
                alertToast('Dates prior to 2013 are not available. Minimum start date is 01-01-2013.', 'warning');
            }
        }
        onComparisonConfigInputChanged();
    };

    function assembleAndRenderComparisonFromCache(commonObj, opts = {}) {
        const emptyNotice = document.getElementById('mscCompChartEmptyNotice');
        const transientUnverified = opts.transientUnverified || {};
        const taxBackendMissingWarn = Boolean(opts.taxBackendMissingWarn);
        const amount = Number(commonObj.amount_to_invest || 100000);
        const stepup = Number(commonObj.stepup_amount || 0);

        // Combine all results from browser memory in order of configured index rows
        const allResults = [];
        comparisonState.indexRows.forEach((r, idx) => {
            const key = buildComparisonParamKey(commonObj, r);
            const cached = comparisonState.cachedIndices?.[key] || transientUnverified[key];
            if (cached) {
                const item = JSON.parse(JSON.stringify(cached));
                item.id = r.id || `idx_${idx + 1}`;
                item.color = r.color || item.color;
                const stats = extractTradeStats(item);
                item.total_buys = stats.total_buys;
                item.total_sells = stats.total_sells;
                item.total_trades = stats.total_trades;
                item.unique_stocks_count = stats.unique_stocks_count;
                allResults.push(item);
            }
        });

        if (allResults.length === 0) {
            throw new Error('No simulation results could be assembled for the configured indices.');
        }

        // Build Leaderboard Summary Rows from combined results
        const allSummary = allResults.map((res, idx) => {
            const kpis = res.kpis || {};
            const cfg = res.config || {};
            const pts = res.points || [];
            const totalInvested = pts.length > 0 ? pts[pts.length - 1].invested : amount;
            const finalVal = kpis.current_value || (pts.length > 0 ? pts[pts.length - 1].portfolio_value : totalInvested);
            const totPnl = kpis.total_return_amount !== undefined ? kpis.total_return_amount : (finalVal - totalInvested);
            const totPnlPct = kpis.total_return_percent !== undefined ? kpis.total_return_percent : (totalInvested > 0 ? (totPnl / totalInvested) * 100 : 0);
            const maxDd = kpis.max_drawdown || {};
            const maxBelow = kpis.max_drilldown_below_investment || {};
            const tradeStats = extractTradeStats(res);

            res.total_buys = tradeStats.total_buys;
            res.total_sells = tradeStats.total_sells;
            res.total_trades = tradeStats.total_trades;
            res.unique_stocks_count = tradeStats.unique_stocks_count;
            if (res.kpis) {
                res.kpis.total_buys = tradeStats.total_buys;
                res.kpis.total_sells = tradeStats.total_sells;
                res.kpis.total_trades = tradeStats.total_trades;
                res.kpis.unique_stocks_count = tradeStats.unique_stocks_count;
            }

            return {
                id: res.id || `idx_${idx + 1}`,
                index_id: res.index_id || '',
                index_name: res.index_name || 'Index',
                color: res.color || '#3b82f6',
                no_of_stocks: cfg.no_of_stocks,
                exit_regime_ranking: cfg.exit_regime_ranking,
                rebalance_day: cfg.rebalance_day,
                trim_existing: cfg.trim_existing,
                trading_days_per_month: cfg.trading_days_per_month,
                final_valuation: Math.round(finalVal * 100) / 100,
                total_invested: Math.round(totalInvested * 100) / 100,
                stepup_amount: stepup,
                total_pnl: Math.round(totPnl * 100) / 100,
                total_pnl_percent: Math.round(totPnlPct * 100) / 100,
                cagr: Math.round((kpis.cagr !== undefined ? kpis.cagr : totPnlPct) * 100) / 100,
                max_drawdown_percent: Math.round((maxDd.max_drawdown_percent || 0) * 100) / 100,
                max_drawdown_amount: Math.round((maxDd.drawdown_amount || 0) * 100) / 100,
                max_drawdown_peak_date: maxDd.peak_date,
                max_drawdown_trough_date: maxDd.trough_date,
                max_below_investment_percent: Math.round((maxBelow.max_deficit_percent || 0) * 100) / 100,
                max_below_investment_amount: Math.round((maxBelow.max_deficit_amount || 0) * 100) / 100,
                max_below_investment_date: maxBelow.date,
                win_rate: Math.round((kpis.win_rate || 0) * 100) / 100,
                rebalances_count: res.rebalances_count || 0,
                total_buys: tradeStats.total_buys,
                total_sells: tradeStats.total_sells,
                total_trades: tradeStats.total_trades,
                unique_stocks_count: tradeStats.unique_stocks_count,
                fees_paid: Math.round((res.total_fees || 0) * 100) / 100,
                fee_pct: cfg.fee_pct != null ? Number(cfg.fee_pct) : commonObj.fee_pct,
                apply_tax: res._taxBackendMissing ? null : Boolean(cfg.apply_tax != null ? cfg.apply_tax : commonObj.apply_tax),
                tax_backend_missing: Boolean(res._taxBackendMissing),
                taxes_paid: Math.round((res.total_taxes_paid != null ? res.total_taxes_paid : (kpis.total_taxes_paid || 0)) * 100) / 100,
                pending_tax_liability: Math.round((res.pending_tax_liability != null ? res.pending_tax_liability : (kpis.pending_tax_liability || 0)) * 100) / 100,
                carry_forward_loss: Math.round((res.carry_forward_loss != null ? res.carry_forward_loss : (kpis.carry_forward_loss || 0)) * 100) / 100
            };
        });

        // Sort summary by highest total PnL %
        allSummary.sort((a, b) => b.total_pnl_percent - a.total_pnl_percent);
        allSummary.forEach((r, rIdx) => { r.rank = rIdx + 1; });

        const combinedPayload = {
            success: true,
            common: commonObj,
            results: allResults,
            summary: allSummary
        };

        comparisonState.simulationResults = combinedPayload;
        if (emptyNotice) emptyNotice.style.display = 'none';

        // Render Chart.js multi-line canvas
        renderComparisonMultiLineChart(combinedPayload);

        // Render Leaderboard Summary Table
        renderComparisonSummaryTable(combinedPayload.summary || []);

        // Automatically select and showcase Rank #1 (or first index)
        if (combinedPayload.results && combinedPayload.results.length > 0) {
            selectComparedIndexKPI(0);
        }

        if (taxBackendMissingWarn) {
            showComparisonTopError(
                'Equity Tax is set to Apply, but the running Flask backend returned pre-tax results (older server process in memory). Please restart python app.py and re-run.',
                'Server Restart Required for Equity Tax'
            );
            alertToast('Server restart needed: Equity Tax engine is not active in the running Flask process.', 'warning');
        } else {
            hideComparisonTopError();
        }

        refreshComparisonSaveButtonsState();
        if (comparisonState.isMinimized) updateIndexComparisonDockUI();

        return { combinedPayload, allResults };
    }

    async function runIndexComparisonSimulation() {
        if (comparisonState.isRunning) return;
        hideComparisonTopError();
        syncComparisonRowsFromDOM();
        ensureUniqueComparisonColors(comparisonState.indexRows);

        const startInput = document.getElementById('mscCompStartDate');
        const amountInput = document.getElementById('mscCompAmount');
        const stepupInput = document.getElementById('mscCompStepupAmount');
        const feeInput = document.getElementById('mscCompFeePct');
        const cutoffInput = document.getElementById('mscCompCutoffDate');
        const applyTaxInput = document.getElementById('mscCompApplyTax');

        let startDate = (startInput?.value || '').trim().slice(0, 10);
        const amount = parseFloat(amountInput?.value || 100000);
        const rawStepup = (stepupInput?.value || '').trim();
        const stepup = rawStepup === '' ? 0.0 : parseFloat(rawStepup);
        const rawFee = (feeInput?.value || '').trim();
        const feePct = rawFee === '' ? 0.0 : parseFloat(rawFee);
        const cutoffDate = (cutoffInput?.value || '').trim().slice(0, 10) || getTodayISTStr();
        const compApplyTax = applyTaxInput ? (applyTaxInput.value === 'yes') : true;

        if (!startDate) {
            showComparisonTopError('Please choose a valid Start Date.', 'Validation Notice');
            alertToast('Please choose a valid Start Date.', 'warning');
            return;
        }

        // Calendar rule: Must be >= 2013-01-01 (supports any day of month)
        const dateParts = startDate.split('-');
        if (dateParts.length === 3) {
            const yr = parseInt(dateParts[0], 10);
            if (yr < 2013) {
                startDate = '2013-01-01';
                if (startInput) startInput.value = startDate;
                alertToast('Start date clamped to minimum available data date: 01-01-2013.', 'warning');
            }
        }

        if (isNaN(amount) || amount <= 0) {
            showComparisonTopError('Please enter a valid Investment Amount.', 'Validation Notice');
            alertToast('Please enter a valid Investment Amount.', 'warning');
            return;
        }
        if (isNaN(stepup) || stepup < 0) {
            showComparisonTopError('Step-up amount must be 0 or positive.', 'Validation Notice');
            alertToast('Step-up amount must be 0 or positive.', 'warning');
            return;
        }
        if (isNaN(feePct) || feePct < 0 || feePct > 100) {
            showComparisonTopError('Fees (%) must be between 0 and 100.', 'Validation Notice');
            alertToast('Fees (%) must be between 0 and 100.', 'warning');
            return;
        }

        for (let rIdx = 0; rIdx < (comparisonState.indexRows || []).length; rIdx++) {
            const row = comparisonState.indexRows[rIdx];
            const rowSel = getRowSelectedIndices(row);
            if (!rowSel || rowSel.length === 0) {
                showComparisonTopError(`Please select at least 1 index universe for Index #${rIdx + 1}.`, 'Validation Notice');
                alertToast(`Please select at least 1 index universe for Index #${rIdx + 1}.`, 'warning');
                return;
            }
            const topP = parseInt(row.no_of_stocks || 12, 10);
            const exitP = parseInt(row.exit_regime_ranking || 22, 10);
            if (exitP < topP) {
                showComparisonTopError(`Index #${rIdx + 1}: Exit Regime (${exitP}) must be >= Top Picks (${topP}).`, 'Validation Notice');
                alertToast(`Exit Regime must be >= Top Picks (${topP}).`, 'warning');
                return;
            }
        }

        const runBtn = document.getElementById('mscCompRunBtn');
        const runIcon = document.getElementById('mscCompRunIcon');
        const runText = document.getElementById('mscCompRunText');
        const emptyNotice = document.getElementById('mscCompChartEmptyNotice');
        const emptyText = document.getElementById('mscCompChartEmptyText');

        comparisonState.isRunning = true;
        if (comparisonState.isMinimized) updateIndexComparisonDockUI();
        if (runBtn) runBtn.disabled = true;
        if (runIcon) runIcon.innerText = '⏳';
        if (runText) runText.innerText = 'Checking Saved...';

        const commonObj = {
            start_date: startDate,
            cutoff_date: cutoffDate,
            amount_to_invest: Math.round(amount * 100) / 100,
            stepup_amount: Math.round(stepup * 100) / 100,
            fee_pct: Math.round(feePct * 10000) / 10000,
            apply_tax: compApplyTax
        };

        if (!comparisonState.cachedIndices) {
            comparisonState.cachedIndices = {};
        }

        const rowKeyPairs = comparisonState.indexRows.map(r => ({
            row: r,
            key: buildComparisonParamKey(commonObj, r)
        }));
        const notInMemPairs = rowKeyPairs.filter(p => !comparisonState.cachedIndices[p.key]);
        const memCachedCount = rowKeyPairs.length - notInMemPairs.length;

        let savedLoadedCount = 0;
        let savedListUpdated = false;
        let taxBackendMissingWarn = false;
        const transientUnverified = {};

        try {
            // 1. Auto-reuse saved results from DB when exact settings match
            if (notInMemPairs.length > 0) {
                try {
                    const lookupRes = await fetch('/api/momentum-smallcases/compare-indices/saved/lookup', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            param_keys: notInMemPairs.map(p => p.key)
                        })
                    });
                    if (lookupRes.ok) {
                        const lookupData = await lookupRes.json();
                        if (lookupData && lookupData.success && lookupData.matches) {
                            notInMemPairs.forEach(p => {
                                const matchDoc = lookupData.matches[p.key];
                                if (matchDoc && matchDoc.result && !comparisonState.cachedIndices[p.key]) {
                                    comparisonState.cachedIndices[p.key] = matchDoc.result;
                                    p.row.loadedSavedId = matchDoc.id || null;
                                    savedLoadedCount++;

                                    const { result: _omit, ...metaOnly } = matchDoc;
                                    const existIdx = (comparisonState.savedResults || []).findIndex(s => s && s.id === metaOnly.id);
                                    if (existIdx >= 0) {
                                        comparisonState.savedResults[existIdx] = metaOnly;
                                    } else if (metaOnly.id) {
                                        comparisonState.savedResults = [metaOnly, ...(comparisonState.savedResults || [])];
                                    }
                                    savedListUpdated = true;
                                }
                            });
                        }
                    }
                } catch (lookupErr) {
                    console.warn('Saved comparison lookup skipped:', lookupErr);
                }
            }

            // 2. Remaining rows not satisfied by browser memory or saved DB must be simulated (deduplicated by paramKey)
            const uncachedAllRows = notInMemPairs
                .filter(p => !comparisonState.cachedIndices[p.key])
                .map(p => p.row);
            const uncachedKeySeen = new Set();
            const uncachedRows = [];
            uncachedAllRows.forEach(r => {
                const k = buildComparisonParamKey(commonObj, r);
                if (!uncachedKeySeen.has(k)) {
                    uncachedKeySeen.add(k);
                    uncachedRows.push(r);
                }
            });
            const reusedCount = comparisonState.indexRows.length - uncachedAllRows.length;

            // Any row freshly simulated with different settings no longer represents a prior loadedSavedId
            if (uncachedAllRows.length > 0) {
                uncachedAllRows.forEach(r => {
                    if (r && r.loadedSavedId) {
                        delete r.loadedSavedId;
                        savedListUpdated = true;
                    }
                });
            }

            if (savedListUpdated) {
                renderSavedComparisonDropdown();
            }

            if (runText) {
                if (uncachedRows.length > 0 && reusedCount > 0) {
                    runText.innerText = `Simulating (${uncachedRows.length} new)...`;
                } else if (uncachedRows.length > 0) {
                    runText.innerText = 'Simulating...';
                } else {
                    runText.innerText = 'Loading...';
                }
            }
            if (emptyNotice) {
                emptyNotice.style.display = 'flex';
                const iconSpan = emptyNotice.querySelector('span:first-child');
                if (iconSpan) iconSpan.innerText = '⏳';
                if (emptyText) {
                    if (uncachedRows.length > 0 && reusedCount > 0) {
                        const newNames = uncachedRows.map(r => r.index_name || r.index_id).join(', ');
                        emptyText.innerText = `Simulating newly added index (${newNames})... Reusing ${reusedCount} results (${savedLoadedCount} saved, ${memCachedCount} cached).`;
                    } else if (uncachedRows.length === 0 && savedLoadedCount > 0) {
                        emptyText.innerText = `Loading ${savedLoadedCount} matching comparison result(s) directly from Saved Results...`;
                    } else if (reusedCount > 0 && uncachedRows.length === 0) {
                        emptyText.innerText = `Re-rendering ${reusedCount} comparison results instantly from browser cache...`;
                    } else {
                        emptyText.innerText = 'Running multi-index momentum simulation from MongoDB (stock_closing_prices)...';
                    }
                }
            }

            if (uncachedRows.length > 0) {
                const hasAnyMultiRow = uncachedRows.some(r => isMultiIndexList(getRowSelectedIndices(r)));
                const rowBatches = (hasAnyMultiRow || uncachedRows.length > 1)
                    ? uncachedRows.map(r => [r])
                    : [uncachedRows];

                for (let bIdx = 0; bIdx < rowBatches.length; bIdx++) {
                    const batchRows = rowBatches[bIdx];
                    if (rowBatches.length > 1) {
                        const bLabel = batchRows.map(r => r.index_name || r.index_id).join(', ');
                        if (runText) runText.innerText = `Simulating (${bIdx + 1}/${rowBatches.length})...`;
                        if (emptyText) emptyText.innerText = `Simulating ${bIdx + 1}/${rowBatches.length}: ${bLabel}...`;
                    }

                    const res = await fetch('/api/momentum-smallcases/compare-indices', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            common: commonObj,
                            indices: batchRows
                        })
                    });

                    const contentType = res.headers.get('content-type') || '';
                    let data;
                    if (contentType.includes('application/json')) {
                        data = await res.json();
                        if (!res.ok && !data.error) {
                            throw new Error(`Server returned HTTP ${res.status}`);
                        }
                    } else {
                        const rawText = await res.text();
                        let errMsg = `Server returned HTTP ${res.status}`;
                        if (res.status === 404) {
                            errMsg = 'Comparison endpoint not found (404). Please ensure the backend server has been restarted.';
                        } else if (res.status === 401 || res.status === 403) {
                            errMsg = 'Session expired (401). Please refresh the page to log in.';
                        } else {
                            const match = rawText.match(/<title>(.*?)<\/title>/i) || rawText.match(/<h1>(.*?)<\/h1>/i);
                            if (match && match[1]) {
                                errMsg += `: ${match[1].trim()}`;
                            }
                        }
                        throw new Error(errMsg);
                    }

                    if (!data.success) {
                        const errMsg = (data.error || 'Failed to simulate index comparison').replace(/^(?:Simulation failed:\s*)+/i, '').trim();
                        throw new Error(errMsg);
                    }

                    // Cache newly computed index results in browser memory (only if tax metadata is consistent)
                    if (data.results && Array.isArray(data.results)) {
                        data.results.forEach(item => {
                            if (item && item.config) {
                                const key = buildComparisonParamKey(commonObj, item.config);
                                const matchedRow = batchRows.find(r => r.id === item.id);
                                const rowKey = matchedRow ? buildComparisonParamKey(commonObj, matchedRow) : null;
                                const backendReportedTaxFlag = (item.config.apply_tax != null || (item.kpis && item.kpis.apply_tax != null));
                                if (commonObj.apply_tax && !backendReportedTaxFlag) {
                                    item._taxBackendMissing = true;
                                    taxBackendMissingWarn = true;
                                    transientUnverified[key] = item;
                                    if (rowKey && rowKey !== key) transientUnverified[rowKey] = item;
                                } else {
                                    comparisonState.cachedIndices[key] = item;
                                    if (rowKey && rowKey !== key) comparisonState.cachedIndices[rowKey] = item;
                                }
                            }
                        });
                    }
                }
            }

            const { allResults } = assembleAndRenderComparisonFromCache(commonObj, {
                transientUnverified,
                taxBackendMissingWarn
            });
            renderComparisonIndexRows();
            renderSavedComparisonDropdown();

            if (uncachedRows.length > 0 && reusedCount > 0) {
                alertToast(`Done! Reused ${savedLoadedCount} saved + ${memCachedCount} cached index result(s), and simulated ${uncachedRows.length} new.`, 'success');
            } else if (uncachedRows.length === 0 && savedLoadedCount > 0 && memCachedCount === 0) {
                alertToast(`Loaded ${allResults.length} matching index comparison result(s) from Saved Results!`, 'success');
            } else if (uncachedRows.length === 0 && savedLoadedCount > 0 && memCachedCount > 0) {
                alertToast(`Loaded ${savedLoadedCount} from Saved Results and ${memCachedCount} from browser cache!`, 'success');
            } else if (uncachedRows.length === 0) {
                alertToast(`Loaded ${allResults.length} index comparison results instantly from browser cache!`, 'success');
            } else {
                alertToast(`Successfully simulated ${allResults.length} indices from MongoDB Atlas historical quotes!`, 'success');
            }

        } catch (e) {
            console.error('Error during index comparison simulation:', e);
            let cleanMsg = (e.message || 'Unknown error').replace(/^(?:Simulation failed:\s*)+/i, '').trim();
            if (!cleanMsg || cleanMsg === '1' || cleanMsg === 'true' || /^\d+$/.test(cleanMsg)) {
                cleanMsg = 'An unexpected calculation issue occurred during index simulation. Please verify date parameters or retry.';
            }
            showComparisonTopError(cleanMsg, 'Simulation Failed');
            alertToast(`Comparison Error: ${cleanMsg}`, 'error');
            if (emptyNotice) {
                emptyNotice.style.display = 'flex';
                const iconSpan = emptyNotice.querySelector('span:first-child');
                if (iconSpan) iconSpan.innerText = '⚠️';
                if (emptyText) emptyText.innerText = `Simulation failed: ${cleanMsg}`;
            }
            if (comparisonState.isMinimized) updateIndexComparisonDockUI();
        } finally {
            comparisonState.isRunning = false;
            if (comparisonState.isMinimized) updateIndexComparisonDockUI();
            if (runBtn) runBtn.disabled = false;
            if (runIcon) runIcon.innerText = '▶';
            if (runText) runText.innerText = 'Run Comparison';
            refreshComparisonSaveButtonsState();
        }
    }

    async function saveComparisonIndexRow(rowId) {
        if (comparisonState.isSavingRowId) return;
        syncComparisonRowsFromDOM();
        const row = (comparisonState.indexRows || []).find(r => r.id === rowId);
        if (!row) return;

        const commonObj = getCurrentComparisonCommonParams();
        const paramKey = buildComparisonParamKey(commonObj, row);
        const cachedResult = comparisonState.cachedIndices?.[paramKey];
        if (!cachedResult) {
            alertToast('Please load or simulate comparison data for these settings before saving.', 'warning');
            refreshComparisonSaveButtonsState();
            return;
        }

        const alreadySaved = (comparisonState.savedResults || []).find(s => s && s.param_key === paramKey);
        if (alreadySaved) {
            refreshComparisonSaveButtonsState();
            alertToast(`Already saved as "${alreadySaved.name}".`, 'info');
            return;
        }

        comparisonState.isSavingRowId = rowId;
        refreshComparisonSaveButtonsState();

        try {
            const data = await safeFetchJson('/api/momentum-smallcases/compare-indices/saved', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    common: commonObj,
                    row,
                    result: cachedResult
                })
            });

            if (!data || !data.success || !data.saved) {
                throw new Error((data && data.error) || 'Failed to save comparison result.');
            }

            const savedMeta = data.saved;
            comparisonState.savedResults = [
                savedMeta,
                ...(comparisonState.savedResults || []).filter(s => s && s.id !== savedMeta.id)
            ];
            renderSavedComparisonDropdown();
            alertToast(data.already_existed ? `Already saved as "${savedMeta.name}".` : `Saved result "${savedMeta.name}"!`, 'success');
        } catch (e) {
            console.error('Error saving index comparison result:', e);
            alertToast(`Failed to save comparison result: ${(e && e.message) || 'Unknown error'}`, 'error');
        } finally {
            comparisonState.isSavingRowId = null;
            refreshComparisonSaveButtonsState();
        }
    }

    async function loadSelectedSavedComparisonResult() {
        const sel = document.getElementById('mscCompSavedSelect');
        const savedId = comparisonState.selectedSavedId || (sel ? sel.value : '');
        if (!savedId) {
            alertToast('Please select a saved comparison result to load.', 'warning');
            return;
        }

        const loadBtn = document.getElementById('mscCompLoadSavedBtn');
        const delBtn = document.getElementById('mscCompDeleteSavedBtn');
        if (loadBtn) {
            loadBtn.disabled = true;
            loadBtn.innerHTML = '<span>⏳</span> <span>Loading...</span>';
        }
        if (delBtn) delBtn.disabled = true;

        try {
            hideComparisonTopError();
            const data = await safeFetchJson(`/api/momentum-smallcases/compare-indices/saved/${encodeURIComponent(savedId)}`);
            if (!data || !data.success || !data.saved || !data.saved.result) {
                throw new Error((data && data.error) || 'Failed to load saved comparison result.');
            }

            const saved = data.saved;
            const savedCommon = saved.common || {};
            const savedCfg = saved.config || saved.result.config || {};
            const currCommon = getCurrentComparisonCommonParams();

            const commonMatchesCurr = (
                String(currCommon.start_date || '') === String(savedCommon.start_date || '') &&
                String(currCommon.cutoff_date || '') === String(savedCommon.cutoff_date || '') &&
                Math.abs(Number(currCommon.amount_to_invest || 0) - Number(savedCommon.amount_to_invest || 0)) < 0.01 &&
                Math.abs(Number(currCommon.stepup_amount || 0) - Number(savedCommon.stepup_amount || 0)) < 0.01 &&
                Math.abs(Number(currCommon.fee_pct != null ? currCommon.fee_pct : 0.1) - Number(savedCommon.fee_pct != null ? savedCommon.fee_pct : 0.1)) < 0.0001 &&
                Boolean(currCommon.apply_tax) === Boolean(savedCommon.apply_tax)
            );

            if (!comparisonState.cachedIndices) comparisonState.cachedIndices = {};
            const canonKey = buildComparisonParamKey(savedCommon, savedCfg);
            comparisonState.cachedIndices[canonKey] = saved.result;
            if (saved.param_key && saved.param_key !== canonKey) {
                comparisonState.cachedIndices[saved.param_key] = saved.result;
            }

            const { result: _omitRes, ...savedMeta } = saved;
            const existIdx = (comparisonState.savedResults || []).findIndex(s => s && s.id === savedMeta.id);
            if (existIdx >= 0) {
                comparisonState.savedResults[existIdx] = savedMeta;
            } else {
                comparisonState.savedResults = [savedMeta, ...(comparisonState.savedResults || [])];
            }

            const buildRowFromSaved = (existingRows) => {
                const restoredIdx = restoreMultiIndexRowFromSaved(savedCfg, saved.result);
                return {
                    id: `comp_row_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
                    loadedSavedId: saved.id,
                    index_id: restoredIdx.index_id,
                    index_name: restoredIdx.index_name,
                    index_type: restoredIdx.index_type,
                    selected_indices: restoredIdx.selected_indices,
                    no_of_stocks: parseInt(savedCfg.no_of_stocks, 10) || 12,
                    exit_regime_ranking: parseInt(savedCfg.exit_regime_ranking, 10) || 22,
                    rebalance_day: parseInt(savedCfg.rebalance_day, 10) || 21,
                    trim_existing: (savedCfg.trim_existing === true || String(savedCfg.trim_existing).toLowerCase() === 'yes') ? 'yes' : 'no',
                    trading_days_per_month: normalizeTradingDaysValue(savedCfg.trading_days_per_month, 21),
                    formula: savedCfg.formula || DEFAULT_COMP_FORMULA,
                    color: getUniqueComparisonColor(existingRows || [])
                };
            };

            const hasActiveLoadedOrSimulated = Boolean(
                comparisonState.simulationResults
                || (comparisonState.indexRows || []).some(r => Boolean(r && r.loadedSavedId))
            );
            if (commonMatchesCurr && hasActiveLoadedOrSimulated && Array.isArray(comparisonState.indexRows) && comparisonState.indexRows.length > 0) {
                const existingMatchRow = comparisonState.indexRows.find(r => buildComparisonParamKey(savedCommon, r) === canonKey);
                if (existingMatchRow) {
                    existingMatchRow.loadedSavedId = saved.id;
                } else {
                    comparisonState.indexRows.push(buildRowFromSaved(comparisonState.indexRows));
                }
            } else {
                applyComparisonCommonParamsToDOM(savedCommon);
                comparisonState.indexRows = [buildRowFromSaved([])];
            }

            ensureUniqueComparisonColors(comparisonState.indexRows);
            renderComparisonIndexRows();

            const effectiveCommon = getCurrentComparisonCommonParams();
            assembleAndRenderComparisonFromCache(effectiveCommon);

            comparisonState.selectedSavedId = '';
            renderSavedComparisonDropdown();
            refreshComparisonSaveButtonsState();
            alertToast(`Loaded saved result "${saved.name}"!`, 'success');
        } catch (e) {
            console.error('Error loading saved comparison result:', e);
            const cleanMsg = (e.message || 'Unknown error').trim();
            showComparisonTopError(cleanMsg, 'Failed to Load Saved Result');
            alertToast(`Failed to load saved result: ${cleanMsg}`, 'error');
        } finally {
            if (loadBtn) loadBtn.innerHTML = '<span>📥</span> <span>Load</span>';
            renderSavedComparisonDropdown();
        }
    }

    async function deleteSelectedSavedComparisonResult() {
        const sel = document.getElementById('mscCompSavedSelect');
        const savedId = comparisonState.selectedSavedId || (sel ? sel.value : '');
        if (!savedId) {
            alertToast('Please select a saved comparison result to delete.', 'warning');
            return;
        }

        const targetMeta = (comparisonState.savedResults || []).find(s => s && s.id === savedId);
        const label = targetMeta ? formatSavedComparisonOptionText(targetMeta, comparisonState.savedResults) : 'selected saved result';
        if (typeof window.confirm === 'function' && !window.confirm(`Delete saved comparison result "${label}"?`)) {
            return;
        }

        const loadBtn = document.getElementById('mscCompLoadSavedBtn');
        const delBtn = document.getElementById('mscCompDeleteSavedBtn');
        if (loadBtn) loadBtn.disabled = true;
        if (delBtn) delBtn.disabled = true;

        try {
            const data = await safeFetchJson(`/api/momentum-smallcases/compare-indices/saved/${encodeURIComponent(savedId)}`, {
                method: 'DELETE'
            });
            if (!data || !data.success) {
                throw new Error((data && data.error) || 'Failed to delete saved comparison result.');
            }

            comparisonState.savedResults = (comparisonState.savedResults || []).filter(s => s && s.id !== savedId);
            if (comparisonState.selectedSavedId === savedId) {
                comparisonState.selectedSavedId = '';
            }
            renderSavedComparisonDropdown();
            refreshComparisonSaveButtonsState();
            alertToast(`Deleted saved result "${label}".`, 'info');
        } catch (e) {
            console.error('Error deleting saved comparison result:', e);
            alertToast(`Failed to delete saved result: ${(e && e.message) || 'Unknown error'}`, 'error');
            renderSavedComparisonDropdown();
        }
    }

    function renderComparisonLineChartWithConfig(cfg, data) {
        const canvas = document.getElementById(cfg.canvasId);
        if (!canvas) return null;

        if (cfg.prevChart) {
            cfg.prevChart.destroy();
        }
        const existingCustomTip = document.getElementById(cfg.tooltipId);
        if (existingCustomTip) existingCustomTip.remove();

        const ctx = canvas.getContext('2d');
        const results = data.results || [];
        if (results.length === 0) return null;

        const metricMode = cfg.metricMode === 'return_pct' ? 'return_pct' : 'value';
        const preserveStartDates = Boolean(cfg.preserveStartDates);

        // Collect all distinct dates sorted ascending
        const allDatesSet = new Set();
        results.forEach(res => {
            (res.points || []).forEach(pt => {
                if (pt.date) allDatesSet.add(pt.date);
            });
        });
        const sortedDates = Array.from(allDatesSet).sort();
        const labels = sortedDates.map(d => formatDateDisplay(d));

        const dateRangeBadge = document.getElementById(cfg.dateRangeBadgeId);
        if (dateRangeBadge && sortedDates.length > 0) {
            const firstDateDisp = formatDateDisplay(sortedDates[0]);
            const lastDateDisp = formatDateDisplay(sortedDates[sortedDates.length - 1]);
            dateRangeBadge.style.display = 'inline-block';
            dateRangeBadge.innerText = `📅 ${firstDateDisp} → ${lastDateDisp} (${sortedDates.length} milestones)`;
        } else if (dateRangeBadge) {
            dateRangeBadge.style.display = 'none';
        }

        const isDark = document.body.classList.contains('dark-theme') || document.documentElement.classList.contains('dark-theme') || true;

        // Build per-strategy/index aligned series
        const datasets = results.map((res, resIdx) => {
            const dateValMap = {};
            const dateInvMap = {};
            const eligibleMap = {};
            let firstPtDate = null;

            (res.points || []).forEach(pt => {
                if (!pt.date) return;
                if (!firstPtDate || pt.date < firstPtDate) firstPtDate = pt.date;
                dateValMap[pt.date] = Number(pt.portfolio_value || 0);
                if (pt.invested !== undefined && pt.invested !== null) {
                    dateInvMap[pt.date] = Number(pt.invested);
                }
                if (pt.eligible_count !== undefined && pt.eligible_count !== null) {
                    eligibleMap[pt.date] = pt.eligible_count;
                }
            });

            const catalogItem = (comparisonState.indicesCatalog || []).find(c => c.id === res.index_id || c.name === res.index_name);
            const defaultEligible = (res.points || []).find(pt => pt.eligible_count !== undefined && pt.eligible_count > 0)?.eligible_count
                || res.constituents_count
                || (catalogItem ? catalogItem.stock_count : null);

            const baseAmt = Number((res.points && res.points[0] && res.points[0].invested) ?? data.common?.amount_to_invest ?? 0);
            let lastVal = preserveStartDates ? null : (data.common?.amount_to_invest ?? baseAmt);
            let lastInv = preserveStartDates ? null : baseAmt;
            let lastEligible = defaultEligible;

            const rawValSeries = [];
            const rawInvSeries = [];
            const eligibleSeries = [];
            const plotSeries = [];

            sortedDates.forEach(d => {
                if (preserveStartDates && firstPtDate && d < firstPtDate) {
                    rawValSeries.push(null);
                    rawInvSeries.push(null);
                    eligibleSeries.push(null);
                    plotSeries.push(null);
                    return;
                }
                if (dateValMap[d] !== undefined) lastVal = dateValMap[d];
                if (dateInvMap[d] !== undefined) lastInv = dateInvMap[d];
                if (eligibleMap[d] !== undefined) lastEligible = eligibleMap[d];

                const v = lastVal;
                const inv = lastInv != null ? lastInv : baseAmt;
                rawValSeries.push(v);
                rawInvSeries.push(inv);
                eligibleSeries.push((lastEligible !== null && lastEligible !== undefined) ? lastEligible : defaultEligible);
                if (v == null) {
                    plotSeries.push(null);
                } else if (metricMode === 'return_pct') {
                    const pct = inv > 0 ? ((v - inv) / inv) * 100 : 0;
                    plotSeries.push(Math.round(pct * 100) / 100);
                } else {
                    plotSeries.push(v);
                }
            });

            return {
                label: res.index_name || res.name,
                data: plotSeries,
                rawValues: rawValSeries,
                rawInvested: rawInvSeries,
                eligibleCounts: eligibleSeries,
                borderColor: res.color,
                backgroundColor: res.color,
                borderWidth: resIdx === 0 ? 3.2 : 2.8,
                tension: 0.22,
                fill: false,
                spanGaps: true,
                pointRadius: sortedDates.length > 50 ? 2.5 : 4.5,
                pointHoverRadius: 8,
                pointHitRadius: 14,
                pointBackgroundColor: res.color,
                pointBorderColor: '#ffffff',
                pointBorderWidth: 1.8,
                indexResultId: res.id,
                resultIndex: resIdx
            };
        });

        // Baseline: 0% break-even line in % Return mode, OR shared Invested Capital baseline when uniform
        let baselineData = null;
        if (metricMode === 'return_pct') {
            baselineData = sortedDates.map(() => 0);
            datasets.push({
                label: 'Break-even Baseline (0.00%)',
                data: baselineData,
                borderColor: '#818cf8',
                borderWidth: 1.8,
                borderDash: [6, 4],
                fill: false,
                tension: 0,
                pointRadius: 0,
                pointHoverRadius: 0,
                isBaseline: true
            });
        } else if (data.common && data.common.amount_to_invest != null && !preserveStartDates) {
            const stepupAmt = Number(data.common.stepup_amount || 0);
            let baselineLabel;
            if (stepupAmt > 0 && results[0] && Array.isArray(results[0].points)) {
                const invMap = {};
                results[0].points.forEach(pt => {
                    if (pt.invested !== undefined) invMap[pt.date] = pt.invested;
                });
                let lastInv = data.common.amount_to_invest;
                baselineData = sortedDates.map(d => {
                    if (invMap[d] !== undefined) lastInv = invMap[d];
                    return lastInv;
                });
                const finalInv = baselineData[baselineData.length - 1] || data.common.amount_to_invest;
                baselineLabel = `Invested Capital (₹${formatCurrency(data.common.amount_to_invest)} + ₹${formatCurrency(stepupAmt)}/mo → ₹${formatCurrency(finalInv)})`;
            } else {
                baselineData = sortedDates.map(() => data.common.amount_to_invest);
                baselineLabel = `Invested Baseline (₹${formatCurrency(data.common.amount_to_invest)})`;
            }

            datasets.push({
                label: baselineLabel,
                data: baselineData,
                borderColor: '#818cf8',
                borderWidth: 1.8,
                borderDash: [6, 4],
                fill: false,
                tension: 0,
                pointRadius: 0,
                pointHoverRadius: 0,
                isBaseline: true
            });
        } else if (datasets.length === 1 && datasets[0].rawInvested) {
            // Single strategy selected in value mode: show its own Invested Capital curve cleanly
            baselineData = datasets[0].rawInvested;
            datasets.push({
                label: 'Invested Capital',
                data: baselineData,
                borderColor: '#818cf8',
                borderWidth: 1.8,
                borderDash: [6, 4],
                fill: false,
                tension: 0,
                pointRadius: 0,
                pointHoverRadius: 0,
                isBaseline: true
            });
        }

        bindChartCanvasZoomHandlers(canvas, labels.length);

        const chartObj = new Chart(ctx, {
            type: 'line',
            data: {
                labels: labels,
                datasets: datasets
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: {
                    mode: 'index',
                    intersect: false
                },
                onClick: function(evt, elements) {
                    if (!elements || elements.length === 0) return;
                    const dsIdx = elements[0].datasetIndex;
                    if (dsIdx < results.length && typeof cfg.onSelectKpi === 'function') {
                        cfg.onSelectKpi(dsIdx);
                    }
                },
                plugins: {
                    legend: {
                        display: false
                    },
                    zoom: buildChartZoomPluginConfig(cfg.canvasId, labels.length),
                    tooltip: {
                        enabled: false,
                        external: function(context) {
                            const { chart, tooltip } = context;
                            let tooltipEl = document.getElementById(cfg.tooltipId);
                            if (!tooltipEl) {
                                tooltipEl = document.createElement('div');
                                tooltipEl.id = cfg.tooltipId;
                                tooltipEl.style.position = 'absolute';
                                tooltipEl.style.pointerEvents = 'none';
                                tooltipEl.style.zIndex = '30';
                                tooltipEl.style.transition = 'opacity 0.12s ease, transform 0.12s ease';
                                tooltipEl.style.background = 'rgba(15, 23, 42, 0.96)';
                                tooltipEl.style.border = '1px solid rgba(255, 255, 255, 0.16)';
                                tooltipEl.style.borderRadius = '8px';
                                tooltipEl.style.boxShadow = '0 12px 30px rgba(0, 0, 0, 0.6)';
                                tooltipEl.style.backdropFilter = 'blur(10px)';
                                tooltipEl.style.webkitBackdropFilter = 'blur(10px)';
                                tooltipEl.style.padding = '10px 14px';
                                tooltipEl.style.minWidth = '260px';
                                tooltipEl.style.width = 'max-content';
                                tooltipEl.style.whiteSpace = 'nowrap';
                                tooltipEl.style.boxSizing = 'border-box';
                                chart.canvas.parentNode.appendChild(tooltipEl);
                            }

                            if (tooltip.opacity === 0) {
                                tooltipEl.style.opacity = '0';
                                tooltipEl.style.display = 'none';
                                return;
                            }

                            const activeEls = chart.getActiveElements();
                            let dotX = tooltip.caretX;
                            let dotY = tooltip.caretY;
                            let activeDsIdx = -1;

                            if (activeEls && activeEls.length > 0) {
                                const ptEl = activeEls[0].element;
                                if (ptEl && typeof ptEl.x === 'number' && typeof ptEl.y === 'number') {
                                    dotX = ptEl.x;
                                    dotY = ptEl.y;
                                }
                                activeDsIdx = activeEls[0].datasetIndex;
                            }

                            if (tooltip.dataPoints && tooltip.dataPoints.length > 0) {
                                const dataIndex = tooltip.dataPoints[0].dataIndex;
                                const dateLabel = labels[dataIndex] || (tooltip.title ? tooltip.title[0] : '');

                                let innerHtml = `<div style="font-size: 11px; font-weight: 700; color: #94a3b8; margin-bottom: 8px; border-bottom: 1px solid rgba(255,255,255,0.08); padding-bottom: 5px; display: flex; align-items: center; justify-content: space-between;">
                                    <span>📅 ${escapeHtml(dateLabel)}</span>
                                </div>`;
                                innerHtml += `<div style="display: flex; flex-direction: column; gap: 6px;">`;

                                tooltip.dataPoints.forEach(dp => {
                                    const ds = dp.dataset;
                                    if (ds.isBaseline) {
                                        if (metricMode === 'value') {
                                            const bVal = Number(dp.raw);
                                            if (!isNaN(bVal)) {
                                                innerHtml += `
                                                    <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 11px; color: #94a3b8; padding-top: 4px; border-top: 1px dashed rgba(255,255,255,0.1);">
                                                        <span style="display: flex; align-items: center; gap: 5px;">
                                                            <span>🏁</span> <span>Invested Capital</span>
                                                        </span>
                                                        <span style="font-family: monospace; font-weight: 600; color: #cbd5e1;">₹${formatCurrency(bVal)}</span>
                                                    </div>
                                                `;
                                            }
                                        }
                                        return;
                                    }

                                    const rawVal = (ds.rawValues && ds.rawValues[dataIndex] !== undefined) ? ds.rawValues[dataIndex] : dp.raw;
                                    if (rawVal === null || rawVal === undefined) return;

                                    const val = Number(rawVal) || 0;
                                    const invFromDs = (ds.rawInvested && ds.rawInvested[dataIndex] != null) ? Number(ds.rawInvested[dataIndex]) : null;
                                    const currentInv = invFromDs !== null
                                        ? invFromDs
                                        : ((baselineData && baselineData[dataIndex] != null) ? Number(baselineData[dataIndex]) : Number(data.common?.amount_to_invest || 0));

                                    const pnl = val - currentInv;
                                    const pnlPct = currentInv > 0 ? (pnl / currentInv) * 100 : 0;
                                    const isPos = pnl >= 0;
                                    const sign = isPos ? '+' : '';
                                    const pnlColor = isPos ? '#10b981' : '#ef4444';
                                    const pnlBg = isPos ? 'rgba(16, 185, 129, 0.16)' : 'rgba(239, 68, 68, 0.16)';
                                    const pnlBorder = isPos ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)';

                                    const elig = (ds.eligibleCounts && ds.eligibleCounts[dataIndex] != null) ? ds.eligibleCounts[dataIndex] : null;
                                    const displayLabel = elig !== null ? `${ds.label} (${elig})` : ds.label;
                                    const isHoveredLine = (dp.datasetIndex === activeDsIdx);
                                    const rowHighlightStyle = isHoveredLine
                                        ? `background: rgba(255, 255, 255, 0.08); border-radius: 5px; padding: 3px 6px; border-left: 3px solid ${ds.borderColor};`
                                        : `padding: 2px 0;`;

                                    innerHtml += `
                                        <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 11.5px; ${rowHighlightStyle}">
                                            <div style="display: flex; align-items: center; gap: 6px; min-width: 0;">
                                                <span style="display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: ${ds.borderColor}; flex-shrink: 0; ${isHoveredLine ? 'box-shadow: 0 0 6px ' + ds.borderColor + ';' : ''}"></span>
                                                <span style="font-weight: ${isHoveredLine ? '700' : '600'}; color: #f8fafc; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 195px;" title="${escapeHtml(displayLabel)}">${isHoveredLine ? '▸ ' : ''}${escapeHtml(displayLabel)}</span>
                                            </div>
                                            <div style="display: flex; align-items: center; gap: 6px; flex-shrink: 0;">
                                                <span style="font-family: monospace; color: #e2e8f0; font-size: 11.5px; font-weight: 500;">₹${formatCurrency(val)}</span>
                                                <span style="font-family: monospace; font-size: 11px; font-weight: 700; color: ${pnlColor}; background: ${pnlBg}; border: 1px solid ${pnlBorder}; padding: 1px 6px; border-radius: 4px; white-space: nowrap;">
                                                    ${sign}${pnlPct.toFixed(2)}%
                                                </span>
                                            </div>
                                        </div>
                                    `;
                                });

                                innerHtml += `</div>`;
                                tooltipEl.innerHTML = innerHtml;
                            }

                            tooltipEl.style.display = 'block';
                            const wrapRect = chart.canvas.parentNode.getBoundingClientRect();
                            const wrapWidth = wrapRect.width || chart.canvas.parentNode.clientWidth || 600;
                            const tipW = tooltipEl.offsetWidth || 280;
                            const isNearTop = dotY < 150;

                            let tipLeft = dotX - (tipW / 2);
                            if (dotX > wrapWidth - (tipW * 0.65)) {
                                tipLeft = dotX - tipW - 10;
                            } else if (dotX < (tipW * 0.65)) {
                                tipLeft = dotX + 10;
                            }
                            tipLeft = Math.max(8, Math.min(tipLeft, wrapWidth - tipW - 8));

                            tooltipEl.style.left = tipLeft + 'px';
                            tooltipEl.style.top = isNearTop ? ((dotY + 14) + 'px') : ((dotY - 10) + 'px');
                            tooltipEl.style.transform = isNearTop ? 'translateY(0)' : 'translateY(-100%)';
                            tooltipEl.style.opacity = '1';
                        }
                    }
                },
                scales: {
                    x: {
                        grid: {
                            color: isDark ? 'rgba(255, 255, 255, 0.05)' : 'rgba(0, 0, 0, 0.05)'
                        },
                        ticks: {
                            color: isDark ? '#94a3b8' : '#64748b',
                            font: { size: 11 },
                            maxRotation: 45,
                            autoSkip: true,
                            includeBounds: true,
                            maxTicksLimit: Math.min(14, labels.length)
                        }
                    },
                    y: {
                        grid: {
                            color: isDark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(0, 0, 0, 0.07)'
                        },
                        ticks: {
                            color: isDark ? '#94a3b8' : '#64748b',
                            font: { size: 11, family: 'monospace' },
                            callback: function(value) {
                                if (metricMode === 'return_pct') {
                                    const num = Number(value) || 0;
                                    return (num >= 0 ? '+' : '') + num.toFixed(1) + '%';
                                }
                                return '₹' + formatCurrency(value);
                            }
                        }
                    }
                }
            }
        });

        renderComparisonLegendPillsWithConfig(results, cfg.legendContainerId, cfg.pillSelectorId, cfg.selectFnName, cfg.selectPillPrefix);
        return chartObj;
    }

    function renderComparisonLegendPillsWithConfig(results, legendContainerId, selectorContainerId, selectFnName, pillPrefix) {
        const legendContainer = document.getElementById(legendContainerId);
        const selectorContainer = document.getElementById(selectorContainerId);

        if (legendContainer) {
            legendContainer.innerHTML = results.map((res, idx) => `
                <button type="button" class="msc-comp-pill" data-idx="${idx}" onclick="${selectFnName}(${idx})" style="display: inline-flex; align-items: center; gap: 6px; font-size: 11px; padding: 4px 10px; border-radius: 20px; background: rgba(15, 23, 42, 0.6); border: 1.5px solid ${res.color}; color: var(--text-primary); cursor: pointer; transition: all 0.15s ease;">
                    <span style="display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: ${res.color}; flex-shrink: 0;"></span>
                    <span style="font-weight: 700; color: ${res.color};">#${idx + 1}</span>
                    <strong>${escapeHtml(res.index_name || res.name)}</strong>
                </button>
            `).join('');
        }

        if (selectorContainer) {
            selectorContainer.innerHTML = results.map((res, idx) => `
                <button type="button" class="msc-comp-select-pill" id="${pillPrefix}_${idx}" data-idx="${idx}" onclick="${selectFnName}(${idx})" style="display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; padding: 4px 12px; border-radius: 6px; background: var(--bg-card); border: 1px solid var(--border-color); color: var(--text-secondary); cursor: pointer; transition: all 0.15s ease;">
                    <span style="display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: ${res.color}; flex-shrink: 0;"></span>
                    <span style="font-weight: 700; color: ${res.color};">#${idx + 1}</span>
                    <span>${escapeHtml(res.index_name || res.name)}</span>
                </button>
            `).join('');
        }
    }

    function populateComparisonKpiCardsWithConfig(dom, results, targetIdx, fallbackAmount, chartInstance) {
        if (!results || !results[targetIdx]) return;
        const sel = results[targetIdx];
        const kpis = sel.kpis || {};
        const cfg = sel.config || {};
        const finalVal = kpis.current_value != null ? kpis.current_value : ((sel.points && sel.points[sel.points.length - 1]?.portfolio_value) || 0);
        const invested = kpis.current_invested != null ? kpis.current_invested : fallbackAmount;
        const pnl = kpis.total_return_amount != null ? kpis.total_return_amount : (finalVal - invested);
        const pnlPct = kpis.total_return_percent != null ? kpis.total_return_percent : (invested > 0 ? (pnl / invested) * 100 : 0);
        const cagr = kpis.cagr != null ? kpis.cagr : pnlPct;
        const winRate = kpis.win_rate || 0;

        const maxDd = kpis.max_drawdown || {};
        const maxBelow = kpis.max_drilldown_below_investment || {};

        if (chartInstance) {
            chartInstance.data.datasets.forEach((ds, dIdx) => {
                if (ds.isBaseline) return;
                if (dIdx === targetIdx) {
                    ds.borderWidth = 3.8;
                    ds.pointRadius = 4.5;
                } else {
                    ds.borderWidth = 1.8;
                    ds.pointRadius = 2.0;
                }
            });
            chartInstance.update('none');
        }

        const titleEl = document.getElementById(dom.titleId);
        const dotEl = document.getElementById(dom.dotId);
        const badgeEl = document.getElementById(dom.badgeId);
        const displayName = sel.index_name || sel.name || 'Strategy';

        if (titleEl) titleEl.innerText = `${displayName} (Performance Metrics)`;
        if (dotEl) dotEl.style.background = sel.color;
        if (badgeEl) {
            const subPrefix = cfg.index_label ? `${cfg.index_label} • ` : '';
            badgeEl.innerText = `${subPrefix}${cfg.no_of_stocks || 12} Picks • Exit ≤ ${cfg.exit_regime_ranking || 22} • Rebal ${cfg.rebalance_day || 1}th • Trim: ${cfg.trim_existing ? 'Yes' : 'No'} • ${formatTradingDaysBadge(cfg.trading_days_per_month, 21)}/mo`;
            badgeEl.style.color = sel.color;
            badgeEl.style.background = `${sel.color}22`;
        }

        const pnlColor = pnl >= 0 ? '#10b981' : '#ef4444';
        const sign = pnl >= 0 ? '+' : '';

        const finalValEl = document.getElementById(dom.finalValId);
        const netPnlEl = document.getElementById(dom.netPnlId);
        if (finalValEl) finalValEl.innerText = `₹${formatCurrency(finalVal)}`;
        if (netPnlEl) {
            netPnlEl.innerHTML = `<span style="color: ${pnlColor};">${sign}₹${formatCurrency(pnl)} (${sign}${pnlPct.toFixed(2)}%)</span> <span style="font-size: 11px; color: var(--text-secondary); font-weight: normal; margin-left: 4px;">(Invested: ₹${formatCurrency(invested)})</span>`;
        }

        const cagrEl = document.getElementById(dom.cagrId);
        const winRateEl = document.getElementById(dom.winRateId);
        const tradesCountEl = document.getElementById(dom.tradesCountId);
        const feesEl = dom.feesId ? document.getElementById(dom.feesId) : null;
        const taxesEl = dom.taxesId ? document.getElementById(dom.taxesId) : null;
        const tradeStats = extractTradeStats(sel);

        if (cagrEl) {
            cagrEl.innerText = `${Number(cagr).toFixed(2)}%`;
            cagrEl.style.color = cagr >= 0 ? '#10b981' : '#ef4444';
        }
        if (winRateEl) {
            winRateEl.innerText = `Win Rate: ${Number(winRate).toFixed(1)}% • ${sel.rebalances_count || 0} Rebalance runs`;
        }
        if (tradesCountEl) {
            tradesCountEl.innerHTML = `<span style="color: #10b981; font-weight: 600;">${tradeStats.total_buys} Buys</span> / <span style="color: #ef4444; font-weight: 600;">${tradeStats.total_sells} Sells</span> <span style="color: var(--text-secondary); font-size: 10px;">(${tradeStats.total_trades} trades)</span> &bull; <span style="color: var(--text-primary); font-weight: 600;">${tradeStats.unique_stocks_count} Unique Stocks</span>`;
        }
        if (feesEl) {
            const feesPaid = Number(sel.total_fees != null ? sel.total_fees : (kpis.total_fees != null ? kpis.total_fees : 0));
            const feePctVal = cfg.fee_pct != null ? Number(cfg.fee_pct) : (kpis.fee_pct != null ? Number(kpis.fee_pct) : null);
            const feeRateLabel = feePctVal != null ? ` (${formatFeePctLabel(feePctVal)}%)` : '';
            feesEl.innerHTML = `Fees${feeRateLabel}: <strong style="font-family: monospace; color: #f59e0b;">₹${formatCurrency(feesPaid)}</strong>`;
        }
        if (taxesEl) {
            const taxesPaid = Number(sel.total_taxes_paid != null ? sel.total_taxes_paid : (kpis.total_taxes_paid || 0));
            const pendingT = Number(sel.pending_tax_liability != null ? sel.pending_tax_liability : (kpis.pending_tax_liability || 0));
            const cfLoss = Number(sel.carry_forward_loss != null ? sel.carry_forward_loss : (kpis.carry_forward_loss || 0));
            taxesEl.style.display = 'block';
            if (sel._taxBackendMissing) {
                taxesEl.innerHTML = `Total Tax: <strong style="font-family: monospace; color: #ef4444;">Restart Server</strong> <span style="font-size: 10px; color: #ef4444;">(Backend outdated)</span>`;
            } else {
                const applyTaxFlag = Boolean(
                    (cfg.apply_tax != null ? cfg.apply_tax : kpis.apply_tax) ||
                    taxesPaid > 0 || pendingT > 0 || cfLoss > 0
                );
                if (!applyTaxFlag) {
                    taxesEl.innerHTML = `Total Tax: <strong style="font-family: monospace; color: var(--text-secondary);">₹0.00</strong> <span style="font-size: 10px; color: var(--text-secondary);">(Skipped)</span>`;
                } else {
                    const extraParts = [];
                    if (pendingT > 0) extraParts.push(`Pending: ₹${formatCurrency(pendingT)}`);
                    if (cfLoss > 0) extraParts.push(`CF Loss: ₹${formatCurrency(cfLoss)}`);
                    const extraTxt = extraParts.length ? ` <span style="font-size: 10px; color: var(--text-secondary);">(${extraParts.join(' • ')})</span>` : '';
                    taxesEl.innerHTML = `Total Tax: <strong style="font-family: monospace; color: #f59e0b;">₹${formatCurrency(taxesPaid)}</strong>${extraTxt}`;
                }
            }
        }

        const maxDdEl = document.getElementById(dom.maxDdId);
        const maxDdDetailsEl = document.getElementById(dom.maxDdDetailsId);
        if (maxDdEl) {
            maxDdEl.innerText = `${Number(maxDd.max_drawdown_percent || 0).toFixed(2)}%`;
        }
        if (maxDdDetailsEl) {
            if (maxDd.peak_date && maxDd.trough_date) {
                maxDdDetailsEl.innerText = `Peak ₹${formatCurrency(maxDd.peak_value)} (${formatDateDisplay(maxDd.peak_date)}) → Trough ₹${formatCurrency(maxDd.trough_value)} (${formatDateDisplay(maxDd.trough_date)})`;
            } else {
                maxDdDetailsEl.innerText = `Max drop: -₹${formatCurrency(Math.abs(maxDd.drawdown_amount || 0))}`;
            }
        }

        const belowInvEl = document.getElementById(dom.belowInvId);
        const belowInvDetailsEl = document.getElementById(dom.belowInvDetailsId);
        if (belowInvEl) {
            const deficitPct = Number(maxBelow.max_deficit_percent || 0);
            belowInvEl.innerText = `${deficitPct.toFixed(2)}%`;
            belowInvEl.style.color = deficitPct < 0 ? '#ef4444' : '#10b981';
        }
        if (belowInvDetailsEl) {
            if (maxBelow.was_ever_below) {
                belowInvDetailsEl.innerText = `Deepest deficit: -₹${formatCurrency(Math.abs(maxBelow.max_deficit_amount || 0))} on ${formatDateDisplay(maxBelow.date)}`;
            } else {
                belowInvDetailsEl.innerText = '✨ Never dropped below invested capital!';
            }
        }

        results.forEach((_, pIdx) => {
            const pEl = document.getElementById(`${dom.pillPrefix}_${pIdx}`);
            if (pEl) {
                if (pIdx === targetIdx) {
                    pEl.style.background = 'rgba(99, 102, 241, 0.18)';
                    pEl.style.borderColor = sel.color;
                    pEl.style.color = 'var(--text-primary)';
                    pEl.style.fontWeight = '700';
                } else {
                    pEl.style.background = 'var(--bg-card)';
                    pEl.style.borderColor = 'var(--border-color)';
                    pEl.style.color = 'var(--text-secondary)';
                    pEl.style.fontWeight = 'normal';
                }
            }
        });

        const tbody = document.getElementById(dom.tbodyId);
        if (tbody) {
            const rows = tbody.querySelectorAll('tr');
            rows.forEach(r => {
                r.style.background = (r.getAttribute('data-index-id') === sel.id) ? 'rgba(99, 102, 241, 0.12)' : 'transparent';
            });
        }
    }

    function renderComparisonLeaderboardRows(tbodyId, summaryRows, results, selectFnName, chartVarPath) {
        const tbody = document.getElementById(tbodyId);
        if (!tbody) return;

        if (!summaryRows || summaryRows.length === 0) {
            tbody.innerHTML = '<tr><td colspan="11" style="text-align: center; padding: 20px; color: var(--text-secondary);">No comparison items selected.</td></tr>';
            return;
        }

        tbody.innerHTML = summaryRows.map((row) => {
            const pnlColor = row.total_pnl >= 0 ? '#10b981' : '#ef4444';
            const sign = row.total_pnl >= 0 ? '+' : '';
            const cagrColor = row.cagr >= 0 ? '#10b981' : '#ef4444';
            const belowColor = row.max_below_investment_percent < 0 ? '#ef4444' : '#10b981';

            const resIdx = (results || []).findIndex(r => r.id === row.id || (r.index_id && !row.is_strategy && r.index_id === row.index_id));
            const matchingRes = resIdx >= 0 ? results[resIdx] : null;
            const sourceObj = matchingRes || row;
            const stats = extractTradeStats(sourceObj);
            const rowBuys = Number(row.total_buys != null && row.total_buys > 0 ? row.total_buys : (matchingRes?.total_buys || stats.total_buys || 0));
            const rowSells = Number(row.total_sells != null && row.total_sells > 0 ? row.total_sells : (matchingRes?.total_sells || stats.total_sells || 0));
            const rowTrades = Number(row.total_trades != null && row.total_trades > 0 ? row.total_trades : (matchingRes?.total_trades || stats.total_trades || (rowBuys + rowSells)));
            const rowUnique = Number(row.unique_stocks_count != null && row.unique_stocks_count > 0 ? row.unique_stocks_count : (matchingRes?.unique_stocks_count || stats.unique_stocks_count || (rowBuys > 0 ? rowBuys : 0)));

            return `
                <tr data-index-id="${escapeHtml(row.id)}" style="border-bottom: 1px solid var(--border-color); cursor: pointer; transition: background 0.15s ease;" onclick="${selectFnName}(${resIdx >= 0 ? resIdx : 0})" onmouseover="this.style.background='rgba(255, 255, 255, 0.04)'" onmouseout="if(${chartVarPath} && ${chartVarPath}.data.datasets[${resIdx}] && ${chartVarPath}.data.datasets[${resIdx}].borderWidth < 3.5) this.style.background='transparent'">
                    <td style="text-align: center; font-weight: 700; color: ${row.color}; font-size: 13px;">
                        #${row.rank}
                    </td>
                    <td>
                        <div style="display: flex; align-items: center; gap: 7px;">
                            <span style="display: inline-block; width: 10px; height: 10px; border-radius: 50%; background: ${row.color}; flex-shrink: 0;"></span>
                            <div>
                                <strong style="color: var(--text-primary); font-size: 12.5px;">${escapeHtml(row.index_name)}</strong>
                                ${row.sublabel ? `<div style="font-size: 10px; color: var(--text-secondary); margin-top: 1px;">${escapeHtml(row.sublabel)}</div>` : ''}
                            </div>
                        </div>
                    </td>
                    <td>
                        <div style="font-size: 11px; color: var(--text-secondary);">
                            <span style="color: #10b981; font-weight: 600;">${row.no_of_stocks} Picks</span> &bull;
                            Exit &le; ${row.exit_regime_ranking} &bull;
                            ${row.rebalance_day}th rebal &bull;
                            Trim: ${row.trim_existing ? 'Yes' : 'No'} &bull;
                            ${formatTradingDaysBadge(row.trading_days_per_month, 21)}
                        </div>
                    </td>
                    <td style="text-align: right; font-family: monospace; font-weight: 700; color: var(--text-primary);">
                        <div>₹${formatCurrency(row.final_valuation)}</div>
                        ${row.total_invested ? `<div style="font-size: 10px; color: var(--text-secondary); font-weight: normal; margin-top: 1px;">Inv: ₹${formatCurrency(row.total_invested)}</div>` : ''}
                    </td>
                    <td style="text-align: right; font-family: monospace; font-weight: 700; color: ${pnlColor};">
                        ${sign}₹${formatCurrency(row.total_pnl)} (${sign}${Number(row.total_pnl_percent).toFixed(2)}%)
                    </td>
                    <td style="text-align: right; font-family: monospace; font-weight: 600; color: ${cagrColor};">
                        ${Number(row.cagr).toFixed(2)}%
                    </td>
                    <td style="text-align: right; font-family: monospace; font-weight: 600; color: #ef4444;">
                        ${Number(row.max_drawdown_percent).toFixed(2)}%
                    </td>
                    <td style="text-align: right; font-family: monospace; font-weight: 600; color: ${belowColor};">
                        ${Number(row.max_below_investment_percent).toFixed(2)}%
                    </td>
                    <td style="text-align: right; font-family: monospace; font-weight: 600; color: var(--text-primary);">
                        ${Number(row.win_rate).toFixed(1)}%
                    </td>
                    <td style="text-align: right; font-size: 11px;">
                        <div><span style="color: #10b981; font-weight: 600;">${rowBuys}B</span> / <span style="color: #ef4444; font-weight: 600;">${rowSells}S</span> <span style="color: var(--text-secondary); font-size: 10px;">(${rowTrades})</span></div>
                        <div style="color: var(--text-secondary); font-size: 10px; margin-top: 1px;">${rowUnique} unique stocks</div>
                        ${row.fees_paid != null ? `<div style="color: #f59e0b; font-size: 10px; margin-top: 1px; font-family: monospace;">Fees${row.fee_pct != null ? ` (${formatFeePctLabel(row.fee_pct)}%)` : ''}: ₹${formatCurrency(row.fees_paid)}</div>` : ''}
                        ${row.tax_backend_missing ? `<div style="color: #ef4444; font-size: 10px; margin-top: 1px; font-family: monospace;">Total Tax: Restart Server</div>` : ((row.taxes_paid != null || row.apply_tax != null) ? `<div style="color: ${row.apply_tax === false && !(row.taxes_paid > 0) ? 'var(--text-secondary)' : '#f59e0b'}; font-size: 10px; margin-top: 1px; font-family: monospace;">Total Tax: ₹${formatCurrency(row.taxes_paid || 0)}${row.apply_tax === false && !(row.taxes_paid > 0) ? ' (Skipped)' : ''}</div>` : '')}
                    </td>
                    <td style="text-align: center;">
                        <button type="button" class="btn-secondary" onclick="event.stopPropagation(); ${selectFnName}(${resIdx >= 0 ? resIdx : 0})" style="font-size: 11px; padding: 3px 8px; color: ${row.color}; border-color: ${row.color}55;">
                            Inspect
                        </button>
                    </td>
                </tr>
            `;
        }).join('');
    }

    function renderComparisonMultiLineChart(data) {
        comparisonState.chartInstance = renderComparisonLineChartWithConfig({
            canvasId: 'mscCompChartCanvas',
            tooltipId: 'mscCompChartCustomTooltip',
            dateRangeBadgeId: 'mscCompChartDateRangeBadge',
            legendContainerId: 'mscCompLegendPills',
            pillSelectorId: 'mscCompPillSelector',
            selectFnName: 'selectComparedIndexKPI',
            selectPillPrefix: 'compSelPill',
            prevChart: comparisonState.chartInstance,
            metricMode: 'value',
            preserveStartDates: false,
            onSelectKpi: selectComparedIndexKPI
        }, data);
    }

    function renderComparisonLegendPills(results) {
        renderComparisonLegendPillsWithConfig(results, 'mscCompLegendPills', 'mscCompPillSelector', 'selectComparedIndexKPI', 'compSelPill');
    }

    function selectComparedIndexKPI(targetIdx) {
        if (!comparisonState.simulationResults || !comparisonState.simulationResults.results) return;
        populateComparisonKpiCardsWithConfig({
            titleId: 'mscCompActiveTitle',
            dotId: 'mscCompActiveDot',
            badgeId: 'mscCompActiveBadge',
            finalValId: 'compKpiFinalVal',
            netPnlId: 'compKpiNetPnl',
            cagrId: 'compKpiCagr',
            winRateId: 'compKpiWinRate',
            tradesCountId: 'compKpiTradesCount',
            feesId: 'compKpiFees',
            taxesId: 'compKpiTaxes',
            maxDdId: 'compKpiMaxDd',
            maxDdDetailsId: 'compKpiMaxDdDetails',
            belowInvId: 'compKpiBelowInv',
            belowInvDetailsId: 'compKpiBelowInvDetails',
            pillPrefix: 'compSelPill',
            tbodyId: 'mscCompSummaryTbody'
        }, comparisonState.simulationResults.results, targetIdx, comparisonState.simulationResults.common.amount_to_invest, comparisonState.chartInstance);
    }

    function renderComparisonSummaryTable(summaryRows) {
        renderComparisonLeaderboardRows(
            'mscCompSummaryTbody',
            summaryRows,
            comparisonState.simulationResults?.results || [],
            'selectComparedIndexKPI',
            'window.__mscIndexCompChart'
        );
        window.__mscIndexCompChart = comparisonState.chartInstance;
    }

    // =========================================================================
    // 9B. COMPARE CREATED SMALLCASES (ZERO EXTRA CALC, SAVED RUNS ONLY)
    // =========================================================================
    const compareSmallcasesState = {
        selectedIds: [],
        colorMap: {},
        metricMode: 'value', // 'value' | 'return_pct'
        chartInstance: null,
        comparisonData: null,
        isMinimized: false
    };

    function buildCreatedSmallcaseComparisonItem(strat, color) {
        const runs = Array.isArray(strat.runs) ? strat.runs : [];
        const pointsByDate = {};
        const pointOrder = [];

        runs.forEach((r, idx) => {
            const dStr = String(r.executed_date || r.scheduled_date || strat.start_date || '').substring(0, 10);
            if (!dStr) return;
            const snap = r.portfolio_snapshot || {};
            const inv = Number(snap.total_capital != null ? snap.total_capital : (strat.total_capital != null ? strat.total_capital : (strat.amount_to_invest || 0)));
            const val = Number(snap.total_portfolio_value != null ? snap.total_portfolio_value : (strat.current_portfolio_value != null ? strat.current_portfolio_value : inv));
            const pnl = snap.total_pnl != null ? Number(snap.total_pnl) : (val - inv);
            const pnlPct = snap.total_pnl_percent != null ? Number(snap.total_pnl_percent) : (inv > 0 ? (pnl / inv) * 100 : 0);

            const pt = {
                date: dStr,
                invested: Math.round(inv * 100) / 100,
                portfolio_value: Math.round(val * 100) / 100,
                pnl: Math.round(pnl * 100) / 100,
                pnl_percent: Math.round(pnlPct * 100) / 100,
                eligible_count: r.eligible_stocks_count != null ? r.eligible_stocks_count : null,
                milestone: r.title || r.run_type || `Run #${idx + 1}`,
                transactions: Array.isArray(r.transactions) ? r.transactions : [],
                holdings: Array.isArray(snap.holdings) ? snap.holdings : []
            };

            if (!pointsByDate[dStr]) {
                pointOrder.push(dStr);
            } else if (pt.transactions.length > 0 && Array.isArray(pointsByDate[dStr].transactions)) {
                pt.transactions = pointsByDate[dStr].transactions.concat(pt.transactions);
            }
            pointsByDate[dStr] = pt;
        });

        pointOrder.sort();
        const points = pointOrder.map(d => pointsByDate[d]);
        const lastPt = points[points.length - 1] || {};
        const firstPt = points[0] || {};

        const finalVal = Number(strat.current_portfolio_value != null ? strat.current_portfolio_value : (lastPt.portfolio_value || 0));
        const invested = Number(strat.total_capital != null ? strat.total_capital : (lastPt.invested || strat.amount_to_invest || 0));
        const pnl = finalVal - invested;
        const pnlPct = invested > 0 ? (pnl / invested) * 100 : 0;

        let cagr = pnlPct;
        if (firstPt.date && lastPt.date && invested > 0 && finalVal > 0) {
            const d0 = new Date(firstPt.date + 'T00:00:00');
            const d1 = new Date(lastPt.date + 'T00:00:00');
            const days = (d1 - d0) / 86400000;
            if (days >= 1) {
                cagr = (Math.pow(finalVal / invested, 365.25 / days) - 1) * 100;
            }
        }

        // Compute Peak Drawdown & Max Below Investment from saved run snapshots
        let peakVal = -Infinity;
        let peakDate = null;
        let maxDdPct = 0;
        let maxDdAmt = 0;
        let maxDdPeakDate = null;
        let maxDdTroughDate = null;
        let maxDdPeakVal = 0;
        let maxDdTroughVal = 0;

        let maxDefPct = 0;
        let maxDefAmt = 0;
        let maxDefDate = null;
        let wasEverBelow = false;

        let winIntervals = 0;
        let totalIntervals = 0;

        points.forEach((pt, idx) => {
            if (pt.portfolio_value > peakVal) {
                peakVal = pt.portfolio_value;
                peakDate = pt.date;
            }
            if (peakVal > 0) {
                const ddAmt = pt.portfolio_value - peakVal;
                const ddPct = (ddAmt / peakVal) * 100;
                if (ddPct < maxDdPct) {
                    maxDdPct = ddPct;
                    maxDdAmt = ddAmt;
                    maxDdPeakDate = peakDate;
                    maxDdTroughDate = pt.date;
                    maxDdPeakVal = peakVal;
                    maxDdTroughVal = pt.portfolio_value;
                }
            }

            if (pt.invested > 0) {
                const defAmt = pt.portfolio_value - pt.invested;
                const defPct = (defAmt / pt.invested) * 100;
                if (defAmt < 0) {
                    wasEverBelow = true;
                    if (defPct < maxDefPct) {
                        maxDefPct = defPct;
                        maxDefAmt = defAmt;
                        maxDefDate = pt.date;
                    }
                }
            }

            if (idx > 0) {
                const prev = points[idx - 1];
                const netGainDelta = (pt.portfolio_value - pt.invested) - (prev.portfolio_value - prev.invested);
                totalIntervals++;
                if (netGainDelta > 0) winIntervals++;
            }
        });

        const winRate = totalIntervals > 0 ? (winIntervals / totalIntervals) * 100 : (pnl > 0 ? 100 : 0);
        const rebalCount = runs.filter(r => r && r.run_type === 'REBALANCE').length;
        const tradeStats = extractTradeStats({ points });

        const itemObj = {
            id: strat.id,
            index_id: strat.index_id,
            index_name: strat.name,
            name: strat.name,
            sublabel: strat.index_name || strat.index_id || '',
            is_strategy: true,
            color: color,
            points: points,
            rebalances_count: rebalCount,
            total_fees: Number(strat.total_fees_paid || 0),
            total_buys: tradeStats.total_buys,
            total_sells: tradeStats.total_sells,
            total_trades: tradeStats.total_trades,
            unique_stocks_count: tradeStats.unique_stocks_count,
            constituents_count: (points[0] && points[0].eligible_count) || 0,
            config: {
                index_label: strat.index_name || strat.index_id,
                no_of_stocks: strat.no_of_stocks,
                exit_regime_ranking: strat.exit_regime_ranking,
                rebalance_day: strat.rebalance_day,
                trim_existing: strat.trim_existing === true || strat.trim_existing === 'yes' || strat.trim_existing === 'true' || strat.trim_existing === 1,
                trading_days_per_month: normalizeTradingDaysValue(strat.trading_days_per_month, 21)
            },
            kpis: {
                current_value: Math.round(finalVal * 100) / 100,
                current_invested: Math.round(invested * 100) / 100,
                total_return_amount: Math.round(pnl * 100) / 100,
                total_return_percent: Math.round(pnlPct * 100) / 100,
                cagr: Math.round(cagr * 100) / 100,
                win_rate: Math.round(winRate * 100) / 100,
                max_drawdown: {
                    max_drawdown_percent: Math.round(maxDdPct * 100) / 100,
                    drawdown_amount: Math.round(maxDdAmt * 100) / 100,
                    peak_date: maxDdPeakDate,
                    trough_date: maxDdTroughDate,
                    peak_value: Math.round(maxDdPeakVal * 100) / 100,
                    trough_value: Math.round(maxDdTroughVal * 100) / 100
                },
                max_drilldown_below_investment: {
                    was_ever_below: wasEverBelow,
                    max_deficit_percent: Math.round(maxDefPct * 100) / 100,
                    max_deficit_amount: Math.round(maxDefAmt * 100) / 100,
                    date: maxDefDate
                }
            }
        };

        return itemObj;
    }

    function assignColorsForCreatedSmallcases(strategies) {
        const usedColors = [];
        strategies.forEach(s => {
            if (!compareSmallcasesState.colorMap[s.id]) {
                const c = getUniqueComparisonColor(usedColors.map(col => ({ color: col })));
                compareSmallcasesState.colorMap[s.id] = c;
            }
            usedColors.push(compareSmallcasesState.colorMap[s.id]);
        });
    }

    function getCompareStrategiesSource() {
        if (Array.isArray(compareStrategiesCache) && compareStrategiesCache.length > 0) {
            return compareStrategiesCache;
        }
        return Array.isArray(strategiesCache) ? strategiesCache : [];
    }

    async function openCompareSmallcasesModal() {
        ensureModalsAttachedToBody();
        compareSmallcasesState.isMinimized = false;
        const dock = document.getElementById('mscCompareSmallcasesDock');
        if (dock) dock.style.display = 'none';

        const modal = document.getElementById('mscCompareSmallcasesModal');
        if (!modal) return;
        modal.style.display = 'flex';

        const hasFullRunsInMemory = getCompareStrategiesSource().some(s => Array.isArray(s.runs));
        if (!hasFullRunsInMemory) {
            const listEl = document.getElementById('mscStratCompSelectorList');
            if (listEl) {
                listEl.innerHTML = `<div style="grid-column: 1 / -1; text-align: center; padding: 18px; color: var(--text-secondary); font-size: 12.5px;">⏳ Loading smallcase run history for comparison...</div>`;
            }
            try {
                const resp = await safeFetchJson('/api/momentum-smallcases/strategies?scope=compare');
                if (resp && resp.success && Array.isArray(resp.strategies)) {
                    compareStrategiesCache = resp.strategies;
                }
            } catch (e) {
                console.error('Error loading compare smallcases data:', e);
                alertToast('Failed to load comparison data: ' + e.message, 'error');
            }
        }

        const allStrats = getCompareStrategiesSource();
        assignColorsForCreatedSmallcases(allStrats);

        const executedStrats = allStrats.filter(s => Array.isArray(s.runs) && s.runs.length > 0);
        const validIds = new Set(executedStrats.map(s => s.id));
        compareSmallcasesState.selectedIds = (compareSmallcasesState.selectedIds || []).filter(id => validIds.has(id));

        if (compareSmallcasesState.selectedIds.length === 0 && executedStrats.length > 0) {
            compareSmallcasesState.selectedIds = executedStrats.slice(0, 6).map(s => s.id);
        }

        renderCompareSmallcasesSelector();
        refreshCompareSmallcasesView();
    }

    function closeCompareSmallcasesModal() {
        compareSmallcasesState.isMinimized = false;
        const modal = document.getElementById('mscCompareSmallcasesModal');
        if (modal) modal.style.display = 'none';
        const dock = document.getElementById('mscCompareSmallcasesDock');
        if (dock) dock.style.display = 'none';
        if (compareSmallcasesState.chartInstance) {
            compareSmallcasesState.chartInstance.destroy();
            compareSmallcasesState.chartInstance = null;
        }
        window.__mscStratCompChart = null;
    }

    function minimizeCompareSmallcasesModal() {
        compareSmallcasesState.isMinimized = true;
        const modal = document.getElementById('mscCompareSmallcasesModal');
        if (modal) modal.style.display = 'none';
        const dock = document.getElementById('mscCompareSmallcasesDock');
        if (dock) dock.style.display = 'flex';
        const statusEl = document.getElementById('stratCompDockStatus');
        if (statusEl) {
            const cnt = (compareSmallcasesState.selectedIds || []).length;
            statusEl.innerText = `${cnt} Smallcase${cnt === 1 ? '' : 's'} compared (Click to expand)`;
        }
    }

    function restoreCompareSmallcasesModal() {
        compareSmallcasesState.isMinimized = false;
        const dock = document.getElementById('mscCompareSmallcasesDock');
        if (dock) dock.style.display = 'none';
        const modal = document.getElementById('mscCompareSmallcasesModal');
        if (modal) modal.style.display = 'flex';
        if (compareSmallcasesState.comparisonData) {
            setTimeout(() => {
                if (compareSmallcasesState.chartInstance) {
                    compareSmallcasesState.chartInstance.resize();
                } else {
                    refreshCompareSmallcasesView();
                }
            }, 50);
        }
    }

    function closeCompareSmallcasesDock() {
        compareSmallcasesState.isMinimized = false;
        const dock = document.getElementById('mscCompareSmallcasesDock');
        if (dock) dock.style.display = 'none';
    }

    function setCompareSmallcasesMetricMode(mode) {
        compareSmallcasesState.metricMode = mode === 'return_pct' ? 'return_pct' : 'value';
        const valBtn = document.getElementById('mscStratCompModeValueBtn');
        const pctBtn = document.getElementById('mscStratCompModePctBtn');
        const chartTitle = document.getElementById('mscStratCompChartTitle');
        if (valBtn && pctBtn) {
            const isPct = compareSmallcasesState.metricMode === 'return_pct';
            valBtn.style.background = isPct ? 'transparent' : '#6366f1';
            valBtn.style.color = isPct ? 'var(--text-secondary)' : '#fff';
            valBtn.style.fontWeight = isPct ? '600' : '700';
            pctBtn.style.background = isPct ? '#6366f1' : 'transparent';
            pctBtn.style.color = isPct ? '#fff' : 'var(--text-secondary)';
            pctBtn.style.fontWeight = isPct ? '700' : '600';
        }
        if (chartTitle) {
            chartTitle.innerText = compareSmallcasesState.metricMode === 'return_pct'
                ? 'Comparative Net Return Trajectory (%)'
                : 'Comparative Valuation Trajectory (₹)';
        }
        refreshCompareSmallcasesView();
    }

    function toggleCompareSmallcaseSelection(strategyId) {
        const idx = compareSmallcasesState.selectedIds.indexOf(strategyId);
        if (idx >= 0) {
            compareSmallcasesState.selectedIds.splice(idx, 1);
        } else {
            compareSmallcasesState.selectedIds.push(strategyId);
        }
        renderCompareSmallcasesSelector();
        refreshCompareSmallcasesView();
    }

    function selectAllCompareSmallcases() {
        const executed = getCompareStrategiesSource().filter(s => Array.isArray(s.runs) && s.runs.length > 0);
        compareSmallcasesState.selectedIds = executed.map(s => s.id);
        renderCompareSmallcasesSelector();
        refreshCompareSmallcasesView();
    }

    function clearCompareSmallcases() {
        compareSmallcasesState.selectedIds = [];
        renderCompareSmallcasesSelector();
        refreshCompareSmallcasesView();
    }

    function renderCompareSmallcasesSelector() {
        const listEl = document.getElementById('mscStratCompSelectorList');
        const countBadge = document.getElementById('mscStratCompCountBadge');
        if (!listEl) return;

        const allStrats = getCompareStrategiesSource();
        const selSet = new Set(compareSmallcasesState.selectedIds || []);

        if (countBadge) {
            countBadge.innerText = `${selSet.size} Selected`;
        }

        if (allStrats.length === 0) {
            listEl.innerHTML = `<div style="grid-column: 1 / -1; text-align: center; padding: 16px; color: var(--text-secondary); font-size: 12.5px;">No smallcases created yet. Create and run a smallcase first to compare.</div>`;
            return;
        }

        listEl.innerHTML = allStrats.map(s => {
            const runs = Array.isArray(s.runs) ? s.runs : [];
            const hasRuns = runs.length > 0;
            const isSelected = hasRuns && selSet.has(s.id);
            const color = compareSmallcasesState.colorMap[s.id] || '#3b82f6';
            const invested = Number(s.total_capital != null ? s.total_capital : (s.amount_to_invest || 0));
            const currVal = Number(s.current_portfolio_value != null ? s.current_portfolio_value : invested);
            const pnl = currVal - invested;
            const pnlPct = invested > 0 ? (pnl / invested) * 100 : 0;
            const pnlColor = pnl >= 0 ? '#10b981' : '#ef4444';
            const sign = pnl >= 0 ? '+' : '';
            const rebalCnt = runs.filter(r => r && r.run_type === 'REBALANCE').length;

            const borderStyle = isSelected ? `1.5px solid ${color}` : '1px solid var(--border-color)';
            const bgStyle = isSelected ? `${color}14` : 'var(--bg-subtle)';
            const opacityStyle = hasRuns ? '1' : '0.55';
            const cursorStyle = hasRuns ? 'pointer' : 'not-allowed';

            return `
                <label style="display: flex; align-items: flex-start; gap: 10px; padding: 10px 12px; border-radius: 8px; border: ${borderStyle}; background: ${bgStyle}; opacity: ${opacityStyle}; cursor: ${cursorStyle}; transition: all 0.15s ease; user-select: none;">
                    <input type="checkbox" ${isSelected ? 'checked' : ''} ${hasRuns ? '' : 'disabled'} onchange="toggleCompareSmallcaseSelection('${escapeHtml(s.id)}')" style="margin-top: 3px; accent-color: ${color}; cursor: ${cursorStyle}; width: 15px; height: 15px;">
                    <div style="flex: 1; min-width: 0;">
                        <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px;">
                            <span style="display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 700; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                                <span style="width: 9px; height: 9px; border-radius: 50%; background: ${hasRuns ? color : '#64748b'}; flex-shrink: 0;"></span>
                                <span style="overflow: hidden; text-overflow: ellipsis;">${escapeHtml(s.name)}</span>
                            </span>
                            ${hasRuns
                                ? `<span style="font-family: monospace; font-size: 11px; font-weight: 700; color: ${pnlColor}; flex-shrink: 0;">${sign}${pnlPct.toFixed(1)}%</span>`
                                : `<span style="font-size: 10px; padding: 1px 6px; border-radius: 4px; background: rgba(148, 163, 184, 0.2); color: #94a3b8; font-weight: 600;">DRAFT</span>`
                            }
                        </div>
                        <div style="font-size: 11px; color: var(--text-secondary); margin-top: 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                            ${escapeHtml(s.index_name || s.index_id)} &bull; Top ${s.no_of_stocks} / Exit &le; ${s.exit_regime_ranking}
                        </div>
                        <div style="font-size: 10.5px; color: var(--text-secondary); margin-top: 2px; font-family: monospace;">
                            ${hasRuns ? `₹${formatCurrency(currVal)} (Inv: ₹${formatCurrency(invested)}) &bull; ${rebalCnt} rebal` : `Start: ${formatDateDisplay(s.start_date)} • Run Init first`}
                        </div>
                    </div>
                </label>
            `;
        }).join('');
    }

    function refreshCompareSmallcasesView() {
        const emptyNotice = document.getElementById('mscStratCompChartEmptyNotice');
        const emptyText = document.getElementById('mscStratCompChartEmptyText');
        const dateRangeBadge = document.getElementById('mscStratCompChartDateRangeBadge');
        const legendEl = document.getElementById('mscStratCompLegendPills');
        const pillEl = document.getElementById('mscStratCompPillSelector');

        const selectedSet = new Set(compareSmallcasesState.selectedIds || []);
        const compareSource = getCompareStrategiesSource();
        const selectedStrats = compareSource.filter(s => selectedSet.has(s.id) && Array.isArray(s.runs) && s.runs.length > 0);

        if (selectedStrats.length === 0) {
            if (compareSmallcasesState.chartInstance) {
                compareSmallcasesState.chartInstance.destroy();
                compareSmallcasesState.chartInstance = null;
            }
            window.__mscStratCompChart = null;
            compareSmallcasesState.comparisonData = null;
            resetZoomUiControls('mscStratCompChartCanvas', 0);
            if (dateRangeBadge) dateRangeBadge.style.display = 'none';
            if (legendEl) legendEl.innerHTML = '';
            if (pillEl) pillEl.innerHTML = '';
            if (emptyNotice) emptyNotice.style.display = 'flex';
            if (emptyText) {
                const anyExecuted = compareSource.some(s => Array.isArray(s.runs) && s.runs.length > 0);
                emptyText.innerText = anyExecuted
                    ? 'Select one or more executed smallcases above to plot their existing calculated valuations.'
                    : 'No executed smallcases found yet. Run Init / Rebalance on a smallcase first to compare.';
            }
            renderComparisonLeaderboardRows('mscStratCompSummaryTbody', [], [], 'selectComparedSmallcaseKPI', 'window.__mscStratCompChart');
            return;
        }

        const results = selectedStrats.map(s => buildCreatedSmallcaseComparisonItem(s, compareSmallcasesState.colorMap[s.id] || '#3b82f6'));
        const summaryRows = results.map(r => {
            const kpis = r.kpis;
            const cfg = r.config;
            const maxDd = kpis.max_drawdown;
            const maxBelow = kpis.max_drilldown_below_investment;
            return {
                id: r.id,
                index_id: r.index_id,
                index_name: r.name,
                sublabel: r.sublabel,
                is_strategy: true,
                color: r.color,
                no_of_stocks: cfg.no_of_stocks,
                exit_regime_ranking: cfg.exit_regime_ranking,
                rebalance_day: cfg.rebalance_day,
                trim_existing: cfg.trim_existing,
                trading_days_per_month: cfg.trading_days_per_month,
                final_valuation: kpis.current_value,
                total_invested: kpis.current_invested,
                total_pnl: kpis.total_return_amount,
                total_pnl_percent: kpis.total_return_percent,
                cagr: kpis.cagr,
                max_drawdown_percent: maxDd.max_drawdown_percent,
                max_below_investment_percent: maxBelow.max_deficit_percent,
                win_rate: kpis.win_rate,
                rebalances_count: r.rebalances_count,
                total_buys: r.total_buys,
                total_sells: r.total_sells,
                total_trades: r.total_trades,
                unique_stocks_count: r.unique_stocks_count
            };
        });

        summaryRows.sort((a, b) => b.total_pnl_percent - a.total_pnl_percent);
        summaryRows.forEach((row, idx) => { row.rank = idx + 1; });

        const payload = {
            common: { amount_to_invest: results[0]?.kpis?.current_invested || 0, stepup_amount: 0 },
            results: results,
            summary: summaryRows
        };
        compareSmallcasesState.comparisonData = payload;

        if (emptyNotice) emptyNotice.style.display = 'none';

        compareSmallcasesState.chartInstance = renderComparisonLineChartWithConfig({
            canvasId: 'mscStratCompChartCanvas',
            tooltipId: 'mscStratCompChartCustomTooltip',
            dateRangeBadgeId: 'mscStratCompChartDateRangeBadge',
            legendContainerId: 'mscStratCompLegendPills',
            pillSelectorId: 'mscStratCompPillSelector',
            selectFnName: 'selectComparedSmallcaseKPI',
            selectPillPrefix: 'stratCompSelPill',
            prevChart: compareSmallcasesState.chartInstance,
            metricMode: compareSmallcasesState.metricMode,
            preserveStartDates: true,
            onSelectKpi: selectComparedSmallcaseKPI
        }, payload);
        window.__mscStratCompChart = compareSmallcasesState.chartInstance;

        renderComparisonLeaderboardRows(
            'mscStratCompSummaryTbody',
            summaryRows,
            results,
            'selectComparedSmallcaseKPI',
            'window.__mscStratCompChart'
        );

        // Auto-select Rank #1 in KPI showcase
        const bestId = summaryRows[0]?.id;
        const bestIdx = results.findIndex(r => r.id === bestId);
        selectComparedSmallcaseKPI(bestIdx >= 0 ? bestIdx : 0);
    }

    function selectComparedSmallcaseKPI(targetIdx) {
        if (!compareSmallcasesState.comparisonData || !compareSmallcasesState.comparisonData.results) return;
        populateComparisonKpiCardsWithConfig({
            titleId: 'mscStratCompActiveTitle',
            dotId: 'mscStratCompActiveDot',
            badgeId: 'mscStratCompActiveBadge',
            finalValId: 'stratCompKpiFinalVal',
            netPnlId: 'stratCompKpiNetPnl',
            cagrId: 'stratCompKpiCagr',
            winRateId: 'stratCompKpiWinRate',
            tradesCountId: 'stratCompKpiTradesCount',
            maxDdId: 'stratCompKpiMaxDd',
            maxDdDetailsId: 'stratCompKpiMaxDdDetails',
            belowInvId: 'stratCompKpiBelowInv',
            belowInvDetailsId: 'stratCompKpiBelowInvDetails',
            pillPrefix: 'stratCompSelPill',
            tbodyId: 'mscStratCompSummaryTbody'
        }, compareSmallcasesState.comparisonData.results, targetIdx, 0, compareSmallcasesState.chartInstance);
    }

    // =========================================================================
    // EXPOSE TO GLOBAL SCOPE
    // =========================================================================
    window.openCompareSmallcasesModal = openCompareSmallcasesModal;
    window.closeCompareSmallcasesModal = closeCompareSmallcasesModal;
    window.minimizeCompareSmallcasesModal = minimizeCompareSmallcasesModal;
    window.restoreCompareSmallcasesModal = restoreCompareSmallcasesModal;
    window.closeCompareSmallcasesDock = closeCompareSmallcasesDock;
    window.toggleCompareSmallcaseSelection = toggleCompareSmallcaseSelection;
    window.selectAllCompareSmallcases = selectAllCompareSmallcases;
    window.clearCompareSmallcases = clearCompareSmallcases;
    window.setCompareSmallcasesMetricMode = setCompareSmallcasesMetricMode;
    window.selectComparedSmallcaseKPI = selectComparedSmallcaseKPI;
    window.openIndexComparisonModal = openIndexComparisonModal;
    window.minimizeIndexComparisonModal = minimizeIndexComparisonModal;
    window.restoreIndexComparisonModal = restoreIndexComparisonModal;
    window.closeIndexComparisonModal = closeIndexComparisonModal;
    window.closeIndexComparisonDock = closeIndexComparisonDock;
    window.addComparisonIndexRow = addComparisonIndexRow;
    window.removeComparisonIndexRow = removeComparisonIndexRow;
    window.updateComparisonRowUniverse = updateComparisonRowUniverse;
    window.toggleMultiIndexPickerDropdown = toggleMultiIndexPickerDropdown;
    window.handleMultiIndexPickerSearch = handleMultiIndexPickerSearch;
    window.toggleComparisonRowIndex = toggleComparisonRowIndex;
    window.selectOnlyComparisonRowIndex = selectOnlyComparisonRowIndex;
    window.clearComparisonRowIndices = clearComparisonRowIndices;
    window.doneComparisonRowPicker = doneComparisonRowPicker;
    window.toggleStrategyMultiIndex = toggleStrategyMultiIndex;
    window.selectOnlyStrategyMultiIndex = selectOnlyStrategyMultiIndex;
    window.clearStrategyMultiIndexSelection = clearStrategyMultiIndexSelection;
    window.doneStrategyMultiIndexPicker = doneStrategyMultiIndexPicker;
    window.runIndexComparisonSimulation = runIndexComparisonSimulation;
    window.selectComparedIndexKPI = selectComparedIndexKPI;
    window.saveComparisonIndexRow = saveComparisonIndexRow;
    window.loadSelectedSavedComparisonResult = loadSelectedSavedComparisonResult;
    window.deleteSelectedSavedComparisonResult = deleteSelectedSavedComparisonResult;
    window.handleSavedComparisonSelectChange = handleSavedComparisonSelectChange;
    window.onComparisonConfigInputChanged = onComparisonConfigInputChanged;

    window.loadMomentumSmallcasesTab = loadMomentumSmallcasesTab;
    window.switchMomentumSubView = switchMomentumSubView;

    // Strategies
    window.loadStrategiesList = loadStrategiesList;
    window.filterStrategiesList = filterStrategiesList;
    window.openAddStrategyModal = openAddStrategyModal;
    window.closeAddStrategyModal = closeAddStrategyModal;
    window.submitCreateStrategy = submitCreateStrategy;
    window.openStrategyDetailView = openStrategyDetailView;
    window.selectTimelineRun = selectTimelineRun;
    window.runStrategyInit = runStrategyInit;
    window.openRunRebalanceModal = openRunRebalanceModal;
    window.closeRunRebalanceModal = closeRunRebalanceModal;
    window.confirmRunRebalance = confirmRunRebalance;
    window.openRunAllModal = openRunAllModal;
    window.closeRunAllModal = closeRunAllModal;
    window.confirmRunAllRebalances = confirmRunAllRebalances;
    window.openEditFormulaModal = openEditFormulaModal;
    window.closeEditFormulaModal = closeEditFormulaModal;
    window.saveEditedFormula = saveEditedFormula;
    window.toggleStrategyTrimExisting = toggleStrategyTrimExisting;
    window.toggleStrategyApplyTax = toggleStrategyApplyTax;
    window.openTaxLogsModal = openTaxLogsModal;
    window.closeTaxLogsModal = closeTaxLogsModal;
    window.switchTaxLogsTab = switchTaxLogsTab;
    window.openDeleteStrategyModal = openDeleteStrategyModal;
    window.promptDeleteCurrentStrategy = promptDeleteCurrentStrategy;
    window.checkStratDateAndIndexMatch = checkStratDateAndIndexMatch;
    window.downloadAllRankedStocksExcel = downloadAllRankedStocksExcel;

    // Consolidated Stocks
    window.openConsolidatedStocksModal = openConsolidatedStocksModal;
    window.closeConsolidatedStocksModal = closeConsolidatedStocksModal;
    window.filterConsolidatedTable = filterConsolidatedTable;
    window.handleConsolidatedSearch = handleConsolidatedSearch;

    // Activity Log Transactions
    window.toggleCapitalLogsAccordion = toggleCapitalLogsAccordion;
    window.retryLoadCapitalLogs = retryLoadCapitalLogs;
    window.openLogTransactionsModal = openLogTransactionsModal;
    window.closeLogTransactionsModal = closeLogTransactionsModal;
    window.changeLogTransactionsScope = changeLogTransactionsScope;
    window.handleLogTransactionsDateChange = handleLogTransactionsDateChange;
    window.clearLogTransactionsDateFilter = clearLogTransactionsDateFilter;
    window.filterLogTransactionsTable = filterLogTransactionsTable;
    window.handleLogTransactionsSearch = handleLogTransactionsSearch;

    // Chart Zoom Helpers
    window.mscZoomChart = mscZoomChart;
    window.mscResetChartZoom = mscResetChartZoom;

    // Performance Graph
    window.openPerformanceGraphModal = openPerformanceGraphModal;
    window.minimizePerformanceGraphModal = minimizePerformanceGraphModal;
    window.restorePerformanceGraphModal = restorePerformanceGraphModal;
    window.closePerformanceGraphModal = closePerformanceGraphModal;
    window.closePerformanceGraphDock = closePerformanceGraphDock;
    window.refreshPerformanceGraph = refreshPerformanceGraph;
    window.switchPgNegativeTableTab = switchPgNegativeTableTab;

    // Manual Indices
    window.openAddManualIndexModal = openAddManualIndexModal;
    window.openEditManualIndexModal = openEditManualIndexModal;
    window.closeMomentumFormModal = closeMomentumFormModal;
    window.saveManualIndex = saveManualIndex;
    window.openViewManualIndexModal = openViewManualIndexModal;
    window.closeMomentumViewModal = closeMomentumViewModal;
    window.editFromViewModal = editFromViewModal;
    window.copyViewRawStocks = copyViewRawStocks;
    window.openDeleteManualIndexModal = openDeleteManualIndexModal;
    window.closeMomentumDeleteModal = closeMomentumDeleteModal;
    window.confirmDeleteTarget = confirmDeleteTarget;
    window.confirmDeleteManualIndex = confirmDeleteTarget; // alias
    window.filterMomentumIndices = filterMomentumIndices;
    window.updateLiveStocksChipsPreview = updateLiveStocksChipsPreview;
    window.filterLiveStocksChipsPreview = filterLiveStocksChipsPreview;
    window.clearLiveStocksChipsSearch = clearLiveStocksChipsSearch;
    window.insertSampleStocksFormat = insertSampleStocksFormat;
    window.clearStocksInput = clearStocksInput;
    window.resolveStocksInput = resolveStocksInput;
})();
