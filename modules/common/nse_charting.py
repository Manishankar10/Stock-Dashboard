import base64
import datetime
import math
import os
import re
import sqlite3
import threading
import time
import requests
from requests.adapters import HTTPAdapter

from modules.common.ist_datetime import now_ist
from modules.common.market_fetcher import HighPerformanceCache, POPULAR_INDIAN_STOCKS, format_financial_symbol

try:
    from db_store import _SQLITE_DB_PATH
except Exception:
    _SQLITE_DB_PATH = os.path.join(
        os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
        "user_data",
        "capital_desk.db",
    )

NSE_CHART_BASE_URL = "https://charting.nseindia.in"
_IST_OFFSET_SEC = 19800  # 5h 30m

# Pre-seeded well-known NSE indices -> (nse_symbol, scripcode, symbol_type, description)
NSE_INDEX_SEEDS = {
    "^NSEI": ("NIFTY 50", "26000", "Index", "NIFTY 50 Index"),
    "NIFTY": ("NIFTY 50", "26000", "Index", "NIFTY 50 Index"),
    "NIFTY 50": ("NIFTY 50", "26000", "Index", "NIFTY 50 Index"),
    "NIFTY50": ("NIFTY 50", "26000", "Index", "NIFTY 50 Index"),
    "^NSEBANK": ("NIFTY BANK", "26004", "Index", "NIFTY Bank Index"),
    "^BANKNIFTY": ("NIFTY BANK", "26004", "Index", "NIFTY Bank Index"),
    "BANKNIFTY": ("NIFTY BANK", "26004", "Index", "NIFTY Bank Index"),
    "NIFTY BANK": ("NIFTY BANK", "26004", "Index", "NIFTY Bank Index"),
    "^CNXIT": ("NIFTY IT", "26001", "Index", "NIFTY IT Index"),
    "NIFTY IT": ("NIFTY IT", "26001", "Index", "NIFTY IT Index"),
    "NIFTYIT": ("NIFTY IT", "26001", "Index", "NIFTY IT Index"),
    "^CRSMID": ("NIFTY MIDCAP 100", "26005", "Index", "NIFTY Midcap 100 Index"),
    "NIFTY MIDCAP 100": ("NIFTY MIDCAP 100", "26005", "Index", "NIFTY Midcap 100 Index"),
    "^CNX100": ("NIFTY 100", "26007", "Index", "NIFTY 100 Index"),
    "^INDIAVIX": ("INDIA VIX", "26011", "Index", "India VIX Index"),
}

# Symbols that strictly do not belong to domestic NSE Cash/Index market
_NON_NSE_EXACT = {
    "^BSESN",
    "SENSEX",
    "BSE SENSEX",
    "^GSPC",
    "^IXIC",
    "^DJI",
    "TVC:GOLD",
    "TVC:SILVER",
    "GIFTNIFTY",
}

# Thread-safe persistent HTTP Keep-Alive session pool for charting.nseindia.in
_nse_session_lock = threading.Lock()
_nse_session = None

# Fast caches:
# 1. Resolved NSE token cache (cd_symbol -> token metadata dict, 24h TTL)
_nse_token_cache = HighPerformanceCache(default_ttl=86400)
_nse_tokens_loaded_from_db = False
_nse_db_lock = threading.Lock()

# 2. Fast OHLCV chart response cache (key -> (name, candles, volume_data), short TTL)
chart_history_cache = HighPerformanceCache(default_ttl=20)

_RANGE_DAYS_MAP = {
    "1d": 4,
    "5d": 10,
    "7d": 12,
    "1mo": 35,
    "3mo": 95,
    "6mo": 190,
    "1y": 375,
    "2y": 740,
    "3y": 1105,
    "5y": 1835,
}

_NSE_INTERVAL_MAP = {
    "5m": ("I", 300),
    "15m": ("I", 900),
    "1h": ("I", 3600),
    "60m": ("I", 3600),
    "1d": ("D", 1),
    "1w": ("W", 1),
    "1wk": ("W", 1),
    "1m": ("M", 1),
    "1mo": ("M", 1),
}


def _get_nse_session():
    """Return a shared, keep-alive requests Session configured for charting.nseindia.in."""
    global _nse_session
    if _nse_session is None:
        with _nse_session_lock:
            if _nse_session is None:
                sess = requests.Session()
                adapter = HTTPAdapter(pool_connections=32, pool_maxsize=32)
                sess.mount("https://", adapter)
                sess.mount("http://", adapter)
                sess.headers.update({
                    "User-Agent": (
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
                    ),
                    "Accept": "application/json, text/plain, */*",
                    "Referer": f"{NSE_CHART_BASE_URL}/",
                })
                _nse_session = sess
    return _nse_session


def _ensure_sqlite_token_table():
    """Ensure SQLite persistent cache table for NSE scrip tokens exists and warm RAM cache once."""
    global _nse_tokens_loaded_from_db
    if _nse_tokens_loaded_from_db:
        return
    with _nse_db_lock:
        if _nse_tokens_loaded_from_db:
            return
        try:
            os.makedirs(os.path.dirname(_SQLITE_DB_PATH), exist_ok=True)
            with sqlite3.connect(_SQLITE_DB_PATH) as conn:
                conn.execute(
                    """
                    CREATE TABLE IF NOT EXISTS nse_symbol_tokens (
                        cd_symbol TEXT PRIMARY KEY,
                        nse_symbol TEXT NOT NULL,
                        scripcode TEXT NOT NULL,
                        symbol_type TEXT NOT NULL,
                        description TEXT,
                        updated_at INTEGER NOT NULL
                    )
                    """
                )
                rows = conn.execute(
                    "SELECT cd_symbol, nse_symbol, scripcode, symbol_type, description FROM nse_symbol_tokens"
                ).fetchall()
                for cd_sym, nse_sym, scrip, stype, desc in rows:
                    _nse_token_cache.set(
                        cd_sym,
                        {
                            "nse_symbol": nse_sym,
                            "scripcode": scrip,
                            "symbol_type": stype,
                            "description": desc or nse_sym,
                        },
                        ttl=86400,
                    )
        except Exception:
            pass
        _nse_tokens_loaded_from_db = True


def _persist_token_to_db(cd_symbol, meta):
    """Save a resolved NSE symbol mapping into SQLite for instant cold-start lookups."""
    try:
        os.makedirs(os.path.dirname(_SQLITE_DB_PATH), exist_ok=True)
        with _nse_db_lock:
            with sqlite3.connect(_SQLITE_DB_PATH) as conn:
                conn.execute(
                    """
                    INSERT OR REPLACE INTO nse_symbol_tokens
                    (cd_symbol, nse_symbol, scripcode, symbol_type, description, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (
                        cd_symbol,
                        meta["nse_symbol"],
                        str(meta["scripcode"]),
                        meta["symbol_type"],
                        meta.get("description") or meta["nse_symbol"],
                        int(time.time()),
                    ),
                )
    except Exception:
        pass


def is_nse_incompatible_symbol(raw_symbol):
    """Return True when the symbol explicitly targets BSE, Global Indices, or Commodities."""
    if not raw_symbol:
        return True
    s = str(raw_symbol).strip().upper()
    if s in _NON_NSE_EXACT or "=F" in s:
        return True
    if s.endswith((".BO", ".BS", ".BSE")) or s.startswith("BSE:"):
        return True
    formatted = format_financial_symbol(s)
    if formatted in _NON_NSE_EXACT or "=F" in formatted or formatted.endswith(".BO"):
        return True
    if formatted.startswith("^") and formatted not in NSE_INDEX_SEEDS:
        return True
    return False


def _build_nse_token(scripcode):
    """Build base64 '<scripcode>-<DDMMYYYY_IST>' token expected by NSE charting API."""
    date_str = now_ist().strftime("%d%m%Y")
    raw_token = f"{scripcode}-{date_str}"
    return base64.b64encode(raw_token.encode("utf-8")).decode("ascii")


def _select_best_nse_candidate(items, target_base, is_index=False):
    """Select the exact matching NSE Equity or Index entry from symbolsDynamic response."""
    if not items or not isinstance(items, list):
        return None
    target_u = target_base.upper()
    eq_pref = f"{target_u}-EQ"

    if is_index:
        for it in items:
            if str(it.get("symbol", "")).upper() == target_u and str(it.get("type", "")).lower() == "index":
                return it
        for it in items:
            if str(it.get("symbol", "")).upper() == target_u:
                return it
        return None

    # Equities: strictly prefer -EQ series first, then exact series base match (-BE, -SM, -ST, -BZ, etc.)
    for it in items:
        if str(it.get("symbol", "")).upper() == eq_pref and str(it.get("type", "")).lower() == "equity":
            return it
    for it in items:
        sym_u = str(it.get("symbol", "")).upper()
        if str(it.get("type", "")).lower() == "equity" and (sym_u == target_u or sym_u.split("-")[0] == target_u):
            return it
    return None


def resolve_nse_symbol(raw_symbol):
    """Resolve a Capital Desk symbol into NSE Charting metadata ({nse_symbol, scripcode, symbol_type, description})."""
    if not raw_symbol or is_nse_incompatible_symbol(raw_symbol):
        return None

    _ensure_sqlite_token_table()

    formatted = format_financial_symbol(raw_symbol)
    if not formatted or is_nse_incompatible_symbol(formatted):
        return None

    # 1. Check RAM / SQLite-warmed cache first
    cached = _nse_token_cache.get(formatted)
    if cached is not None:
        return None if cached.get("not_found") else cached

    # 2. Instant check against seeded NSE indices
    raw_u = str(raw_symbol).strip().upper()
    seed = NSE_INDEX_SEEDS.get(formatted) or NSE_INDEX_SEEDS.get(raw_u)
    if seed:
        meta = {
            "nse_symbol": seed[0],
            "scripcode": seed[1],
            "symbol_type": seed[2],
            "description": seed[3],
        }
        _nse_token_cache.set(formatted, meta, ttl=86400)
        return meta

    # 3. Dynamic lookup via NSE symbolsDynamic (one-time per unknown stock)
    is_idx = formatted.startswith("^")
    base = re.sub(r"^(NSE:)", "", formatted, flags=re.IGNORECASE)
    base = re.sub(r"\.(NS|NSE)$", "", base, flags=re.IGNORECASE).strip().upper()
    query_sym = base.split("-")[0] if "-" in base else base
    segment = "IDX" if is_idx else "EQ"

    sess = _get_nse_session()
    try:
        resp = sess.get(
            f"{NSE_CHART_BASE_URL}/v1/exchanges/symbolsDynamic",
            params={"symbol": query_sym, "segment": segment},
            timeout=5,
        )
        if resp.status_code == 200:
            payload = resp.json()
            items = payload.get("data") or []
            chosen = _select_best_nse_candidate(items, query_sym, is_index=is_idx)
            if chosen and chosen.get("scripcode"):
                meta = {
                    "nse_symbol": str(chosen["symbol"]),
                    "scripcode": str(chosen["scripcode"]),
                    "symbol_type": str(chosen.get("type") or ("Index" if is_idx else "Equity")),
                    "description": str(chosen.get("description") or chosen["symbol"]),
                }
                _nse_token_cache.set(formatted, meta, ttl=86400)
                _persist_token_to_db(formatted, meta)
                return meta
    except Exception:
        pass

    # Negative short cache (5 min) avoids hammering NSE on delisted / BSE-only names
    _nse_token_cache.set(formatted, {"not_found": True}, ttl=300)
    return None


def resolve_nse_symbols_batch(symbols):
    """Resolve a list of symbols quickly into their NSE Charting ticker strings."""
    if not symbols:
        return {}
    out = {}
    for s in symbols[:100]:
        if not s:
            continue
        meta = resolve_nse_symbol(s)
        if meta:
            out[s] = meta["nse_symbol"]
    return out


def clear_nse_chart_caches():
    """Clear cached chart OHLCV responses so Admin data source changes apply immediately."""
    chart_history_cache.clear()


def _parse_nse_bars(raw_bars, interval):
    """Convert raw NSE charting bars into normalized (candles, volume_data) sorted chronologically."""
    candles = []
    volume_data = []
    candle_map = {}
    is_intraday = interval in ("5m", "15m", "30m", "60m", "1h", "90m")

    for b in raw_bars:
        if not isinstance(b, dict):
            continue
        raw_t = b.get("time")
        c_v = b.get("close")
        if raw_t is None or c_v is None:
            continue
        try:
            ts_ms = float(raw_t)
            close_val = float(c_v)
        except (TypeError, ValueError):
            continue
        if not (math.isfinite(close_val) and close_val > 0):
            continue

        o_v = b.get("open")
        h_v = b.get("high")
        l_v = b.get("low")
        v_v = b.get("volume", 0)

        try:
            open_val = float(o_v) if o_v is not None and math.isfinite(float(o_v)) else close_val
        except (TypeError, ValueError):
            open_val = close_val
        try:
            high_val = float(h_v) if h_v is not None and math.isfinite(float(h_v)) else max(open_val, close_val)
        except (TypeError, ValueError):
            high_val = max(open_val, close_val)
        try:
            low_val = float(l_v) if l_v is not None and math.isfinite(float(l_v)) else min(open_val, close_val)
        except (TypeError, ValueError):
            low_val = min(open_val, close_val)
        try:
            vol_val = max(0, int(float(v_v))) if v_v is not None else 0
        except (TypeError, ValueError):
            vol_val = 0

        open_val = round(open_val, 2)
        high_val = round(max(high_val, open_val, close_val), 2)
        low_val = round(min(low_val, open_val, close_val), 2)
        close_val = round(close_val, 2)

        # NSE sends epoch timestamps encoded in IST-as-UTC
        dt_nse = datetime.datetime.fromtimestamp(ts_ms / 1000.0, tz=datetime.timezone.utc)

        if is_intraday:
            true_ts = int(ts_ms // 1000) - _IST_OFFSET_SEC
            period_key = true_ts
            time_val = true_ts
        elif interval in ("1w", "1wk"):
            iso_year, iso_week, _ = dt_nse.isocalendar()
            period_key = f"{iso_year}-W{iso_week:02d}"
            monday = dt_nse - datetime.timedelta(days=dt_nse.weekday())
            time_val = monday.strftime("%Y-%m-%d")
        elif interval in ("1m", "1mo"):
            period_key = dt_nse.strftime("%Y-%m")
            time_val = dt_nse.strftime("%Y-%m-01")
        else:
            period_key = dt_nse.strftime("%Y-%m-%d")
            time_val = period_key

        if period_key in candle_map:
            idx = candle_map[period_key]
            existing_c = candles[idx]
            existing_v = volume_data[idx]
            existing_c["high"] = max(existing_c["high"], high_val)
            existing_c["low"] = min(existing_c["low"], low_val)
            existing_c["close"] = close_val
            existing_c["volume"] = existing_c.get("volume", 0) + vol_val
            existing_v["value"] += vol_val
            existing_v["color"] = "#26a69a" if existing_c["close"] >= existing_c["open"] else "#ef5350"
        else:
            candle_map[period_key] = len(candles)
            is_up = close_val >= open_val
            candles.append({
                "time": time_val,
                "open": open_val,
                "high": high_val,
                "low": low_val,
                "close": close_val,
                "volume": vol_val,
            })
            volume_data.append({
                "time": time_val,
                "value": vol_val,
                "color": "#26a69a" if is_up else "#ef5350",
            })

    return candles, volume_data


def fetch_nse_chart_history(raw_symbol, time_range="3y", interval="1d"):
    """Fetch normalized OHLCV chart data from charting.nseindia.in. Returns (name, candles, volume_data) or None."""
    meta = resolve_nse_symbol(raw_symbol)
    if not meta:
        return None

    interval_norm = str(interval or "1d").strip().lower()
    chart_type, time_interval = _NSE_INTERVAL_MAP.get(interval_norm, ("D", 1))

    # NSE stores epoch ranges in IST wall-clock seconds
    now_ist_dt = now_ist()
    to_ts = int(now_ist_dt.replace(tzinfo=datetime.timezone.utc).timestamp()) + 86400

    range_norm = str(time_range or "3y").strip().lower()
    if range_norm in ("all", "max"):
        from_ts = 0
    else:
        days = _RANGE_DAYS_MAP.get(range_norm, 1105)
        from_ts = max(0, int((now_ist_dt.replace(tzinfo=datetime.timezone.utc) - datetime.timedelta(days=days)).timestamp()))

    sess = _get_nse_session()
    try:
        resp = sess.get(
            f"{NSE_CHART_BASE_URL}/v1/charts/symbolHistoricalData",
            params={
                "token": _build_nse_token(meta["scripcode"]),
                "fromDate": from_ts,
                "toDate": to_ts,
                "symbol": meta["nse_symbol"],
                "symbolType": meta["symbol_type"],
                "chartType": chart_type,
                "timeInterval": time_interval,
            },
            timeout=8,
        )
        if resp.status_code != 200:
            return None
        payload = resp.json()
        if not payload or not payload.get("status"):
            return None
        raw_bars = payload.get("data") or []
        if not isinstance(raw_bars, list) or not raw_bars:
            return None

        candles, volume_data = _parse_nse_bars(raw_bars, interval_norm)
        if not candles:
            return None

        clean_key = re.sub(r"\.(NS|BO)$", "", format_financial_symbol(raw_symbol))
        display_name = meta.get("description") or POPULAR_INDIAN_STOCKS.get(clean_key) or meta["nse_symbol"]
        return display_name, candles, volume_data
    except Exception:
        return None


def fetch_nse_quote(symbol):
    """Fetch fast latest quote & previous close for an NSE symbol from charting.nseindia.in."""
    meta = resolve_nse_symbol(symbol)
    if not meta:
        return None

    now_ist_dt = now_ist()
    to_ts = int(now_ist_dt.replace(tzinfo=datetime.timezone.utc).timestamp()) + 86400
    from_ts_10d = max(0, int((now_ist_dt.replace(tzinfo=datetime.timezone.utc) - datetime.timedelta(days=14)).timestamp()))

    sess = _get_nse_session()
    try:
        resp = sess.get(
            f"{NSE_CHART_BASE_URL}/v1/charts/symbolHistoricalData",
            params={
                "token": _build_nse_token(meta["scripcode"]),
                "fromDate": from_ts_10d,
                "toDate": to_ts,
                "symbol": meta["nse_symbol"],
                "symbolType": meta["symbol_type"],
                "chartType": "D",
                "timeInterval": 1,
            },
            timeout=4.5,
        )
        if resp.status_code != 200:
            return None
        payload = resp.json()
        raw_bars = payload.get("data") or [] if isinstance(payload, dict) and payload.get("status") else []
        if not raw_bars:
            return None

        candles, _ = _parse_nse_bars(raw_bars, "1d")
        if not candles:
            return None

        today_str = now_ist_dt.strftime("%Y-%m-%d")
        last_bar = candles[-1]
        price = last_bar["close"]
        prev_close = candles[-2]["close"] if len(candles) >= 2 else last_bar["open"]

        # During active weekday market hours, verify live 1m bar if today's daily bar isn't emitted yet
        is_market_weekday = now_ist_dt.weekday() < 5 and (now_ist_dt.hour > 9 or (now_ist_dt.hour == 9 and now_ist_dt.minute >= 15))
        if is_market_weekday and last_bar["time"] != today_str:
            from_ts_1d = max(0, int((now_ist_dt.replace(tzinfo=datetime.timezone.utc) - datetime.timedelta(days=2)).timestamp()))
            r_1m = sess.get(
                f"{NSE_CHART_BASE_URL}/v1/charts/symbolHistoricalData",
                params={
                    "token": _build_nse_token(meta["scripcode"]),
                    "fromDate": from_ts_1d,
                    "toDate": to_ts,
                    "symbol": meta["nse_symbol"],
                    "symbolType": meta["symbol_type"],
                    "chartType": "I",
                    "timeInterval": 60,
                },
                timeout=3.5,
            )
            if r_1m.status_code == 200:
                p_1m = r_1m.json()
                bars_1m = p_1m.get("data") or [] if isinstance(p_1m, dict) and p_1m.get("status") else []
                today_1m = [
                    b for b in bars_1m
                    if isinstance(b, dict) and b.get("time") is not None and b.get("close") is not None
                    and datetime.datetime.fromtimestamp(float(b["time"]) / 1000.0, tz=datetime.timezone.utc).strftime("%Y-%m-%d") == today_str
                ]
                if today_1m:
                    prev_close = last_bar["close"]
                    price = round(float(today_1m[-1]["close"]), 2)

        change = round(float(price) - float(prev_close), 2)
        change_pct = round((change / float(prev_close)) * 100.0, 2) if prev_close else 0.0

        formatted = format_financial_symbol(symbol)
        clean_key = re.sub(r"\.(NS|BO)$", "", formatted)
        name = POPULAR_INDIAN_STOCKS.get(clean_key) or meta.get("description") or formatted

        return {
            "symbol": formatted,
            "name": name,
            "price": round(float(price), 2),
            "change": change,
            "change_pct": change_pct,
            "previous_close": round(float(prev_close), 2),
            "mcap_cr": "N/A",
            "data_source": "nse",
        }
    except Exception:
        return None
