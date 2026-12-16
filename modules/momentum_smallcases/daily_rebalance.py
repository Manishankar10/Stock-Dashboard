"""
CAPITAL DESK - OPTIONAL DAILY REBALANCE MODULE (ISOLATED / CUTTABLE)
Location: modules/momentum_smallcases/daily_rebalance.py

Self-contained Daily Rebalance engine:
- Completely isolated from Monthly Rebalance, Withdrawal, Tax, and Comparator logic.
- Set DAILY_REBALANCE_ENABLED = False (or remove imports/hooks) to cut this functionality cleanly.
- Computes trading-day-only daily rebalances starting from the last monthly rebalance date
  (or Init if no monthly rebalance yet) up to the current date, comparing Day #1 against
  the last monthly rebalance, Day #2 against Day #1, and so on.
- Stores only the 4 requested structures per trading day:
  1. Timeline metadata (trading days only)
  2. Rebalance Data (added, removed, retained)
  3. Portfolio Holdings Snapshot
  4. Exited Stocks
- Automatically cleared whenever a Monthly Rebalance, Init, Delete, or Reset runs.
"""

import copy
import json
import logging
import os
import uuid
from datetime import datetime, timedelta

from modules.common.ist_datetime import now_ist

# Master kill switch — set to False to cut this feature instantly without touching monthly code.
DAILY_REBALANCE_ENABLED = True
DAILY_RUNS_COLLECTION = "momentum_smallcase_daily_runs"

logger = logging.getLogger("momentum_smallcases.daily_rebalance")


def _fallback_filepath(username):
    from modules.momentum_smallcases.momentum_smallcases_store import _DATA_DIR, _safe_user

    safe_u = _safe_user(username)
    return os.path.join(_DATA_DIR, "data", f"momentum_daily_rebalances_{safe_u}.json")


def _load_fallback_map(username):
    path = _fallback_filepath(username)
    if os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, dict) else {}
        except Exception:
            pass
    return {}


def _save_fallback_map(username, data_map):
    path = _fallback_filepath(username)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data_map or {}, f, indent=2, ensure_ascii=False)


def clear_strategy_daily_rebalances(strategy_id, username=None):
    """Deletes stored daily rebalance timeline for a single strategy."""
    if not strategy_id:
        return False
    sid = str(strategy_id).strip()
    deleted = False
    try:
        import db_store

        if db_store.db is not None:
            res = db_store.db[DAILY_RUNS_COLLECTION].delete_many({"strategy_id": sid})
            deleted = res.deleted_count > 0
    except Exception as e:
        logger.warning(f"MongoDB clear_strategy_daily_rebalances fallback for {sid}: {e}")

    try:
        fmap = _load_fallback_map(username)
        if sid in fmap:
            fmap.pop(sid, None)
            _save_fallback_map(username, fmap)
            deleted = True
    except Exception:
        pass
    return deleted


def clear_all_daily_rebalances(username=None):
    """Deletes all stored daily rebalance timelines for a user (used on full momentum reset)."""
    from modules.momentum_smallcases.momentum_smallcases_store import _resolve_username, _safe_user

    user = _resolve_username(username)
    safe_u = _safe_user(user)
    try:
        import db_store

        if db_store.db is not None:
            db_store.db[DAILY_RUNS_COLLECTION].delete_many({"username": safe_u})
    except Exception as e:
        logger.warning(f"MongoDB clear_all_daily_rebalances fallback for {safe_u}: {e}")

    try:
        path = _fallback_filepath(user)
        if os.path.exists(path):
            os.remove(path)
    except Exception:
        pass
    return True


def _save_daily_doc(username, doc):
    from modules.momentum_smallcases.momentum_smallcases_store import _resolve_username, _safe_user

    user = _resolve_username(username)
    safe_u = _safe_user(user)
    sid = str(doc.get("strategy_id") or "").strip()
    payload = dict(doc)
    payload["_id"] = sid
    payload["username"] = safe_u

    saved_db = False
    try:
        import db_store

        if db_store.db is not None and sid:
            db_store.db[DAILY_RUNS_COLLECTION].replace_one({"_id": sid}, payload, upsert=True)
            saved_db = True
    except Exception as e:
        logger.warning(f"MongoDB _save_daily_doc fallback for {sid}: {e}")

    if not saved_db:
        fmap = _load_fallback_map(user)
        fmap[sid] = payload
        _save_fallback_map(user, fmap)


def _load_daily_doc(strategy_id, username=None):
    from modules.momentum_smallcases.momentum_smallcases_store import _resolve_username

    sid = str(strategy_id or "").strip()
    if not sid:
        return None
    try:
        import db_store

        if db_store.db is not None:
            doc = db_store.db[DAILY_RUNS_COLLECTION].find_one({"_id": sid}, {"_id": 0})
            if doc:
                return doc
    except Exception as e:
        logger.warning(f"MongoDB _load_daily_doc fallback for {sid}: {e}")

    fmap = _load_fallback_map(_resolve_username(username))
    return fmap.get(sid)


def _resolve_base_monthly_run(strategy):
    """
    Finds the latest monthly REBALANCE run (or INIT run if no monthly REBALANCE exists yet)
    to anchor Day #1 of Daily Rebalance.
    """
    from modules.momentum_smallcases.momentum_smallcases_store import _parse_store_date

    runs = strategy.get("runs") or []
    base_run = None
    for r in reversed(runs):
        if isinstance(r, dict) and str(r.get("run_type") or "").upper() == "REBALANCE":
            base_run = r
            break
    if base_run is None:
        for r in reversed(runs):
            if isinstance(r, dict) and str(r.get("run_type") or "").upper() == "INIT":
                base_run = r
                break
    if base_run is None:
        return None, None

    base_d = _parse_store_date(base_run.get("executed_date") or base_run.get("scheduled_date"))
    return base_run, base_d


def _get_trading_days_between(start_exclusive_d, end_inclusive_d, holidays_set):
    """Returns sorted trading dates strictly after start_exclusive_d up to end_inclusive_d."""
    from modules.momentum_smallcases.momentum_smallcases_calculator import is_trading_holiday

    days = []
    if start_exclusive_d is None or end_inclusive_d is None or end_inclusive_d <= start_exclusive_d:
        return days
    cur = start_exclusive_d + timedelta(days=1)
    while cur <= end_inclusive_d:
        if not is_trading_holiday(cur, holidays_set):
            days.append(cur)
        cur += timedelta(days=1)
    return days


def _resolve_snapshot_value(snapshot, fallback_capital=0.0):
    """Extracts total portfolio valuation (holdings market value + wallet balance)."""
    snap = snapshot or {}
    if snap.get("total_portfolio_value") is not None:
        return round(float(snap.get("total_portfolio_value") or 0.0), 2)
    holdings_val = sum(
        float(
            h.get("current_value")
            if h.get("current_value") is not None
            else (float(h.get("quantity") or 0) * float(h.get("current_price") or 0.0))
        )
        for h in (snap.get("holdings") or [])
    )
    wallet_val = float(snap.get("wallet_balance") or 0.0)
    if holdings_val or wallet_val:
        return round(holdings_val + wallet_val, 2)
    return round(float(fallback_capital or 0.0), 2)


def _init_month_lots(base_holdings):
    """Initializes monthly tracking lots using anchor market value (`qty * current_price`)."""
    lots = {}
    prev_h_map = {}
    for h in (base_holdings or []):
        sym = str(h.get("symbol") or "").strip().upper()
        qty = int(h.get("quantity") or 0)
        if not sym or qty <= 0:
            continue
        anchor_px = float(h.get("current_price") or h.get("buy_price") or 0.0)
        lots[sym] = {
            "qty": qty,
            "basis_val": round(qty * anchor_px, 2),
        }
        prev_h_map[sym] = h
    return lots, prev_h_map


def _update_lots_for_holdings(lots, prev_h_map, cur_holdings):
    """Updates lot month cost basis after daily buys, top-ups, or partial trims."""
    cur_h_map = {}
    for ch in (cur_holdings or []):
        sym = str(ch.get("symbol") or "").strip().upper()
        q_new = int(ch.get("quantity") or 0)
        if not sym or q_new <= 0:
            continue
        cur_h_map[sym] = ch
        if sym not in lots:
            lots[sym] = {
                "qty": q_new,
                "basis_val": round(float(ch.get("invested") or 0.0), 2),
            }
        else:
            ph = prev_h_map.get(sym)
            q_old = int(lots[sym].get("qty") or (ph.get("quantity") if ph else q_new))
            if ph is not None and q_new > q_old:
                delta_inv = round(float(ch.get("invested") or 0.0) - float(ph.get("invested") or 0.0), 2)
                lots[sym]["basis_val"] = round(lots[sym]["basis_val"] + max(0.0, delta_inv), 2)
            elif q_old > 0 and q_new < q_old:
                lots[sym]["basis_val"] = round(lots[sym]["basis_val"] * (float(q_new) / float(q_old)), 2)
            lots[sym]["qty"] = q_new
    return cur_h_map


def _enrich_daily_timeline_metrics(runs, base_value, base_date=None, base_holdings=None):
    """
    Computes gain/loss strictly for the current rebalance month:
    - Portfolio gain/loss vs `base_value` at the monthly anchor + day-over-day change
    - Exited-stocks-only gain/loss across all exits within the month (both on month
      cost basis and vs historical average buy price), plus the chronological exit ledger.
    """
    base_val = round(float(base_value or 0.0), 2)
    prev_val = base_val
    total_fees = 0.0
    enriched = []

    has_base_holdings = base_holdings is not None
    lots, prev_h_map = _init_month_lots(base_holdings)

    month_exited_stocks = []
    exited_month_basis = 0.0
    exited_month_value = 0.0
    exited_realized_invested = 0.0
    exited_realized_pnl = 0.0
    exited_fees_paid = 0.0

    for idx, r in enumerate(runs or [], start=1):
        entry = dict(r)
        snap = entry.get("portfolio_snapshot") or {}
        cur_val = _resolve_snapshot_value(snap)
        month_pnl = round(cur_val - base_val, 2)
        month_pnl_pct = round((month_pnl / base_val) * 100.0, 2) if base_val > 0 else 0.0
        day_chg = round(cur_val - prev_val, 2)
        day_chg_pct = round((day_chg / prev_val) * 100.0, 2) if prev_val > 0 else 0.0
        day_fees = round(float(snap.get("fees_paid") or 0.0), 2)
        total_fees = round(total_fees + day_fees, 2)

        run_title = entry.get("title") or f"Day #{idx}"
        exec_date = entry.get("executed_date")
        for ex in (entry.get("exited_stocks") or []):
            sym = str(ex.get("symbol") or "").strip().upper()
            qty = int(ex.get("quantity") or 0)
            avg_px = round(float(ex.get("average_price") or 0.0), 2)
            exit_px = round(float(ex.get("exit_price") or 0.0), 2)
            inv = round(float(ex.get("invested") if ex.get("invested") is not None else (qty * avg_px)), 2)
            ex_val = round(float(ex.get("exit_value") if ex.get("exit_value") is not None else (qty * exit_px)), 2)
            real_pnl = round(float(ex.get("pnl") if ex.get("pnl") is not None else (ex_val - inv)), 2)
            real_pct = round(
                float(ex.get("pnl_percent") if ex.get("pnl_percent") is not None else ((real_pnl / inv) * 100.0 if inv > 0 else 0.0)),
                2,
            )
            ex_fee = round(float(ex.get("fee") if ex.get("fee") is not None else round(ex_val * 0.001, 2)), 2)

            lot = lots.pop(sym, None) if has_base_holdings else None
            if lot is not None and float(lot.get("basis_val") or 0.0) > 0:
                m_basis_val = round(float(lot["basis_val"]), 2)
            else:
                m_basis_val = inv
            m_basis_px = round(m_basis_val / qty, 2) if qty > 0 else avg_px
            ex_m_pnl = round(ex_val - m_basis_val, 2)
            ex_m_pct = round((ex_m_pnl / m_basis_val) * 100.0, 2) if m_basis_val > 0 else 0.0

            exited_month_basis = round(exited_month_basis + m_basis_val, 2)
            exited_month_value = round(exited_month_value + ex_val, 2)
            exited_realized_invested = round(exited_realized_invested + inv, 2)
            exited_realized_pnl = round(exited_realized_pnl + real_pnl, 2)
            exited_fees_paid = round(exited_fees_paid + ex_fee, 2)

            month_exited_stocks.append({
                "run_id": entry.get("run_id"),
                "run_number": entry.get("run_number") or idx,
                "run_title": run_title,
                "executed_date": exec_date,
                "symbol": sym,
                "quantity": qty,
                "average_price": avg_px,
                "month_basis_price": m_basis_px,
                "exit_price": exit_px,
                "invested": inv,
                "month_basis_value": m_basis_val,
                "exit_value": ex_val,
                "month_pnl": ex_m_pnl,
                "month_pnl_percent": ex_m_pct,
                "pnl": real_pnl,
                "pnl_percent": real_pct,
                "fee": ex_fee,
            })

        if has_base_holdings:
            prev_h_map = _update_lots_for_holdings(lots, prev_h_map, snap.get("holdings") or [])

        cum_ex_m_pnl = round(exited_month_value - exited_month_basis, 2)
        cum_ex_m_pct = round((cum_ex_m_pnl / exited_month_basis) * 100.0, 2) if exited_month_basis > 0 else 0.0

        entry["base_run_value"] = base_val
        entry["month_pnl"] = month_pnl
        entry["month_pnl_percent"] = month_pnl_pct
        entry["day_change"] = day_chg
        entry["day_change_percent"] = day_chg_pct
        entry["cum_exited_count"] = len(month_exited_stocks)
        entry["cum_exited_month_pnl"] = cum_ex_m_pnl
        entry["cum_exited_month_pnl_percent"] = cum_ex_m_pct
        entry["cum_exited_realized_pnl"] = exited_realized_pnl
        enriched.append(entry)
        prev_val = cur_val

    latest_val = prev_val if enriched else base_val
    total_month_pnl = round(latest_val - base_val, 2) if enriched else 0.0
    total_month_pct = round((total_month_pnl / base_val) * 100.0, 2) if (enriched and base_val > 0) else 0.0

    exited_month_pnl = round(exited_month_value - exited_month_basis, 2)
    exited_month_pct = round((exited_month_pnl / exited_month_basis) * 100.0, 2) if exited_month_basis > 0 else 0.0
    exited_realized_pct = round((exited_realized_pnl / exited_realized_invested) * 100.0, 2) if exited_realized_invested > 0 else 0.0

    month_summary = {
        "start_date": base_date,
        "end_date": enriched[-1].get("executed_date") if enriched else base_date,
        "start_value": base_val,
        "latest_value": latest_val,
        "total_pnl": total_month_pnl,
        "total_pnl_percent": total_month_pct,
        "total_fees_paid": total_fees,
        "trading_days": len(enriched),
        "exited_count": len(month_exited_stocks),
        "exited_month_basis": exited_month_basis,
        "exited_month_value": exited_month_value,
        "exited_month_pnl": exited_month_pnl,
        "exited_month_pnl_percent": exited_month_pct,
        "exited_realized_invested": exited_realized_invested,
        "exited_realized_pnl": exited_realized_pnl,
        "exited_realized_pnl_percent": exited_realized_pct,
        "exited_fees_paid": exited_fees_paid,
        "month_exited_stocks": month_exited_stocks,
    }
    return enriched, month_summary


def _build_clean_snapshot(portfolio, fallback_capital):
    snap = dict(portfolio or {})
    return {
        "holdings": copy.deepcopy(snap.get("holdings") or []),
        "wallet_balance": round(float(snap.get("wallet_balance") or 0.0), 2),
        "invested_value": round(float(snap.get("invested_value") or 0.0), 2),
        "current_value": round(float(snap.get("current_value") or 0.0), 2),
        "total_portfolio_value": round(float(snap.get("total_portfolio_value") or 0.0), 2),
        "total_capital": round(float(snap.get("total_capital") if snap.get("total_capital") is not None else fallback_capital), 2),
        "total_pnl": round(float(snap.get("total_pnl") or 0.0), 2),
        "total_pnl_percent": round(float(snap.get("total_pnl_percent") or 0.0), 2),
        "fees_paid": round(float(snap.get("fees_paid") or 0.0), 2),
    }


def get_strategy_daily_rebalances(strategy_id, username=None):
    """Returns stored daily rebalance timeline (empty list if none or stale)."""
    if not DAILY_REBALANCE_ENABLED:
        return {"success": True, "enabled": False, "strategy_id": strategy_id, "runs": []}

    from modules.momentum_smallcases.momentum_smallcases_store import _get_strategy_without_ranked_arrays

    target = _get_strategy_without_ranked_arrays(strategy_id, username=username)
    if not target:
        raise ValueError("Strategy not found.")

    base_run, base_date = _resolve_base_monthly_run(target)
    base_cap_fallback = float(target.get("total_capital") or target.get("amount_to_invest") or 0.0)
    base_val = _resolve_snapshot_value(base_run.get("portfolio_snapshot") if base_run else None, fallback_capital=base_cap_fallback)
    doc = _load_daily_doc(strategy_id, username=username)
    if not doc or not base_run:
        return {
            "success": True,
            "enabled": True,
            "strategy_id": strategy_id,
            "base_run_id": base_run.get("run_id") if base_run else None,
            "base_run_date": base_date.isoformat() if base_date else None,
            "base_run_title": base_run.get("title") if base_run else None,
            "base_run_value": base_val,
            "month_summary": None,
            "runs": [],
        }

    # Invalidate stale daily timeline if monthly base run changed externally
    stored_base_id = doc.get("base_run_id")
    if base_run.get("run_id") and stored_base_id and stored_base_id != base_run.get("run_id"):
        clear_strategy_daily_rebalances(strategy_id, username=username)
        return {
            "success": True,
            "enabled": True,
            "strategy_id": strategy_id,
            "base_run_id": base_run.get("run_id"),
            "base_run_date": base_date.isoformat() if base_date else None,
            "base_run_title": base_run.get("title"),
            "base_run_value": base_val,
            "month_summary": None,
            "runs": [],
        }

    eff_base_date = doc.get("base_run_date") or (base_date.isoformat() if base_date else None)
    base_holdings = (base_run.get("portfolio_snapshot") or {}).get("holdings") or []
    enriched_runs, month_summary = _enrich_daily_timeline_metrics(
        doc.get("runs") or [],
        base_val,
        base_date=eff_base_date,
        base_holdings=base_holdings,
    )

    return {
        "success": True,
        "enabled": True,
        "strategy_id": strategy_id,
        "base_run_id": doc.get("base_run_id"),
        "base_run_date": eff_base_date,
        "base_run_title": doc.get("base_run_title"),
        "base_run_value": base_val,
        "month_summary": month_summary,
        "cutoff_date": doc.get("cutoff_date"),
        "updated_at": doc.get("updated_at"),
        "runs": enriched_runs,
    }


def run_strategy_daily_rebalance(strategy_id, username=None, up_to_date=None):
    """
    Generates trading-day-only Daily Rebalance sequence starting after the last monthly rebalance
    date up to current date (today IST or optional up_to_date).
    - Day #1 compares against the last monthly rebalance (or Init if 0 monthly rebalances).
    - Day #k compares against Day #(k-1), preserving sequential holdings & wallet state.
    - Does NOT modify strategy holdings, wallet, tax state, capital logs, or monthly runs.
    """
    if not DAILY_REBALANCE_ENABLED:
        return {"success": False, "enabled": False, "error": "Daily Rebalance feature is disabled."}

    from modules.momentum_smallcases.momentum_smallcases_calculator import (
        clear_db_prices_cache,
        execute_rebalance_run,
        filter_constituents_for_window,
        get_official_trading_holidays,
        normalize_trading_days_mode,
        save_price_cache,
    )
    from modules.momentum_smallcases.momentum_smallcases_store import (
        _coerce_trim_existing,
        _extract_strategy_symbols,
        _get_strategy_without_ranked_arrays,
        _parse_store_date,
        _prewarm_symbols_for_window,
        get_multi_index_constituents,
        get_strategy_index_constituents,
        is_multi_index_selection,
    )
    from modules.momentum_smallcases.index_comparator import _evaluate_universe_db_only

    target = _get_strategy_without_ranked_arrays(strategy_id, username=username)
    if not target:
        raise ValueError("Strategy not found.")

    if target.get("status") != "ACTIVE" or not target.get("runs"):
        raise ValueError("Please execute Init before running Daily Rebalance.")

    base_run, base_date = _resolve_base_monthly_run(target)
    if not base_run or base_date is None:
        raise ValueError("Could not locate the last monthly rebalance or Init run.")

    today_d = now_ist().date()
    cutoff_d = _parse_store_date(up_to_date, fallback=today_d) if up_to_date else today_d
    if cutoff_d > today_d:
        raise ValueError(
            f"Daily Rebalance cutoff ({cutoff_d.strftime('%d/%m/%Y')}) cannot be in the future "
            f"(today is {today_d.strftime('%d/%m/%Y')})."
        )

    holidays_set = get_official_trading_holidays()
    trading_days = _get_trading_days_between(base_date, cutoff_d, holidays_set)
    if not trading_days:
        raise ValueError(
            f"No trading days found after last rebalance ({base_date.strftime('%d/%m/%Y')}) "
            f"up to {cutoff_d.strftime('%d/%m/%Y')}."
        )

    if is_multi_index_selection(target=target):
        constituents = get_multi_index_constituents(
            target.get("selected_indices") or target.get("index_id"),
            username=username,
        )
    else:
        constituents = get_strategy_index_constituents(
            target["index_id"],
            target.get("index_type", "manual"),
            username=username,
        )
    if not constituents:
        raise ValueError("No constituents found for index.")

    base_snap = base_run.get("portfolio_snapshot") or {}
    base_holdings = copy.deepcopy(base_snap.get("holdings") or [])
    base_wallet = float(base_snap.get("wallet_balance") or 0.0)
    base_capital = float(
        base_snap.get("total_capital")
        if base_snap.get("total_capital") is not None
        else (target.get("total_capital") or target.get("amount_to_invest") or 0.0)
    )
    base_value = _resolve_snapshot_value(base_snap, fallback_capital=base_capital)
    base_title = str(base_run.get("title") or ("Initial Run (Init)" if base_run.get("run_type") == "INIT" else "Last Monthly Rebalance"))

    no_of_stocks = int(target.get("no_of_stocks") or 12)
    exit_regime = int(target.get("exit_regime_ranking") or 22)
    formula_str = target.get("formula")
    trim_existing_eff = _coerce_trim_existing(target.get("trim_existing"), default=False)
    td_mode = normalize_trading_days_mode(target.get("trading_days_per_month"), default=30)

    first_day = trading_days[0]
    active_constituents = filter_constituents_for_window(constituents, first_day, cutoff_d)
    symbols_to_warm = _extract_strategy_symbols({"holdings": base_holdings}, active_constituents)

    daily_runs = []
    try:
        if symbols_to_warm:
            win_min = (first_day - timedelta(days=460)).isoformat()
            win_max = cutoff_d.isoformat()
            _prewarm_symbols_for_window(
                symbols_to_warm,
                min_date_str=win_min,
                max_date_str=win_max,
                cutoff_date=cutoff_d,
                save_cache=True,
            )

        prev_holdings = base_holdings
        prev_wallet = base_wallet
        prev_date_str = base_date.isoformat()
        prev_label = f"{base_title} ({base_date.strftime('%d/%m/%Y')})"

        for idx, exec_date in enumerate(trading_days, start=1):
            ranked_stocks, eligible_count, meta = _evaluate_universe_db_only(
                constituents=constituents,
                target_date=exec_date,
                formula_str=formula_str,
                no_of_stocks=no_of_stocks,
                exit_regime_ranking=exit_regime,
                trading_days_per_month=td_mode,
            )
            if not ranked_stocks:
                continue

            portfolio = execute_rebalance_run(
                ranked_stocks=ranked_stocks,
                previous_holdings=copy.deepcopy(prev_holdings),
                previous_wallet=prev_wallet,
                stepup_amount=0.0,
                no_of_stocks=no_of_stocks,
                exit_regime_ranking=exit_regime,
                target_date=exec_date,
                all_universe_stocks=meta.get("all_stocks"),
                total_capital=base_capital,
                trim_existing=trim_existing_eff,
                pending_tax_amount=0.0,
            )

            changes_raw = portfolio.get("changes") or {}
            clean_changes = {
                "added": list(changes_raw.get("added") or []),
                "removed": list(changes_raw.get("removed") or []),
                "retained": list(changes_raw.get("retained") or []),
            }
            clean_snap = _build_clean_snapshot(portfolio, base_capital)
            clean_exited = copy.deepcopy(portfolio.get("exited_stocks") or [])

            daily_entry = {
                "run_id": f"daily_{uuid.uuid4().hex[:10]}",
                "run_type": "DAILY_REBALANCE",
                "run_number": len(daily_runs) + 1,
                "title": f"Day #{len(daily_runs) + 1}",
                "executed_date": exec_date.isoformat(),
                "compared_against_date": prev_date_str,
                "compared_against_label": prev_label,
                "eligible_stocks_count": eligible_count,
                "changes": clean_changes,
                "portfolio_snapshot": clean_snap,
                "exited_stocks": clean_exited,
            }
            daily_runs.append(daily_entry)

            prev_holdings = clean_snap["holdings"]
            prev_wallet = clean_snap["wallet_balance"]
            prev_date_str = exec_date.isoformat()
            prev_label = f"{daily_entry['title']} ({exec_date.strftime('%d/%m/%Y')})"

        save_price_cache()
    finally:
        clear_db_prices_cache()

    if not daily_runs:
        raise ValueError(
            f"Could not evaluate daily rankings after {base_date.strftime('%d/%m/%Y')} up to {cutoff_d.strftime('%d/%m/%Y')}."
        )

    daily_runs, month_summary = _enrich_daily_timeline_metrics(
        daily_runs,
        base_value,
        base_date=base_date.isoformat(),
        base_holdings=base_snap.get("holdings") or [],
    )

    now_iso = datetime.now().isoformat()
    doc = {
        "strategy_id": strategy_id,
        "base_run_id": base_run.get("run_id"),
        "base_run_date": base_date.isoformat(),
        "base_run_title": base_title,
        "base_run_value": base_value,
        "month_summary": month_summary,
        "cutoff_date": cutoff_d.isoformat(),
        "updated_at": now_iso,
        "runs": daily_runs,
    }
    _save_daily_doc(username, doc)

    return {
        "success": True,
        "enabled": True,
        "strategy_id": strategy_id,
        "base_run_id": doc["base_run_id"],
        "base_run_date": doc["base_run_date"],
        "base_run_title": doc["base_run_title"],
        "base_run_value": base_value,
        "month_summary": month_summary,
        "cutoff_date": doc["cutoff_date"],
        "updated_at": now_iso,
        "runs": daily_runs,
        "message": (
            f"Daily Rebalance completed for {len(daily_runs)} trading day"
            f"{'s' if len(daily_runs) != 1 else ''} "
            f"({daily_runs[0]['executed_date']} to {daily_runs[-1]['executed_date']})."
        ),
    }
