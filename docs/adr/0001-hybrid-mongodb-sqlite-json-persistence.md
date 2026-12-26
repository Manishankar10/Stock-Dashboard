# ADR-0001: Hybrid MongoDB Atlas, SQLite, and Atomic JSON Persistence

- **Status**: Accepted
- **Scope**: `db_store.py`, `modules/common/data_paths.py`, module SQLite stores (`bullion_store.py`, `mmi_store.py`, `chartink_store.py`, `peoples_provider.py`)

## Context
Capital Desk runs both as a local desktop/Windows developer tool (`run.bat`, `python app.py`) where external cloud databases may not be configured, and as a multi-worker cloud web application (Gunicorn) requiring shared persistent state across restarts and containers.

## Decision
Implement a **three-tier hybrid persistence layer** in `db_store.py`:
1. **MongoDB Atlas (`capital_desk`)** as the primary cloud store when `MONGO_URI` / `MONGODB_URI` is present (`zlib` wire compression, 5-second selection timeout so local boots don't hang).
2. **SQLite (`user_data/capital_desk.db` + domain DBs in `app_data/`)** as a fast structured local database mirror for market datasets, alerts, trading holidays, equity tax slabs, NSE tokens, bullion, MMI, Chartink scans, and superstar investors.
3. **Atomic Local JSON (`.tmp` + `os.replace`)** under `user_data/` and `app_data/` as a portable fallback and backup format.

## Consequences
- **Positive**: Zero-setup local development works out of the box without MongoDB; cloud deployments survive ephemeral container restarts via MongoDB Atlas + Admin live URI hot-swapping.
- **Trade-off**: Dual-write paths must be maintained cleanly, and large high-frequency time-series (`stock_closing_prices`) cannot live cleanly inside SQLite + JSON fallbacks alongside MongoDB (addressed in [ADR-0006](0006-isolated-daily-rebalance-and-mongo-closing-prices.md)).
