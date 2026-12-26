# System Architecture — Capital Desk

Capital Desk is structured as a modular **Flask Monolith with a Single-Page Application (SPA) Shell and Progressive Web App (PWA)** layer. Business domains are isolated into **35 Flask blueprints** under `modules/`, supported by shared platform infrastructure (`modules/common/`, `db_store.py`) and hybrid cloud/local storage.

---

## 1. High-Level System Context

```mermaid
flowchart TB
    subgraph Clients["1. User Channels & Clients"]
        Web["Desktop & Mobile Web SPA\n(templates/index.html + AppRouter)"]
        PWA["Installable Mobile/Desktop PWA\n(sw.js + manifest.json + /offline)"]
        PushClient["Push Client\n(VAPID WebPush + FCM SW)"]
    end

    subgraph AppServer["2. Flask Application Server (app.py + 35 Blueprints)"]
        Auth["Auth & Role Engine\n(@login_required, @admin_required,\nPortfolio vs Paperfolio Context)"]
        Core["Wealth & Quant\nWatchlists, Portfolios, Analytics,\nSmallcases, Momentum, Mutual Funds"]
        Tech["Charting & Screeners\nMarket Data, Depth, Drawings,\n97 Technical Scanners, Chartink"]
        AI["Research & Intelligence\nFundamentals, Concall AI, Feeds AI,\nBroker Research AI, News, Insights"]
        Pulse["Market Pulse & Governance\nResults, Deals, Sector, Industries,\nShareholding, Peoples, IPO, Admin"]
        Notify["Alerts & Notification Engine\nPrice Alerts, RFC 8292 WebPush,\nFirebase FCM v1, Pillow 882px PNGs"]
    end

    subgraph External["3. External Data & AI Ecosystem"]
        MarketAPIs["NSE India, BSE India, Yahoo Finance,\nTradingView Scanner, Screener.in,\nAMFI, mfapi.in, Groww"]
        PulseAPIs["Trendlyne, InvestorGain, IPOWatch,\nIPOJi, Tickertape MMI, LiveChennai,\nGoodreturns, Chartink, News RSS"]
        Gemini["Google Gemini API + Files API\nYouTubeTranscriptApi"]
        PushSvc["Firebase Cloud Messaging\n& Browser Push Services"]
    end

    subgraph Storage["4. Hybrid Persistence Layer (db_store.py)"]
        Mongo["MongoDB Atlas (capital_desk)\n31+ Collections incl. EOD Prices"]
        SQLite["SQLite Databases\ncapital_desk.db, peoples.db,\nbullion.db, mmi_history.db, chartink"]
        JSON["Local Atomic JSON & Seed Files\nuser_data/, app_data/"]
    end

    Web <--> Auth
    PWA <--> Auth
    PushClient <--> Notify
    Auth --> Core & Tech & AI & Pulse & Notify
    Core & Tech & AI & Pulse --> MarketAPIs & PulseAPIs
    AI --> Gemini
    Notify --> PushSvc
    Core & Tech & AI & Pulse & Notify <--> Mongo & SQLite & JSON
```

---

## 2. Application Boot & SPA Shell Architecture

### Server Entry (`app.py`)
1. **Environment Loading**: `modules/app_config.py` loads key/value pairs from `.env` before initializing blueprints.
2. **Outbound HTTP Telemetry**: `install_external_api_logger(app)` instruments `requests.Session.request`, `curl_cffi.requests.session.Session.request`, `urllib.request.urlopen`, and `ThreadPoolExecutor.submit` (skipping loopback traffic) to record external call traces to `app_data/external_api_logs/` and `app_data/external_api_logs.json`.
3. **Jinja Multi-Root Template Loader**: `jinja2.ChoiceLoader` searches `templates/`, `modules/`, `modules/admin/`, `modules/fundamentals/`, and the project root so every module can co-locate its HTML partials alongside its Python routes.
4. **Blueprint Registration & Lazy Seeding**: Registers all 35 blueprints (`app.py:124–158`), initializes default admin accounts via `ensure_default_admin`, and serves module static JS/CSS cleanly via `/modules/<path:filename>` while returning `403` for `.py`, `.pyc`, `.db`, `.env`, and `.json` files.
5. **SPA Viewport Routing**: Main page routes (`/`, `/watchlists`, `/portfolios`, `/analytics`, `/insights`, `/momentum-smallcases`, `/smallcase-baskets`, `/smallcases`, `/quarterly-results`, `/transactions`, `/sector-rotation`, `/industries-overview`, `/technical-screener`, `/chartink`) render `templates/index.html` with `initial_tab`, while `static/js/core/router.js` (`AppRouter` + `switchTab()`) manages History API transitions without full page reloads.

### Role-Aware `Portfolio` vs. `Paperfolio` Pipeline
- **Server-Side (`inject_user_context` in `app.py`)**: Checks the logged-in user's admin status (`is_admin` or `role == "admin"`) and injects `portfolio_label` (`"Portfolio"` vs `"Paperfolio"`), `portfolios_label`, refresh intervals, and `market_data_source` into templates.
- **Client-Side (`static/js/core/app-core.js`)**: When `!window.IS_ADMIN`, `applyPaperfolioText()` and `initPaperfolioObserver()` run a `TreeWalker` + `MutationObserver` across dynamic DOM text, attributes (`title`, `aria-label`, `placeholder`), `<option>` nodes, `document.title`, and alert/confirm dialogs so all standard users consistently see `Paperfolio` wording across shared templates and modals.

---

## 3. Functional Layer Breakdown (35 Blueprints + Common Utilities)

| Layer | Modules / Blueprints | Primary Responsibility |
| :--- | :--- | :--- |
| **Core Shared (`modules/common/`)** | `app_config`, `auth_utils`, `data_paths`, `external_api_logger`, `html_utils`, `indicators`, `ist_datetime`, `market_fetcher`, `nse_charting`, `system_settings`, `ai_prompt_manager`, `custom_queries_routes` (`custom_queries_bp`) | Shared auth decorators, IST market-hours clock, multi-source quote/OHLCV fetchers, technical indicator library, Gemini prompt studio, AST query persistence, and HTTP telemetry. |
| **Auth & Admin** | `auth_admin` (`auth_admin_bp`), `admin` (templates) | Cookie session auth, user lifecycle governance, 10-dataset sync panel, AI prompt verification, MongoDB URI & ZIP backup manager. |
| **Wealth & Quant** | `watchlist`, `portfolio`, `analytics`, `smallcases`, `momentum_smallcases`, `mutual_funds` | Multi-watchlist, Portfolio/Paperfolio FIFO/weighted-average accounting, Concentration Analyser, Smallcase baskets, Momentum backtester + Daily Rebalance + Indian Equity Tax Engine, AMFI/AMC Mutual Funds. |
| **Charting & Screeners** | `market_data`, `market_depth`, `stock_closing_prices`, `drawings`, `technical_screener`, `chartink` | Symbol search, batched live quotes, multi-engine charts, 5-level NSE order book, Mongo EOD history, 16 cloud drawings, 97 technical scanners, Chartink live scan import. |
| **AI & Fundamentals** | `fundamentals`, `fundamentals_concalls`, `official_feeds`, `broker_research`, `news`, `insights` | Screener/Yahoo financials, Gemini AI for concalls/audio/PPT/YouTube, filtered NSE/BSE filings, multi-broker PDF aggregation, cascading news, Insights hub (MMI, FII/DII, Bullion, signals). |
| **Market Pulse & Events** | `ipo_tracker`, `corporate_actions`, `upcoming_events`, `quarterly_results`, `transactions`, `sector_rotation`, `industries_overview`, `shareholding`, `peoples`, `index_stocks`, `trading_holidays` | Multi-source IPO GMP, 5 corporate action types, NSE event radar, earnings & deals with AST screeners, 16-sector RRG, 4-tier industries, XBRL shareholding, superstar investors, 10 NSE indices, 2012–2026 holidays. |
| **Tools, Notes & Alerts** | `plan_calculator`, `stock_notes`, `alerts`, `notifications` | 9 financial calculators, unified stock research journal, live price alert triggers, VAPID WebPush + FCM v1 + Pillow 882px notification cards. |

---

## 4. Key Data Flows

### 4.1 Multi-Engine Market Data & Technical Chart Flow

```mermaid
sequenceDiagram
    actor User
    participant ChartJS as In-House Chart Modal / Watchlist
    participant MarketAPI as /api/chart_history (market_data_bp)
    participant Settings as system_settings (market_data_source)
    participant NSE as charting.nseindia.in (nse_charting.py)
    participant Yahoo as query1/query2.finance.yahoo.com
    participant Ind as indicators.py

    User->>ChartJS: Select symbol, interval (5m..1M) & range (1mo..max)
    ChartJS->>MarketAPI: GET /api/chart_history?symbol=...&indicators=...
    MarketAPI->>Settings: Read active data source (yahoo | nse | nse_charts)
    alt source is nse or nse_charts
        MarketAPI->>NSE: Resolve scripcode (SQLite nse_symbol_tokens + 24h RAM) & fetch OHLCV
        alt NSE fails or non-NSE ticker
            MarketAPI->>Yahoo: Automatic fallback fetch
        end
    else source is yahoo
        MarketAPI->>Yahoo: Fetch OHLCV bars (+ GIFTNIFTY/TVC remapping)
    end
    MarketAPI->>Ind: calculate_indicators() (IWRider, CDRider, ST Trigger, RSI Div, MACD, etc.)
    Ind-->>MarketAPI: Overlays, markers & sub-pane series
    MarketAPI-->>ChartJS: 5s-cached JSON (candles, volume, indicators)
    ChartJS->>User: Render Lightweight Charts + load cloud drawings (/api/drawings)
```

### 4.2 Quantitative Momentum Backtesting & Daily Rebalance Isolation

```mermaid
flowchart LR
    Idx["Index Universe\n(Official Nifty / Manual Custom / Multi-Index Union)"] --> Warm["Pre-warm MongoDB stock_closing_prices\n(Pattern 2 $filter date-window projection)"]
    Warm --> Calc["Momentum Calculator (T-1 strict close)\n+ Holiday Auto-Advance (trading_holidays)"]
    Calc --> Async["Async Background Job (/jobs/<job_id>)\nRun Init / Next Rebalance / Rebalance All"]
    Async --> Runs["Persisted Runs & Ranked Snapshots\n(momentum_smallcase_runs / ranked_snapshots)"]
    Runs --> Tax["April FY FIFO Equity Tax Engine\n(2012 / 2018 Grandfathered / 2024 Slabs + 8Y Loss Carry)"]
    Runs -.->|Anchors on latest monthly run| Daily["Isolated Daily Rebalance Tracker\n(momentum_smallcase_daily_runs)\nKill-switched via DAILY_REBALANCE_ENABLED"]
    Daily -.->|Cleared automatically on Init / Rebalance / Delete| Runs
```

### 4.3 Gemini AI Document Analysis Pipeline
1. **Concalls / Audio / PPT / YouTube (`fundamentals_concalls`)**: Validates `GEMINI_API_KEY`, formats customizable prompt via `ai_prompt_manager.format_prompt()`, checks 24-hour SHA256 cache (`prompt + URL + metadata`), extracts YouTube captions (`YouTubeTranscriptApi`) or downloads binary attachments (`<= 20 MB` inline `inline_data`, `> 20 MB` uploaded via Gemini Files API), and iterates through `GEMINI_MODELS` fallback list (`gemini-3-flash-preview`, `gemini-flash-lite-latest`, `gemini-3.1-flash-lite-preview`, `gemini-flash-latest`).
2. **Official Exchange Filings (`official_feeds_ai.py`)**: Enforces HTTPS and exchange domain whitelist (`nseindia.com`, `nsearchives.nseindia.com`, `bseindia.com`, `api.bseindia.com`), caps downloads at `12 MB` and extracted text at `30,000` chars, caches for 6 hours, and outputs `<= 700`-character factual filing summaries.
3. **Broker Research (`broker_research_ai.py`)**: Validates PDFs from admin-allowed domains over a 36-month window, summarizes via Gemini (24h cache), and falls back to structured deterministic summarization if Gemini is unavailable.

### 4.4 Dual-Engine Push Notification Delivery
- Clients initialize via `/api/notifications/config`, register `/sw.js`, and subscribe via `/api/notifications/subscribe` storing either RFC 8292 WebPush endpoints (`endpoint` + `p256dh` + `auth`) or FCM tokens in MongoDB `push_subscriptions`.
- When triggered manually by Admin or automatically upon quarterly results sync, `fcm_service.py` dispatches payloads through `pywebpush` (EC P-256 VAPID keys) and/or `firebase_admin.messaging` (multicast chunks of 500), automatically pruning `404`/`410`/`403` stale endpoints and logging outcomes to `notification_history`.

---

## 5. Related Architecture Decision Records
- [ADR-0001: Hybrid MongoDB Atlas, SQLite, and Atomic JSON Persistence](adr/0001-hybrid-mongodb-sqlite-json-persistence.md)
- [ADR-0002: Modular Flask Blueprints with SPA Shell and Jinja ChoiceLoader](adr/0002-modular-flask-blueprints-and-spa-shell.md)
- [ADR-0003: Role-Aware Portfolio vs. Paperfolio Mode](adr/0003-role-aware-portfolio-vs-paperfolio-mode.md)
- [ADR-0004: Dual-Engine Push Notifications and PWA Caching](adr/0004-dual-engine-push-notifications-and-pwa.md)
- [ADR-0005: Multi-Source Market Data Fallbacks and AI Prompt Caching](adr/0005-multi-source-market-data-and-ai-caching.md)
- [ADR-0006: Isolated Daily Rebalance Engine and MongoDB-Only EOD Prices](adr/0006-isolated-daily-rebalance-and-mongo-closing-prices.md)
