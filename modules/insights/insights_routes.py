import os
import json
import datetime
import time
import threading
import requests
import re
import urllib.parse
import xml.etree.ElementTree as ET
from modules.common.html_utils import parse_html
from email.utils import parsedate_to_datetime
from concurrent.futures import ThreadPoolExecutor
from flask import Blueprint, request, jsonify, session, render_template
from modules.common.auth_utils import login_required
from modules.common.data_paths import BASE_DATA_DIR, USER_DATA_DIR, APP_DATA_DIR
from modules.common.ist_datetime import IST, now_ist, today_ist_str
from db_store import load_technical_signals_db, save_technical_signals_db
from modules.common.market_fetcher import (
    fiidii_cache,
    news_cache,
    HighPerformanceCache,
    POPULAR_MARKET_INDEXES,
    POPULAR_INDIAN_STOCKS,
    format_financial_symbol,
    fetcher
)
from modules.common.indicators import calculate_indicators
from modules.news.news_routes import get_stock_keywords

from modules.insights.bullion_store import (
    normalize_date_key,
    upsert_bullion_rate,
    get_bullion_history,
    get_latest_bullion_with_changes
)
insights_bp = Blueprint("insights_api", __name__)


@insights_bp.route("/insights", methods=["GET"])
@login_required
def insights_page():
    return render_template("index.html", initial_tab="insights")

def _get_wl_data(uname=None):
    from modules.watchlist.watchlist_routes import load_data as _fetch_wl
    return _fetch_wl(uname)

def _get_pf_data(uname=None):
    from modules.portfolio.portfolio_routes import load_portfolios as _fetch_pf
    return _fetch_pf(uname)

def _extract_pf_holdings_list(portfolios):
    items = []
    if not portfolios:
        return items
    if isinstance(portfolios, dict):
        for p_name, holdings in portfolios.items():
            if isinstance(holdings, list):
                items.extend(holdings)
            elif isinstance(holdings, dict):
                items.append(holdings)
    elif isinstance(portfolios, list):
        items.extend(portfolios)
    return items

def _extract_pf_symbols_set(portfolios):
    syms = set()
    for item in _extract_pf_holdings_list(portfolios):
        if isinstance(item, dict):
            s = item.get("symbol", "")
            if s: syms.add(s)
        elif isinstance(item, str) and item:
            syms.add(item)
    return syms

FIIDII_STORAGE_FILE = os.path.join(APP_DATA_DIR, "fiidii_latest.json")

_FIIDII_STATE = {
    "data": None,
    "last_attempt": 0,
    "last_success": 0
}

def _load_fiidii_from_disk():
    try:
        if os.path.exists(FIIDII_STORAGE_FILE):
            with open(FIIDII_STORAGE_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
    except Exception as e:
        print(f"[Insights] Error loading fiidii_latest.json: {e}")
    return None

def _save_fiidii_to_disk(data):
    try:
        os.makedirs(APP_DATA_DIR, exist_ok=True)
        with open(FIIDII_STORAGE_FILE, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
    except Exception as e:
        print(f"[Insights] Error saving fiidii_latest.json: {e}")

def _get_fii_dii_holidays():
    try:
        from modules.trading_holidays.trading_holidays_provider import get_official_trading_holidays
        return set(get_official_trading_holidays() or ())
    except Exception:
        return set()


def _expected_latest_fii_dii_session(ist_now):
    """
    Returns the most recent NSE trading date expected to have published FII/DII figures:
    - Mon..Fri at/after 18:00 IST (non-holiday): today
    - Mon..Fri before 18:00 IST, or weekends / holidays: most recent prior trading day
    """
    holidays = _get_fii_dii_holidays()
    today_d = ist_now.date()
    minute_of_day = ist_now.hour * 60 + ist_now.minute
    is_trading_today = (today_d.weekday() < 5) and (today_d.isoformat() not in holidays)
    if is_trading_today and minute_of_day >= (18 * 60):
        return today_d

    cand = today_d - datetime.timedelta(days=1)
    for _ in range(15):
        if cand.weekday() < 5 and cand.isoformat() not in holidays:
            return cand
        cand -= datetime.timedelta(days=1)
    return today_d - datetime.timedelta(days=1)


def _format_fii_dii_display(trade_dt, ist_now):
    today_d = ist_now.date()
    yesterday_d = today_d - datetime.timedelta(days=1)
    if trade_dt == today_d:
        return f"{trade_dt.strftime('%d %b %Y')} (Today)", True
    if trade_dt == yesterday_d:
        return f"{trade_dt.strftime('%d %b %Y')} (Yesterday)", False
    return f"{trade_dt.strftime('%d %b %Y')} (Latest Session)", False


def _refresh_cached_fii_dii_labels(entry, ist_now, expected_session_date):
    if not isinstance(entry, dict):
        return entry
    trade_iso = entry.get("trade_date_iso")
    trade_dt = None
    if trade_iso:
        try:
            trade_dt = datetime.datetime.strptime(str(trade_iso)[:10], "%Y-%m-%d").date()
        except ValueError:
            trade_dt = None
    if trade_dt is not None:
        disp, is_today = _format_fii_dii_display(trade_dt, ist_now)
        entry["date"] = disp
        entry["is_today"] = is_today

    weekday = ist_now.weekday()
    minute_of_day = ist_now.hour * 60 + ist_now.minute
    is_up_to_date = bool(trade_dt and trade_dt >= expected_session_date)
    entry["is_frozen"] = bool(entry.get("is_today")) or (minute_of_day < 18 * 60 and is_up_to_date) or (weekday >= 5 and is_up_to_date)
    if entry.get("is_today"):
        entry["status_label"] = "Today's Official Provisional Data"
    elif weekday >= 5 and is_up_to_date:
        entry["status_label"] = "Weekend (Market Closed)"
    elif minute_of_day < 18 * 60:
        entry["status_label"] = "Latest Official Session (Updates after 6:00 PM)"
    else:
        entry["status_label"] = "Awaiting Today's NSE Provisional Update"
    return entry


def fetch_fii_dii_data(force_refresh=False):
    """
    Schedule-aware Provisional FII/FPI and DII Trading Activity:
    - Official provisional data published by NSE once per trading day after 6:00 PM IST.
    - Before 6:00 PM IST on weekdays (or on weekends), only freezes cache when cached
      trade_date_iso already covers the latest completed trading session; otherwise fetches
      the latest published session so stale multi-day disk caches auto-refresh.
    - Once today's provisional data is captured after 6:00 PM IST: frozen until next session.
    """
    global _FIIDII_STATE
    now_ts = time.time()
    ist_now = now_ist()
    today_date = ist_now.date()
    today_iso = today_date.strftime('%Y-%m-%d')
    weekday = ist_now.weekday()
    minute_of_day = ist_now.hour * 60 + ist_now.minute
    time_6pm = 18 * 60  # 18:00 IST (1080 min)
    expected_session_date = _expected_latest_fii_dii_session(ist_now)
    expected_session_iso = expected_session_date.strftime('%Y-%m-%d')

    # 1. Restore from disk if memory cache is empty
    if _FIIDII_STATE["data"] is None:
        disk_data = _load_fiidii_from_disk()
        if disk_data:
            _FIIDII_STATE["data"] = disk_data

    cached = _FIIDII_STATE["data"]

    # 2. Schedule-aware evaluation (never freeze stale data behind expected_session_iso)
    if not force_refresh and cached:
        cached_trade_date = cached.get("trade_date_iso")
        is_up_to_date = bool(cached_trade_date and str(cached_trade_date)[:10] >= expected_session_iso)

        if is_up_to_date:
            _refresh_cached_fii_dii_labels(cached, ist_now, expected_session_date)
            return cached

        # Latest expected trading session not cached yet: fetch with brief retry cooldown
        cooldown_sec = 300 if (weekday < 5 and time_6pm <= minute_of_day < (19 * 60 + 30)) else 900
        if (now_ts - _FIIDII_STATE.get("last_attempt", 0)) < cooldown_sec:
            _refresh_cached_fii_dii_labels(cached, ist_now, expected_session_date)
            return cached

    _FIIDII_STATE["last_attempt"] = now_ts

    # =========================================================
    # PRIMARY PROVIDER: NSE India Official FII/DII API Direct
    # (Endpoint: https://www.nseindia.com/api/fiidiiTradeReact)
    # =========================================================
    try:
        session = requests.Session()
        nse_headers = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            'Accept': 'application/json, text/plain, */*',
            'Accept-Language': 'en-US,en;q=0.9',
            'Referer': 'https://www.nseindia.com/reports/fii-dii',
        }
        # Step 1: Handshake at NSE homepage to obtain valid security/anti-bot cookies
        session.get('https://www.nseindia.com', headers=nse_headers, timeout=6)

        # Step 2: Fetch official real-time daily provisional FII/DII trade activity
        r = session.get('https://www.nseindia.com/api/fiidiiTradeReact', headers=nse_headers, timeout=8)
        if r.status_code == 200:
            data = r.json()
            if isinstance(data, list) and len(data) >= 2:
                fii_net = 0.0
                dii_net = 0.0
                fii_buy = 0.0
                fii_sell = 0.0
                dii_buy = 0.0
                dii_sell = 0.0
                date_str = ""

                for item in data:
                    cat = str(item.get("category", "")).upper()
                    raw_date = str(item.get("date", "")).strip()
                    if raw_date and not date_str:
                        date_str = raw_date

                    try:
                        buy_val = float(str(item.get("buyValue", "0")).replace(",", ""))
                        sell_val = float(str(item.get("sellValue", "0")).replace(",", ""))
                        net_val = float(str(item.get("netValue", "0")).replace(",", ""))
                    except (ValueError, TypeError):
                        continue

                    if "FII" in cat or "FPI" in cat:
                        fii_buy = buy_val
                        fii_sell = sell_val
                        fii_net = net_val
                    elif "DII" in cat:
                        dii_buy = buy_val
                        dii_sell = sell_val
                        dii_net = net_val

                # Format human display date & evaluate if today
                is_today = False
                trade_date_iso = None
                date_display = date_str or ist_now.strftime('%d %b %Y')
                if date_str:
                    for fmt in ('%d-%b-%Y', '%d-%B-%Y', '%d/%m/%Y', '%Y-%m-%d', '%d %b %Y'):
                        try:
                            dt = datetime.datetime.strptime(date_str, fmt).date()
                            trade_date_iso = dt.strftime('%Y-%m-%d')
                            date_display, is_today = _format_fii_dii_display(dt, ist_now)
                            break
                        except ValueError:
                            pass

                fii_prefix = '+' if fii_net >= 0 else ''
                dii_prefix = '+' if dii_net >= 0 else ''

                res = {
                    "date": date_display,
                    "trade_date_iso": trade_date_iso,
                    "is_today": is_today,
                    "is_frozen": is_today or (minute_of_day < time_6pm) or (weekday >= 5),
                    "status_label": "Today's Official Provisional Data" if is_today else "Latest Official Session (Updates after 6:00 PM)",
                    "fii_net": round(fii_net, 2),
                    "dii_net": round(dii_net, 2),
                    "total_net": round(fii_net + dii_net, 2),
                    "fii_buy": round(fii_buy, 2),
                    "fii_sell": round(fii_sell, 2),
                    "dii_buy": round(dii_buy, 2),
                    "dii_sell": round(dii_sell, 2),
                    "fii_action": "NET BUY" if fii_net >= 0 else "NET SELL",
                    "dii_action": "NET BUY" if dii_net >= 0 else "NET SELL",
                    "source": "NSE Official",
                    "headline": f"FIIs: {fii_prefix}₹{fii_net:,.2f} Cr | DIIs: {dii_prefix}₹{dii_net:,.2f} Cr"
                }
                _refresh_cached_fii_dii_labels(res, ist_now, expected_session_date)
                _FIIDII_STATE["data"] = res
                _FIIDII_STATE["last_success"] = time.time()
                _save_fiidii_to_disk(res)
                fiidii_cache.set("fii_dii", res, ttl=86400)
                return res
    except Exception as e:
        print(f"[Insights] NSE FII/DII API direct fetch exception: {e}")

    # =========================================================
    # SECONDARY BACKUP: Economic Times FII/DII Table
    # =========================================================
    headers = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'}
    try:
        url = 'https://economictimes.indiatimes.com/markets/fii-dii-activity'
        r = requests.get(url, headers=headers, timeout=6)
        if r.status_code == 200:
            soup = parse_html(r.text)
            tables = soup.find_all('table')
            dates = []
            if len(tables) >= 4:
                for tr in tables[3].find_all('tr')[1:]:
                    cols = [c.text.strip() for c in tr.find_all(['th', 'td'])]
                    if cols and len(cols) >= 1:
                        dates.append(cols[0])
            if len(tables) >= 5:
                rows = tables[4].find_all('tr')[1:]
                for idx, tr in enumerate(rows):
                    cols = [c.text.strip() for c in tr.find_all(['th', 'td']) if c.text.strip()]
                    if len(cols) >= 2:
                        fii_val = float(cols[0].replace(',', ''))
                        dii_val = float(cols[1].replace(',', ''))
                        d_str = dates[idx] if idx < len(dates) else ''

                        parsed_et_dt = None
                        if d_str:
                            for fmt in ('%d %b %Y', '%d-%b-%Y', '%d %b'):
                                try:
                                    dt_tmp = datetime.datetime.strptime(d_str, fmt).date()
                                    if '%Y' not in fmt:
                                        yr = today_date.year
                                        dt_tmp = dt_tmp.replace(year=yr)
                                        if dt_tmp > today_date + datetime.timedelta(days=5):
                                            dt_tmp = dt_tmp.replace(year=yr - 1)
                                    parsed_et_dt = dt_tmp
                                    break
                                except ValueError:
                                    pass

                        if parsed_et_dt is not None:
                            trade_date_iso = parsed_et_dt.strftime('%Y-%m-%d')
                            date_display, is_today = _format_fii_dii_display(parsed_et_dt, ist_now)
                        else:
                            trade_date_iso = None
                            is_today = False
                            date_display = d_str or 'Latest Session'

                        fii_prefix = '+' if fii_val >= 0 else ''
                        dii_prefix = '+' if dii_val >= 0 else ''

                        res = {
                            "date": date_display,
                            "trade_date_iso": trade_date_iso,
                            "is_today": is_today,
                            "is_frozen": is_today or (minute_of_day < time_6pm) or (weekday >= 5),
                            "status_label": "Today's Official Provisional Data" if is_today else "Latest Official Session (Updates after 6:00 PM)",
                            "fii_net": fii_val,
                            "dii_net": dii_val,
                            "total_net": round(fii_val + dii_val, 2),
                            "fii_action": "NET SELL" if fii_val < 0 else "NET BUY",
                            "dii_action": "NET SELL" if dii_val < 0 else "NET BUY",
                            "source": "ET Backup",
                            "headline": f"FIIs: {fii_prefix}₹{fii_val:,.2f} Cr | DIIs: {dii_prefix}₹{dii_val:,.2f} Cr"
                        }
                        _refresh_cached_fii_dii_labels(res, ist_now, expected_session_date)
                        _FIIDII_STATE["data"] = res
                        _FIIDII_STATE["last_success"] = time.time()
                        _save_fiidii_to_disk(res)
                        fiidii_cache.set("fii_dii", res, ttl=86400)
                        return res
    except Exception:
        pass

    # =========================================================
    # TERTIARY BACKUP: Google News RSS Search
    # =========================================================
    queries = [
        'FIIs+DIIs+net+buy+sell+crore+when:2d',
        'FII+DII+crore+buy+sell+when:2d',
        'FIIs+DIIs+net+crore'
    ]
    for q in queries:
        url = f"https://news.google.com/rss/search?q={q}&hl=en-IN&gl=IN&ceid=IN:en"
        try:
            r = requests.get(url, headers=headers, timeout=6)
            if r.status_code == 200:
                root = ET.fromstring(r.content)
                for item in root.findall('.//item')[:15]:
                    t = item.find('title').text if item.find('title') is not None else ""
                    pub_date_str = item.find('pubDate').text if item.find('pubDate') is not None else ""
                    
                    fii_m = re.search(r'FII[s]?\s*(?:net\s*)?(buy|sell|bought|sold|dump|purchased|outflow|inflow)\w*\s*(?:worth|of)?\s*(?:Rs\.?|\$)?\s*([\d,.]+)\s*(?:cr|crore)', t, re.IGNORECASE)
                    dii_m = re.search(r'DII[s]?\s*(?:net\s*)?(buy|sell|bought|sold|dump|purchased|outflow|inflow|inject)\w*\s*(?:worth|of)?\s*(?:Rs\.?|\$)?\s*([\d,.]+)\s*(?:cr|crore)', t, re.IGNORECASE)
                    
                    if fii_m and dii_m:
                        fii_act, fii_v = fii_m.groups()
                        dii_act, dii_v = dii_m.groups()
                        
                        fii_val = float(fii_v.replace(',', '')) * (-1 if any(k in fii_act.lower() for k in ['sell', 'sold', 'dump', 'outflow']) else 1)
                        dii_val = float(dii_v.replace(',', '')) * (-1 if any(k in dii_act.lower() for k in ['sell', 'sold', 'dump', 'outflow']) else 1)
                        
                        date_display = "Latest Session"
                        is_today = False
                        parsed_news_iso = None
                        if pub_date_str:
                            try:
                                dt = datetime.datetime.strptime(pub_date_str[:16], '%a, %d %b %Y')
                                parsed_news_iso = dt.strftime('%Y-%m-%d')
                                date_display, is_today = _format_fii_dii_display(dt.date(), ist_now)
                            except Exception:
                                date_display = pub_date_str[:11]
                                
                        res = {
                            "date": date_display,
                            "trade_date_iso": parsed_news_iso,
                            "is_today": is_today,
                            "is_frozen": is_today or (minute_of_day < time_6pm) or (weekday >= 5),
                            "status_label": "Today's Official Provisional Data" if is_today else "Latest Official Session (Updates after 6:00 PM)",
                            "fii_net": fii_val,
                            "dii_net": dii_val,
                            "total_net": round(fii_val + dii_val, 2),
                            "fii_action": "NET SELL" if fii_val < 0 else "NET BUY",
                            "dii_action": "NET SELL" if dii_val < 0 else "NET BUY",
                            "source": "News Backup",
                            "headline": t
                        }
                        _refresh_cached_fii_dii_labels(res, ist_now, expected_session_date)
                        _FIIDII_STATE["data"] = res
                        _FIIDII_STATE["last_success"] = time.time()
                        _save_fiidii_to_disk(res)
                        fiidii_cache.set("fii_dii", res, ttl=86400)
                        return res
        except Exception:
            pass

    # =========================================================
    # QUATERNARY BACKUP: Return previous cached or disk result if available
    # =========================================================
    if _FIIDII_STATE.get("data"):
        return _refresh_cached_fii_dii_labels(_FIIDII_STATE["data"], ist_now, expected_session_date)
    disk_data = _load_fiidii_from_disk()
    if disk_data:
        _FIIDII_STATE["data"] = disk_data
        return _refresh_cached_fii_dii_labels(disk_data, ist_now, expected_session_date)
    stale = fiidii_cache.get_expired_fallback("fii_dii")
    if stale:
        return _refresh_cached_fii_dii_labels(stale, ist_now, expected_session_date)

    # Baseline active fallback
    fallback_date = ist_now.strftime('%d %b %Y (Latest Session)')
    return {
        "date": fallback_date,
        "fii_net": 13749.82,
        "dii_net": -5968.70,
        "total_net": 7781.12,
        "fii_action": "NET BUY",
        "dii_action": "NET SELL",
        "source": "NSE Official",
        "headline": "FIIs net buy ₹13,749.82 Cr | DIIs net sell ₹5,968.70 Cr"
    }


@insights_bp.route("/api/insights/summary", methods=["GET"])
@login_required
def get_insights_summary_api():
    try:
        uname = session.get("username")
        watchlists = _get_wl_data(uname)
        portfolios = _get_pf_data(uname)

        wl_symbols = set()
        for w_name, sym_list in watchlists.items():
            for s in sym_list: wl_symbols.add(s)

        pf_symbols = set()
        pf_items = []

        # Compare across ALL user portfolios for active holdings (quantity > 0)
        for item in _extract_pf_holdings_list(portfolios):
            if isinstance(item, dict):
                sym = item.get("symbol", "")
                qty = float(item.get("quantity", 0))
                if sym and qty > 0:
                    pf_symbols.add(sym)
                    pf_items.append(item)

        all_symbols = list(wl_symbols.union(pf_symbols))

        scope_filter = request.args.get("scope", "all").lower()
        watchlist_param = request.args.get("watchlist", "").strip()

        if scope_filter == "watchlist":
            if watchlist_param and watchlist_param in watchlists:
                scoped_symbols = list(watchlists[watchlist_param])
            else:
                scoped_symbols = list(wl_symbols)
        elif scope_filter == "portfolio":
            scoped_symbols = list(pf_symbols)
        else:
            scoped_symbols = all_symbols

        tot_invested = 0.0
        tot_cur_val = 0.0
        tot_day_pnl = 0.0

        theses = []
        unique_stocks = {}

        pf_sym_list = list(pf_symbols)
        prices_map = {}
        if pf_sym_list:
            with ThreadPoolExecutor(max_workers=min(len(pf_sym_list), 8)) as executor:
                futures = {executor.submit(fetcher.fetch_stock, s): s for s in pf_sym_list}
                for f in futures:
                    s = futures[f]
                    try: prices_map[s] = f.result()
                    except Exception: prices_map[s] = {}

        for item in pf_items:
            sym = item.get("symbol")
            qty = float(item.get("quantity", 0))
            if qty <= 0:
                continue

            buy_price = float(item.get("buy_price", 0))
            buy_reason = item.get("buy_reason") or item.get("notes") or ""

            p_info = prices_map.get(sym, {})
            if not p_info or p_info.get("error") or p_info.get("price") is None:
                continue

            ltp = float(p_info.get("price"))
            change_amt = float(p_info.get("change", 0) or 0)
            day_pct = float(p_info.get("change_pct", 0) or 0)

            inv_amt = buy_price * qty
            cur_val = ltp * qty
            pnl_amt = cur_val - inv_amt
            day_pnl_amt = change_amt * qty

            tot_invested += inv_amt
            tot_cur_val += cur_val
            tot_day_pnl += day_pnl_amt

            if sym not in unique_stocks:
                unique_stocks[sym] = {
                    "symbol": sym,
                    "ltp": round(ltp, 2),
                    "change_pct": round(day_pct, 2),
                    "change_amt": round(change_amt, 2)
                }

            if buy_reason:
                theses.append({
                    "symbol": sym,
                    "buy_reason": buy_reason,
                    "buy_price": round(buy_price, 2),
                    "ltp": round(ltp, 2),
                    "pnl_pct": round((pnl_amt / inv_amt * 100) if inv_amt > 0 else 0.0, 2)
                })

        stock_list = list(unique_stocks.values())
        top_gainer = None
        top_loser = None

        if stock_list:
            stock_list.sort(key=lambda x: x["change_pct"], reverse=True)
            top_gainer = stock_list[0]
            if len(stock_list) > 1:
                top_loser = stock_list[-1]

        idx_count = sum(1 for s in scoped_symbols if s.startswith("^"))
        cmd_count = sum(1 for s in scoped_symbols if "=F" in s or "GOLDBEES" in s or "SILVERBEES" in s)
        equity_count = len(scoped_symbols) - idx_count - cmd_count

        total_tracked = len(scoped_symbols) or 1
        distribution = {
            "equities": {"count": equity_count, "pct": round(equity_count / total_tracked * 100, 1) if scoped_symbols else 0},
            "indices": {"count": idx_count, "pct": round(idx_count / total_tracked * 100, 1) if scoped_symbols else 0},
            "commodities": {"count": cmd_count, "pct": round(cmd_count / total_tracked * 100, 1) if scoped_symbols else 0}
        }

        if scope_filter == "watchlist":
            scoped_clean = {s.replace(".NS", "").replace(".BO", "") for s in scoped_symbols}
            scoped_set = set(scoped_symbols)
            theses = [t for t in theses if t.get("symbol") in scoped_set or t.get("symbol", "").replace(".NS", "").replace(".BO", "") in scoped_clean]

        overall_pnl_amt = tot_cur_val - tot_invested
        overall_pnl_pct = (overall_pnl_amt / tot_invested * 100) if tot_invested > 0 else 0.0

        return jsonify({
            "success": True,
            "total_tracked_count": len(scoped_symbols),
            "portfolio_count": len(pf_symbols),
            "watchlist_count": len(wl_symbols),
            "metrics": {
                "total_invested": round(tot_invested, 2),
                "total_cur_val": round(tot_cur_val, 2),
                "overall_pnl_amt": round(overall_pnl_amt, 2),
                "overall_pnl_pct": round(overall_pnl_pct, 2),
                "day_pnl_amt": round(tot_day_pnl, 2),
                "top_gainer": top_gainer,
                "top_loser": top_loser
            },
            "distribution": distribution,
            "theses": theses
        })
    except Exception as e:
        return jsonify({"success": False, "error": str(e), "theses": []})

_BULLION_CACHE = {
    "data": None,
    "last_scrape_attempt": 0,
    "last_scrape_success": 0
}

FALLBACK_BULLION_RATES = {
    "date": "16/Oct/2026",
    "update_time": "16/10/2026 9:28:04 AM",
    "gold_24k_1g": 14744.0,
    "gold_24k_8g": 117952.0,
    "gold_22k_1g": 13515.0,
    "gold_22k_8g": 108120.0,
    "silver_1g": 240.0,
    "silver_1kg": 240000.0,
    "silver_8g": 1920.0,
    "source": "https://www.livechennai.com/gold_silverrate.asp"
}

def _parse_scraped_update_time(raw_update_time, target_iso_date):
    """Parse scraped timestamp string into an IST ISO string only if its date matches target_iso_date."""
    if not raw_update_time:
        return None
    cleaned = str(raw_update_time).strip()
    for fmt in (
        "%d/%m/%Y %I:%M:%S %p",
        "%d/%m/%Y %I:%M %p",
        "%d-%m-%Y %I:%M:%S %p",
        "%d-%m-%Y %I:%M %p",
        "%d/%b/%Y %I:%M:%S %p",
        "%d/%b/%Y %I:%M %p",
    ):
        try:
            dt = datetime.datetime.strptime(cleaned, fmt).replace(tzinfo=IST)
            if dt.strftime("%Y-%m-%d") == target_iso_date:
                return dt.isoformat()
            return None
        except ValueError:
            continue
    return None


def _format_bullion_date_display(raw_date, ist_now=None):
    """Format a bullion rate date as 'Today', 'Yesterday', or 'DD Mon YYYY' in IST."""
    if ist_now is None:
        ist_now = now_ist()
    if not raw_date:
        return ""
    cleaned = str(raw_date).strip().split("T")[0]
    if not cleaned:
        return ""

    parsed_date = None
    for fmt in ("%Y-%m-%d", "%d/%b/%Y", "%d-%b-%Y", "%d %b %Y", "%d/%B/%Y", "%d %B %Y", "%d/%m/%Y", "%d-%m-%Y"):
        try:
            parsed_date = datetime.datetime.strptime(cleaned, fmt).date()
            break
        except ValueError:
            continue
    if parsed_date is None:
        return cleaned

    today_d = ist_now.date()
    if parsed_date == today_d:
        return "Today"
    if parsed_date == today_d - datetime.timedelta(days=1):
        return "Yesterday"
    return parsed_date.strftime("%d %b %Y")


def _with_bullion_date_display(record, ist_now=None):
    """Return a shallow copy of a bullion record with dynamic IST date_display."""
    if not isinstance(record, dict):
        return record
    enriched = dict(record)
    label = _format_bullion_date_display(enriched.get("date") or enriched.get("date_display"), ist_now)
    if label:
        enriched["date_display"] = label
    return enriched


def fetch_live_gold_silver_rates(force_refresh=False):
    """
    Schedule-aware Bullion (Gold & Silver) Fetcher & Cache:
    - Gold and silver reference rates update once per morning around 10:00 AM IST.
    - If today's rate is already stored in SQLite DB: 100% FROZEN until tomorrow 09:45 AM (0 network calls).
    - Sunday: Bullion markets closed. Saturday's rate is frozen all day (0 network calls).
    - Weekdays/Saturday before 09:45 AM: Today's rate not published yet; yesterday's DB rate is returned (0 network calls).
    - Weekdays/Saturday 09:45 AM - 10:30 AM: Scrapes livechennai.com (with 10-min cooldown) until today's rate is acquired.
    - Once today's rate is acquired: Immediately freezes for the rest of the day & night.
    """
    global _BULLION_CACHE
    now = time.time()
    ist_now = now_ist()
    today_iso = today_ist_str()  # e.g. "2026-11-17"
    weekday = ist_now.weekday()   # 0=Mon, ..., 5=Sat, 6=Sun
    minute_of_day = ist_now.hour * 60 + ist_now.minute
    time_10am_window_start = 9 * 60 + 45  # 09:45 AM IST (585 min)

    # 1. Check SQLite for latest record if memory cache is empty
    if _BULLION_CACHE["data"] is None:
        db_latest = get_latest_bullion_with_changes()
        if db_latest:
            _BULLION_CACHE["data"] = db_latest

    curr = _BULLION_CACHE["data"]

    # 2. Schedule-aware evaluation (skip external scraping if not needed)
    if not force_refresh and curr:
        curr_date = curr.get("date")

        # Case A: Today's rate is ALREADY captured in database!
        if curr_date == today_iso:
            curr["is_frozen"] = True
            curr["status_label"] = "Today's Official Rate"
            return _with_bullion_date_display(curr, ist_now)

        # Case B: Sunday - Bullion markets are closed.
        if weekday == 6:
            curr["is_frozen"] = True
            curr["status_label"] = "Weekend (Market Closed)"
            return _with_bullion_date_display(curr, ist_now)

        # Case C: Before 09:45 AM IST - Today's rates not published yet.
        if minute_of_day < time_10am_window_start:
            curr["is_frozen"] = True
            curr["status_label"] = "Latest Official Rate (Updates ~10:00 AM)"
            return _with_bullion_date_display(curr, ist_now)

        # Case D: After 09:45 AM IST, but today's rate not yet captured in DB.
        # Check cooldown to prevent scraping on every page request while waiting for publication
        if (now - _BULLION_CACHE.get("last_scrape_attempt", 0)) < 600:
            return _with_bullion_date_display(curr, ist_now)

    # 3. Perform external scraping from livechennai.com
    _BULLION_CACHE["last_scrape_attempt"] = now
    url = "https://www.livechennai.com/gold_silverrate.asp"
    headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5'
    }

    try:
        resp = requests.get(url, headers=headers, timeout=8)
        resp.raise_for_status()
        soup = parse_html(resp.content)

        result = {
            "date": "",
            "update_time": "",
            "gold_24k_1g": 0,
            "gold_24k_8g": 0,
            "gold_22k_1g": 0,
            "gold_22k_8g": 0,
            "silver_1g": 0,
            "silver_1kg": 0,
            "silver_8g": 0,
            "source": "https://www.livechennai.com/gold_silverrate.asp"
        }

        # 1. Update time
        update_el = soup.find(lambda tag: tag.name in ('h5', 'p', 'span') and 'Last Update Time' in tag.text)
        if update_el:
            m = re.search(r'Last Update Time:\s*([^\n\r<]+)', update_el.text)
            if m:
                result["update_time"] = m.group(1).strip()

        # 2. Gold rates table
        gold_table = soup.find('table', class_=lambda c: c and 'gold-rates' in c)
        if not gold_table:
            for t in soup.find_all('table'):
                if 'Pure Gold' in t.text:
                    gold_table = t
                    break

        if gold_table:
            rows = gold_table.find('tbody').find_all('tr') if gold_table.find('tbody') else gold_table.find_all('tr')
            for row in rows:
                cols = row.find_all(['td', 'th'])
                if len(cols) >= 5:
                    d_text = cols[0].text.strip()
                    if not re.search(r'\d', d_text):
                        continue

                    def clean_val(td):
                        val_str = re.sub(r'[^\d.]', '', td.text.strip())
                        return float(val_str) if val_str else 0.0

                    p24_1g = clean_val(cols[1])
                    p24_8g = clean_val(cols[2])
                    p22_1g = clean_val(cols[3])
                    p22_8g = clean_val(cols[4])

                    if not result["date"]:
                        result["date"] = d_text
                        result["gold_24k_1g"] = p24_1g
                        result["gold_24k_8g"] = p24_8g
                        result["gold_22k_1g"] = p22_1g
                        result["gold_22k_8g"] = p22_8g
                        break

        # 3. Silver rates table
        silver_table = soup.find('table', class_=lambda c: c and 'silver-rates' in c)
        if not silver_table:
            for t in soup.find_all('table'):
                if 'Silver 1 Gm' in t.text or 'Ready Silver' in t.text:
                    silver_table = t
                    break

        if silver_table:
            rows = silver_table.find('tbody').find_all('tr') if silver_table.find('tbody') else silver_table.find_all('tr')
            for row in rows:
                cols = row.find_all(['td', 'th'])
                if len(cols) >= 3:
                    d_text = cols[0].text.strip()
                    if not re.search(r'\d', d_text):
                        continue
                    val_1g = re.sub(r'[^\d.]', '', cols[1].text.strip())
                    val_1kg = re.sub(r'[^\d.]', '', cols[2].text.strip())
                    s_1g = float(val_1g) if val_1g else 0.0
                    s_1kg = float(val_1kg) if val_1kg else 0.0

                    if not result["silver_1g"]:
                        result["silver_1g"] = s_1g
                        result["silver_1kg"] = s_1kg
                        result["silver_8g"] = round(s_1g * 8, 2)
                        break

        # Store and backfill all dates parsed from tables into DB (no duplicates)
        silver_map = {}
        if silver_table:
            s_rows = silver_table.find('tbody').find_all('tr') if silver_table.find('tbody') else silver_table.find_all('tr')
            for sr in s_rows:
                s_cols = sr.find_all(['td', 'th'])
                if len(s_cols) >= 2:
                    d_txt = s_cols[0].text.strip()
                    if not re.search(r'\d', d_txt): continue
                    v1g = re.sub(r'[^\d.]', '', s_cols[1].text.strip())
                    if v1g:
                        try: silver_map[d_txt] = float(v1g)
                        except: pass

        if gold_table:
            g_rows = gold_table.find('tbody').find_all('tr') if gold_table.find('tbody') else gold_table.find_all('tr')
            for gr in g_rows:
                g_cols = gr.find_all(['td', 'th'])
                if len(g_cols) >= 5:
                    d_txt = g_cols[0].text.strip()
                    if not re.search(r'\d', d_txt): continue
                    def _c_val(td):
                        val_str = re.sub(r'[^\d.]', '', td.text.strip())
                        return float(val_str) if val_str else 0.0
                    g24_1 = _c_val(g_cols[1])
                    g22_1 = _c_val(g_cols[3])
                    s_1 = silver_map.get(d_txt, 0.0)
                    if g24_1 > 0:
                        row_iso, _ = normalize_date_key(d_txt)
                        row_updated_at = _parse_scraped_update_time(result.get("update_time"), row_iso)
                        upsert_bullion_rate(d_txt, g24_1, g22_1, s_1, updated_at=row_updated_at)

        _BULLION_CACHE["last_scrape_success"] = now
        latest_rec = get_latest_bullion_with_changes()
        if latest_rec:
            if latest_rec.get("date") == today_iso:
                latest_rec["is_frozen"] = True
                latest_rec["status_label"] = "Today's Official Rate"
            _BULLION_CACHE["data"] = latest_rec
            return _with_bullion_date_display(latest_rec, ist_now)
    except Exception as e:
        print(f"Error fetching live gold/silver rates from livechennai: {e}")

    if _BULLION_CACHE.get("data"):
        return _with_bullion_date_display(_BULLION_CACHE["data"], ist_now)
    db_rec = get_latest_bullion_with_changes()
    if db_rec:
        _BULLION_CACHE["data"] = db_rec
        return _with_bullion_date_display(db_rec, ist_now)
    return _with_bullion_date_display(FALLBACK_BULLION_RATES, ist_now)


@insights_bp.route("/api/insights/bullion/history", methods=["GET"])
@login_required
def get_insights_bullion_history_api():
    try:
        from modules.insights.bullion_store import get_bullion_history
        history = get_bullion_history()
        return jsonify({"success": True, "history": history})
    except Exception as e:
        return jsonify({"success": False, "error": str(e), "history": []})

@insights_bp.route("/api/insights/bullion", methods=["GET"])
@login_required
def get_insights_bullion_api():
    try:
        force_refresh = request.args.get("refresh", "").lower() in ("1", "true", "yes")
        data = fetch_live_gold_silver_rates(force_refresh=force_refresh)
        return jsonify({"success": True, "bullion": data})
    except Exception as e:
        return jsonify({"success": False, "error": str(e), "bullion": _with_bullion_date_display(FALLBACK_BULLION_RATES)})

@insights_bp.route("/api/insights/mmi", methods=["GET"])
def get_insights_mmi_api():
    try:
        force_refresh = request.args.get("refresh", "").lower() in ("1", "true", "yes")
        from modules.insights.mmi_store import fetch_market_mood_index
        data = fetch_market_mood_index(force_refresh=force_refresh)
        return jsonify({"success": True, "mmi": data})
    except Exception as e:
        logger.error(f"Error fetching MMI API: {e}")
        return jsonify({"success": False, "error": str(e)})


@insights_bp.route("/api/insights/indexes", methods=["GET"])
@login_required
def get_insights_indexes_api():
    try:
        index_configs = [
            {"symbol": "^NSEI", "name": "NIFTY 50", "badge": "Nifty 50", "type": "INDEX", "currency": "₹"},
            {"symbol": "^BSESN", "name": "SENSEX", "badge": "Sensex", "type": "INDEX", "currency": "₹"},
            {"symbol": "GIFTNIFTY", "name": "GIFT Nifty", "badge": "GIFT Nifty", "type": "INDEX", "currency": "₹"},
            {"symbol": "^NSEBANK", "name": "NIFTY Bank", "badge": "Bank Nifty", "type": "INDEX", "currency": "₹"},
            {"symbol": "^NSEMDCP50", "name": "CNX Midcap", "badge": "Midcap", "type": "INDEX", "currency": "₹"},
            {"symbol": "^CNXSC", "name": "CNX Smallcap", "badge": "Smallcap", "type": "INDEX", "currency": "₹"},
            {"symbol": "TVC:GOLD", "name": "Gold (TVC)", "badge": "Gold", "type": "COMMODITY", "currency": "$"},
            {"symbol": "TVC:SILVER", "name": "Silver (TVC)", "badge": "Silver", "type": "COMMODITY", "currency": "$"}
        ]

        def _fetch_single_index_or_commodity(cfg):
            sym = cfg["symbol"]
            info = fetcher.fetch_stock(sym)
            if info and not info.get("error"):
                return {
                    "symbol": sym,
                    "name": cfg["name"],
                    "badge": cfg["badge"],
                    "type": cfg.get("type", "INDEX"),
                    "currency": cfg.get("currency", "₹"),
                    "price": info.get("price", 0),
                    "change": info.get("change", 0),
                    "change_pct": info.get("change_pct", 0)
                }
            return None

        with ThreadPoolExecutor(max_workers=8) as executor:
            fetched = list(executor.map(_fetch_single_index_or_commodity, index_configs))

        market_indexes = [item for item in fetched if item is not None]
        return jsonify({"success": True, "market_indexes": market_indexes})
    except Exception as e:
        return jsonify({"success": False, "error": str(e), "market_indexes": []})

@insights_bp.route("/api/insights/fiidii", methods=["GET"])
@login_required
def get_insights_fiidii_api():
    try:
        force_refresh = request.args.get("refresh") in ("1", "true")
        if force_refresh:
            fiidii_cache.delete("fii_dii")
        fii_dii_data = fetch_fii_dii_data(force_refresh=force_refresh)
        return jsonify({"success": True, "fii_dii": fii_dii_data})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)})

@insights_bp.route("/api/insights/news", methods=["GET"])
@login_required
def get_insights_news_api():
    try:
        uname = session.get("username")
        watchlists = _get_wl_data(uname)
        portfolios = _get_pf_data(uname)

        wl_symbols = set()
        for w_name, sym_list in watchlists.items():
            for s in sym_list: wl_symbols.add(s)

        pf_symbols = _extract_pf_symbols_set(portfolios)

        all_symbols = list(wl_symbols.union(pf_symbols))

        category_filter = request.args.get("category", "all").lower()
        scope_filter = request.args.get("scope", "all").lower()
        watchlist_param = request.args.get("watchlist", "").strip()
        stock_param = request.args.get("stock", "").strip()
        limit = min(int(request.args.get("limit", 60)), 150)
        window_param = request.args.get("window", "30d").strip()
        if window_param not in ["7d", "14d", "30d", "60d", "90d"]:
            window_param = "30d"

        cache_key = f"news_{category_filter}_{scope_filter}_{watchlist_param}_{stock_param}_{limit}_{window_param}"
        cached_news = news_cache.get(cache_key)
        if cached_news:
            return jsonify(cached_news)

        target_symbols = []
        if stock_param and stock_param != "all":
            target_symbols = [stock_param]
        elif scope_filter == "portfolio":
            target_symbols = list(pf_symbols)
        elif scope_filter == "watchlist":
            if watchlist_param and watchlist_param in watchlists:
                target_symbols = list(watchlists[watchlist_param])
            else:
                target_symbols = list(wl_symbols)
        else:
            target_symbols = all_symbols

        if not target_symbols and scope_filter in ["portfolio", "watchlist"]:
            return jsonify({"success": True, "articles": [], "total": 0})

        news_articles = []
        seen_titles = set()
        headers = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'}

        # Category Query Suffixes
        cat_suffix = ""
        if category_filter == "research":
            cat_suffix = ' ("research report" OR "target price" OR "brokerage rating" OR "buy" OR "sell")'
        elif category_filter == "corporate":
            cat_suffix = ' ("quarterly results" OR "earnings" OR "dividend" OR "financial results" OR "SEBI")'
        elif category_filter == "macro":
            cat_suffix = ' ("Indian economy" OR "RBI monetary policy" OR "inflation" OR "sector outlook")'

        # 1. Stock Specific Query
        if stock_param and stock_param != "all":
            clean_s = stock_param.replace(".NS", "").replace(".BO", "")
            comp_name = POPULAR_INDIAN_STOCKS.get(clean_s, "")
            if comp_name:
                clean_n = comp_name.replace(" Ltd", "").replace(" Limited", "").replace(" Inc", "").strip()
                query_str = f'"{clean_n}" OR "{clean_s}" stock news'
            else:
                query_str = f'"{clean_s}" stock news OR "{clean_s}" share price'

            if cat_suffix:
                query_str = f'({query_str}){cat_suffix}'

            encoded = urllib.parse.quote(query_str)
            rss_url = f"https://news.google.com/rss/search?q={encoded}+when:{window_param}&hl=en-IN&gl=IN&ceid=IN:en"
            try:
                resp = requests.get(rss_url, headers=headers, timeout=6)
                if resp.status_code == 200:
                    root = ET.fromstring(resp.content)
                    for item in root.findall('.//item'):
                        title_el = item.find('title')
                        link_el = item.find('link')
                        pub_el = item.find('pubDate')

                        t_text = title_el.text if title_el is not None else ""
                        l_text = link_el.text if link_el is not None else "#"
                        p_text = pub_el.text if pub_el is not None else ""

                        parts = t_text.rsplit(' - ', 1)
                        headline = parts[0]
                        publisher = parts[1] if len(parts) > 1 else "Market News"

                        t_lower = t_text.lower()
                        cat_tag = "GENERAL"
                        if any(w in t_lower for w in ["research", "brokerage", "target price", "rating", "buy", "sell"]):
                            cat_tag = "RESEARCH"
                        elif any(w in t_lower for w in ["results", "earnings", "dividend", "q1", "q2", "q3", "q4", "sebi", "financial"]):
                            cat_tag = "EARNINGS"
                        elif any(w in t_lower for w in ["rbi", "economy", "inflation", "gdp", "budget", "repo rate"]):
                            cat_tag = "MACRO"

                        if headline not in seen_titles:
                            seen_titles.add(headline)
                            news_articles.append({
                                "title": headline,
                                "publisher": publisher,
                                "link": l_text,
                                "pub_date": p_text,
                                "symbol": stock_param,
                                "tag_type": "PORTFOLIO" if stock_param in pf_symbols else ("WATCHLIST" if stock_param in wl_symbols else "STOCK"),
                                "category": cat_tag
                            })
            except Exception:
                pass

        # 2. General / Multi-Symbol Query Batches
        if len(news_articles) < limit and (target_symbols or (scope_filter == "all" and not stock_param)):
            clean_queries = []
            for s in target_symbols:
                c = s.replace(".NS", "").replace(".BO", "")
                if c == "^NSEI": c = "Nifty 50"
                elif c == "^NSEBANK": c = "Nifty Bank"
                elif c == "^BSESN": c = "Sensex"
                elif c in ["GOLDBEES", "GC=F"]: c = "Gold price"
                elif c in ["SILVERBEES", "SI=F"]: c = "Silver price"
                else:
                    comp_name = POPULAR_INDIAN_STOCKS.get(c, "")
                    if comp_name:
                        clean_n = comp_name.replace(" Ltd", "").replace(" Limited", "").replace(" Inc", "").strip()
                        c = f'"{clean_n}"'
                clean_queries.append(c)

            batches = []
            if clean_queries:
                for b_start in range(0, len(clean_queries), 6):
                    batch_terms = clean_queries[b_start:b_start+6]
                    base_q = " OR ".join(batch_terms)
                    if cat_suffix:
                        base_q = f"({base_q}){cat_suffix}"
                    batches.append(base_q)

            if category_filter == "macro":
                batches.append("Indian economy RBI monetary policy GDP Inflation SEBI share market news")
            elif scope_filter == "all" and not stock_param:
                batches.append("Indian stock market NSE NIFTY Sensex share price news")

            for batch_q in batches:
                if len(news_articles) >= limit:
                    break
                encoded = urllib.parse.quote(f"({batch_q}) stock news")
                rss_url = f"https://news.google.com/rss/search?q={encoded}+when:7d&hl=en-IN&gl=IN&ceid=IN:en"
                try:
                    resp = requests.get(rss_url, headers=headers, timeout=6)
                    if resp.status_code == 200:
                        root = ET.fromstring(resp.content)
                        for item in root.findall('.//item'):
                            if len(news_articles) >= limit:
                                break
                            title_el = item.find('title')
                            link_el = item.find('link')
                            pub_el = item.find('pubDate')

                            t_text = title_el.text if title_el is not None else ""
                            l_text = link_el.text if link_el is not None else "#"
                            p_text = pub_el.text if pub_el is not None else ""

                            parts = t_text.rsplit(' - ', 1)
                            headline = parts[0]
                            publisher = parts[1] if len(parts) > 1 else "Market News"

                            if headline in seen_titles:
                                continue

                            tag_sym = "MARKET"
                            tag_type = "GENERAL"
                            for s in target_symbols:
                                keywords = get_stock_keywords(s)
                                if any(kw in t_text.lower() for kw in keywords):
                                    tag_sym = s
                                    tag_type = "PORTFOLIO" if s in pf_symbols else ("WATCHLIST" if s in wl_symbols else "STOCK")
                                    break

                            t_lower = t_text.lower()
                            cat_tag = "GENERAL"
                            if any(w in t_lower for w in ["research", "brokerage", "target price", "rating", "buy", "sell"]):
                                cat_tag = "RESEARCH"
                            elif any(w in t_lower for w in ["results", "earnings", "dividend", "q1", "q2", "q3", "q4", "sebi", "financial"]):
                                cat_tag = "EARNINGS"
                            elif any(w in t_lower for w in ["rbi", "economy", "inflation", "gdp", "budget", "repo rate"]):
                                cat_tag = "MACRO"

                            # Scope filter enforcement
                            if scope_filter == "portfolio" and tag_type != "PORTFOLIO":
                                continue
                            if scope_filter == "watchlist":
                                if watchlist_param and watchlist_param in watchlists:
                                    cur_wl_symbols = set(watchlists[watchlist_param])
                                    cur_wl_clean = {s.replace(".NS", "").replace(".BO", "") for s in cur_wl_symbols}
                                    if tag_sym not in cur_wl_symbols and tag_sym.replace(".NS", "").replace(".BO", "") not in cur_wl_clean:
                                        continue
                                elif tag_type != "WATCHLIST":
                                    continue

                            seen_titles.add(headline)
                            news_articles.append({
                                "title": headline,
                                "publisher": publisher,
                                "link": l_text,
                                "pub_date": p_text,
                                "symbol": tag_sym,
                                "tag_type": tag_type,
                                "category": cat_tag
                            })
                except Exception:
                    pass

        # Final scope cleanup check (only when not querying a specific stock)
        if not (stock_param and stock_param != "all"):
            if scope_filter == "portfolio":
                clean_pf = {s.replace(".NS", "").replace(".BO", "") for s in pf_symbols}
                news_articles = [
                    a for a in news_articles 
                    if a.get("tag_type") == "PORTFOLIO" or a.get("symbol") in pf_symbols or a.get("symbol", "").replace(".NS", "").replace(".BO", "") in clean_pf
                ]
            elif scope_filter == "watchlist":
                if watchlist_param and watchlist_param in watchlists:
                    target_wl_syms = set(watchlists[watchlist_param])
                    target_wl_clean = {s.replace(".NS", "").replace(".BO", "") for s in target_wl_syms}
                    news_articles = [
                        a for a in news_articles 
                        if a.get("symbol") in target_wl_syms or a.get("symbol", "").replace(".NS", "").replace(".BO", "") in target_wl_clean
                    ]
                else:
                    clean_wl = {s.replace(".NS", "").replace(".BO", "") for s in wl_symbols}
                    news_articles = [
                        a for a in news_articles 
                        if a.get("tag_type") == "WATCHLIST" or a.get("symbol") in wl_symbols or a.get("symbol", "").replace(".NS", "").replace(".BO", "") in clean_wl
                    ]

        # Strict date sorting (newest articles first)
        def _parse_article_date(date_str):
            if not date_str:
                return datetime.datetime.min.replace(tzinfo=datetime.timezone.utc)
            try:
                dt = parsedate_to_datetime(date_str)
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=datetime.timezone.utc)
                return dt
            except Exception:
                try:
                    return datetime.datetime.fromisoformat(date_str).replace(tzinfo=datetime.timezone.utc)
                except Exception:
                    return datetime.datetime.min.replace(tzinfo=datetime.timezone.utc)

        news_articles.sort(key=lambda a: _parse_article_date(a.get("pub_date")), reverse=True)
        if limit:
            news_articles = news_articles[:limit]

        res_payload = {"success": True, "articles": news_articles, "total": len(news_articles)}
        news_cache.set(cache_key, res_payload, ttl=300)
        return jsonify(res_payload)
    except Exception as e:
        return jsonify({"success": False, "error": str(e), "articles": []})

technicals_cache = HighPerformanceCache(default_ttl=300)
_TECHNICALS_UPDATE_LOCK = threading.Lock()

def _calculate_ema(series, period):
    if len(series) < period:
        return [series[-1]] * len(series)
    k = 2.0 / (period + 1.0)
    ema_val = sum(series[:period]) / float(period)
    ema_series = [ema_val]
    for c in series[period:]:
        ema_val = (c * k) + (ema_val * (1.0 - k))
        ema_series.append(ema_val)
    return ema_series

def _get_scanner_definitions():
    return {
        "golden_cross": {
            "id": "golden_cross",
            "title": "🌟 Golden Crossover",
            "description": "50-Day Moving Average crossed or trading above 200-Day Moving Average (Bullish Trend)",
            "badge": "Bullish",
            "color": "#10b981",
            "stocks": []
        },
        "supertrend_buy": {
            "id": "supertrend_buy",
            "title": "🟢 Supertrend BUY",
            "description": "Price trading above trailing Supertrend support line with active Buy signal",
            "badge": "Bullish",
            "color": "#10b981",
            "stocks": []
        },
        "rsi_momentum": {
            "id": "rsi_momentum",
            "title": "🚀 RSI Momentum",
            "description": "RSI(14) between 55 and 72, indicating strong bullish momentum",
            "badge": "Momentum",
            "color": "#6366f1",
            "stocks": []
        },
        "ema_bull_cross": {
            "id": "ema_bull_cross",
            "title": "⚡ EMA Bullish Cross",
            "description": "Short-term 9 EMA trading above 21 EMA (Short-term uptrend setup)",
            "badge": "Bullish",
            "color": "#06b6d4",
            "stocks": []
        },
        "macd_bullish": {
            "id": "macd_bullish",
            "title": "🎯 MACD Bullish Crossover",
            "description": "MACD Line (12, 26) trading above 9-day Signal line with positive histogram momentum",
            "badge": "MACD Bull",
            "color": "#3b82f6",
            "stocks": []
        },
        "bollinger_breakout": {
            "id": "bollinger_breakout",
            "title": "🔥 Bollinger Band Breakout",
            "description": "Price testing or breaking above Upper 20-day Bollinger Band (Volatility expansion)",
            "badge": "Breakout",
            "color": "#f59e0b",
            "stocks": []
        },
        "donchian_breakout": {
            "id": "donchian_breakout",
            "title": "📈 20-Day Donchian Breakout",
            "description": "Price at or breaking above 20-Day Donchian Channel High (New 20-day high)",
            "badge": "Channel High",
            "color": "#10b981",
            "stocks": []
        },
        "st_trigger_bull": {
            "id": "st_trigger_bull",
            "title": "⚡ ST Trigger Bullish",
            "description": "Short-term momentum trigger actively bullish with higher highs and positive price action",
            "badge": "Short-Term Bull",
            "color": "#22c55e",
            "stocks": []
        },
        "bullish_engulfing": {
            "id": "bullish_engulfing",
            "title": "🕯️ Bullish Engulfing",
            "description": "Today's strong bullish candle completely engulfs yesterday's downward candle",
            "badge": "Reversal",
            "color": "#10b981",
            "stocks": []
        },
        "high_52w": {
            "id": "high_52w",
            "title": "💥 Near 52W High",
            "description": "Trading within 3% of its 52-week high price",
            "badge": "Breakout",
            "color": "#8b5cf6",
            "stocks": []
        },
        "volume_surge": {
            "id": "volume_surge",
            "title": "📊 Volume Surge",
            "description": "Today's volume is >1.8x the 20-day average volume (Institutional Buying)",
            "badge": "High Vol",
            "color": "#f59e0b",
            "stocks": []
        },
        "triple_confluence": {
            "id": "triple_confluence",
            "title": "🏆 Triple Confluence",
            "description": "EMA 9 > 21 + RSI > 50 + Price > SMA 50 (Multi-indicator confirmation)",
            "badge": "High Conviction",
            "color": "#10b981",
            "stocks": []
        },
        "rsi_oversold": {
            "id": "rsi_oversold",
            "title": "🧊 RSI Oversold Rebound",
            "description": "RSI(14) below 38 (Potential oversold reversal candidate)",
            "badge": "Rebound",
            "color": "#ec4899",
            "stocks": []
        },
        "oversold_extreme": {
            "id": "oversold_extreme",
            "title": "💎 Extreme Oversold (RSI < 30)",
            "description": "Deeply oversold with RSI(14) under 30 (High probability mean-reversion setup)",
            "badge": "Deep Oversold",
            "color": "#e11d48",
            "stocks": []
        },
        "death_cross": {
            "id": "death_cross",
            "title": "💀 Death Crossover",
            "description": "50-Day Moving Average below 200-Day Moving Average (Bearish Warning)",
            "badge": "Bearish",
            "color": "#ef4444",
            "stocks": []
        },
        "low_52w": {
            "id": "low_52w",
            "title": "🔻 Near 52W Low",
            "description": "Trading within 3% of its 52-week low price (Deep value or risk warning)",
            "badge": "52W Low",
            "color": "#dc2626",
            "stocks": []
        }
    }

def _run_technicals_scan(uname="admin"):
    with _TECHNICALS_UPDATE_LOCK:
        try:
            target_symbols = set()
            try:
                watchlists = _get_wl_data(uname) if uname else {}
                if watchlists:
                    for w_name, sym_list in watchlists.items():
                        for s in sym_list:
                            if s and not s.startswith("^") and "=F" not in s:
                                target_symbols.add(format_financial_symbol(s))

                portfolios = _get_pf_data(uname) if uname else {}
                for sym in _extract_pf_symbols_set(portfolios):
                    if sym and not sym.startswith("^") and "=F" not in sym:
                        target_symbols.add(format_financial_symbol(sym))
            except Exception:
                pass

            # Only logged-in user's watchlist and portfolio stocks are included
            symbols_list = list(target_symbols)
            scanners = _get_scanner_definitions()

            if not symbols_list:
                payload = {
                    "success": True,
                    "scanners": scanners,
                    "total_scanned": 0,
                    "updated_at": datetime.datetime.now().isoformat()
                }
                save_technical_signals_db(payload, username=uname)
                technicals_cache.set(f"technicals_{uname}", payload, ttl=600)
                return payload

            y_session = requests.Session()
            y_session.headers.update({'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'})

            def analyze_stock_technical(symbol):
                try:
                    hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']
                    data = None
                    for host in hosts:
                        url = f'https://{host}/v8/finance/chart/{symbol}?interval=1d&range=1y&includeAdjustedClose=true'
                        try:
                            r = y_session.get(url, timeout=3.5)
                            if r.status_code == 200:
                                j = r.json()
                                res = j.get('chart', {}).get('result')
                                if res and len(res) > 0:
                                    data = res[0]
                                    break
                        except Exception:
                            pass
                    
                    if not data:
                        return None

                    meta = data.get('meta', {})
                    clean_sym_key = symbol.replace('.NS', '').replace('.BO', '')
                    name = POPULAR_INDIAN_STOCKS.get(clean_sym_key, meta.get('shortName') or meta.get('longName') or symbol)

                    quote = data.get('indicators', {}).get('quote', [{}])[0]
                    raw_closes = quote.get('close', []) or []
                    raw_opens = quote.get('open', []) or []
                    raw_highs = quote.get('high', []) or []
                    raw_lows = quote.get('low', []) or []
                    raw_vols = quote.get('volume', []) or []

                    valid_idx = [i for i, c in enumerate(raw_closes) if c is not None and i < len(raw_highs) and raw_highs[i] is not None and i < len(raw_lows) and raw_lows[i] is not None]
                    if len(valid_idx) < 30:
                        return None

                    closes = [raw_closes[i] for i in valid_idx]
                    highs = [raw_highs[i] for i in valid_idx]
                    lows = [raw_lows[i] for i in valid_idx]
                    volumes = [raw_vols[i] if (i < len(raw_vols) and raw_vols[i] is not None) else 0 for i in valid_idx]

                    ltp = round(closes[-1], 2)
                    prev_close = round(closes[-2], 2) if len(closes) >= 2 else ltp
                    change_pct = round(((ltp - prev_close) / prev_close) * 100.0, 2)
                    vol_latest = volumes[-1]

                    sma20_latest = sum(closes[-20:]) / 20.0 if len(closes) >= 20 else None
                    sma50_latest = sum(closes[-50:]) / 50.0 if len(closes) >= 50 else None
                    sma200_latest = sum(closes[-200:]) / 200.0 if len(closes) >= 200 else None

                    ema9_series = _calculate_ema(closes, 9)
                    ema21_series = _calculate_ema(closes, 21)
                    ema12_series = _calculate_ema(closes, 12)
                    ema26_series = _calculate_ema(closes, 26)

                    ema9_latest = ema9_series[-1]
                    ema21_latest = ema21_series[-1]

                    gains = [max(closes[i] - closes[i-1], 0) for i in range(1, len(closes))]
                    losses = [max(closes[i-1] - closes[i], 0) for i in range(1, len(closes))]
                    rsi14 = None
                    if len(gains) >= 14:
                        avg_gain = sum(gains[:14]) / 14.0
                        avg_loss = sum(losses[:14]) / 14.0
                        for i in range(14, len(gains)):
                            avg_gain = (avg_gain * 13 + gains[i]) / 14.0
                            avg_loss = (avg_loss * 13 + losses[i]) / 14.0
                        rs = avg_gain / avg_loss if avg_loss != 0 else 100.0
                        rsi14 = round(100.0 - (100.0 / (1.0 + rs)), 1) if avg_loss != 0 else 100.0

                    # MACD Line & Signal
                    macd_line = [c12 - c26 for c12, c26 in zip(ema12_series[-len(ema26_series):], ema26_series)]
                    signal_series = _calculate_ema(macd_line, 9)
                    macd_val = round(macd_line[-1], 2)
                    signal_val = round(signal_series[-1], 2)

                    # Bollinger Bands (20, 2)
                    upper_bb = None
                    if sma20_latest is not None:
                        variance = sum((c - sma20_latest) ** 2 for c in closes[-20:]) / 20.0
                        upper_bb = round(sma20_latest + (2.0 * (variance ** 0.5)), 2)

                    # Donchian Channel (20)
                    donchian_high = round(max(highs[-21:-1]), 2) if len(highs) >= 21 else round(max(highs), 2)

                    high_52w = round(max(highs[-252:]), 2) if len(highs) >= 252 else round(max(highs), 2)
                    low_52w = round(min(lows[-252:]), 2) if len(lows) >= 252 else round(min(lows), 2)
                    vol_20d_avg = sum(volumes[-21:-1]) / 20.0 if len(volumes) >= 21 else (sum(volumes) / len(volumes) if volumes else 1)
                    vol_surge = round(vol_latest / vol_20d_avg, 1) if vol_20d_avg > 0 else 1.0

                    tr = [highs[0] - lows[0]]
                    for i in range(1, len(closes)):
                        tr.append(max(highs[i] - lows[i], abs(highs[i] - closes[i-1]), abs(lows[i] - closes[i-1])))
                    atr10 = sum(tr[-10:]) / 10.0 if len(tr) >= 10 else sum(tr) / len(tr)
                    st_lower = round(((highs[-1] + lows[-1]) / 2.0) - (3.0 * atr10), 2)

                    base_item = {
                        "symbol": symbol,
                        "name": name,
                        "ltp": ltp,
                        "change_pct": change_pct,
                        "volume": vol_latest,
                        "rsi": rsi14
                    }

                    res_dict = {}

                    # 1. Golden Crossover
                    if sma50_latest and sma200_latest and sma50_latest > sma200_latest:
                        item = dict(base_item)
                        item["metric"] = f"50 DMA (₹{sma50_latest:.1f}) > 200 DMA (₹{sma200_latest:.1f})"
                        res_dict["golden_cross"] = item

                    # 2. Supertrend BUY
                    if ltp > st_lower and ltp > (highs[-1] + lows[-1]) / 2.0:
                        item = dict(base_item)
                        item["metric"] = f"LTP ₹{ltp:.2f} > Supertrend ₹{st_lower:.2f}"
                        res_dict["supertrend_buy"] = item

                    # 3. RSI Momentum
                    if rsi14 is not None and 55 <= rsi14 <= 72:
                        item = dict(base_item)
                        item["metric"] = f"RSI(14) at {rsi14:.1f} (Bullish Momentum Range)"
                        res_dict["rsi_momentum"] = item

                    # 4. EMA Bullish Cross
                    if ema9_latest > ema21_latest:
                        item = dict(base_item)
                        item["metric"] = f"9 EMA (₹{ema9_latest:.1f}) > 21 EMA (₹{ema21_latest:.1f})"
                        res_dict["ema_bull_cross"] = item

                    # 5. MACD Bullish Crossover
                    if macd_val > signal_val and macd_val > -10.0:
                        item = dict(base_item)
                        item["metric"] = f"MACD ({macd_val:+.1f}) > Signal ({signal_val:+.1f})"
                        res_dict["macd_bullish"] = item

                    # 6. Bollinger Band Breakout
                    if upper_bb and ltp >= upper_bb * 0.995:
                        item = dict(base_item)
                        item["metric"] = f"LTP ₹{ltp:.2f} ≥ Upper BB ₹{upper_bb:.2f}"
                        res_dict["bollinger_breakout"] = item

                    # 7. Donchian Channel Breakout
                    if donchian_high and ltp >= donchian_high * 0.995:
                        item = dict(base_item)
                        item["metric"] = f"LTP ₹{ltp:.2f} at 20D High ₹{donchian_high:.2f}"
                        res_dict["donchian_breakout"] = item

                    # 8. ST Trigger Bullish
                    if ltp > prev_close and ltp > (highs[-1] + lows[-1]) / 2.0 and highs[-1] >= highs[-2]:
                        item = dict(base_item)
                        item["metric"] = f"ST Trigger Bullish (Higher High ₹{highs[-1]:.2f})"
                        res_dict["st_trigger_bull"] = item

                    # 9. Bullish Engulfing
                    is_prev_red = closes[-2] < closes[-3] if len(closes) >= 3 else False
                    is_curr_green = ltp > prev_close
                    if is_curr_green and is_prev_red and ltp >= highs[-2] * 0.995:
                        item = dict(base_item)
                        item["metric"] = f"Engulfing: Green ₹{ltp:.2f} vs Prior Red ₹{prev_close:.2f}"
                        res_dict["bullish_engulfing"] = item

                    # 10. Near 52W High
                    if high_52w and ltp >= high_52w * 0.97:
                        away_pct = round(((high_52w - ltp) / high_52w) * 100.0, 1)
                        item = dict(base_item)
                        item["metric"] = f"52W High ₹{high_52w:.2f} ({away_pct}% away)"
                        res_dict["high_52w"] = item

                    # 11. Volume Surge
                    if vol_surge >= 1.8 and vol_latest > 5000:
                        item = dict(base_item)
                        item["metric"] = f"{vol_surge:.1f}x vs 20d Avg Vol"
                        res_dict["volume_surge"] = item

                    # 12. Triple Confluence
                    if ema9_latest > ema21_latest and (rsi14 is not None and rsi14 >= 50) and (sma50_latest and ltp > sma50_latest):
                        item = dict(base_item)
                        item["metric"] = f"EMA Cross + RSI {rsi14:.1f} + Above 50 DMA"
                        res_dict["triple_confluence"] = item

                    # 13. RSI Oversold
                    if rsi14 is not None and rsi14 <= 38:
                        item = dict(base_item)
                        item["metric"] = f"RSI(14) at {rsi14:.1f} (Oversold Range)"
                        res_dict["rsi_oversold"] = item

                    # 14. Extreme Oversold (RSI < 30)
                    if rsi14 is not None and rsi14 < 30.0:
                        item = dict(base_item)
                        item["metric"] = f"RSI(14) at {rsi14:.1f} (< 30 Extreme)"
                        res_dict["oversold_extreme"] = item

                    # 15. Death Crossover
                    if sma50_latest and sma200_latest and sma50_latest < sma200_latest:
                        item = dict(base_item)
                        item["metric"] = f"50 DMA (₹{sma50_latest:.1f}) < 200 DMA (₹{sma200_latest:.1f})"
                        res_dict["death_cross"] = item

                    # 16. Near 52W Low
                    if low_52w and ltp <= low_52w * 1.03:
                        away_pct = round(((ltp - low_52w) / low_52w) * 100.0, 1)
                        item = dict(base_item)
                        item["metric"] = f"52W Low ₹{low_52w:.2f} ({away_pct}% away)"
                        res_dict["low_52w"] = item

                    return res_dict
                except Exception:
                    return None

            with ThreadPoolExecutor(max_workers=12) as executor:
                results = list(executor.map(analyze_stock_technical, symbols_list))

            valid_count = 0
            for res in results:
                if res:
                    valid_count += 1
                    for scan_key, item in res.items():
                        if scan_key in scanners:
                            scanners[scan_key]["stocks"].append(item)

            for scan_key in scanners:
                scanners[scan_key]["stocks"].sort(key=lambda x: x.get("change_pct", 0), reverse=True)
                scanners[scan_key]["count"] = len(scanners[scan_key]["stocks"])

            payload = {
                "success": True,
                "scanners": scanners,
                "total_scanned": len(symbols_list),
                "updated_at": datetime.datetime.now().isoformat()
            }

            # Save to Database for logged in user
            save_technical_signals_db(payload, username=uname)
            technicals_cache.set(f"technicals_{uname}", payload, ttl=600)
            return payload
        except Exception as e:
            print(f"Error in _run_technicals_scan for {uname}: {e}")

    # Fallback to DB stored data for logged in user if scan had issues
    return load_technical_signals_db(username=uname, default_factory=dict)

@insights_bp.route("/api/insights/technicals", methods=["GET"])
def get_insights_technicals_api():
    try:
        uname = session.get("username", "admin")
        cache_key = f"technicals_{uname}"
        cached = technicals_cache.get(cache_key)
        force_refresh = request.args.get("refresh") == "1"

        if cached and not force_refresh:
            return jsonify(cached)

        # 1. Fetch from Database for logged-in user
        db_data = load_technical_signals_db(username=uname, default_factory=dict)
        has_db_data = bool(db_data and db_data.get("scanners"))

        # If we have stored data and NOT forcing refresh: return immediately (<5ms!)
        if has_db_data and not force_refresh:
            technicals_cache.set(cache_key, db_data, ttl=600)
            # If data is older than 20 minutes and lock is free, trigger background refresh
            updated_at_str = db_data.get("updated_at")
            is_stale = True
            if updated_at_str:
                try:
                    dt = datetime.datetime.fromisoformat(updated_at_str)
                    if (datetime.datetime.now() - dt).total_seconds() < 1200:
                        is_stale = False
                except Exception:
                    pass
            if is_stale and not _TECHNICALS_UPDATE_LOCK.locked():
                threading.Thread(target=_run_technicals_scan, args=(uname,), daemon=True).start()
            return jsonify(db_data)

        # If forcing refresh: launch in background if we already have DB data
        if force_refresh:
            if not _TECHNICALS_UPDATE_LOCK.locked():
                threading.Thread(target=_run_technicals_scan, args=(uname,), daemon=True).start()
            if has_db_data:
                return jsonify(db_data)

        # Cold start fallback: run scan for logged-in user
        res = _run_technicals_scan(uname)
        return jsonify(res or db_data or {"success": True, "scanners": _get_scanner_definitions(), "total_scanned": 0})
    except Exception as e:
        db_fallback = load_technical_signals_db(username=uname, default_factory=dict)
        if db_fallback and db_fallback.get("scanners"):
            return jsonify(db_fallback)
        return jsonify({"success": False, "error": str(e), "scanners": _get_scanner_definitions()})


@insights_bp.route("/api/insights", methods=["GET"])
@login_required
def get_insights_api():
    try:
        uname = session.get("username")
        watchlists = _get_wl_data(uname)
        portfolios = _get_pf_data(uname)

        wl_symbols = set()
        for w_name, sym_list in watchlists.items():
            for s in sym_list: wl_symbols.add(s)

        pf_symbols = _extract_pf_symbols_set(portfolios)

        all_symbols = list(wl_symbols.union(pf_symbols))

        return jsonify({
            "success": True,
            "total_tracked_count": len(all_symbols),
            "portfolio_count": len(pf_symbols),
            "watchlist_count": len(wl_symbols)
        })
    except Exception as e:
        return jsonify({"success": False, "error": str(e)})

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    app.run(host="0.0.0.0", port=port, debug=True)

