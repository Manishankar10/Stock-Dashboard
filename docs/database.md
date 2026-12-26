# Database & Persistence Schema Reference

Capital Desk implements a **multi-tier hybrid persistence architecture** in `db_store.py` (primary cloud store: **MongoDB Atlas** database `capital_desk`) paired with **SQLite databases** and **atomic local JSON fallbacks** (`.tmp` + `os.replace`) so the platform remains operational both in cloud deployments and offline/local setups.

---

## 1. Persistence Tiers Overview

| Tier | Technology | Location / Target | Purpose |
| :--- | :--- | :--- | :--- |
| **Tier 1 (Primary Cloud)** | MongoDB Atlas (`pymongo`, `zlib` compression, 5s timeout) | `MONGO_URI` / `MONGODB_URI` -> database `capital_desk` | Multi-user documents, system settings, shared market datasets, push subscriptions, and **all historical EOD closing prices (`stock_closing_prices`)**. |
| **Tier 2 (Core Local DB)** | SQLite 3 | `user_data/capital_desk.db` | Local relational mirror for market datasets, alerts, index audit logs, trading holidays, tax slabs, system settings, and NSE chart tokens. *(Note: `stock_closing_prices` tables are explicitly dropped from SQLite.)* |
| **Tier 2b (Specialized SQLite DBs)** | SQLite 3 | `app_data/*.db` | Domain-specific local caches/stores: `bullion.db`, `mmi_history.db`, `chartink_screeners.db`, and `peoples.db`. |
| **Tier 3 (Atomic Local JSON)** | JSON files | `user_data/` & `app_data/` | Per-user fallback JSONs (`{user}_watchlists.json`, etc.), runtime caches, seed files (`seed_*.json`), and outbound API logs. |

---

## 2. Logical Entity-Relationship Diagram (ERD)

```mermaid
erDiagram
    USERS ||--o{ WATCHLISTS : owns
    USERS ||--o{ PORTFOLIOS : owns
    USERS ||--o{ TRANSACTIONS : records
    USERS ||--o{ USER_ALERTS : configures
    USERS ||--o{ SMALLCASES : creates
    USERS ||--o{ MOMENTUM_SMALLCASES : designs
    USERS ||--o{ MUTUAL_FUNDS : tracks
    USERS ||--o{ PLAN_CALCULATOR : saves
    USERS ||--o{ STOCK_NOTES : writes
    USERS ||--o{ DRAWINGS : annotates
    USERS ||--o{ CUSTOM_QUERIES : stores
    USERS ||--o{ PUSH_SUBSCRIPTIONS : registers

    MOMENTUM_SMALLCASES ||--o{ MOMENTUM_SMALLCASE_RUNS : executes
    MOMENTUM_SMALLCASE_RUNS ||--o{ MOMENTUM_SMALLCASE_RANKED_SNAPSHOTS : captures
    MOMENTUM_SMALLCASES ||--o| MOMENTUM_SMALLCASE_DAILY_RUNS : tracks_daily
    INDEX_CONSTITUENTS ||--o{ INDEX_REBALANCE_AUDIT : logs
    INDEX_CONSTITUENTS }o--o{ STOCK_CLOSING_PRICES : prices
    MOMENTUM_SMALLCASES }o--|| EQUITY_TAX_SLABS : applies
    MOMENTUM_SMALLCASES }o--|| TRADING_HOLIDAYS : schedules
```

---

## 3. MongoDB Collections Data Dictionary (`capital_desk`)

### A. Per-User & Auth Collections
Per-user collections store documents keyed by sanitized lowercase `_id` (`safe_user`), wrapping the payload under `{"_id": safe_user, "username": username, "data": ...}` (or collection-specific fields where noted).

| Collection | Key (`_id`) | Stored Content & Structure | Source Module |
| :--- | :--- | :--- | :--- |
| `users` | `username` (lowercase) | `username`, `password_hash` (scrypt), `plain_password`, `role` (`admin`/`user`), `is_admin`, `created_at`, `last_login`, `login_count`, `favorite_tools`, `chart_indicators`. | `db_store.py`, `auth_admin_routes.py` |
| `watchlists` | `safe_user` | Dict mapping watchlist name -> list of ticker symbols (e.g. `{"Path Finders": ["RELIANCE.NS", ...]}`). | `watchlist_routes.py` |
| `portfolios` | `safe_user` | Dict mapping portfolio name -> list of holdings (`symbol`, `buy_price`, `quantity`, `buy_date`, `buy_reason`). | `portfolio_routes.py` |
| `transactions` | `safe_user` | Chronological list of portfolio `BUY`/`SELL` trades (`id`, `type`, `symbol`, `portfolio`, `quantity`, `price`, `buy_price`, `realized_pnl`, `realized_pnl_pct`, `date`, `reason`). | `portfolio_routes.py` |
| `user_alerts` | `safe_user` | `alerts` list (`id`, `symbol`, `condition` [`above`/`below`], `target_price`, `status` [`active`/`triggered`], `note`, timestamps) and `notifications` inbox. | `db_store.py`, `alerts_routes.py` |
| `smallcases` | `safe_user` | Thematic FIFO smallcase baskets, transactions, closure state, and audit logs. | `smallcases.py` |
| `momentum_smallcases` | `safe_user` | User's manual/custom indices (`indices`), strategy configs (`strategies`), and saved multi-index comparison results (`saved_comparisons`). | `momentum_smallcases_store.py` |
| `momentum_smallcase_runs` | `strategy_id + run_index` | Externalized monthly Init/Rebalance/Withdrawal run states (prevents 16MB Mongo doc limit on long backtests). | `momentum_smallcases_store.py` |
| `momentum_smallcase_ranked_snapshots` | `strategy_id + run_index` | Externalized full universe ranked score tables per run (`run_index`). | `momentum_smallcases_store.py`, `momentum_smallcases_excel.py` |
| `momentum_smallcase_daily_runs` | `strategy_id` | Isolated trading-day-by-trading-day daily rebalance timelines, holdings snapshots, and exited stocks. | `daily_rebalance.py` |
| `mutual_funds` | `safe_user` | Mutual fund lumpsum investments, SIP schedules (`1–28`, `ACTIVE`/`PAUSED`), catch-up history, and up to 4,000 valuation `snapshots`. | `modules/mutual_funds/__init__.py` |
| `plan_calculator` | `safe_user` | Saved calculator inputs/state across the 9 Plan Calculators (1 MB max limit). | `modules/plan_calculator/__init__.py` |
| `stock_notes` | `safe_user` | Map of normalized symbol -> list of tagged custom notes (`NOTE`, `BUY`, `SELL`, `ANALYSIS`, `TARGET`). | `modules/stock_notes/__init__.py` |
| `drawings` | `safe_user` | Map of normalized symbol -> `{lines: [...], shapes: [...]}` chart annotations. | `modules/drawings/__init__.py` |
| `custom_queries` | `safe_user` | Saved AST filter expressions keyed by `module_name` (`quarterly_results`, `transactions`, `shareholding`). | `custom_queries_routes.py` |
| `technical_signals` | `signals_{safe_user}` | Per-user precomputed 16-setup Insights technical scan snapshot & timestamp. | `db_store.py` |

### B. Shared Market, Quant, System & Notification Collections

| Collection | Key (`_id`) | Stored Content & Purpose | Source Module |
| :--- | :--- | :--- | :--- |
| `system_settings` | `"global_settings"` | Watchlist/stock limits, refresh intervals, `market_data_source`, `research_document_websites`, `ai_prompts`, FCM/VAPID config. | `db_store.py`, `system_settings.py` |
| `stock_closing_prices` | `symbol` (e.g. `RELIANCE.NS`) | **MongoDB-Only EOD Store.** `symbol`, `company_name`, `start_date`, `latest_date`, `latest_close`, `prev_close`, `change`, `change_pct`, `total_records`, `prices` (`[{d: "YYYY-MM-DD", c: float}]`), `monthly_prices` (`[{m: "YYYY-MM", avg_close, return_pct, ...}]`), `last_synced_display`. Indexed on `latest_date`, `symbol`, `start_date`. Uses server-side `$filter` projections (`min_date`, `max_date`, `summary_only`, `monthly_only`, `slice_prices`). | `db_store.py`, `stock_closing_prices_provider.py` |
| `stock_closing_prices_telemetry` | `"telemetry"` | Sync counts, latest market trading date, index vs. custom breakdown, and sync timestamps. | `db_store.py` |
| `custom_tracked_stocks` | `symbol` | Non-index / exited-index stocks (`status: "EXITED_INDEX"` or manual) retained for historical backtest continuity. | `db_store.py`, `index_stocks_provider.py` |
| `index_constituents` | `index_key` | 10 NSE benchmark index constituent lists with `currently_active` & `intervals: [{date_added, date_exited}]`. | `db_store.py`, `index_stocks_provider.py` |
| `index_rebalance_audit` | Auto ObjectId | Historical constituent additions and removals recorded during index syncs. | `db_store.py` |
| `trading_holidays` | `holiday_id` | 2012–2026 NSE/BSE Capital Market holidays + Muhurat & special sessions (`date`, `year`, `holiday_name`, `is_trading_holiday`, `is_clearing_holiday`). | `db_store.py`, `trading_holidays_provider.py` |
| `equity_tax_slabs` | `rule_id` | Statutory Indian Equity STCG/LTCG tax regimes (`2012-04-01`, `2018-04-01`, `2024-07-23`) with exemptions, cess, and grandfathering flags. | `db_store.py`, `seed_equity_tax_slabs.json` |
| `corporate_actions` | `"latest"` | Deduplicated NSE & BSE Bonus, Rights, Split, Buyback, and Dividend events. | `db_store.py` |
| `quarterly_results` | `"latest"` | Screener.in latest quarterly financial results dataset + sync metadata. | `db_store.py` |
| `industries_overview` | `"latest"` | 4-tier SEBI/NSE taxonomy (12 Macros, 22 Sectors, 58 Groups, ~188 Industries) + metrics. | `db_store.py` |
| `shareholding_patterns` | `"latest"` | Parsed NSE XBRL Promoter/FII/DII/Public percentages and QoQ deltas (`count_equities`, `count_sme`). | `db_store.py` |
| `transactions_deals` | `"latest"` | NSE Block Deals, Bulk Deals, and SEBI PIT Reg 7(2) Insider disclosures. | `db_store.py` |
| `ipo_tracker_cache` | `"latest"` | Consensus IPO GMP feed cache from InvestorGain, IPOWatch, and IPOJi. | `ipo_tracker_provider.py` |
| `technical_screener_hierarchy` | `"master_hierarchy"` | Master definition tree for 97 technical & pattern scanners across 5 categories. | `db_store.py` |
| `technical_screener_info` | `symbol` / timeframe | Precomputed scanner hits, pattern coordinates, markers, and indicator presets (`daily`/`weekly`/`monthly`). | `db_store.py` |
| `push_subscriptions` | `endpoint` or `token` | Deduplicated WebPush (`endpoint`, `keys`) and FCM tokens linked to `username` and `is_pwa`. | `fcm_service.py` |
| `notification_history` | Auto ObjectId | Audit trail of sent push broadcasts/alerts (title, target counts, success/failure counts, timestamp). | `fcm_service.py` |

---

## 4. SQLite Databases & Schemas

### 4.1 Core Local Database (`user_data/capital_desk.db`)
Initialized by `_init_sqlite_db()` in `db_store.py` (and `nse_charting.py` for chart tokens):

| Table | Primary Key | Key Columns |
| :--- | :--- | :--- |
| `system_settings` | `key` | `value` (JSON) |
| `technical_signals` | `id` | `data` (JSON), `updated_at` |
| `technical_screener_hierarchy` | `id` | `data` (JSON), `updated_at` |
| `technical_screener_info` | `symbol` | `data` (JSON), `updated_at` |
| `corporate_actions` | `id` | `data`, `last_updated`, `last_updated_display`, `updated_at` |
| `quarterly_results` | `id` | `data`, `last_updated`, `last_updated_display`, `total_records`, `metadata`, `updated_at` |
| `industries_overview` | `id` | `data`, `last_updated`, `last_updated_display`, `total_industries`, `metadata`, `updated_at` |
| `shareholding_patterns` | `id` | `data`, `last_synced`, `last_synced_display`, `total_records`, `count_equities`, `count_sme`, `metadata`, `updated_at` |
| `user_alerts` | `username` | `data`, `updated_at` |
| `transactions_deals` | `id` | `data`, `last_updated`, `last_updated_display`, `total_records`, `metadata`, `updated_at` |
| `index_constituents` | `index_key` | `index_name`, `symbol`, `official_size`, `stocks`, `total_stocks`, `last_synced`, `last_synced_display`, `metadata`, `updated_at` |
| `index_rebalance_audit` | `id` (AUTOINCREMENT) | `timestamp`, `timestamp_display`, `total_entered`, `total_exited`, `enforce_official_size`, `changes_json`, `created_at` |
| `trading_holidays` | `holiday_id` | `date`, `year`, `holiday_name`, `day`, `exchange`, `segment`, `is_trading_holiday`, `is_clearing_holiday`, `morning_session`, `evening_session`, `notes` *(indexed on `year`, `date`)* |
| `equity_tax_slabs` | `rule_id` | `category_code`, `asset_category`, `effective_from`, `effective_to`, `data`, `is_active` *(indexed on `category_code, effective_from`)* |
| `nse_symbol_tokens` | `cd_symbol` | `nse_symbol`, `scripcode`, `symbol_type`, `description`, `updated_at` |

### 4.2 Domain-Specific SQLite Databases (`app_data/`)

| Database File | Table(s) | Columns & Purpose |
| :--- | :--- | :--- |
| `app_data/bullion.db` | `bullion_rates` | `date` (PK `YYYY-MM-DD`), `date_display`, `gold_24k_1g`, `gold_22k_1g`, `silver_1g`, `updated_at`. *(8g & 1kg computed dynamically.)* |
| `app_data/mmi_history.db` | `mmi_history` | `date` (PK), `mmi_value`, `zone`, `nifty`, `vix`, `fii`, `updated_at`, `raw_json`. |
| `app_data/chartink_screeners.db` | `chartink_screeners`, `chartink_deleted_screeners` | `id`, `slug` (UNIQUE), `name`, `description`, `url`, `atlas_query`, `category_group`, `tags`, `is_favourite`, `is_default`, `display_order`, `created_at`, `updated_at`. `chartink_deleted_screeners(slug PK)` prevents seeded scans from reappearing after deletion. |
| `app_data/peoples.db` | `peoples_investors`, `peoples_sync_meta` | `id` (PK), `slug`, `name`, `category` (`ace`/`fii`/`dii`), `portfolio_value`, `numeric_value`, `change_pct`, `stocks_count`, `sector_preference`, `top_holdings`, `url`, `updated_at`; plus `peoples_sync_meta(key PK, value, updated_at)`. |

---

## 5. Seed Templates & Maintenance Scripts

### Seed & Example Files (Committed)
- **User / Portfolio Templates**: [users.example.json](../users.example.json), [portfolios.example.json](../portfolios.example.json), [watchlists.example.json](../watchlists.example.json)
- **Module Seeds**: `modules/ipo_tracker/seed_ipos.json`, `modules/corporate_actions/seed_corporate_actions.json`, `modules/upcoming_events/seed_upcoming_events.json`, `modules/quarterly_results/seed_quarterly_results.json`, `modules/index_stocks/seed_index_stocks.json`, `modules/trading_holidays/seed_trading_holidays.json`, `modules/momentum_smallcases/seed_equity_tax_slabs.json`, `modules/momentum_smallcases/nse_equity_master.json`.

### Data Operations Scripts (`scripts/`)
- `scripts/backfill_stock_prices_2012.py` / `backfill_stock_prices_2013.py`: Parallel historical EOD backfill scripts starting from `2012-01-01` / `2013-01-01`.
- `scripts/sync_sqlite_to_mongo.py`: Migrates legacy SQLite `stock_closing_prices` records into MongoDB Atlas.
- `scripts/verify_backfill_integrity.py`: Validates candle counts, earliest/latest dates, and duplicate-free integrity.
