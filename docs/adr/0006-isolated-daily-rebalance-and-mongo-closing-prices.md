# ADR-0006: Isolated Daily Rebalance Engine & MongoDB-Only EOD Closing Prices

- **Status**: Accepted
- **Scope**: `db_store.py`, `modules/stock_closing_prices/`, `modules/momentum_smallcases/momentum_smallcases_store.py`, `modules/momentum_smallcases/daily_rebalance.py`

## Context
Multi-year momentum strategy backtesting (2012/2013 to present across hundreds of Nifty/Custom index constituents) creates two scalability challenges:
1. Storing ~10–14 years of daily OHLC/closing candles for 750+ stocks inside local SQLite alongside JSON files caused duplication/sync drift and inflated memory/disk payloads; similarly, embedding 150 monthly runs + ranked snapshots inside a single user strategy document risks exceeding MongoDB's 16 MB BSON document limit.
2. Users also requested trading-day-by-trading-day interim tracking between monthly rebalances ("Daily Rebalance") without risking regressions in monthly capital ledgers, withdrawals, or April FY FIFO tax calculations.

## Decision
1. **MongoDB-Only EOD Store + Pattern 2 Projection**: Explicitly drop legacy `stock_closing_prices` tables from SQLite (`db_store.py`), keep historical closing prices exclusively in MongoDB `stock_closing_prices`, and query only required date windows server-side using MongoDB `$filter` projection (`min_date`, `max_date`, `summary_only`, `monthly_only`).
2. **Externalized Strategy Runs**: Store monthly runs and full ranked score tables in separate collections (`momentum_smallcase_runs`, `momentum_smallcase_ranked_snapshots`), keeping user strategy configs lightweight.
3. **Isolated Daily Rebalance Module (`daily_rebalance.py`)**: Implement daily interim tracking in standalone backend/frontend files gated by `DAILY_REBALANCE_ENABLED`, persisting compact snapshots in `momentum_smallcase_daily_runs` and clearing them automatically on any Init, Monthly Rebalance, Delete, or Reset so monthly accounting and tax lots remain untouched.

## Consequences
- **Positive**: Fast backtests without memory bloat or 16 MB document limits; zero risk of interim daily tracking corrupting monthly tax/capital math; easy feature toggle via kill switch.
- **Trade-off**: Momentum Smallcases and Multi-Index Comparison require an active `MONGO_URI` populated via `/admin` -> Stock Closing Prices Sync (or `scripts/backfill_stock_prices_2013.py`).
