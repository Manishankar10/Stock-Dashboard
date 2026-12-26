# API & Route Reference

Capital Desk exposes **35 Flask blueprints** serving both Single-Page Application (SPA) HTML views and JSON REST APIs.

---

## 1. Authentication, Guards & Error Conventions

- **Session Authentication (`@login_required`)**: Cookie-based Flask session (`HttpOnly`, `SameSite=Lax`, 1-day sliding lifetime). Unauthenticated requests to `/api/*` return `HTTP 401`:
  ```json
  {"error": "Unauthorized. Please log in.", "require_login": true}
  ```
- **Administrator Guard (`@admin_required`)**: Verifies `is_admin` / `role == "admin"` from the user record. Unauthorized requests to `/api/*` return `HTTP 403`:
  ```json
  {"error": "Forbidden: Admin privileges required"}
  ```
- **SPA Page Shell Entrypoints**: Routes `/`, `/watchlists`, `/portfolios`, `/analytics`, `/insights`, `/momentum-smallcases`, `/smallcases`, `/smallcase-baskets`, `/quarterly-results`, `/transactions`, `/sector-rotation`, `/industries-overview`, `/technical-screener`, and `/chartink` render `templates/index.html` with `initial_tab`.
- **PWA & Assets**: `/manifest.json` (`/manifest.webmanifest`), `/sw.js` (`/service-worker.js`), `/firebase-messaging-sw.js`, `/offline`, `/tv-chart?symbol=...`, and `/modules/<path:filename>` (blocks `.py`, `.pyc`, `.db`, `.env`, `.json` with `403`).

---

## 2. Authentication, Preferences & Personal Backups

| Method | Endpoint | Auth | Purpose / Parameters |
| :--- | :--- | :--- | :--- |
| `GET` | `/login`, `/register`, `/logout` | Public | Auth views and session clear redirect. |
| `POST` | `/api/login` | Public | Authenticates `{username, password}` and records login audit event. |
| `POST` | `/api/register` | Public | Registers user (`username >= 3`, `password >= 4`); seeds default watchlist & portfolio/paperfolio. |
| `GET, POST` | `/api/logout` | Public | Clears Flask session. |
| `GET` | `/api/user_info` | Public | Returns `{logged_in, username, is_admin, role, favorite_tools, chart_indicators}`. |
| `POST` | `/api/user/favorite_tools` | Login | Persists user's pinned drawing tools array. |
| `GET, POST` | `/api/user/chart_indicators` | Login | Gets/saves user's chart indicator preferences. |
| `GET` | `/api/system_settings` | Login | Returns non-sensitive runtime intervals, limits, and active `market_data_source`. |
| `GET` | `/api/backup/export` | Login | Downloads portable JSON backup of user's watchlists, portfolios, transactions, alerts & smallcases. |
| `POST` | `/api/backup/import` | Login | Restores user workspace data from exported JSON payload. |

---

## 3. Watchlists, Portfolios & Analytics

### Watchlists (`watchlist_bp`)
| Method | Endpoint | Auth | Purpose / Parameters |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/watchlists` | Login | Lists all user watchlists (`{name: [symbols]}`). |
| `POST` | `/api/watchlists` | Login | Creates a watchlist (enforces `max_watchlists_per_user`). |
| `PUT` | `/api/watchlists/order` | Login | Persists drag-and-drop watchlist tab order. |
| `DELETE` | `/api/watchlists/<name>` | Login | Deletes a watchlist. |
| `POST` | `/api/watchlists/<name>/stocks` | Login | Adds `{symbol}`; auto-resolves `.NS`/`.BO` or suggests closest matches. |
| `POST` | `/api/watchlists/<name>/stocks/import-txt` | Login | Bulk imports comma/newline `.txt` ticker list with validation counts. |
| `DELETE` | `/api/watchlists/<name>/stocks/<symbol>` | Login | Removes stock from watchlist. |
| `POST` | `/api/watchlists/move-stock` | Login | Moves stock from source watchlist to target watchlist. |
| `POST` | `/api/watchlists/sync-stock-watchlists` | Login | Multi-watchlist checkbox membership synchronization. |

### Portfolios / Paperfolios & Ledger (`portfolio_bp`)
| Method | Endpoint | Auth | Purpose / Parameters |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/portfolios` | Login | Lists user portfolios/paperfolios (`{portfolio_name: [holdings]}`). |
| `POST` | `/api/portfolios` | Login | Creates a new portfolio/paperfolio. |
| `DELETE` | `/api/portfolios/<name>` | Login | Deletes portfolio/paperfolio. |
| `POST` | `/api/portfolios/<name>/stocks` | Login | `mode="add" \| "buy_more"` (recalculates weighted-average `buy_price` & logs `BUY` tx) or `mode="edit"` (updates in-place). |
| `POST` | `/api/portfolios/<name>/stocks/sell` | Login | Partial/full sell (`sell_qty`, `sell_price`, `date`); computes `realized_pnl` & `realized_pnl_pct` and logs `SELL` tx. |
| `DELETE` | `/api/portfolios/<name>/stocks/<symbol>` | Login | Removes holding without logging a sell trade. |
| `GET` | `/api/transactions` | Login | Returns user's portfolio trade ledger. |
| `DELETE` | `/api/transactions/<tx_id>` | Login | Deletes a specific ledger entry. |

---

## 4. Smallcases & Momentum Smallcases (Quant + Tax)

### Thematic Smallcase Baskets (`smallcases_bp`)
| Method | Endpoint | Auth | Purpose / Parameters |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/smallcases` | Session | Lists all smallcases with FIFO holdings & valuations. |
| `POST` | `/api/smallcases` | Session | Creates a smallcase (`name`, `category`, `description`, `investment_date`, `benchmark`, `notes`). |
| `GET, PUT, DELETE` | `/api/smallcases/<identifier>` | Session | Reads detail, updates metadata, or deletes (blocked if transactions exist). |
| `POST` | `/api/smallcases/<identifier>/close` | Session | Closes basket (only when 0 active positions remain). |
| `POST` | `/api/smallcases/<identifier>/transactions` | Session | Logs single `BUY`/`SELL` transaction with quantity validation. |
| `POST` | `/api/smallcases/<identifier>/transactions/bulk` | Session | Logs equal-weight / batch transactions. |
| `POST` | `/api/smallcases/<identifier>/import` | Session | Imports `.xlsx`/`.xlsm` (`Symbol, Date, Buy/Sell, Quantity, Buy Price, Sell Price`) with deduplication. |
| `GET` | `/api/smallcases/<identifier>/history`, `/performance`, `/xirr`, `/api/smallcases/overall-xirr` | Session | Audit logs, transaction-date performance, and exact calendar-day XIRR. |

### Momentum Smallcases & Daily Rebalance (`momentum_smallcases_bp`)
| Method | Endpoint | Auth | Purpose / Parameters |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/momentum-smallcases/indices-catalog` | Session | Catalog of official Nifty benchmarks, manual custom indices, and multi-index unions. |
| `GET, POST` | `/api/momentum-smallcases/indices` | Session | Lists or creates custom / multi-index universes. |
| `GET, PUT, DELETE` | `/api/momentum-smallcases/indices/<index_id>` | Session | Reads, updates, or deletes custom index (also `POST .../delete`). |
| `POST` | `/api/momentum-smallcases/parse-stocks`, `/resolve-stocks` | Session | Parses `[stock, DD/MM/YYYY, exit]` syntax & resolves tickers against NSE master / Yahoo + syncs EOD prices. |
| `GET, POST` | `/api/momentum-smallcases/strategies` | Session | Lists or creates momentum strategies (`start_date`, `no_of_stocks`, `exit_regime_ranking`, `rebalance_day`, `amount_to_invest`, `trim_existing`, `apply_tax`, `trading_days_per_month`, `formula`). |
| `GET, DELETE` | `/api/momentum-smallcases/strategies/<strategy_id>` | Session | Reads strategy + externalized runs or deletes strategy (also `POST .../delete`). |
| `PUT, POST, PATCH` | `/api/momentum-smallcases/strategies/<strategy_id>/formula`, `/settings` | Session | Updates ranking formula or strategy configuration. |
| `POST` | `/api/momentum-smallcases/strategies/<strategy_id>/run-init`, `/run-rebalance`, `/run-all` | Session | Runs Init, single next rebalance, or batch `Rebalance All` (async job IDs polled at `/api/momentum-smallcases/jobs/<job_id>`). |
| `POST` | `/api/momentum-smallcases/strategies/<strategy_id>/withdrawal-prices`, `/withdraw` | Session | Fetches editable date-bounded prices & executes `TO_WALLET` / `OUT_OF_WALLET` withdrawal. |
| `GET` | `/api/momentum-smallcases/strategies/<strategy_id>/capital-logs`, `/consolidated-stocks`, `/tax-logs` | Session | Wallet ledger, consolidated stock P&L history, and April FY Indian capital gains tax breakdown. |
| `GET` | `/api/momentum-smallcases/tax-slabs` | Session | Statutory Indian equity tax slabs (`2012-04-01`, `2018-04-01`, `2024-07-23`). |
| `GET` | `/api/momentum-smallcases/strategies/<strategy_id>/export-ranked-excel` | Session | Downloads multi-sheet ranked universe `.xlsx` (or single run at `.../runs/<int:run_index>/export-ranked-excel`). |
| `POST` | `/api/momentum-smallcases/strategies/<strategy_id>/performance-graph` | Session | Starts async graph job polled via `/api/momentum-smallcases/performance-graph/jobs/<job_id>`. |
| `POST` | `/api/momentum-smallcases/compare-indices`, `/compare-indices/clear-cache` | Session | Multi-index momentum comparison backtester (2013+) and cache clear. |
| `GET, POST, DELETE` | `/api/momentum-smallcases/compare-indices/saved`, `/saved/<saved_id>`, `/saved/lookup` | Session | Saved multi-index comparison CRUD and canonical `param_key` lookup. |
| `GET, POST, DELETE` | `/api/momentum-smallcases/strategies/<strategy_id>/daily-rebalance` | Session | Isolated trading-day-only Daily Rebalance timeline tracker (`DAILY_REBALANCE_ENABLED`). |
| `POST` | `/api/momentum-smallcases/reset-data` | Session | Resets user momentum data & clears daily rebalance timelines. |

---

## 5. Market Data, Charting, Drawings, Depth & Notes

| Method | Endpoint | Auth | Purpose / Parameters |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/search?q=...` | Public | Searches `POPULAR_MARKET_INDEXES`, Yahoo Finance, and fuzzy `POPULAR_INDIAN_STOCKS`. |
| `POST` | `/api/stock_data` | Public | Batch quote lookup `{symbols, force_refresh}` (up to 25 concurrent threads). |
| `POST` | `/api/nse/resolve_symbols` | Login | Batch resolves up to 100 symbols to NSE ScripCodes. |
| `GET` | `/api/chart_history` | Public | Params: `symbol`, `range` (`1mo`..`max`), `interval` (`5m`, `15m`, `1h`, `1d`, `1w`, `1mo`), `source` (`yahoo`\|`nse`\|`nse_charts`), `indicators`. |
| `GET` | `/api/market-depth/<symbol>` | Login | Live 5-level NSE CASH order book (`buyBook`, `sellBook`, imbalance ratio) via Groww + fallback. |
| `GET, POST, DELETE` | `/api/drawings`, `POST /api/drawings/sync` | Session | Per-user cloud persistence & bulk sync of chart lines and shapes. |
| `GET, POST, DELETE` | `/api/stock-notes/<symbol>`, `/api/stock-notes/<symbol>/<note_id>` | Login | Chronological research timeline merging custom notes, portfolio ledger trades, and buy reasons. |

---

## 6. Fundamentals, Gemini AI & News

| Method | Endpoint | Auth | Purpose / Parameters |
| :--- | :--- | :--- | :--- |
| `GET` | `/fundamentals?symbol=...` | Session | Standalone/iframe Screener-style Fundamental scorecard page. |
| `GET` | `/api/fundamentals?symbol=...&mode=consolidated\|standalone` | Session | Company ratios, Peers, Quarterly/P&L/Balance Sheet/Cash Flow/Ratios/Shareholding, Concalls & 5Y chart data. |
| `GET` | `/api/fundamentals/schedule`, `/shareholders`, `/chart`, `/trades` | Session | Expandable schedules, shareholder lists, metric chart (`Price`/`PE`/`PB`), and 3Y PIT/Bulk/Block/SAST trades. |
| `GET` | `/api/fundamentals/concalls?symbol=...&page=N&refresh=1` | Session | Quarter-batched NSE concall transcripts, PPTs, and recordings. |
| `POST` | `/api/fundamentals/concalls/summarize` *(aliases: `/documents/summarize`, `/annual-reports/summarize`, `/presentations/summarize`)* | Session | Gemini AI summary for PDFs, audio (`<=20MB` inline / `>20MB` Files API), PPTs & YouTube transcripts (24h SHA256 cache). |
| `GET` | `/api/watchlist-official-feeds?watchlist=...&symbol=...&subcategory=...&page=...` | Session | 90-day NSE/BSE corporate filings filtered for boilerplate noise across 8 categories. |
| `POST` | `/api/watchlist-official-feeds/summarize` | Session | SSRF-guarded `<=700`-char Gemini AI official filing summary (6h cache). |
| `GET` | `/api/broker-research?symbol=...&watchlist=...&refresh=1` | Session | 36-month reports from Trendlyne, Screener, HDFC Sec, SBI Sec & ICICI Direct. |
| `POST` | `/api/broker-research/summarize` | Session | Gemini AI research report summary with deterministic fallback. |
| `GET` | `/api/news`, `GET /api/news/<path:symbol>` | Login | Cascading news (Alpha Vantage -> Finnhub -> NewsAPI -> Google News RSS). |
| `GET, POST` | `/api/settings/news_keys` | Login | Reads/saves `alphavantage_key`, `finnhub_key`, `newsapi_key`. |

---

## 7. Insights, Screeners & Market Pulse

| Method | Endpoint | Auth | Purpose / Parameters |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/insights`, `/summary`, `/indexes`, `/fiidii`, `/bullion`, `/bullion/history`, `/mmi`, `/news`, `/technicals` | Login / Check | Insights Hub KPIs, 8 live benchmarks/commodities, FII/DII flows, Chennai bullion rates, Tickertape MMI, news, and 16 technical scans. |
| `GET` | `/api/technical-screener/hierarchy`, `/watchlists`, `/scan`, `/stock/<symbol>` | Session | 97 technical/pattern scanners across `daily`/`weekly`/`monthly` and `all`/`portfolio`/`watchlist` scopes. |
| `POST` | `/api/technical-screener/favorites`, `/preferences` | Session | Saves user favorite scanner IDs and default timeframe. |
| `GET, POST, DELETE` | `/api/chartink/categories`, `/scan/<slug>`, `/import`, `/category/<slug>/favourite\|tags` | Session | Live Chartink screener execution (`chartink.com/screener/process`), import, favorites & tags. |
| `GET, POST, PUT, DELETE` | `/api/custom-queries/<module_name>`, `/<module_name>/<query_id>` | Login | Saved AST screener filter CRUD shared by Quarterly Results, Transactions & Shareholding. |
| `GET` | `/api/quarterly-results`, `/download`, `/pdf-open` | Session | Screener.in live earnings feed, JSON download, BSE/NSE PDF redirector & AST validator (`/validate-query`). |
| `GET, POST` | `/api/market-transactions`, `/refresh`, `/validate-query` | Session | Block/Bulk/Insider PIT/Promoter Buying deals from DB + AST query validator. |
| `GET, POST` | `/api/sector-rotation`, `/refresh` | Session | 16 NSE sectors vs Nifty 50 across 12 timeframes, RRG coordinates & Economic Cycle Clock. |
| `GET, POST` | `/api/industries-overview/list`, `/stocks`, `/refresh` | Session / 403 | 4-tier SEBI/NSE taxonomy & company drill-down (weak ETag/304; `/refresh` strictly 403, Admin only). |
| `GET, POST` | `/api/shareholding/data`, `/status`, `/refresh`, `/download`, `/validate-query` | Session | XBRL Shareholding patterns (`Equities`/`SME`), 15m rate-limited background delta sync & AST screener. |
| `GET, POST` | `/api/peoples/investors`, `/portfolio/<investor_id>/<slug>`, `/sync-db` | Session | Trendlyne Ace/FII/DII directory & 2022–present quarterly stake matrix. |
| `GET, POST` | `/api/ipos`, `/api/ipos/sync` | Session | 3-source consensus IPO GMP (`InvestorGain` + `IPOWatch` + `IPOJi`). |
| `GET` | `/api/corporate-actions` | Session | Bonus, Rights, Split, Buyback & Dividend events (`All`/`Portfolio`/`Watchlist`). |
| `GET` | `/api/upcoming-events` | Session | Future NSE Results, Concalls & AGMs scoped to watchlists/portfolios/all. |
| `GET` | `/api/indices`, `/stocks`, `/all`, `/audit` | Public | 10 official NSE indices, constituents & rebalance audit log. |
| `GET` | `/api/trading_holidays`, `/years`, `/is_today_holiday` | Public | 2012–2026 NSE/BSE Capital Market holidays & IST market holiday check. |
| `GET` | `/api/stock_closing_prices`, `/<symbol>` | Public | Stored EOD & monthly summary prices from MongoDB `stock_closing_prices`. |

---

## 8. Mutual Funds, Plan Calculators, Alerts & Notifications

| Method | Endpoint | Auth | Purpose / Parameters |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/mutual-funds/catalog`, `/portfolio`, `/performance`, `/schemes/<scheme_code>/details`, `/similar` | Session | AMFI catalog, user MF portfolio + XIRR, scheme detail + AMC holdings, and Top 5 peers. |
| `POST, PUT, DELETE` | `/api/mutual-funds/investments`, `/investments/<tx_id>` | Session | Lumpsum investment CRUD. |
| `POST, PUT, DELETE` | `/api/mutual-funds/sips`, `/sips/<sip_id>`, `/sips/<sip_id>/status`, `/catch-up` | Session | SIP CRUD, pause/resume toggle, and missed-SIP historical NAV catch-up (`{scheduled_date}`). |
| `GET, PUT` | `/api/plan-calculator/state` | Session | Loads/saves user inputs across all 9 Plan Calculators (1 MB limit). |
| `GET, POST, DELETE` | `/api/alerts`, `/api/alerts/<alert_id>` | Login | Price alert CRUD (`above`/`below`, `target_price > 0`, note). |
| `POST, DELETE` | `/api/notifications/trigger`, `/mark_read`, `/clear_all`, `/<notif_id>` | Login | Marks alerts triggered and manages unread in-app inbox. |
| `GET, POST` | `/api/notifications/config`, `/check-subscription`, `/subscribe`, `/unsubscribe` | Public / Session | VAPID/Firebase config and device subscription lifecycle. |
| `GET` | `/api/notifications/live-bullion`, `/render-gold-card.png`, `/render-portfolio-card.png`, `/render-watchlist-card.png`, `/render-quarterly-card.png` | Public / Session | Live Goodreturns bullion feed & 882px Pillow PNG visual summary cards. |

---

## 9. Admin Control Portal Endpoints (`@admin_required`)

All endpoints below enforce `@admin_required` (`HTTP 403` for non-admin callers):

- **Platform Stats & User Governance**: `GET /admin`, `GET /api/admin/stats`, `GET /api/admin/users`, `GET /api/admin/users/<target_username>`, `POST .../reset_password`, `POST .../toggle_admin`, `DELETE .../users/<target_username>`, `GET /api/admin/logs`.
- **System Settings & AI Prompts**: `GET/POST /api/admin/system_settings`, `GET/POST /api/admin/ai_prompts`, `POST /api/admin/ai_prompts/verify`, `POST /api/admin/ai_prompts/reset`.
- **10-Dataset Master Sync**: `GET .../status` & `POST .../refresh` or `/sync` for `industries_overview`, `shareholding`, `corporate_actions`, `ipos`, `quarterly_results`, `transactions`, `peoples`, `indices`, `trading_holidays`, and `stock_closing_prices` (plus `POST /api/admin/stock_closing_prices/sync-monthly`).
- **Push Broadcasts & Setup**: `GET /api/admin/notifications/stats`, `/history`, `/users-portfolio-overview`; `POST .../send-gold`, `/send-welcome`, `/send-sample-user`, `/send-portfolio`, `/send-portfolio-all-users`, `/send-watchlist-all-users`, `/send-watchlist-sample-user`, `/send-quarterly-all-users`, `/send-quarterly-sample-user`, `/send-test`, `/save-config`, `/generate-vapid-keys`.
- **Logs, Backups & MongoDB Atlas Manager**: `GET/POST/DELETE /api/admin/external_api_logs*` (`/export`, `/clear`, `/<log_id>`), `GET /api/admin/json_files/list`, `/download`, `/download_all_zip`, `GET/POST /api/admin/mongodb/status`, `/export`, `GET /export_local`, `POST /save_uri`, `GET /api/admin/system_backup/export`, `POST /api/admin/system_backup/import`.
