# Smallcases & Momentum Strategies

Capital Desk provides two distinct Smallcase workflows: **Smallcase Baskets** (for tracking your own thematic stock portfolios) and **Momentum Smallcases** (for systematic rules-based quantitative backtesting and execution).

---

## 1. Smallcase Baskets (Thematic Portfolios)
1. **Create or Import a Basket:** Click **Create Smallcase** to define a thematic basket (name, category, description, investment date, benchmark, notes), or upload trades directly from an `.xlsx`/`.xlsm` Excel file using the downloadable sample template.
2. **Track 9 Portfolio KPIs:** Monitor **Total Smallcases**, **Active Positions**, **Total Invested**, **Current Value**, **Today's Change**, **Realized P&L**, **Total P&L**, **Overall Return**, and **Overall XIRR** (calculated using exact calendar-day FIFO lot matching).
3. **Equal-Weight Bulk Stock Calculator:**
   - Open **Add Bulk Stocks** inside a smallcase.
   - Enter your **Planned Amount** (defaults to `₹1,00,000`) and transaction date.
   - Search and add stocks one-by-one or paste a comma/space-separated ticker list.
   - Capital Desk pulls live prices, splits capital evenly, auto-fills whole-share **Quantities**, and shows **Target Weight**, **Actual Allocated**, and **Cash Left**.
4. **Close a Basket Safely:** A smallcase can only be closed once all active positions are exited (0 remaining shares), preserving historical realized performance and audit logs.

---

## 2. Momentum Smallcases (Quantitative Strategy Engine)

### Step A: Choose or Build an Index Universe
You can run momentum strategies against:
- **Official Nifty Indices** (e.g., NIFTY 50, NIFTY MIDCAP 150, NIFTY SMALLCAP 250, NIFTY 500)
- **Manual Custom Indices:** Enter stocks with optional inclusion/exit date intervals like `[TCS, 01/01/2020], [INFY, 01/01/2020, 15/06/2023]` and use **Resolve Symbols** + live chip search to verify every ticker.
- **Multi-Index Merged Unions:** Combine two or more official/custom indices into a single deduplicated stock universe.

### Step B: Configure & Run a Strategy
1. Click **Create Strategy** and configure:
   - **Start Date**, **No. of Stocks** (default `12`), **Exit Regime Rank** (default `22`), and **Rebalance Day** (default `21`; weekends/exchange holidays advance automatically).
   - **Initial Capital**, optional **Step-Up Amount**, **Trim Existing Stocks** (`No` / `Yes`), **Trading Days / Month** (`21`, `30`, or `Calendar`), **Apply Equity Tax** (`Yes` / `No`), and the **Ranking Formula** (defaults to a 1M/2M/5M/9M return-over-volatility score).
2. **Execute on the Timeline:**
   - Click **Run Init** to initialize the starting portfolio on the chosen start date.
   - Click **Run Next Rebalance** to step forward one month at a time (optionally overriding step-up, trim, or tax settings), or click **Rebalance All** to simulate up to 150 schedules up to a target cutoff date.
   - Click any milestone node on the horizontal **Execution Timeline** to inspect rankings, buys, sells, holdings, and portfolio value at that point in time.

### Step C: Daily Rebalance Popup Tracker
Between monthly rebalances, click **Daily Rebalance** (next to **Withdraw**) to open an isolated trading-day-by-trading-day tracker anchored to your latest monthly rebalance (or Init). It shows:
- **Month Portfolio** and **Month Exit Stocks** summary cards (tracking gains/losses strictly within the active rebalance month).
- Per-day ranking additions, removals, retained positions, holdings snapshots, and exited stocks without affecting monthly accounting or tax records.

### Step D: Withdrawals, Graphs, Comparisons & Tax Logs
- **Withdraw Capital:** Select a valid date between the last rebalance and next rebalance, adjust prefilled closing prices if needed, choose **To Wallet** or **Out of Wallet**, preview the `0.10%` fee and realized P&L, and review **Capital & Wallet Activity Logs**.
- **Performance Graph (Minimizable Dock):** View **All-Time Peak**, **Max Drawdown**, **Max Below-Investment Capital**, **CAGR**, **Win Rate**, and Top 3 Best/Worst days with zoom/pan controls.
- **Multi-Index Momentum Comparison & Compare Created Smallcases:** Compare multiple indices back to 2013 on one chart (with Save/Load parameter presets), or compare your own created smallcases in `₹ Value` or `% Return` modes.
- **Consolidated Stocks History & Excel Export:** View every stock ever held across stints (with holding period, In/Out dates, and total P&L), filter all transactions, or export multi-sheet ranked `.xlsx` snapshots.
- **Tax Logs & Slabs:** Inspect April Financial-Year FIFO capital gains calculations across Indian equity tax rules (2012, 2018 grandfathering, and July-2024 `20%` STCG / `12.5%` LTCG slabs with `₹1.25L` exemption and 8-year loss carry-forward).
