# Capital Desk — Market Intelligence & Wealth Analytics Platform

Capital Desk is a full-stack Indian equity research, portfolio and paper-trading ledger, quantitative smallcase backtesting, and market intelligence platform built with Flask, modular JavaScript/CSS views, an installable Progressive Web App (PWA), Gemini AI document synthesis, and hybrid MongoDB Atlas / SQLite / JSON persistence.

---

## Key Highlights

- **Role-Aware Workspace (`Portfolio` vs. `Paperfolio`)**: Administrators operate in full `Portfolio` mode with access to the `/admin` Control Portal and data sync engines. Standard registered users automatically operate in `Paperfolio` mode (adapted seamlessly across server templates and the client DOM) with full analytical access.
- **Wealth, Watchlists & Analytics**: Multi-watchlist tracking, `.txt` bulk import/export, 10 official NSE benchmark indices with rebalance audits, sticky Upcoming Events radar (Results, Concalls, AGMs), weighted-average cost Portfolios/Paperfolios, Short-Term vs. Long-Term classification, realized P&L ledger, Privacy Mode masking, Excel/CSV exports, and Market-Cap / Sector / Top-N Concentration Analyser.
- **Smallcases & Quantitative Momentum Engine**: FIFO Smallcase baskets with calendar-day XIRR and Equal-Weight Bulk Calculator; Momentum Smallcases backtester supporting custom & multi-index unions, strict `T-1` pricing, horizontal execution timelines, isolated Daily Rebalance popup tracker, withdrawals, multi-index comparator, Excel snapshot exports, and a statutory **Indian Equity Capital Gains Tax Engine** (`2012-04-01`, `2018-04-01` with 31-Jan-2018 FMV grandfathering, and `2024-07-23` regimes + 8-year loss carry-forward).
- **Multi-Engine Technical Charting & Screeners**: In-house Lightweight Charts modal (`5m`–`1M` intervals, `1mo`–`max` ranges), TradingView synchronized popup (`/tv-chart`), and NSE Direct Charting (`charting.nseindia.in`); `IWRider 2.0`, `CDRider`, `ST Trigger`, `BS Donchian`, `Gann 2-Day`, `Natural No.`, `RSI Divergence`, and `MACD`; **16 cloud-synced drawing tools**; live 5-level NSE `Market Depth`; unified `Stock Notes` journal; **97 Technical Scanners**; and **Chartink** live screener import.
- **Fundamental Analysis & Gemini AI Suite**: Screener.in / Yahoo Finance statements with expandable schedules and 3-year PIT/Bulk/Block/SAST trades; Gemini AI summarization for earnings concall PDFs, audio recordings, PPT decks, and YouTube videos (plus high-DPI PNG share cards); 90-day NSE/BSE **Official Feeds** with 13-pattern noise filtering & AI summaries; **Broker Research** aggregator (Trendlyne, Screener, HDFC Securities, SBI Securities, ICICI Direct); and multi-source News.
- **Market Pulse, Mutual Funds & Planning Tools**: Insights Hub (FII/DII flows, Bullion tracker, Tickertape Market Mood Index, 16 technical setups), Quarterly Results + Safe Python AST screener, Block/Bulk/Insider Transactions + AST screener, 16-sector RRG Sector Rotation & Economic Cycle Clock, 4-tier SEBI/NSE Industries Overview, XBRL Shareholding Patterns, Superstar Investors (`Peoples`), IPO GMP consensus tracker, Corporate Actions, AMFI/AMC Mutual Funds with missed-SIP batch catch-up, and **9 interactive Plan Calculators**.
- **Dual-Engine Push & PWA**: Installable offline-ready PWA (`/sw.js`, `/offline`) with RFC 8292 VAPID WebPush, Firebase Cloud Messaging (FCM v1), and automated 882px Pillow PNG notification cards.

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Backend** | Python 3.8+, Flask (`>=3.0.0`), Jinja2 (`ChoiceLoader`), Gunicorn (`>=21.2.0`), `openpyxl`, `Pillow`, `cryptography` |
| **Frontend** | Vanilla ES6 Modules, Single-Page `AppRouter`, Lightweight Charts, TradingView `tv.js`, Chart.js + Zoom, HTML5 Canvas, PWA Service Workers |
| **Data Scraping & Feeds** | `requests`, `curl_cffi`, `beautifulsoup4`, `youtube-transcript-api` |
| **AI & Notifications** | Google Gemini REST & Files API, `pywebpush`, `py-vapid`, `firebase-admin` |
| **Persistence** | MongoDB Atlas (`pymongo`, `dnspython`), SQLite (`capital_desk.db`, `bullion.db`, `mmi_history.db`, `chartink_screeners.db`, `peoples.db`), Atomic Local JSON |

---

## Quickstart (Local Development)

### 1. Prerequisites
- **Python 3.8+** (on Windows, ensure **Add Python to PATH** is checked).
- **Git** (optional if cloning via CLI).

### 2. Clone & Install Dependencies
```powershell
git clone <your-repository-url>
cd Capital-Desk
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements.txt
```
*(On macOS/Linux, activate with `source venv/bin/activate`.)*

### 3. Configure Environment Variables
Copy `.env.example` to `.env` in the repository root and set your secrets:
```env
GEMINI_API_KEY=your_gemini_api_key_here
PORT=5000
SECRET_KEY=your_secret_key_here
# Optional: connect MongoDB Atlas (falls back to SQLite + local JSON when omitted)
# MONGO_URI=mongodb+srv://...
```
See [docs/deployment.md](docs/deployment.md) for all 18+ optional environment variables (Firebase FCM, VAPID keys, News API keys, custom persistent data directory).

### 4. Run the Application
- **Windows (Quick Launcher)**: Double-click `run.bat` or run:
  ```powershell
  .\venv\Scripts\python.exe app.py
  ```
- **macOS / Linux**:
  ```bash
  python3 app.py
  ```
- **Production (Gunicorn)**:
  ```bash
  gunicorn --config gunicorn.conf.py app:app
  ```

Open **`http://127.0.0.1:5000`** in your browser.
- On first startup, `ensure_default_admin()` seeds a default `admin` account (with example configuration templated from `users.example.json`, `portfolios.example.json`, and `watchlists.example.json`) if no user database exists.
- See [SETUP_GUIDE.txt](SETUP_GUIDE.txt) for legacy quick-restore instructions using local JSON backups.

---

## Repository Structure

```text
├── app.py                     # Flask entrypoint, Jinja ChoiceLoader & 35 registered blueprints
├── db_store.py                # Hybrid MongoDB Atlas + SQLite + JSON persistence layer
├── gunicorn.conf.py           # Production Gunicorn config (120s timeout, workers/threads)
├── Procfile                   # Cloud process definition (`web: gunicorn ...`)
├── requirements.txt           # Python package dependencies
├── run.bat                    # Windows one-click setup & launch script
├── .env.example               # Safe environment template
├── README.md                  # Project overview & quickstart
├── CHANGELOG.md               # Project version & milestone history
├── CONTRIBUTING.md            # Developer workflow & architecture conventions
├── modules/                   # 35 feature blueprints + common utilities
│   ├── app_config.py          # .env loader & app settings helper
│   ├── common/                # Auth, paths, market fetcher, indicators, AI prompts, API logger
│   ├── admin/ & auth_admin/   # Login/Register, User Governance & Admin Control Portal
│   ├── watchlist/ & portfolio/# Core Watchlists & Portfolio/Paperfolio ledger
│   ├── analytics/ & insights/ # Concentration Analyser, FII/DII, MMI, Bullion, Technicals
│   ├── smallcases/            # FIFO thematic baskets & Equal-Weight calculator
│   ├── momentum_smallcases/   # Quant backtester, Daily Rebalance, Comparator & Equity Tax
│   ├── fundamentals*/         # Screener/Yahoo fundamentals & Gemini AI Concalls/PPT/YT
│   ├── official_feeds/        # NSE/BSE filings + noise filter + Gemini AI summaries
│   ├── broker_research/ & news/# Multi-broker PDF aggregator & cascading news engine
│   ├── technical_screener/ & chartink/ # 97 in-house scanners & Chartink runner
│   ├── market_data/ & market_depth/    # Search, batched quotes, OHLCV & 5-level book
│   ├── drawings/ & stock_notes/        # Cloud chart annotations & stock research journal
│   ├── mutual_funds/ & plan_calculator/# AMFI/AMC MF tracker & 9 financial calculators
│   ├── alerts/ & notifications/        # Price alerts, VAPID/FCM push & Pillow PNG cards
│   └── ...                    # IPOs, Corporate Actions, Events, Results, Deals, Sector, Industries, Shareholding, Peoples, Indices, Holidays, Closing Prices
├── templates/                 # Base shell (index.html), sidebar/header, modals & standalone pages
├── static/                    # Shared CSS, SPA router/core JS, PWA manifest & service workers
├── scripts/                   # Historical EOD backfill, SQLite->Mongo sync & verification scripts
├── app_data/                  # Runtime caches, SQLite module DBs & API logs (gitignored)
├── user_data/                 # Local user JSONs, login logs & capital_desk.db (gitignored)
└── docs/                      # Complete technical & end-user documentation suite
    ├── architecture.md        # System architecture, request flows & module map
    ├── api.md                 # Complete HTTP & JSON API reference
    ├── database.md            # Hybrid ERD, MongoDB collections & SQLite schemas
    ├── deployment.md          # Production server setup, env vars & operations runbook
    ├── adr/                   # Architecture Decision Records (ADRs)
    └── user-guide/            # Plain-language End-User Manuals & FAQs
```

---

## Documentation Directory

| Audience | Document | Description |
| :--- | :--- | :--- |
| **Developers / Architects** | [Architecture Guide](docs/architecture.md) | System diagrams, 35-blueprint breakdown, SPA router, and data flows |
| **Developers / Integrators** | [API Reference](docs/api.md) | All REST endpoints, page routes, auth guards, and payload shapes |
| **Data / Backend Engineers** | [Database & Schema Guide](docs/database.md) | Hybrid persistence model, ERD, MongoDB collections, and SQLite tables |
| **DevOps / Admins** | [Deployment & Runbook](docs/deployment.md) | Gunicorn setup, environment variables, Firebase/VAPID, MongoDB & recovery |
| **Architecture Reviewers** | [ADR Index](docs/adr/README.md) | Key technical decisions and trade-offs (`docs/adr/0001`–`0006`) |
| **Contributors** | [Contributing Guide](CONTRIBUTING.md) | Local workflow, module creation checklist, security & coding rules |
| **End Users** | [End-User Guide](docs/user-guide/README.md) | Task-based manuals for every workspace feature plus FAQs |
| **All Stakeholders** | [Changelog](CHANGELOG.md) | Chronological milestone history from initial launch to current release |
