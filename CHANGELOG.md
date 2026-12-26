# Changelog

All notable milestones and implemented capabilities of **Capital Desk** are documented in this file based on verified repository history. Dates reflect repository commit timestamps (`YYYY-MM-DD`).

---

## [Unreleased / Current] — December 2026

### Added
- **Isolated Daily Rebalance Popup Tracker (`2026-12-16`)**:
  - Added standalone `modules/momentum_smallcases/daily_rebalance.py` and `daily_rebalance.js` gated by kill switches (`DAILY_REBALANCE_ENABLED` / `MSC_DAILY_REBALANCE_ENABLED`) and backed by dedicated `momentum_smallcase_daily_runs` storage.
  - Added trading-day-only timeline tracking anchored to the latest monthly rebalance (or Init), Month Portfolio and Month Exit Stocks summary cards, `This Day` / `All Month Exits` ledger toggle, and month-only P&L + day-over-day metrics.
- **Wick RSI(14) Divergence (`2026-12-14`)**:
  - Added 4-type wick-based RSI(14) divergence (`reg_bull`, `reg_bear`, `hid_bull`, `hid_bear`) to the native chart (`indicators.py`) and Technical Screener (`trendlines` / `smart_scanners`).
- **Global Stock Search & Search UX (`2026-12-12`)**:
  - Added glassy sidebar `Search stocks` trigger (`Ctrl+K` / `Cmd+K`) with centered global stock search popup, keyboard navigation, and `search-box-enhancer.js` adding search icons and clear buttons across inputs.
  - Ordered Price Alerts with active alerts prioritized first, followed by descending timestamp.
- **NSE Direct Charting Engine (`2026-12-07`)**:
  - Added `modules/common/nse_charting.py` (`charting.nseindia.in`) with SQLite-cached symbol tokens (`nse_symbol_tokens`), Admin global market data source selector (`yahoo` / `nse` / `nse_charts`), and Watchlist NSE Chart engine toggle.
  - Added live search filter to Parsed Constituents in Add/Edit Manual Momentum Index modals.
- **Performance & Startup Optimizations (`2026-12-02`)**:
  - Deferred heavy library imports (`BeautifulSoup`, `openpyxl`) and switched seed/telemetry/holiday/corporate-action/results/shareholding loaders to lazy initialization on first request.
- **Saved Multi-Index Comparisons & Indian Equity Tax Engine (`2026-12-01`)**:
  - Added Save, Load, Delete, and canonical parameter lookup for Multi-Index Momentum Comparisons.
  - Added statutory Indian Equity Capital Gains Tax simulation (`equity_tax_calculator.py`, `equity_tax_slabs`) covering 2012, 2018 (31-Jan-2018 grandfathering), and July-2024 regimes, plus 2012–2016 NSE/BSE trading holiday backfills.
  - Preserved demerger spinoff/exited index constituents in `custom_tracked_stocks` (`EXITED_INDEX`).

### Changed & Fixed
- **Technical Screener & Layout Polish (`2026-12-12` – `2026-12-15`)**:
  - Improved responsive Technical Screener design, fixed premature container closure affecting left spacing across views, and surfaced real Gold & Silver update timestamps in Bullion cards.
- **T-1 Lookahead Guard (`2026-12-03`)**:
  - Strictly enforced `T-1` closing-price ranking and exact lookback modes in Momentum Smallcases, plus loading spinners for ranked Excel snapshot exports.

---

## November 2026 — Quantitative Backtesting, MongoDB Atlas & Institutional Feeds

### Added
- **Momentum Smallcases Full Engine (`2026-11-18` – `2026-11-27`)**:
  - Added asynchronous background job execution (`run-init`, `run-rebalance`, `run-all`) with polling to avoid Gunicorn/proxy gateway timeouts.
  - Added Strategy Withdrawal modal (`TO_WALLET` vs. `OUT_OF_WALLET`), Capital & Wallet Activity Logs, Consolidated Stocks History, Activity Transactions & Orders modal, Performance Graph modal with floating minimize dock (Peak, Max Drawdown, Max Below-Investment Capital), Multi-Index Momentum Comparison Engine, Compare Created Smallcases chart, and multi-sheet Ranked Stocks Excel export.
  - Added constituent entry/exit date interval tracking (`date_added`, `date_exited`) and Multi-Index Merged Unions.
- **MongoDB-Only Historical Stock Closing Prices (`2026-11-18` – `2026-11-25`)**:
  - Added `modules/stock_closing_prices/` with Yahoo `.NS`/`.BO` batch EOD sync (`2012-01-01` / `2013-01-01` baselines), duplicate detection/healing, monthly return calculation, Pattern 2 MongoDB `$filter` date-window projection, and Admin Stock Prices Telemetry modal.
- **Watchlist Benchmark Indices & Commodities (`2026-11-19`)**:
  - Added switchable official NSE Benchmark Indices explorer (`NIFTY 50` default) and live quotes for `TVC:GOLD`, `TVC:SILVER`, and `GIFTNIFTY`.
- **Production Gunicorn & Procfile (`2026-11-24`)**:
  - Added `gunicorn.conf.py` (120s worker timeout, `WEB_CONCURRENCY`, 4 threads) and `Procfile`.

---

## October – Mid-November 2026 — AI Research, Market Pulse, Mutual Funds & PWA

*(Implemented across progressive module additions registered in `app.py`)*

- **AI Research & Feeds**:
  - Added Gemini AI Prompt Manager (`modules/common/ai_prompt_manager.py`) and Gemini analysis pipelines for Earnings Concalls/Audio/PPTs/YouTube (`fundamentals_concalls`), Official NSE/BSE Exchange Feeds (`official_feeds`), and Institutional/Broker Research (`broker_research`).
- **Market Pulse & Screeners**:
  - Added Insights Hub (`FII/DII`, `LiveChennai Bullion`, `Tickertape MMI`, `16 Technical Signals`, `Google News RSS`), 97-scanner `Technical Screener`, `Chartink` live scanner importer, `Quarterly Results` (with Safe Python AST screener), `Market Transactions` (Block/Bulk/Insider PIT/Promoter Buying + AST screener), 16-sector `RRG Sector Rotation`, 4-tier `Industries Overview`, XBRL `Shareholding Patterns` (+ AST screener), `Peoples` (Superstar Ace/FII/DII investors), `IPO GMP Tracker`, `Corporate Actions`, and `Upcoming Events`.
- **Wealth & Planning Modules**:
  - Added FIFO `Smallcase Baskets` with Equal-Weight Bulk Calculator, `Mutual Funds` (AMFI/mfapi.in/AMC disclosures + Missed-SIP Batch Catch-Up), 9 interactive `Plan Calculators`, `Stock Notes` unified trade journal, and cloud-synced `Chart Drawings`.
- **PWA, Push & Admin Governance**:
  - Added installable PWA (`manifest.json`, `sw.js`, `offline.html`), dual-engine `VAPID WebPush + Firebase FCM v1` notifications with 882px Pillow PNG cards, role-aware `Portfolio` vs. `Paperfolio` adaptation, Outbound External API Logger, and `/admin` Control Portal.

---

## [1.0.0] — `2026-09-28` — Initial Launch & Capital Desk Rebrand

### Added
- Initial Stock Watchlist & Portfolio Flask application with JSON backup/restore (`4ecd2e8`) and `SETUP_GUIDE.txt` (`a4e670d`).
- Rebranded to **Capital Desk** with custom logo, Dark/Light theme toggle, Privacy/Settings dropdown, real-time quote optimization, and holding details modal (`61655d2`, `9cb70cf`, `68326af`).
- Added dual charting capabilities: In-house Lightweight Charts modal (`5m`–`1M`, drawing tools, MACD sub-pane, kinetic axis controls) and TradingView Advanced Chart (`/tv-chart`) (`e0a1990`, `faa1a93`, `c3a6237`).
- Added initial `gunicorn` and `requests` deployment support (`4f82c34`).
