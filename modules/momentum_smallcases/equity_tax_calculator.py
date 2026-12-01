"""
CAPITAL DESK - SEPARATE EQUITY CAPITAL GAINS TAX ENGINE
Asset Category: Listed Equities & Equity-Oriented Mutual Funds (STT Paid)

Completely decoupled from momentum ranking and allocation math:
- Reads historical tax slabs from MongoDB collection 'equity_tax_slabs' (2012 - Present).
- Reconstructs FIFO buy lots and realized sales across INIT, REBALANCE, and WITHDRAWAL runs.
- On April rebalance (before rebalance execution), calculates prior Financial Year (Apr 1 - Mar 31)
  realized P&L split into STCG (<= 12 months) and LTCG (> 12 months), including:
  * Pre-2018 LTCG exemption u/s 10(38) (0%) and 3% Education Cess
  * Budget 2018 LTCG u/s 112A (10% > Rs. 1,00,000) with Jan 31, 2018 FMV grandfathering & 4% H&E Cess
  * Budget 2024+ STCG (20%) & LTCG (12.5% > Rs. 1,25,000) including split-rate FY 2024-25 & 4% H&E Cess
  * Capital loss set-off & 8-year carry-forward (STCL offsets STCG then LTCG; LTCL offsets LTCG only)
- Subtracts assessed tax from April reinvestment cash (wallet + step-up + exit/trim proceeds),
  carrying any unpaid tax shortfall forward to subsequent monthly rebalances.
- Can be globally disabled via ENABLE_EQUITY_TAX_CALCULATION or per-strategy/per-run via apply_tax=False.
"""

import calendar
import logging
import uuid
from collections import defaultdict, deque
from datetime import date, datetime
from typing import Any, Callable, Dict, List, Optional, Tuple

from modules.common.ist_datetime import now_ist

logger = logging.getLogger("momentum_smallcases.tax")

# Global master kill switch: set to False to bypass all equity tax calculation & deductions
ENABLE_EQUITY_TAX_CALCULATION = True

ASSET_CATEGORY_CODE = "LISTED_EQUITY_STT"
ASSET_CATEGORY_LABEL = "Listed Equities & Equity-Oriented Mutual Funds (STT Paid)"
GRANDFATHERING_CUTOFF_DATE = date(2018, 1, 31)
MIN_LTCG_TAXABLE_DATE = date(2018, 4, 1)


def coerce_apply_tax(value: Any, default: bool = True) -> bool:
    """Uniformly coerces apply_tax flag from booleans, strings, or numbers."""
    if value is None:
        return bool(default)
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    s = str(value).strip().lower()
    if s in ("no", "false", "0", "skip", "off", "disabled"):
        return False
    if s in ("yes", "true", "1", "apply", "on", "enabled"):
        return True
    return bool(default)


def _parse_iso_date(val: Any) -> Optional[date]:
    """Parses YYYY-MM-DD (or common date formats) into datetime.date."""
    if val is None or val == "":
        return None
    if isinstance(val, datetime):
        return val.date()
    if isinstance(val, date):
        return val
    s = str(val).strip()
    if not s:
        return None
    head = s[:10]
    if len(head) == 10 and head[4] == "-" and head[7] == "-":
        try:
            return date.fromisoformat(head)
        except ValueError:
            pass
    for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y", "%d-%b-%Y", "%Y/%m/%d"):
        try:
            return datetime.strptime(s[:11] if fmt == "%d-%b-%Y" else head, fmt).date()
        except ValueError:
            continue
    return None


def get_indian_fy(d: date) -> str:
    """Returns Indian Financial Year string 'YYYY-YY' (Apr 1 - Mar 31) for date d."""
    if d.month >= 4:
        return f"{d.year}-{str(d.year + 1)[-2:]}"
    return f"{d.year - 1}-{str(d.year)[-2:]}"


def get_fy_start_year(fy_str: str) -> int:
    """Extracts starting calendar year int from 'YYYY-YY'."""
    return int(str(fy_str).split("-")[0])


def get_fy_bounds(fy_str: str) -> Tuple[date, date]:
    """Returns (fy_start_date, fy_end_date) for 'YYYY-YY'."""
    y1 = get_fy_start_year(fy_str)
    return date(y1, 4, 1), date(y1 + 1, 3, 31)


def get_previous_fy(d: date) -> str:
    """Returns the Indian Financial Year strictly preceding the FY containing date d."""
    curr_fy = get_indian_fy(d)
    y1 = get_fy_start_year(curr_fy) - 1
    return f"{y1}-{str(y1 + 1)[-2:]}"


def is_long_term_holding(buy_date: date, sell_date: date, holding_months: int = 12) -> bool:
    """
    Returns True if sell_date is strictly more than holding_months calendar months after buy_date.
    Under Indian Income Tax Act for listed equities (STT paid): > 12 months => LTCG; <= 12 months => STCG.
    """
    if not buy_date or not sell_date or sell_date <= buy_date:
        return False
    total_months = (buy_date.month - 1) + int(holding_months or 12)
    target_year = buy_date.year + (total_months // 12)
    target_month = (total_months % 12) + 1
    max_day = calendar.monthrange(target_year, target_month)[1]
    anniversary = date(target_year, target_month, min(buy_date.day, max_day))
    return sell_date > anniversary


def load_listed_equity_tax_slabs(slabs: Optional[List[Dict[str, Any]]] = None) -> List[Dict[str, Any]]:
    """Loads active tax slabs for Listed Equities (STT Paid) sorted by effective_from ascending."""
    if slabs is not None:
        loaded = [dict(s) for s in slabs if isinstance(s, dict) and s.get("is_active", True)]
    else:
        import db_store
        loaded = db_store.load_equity_tax_slabs_db(category_code=ASSET_CATEGORY_CODE) or []
    loaded.sort(key=lambda x: str(x.get("effective_from") or ""))
    return loaded


def get_applicable_tax_slab(sell_date: date, slabs: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Finds the applicable tax slab record for a sale occurring on sell_date."""
    if not slabs:
        slabs = load_listed_equity_tax_slabs()
    sell_iso = sell_date.isoformat()
    for slab in slabs:
        eff_from = str(slab.get("effective_from") or "1900-01-01")[:10]
        eff_to = slab.get("effective_to")
        eff_to_str = str(eff_to)[:10] if eff_to else None
        if sell_iso >= eff_from and (eff_to_str is None or sell_iso <= eff_to_str):
            return slab
    # If sell_date predates earliest defined slab (e.g. pre-Apr 2012), return earliest slab
    if slabs:
        return slabs[0]
    raise RuntimeError("No tax slabs configured for Listed Equities (STT Paid) in equity_tax_slabs collection.")


def default_2018_fmv_lookup(symbol: str) -> Optional[float]:
    """
    Fetches closing price on or prior to Jan 31, 2018 from DB 'stock_closing_prices'
    for Section 112A / 55(2)(ac) grandfathering cost of acquisition.
    """
    try:
        from modules.momentum_smallcases.momentum_smallcases_calculator import get_stock_closing_prices_from_db
        series = get_stock_closing_prices_from_db(symbol, target_cutoff_str="2018-01-31")
        if series:
            last_item = series[-1]
            if isinstance(last_item, (list, tuple)) and len(last_item) >= 2:
                px = float(last_item[1])
                return round(px, 2) if px > 0 else None
    except Exception as e:
        logger.debug(f"Jan 31 2018 FMV lookup skipped for {symbol}: {e}")
    return None


def _apply_grandfathering(
    symbol: str,
    buy_date: date,
    sell_date: date,
    buy_price: float,
    sell_price: float,
    slab: Dict[str, Any],
    fmv_cache: Dict[str, Optional[float]],
    fmv_lookup_fn: Optional[Callable[[str], Optional[float]]],
) -> Tuple[float, Optional[float]]:
    """
    Applies Section 55(2)(ac) Jan 31, 2018 FMV grandfathering for pre-Feb 2018 LTCG shares:
      deemed_cost = max(actual_buy_price, min(FMV_2018_01_31, sell_price))
    Returns (effective_cost_per_share, fmv_used_or_none).
    """
    gf_str = slab.get("grandfathering_date")
    gf_date = _parse_iso_date(gf_str) if gf_str else None
    if not gf_date or buy_date > gf_date or sell_date < MIN_LTCG_TAXABLE_DATE:
        return buy_price, None

    sym = str(symbol or "").strip().upper()
    if sym not in fmv_cache:
        lookup = fmv_lookup_fn or default_2018_fmv_lookup
        try:
            fmv_cache[sym] = lookup(sym)
        except Exception:
            fmv_cache[sym] = None
    fmv = fmv_cache.get(sym)
    if fmv is None or fmv <= 0:
        return buy_price, None

    deemed_cost = max(float(buy_price), min(float(fmv), float(sell_price)))
    return round(deemed_cost, 4), round(float(fmv), 2)


def _extract_run_transactions_fallback(run: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Extracts normalized transactions from a run, supporting legacy runs lacking transactions[]."""
    txs = run.get("transactions")
    if isinstance(txs, list) and len(txs) > 0:
        return txs

    snap = run.get("portfolio_snapshot") or {}
    snap_txs = snap.get("transactions")
    if isinstance(snap_txs, list) and len(snap_txs) > 0:
        return snap_txs

    derived = []
    run_type = str(run.get("run_type") or "").upper()
    if run_type == "INIT":
        for h in (snap.get("holdings") or []):
            qty = int(h.get("quantity") or 0)
            px = float(h.get("buy_price") or h.get("current_price") or 0.0)
            if h.get("symbol") and qty > 0 and px > 0:
                derived.append({
                    "symbol": h["symbol"],
                    "action": "BUY",
                    "quantity": qty,
                    "price": px,
                    "fee": 0.0,
                    "trade_type": "INITIAL_BUY",
                })
    elif run_type == "REBALANCE":
        exited = run.get("exited_stocks") or snap.get("exited_stocks") or []
        for ex in exited:
            qty = int(ex.get("quantity") or 0)
            px = float(ex.get("exit_price") or 0.0)
            if ex.get("symbol") and qty > 0 and px > 0:
                derived.append({
                    "symbol": ex["symbol"],
                    "action": "SELL",
                    "quantity": qty,
                    "price": px,
                    "buy_price": float(ex.get("average_price") or ex.get("buy_price") or px),
                    "fee": float(ex.get("fee") or 0.0),
                    "trade_type": "EXIT_SELL",
                })
    return derived


def build_realized_sales_ledger(
    runs: List[Dict[str, Any]],
    slabs: Optional[List[Dict[str, Any]]] = None,
    up_to_date: Optional[date] = None,
    fmv_lookup_fn: Optional[Callable[[str], Optional[float]]] = None,
) -> Tuple[List[Dict[str, Any]], Dict[str, List[Dict[str, Any]]]]:
    """
    Replays chronological INIT, REBALANCE, and WITHDRAWAL runs using FIFO lot matching.
    Returns:
      - realized_sales: list of matched FIFO sale lot dicts across all runs (up to up_to_date)
      - open_lots: dict of symbol -> remaining open buy lots
    """
    slabs_loaded = load_listed_equity_tax_slabs(slabs)
    ordered_runs = []
    for idx, r in enumerate(runs or []):
        if not isinstance(r, dict):
            continue
        exec_d = _parse_iso_date(r.get("executed_date") or r.get("scheduled_date"))
        if exec_d is None:
            continue
        if up_to_date is not None and exec_d > up_to_date:
            continue
        ordered_runs.append((exec_d, idx, r))
    ordered_runs.sort(key=lambda item: (item[0], item[1]))

    lots_by_sym: Dict[str, deque] = defaultdict(deque)
    realized_sales: List[Dict[str, Any]] = []
    fmv_cache: Dict[str, Optional[float]] = {}

    for exec_d, _idx, r in ordered_runs:
        run_id = r.get("run_id") or ""
        run_title = r.get("title") or r.get("run_type") or "Run"
        run_type = str(r.get("run_type") or "").upper()
        txs = _extract_run_transactions_fallback(r)

        # Process SELLs before BUYs on the same run date to keep FIFO unambiguous
        sells = []
        buys = []
        for tx in txs:
            if not isinstance(tx, dict):
                continue
            act = str(tx.get("action") or "").strip().upper()
            tx_type = str(tx.get("type") or tx.get("trade_type") or "").strip().upper()
            if act == "BUY":
                buys.append(tx)
            elif act == "SELL" or tx_type == "WITHDRAWAL" or act == "WITHDRAW":
                sells.append(tx)

        for tx in sells:
            sym = str(tx.get("symbol") or "").strip().upper()
            sell_qty = int(tx.get("quantity") or 0)
            sell_price = float(tx.get("price") or 0.0)
            if not sym or sell_qty <= 0 or sell_price <= 0:
                continue

            tx_date = _parse_iso_date(tx.get("date")) or exec_d
            if up_to_date is not None and tx_date > up_to_date:
                continue

            slab = get_applicable_tax_slab(tx_date, slabs_loaded)
            holding_months = int(slab.get("holding_period_months") or 12)
            fy_str = get_indian_fy(tx_date)

            rem_to_match = sell_qty
            sym_lots = lots_by_sym[sym]

            while rem_to_match > 0 and sym_lots:
                lot = sym_lots[0]
                lot_qty = int(lot["qty"])
                matched = min(rem_to_match, lot_qty)
                buy_date = lot["buy_date"]
                buy_price = float(lot["price"])

                is_ltcg = is_long_term_holding(buy_date, tx_date, holding_months=holding_months)
                gain_type = "LTCG" if is_ltcg else "STCG"
                raw_gain = round((sell_price - buy_price) * matched, 2)

                if is_ltcg:
                    eff_cost, fmv_used = _apply_grandfathering(
                        sym, buy_date, tx_date, buy_price, sell_price, slab, fmv_cache, fmv_lookup_fn
                    )
                else:
                    eff_cost, fmv_used = buy_price, None

                taxable_gain = round((sell_price - eff_cost) * matched, 2)
                gf_benefit = round(raw_gain - taxable_gain, 2) if fmv_used is not None else 0.0

                realized_sales.append({
                    "symbol": sym,
                    "quantity": matched,
                    "buy_date": buy_date.isoformat(),
                    "sell_date": tx_date.isoformat(),
                    "fy": fy_str,
                    "holding_days": max(0, (tx_date - buy_date).days),
                    "gain_type": gain_type,
                    "buy_price": round(buy_price, 2),
                    "effective_cost_price": round(eff_cost, 2),
                    "fmv_2018_01_31": fmv_used,
                    "grandfathering_benefit": gf_benefit,
                    "sell_price": round(sell_price, 2),
                    "buy_value": round(buy_price * matched, 2),
                    "sell_value": round(sell_price * matched, 2),
                    "raw_gain": raw_gain,
                    "taxable_gain": taxable_gain,
                    "rule_id": slab.get("rule_id"),
                    "rate_pct": float(slab["ltcg_rate_pct"] if is_ltcg else slab["stcg_rate_pct"]),
                    "cess_rate_pct": float(slab.get("cess_rate_pct") or 0.0),
                    "ltcg_exemption_limit": slab.get("ltcg_exemption_limit"),
                    "ltcl_carry_forward_allowed": bool(slab.get("ltcl_carry_forward_allowed", True)),
                    "stcl_carry_forward_allowed": bool(slab.get("stcl_carry_forward_allowed", True)),
                    "carry_forward_max_years": int(slab.get("carry_forward_max_years") or 8),
                    "section": slab.get("ltcg_section") if is_ltcg else slab.get("stcg_section"),
                    "trade_type": str(tx.get("trade_type") or tx.get("type") or run_type),
                    "run_id": run_id,
                    "run_title": run_title,
                })

                rem_to_match -= matched
                if matched >= lot_qty:
                    sym_lots.popleft()
                else:
                    lot["qty"] = lot_qty - matched

            # Defensive fallback if a synthetic withdrawal exceeds recorded buy lots
            if rem_to_match > 0:
                fb_buy = float(tx.get("buy_price") or sell_price)
                raw_gain = round((sell_price - fb_buy) * rem_to_match, 2)
                realized_sales.append({
                    "symbol": sym,
                    "quantity": rem_to_match,
                    "buy_date": tx_date.isoformat(),
                    "sell_date": tx_date.isoformat(),
                    "fy": fy_str,
                    "holding_days": 0,
                    "gain_type": "STCG",
                    "buy_price": round(fb_buy, 2),
                    "effective_cost_price": round(fb_buy, 2),
                    "fmv_2018_01_31": None,
                    "grandfathering_benefit": 0.0,
                    "sell_price": round(sell_price, 2),
                    "buy_value": round(fb_buy * rem_to_match, 2),
                    "sell_value": round(sell_price * rem_to_match, 2),
                    "raw_gain": raw_gain,
                    "taxable_gain": raw_gain,
                    "rule_id": slab.get("rule_id"),
                    "rate_pct": float(slab["stcg_rate_pct"]),
                    "cess_rate_pct": float(slab.get("cess_rate_pct") or 0.0),
                    "ltcg_exemption_limit": slab.get("ltcg_exemption_limit"),
                    "ltcl_carry_forward_allowed": bool(slab.get("ltcl_carry_forward_allowed", True)),
                    "stcl_carry_forward_allowed": bool(slab.get("stcl_carry_forward_allowed", True)),
                    "carry_forward_max_years": int(slab.get("carry_forward_max_years") or 8),
                    "section": slab.get("stcg_section"),
                    "trade_type": str(tx.get("trade_type") or tx.get("type") or run_type),
                    "run_id": run_id,
                    "run_title": run_title,
                })

        for tx in buys:
            sym = str(tx.get("symbol") or "").strip().upper()
            buy_qty = int(tx.get("quantity") or 0)
            buy_price = float(tx.get("price") or 0.0)
            if not sym or buy_qty <= 0 or buy_price <= 0:
                continue
            tx_date = _parse_iso_date(tx.get("date")) or exec_d
            if up_to_date is not None and tx_date > up_to_date:
                continue
            lots_by_sym[sym].append({
                "buy_date": tx_date,
                "qty": buy_qty,
                "price": buy_price,
                "run_id": run_id,
                "run_title": run_title,
            })

    open_lots = {
        sym: [
            {
                "buy_date": l["buy_date"].isoformat(),
                "qty": l["qty"],
                "price": round(l["price"], 2),
                "run_id": l["run_id"],
            }
            for l in q
        ]
        for sym, q in lots_by_sym.items()
        if q
    }
    return realized_sales, open_lots


def _offset_loss_against_buckets(loss_amt: float, buckets: List[Dict[str, Any]]) -> float:
    """
    Offsets positive loss_amt against mutable bucket dicts (with 'remaining' > 0),
    prioritizing highest tax rate_pct first to minimize tax legally.
    Returns remaining unabsorbed loss.
    """
    rem = round(float(loss_amt or 0.0), 2)
    if rem <= 0.0:
        return 0.0
    ordered = sorted(
        [b for b in buckets if b["remaining"] > 0.0 and b["rate_pct"] > 0.0],
        key=lambda b: (-b["rate_pct"], b["rule_id"]),
    )
    for b in ordered:
        if rem <= 0.0:
            break
        used = min(rem, b["remaining"])
        b["remaining"] = round(b["remaining"] - used, 2)
        b["loss_offset"] = round(b.get("loss_offset", 0.0) + used, 2)
        rem = round(rem - used, 2)
    return rem


def _consume_cf_pool_against_buckets(
    pool: List[Dict[str, Any]],
    buckets: List[Dict[str, Any]],
) -> Tuple[List[Dict[str, Any]], float]:
    """Consumes carried-forward loss entries (oldest FY first) against positive buckets."""
    used_total = 0.0
    new_pool = []
    for entry in pool:
        amt = round(float(entry.get("amount") or 0.0), 2)
        if amt <= 0.0:
            continue
        rem = _offset_loss_against_buckets(amt, buckets)
        used = round(amt - rem, 2)
        used_total = round(used_total + used, 2)
        if rem > 0.0:
            new_entry = dict(entry)
            new_entry["amount"] = rem
            new_pool.append(new_entry)
    return new_pool, used_total


def assess_fy_equity_tax(
    realized_sales_fy: List[Dict[str, Any]],
    fy_str: str,
    carry_forward_stcl_pool: Optional[List[Dict[str, Any]]] = None,
    carry_forward_ltcl_pool: Optional[List[Dict[str, Any]]] = None,
    slabs: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """
    Calculates capital gains tax for one completed Indian Financial Year (Apr 1 - Mar 31)
    using historical slabs from 'equity_tax_slabs':
    - Supports single-regime and split-regime FYs (e.g. FY 2024-25 before/after Jul 23, 2024).
    - Applies intra-head netting, STCL -> LTCG set-off, LTCL -> LTCG only set-off,
      8-year loss carry-forward, LTCG annual exemption (Rs 1L / Rs 1.25L), and 3%/4% cess.
    """
    slabs_loaded = load_listed_equity_tax_slabs(slabs)
    fy_start_year = get_fy_start_year(fy_str)
    fy_start_d, fy_end_d = get_fy_bounds(fy_str)

    # Filter unexpired carry-forward losses from prior FYs (up to carry_forward_max_years, default 8)
    default_cf_years = int((slabs_loaded[-1].get("carry_forward_max_years") if slabs_loaded else 8) or 8)
    active_stcl_in = []
    expired_stcl = 0.0
    for e in (carry_forward_stcl_pool or []):
        amt = round(float(e.get("amount") or 0.0), 2)
        age = fy_start_year - int(e.get("fy_start_year") or fy_start_year)
        if amt <= 0.0:
            continue
        if 0 < age <= int(e.get("max_years") or default_cf_years):
            active_stcl_in.append(dict(e, amount=amt))
        elif age > int(e.get("max_years") or default_cf_years):
            expired_stcl = round(expired_stcl + amt, 2)

    active_ltcl_in = []
    expired_ltcl = 0.0
    for e in (carry_forward_ltcl_pool or []):
        amt = round(float(e.get("amount") or 0.0), 2)
        age = fy_start_year - int(e.get("fy_start_year") or fy_start_year)
        if amt <= 0.0:
            continue
        if 0 < age <= int(e.get("max_years") or default_cf_years):
            active_ltcl_in.append(dict(e, amount=amt))
        elif age > int(e.get("max_years") or default_cf_years):
            expired_ltcl = round(expired_ltcl + amt, 2)

    cf_in_stcl_total = round(sum(e["amount"] for e in active_stcl_in), 2)
    cf_in_ltcl_total = round(sum(e["amount"] for e in active_ltcl_in), 2)

    # Group realized trades by rate buckets
    stcg_buckets_map: Dict[Tuple[Any, ...], Dict[str, Any]] = {}
    ltcg_buckets_map: Dict[Tuple[Any, ...], Dict[str, Any]] = {}

    stcg_gross_gain = 0.0
    stcg_gross_loss = 0.0
    ltcg_gross_gain = 0.0
    ltcg_gross_loss = 0.0
    raw_stcg_net = 0.0
    raw_ltcg_net = 0.0
    grandfathering_benefit_total = 0.0

    for t in (realized_sales_fy or []):
        g_type = t.get("gain_type")
        raw_g = float(t.get("raw_gain") or 0.0)
        tax_g = float(t.get("taxable_gain") if t.get("taxable_gain") is not None else raw_g)
        gf_ben = float(t.get("grandfathering_benefit") or 0.0)
        grandfathering_benefit_total = round(grandfathering_benefit_total + gf_ben, 2)

        rule_id = str(t.get("rule_id") or "")
        rate_pct = float(t.get("rate_pct") or 0.0)
        cess_pct = float(t.get("cess_rate_pct") or 0.0)

        if g_type == "LTCG":
            raw_ltcg_net = round(raw_ltcg_net + raw_g, 2)
            if tax_g >= 0:
                ltcg_gross_gain = round(ltcg_gross_gain + tax_g, 2)
            else:
                ltcg_gross_loss = round(ltcg_gross_loss + tax_g, 2)

            bkey = (rule_id, rate_pct, cess_pct)
            if bkey not in ltcg_buckets_map:
                ltcg_buckets_map[bkey] = {
                    "gain_type": "LTCG",
                    "rule_id": rule_id,
                    "rate_pct": rate_pct,
                    "cess_rate_pct": cess_pct,
                    "exemption_limit": t.get("ltcg_exemption_limit"),
                    "ltcl_cf_allowed": bool(t.get("ltcl_carry_forward_allowed", True)),
                    "section": t.get("section") or "",
                    "gross_gain": 0.0,
                    "gross_loss": 0.0,
                    "net": 0.0,
                    "remaining": 0.0,
                    "loss_offset": 0.0,
                    "exemption_used": 0.0,
                    "taxable_amount": 0.0,
                    "base_tax": 0.0,
                    "cess_amount": 0.0,
                    "total_tax": 0.0,
                }
            b = ltcg_buckets_map[bkey]
            if tax_g >= 0:
                b["gross_gain"] = round(b["gross_gain"] + tax_g, 2)
            else:
                b["gross_loss"] = round(b["gross_loss"] + tax_g, 2)
            b["net"] = round(b["gross_gain"] + b["gross_loss"], 2)
        else:
            raw_stcg_net = round(raw_stcg_net + raw_g, 2)
            if tax_g >= 0:
                stcg_gross_gain = round(stcg_gross_gain + tax_g, 2)
            else:
                stcg_gross_loss = round(stcg_gross_loss + tax_g, 2)

            bkey = (rule_id, rate_pct, cess_pct)
            if bkey not in stcg_buckets_map:
                stcg_buckets_map[bkey] = {
                    "gain_type": "STCG",
                    "rule_id": rule_id,
                    "rate_pct": rate_pct,
                    "cess_rate_pct": cess_pct,
                    "stcl_cf_allowed": bool(t.get("stcl_carry_forward_allowed", True)),
                    "section": t.get("section") or "",
                    "gross_gain": 0.0,
                    "gross_loss": 0.0,
                    "net": 0.0,
                    "remaining": 0.0,
                    "loss_offset": 0.0,
                    "exemption_used": 0.0,
                    "taxable_amount": 0.0,
                    "base_tax": 0.0,
                    "cess_amount": 0.0,
                    "total_tax": 0.0,
                }
            b = stcg_buckets_map[bkey]
            if tax_g >= 0:
                b["gross_gain"] = round(b["gross_gain"] + tax_g, 2)
            else:
                b["gross_loss"] = round(b["gross_loss"] + tax_g, 2)
            b["net"] = round(b["gross_gain"] + b["gross_loss"], 2)

    stcg_buckets = list(stcg_buckets_map.values())
    ltcg_buckets = list(ltcg_buckets_map.values())

    # Step 1: Intra-head netting across rate buckets (for split-regime FY 2024-25)
    curr_stcl = 0.0
    for b in stcg_buckets:
        if b["net"] > 0:
            b["remaining"] = b["net"]
        elif b["net"] < 0:
            curr_stcl = round(curr_stcl + abs(b["net"]), 2)
    if curr_stcl > 0:
        curr_stcl = _offset_loss_against_buckets(curr_stcl, stcg_buckets)

    curr_ltcl = 0.0
    curr_exempt_ltcl_unallowed = 0.0
    for b in ltcg_buckets:
        if b["net"] > 0 and b["rate_pct"] > 0.0:
            b["remaining"] = b["net"]
        elif b["net"] < 0:
            if b["rate_pct"] > 0.0 and b.get("ltcl_cf_allowed", True):
                curr_ltcl = round(curr_ltcl + abs(b["net"]), 2)
            else:
                curr_exempt_ltcl_unallowed = round(curr_exempt_ltcl_unallowed + abs(b["net"]), 2)
    if curr_ltcl > 0:
        curr_ltcl = _offset_loss_against_buckets(curr_ltcl, ltcg_buckets)

    # Step 2: Intra-year cross-head set-off: STCL can offset positive LTCG; LTCL cannot offset STCG
    intra_stcl_to_ltcg = 0.0
    if curr_stcl > 0:
        rem_after_ltcg = _offset_loss_against_buckets(curr_stcl, ltcg_buckets)
        intra_stcl_to_ltcg = round(curr_stcl - rem_after_ltcg, 2)
        curr_stcl = rem_after_ltcg

    # Step 3: Brought-forward loss set-off (Sec 74)
    # STCL offsets STCG first, then LTCG; LTCL offsets LTCG only
    after_stcl_pool, cf_stcl_used_stcg = _consume_cf_pool_against_buckets(active_stcl_in, stcg_buckets)
    after_stcl_pool, cf_stcl_used_ltcg = _consume_cf_pool_against_buckets(after_stcl_pool, ltcg_buckets)
    after_ltcl_pool, cf_ltcl_used_ltcg = _consume_cf_pool_against_buckets(active_ltcl_in, ltcg_buckets)

    cf_stcl_used_total = round(cf_stcl_used_stcg + cf_stcl_used_ltcg, 2)
    cf_ltcl_used_total = round(cf_ltcl_used_ltcg, 2)

    # Step 4: Annual LTCG Exemption (Rs 1,00,000 for 2018-2024; Rs 1,25,000 for 2024-25+)
    # Determine effective exemption limit for this FY across taxable LTCG slabs
    fy_exemption_limit = 0.0
    pos_ltcg_buckets = [b for b in ltcg_buckets if b["remaining"] > 0.0 and b["rate_pct"] > 0.0]
    if pos_ltcg_buckets:
        ex_limits = [float(b["exemption_limit"]) for b in pos_ltcg_buckets if b.get("exemption_limit") is not None]
        if ex_limits:
            fy_exemption_limit = max(ex_limits)
        else:
            # Fallback to end-of-FY slab exemption limit if bucket didn't carry it
            end_slab = get_applicable_tax_slab(fy_end_d, slabs_loaded)
            fy_exemption_limit = float(end_slab.get("ltcg_exemption_limit") or 0.0)

    ltcg_exemption_applied = 0.0
    if fy_exemption_limit > 0.0 and pos_ltcg_buckets:
        rem_ex = fy_exemption_limit
        for b in sorted(pos_ltcg_buckets, key=lambda x: (-x["rate_pct"], x["rule_id"])):
            if rem_ex <= 0.0:
                break
            ex_used = min(rem_ex, b["remaining"])
            b["remaining"] = round(b["remaining"] - ex_used, 2)
            b["exemption_used"] = round(ex_used, 2)
            ltcg_exemption_applied = round(ltcg_exemption_applied + ex_used, 2)
            rem_ex = round(rem_ex - ex_used, 2)

    # Step 5: Compute tax & cess per bucket
    taxable_stcg = 0.0
    taxable_ltcg = 0.0
    stcg_tax = 0.0
    ltcg_tax = 0.0
    cess_amount = 0.0

    for b in stcg_buckets:
        b["taxable_amount"] = round(b["remaining"], 2)
        b["base_tax"] = round(b["taxable_amount"] * (b["rate_pct"] / 100.0), 2)
        b["cess_amount"] = round(b["base_tax"] * (b["cess_rate_pct"] / 100.0), 2)
        b["total_tax"] = round(b["base_tax"] + b["cess_amount"], 2)
        taxable_stcg = round(taxable_stcg + b["taxable_amount"], 2)
        stcg_tax = round(stcg_tax + b["base_tax"], 2)
        cess_amount = round(cess_amount + b["cess_amount"], 2)

    for b in ltcg_buckets:
        b["taxable_amount"] = round(b["remaining"], 2)
        b["base_tax"] = round(b["taxable_amount"] * (b["rate_pct"] / 100.0), 2)
        b["cess_amount"] = round(b["base_tax"] * (b["cess_rate_pct"] / 100.0), 2)
        b["total_tax"] = round(b["base_tax"] + b["cess_amount"], 2)
        taxable_ltcg = round(taxable_ltcg + b["taxable_amount"], 2)
        ltcg_tax = round(ltcg_tax + b["base_tax"], 2)
        cess_amount = round(cess_amount + b["cess_amount"], 2)

    total_tax_assessed = round(stcg_tax + ltcg_tax + cess_amount, 2)

    # Step 6: Carry-forward losses out to next FY
    cf_stcl_out_pool = list(after_stcl_pool)
    if curr_stcl > 0.0:
        cf_stcl_out_pool.append({
            "fy": fy_str,
            "fy_start_year": fy_start_year,
            "amount": round(curr_stcl, 2),
            "max_years": default_cf_years,
        })

    cf_ltcl_out_pool = list(after_ltcl_pool)
    if curr_ltcl > 0.0:
        cf_ltcl_out_pool.append({
            "fy": fy_str,
            "fy_start_year": fy_start_year,
            "amount": round(curr_ltcl, 2),
            "max_years": default_cf_years,
        })

    cf_out_stcl_total = round(sum(e["amount"] for e in cf_stcl_out_pool), 2)
    cf_out_ltcl_total = round(sum(e["amount"] for e in cf_ltcl_out_pool), 2)

    stcg_net = round(stcg_gross_gain + stcg_gross_loss, 2)
    ltcg_net = round(ltcg_gross_gain + ltcg_gross_loss, 2)
    raw_realized_pnl = round(raw_stcg_net + raw_ltcg_net, 2)
    taxable_basis_pnl = round(stcg_net + ltcg_net, 2)

    # Determine applied slab info for display (supports both single and split FYs)
    applied_slabs = []
    seen_rules = set()
    for b in (stcg_buckets + ltcg_buckets):
        rid = b.get("rule_id")
        if rid and rid not in seen_rules:
            seen_rules.add(rid)
            match_slab = next((s for s in slabs_loaded if s.get("rule_id") == rid), None)
            if match_slab:
                applied_slabs.append({
                    "rule_id": rid,
                    "fy_label": match_slab.get("fy_label"),
                    "stcg_rate_pct": match_slab.get("stcg_rate_pct"),
                    "ltcg_rate_pct": match_slab.get("ltcg_rate_pct"),
                    "ltcg_exemption_limit": match_slab.get("ltcg_exemption_limit"),
                    "cess_rate_pct": match_slab.get("cess_rate_pct"),
                })
    if not applied_slabs and slabs_loaded:
        end_slab = get_applicable_tax_slab(fy_end_d, slabs_loaded)
        applied_slabs.append({
            "rule_id": end_slab.get("rule_id"),
            "fy_label": end_slab.get("fy_label"),
            "stcg_rate_pct": end_slab.get("stcg_rate_pct"),
            "ltcg_rate_pct": end_slab.get("ltcg_rate_pct"),
            "ltcg_exemption_limit": end_slab.get("ltcg_exemption_limit"),
            "cess_rate_pct": end_slab.get("cess_rate_pct"),
        })

    rate_breakdown = []
    for b in (stcg_buckets + ltcg_buckets):
        rate_breakdown.append({
            "gain_type": b["gain_type"],
            "rule_id": b["rule_id"],
            "section": b["section"],
            "gross_gain": b["gross_gain"],
            "gross_loss": b["gross_loss"],
            "net": b["net"],
            "loss_offset": b["loss_offset"],
            "exemption_used": b["exemption_used"],
            "taxable_amount": b["taxable_amount"],
            "rate_pct": b["rate_pct"],
            "base_tax": b["base_tax"],
            "cess_rate_pct": b["cess_rate_pct"],
            "cess_amount": b["cess_amount"],
            "total_tax": b["total_tax"],
        })

    return {
        "fy": fy_str,
        "fy_start": fy_start_d.isoformat(),
        "fy_end": fy_end_d.isoformat(),
        "asset_category": ASSET_CATEGORY_LABEL,
        "realized_trades_count": len(realized_sales_fy or []),
        "stcg_gross_gain": stcg_gross_gain,
        "stcg_gross_loss": stcg_gross_loss,
        "stcg_net": stcg_net,
        "ltcg_gross_gain": ltcg_gross_gain,
        "ltcg_gross_loss": ltcg_gross_loss,
        "ltcg_net": ltcg_net,
        "raw_realized_pnl": raw_realized_pnl,
        "total_realized_pnl": taxable_basis_pnl,
        "grandfathering_benefit": grandfathering_benefit_total,
        "carry_forward_in_stcl": cf_in_stcl_total,
        "carry_forward_in_ltcl": cf_in_ltcl_total,
        "intra_stcl_offset_against_ltcg": intra_stcl_to_ltcg,
        "loss_setoff_stcl_used": cf_stcl_used_total,
        "loss_setoff_ltcl_used": cf_ltcl_used_total,
        "expired_stcl": expired_stcl,
        "expired_ltcl": expired_ltcl,
        "exempt_ltcl_unallowed": curr_exempt_ltcl_unallowed,
        "ltcg_exemption_limit": fy_exemption_limit,
        "ltcg_exemption_applied": ltcg_exemption_applied,
        "taxable_stcg": taxable_stcg,
        "taxable_ltcg": taxable_ltcg,
        "stcg_tax": stcg_tax,
        "ltcg_tax": ltcg_tax,
        "cess_amount": cess_amount,
        "total_tax_assessed": total_tax_assessed,
        "carry_forward_out_stcl": cf_out_stcl_total,
        "carry_forward_out_ltcl": cf_out_ltcl_total,
        "carry_forward_stcl_pool_out": cf_stcl_out_pool,
        "carry_forward_ltcl_pool_out": cf_ltcl_out_pool,
        "applied_slabs": applied_slabs,
        "rate_breakdown": rate_breakdown,
        "trade_details": list(realized_sales_fy or []),
    }


def _empty_tax_state() -> Dict[str, Any]:
    return {
        "pending_tax_liability": 0.0,
        "total_taxes_assessed": 0.0,
        "total_taxes_paid": 0.0,
        "carry_forward_stcl_pool": [],
        "carry_forward_ltcl_pool": [],
        "carry_forward_stcl": 0.0,
        "carry_forward_ltcl": 0.0,
        "assessed_fys": [],
        "last_assessed_fy": None,
    }


def normalize_tax_state(raw_state: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Returns a normalized copy of a strategy's tax_state dictionary."""
    state = _empty_tax_state()
    if isinstance(raw_state, dict):
        state["pending_tax_liability"] = round(float(raw_state.get("pending_tax_liability") or 0.0), 2)
        state["total_taxes_assessed"] = round(float(raw_state.get("total_taxes_assessed") or 0.0), 2)
        state["total_taxes_paid"] = round(float(raw_state.get("total_taxes_paid") or 0.0), 2)
        state["carry_forward_stcl_pool"] = [
            dict(x) for x in (raw_state.get("carry_forward_stcl_pool") or []) if isinstance(x, dict)
        ]
        state["carry_forward_ltcl_pool"] = [
            dict(x) for x in (raw_state.get("carry_forward_ltcl_pool") or []) if isinstance(x, dict)
        ]
        state["carry_forward_stcl"] = round(sum(float(x.get("amount") or 0.0) for x in state["carry_forward_stcl_pool"]), 2)
        state["carry_forward_ltcl"] = round(sum(float(x.get("amount") or 0.0) for x in state["carry_forward_ltcl_pool"]), 2)
        state["assessed_fys"] = list(raw_state.get("assessed_fys") or [])
        state["last_assessed_fy"] = raw_state.get("last_assessed_fy")
    return state


def prepare_rebalance_tax_context(
    strategy: Dict[str, Any],
    exec_date: Any,
    apply_tax: Optional[bool] = None,
    slabs: Optional[List[Dict[str, Any]]] = None,
    fmv_lookup_fn: Optional[Callable[[str], Optional[float]]] = None,
) -> Dict[str, Any]:
    """
    Called BEFORE rebalance execution on every rebalance run.
    - Checks whether tax is enabled (global ENABLE_EQUITY_TAX_CALCULATION and effective apply_tax).
    - If exec_date is an April rebalance (or first rebalance in a new FY crossing Mar 31) and
      the strategy existed in the just-ended FY, computes prior FY realized P&L (STCG & LTCG),
      applies historical slabs from 'equity_tax_slabs', updates carry-forward loss pools, and adds
      newly assessed tax into pending_tax_liability.
    - Returns a context dict containing pending_tax_before_rebalance for execute_rebalance_run().
    """
    exec_d = _parse_iso_date(exec_date)
    if exec_d is None:
        exec_d = now_ist().date()

    tax_state = normalize_tax_state(strategy.get("tax_state"))
    eff_apply = (
        ENABLE_EQUITY_TAX_CALCULATION
        and coerce_apply_tax(
            apply_tax if apply_tax is not None else strategy.get("apply_tax"),
            default=True,
        )
    )

    runs = strategy.get("runs") or []
    run_dates = [
        _parse_iso_date(r.get("executed_date") or r.get("scheduled_date"))
        for r in runs
        if isinstance(r, dict)
    ]
    run_dates = [d for d in run_dates if d is not None]
    earliest_run_d = min(run_dates) if run_dates else None

    init_rebal_dates = [
        _parse_iso_date(r.get("executed_date") or r.get("scheduled_date"))
        for r in runs
        if isinstance(r, dict) and str(r.get("run_type") or "").upper() in ("INIT", "REBALANCE")
    ]
    init_rebal_dates = [d for d in init_rebal_dates if d is not None]
    last_rebal_or_init_d = max(init_rebal_dates) if init_rebal_dates else earliest_run_d

    prev_fy = get_previous_fy(exec_d)
    prev_fy_start, prev_fy_end = get_fy_bounds(prev_fy)

    crossed_fy_boundary = (
        prev_fy not in tax_state["assessed_fys"]
        and earliest_run_d is not None
        and earliest_run_d <= prev_fy_end
        and (
            exec_d.month == 4
            or (last_rebal_or_init_d is not None and last_rebal_or_init_d <= prev_fy_end)
        )
    )

    if not eff_apply:
        return {
            "apply_tax": False,
            "skipped": True,
            "exec_date": exec_d.isoformat(),
            "crossed_fy_boundary": crossed_fy_boundary,
            "assessed_fy": prev_fy if crossed_fy_boundary else None,
            "fy_assessment": None,
            "tax_state_before": tax_state,
            "pending_tax_before_rebalance": 0.0,
        }

    fy_assessment = None
    if crossed_fy_boundary:
        slabs_loaded = load_listed_equity_tax_slabs(slabs)
        realized_all, _ = build_realized_sales_ledger(
            runs,
            slabs=slabs_loaded,
            up_to_date=prev_fy_end,
            fmv_lookup_fn=fmv_lookup_fn,
        )
        realized_fy = [t for t in realized_all if t.get("fy") == prev_fy]

        fy_assessment = assess_fy_equity_tax(
            realized_sales_fy=realized_fy,
            fy_str=prev_fy,
            carry_forward_stcl_pool=tax_state["carry_forward_stcl_pool"],
            carry_forward_ltcl_pool=tax_state["carry_forward_ltcl_pool"],
            slabs=slabs_loaded,
        )

        tax_state["assessed_fys"].append(prev_fy)
        tax_state["last_assessed_fy"] = prev_fy
        tax_state["carry_forward_stcl_pool"] = fy_assessment["carry_forward_stcl_pool_out"]
        tax_state["carry_forward_ltcl_pool"] = fy_assessment["carry_forward_ltcl_pool_out"]
        tax_state["carry_forward_stcl"] = fy_assessment["carry_forward_out_stcl"]
        tax_state["carry_forward_ltcl"] = fy_assessment["carry_forward_out_ltcl"]
        tax_state["total_taxes_assessed"] = round(
            tax_state["total_taxes_assessed"] + fy_assessment["total_tax_assessed"], 2
        )
        tax_state["pending_tax_liability"] = round(
            tax_state["pending_tax_liability"] + fy_assessment["total_tax_assessed"], 2
        )

    return {
        "apply_tax": True,
        "skipped": False,
        "exec_date": exec_d.isoformat(),
        "crossed_fy_boundary": crossed_fy_boundary,
        "assessed_fy": prev_fy if fy_assessment else None,
        "fy_assessment": fy_assessment,
        "tax_state_after_assessment": tax_state,
        "pending_tax_before_rebalance": round(tax_state["pending_tax_liability"], 2),
    }


def finalize_rebalance_tax_state(
    tax_context: Dict[str, Any],
    portfolio_result: Dict[str, Any],
    run_id: str,
    run_number: int,
    run_title: str,
    exec_date: Any,
    timestamp_iso: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Finalizes tax state after execute_rebalance_run() deducts min(reinvestment_cash, pending_tax).
    Generates structured tax_logs, capital_logs, and run['tax_summary'].
    """
    ts_iso = timestamp_iso or now_ist().isoformat()
    exec_d = _parse_iso_date(exec_date) or now_ist().date()
    exec_iso = exec_d.isoformat()

    if tax_context.get("skipped"):
        tax_state = normalize_tax_state(tax_context.get("tax_state_before"))
        new_tax_logs = []
        new_capital_logs = []
        run_tax_summary = None

        if tax_context.get("crossed_fy_boundary") and tax_context.get("assessed_fy"):
            fy_str = tax_context["assessed_fy"]
            note = f"Equity tax calculation skipped for FY {fy_str} on {exec_iso} (apply_tax=False)."
            new_tax_logs.append({
                "id": f"tlog_{uuid.uuid4().hex[:10]}",
                "timestamp": ts_iso,
                "event_date": exec_iso,
                "event_type": "TAX_SKIPPED",
                "fy": fy_str,
                "run_id": run_id,
                "run_number": run_number,
                "run_title": run_title,
                "tax_deducted_this_run": 0.0,
                "pending_tax_after": tax_state["pending_tax_liability"],
                "notes": note,
            })
            new_capital_logs.append({
                "id": f"clog_{uuid.uuid4().hex[:8]}",
                "timestamp": ts_iso,
                "type": "TAX_SKIPPED",
                "run_id": run_id,
                "run_number": run_number,
                "fy": fy_str,
                "amount": 0.0,
                "fees": 0.0,
                "wallet_after": round(float(portfolio_result.get("wallet_balance") or 0.0), 2),
                "notes": note,
            })
            run_tax_summary = {
                "skipped": True,
                "fy": fy_str,
                "notes": note,
            }
            logger.info(f"[{run_title}] {note}")

        return {
            "tax_state": tax_state,
            "new_tax_logs": new_tax_logs,
            "new_capital_logs": new_capital_logs,
            "run_tax_summary": run_tax_summary,
            "total_taxes_paid": tax_state["total_taxes_paid"],
            "pending_tax_liability": tax_state["pending_tax_liability"],
            "carry_forward_loss": round(tax_state["carry_forward_stcl"] + tax_state["carry_forward_ltcl"], 2),
        }

    tax_state = normalize_tax_state(tax_context.get("tax_state_after_assessment"))
    pending_before = round(float(tax_context.get("pending_tax_before_rebalance") or 0.0), 2)
    tax_deducted = round(float(portfolio_result.get("tax_deducted") or 0.0), 2)
    reinv_before = round(float(portfolio_result.get("reinvestment_before_tax") or 0.0), 2)
    reinv_after = round(float(portfolio_result.get("reinvestment_after_tax") or reinv_before), 2)
    wallet_final = round(float(portfolio_result.get("wallet_balance") or 0.0), 2)

    pending_after = max(0.0, round(pending_before - tax_deducted, 2))
    tax_state["pending_tax_liability"] = pending_after
    tax_state["total_taxes_paid"] = round(tax_state["total_taxes_paid"] + tax_deducted, 2)

    fy_ass = tax_context.get("fy_assessment")
    new_tax_logs = []
    new_capital_logs = []
    run_tax_summary = None

    if fy_ass is not None:
        fy_str = fy_ass["fy"]
        net_pnl = fy_ass["total_realized_pnl"]
        cf_out_total = round(fy_ass["carry_forward_out_stcl"] + fy_ass["carry_forward_out_ltcl"], 2)
        tax_amt = fy_ass["total_tax_assessed"]

        if fy_ass["realized_trades_count"] == 0 and tax_amt == 0.0 and cf_out_total == 0.0:
            ass_note = f"FY {fy_str} tax check: No realized sales recorded. Tax assessed: ₹0.00."
        elif tax_amt == 0.0 and (net_pnl < 0 or cf_out_total > 0):
            ass_note = (
                f"FY {fy_str} tax assessment: Realized P&L ₹{net_pnl:,.2f} "
                f"(STCG: ₹{fy_ass['stcg_net']:,.2f}, LTCG: ₹{fy_ass['ltcg_net']:,.2f}). "
                f"Tax: ₹0.00. Net loss carried forward to next FY: ₹{cf_out_total:,.2f} "
                f"(STCL: ₹{fy_ass['carry_forward_out_stcl']:,.2f}, LTCL: ₹{fy_ass['carry_forward_out_ltcl']:,.2f})."
            )
        else:
            ass_note = (
                f"FY {fy_str} tax assessment: Realized P&L ₹{net_pnl:,.2f} "
                f"(STCG: ₹{fy_ass['stcg_net']:,.2f}, LTCG: ₹{fy_ass['ltcg_net']:,.2f}, "
                f"LTCG Exemp: ₹{fy_ass['ltcg_exemption_applied']:,.2f}, "
                f"Loss Set-off: ₹{fy_ass['loss_setoff_stcl_used'] + fy_ass['loss_setoff_ltcl_used']:,.2f}). "
                f"Tax assessed: ₹{tax_amt:,.2f} (STCG Tax ₹{fy_ass['stcg_tax']:,.2f} + "
                f"LTCG Tax ₹{fy_ass['ltcg_tax']:,.2f} + Cess ₹{fy_ass['cess_amount']:,.2f})."
            )
            if cf_out_total > 0:
                ass_note += f" Remaining CF Loss: ₹{cf_out_total:,.2f}."

        # Keep lightweight tax_log entry on strategy header; full trade_details live in run['tax_summary']
        compact_fy_log = {k: v for k, v in fy_ass.items() if k != "trade_details"}
        compact_fy_log.update({
            "id": f"tlog_{uuid.uuid4().hex[:10]}",
            "timestamp": ts_iso,
            "event_date": exec_iso,
            "event_type": "FY_TAX_ASSESSMENT",
            "run_id": run_id,
            "run_number": run_number,
            "run_title": run_title,
            "reinvestment_available_before_tax": reinv_before,
            "tax_deducted_this_run": tax_deducted,
            "reinvestment_available_after_tax": reinv_after,
            "pending_tax_before": pending_before,
            "pending_tax_after": pending_after,
            "notes": ass_note,
        })
        new_tax_logs.append(compact_fy_log)

        new_capital_logs.append({
            "id": f"clog_{uuid.uuid4().hex[:8]}",
            "timestamp": ts_iso,
            "type": "FY_TAX_ASSESSED",
            "run_id": run_id,
            "run_number": run_number,
            "fy": fy_str,
            "amount": tax_amt,
            "fees": 0.0,
            "wallet_after": reinv_before,
            "notes": ass_note,
        })
        logger.info(f"[{run_title}] {ass_note}")

    if tax_deducted > 0.0 or pending_before > 0.0:
        ded_note = (
            f"Tax deducted from {exec_d.strftime('%b %Y')} reinvestment cash: ₹{tax_deducted:,.2f} "
            f"(Available before tax: ₹{reinv_before:,.2f} -> After tax: ₹{reinv_after:,.2f}). "
        )
        if pending_after > 0.0:
            ded_note += f"Insufficient reinvestment cash; remaining ₹{pending_after:,.2f} passed to next month(s)."
        else:
            ded_note += "Tax liability fully settled."

        if fy_ass is None:
            # Subsequent monthly rebalance settling carried-forward tax balance
            new_tax_logs.append({
                "id": f"tlog_{uuid.uuid4().hex[:10]}",
                "timestamp": ts_iso,
                "event_date": exec_iso,
                "event_type": "MONTHLY_TAX_DEDUCTION",
                "fy": tax_state.get("last_assessed_fy"),
                "run_id": run_id,
                "run_number": run_number,
                "run_title": run_title,
                "reinvestment_available_before_tax": reinv_before,
                "tax_deducted_this_run": tax_deducted,
                "reinvestment_available_after_tax": reinv_after,
                "pending_tax_before": pending_before,
                "pending_tax_after": pending_after,
                "notes": ded_note,
            })

        new_capital_logs.append({
            "id": f"clog_{uuid.uuid4().hex[:8]}",
            "timestamp": ts_iso,
            "type": "TAX_DEDUCTED",
            "run_id": run_id,
            "run_number": run_number,
            "fy": (fy_ass["fy"] if fy_ass else tax_state.get("last_assessed_fy")),
            "amount": round(-tax_deducted, 2),
            "fees": 0.0,
            "wallet_after": reinv_after,
            "notes": ded_note,
        })
        logger.info(f"[{run_title}] {ded_note}")

    if fy_ass is not None or tax_deducted > 0.0 or pending_before > 0.0:
        run_tax_summary = {
            "skipped": False,
            "event_type": "FY_TAX_ASSESSMENT" if fy_ass is not None else "MONTHLY_TAX_DEDUCTION",
            "fy": fy_ass["fy"] if fy_ass else tax_state.get("last_assessed_fy"),
            "fy_assessment": fy_ass,
            "reinvestment_before_tax": reinv_before,
            "tax_deducted_this_run": tax_deducted,
            "reinvestment_after_tax": reinv_after,
            "pending_tax_before": pending_before,
            "pending_tax_after": pending_after,
            "total_taxes_paid_to_date": tax_state["total_taxes_paid"],
            "carry_forward_stcl": tax_state["carry_forward_stcl"],
            "carry_forward_ltcl": tax_state["carry_forward_ltcl"],
        }

    return {
        "tax_state": tax_state,
        "new_tax_logs": new_tax_logs,
        "new_capital_logs": new_capital_logs,
        "run_tax_summary": run_tax_summary,
        "total_taxes_paid": tax_state["total_taxes_paid"],
        "pending_tax_liability": pending_after,
        "carry_forward_loss": round(tax_state["carry_forward_stcl"] + tax_state["carry_forward_ltcl"], 2),
    }
