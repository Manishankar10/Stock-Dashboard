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
DAILY_PRICE_MODE = "SYNCED_INCLUSIVE"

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


def _resolve_latest_synced_date(symbols=None, max_date_d=None):
    """
    Returns the latest synced closing-price date (<= max_date_d) in `stock_closing_prices`.
    Uses the median-or-newer majority date across the provided active symbols (or whole
    collection when `symbols` is None) so a single manually refreshed symbol does not
    fake a market sync, while 1-2 stale/suspended stocks do not lag the whole universe.
    """
    from collections import Counter
    from modules.momentum_smallcases.momentum_smallcases_calculator import (
        _normalize_stock_symbol,
        parse_date_fast,
    )

    max_iso = max_date_d.isoformat() if max_date_d else None
    counts = Counter()

    try:
        import db_store

        if db_store.db is not None:
            col = db_store.db["stock_closing_prices"]
            if symbols:
                clean_syms = list({
                    _normalize_stock_symbol(s, apply_alias=True)
                    for s in symbols
                    if s
                })
                if clean_syms:
                    for doc in col.find({"_id": {"$in": clean_syms}}, {"latest_date": 1}):
                        ld = str(doc.get("latest_date") or "").strip()[:10]
                        if not ld:
                            continue
                        counts[max_iso if (max_iso and ld > max_iso) else ld] += 1
            else:
                pipeline = [
                    {"$match": {"latest_date": {"$type": "string", "$ne": ""}}},
                    {"$group": {"_id": {"$substrBytes": ["$latest_date", 0, 10]}, "count": {"$sum": 1}}},
                    {"$sort": {"_id": -1}},
                    {"$limit": 20},
                ]
                for row in col.aggregate(pipeline):
                    ld = str(row.get("_id") or "").strip()[:10]
                    cnt = int(row.get("count") or 0)
                    if not ld or cnt <= 0:
                        continue
                    counts[max_iso if (max_iso and ld > max_iso) else ld] += cnt
    except Exception as e:
        logger.warning(f"Failed resolving latest synced date from DB: {e}")

    if not counts:
        return None

    total = sum(counts.values())
    threshold = max(1, (total + 1) // 2)
    seen = 0
    for d_str in sorted(counts.keys(), reverse=True):
        seen += counts[d_str]
        if seen >= threshold:
            return parse_date_fast(d_str)
    return None


def _calculate_stock_metrics_daily_inclusive(symbol, target_date, trading_days_per_month=30):
    """
    Daily-Rebalance-only momentum calculation using closing prices UP TO AND INCLUDING
    `target_date` (d <= target_date). Keeps the monthly calculator's T-1 rule untouched.
    """
    import bisect
    import calendar
    from datetime import date as _date
    from modules.momentum_smallcases.momentum_smallcases_calculator import (
        _calc_annualized_volatility,
        _get_cached_db_arrays,
        _normalize_stock_symbol,
        fetch_stock_daily_series,
        normalize_trading_days_mode,
        parse_date_fast,
    )

    target_d = parse_date_fast(target_date)
    if target_d is None:
        return None

    fetch_sym = _normalize_stock_symbol(symbol, apply_alias=True)
    dates = None
    prices = None
    cached_arrays = _get_cached_db_arrays(fetch_sym, target_d)
    if cached_arrays is not None:
        dates, prices = cached_arrays
        if not dates or len(dates) < 2:
            return None

    if dates is None:
        series = fetch_stock_daily_series(symbol, target_cutoff_date=target_d, db_only=True)
        if not series or len(series) < 2:
            return None
        dates = []
        prices = []
        for d_val, px in series:
            d_obj = d_val if (isinstance(d_val, _date) and not isinstance(d_val, datetime)) else parse_date_fast(d_val)
            if d_obj is not None and d_obj <= target_d:
                dates.append(d_obj)
                prices.append(float(px))

    n = len(prices)
    if n < 2:
        return None

    curr_date = dates[-1]
    curr_price = float(prices[-1])
    anchor_date = target_d

    mode = normalize_trading_days_mode(trading_days_per_month, default=30)
    td = 21 if mode == 21 else 30

    span_days = (dates[-1] - dates[0]).days
    avg_step = span_days / float(n - 1)
    is_monthly = (avg_step >= 20.0)

    def _get_lookback_index(months_back):
        if is_monthly:
            return max(0, n - (months_back + 1))
        if mode == "calendar":
            y = anchor_date.year
            m = anchor_date.month - months_back
            while m <= 0:
                y -= 1
                m += 12
            max_d = calendar.monthrange(y, m)[1]
            lb_target = _date(y, m, min(anchor_date.day, max_d))
            pos = bisect.bisect_right(dates, lb_target) - 1
            return pos if pos >= 0 else 0
        return max(0, (n - 1) - (months_back * td))

    idx_1m = _get_lookback_index(1)
    idx_2m = _get_lookback_index(2)
    idx_5m = _get_lookback_index(5)
    idx_9m = _get_lookback_index(9)

    p_1m = prices[idx_1m]
    p_2m = prices[idx_2m]
    p_5m = prices[idx_5m]
    p_9m = prices[idx_9m]

    r_1m = ((curr_price - p_1m) / p_1m) * 100.0 if p_1m > 0 else 0.0
    r_2m = ((curr_price - p_2m) / p_2m) * 100.0 if p_2m > 0 else 0.0
    r_5m = ((curr_price - p_5m) / p_5m) * 100.0 if p_5m > 0 else 0.0
    r_9m = ((curr_price - p_9m) / p_9m) * 100.0 if p_9m > 0 else 0.0

    if is_monthly:
        m_lookback_3 = min(6, n - 1)
        m_lookback_1 = min(3, n - 1)
        m_rets_3 = [(prices[-i] - prices[-i - 1]) / prices[-i - 1] for i in range(1, m_lookback_3 + 1) if prices[-i - 1] > 0] if m_lookback_3 >= 2 else []
        m_rets_1 = [(prices[-i] - prices[-i - 1]) / prices[-i - 1] for i in range(1, m_lookback_1 + 1) if prices[-i - 1] > 0] if m_lookback_1 >= 2 else []
        vol_1m = _calc_annualized_volatility(m_rets_1, 12, 15.0)
        vol_3m = _calc_annualized_volatility(m_rets_3, 12, 18.0)
    elif mode == "calendar":
        idx_3m_cal = _get_lookback_index(3)
        days_3m = max(0, (n - 1) - idx_3m_cal)
        days_1m = max(0, (n - 1) - idx_1m)
        if days_3m > 1:
            all_rets_3m = [(prices[j] - prices[j - 1]) / prices[j - 1] for j in range(idx_3m_cal + 1, n) if prices[j - 1] > 0]
            if days_1m > 1:
                if idx_1m >= idx_3m_cal and all(prices[j] > 0 for j in range(idx_1m, n - 1)):
                    daily_rets_1m = all_rets_3m[-days_1m:]
                else:
                    daily_rets_1m = [(prices[j] - prices[j - 1]) / prices[j - 1] for j in range(idx_1m + 1, n) if prices[j - 1] > 0]
                vol_1m = _calc_annualized_volatility(daily_rets_1m, 252, 15.0)
            else:
                vol_1m = 15.0
            vol_3m = _calc_annualized_volatility(all_rets_3m, 252, 18.0)
        else:
            vol_1m = 15.0
            vol_3m = 18.0
    else:
        days_3m = min(3 * td, n - 1)
        days_1m = min(td, n - 1)
        if days_3m > 1:
            all_rets_3m = [(prices[-i] - prices[-i - 1]) / prices[-i - 1] for i in range(1, days_3m + 1) if prices[-i - 1] > 0]
            if days_1m > 1:
                if all(prices[-i - 1] > 0 for i in range(1, days_1m + 1)):
                    daily_rets_1m = all_rets_3m[:days_1m]
                else:
                    daily_rets_1m = [(prices[-i] - prices[-i - 1]) / prices[-i - 1] for i in range(1, days_1m + 1) if prices[-i - 1] > 0]
                vol_1m = _calc_annualized_volatility(daily_rets_1m, 252, 15.0)
            else:
                vol_1m = 15.0
            vol_3m = _calc_annualized_volatility(all_rets_3m, 252, 18.0)
        else:
            vol_1m = 15.0
            vol_3m = 18.0

    return {
        "symbol": symbol.strip().upper(),
        "price": round(curr_price, 2),
        "price_date": curr_date.isoformat(),
        "return_1m": round(r_1m, 2),
        "return_2m": round(r_2m, 2),
        "return_5m": round(r_5m, 2),
        "return_9m": round(r_9m, 2),
        "ret_1m": round(r_1m, 2),
        "ret_2m": round(r_2m, 2),
        "ret_5m": round(r_5m, 2),
        "ret_9m": round(r_9m, 2),
        "volatility_1m": round(vol_1m, 2),
        "volatility_3m": round(vol_3m, 2),
        "vol_1m": round(vol_1m, 2),
        "vol_3m": round(vol_3m, 2),
    }


def _evaluate_universe_daily_inclusive(
    constituents,
    target_date,
    formula_str,
    no_of_stocks,
    exit_regime_ranking,
    trading_days_per_month=30,
):
    """Evaluates and ranks constituents on `target_date` using synced DB closes <= `target_date`."""
    from modules.momentum_smallcases.momentum_smallcases_calculator import (
        evaluate_formula_score,
        filter_universe_by_date_with_meta,
    )

    eligible_symbols, date_info = filter_universe_by_date_with_meta(constituents, target_date)
    if not eligible_symbols:
        return [], 0, date_info

    calculated_stocks = []
    failed_symbols = []

    for sym in eligible_symbols:
        try:
            metrics = _calculate_stock_metrics_daily_inclusive(
                sym,
                target_date,
                trading_days_per_month=trading_days_per_month,
            )
            if metrics:
                metrics["total_score"] = evaluate_formula_score(metrics, formula_str)
                calculated_stocks.append(metrics)
            else:
                failed_symbols.append(sym)
        except Exception as e:
            logger.warning(f"Daily inclusive DB evaluation error for {sym} on {target_date}: {e}")
            failed_symbols.append(sym)

    calculated_stocks.sort(key=lambda x: x["total_score"], reverse=True)
    for idx, s in enumerate(calculated_stocks):
        s["rank"] = idx + 1
        s["is_top_pick"] = (s["rank"] <= no_of_stocks)
        s["is_exit_regime"] = (no_of_stocks < s["rank"] <= exit_regime_ranking)
        s["is_excluded"] = (s["rank"] > exit_regime_ranking)

    displayed_stocks = calculated_stocks[: exit_regime_ranking + 15]
    meta = dict(date_info)
    meta["all_stocks"] = calculated_stocks
    meta["failed_symbols"] = failed_symbols
    meta["calculated_count"] = len(calculated_stocks)
    return displayed_stocks, len(eligible_symbols), meta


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
    today_d = now_ist().date()
    latest_synced_d = _resolve_latest_synced_date(symbols=None, max_date_d=today_d)
    latest_synced_iso = latest_synced_d.isoformat() if latest_synced_d else None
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
            "latest_synced_date": latest_synced_iso,
            "price_mode": DAILY_PRICE_MODE,
            "needs_refresh": False,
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
            "latest_synced_date": latest_synced_iso,
            "price_mode": DAILY_PRICE_MODE,
            "needs_refresh": False,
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
    stored_cutoff = str(doc.get("cutoff_date") or "").strip()[:10] or None
    stored_price_mode = doc.get("price_mode")
    needs_refresh = bool(
        (stored_price_mode != DAILY_PRICE_MODE)
        or (latest_synced_iso and stored_cutoff and stored_cutoff < latest_synced_iso)
    )

    return {
        "success": True,
        "enabled": True,
        "strategy_id": strategy_id,
        "base_run_id": doc.get("base_run_id"),
        "base_run_date": eff_base_date,
        "base_run_title": doc.get("base_run_title"),
        "base_run_value": base_val,
        "latest_synced_date": latest_synced_iso,
        "price_mode": stored_price_mode or "T_MINUS_1",
        "needs_refresh": needs_refresh,
        "month_summary": month_summary,
        "cutoff_date": stored_cutoff,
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
        _get_cached_db_arrays,
        _normalize_stock_symbol,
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

    target = _get_strategy_without_ranked_arrays(strategy_id, username=username)
    if not target:
        raise ValueError("Strategy not found.")

    if target.get("status") != "ACTIVE" or not target.get("runs"):
        raise ValueError("Please execute Init before running Daily Rebalance.")

    base_run, base_date = _resolve_base_monthly_run(target)
    if not base_run or base_date is None:
        raise ValueError("Could not locate the last monthly rebalance or Init run.")

    today_d = now_ist().date()
    requested_cutoff_d = _parse_store_date(up_to_date, fallback=today_d) if up_to_date else today_d
    if requested_cutoff_d > today_d:
        raise ValueError(
            f"Daily Rebalance cutoff ({requested_cutoff_d.strftime('%d/%m/%Y')}) cannot be in the future "
            f"(today is {today_d.strftime('%d/%m/%Y')})."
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

    holidays_set = get_official_trading_holidays()
    # Cap Daily Rebalance cutoff to the latest date actually synced in `stock_closing_prices`
    # for this strategy's active universe (<= requested_cutoff_d / today IST).
    candidate_constituents = filter_constituents_for_window(
        constituents,
        base_date + timedelta(days=1),
        requested_cutoff_d,
    )
    candidate_symbols = _extract_strategy_symbols({"holdings": base_holdings}, candidate_constituents)
    latest_synced_d = _resolve_latest_synced_date(symbols=candidate_symbols, max_date_d=requested_cutoff_d)
    cutoff_d = min(requested_cutoff_d, latest_synced_d) if latest_synced_d is not None else requested_cutoff_d

    trading_days = _get_trading_days_between(base_date, cutoff_d, holidays_set)
    if not trading_days:
        synced_note = (
            f" Latest synced price date is {latest_synced_d.strftime('%d/%m/%Y')}."
            if latest_synced_d is not None
            else ""
        )
        raise ValueError(
            f"No synced trading days found after last rebalance ({base_date.strftime('%d/%m/%Y')}) "
            f"up to {cutoff_d.strftime('%d/%m/%Y')}.{synced_note}"
        )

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
            ranked_stocks, eligible_count, meta = _evaluate_universe_daily_inclusive(
                constituents=constituents,
                target_date=exec_date,
                formula_str=formula_str,
                no_of_stocks=no_of_stocks,
                exit_regime_ranking=exit_regime,
                trading_days_per_month=td_mode,
            )
            if not ranked_stocks:
                continue

            # Ensure held stocks missing from active universe also resolve inclusive <= exec_date closes
            all_univ_stocks = list(meta.get("all_stocks") or [])
            known_syms = {s.get("symbol") for s in all_univ_stocks if isinstance(s, dict) and s.get("symbol")}
            for h in prev_holdings:
                h_sym = str(h.get("symbol") or "").strip().upper()
                if h_sym and h_sym not in known_syms:
                    fetch_sym = _normalize_stock_symbol(h_sym, apply_alias=True)
                    arr = _get_cached_db_arrays(fetch_sym, exec_date)
                    if arr and arr[1]:
                        all_univ_stocks.append({"symbol": h_sym, "price": round(float(arr[1][-1]), 2)})
                        known_syms.add(h_sym)

            portfolio = execute_rebalance_run(
                ranked_stocks=ranked_stocks,
                previous_holdings=copy.deepcopy(prev_holdings),
                previous_wallet=prev_wallet,
                stepup_amount=0.0,
                no_of_stocks=no_of_stocks,
                exit_regime_ranking=exit_regime,
                target_date=exec_date,
                all_universe_stocks=all_univ_stocks,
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

    latest_synced_iso = latest_synced_d.isoformat() if latest_synced_d else cutoff_d.isoformat()
    now_iso = datetime.now().isoformat()
    doc = {
        "strategy_id": strategy_id,
        "base_run_id": base_run.get("run_id"),
        "base_run_date": base_date.isoformat(),
        "base_run_title": base_title,
        "base_run_value": base_value,
        "price_mode": DAILY_PRICE_MODE,
        "latest_synced_date": latest_synced_iso,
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
        "price_mode": DAILY_PRICE_MODE,
        "latest_synced_date": latest_synced_iso,
        "needs_refresh": False,
        "month_summary": month_summary,
        "cutoff_date": doc["cutoff_date"],
        "updated_at": now_iso,
        "runs": daily_runs,
        "message": (
            f"Daily Rebalance completed for {len(daily_runs)} trading day"
            f"{'s' if len(daily_runs) != 1 else ''} "
            f"({daily_runs[0]['executed_date']} to {daily_runs[-1]['executed_date']}) using synced closes."
        ),
    }
