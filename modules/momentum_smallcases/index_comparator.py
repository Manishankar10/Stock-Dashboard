"""
CAPITAL DESK - MULTI-INDEX MOMENTUM COMPARISON ENGINE
File: modules/momentum_smallcases/index_comparator.py

Simulates and compares multiple momentum smallcase index universes side-by-side:
- Uses ONLY database closing prices (collection: stock_closing_prices) with zero external network requests.
- Shared Start Date and Investment Amount across all compared indices.
- Configurable per-index parameters (Universe, No. of Stocks, Exit Regime, Rebalance Day, Trim Existing Stock, Trading Days per Month).
- Evaluates full portfolio milestone series, drawdowns, and KPIs.
"""

import logging
import math
import re
from datetime import date, datetime

from modules.momentum_smallcases.momentum_smallcases_calculator import (
    DEFAULT_FORMULA,
    TRANSACTION_FEE_RATE,
    prewarm_stock_prices_cache,
    clear_db_prices_cache,
    get_stock_closing_prices_from_db,
    get_next_trading_day,
    get_official_trading_holidays,
    calculate_stock_momentum_metrics,
    evaluate_formula_score,
    execute_init_run,
    execute_rebalance_run,
    filter_constituents_for_window,
    normalize_trading_days_mode,
    parse_date_fast,
)
from modules.momentum_smallcases.momentum_smallcases_store import (
    get_strategy_index_constituents,
    get_multi_index_constituents,
    parse_multi_index_selection,
    is_multi_index_selection,
    resolve_multi_index_metadata,
    build_multi_index_param_token,
    calculate_strategy_next_rebalance,
)
from modules.momentum_smallcases.momentum_smallcases_chart import (
    _compute_performance_kpis,
)
from modules.momentum_smallcases.equity_tax_calculator import (
    coerce_apply_tax,
    load_listed_equity_tax_slabs,
    prepare_rebalance_tax_context,
    finalize_rebalance_tax_state,
)

logger = logging.getLogger("momentum_smallcases.comparator")

COMPARISON_PALETTE = [
    "#3b82f6",  # 0: Blue
    "#10b981",  # 1: Emerald
    "#f59e0b",  # 2: Amber
    "#ec4899",  # 3: Pink
    "#8b5cf6",  # 4: Purple
    "#06b6d4",  # 5: Cyan
    "#ef4444",  # 6: Red
    "#14b8a6",  # 7: Teal
    "#f97316",  # 8: Orange
    "#6366f1",  # 9: Indigo
    "#84cc16",  # 10: Lime
    "#d946ef",  # 11: Fuchsia
    "#0284c7",  # 12: Sky Blue
    "#e11d48",  # 13: Rose
    "#eab308",  # 14: Yellow
    "#22c55e",  # 15: Green
    "#a855f7",  # 16: Violet
    "#38bdf8",  # 17: Light Blue
    "#fb923c",  # 18: Coral
    "#4ade80",  # 19: Mint
    "#c084fc",  # 20: Lavender
    "#f43f5e",  # 21: Watermelon
    "#2dd4bf",  # 22: Aqua
    "#fbbf24",  # 23: Marigold
    "#818cf8",  # 24: Periwinkle
]

# Zero server-side memory: comparison simulations are calculated statelessly on-demand.
# The client browser identifies newly added/searched indices and retains results for comparison.

def clear_comparison_cache():
    """No-op: Server stores zero comparison simulation results in memory."""
    return 0


def _parse_date_flexible(d_str, default_date=None):
    """Parses date string flexibly supporting YYYY-MM-DD, DD-MM-YYYY, DD/MM/YYYY, etc."""
    if not d_str:
        return default_date or date.today()
    parsed = parse_date_fast(d_str)
    if parsed is not None:
        return parsed
    s = str(d_str).strip()
    clean = re.sub(r'[^0-9\-\/\.]', '', s)
    for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%Y/%m/%d", "%d/%m/%Y", "%Y.%m.%d", "%d.%m.%Y"):
        try:
            return datetime.strptime(clean[:10], fmt).date()
        except Exception:
            pass
    return default_date or date.today()


def _parse_and_validate_start_date(d_str, default_date=None):
    """
    Parses start date and enforces business rules:
    - Minimum start date is 2013-01-01 (data availability); clamped to 2013-01-01 if prior.
    - Supports ANY calendar day of the month (Pattern 2 daily bars).
    """
    parsed = _parse_date_flexible(d_str, default_date or date(2024, 1, 1))
    min_date = date(2013, 1, 1)
    if parsed < min_date:
        logger.info(f"Start date {parsed.isoformat()} is prior to 2013-01-01; clamping to {min_date.isoformat()}")
        parsed = min_date
    return parsed


def _parse_fee_pct(common_config):
    """
    Parses shared comparison Fees % cleanly (defaulting to TRANSACTION_FEE_RATE * 100 = 0.10%).
    Allows explicit 0 / 0.0 for zero-fee simulations while rejecting negative or >100% rates.
    """
    raw = None
    if isinstance(common_config, dict):
        for key in ("fee_pct", "fees_pct", "fee_percent"):
            if key in common_config and common_config.get(key) is not None and str(common_config.get(key)).strip() != "":
                raw = common_config.get(key)
                break
    if raw is None:
        return round(TRANSACTION_FEE_RATE * 100.0, 4)
    try:
        fee_pct = float(raw)
    except (TypeError, ValueError):
        raise ValueError("Fees (%) must be a valid number between 0 and 100.")
    if not math.isfinite(fee_pct) or fee_pct < 0.0 or fee_pct > 100.0:
        raise ValueError("Fees (%) must be between 0% and 100%.")
    return round(fee_pct, 4)


def _resolve_comparator_row_meta_multi(idx_cfg, username=None):
    """
    Separate helper for multi-index comparison rows: resolves combined ID, '+'-joined name,
    index_type='multi', selected_indices list, and merges deduplicated constituents cleanly.
    """
    parsed = parse_multi_index_selection(
        selected_indices=idx_cfg.get("selected_indices"),
        index_id=idx_cfg.get("index_id"),
        index_type=idx_cfg.get("index_type"),
        index_name=idx_cfg.get("index_name"),
        username=username,
    )
    meta = resolve_multi_index_metadata(parsed, username=username)
    constituents = get_multi_index_constituents(meta["selected_indices"], username=username) or []
    return {
        "index_id": meta["index_id"],
        "index_name": str(idx_cfg.get("index_name") or "").strip() or meta["index_name"],
        "index_type": "multi",
        "selected_indices": meta["selected_indices"],
        "constituents": constituents,
        "cache_key": build_multi_index_param_token(meta["selected_indices"]),
    }


def _make_sim_cache_key(start_d, cutoff_d, amount_to_invest, stepup_amount, idx_cfg, fee_pct=None):
    """Generates an immutable tuple key representing the exact input parameters for one index."""
    if fee_pct is None:
        fee_pct = round(TRANSACTION_FEE_RATE * 100.0, 4)
    parsed_sel = parse_multi_index_selection(
        selected_indices=idx_cfg.get("selected_indices"),
        index_id=idx_cfg.get("index_id"),
        index_type=idx_cfg.get("index_type"),
        index_name=idx_cfg.get("index_name"),
    )
    if is_multi_index_selection(selected_indices=parsed_sel):
        idx_id = build_multi_index_param_token(parsed_sel)
    else:
        idx_id = str(idx_cfg.get("index_id") or "").strip().upper()
    no_of_stocks = int(idx_cfg.get("no_of_stocks") or 12)
    exit_regime = int(idx_cfg.get("exit_regime_ranking") or 22)
    rebal_day = int(idx_cfg.get("rebalance_day") or 21)
    trim_existing = idx_cfg.get("trim_existing") in (True, "yes", "true", "1")
    trading_days = normalize_trading_days_mode(idx_cfg.get("trading_days_per_month"), default=21)
    formula_str = str(idx_cfg.get("formula") or DEFAULT_FORMULA).strip()
    return (
        start_d.isoformat(),
        cutoff_d.isoformat(),
        round(float(amount_to_invest), 2),
        round(float(stepup_amount), 2),
        round(float(fee_pct), 4),
        idx_id,
        no_of_stocks,
        exit_regime,
        rebal_day,
        trim_existing,
        trading_days,
        formula_str
    )


def run_index_comparison_simulation(common_config, index_configs, username=None):
    """
    Executes an in-memory stateless simulation comparing multiple index configurations.
    Uses Pattern 2: MongoDB server-side $filter projection for exact daily prices in window.
    Zero server-side caching: newly searched indices are requested by client browser and combined there.
    Frees all temporary prices from server memory immediately upon completion.
    """
    if not index_configs:
        raise ValueError("At least one index configuration is required for comparison.")

    # 1. Parse common settings flexibly
    start_d = _parse_and_validate_start_date(common_config.get("start_date"), date(2024, 1, 1))
    cutoff_d = _parse_date_flexible(common_config.get("cutoff_date"), date.today())
    if start_d > cutoff_d:
        return {
            "success": False,
            "error": f"Start Date ({start_d.strftime('%d-%b-%Y')}) cannot be after Cutoff Date ({cutoff_d.strftime('%d-%b-%Y')}).",
            "results": [],
            "summary": []
        }

    amount_to_invest = float(common_config.get("amount_to_invest") or 100000.0)
    if amount_to_invest <= 0:
        amount_to_invest = 100000.0

    stepup_amount = float(common_config.get("stepup_amount") or 0.0)
    if stepup_amount < 0:
        stepup_amount = 0.0

    fee_pct = _parse_fee_pct(common_config)
    fee_rate = fee_pct / 100.0
    apply_tax = coerce_apply_tax(common_config.get("apply_tax"), default=False)
    tax_slabs = load_listed_equity_tax_slabs() if apply_tax else None

    results = []
    try:
        all_constituents_by_row_key = {}
        resolved_row_metas = {}
        all_symbols_to_warm = set()

        for i, idx_cfg in enumerate(index_configs):
            if not isinstance(idx_cfg, dict):
                continue
            parsed_sel = parse_multi_index_selection(
                selected_indices=idx_cfg.get("selected_indices"),
                index_id=idx_cfg.get("index_id"),
                index_type=idx_cfg.get("index_type"),
                index_name=idx_cfg.get("index_name"),
                username=username,
            )
            if is_multi_index_selection(selected_indices=parsed_sel):
                multi_info = _resolve_comparator_row_meta_multi(idx_cfg, username=username)
                constituents = multi_info["constituents"]
                row_key = multi_info["cache_key"]
                resolved_row_metas[i] = multi_info
            else:
                idx_id = parsed_sel[0]["index_id"] if parsed_sel else idx_cfg.get("index_id")
                idx_type = (parsed_sel[0]["index_type"] if parsed_sel else None) or idx_cfg.get("index_type")
                if not idx_type:
                    idx_type = "manual" if str(idx_id).startswith("midx_") else "nifty"
                constituents = get_strategy_index_constituents(idx_id, idx_type, username=username) or []
                if not constituents:
                    fallback_type = "nifty" if idx_type == "manual" else "manual"
                    constituents = get_strategy_index_constituents(idx_id, fallback_type, username=username) or []
                row_key = f"single:{idx_id}:{idx_type}"
                resolved_row_metas[i] = {
                    "index_id": idx_id,
                    "index_name": idx_cfg.get("index_name") or idx_id,
                    "index_type": idx_type,
                    "selected_indices": parsed_sel if parsed_sel else None,
                    "cache_key": row_key,
                }
            all_constituents_by_row_key[row_key] = constituents

            # Only prewarm symbols whose [date_added, date_exited) interval overlaps [start_d, cutoff_d]
            window_constituents = filter_constituents_for_window(constituents, start_d, cutoff_d)
            for c in window_constituents:
                if isinstance(c, dict) and c.get("symbol"):
                    all_symbols_to_warm.add(c["symbol"])
                elif isinstance(c, str):
                    all_symbols_to_warm.add(c)

        if all_symbols_to_warm:
            import datetime as _dt
            earliest_needed = (start_d - _dt.timedelta(days=460)).isoformat()
            cutoff_needed = cutoff_d.isoformat()
            prewarm_stock_prices_cache(all_symbols_to_warm, min_date=earliest_needed, max_date=cutoff_needed)

        holidays_set = get_official_trading_holidays()
        used_colors = set()
        for i, idx_cfg in enumerate(index_configs):
            if not isinstance(idx_cfg, dict):
                continue
            cfg_id = idx_cfg.get("id") or f"idx_{i+1}"
            user_color = (idx_cfg.get("color") or "").strip().lower()
            if user_color and user_color not in used_colors:
                color = idx_cfg.get("color")
            else:
                color = next((c for c in COMPARISON_PALETTE if c.lower() not in used_colors), None)
                if not color:
                    hue = round((i * 137.508) % 360)
                    color = f"hsl({hue}, 80%, 50%)"
            used_colors.add(color.lower())

            row_meta = resolved_row_metas.get(i) or {}
            idx_id = row_meta.get("index_id") or idx_cfg.get("index_id")
            idx_name = row_meta.get("index_name") or idx_cfg.get("index_name") or idx_id
            idx_type = row_meta.get("index_type") or idx_cfg.get("index_type") or "nifty"
            sel_indices = row_meta.get("selected_indices")
            no_of_stocks = int(idx_cfg.get("no_of_stocks") or 12)
            exit_regime = int(idx_cfg.get("exit_regime_ranking") or 22)
            rebal_day = int(idx_cfg.get("rebalance_day") or 21)
            rebal_day = max(1, min(28, rebal_day))
            trim_existing = idx_cfg.get("trim_existing") in (True, "yes", "true", "1")
            trading_days_per_month = normalize_trading_days_mode(idx_cfg.get("trading_days_per_month"), default=21)
            formula_str = (idx_cfg.get("formula") or DEFAULT_FORMULA).strip()

            constituents = all_constituents_by_row_key.get(row_meta.get("cache_key")) or []
            if not constituents:
                logger.warning(f"No constituents found for index '{idx_name}' ({idx_id}); skipping.")
                continue

            try:
                sim_result = _simulate_single_index(
                    index_id=idx_id,
                    index_name=idx_name,
                    constituents=constituents,
                    start_date=start_d,
                    cutoff_date=cutoff_d,
                    amount_to_invest=amount_to_invest,
                    no_of_stocks=no_of_stocks,
                    exit_regime_ranking=exit_regime,
                    rebalance_day=rebal_day,
                    trim_existing=trim_existing,
                    trading_days_per_month=trading_days_per_month,
                    formula_str=formula_str,
                    color=color,
                    cfg_id=cfg_id,
                    stepup_amount=stepup_amount,
                    holidays_set=holidays_set,
                    fee_rate=fee_rate,
                    apply_tax=apply_tax,
                    tax_slabs=tax_slabs,
                )
                if sim_result:
                    sim_result["index_type"] = idx_type
                    if isinstance(sim_result.get("config"), dict):
                        sim_result["config"]["index_type"] = idx_type
                        if sel_indices and len(sel_indices) > 1:
                            sim_result["config"]["selected_indices"] = sel_indices
                    if sel_indices and len(sel_indices) > 1:
                        sim_result["selected_indices"] = sel_indices
                    results.append(sim_result)
            except Exception as e:
                logger.error(f"Error simulating index '{idx_name}': {e}", exc_info=True)
    finally:
        # Guarantee zero server-side memory retention: immediately clear prices cache
        clear_db_prices_cache()

    # 5. Build summary comparison matrix
    summary_rows = []
    for res in results:
        kpis = res.get("kpis", {})
        cfg = res.get("config", {})
        pts = res.get("points", [])
        total_invested = pts[-1]["invested"] if pts else amount_to_invest
        final_val = kpis.get("current_value") or (pts[-1]["portfolio_value"] if pts else total_invested)
        tot_pnl = kpis.get("total_return_amount", round(final_val - total_invested, 2))
        tot_pnl_pct = kpis.get("total_return_percent", round((tot_pnl / total_invested) * 100.0, 2) if total_invested > 0 else 0.0)
        max_dd = kpis.get("max_drawdown", {})
        max_below = kpis.get("max_drilldown_below_investment", {})

        summary_rows.append({
            "id": res.get("id", f"idx_{len(summary_rows)+1}"),
            "index_id": res.get("index_id", ""),
            "index_name": res.get("index_name", "Index"),
            "index_type": res.get("index_type", "nifty"),
            **({"selected_indices": res["selected_indices"]} if res.get("selected_indices") else {}),
            "color": res.get("color", "#3b82f6"),
            "no_of_stocks": cfg.get("no_of_stocks"),
            "exit_regime_ranking": cfg.get("exit_regime_ranking"),
            "rebalance_day": cfg.get("rebalance_day"),
            "trim_existing": cfg.get("trim_existing"),
            "trading_days_per_month": cfg.get("trading_days_per_month"),
            "final_valuation": round(final_val, 2),
            "total_invested": round(total_invested, 2),
            "stepup_amount": stepup_amount,
            "total_pnl": round(tot_pnl, 2),
            "total_pnl_percent": round(tot_pnl_pct, 2),
            "cagr": round(kpis.get("cagr", tot_pnl_pct), 2),
            "max_drawdown_percent": round(max_dd.get("max_drawdown_percent", 0.0), 2),
            "max_drawdown_amount": round(max_dd.get("drawdown_amount", 0.0), 2),
            "max_drawdown_peak_date": max_dd.get("peak_date"),
            "max_drawdown_trough_date": max_dd.get("trough_date"),
            "max_below_investment_percent": round(max_below.get("max_deficit_percent", 0.0), 2),
            "max_below_investment_amount": round(max_below.get("max_deficit_amount", 0.0), 2),
            "max_below_investment_date": max_below.get("date"),
            "win_rate": round(kpis.get("win_rate", 0.0), 2),
            "rebalances_count": res.get("rebalances_count", 0),
            "total_buys": res.get("total_buys", 0),
            "total_sells": res.get("total_sells", 0),
            "total_trades": res.get("total_trades", 0),
            "unique_stocks_count": res.get("unique_stocks_count", 0),
            "constituents_count": res.get("constituents_count", 0),
            "fees_paid": round(res.get("total_fees", 0.0), 2),
            "fee_pct": round(cfg.get("fee_pct", fee_pct), 4),
            "apply_tax": bool(cfg.get("apply_tax", apply_tax)),
            "taxes_paid": round(res.get("total_taxes_paid", 0.0), 2),
            "pending_tax_liability": round(res.get("pending_tax_liability", 0.0), 2),
            "carry_forward_loss": round(res.get("carry_forward_loss", 0.0), 2),
        })

    if not results:
        return {
            "success": False,
            "error": f"No simulation data could be generated for the selected indices starting from {start_d.strftime('%d-%b-%Y')}. Please verify that the start date is within the available price history.",
            "results": [],
            "summary": []
        }

    # Sort summary by total_pnl_percent descending
    summary_rows.sort(key=lambda x: x.get("total_pnl_percent", 0.0), reverse=True)

    # Assign rank
    for rank_idx, row in enumerate(summary_rows):
        row["rank"] = rank_idx + 1

    return {
        "success": True,
        "common": {
            "start_date": start_d.isoformat(),
            "cutoff_date": cutoff_d.isoformat(),
            "amount_to_invest": amount_to_invest,
            "stepup_amount": stepup_amount,
            "fee_pct": fee_pct,
            "apply_tax": apply_tax,
        },
        "results": results,
        "summary": summary_rows,
        "count": len(results)
    }


def _simulate_single_index(
    index_id,
    index_name,
    constituents,
    start_date,
    cutoff_date,
    amount_to_invest,
    no_of_stocks,
    exit_regime_ranking,
    rebalance_day,
    trim_existing,
    trading_days_per_month,
    formula_str,
    color,
    cfg_id,
    stepup_amount=0.0,
    holidays_set=None,
    fee_rate=TRANSACTION_FEE_RATE,
    apply_tax=False,
    tax_slabs=None,
):
    """
    Simulates portfolio evolution for one index from start_date to cutoff_date.
    Uses ONLY DB data from collection 'stock_closing_prices'.
    """
    if holidays_set is None:
        holidays_set = get_official_trading_holidays()
    fee_rate = max(0.0, float(TRANSACTION_FEE_RATE if fee_rate is None else fee_rate))
    fee_pct = round(fee_rate * 100.0, 4)

    # Determine initial execution date
    init_d, was_moved = get_next_trading_day(start_date, holidays_set=holidays_set)
    if init_d > cutoff_date:
        logger.warning(f"Init date {init_d} is after cutoff date {cutoff_date} for index '{index_name}'")
        return None

    # Step 1: Initial Portfolio Execution (Rank universe on init_d using DB data only)
    ranked_init, eligible_count, meta_init = _evaluate_universe_db_only(
        constituents=constituents,
        target_date=init_d,
        formula_str=formula_str,
        no_of_stocks=no_of_stocks,
        exit_regime_ranking=exit_regime_ranking,
        trading_days_per_month=trading_days_per_month
    )

    if not ranked_init:
        # Check if index has delayed start due to constituent stock entered dates / price available dates
        earliest_eff = meta_init.get("earliest_effective_date") if meta_init else None
        if earliest_eff and earliest_eff > init_d and earliest_eff <= cutoff_date:
            logger.info(f"Index '{index_name}' constituents entered / have price data after {init_d}; delayed start to {earliest_eff}")
            delayed_init_d, _ = get_next_trading_day(earliest_eff, holidays_set=holidays_set)
            if delayed_init_d <= cutoff_date:
                ranked_init, eligible_count, meta_init = _evaluate_universe_db_only(
                    constituents=constituents,
                    target_date=delayed_init_d,
                    formula_str=formula_str,
                    no_of_stocks=no_of_stocks,
                    exit_regime_ranking=exit_regime_ranking,
                    trading_days_per_month=trading_days_per_month
                )
                if ranked_init:
                    init_d = delayed_init_d

    if not ranked_init:
        logger.warning(f"No ranked stocks found for index '{index_name}' on init date {init_d}")
        return None

    init_portfolio = execute_init_run(
        ranked_stocks=ranked_init,
        amount_to_invest=amount_to_invest,
        no_of_stocks=no_of_stocks,
        fee_rate=fee_rate,
    )

    current_holdings = init_portfolio["holdings"]
    current_wallet = init_portfolio["wallet_balance"]
    total_capital = amount_to_invest
    total_fees = init_portfolio.get("fees_paid", 0.0)

    # Track trade counts (buys/sells) and unique transacted stocks
    total_buys = len([h for h in current_holdings if h.get("quantity", 0) > 0])
    total_sells = 0
    unique_stocks = set(h["symbol"] for h in current_holdings if h.get("symbol") and h.get("quantity", 0) > 0)

    # Milestone points for time series chart
    points = []
    # If simulation started before actual constituent entry date, record initial cash holding at start_date
    if start_date < init_d:
        points.append({
            "date": start_date.isoformat(),
            "portfolio_value": amount_to_invest,
            "invested": amount_to_invest,
            "wallet_balance": amount_to_invest,
            "holdings_count": 0,
            "eligible_count": 0,
            "milestone_type": "START",
            "milestone_label": f"Start Cash ({start_date.strftime('%d-%b-%Y')})",
            "pnl": 0.0,
            "pnl_percent": 0.0,
            "change_amount": 0.0,
            "change_percent": 0.0
        })

    init_holdings_summary = [
        {
            "symbol": h["symbol"],
            "quantity": h["quantity"],
            "buy_price": h["buy_price"],
            "current_price": h["current_price"],
            "invested": h["invested"],
            "current_value": h["current_value"],
            "weight_percent": h.get("weight_percent", 0)
        }
        for h in current_holdings
    ]
    init_txs = [
        {
            "symbol": h["symbol"],
            "action": "BUY",
            "action_label": f"BUY ({h['quantity']})",
            "quantity": h["quantity"],
            "price": h["buy_price"],
            "amount": h["invested"],
            "fee": round(float(h["invested"]) * fee_rate, 2),
        }
        for h in current_holdings
    ]

    points.append({
        "date": init_d.isoformat(),
        "portfolio_value": init_portfolio["total_portfolio_value"],
        "invested": total_capital,
        "wallet_balance": current_wallet,
        "holdings_count": len(current_holdings),
        "eligible_count": eligible_count,
        "milestone_type": "INIT",
        "milestone_label": f"Init ({init_d.strftime('%d-%b-%Y')})",
        "fees_paid": round(init_portfolio.get("fees_paid", 0.0), 2),
        "pnl": 0.0,
        "pnl_percent": 0.0,
        "change_amount": 0.0,
        "change_percent": 0.0,
        "holdings": init_holdings_summary,
        "transactions": init_txs
    })

    sim_tax_strategy = {
        "apply_tax": bool(apply_tax),
        "runs": [
            {
                "run_id": "sim_init",
                "run_type": "INIT",
                "title": "Init",
                "executed_date": init_d.isoformat(),
                "transactions": init_portfolio.get("transactions", init_txs),
                "portfolio_snapshot": init_portfolio,
            }
        ],
        "tax_state": None,
    }
    sim_tax_logs = []
    total_taxes_paid = 0.0
    pending_tax_liability = 0.0
    carry_forward_loss = 0.0

    # Step 2: Scheduled Monthly Rebalances
    current_sim_date = init_d
    rebalance_dates = []
    # Dynamic rebalance limit: allow full historical span from 2012 up to cutoff_date without capping
    year_diff = max(1, cutoff_date.year - init_d.year + 1)
    max_rebal_runs = max(240, year_diff * 14)

    while len(rebalance_dates) < max_rebal_runs:
        _, next_rebal_d, _ = calculate_strategy_next_rebalance(current_sim_date, rebalance_day, holidays_set=holidays_set)
        if not next_rebal_d or next_rebal_d > cutoff_date:
            break
        if rebalance_dates and next_rebal_d <= rebalance_dates[-1]:
            break

        rebalance_dates.append(next_rebal_d)
        current_sim_date = next_rebal_d

        # Rank universe on rebalance date using DB closing prices
        ranked_reb, eligible_count_reb, meta_reb = _evaluate_universe_db_only(
            constituents=constituents,
            target_date=next_rebal_d,
            formula_str=formula_str,
            no_of_stocks=no_of_stocks,
            exit_regime_ranking=exit_regime_ranking,
            trading_days_per_month=trading_days_per_month
        )

        if not ranked_reb:
            continue

        if stepup_amount > 0:
            total_capital = round(total_capital + stepup_amount, 2)

        tax_ctx = None
        if apply_tax:
            tax_ctx = prepare_rebalance_tax_context(
                sim_tax_strategy,
                exec_date=next_rebal_d,
                apply_tax=True,
                slabs=tax_slabs,
            )

        rebal_portfolio = execute_rebalance_run(
            ranked_stocks=ranked_reb,
            previous_holdings=current_holdings,
            previous_wallet=current_wallet,
            stepup_amount=stepup_amount,
            no_of_stocks=no_of_stocks,
            exit_regime_ranking=exit_regime_ranking,
            target_date=next_rebal_d,
            all_universe_stocks=meta_reb.get("all_stocks"),
            total_capital=total_capital,
            trim_existing=trim_existing,
            fee_rate=fee_rate,
            pending_tax_amount=(tax_ctx["pending_tax_before_rebalance"] if tax_ctx else 0.0),
        )

        run_tax_summary = None
        if apply_tax and tax_ctx is not None:
            rebal_num = len(rebalance_dates)
            tax_final = finalize_rebalance_tax_state(
                tax_ctx,
                rebal_portfolio,
                run_id=f"sim_rebal_{rebal_num}",
                run_number=rebal_num,
                run_title=f"Rebalance #{rebal_num}",
                exec_date=next_rebal_d,
            )
            sim_tax_strategy["tax_state"] = tax_final["tax_state"]
            total_taxes_paid = tax_final["total_taxes_paid"]
            pending_tax_liability = tax_final["pending_tax_liability"]
            carry_forward_loss = tax_final["carry_forward_loss"]
            if tax_final["new_tax_logs"]:
                sim_tax_logs.extend(tax_final["new_tax_logs"])
            run_tax_summary = tax_final["run_tax_summary"]
            sim_tax_strategy["runs"].append({
                "run_id": f"sim_rebal_{rebal_num}",
                "run_type": "REBALANCE",
                "title": f"Rebalance #{rebal_num}",
                "executed_date": next_rebal_d.isoformat(),
                "transactions": rebal_portfolio.get("transactions", []),
                "exited_stocks": rebal_portfolio.get("exited_stocks", []),
                "portfolio_snapshot": rebal_portfolio,
            })

        current_holdings = rebal_portfolio["holdings"]
        current_wallet = rebal_portfolio["wallet_balance"]
        total_fees += rebal_portfolio.get("fees_paid", 0.0)

        # Track buy/sell transactions and unique stocks from this rebalance
        for tx in rebal_portfolio.get("transactions", []):
            act = tx.get("action")
            sym = tx.get("symbol")
            if sym:
                unique_stocks.add(sym)
            if act == "BUY":
                total_buys += 1
            elif act == "SELL":
                total_sells += 1

        rebal_holdings_summary = [
            {
                "symbol": h["symbol"],
                "quantity": h["quantity"],
                "buy_price": h.get("buy_price", 0),
                "current_price": h["current_price"],
                "invested": h["invested"],
                "current_value": h["current_value"],
                "weight_percent": h.get("weight_percent", 0)
            }
            for h in current_holdings
        ]

        points.append({
            "date": next_rebal_d.isoformat(),
            "portfolio_value": rebal_portfolio["total_portfolio_value"],
            "invested": total_capital,
            "wallet_balance": current_wallet,
            "holdings_count": len(current_holdings),
            "eligible_count": eligible_count_reb,
            "milestone_type": "REBALANCE",
            "milestone_label": f"Rebal #{len(rebalance_dates)} ({next_rebal_d.strftime('%d-%b-%Y')})",
            "stepup_amount": stepup_amount,
            "fees_paid": round(rebal_portfolio.get("fees_paid", 0.0), 2),
            "tax_deducted": round(rebal_portfolio.get("tax_deducted", 0.0), 2),
            "tax_summary": run_tax_summary,
            "pnl": round(rebal_portfolio["total_portfolio_value"] - total_capital, 2),
            "pnl_percent": round(((rebal_portfolio["total_portfolio_value"] - total_capital) / total_capital) * 100.0, 2) if total_capital > 0 else 0.0,
            "change_amount": 0.0,
            "change_percent": 0.0,
            "holdings": rebal_holdings_summary,
            "transactions": rebal_portfolio.get("transactions", []),
            "changes": rebal_portfolio.get("changes", {})
        })

    # Step 3: Latest Cutoff Date Valuation (if later than last milestone)
    if points and points[-1]["date"] < cutoff_date.isoformat():
        # Value current holdings at cutoff_date closing prices from DB
        cutoff_invested = total_capital
        cutoff_curr_val = 0.0
        for h in current_holdings:
            sym = h.get("symbol")
            qty = int(h.get("quantity", 0))
            if qty <= 0:
                continue
            db_series = get_stock_closing_prices_from_db(sym, cutoff_date.isoformat())
            price = None
            if db_series and len(db_series) > 0:
                last_elem = db_series[-1]
                if isinstance(last_elem, (list, tuple)) and len(last_elem) > 1:
                    price = last_elem[1]
                elif isinstance(last_elem, (int, float)):
                    price = float(last_elem)
            if price is None:
                price = float(h.get("current_price", h.get("buy_price", 0.0)))
            cutoff_curr_val += (qty * price)

        cutoff_total_val = round(cutoff_curr_val + current_wallet, 2)
        cutoff_pnl = round(cutoff_total_val - cutoff_invested, 2)
        cutoff_pnl_pct = round((cutoff_pnl / cutoff_invested) * 100.0, 2) if cutoff_invested > 0 else 0.0

        points.append({
            "date": cutoff_date.isoformat(),
            "portfolio_value": cutoff_total_val,
            "invested": cutoff_invested,
            "wallet_balance": current_wallet,
            "holdings_count": len(current_holdings),
            "eligible_count": points[-1].get("eligible_count", len(constituents)) if points else len(constituents),
            "milestone_type": "LATEST",
            "milestone_label": f"Latest ({cutoff_date.strftime('%d-%b-%Y')})",
            "pnl": cutoff_pnl,
            "pnl_percent": cutoff_pnl_pct
        })

    # Step 4: Compute Performance KPIs
    kpis = _compute_performance_kpis(points)

    total_trades = total_buys + total_sells
    unique_stocks_count = len(unique_stocks)

    kpis["total_buys"] = total_buys
    kpis["total_sells"] = total_sells
    kpis["total_trades"] = total_trades
    kpis["unique_stocks_count"] = unique_stocks_count
    kpis["unique_stocks"] = sorted(list(unique_stocks))
    kpis["total_fees"] = round(total_fees, 2)
    kpis["fee_pct"] = fee_pct
    kpis["apply_tax"] = bool(apply_tax)
    kpis["total_taxes_paid"] = round(total_taxes_paid, 2)
    kpis["pending_tax_liability"] = round(pending_tax_liability, 2)
    kpis["carry_forward_loss"] = round(carry_forward_loss, 2)

    return {
        "id": cfg_id,
        "index_id": index_id,
        "index_name": index_name,
        "color": color,
        "config": {
            "index_id": index_id,
            "index_name": index_name,
            "no_of_stocks": no_of_stocks,
            "exit_regime_ranking": exit_regime_ranking,
            "rebalance_day": rebalance_day,
            "trim_existing": trim_existing,
            "trading_days_per_month": trading_days_per_month,
            "formula": formula_str,
            "fee_pct": fee_pct,
            "apply_tax": bool(apply_tax),
        },
        "points": points,
        "kpis": kpis,
        "rebalances_count": len(rebalance_dates),
        "total_buys": total_buys,
        "total_sells": total_sells,
        "total_trades": total_trades,
        "unique_stocks_count": unique_stocks_count,
        "unique_stocks": sorted(list(unique_stocks)),
        "constituents_count": len(constituents),
        "total_fees": round(total_fees, 2),
        "total_taxes_paid": round(total_taxes_paid, 2),
        "pending_tax_liability": round(pending_tax_liability, 2),
        "carry_forward_loss": round(carry_forward_loss, 2),
        "tax_logs": sim_tax_logs,
    }


def _evaluate_universe_db_only(
    constituents,
    target_date,
    formula_str,
    no_of_stocks,
    exit_regime_ranking,
    trading_days_per_month=21
):
    """
    Evaluates and ranks constituent stocks on target_date using ONLY DB closing prices.
    Returns: (displayed_stocks, eligible_count, meta_dict)
    """
    from modules.momentum_smallcases.momentum_smallcases_calculator import (
        filter_universe_by_date_with_meta
    )

    eligible_symbols, date_info = filter_universe_by_date_with_meta(constituents, target_date)
    if not eligible_symbols:
        return [], 0, date_info

    calculated_stocks = []
    failed_symbols = []

    def _eval(sym):
        try:
            # calculate_stock_momentum_metrics reads DB cache (db_prices_cache) first with zero network calls
            metrics = calculate_stock_momentum_metrics(
                sym, target_date, in_trading_hours=False, trading_days_per_month=trading_days_per_month, db_only=True
            )
            if metrics:
                score = evaluate_formula_score(metrics, formula_str)
                metrics["total_score"] = score
                return (sym, metrics)
        except Exception as e:
            logger.warning(f"DB evaluation error for {sym} on {target_date}: {e}")
        return (sym, None)

    # In-memory sequential evaluation (sub-millisecond lookups from _db_prices_cache)
    for sym in eligible_symbols:
        s, r = _eval(sym)
        if r:
            calculated_stocks.append(r)
        else:
            failed_symbols.append(sym)

    # Sort descending by momentum formula score
    calculated_stocks.sort(key=lambda x: x["total_score"], reverse=True)

    # Assign ranks
    for idx, s in enumerate(calculated_stocks):
        s["rank"] = idx + 1
        s["is_top_pick"] = (s["rank"] <= no_of_stocks)
        s["is_exit_regime"] = (no_of_stocks < s["rank"] <= exit_regime_ranking)
        s["is_excluded"] = (s["rank"] > exit_regime_ranking)

    display_limit = exit_regime_ranking + 15
    displayed_stocks = calculated_stocks[:display_limit]

    meta = dict(date_info)
    meta["all_stocks"] = calculated_stocks
    meta["failed_symbols"] = failed_symbols
    meta["calculated_count"] = len(calculated_stocks)

    return displayed_stocks, len(eligible_symbols), meta
