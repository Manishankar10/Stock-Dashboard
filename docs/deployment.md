# Deployment, Configuration & Operations Runbook

This guide covers environment configuration, local and production deployment, cloud service integration (MongoDB Atlas, Google Gemini, Firebase FCM / WebPush), and day-to-day operational recovery for **Capital Desk**.

---

## 1. Environment Variables Reference

`modules/app_config.py` automatically loads variables from a root `.env` file (`LOCAL_ENV_FILE`) at startup, giving precedence to process environment variables already set on the host.

### Core Application & Storage

| Variable | Default / Required | Description |
| :--- | :--- | :--- |
| `SECRET_KEY` | Fallback string in `app.py` (set strong secret in prod) | Signs Flask HTTP-only session cookies (`1`-day sliding session). |
| `PORT` | `5000` | HTTP port bound by `app.py` when run directly. |
| `MONGO_URI` / `MONGODB_URI` | Unset (SQLite + JSON fallback) | MongoDB Atlas connection string targeting database `capital_desk`. **Required for `stock_closing_prices` EOD backtests.** |
| `PERSISTENT_DATA_DIR` | `.` (project root) | Base directory hosting `app_data/`, `user_data/`, and `app_data/drawings/`. Set to a mounted persistent disk in cloud hosting. |
| `WEB_CONCURRENCY` | `2` | Gunicorn worker count read by `gunicorn.conf.py`. |

### AI, Market Feeds & Feature Flags

| Variable | Default / Required | Description |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | Empty (disables AI summaries) | Google Gemini API key powering Concall/Audio/PPT/YouTube summaries, Official Feeds summaries, Broker Research summaries, and Admin AI Prompt verification. |
| `OFFICIAL_FEEDS_GEMINI_MODEL` | `gemini-3.1-flash-lite` | Optional model override used by `summarize_official_concall` in `official_feeds_ai.py`. |
| `IPO_TRACKER_FEED_URL` | Optional override | Custom feed URL override for `ipo_tracker_provider.py`. |
| `IPO_TRACKER_CACHE_SECONDS` | `300` (5 min) | TTL cache duration for live IPO GMP scrapes. |
| `ALPHAVANTAGE_API_KEY` | Optional | Alpha Vantage `NEWS_SENTIMENT` API key (also configurable per environment or in `api_settings.json`). |
| `FINNHUB_API_KEY` | Optional | Finnhub `/company-news` API key. |
| `NEWSAPI_KEY` | Optional | NewsAPI.org `/v2/everything` API key. |

### Push Notifications (VAPID WebPush & Firebase FCM v1)

| Variable | Description |
| :--- | :--- |
| `FIREBASE_VAPID_PUBLIC_KEY` | EC P-256 VAPID public key (can also be auto-generated in 1 click from `/admin` -> Notifications). |
| `FIREBASE_VAPID_PRIVATE_KEY` | EC P-256 VAPID private key matching the public key. |
| `FIREBASE_PROJECT_ID` | Firebase project ID for client SDK & FCM v1 messaging. |
| `FIREBASE_MESSAGING_SENDER_ID` | Firebase Cloud Messaging Sender ID. |
| `FIREBASE_API_KEY` | Firebase Web API key (`AIzaSy...`). |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Raw JSON string of the Firebase Admin service account (for stateless cloud env vars). |
| `FIREBASE_SERVICE_ACCOUNT_PATH` | File path to service account JSON (falls back to `app_data/firebase_service_account.json`). |

> **Kill Switches (Code-level)**: `modules/momentum_smallcases/daily_rebalance.py` defines `DAILY_REBALANCE_ENABLED = True` to isolate or instantly disable the Daily Rebalance popup tracker without affecting monthly rebalances, tax lots, or capital ledgers.

---

## 2. Runtime & Production Server Setup

### Production Configuration (`Procfile` & `gunicorn.conf.py`)
```procfile
web: gunicorn --config gunicorn.conf.py app:app
```
`gunicorn.conf.py` sets:
- `timeout = 120` seconds (prevents 30s gateway timeouts during multi-year momentum backtests).
- `workers = int(os.environ.get("WEB_CONCURRENCY", 2))` and `threads = 4`.
- `keepalive = 5`, `max_requests = 1000`, `max_requests_jitter = 100` (mitigates memory growth over long sessions).

### Local Launch (Windows / macOS / Linux)
- **Windows**: Double-click `run.bat` (verifies Python, checks `requirements.txt`, starts `python app.py` on `http://127.0.0.1:5000`).
- **Linux / macOS**:
  ```bash
  python3 -m venv venv
  source venv/bin/activate
  pip install -r requirements.txt
  python3 app.py
  ```

---

## 3. Initial Setup & Operations Runbook

### 3.1 First-Boot Checklist
1. **Sign In & Secure Admin**: Log in with the default admin seeded by `ensure_default_admin()`, navigate to `/admin` -> **User Accounts**, and change default passwords immediately.
2. **Connect MongoDB Atlas**: Either set `MONGO_URI` in `.env` before boot, or open `/admin` -> **System Info & MongoDB** and use **Save & Hot-Swap URI** (`POST /api/admin/mongodb/save_uri`) to validate connectivity and persist to `.env`.
3. **Bootstrap Market Reference Datasets (`/admin` -> System Settings)**:
   - Sync **Trading Holidays** (2012–2026 official NSE/BSE calendar).
   - Sync **Benchmark Indices** (10 official NSE indices + constituent intervals).
   - Sync **Stock Closing Prices** (`2012-01-01` or `2013-01-01` baseline) — required before running Momentum Smallcases or Multi-Index Comparisons.
   - Trigger initial syncs for **Industries Overview**, **Shareholding**, **Corporate Actions**, **IPOs**, **Quarterly Results**, **Transactions**, and **Peoples**.
4. **Configure Push Notifications (`/admin` -> Notifications)**:
   - Click **Generate VAPID Keys** (`POST /api/admin/notifications/generate-vapid-keys`) for native RFC 8292 WebPush.
   - Optionally enter Firebase project details and upload the Service Account JSON, then send a test push (`Send Test`).

### 3.2 Routine Operations & Troubleshooting

| Scenario | Operational Procedure |
| :--- | :--- |
| **Stock Closing Prices sync blocked during market hours** | By design, `POST /api/admin/stock_closing_prices/sync` blocks EOD syncing while NSE is open (`09:15–15:30 IST`, Mon–Fri) to avoid partial intraday closes. Wait until market close, or pass `force: true` in Admin UI/API if an emergency sync is required. |
| **Monthly averages / duplicate dates in closing prices** | Run **Sync Monthly Averages** (`POST /api/admin/stock_closing_prices/sync-monthly`) from `/admin` -> Stock Closing Prices; it performs pure in-place MongoDB recalculation and duplicate healing with zero external API calls. |
| **External feed slowness or upstream 429/blocking** | Open `/admin` -> **External API Call Logs** (`/api/admin/external_api_logs`) to inspect target host, HTTP status code, latency, and exact caller module/line (`external_api_logger.py`), or export logs for debugging. |
| **Switch live market data source** | In `/admin` -> **System Settings**, toggle `market_data_source` between `yahoo`, `nse`, and `nse_charts`. Updating settings automatically clears `stock_cache` and `nse_charting` caches. |
| **Backup & Disaster Recovery** | - **MongoDB Live Backup**: `/admin` -> Export live MongoDB collections as BSON-JSON ZIP (`/api/admin/mongodb/export`).<br>- **Full System Snapshot**: `/admin` -> Export/Import all users, watchlists, portfolios, transactions, alerts, smallcases, momentum strategies, and settings (`/api/admin/system_backup/export` & `/import`).<br>- **Production File Snapshot**: Download scoped ZIP archives (`core`, `all`, `app_data`, `user_data`, `drawings`, `root`) via `/api/admin/json_files/download_all_zip`. |
| **CLI Historical EOD Backfill & Integrity Check** | Run `python scripts/backfill_stock_prices_2013.py` (or `2012`) followed by `python scripts/verify_backfill_integrity.py`. Use `python scripts/sync_sqlite_to_mongo.py` when migrating legacy SQLite price tables into MongoDB Atlas. |
